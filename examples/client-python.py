"""Ejemplo mínimo de cliente en Python usando únicamente la librería estándar.

Uso rápido offline (proveedor mock):
    python3 examples/client-python.py

Contra un proveedor real:
    PROVIDER=animeav1 QUERY=frieren python3 examples/client-python.py
"""

import json
import os
import urllib.parse
import urllib.request

BASE_URL = os.getenv("API_URL", "http://localhost:3000")
API_KEY = os.getenv("API_KEY", "dev-anime1v-key")
PROVIDER = os.getenv("PROVIDER", "mock")
QUERY = os.getenv("QUERY", "cyber")


def api_get(path: str) -> dict:
    req = urllib.request.Request(
        f"{BASE_URL}{path}",
        headers={"X-API-Key": API_KEY},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> None:
    health = api_get("/health")
    print(f"Health: {health['status']} | version: {health['version']}")

    qs = urllib.parse.urlencode({"q": QUERY, "domain": PROVIDER})
    search = api_get(f"/api/v1/anime/search?{qs}")
    print(f"Resultados ({search['source']}): {search['data']['count']}")

    results = search["data"]["results"]
    if not results:
        return

    info_qs = urllib.parse.urlencode({"url": results[0]["url"]})
    info = api_get(f"/api/v1/anime/info?{info_qs}")
    print(f"Seleccionado: {info['data']['title']} | episodios: {len(info['data']['episodes'])}")


if __name__ == "__main__":
    main()
