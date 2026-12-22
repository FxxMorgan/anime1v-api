# Arquitectura del Sistema y Topologías de Despliegue

Este documento explica cómo funciona **Anime1v API v1.1** por dentro y propone **3 arquitecturas de despliegue** adaptadas a distintos niveles de experiencia y presupuesto.

---

## 1. Arquitectura Interna (Capas)

El backend sigue una arquitectura modular por capas basada en el **Adapter Pattern**, lo que permite intercambiar o agregar fuentes (incluyendo el proveedor `mock` offline o APIs oficiales) sin tocar las rutas ni el frontend.

```mermaid
flowchart TD
    Client["Cliente (Web UI / CLI / App)"] --> Express["src/server.js (Express + Helmet + CORS)"]
    Express --> Health["GET /health & GET /api"]
    Express --> Proxy["GET /image-proxy (SSRF Guard + Stream)"]
    Express --> Auth["Middlewares (auth.js + rate-limit.js)"]
    Auth --> Routes["src/routes/anime.routes.js"]
    Routes --> Orchestrator["src/services/anime.service.js"]
    Orchestrator --> Cache["src/utils/cache.js (TTL + LRU)"]
    Orchestrator --> Adapters["Adaptadores de Proveedores"]
    Adapters --> Real["AnimeAV1 / JKAnime / TioAnime / MonosChinos / HentaiLA"]
    Adapters --> Mock["src/services/mock.service.js (Offline Demo)"]
    Routes --> Resolvers["src/utils/resolvers.js"]
    Routes --> Download["src/services/download.service.js"]
    Resolvers --> Browser["src/utils/browser.js (Singleton Chromium + Semáforo)"]
    Download --> Browser
    Download --> FFmpeg["FFmpeg (HLS / Copy Stream)"]
```

### Garantías clave en v1.1
- **Caché TTL + LRU en memoria (`src/utils/cache.js`)**: evita llamadas repetidas a los proveedores externos y reduce latencia. Se puede omitir con `?nocache=true`.
- **Protección SSRF (`src/utils/security.js`)**: `/image-proxy` valida protocolo (`http`/`https`), bloquea `localhost` / IPs privadas / metadata cloud y resuelve DNS antes de hacer fetch. Además valida `Content-Type: image/*` y limita tamaño a `10 MB`.
- **Pool único de Chromium (`src/utils/browser.js`)**: mutex de arranque en frío + helper `withPage()` que cierra páginas y libera semáforos siempre en `finally`. Tanto `resolvers.js` como `download.service.js` comparten esta única instancia.
- **Historial acotado (`download.service.js`)**: `downloadStore` y `batchStore` purgan registros terminados según `DOWNLOAD_HISTORY_TTL_MS` y `MAX_DOWNLOAD_HISTORY` para evitar fugas de memoria.
- **Cierre ordenado (graceful shutdown)**: `server.js` captura `SIGINT` / `SIGTERM`, cierra HTTP y apaga Chromium limpiamente.

---

## 2. Tres Arquitecturas de Despliegue

### Nivel 1: Principiante / PaaS 1-Click (Sin administrar servidores)
Ideal si es tu primera vez desplegando una API. Solo conectas tu repositorio en **Render** (`render.yaml`) o **Railway** (`railway.json`).

```mermaid
flowchart LR
    User["Usuario / Navegador"] --> HTTPS["HTTPS Automático (Render / Railway)"]
    HTTPS --> Container["Contenedor Docker único (Node 20 + Chromium + FFmpeg)"]
```

- **Archivos incluidos**: `Dockerfile`, `render.yaml`, `railway.json`.
- **Recomendación**: Usa `MAX_CONCURRENT_PAGES=1` en planes gratuitos con 512 MB de RAM.
- **Desventaja**: El almacenamiento local (`downloads/`) es efímero al reiniciar el contenedor.

---

### Nivel 2: Intermedio / VPS Económico (Docker Compose o PM2 + Nginx)
Ideal para un VPS (Hetzner, DigitalOcean, Oracle Free Tier, Contabo) con control total, dominio propio y descargas persistentes.

```mermaid
flowchart LR
    User["Usuario / Navegador"] --> Nginx["Nginx / Caddy (HTTPS + Caché de Imágenes)"]
    Nginx --> API["anime1v-api (Docker Compose o PM2)"]
    API --> Vol["Volumen persistente (./downloads)"]
```

- **Archivos incluidos**: `docker-compose.yml`, `ecosystem.config.example.js`, `examples/nginx.conf`.
- **Ventajas**: Persistir `./downloads`, caché de portadas en disco en Nginx y reinicio automático (`restart: unless-stopped`).
- **Memoria recomendada**: 1–2 GB RAM (`mem_limit: 1g`, `shm_size: 256m`).

---

### Nivel 3: Producción / Escalable (Separación API + Worker + Redis)
Recomendado cuando quieres pasar de un **VPS personal o familiar** a atender muchos usuarios o múltiples réplicas sin que la caché, los límites diarios ni el streaming saturen un único proceso Node.

```mermaid
flowchart TD
    Users["Múltiples Clientes"] --> LB["Nginx / Reverse Proxy (SSL + Cache)"]
    LB --> API1["API Stateless Réplica 1"]
    LB --> API2["API Stateless Réplica 2"]
    API1 --> Redis["Redis (Caché compartida + Rate Limit)"]
    API2 --> Redis
    LB --> Proxy["anime1v-media-proxy (Rust, HLS + Imágenes)"]
```

- **Activación rápida ya integrada (v1.1+)**: añade `REDIS_URL=redis://redis:6379` en `.env` y ejecuta:
  ```bash
  docker compose --profile scale up -d --build
  ```
  - `src/utils/cache.js` (`HybridCache`) usa Redis como caché L2 compartida y cae automáticamente a memoria local si `REDIS_URL` está vacío o Redis reinicia.
  - `src/middlewares/rate-limit.js` usa `INCR` + `EXPIREAT` atómico en Redis cuando está disponible.
  - `rust/media-proxy` asume el streaming HLS/segmentos/imágenes con ~15–20 MB de RAM.
- **Plantilla completa con Nginx**: [`examples/docker-compose.prod.yml`](../examples/docker-compose.prod.yml).
- **Siguiente paso si creces aún más**: mover las descargas pesadas de `download.service.js` a una cola (ej. BullMQ) consumida por un contenedor worker separado + almacenamiento S3/R2.

---

## 3. Cómo agregar tu propia fuente (Adapter Pattern)

Copia [`examples/custom-provider.template.js`](../examples/custom-provider.template.js) y regístralo en `src/services/anime.service.js`. Esto sirve tanto para **APIs públicas oficiales** (Jikan, AniList, Kitsu) como para tu **propio catálogo JSON/PostgreSQL**.

---

## 4. Satélites Opcionales en Rust (`rust/`)

Para entornos que requieran streaming HLS/imágenes de alta concurrencia o un cliente CLI sin Node.js, el repositorio incluye un workspace Cargo **100 % opcional** (ver [`rust/README.md`](../rust/README.md)):
- **`rust/media-proxy` (`anime1v-media-proxy`)**: Axum + `rustls`, reescritura de playlists `.m3u8`, streaming con `Range` y protección SSRF/DNS (`docker compose --profile rust-proxy up -d --build`). Se conecta opcionalmente mediante `MEDIA_PROXY_URL`.
- **`rust/anime1v-dl`**: CLI descargador nativo con descarga paralela de segmentos HLS e `indicatif`.
