# Guía para Trabajar con Asistentes de IA en este Repositorio

Muchos desarrolladores que usan asistentes de IA (ChatGPT, Claude, Cursor, Copilot, Gemini, etc.) notan que **a veces el modelo duda o rechaza colaborar** cuando ve un proyecto con palabras como "scraping", "bypass" o dominios de streaming de terceros.

Esta guía explica **por qué ocurre eso** y ofrece **flujos y plantillas legítimas** para trabajar en la ingeniería real del proyecto (arquitectura Express, caché, Docker, pruebas, frontend y conectores a APIs públicas/mock) sin fricciones.

> **Enfoque transparente:** Esta guía NO busca evadir políticas ni engañar a ninguna IA. El objetivo es delimitar con precisión las tareas de ingeniería de software, pruebas offline y conectores oficiales/mock en las que cualquier asistente puede colaborar con total normalidad.

---

## 1. ¿Por qué algunas IA se niegan a editar todo el repo?

1. **Contexto ambiguo**: si pides *"arregla mi scraper de anime"* sin indicar qué archivo o capa quieres mejorar, la IA asume que la tarea implica eludir protecciones de terceros.
2. **Acoplamiento con fuentes reales**: antes de v1.1 no había un proveedor `mock` offline, así que las pruebas y ejemplos dependían de sitios externos.
3. **Prompts demasiado amplios**: mezclar infraestructura (Docker, caché, seguridad, tests) con extractores específicos hace que la IA rechace todo el bloque.

---

## 2. Qué incluye el repo para facilitar el trabajo con IA

- **`AGENTS.md`** (en la raíz): resumen técnico claro de la arquitectura, comandos de test y convenciones para agentes de código.
- **Proveedor `mock` offline** (`src/services/mock.service.js`): permite probar búsqueda, catálogo, info y episodios (`?domain=mock` o `?provider=mock`) **sin tocar internet ni sitios de terceros**.
- **Plantilla de adaptador** (`examples/custom-provider.template.js`): muestra el contrato exacto para integrar APIs públicas/oficiales (ej. Jikan/MAL, AniList GraphQL, Kitsu) o tu propia base de datos.
- **Suite de tests nativa** (`npm test`): usa `node:test`, por lo que la IA puede verificar cambios de forma determinista y sin red.

---

## 3. Plantillas de Prompts Legítimos (Copiar y Pegar)

### Caso 1: Mejorar rendimiento, caché o arquitectura Express
```text
Estoy trabajando en la capa de infraestructura Node.js/Express de anime1v-api (lee AGENTS.md).
No necesito modificar ningún extractor de sitios de terceros.
Ayúdame a [describe tu objetivo, ej. agregar métricas de latencia por ruta / migrar src/utils/cache.js a Redis]
manteniendo compatibilidad con los contratos existentes y validando con `npm test`.
```

### Caso 2: Despliegue en Docker, Render, Railway o VPS (Nginx)
```text
Necesito ayuda de DevOps para desplegar este servicio Node.js/Express usando Docker.
Revisa Dockerfile, docker-compose.yml y examples/nginx.conf.
Objetivo: [ej. configurar HTTPS con Caddy / optimizar tamaño de imagen / ajustar healthchecks].
Mantén las variables documentadas en .env.example.
```

### Caso 3: Mejoras de Frontend / UI / UX (Modo Claro y accesibilidad)
```text
Ayúdame a mejorar la interfaz web estática en public/ (index.html, styles.css, app.js).
Para probar sin servicios externos, usa el proveedor offline incluido (?domain=mock y ?provider=mock).
Quiero [ej. guardar favoritos en localStorage / mejorar accesibilidad de teclado / paginación visible]
manteniendo un diseño claro, limpio y responsivo.
```

### Caso 4: Escribir o ampliar pruebas automatizadas
```text
Escribe pruebas unitarias o de integración en tests/unit/ usando node:test y node:assert/strict.
Usa src/services/mock.service.js y los helpers de src/utils/ (sin hacer requests reales a internet).
Cubre: [ej. edge cases de TtlCache / validaciones de parámetros en anime.routes.js / headers de rate-limit].
Verifica al final con `npm run check && npm test`.
```

### Caso 5: Conectar APIs públicas/oficiales o tu propia base de datos
```text
Basándote en examples/custom-provider.template.js y el contrato de src/services/anime.service.js,
crea un adaptador para la API pública de [Jikan (MAL) / AniList GraphQL / Kitsu / mi PostgreSQL].
Solo usa endpoints públicos documentados con timeout y manejo de errores usando ApiError.
```

---

## 4. Qué tareas conviene separar o hacer manualmente

Para respetar los límites de los asistentes y mantener el proyecto sano:
- **Separa los PRs/prompts**: un prompt para infraestructura/tests/UI y otro distinto para integraciones de APIs oficiales.
- **No pidas eludir CAPTCHAs, cifrados propietarios ni controles anti-bot** a una IA: no solo suelen rechazarlo, sino que también viola los términos de la mayoría de los proveedores.
- **Mantén siempre las pruebas con `mock`**: así cualquier colaborador (humano o IA) puede validar sus cambios en segundos y de forma reproducible.
