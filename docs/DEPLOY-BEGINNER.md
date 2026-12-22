# Guía de Despliegue para Principiantes

Esta guía está pensada para personas con **poca o nula experiencia en servidores**. Puedes elegir la opción más cómoda para ti.

> **¿Necesito instalar Rust? (Respuesta corta: NO)**
> Todo el proyecto principal (API REST, Web UI, tests y `npm run dl`) funciona únicamente con **Node.js 18+**. Rust es 100 % opcional (ver **Opción F** al final si quieres usar el proxy HLS/imágenes o el descargador nativo).

---

## Opción A: Probarlo en tu PC en 2 minutos (Sin sitios externos)

Necesitas tener instalado [Node.js 18+](https://nodejs.org/).

```bash
# 1. Instalar dependencias
npm install

# 2. Copiar configuración de ejemplo
cp .env.example .env

# 3. Verificar que todo compila y pasa los tests
npm run check
npm test

# 4. Iniciar la API
npm start
```

Abre en tu navegador o terminal:
- Estado del servidor: `http://localhost:3000/health`
- Prueba offline con datos demo (`mock`):
  ```bash
  curl -H "X-API-Key: dev-anime1v-key" \
    "http://localhost:3000/api/v1/anime/search?q=cyber&domain=mock"
  ```
- También puedes ejecutar el cliente de ejemplo:
  ```bash
  node examples/client-node.js
  ```

> **Tip para la interfaz web:** Si cambias `API_KEYS` en tu `.env` (por ejemplo a `mi-clave-secreta`), no necesitas editar `public/app.js`. Solo abre `http://localhost:3000/?apiKey=mi-clave-secreta` una vez y el navegador la recordará en `localStorage`.

---

## Opción B: Deploy 1-Click en Render (Gratis / Sin consola)

1. Crea una cuenta en [Render](https://render.com/).
2. Haz un **Fork** de este repositorio en tu GitHub.
3. En Render, ve a **New → Blueprint** y selecciona tu fork.
4. Render leerá automáticamente [`render.yaml`](../render.yaml) y usará el [`Dockerfile`](../Dockerfile).
5. Cuando termine el build:
   - Copia tu `API_KEYS` desde la pestaña **Environment** del servicio.
   - Verifica `https://TU-APP.onrender.com/health`.

> **Importante:** En planes gratuitos con poca RAM (512 MB), deja `MAX_CONCURRENT_PAGES=1` y `YTDLP_ENABLED=false` (ya vienen así en `render.yaml`).

---

## Opción C: Deploy en Railway

1. Crea una cuenta en [Railway](https://railway.com/).
2. Elige **New Project → Deploy from GitHub Repo** y selecciona tu fork.
3. Railway detecta automáticamente [`railway.json`](../railway.json) y [`Dockerfile`](../Dockerfile).
4. En **Variables**, añade:
   - `NODE_ENV=production`
   - `API_KEYS=una-clave-segura-aqui`
   - `MAX_CONCURRENT_PAGES=1`
   - `TRUST_PROXY=true`
5. Verifica `/health` con la URL generada.

---

## Opción D: Docker Compose en 1 comando (Tu PC o cualquier VPS)

Si tienes Docker instalado:

```bash
# 1. Crear archivo de variables
cp .env.example .env

# 2. Construir e iniciar en segundo plano
docker compose up -d --build

# 3. Revisar logs
docker compose logs -f
```

La API quedará disponible en `http://localhost:3000` con Chromium, FFmpeg y la carpeta `./downloads` persistente listos.

Para apagarla:
```bash
docker compose down
```

---

## Opción E: VPS Tradicional con PM2 (Sin Docker)

```bash
npm install --omit=dev
cp .env.example .env
cp ecosystem.config.example.js ecosystem.config.js
pm2 start ecosystem.config.js
pm2 save
```

Si vas a exponerla a Internet con dominio propio y HTTPS, usa [`examples/nginx.conf`](../examples/nginx.conf) como base y Certbot para el certificado SSL.

---

## Opción F: Activar los satélites opcionales en Rust (Proxy HLS + Descargador interactivo)

Solo si tienes Rust instalado (`rustc` / `cargo`) y quieres el micro-proxy de streaming/imágenes de bajo consumo o el descargador interactivo nativo.

1. **Compilar una sola vez:**
   ```bash
   npm run rust:build
   ```
2. **Terminal 1 — Iniciar el Proxy HLS/Imágenes (puerto `3002`):**
   ```bash
   npm run rust:proxy
   ```
3. **Terminal 2 — Iniciar la API conectada al proxy:**
   ```bash
   MEDIA_PROXY_URL=http://localhost:3002 npm start
   ```
   *(También puedes agregar `MEDIA_PROXY_URL=http://localhost:3002` a tu `.env` para no escribirlo cada vez.)*
4. **Terminal 3 — Abrir el descargador interactivo (lee tu `.env` automáticamente):**
   ```bash
   npm run rust:dl
   ```

O con Docker en un solo comando (API + Proxy Rust):
```bash
docker compose --profile rust-proxy up -d --build
```

> Más detalles, controles y comandos de scripting en [`rust/README.md`](../rust/README.md).

---

## Errores Comunes y Soluciones Rápidas

| Síntoma | Causa más común | Solución |
|---------|-----------------|----------|
| `401 API Key requerida` | Falta header `X-API-Key` | Envía `-H "X-API-Key: dev-anime1v-key"` o el valor de `API_KEYS` en `.env` |
| `400 Host no permitido` en `/image-proxy` | Se intentó pasar una URL local (`localhost`, `127.0.0.1`, IP privada) | Es protección SSRF intencional; usa una URL pública `https://...` |
| Chromium se cae en Docker/VPS | Poca memoria compartida (`/dev/shm`) o `--single-process` | Usa `shm_size: "256m"`, `MAX_CONCURRENT_PAGES=1` y `PUPPETEER_SINGLE_PROCESS=false` |
| `No se pudo iniciar: EADDRINUSE` | El puerto `3000` ya está ocupado | Cambia `PORT=3001` en `.env` |
| La web carga sin resultados | `API_KEY` del navegador no coincide con `.env` | Abre `http://tu-host/?apiKey=TU_CLAVE` una vez |

Para entender cómo escalar más allá de un servidor único, revisa [`docs/ARCHITECTURE.md`](ARCHITECTURE.md).
