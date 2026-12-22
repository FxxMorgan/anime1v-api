# Satélites Opcionales en Rust (`anime1v-media-proxy` & `anime1v-dl`)

Estos dos servicios son **100 % opcionales**. La API principal en Node.js (`npm start`, Render, Railway) sigue funcionando exactamente igual sin instalar Rust.

- **`media-proxy` (`anime1v-media-proxy`)**: Micro-proxy HTTP de alto rendimiento en Axum + `rustls` (~15–20 MB RAM). Reescribe playlists `.m3u8` al vuelo y transmite segmentos `.ts`/`.mp4` (con soporte `Range`) e imágenes con protección SSRF (IPv4/IPv6 + DNS).
- **`anime1v-dl`**: CLI descargador binario nativo (`clap` + `dialoguer` + `tokio` + `reqwest` + `indicatif`). Lee tu `.env`, abre un menú interactivo con flechas y descarga MP4 directos (con reanudación por HTTP `Range`) o streams HLS sin cifrar en paralelo.

> Creado dentro del ecosistema **Anime1v API** por [FxxMorgan](https://github.com/FxxMorgan).

---

## Paso a paso sin perderte

Desde la raíz del repositorio (`anime1v-api/`):

### 1. Compilar una sola vez
```bash
npm run rust:build
# Equivalente: cd rust && cargo build --release
```

Binarios generados:
- `rust/target/release/anime1v-media-proxy` (~5.9 MB)
- `rust/target/release/anime1v-dl` (~6.5 MB)

### 2. Arrancar lo que necesites

| Terminal | Qué arranca | Comando |
|----------|-------------|---------|
| **Terminal 1** | Proxy Rust (opcional, `:3002`) | `npm run rust:proxy` |
| **Terminal 2** | API Node.js + Web UI (`:3000`) | `MEDIA_PROXY_URL=http://localhost:3002 npm start` |
| **Terminal 3** | Descargador interactivo Rust | `npm run rust:dl` |

> Si **no** vas a usar el proxy Rust, omite la Terminal 1 y ejecuta simplemente `npm start` en una terminal y `npm run rust:dl` en otra.

### 3. Tests de Rust
```bash
npm run rust:test
```

---

## 1. `anime1v-media-proxy` (Proxy HLS + Imágenes)

Variables opcionales:
| Variable | Default | Descripción |
|----------|---------|-------------|
| `PROXY_BIND` | `0.0.0.0` | IP de escucha |
| `PROXY_PORT` | `3002` | Puerto HTTP |
| `PUBLIC_PROXY_URL` | *(auto)* | URL pública usada al reescribir playlists `.m3u8` |
| `MAX_IMAGE_BYTES` | `10485760` | Tamaño máximo de imagen (10 MB) |

### Endpoints
- `GET /health` — Estado JSON (`runtime: "rust"`).
- `GET /image?url=<url>&referer=<opcional>` — Proxy de imágenes con validación SSRF, `Content-Type: image/*`, límite 10 MB y `Cache-Control`.
- `GET /hls?url=<m3u8>&referer=<opcional>` — Descarga y reescribe playlists `.m3u8` (master, media, `#EXT-X-KEY`, `#EXT-X-MAP`, `#EXT-X-MEDIA`, y paths `/m3u8/` sin extensión) para rutear variantes y segmentos por `/hls` y `/segment`.
- `GET /segment?url=<seg>&referer=<opcional>` — Streaming directo con reenvío de cabecera `Range` (`200`/`206`).

### Integración automática con la API y Web UI
Configura en tu `.env`:
```env
MEDIA_PROXY_URL=http://localhost:3002
```
Cuando esté definida, `/api/v1/anime/resolve` devolverá `proxyStreamUrl` además de `streamUrl`, y `public/app.js` lo usará automáticamente.

### Todo-en-uno con Docker Compose (perfil opcional)
```bash
docker compose --profile rust-proxy up -d --build
```

---

## 2. `anime1v-dl` (CLI Binario Nativo)

### Modo interactivo (recomendado, sin argumentos)
```bash
npm run rust:dl
# o directamente: ./rust/target/release/anime1v-dl
```

- Lee automáticamente `PORT` y el primer valor de `API_KEYS` desde tu `.env`.
- **Controles**: usa `↑` / `↓` para moverte y `Enter` para confirmar.
- **Selección de episodios**: puedes escribir un número (`1`), un rango (`1-3`) o una lista (`1,3,5`).
- **Descarga resiliente**: guarda en `downloads/` con archivo temporal `.part` y reanuda automáticamente por HTTP `Range` (hasta 4 reintentos) si se corta la conexión.
- **Si cancelas con `Ctrl+C`**: puede quedar un archivo `*.part` en `downloads/`; puedes borrarlo cuando quieras si ya no lo necesitas.

### Modo comandos (opcional, para scripts o automatización)
```bash
# Verificar estado de la API
./rust/target/release/anime1v-dl health

# Listar proveedores activos
./rust/target/release/anime1v-dl providers

# Buscar (ejemplo offline con proveedor mock)
./rust/target/release/anime1v-dl search cyber --provider mock

# Ver episodios de un anime
./rust/target/release/anime1v-dl info "https://animeav1.com/media/naruto"

# Resolver episodio vía API y descargar (elige el servidor alcanzable más rápido)
./rust/target/release/anime1v-dl download "https://animeav1.com/media/naruto/1" --episode

# Forzar un servidor específico (ej. voe, yourupload, streamwish)
./rust/target/release/anime1v-dl download "https://animeav1.com/media/naruto/1" --episode --server voe -o downloads/naruto-ep1.mp4

# Descarga directa MP4 o HLS paralelo (6 hilos por defecto)
./rust/target/release/anime1v-dl download "https://cdn.ejemplo.com/master.m3u8" -o downloads/episodio1.mp4 -c 8
```

> **Notas**:
> - `player.zilla-networks.com` suele devolver `403` en sus segmentos; tanto `/resolve` como `anime1v-dl` lo omiten automáticamente para elegir servidores alcanzables (ej. VOE).
> - Los streams HLS cifrados (`METHOD=AES-128`) se rechazan con un mensaje claro para delegarlos a FFmpeg o al endpoint `/download` de la API.
