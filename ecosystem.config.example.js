/**
 * Ejemplo de configuración PM2 para despliegues en VPS Linux.
 * Uso:
 *   cp ecosystem.config.example.js ecosystem.config.js
 *   pm2 start ecosystem.config.js
 *   pm2 save
 */
module.exports = {
  apps: [
    {
      name: "anime1v-api",
      script: "src/server.js",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "900M",
      env: {
        NODE_ENV: "production",
        PORT: 3000,
        TRUST_PROXY: "true",
        MAX_CONCURRENT_PAGES: "2",
        CACHE_ENABLED: "true",
        CACHE_TTL_MS: "180000",
        CACHE_MAX_ENTRIES: "500",
      },
    },
  ],
};
