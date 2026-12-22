require("dotenv").config();

const path = require("node:path");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const pkg = require("../package.json");
const animeRoutes = require("./routes/anime.routes");
const animeService = require("./services/anime.service");
const downloadService = require("./services/download.service");
const { apiCache } = require("./utils/cache");
const { cleanup: cleanupBrowser, getBrowserStats } = require("./utils/browser");
const { ApiError } = require("./utils/api-error");

const app = express();
const port = Number(process.env.PORT || 3000);

app.set("trust proxy", process.env.TRUST_PROXY === "false" ? false : 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: false,
  })
);
app.use(cors());
app.use(express.json({ limit: "1mb" }));
if (process.env.NODE_ENV !== "test") {
  app.use(morgan("dev"));
}

const downloadsDir = downloadService.getDownloadsDir();
const staticDownloadOptions = {
  index: false,
  fallthrough: false,
  setHeaders: (res, filePath) => {
    res.setHeader("Content-Disposition", `attachment; filename="${path.basename(filePath)}"`);
  },
};

app.use("/downloads", express.static(downloadsDir, staticDownloadOptions));
app.use("/api/downloads", express.static(downloadsDir, staticDownloadOptions));
app.use(express.static(path.join(__dirname, "../public")));

function buildApiInfo() {
  return {
    success: true,
    message: "Anime1v API backend",
    version: pkg.version,
    author: pkg.author || "FxxMorgan",
    endpoints: {
      health: "/health",
      modern: [
        "/api/v1/anime/providers",
        "/api/v1/anime/search",
        "/api/v1/anime/catalog",
        "/api/v1/anime/info",
        "/api/v1/anime/episode",
        "/api/v1/anime/resolve",
        "/api/v1/anime/image-proxy",
        "/api/v1/anime/download",
        "/api/v1/anime/batch-download",
        "/api/v1/anime/batch",
      ],
      legacy: ["/api/anime1v/search", "/api/anime1v/info", "/api/anime1v/episode"],
    },
  };
}

app.get("/api", (_req, res) => {
  res.status(200).json(buildApiInfo());
});

app.get("/api/v1", (_req, res) => {
  res.status(200).json(buildApiInfo());
});

app.get("/", (_req, res) => {
  res.status(200).json(buildApiInfo());
});

app.get("/health", (_req, res) => {
  const memoryUsage = process.memoryUsage();
  res.status(200).json({
    success: true,
    status: "ok",
    version: pkg.version,
    uptimeSeconds: Math.floor(process.uptime()),
    memoryMb: Number((memoryUsage.rss / (1024 * 1024)).toFixed(1)),
    cache: apiCache.getStats(),
    browser: getBrowserStats(),
    providers: animeService.getProviders().map((p) => p.id),
    mediaProxyUrl: process.env.MEDIA_PROXY_URL || null,
  });
});

app.use("/api/v1/anime", animeRoutes);
app.use("/api/anime1v", animeRoutes);

app.use((_req, _res, next) => {
  next(new ApiError(404, "Endpoint no encontrado"));
});

app.use((error, _req, res, _next) => {
  const statusCode = error.statusCode || 500;

  const response = {
    success: false,
    message: error.message || "Error interno del servidor",
  };

  if (process.env.NODE_ENV !== "production" && error.details) {
    response.error = error.details;
  }

  res.status(statusCode).json(response);
});

function startServer(listenPort = port) {
  const server = app.listen(listenPort, () => {
    // eslint-disable-next-line no-console
    console.log(`Anime1v API v${pkg.version} listening on http://localhost:${listenPort}`);
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received. Closing HTTP server and browser...`);

    server.close(async () => {
      await Promise.allSettled([cleanupBrowser(), apiCache.close()]);
      process.exit(0);
    });

    // Force exit fallback after 10s
    setTimeout(async () => {
      await Promise.allSettled([cleanupBrowser(), apiCache.close()]);
      process.exit(1);
    }, 10000).unref();
  };

  process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
  process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
