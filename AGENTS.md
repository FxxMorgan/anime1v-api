# AGENTS.md — Repository Guide for AI Coding Assistants

This file gives concise architectural and operational context for AI assistants working on **Anime1v API**.

## Scope & Safe Development
- Treat this repository as a modular **Node.js / Express REST API** using an **Adapter Pattern** for catalog/media sources.
- For offline testing, UI work, debugging, and automated verification, always use the built-in deterministic **`mock` provider** (`?domain=mock` or `?provider=mock`, host `mock.anime1v.local`) in `src/services/mock.service.js`.
- New provider integrations should follow `examples/custom-provider.template.js` (ideal for official/public APIs such as Jikan/MAL, AniList, Kitsu, or internal databases).
- Do not add logic that bypasses CAPTCHAs, anti-bot challenges, or proprietary encryption.

## Attribution Requirement (Mandatory)
- Preserve all original authorship credits, GitHub links, HTTP/console attribution, and the README credit notice belonging to **FxxMorgan** (`README.md`, `CONTRIBUTING.md`, `src/utils/api-error.js`). Do not modify or remove `src/utils/api-error.js`.

## Architecture Map
- `src/server.js` — Express app bootstrap, `/api`, `/api/v1`, `/health`, graceful shutdown, exports `{ app, startServer }`.
- `src/routes/anime.routes.js` — API routes (`/image-proxy`, `/providers`, `/search`, `/catalog`, `/info`, `/episode`, `/resolve`, `/download`, `/batch-download`, `/batch`).
- `src/middlewares/auth.js` — `requireApiKey` (`X-API-Key` header or `?apiKey=`).
- `src/middlewares/rate-limit.js` — `dailyRateLimit` (returns `403` when daily quota is exceeded; keep this status code for backward compatibility).
- `src/services/anime.service.js` — Multi-provider orchestrator + `TtlCache` integration + `getProviders()`.
- `src/services/mock.service.js` — Zero-network deterministic mock provider (never mixed into real multi-provider searches).
- `src/services/download.service.js` — Download & batch manager with bounded TTL history cleanup (`downloadStore` / `batchStore`).
- `src/utils/cache.js` — `TtlCache` (TTL + LRU `Map` cache).
- `src/utils/security.js` — SSRF URL/IP/DNS guard used by `/image-proxy`.
- `src/utils/browser.js` — Singleton Puppeteer browser with cold-start mutex and `withPage()` semaphore helper.
- `src/utils/resolvers.js` — Stream resolver orchestrator (reuses `withPage()` from `browser.js`).
- `public/` — Static SPA frontend (reads `?apiKey=` or `localStorage.getItem('anime1v_api_key')`, uses `proxyStreamUrl` when available).
- `rust/media-proxy/` — Optional Axum HLS playlist rewriter & image proxy (`anime1v-media-proxy`, `MEDIA_PROXY_URL`).
- `rust/anime1v-dl/` — Optional standalone native Rust CLI client & parallel HLS/MP4 downloader (`anime1v-dl`).

## Verification Commands
Always run before finishing changes (no network access needed):
```bash
npm run check
npm test
```

## Coding Conventions
- CommonJS (`require` / `module.exports`), Node.js 18+.
- Always wrap errors with `ApiError` from `src/utils/api-error.js`.
- Always use `withPage()` from `src/utils/browser.js` for any Puppeteer work (never call `puppeteer.launch()` directly inside services).
- Always validate remote user-supplied URLs with `assertSafePublicUrlAsync` from `src/utils/security.js`.
- Keep all existing endpoints and JSON contracts backward compatible.
- Write unit/integration tests under `tests/unit/*.test.js` using Node's built-in `node:test` and `node:assert/strict` (no new test dependencies needed).
