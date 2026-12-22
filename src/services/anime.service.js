const { URL } = require("node:url");
const { ApiError } = require("../utils/api-error");
const { apiCache } = require("../utils/cache");
const animeav1Service = require("./animeav1.service");
const jkanimeService = require("./jkanime.service");
const hentailaService = require("./hentaila.service");
const tioanimeService = require("./tioanime.service");
const monoschinosService = require("./monoschinos.service");
const mockService = require("./mock.service");

const DEFAULT_ANIME_DOMAIN = process.env.DEFAULT_ANIME_DOMAIN || "animeav1.com";

const PROVIDERS = [
  {
    id: "animeav1",
    label: "AnimeAV1",
    domains: [DEFAULT_ANIME_DOMAIN, "animeav1.com", "www.animeav1.com"],
    service: animeav1Service,
  },
  {
    id: "jkanime",
    label: "JKAnime",
    domains: ["jkanime.net", "www.jkanime.net"],
    service: jkanimeService,
  },
  {
    id: "hentaila",
    label: "HentaiLA",
    domains: ["hentaila.com", "www.hentaila.com"],
    service: hentailaService,
  },
  {
    id: "tioanime",
    label: "TioAnime",
    domains: ["tioanime.com", "www.tioanime.com"],
    service: tioanimeService,
  },
  {
    id: "monoschinos",
    label: "MonosChinos",
    domains: ["monoschinos.st", "www.monoschinos.st", "monoschinos2.com", "www.monoschinos2.com"],
    service: monoschinosService,
  },
];

// Explicit offline mock provider (never mixed into multi-provider searches)
const MOCK_PROVIDER = {
  id: "mock",
  label: "Mock",
  domains: [mockService.MOCK_DOMAIN],
  service: mockService,
};

function getProviders() {
  return PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    domains: [...new Set(p.domains)],
    supportsCatalog: typeof p.service.getCatalog === "function",
  }));
}

function normalizeDomain(value) {
  if (!value || typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }

  try {
    if (trimmed.includes("://")) {
      return new URL(trimmed).hostname.toLowerCase();
    }
    return new URL(`https://${trimmed}`).hostname.toLowerCase();
  } catch (_error) {
    return trimmed.split("/")[0];
  }
}

function domainMatches(domain, candidate) {
  if (!domain || !candidate) {
    return false;
  }

  if (domain === candidate) {
    return true;
  }

  return domain.endsWith(`.${candidate}`);
}

function findProviderByDomain(domainCandidate) {
  const domain = normalizeDomain(domainCandidate);
  if (!domain) {
    return null;
  }

  if (domainMatches(domain, mockService.MOCK_DOMAIN)) {
    return MOCK_PROVIDER;
  }

  return (
    PROVIDERS.find((provider) => provider.domains.some((candidate) => domainMatches(domain, candidate))) || null
  );
}

function findProviderById(providerId) {
  if (!providerId || typeof providerId !== "string") {
    return null;
  }

  const normalized = providerId.trim().toLowerCase();
  if (normalized === "mock") {
    return MOCK_PROVIDER;
  }

  return PROVIDERS.find((provider) => provider.id === normalized) || null;
}

function findProviderForUrl(urlCandidate) {
  if (!urlCandidate || typeof urlCandidate !== "string") {
    return null;
  }

  try {
    const host = new URL(urlCandidate).hostname;
    return findProviderByDomain(host);
  } catch (_error) {
    return null;
  }
}

function cloneResult(value) {
  return JSON.parse(JSON.stringify(value));
}

async function searchAnime(query, domainCandidate, options = {}) {
  const cleanQuery = (query || "").toString().trim();
  const forcedProvider = findProviderByDomain(domainCandidate) || findProviderById(domainCandidate);
  const nocache = Boolean(options.nocache);
  const isMock = forcedProvider?.id === "mock";
  const cacheKey = `search:${forcedProvider ? forcedProvider.id : "multi"}:${cleanQuery.toLowerCase()}`;

  if (!nocache && !isMock && cleanQuery) {
    const cached = await apiCache.getAsync(cacheKey);
    if (cached) {
      return cloneResult(cached);
    }
  }

  if (forcedProvider) {
    const result = await forcedProvider.service.searchAnime(query, forcedProvider.domains[0]);
    if (result && result.data && Array.isArray(result.data.results)) {
      result.data.results.forEach((item) => {
        item.provider = forcedProvider.label;
        if (item.url) item.slug = item.url;
      });
    }
    const payload = {
      ...result,
      source: result?.source || forcedProvider.id,
    };
    if (!isMock && cleanQuery) {
      await apiCache.setAsync(cacheKey, cloneResult(payload));
    }
    return payload;
  }

  // Búsqueda unificada en paralelo en todos los proveedores reales
  const searchPromises = PROVIDERS.map(async (provider) => {
    try {
      const result = await provider.service.searchAnime(query, provider.domains[0]);
      const results = result?.data?.results || [];
      results.forEach((item) => {
        item.provider = provider.label;
        if (item.url) item.slug = item.url;
      });
      return {
        success: true,
        providerId: provider.id,
        providerLabel: provider.label,
        results,
        originalResult: result,
      };
    } catch (error) {
      console.warn(`[SEARCH] Error en proveedor ${provider.id}:`, error.message);
      return {
        success: false,
        providerId: provider.id,
        error,
      };
    }
  });

  const searchResults = await Promise.all(searchPromises);

  const allResults = [];
  const errors = [];
  let firstEmptyResult = null;

  for (const res of searchResults) {
    if (res.success) {
      if (res.results.length > 0) {
        allResults.push(...res.results);
      } else if (!firstEmptyResult) {
        firstEmptyResult = res.originalResult;
      }
    } else {
      errors.push(res.error);
    }
  }

  if (allResults.length > 0) {
    const payload = {
      success: true,
      source: "Multi",
      data: {
        results: allResults,
        count: allResults.length,
      },
    };
    if (cleanQuery) {
      await apiCache.setAsync(cacheKey, cloneResult(payload));
    }
    return payload;
  }

  if (firstEmptyResult) {
    return {
      ...firstEmptyResult,
      source: "Multi",
    };
  }

  if (errors.length === PROVIDERS.length && errors[0]) {
    throw errors[0];
  }

  throw new ApiError(502, "No se pudo completar la busqueda en proveedores");
}

async function getAnimeInfo(urlCandidate, options = {}) {
  const provider = findProviderForUrl(urlCandidate) || PROVIDERS[0];
  if (!provider) {
    throw new ApiError(400, "Proveedor no soportado");
  }

  const nocache = Boolean(options.nocache);
  const isMock = provider.id === "mock";
  const cacheKey = `info:${String(urlCandidate).trim()}`;

  if (!nocache && !isMock) {
    const cached = await apiCache.getAsync(cacheKey);
    if (cached) {
      return cloneResult(cached);
    }
  }

  const result = await provider.service.getAnimeInfo(urlCandidate);
  if (result && result.data) {
    result.data.slug = urlCandidate;
    result.data.url = urlCandidate;
  }
  const payload = {
    ...result,
    source: result?.source || provider.id,
  };

  if (!isMock) {
    await apiCache.setAsync(cacheKey, cloneResult(payload));
  }
  return payload;
}

async function getEpisodeLinks(urlCandidate, includeMega, excludeServers, options = {}) {
  const provider = findProviderForUrl(urlCandidate) || PROVIDERS[0];
  if (!provider) {
    throw new ApiError(400, "Proveedor no soportado");
  }

  const nocache = Boolean(options.nocache);
  const isMock = provider.id === "mock";
  const cacheKey = `episode:${String(urlCandidate).trim()}:${String(includeMega || false)}:${String(excludeServers || "")}`;

  if (!nocache && !isMock) {
    const cached = await apiCache.getAsync(cacheKey);
    if (cached) {
      return cloneResult(cached);
    }
  }

  const result = await provider.service.getEpisodeLinks(urlCandidate, includeMega, excludeServers);
  const payload = {
    ...result,
    source: result?.source || provider.id,
  };

  if (!isMock) {
    await apiCache.setAsync(cacheKey, cloneResult(payload));
  }
  return payload;
}

module.exports = {
  searchAnime,
  getAnimeInfo,
  getEpisodeLinks,
  getProviders,
  findProviderById,
};
