use reqwest::{header, Client};
use serde::Deserialize;
use std::time::Duration;
use url::Url;

#[derive(Debug, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub version: Option<String>,
    #[serde(rename = "uptimeSeconds")]
    pub uptime_seconds: Option<u64>,
    #[serde(rename = "memoryMb")]
    pub memory_mb: Option<f64>,
    #[serde(default)]
    pub providers: Vec<String>,
    #[serde(rename = "mediaProxyUrl")]
    pub media_proxy_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ProvidersResponse {
    pub data: ProvidersData,
}

#[derive(Debug, Deserialize)]
pub struct ProvidersData {
    pub providers: Vec<ProviderItem>,
}

#[derive(Debug, Deserialize)]
pub struct ProviderItem {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub domains: Vec<String>,
    #[serde(rename = "supportsCatalog")]
    pub supports_catalog: bool,
}

#[derive(Debug, Deserialize)]
pub struct SearchResponse {
    pub source: Option<String>,
    pub data: SearchData,
}

#[derive(Debug, Deserialize)]
pub struct SearchData {
    #[serde(default)]
    pub results: Vec<SearchResultItem>,
    pub count: usize,
}

#[derive(Debug, Deserialize)]
pub struct SearchResultItem {
    pub title: String,
    pub url: String,
    pub provider: Option<String>,
    #[serde(rename = "type")]
    pub media_type: Option<String>,
    pub year: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub struct AnimeInfoResponse {
    pub source: Option<String>,
    pub data: AnimeInfoData,
}

#[derive(Debug, Deserialize)]
pub struct AnimeInfoData {
    pub title: Option<String>,
    pub description: Option<String>,
    pub status: Option<String>,
    pub year: Option<String>,
    #[serde(default)]
    pub episodes: Vec<EpisodeEntry>,
}

#[derive(Debug, Deserialize)]
pub struct EpisodeEntry {
    pub number: Option<serde_json::Value>,
    pub title: Option<String>,
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct EpisodeLinksResponse {
    pub data: EpisodeLinksData,
}

#[derive(Debug, Deserialize)]
pub struct EpisodeLinksData {
    #[allow(dead_code)]
    pub title: Option<String>,
    pub servers: Option<EpisodeServers>,
    #[serde(rename = "streamLinks")]
    pub stream_links: Option<VariantLinks>,
    #[serde(rename = "downloadLinks")]
    pub download_links: Option<VariantLinks>,
}

#[derive(Debug, Deserialize)]
pub struct EpisodeServers {
    #[serde(default)]
    pub sub: Vec<ServerLink>,
    #[serde(default)]
    pub dub: Vec<ServerLink>,
}

#[derive(Debug, Deserialize)]
pub struct VariantLinks {
    #[serde(rename = "SUB", default)]
    pub sub: Vec<ServerLink>,
    #[serde(rename = "DUB", default)]
    pub dub: Vec<ServerLink>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct ServerLink {
    #[allow(dead_code)]
    pub server: String,
    pub url: String,
    #[allow(dead_code)]
    pub quality: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ResolveResponse {
    pub server: Option<String>,
    #[serde(rename = "mediaType")]
    pub media_type: Option<String>,
    #[serde(rename = "streamUrl")]
    pub stream_url: String,
    #[serde(rename = "resolvedFrom")]
    pub resolved_from: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ErrorEnvelope {
    message: Option<String>,
}

pub struct ApiClient {
    base_url: String,
    api_key: String,
    client: Client,
    download_client: Client,
}

impl ApiClient {
    pub fn new(base_url: &str, api_key: &str) -> Result<Self, String> {
        let client = Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to build API HTTP client: {e}"))?;

        // Dedicated transfer client: NO global total timeout (large files take minutes)
        // and no gzip/deflate decoding on binary MP4/TS streams.
        let download_client = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(45))
            .no_gzip()
            .no_deflate()
            .build()
            .map_err(|e| format!("Failed to build download HTTP client: {e}"))?;

        Ok(Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key: api_key.trim().to_string(),
            client,
            download_client,
        })
    }

    pub fn download_client(&self) -> &Client {
        &self.download_client
    }

    fn build_url(&self, path: &str, params: &[(&str, &str)]) -> Result<Url, String> {
        let full = format!("{}{}", self.base_url, path);
        let mut url = Url::parse(&full).map_err(|e| format!("Invalid API URL '{full}': {e}"))?;
        if !params.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (k, v) in params {
                pairs.append_pair(k, v);
            }
        }
        Ok(url)
    }

    async fn get_json<T: for<'de> Deserialize<'de>>(
        &self,
        path: &str,
        params: &[(&str, &str)],
        with_auth: bool,
    ) -> Result<T, String> {
        let url = self.build_url(path, params)?;
        let mut req = self.client.get(url);
        if with_auth && !self.api_key.is_empty() {
            req = req.header(header::HeaderName::from_static("x-api-key"), &self.api_key);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("Request to API failed: {e}"))?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read API response body: {e}"))?;

        if !status.is_success() {
            let msg = serde_json::from_str::<ErrorEnvelope>(&body)
                .ok()
                .and_then(|e| e.message)
                .unwrap_or_else(|| body.chars().take(200).collect());
            return Err(format!("API error HTTP {status}: {msg}"));
        }

        serde_json::from_str::<T>(&body)
            .map_err(|e| format!("Failed to decode JSON response: {e}"))
    }

    pub async fn health(&self) -> Result<HealthResponse, String> {
        self.get_json("/health", &[], false).await
    }

    pub async fn providers(&self) -> Result<ProvidersResponse, String> {
        self.get_json("/api/v1/anime/providers", &[], true).await
    }

    pub async fn search(&self, query: &str, provider: Option<&str>) -> Result<SearchResponse, String> {
        let mut params = vec![("q", query)];
        if let Some(p) = provider.filter(|s| !s.trim().is_empty()) {
            params.push(("domain", p));
        }
        self.get_json("/api/v1/anime/search", &params, true).await
    }

    pub async fn info(&self, url: &str) -> Result<AnimeInfoResponse, String> {
        self.get_json("/api/v1/anime/info", &[("url", url)], true)
            .await
    }

    pub async fn episode_links(&self, url: &str) -> Result<EpisodeLinksResponse, String> {
        self.get_json("/api/v1/anime/episode", &[("url", url)], true)
            .await
    }

    pub async fn resolve_urls(&self, urls: &[String]) -> Result<ResolveResponse, String> {
        let serialized = serde_json::to_string(urls)
            .map_err(|e| format!("Failed to encode URLs list: {e}"))?;
        self.get_json("/api/v1/anime/resolve", &[("urls", &serialized)], true)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_search_and_resolve_payloads() {
        let search_json = r#"{
            "success": true,
            "source": "mock",
            "data": {
                "query": "cyber",
                "count": 1,
                "results": [{
                    "title": "Cyber Horizon (Demo)",
                    "url": "https://mock.anime1v.local/media/cyber-horizon-demo",
                    "provider": "Mock",
                    "type": "Serie",
                    "year": "2026"
                }]
            }
        }"#;
        let parsed: SearchResponse = serde_json::from_str(search_json).unwrap();
        assert_eq!(parsed.source.as_deref(), Some("mock"));
        assert_eq!(parsed.data.count, 1);
        assert_eq!(parsed.data.results[0].title, "Cyber Horizon (Demo)");

        let resolve_json = r#"{
            "success": true,
            "server": "voe",
            "mediaType": "hls",
            "streamUrl": "https://cdn.example.com/master.m3u8",
            "resolvedFrom": "https://voe.sx/e/abc"
        }"#;
        let resolved: ResolveResponse = serde_json::from_str(resolve_json).unwrap();
        assert_eq!(resolved.media_type.as_deref(), Some("hls"));
        assert_eq!(resolved.stream_url, "https://cdn.example.com/master.m3u8");
    }
}
