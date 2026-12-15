/**
 * NexusDesk WhatsApp Multi-Device & Multi-Session Bridge (BL-SYS-01 & BL-EVO-42)
 * Authentic WhatsApp Web connections using @whiskeysockets/baileys.
 * 
 * Provides localhost microservice on 127.0.0.1:9205 for:
 *   - Global operator gateway (legacy backward-compatible)
 *   - Multi-SIM Chat Agent sessions (per-agent isolated sessions & physical SIMs)
 *   - Real Multi-Device QR code generation per session
 *   - Real outgoing WhatsApp message, image, deliverable & Excel document dispatching
 *   - Inbound message routing to NexusDesk Chat Agents engine
 *   - WhatsApp Groups discovery (groupFetchAllParticipating)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const QRCode = require('qrcode');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, fetchLatestWaWebVersion } = require('@whiskeysockets/baileys');

const PORT = parseInt(process.env.WHATSAPP_PORT || '9205', 10);
const HOST = process.env.WHATSAPP_HOST || '127.0.0.1';
const AUTH_DIR_GLOBAL = process.env.WHATSAPP_AUTH_DIR || path.join(__dirname, '../../data/whatsapp_auth');
const SESSIONS_BASE_DIR = path.join(__dirname, '../../data/whatsapp_sessions');
const GATEWAYS_FILE = path.join(__dirname, '../../data/gateways.json');
const LOG_FILE = '/tmp/whatsapp_bridge.log';

function logToFile(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { fs.appendFileSync(LOG_FILE, line, 'utf8'); } catch(e){}
}

// Ensure base directories exist
if (!fs.existsSync(AUTH_DIR_GLOBAL)) fs.mkdirSync(AUTH_DIR_GLOBAL, { recursive: true });
if (!fs.existsSync(SESSIONS_BASE_DIR)) fs.mkdirSync(SESSIONS_BASE_DIR, { recursive: true });

// Map of active session objects: sessionId -> SessionState
const SESSIONS = new Map();

function getSessionAuthDir(sessionId) {
  if (!sessionId || sessionId === 'global') return AUTH_DIR_GLOBAL;
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
  const dir = path.join(SESSIONS_BASE_DIR, safeId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getOrCreateSession(sessionId = 'global') {
  let sid = (sessionId || 'global').toLowerCase().trim();
  // Alias unification: agent_01 <-> claude share the same physical SIM authentication
  if (sid === 'agent_01' && SESSIONS.has('claude')) {
    sid = 'claude';
  } else if (sid === 'claude' && SESSIONS.has('agent_01')) {
    sid = 'agent_01';
  }

  if (!SESSIONS.has(sid)) {
    SESSIONS.set(sid, {
      id: sid,
      sock: null,
      authState: null,
      saveCredsFn: null,
      connectionState: 'idle', // 'idle' | 'connecting' | 'qr_ready' | 'open' | 'disconnected'
      currentQRRaw: '',
      currentQRSvg: '',
      pairedUser: null,
      lastError: null,
      reconnectTimer: null,
      isStarting: false,
      contactNames: {},
      authDir: getSessionAuthDir(sid)
    });
  }
  return SESSIONS.get(sid);
}

function recordSessionContactName(session, rawId, nameVal, notifyVal, verifiedVal) {
  if (!session || !session.contactNames || !rawId) return;
  const bestName = String(nameVal || notifyVal || verifiedVal || '').trim();
  const cleanDigits = cleanPhoneNumber(rawId);
  const prev = session.contactNames[rawId] || (cleanDigits ? session.contactNames[cleanDigits] : null) || {};
  const merged = {
    id: rawId,
    phone: cleanDigits || prev.phone || '',
    name: String(nameVal || prev.name || '').trim(),
    notify: String(notifyVal || prev.notify || '').trim(),
    verifiedName: String(verifiedVal || prev.verifiedName || '').trim(),
    display: bestName || prev.display || ''
  };
  if (!merged.display) return;
  session.contactNames[rawId] = merged;
  if (cleanDigits) session.contactNames[cleanDigits] = merged;
}

const SHARED_ROOT = process.env.NEXUSDESK_SHARED_DIR || path.join(__dirname, '../../data/shared');
const UPLOAD_SCRATCH_DIR = path.join(SHARED_ROOT, 'sandboxes/general/scratch');

function unwrapWhatsAppMessage(rawContent) {
  let curr = rawContent;
  for (let i = 0; i < 6 && curr && typeof curr === 'object'; i++) {
    if (curr.ephemeralMessage?.message) curr = curr.ephemeralMessage.message;
    else if (curr.viewOnceMessage?.message) curr = curr.viewOnceMessage.message;
    else if (curr.viewOnceMessageV2?.message) curr = curr.viewOnceMessageV2.message;
    else if (curr.viewOnceMessageV2Extension?.message) curr = curr.viewOnceMessageV2Extension.message;
    else if (curr.documentWithCaptionMessage?.message) curr = curr.documentWithCaptionMessage.message;
    else break;
  }
  return curr || rawContent;
}

const PENDING_DM_COALESCE = new Map();

function enqueueCoalescedInbound(senderPhone, text, sessionId, metadata, delayMs = 3500) {
  const key = `${sessionId}:${metadata.chat_id || senderPhone}`;
  const existing = PENDING_DM_COALESCE.get(key);
  if (existing) {
    clearTimeout(existing.timer);
    if (text && !existing.texts.includes(text)) existing.texts.push(text);
    if (metadata.media_path && !existing.mediaPaths.includes(metadata.media_path)) {
      existing.mediaPaths.push(metadata.media_path);
    }
    if (metadata.is_audio) existing.metadata.is_audio = true;
    if (metadata.is_ptt) existing.metadata.is_ptt = true;
  } else {
    PENDING_DM_COALESCE.set(key, {
      senderPhone,
      sessionId,
      texts: text ? [text] : [],
      mediaPaths: metadata.media_path ? [metadata.media_path] : [],
      metadata: { ...metadata }
    });
  }
  const bucket = PENDING_DM_COALESCE.get(key);
  bucket.timer = setTimeout(async () => {
    PENDING_DM_COALESCE.delete(key);
    const bodyTexts = bucket.texts.filter(t => !t.startsWith('Please inspect and process this attached file:') || bucket.texts.length === 1);
    let combined = bodyTexts.join('\n').trim();
    for (const mp of bucket.mediaPaths) {
      const marker = `[Attached File: ${mp}]`;
      if (!combined.includes(mp)) {
        combined = combined ? `${combined}\n\n${marker}` : `Please inspect and process this attached file: ${mp}`;
      }
    }
    bucket.metadata.media_path = bucket.mediaPaths[0] || null;
    bucket.metadata.media_paths = bucket.mediaPaths;
    try {
      await forwardInstructionToNexusDesk(bucket.senderPhone, combined, bucket.sessionId, bucket.metadata);
    } catch (err) {
      logToFile(`[COALESCE_ERR:${bucket.sessionId}] ${err.message}`);
    }
  }, delayMs);
}

async function downloadIncomingMedia(msg, sock) {
  const m = unwrapWhatsAppMessage(msg.message);
  if (!m) return null;
  const isImage = !!m.imageMessage;
  const isDocument = !!m.documentMessage;
  const isVideo = !!m.videoMessage;
  const isAudio = !!m.audioMessage;
  if (!isImage && !isDocument && !isVideo && !isAudio) return null;

  try {
    const wrappedForBaileys = (m === msg.message) ? msg : { ...msg, message: m };
    const buffer = await downloadMediaMessage(
      wrappedForBaileys,
      'buffer',
      {},
      {
        logger: pino({ level: 'silent' }),
        reuploadRequest: sock?.updateMediaMessage
      }
    );
    if (!buffer) return null;

    let ext = '.bin';
    let originalName = '';
    if (isImage) {
      ext = '.jpg';
    } else if (isVideo) {
      ext = '.mp4';
    } else if (isAudio) {
      const amime = (m.audioMessage.mimetype || '').toLowerCase();
      if (amime.includes('ogg') || amime.includes('opus')) {
        ext = '.ogg';
      } else if (amime.includes('mp4') || amime.includes('m4a')) {
        ext = '.m4a';
      } else if (amime.includes('wav')) {
        ext = '.wav';
      } else {
        ext = '.mp3';
      }
    } else if (isDocument && m.documentMessage.fileName) {
      originalName = m.documentMessage.fileName;
      ext = path.extname(originalName) || '.bin';
    }

    const safeStem = originalName ? path.basename(originalName, ext).replace(/[^a-zA-Z0-9_-]/g, '_') : 'wa_attachment';
    const fname = `${safeStem}_${Date.now()}${ext}`;
    
    const outDir = fs.existsSync(UPLOAD_SCRATCH_DIR) ? UPLOAD_SCRATCH_DIR : path.join(__dirname, '../../data/uploads');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    
    const fullPath = path.join(outDir, fname);
    fs.writeFileSync(fullPath, buffer);
    logToFile(`[MEDIA_DOWNLOADED] Saved to ${fullPath} (${buffer.length} bytes)`);
    return fullPath;
  } catch (err) {
    logToFile(`[MEDIA_ERROR] Failed to download media: ${err.message}`);
    return null;
  }
}

function cleanPhoneNumber(jidOrPhone) {
  if (!jidOrPhone) return '';
  return jidOrPhone.split('@')[0].split(':')[0].replace(/\D/g, '');
}

function normalizeOutboundPhone(jidOrPhone) {
  const digits = cleanPhoneNumber(jidOrPhone);
  if (digits.startsWith('0') && digits.length >= 9) {
    return '62' + digits.slice(1);
  }
  return digits;
}

function resolveOutboundJid(to) {
  const raw = String(to || '').trim();
  if (!raw) throw new Error('Invalid destination phone number');
  if (raw.endsWith('@g.us') || raw.endsWith('@lid')) return raw;
  const clean = normalizeOutboundPhone(raw);
  if (!clean) throw new Error('Invalid destination phone number');
  return `${clean}@s.whatsapp.net`;
}

function resolveSenderPhone(senderJid, session) {
  if (!senderJid) return '';
  if (senderJid.endsWith('@lid') || (!senderJid.includes('@') && senderJid.length >= 13)) {
    const lidNum = cleanPhoneNumber(senderJid);
    // Check current session authDir first
    if (session?.authDir) {
      const revFile = path.join(session.authDir, `lid-mapping-${lidNum}_reverse.json`);
      try {
        if (fs.existsSync(revFile)) {
          const mapped = JSON.parse(fs.readFileSync(revFile, 'utf8'));
          if (mapped) return cleanPhoneNumber(mapped);
        }
      } catch(e){}
    }
    // Fallback: check global AUTH_DIR_GLOBAL and all other session dirs
    try {
      const globalRev = path.join(AUTH_DIR_GLOBAL, `lid-mapping-${lidNum}_reverse.json`);
      if (fs.existsSync(globalRev)) {
        const mapped = JSON.parse(fs.readFileSync(globalRev, 'utf8'));
        if (mapped) return cleanPhoneNumber(mapped);
      }
      if (fs.existsSync(SESSIONS_BASE_DIR)) {
        for (const sDir of fs.readdirSync(SESSIONS_BASE_DIR)) {
          const cand = path.join(SESSIONS_BASE_DIR, sDir, `lid-mapping-${lidNum}_reverse.json`);
          if (fs.existsSync(cand)) {
            const mapped = JSON.parse(fs.readFileSync(cand, 'utf8'));
            if (mapped) return cleanPhoneNumber(mapped);
          }
        }
      }
    } catch(e){}
  }
  return cleanPhoneNumber(senderJid);
}

function getAuthorizedUserPhone() {
  try {
    if (fs.existsSync(GATEWAYS_FILE)) {
      const data = JSON.parse(fs.readFileSync(GATEWAYS_FILE, 'utf8'));
      const wa = data.whatsapp || {};
      if (wa.user_phone) return cleanPhoneNumber(wa.user_phone);
      if (wa.recipient_phone) return cleanPhoneNumber(wa.recipient_phone);
      if (wa.qr_paired_number) return cleanPhoneNumber(wa.qr_paired_number);
    }
  } catch (e) {}
  const glob = getOrCreateSession('global');
  return glob.pairedUser?.phone || null;
}

function updateGlobalGatewaysJson(paired, phoneNumber) {
  try {
    if (!fs.existsSync(GATEWAYS_FILE)) return;
    const raw = fs.readFileSync(GATEWAYS_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (!data.whatsapp) data.whatsapp = {};
    data.whatsapp.qr_paired = !!paired;
    if (phoneNumber) {
      data.whatsapp.qr_paired_number = phoneNumber;
      if (!data.whatsapp.user_phone) {
        data.whatsapp.user_phone = phoneNumber;
      }
    }
    if (paired) {
      data.whatsapp.enabled = true;
      data.whatsapp.mode = 'qr';
    }
    fs.writeFileSync(GATEWAYS_FILE, JSON.stringify(data, null, 2), 'utf8');
    console.log(`[WHATSAPP] gateways.json updated: paired=${paired}, phone=${phoneNumber}`);
  } catch (err) {
    console.error('[WHATSAPP] Failed to update gateways.json:', err.message);
  }
}

function hasSessionDiskCreds(session) {
  try {
    return !!(session?.authDir && fs.existsSync(path.join(session.authDir, 'creds.json')));
  } catch (e) {
    return false;
  }
}

function isSessionPaired(session) {
  if (!session || session.connectionState === 'disconnected' || session.connectionState === 'qr_ready') {
    return false;
  }
  if (!hasSessionDiskCreds(session)) {
    return false;
  }
  return !!(session.pairedUser?.phone || session.authState?.creds?.me?.id);
}

function getSessionActivePhone(session) {
  if (!isSessionPaired(session)) return null;
  if (session?.pairedUser?.phone) return session.pairedUser.phone;
  if (session?.authState?.creds?.me?.id) return cleanPhoneNumber(session.authState.creds.me.id);
  return null;
}

function getSessionActiveLid(session) {
  if (session?.sock?.user?.lid) return cleanPhoneNumber(session.sock.user.lid);
  if (session?.authState?.creds?.me?.lid) return cleanPhoneNumber(session.authState.creds.me.lid);
  return null;
}

const AGENTS_JSON_FILE = path.join(__dirname, '../../data/chat_agents/agents.json');
function getSessionMentionAliases(sessionId) {
  const sid = (sessionId || '').toLowerCase().trim();
  const aliases = new Set();
  if (sid && sid !== 'global') aliases.add(sid);
  if (sid === 'agent_01' || sid === 'claude') aliases.add('anna');
  if (sid === 'agy') aliases.add('clarissa');
  try {
    if (fs.existsSync(AGENTS_JSON_FILE)) {
      const list = JSON.parse(fs.readFileSync(AGENTS_JSON_FILE, 'utf8'));
      const matched = (list || []).find(a => {
        const aid = (a.id || '').toLowerCase();
        return aid === sid || ((sid === 'claude' || sid === 'agent_01') && aid === 'agent_01');
      });
      if (matched && matched.name) {
        const firstWord = matched.name.toLowerCase().trim().split(/\s+/)[0];
        if (firstWord && firstWord.length >= 3) aliases.add(firstWord);
      }
    }
  } catch (e) {}
  return Array.from(aliases);
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.pdf': 'application/pdf',
    '.ics': 'text/calendar',
    '.csv': 'text/csv',
    '.txt': 'text/plain',
    '.json': 'application/json',
    '.html': 'text/html',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.zip': 'application/zip',
    '.tar': 'application/x-tar',
    '.gz': 'application/gzip',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.ogg': 'audio/ogg; codecs=opus',
    '.opus': 'audio/ogg; codecs=opus',
    '.oga': 'audio/ogg; codecs=opus',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.3gp': 'video/3gpp'
  };
  return map[ext] || 'application/octet-stream';
}

function forwardInstructionToNexusDesk(senderPhone, text, sessionId = 'global', metadata = {}) {
  return new Promise((resolve) => {
    let targetPath = '/api/system/gateways/whatsapp/inbound';
    let payloadObj = { phone: senderPhone, text: text };

    if (sessionId !== 'global') {
      targetPath = '/api/chat-agents/inbound';
      payloadObj = {
        session_id: sessionId,
        channel: 'whatsapp',
        chat_id: metadata.chat_id || `${senderPhone}@s.whatsapp.net`,
        sender_phone: senderPhone,
        sender_name: metadata.sender_name || '',
        is_group: !!metadata.is_group,
        group_id: metadata.group_id || null,
        group_name: metadata.group_name || null,
        is_mentioned: !!metadata.is_mentioned,
        text: text,
        media_path: metadata.media_path || null,
        media_paths: Array.isArray(metadata.media_paths) ? metadata.media_paths : (metadata.media_path ? [metadata.media_path] : []),
        is_audio: !!metadata.is_audio,
        is_ptt: !!metadata.is_ptt
      };
    }

    let targetPort = Number(process.env.NEXUSDESK_PORT || 9200) || 9200;
    let secretKey = (process.env.NEXUSDESK_SECRET_KEY || '').trim();
    try {
      const envPath = path.resolve(__dirname, '../../../.env');
      if (fs.existsSync(envPath)) {
        const envRaw = fs.readFileSync(envPath, 'utf8');
        const portM = envRaw.match(/^NEXUSDESK_PORT=(\d+)/m);
        if (portM) targetPort = Number(portM[1]) || targetPort;
        const keyM = envRaw.match(/^NEXUSDESK_SECRET_KEY=([^\r\n]+)/m);
        if (keyM && !secretKey) secretKey = keyM[1].trim();
      }
    } catch (_) {}

    const payload = JSON.stringify(payloadObj);
    const reqHeaders = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    };
    if (secretKey) reqHeaders['Authorization'] = `Bearer ${secretKey}`;
    const options = {
      hostname: '127.0.0.1',
      port: targetPort,
      path: targetPath,
      method: 'POST',
      headers: reqHeaders
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        console.log(`[WHATSAPP_INBOUND:${sessionId}] Forwarded to ${targetPath}: HTTP ${res.statusCode}`);
        resolve();
      });
    });
    req.on('error', (e) => {
      console.error(`[WHATSAPP_INBOUND:${sessionId}] Failed to forward to ${targetPath}:`, e.message);
      resolve();
    });
    req.write(payload);
    req.end();
  });
}

let cachedWAVersion = null;
let cachedWAVersionTs = 0;

async function resolveLatestWAVersion(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedWAVersion && (now - cachedWAVersionTs) < 6 * 3600 * 1000) {
    return cachedWAVersion;
  }
  // Prefer live web.whatsapp.com revision first (fetchLatestBaileysVersion GitHub URL can 404 & return stale bundled version -> 405)
  try {
    if (typeof fetchLatestWaWebVersion === 'function') {
      const waRes = await fetchLatestWaWebVersion({});
      if (waRes && Array.isArray(waRes.version) && waRes.isLatest) {
        cachedWAVersion = waRes.version;
        cachedWAVersionTs = now;
        logToFile(`[WHATSAPP] Resolved live WA Web version: ${JSON.stringify(waRes.version)}`);
        return cachedWAVersion;
      }
    }
  } catch (e) {
    logToFile(`[WHATSAPP] fetchLatestWaWebVersion warning: ${e.message}`);
  }
  try {
    const res = await fetchLatestBaileysVersion();
    if (res && Array.isArray(res.version) && res.isLatest) {
      cachedWAVersion = res.version;
      cachedWAVersionTs = now;
      logToFile(`[WHATSAPP] Resolved Baileys WA Web version: ${JSON.stringify(res.version)}`);
      return cachedWAVersion;
    }
  } catch (e) {
    logToFile(`[WHATSAPP] fetchLatestBaileysVersion warning: ${e.message}`);
  }
  return cachedWAVersion;
}

async function startWhatsAppSession(sessionId = 'global', forceNew = false) {
  const session = getOrCreateSession(sessionId);
  if (session.isStarting) return;
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }

  if (session.sock && session.connectionState === 'open' && !forceNew) {
    return;
  }

  session.isStarting = true;
  session.connectionState = 'connecting';
  session.lastError = null;
  console.log(`[WHATSAPP:${session.id}] Starting Baileys Multi-Device socket (authDir: ${session.authDir})...`);

  if (session.sock) {
    try { session.sock.ev.removeAllListeners(); } catch (e) {}
    try { session.sock.end(); } catch (e) {}
    session.sock = null;
  }

  try {
    const { state, saveCreds } = await useMultiFileAuthState(session.authDir);
    session.authState = state;
    session.saveCredsFn = saveCreds;

    if (state.creds?.me?.id) {
      const phone = cleanPhoneNumber(state.creds.me.id);
      session.pairedUser = {
        id: state.creds.me.id,
        phone: phone,
        name: state.creds.me.name || null
      };
      console.log(`[WHATSAPP:${session.id}] Existing session loaded for +${phone}`);
    }

    const waVersion = await resolveLatestWAVersion();
    session.sock = makeWASocket({
      auth: state,
      ...(waVersion ? { version: waVersion } : {}),
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: [`NexusDesk Agent [${session.id}]`, 'Chrome', '124.0.0'],
      syncFullHistory: false
    });

    session.sock.ev.on('creds.update', saveCreds);

    const ingestContactsBatch = (contactsList) => {
      if (!Array.isArray(contactsList)) return;
      for (const c of contactsList) {
        if (!c || !c.id) continue;
        recordSessionContactName(session, c.id, c.name, c.notify, c.verifiedName);
        if (c.lid) recordSessionContactName(session, c.lid, c.name, c.notify, c.verifiedName);
      }
    };
    session.sock.ev.on('contacts.upsert', ingestContactsBatch);
    session.sock.ev.on('contacts.update', ingestContactsBatch);
    session.sock.ev.on('messaging-history.set', ({ contacts }) => ingestContactsBatch(contacts));

    session.sock.ev.on('messages.upsert', async (m) => {
      try {
        if (m.type !== 'notify') return;

        for (const msg of m.messages) {
          if (!msg.message || msg.key.fromMe) continue;
          const unwrapped = unwrapWhatsAppMessage(msg.message);
          const remoteJid = msg.key.remoteJid || '';
          const isGroup = remoteJid.endsWith('@g.us');
          const senderJid = isGroup ? (msg.key.participant || '') : remoteJid;
          const senderPhone = resolveSenderPhone(senderJid, session);
          const senderName = msg.pushName || '';
          if (senderName) {
            recordSessionContactName(session, senderJid, '', senderName, '');
            if (senderPhone) recordSessionContactName(session, senderPhone, '', senderName, '');
          }

          let text = unwrapped.conversation ||
                     unwrapped.extendedTextMessage?.text ||
                     unwrapped.imageMessage?.caption ||
                     unwrapped.documentMessage?.caption ||
                     unwrapped.videoMessage?.caption || '';

          // Check if bot was @mentioned in group (by Phone, LID, Session ID, or Agent Name)
          let isMentioned = false;
          let matchesJid = false;
          let matchesText = false;
          let isQuotingBot = false;
          const myPhone = getSessionActivePhone(session);
          const myLid = getSessionActiveLid(session);
          const contextInfo = unwrapped?.extendedTextMessage?.contextInfo ||
                              unwrapped?.imageMessage?.contextInfo ||
                              unwrapped?.videoMessage?.contextInfo ||
                              unwrapped?.documentMessage?.contextInfo ||
                              unwrapped?.audioMessage?.contextInfo || null;
          if (isGroup) {
            const mentionedJids = contextInfo?.mentionedJid || [];
            const textLower = text.toLowerCase();

            // Match mentioned JIDs against bot's phone or LID
            matchesJid = mentionedJids.some(j => {
              const cj = cleanPhoneNumber(j);
              return (myPhone && cj === myPhone) || (myLid && cj === myLid);
            });

            // Scope @mention text aliases strictly to this session's own agent (prevents cross-bot triggers)
            const sessionAliases = getSessionMentionAliases(session.id);
            matchesText = Boolean(
              (myPhone && text.includes(`@${myPhone}`)) ||
              (myLid && text.includes(`@${myLid}`)) ||
              sessionAliases.some(alias => textLower.includes(`@${alias}`))
            );

            // Also check if this is a swipe/quote-reply to one of bot's own messages
            const quotedParticipant = contextInfo?.participant ? cleanPhoneNumber(contextInfo.participant) : '';
            isQuotingBot = Boolean(quotedParticipant && ((myPhone && quotedParticipant === myPhone) || (myLid && quotedParticipant === myLid)));

            isMentioned = matchesJid || matchesText || isQuotingBot;
          }

          const quotedParticipant = isGroup ? (contextInfo?.participant ? cleanPhoneNumber(contextInfo.participant) : '') : '';
          const quotedText = isGroup ? (contextInfo?.quotedMessage?.conversation || contextInfo?.quotedMessage?.extendedTextMessage?.text || '') : '';

          // For global session, keep strict authorized user check AND require mention in groups
          if (session.id === 'global') {
            const authorizedPhone = getAuthorizedUserPhone();
            if (authorizedPhone && senderPhone !== authorizedPhone) {
              console.warn(`[WHATSAPP_INBOUND:global] BLOCKED: Instruction from unauthorized number +${senderPhone}`);
              continue;
            }
            if (isGroup && !isMentioned) {
              // Global Mission Control must NEVER respond to group messages unless explicitly @mentioned!
              continue;
            }
          }

          let mediaPath = null;
          const isAudioMsg = !!unwrapped?.audioMessage;
          const isPttMsg = !!unwrapped?.audioMessage?.ptt;
          try {
            mediaPath = await downloadIncomingMedia(msg, session.sock);
          } catch (e) {
            logToFile(`[MEDIA_ERR:${session.id}] ${e.message}`);
          }

          if (mediaPath) {
            const fileNotice = `[Attached File: ${mediaPath}]`;
            text = text.trim() ? `${text.trim()}\n\n${fileNotice}` : `Please inspect and process this attached file: ${mediaPath}`;
          }

          if (!text.trim()) continue;

          console.log(`[WHATSAPP_INBOUND:${session.id}] Incoming message from +${senderPhone} (group: ${isGroup ? remoteJid : 'no'} | mentioned: ${isMentioned}): "${text.substring(0, 50)}..."`);
          logToFile(`[INBOUND:${session.id}] From: +${senderPhone} | Group: ${isGroup ? remoteJid : 'no'} | Mentioned: ${isMentioned} (JID:${matchesJid} TXT:${matchesText} QUOTE:${isQuotingBot}) | Text: ${text.substring(0, 200)}`);
          const dispatchMeta = {
            chat_id: remoteJid,
            sender_name: senderName,
            is_group: isGroup,
            group_id: isGroup ? remoteJid : null,
            is_mentioned: isMentioned,
            media_path: mediaPath,
            is_audio: isAudioMsg,
            is_ptt: isPttMsg,
            quoted_participant: quotedParticipant,
            quoted_text: quotedText
          };
          if (!isGroup && session.id !== 'global' && !isAudioMsg) {
            enqueueCoalescedInbound(senderPhone, text.trim(), session.id, dispatchMeta, 3500);
          } else {
            await forwardInstructionToNexusDesk(senderPhone, text.trim(), session.id, dispatchMeta);
          }
        }
      } catch (err) {
        console.error(`[WHATSAPP_INBOUND:${session.id}] Error handling incoming message:`, err);
      }
    });

    session.sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr && !isSessionPaired(session)) {
        session.currentQRRaw = qr;
        try {
          session.currentQRSvg = await QRCode.toString(qr, {
            type: 'svg',
            margin: 1,
            width: 220,
            color: { dark: '#0f172a', light: '#ffffff' }
          });
          session.connectionState = 'qr_ready';
          session.reconnectAttempts = 0;
          console.log(`[WHATSAPP:${session.id}] Fresh QR challenge generated (len ${qr.length})`);
          logToFile(`[WHATSAPP:${session.id}] Fresh QR generated`);
        } catch (qrErr) {
          console.error(`[WHATSAPP:${session.id}] QR SVG error:`, qrErr);
        }
      }

      if (connection === 'open') {
        session.connectionState = 'open';
        session.reconnectAttempts = 0;
        session.currentQRRaw = '';
        session.currentQRSvg = '';
        session.lastError = null;

        const fullId = session.sock.user?.id || session.authState?.creds?.me?.id || '';
        const phone = cleanPhoneNumber(fullId);
        session.pairedUser = {
          id: fullId,
          phone: phone,
          name: session.sock.user?.name || session.authState?.creds?.me?.name || null
        };
        console.log(`[WHATSAPP:${session.id}] Connection OPEN. Session verified for +${phone}`);
        logToFile(`[WHATSAPP:${session.id}] Connection OPEN (+${phone})`);
        if (session.id === 'global') {
          updateGlobalGatewaysJson(true, phone);
        }
      } else if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reason = DisconnectReason[statusCode] || statusCode;
        console.log(`[WHATSAPP:${session.id}] Connection closed (code ${statusCode}: ${reason})`);
        logToFile(`[WHATSAPP:${session.id}] Connection closed (code ${statusCode}: ${reason})`);

        if (statusCode === DisconnectReason.loggedOut) {
          console.log(`[WHATSAPP:${session.id}] Device logged out. Wiping session credentials...`);
          if (session.reconnectTimer) {
            clearTimeout(session.reconnectTimer);
            session.reconnectTimer = null;
          }
          if (session.sock) {
            try { session.sock.ev.removeAllListeners(); } catch (e) {}
            try { session.sock.end(); } catch (e) {}
            session.sock = null;
          }
          session.connectionState = 'disconnected';
          session.pairedUser = null;
          session.authState = null;
          session.saveCredsFn = null;
          session.currentQRRaw = '';
          session.currentQRSvg = '';
          session.isStarting = false;
          if (session.id === 'global') updateGlobalGatewaysJson(false, '');
          try {
            fs.rmSync(session.authDir, { recursive: true, force: true });
            fs.mkdirSync(session.authDir, { recursive: true });
          } catch (e) {}
        } else {
          if (statusCode === 405) {
            // Invalidate cached WA Web version so reconnect immediately fetches live web.whatsapp.com revision
            cachedWAVersion = null;
            cachedWAVersionTs = 0;
          }
          session.connectionState = 'connecting';
          session.reconnectAttempts = (session.reconnectAttempts || 0) + 1;
          const delayMs = Math.min(1500 * Math.pow(1.5, Math.min(session.reconnectAttempts - 1, 6)), 15000);
          session.reconnectTimer = setTimeout(() => {
            if (session.connectionState !== 'open') {
              console.log(`[WHATSAPP:${session.id}] Auto-reconnecting socket...`);
              startWhatsAppSession(session.id);
            }
          }, delayMs);
        }
      }
    });
  } catch (err) {
    session.lastError = err.message;
    session.connectionState = 'disconnected';
    console.error(`[WHATSAPP:${session.id}] Socket initialization error:`, err);
  } finally {
    session.isStarting = false;
  }
}

async function sendMessageSession(sessionId = 'global', to, message, mentions = []) {
  const session = getOrCreateSession(sessionId);
  if (session.connectionState !== 'open' && isSessionPaired(session)) {
    let waited = 0;
    while (session.connectionState !== 'open' && waited < 6000) {
      await new Promise(r => setTimeout(r, 200));
      waited += 200;
    }
  }

  if (!session.sock || session.connectionState !== 'open') {
    if (!isSessionPaired(session)) {
      throw new Error(`WhatsApp bridge [${sessionId}] is not connected to any device. Scan QR first.`);
    } else {
      throw new Error(`WhatsApp bridge [${sessionId}] is currently reconnecting. Please retry in 2 seconds.`);
    }
  }

  const jid = resolveOutboundJid(to);

  // Format mentioned JIDs
  let mentionedJidList = [];
  if (Array.isArray(mentions)) {
    mentionedJidList = mentions.map(m => {
      if (typeof m === 'string') {
        const c = cleanPhoneNumber(m);
        return c ? (m.includes('@') ? m : `${c}@s.whatsapp.net`) : null;
      }
      return null;
    }).filter(Boolean);
  } else if (typeof mentions === 'string' && mentions.trim()) {
    mentionedJidList = mentions.split(',').map(m => {
      const c = cleanPhoneNumber(m.trim());
      return c ? `${c}@s.whatsapp.net` : null;
    }).filter(Boolean);
  }

  // Also auto-detect @phone numbers in message text if no explicit mentions given
  // Convert any @LID in text or mentions to pure @phone number
  let cleanMessage = message;
  const atLidMatches = cleanMessage.match(/@(\d{13,16})/g);
  if (atLidMatches) {
    for (const atLid of atLidMatches) {
      const lidRaw = atLid.replace('@', '');
      const resolvedPhone = resolveSenderPhone(lidRaw, session);
      if (resolvedPhone && resolvedPhone !== lidRaw) {
        cleanMessage = cleanMessage.split(atLid).join(`@${resolvedPhone}`);
      } else {
        // If unresolvable or bot's own LID, remove the @ prefix or strip
        const myLid = getSessionActiveLid(session);
        const myPhone = getSessionActivePhone(session);
        if (myLid && lidRaw === myLid && myPhone) {
          cleanMessage = cleanMessage.split(atLid).join(`@${myPhone}`);
        }
      }
    }
  }

  if (mentionedJidList.length === 0 && jid.endsWith('@g.us')) {
    const atMatches = cleanMessage.match(/@(\d{8,16})/g);
    if (atMatches) {
      mentionedJidList = atMatches.map(m => {
        const raw = m.replace('@', '');
        const resPhone = resolveSenderPhone(raw, session);
        return `${resPhone || raw}@s.whatsapp.net`;
      });
    }
  } else if (mentionedJidList.length > 0) {
    // Ensure all mentioned JIDs in contextInfo are resolved to @s.whatsapp.net phone numbers
    mentionedJidList = mentionedJidList.map(mj => {
      const num = cleanPhoneNumber(mj);
      const resPhone = resolveSenderPhone(num, session);
      return `${resPhone || num}@s.whatsapp.net`;
    });
  }

  console.log(`[WHATSAPP:${sessionId}] Dispatching message to ${jid} (mentions: ${mentionedJidList.length}): "${cleanMessage.substring(0, 40)}..."`);
  logToFile(`[OUTBOUND:${sessionId}] To: ${jid} | Mentions: ${mentionedJidList.length} | Text: ${cleanMessage.substring(0, 200)}`);
  const msgPayload = { text: cleanMessage };
  if (mentionedJidList.length > 0) {
    msgPayload.contextInfo = { mentionedJid: mentionedJidList };
  }
  const result = await session.sock.sendMessage(jid, msgPayload);
  return { ok: true, id: result?.key?.id, mentions_count: mentionedJidList.length };
}

async function sendFileSession(sessionId = 'global', to, filePath, caption = '', ptt = false) {
  const session = getOrCreateSession(sessionId);
  if (session.connectionState !== 'open' && isSessionPaired(session)) {
    let waited = 0;
    while (session.connectionState !== 'open' && waited < 6000) {
      await new Promise(r => setTimeout(r, 200));
      waited += 200;
    }
  }

  if (!session.sock || session.connectionState !== 'open') {
    throw new Error(`WhatsApp bridge [${sessionId}] is not connected to any device. Scan QR first.`);
  }

  if (!fs.existsSync(filePath)) {
    throw new Error(`File does not exist: ${filePath}`);
  }

  let jid = resolveOutboundJid(to);

  if (jid.endsWith('@s.whatsapp.net') && typeof session.sock.onWhatsApp === 'function') {
    try {
      const waCheck = await Promise.race([
        session.sock.onWhatsApp(jid),
        new Promise(resolve => setTimeout(() => resolve(null), 8000))
      ]);
      if (Array.isArray(waCheck) && waCheck.length > 0) {
        if (waCheck[0].exists === false) {
          throw new Error(`Phone number +${cleanPhoneNumber(jid)} is not registered on WhatsApp`);
        }
        if (waCheck[0].jid) {
          jid = waCheck[0].jid;
        }
      }
    } catch (chkErr) {
      if (String(chkErr?.message || '').includes('not registered on WhatsApp')) throw chkErr;
    }
  }

  const mime = getMimeType(filePath);
  const fileName = path.basename(filePath);
  const buffer = fs.readFileSync(filePath);

  console.log(`[WHATSAPP:${sessionId}] Dispatching file ${fileName} (${mime}) to ${jid} with caption "${caption.substring(0, 30)}..."`);

  let result;
  if (mime.startsWith('image/')) {
    result = await session.sock.sendMessage(jid, {
      image: buffer,
      caption: caption || undefined
    });
  } else if (mime.startsWith('video/')) {
    result = await session.sock.sendMessage(jid, {
      video: buffer,
      mimetype: mime,
      caption: caption || undefined
    });
  } else if (mime.startsWith('audio/') && mime !== 'audio/wav') {
    result = await session.sock.sendMessage(jid, {
      audio: buffer,
      mimetype: mime,
      ptt: Boolean(ptt)
    });
  } else {
    result = await session.sock.sendMessage(jid, {
      document: buffer,
      mimetype: mime,
      fileName: fileName,
      caption: caption || undefined
    });
  }

  return { ok: true, id: result?.key?.id, file: fileName };
}

async function logoutSession(sessionId = 'global') {
  const session = getOrCreateSession(sessionId);
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  if (session.sock) {
    try {
      await session.sock.logout();
    } catch (e) {
      console.warn(`[WHATSAPP:${sessionId}] Logout warning:`, e.message);
    }
    try { session.sock.ev.removeAllListeners(); } catch (e) {}
    try { session.sock.end(); } catch (e) {}
    session.sock = null;
  }
  session.connectionState = 'disconnected';
  session.pairedUser = null;
  session.authState = null;
  session.saveCredsFn = null;
  session.currentQRRaw = '';
  session.currentQRSvg = '';
  session.isStarting = false;
  if (sessionId === 'global') updateGlobalGatewaysJson(false, '');
  try {
    fs.rmSync(session.authDir, { recursive: true, force: true });
    fs.mkdirSync(session.authDir, { recursive: true });
  } catch (e) {}
  return { status: 'disconnected', session: sessionId };
}

async function ensureSessionQrReady(sid, session) {
  if (session.connectionState === 'qr_ready' && session.currentQRSvg) {
    return;
  }
  if ((!session.currentQRSvg && !session.isStarting) || ['disconnected', 'idle'].includes(session.connectionState)) {
    session.currentQRRaw = '';
    session.currentQRSvg = '';
    startWhatsAppSession(sid, true);
  }
  let waited = 0;
  while (!session.currentQRSvg && session.connectionState !== 'open' && waited < 8000) {
    await new Promise(r => setTimeout(r, 200));
    waited += 200;
  }
}

async function getGroupsSession(sessionId = 'global') {
  // Alias resolution: map agent_01 <-> claude if needed
  let effectiveId = sessionId;
  let session = getOrCreateSession(effectiveId);
  if ((!session.sock || session.connectionState !== 'open') && sessionId === 'agent_01') {
    effectiveId = 'claude';
    session = getOrCreateSession(effectiveId);
  } else if ((!session.sock || session.connectionState !== 'open') && sessionId === 'claude') {
    effectiveId = 'agent_01';
    session = getOrCreateSession(effectiveId);
  }

  if (!session.sock || session.connectionState !== 'open') {
    return { groups: [] };
  }
  try {
    const participating = await session.sock.groupFetchAllParticipating();
    const groups = Object.values(participating).map(g => ({
      id: g.id,
      subject: g.subject || 'Unnamed Group',
      participants_count: g.participants?.length || 0,
      participants: (g.participants || []).map(p => {
        const pPhone = resolveSenderPhone(p.id, session) || cleanPhoneNumber(p.id);
        const cEntry = (session.contactNames && (session.contactNames[pPhone] || session.contactNames[p.id])) || null;
        return {
          id: p.id,
          phone: pPhone,
          name: (cEntry && (cEntry.name || cEntry.display)) || '',
          notify: (cEntry && cEntry.notify) || '',
          admin: p.admin || null
        };
      }),
      creation: g.creation || 0,
      desc: g.desc || ''
    }));
    return { groups };
  } catch (err) {
    console.error(`[WHATSAPP:${sessionId}] groupFetchAllParticipating error:`, err.message);
    return { groups: [], error: err.message };
  }
}

function extractInviteCode(inviteCode) {
  let cleanCode = String(inviteCode || '').trim();
  const linkMatch = cleanCode.match(/chat\.whatsapp\.com\/([A-Za-z0-9_-]+)/i);
  if (linkMatch) {
    cleanCode = linkMatch[1];
  }
  return cleanCode;
}

async function resolveInviteCodeSession(sessionId, inviteCode) {
  let effectiveId = sessionId;
  let session = getOrCreateSession(effectiveId);
  if ((!session.sock || session.connectionState !== 'open') && sessionId === 'agent_01') {
    effectiveId = 'claude';
    session = getOrCreateSession(effectiveId);
  }
  if (!session.sock || session.connectionState !== 'open') {
    throw new Error(`WhatsApp session '${sessionId}' is not connected.`);
  }
  const cleanCode = extractInviteCode(inviteCode);
  if (!cleanCode) {
    throw new Error('Invite code or link is required');
  }
  const info = await session.sock.groupGetInviteInfo(cleanCode);
  if (!info || !info.id) {
    throw new Error('Unable to resolve group from invite link');
  }
  return {
    ok: true,
    group_id: info.id,
    subject: info.subject || 'Community Group',
    invite_code: cleanCode
  };
}

async function joinGroupInviteSession(sessionId, inviteCode) {
  let effectiveId = sessionId;
  let session = getOrCreateSession(effectiveId);
  if ((!session.sock || session.connectionState !== 'open') && sessionId === 'agent_01') {
    effectiveId = 'claude';
    session = getOrCreateSession(effectiveId);
  }

  if (!session.sock || session.connectionState !== 'open') {
    throw new Error(`WhatsApp session '${sessionId}' is not connected.`);
  }

  const cleanCode = extractInviteCode(inviteCode);
  if (!cleanCode) {
    throw new Error('Invite code or link is required');
  }

  console.log(`[WHATSAPP:${sessionId}] Attempting to accept group invite code: ${cleanCode}`);
  let groupJid = null;
  let alreadyMember = false;
  let fallbackSubject = '';
  try {
    groupJid = await session.sock.groupAcceptInvite(cleanCode);
    console.log(`[WHATSAPP:${sessionId}] Successfully joined group! JID: ${groupJid}`);
  } catch (acceptErr) {
    const errText = String(acceptErr?.message || acceptErr || '').toLowerCase();
    // If already in the group (conflict / 409 / already), resolve via groupGetInviteInfo instead of failing
    if (errText.includes('already') || errText.includes('conflict') || errText.includes('409') || errText.includes('participant')) {
      try {
        const info = await session.sock.groupGetInviteInfo(cleanCode);
        if (info && info.id) {
          groupJid = info.id;
          fallbackSubject = info.subject || '';
          alreadyMember = true;
          console.log(`[WHATSAPP:${sessionId}] Already a member of invite group ${groupJid} (${fallbackSubject})`);
        }
      } catch (infoErr) {
        throw acceptErr;
      }
    }
    if (!groupJid) {
      throw acceptErr;
    }
  }

  // Fetch group metadata
  let groupSubject = fallbackSubject || 'New Community Group';
  try {
    const meta = await session.sock.groupMetadata(groupJid);
    if (meta && meta.subject) groupSubject = meta.subject;
  } catch (e) {}

  return { ok: true, group_id: groupJid, subject: groupSubject, invite_code: cleanCode, already_member: alreadyMember };
}

async function leaveGroupSession(sessionId, groupId) {
  let effectiveId = sessionId;
  let session = getOrCreateSession(effectiveId);
  if ((!session.sock || session.connectionState !== 'open') && sessionId === 'agent_01') {
    effectiveId = 'claude';
    session = getOrCreateSession(effectiveId);
  }

  if (!session.sock || session.connectionState !== 'open') {
    throw new Error(`WhatsApp session '${sessionId}' is not connected.`);
  }

  const cleanJid = groupId.includes('@') ? groupId : `${groupId}@g.us`;
  console.log(`[WHATSAPP:${sessionId}] Leaving group: ${cleanJid}`);
  await session.sock.groupLeave(cleanJid);
  return { ok: true, group_id: cleanJid, status: 'left' };
}

async function sendPollSession(sessionId, to, question, options = [], selectableCount = 1) {
  let effectiveId = sessionId;
  let session = getOrCreateSession(effectiveId);
  if ((!session.sock || session.connectionState !== 'open') && sessionId === 'agent_01') {
    effectiveId = 'claude';
    session = getOrCreateSession(effectiveId);
  }

  if (!session.sock || session.connectionState !== 'open') {
    throw new Error(`WhatsApp session '${sessionId}' is not connected.`);
  }

  const jid = resolveOutboundJid(to);

  const optValues = (Array.isArray(options) ? options : String(options).split(',')).map(o => String(o).trim()).filter(Boolean);
  if (optValues.length < 2) {
    throw new Error('A poll requires at least 2 options');
  }

  console.log(`[WHATSAPP:${sessionId}] Sending poll to ${jid}: "${question}" [${optValues.join(', ')}]`);
  logToFile(`[OUTBOUND_POLL:${sessionId}] To: ${jid} | Question: ${question} | Options: ${optValues.join(', ')}`);
  const sent = await session.sock.sendMessage(jid, {
    poll: {
      name: question,
      values: optValues,
      selectableCount: Math.max(1, parseInt(selectableCount) || 1)
    }
  });

  return { ok: true, id: sent?.key?.id, to: jid, question, options: optValues };
}

// Auto-start global session and any existing agent sessions on boot
startWhatsAppSession('global');
try {
  const subDirs = fs.readdirSync(SESSIONS_BASE_DIR, { withFileTypes: true });
  for (const dirent of subDirs) {
    if (dirent.isDirectory()) {
      const sid = dirent.name.toLowerCase();
      console.log(`[WHATSAPP] Found existing agent session '${sid}', booting socket...`);
      startWhatsAppSession(sid);
    }
  }
} catch (e) {}

// ---------------------------------------------------------------------------
// HTTP Microservice Server
// ---------------------------------------------------------------------------

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(data));
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  const url = req.url.split('?')[0];

  try {
    // 1. Health Endpoint
    if (req.method === 'GET' && url === '/health') {
      const glob = getOrCreateSession('global');
      return sendJson(res, 200, {
        ok: true,
        service: 'nexusdesk-whatsapp-multi-bridge',
        status: glob.connectionState,
        paired: isSessionPaired(glob),
        phone: getSessionActivePhone(glob),
        active_sessions: Array.from(SESSIONS.keys())
      });
    }

    // 2. Multi-Session Listing
    if (req.method === 'GET' && url === '/sessions') {
      const list = Array.from(SESSIONS.values()).map(s => ({
        id: s.id,
        status: s.connectionState === 'open' ? 'connected' : (isSessionPaired(s) ? 'connected' : s.connectionState),
        paired: isSessionPaired(s),
        phone: getSessionActivePhone(s),
        error: s.lastError
      }));
      return sendJson(res, 200, { sessions: list });
    }

    // 3. Multi-Session Routes: /sessions/:sessionId/*
    const sessionMatch = url.match(/^\/sessions\/([a-zA-Z0-9_-]+)(\/.*)?$/);
    if (sessionMatch) {
      const sid = sessionMatch[1].toLowerCase();
      const subPath = sessionMatch[2] || '';
      const session = getOrCreateSession(sid);

      if (req.method === 'GET' && (subPath === '/status' || subPath === '')) {
        const paired = isSessionPaired(session);
        const phone = getSessionActivePhone(session);
        return sendJson(res, 200, {
          session_id: sid,
          status: session.connectionState === 'open' ? 'connected' : (paired ? 'connected' : session.connectionState),
          paired: paired,
          phone: phone,
          qr_svg: paired ? '' : session.currentQRSvg,
          error: session.lastError
        });
      }

      if (req.method === 'POST' && subPath === '/pair/start') {
        const paired = isSessionPaired(session);
        const phone = getSessionActivePhone(session);

        if (paired) {
          return sendJson(res, 200, {
            session_id: sid,
            status: 'connected',
            paired: true,
            phone: phone,
            qr_svg: '',
            error: null
          });
        }

        await ensureSessionQrReady(sid, session);

        return sendJson(res, 200, {
          session_id: sid,
          status: session.connectionState,
          paired: isSessionPaired(session),
          phone: getSessionActivePhone(session),
          qr_svg: isSessionPaired(session) ? '' : session.currentQRSvg,
          error: session.lastError
        });
      }

      if (req.method === 'POST' && subPath === '/send') {
        const body = await parseJsonBody(req);
        const to = body.to || body.recipient || body.chat_id;
        const message = body.message || body.text;
        const mentions = body.mentions || [];
        if (!to || !message) {
          return sendJson(res, 400, { ok: false, error: 'Both "to" and "message" fields are required' });
        }
        const sent = await sendMessageSession(sid, to, message, mentions);
        return sendJson(res, 200, sent);
      }

      if (req.method === 'POST' && subPath === '/send-file') {
        const body = await parseJsonBody(req);
        const to = body.to || body.recipient || body.chat_id;
        const filePath = body.filePath || body.file_path || body.path;
        const caption = body.caption || '';
        const ptt = Boolean(body.ptt);
        if (!to || !filePath) {
          return sendJson(res, 400, { ok: false, error: 'Both "to" and "filePath" fields are required' });
        }
        const sent = await sendFileSession(sid, to, filePath, caption, ptt);
        return sendJson(res, 200, sent);
      }

      if (req.method === 'GET' && subPath === '/groups') {
        const result = await getGroupsSession(sid);
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && subPath === '/groups/resolve-invite') {
        const codeParam = new URL(`http://localhost${req.url || ''}`).searchParams.get('code') || '';
        if (!codeParam) {
          return sendJson(res, 400, { ok: false, error: 'Invite code or link is required' });
        }
        try {
          const result = await resolveInviteCodeSession(sid, codeParam);
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && subPath === '/contacts') {
        const sess = getOrCreateSession(sid);
        const qParam = new URL(`http://localhost${req.url || ''}`).searchParams.get('q') || '';
        const qLow = qParam.trim().toLowerCase();
        const dedup = new Map();
        for (const item of Object.values(sess.contactNames || {})) {
          const key = item.phone || item.id;
          if (!key || dedup.has(key)) continue;
          const hay = `${item.display} ${item.name} ${item.notify} ${item.phone} ${item.id}`.toLowerCase();
          if (!qLow || hay.includes(qLow)) dedup.set(key, item);
        }
        return sendJson(res, 200, { ok: true, contacts: Array.from(dedup.values()) });
      }

      if (req.method === 'POST' && subPath === '/groups/join-invite') {
        const body = await parseJsonBody(req);
        const code = body.code || body.invite_code || body.link || body.url;
        if (!code) {
          return sendJson(res, 400, { ok: false, error: 'Invite code or link is required' });
        }
        try {
          const result = await joinGroupInviteSession(sid, code);
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && subPath === '/groups/leave') {
        const body = await parseJsonBody(req);
        const groupId = body.group_id || body.groupId || body.chat_id;
        if (!groupId) {
          return sendJson(res, 400, { ok: false, error: 'group_id is required' });
        }
        try {
          const result = await leaveGroupSession(sid, groupId);
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && subPath === '/send-poll') {
        const body = await parseJsonBody(req);
        const to = body.to || body.recipient || body.chat_id;
        const question = body.question || body.name || body.title;
        const options = body.options || body.values || [];
        const selectableCount = body.selectable_count || body.selectableCount || 1;
        if (!to || !question) {
          return sendJson(res, 400, { ok: false, error: 'Both "to" and "question" are required' });
        }
        try {
          const result = await sendPollSession(sid, to, question, options, selectableCount);
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && subPath === '/disconnect') {
        const result = await logoutSession(sid);
        return sendJson(res, 200, result);
      }
    }

    // 4. Legacy Global Endpoints (backward compatible)
    if (req.method === 'GET' && url === '/status') {
      const glob = getOrCreateSession('global');
      const paired = isSessionPaired(glob);
      const phone = getSessionActivePhone(glob);
      return sendJson(res, 200, {
        status: glob.connectionState === 'open' ? 'connected' : (paired ? 'connected' : glob.connectionState),
        paired: paired,
        phone: phone,
        authorized_user: getAuthorizedUserPhone(),
        qr_svg: paired ? '' : glob.currentQRSvg,
        error: glob.lastError
      });
    }

    if (req.method === 'POST' && url === '/pair/start') {
      const glob = getOrCreateSession('global');
      const paired = isSessionPaired(glob);
      const phone = getSessionActivePhone(glob);

      if (paired) {
        return sendJson(res, 200, {
          status: 'connected',
          paired: true,
          phone: phone,
          authorized_user: getAuthorizedUserPhone(),
          qr_svg: '',
          error: null
        });
      }

      await ensureSessionQrReady('global', glob);

      return sendJson(res, 200, {
        status: glob.connectionState,
        paired: isSessionPaired(glob),
        phone: getSessionActivePhone(glob),
        authorized_user: getAuthorizedUserPhone(),
        qr_svg: isSessionPaired(glob) ? '' : glob.currentQRSvg,
        error: glob.lastError
      });
    }

    if (req.method === 'POST' && url === '/send') {
      const body = await parseJsonBody(req);
      const to = body.to || getAuthorizedUserPhone();
      const message = body.message || body.text;
      if (!message) {
        return sendJson(res, 400, { ok: false, error: 'The "message" field is required' });
      }
      const sent = await sendMessageSession('global', to, message);
      return sendJson(res, 200, sent);
    }

    if (req.method === 'POST' && url === '/send-file') {
      const body = await parseJsonBody(req);
      const to = body.to || getAuthorizedUserPhone();
      const filePath = body.filePath || body.file_path || body.path;
      const caption = body.caption || '';
      const ptt = Boolean(body.ptt);
      if (!filePath) {
        return sendJson(res, 400, { ok: false, error: 'The "filePath" field is required' });
      }
      const sent = await sendFileSession('global', to, filePath, caption, ptt);
      return sendJson(res, 200, sent);
    }

    if (req.method === 'POST' && url === '/disconnect') {
      const result = await logoutSession('global');
      return sendJson(res, 200, result);
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    console.error(`[WHATSAPP] Error on ${req.method} ${url}:`, err);
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[WHATSAPP] WhatsApp Multi-Device & Multi-Session Bridge listening on http://${HOST}:${PORT}`);
});
