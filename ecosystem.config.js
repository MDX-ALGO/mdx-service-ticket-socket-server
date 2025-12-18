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
