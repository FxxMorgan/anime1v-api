const { URL } = require("node:url");
const { ApiError } = require("../utils/api-error");

const MOCK_DOMAIN = "mock.anime1v.local";

const MOCK_CATALOG = [
  {
    id: 101,
    slug: "cyber-horizon-demo",
    title: "Cyber Horizon (Demo)",
    titleJapanese: "サイバーホライゾン",
    description:
      "Serie de ejemplo offline incluida para pruebas locales, integracion de clientes y desarrollo asistido por IA sin depender de sitios externos.",
    image: "https://placehold.co/400x600/f1f5f9/334155?text=Cyber+Horizon",
    backdrop: "https://placehold.co/1280x720/e2e8f0/1e293b?text=Cyber+Horizon",
    type: "Serie",
    status: "En emision",
    year: "2026",
    score: 8.7,
    votes: 1240,
    genres: [
      { id: 1, name: "Acción", slug: "accion", malId: null },
      { id: 2, name: "Sci-Fi", slug: "sci-fi", malId: null },
    ],
    episodesCount: 3,
  },
  {
    id: 102,
    slug: "solstice-academy-demo",
    title: "Solstice Academy (Demo)",
    titleJapanese: "ソルスティス学園",
    description:
      "Datos ficticios deterministas para validar filtros de catalogo, paginacion y renderizado de tarjetas en el frontend.",
    image: "https://placehold.co/400x600/f1f5f9/334155?text=Solstice+Academy",
    backdrop: "https://placehold.co/1280x720/e2e8f0/1e293b?text=Solstice+Academy",
    type: "Serie",
    status: "Finalizado",
    year: "2025",
    score: 8.2,
    votes: 860,
    genres: [
      { id: 3, name: "Fantasía", slug: "fantasia", malId: null },
      { id: 4, name: "Aventura", slug: "aventura", malId: null },
    ],
    episodesCount: 2,
  },
  {
    id: 103,
    slug: "echoes-of-kyoto-demo",
    title: "Echoes of Kyoto (Demo)",
    titleJapanese: "京都の残響",
    description:
      "Entrada de demostracion con multiples variantes SUB y DUB para probar endpoints de episodios sin acceso a red.",
    image: "https://placehold.co/400x600/f1f5f9/334155?text=Echoes+of+Kyoto",
    backdrop: "https://placehold.co/1280x720/e2e8f0/1e293b?text=Echoes+of+Kyoto",
    type: "Película",
    status: "Finalizado",
    year: "2024",
    score: 9.0,
    votes: 2150,
    genres: [
      { id: 5, name: "Drama", slug: "drama", malId: null },
      { id: 6, name: "Misterio", slug: "misterio", malId: null },
    ],
    episodesCount: 1,
  },
];

function toSummary(item) {
  const url = `https://${MOCK_DOMAIN}/media/${item.slug}`;
  return {
    id: item.id,
    title: item.title,
    slug: url,
    url,
    image: item.image,
    backdrop: item.backdrop,
    type: item.type,
    score: item.score,
    status: item.status,
    year: item.year,
    provider: "Mock",
  };
}

function findByUrl(urlCandidate) {
  try {
    const parsed = new URL(urlCandidate);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const slug = segments[1] || segments[0] || "";
    return MOCK_CATALOG.find((item) => item.slug === slug) || null;
  } catch (_err) {
    return null;
  }
}

async function searchAnime(query) {
  const cleanQuery = (query || "").toString().trim();
  if (!cleanQuery) {
    throw new ApiError(400, "Se requiere el parametro q");
  }

  const lower = cleanQuery.toLowerCase();
  const results = MOCK_CATALOG.filter(
    (item) =>
      item.title.toLowerCase().includes(lower) ||
      item.slug.toLowerCase().includes(lower) ||
      item.description.toLowerCase().includes(lower)
  ).map(toSummary);

  return {
    success: true,
    data: {
      query: cleanQuery,
      results,
      count: results.length,
    },
    source: "mock",
  };
}

async function getAnimeInfo(urlCandidate) {
  const item = findByUrl(urlCandidate);
  if (!item) {
    throw new ApiError(404, "Anime de demostracion no encontrado");
  }

  const episodes = Array.from({ length: item.episodesCount }, (_, idx) => {
    const num = idx + 1;
    return {
      id: item.id * 100 + num,
      number: num,
      title: `Episodio ${num} (Demo)`,
      url: `https://${MOCK_DOMAIN}/media/${item.slug}/${num}`,
    };
  });

  const mediaUrl = `https://${MOCK_DOMAIN}/media/${item.slug}`;

  return {
    success: true,
    data: {
      id: item.id,
      title: item.title,
      titleJapanese: item.titleJapanese,
      description: item.description,
      image: item.image,
      backdrop: item.backdrop,
      status: item.status,
      type: item.type,
      year: item.year,
      startDate: `${item.year}-01-01`,
      endDate: null,
      score: item.score,
      votes: item.votes,
      totalEpisodes: item.episodesCount,
      malId: null,
      trailer: null,
      genres: item.genres,
      episodes,
      slug: mediaUrl,
      url: mediaUrl,
    },
    source: "mock",
  };
}

async function getEpisodeLinks(urlCandidate, includeMegaRaw, excludeServersRaw) {
  const item = findByUrl(urlCandidate);
  if (!item) {
    throw new ApiError(404, "Episodio de demostracion no encontrado");
  }

  let episodeNumber = 1;
  try {
    const segments = new URL(urlCandidate).pathname.split("/").filter(Boolean);
    const parsedNum = Number(segments[segments.length - 1]);
    if (Number.isFinite(parsedNum) && parsedNum > 0) {
      episodeNumber = parsedNum;
    }
  } catch (_err) {
    episodeNumber = 1;
  }

  const includeMega = String(includeMegaRaw).toLowerCase() === "true";
  const excluded = new Set(
    String(excludeServersRaw || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  if (!includeMega) {
    excluded.add("mega");
  }

  const baseStreamsSub = [
    {
      server: "DemoHLS",
      url: `https://${MOCK_DOMAIN}/streams/${item.slug}/${episodeNumber}/master.m3u8`,
      quality: "1080p",
    },
    {
      server: "DemoMP4",
      url: `https://${MOCK_DOMAIN}/streams/${item.slug}/${episodeNumber}/video.mp4`,
      quality: "720p",
    },
  ];
  const baseStreamsDub = [
    {
      server: "DemoHLS",
      url: `https://${MOCK_DOMAIN}/streams/${item.slug}/${episodeNumber}/dub-master.m3u8`,
      quality: "1080p",
    },
  ];
  const baseDownloadsSub = [
    {
      server: "DemoDirect",
      url: `https://${MOCK_DOMAIN}/downloads/${item.slug}-${episodeNumber}.mp4`,
      quality: "1080p",
    },
    {
      server: "Mega",
      url: `https://mega.nz/file/demo-${item.slug}-${episodeNumber}`,
      quality: "1080p",
    },
  ];

  const filterFn = (entry) => !excluded.has(entry.server.toLowerCase());
  const streamSub = baseStreamsSub.filter(filterFn);
  const streamDub = baseStreamsDub.filter(filterFn);
  const downloadSub = baseDownloadsSub.filter(filterFn);

  return {
    success: true,
    data: {
      id: item.id * 100 + episodeNumber,
      episode: episodeNumber,
      title: `Episodio ${episodeNumber} (Demo)`,
      season: 1,
      variants: {
        SUB: streamSub.length > 0 || downloadSub.length > 0 ? 1 : 0,
        DUB: streamDub.length > 0 ? 1 : 0,
      },
      publishedAt: `${item.year}-01-01T00:00:00.000Z`,
      servers: {
        sub: streamSub,
        dub: streamDub,
      },
      streamLinks: {
        SUB: streamSub,
        DUB: streamDub,
      },
      downloadLinks: {
        SUB: downloadSub,
        DUB: [],
      },
    },
    source: "mock",
  };
}

async function getCatalog(page, genre) {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const cleanGenre = typeof genre === "string" ? genre.trim().toLowerCase() : "";

  const filtered = cleanGenre
    ? MOCK_CATALOG.filter((item) => item.genres.some((g) => g.slug === cleanGenre))
    : MOCK_CATALOG;

  const results = pageNum === 1 ? filtered.map(toSummary) : [];

  return {
    success: true,
    data: {
      page: pageNum,
      genre: cleanGenre || null,
      results,
      count: results.length,
      hasMore: false,
    },
    source: "mock",
  };
}

module.exports = {
  MOCK_DOMAIN,
  searchAnime,
  getAnimeInfo,
  getEpisodeLinks,
  getCatalog,
};
