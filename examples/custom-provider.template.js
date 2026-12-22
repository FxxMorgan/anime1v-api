/**
 * Plantilla de Adaptador (Adapter Pattern) para agregar un nuevo proveedor.
 *
 * Útil para conectar:
 *   - APIs públicas/oficiales (ej. Jikan/MAL, AniList GraphQL, Kitsu)
 *   - Tu propio catálogo JSON o base de datos interna
 *   - Servicios de prueba durante desarrollo
 *
 * Para registrarlo:
 *   1. Copia este archivo a `src/services/<tu-proveedor>.service.js`
 *   2. Implementa las 4 funciones del contrato (`searchAnime`, `getAnimeInfo`, `getEpisodeLinks`, `getCatalog`)
 *   3. Importa y registra el objeto en `PROVIDERS` dentro de `src/services/anime.service.js`
 *   4. Agrega un caso en `src/routes/anime.routes.js` (`/catalog`) si soporta catálogo
 */

const axios = require("axios");
const { ApiError } = require("../utils/api-error");

const DEFAULT_BASE_URL = "https://api.ejemplo.com";

async function searchAnime(query, _domainCandidate) {
  const cleanQuery = (query || "").toString().trim();
  if (!cleanQuery) {
    throw new ApiError(400, "Se requiere el parametro q");
  }

  // Ejemplo usando una API REST pública:
  // const { data } = await axios.get(`${DEFAULT_BASE_URL}/search`, {
  //   params: { q: cleanQuery },
  //   timeout: Number(process.env.REQUEST_TIMEOUT_MS || 15000),
  // });

  const results = [
    {
      id: 1,
      title: `Resultado para "${cleanQuery}"`,
      slug: "resultado-ejemplo",
      url: `${DEFAULT_BASE_URL}/anime/resultado-ejemplo`,
      image: "https://placehold.co/400x600/f1f5f9/334155?text=Ejemplo",
      backdrop: null,
      type: "Serie",
      score: 8.5,
      status: "Finalizado",
      year: "2026",
    },
  ];

  return {
    success: true,
    data: {
      query: cleanQuery,
      results,
      count: results.length,
    },
    source: "custom-template",
  };
}

async function getAnimeInfo(urlCandidate) {
  if (!urlCandidate) {
    throw new ApiError(400, "URL invalida");
  }

  // Evita dejar requests sin timeout para no bloquear el event loop.
  void axios;

  return {
    success: true,
    data: {
      id: 1,
      title: "Anime de Ejemplo",
      titleJapanese: null,
      description: "Descripción obtenida desde tu API o base de datos.",
      image: "https://placehold.co/400x600/f1f5f9/334155?text=Ejemplo",
      backdrop: null,
      status: "Finalizado",
      type: "Serie",
      year: "2026",
      score: 8.5,
      votes: 100,
      totalEpisodes: 1,
      genres: [{ id: 1, name: "Aventura", slug: "aventura", malId: null }],
      episodes: [
        {
          id: 101,
          number: 1,
          title: "Episodio 1",
          url: `${urlCandidate}/1`,
        },
      ],
    },
    source: "custom-template",
  };
}

async function getEpisodeLinks(urlCandidate, _includeMega, _excludeServers) {
  if (!urlCandidate) {
    throw new ApiError(400, "URL invalida");
  }

  return {
    success: true,
    data: {
      id: 101,
      episode: 1,
      title: "Episodio 1",
      season: 1,
      variants: { SUB: 1, DUB: 0 },
      publishedAt: null,
      servers: { sub: [], dub: [] },
      streamLinks: { SUB: [], DUB: [] },
      downloadLinks: { SUB: [], DUB: [] },
    },
    source: "custom-template",
  };
}

async function getCatalog(page, genre) {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  return {
    success: true,
    data: {
      page: pageNum,
      genre: genre || null,
      results: [],
      count: 0,
      hasMore: false,
    },
    source: "custom-template",
  };
}

module.exports = {
  searchAnime,
  getAnimeInfo,
  getEpisodeLinks,
  getCatalog,
};
