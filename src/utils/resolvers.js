const axios = require("axios");
const cheerio = require("cheerio");
const { URL } = require("node:url");
const { ApiError } = require("./api-error");
const {
  DEFAULT_HEADERS,
  fetchHtmlWithHeaders,
  findFirstUrl,
  isLikelyVideoUrl,
  normalizeExtractedUrl,
} = require("./http");

// Shared browser instance with concurrency semaphore
const { withPage } = require("./browser");

// yt-dlp high-speed resolver
const ytdlpResolver = require("./resolvers/ytdlp.resolver");

// Modular high-performance resolvers
const { extractVoe } = require("./resolvers/voe.resolver");
const { extractStreamwish } = require("./resolvers/streamwish.resolver");
const { extractStreamtape } = require("./resolvers/streamtape.resolver");

const DEBUG_MODE = process.env.DEBUG_RESOLVER === "true" || process.env.DEBUG_DOWNLOAD === "true";

function debugLog(server, message, data) {
  if (!DEBUG_MODE) {
    return;
  }
  const timestamp = new Date().toISOString();
  const header = `[${timestamp}] [${server}] ${message}`;
  if (data) {
    console.log(header, typeof data === "string" ? data.slice(0, 500) : data);
  } else {
    console.log(header);
  }
}

function getRefererForUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}/`;
  } catch (_error) {
    return "https://www.animeav1.com/";
  }
}

async function resolveEmbedWithPuppeteer(url, referer) {
  debugLog("Puppeteer", "Resolving URL", url);
  try {
    const html = await withPage(async (page) => {
      if (referer) {
        await page.setExtraHTTPHeaders({ Referer: referer });
      }

      // 1. Activar interceptación de peticiones de red
      await page.setRequestInterception(true);

      let interceptedUrl = null;
      page.on("request", (req) => {
        const rUrl = req.url();
        const type = req.resourceType();

        // Capturar la URL del stream de video objetivo
        const isMedia = /\.(?:m3u8|mp4)(?:\?|#|$)/i.test(rUrl);
        if (
          !interceptedUrl &&
          type !== "document" &&
          isMedia &&
          !rUrl.startsWith("blob:") &&
          !rUrl.includes("blank")
        ) {
          interceptedUrl = rUrl;
        }

        // 2. Bloquear elementos pesados que no aportan a la extracción
        const blockTypes = ["image", "stylesheet", "font"];
        if (blockTypes.includes(type)) {
          req.abort();
          return;
        }

        // 3. Bloquear dominios y scripts de redes de publicidad invasivas
        const isAd = /(google-analytics|doubleclick|adsterra|exoclick|popads|propellerads|clickadu|popcash|adnxs|mgid|outbrain|taboola|histats|amung|jads|ero-advertising|realsrv|admaven|coinhive|monetize|track|adshost|adsrv|a.bestcontent|a.shorte)/i.test(rUrl);
        if (isAd || (type === "script" && !rUrl.includes("player") && !rUrl.includes("video") && !rUrl.includes("jwplatform") && !rUrl.includes("plyr"))) {
          req.abort();
          return;
        }

        req.continue();
      });

      // Wait for page to load
      await page.goto(url, { waitUntil: "networkidle2", timeout: 15000 });

      // Attempt to click play buttons to trigger video load
      try {
        const playBtnSelectors =
          ".play-button, button, .vjs-big-play-button, [role='button'], .jw-icon-display, .plyr__control--overlaid";
        const playBtn = await page.$(playBtnSelectors);
        if (playBtn) await playBtn.click();
      } catch (_e) {}

      // Wait for potential JS to execute and requests to fire
      await new Promise((r) => setTimeout(r, 4000));

      // Try clicking inside iframes
      if (!interceptedUrl) {
        for (const frame of page.frames()) {
          try {
            const playBtn = await frame.$(
              ".play-button, button, .vjs-big-play-button, [role='button'], .jw-icon-display, .plyr__control--overlaid"
            );
            if (playBtn) await playBtn.click();
          } catch (_e) {}
        }
        await new Promise((r) => setTimeout(r, 3000));
      }

      if (interceptedUrl) {
        debugLog("Puppeteer", "Intercepted media URL", interceptedUrl);
        return { interceptedUrl };
      }

      return { html: await page.content() };
    });

    if (html && html.interceptedUrl) {
      return html.interceptedUrl;
    }

    const pageHtml = html?.html || "";
    debugLog("Puppeteer", "Fetched HTML length", pageHtml.length);

    const $ = cheerio.load(pageHtml);

    // Try many patterns
    const patterns = [
      /sources?\s*:\s*\[\s*\{[^}]*(?:file|src)\s*:\s*['"]([^'"]+)['"]/i,
      /"file"\s*:\s*"([^"]+)"/i,
      /"source"\s*:\s*"([^"]+)"/i,
      /"video"\s*:\s*"([^"]+)"/i,
      /(https?:\/\/[^\s"'>]+\.(?:mp4|m3u8)[^\s"'>]*)/i,
      /video\s*src\s*=\s*["']([^"']+)["']/i,
      /source\s+src\s*=\s*["']([^"']+)["']/i,
      /data-src\s*=\s*["']([^"']+)["']/i,
    ];

    for (const pattern of patterns) {
      const match = pageHtml.match(pattern);
      if (match && match[1] && isLikelyVideoUrl(match[1])) {
        debugLog("Puppeteer", "Found URL", match[1]);
        return match[1];
      }
    }

    // Try video element
    const videoSrc = $("video").attr("src");
    if (videoSrc && isLikelyVideoUrl(videoSrc)) {
      return videoSrc;
    }

    // Try data attributes
    const dataElements = $("[data-src], [data-source], [data-video], [data-file]");
    for (let i = 0; i < dataElements.length; i++) {
      const dataSrc =
        $(dataElements[i]).attr("data-src") || $(dataElements[i]).attr("data-source");
      if (dataSrc && isLikelyVideoUrl(dataSrc)) {
        return dataSrc;
      }
    }

    return null;
  } catch (err) {
    debugLog("Puppeteer", "Error", err.message);
    return null;
  }
}

async function resolveVidhideUrl(url, referer) {
  debugLog("Vidhide", "Resolving URL", url);
  try {
    const { html } = await fetchHtmlWithHeaders(url, referer);
    debugLog("Vidhide", "Fetched HTML length", html.length);

    const extracted = findFirstUrl(html, [
      /sources?\s*:\s*\[\s*\{[^}]*(?:file|src)\s*:\s*["'](https?:\/\/[^"']+)["']/i,
      /"file"\s*:\s*"([^"]+)"/i,
      /"source"\s*:\s*"([^"]+)"/i,
      /file\s*:\s*'([^']+)'/i,
      /setup\([^)]*file[^)]*\)/i,
    ]);

    if (extracted) {
      debugLog("Vidhide", "Found URL", extracted);
      return extracted;
    }

    debugLog("Vidhide", "No URL found");
    return null;
  } catch (err) {
    debugLog("Vidhide", "Error", err.message);
    return null;
  }
}

async function resolveHqqUrl(url, referer) {
  debugLog("Hqq/Netu", "Resolving URL", url);
  try {
    const { html } = await fetchHtmlWithHeaders(url, referer);
    debugLog("Hqq/Netu", "Fetched HTML length", html.length);

    const extracted = findFirstUrl(html, [
      /sources?\s*:\s*\[\s*\{[^}]*file\s*:\s*["'](https?:\/\/[^"']+)["']/i,
      /file\s*:\s*"([^"]+\.mp4[^"]*)"/i,
      /video(?:\d+)?\s*=\s*["']([^"']+\.mp4[^"']+)["']/i,
    ]);

    if (extracted) {
      debugLog("Hqq/Netu", "Found URL", extracted);
      return extracted;
    }

    debugLog("Hqq/Netu", "No URL found");
    return null;
  } catch (err) {
    debugLog("Hqq/Netu", "Error", err.message);
    return null;
  }
}

async function resolveMixdropUrl(url, referer) {
  debugLog("Mixdrop", "Resolving URL", url);
  try {
    const { html } = await fetchHtmlWithHeaders(url, referer);
    debugLog("Mixdrop", "Fetched HTML length", html.length);

    const patterns = [
      /MDCore\.wurl\s*=\s*"([^"]+)"/i,
      /MDCore\.vsrc\s*=\s*"([^"]+)"/i,
      /MDCore\.source\s*=\s*"([^"]+)"/i,
      /\|MDCore\|[^|]*\|wurl\|[^|]*\|(https?[^|]+)/i,
      /(https?:\/\/[a-z0-9]+\.mixdrop\.[a-z]+\/[^\s"'<>]+\.mp4[^\s"'<>]*)/i,
      /(https?:\/\/[a-z0-9]+\.mxdcontent\.[a-z]+\/[^\s"'<>]+\.mp4[^\s"'<>]*)/i,
      /"(https?:\/\/[^"]+\.mp4[^"]*)"/i,
      /\/\/(s-delivery\d+[^\s"']+\.mp4[^\s"']*)/i,
    ];

    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match && match[1]) {
        let candidate = match[1];
        if (candidate.startsWith("//")) {
          candidate = `https:${candidate}`;
        }
        if (isLikelyVideoUrl(candidate)) {
          debugLog("Mixdrop", "Found URL", candidate);
          return normalizeExtractedUrl(candidate);
        }
      }
    }

    debugLog("Mixdrop", "No URL found in HTML");
    return null;
  } catch (err) {
    debugLog("Mixdrop", "Error", err.message);
    return null;
  }
}

async function resolveDoodstreamUrl(url, referer) {
  debugLog("Doodstream", "Resolving URL", url);
  try {
    let embedUrl = url.replace(/\/d\//, "/e/");
    const { html } = await fetchHtmlWithHeaders(embedUrl, referer);
    debugLog("Doodstream", "Fetched HTML length", html.length);

    const passMatch = html.match(/\/pass_md5\/[^'"\s]+/i);
    if (passMatch) {
      const passUrl = `https://${new URL(embedUrl).hostname}${passMatch[0]}`;
      debugLog("Doodstream", "Fetching pass_md5 token", passUrl);

      const tokenResponse = await fetchHtmlWithHeaders(passUrl, embedUrl);
      const tokenUrl = tokenResponse.html.trim();

      if (tokenUrl && (tokenUrl.startsWith("http") || tokenUrl.startsWith("//"))) {
        const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        let randomStr = "";
        for (let i = 0; i < 10; i++) {
          randomStr += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        const expiry = Date.now();
        const directUrl = `${tokenUrl}${randomStr}?token=${passMatch[0].split("/").pop()}&expiry=${expiry}`;
        debugLog("Doodstream", "Constructed direct URL", directUrl);
        return directUrl;
      }
    }

    const extracted = findFirstUrl(html, [
      /(https?:\/\/[^\s"'<>]+\.mp4[^\s"'<>]*)/i,
      /(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/i,
      /"file"\s*:\s*"([^"]+)"/i,
      /source\s*src\s*=\s*["']([^"']+)["']/i,
    ]);

    if (extracted) {
      debugLog("Doodstream", "Found fallback URL", extracted);
      return extracted;
    }

    debugLog("Doodstream", "No URL found");
    return null;
  } catch (err) {
    debugLog("Doodstream", "Error", err.message);
    return null;
  }
}

async function resolveYourUploadUrl(url, referer) {
  debugLog("YourUpload", "Resolving URL", url);
  try {
    const { html } = await fetchHtmlWithHeaders(url, referer);
    debugLog("YourUpload", "Fetched HTML length", html.length);

    const extracted = findFirstUrl(html, [
      /file["']?\s*:\s*["']([^"']+\.mp4[^"']*)["']/i,
      /sources?\s*:\s*\[\s*\{[^}]*src\s*:\s*["']([^"']+)["']/i,
      /property=["']og:video["'][^>]*content=["']([^"']+)["']/i,
      /content=["']([^"']+)["'][^>]*property=["']og:video["']/i,
    ]);

    if (extracted) {
      debugLog("YourUpload", "Found URL", extracted);
      return extracted;
    }

    debugLog("YourUpload", "No URL found");
    return null;
  } catch (err) {
    debugLog("YourUpload", "Error", err.message);
    return null;
  }
}

async function verifyStreamReachable(streamUrl, referer) {
  if (!streamUrl || typeof streamUrl !== "string") {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(streamUrl);
  } catch (_err) {
    return false;
  }

  const effectiveReferer = referer || `${parsed.origin}/`;
  const reqHeaders = {
    ...DEFAULT_HEADERS,
    Referer: effectiveReferer,
    Range: "bytes=0-2047",
  };

  try {
    const res = await axios.get(streamUrl, {
      timeout: 5000,
      maxRedirects: 5,
      responseType: "arraybuffer",
      headers: reqHeaders,
      validateStatus: () => true,
    });

    if (res.status !== 200 && res.status !== 206) {
      debugLog("verifyStream", `Rejected status ${res.status}`, streamUrl);
      return false;
    }

    const ct = String(res.headers["content-type"] || "").toLowerCase();
    if (ct.includes("text/html")) {
      debugLog("verifyStream", `Rejected text/html`, streamUrl);
      return false;
    }

    const looksHls =
      /\.m3u8|\/m3u8\//i.test(streamUrl) ||
      ct.includes("mpegurl") ||
      ct.includes("x-mpegurl");

    if (looksHls) {
      const text = Buffer.from(res.data || []).toString("utf8");
      if (text.includes("#EXTM3U")) {
        const lines = text.split(/\r?\n/);
        let sampleUri = null;
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          if (trimmed.startsWith("#EXT-X-MAP")) {
            const m = trimmed.match(/URI="([^"]+)"/i);
            if (m && m[1]) {
              sampleUri = m[1];
              break;
            }
            continue;
          }
          if (!trimmed.startsWith("#")) {
            sampleUri = trimmed;
            break;
          }
        }

        if (sampleUri) {
          let resolvedSeg;
          try {
            resolvedSeg = new URL(sampleUri, streamUrl).href;
          } catch (_e) {
            return false;
          }
          const segRes = await axios.get(resolvedSeg, {
            timeout: 5000,
            maxRedirects: 5,
            responseType: "arraybuffer",
            headers: {
              ...DEFAULT_HEADERS,
              Referer: effectiveReferer,
              Range: "bytes=0-511",
            },
            validateStatus: () => true,
          });
          const segCt = String(segRes.headers["content-type"] || "").toLowerCase();
          if ((segRes.status !== 200 && segRes.status !== 206) || segCt.includes("text/html")) {
            debugLog("verifyStream", `Rejected HLS segment status=${segRes.status} ct=${segCt}`, resolvedSeg);
            return false;
          }
        }
      }
    }

    return true;
  } catch (err) {
    debugLog("verifyStream", `Reachability check failed: ${err.message}`, streamUrl);
    return false;
  }
}

async function resolveEmbedUrl(url, parentUrl = null) {
  if (!url) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch (_error) {
    return url;
  }

  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const pathname = parsed.pathname.toLowerCase();
  const referer = getRefererForUrl(parentUrl || url);

  debugLog("resolveEmbed", `Host: ${host}, Path: ${pathname}`, url);

  // 0. Instant direct transforms (no browser needed)
  if (/pixeldrain\.com/i.test(host)) {
    const pathParts = parsed.pathname.split("/").filter(Boolean);
    const isFileApi = pathParts[0] === "api" && pathParts[1] === "file" && pathParts[2];
    const isUserShare = pathParts[0] === "u" && pathParts[1];
    const fileId = isFileApi ? pathParts[2] : isUserShare ? pathParts[1] : null;
    if (fileId) {
      return `https://pixeldrain.com/api/file/${fileId}?download`;
    }
  }

  if (/yourupload/i.test(host)) {
    const resolved = await resolveYourUploadUrl(url, referer);
    if (resolved) return resolved;
  }

  // 1. High Performance Modular Resolvers
  if (/wish|niramirus|asnwish/i.test(host)) {
    const resolved = await extractStreamwish(url);
    if (resolved) return resolved;
  }

  if (/streamtape/i.test(host)) {
    const resolved = await extractStreamtape(url);
    if (resolved) return resolved;
  }

  const isKnownNonVoe =
    /streamtape|streamwish|niramirus|asnwish|byse|filemoon|dood|mixdrop|vidhide|ryderjet|mp4upload|yourupload|zilla-networks/i.test(
      host
    );
  if (/voe/i.test(host) || (!isKnownNonVoe && /\/e\//.test(pathname))) {
    const resolved = await extractVoe(url);
    if (resolved) return resolved;
  }

  // 2. Specific Inline Resolvers
  if (/hqq\.(?:tv|ac)|netu|waaw/i.test(host)) {
    const resolved = await resolveHqqUrl(url, referer);
    if (resolved) return resolved;
  }

  if (/vidhide|ryderjet/i.test(host)) {
    const resolved = await resolveVidhideUrl(url, referer);
    if (resolved) return resolved;
  }

  if (/mixdrop|mxdcontent/i.test(host)) {
    const resolved = await resolveMixdropUrl(url, referer);
    if (resolved) return resolved;
  }

  if (/dood|dstream|doods/i.test(host)) {
    const resolved = await resolveDoodstreamUrl(url, referer);
    if (resolved) return resolved;
  }

  if (/mp4upload/i.test(host)) {
    debugLog("resolveEmbed", "Using MP4Upload resolver", null);
    if (!pathname.includes("embed") && !pathname.endsWith(".html")) {
      const slug = pathname.split("/").filter(Boolean).pop();
      if (slug) {
        url = `https://www.mp4upload.com/embed-${slug}.html`;
        debugLog("resolveEmbed", `Converted MP4Upload download URL to embed: ${url}`, null);
      }
    }
    const resolved = await resolveEmbedWithPuppeteer(url, referer);
    if (resolved) return resolved;
    throw new Error("No se pudo resolver enlace directo en MP4Upload");
  }

  // 2.5. yt-dlp High-Speed Resolver (lazily checks availability once)
  const ytdlpResolved = await ytdlpResolver.extractWithYtdlp(url, referer);
  if (ytdlpResolved) return ytdlpResolved;

  // 3. Puppeteer Protected Fallback
  const isProtectedSite = /wish|niramirus|asnwish|vidhide|ryderjet|voe|mixdrop|dood/i.test(host);
  if (isProtectedSite) {
    debugLog("resolveEmbed", "Using Puppeteer for protected site", null);
    const resolved = await resolveEmbedWithPuppeteer(url, referer);
    if (resolved) return resolved;
  }

  // Fallback: try Puppeteer for any embed
  debugLog("resolveEmbed", "Trying Puppeteer fallback", null);
  const puppeteerResolved = await resolveEmbedWithPuppeteer(url, referer);
  if (puppeteerResolved) {
    return puppeteerResolved;
  }

  return url;
}

module.exports = {
  resolveStreamwishUrl: extractStreamwish,
  resolveStreamtapeUrl: extractStreamtape,
  resolveVoeUrl: extractVoe,
  resolveVidhideUrl,
  resolveHqqUrl,
  resolveMixdropUrl,
  resolveDoodstreamUrl,
  resolveYourUploadUrl,
  resolveEmbedWithPuppeteer,
  resolveEmbedUrl,
  verifyStreamReachable,
};
