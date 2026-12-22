/**
 * Ejemplo mínimo de cliente en Node.js (Node 18+ con fetch nativo).
 *
 * Uso rápido offline (sin depender de sitios externos):
 *   node examples/client-node.js
 *
 * Contra un proveedor real:
 *   PROVIDER=animeav1 QUERY=frieren node examples/client-node.js
 */

const BASE_URL = process.env.API_URL || "http://localhost:3000";
const API_KEY = process.env.API_KEY || "dev-anime1v-key";
const PROVIDER = process.env.PROVIDER || "mock";
const QUERY = process.env.QUERY || "cyber";

async function apiGet(path) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { "X-API-Key": API_KEY },
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${body.message || "Error"}`);
  }
  return body;
}

async function main() {
  const health = await fetch(`${BASE_URL}/health`).then((r) => r.json());
  console.log("Health:", health.status, "| version:", health.version);

  const search = await apiGet(
    `/api/v1/anime/search?q=${encodeURIComponent(QUERY)}&domain=${encodeURIComponent(PROVIDER)}`
  );
  console.log(`Resultados (${search.source}):`, search.data.count);

  const first = search.data.results[0];
  if (!first) return;

  const info = await apiGet(`/api/v1/anime/info?url=${encodeURIComponent(first.url)}`);
  console.log("Seleccionado:", info.data.title, "| episodios:", info.data.episodes.length);

  if (info.data.episodes[0]) {
    const ep = await apiGet(`/api/v1/anime/episode?url=${encodeURIComponent(info.data.episodes[0].url)}`);
    console.log("Servidores SUB:", ep.data.servers.sub.length);
  }
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
