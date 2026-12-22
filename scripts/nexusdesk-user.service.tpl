[Unit]
Description=NexusDesk OS (Single-User Control Plane)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory={{PROJECT_DIR}}
ExecStart={{PYTHON_BIN}} {{PROJECT_DIR}}/backend/server.py
Restart=on-failure
RestartSec=3
Environment=PYTHONUNBUFFERED=1
NoNewPrivileges=true

[Install]
WantedBy=default.target
