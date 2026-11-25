module.exports = {
    apps: [
        {
            name: "service-tickets-socket",
            script: "./server.js",
            instances: 1,
            exec_mode: "fork",
            env: {
                NODE_ENV: "production",
                PORT: 3001,
                // Required on the host. Comma-separated browser origins.
                // Do not use "*". An empty value fails closed (no cross-origin).
                // Do not commit a real origin list; set it in the host environment.
                ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || "",
                // Required on the host. Shared with the portal as the
                // x-emit-secret header and as the HMAC key for staff tokens.
                // An empty value fails closed. Do not commit a real secret.
                SOCKET_EMIT_SECRET: process.env.SOCKET_EMIT_SECRET || "",
            },
            error_file: "./logs/error.log",
            out_file: "./logs/out.log",
            log_date_format: "YYYY-MM-DD HH:mm:ss Z",
            merge_logs: true,
            autorestart: true,
            max_memory_restart: "500M",
            watch: false,
            ignore_watch: ["node_modules", "logs"],
        },
    ],
};
