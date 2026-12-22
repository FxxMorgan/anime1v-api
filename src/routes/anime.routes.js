const express = require("express");
const axios = require("axios");
const { requireApiKey } = require("../middlewares/auth");
const { dailyRateLimit } = require("../middlewares/rate-limit");
const animeService = require("../services/anime.service");
const downloadService = require("../services/download.service");
const { resolveEmbedUrl, verifyStreamReachable } = require("../utils/resolvers");
const { apiCache } = require("../utils/cache");
const { assertSafePublicUrlAsync } = require("../utils/security");
const { ApiError } = require("../utils/api-error");

const router = express.Router();
const MAX_IMAGE_PROXY_BYTES = 10 * 1024 * 1024; // 10 MB

function asyncHandler(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (error) {
      next(error);
    }
  };
}

router.get(
  "/image-proxy",
  asyncHandler(async (req, res) => {
    const { url } = req.query;
    if (!url || typeof url !== "string") {
      throw new ApiError(400, "Se requiere el parametro url");
    }

    const parsedUrl = await assertSafePublicUrlAsync(url);

    let response;
    try {
      response = await axios.get(parsedUrl.href, {
        responseType: "stream",
        maxContentLength: MAX_IMAGE_PROXY_BYTES,
        maxBodyLength: MAX_IMAGE_PROXY_BYTES,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Referer: parsedUrl.origin,
        },
        timeout: 10000,
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(502, "Error al descargar la imagen de portada", err.message);
    }

    const contentType = String(response.headers["content-type"] || "").toLowerCase();
    if (!contentType.startsWith("image/")) {
      if (response.data && typeof response.data.destroy === "function") {
        response.data.destroy();
      }
      throw new ApiError(415, "El recurso remoto no es una imagen valida");
    }

    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    response.data.pipe(res);
  })
);

router.use(requireApiKey, dailyRateLimit);

router.get("/providers", (_req, res) => {
  res.status(200).json({
    success: true,
    data: {
      providers: animeService.getProviders(),
    },
  });
});

router.get(
  "/search",
  asyncHandler(async (req, res) => {
    const options = { nocache: req.query.nocache === "true" };
    const response = await animeService.searchAnime(req.query.q, req.query.domain, options);
    res.status(200).json(response);
  })
);

router.get(
  "/info",
  asyncHandler(async (req, res) => {
    if (!req.query.url) {
      throw new ApiError(400, "Se requiere el parametro url");
    }

    const options = { nocache: req.query.nocache === "true" };
    const response = await animeService.getAnimeInfo(req.query.url, options);
    res.status(200).json(response);
  })
);

router.get(
  "/episode",
  asyncHandler(async (req, res) => {
    if (!req.query.url) {
      throw new ApiError(400, "Se requiere el parametro url");
    }

    const options = { nocache: req.query.nocache === "true" };
    const response = await animeService.getEpisodeLinks(
      req.query.url,
      req.query.includeMega,
      req.query.excludeServers,
      options
    );
    res.status(200).json(response);
  })
);

router.get(
  "/catalog",
  asyncHandler(async (req, res) => {
    const requestedProvider = String(req.query.provider || req.query.domain || "animeav1")
      .trim()
      .toLowerCase();
    const page = req.query.page || "1";
    const genre = req.query.genre || "";
    const nocache = req.query.nocache === "true";

    let service;
    let effectiveProvider = requestedProvider;

    if (requestedProvider === "mock") {
      service = require("../services/mock.service");
    } else if (requestedProvider === "jkanime") {
      service = require("../services/jkanime.service");
    } else if (requestedProvider === "tioanime") {
      service = require("../services/tioanime.service");
    } else if (requestedProvider === "monoschinos") {
      service = require("../services/monoschinos.service");
    } else if (requestedProvider === "hentaila") {
      service = require("../services/hentaila.service");
    } else {
      service = require("../services/animeav1.service");
      effectiveProvider = "animeav1";
    }

    if (typeof service.getCatalog !== "function") {
      console.log(
        `[ANIME CATALOG] Selected provider ${requestedProvider} does not support getCatalog. Falling back to AnimeAV1.`
      );
      service = require("../services/animeav1.service");
      effectiveProvider = "animeav1";
    }

    const isMock = effectiveProvider === "mock";
    const cacheKey = `catalog:${effectiveProvider}:${String(page).trim()}:${String(genre).trim().toLowerCase()}`;

    if (!nocache && !isMock) {
      const cached = await apiCache.getAsync(cacheKey);
      if (cached) {
        return res.status(200).json(JSON.parse(JSON.stringify(cached)));
      }
    }

    const response = await service.getCatalog(req.query.page, req.query.genre);

    if (response && response.data && Array.isArray(response.data.results)) {
      response.data.results.forEach((item) => {
        if (item.url) item.slug = item.url;
        item.provider = effectiveProvider;
      });
    }

    if (!isMock) {
      await apiCache.setAsync(cacheKey, JSON.parse(JSON.stringify(response)));
    }

    return res.status(200).json(response);
  })
);

router.get(
  "/resolve",
  asyncHandler(async (req, res) => {
    let urls = [];
    if (req.query.urls) {
      try {
        urls = JSON.parse(req.query.urls);
        if (!Array.isArray(urls)) urls = [urls];
      } catch (_e) {
        urls = [req.query.urls];
      }
    } else if (req.query.url) {
      urls = [req.query.url];
    }

    if (urls.length === 0) {
      throw new ApiError(400, "Se requiere el parametro url o urls");
    }

    const resolvePromises = urls.map(async (url) => {
      try {
        const directUrl = await resolveEmbedUrl(url);
        if (directUrl && directUrl !== url) {
          const reachable = await verifyStreamReachable(directUrl, url);
          if (!reachable) {
            console.warn(`[RESOLVE CASCADE] Stream no alcanzable/403 desde ${url}`);
            throw new Error("Stream no alcanzable");
          }

          let server = "unknown";
          if (url.includes("voe")) server = "voe";
          else if (url.includes("tape")) server = "streamtape";
          else if (
            url.includes("wish") ||
            url.includes("niramirus") ||
            url.includes("asnwish")
          )
            server = "streamwish";
          else if (url.includes("zilla")) server = "hls";
          else if (url.includes("yourupload")) server = "yourupload";
          else if (url.includes("pixeldrain")) server = "pixeldrain";
          else if (url.includes("vidhide") || url.includes("ryderjet")) server = "vidhide";
          else if (url.includes("dood")) server = "doodstream";

          const mediaType = /\.m3u8|\/m3u8\//i.test(directUrl) ? "hls" : "mp4";
          const result = {
            success: true,
            server,
            mediaType,
            streamUrl: directUrl,
            resolvedFrom: url,
          };

          const mediaProxyBase = (process.env.MEDIA_PROXY_URL || "").trim().replace(/\/+$/, "");
          if (mediaProxyBase) {
            const proxyEndpoint = mediaType === "hls" ? "hls" : "segment";
            const params = new URLSearchParams({ url: directUrl, referer: url });
            result.proxyStreamUrl = `${mediaProxyBase}/${proxyEndpoint}?${params.toString()}`;
          }

          return result;
        }
      } catch (err) {
        console.warn(`[RESOLVE CASCADE] Fallo en ${url}: ${err.message}`);
      }
      throw new Error("No se pudo resolver");
    });

    try {
      // Carrera en paralelo: el primer servidor que resuelva con éxito entrega el OK e interrumpe la espera de los demás
      const fastestResult = await Promise.any(resolvePromises);
      return res.status(200).json(fastestResult);
    } catch (_err) {
      throw new ApiError(404, "No se pudo obtener el enlace de streaming directo en ningún servidor");
    }
  })
);

router.post(
  "/download",
  asyncHandler(async (req, res) => {
    const baseUrl = `${req.protocol}://${req.get("host")}`;
    const data = downloadService.createDownload(req.body || {}, baseUrl);

    res.status(200).json({
      success: true,
      data,
    });
  })
);

router.get(
  "/download/:id",
  asyncHandler(async (req, res) => {
    const data = downloadService.getDownload(req.params.id);

    res.status(200).json({
      success: true,
      data,
    });
  })
);

const handleBatchCreate = asyncHandler(async (req, res) => {
  const baseUrl = `${req.protocol}://${req.get("host")}`;
  const data = downloadService.createBatch(req.body || {}, baseUrl);

  res.status(200).json({
    success: true,
    data,
  });
});

router.post("/batch-download", handleBatchCreate);
router.post("/batch", handleBatchCreate);

router.get(
  "/batch/:id",
  asyncHandler(async (req, res) => {
    const data = downloadService.getBatch(req.params.id);

    res.status(200).json({
      success: true,
      data,
    });
  })
);

module.exports = router;
