[Unit]
Description=NexusDesk Multi-Fleet Control Plane
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User={{RUN_USER}}
WorkingDirectory={{PROJECT_DIR}}
ExecStart={{PYTHON_BIN}} {{PROJECT_DIR}}/backend/server.py
Restart=on-failure
RestartSec=3
Environment=PYTHONUNBUFFERED=1
ProtectHome=false

[Install]
WantedBy=multi-user.target
