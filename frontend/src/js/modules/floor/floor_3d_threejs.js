/**
 * @module floor/floor_3d_threejs.js
 * @description AgentFloor 3D Multi-Level Glass Command Building (BL-AGF-22).
 *
 * Self-hosted Three.js r147 + GLTFLoader with Blender-sculpted low-poly executive rigs:
 * - `/vendor/models/executive_male.glb` (tailored suit/blazer, notched lapels, optional tie, oxfords)
 * - `/vendor/models/executive_female.glb` (business power-chic: fitted blazer, structured shoulders,
 *   deep V-neck silk camisole, gold waist belt & necklace, pencil skirt, heeled pumps, glossy waves)
 *
 * Architectural Levels:
 * - L1 (y = 0.0)  : Operations Ground — Color-coded Linux User Fleet Pods, Coffee Lounge & Async Bay
 * - L2 (y = 5.8)  : Hybrid War Room Level — Glass Executive Boardrooms (Option 1) + Shared Panoramic
 *                   Widescreen Wall (Option 2) displaying parallel War Rooms side-by-side
 * - L3 (y = 11.2) : AI Teammates Penthouse (Pro Only, auto-hidden on OSS) — Business Power-Chic
 *                   executives linked directly to L2 War Rooms via Emerald-Gold Scheduler/WA Bridge Beams
 *
 * Zero CDN dependencies · 0% VPS face/animation load · Automatic Pixel Loft (HD) fallback.
 */

(function initFloor3DModule() {
  if (typeof window === 'undefined') return;

  const LEVEL_Y = {
    L1: 0.0,
    L2: 5.8,
    L3: 11.2,
  };

  const ENGINE_COLORS = {
    hermes: 0x38bdf8,
    claude: 0xf59e0b,
    codex: 0x60a5fa,
    opencode: 0xa78bfa,
    agy: 0x10b981,
    native: 0x22d3ee,
    teammate: 0x34d399,
    default: 0x38bdf8,
  };

  const ENGINE_HEX = {
    hermes: '#38bdf8',
    claude: '#f59e0b',
    codex: '#60a5fa',
    opencode: '#a78bfa',
    agy: '#10b981',
    native: '#22d3ee',
    teammate: '#34d399',
    default: '#38bdf8',
  };

  const SKIN_TONES_HEX = ['#f4d1b6', '#e8be9e', '#d9a47c', '#c68b62', '#efd0b8', '#a6714d'];
  const HAIR_COLORS_HEX = ['#1b1412', '#2e1d14', '#4a2e1d', '#24201f', '#5c3c24', '#332924', '#1e2430'];
  const IRIS_COLORS_HEX = ['#2c3e50', '#3d2b1f', '#1f4e5f', '#425b49', '#2b3a4a'];

  const THEME_PALETTES = {
    obsidian: {
      bg: 0x090b0f,
      fog: 0x090b0f,
      floorTop: '#101520',
      floorGrid: 'rgba(56, 189, 248, 0.08)',
      floorMajor: 'rgba(56, 189, 248, 0.16)',
      slabSide: 0x111722,
      rimColor: 0x38bdf8,
      glassColor: 0x0e1828,
      keyColor: 0xf8fafc,
    },
    techloft: {
      bg: 0x0b0d12,
      fog: 0x0b0d12,
      floorTop: '#171413',
      floorGrid: 'rgba(245, 158, 11, 0.07)',
      floorMajor: 'rgba(245, 158, 11, 0.15)',
      slabSide: 0x1c1917,
      rimColor: 0xf59e0b,
      glassColor: 0x201812,
      keyColor: 0xfffbeb,
    },
    cyberpunk: {
      bg: 0x060913,
      fog: 0x060913,
      floorTop: '#0c1324',
      floorGrid: 'rgba(6, 182, 212, 0.12)',
      floorMajor: 'rgba(168, 85, 247, 0.22)',
      slabSide: 0x0f172a,
      rimColor: 0x00f0ff,
      glassColor: 0x121030,
      keyColor: 0xe0f2fe,
    },
    executive: {
      bg: 0x0a0c10,
      fog: 0x0a0c10,
      floorTop: '#13161d',
      floorGrid: 'rgba(212, 175, 55, 0.07)',
      floorMajor: 'rgba(212, 175, 55, 0.16)',
      slabSide: 0x1a1e26,
      rimColor: 0xd4af37,
      glassColor: 0x181c24,
      keyColor: 0xfef3c7,
    },
  };

  function hashString(str) {
    let h = 2166136261;
    const s = String(str || 'agent');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  }

  function escapeHtml3D(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function supportsWebGL() {
    try {
      const testCanvas = document.createElement('canvas');
      return !!(
        window.WebGLRenderingContext &&
        (testCanvas.getContext('webgl2') || testCanvas.getContext('webgl'))
      );
    } catch (e) {
      return false;
    }
  }

  // --- Shared State ---
  const state = {
    initialized: false,
    failed: false,
    running: false,
    rafId: null,
    lastFrameTime: 0,
    elapsed: 0,
    scene: null,
    camera: null,
    renderer: null,
    stageEl: null,
    labelsEl: null,
    resizeObserver: null,
    raycaster: null,
    pointerNdc: null,
    // Preloaded Blender-sculpted GLB base rigs
    glbTemplates: {
      male: null,
      female: null,
      loading: false,
      loaded: false,
    },
    faceTextureCache: new Map(), // agentSeedKey -> { open, blink, talk }
    cam: {
      theta: 0.56,
      phi: 1.04,
      radius: 33.5,
      targetTheta: 0.56,
      targetPhi: 1.04,
      targetRadius: 33.5,
      target: null,
      desiredTarget: null,
      autoOrbit: false,
      userInteractedAt: 0,
    },
    drag: {
      active: false,
      mode: 'rotate',
      startX: 0,
      startY: 0,
      lastX: 0,
      lastY: 0,
      moved: false,
      pinchDist: 0,
    },
    levelGroups: {
      L1: null,
      L2: null,
      L3: null,
      structure: null,
    },
    beamGroup: null,
    floorTexture: null,
    panoramicWall: null,   // { canvas, ctx, tex, mesh }
    commanderHolo: null,   // { group, headGroup, scanRings, pulseRing, labelEl, active }
    bridgeConduits: [],    // [{ roomId, teammateId, curve, line, packets, labelEl, midPos, linkData }]
    elevatorRings: [],
    lights: {},
    entities: new Map(),
    holograms: new Map(),
    roomPods: new Map(),
    fleetZones: [],
    levelBadges: [],
    computeBay: null,
    activeBeams: [],
    activeConversations: new Map(), // roomId -> { speakerKey, recipientKeys, snippet, expiresAt }
    fleetFilter: localStorage.getItem('nexusdesk_floor_fleet_filter') || 'all',
    activeLevel: localStorage.getItem('nexusdesk_floor_level_v1') || 'all',
    labelDensity: localStorage.getItem('nexusdesk_floor_labels_v1') || 'smart',
    spotlightRoomId: null,
    selectedKey: null,
    hoveredKey: null,
    hasLevel3: false,
    operatorName: 'Operator',
    telemetry: null,
    telemetryTimer: null,
    telemetrySignature: '',
    activeSpeakers: new Map(),
    tickerEvents: [],
    tickerCollapsed: localStorage.getItem('nexusdesk_floor_ticker_collapsed_v2') !== 'false',
    simOverride: null,
    simOverrideUntil: 0,
    simTargets: new Map(),
    popoutMode: false,
    fpv: {
      active: false,
      level: 'L1',
      pos: null,
      desiredY: 1.68,
      yaw: 0.0,
      pitch: -0.05,
      keys: {},
      bobPhase: 0,
      savedOrbit: null,
      touchMove: { x: 0, y: 0 },
    },
  };

  const FPV_EYE_HEIGHT = 1.68;
  const FPV_SPAWNS = {
    L1: { x: 0.0, z: 7.4, yaw: 0.0, pitch: -0.05 },
    L2: { x: 0.0, z: 6.4, yaw: 0.0, pitch: -0.04 },
    L3: { x: 2.2, z: 5.8, yaw: 0.18, pitch: -0.03 },
  };

  // --- Procedural Brushed Architectural Floor Texture ---
  function createFloorTexture(palette) {
    const cvs = document.createElement('canvas');
    cvs.width = 512;
    cvs.height = 512;
    const c = cvs.getContext('2d');
    c.fillStyle = palette.floorTop;
    c.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 380; i++) {
      c.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.014)' : 'rgba(0,0,0,0.04)';
      c.fillRect(0, (i * 19) % 512, 512, 1);
    }
    c.strokeStyle = palette.floorGrid;
    c.lineWidth = 1;
    for (let x = 0; x <= 512; x += 32) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, 512); c.stroke(); }
    for (let y = 0; y <= 512; y += 32) { c.beginPath(); c.moveTo(0, y); c.lineTo(512, y); c.stroke(); }
    c.strokeStyle = palette.floorMajor;
    c.lineWidth = 1.5;
    for (let x = 0; x <= 512; x += 128) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, 512); c.stroke(); }
    for (let y = 0; y <= 512; y += 128) { c.beginPath(); c.moveTo(0, y); c.lineTo(512, y); c.stroke(); }
    const tex = new THREE.CanvasTexture(cvs);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(4.5, 3.0);
    tex.anisotropy = 4;
    return tex;
  }

  // --- Gender & Role Archetype Inference (Professional, Strictly Zero Hijabs!) ---
  const FEMALE_NAME_TOKENS = new Set([
    'bella', 'clarissa', 'chroma', 'lore', 'agy', 'ichigo', 'anna', 'anne', 'maria', 'marie',
    'sarah', 'sara', 'elena', 'maya', 'nina', 'lisa', 'sophia', 'sofia', 'chloe', 'grace',
    'claire', 'clara', 'diana', 'eva', 'eve', 'luna', 'aria', 'nova', 'iris', 'jade', 'ruby',
    'zoe', 'nadia', 'putri', 'dewi', 'ayu', 'tania', 'rachel', 'jessica', 'olivia', 'emily',
    'hannah', 'victoria', 'natasha', 'audrey', 'stella', 'vera', 'mila', 'selena', 'scarlett',
    'camille', 'valerie', 'monica', 'laura', 'julia', 'amanda', 'samantha', 'natalia', 'natalie',
    'keira', 'freya', 'athena', 'hera', 'venus', 'lyra', 'aura', 'seraphina', 'elise', 'carmen',
    'cynthia', 'melissa', 'stephanie', 'rebecca', 'katherine', 'elizabeth', 'alexandra', 'jenny',
    'michelle', 'nicole', 'ashley', 'megan', 'vanessa', 'amber', 'crystal', 'alice', 'rose',
    'lily', 'ivy', 'hazel', 'violet', 'scarlet', 'sylvia', 'angel', 'angela', 'fiona',
  ]);
  const MALE_NAME_TOKENS = new Set([
    'solaris', 'scribe', 'pylon', 'chorusius', 'claude', 'opencode', 'codex', 'desktop',
    'david', 'michael', 'james', 'daniel', 'kevin', 'alex', 'john', 'mark', 'paul', 'ryan',
    'lucas', 'adam', 'eric', 'brian', 'jason', 'chris', 'robert', 'william', 'thomas', 'henry',
    'max', 'leo', 'liam', 'noah', 'ethan', 'mason', 'logan', 'jack', 'oliver', 'samuel', 'ben',
  ]);

  function inferGenderFromName(name, isTeammate) {
    const first = String(name || '').trim().toLowerCase().split(/[\s._-]+/)[0] || '';
    if (MALE_NAME_TOKENS.has(first)) return 'male';
    if (FEMALE_NAME_TOKENS.has(first)) return 'female';
    if (isTeammate) return 'female';
    if (/(a|ia|ina|ella|issa|lyn|ette|ine|elle|ica|ita)$/.test(first) && first.length >= 4) return 'female';
    return 'male';
  }

  function inferRoleArchetype(role, engine, isTeammate) {
    if (isTeammate) return 'power_chic';
    const r = String(role || '').toLowerCase();
    const e = String(engine || '').toLowerCase();
    if (/(orchestrat|lead|manager|director|ceo|chief|exec|commander)/.test(r)) return 'executive';
    if (/(design|creative|artist|media|music|audio|video|content|brand|visual|story)/.test(r)) return 'creative';
    if (/(research|analyst|scribe|writer|audit|qa|review|doc|lore|memory)/.test(r)) return 'analyst';
    if (/(cod|dev|eng|arch|infra|ops|sys|tech)/.test(r) || ['claude', 'opencode', 'codex', 'native'].includes(e)) return 'engineer';
    return 'executive';
  }

  // --- Lightweight Client-Side 128×128 Expressive Face CanvasTextures (0% VPS Load!) ---
  function drawFaceCanvas(expr, opts) {
    const { isFemale, isPowerChic, seed, glasses, stubble, hairColorHex } = opts;
    const cvs = document.createElement('canvas');
    cvs.width = 128;
    cvs.height = 128;
    const c = cvs.getContext('2d');
    c.clearRect(0, 0, 128, 128);

    const irisHex = IRIS_COLORS_HEX[(seed >> 2) % IRIS_COLORS_HEX.length];
    const browColor = hairColorHex || '#241812';

    // Subtle warm cheek blush / facial contour shading
    const cheekAlpha = isPowerChic ? 0.24 : (isFemale ? 0.16 : 0.06);
    const leftCheek = c.createRadialGradient(34, 72, 2, 34, 72, 18);
    leftCheek.addColorStop(0, `rgba(225, 105, 125, ${cheekAlpha})`);
    leftCheek.addColorStop(1, 'rgba(225, 105, 125, 0)');
    c.fillStyle = leftCheek;
    c.fillRect(14, 52, 40, 40);

    const rightCheek = c.createRadialGradient(94, 72, 2, 94, 72, 18);
    rightCheek.addColorStop(0, `rgba(225, 105, 125, ${cheekAlpha})`);
    rightCheek.addColorStop(1, 'rgba(225, 105, 125, 0)');
    c.fillStyle = rightCheek;
    c.fillRect(74, 52, 40, 40);

    // Optional refined jawline stubble for some male specialists
    if (!isFemale && stubble) {
      const stGrad = c.createLinearGradient(0, 86, 0, 122);
      stGrad.addColorStop(0, 'rgba(28, 22, 20, 0.0)');
      stGrad.addColorStop(0.55, 'rgba(28, 22, 20, 0.17)');
      stGrad.addColorStop(1, 'rgba(28, 22, 20, 0.22)');
      c.fillStyle = stGrad;
      c.beginPath();
      c.ellipse(64, 102, 32, 18, 0, 0, Math.PI * 2);
      c.fill();
    }

    // Eyebrows
    c.strokeStyle = browColor;
    c.lineCap = 'round';
    c.lineWidth = isFemale ? 3.2 : 4.2;
    [-1, 1].forEach(side => {
      const ex = 64 + side * 22;
      c.beginPath();
      if (isFemale) {
        c.moveTo(ex - side * 12, 45);
        c.quadraticCurveTo(ex, 39, ex + side * 13, 44);
      } else {
        c.moveTo(ex - side * 13, 44);
        c.quadraticCurveTo(ex, 41, ex + side * 13, 44);
      }
      c.stroke();
    });

    // Eyes (open / blink)
    [-1, 1].forEach(side => {
      const ex = 64 + side * 22;
      const ey = 58;
      if (expr === 'blink') {
        c.strokeStyle = '#1b1412';
        c.lineWidth = isFemale ? 3.2 : 2.8;
        c.beginPath();
        c.moveTo(ex - 10, ey + 1);
        c.quadraticCurveTo(ex, ey + 5, ex + 10, ey + 1);
        c.stroke();
      } else {
        // Sclera
        c.fillStyle = '#f8fafc';
        c.beginPath();
        c.ellipse(ex, ey, isFemale ? 10.5 : 9.5, isFemale ? 7.2 : 6.2, 0, 0, Math.PI * 2);
        c.fill();
        // Iris
        c.fillStyle = irisHex;
        c.beginPath();
        c.arc(ex, ey + 0.5, isFemale ? 5.2 : 4.6, 0, Math.PI * 2);
        c.fill();
        // Pupil
        c.fillStyle = '#090b0f';
        c.beginPath();
        c.arc(ex, ey + 0.5, 2.7, 0, Math.PI * 2);
        c.fill();
        // Crisp glossy catchlight
        c.fillStyle = '#ffffff';
        c.beginPath();
        c.arc(ex - 1.8, ey - 1.6, 1.5, 0, Math.PI * 2);
        c.fill();
        // Upper lash line (subtle glam winged lashes for female / L3 power-chic)
        c.strokeStyle = '#140f0d';
        c.lineWidth = isPowerChic ? 3.4 : (isFemale ? 2.6 : 1.9);
        c.beginPath();
        c.moveTo(ex - 10.5, ey);
        c.quadraticCurveTo(ex, ey - (isFemale ? 8.5 : 7.0), ex + 10.5, ey);
        c.stroke();
        if (isPowerChic) {
          c.lineWidth = 2.1;
          c.beginPath();
          c.moveTo(ex + side * 9.5, ey - 1);
          c.lineTo(ex + side * 14, ey - 4.5);
          c.stroke();
        }
      }
    });

    // Subtle nose shadow
    c.strokeStyle = 'rgba(110, 68, 48, 0.28)';
    c.lineWidth = 2.0;
    c.beginPath();
    c.moveTo(64, 62);
    c.lineTo(63, 78);
    c.quadraticCurveTo(64, 81, 68, 79);
    c.stroke();

    // Mouth (poised smile vs talking)
    if (expr === 'talk') {
      c.fillStyle = isPowerChic ? '#9f1239' : (isFemale ? '#be123c' : '#8b4e42');
      c.beginPath();
      c.ellipse(64, 95, isFemale ? 11.5 : 10.5, 6.2, 0, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#3f151c';
      c.beginPath();
      c.ellipse(64, 95, 7.2, 3.8, 0, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#f8fafc';
      c.fillRect(58, 92, 12, 2.5);
    } else if (isPowerChic) {
      // Luxury satin crimson/berry executive lips
      const lipCol = (seed % 2 === 0) ? '#b91c3a' : '#9f1239';
      c.fillStyle = lipCol;
      c.beginPath();
      c.moveTo(50, 94);
      c.quadraticCurveTo(58, 88.5, 64, 91.5);
      c.quadraticCurveTo(70, 88.5, 78, 94);
      c.quadraticCurveTo(64, 102.5, 50, 94);
      c.closePath();
      c.fill();
      // Subtle lip gloss highlight
      c.fillStyle = 'rgba(255,255,255,0.34)';
      c.beginPath();
      c.ellipse(64, 95.8, 5, 1.4, 0, 0, Math.PI * 2);
      c.fill();
    } else if (isFemale) {
      c.fillStyle = '#c25b6e';
      c.beginPath();
      c.moveTo(52, 94);
      c.quadraticCurveTo(64, 101, 76, 94);
      c.quadraticCurveTo(64, 92, 52, 94);
      c.fill();
    } else {
      c.strokeStyle = 'rgba(92, 52, 42, 0.72)';
      c.lineWidth = 2.6;
      c.beginPath();
      c.moveTo(52, 94);
      c.quadraticCurveTo(64, 99.5, 76, 94);
      c.stroke();
    }

    // Optional slim architectural eyeglasses drawn cleanly on texture (0 extra polygons!)
    if (glasses && !isPowerChic) {
      c.strokeStyle = '#334155';
      c.lineWidth = 2.4;
      c.beginPath();
      c.roundRect ? c.roundRect(28, 49, 28, 18, 4) : c.rect(28, 49, 28, 18);
      c.stroke();
      c.beginPath();
      c.roundRect ? c.roundRect(72, 49, 28, 18, 4) : c.rect(72, 49, 28, 18);
      c.stroke();
      c.beginPath();
      c.moveTo(56, 56);
      c.lineTo(72, 56);
      c.stroke();
    }

    const tex = new THREE.CanvasTexture(cvs);
    // glTF exporter flips V origin relative to Blender UVMap; flipY=false aligns forehead top -> chin bottom cleanly!
    tex.flipY = false;
    tex.anisotropy = 2;
    tex.needsUpdate = true;
    return tex;
  }

  function getFaceTextureSet(opts) {
    const key = `${opts.name}|${opts.isFemale ? 'F' : 'M'}|${opts.isPowerChic ? 'P' : 'S'}|${opts.glasses ? 'G' : 'N'}`;
    if (state.faceTextureCache.has(key)) return state.faceTextureCache.get(key);
    const set = {
      open: drawFaceCanvas('open', opts),
      blink: drawFaceCanvas('blink', opts),
      talk: drawFaceCanvas('talk', opts),
    };
    state.faceTextureCache.set(key, set);
    return set;
  }

  // --- Preload Self-Hosted Blender-Sculpted Executive GLBs ---
  function loadExecutiveGLBTemplates() {
    if (state.glbTemplates.loading || state.glbTemplates.loaded) return;
    if (typeof THREE === 'undefined' || typeof THREE.GLTFLoader !== 'function') {
      console.warn('[Floor3D] GLTFLoader unavailable — using procedural human fallback.');
      return;
    }
    state.glbTemplates.loading = true;
    const loader = new THREE.GLTFLoader();
    let pending = 2;
    const done = () => {
      pending--;
      if (pending <= 0) {
        state.glbTemplates.loading = false;
        state.glbTemplates.loaded = Boolean(state.glbTemplates.male && state.glbTemplates.female);
        if (state.glbTemplates.loaded && state.initialized) {
          rebuildSceneFromTelemetry();
          setActiveLevel(state.activeLevel);
        }
      }
    };
    loader.load(
      '/vendor/models/executive_male.glb?v=20261219',
      (gltf) => { state.glbTemplates.male = gltf.scene; done(); },
      undefined,
      (err) => { console.warn('[Floor3D] male GLB load failed:', err); done(); }
    );
    loader.load(
      '/vendor/models/executive_female.glb?v=20261219',
      (gltf) => { state.glbTemplates.female = gltf.scene; done(); },
      undefined,
      (err) => { console.warn('[Floor3D] female GLB load failed:', err); done(); }
    );
  }

  // --- Build Sculpted Executive Character (GLB Rig + Dynamic Role Tinting + Expressive Face) ---
  function buildHumanSpecialist3D(opts) {
    const {
      name = 'Specialist',
      role = '',
      engine = 'hermes',
      isTeammate = false,
      isHologram = false,
      accentHex = null,
    } = opts || {};

    const seed = hashString(name);
    const gender = inferGenderFromName(name, isTeammate);
    const isFemale = (gender === 'female');
    const archetype = inferRoleArchetype(role, engine, isTeammate);
    const isPowerChic = (archetype === 'power_chic' && isFemale);
    const engineKey = isTeammate ? 'teammate' : String(engine || 'hermes').toLowerCase();
    const accentColor = accentHex
      ? new THREE.Color(accentHex).getHex()
      : (ENGINE_COLORS[engineKey] || ENGINE_COLORS.default);

    const skinHex = SKIN_TONES_HEX[seed % SKIN_TONES_HEX.length];
    const hairHex = HAIR_COLORS_HEX[(seed >> 3) % HAIR_COLORS_HEX.length];
    const skinColor = new THREE.Color(skinHex);
    const hairColor = new THREE.Color(hairHex);

    // Role-based business attire palettes (L3 = Premium Business Power-Chic!)
    let outfitColor = 0x1a2232;
    let innerColor = 0xf8fafc;
    let bottomsColor = 0x141b28;
    let trimColor = 0xd4af37;
    let tieColor = accentColor;
    let showTie = !isFemale && (archetype === 'executive' || archetype === 'analyst');
    let legsSkinLook = isFemale && (isPowerChic || seed % 2 === 0);
    let outfitRough = 0.44;
    let outfitMetal = 0.1;

    if (isPowerChic) {
      // Premium Business Power-Chic palettes for Bella, Clarissa & future L3 teammates
      const chicPalettes = [
        { outfit: 0x0b4a3b, inner: 0xfbf7f0, bottoms: 0x083b2f, trim: 0xeab308 }, // Midnight Emerald Power Suit + Ivory Silk + Gold
        { outfit: 0x6b1727, inner: 0xfaf2eb, bottoms: 0x52111d, trim: 0xf5c451 }, // Deep Burgundy Executive Blazer + Champagne Silk + Gold
        { outfit: 0x1f2430, inner: 0xf7f4ee, bottoms: 0x151922, trim: 0xd4af37 }, // Obsidian Charcoal Tailored Suit + Pearl Silk + Gold
        { outfit: 0x193158, inner: 0xfaf8f5, bottoms: 0x122340, trim: 0xfcd34d }, // Midnight Sapphire Suit + Ivory Silk + Gold
      ];
      const cp = chicPalettes[seed % chicPalettes.length];
      outfitColor = cp.outfit;
      innerColor = cp.inner;
      bottomsColor = cp.bottoms;
      trimColor = cp.trim;
      legsSkinLook = true;
      outfitRough = 0.28;
      outfitMetal = 0.18;
    } else if (archetype === 'executive') {
      outfitColor = (seed % 2 === 0) ? 0x161f2e : 0x1c2940;
      innerColor = 0xf8fafc;
      bottomsColor = outfitColor;
      trimColor = 0xd4af37;
    } else if (archetype === 'engineer') {
      const base = new THREE.Color(0x1f2937).lerp(new THREE.Color(accentColor), 0.20);
      outfitColor = base.getHex();
      innerColor = 0x111827; // sleek dark turtleneck
      bottomsColor = 0x1a2230;
      showTie = false;
    } else if (archetype === 'creative') {
      const base = new THREE.Color(0x27272a).lerp(new THREE.Color(accentColor), 0.30);
      outfitColor = base.getHex();
      innerColor = 0xf1f5f9;
      bottomsColor = 0x18181b;
      showTie = false;
    } else {
      outfitColor = 0x243044;
      innerColor = 0xe8edf5;
      bottomsColor = 0x151d2b;
    }

    const template = isFemale ? state.glbTemplates.female : state.glbTemplates.male;
    const root = new THREE.Group();
    const glasses = !isHologram && !isPowerChic && (archetype === 'analyst' || seed % 4 === 0);
    const stubble = !isFemale && (seed % 3 === 1);
    const faceSet = isHologram ? null : getFaceTextureSet({
      name,
      isFemale,
      isPowerChic,
      seed,
      glasses,
      stubble,
      hairColorHex: hairHex,
    });

    if (template) {
      const modelClone = template.clone(true);
      const joints = {};
      let faceMat = null;
      const usePonytail = isFemale && !isPowerChic && (seed % 3 === 1);

      modelClone.traverse(obj => {
        if (obj.name && obj.name.startsWith('Joint_')) {
          joints[obj.name.replace('Joint_', '')] = obj;
        }
        // Toggle female blowout waves vs sleek ponytail
        if (isFemale) {
          if (obj.name.startsWith('HairPonytail_')) obj.visible = usePonytail;
          if (obj.name === 'HairBackCascade' || obj.name.startsWith('HairWave_')) obj.visible = !usePonytail;
        }
        // Toggle male silk tie per role
        if (!isFemale && (obj.name === 'Tie_Main' || obj.name === 'Tie_Knot')) {
          obj.visible = showTie;
        }
        if (!obj.isMesh || !obj.material) return;
        obj.castShadow = !isHologram;
        obj.receiveShadow = !isHologram;

        const mName = obj.material.name || '';
        if (isHologram) {
          if (obj.name === 'FaceMesh') {
            obj.visible = false;
            return;
          }
          obj.material = new THREE.MeshStandardMaterial({
            color: accentColor,
            emissive: accentColor,
            emissiveIntensity: 0.72,
            roughness: 0.25,
            metalness: 0.2,
            transparent: true,
            opacity: 0.42,
            depthWrite: false,
          });
          return;
        }

        const mat = obj.material.clone();
        if (mName === 'Skin') {
          mat.color.copy(skinColor);
          mat.roughness = 0.52;
        } else if (mName === 'Legs') {
          mat.color.copy(legsSkinLook ? skinColor : new THREE.Color(bottomsColor));
          mat.roughness = legsSkinLook ? 0.48 : outfitRough;
        } else if (mName === 'Hair') {
          mat.color.copy(hairColor);
          mat.roughness = isPowerChic ? 0.28 : 0.48;
          mat.metalness = isPowerChic ? 0.16 : 0.06;
        } else if (mName === 'Outfit') {
          mat.color.setHex(outfitColor);
          mat.roughness = outfitRough;
          mat.metalness = outfitMetal;
        } else if (mName === 'InnerShirt') {
          mat.color.setHex(innerColor);
          mat.roughness = isPowerChic ? 0.26 : 0.48;
        } else if (mName === 'Bottoms') {
          mat.color.setHex(bottomsColor);
          mat.roughness = outfitRough;
          mat.metalness = outfitMetal * 0.8;
        } else if (mName === 'Trim') {
          mat.color.setHex(trimColor);
          mat.roughness = 0.22;
          mat.metalness = 0.88;
        } else if (mName === 'Tie') {
          mat.color.setHex(tieColor);
          mat.roughness = 0.30;
          mat.metalness = 0.22;
        } else if (mName === 'Shoes') {
          mat.color.setHex(0x0b0c0e);
          mat.roughness = 0.20;
          mat.metalness = 0.30;
        } else if (mName === 'Face') {
          mat.map = faceSet.open;
          mat.transparent = true;
          mat.opacity = 1.0;
          mat.alphaTest = 0.01;
          mat.side = THREE.DoubleSide;
          mat.depthWrite = false;
          mat.roughness = 0.38;
          mat.emissive = new THREE.Color(0x111111);
          mat.color.setHex(0xffffff);
          faceMat = mat;
        }
        obj.material = mat;
      });

      root.add(modelClone);

      // Subtle glowing status floor ring around base
      const ringMat = new THREE.MeshBasicMaterial({
        color: accentColor,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: isHologram ? 0.65 : 0.32,
        depthWrite: false,
      });
      const statusRing = new THREE.Mesh(new THREE.RingGeometry(0.40, 0.50, 32), ringMat);
      statusRing.rotation.x = -Math.PI / 2;
      statusRing.position.y = 0.03;
      root.add(statusRing);

      let holoScanRing = null;
      if (isHologram) {
        holoScanRing = new THREE.Mesh(
          new THREE.TorusGeometry(0.32, 0.014, 6, 24),
          new THREE.MeshBasicMaterial({ color: accentColor, transparent: true, opacity: 0.85 })
        );
        holoScanRing.rotation.x = Math.PI / 2;
        holoScanRing.position.y = 0.9;
        root.add(holoScanRing);
      }

      return {
        root,
        isGLB: true,
        parts: {
          bodyPivot: joints.Hips || modelClone,
          baseHipsY: joints.Hips ? joints.Hips.position.y : 0.90,
          chest: joints.Chest,
          headGroup: joints.Head,
          leftArm: joints.ArmL,
          rightArm: joints.ArmR,
          leftForeArm: joints.ForeArmL,
          rightForeArm: joints.ForeArmR,
          leftLeg: joints.ThighL,
          rightLeg: joints.ThighR,
          leftShin: joints.ShinL,
          rightShin: joints.ShinR,
          statusRing,
          ringMat,
          holoScanRing,
          accentColor,
          faceMat,
          faceSet,
          nextBlinkAt: performance.now() + 1800 + Math.random() * 3800,
        },
      };
    }

    // Minimal procedural fallback ONLY while GLB finishes its ~30ms initial fetch
    const bodyPivot = new THREE.Group();
    const fallMat = isHologram
      ? new THREE.MeshStandardMaterial({ color: accentColor, emissive: accentColor, transparent: true, opacity: 0.42 })
      : new THREE.MeshStandardMaterial({ color: outfitColor, roughness: 0.45 });
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.14, 0.68, 12), fallMat);
    torso.position.y = 1.04;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), new THREE.MeshStandardMaterial({ color: skinColor }));
    head.position.y = 1.54;
    bodyPivot.add(torso, head);
    root.add(bodyPivot);
    const ringMat = new THREE.MeshBasicMaterial({ color: accentColor, side: THREE.DoubleSide, transparent: true, opacity: 0.3, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.38, 0.48, 24), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.03;
    root.add(ring);

    return {
      root,
      isGLB: false,
      parts: {
        bodyPivot,
        baseHipsY: 0,
        headGroup: head,
        statusRing: ring,
        ringMat,
        holoScanRing: null,
        accentColor,
        faceMat: null,
        faceSet: null,
      },
    };
  }

  // --- Curved Obsidian Dual-Monitor Workstation Pod (L1 & L3) ---
  function buildWorkstation3D(accentColor, isTeammate, deskTrimColor = null) {
    const g = new THREE.Group();
    const deskTopMat = new THREE.MeshStandardMaterial({
      color: isTeammate ? 0x1d2426 : 0x151b26,
      roughness: 0.34,
      metalness: 0.36,
    });
    const legMat = new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.4, metalness: 0.68 });
    const trimMat = new THREE.MeshBasicMaterial({ color: deskTrimColor || accentColor, transparent: true, opacity: 0.78 });

    const top = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.09, 1.0), deskTopMat);
    top.position.set(0, 0.78, 0);
    top.castShadow = true;
    top.receiveShadow = true;
    g.add(top);

    const trim = new THREE.Mesh(new THREE.BoxGeometry(1.96, 0.025, 0.03), trimMat);
    trim.position.set(0, 0.78, 0.505);
    g.add(trim);

    [-0.88, 0.88].forEach(lx => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.78, 0.82), legMat);
      leg.position.set(lx, 0.39, 0);
      g.add(leg);
    });

    const bezelMat = new THREE.MeshStandardMaterial({ color: 0x090b0f, roughness: 0.3, metalness: 0.7 });
    const screens = [];
    // Slightly lower dual monitors on L3 executive desks so faces & power-chic blazers stay fully visible
    [-0.44, 0.44].forEach((mx, idx) => {
      const mGroup = new THREE.Group();
      mGroup.position.set(mx, isTeammate ? 1.06 : 1.18, -0.22);
      mGroup.rotation.y = idx === 0 ? 0.16 : -0.16;
      const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.78, isTeammate ? 0.34 : 0.44, 0.04), bezelMat);
      const scrMat = new THREE.MeshStandardMaterial({
        color: 0x0b1220,
        emissive: accentColor,
        emissiveIntensity: 0.34,
        roughness: 0.2,
        metalness: 0.4,
      });
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.38), scrMat);
      scr.position.z = 0.024;
      screens.push(scr);
      const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.042, 0.38, 8), legMat);
      stand.position.set(0, -0.24, -0.02);
      mGroup.add(bezel, scr, stand);
      g.add(mGroup);
    });

    const kb = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.03, 0.19), bezelMat);
    kb.position.set(0, 0.84, 0.18);
    g.add(kb);

    const chair = buildExecutiveChair3D(isTeammate ? 0x26292e : 0x10141c);
    chair.position.set(0, 0, 0.74);
    g.add(chair);

    if (isTeammate) {
      const goldMat = new THREE.MeshStandardMaterial({ color: 0xd4af37, metalness: 0.85, roughness: 0.2 });
      const lampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.025, 0.48, 8), goldMat);
      lampStem.position.set(0.80, 1.05, -0.24);
      const lampShade = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.15, 12), new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.72 }));
      lampShade.position.set(0.80, 1.32, -0.24);
      g.add(lampStem, lampShade);
    }

    return { group: g, screens };
  }

  function buildExecutiveChair3D(leatherColor = 0x151921) {
    const chair = new THREE.Group();
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.35, metalness: 0.72 });
    const leatherMat = new THREE.MeshStandardMaterial({ color: leatherColor, roughness: 0.42, metalness: 0.12 });
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.07, 0.45), leatherMat);
    seat.position.y = 0.48;
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.52, 0.065), leatherMat);
    back.position.set(0, 0.75, 0.20);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.04, 0.44, 8), metalMat);
    stem.position.y = 0.24;
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.26, 0.04, 10), metalMat);
    base.position.y = 0.03;
    chair.add(seat, back, stem, base);
    return chair;
  }

  // --- OPTION 1: Modern Glass Executive Boardroom (Replaces Round Sci-Fi Discs!) ---
  function buildExecutiveBoardroom3D(room, roomW, roomD) {
    const g = new THREE.Group();
    const hasAlert = (room.pending_inquiries || 0) > 0;
    const isBusy = (room.running_tasks || 0) > 0;
    const accentHex = hasAlert ? 0xf59e0b : (isBusy ? 0x10b981 : 0x38bdf8);

    // Subtle executive woven rug beneath boardroom table
    const rug = new THREE.Mesh(
      new THREE.PlaneGeometry(roomW - 0.8, roomD - 0.9),
      new THREE.MeshStandardMaterial({ color: 0x111722, roughness: 0.92, metalness: 0.04 })
    );
    rug.rotation.x = -Math.PI / 2;
    rug.position.y = 0.018;
    g.add(rug);

    // Rectangular brushed dark-walnut & obsidian executive table
    const tableW = roomW * 0.62;
    const tableD = Math.min(2.15, roomD * 0.36);
    const walnutMat = new THREE.MeshStandardMaterial({ color: 0x2c2019, roughness: 0.32, metalness: 0.14 });
    const legMat = new THREE.MeshStandardMaterial({ color: 0x0b0e14, roughness: 0.35, metalness: 0.78 });

    const tableTop = new THREE.Mesh(new THREE.BoxGeometry(tableW, 0.09, tableD), walnutMat);
    tableTop.position.set(0, 0.78, 0.35);
    tableTop.castShadow = true;
    tableTop.receiveShadow = true;
    g.add(tableTop);

    // Thin illuminated obsidian center power/data channel running down the table
    const channel = new THREE.Mesh(
      new THREE.BoxGeometry(tableW - 0.6, 0.018, 0.14),
      new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: hasAlert || isBusy ? 0.75 : 0.38 })
    );
    channel.position.set(0, 0.832, 0.35);
    g.add(channel);

    // Matte-black architectural pedestal legs
    [-(tableW * 0.38), tableW * 0.38].forEach(lx => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.76, tableD * 0.62), legMat);
      leg.position.set(lx, 0.38, 0.35);
      g.add(leg);
    });

    // Partial frosted-glass meeting room partitions (left/right/back walls, open front for clear cutaway!)
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x93c5fd,
      emissive: 0x0f172a,
      emissiveIntensity: 0.2,
      transparent: true,
      opacity: 0.11,
      roughness: 0.15,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const railMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.28, metalness: 0.86 });
    const wallH = 2.45;

    const backPanel = new THREE.Mesh(new THREE.BoxGeometry(roomW, wallH, 0.05), glassMat);
    backPanel.position.set(0, wallH / 2, -roomD / 2);
    const backRail = new THREE.Mesh(new THREE.BoxGeometry(roomW, 0.05, 0.09), railMat);
    backRail.position.set(0, wallH, -roomD / 2);

    const leftPanel = new THREE.Mesh(new THREE.BoxGeometry(0.05, wallH, roomD * 0.62), glassMat);
    leftPanel.position.set(-roomW / 2, wallH / 2, -roomD * 0.19);
    const leftRail = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, roomD * 0.62), railMat);
    leftRail.position.set(-roomW / 2, wallH, -roomD * 0.19);

    const rightPanel = new THREE.Mesh(new THREE.BoxGeometry(0.05, wallH, roomD * 0.62), glassMat);
    rightPanel.position.set(roomW / 2, wallH / 2, -roomD * 0.19);
    const rightRail = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, roomD * 0.62), railMat);
    rightRail.position.set(roomW / 2, wallH, -roomD * 0.19);

    g.add(backPanel, backRail, leftPanel, leftRail, rightPanel, rightRail);

    // Sleek glowing status header strip along top rail
    const statusStrip = new THREE.Mesh(
      new THREE.BoxGeometry(roomW * 0.42, 0.04, 0.04),
      new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: 0.85 })
    );
    statusStrip.position.set(0, wallH + 0.03, -roomD / 2 + 0.04);
    g.add(statusStrip);

    // Clean perimeter border on floor
    const floorEdge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(roomW, 0.03, roomD)),
      new THREE.LineBasicMaterial({ color: accentHex, transparent: true, opacity: 0.42 })
    );
    floorEdge.position.y = 0.025;
    g.add(floorEdge);

    // Open sleek laptops & executive chairs along north & south sides of the table
    const seatsPerSide = Math.max(2, Math.floor(tableW / 1.45));
    const slots = [];
    const laptopMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.3, metalness: 0.75 });
    const lScreenMat = new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: 0.45 });

    [-1, 1].forEach(side => {
      for (let i = 0; i < seatsPerSide; i++) {
        const sx = -tableW / 2 + (tableW / (seatsPerSide + 1)) * (i + 1);
        const sz = 0.35 + side * (tableD / 2 + 0.68);
        const ch = buildExecutiveChair3D(0x141821);
        ch.position.set(sx, 0, sz);
        ch.rotation.y = side > 0 ? 0 : Math.PI;
        g.add(ch);

        // Minimalist open laptop on table directly in front of each seat
        const lz = 0.35 + side * (tableD * 0.28);
        const base = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.015, 0.26), laptopMat);
        base.position.set(sx, 0.84, lz);
        const lid = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.24, 0.014), laptopMat);
        lid.position.set(sx, 0.95, lz - side * 0.12);
        lid.rotation.x = side * 0.24;
        const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.20), lScreenMat);
        scr.position.set(0, 0, side > 0 ? 0.01 : -0.01);
        if (side < 0) scr.rotation.y = Math.PI;
        lid.add(scr);
        g.add(base, lid);

        slots.push({
          dx: sx,
          dz: sz,
          rotY: side > 0 ? Math.PI : 0, // face table center
          seatSide: side,
        });
      }
    });

    return { group: g, slots, accentHex, centerOffsetZ: 0.35 };
  }

  // --- OPTION 2: Shared Giant Panoramic Widescreen Wall (Shows Parallel War Rooms Side-by-Side!) ---
  function createPanoramicWall3D(width = 18.6, height = 3.25) {
    const cvs = document.createElement('canvas');
    cvs.width = 1536;
    cvs.height = 280;
    const ctx = cvs.getContext('2d');
    const tex = new THREE.CanvasTexture(cvs);
    tex.anisotropy = 4;

    const g = new THREE.Group();
    const bezel = new THREE.Mesh(
      new THREE.BoxGeometry(width + 0.24, height + 0.22, 0.14),
      new THREE.MeshStandardMaterial({ color: 0x0b0e14, roughness: 0.28, metalness: 0.82 })
    );
    const frameRim = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(width + 0.28, height + 0.26, 0.16)),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.5 })
    );
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ map: tex })
    );
    screen.position.z = 0.08;

    // Two slim wall support struts descending to L2 deck
    [-width * 0.34, width * 0.34].forEach(sx => {
      const strut = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.9, 0.12),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.8, roughness: 0.3 })
      );
      strut.position.set(sx, -(height / 2 + 0.45), -0.02);
      g.add(strut);
    });

    g.add(bezel, frameRim, screen);
    state.panoramicWall = { group: g, canvas: cvs, ctx, tex };
    return g;
  }

  function updatePanoramicWallCanvas(warRooms, teammateLinks) {
    const pw = state.panoramicWall;
    if (!pw || !pw.ctx) return;
    const c = pw.ctx;
    const W = pw.canvas.width;
    const H = pw.canvas.height;

    c.fillStyle = '#070a10';
    c.fillRect(0, 0, W, H);

    // Subtle top header bar
    c.fillStyle = '#0d1320';
    c.fillRect(0, 0, W, 38);
    c.fillStyle = '#38bdf8';
    c.font = 'bold 16px monospace';
    c.fillText('L2  //  PARALLEL WAR ROOM OPERATIONS MONITOR', 24, 25);
    c.fillStyle = '#64748b';
    c.font = '14px monospace';
    const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    c.fillText(`${warRooms.length} ACTIVE ROOMS  •  ${(teammateLinks || []).length} WA BRIDGES  •  ${ts}`, W - 470, 25);

    const cols = Math.min(4, Math.max(1, warRooms.length));
    const pad = 18;
    const cardW = (W - pad * (cols + 1)) / cols;
    const cardY = 54;
    const cardH = H - 70;

    warRooms.slice(0, cols).forEach((rm, idx) => {
      const cx = pad + idx * (cardW + pad);
      const hasAlert = (rm.pending_inquiries || 0) > 0;
      const isBusy = (rm.running_tasks || 0) > 0 || state.activeSpeakers.has(rm.id);
      const accent = hasAlert ? '#f59e0b' : (isBusy ? '#10b981' : '#38bdf8');
      const link = (teammateLinks || []).find(l => l.room_id === rm.id);

      // Card surface
      c.fillStyle = '#0d121d';
      c.fillRect(cx, cardY, cardW, cardH);
      c.strokeStyle = hasAlert ? 'rgba(245,158,11,0.55)' : (isBusy ? 'rgba(16,185,129,0.55)' : 'rgba(56,189,248,0.28)');
      c.lineWidth = 2;
      c.strokeRect(cx, cardY, cardW, cardH);

      // Accent top strip
      c.fillStyle = accent;
      c.fillRect(cx, cardY, cardW, 4);

      // Room Title
      const shortName = String(rm.name || rm.id).replace(/^War Room:\s*/i, '').slice(0, 24);
      c.fillStyle = '#f8fafc';
      c.font = 'bold 21px sans-serif';
      c.fillText(shortName, cx + 16, cardY + 34);

      // Status Pill text
      const stTxt = hasAlert ? `● ${rm.pending_inquiries} AWAITING @USER` : (isBusy ? '● ACTIVE TURN / RUN' : '● STANDBY');
      c.fillStyle = accent;
      c.font = 'bold 13px monospace';
      c.fillText(stTxt, cx + 16, cardY + 58);

      // Parallel metrics row
      c.fillStyle = '#94a3b8';
      c.font = '13px monospace';
      const pCount = (rm.participants || []).length;
      c.fillText(`${pCount} AGENTS   •   ${rm.schedule_count || 0} SCHED`, cx + 16, cardY + 84);

      // Mini progress / load bar
      c.fillStyle = '#1a2232';
      c.fillRect(cx + 16, cardY + 98, cardW - 32, 10);
      const fillFrac = hasAlert ? 0.72 : (isBusy ? 0.88 : Math.min(0.45, 0.14 + pCount * 0.05));
      c.fillStyle = accent;
      c.fillRect(cx + 16, cardY + 98, (cardW - 32) * fillFrac, 10);

      // Last activity snippet (strip XML tags/markdown cleanly)
      const cleanSnip = String(rm.last_snippet || '').replace(/<\/?[a-zA-Z0-9_-]+[^>]*>/g, ' ').replace(/[`*_#]+/g, '').replace(/\s+/g, ' ').trim();
      const snip = cleanSnip
        ? `${rm.last_sender ? rm.last_sender + ': ' : ''}${cleanSnip}`.slice(0, 44)
        : 'Ready for multi-agent dispatch...';
      c.fillStyle = '#cbd5e1';
      c.font = '13px monospace';
      c.fillText(snip, cx + 16, cardY + 138);

      // Bridge link badge on wall!
      if (link) {
        c.fillStyle = 'rgba(16, 185, 129, 0.16)';
        c.fillRect(cx + 16, cardY + cardH - 42, cardW - 32, 28);
        c.strokeStyle = 'rgba(52, 211, 153, 0.55)';
        c.lineWidth = 1.5;
        c.strokeRect(cx + 16, cardY + cardH - 42, cardW - 32, 28);
        c.fillStyle = '#6ee7b7';
        c.font = 'bold 12px monospace';
        c.fillText(`↗ BRIDGE: ${link.teammate_name.toUpperCase()} (${link.kind.toUpperCase()})`, cx + 26, cardY + cardH - 23);
      } else {
        c.fillStyle = '#475569';
        c.font = '12px monospace';
        const partsStr = (rm.participants || []).slice(0, 4).join(', ');
        c.fillText(partsStr || 'Open room', cx + 16, cardY + cardH - 22);
      }
    });

    pw.tex.needsUpdate = true;
  }

  // --- User Commander 3D Hologram Bust (Uses Real Sculpted Human GLB + Expressive Face!) ---
  function buildCommanderHologramBust3D(operatorName) {
    const g = new THREE.Group();
    g.position.set(-0.4, LEVEL_Y.L2 + 3.25, -1.6);

    const headGroup = new THREE.Group();
    let jawBar = null;

    if (state.glbTemplates.male) {
      const bust = state.glbTemplates.male.clone(true);
      bust.scale.set(1.65, 1.65, 1.65);
      bust.position.y = -2.15; // Center upper chest/shoulders/head nicely above L2
      const faceSet = getFaceTextureSet({
        name: operatorName || 'Commander',
        isFemale: false,
        isPowerChic: false,
        seed: hashString(operatorName || 'Commander'),
        glasses: false,
        stubble: true,
        hairColorHex: '#38bdf8',
      });
      bust.traverse(obj => {
        if (obj.name && (obj.name.startsWith('Bottoms_') || obj.name.startsWith('Shoes_') || obj.name.startsWith('Legs_') || obj.name === 'Joint_ThighL' || obj.name === 'Joint_ThighR' || obj.name === 'Trim_Belt' || obj.name === 'Trim_Buckle')) {
          obj.visible = false;
          return;
        }
        if (!obj.isMesh || !obj.material) return;
        const mName = obj.material.name || '';
        if (mName === 'Face') {
          obj.material = new THREE.MeshBasicMaterial({
            map: faceSet.open,
            transparent: true,
            opacity: 0.92,
            alphaTest: 0.01,
            side: THREE.DoubleSide,
            depthWrite: false,
            color: 0xe0f2fe,
          });
        } else {
          obj.material = new THREE.MeshStandardMaterial({
            color: mName === 'Hair' ? 0x0ea5e9 : 0x38bdf8,
            emissive: mName === 'Trim' || mName === 'Tie' ? 0xfcd34d : 0x0284c7,
            emissiveIntensity: 0.72,
            transparent: true,
            opacity: mName === 'Skin' ? 0.62 : 0.42,
            roughness: 0.25,
            metalness: 0.2,
            depthWrite: false,
          });
        }
      });
      headGroup.add(bust);
    } else {
      // Fallback sculpted minimal bust if GLB still loading
      const holoMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 0.8, transparent: true, opacity: 0.48, depthWrite: false });
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.45, 18, 14), holoMat);
      head.scale.set(0.86, 1.08, 0.92);
      const shoulders = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.85, 0.7, 16), holoMat);
      shoulders.scale.set(1.15, 1, 0.58);
      shoulders.position.y = -0.82;
      headGroup.add(head, shoulders);
    }
    g.add(headGroup);

    const scanRings = [];
    for (let i = 0; i < 2; i++) {
      const sr = new THREE.Mesh(
        new THREE.TorusGeometry(0.95 + i * 0.22, 0.016, 6, 36),
        new THREE.MeshBasicMaterial({ color: i === 1 ? 0xfcd34d : 0x38bdf8, transparent: true, opacity: 0.62 })
      );
      sr.rotation.x = Math.PI / 2;
      sr.position.y = -0.6 + i * 0.75;
      g.add(sr);
      scanRings.push(sr);
    }

    const pulseRing = new THREE.Mesh(
      new THREE.RingGeometry(1.1, 1.32, 48),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false })
    );
    pulseRing.rotation.x = -Math.PI / 2;
    pulseRing.position.y = -3.18;
    g.add(pulseRing);

    const labelEl = createLabelElement(
      'floor3d-commander-badge',
      `<span class="w-2 h-2 rounded-full bg-amber-300 animate-pulse"></span>
       <span>COMMANDER · ${escapeHtml3D(String(operatorName || 'OPERATOR').toUpperCase())}</span>`,
      null
    );
    labelEl.style.display = 'none';

    g.visible = false;
    state.commanderHolo = { group: g, headGroup, jawBar, scanRings, pulseRing, labelEl, active: false };
    return g;
  }

  // --- Async & GPU Compute Bay (Back-Right of L1) ---
  function buildComputeBay3D(activeTaskCount) {
    const g = new THREE.Group();
    const rackMat = new THREE.MeshStandardMaterial({ color: 0x0e131d, roughness: 0.35, metalness: 0.75 });
    const leds = [];
    for (let r = 0; r < 3; r++) {
      const rx = (r - 1) * 1.35;
      const cabinet = new THREE.Mesh(new THREE.BoxGeometry(1.05, 2.5, 0.92), rackMat);
      cabinet.position.set(rx, 1.25, 0);
      cabinet.castShadow = true;
      g.add(cabinet);
      for (let b = 0; b < 6; b++) {
        const active = b < Math.max(1, activeTaskCount * 2);
        const led = new THREE.Mesh(
          new THREE.BoxGeometry(0.72, 0.055, 0.04),
          new THREE.MeshBasicMaterial({ color: active ? (r === 1 ? 0x10b981 : 0x38bdf8) : 0x1e293b })
        );
        led.position.set(rx, 0.45 + b * 0.34, 0.47);
        led.userData.baseActive = active;
        led.userData.phase = r * 1.7 + b * 0.6;
        g.add(led);
        leds.push(led);
      }
    }
    const border = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(4.4, 0.04, 1.9)),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.35 })
    );
    border.position.set(0, 0.03, 0);
    g.add(border);
    return { group: g, leds };
  }

  // --- Architectural Glass Deck Builder ---
  function buildGlassDeck3D(width, depth, rimColor, glassTint, railHeight = 0.8, goldTrim = false) {
    const g = new THREE.Group();
    const deck = new THREE.Mesh(
      new THREE.BoxGeometry(width, 0.22, depth),
      new THREE.MeshStandardMaterial({ color: glassTint, roughness: 0.18, metalness: 0.35, transparent: true, opacity: 0.44, depthWrite: false })
    );
    deck.position.y = -0.11;
    g.add(deck);

    const pts = [];
    for (let x = -width / 2; x <= width / 2 + 0.01; x += 2.0) {
      pts.push(new THREE.Vector3(x, 0.01, -depth / 2), new THREE.Vector3(x, 0.01, depth / 2));
    }
    for (let z = -depth / 2; z <= depth / 2 + 0.01; z += 2.0) {
      pts.push(new THREE.Vector3(-width / 2, 0.01, z), new THREE.Vector3(width / 2, 0.01, z));
    }
    g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: rimColor, transparent: true, opacity: 0.13 })));

    const rim = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(width + 0.04, 0.24, depth + 0.04)),
      new THREE.LineBasicMaterial({ color: rimColor, transparent: true, opacity: 0.62 })
    );
    rim.position.y = -0.11;
    g.add(rim);

    const railGlassMat = new THREE.MeshStandardMaterial({ color: rimColor, emissive: glassTint, emissiveIntensity: 0.18, transparent: true, opacity: 0.11, roughness: 0.15, side: THREE.DoubleSide, depthWrite: false });
    const railMetalMat = new THREE.MeshStandardMaterial({ color: goldTrim ? 0xd4af37 : 0x334155, metalness: 0.82, roughness: 0.24 });

    const backGlass = new THREE.Mesh(new THREE.BoxGeometry(width, railHeight, 0.05), railGlassMat);
    backGlass.position.set(0, railHeight / 2, -depth / 2);
    const backRail = new THREE.Mesh(new THREE.BoxGeometry(width, 0.04, 0.08), railMetalMat);
    backRail.position.set(0, railHeight, -depth / 2);
    const leftGlass = new THREE.Mesh(new THREE.BoxGeometry(0.05, railHeight, depth), railGlassMat);
    leftGlass.position.set(-width / 2, railHeight / 2, 0);
    const leftRail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.04, depth), railMetalMat);
    leftRail.position.set(-width / 2, railHeight, 0);
    g.add(backGlass, backRail, leftGlass, leftRail);
    return g;
  }

  function buildTowerStructure3D(hasL3, palette) {
    const g = new THREE.Group();
    state.elevatorRings = [];
    const colMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.8 });
    const goldColMat = new THREE.MeshStandardMaterial({ color: 0x927229, roughness: 0.3, metalness: 0.82 });

    [[-10.2, -6.3], [9.4, -6.3], [-10.2, 6.3], [9.4, 6.3]].forEach(([cx, cz]) => {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, LEVEL_Y.L2, 10), colMat);
      col.position.set(cx, LEVEL_Y.L2 / 2, cz);
      g.add(col);
    });

    if (hasL3) {
      // Architectural cantilevered support columns along perimeter edges ONLY (never inside L2 boardroom tables!)
      const l3H = LEVEL_Y.L3 - LEVEL_Y.L2;
      [[-0.3, -5.85], [9.3, -5.85], [9.3, 3.1]].forEach(([cx, cz]) => {
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, l3H, 10), goldColMat);
        col.position.set(cx, LEVEL_Y.L2 + l3H / 2, cz);
        g.add(col);
      });
    }

    const shaftH = hasL3 ? (LEVEL_Y.L3 + 1.8) : (LEVEL_Y.L2 + 1.8);
    const sx = 10.6, sz = 5.4;
    const shaftGlass = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, shaftH, 1.5),
      new THREE.MeshStandardMaterial({ color: palette.rimColor, transparent: true, opacity: 0.08, roughness: 0.15, depthWrite: false })
    );
    shaftGlass.position.set(sx, shaftH / 2, sz);
    const shaftEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.52, shaftH, 1.52)),
      new THREE.LineBasicMaterial({ color: palette.rimColor, transparent: true, opacity: 0.42 })
    );
    shaftEdges.position.copy(shaftGlass.position);
    g.add(shaftGlass, shaftEdges);

    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.52, 0.028, 6, 24),
        new THREE.MeshBasicMaterial({ color: palette.rimColor, transparent: true, opacity: 0.78 })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(sx, (i / 3) * shaftH, sz);
      ring.userData.shaftH = shaftH;
      ring.userData.phase = i / 3;
      g.add(ring);
      state.elevatorRings.push(ring);
    }
    return g;
  }

  function buildFleetZoneBorder3D(width, depth, colorHex) {
    const g = new THREE.Group();
    const tintedCarpet = new THREE.Color(0x0d131f).lerp(new THREE.Color(colorHex), 0.14);
    const pad = new THREE.Mesh(
      new THREE.PlaneGeometry(width, depth),
      new THREE.MeshStandardMaterial({ color: tintedCarpet, roughness: 0.85, metalness: 0.08 })
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.016;
    pad.receiveShadow = true;
    g.add(pad);

    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(width, 0.04, depth)),
      new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.58 })
    );
    outline.position.y = 0.028;
    g.add(outline);

    const divGlass = new THREE.Mesh(
      new THREE.BoxGeometry(width, 0.72, 0.05),
      new THREE.MeshStandardMaterial({ color: colorHex, emissive: colorHex, emissiveIntensity: 0.12, transparent: true, opacity: 0.14, roughness: 0.2, depthWrite: false })
    );
    divGlass.position.set(0, 0.36, -depth / 2);
    const divRail = new THREE.Mesh(new THREE.BoxGeometry(width, 0.035, 0.07), new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.65 }));
    divRail.position.set(0, 0.73, -depth / 2);
    g.add(divGlass, divRail);
    return g;
  }

  function buildBreakLounge3D() {
    const g = new THREE.Group();
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x161d29, roughness: 0.4, metalness: 0.5 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.3, metalness: 0.75 });
    const counter = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.92, 0.72), darkMat);
    counter.position.set(0, 0.46, 0);
    const coolerBase = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.96, 0.42), metalMat);
    coolerBase.position.set(-0.68, 0.48, 0);
    const jug = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.17, 0.46, 14),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.35, transparent: true, opacity: 0.7 })
    );
    jug.position.set(-0.68, 1.19, 0);
    const espresso = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.38, 0.36), metalMat);
    espresso.position.set(0.42, 1.11, -0.05);
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 0.04), new THREE.MeshBasicMaterial({ color: 0xf59e0b }));
    led.position.set(0.42, 1.16, 0.14);
    g.add(counter, coolerBase, jug, espresso, led);
    return g;
  }

  function spawnCollaborationBeam(fromPos, toPos, colorHex = 0x38bdf8, durationMs = 4500) {
    if (!state.beamGroup || !fromPos || !toPos) return;
    const p0 = new THREE.Vector3(fromPos.x, (fromPos.y || 0) + 1.25, fromPos.z);
    const p2 = new THREE.Vector3(toPos.x, (toPos.y || 0) + 1.35, toPos.z);
    const dist = p0.distanceTo(p2);
    if (dist < 0.35) return;
    const mid = p0.clone().lerp(p2, 0.5);
    mid.y += Math.min(3.2, Math.max(1.0, dist * 0.24));
    const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
    const mesh = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 26, 0.036, 6, false),
      new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.75, depthWrite: false })
    );
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    state.beamGroup.add(mesh, dot);
    state.activeBeams.push({ mesh, dot, curve, createdAt: performance.now(), duration: durationMs });
  }

  function createLabelElement(className, html, onClick, onDblClick) {
    const el = document.createElement('div');
    el.className = className;
    el.innerHTML = html;
    if (onClick) el.addEventListener('click', (ev) => { ev.stopPropagation(); onClick(ev); });
    if (onDblClick) el.addEventListener('dblclick', (ev) => { ev.stopPropagation(); onDblClick(ev); });
    if (state.labelsEl) state.labelsEl.appendChild(el);
    return el;
  }

  function clearLevelGroups() {
    ['L1', 'L2', 'L3', 'structure'].forEach(k => {
      const grp = state.levelGroups[k];
      if (!grp) return;
      while (grp.children.length > 0) grp.remove(grp.children[0]);
    });
    if (state.labelsEl) state.labelsEl.innerHTML = '';
    state.entities.clear();
    state.holograms.clear();
    state.roomPods.clear();
    state.fleetZones = [];
    state.levelBadges = [];
    state.bridgeConduits = [];
    state.panoramicWall = null;
    state.commanderHolo = null;
    state.computeBay = null;
  }

  // --- Normalize Telemetry ---
  function getNormalizedSceneModel() {
    const tel = state.telemetry;
    const currentKey = (typeof currentInstanceKey !== 'undefined' && currentInstanceKey) ? currentInstanceKey : 'default';

    let fleets = [];
    let warRooms = [];
    let bgTasks = [];
    let teammates = [];
    let teammateLinks = [];
    let hasTeammates = false;

    if (tel && Array.isArray(tel.fleets)) {
      fleets = tel.fleets.map(f => ({
        key: f.key,
        label: f.label || f.key,
        linux_user: f.linux_user || f.key,
        is_online: f.is_online,
        agents: Array.isArray(f.agents) ? f.agents.slice() : [],
      }));
      warRooms = Array.isArray(tel.war_rooms) ? tel.war_rooms.slice() : [];
      bgTasks = Array.isArray(tel.bg_tasks) ? tel.bg_tasks.slice() : [];
      hasTeammates = Boolean(tel.has_teammates);
      teammates = hasTeammates && Array.isArray(tel.teammates) ? tel.teammates.slice() : [];
      teammateLinks = hasTeammates && Array.isArray(tel.teammate_links) ? tel.teammate_links.slice() : [];
      if (tel.operator_name) state.operatorName = tel.operator_name;
    } else {
      const localAgents = (typeof agents !== 'undefined' && Array.isArray(agents)) ? agents : [];
      fleets = [{
        key: currentKey,
        label: currentKey,
        linux_user: currentKey,
        is_online: true,
        agents: localAgents.map(a => ({
          id: a.id || (a.name || '').toLowerCase(),
          name: a.name,
          role: a.role || 'Specialist Agent',
          engine: (a.engine || 'hermes').toLowerCase(),
          model: a.model || '',
          color: a.color || '#38bdf8',
          fleet: currentKey,
          state: a.isLiveActive ? 'working' : (a.state || 'idle'),
          action: a.dialogue || '',
          workspace_dir: a.workspace_dir || '',
        })),
      }];
      warRooms = [{ id: 'general', name: 'War Room: General', is_default: true, participants: localAgents.map(a => a.name), pending_inquiries: 0, running_tasks: 0, schedule_count: 0, last_activity: 0 }];
    }

    const allNonEmptyFleets = fleets.filter(f => f.agents.length > 0);
    let visibleFleets = allNonEmptyFleets;
    if (state.fleetFilter === 'current') {
      const onlyCurrent = visibleFleets.filter(f => f.key === currentKey);
      if (onlyCurrent.length > 0) visibleFleets = onlyCurrent;
    } else if (state.fleetFilter && state.fleetFilter !== 'all') {
      const matched = visibleFleets.filter(f => f.key === state.fleetFilter);
      if (matched.length > 0) visibleFleets = matched;
    }
    if (visibleFleets.length === 0 && fleets.length > 0) visibleFleets = [fleets[0]];

    // Prioritize active/alerting/bridged War Rooms on L2 boardrooms (2–3 rooms cleanly) + up to 4 on Panoramic Wall
    const linkedRoomIds = new Set(teammateLinks.map(l => l.room_id));
    const sortedRooms = warRooms.slice().sort((a, b) => {
      const sa = (state.activeSpeakers.has(a.id) ? 1000 : 0) + (a.running_tasks || 0) * 120 + (a.pending_inquiries || 0) * 90 + (linkedRoomIds.has(a.id) ? 60 : 0);
      const sb = (state.activeSpeakers.has(b.id) ? 1000 : 0) + (b.running_tasks || 0) * 120 + (b.pending_inquiries || 0) * 90 + (linkedRoomIds.has(b.id) ? 60 : 0);
      if (sa !== sb) return sb - sa;
      return (b.last_activity || 0) - (a.last_activity || 0);
    });
    const urgentOrLinked = sortedRooms.filter(r =>
      state.activeSpeakers.has(r.id) || (r.running_tasks || 0) > 0 || (r.pending_inquiries || 0) > 0 || linkedRoomIds.has(r.id)
    );
    const boardroomRooms = urgentOrLinked.length > 0 ? urgentOrLinked.slice(0, 3) : sortedRooms.slice(0, 2);
    if (boardroomRooms.length === 0) {
      boardroomRooms.push({ id: 'general', name: 'War Room: General', is_default: true, participants: [], pending_inquiries: 0, running_tasks: 0, schedule_count: 0, last_activity: 0 });
    }
    const wallRooms = sortedRooms.slice(0, 4);

    const agentRoomsMap = new Map();
    boardroomRooms.forEach(r => {
      (r.participants || []).forEach(pName => {
        const k = String(pName).toLowerCase();
        if (!agentRoomsMap.has(k)) agentRoomsMap.set(k, []);
        if (!agentRoomsMap.get(k).some(x => x.id === r.id)) agentRoomsMap.get(k).push(r);
      });
    });

    return {
      fleets: visibleFleets,
      allFleets: allNonEmptyFleets,
      allFleetsCount: allNonEmptyFleets.length,
      warRooms: boardroomRooms,
      wallRooms,
      totalWarRoomsCount: warRooms.length,
      bgTasks,
      hasTeammates,
      teammates,
      teammateLinks,
      agentRoomsMap,
    };
  }

  // --- Rebuild Complete Multi-Level Glass Command Building ---
  function rebuildSceneFromTelemetry() {
    if (!state.initialized) return;
    const model = getNormalizedSceneModel();
    const palette = THEME_PALETTES[typeof activeFloorTheme !== 'undefined' && THEME_PALETTES[activeFloorTheme] ? activeFloorTheme : 'obsidian'] || THEME_PALETTES.obsidian;
    clearLevelGroups();

    state.hasLevel3 = Boolean(model.hasTeammates && model.teammates.length > 0);
    updateLevelSwitcherUI();

    const filterSel = document.getElementById('select-floor-fleet-filter');
    if (filterSel) {
      const prevVal = state.fleetFilter || 'all';
      filterSel.innerHTML = [
        `<option value="all" class="bg-[#11141b]">All Fleets (${Math.max(1, model.allFleetsCount)})</option>`,
        `<option value="current" class="bg-[#11141b]">Current Fleet Only</option>`,
        ...(model.allFleets || []).map(fl => {
          const uTag = (fl.linux_user && fl.linux_user !== fl.label) ? ` · @${fl.linux_user}` : '';
          return `<option value="${escapeHtml3D(fl.key)}" class="bg-[#11141b]">${escapeHtml3D(fl.label)}${escapeHtml3D(uTag)} (${fl.agents.length})</option>`;
        }),
      ].join('');
      filterSel.value = prevVal;
    }

    state.levelGroups.structure.add(buildTowerStructure3D(state.hasLevel3, palette));

    // ==================================================================
    // LEVEL 1: OPERATIONS GROUND — FLEETS, COFFEE LOUNGE & COMPUTE BAY
    // ==================================================================
    const L1 = state.levelGroups.L1;
    if (state.floorTexture) state.floorTexture.dispose();
    state.floorTexture = createFloorTexture(palette);
    const l1FloorMat = new THREE.MeshStandardMaterial({ map: state.floorTexture, roughness: 0.72, metalness: 0.18 });
    const l1SideMat = new THREE.MeshStandardMaterial({ color: palette.slabSide, roughness: 0.55, metalness: 0.4 });
    const l1Slab = new THREE.Mesh(
      new THREE.BoxGeometry(24.4, 0.55, 16.4),
      [l1SideMat, l1SideMat, l1FloorMat, l1SideMat, l1SideMat, l1SideMat]
    );
    l1Slab.position.set(0, -0.275, 0);
    l1Slab.receiveShadow = true;
    L1.add(l1Slab);

    const l1Rim = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(24.44, 0.57, 16.44)),
      new THREE.LineBasicMaterial({ color: palette.rimColor, transparent: true, opacity: 0.42 })
    );
    l1Rim.position.copy(l1Slab.position);
    L1.add(l1Rim);

    const l1Badge = createLabelElement(
      'floor3d-level-badge',
      `<span class="font-bold text-sky-300">L1</span><span>OPERATIONS · ${model.fleets.reduce((s, f) => s + f.agents.length, 0)} AGENTS</span>`,
      () => setActiveLevel('L1')
    );
    state.levelBadges.push({ level: 'L1', pos: new THREE.Vector3(12.2, 0.7, 2.2), labelEl: l1Badge });

    const fleetPalette = [0x38bdf8, 0xa78bfa, 0x10b981, 0xf59e0b, 0xfb7185, 0x60a5fa];
    const fleetPaletteHex = ['#38bdf8', '#a78bfa', '#10b981', '#f59e0b', '#fb7185', '#60a5fa'];
    const cellW = 2.72, cellD = 2.68;
    const wingLeftX = -11.3, wingMaxW = 17.2;
    let shelfX = wingLeftX, shelfZ = -7.0, shelfRowD = 0;

    model.fleets.forEach((fleet) => {
      const fAgents = fleet.agents || [];
      const cols = Math.min(3, Math.max(1, fAgents.length));
      const rows = Math.max(1, Math.ceil(fAgents.length / cols));
      const zoneW = cols * cellW + 0.75;
      const zoneD = rows * cellD + 0.75;
      if (shelfX > wingLeftX && (shelfX + zoneW) > (wingLeftX + wingMaxW + 0.2)) {
        shelfX = wingLeftX; shelfZ += shelfRowD + 0.9; shelfRowD = 0;
      }
      const zoneCenterX = shelfX + zoneW / 2;
      const zoneCenterZ = shelfZ + zoneD / 2;
      const colorIdx = hashString(fleet.key) % fleetPalette.length;
      const zoneColor = fleetPalette[colorIdx];
      const zoneColorHex = fleetPaletteHex[colorIdx];
      shelfX += zoneW + 0.75;
      shelfRowD = Math.max(shelfRowD, zoneD);

      const zoneBorder = buildFleetZoneBorder3D(zoneW, zoneD, zoneColor);
      zoneBorder.position.set(zoneCenterX, 0, zoneCenterZ);
      L1.add(zoneBorder);

      const userSuffix = (fleet.linux_user && fleet.linux_user !== fleet.label) ? ` · @${fleet.linux_user}` : '';
      const zoneLabel = createLabelElement(
        'floor3d-zone-label',
        `<span class="w-2 h-2 rounded-sm shrink-0" style="background:${zoneColorHex}"></span>
         <span style="color:${zoneColorHex}">${escapeHtml3D(String(fleet.label || fleet.key).toUpperCase())}</span>
         <span class="text-slate-500">${escapeHtml3D(userSuffix)}</span>`,
        () => { setActiveLevel('L1'); flyCameraTo(zoneCenterX, 0.8, zoneCenterZ, 15); }
      );
      state.fleetZones.push({ key: fleet.key, label: fleet.label, level: 'L1', pos: new THREE.Vector3(zoneCenterX, 0.12, zoneCenterZ + zoneD / 2 + 0.28), labelEl: zoneLabel });

      fAgents.forEach((ag, aIdx) => {
        const col = aIdx % cols;
        const row = Math.floor(aIdx / cols);
        const deskX = (zoneCenterX - zoneW / 2) + 0.38 + (col + 0.5) * cellW;
        const deskZ = (zoneCenterZ - zoneD / 2) + 0.38 + (row + 0.5) * cellD;
        const engineKey = String(ag.engine || 'hermes').toLowerCase();
        const accentColor = ENGINE_COLORS[engineKey] || ENGINE_COLORS.default;
        const ws = buildWorkstation3D(accentColor, false, zoneColor);
        ws.group.position.set(deskX, 0, deskZ);
        L1.add(ws.group);

        const human = buildHumanSpecialist3D({
          name: ag.name,
          role: ag.role || '',
          engine: engineKey,
          isTeammate: false,
          isHologram: false,
          accentHex: ag.color || ENGINE_HEX[engineKey],
        });

        const agentKey = String(ag.name || ag.id).toLowerCase();
        const memberRooms = model.agentRoomsMap.get(agentKey) || [];
        const seatPos = new THREE.Vector3(deskX, LEVEL_Y.L1, deskZ + 0.72);
        human.root.position.copy(seatPos);
        human.root.rotation.y = Math.PI;
        human.root.userData = { entityType: 'agent', entityKey: agentKey, level: 'L1' };
        L1.add(human.root);

        const engHex = ENGINE_HEX[engineKey] || '#38bdf8';
        const multiBadge = memberRooms.length >= 2
          ? `<span class="floor3d-meta px-1 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 text-[8px] font-mono">${memberRooms.length}R</span>`
          : '';
        const labelEl = createLabelElement(
          'floor3d-label floor3d-agent-label',
          `<span class="w-1 h-3 rounded-full shrink-0" style="background:${zoneColorHex}"></span>
           <span class="floor3d-dot w-1.5 h-1.5 rounded-full ${ag.state === 'working' ? 'bg-emerald-400 animate-pulse' : 'bg-sky-400'}"></span>
           <span class="font-medium text-white">${escapeHtml3D(ag.name)}</span>
           <span class="floor3d-meta text-[8px] font-mono px-1 rounded" style="background:${engHex}22;color:${engHex};border:1px solid ${engHex}44">${escapeHtml3D(engineKey.toUpperCase())}</span>
           ${multiBadge}
           <span class="floor3d-bubble hidden text-[8.5px] text-cyan-200 max-w-[140px] truncate ml-1 border-l border-cyan-500/40 pl-1.5"></span>`,
          () => selectEntity3D(agentKey),
          () => { setActiveLevel('L1'); flyCameraTo(seatPos.x, seatPos.y + 1.1, seatPos.z, 10.5); }
        );

        state.entities.set(agentKey, {
          type: 'agent',
          level: 'L1',
          currentLevel: 'L1',
          key: agentKey,
          data: ag,
          fleetKey: fleet.key,
          fleetLabel: fleet.label || fleet.key,
          linuxUser: fleet.linux_user || fleet.key,
          fleetColorHex: zoneColorHex,
          memberRooms,
          group: human.root,
          isGLB: human.isGLB,
          parts: human.parts,
          screens: ws.screens,
          homePos: seatPos.clone(),
          homeRotY: Math.PI,
          curPos: seatPos.clone(),
          targetPos: seatPos.clone(),
          targetRotY: Math.PI,
          labelEl,
          workingSince: ag.state === 'working' ? performance.now() : 0,
        });
      });
    });

    const lounge = buildBreakLounge3D();
    lounge.position.set(8.6, LEVEL_Y.L1, 1.4);
    L1.add(lounge);

    const bayPos = new THREE.Vector3(8.8, LEVEL_Y.L1, -4.4);
    const bay = buildComputeBay3D(model.bgTasks.length);
    bay.group.position.copy(bayPos);
    bay.group.userData = { entityType: 'compute_bay', entityKey: 'compute_bay', level: 'L1' };
    L1.add(bay.group);
    const bayLabel = createLabelElement(
      'floor3d-zone-label',
      `<span class="w-1.5 h-1.5 rounded-full ${model.bgTasks.length > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-sky-400/70'}"></span>
       <span>ASYNC BAY · ${model.bgTasks.length > 0 ? `${model.bgTasks.length} RUN` : 'READY'}</span>`,
      () => openComputeBayInspector3D(model.bgTasks),
      () => { setActiveLevel('L1'); flyCameraTo(bayPos.x, 1.2, bayPos.z, 12); }
    );
    state.computeBay = { group: bay.group, leds: bay.leds, pos: bayPos, level: 'L1', labelEl: bayLabel, tasks: model.bgTasks };

    // ==================================================================
    // LEVEL 2: HYBRID GLASS EXECUTIVE BOARDROOMS + PANORAMIC WALL
    // ==================================================================
    const L2 = state.levelGroups.L2;
    const l2Deck = buildGlassDeck3D(20.0, 12.8, 0x38bdf8, palette.glassColor, 0.85, false);
    l2Deck.position.set(-0.4, LEVEL_Y.L2, 0);
    L2.add(l2Deck);

    // Option 2: Giant shared panoramic parallel War Rooms wall along the back edge of L2!
    const panoWall = createPanoramicWall3D(18.6, 3.1);
    panoWall.position.set(-0.4, LEVEL_Y.L2 + 2.15, -5.85);
    L2.add(panoWall);
    updatePanoramicWallCanvas(model.wallRooms, model.teammateLinks);

    const extraRoomsNote = model.totalWarRoomsCount > model.warRooms.length
      ? ` (+${model.totalWarRoomsCount - model.warRooms.length})`
      : '';
    const l2Badge = createLabelElement(
      'floor3d-level-badge',
      `<span class="font-bold text-cyan-300">L2</span><span>BOARDROOMS · ${model.warRooms.length} ACTIVE${extraRoomsNote}</span>`,
      () => setActiveLevel('L2')
    );
    state.levelBadges.push({ level: 'L2', pos: new THREE.Vector3(10.6, LEVEL_Y.L2 + 0.7, 2.2), labelEl: l2Badge });

    // Option 1: Modern Frosted-Glass Executive Boardrooms in front of the Panoramic Wall
    const nRooms = model.warRooms.length;
    const brW = nRooms >= 3 ? 5.6 : 7.8;
    const brD = 6.2;
    const gap = 0.85;
    const totalW = nRooms * brW + (nRooms - 1) * gap;
    const startX = -0.4 - totalW / 2 + brW / 2;

    model.warRooms.forEach((room, idx) => {
      const rx = startX + idx * (brW + gap);
      const rz = 0.8;
      const br = buildExecutiveBoardroom3D(room, brW, brD);
      br.group.position.set(rx, LEVEL_Y.L2, rz);
      br.group.userData = { entityType: 'warroom', entityKey: `room:${room.id}`, roomData: room, level: 'L2' };
      L2.add(br.group);

      const shortName = String(room.name || room.id).replace(/^War Room:\s*/i, '');
      const statusPill = room.pending_inquiries > 0
        ? `<span class="text-amber-300 ml-1">● ${room.pending_inquiries} WAIT</span>`
        : (room.running_tasks > 0
          ? `<span class="text-emerald-300 ml-1">● ${room.running_tasks} RUN</span>`
          : `<span class="text-cyan-300/80 ml-1">${(room.participants || []).length}P</span>`);

      const labelEl = createLabelElement(
        'floor3d-label floor3d-room-label',
        `<span class="w-1.5 h-1.5 rounded-full ${room.pending_inquiries > 0 ? 'bg-amber-400 animate-pulse' : (room.running_tasks > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-cyan-400')}"></span>
         <span class="font-semibold text-white truncate max-w-[140px]">${escapeHtml3D(shortName)}</span>
         <span class="text-[9px] font-mono">${statusPill}</span>`,
        () => { toggleRoomSpotlight(room.id); openWarRoomInspector3D(room); },
        () => { setActiveLevel('L2'); flyCameraTo(rx, LEVEL_Y.L2 + 1.0, rz, 12.5); }
      );

      state.roomPods.set(room.id, {
        data: room,
        level: 'L2',
        group: br.group,
        pos: new THREE.Vector3(rx, LEVEL_Y.L2, rz),
        slots: br.slots,
        slotCursor: 0,
        labelEl,
      });
    });

    // Project participating specialists as sculpted executive holograms seated around L2 boardroom tables!
    state.entities.forEach(ent => {
      if (ent.type !== 'agent' || !ent.memberRooms || ent.memberRooms.length === 0) return;
      const roomsToShow = state.spotlightRoomId
        ? ent.memberRooms.filter(r => r.id === state.spotlightRoomId)
        : ent.memberRooms.slice(0, 1);
      roomsToShow.forEach(rm => {
        const podInfo = state.roomPods.get(rm.id);
        if (!podInfo) return;
        const slot = podInfo.slots[podInfo.slotCursor % podInfo.slots.length];
        podInfo.slotCursor++;
        const holoPos = new THREE.Vector3(podInfo.pos.x + slot.dx, LEVEL_Y.L2 + 0.04, podInfo.pos.z + slot.dz);
        const engineKey = String(ent.data.engine || 'hermes').toLowerCase();
        const accentColor = ENGINE_COLORS[engineKey] || ENGINE_COLORS.default;

        const holo = buildHumanSpecialist3D({
          name: ent.data.name,
          role: ent.data.role || '',
          engine: engineKey,
          isTeammate: false,
          isHologram: true,
          accentHex: ent.data.color || ENGINE_HEX[engineKey],
        });
        holo.root.position.copy(holoPos);
        holo.root.rotation.y = slot.rotY;
        holo.root.userData = { entityType: 'hologram', entityKey: ent.key, roomId: rm.id, level: 'L2' };
        L2.add(holo.root);

        // Subtle vertical fiber-optic riser linking L1 desk -> L2 boardroom seat
        const p0 = ent.homePos.clone().add(new THREE.Vector3(0, 1.5, 0));
        const p2 = holoPos.clone().add(new THREE.Vector3(0, 0.25, 0));
        const mid = p0.clone().lerp(p2, 0.5);
        mid.y = (LEVEL_Y.L1 + LEVEL_Y.L2) * 0.55;
        const tetherCurve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
        const tetherLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(tetherCurve.getPoints(24)),
          new THREE.LineDashedMaterial({ color: accentColor, dashSize: 0.24, gapSize: 0.24, transparent: true, opacity: state.spotlightRoomId === rm.id ? 0.65 : 0.22 })
        );
        tetherLine.computeLineDistances();
        state.levelGroups.structure.add(tetherLine);
        const tetherDot = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), new THREE.MeshBasicMaterial({ color: accentColor }));
        state.levelGroups.structure.add(tetherDot);

        const holoLabel = createLabelElement(
          'floor3d-label floor3d-holo-label',
          `<span class="text-cyan-300 font-mono text-[8px]">◈</span>
           <span class="font-medium text-cyan-100">${escapeHtml3D(ent.data.name)}</span>
           <span class="floor3d-holo-bubble hidden text-[8px] text-amber-200 ml-1"></span>`,
          () => selectEntity3D(ent.key),
          () => { setActiveLevel('L2'); flyCameraTo(holoPos.x, holoPos.y + 1.0, holoPos.z, 10.5); }
        );

        state.holograms.set(`holo:${ent.key}:${rm.id}`, {
          agentKey: ent.key,
          roomId: rm.id,
          level: 'L2',
          group: holo.root,
          parts: holo.parts,
          pos: holoPos,
          baseRotY: slot.rotY,
          tetherCurve,
          tetherLine,
          tetherDot,
          labelEl: holoLabel,
        });
      });
    });

    // User Commander Hologram Bust on L2 (visible during Team Briefing!)
    L2.add(buildCommanderHologramBust3D(state.operatorName));

    // ==================================================================
    // LEVEL 3: AI TEAMMATES PENTHOUSE (PRO ONLY — BUSINESS POWER-CHIC!)
    // ==================================================================
    if (state.hasLevel3) {
      const L3 = state.levelGroups.L3;
      const tmCount = model.teammates.length;
      const tmCols = Math.min(3, Math.max(1, tmCount));
      const tmRows = Math.ceil(tmCount / tmCols);
      const l3W = Math.max(9.8, tmCols * 3.4 + 2.2);
      const l3D = Math.max(7.6, tmRows * 3.2 + 2.4);
      const l3X = 4.5, l3Z = -0.7;

      const l3Deck = buildGlassDeck3D(l3W, l3D, 0x34d399, 0x0f2521, 0.95, true);
      l3Deck.position.set(l3X, LEVEL_Y.L3, l3Z);
      L3.add(l3Deck);

      const l3Badge = createLabelElement(
        'floor3d-level-badge floor3d-level-badge-l3',
        `<span class="font-bold text-emerald-300">L3</span><span>AI TEAMMATES PENTHOUSE · WHATSAPP</span>`,
        () => setActiveLevel('L3')
      );
      state.levelBadges.push({ level: 'L3', pos: new THREE.Vector3(l3X + l3W / 2 + 0.5, LEVEL_Y.L3 + 0.7, l3Z + 0.8), labelEl: l3Badge });

      model.teammates.forEach((tm, tIdx) => {
        const col = tIdx % tmCols;
        const row = Math.floor(tIdx / tmCols);
        const dx = (l3X - l3W / 2) + 1.1 + (col + 0.5) * (l3W - 2.2) / tmCols;
        const dz = (l3Z - l3D / 2) + 1.1 + (row + 0.5) * (l3D - 2.2) / tmRows;

        // Face desks forward toward the viewer so Bella, Clarissa & L3 executives show their faces & power-chic attire!
        const ws = buildWorkstation3D(0x10b981, true, 0xd4af37);
        ws.group.position.set(dx, LEVEL_Y.L3, dz + 0.55);
        ws.group.rotation.y = Math.PI;
        L3.add(ws.group);

        const human = buildHumanSpecialist3D({
          name: tm.name,
          role: tm.role || 'AI Teammate',
          engine: 'teammate',
          isTeammate: true,
          isHologram: false,
          accentHex: '#10b981',
        });

        const tmKey = `teammate:${String(tm.id || tm.name).toLowerCase()}`;
        const seatPos = new THREE.Vector3(dx, LEVEL_Y.L3, dz - 0.17);
        human.root.position.copy(seatPos);
        human.root.rotation.y = 0;
        human.root.userData = { entityType: 'teammate', entityKey: tmKey, level: 'L3' };
        L3.add(human.root);

        const waLive = tm.paired || tm.status === 'connected';
        const labelEl = createLabelElement(
          'floor3d-label floor3d-teammate-label',
          `<span class="w-1.5 h-1.5 rounded-full ${waLive ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}"></span>
           <span class="font-medium text-white">${escapeHtml3D(tm.name)}</span>
           <span class="floor3d-meta text-[8px] font-mono px-1 rounded ${waLive ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-slate-800 text-slate-400 border border-slate-700'}">${waLive ? 'WA LIVE' : 'STANDBY'}</span>`,
          () => selectEntity3D(tmKey),
          () => { setActiveLevel('L3'); flyCameraTo(seatPos.x, seatPos.y + 1.1, seatPos.z, 9.0); }
        );

        state.entities.set(tmKey, {
          type: 'teammate',
          level: 'L3',
          currentLevel: 'L3',
          key: tmKey,
          data: tm,
          fleetKey: 'teammates',
          memberRooms: [],
          group: human.root,
          isGLB: human.isGLB,
          parts: human.parts,
          screens: ws.screens,
          homePos: seatPos.clone(),
          homeRotY: 0,
          curPos: seatPos.clone(),
          targetPos: seatPos.clone(),
          targetRotY: 0,
          labelEl,
          workingSince: waLive ? performance.now() : 0,
        });
      });

      // Vertical Emerald-Gold Bridge Conduit Beams (L2 War Room Boardroom ↔ L3 AI Teammate!)
      (model.teammateLinks || []).forEach(link => {
        const podInfo = state.roomPods.get(link.room_id);
        const tmEnt = state.entities.get(`teammate:${String(link.teammate_id || link.teammate_name).toLowerCase()}`);
        if (!podInfo || !tmEnt) return;

        const p0 = new THREE.Vector3(podInfo.pos.x, LEVEL_Y.L2 + 2.45, podInfo.pos.z - 1.2);
        const p2 = tmEnt.homePos.clone().add(new THREE.Vector3(0, 0.35, -0.5));
        const mid = p0.clone().lerp(p2, 0.5);
        mid.x += 0.6;
        const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);

        const conduitTube = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 32, 0.048, 8, false),
          new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.62, depthWrite: false })
        );
        state.levelGroups.structure.add(conduitTube);

        const packets = [0, 0.5].map(() => {
          const pkt = new THREE.Mesh(
            new THREE.SphereGeometry(0.11, 10, 10),
            new THREE.MeshBasicMaterial({ color: 0xfcd34d })
          );
          state.levelGroups.structure.add(pkt);
          return pkt;
        });

        const midPos = curve.getPoint(0.5);
        const bridgeLabel = createLabelElement(
          'floor3d-bridge-badge',
          `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
           <span>${link.kind === 'scheduler' ? `${link.schedule_count} SCHED` : 'WA BRIDGE'} · ${escapeHtml3D(link.teammate_name.split(' ')[0].toUpperCase())}</span>`,
          () => openWarRoomInspector3D(podInfo.data)
        );
        state.bridgeConduits.push({
          roomId: link.room_id,
          teammateId: link.teammate_id,
          curve,
          tube: conduitTube,
          packets,
          midPos,
          labelEl: bridgeLabel,
          linkData: link,
        });
      });
    }

    applyLevelIsolationVisuals();
    applyLabelDensityVisuals();
  }

  // --- Floor Level Isolation ---
  function setGroupGhostOpacity(grp, isGhost) {
    if (!grp) return;
    grp.traverse(obj => {
      if (!obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach(m => {
        if (m.userData._origOpacity === undefined) {
          m.userData._origOpacity = m.opacity;
          m.userData._origTransparent = m.transparent;
        }
        if (isGhost) {
          m.transparent = true;
          m.opacity = Math.min(m.userData._origOpacity, 0.09);
        } else {
          m.opacity = m.userData._origOpacity;
          m.transparent = m.userData._origTransparent;
        }
      });
    });
  }

  function applyLevelIsolationVisuals() {
    const lv = state.activeLevel;
    ['L1', 'L2', 'L3'].forEach(k => {
      const grp = state.levelGroups[k];
      if (!grp) return;
      setGroupGhostOpacity(grp, lv !== 'all' && lv !== k);
    });
    if (state.levelGroups.structure) {
      setGroupGhostOpacity(state.levelGroups.structure, lv !== 'all');
    }
    updateLevelSwitcherUI();
    applyLabelDensityVisuals();
  }

  function setActiveLevel(level) {
    let norm = ['all', 'L1', 'L2', 'L3'].includes(level) ? level : 'all';
    if (norm === 'L3' && !state.hasLevel3) norm = 'all';
    if (state.fpv.active && norm !== 'all') {
      state.activeLevel = norm;
      state.fpv.level = norm;
      state.fpv.desiredY = (LEVEL_Y[norm] || 0) + FPV_EYE_HEIGHT;
      const sp = FPV_SPAWNS[norm] || FPV_SPAWNS.L1;
      if (state.fpv.pos) {
        state.fpv.pos.x = sp.x;
        state.fpv.pos.z = sp.z;
      }
      state.fpv.yaw = sp.yaw;
      state.fpv.pitch = sp.pitch;
      localStorage.setItem('nexusdesk_floor_level_v1', norm);
      applyLevelIsolationVisuals();
      updateFpvHudUI();
      return;
    }
    state.activeLevel = norm;
    localStorage.setItem('nexusdesk_floor_level_v1', norm);
    applyLevelIsolationVisuals();
    if (!state.cam.desiredTarget) return;
    state.cam.userInteractedAt = performance.now();
    if (norm === 'L1') {
      state.cam.targetPhi = 0.88; state.cam.targetTheta = 0.50; state.cam.targetRadius = 23.5;
      state.cam.desiredTarget.set(-0.6, LEVEL_Y.L1 + 0.6, -0.5);
    } else if (norm === 'L2') {
      state.cam.targetPhi = 0.96; state.cam.targetTheta = 0.24; state.cam.targetRadius = 21.0;
      state.cam.desiredTarget.set(-0.4, LEVEL_Y.L2 + 1.4, -0.6);
    } else if (norm === 'L3') {
      state.cam.targetPhi = 0.98; state.cam.targetTheta = 0.28; state.cam.targetRadius = 11.8;
      state.cam.desiredTarget.set(4.5, LEVEL_Y.L3 + 1.0, -0.7);
    } else {
      state.cam.targetPhi = 1.04; state.cam.targetTheta = 0.56; state.cam.targetRadius = state.hasLevel3 ? 33.5 : 28.5;
      state.cam.desiredTarget.set(0.4, state.hasLevel3 ? 4.8 : 2.8, 0.0);
    }
  }

  function updateLevelSwitcherUI() {
    const l3Btn = document.getElementById('btn-floor-level-L3');
    if (l3Btn) l3Btn.classList.toggle('hidden', !state.hasLevel3);
    document.querySelectorAll('.floor3d-level-btn').forEach(btn => {
      const match = btn.dataset.level === state.activeLevel;
      btn.classList.toggle('bg-white/[0.14]', match);
      btn.classList.toggle('text-white', match);
      btn.classList.toggle('text-slate-400', !match);
    });
  }

  function applyLabelDensityVisuals() {
    const mode = state.labelDensity;
    const lblEl = document.getElementById('floor3d-labels-mode-text');
    if (lblEl) lblEl.textContent = mode === 'smart' ? 'Smart' : (mode === 'all' ? 'All' : 'Off');
    if (!state.labelsEl) return;
    state.labelsEl.classList.toggle('floor3d-labels-off', mode === 'off');
    state.labelsEl.classList.toggle('floor3d-labels-minimal', mode === 'smart' && state.activeLevel === 'all');
  }

  function cycleLabelDensity() {
    state.labelDensity = state.labelDensity === 'smart' ? 'all' : (state.labelDensity === 'all' ? 'off' : 'smart');
    localStorage.setItem('nexusdesk_floor_labels_v1', state.labelDensity);
    applyLabelDensityVisuals();
  }

  function toggleRoomSpotlight(roomId) {
    state.spotlightRoomId = (state.spotlightRoomId === roomId) ? null : roomId;
    const chip = document.getElementById('floor3d-spotlight-chip');
    const chipLabel = document.getElementById('floor3d-spotlight-label');
    if (chip) {
      if (state.spotlightRoomId) {
        const pod = state.roomPods.get(state.spotlightRoomId);
        if (chipLabel) chipLabel.textContent = pod ? String(pod.data.name || state.spotlightRoomId).replace(/^War Room:\s*/i, '') : state.spotlightRoomId;
        chip.classList.remove('hidden');
      } else {
        chip.classList.add('hidden');
      }
    }
    rebuildSceneFromTelemetry();
    if (state.spotlightRoomId) {
      const pod = state.roomPods.get(state.spotlightRoomId);
      if (pod) {
        flyCameraTo(pod.pos.x, pod.pos.y + 1.1, pod.pos.z, 15.0);
        state.entities.forEach(ent => {
          if (ent.type === 'agent' && ent.memberRooms.some(r => r.id === state.spotlightRoomId)) {
            spawnCollaborationBeam(ent.curPos, { x: pod.pos.x, y: pod.pos.y + 0.4, z: pod.pos.z }, ent.parts.accentColor, 3200);
          }
        });
      }
    }
  }

  // --- Trigger Agent-to-Agent Talking Choreography + Arc + Floating Mini-Bubble ---
  function triggerConversationChoreography(roomId, speakerName, recipientNames, snippet) {
    const spkKey = String(speakerName || '').toLowerCase();
    const recKeys = (recipientNames || []).map(n => String(n).toLowerCase()).filter(k => k && k !== spkKey);
    const shortSnip = String(snippet || '').replace(/\s+/g, ' ').trim().slice(0, 42);
    state.activeConversations.set(roomId || 'general', {
      speakerKey: spkKey,
      recipientKeys: recKeys,
      snippet: shortSnip,
      expiresAt: performance.now() + 4500,
    });

    const spkEnt = state.entities.get(spkKey);
    const spkHolo = Array.from(state.holograms.values()).find(h => h.agentKey === spkKey && h.roomId === roomId);
    const srcPos = spkHolo ? spkHolo.pos : (spkEnt ? spkEnt.curPos : null);
    const srcColor = spkEnt ? spkEnt.parts.accentColor : 0x38bdf8;

    if (recKeys.length > 0 && srcPos) {
      recKeys.forEach(rk => {
        const recHolo = Array.from(state.holograms.values()).find(h => h.agentKey === rk && h.roomId === roomId);
        const recEnt = state.entities.get(rk);
        const dstPos = recHolo ? recHolo.pos : (recEnt ? recEnt.curPos : null);
        if (dstPos) spawnCollaborationBeam(srcPos, dstPos, srcColor, 4200);
      });
    } else if (srcPos) {
      const pod = state.roomPods.get(roomId);
      if (pod) spawnCollaborationBeam(srcPos, { x: pod.pos.x, y: pod.pos.y + 0.5, z: pod.pos.z }, srcColor, 3600);
    }

    // Show crisp 4s floating mini speech bubble above speaker
    if (spkEnt && spkEnt.labelEl && shortSnip) {
      const bEl = spkEnt.labelEl.querySelector('.floor3d-bubble');
      if (bEl) {
        const prefix = recKeys.length > 0 ? `→ @${recKeys[0]}: ` : '';
        bEl.textContent = `${prefix}${shortSnip}`;
        bEl.classList.remove('hidden');
        setTimeout(() => bEl.classList.add('hidden'), 4200);
      }
    }
    if (spkHolo && spkHolo.labelEl && shortSnip) {
      const hb = spkHolo.labelEl.querySelector('.floor3d-holo-bubble');
      if (hb) {
        hb.textContent = `“${shortSnip.slice(0, 26)}”`;
        hb.classList.remove('hidden');
        setTimeout(() => hb.classList.add('hidden'), 4200);
      }
    }
  }

  // --- Inspector Cards ---
  function selectEntity3D(entityKey) {
    state.selectedKey = entityKey;
    const ent = state.entities.get(entityKey);
    if (!ent) return;
    if (ent.type === 'teammate') {
      const tm = ent.data;
      const waLive = tm.paired || tm.status === 'connected';
      const links = ((state.telemetry && state.telemetry.teammate_links) || []).filter(l => l.teammate_id === tm.id);
      if (typeof showCanvasInspector === 'function') {
        showCanvasInspector('teammate', {
          teammateId: tm.id,
          agentName: tm.name,
          title: `${tm.name} · AI Teammate`,
          subtitle: `L3 Penthouse • ${tm.role || 'Executive Concierge'}`,
          icon: '🤝',
          badge: waLive ? 'WA LIVE' : 'STANDBY',
          items: [
            { label: 'Teammate', val: tm.name },
            { label: 'WhatsApp', val: tm.phone || (waLive ? 'Connected' : 'Not Paired') },
            { label: 'Engine / Model', val: `${String(tm.engine || 'hermes').toUpperCase()} · ${tm.model || 'Default'}` },
            { label: 'Linked War Rooms', val: links.length ? links.map(l => l.room_name).join(', ') : 'None linked' },
          ],
          actionsHtml: `
            <div class="col-span-full flex flex-wrap items-center gap-2 pt-1.5">
              <button type="button" onclick="openTeammatesStudioFromFloor('${escapeHtml3D(tm.id)}')" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium transition cursor-pointer">Open AI Teammates Studio</button>
              <button type="button" onclick="window.Floor3D && window.Floor3D.flyToEntity('${escapeHtml3D(entityKey)}')" class="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/[0.1] text-[11px] font-medium transition cursor-pointer">Focus Close-Up</button>
            </div>
          `,
        });
      }
      return;
    }

    const ag = ent.data;
    const eng = String(ag.engine || 'hermes').toUpperCase();
    const roomsList = ent.memberRooms || [];
    const safeName = escapeHtml3D(ag.name).replace(/'/g, "\\'");
    const roomJumpBtns = roomsList.map(r => {
      const shortR = escapeHtml3D(String(r.name || r.id).replace(/^War Room:\s*/i, ''));
      return `<button type="button" onclick="openWarRoomFromFloor('${escapeHtml3D(r.id).replace(/'/g, "\\'")}')" class="px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/35 text-[11px] font-medium transition cursor-pointer">↗ ${shortR}</button>`;
    }).join('');
    if (typeof showCanvasInspector === 'function') {
      showCanvasInspector('agent', {
        agentName: ag.name,
        title: `${ag.name} [${eng}]`,
        subtitle: `${ag.role || 'Specialist Agent'} • L1 Fleet: ${ent.fleetLabel || ent.fleetKey} (@${ent.linuxUser || ent.fleetKey})`,
        icon: '👤',
        badge: String(ag.state || 'idle').toUpperCase(),
        items: [
          { label: 'Fleet / Linux User', val: `${ent.fleetLabel || ent.fleetKey} (@${ent.linuxUser || ent.fleetKey})` },
          { label: 'Engine', val: eng },
          { label: 'Model', val: ag.model || 'Engine Default' },
          { label: 'Active Rooms', val: roomsList.length ? roomsList.map(r => r.name.replace(/^War Room:\s*/i, '')).join(', ') : 'Standby at L1 Desk' },
          { label: 'State', val: ag.action || String(ag.state || 'idle').toUpperCase() },
          { label: 'Workspace', val: ag.workspace_dir || 'Auto-managed' },
        ],
        actionsHtml: `
          <div class="col-span-full flex flex-wrap items-center gap-1.5 pt-1.5">
            <button type="button" onclick="openDirectChatWithAgent('${safeName}')" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium transition cursor-pointer">Chat 1-on-1</button>
            ${roomJumpBtns}
            <button type="button" onclick="openEditAgentModal('${safeName}')" class="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/[0.1] text-[11px] font-medium transition cursor-pointer">Configure</button>
            <button type="button" onclick="window.Floor3D && window.Floor3D.flyToEntity('${escapeHtml3D(entityKey)}')" class="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 border border-white/[0.08] text-[11px] font-medium transition cursor-pointer">Focus</button>
          </div>
        `,
      });
    }
  }

  function openWarRoomInspector3D(room) {
    const shortName = String(room.name || room.id).replace(/^War Room:\s*/i, '');
    const safeRid = escapeHtml3D(room.id).replace(/'/g, "\\'");
    const links = ((state.telemetry && state.telemetry.teammate_links) || []).filter(l => l.room_id === room.id);
    if (typeof showCanvasInspector === 'function') {
      showCanvasInspector('room', {
        title: `L2 Boardroom · ${shortName}`,
        subtitle: `Room ID: ${room.id} • ${(room.participants || []).length} Cross-Fleet Specialists`,
        icon: '🌐',
        badge: room.running_tasks > 0 ? `${room.running_tasks} RUNNING` : (room.pending_inquiries > 0 ? `${room.pending_inquiries} AWAITING` : 'ACTIVE'),
        items: [
          { label: 'Participants', val: (room.participants || []).join(', ') || 'None assigned' },
          { label: 'Schedules', val: `${room.schedule_count || 0} enabled` },
          { label: 'L3 Bridge', val: links.length ? links.map(l => `${l.teammate_name} (${l.kind})`).join(', ') : 'None' },
          { label: 'Pending Inquiries', val: `${room.pending_inquiries || 0}` },
        ],
        actionsHtml: `
          <div class="col-span-full flex flex-wrap items-center gap-2 pt-1.5">
            <button type="button" onclick="openWarRoomFromFloor('${safeRid}')" class="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-medium transition cursor-pointer">Open War Room →</button>
            <button type="button" onclick="window.Floor3D && window.Floor3D.clearSpotlight()" class="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 border border-white/[0.08] text-[11px] font-medium transition cursor-pointer">Clear Spotlight</button>
          </div>
        `,
      });
    }
  }

  function openComputeBayInspector3D(bgTasks) {
    if (typeof showCanvasInspector === 'function') {
      showCanvasInspector('room', {
        title: 'L1 Async & GPU Compute Bay',
        subtitle: 'Background War Room Jobs & Offloaded GPU Workers',
        icon: '⚡',
        badge: bgTasks.length > 0 ? `${bgTasks.length} RUNNING` : 'STANDBY',
        items: bgTasks.length > 0
          ? bgTasks.slice(0, 6).map(t => ({ label: `${t.agent || 'Worker'} (${t.room_id})`, val: t.description || t.id }))
          : [{ label: 'Status', val: 'All compute racks nominal · 0 active background tasks' }],
      });
    }
  }

  window.openWarRoomFromFloor = function(roomId) {
    if (typeof switchMainTab === 'function') switchMainTab('console');
    if (typeof switchConsoleMode === 'function') switchConsoleMode('warroom');
    if (roomId && typeof selectWarRoom === 'function') setTimeout(() => selectWarRoom(roomId), 80);
    else if (roomId && typeof switchWarRoom === 'function') setTimeout(() => switchWarRoom(roomId), 80);
  };
  window.openTeammatesStudioFromFloor = function(teammateId) {
    if (typeof switchMainTab === 'function') switchMainTab('chat-agents');
    if (teammateId && typeof openChatAgentStudio === 'function') setTimeout(() => openChatAgentStudio(teammateId), 120);
  };

  function pushTickerEvent(text, tone = 'info') {
    const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    state.tickerEvents.unshift({ ts, text, tone });
    if (state.tickerEvents.length > 12) state.tickerEvents.length = 12;
    renderTickerUI();
  }

  function renderTickerUI() {
    const listEl = document.getElementById('floor3d-ticker-list');
    const bodyEl = document.getElementById('floor3d-ticker-body');
    const toggleBtn = document.getElementById('floor3d-ticker-toggle');
    const cardEl = document.getElementById('floor3d-ticker-card');
    if (bodyEl) bodyEl.classList.toggle('hidden', state.tickerCollapsed);
    if (toggleBtn) toggleBtn.textContent = state.tickerCollapsed ? 'Expand' : 'Hide';
    if (cardEl) cardEl.style.width = state.tickerCollapsed ? 'auto' : '';
    if (!listEl) return;
    if (state.tickerEvents.length === 0) {
      listEl.innerHTML = `<div class="text-slate-500">All fleets nominal · Listening for live turns...</div>`;
      return;
    }
    listEl.innerHTML = state.tickerEvents.slice(0, 3).map(ev => {
      const dotCol = ev.tone === 'active' ? 'bg-emerald-400' : (ev.tone === 'alert' ? 'bg-amber-400' : 'bg-cyan-400');
      return `<div class="flex items-center gap-1.5 truncate"><span class="w-1.5 h-1.5 rounded-full ${dotCol} shrink-0"></span><span class="text-slate-500 shrink-0">${ev.ts}</span><span class="text-slate-200 truncate">${escapeHtml3D(ev.text)}</span></div>`;
    }).join('');
  }

  // --- 1st-Person Walkthrough Helpers ---
  function updateFpvHudUI() {
    const hud = document.getElementById('floor3d-fpv-hud');
    const lvlEl = document.getElementById('floor3d-fpv-level');
    const upBtn = document.getElementById('floor3d-fpv-up');
    const downBtn = document.getElementById('floor3d-fpv-down');
    const fpvBtn = document.getElementById('btn-floor3d-fpv');
    if (hud) hud.classList.toggle('hidden', !state.fpv.active);
    if (lvlEl) lvlEl.textContent = state.fpv.level;
    const order = state.hasLevel3 ? ['L1', 'L2', 'L3'] : ['L1', 'L2'];
    const idx = order.indexOf(state.fpv.level);
    if (upBtn) {
      upBtn.disabled = idx >= order.length - 1;
      upBtn.classList.toggle('opacity-35', upBtn.disabled);
    }
    if (downBtn) {
      downBtn.disabled = idx <= 0;
      downBtn.classList.toggle('opacity-35', downBtn.disabled);
    }
    if (fpvBtn) {
      fpvBtn.classList.toggle('bg-cyan-500/25', state.fpv.active);
      fpvBtn.classList.toggle('text-cyan-200', state.fpv.active);
      fpvBtn.classList.toggle('bg-white/[0.14]', false);
      if (!state.fpv.active) {
        fpvBtn.classList.add('text-slate-400');
        fpvBtn.classList.remove('text-white');
      } else {
        fpvBtn.classList.remove('text-slate-400');
      }
    }
  }

  function stepFpvFloor(dir) {
    const order = state.hasLevel3 ? ['L1', 'L2', 'L3'] : ['L1', 'L2'];
    const idx = order.indexOf(state.fpv.level);
    const nextIdx = Math.max(0, Math.min(order.length - 1, idx + dir));
    if (order[nextIdx] !== state.fpv.level) setActiveLevel(order[nextIdx]);
  }

  function enterFirstPerson(levelOverride) {
    if (!state.camera || !state.initialized) return;
    const fpv = state.fpv;
    if (!fpv.active) {
      fpv.savedOrbit = {
        theta: state.cam.targetTheta,
        phi: state.cam.targetPhi,
        radius: state.cam.targetRadius,
        target: state.cam.desiredTarget ? state.cam.desiredTarget.clone() : new THREE.Vector3(0.4, 4.6, 0.0),
        activeLevel: state.activeLevel,
      };
    }
    let lv = levelOverride || (state.activeLevel !== 'all' ? state.activeLevel : 'L1');
    if (lv === 'L3' && !state.hasLevel3) lv = 'L2';
    if (!FPV_SPAWNS[lv]) lv = 'L1';
    const sp = FPV_SPAWNS[lv];
    fpv.active = true;
    fpv.level = lv;
    fpv.pos = new THREE.Vector3(sp.x, (LEVEL_Y[lv] || 0) + FPV_EYE_HEIGHT, sp.z);
    fpv.desiredY = fpv.pos.y;
    fpv.yaw = sp.yaw;
    fpv.pitch = sp.pitch;
    fpv.keys = {};
    fpv.touchMove = { x: 0, y: 0 };
    fpv.bobPhase = 0;
    state.cam.autoOrbit = false;
    state.activeLevel = lv;
    state.camera.near = 0.15;
    state.camera.updateProjectionMatrix();
    applyLevelIsolationVisuals();
    if (state.labelsEl && state.labelDensity === 'smart') {
      state.labelsEl.classList.remove('floor3d-labels-minimal');
    }
    if (state.renderer && state.renderer.domElement) {
      state.renderer.domElement.style.cursor = 'crosshair';
    }
    document.querySelectorAll('.floor3d-preset-btn').forEach(btn => {
      const isFpv = btn.dataset.preset === 'fpv';
      btn.classList.toggle('bg-white/[0.14]', false);
      btn.classList.toggle('text-white', isFpv);
      btn.classList.toggle('text-slate-400', !isFpv);
    });
    updateFpvHudUI();
  }

  function exitFirstPerson(returnPreset) {
    const fpv = state.fpv;
    if (!fpv.active) return;
    fpv.active = false;
    fpv.keys = {};
    fpv.touchMove = { x: 0, y: 0 };
    if (state.camera) {
      state.camera.near = 0.2;
      state.camera.updateProjectionMatrix();
      state.camera.rotation.order = 'XYZ';
    }
    if (state.renderer && state.renderer.domElement) {
      state.renderer.domElement.style.cursor = 'grab';
    }
    const saved = fpv.savedOrbit;
    fpv.savedOrbit = null;
    if (!returnPreset && saved && state.cam.desiredTarget) {
      state.activeLevel = saved.activeLevel || 'all';
      state.cam.targetTheta = saved.theta;
      state.cam.targetPhi = saved.phi;
      state.cam.targetRadius = saved.radius;
      state.cam.desiredTarget.copy(saved.target);
      applyLevelIsolationVisuals();
      updateLevelSwitcherUI();
      document.querySelectorAll('.floor3d-preset-btn').forEach(btn => {
        const isMatch = btn.dataset.preset === 'iso';
        btn.classList.toggle('bg-white/[0.14]', isMatch);
        btn.classList.toggle('text-white', isMatch);
        btn.classList.toggle('text-slate-400', !isMatch);
      });
    }
    updateFpvHudUI();
  }

  function toggleFirstPerson() {
    if (state.fpv.active) exitFirstPerson(null);
    else enterFirstPerson(null);
  }

  // --- Camera Controls ---
  function updateCameraTransform(dt) {
    if (!state.camera) return;
    if (state.fpv.active && state.fpv.pos) {
      const fpv = state.fpv;
      const keys = fpv.keys || {};
      let fwd = 0, strafe = 0;
      if (keys['KeyW'] || keys['ArrowUp']) fwd += 1;
      if (keys['KeyS'] || keys['ArrowDown']) fwd -= 1;
      if (keys['KeyD'] || keys['ArrowRight']) strafe += 1;
      if (keys['KeyA'] || keys['ArrowLeft']) strafe -= 1;
      if (fpv.touchMove) {
        fwd += fpv.touchMove.y || 0;
        strafe += fpv.touchMove.x || 0;
      }
      const mag = Math.hypot(fwd, strafe);
      if (mag > 0.001) {
        const scale = Math.min(1, mag) / mag;
        fwd *= scale; strafe *= scale;
        const speed = (keys['ShiftLeft'] || keys['ShiftRight']) ? 9.2 : 4.8;
        const sinY = Math.sin(fpv.yaw), cosY = Math.cos(fpv.yaw);
        const moveX = (-sinY * fwd + cosY * strafe) * speed * dt;
        const moveZ = (-cosY * fwd - sinY * strafe) * speed * dt;
        fpv.pos.x = Math.max(-13.2, Math.min(13.2, fpv.pos.x + moveX));
        fpv.pos.z = Math.max(-8.8, Math.min(8.8, fpv.pos.z + moveZ));
        fpv.bobPhase += dt * ((keys['ShiftLeft'] || keys['ShiftRight']) ? 11.5 : 8.0);
      }
      const bob = mag > 0.001 ? Math.sin(fpv.bobPhase) * 0.025 : 0;
      fpv.pos.y += (fpv.desiredY - fpv.pos.y) * Math.min(1, dt * 6.5);
      state.camera.position.set(fpv.pos.x, fpv.pos.y + bob, fpv.pos.z);
      state.camera.rotation.order = 'YXZ';
      state.camera.rotation.y = fpv.yaw;
      state.camera.rotation.x = fpv.pitch;
      state.camera.rotation.z = 0;
      if (state.labelsEl && state.labelDensity === 'smart') {
        state.labelsEl.classList.remove('floor3d-labels-minimal');
      }
      return;
    }
    const c = state.cam;
    const now = performance.now();
    if (c.autoOrbit && !state.drag.active && (now - c.userInteractedAt) > 6000) c.targetTheta += dt * 0.11;
    const damp = Math.min(1, dt * 8.5);
    c.theta += (c.targetTheta - c.theta) * damp;
    c.phi += (c.targetPhi - c.phi) * damp;
    c.radius += (c.targetRadius - c.radius) * damp;
    c.target.lerp(c.desiredTarget, damp);
    const sinPhi = Math.sin(c.phi);
    state.camera.position.set(
      c.target.x + c.radius * sinPhi * Math.sin(c.theta),
      c.target.y + c.radius * Math.cos(c.phi),
      c.target.z + c.radius * sinPhi * Math.cos(c.theta)
    );
    state.camera.lookAt(c.target);
    if (state.labelsEl && state.labelDensity === 'smart') {
      const isClose = c.radius < 20 || state.activeLevel !== 'all';
      state.labelsEl.classList.toggle('floor3d-labels-minimal', !isClose);
    }
  }

  function flyCameraTo(x, y, z, radius = 14) {
    if (state.fpv.active) exitFirstPerson(true);
    if (!state.cam.desiredTarget) return;
    state.cam.desiredTarget.set(x, y, z);
    state.cam.targetRadius = Math.max(4.5, Math.min(46, radius));
    state.cam.userInteractedAt = performance.now();
  }

  function setCameraPreset(preset) {
    if (preset === 'fpv') { toggleFirstPerson(); return; }
    if (state.fpv.active) exitFirstPerson(preset);
    if (!state.cam.desiredTarget) return;
    state.cam.userInteractedAt = performance.now();
    if (preset === 'top') {
      state.cam.targetPhi = 0.22; state.cam.targetTheta = 0.0; state.cam.targetRadius = state.hasLevel3 ? 35 : 30;
      state.cam.desiredTarget.set(0, state.activeLevel === 'L3' ? LEVEL_Y.L3 : (state.activeLevel === 'L2' ? LEVEL_Y.L2 : 2.0), 0);
    } else {
      setActiveLevel(state.activeLevel);
    }
    document.querySelectorAll('.floor3d-preset-btn').forEach(btn => {
      const isMatch = btn.dataset.preset === preset;
      btn.classList.toggle('bg-white/[0.14]', isMatch);
      btn.classList.toggle('text-white', isMatch);
      btn.classList.toggle('text-slate-400', !isMatch);
    });
  }

  function bindStageControls(domEl) {
    domEl.addEventListener('contextmenu', e => e.preventDefault());
    domEl.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && (e.target.closest('.floor3d-label') || e.target.closest('.floor3d-level-badge') || e.target.closest('.floor3d-bridge-badge'))) return;
      state.drag.active = true;
      state.drag.mode = (e.button === 2 || e.shiftKey) ? 'pan' : 'rotate';
      state.drag.startX = e.clientX; state.drag.startY = e.clientY;
      state.drag.lastX = e.clientX; state.drag.lastY = e.clientY;
      state.drag.moved = false;
      state.cam.userInteractedAt = performance.now();
      try { domEl.setPointerCapture(e.pointerId); } catch (err) {}
    });
    domEl.addEventListener('pointermove', (e) => {
      if (!state.drag.active) return;
      const dx = e.clientX - state.drag.lastX;
      const dy = e.clientY - state.drag.lastY;
      if (Math.hypot(e.clientX - state.drag.startX, e.clientY - state.drag.startY) > 5) state.drag.moved = true;
      state.drag.lastX = e.clientX; state.drag.lastY = e.clientY;
      state.cam.userInteractedAt = performance.now();
      if (state.fpv.active) {
        state.fpv.yaw -= dx * 0.0045;
        state.fpv.pitch = Math.max(-1.1, Math.min(1.1, state.fpv.pitch - dy * 0.0038));
        return;
      }
      if (state.drag.mode === 'rotate') {
        state.cam.targetTheta -= dx * 0.0072;
        state.cam.targetPhi = Math.max(0.22, Math.min(1.42, state.cam.targetPhi - dy * 0.0062));
      } else {
        const panScale = state.cam.targetRadius * 0.0014;
        const cosT = Math.cos(state.cam.theta), sinT = Math.sin(state.cam.theta);
        state.cam.desiredTarget.x = Math.max(-14, Math.min(14, state.cam.desiredTarget.x - (dx * cosT + dy * sinT) * panScale));
        state.cam.desiredTarget.z = Math.max(-11, Math.min(11, state.cam.desiredTarget.z - (-dx * sinT + dy * cosT) * panScale));
      }
    });
    const endDrag = (e) => {
      if (!state.drag.active) return;
      const wasClick = !state.drag.moved;
      state.drag.active = false;
      try { domEl.releasePointerCapture(e.pointerId); } catch (err) {}
      if (wasClick && e.button === 0) handleRaycastClick(e, false);
    };
    domEl.addEventListener('pointerup', endDrag);
    domEl.addEventListener('pointercancel', endDrag);
    domEl.addEventListener('dblclick', (e) => {
      if (e.target && e.target.closest && e.target.closest('.floor3d-label')) return;
      handleRaycastClick(e, true);
    });
    const handleWheel = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY || e.detail || 0;
      if (delta === 0) return;
      if (state.fpv.active && state.fpv.pos) {
        const step = -Math.sign(delta) * 0.9;
        state.fpv.pos.x = Math.max(-13.2, Math.min(13.2, state.fpv.pos.x - Math.sin(state.fpv.yaw) * step));
        state.fpv.pos.z = Math.max(-8.8, Math.min(8.8, state.fpv.pos.z - Math.cos(state.fpv.yaw) * step));
        return;
      }
      state.cam.targetRadius = Math.max(3.5, Math.min(48, state.cam.targetRadius * (1 + Math.sign(delta) * 0.11)));
      state.cam.userInteractedAt = performance.now();
    };
    domEl.addEventListener('wheel', handleWheel, { passive: false });
    if (state.stageEl) state.stageEl.addEventListener('wheel', handleWheel, { passive: false });

    // 1st-Person Keyboard Controls (guarded against text inputs & inactive tabs)
    const isFloor3DActive = () => {
      const floorTab = document.getElementById('tab-floor');
      return !document.hidden && floorTab && !floorTab.classList.contains('hidden') && (typeof floorViewMode === 'undefined' || floorViewMode === '3d_spatial');
    };
    const isTypingTarget = (el) => {
      if (!el) return false;
      const tag = (el.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };
    window.addEventListener('keydown', (e) => {
      if (!isFloor3DActive() || isTypingTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'KeyV') {
        e.preventDefault();
        toggleFirstPerson();
        return;
      }
      if (!state.fpv.active) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        exitFirstPerson(null);
        return;
      }
      if (e.code === 'Digit1') { setActiveLevel('L1'); return; }
      if (e.code === 'Digit2') { setActiveLevel('L2'); return; }
      if (e.code === 'Digit3' && state.hasLevel3) { setActiveLevel('L3'); return; }
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight'].includes(e.code)) {
        if (e.code.startsWith('Arrow')) e.preventDefault();
        state.fpv.keys[e.code] = true;
      }
    });
    window.addEventListener('keyup', (e) => {
      if (state.fpv.keys && state.fpv.keys[e.code]) delete state.fpv.keys[e.code];
    });
    window.addEventListener('blur', () => { state.fpv.keys = {}; state.fpv.touchMove = { x: 0, y: 0 }; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { state.fpv.keys = {}; state.fpv.touchMove = { x: 0, y: 0 }; } });

    // Mobile/tablet two-finger pinch zoom
    let lastPinchDist = 0;
    domEl.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        lastPinchDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
      }
    }, { passive: true });
    domEl.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && lastPinchDist > 0) {
        const d = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        state.cam.targetRadius = Math.max(3.5, Math.min(48, state.cam.targetRadius * (lastPinchDist / Math.max(1, d))));
        lastPinchDist = d;
        state.cam.userInteractedAt = performance.now();
      }
    }, { passive: true });
  }

  function handleRaycastClick(e, isDoubleClick) {
    if (!state.raycaster || !state.camera || !state.renderer) return;
    const rect = state.renderer.domElement.getBoundingClientRect();
    state.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    state.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    state.raycaster.setFromCamera(state.pointerNdc, state.camera);
    const searchRoots = [state.levelGroups.L1, state.levelGroups.L2, state.levelGroups.L3].filter(Boolean);
    const hits = state.raycaster.intersectObjects(searchRoots, true);
    for (const h of hits) {
      let obj = h.object;
      while (obj && !obj.userData?.entityType) obj = obj.parent;
      if (!obj || !obj.userData?.entityType) continue;
      const { entityType, entityKey, roomData, level } = obj.userData;
      if (state.activeLevel !== 'all' && level && level !== state.activeLevel) continue;
      if (entityType === 'agent' || entityType === 'teammate' || entityType === 'hologram') {
        if (isDoubleClick) {
          const ent = state.entities.get(entityKey);
          if (ent) flyCameraTo(ent.curPos.x, ent.curPos.y + 1.1, ent.curPos.z, 6.2);
        } else selectEntity3D(entityKey);
        return;
      }
      if (entityType === 'warroom' && roomData) {
        const pod = state.roomPods.get(roomData.id);
        if (isDoubleClick && pod) flyCameraTo(pod.pos.x, pod.pos.y + 1.0, pod.pos.z, 12.5);
        else { toggleRoomSpotlight(roomData.id); openWarRoomInspector3D(roomData); }
        return;
      }
      if (entityType === 'compute_bay' && state.computeBay) {
        if (isDoubleClick) flyCameraTo(state.computeBay.pos.x, 1.2, state.computeBay.pos.z, 12);
        else openComputeBayInspector3D(state.computeBay.tasks || []);
        return;
      }
    }
  }

  function projectLabelsToScreen() {
    if (!state.camera || !state.renderer || !state.labelsEl) return;
    const w = state.renderer.domElement.clientWidth;
    const h = state.renderer.domElement.clientHeight;
    if (w < 10 || h < 10) return;
    const lv = state.activeLevel;
    const proj = new THREE.Vector3();
    const placeEl = (el, worldVec, yOffset, visible = true) => {
      if (!el) return;
      if (!visible) { el.style.display = 'none'; return; }
      proj.set(worldVec.x, worldVec.y + yOffset, worldVec.z).project(state.camera);
      if (proj.z > 1 || proj.z < -1) { el.style.display = 'none'; return; }
      const sx = (proj.x * 0.5 + 0.5) * w;
      const sy = (-proj.y * 0.5 + 0.5) * h;
      if (sx < -80 || sx > w + 80 || sy < -40 || sy > h + 40) { el.style.display = 'none'; return; }
      el.style.display = 'inline-flex';
      el.style.transform = `translate(-50%, -100%) translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
    };

    state.entities.forEach(ent => {
      const entLv = ent.currentLevel || ent.level;
      placeEl(ent.labelEl, ent.curPos, 1.98, lv === 'all' || lv === entLv);
    });
    state.holograms.forEach(holo => {
      const show = (lv === 'all' || lv === 'L2') && (state.labelDensity === 'all' || state.spotlightRoomId === holo.roomId || lv === 'L2');
      placeEl(holo.labelEl, holo.pos, 1.98, show);
    });
    state.roomPods.forEach(pod => {
      placeEl(pod.labelEl, pod.pos, 2.75, lv === 'all' || lv === 'L2');
    });
    state.fleetZones.forEach(z => {
      placeEl(z.labelEl, z.pos, 0.3, lv === 'all' || lv === 'L1');
    });
    if (state.computeBay) placeEl(state.computeBay.labelEl, state.computeBay.pos, 2.9, lv === 'all' || lv === 'L1');
    state.levelBadges.forEach(b => placeEl(b.labelEl, b.pos, 0.25, true));
    state.bridgeConduits.forEach(bc => placeEl(bc.labelEl, bc.midPos, 0.1, lv === 'all'));
    if (state.commanderHolo && state.commanderHolo.active) {
      placeEl(state.commanderHolo.labelEl, state.commanderHolo.group.position, 1.05, true);
    }
  }

  // --- Per-Frame Animation Loop (GLB Pose Engine + Blinking Faces + Elevator + Bridges + Commander) ---
  function animateEntities(t, dt) {
    const now = performance.now();
    const simActive = state.simOverride && now < state.simOverrideUntil;
    if (state.simOverride && now >= state.simOverrideUntil) {
      state.simOverride = null;
      state.simTargets.clear();
    }

    // Expire finished conversations
    for (const [rid, conv] of state.activeConversations.entries()) {
      if (now > conv.expiresAt) state.activeConversations.delete(rid);
    }

    // Show/hide User Commander Hologram Bust during Team Briefing on L2! (strict boolean for Three.js r147)
    if (state.commanderHolo) {
      const showCmd = Boolean(simActive && state.simOverride === 'briefing');
      state.commanderHolo.active = showCmd;
      state.commanderHolo.group.visible = showCmd;
      state.commanderHolo.labelEl.style.display = showCmd ? 'inline-flex' : 'none';
      if (showCmd) {
        state.commanderHolo.headGroup.rotation.y = Math.sin(t * 0.9) * 0.28;
        state.commanderHolo.headGroup.rotation.x = Math.sin(t * 1.4) * 0.06;
        if (state.commanderHolo.jawBar) {
          state.commanderHolo.jawBar.scale.y = 1.0 + Math.abs(Math.sin(t * 9.5)) * 1.8;
        }
        state.commanderHolo.scanRings.forEach((sr, i) => {
          sr.position.y = -1.4 + (((t * 0.65) + i * 0.33) % 1) * 2.5;
        });
        const pScale = 1.0 + ((t * 0.75) % 1) * 3.8;
        state.commanderHolo.pulseRing.scale.set(pScale, pScale, 1);
        state.commanderHolo.pulseRing.material.opacity = (1.0 - ((t * 0.75) % 1)) * 0.55;
      }
    }

    const ELEV_X = 10.6, ELEV_Z = 5.4;
    state.entities.forEach(ent => {
      const p = ent.parts;
      const simSpec = (simActive && state.simTargets.has(ent.key)) ? state.simTargets.get(ent.key) : null;
      const desired = simSpec
        ? new THREE.Vector3(simSpec.x, (simSpec.y !== undefined ? simSpec.y : ent.homePos.y), simSpec.z)
        : ent.targetPos;

      const needsFloorChange = Math.abs(desired.y - ent.curPos.y) > 0.25;
      const distToElev = Math.hypot(ELEV_X - ent.curPos.x, ELEV_Z - ent.curPos.z);
      let isMovingHoriz = false, isRidingElevator = false;

      if (needsFloorChange) {
        if (distToElev > 0.22) {
          const step = Math.min(distToElev, dt * 4.2);
          ent.curPos.x += ((ELEV_X - ent.curPos.x) / distToElev) * step;
          ent.curPos.z += ((ELEV_Z - ent.curPos.z) / distToElev) * step;
          const moveRot = Math.atan2(ELEV_X - ent.curPos.x, ELEV_Z - ent.curPos.z);
          ent.group.rotation.y += (moveRot - ent.group.rotation.y) * Math.min(1, dt * 10);
          isMovingHoriz = true;
        } else {
          const dy = desired.y - ent.curPos.y;
          ent.curPos.y += Math.sign(dy) * Math.min(Math.abs(dy), dt * 5.6);
          if (Math.abs(desired.y - ent.curPos.y) <= 0.12) ent.curPos.y = desired.y;
          isRidingElevator = true;
        }
      } else {
        const dx = desired.x - ent.curPos.x;
        const dz = desired.z - ent.curPos.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.08) {
          const step = Math.min(dist, dt * 3.8);
          ent.curPos.x += (dx / dist) * step;
          ent.curPos.z += (dz / dist) * step;
          const moveRot = Math.atan2(dx, dz);
          ent.group.rotation.y += (moveRot - ent.group.rotation.y) * Math.min(1, dt * 10);
          isMovingHoriz = true;
        }
      }

      ent.currentLevel = ent.curPos.y < 3.0 ? 'L1' : (ent.curPos.y < 8.5 ? 'L2' : 'L3');
      ent.group.position.copy(ent.curPos);

      // Keep agents fully SOLID (not ghosted to 9% opacity!) when riding to or attending L2 briefing!
      if (simActive && state.simOverride === 'briefing') {
        setGroupGhostOpacity(ent.group, false);
      }

      // Determine speaking state (War Room turn or active conversation)
      let isSpeaking = false;
      for (const conv of state.activeConversations.values()) {
        if (conv.speakerKey === ent.key) isSpeaking = true;
      }

      // Expressive Face Blink & Talk Texture Swaps (0% VPS CPU!)
      if (p.faceMat && p.faceSet) {
        if (isSpeaking) {
          const talkOpen = Math.sin(t * 14) > 0;
          p.faceMat.map = talkOpen ? p.faceSet.talk : p.faceSet.open;
        } else if (now > p.nextBlinkAt) {
          p.faceMat.map = p.faceSet.blink;
          if (now > p.nextBlinkAt + 140) {
            p.nextBlinkAt = now + 2200 + Math.random() * 3800;
            p.faceMat.map = p.faceSet.open;
          }
        } else if (p.faceMat.map !== p.faceSet.open) {
          p.faceMat.map = p.faceSet.open;
        }
      }

      // Sculpted GLB Joint Animations (note Three.js Y-up: negative rotX swings forward toward +Z!)
      if (ent.isGLB && p.bodyPivot && p.leftArm && p.rightArm && p.leftLeg && p.rightLeg) {
        const baseY = p.baseHipsY || 0.90;
        if (isMovingHoriz) {
          const s = Math.sin(t * 9.0);
          p.bodyPivot.position.y = baseY + Math.abs(s) * 0.035;
          p.leftLeg.rotation.x = -s * 0.45;
          p.rightLeg.rotation.x = s * 0.45;
          if (p.leftShin) p.leftShin.rotation.x = Math.max(0, Math.cos(t * 9.0) * 0.32 + 0.10);
          if (p.rightShin) p.rightShin.rotation.x = Math.max(0, -Math.cos(t * 9.0) * 0.32 + 0.10);
          p.leftArm.rotation.x = s * 0.36;
          p.rightArm.rotation.x = -s * 0.36;
          if (p.leftForeArm) p.leftForeArm.rotation.x = -0.22;
          if (p.rightForeArm) p.rightForeArm.rotation.x = -0.22;
        } else if (isRidingElevator || (simActive && state.simOverride === 'briefing')) {
          const faceBriefing = state.commanderHolo && state.commanderHolo.active
            ? Math.atan2(-0.4 - ent.curPos.x, 0.2 - ent.curPos.z)
            : ent.targetRotY;
          ent.group.rotation.y += (faceBriefing - ent.group.rotation.y) * Math.min(1, dt * 6);
          p.bodyPivot.position.y = baseY + Math.sin(t * 1.9) * 0.008;
          p.leftLeg.rotation.x = 0; p.rightLeg.rotation.x = 0;
          if (p.leftShin) p.leftShin.rotation.x = 0;
          if (p.rightShin) p.rightShin.rotation.x = 0;
          p.leftArm.rotation.x = -0.10; p.rightArm.rotation.x = -0.10;
          if (p.leftForeArm) p.leftForeArm.rotation.x = -0.24;
          if (p.rightForeArm) p.rightForeArm.rotation.x = -0.24;
          if (p.headGroup) p.headGroup.rotation.x = simActive && state.simOverride === 'briefing' ? -0.34 : 0;
        } else {
          ent.group.rotation.y += (ent.targetRotY - ent.group.rotation.y) * Math.min(1, dt * 6);
          const isWorking = (ent.data.state === 'working') || (ent.type === 'teammate' && (ent.data.paired || ent.data.status === 'connected'));
          p.bodyPivot.position.y = baseY - 0.14 + Math.sin(t * 1.7) * 0.008;
          p.leftLeg.rotation.x = -1.32; p.rightLeg.rotation.x = -1.32;
          if (p.leftShin) p.leftShin.rotation.x = 1.28;
          if (p.rightShin) p.rightShin.rotation.x = 1.28;
          if (isSpeaking) {
            p.leftArm.rotation.x = -0.78 + Math.sin(t * 4.5) * 0.16;
            p.rightArm.rotation.x = -0.84 + Math.cos(t * 5.0) * 0.20;
            if (p.leftForeArm) p.leftForeArm.rotation.x = -0.58 + Math.cos(t * 5.2) * 0.18;
            if (p.rightForeArm) p.rightForeArm.rotation.x = -0.62 + Math.sin(t * 4.8) * 0.20;
            if (p.headGroup) p.headGroup.rotation.y = Math.sin(t * 2.4) * 0.18;
          } else if (isWorking) {
            p.leftArm.rotation.x = -0.86 + Math.sin(t * 13) * 0.06;
            p.rightArm.rotation.x = -0.86 + Math.cos(t * 13.7) * 0.06;
            if (p.leftForeArm) p.leftForeArm.rotation.x = -0.45 + Math.sin(t * 15) * 0.05;
            if (p.rightForeArm) p.rightForeArm.rotation.x = -0.45 + Math.cos(t * 15.5) * 0.05;
            if (p.headGroup) { p.headGroup.rotation.x = 0.12; p.headGroup.rotation.y = Math.sin(t * 0.8) * 0.12; }
          } else {
            p.leftArm.rotation.x = -0.55; p.rightArm.rotation.x = -0.55;
            if (p.leftForeArm) p.leftForeArm.rotation.x = -0.35;
            if (p.rightForeArm) p.rightForeArm.rotation.x = -0.35;
            if (p.headGroup) { p.headGroup.rotation.x = 0.04; p.headGroup.rotation.y = Math.sin(t * 0.5) * 0.08; }
          }
        }
      }

      if (state.activeLevel === 'all' || state.activeLevel === ent.level) {
        p.ringMat.opacity = (ent.key === state.selectedKey) ? 0.92 : (0.22 + 0.18 * (0.5 + 0.5 * Math.sin(t * (ent.data.state === 'working' ? 5.2 : 1.8))));
      }
      if (ent.screens) {
        const scrInt = (ent.data.state === 'working') ? (0.48 + 0.24 * Math.sin(t * 6.0)) : 0.24;
        ent.screens.forEach(s => { if (s.material) s.material.emissiveIntensity = scrInt; });
      }
    });

    // Animate L2 Boardroom Holograms (face-to-face talking & nodding choreography!)
    state.holograms.forEach(holo => {
      const conv = state.activeConversations.get(holo.roomId);
      const isSpk = conv && conv.speakerKey === holo.agentKey;
      const isRec = conv && conv.recipientKeys.includes(holo.agentKey);
      let desiredRotY = holo.baseRotY;
      if (isSpk && conv.recipientKeys.length > 0) {
        const targetHolo = Array.from(state.holograms.values()).find(h => h.roomId === holo.roomId && h.agentKey === conv.recipientKeys[0]);
        if (targetHolo) desiredRotY = Math.atan2(targetHolo.pos.x - holo.pos.x, targetHolo.pos.z - holo.pos.z);
      } else if (isRec) {
        const spkHolo = Array.from(state.holograms.values()).find(h => h.roomId === holo.roomId && h.agentKey === conv.speakerKey);
        if (spkHolo) desiredRotY = Math.atan2(spkHolo.pos.x - holo.pos.x, spkHolo.pos.z - holo.pos.z);
      }
      holo.group.rotation.y += (desiredRotY - holo.group.rotation.y) * Math.min(1, dt * 7);
      if (holo.parts.holoScanRing) holo.parts.holoScanRing.position.y = 0.25 + ((t * 0.65) % 1.45);
      if (holo.parts.bodyPivot && holo.parts.leftLeg && holo.parts.rightLeg) {
        holo.parts.bodyPivot.position.y = (holo.parts.baseHipsY || 0.90) - 0.14;
        holo.parts.leftLeg.rotation.x = -1.32; holo.parts.rightLeg.rotation.x = -1.32;
        if (holo.parts.leftShin) holo.parts.leftShin.rotation.x = 1.28;
        if (holo.parts.rightShin) holo.parts.rightShin.rotation.x = 1.28;
        if (isSpk && holo.parts.leftArm && holo.parts.rightArm) {
          holo.parts.leftArm.rotation.x = -0.82 + Math.sin(t * 5.2) * 0.18;
          holo.parts.rightArm.rotation.x = -0.92 + Math.cos(t * 5.6) * 0.22;
        } else if (isRec && holo.parts.headGroup) {
          holo.parts.headGroup.rotation.x = Math.sin(t * 5.0) * 0.10;
        }
      }
      if (holo.tetherDot && holo.tetherCurve) {
        holo.tetherDot.position.copy(holo.tetherCurve.getPoint((t * 0.36) % 1));
      }
    });

    // Animate L2↔L3 Emerald-Gold Scheduler / WA Bridge Conduit Packets
    state.bridgeConduits.forEach((bc, idx) => {
      bc.packets.forEach((pkt, pi) => {
        const u = ((t * 0.38) + idx * 0.17 + pi * 0.5) % 1;
        pkt.position.copy(bc.curve.getPoint(u));
      });
    });

    state.elevatorRings.forEach(ring => {
      ring.position.y = (((t * 0.22) + ring.userData.phase) % 1) * (ring.userData.shaftH || 8);
    });

    if (state.computeBay && state.computeBay.leds) {
      state.computeBay.leds.forEach(led => {
        if (led.userData.baseActive) led.visible = Math.sin(t * 7.5 + led.userData.phase) > -0.25;
      });
    }

    for (let i = state.activeBeams.length - 1; i >= 0; i--) {
      const b = state.activeBeams[i];
      const age = now - b.createdAt;
      if (age >= b.duration) {
        state.beamGroup.remove(b.mesh, b.dot);
        b.mesh.geometry.dispose(); b.mesh.material.dispose();
        b.dot.geometry.dispose(); b.dot.material.dispose();
        state.activeBeams.splice(i, 1);
      } else {
        b.mesh.material.opacity = Math.sin((age / b.duration) * Math.PI) * 0.78;
        b.dot.position.copy(b.curve.getPoint((age * 0.0009) % 1));
      }
    }
  }

  function renderLoop(now) {
    if (!state.running) return;
    state.rafId = requestAnimationFrame(renderLoop);
    const floorTab = document.getElementById('tab-floor');
    const isVisible = !document.hidden && floorTab && !floorTab.classList.contains('hidden');
    if (!isVisible || (typeof floorViewMode !== 'undefined' && floorViewMode !== '3d_spatial')) return;
    const dt = Math.min(0.05, (now - (state.lastFrameTime || now)) / 1000);
    state.lastFrameTime = now;
    state.elapsed += dt;
    updateCameraTransform(dt);
    animateEntities(state.elapsed, dt);
    state.renderer.render(state.scene, state.camera);
    projectLabelsToScreen();
  }

  function initThreeScene() {
    if (state.initialized || state.failed) return state.initialized;
    if (typeof THREE === 'undefined' || !supportsWebGL()) {
      state.failed = true;
      if (typeof setFloorViewMode === 'function') setFloorViewMode('hd_loft');
      return false;
    }
    const stageEl = document.getElementById('floor-3d-stage');
    const labelsEl = document.getElementById('floor-3d-labels');
    if (!stageEl) return false;
    state.stageEl = stageEl;
    state.labelsEl = labelsEl;
    state.popoutMode = document.body.classList.contains('floor-popout-mode') || (window.location.search || '').includes('popout=floor');
    state.cam.autoOrbit = state.popoutMode;
    state.cam.target = new THREE.Vector3(0.4, 4.6, 0.0);
    state.cam.desiredTarget = new THREE.Vector3(0.4, 4.6, 0.0);
    state.raycaster = new THREE.Raycaster();
    state.pointerNdc = new THREE.Vector2();

    const palette = THEME_PALETTES[typeof activeFloorTheme !== 'undefined' && THEME_PALETTES[activeFloorTheme] ? activeFloorTheme : 'obsidian'] || THEME_PALETTES.obsidian;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(palette.bg);
    scene.fog = new THREE.FogExp2(palette.fog, 0.010);
    state.scene = scene;

    const w = Math.max(320, stageEl.clientWidth || 1040);
    const h = Math.max(220, stageEl.clientHeight || 540);
    state.camera = new THREE.PerspectiveCamera(42, w / h, 0.2, 180);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.22;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.style.cursor = 'grab';
    stageEl.innerHTML = '';
    stageEl.appendChild(renderer.domElement);
    state.renderer = renderer;

    // Warm-cool architectural studio lighting rig
    scene.add(new THREE.HemisphereLight(0xe0ecff, 0x0f172a, 0.98));
    const keyLight = new THREE.DirectionalLight(palette.keyColor, 1.15);
    keyLight.position.set(16, 28, 20);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    const d = 22;
    keyLight.shadow.camera.left = -d; keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d; keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0008;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.52);
    rimLight.position.set(-18, 16, -16);
    scene.add(rimLight);
    const l2Glow = new THREE.PointLight(0x38bdf8, 0.65, 22);
    l2Glow.position.set(0, LEVEL_Y.L2 + 3.4, 2.0);
    scene.add(l2Glow);
    const l3Glow = new THREE.PointLight(0xffedd5, 0.85, 16);
    l3Glow.position.set(4.5, LEVEL_Y.L3 + 3.2, 2.0);
    scene.add(l3Glow);

    state.levelGroups.L1 = new THREE.Group();
    state.levelGroups.L2 = new THREE.Group();
    state.levelGroups.L3 = new THREE.Group();
    state.levelGroups.structure = new THREE.Group();
    state.beamGroup = new THREE.Group();
    scene.add(state.levelGroups.L1, state.levelGroups.L2, state.levelGroups.L3, state.levelGroups.structure, state.beamGroup);

    bindStageControls(renderer.domElement);
    if (typeof ResizeObserver !== 'undefined') {
      state.resizeObserver = new ResizeObserver(() => resizeFloor3D());
      state.resizeObserver.observe(stageEl);
    }
    window.addEventListener('resize', resizeFloor3D);

    state.initialized = true;
    loadExecutiveGLBTemplates();
    rebuildSceneFromTelemetry();
    setActiveLevel(state.activeLevel);
    updateCameraTransform(1);
    renderTickerUI();
    startPollingTelemetry();
    startRenderLoop();
    return true;
  }

  function resizeFloor3D() {
    if (!state.initialized || !state.stageEl || !state.renderer || !state.camera) return;
    const w = state.stageEl.clientWidth, h = state.stageEl.clientHeight;
    if (w < 10 || h < 10) return;
    state.camera.aspect = w / h;
    state.camera.updateProjectionMatrix();
    state.renderer.setSize(w, h);
  }

  function startRenderLoop() {
    if (state.running) return;
    state.running = true;
    state.lastFrameTime = performance.now();
    state.rafId = requestAnimationFrame(renderLoop);
  }

  function stopRenderLoop() {
    state.running = false;
    if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
  }

  async function fetchFloorTelemetry(force = false) {
    try {
      const res = await fetch(force ? '/api/floor/telemetry?force=true' : '/api/floor/telemetry');
      if (!res.ok) return;
      const data = await res.json();
      const firstLoad = !state.telemetry;
      state.telemetry = data;
      const sig = JSON.stringify({
        filter: state.fleetFilter,
        spot: state.spotlightRoomId,
        op: data.operator_name,
        fleets: (data.fleets || []).map(f => [f.key, (f.agents || []).map(a => [a.name, a.engine, a.state])]),
        rooms: (data.war_rooms || []).map(r => [r.id, r.name, r.participants, r.running_tasks, r.pending_inquiries, r.schedule_count]),
        tasks: (data.bg_tasks || []).length,
        teammates: (data.teammates || []).map(t => [t.id, t.paired, t.status]),
        links: (data.teammate_links || []).map(l => [l.room_id, l.teammate_id, l.kind, l.schedule_count]),
      });
      if (sig !== state.telemetrySignature) {
        state.telemetrySignature = sig;
        rebuildSceneFromTelemetry();
        if (firstLoad) setActiveLevel(state.activeLevel);
      } else {
        const model = getNormalizedSceneModel();
        updatePanoramicWallCanvas(model.wallRooms, model.teammateLinks);
        (data.fleets || []).forEach(f => {
          (f.agents || []).forEach(a => {
            const ent = state.entities.get(String(a.name || a.id).toLowerCase());
            if (ent) { ent.data.state = a.state; ent.data.action = a.action; }
          });
        });
      }
    } catch (e) {}
  }

  function startPollingTelemetry() {
    if (state.telemetryTimer) return;
    fetchFloorTelemetry(true);
    state.telemetryTimer = setInterval(() => {
      const floorTab = document.getElementById('tab-floor');
      if (!document.hidden && floorTab && !floorTab.classList.contains('hidden') && (typeof floorViewMode === 'undefined' || floorViewMode === '3d_spatial')) {
        fetchFloorTelemetry(false);
      }
    }, 4000);
  }

  // --- Public Integration API ---
  window.Floor3D = {
    activate() {
      const stageWrap = document.getElementById('floor-3d-wrapper');
      const canvas2d = document.getElementById('officeCanvas');
      if (stageWrap) stageWrap.classList.remove('hidden');
      if (canvas2d) canvas2d.classList.add('hidden');
      const ok = initThreeScene();
      if (ok) { setTimeout(resizeFloor3D, 30); startRenderLoop(); fetchFloorTelemetry(false); }
      return ok;
    },
    deactivate() {
      const stageWrap = document.getElementById('floor-3d-wrapper');
      const canvas2d = document.getElementById('officeCanvas');
      if (stageWrap) stageWrap.classList.add('hidden');
      if (canvas2d) canvas2d.classList.remove('hidden');
      stopRenderLoop();
    },
    resize: resizeFloor3D,
    applyTheme(themeKey) {
      const pal = THEME_PALETTES[themeKey] || THEME_PALETTES.obsidian;
      if (!state.initialized) return;
      state.scene.background = new THREE.Color(pal.bg);
      state.scene.fog = new THREE.FogExp2(pal.fog, 0.010);
      rebuildSceneFromTelemetry();
    },
    setCameraPreset,
    enterFirstPerson,
    exitFirstPerson,
    toggleFirstPerson,
    stepFpvFloor,
    setFpvTouchMove(dx, dy) {
      state.fpv.touchMove = { x: Number(dx) || 0, y: Number(dy) || 0 };
    },
    setActiveLevel,
    cycleLabelDensity,
    zoomStep(dir) {
      const factor = dir < 0 ? 0.78 : 1.26;
      state.cam.targetRadius = Math.max(3.5, Math.min(48, state.cam.targetRadius * factor));
      state.cam.userInteractedAt = performance.now();
    },
    toggleAutoOrbit() {
      state.cam.autoOrbit = !state.cam.autoOrbit;
      state.cam.userInteractedAt = 0;
      const btn = document.getElementById('btn-floor3d-orbit');
      if (btn) {
        btn.classList.toggle('bg-cyan-500/20', state.cam.autoOrbit);
        btn.classList.toggle('text-cyan-300', state.cam.autoOrbit);
        btn.classList.toggle('border-cyan-500/40', state.cam.autoOrbit);
      }
    },
    setFleetFilter(mode) {
      state.fleetFilter = mode || 'all';
      localStorage.setItem('nexusdesk_floor_fleet_filter', state.fleetFilter);
      state.telemetrySignature = '';
      rebuildSceneFromTelemetry();
      if (state.fleetFilter !== 'all') setActiveLevel('L1');
    },
    clearSpotlight() { if (state.spotlightRoomId) toggleRoomSpotlight(state.spotlightRoomId); },
    flyToEntity(entityKey) {
      const ent = state.entities.get(entityKey);
      if (ent) { setActiveLevel(ent.level); flyCameraTo(ent.curPos.x, ent.curPos.y + 1.1, ent.curPos.z, 6.2); }
    },
    toggleTicker() {
      state.tickerCollapsed = !state.tickerCollapsed;
      localStorage.setItem('nexusdesk_floor_ticker_collapsed_v2', state.tickerCollapsed ? 'true' : 'false');
      renderTickerUI();
    },
    onLiveEvent(type, data) {
      if (!data) return;
      if (type === 'war_room_speaker_start') {
        const rid = data.room_id || 'general';
        const agName = data.agent || data.speaker || '';
        if (agName) {
          state.activeSpeakers.set(rid, { agent: agName, since: performance.now(), engine: data.engine || '' });
          pushTickerEvent(`${agName} speaking in ${rid}`, 'active');
          triggerConversationChoreography(rid, agName, [], data.task_summary || 'Working turn...');
          state.telemetrySignature = '';
          fetchFloorTelemetry(true);
        }
      } else if (type === 'war_room_speaker_stop') {
        state.activeSpeakers.delete(data.room_id || 'general');
      } else if (type === 'war_room_message') {
        const sender = data.sender || '';
        const rid = data.room_id || 'general';
        const txt = String(data.text || '');
        if (sender && data.sender_type !== 'system') {
          const tagged = Array.isArray(data.mentions) && data.mentions.length
            ? data.mentions
            : Array.from(txt.matchAll(/@([a-zA-Z0-9_-]+)/g)).map(m => m[1]);
          pushTickerEvent(`${sender} → ${tagged.length ? '@' + tagged[0] : rid}`, 'info');
          triggerConversationChoreography(rid, sender, tagged, txt);
        }
      } else if (type === 'agent_shout') {
        const agName = data.agent || '';
        const msg = data.message || '';
        pushTickerEvent(`${agName}: ${msg}`, data.category === 'critical' ? 'alert' : 'info');
        const ent = state.entities.get(agName.toLowerCase());
        if (ent && ent.labelEl) {
          const bEl = ent.labelEl.querySelector('.floor3d-bubble');
          if (bEl) { bEl.textContent = msg; bEl.classList.remove('hidden'); setTimeout(() => bEl.classList.add('hidden'), (data.duration || 6) * 1000); }
        }
      } else if (type === 'agent_state') {
        const ent = state.entities.get(String(data.agent || '').toLowerCase());
        if (ent) { ent.data.state = data.state || 'idle'; pushTickerEvent(`${data.agent} → ${String(data.state || 'idle').toUpperCase()}`, data.state === 'working' ? 'active' : 'info'); }
      }
    },
    triggerSimulation(kind) {
      if (!state.initialized) return;
      const now = performance.now();
      state.simTargets.clear();
      if (kind === 'reset') {
        state.simOverride = null; state.simOverrideUntil = 0;
        pushTickerEvent('All specialists returning to home stations', 'info');
        return;
      }
      if (kind === 'briefing') {
        state.simOverride = 'briefing';
        state.simOverrideUntil = now + 22000;
        const pods = Array.from(state.roomPods.values());
        const podCursors = new Map();
        const allPeople = Array.from(state.entities.values());
        allPeople.forEach((ent, idx) => {
          // Prefer a boardroom the specialist belongs to; otherwise distribute cleanly across L2 boardrooms!
          let targetPod = null;
          if (ent.memberRooms && ent.memberRooms.length > 0) {
            targetPod = pods.find(p => p.data.id === ent.memberRooms[0].id) || null;
          }
          if (!targetPod && pods.length > 0) {
            targetPod = pods[idx % pods.length];
          }
          if (targetPod && targetPod.slots && targetPod.slots.length > 0) {
            const c = podCursors.get(targetPod.data.id) || 0;
            const slot = targetPod.slots[c % targetPod.slots.length];
            podCursors.set(targetPod.data.id, c + 1);
            state.simTargets.set(ent.key, {
              x: targetPod.pos.x + slot.dx,
              y: LEVEL_Y.L2,
              z: targetPod.pos.z + slot.dz,
            });
          } else {
            const ang = (idx / Math.max(1, allPeople.length)) * Math.PI * 2;
            state.simTargets.set(ent.key, { x: -0.4 + Math.cos(ang) * 3.8, y: LEVEL_Y.L2, z: 0.6 + Math.sin(ang) * 2.8 });
          }
          // Ensure rushing agents stay 100% solid (never transparent!)
          setGroupGhostOpacity(ent.group, false);
        });
        pushTickerEvent(`Commander ${state.operatorName} briefing convened inside L2 Boardrooms!`, 'active');
        setActiveLevel('L2');
      } else if (kind === 'gossip' || kind === 'restroom') {
        const idleEnts = Array.from(state.entities.values()).filter(e => e.type === 'agent' && e.data && e.data.state !== 'working');
        if (idleEnts.length === 0) { pushTickerEvent('All specialists currently working — break skipped', 'info'); return; }
        for (let i = idleEnts.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = idleEnts[i]; idleEnts[i] = idleEnts[j]; idleEnts[j] = tmp;
        }
        const chosen = idleEnts.slice(0, Math.min(idleEnts.length, Math.random() < 0.4 ? 3 : 2));
        state.simOverride = kind;
        state.simOverrideUntil = now + 9500;
        const spots = kind === 'gossip' ? [{ x: 7.8, z: 2.35 }, { x: 8.8, z: 2.45 }, { x: 9.6, z: 2.1 }] : [{ x: 7.4, z: 5.1 }, { x: 8.5, z: 5.4 }, { x: 6.4, z: 5.5 }];
        chosen.forEach((ent, i) => { const sp = spots[i % spots.length]; state.simTargets.set(ent.key, { x: sp.x, z: sp.z }); });
        pushTickerEvent(kind === 'gossip' ? `${chosen.map(e => e.data.name).join(', ')} at Coffee & Water Cooler` : `${chosen.map(e => e.data.name).join(', ')} on wellness break`, 'info');
      }
    },
    refresh() { state.telemetrySignature = ''; fetchFloorTelemetry(true); },
    // Expose camera helper for automated visual inspection tests
    focusPoint(x, y, z, radius = 10, theta = 0.25, phi = 1.05) {
      if (!state.cam.desiredTarget) return;
      state.cam.desiredTarget.set(x, y, z);
      state.cam.target.set(x, y, z);
      state.cam.targetRadius = state.cam.radius = radius;
      state.cam.targetTheta = state.cam.theta = theta;
      state.cam.targetPhi = state.cam.phi = phi;
      state.cam.userInteractedAt = performance.now();
    },
  };
})();
