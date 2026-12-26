# MCP Server Integration Guide

NexusDesk OS supports connecting **Model Context Protocol (MCP)** servers so your agents can use external tools (GitHub, SQLite, Filesystem, Linear, Slack, Stripe, etc.) without custom backend code.

---

## Supported Transports

| Transport | Best For | Example |
|---|---|---|
| **`stdio`** | Local CLI / `npx` / Python tools running on the same host | `npx -y @modelcontextprotocol/server-github` |
| **`sse` / HTTP** | Remote or shared MCP services reachable over LAN/Tailscale/HTTPS | `https://mcp.example.com/sse` |

---

## Quick Setup (UI)

1. Open **Knowledge & Tools → Tools Catalog** (or **Configured Tools**).
2. Choose a preset or click **Add Custom MCP Server**.
3. Configure:
   - **Name** (e.g. `github`, `sqlite`, `filesystem`)
   - **Transport** (`stdio` or `sse`)
   - **Command & Args** (for `stdio`) or **Endpoint URL** (for `sse`)
   - **Environment Variables** (e.g. `GITHUB_PERSONAL_ACCESS_TOKEN=...`) — stored locally and never committed to git.
4. Click **Save** and assign the tool to the agents that need it in **Tool Matrix**.

---

## Common `stdio` Examples

### GitHub
- **Command:** `npx`
- **Args:** `["-y", "@modelcontextprotocol/server-github"]`
- **Env:** `GITHUB_PERSONAL_ACCESS_TOKEN=ghp_...`

### Local Filesystem (Scoped)
- **Command:** `npx` *(on Windows, NexusDesk resolves `npx.cmd` via `PATH`)*
- **Args (Linux/macOS):** `["-y", "@modelcontextprotocol/server-filesystem", "/path/to/allowed/dir"]`
- **Args (Windows):** `["-y", "@modelcontextprotocol/server-filesystem", "C:\\path\\to\\allowed\\dir"]`

### SQLite Database
- **Command:** `npx`
- **Args (Linux/macOS):** `["-y", "mcp-server-sqlite-npx", "/path/to/database.db"]`
- **Args (Windows):** `["-y", "mcp-server-sqlite-npx", "C:\\path\\to\\database.db"]`

---

## Security Best Practices

- **Scope filesystem paths** strictly to the workspace or deliverables directory — never expose `/`.
- **Keep API tokens in local config only** (`backend/data/*` is gitignored).
- **Use least-privilege tokens** (read-only where possible) and assign tools only to the agents that require them via **Tool Matrix**.
