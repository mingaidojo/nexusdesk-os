# NexusDesk OS

> **Autonomous Multi-Instance AI Mission Control & Virtual Office Floor (`v2.0.0`)**  
> *Open-Source Edition — Developed & maintained by **Nexus Vantage Labs**.*

---

## Overview

**NexusDesk OS** is a self-hosted control plane and visual operations center for multi-agent autonomous AI fleets across **5 CLI engines**: `hermes`, `claude`, `opencode`, `codex`, and `agy`.

### Key Capabilities (Open-Source Edition)
- **Native Agents (Zero-CLI Inference):** Spawn built-in ReAct agents directly from the UI using free or custom OpenAI-compatible / Gemini / OpenRouter / Groq / Ollama inference APIs—no local CLI setup required.
- **AgentFloor 3D (Multi-Level Glass Building + 1st-Person View):** Interactive Three.js command tower with `L1` Operations Ground, `L2` Hybrid War Rooms, sculpted human avatars, and eye-level **1st-Person Walkthrough** (`WASD` / Drag-Look), plus 2D Pixel Loft fallback.
- **Cross-Fleet Agent Search:** Instantly search and filter agents across all fleets by name, role, engine, model, or fleet under `Intelligence → Agents`.
- **Outbound & Residential Proxy Pool:** Multi-profile `HTTP` / `HTTPS` / `SOCKS5H` / `WS` / `WSS` pool with 4 load-balancing algorithms (`Failover`, `Round-Robin`, `Weighted`, `Sticky Room`), per-War-Room overrides, and zero-token trigger-gated env injection.
- **1-on-1 Direct Chat & Neural TTS/STT:** Direct console chat per agent with dynamic model selection, live stdout streaming preview, Edge-TTS neural voices, and browser Web Speech recognition.
- **War Rooms (OSS Edition):** Persistent conference rooms (**`#general` + up to 3 custom rooms**, up to 3 agents per room) with participant management, speaker stage, and roundtable deliberation.
- **Workflows DAG & Crons:** Visual multi-step DAG pipelines and UTC/local schedule management.
- **Memory / Wiki & Tools:** Local memory vault, session history, and MCP tool configuration.
- **Omnichannel Gateways:** Control War Rooms and workflows from your phone via **WhatsApp (Baileys QR)**, **Telegram Bot**, **Email**, and **Webhooks** (`/global` & `/room`).

---

## Quickstart

### Option 1: 1-Click Universal Installer (Linux & macOS)
```bash
# Single-user mode (default, zero root required; installs LaunchAgent on macOS):
curl -fsSL https://raw.githubusercontent.com/mingaidojo/nexusdesk-os/main/install.sh | bash

# Multi-user Linux VPS-wide fleet mode (requires sudo):
sudo ./install.sh --multi-user
```
Manage with `./install.sh --status | --update | --uninstall [--purge]`.

### Option 2: Windows & macOS Desktop Launchers (Web UI)
- **Windows:** Double-click **`start.bat`** or run `powershell -ExecutionPolicy Bypass -File .\install.ps1` *(auto-creates `.venv`, installs deps, builds the frontend, starts `backend/server.py`, and opens `http://127.0.0.1:9200` in single-user mode)*.
- **macOS:** Double-click **`start.command`** *(or run `./install.sh` for background LaunchAgent auto-start)*.

### Option 3: Android & iOS (Thin Remote Client — PWA)
Run NexusDesk OS on your **Linux VPS, Windows PC, or Mac**, then open its URL (via **Tailscale**, **Cloudflare Tunnel**, or HTTPS reverse proxy) in **Chrome (Android)** or **Safari (iOS)** and tap **Add to Home Screen** — or control your fleet through the built-in **WhatsApp / Telegram gateways**.

Every push is automatically tested across **`ubuntu-latest`**, **`macos-latest`**, and **`windows-latest`** via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

### Option 4: GitHub Codespaces
1. Click **`<> Code` → `Codespaces` → `Create codespace on main`**.
2. Once setup completes, run:
   ```bash
   python3 backend/server.py
   ```
3. Open forwarded port **`9200`** from the **Ports** tab.

### Option 2: Docker Compose
```bash
cp .env.example .env
docker compose up -d --build
```
Open `http://127.0.0.1:9200` in Chrome or Edge.

### Option 3: Local Python (1-Command Setup)
```bash
./manage.sh install
./.venv/bin/python backend/server.py
```
*(Or manually: `python3 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt && cp .env.example .env && python3 frontend/build.py && python3 backend/server.py`)*
Open `http://127.0.0.1:9200` in Chrome or Edge.

### Managing as a Systemd Service
Use [`manage.sh`](manage.sh) for day-to-day daemon operations:
```bash
./manage.sh status     # Check service & listening port
./manage.sh restart    # Reload systemd units + restart nexusdesk
./manage.sh logs       # Tail live journalctl logs
./manage.sh build      # Compile frontend bundle
```

---

## Architecture

- **Backend (`backend/`):** FastAPI + Uvicorn (configurable via `NEXUSDESK_HOST` / `NEXUSDESK_PORT`, default `127.0.0.1:9200`) with modular domain packages (`routers/`, `services/`, `core/`, `schemas/`) and an optional `backend/plugins/` extension hook.
- **Frontend (`frontend/`):** Zero-dependency partial compiler ([`frontend/build.py`](frontend/build.py)) assembling HTML partials (`src/templates/`) and modular JS (`src/js/`) into `frontend/dist/index.html`.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for topology and WebSocket contracts.

---

## Versioning & Documentation

- **Current Version:** [`VERSION`](VERSION) (`2.0.0`)
- **Release Notes:** [`CHANGELOG.md`](CHANGELOG.md)
- **Architecture:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **MCP Integration Guide:** [`docs/MCP_GUIDE.md`](docs/MCP_GUIDE.md)
- **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md)
- **Versioning Workflow:** [`docs/VERSIONING_AND_RELEASES.md`](docs/VERSIONING_AND_RELEASES.md)

---

## NexusDesk OS vs. NexusDesk Cloud / Pro

| Feature | NexusDesk OS (MIT) | NexusDesk Cloud / Pro |
| :--- | :---: | :---: |
| **Built-in Native Agents** (BYO API key) | Up to 3 | Unlimited |
| **External CLI Engine Connectors** (BYO, not bundled: `hermes`, `claude`, `opencode`, `codex`, `agy`) | Supported | Supported |
| **AgentFloor** (2D Blueprint & Isometric Pixel Loft) | ✅ | ✅ |
| **1-on-1 Direct Chat & Neural TTS/STT** | ✅ | ✅ |
| **Workflows DAG, Crons & Memory/Wiki** | ✅ | ✅ |
| **War Rooms** | `#general` + up to 3 custom rooms (3 agents/room) | **Unlimited** rooms, agents & async sandboxes |
| **Chat Agents & WhatsApp Studio** (Baileys multi-SIM, `.xlsx` sync) | — | ✅ |
| **Omnichannel Gateways** (WhatsApp QR, Telegram `/global` & `/room`, Email, Webhooks) | ✅ | ✅ |
| **Self-Evolving Hub & Snapshot Vault** | — | ✅ |
| **Multi-Tenant SaaS Starter, White-Label, Team RBAC & Billing** *(Coming Soon)* | — | 🔜 |

---

## License

Released under the [MIT License](./LICENSE).  
Copyright © 2026 **Nexus Vantage Labs**. All rights reserved.
