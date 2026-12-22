use crate::hls::rewrite_m3u8;
use crate::security::validate_public_url_dns;
use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use std::time::Instant;
use tower_http::cors::{Any, CorsLayer};
use tower_http::set_header::SetResponseHeaderLayer;

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const MAX_PLAYLIST_BYTES: usize = 2 * 1024 * 1024;
const POWERED_BY_VALUE: &str = "FxxMorgan (https://github.com/FxxMorgan)";

#[derive(Clone)]
pub struct AppState {
    pub client: reqwest::Client,
    pub started_at: Instant,
    pub max_image_bytes: u64,
    pub public_base_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ProxyQuery {
    pub url: Option<String>,
    pub referer: Option<String>,
}

fn json_error(status: StatusCode, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({
            "success": false,
            "message": message.into(),
        })),
    )
        .into_response()
}

fn resolve_proxy_base(state: &AppState, headers: &HeaderMap) -> String {
    if let Some(ref configured) = state.public_base_url {
        let trimmed = configured.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or("http").trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("http");

    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("127.0.0.1:3002");

    format!("{proto}://{host}")
}

fn apply_upstream_headers(
    mut req: reqwest::RequestBuilder,
    target_origin: String,
    referer: Option<&str>,
) -> reqwest::RequestBuilder {
    let effective_referer = referer
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or(target_origin);

    req = req
        .header(reqwest::header::USER_AGENT, DEFAULT_UA)
        .header(reqwest::header::REFERER, effective_referer);
    req
}

async fn health_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(json!({
        "success": true,
        "status": "ok",
        "service": "anime1v-media-proxy",
        "version": env!("CARGO_PKG_VERSION"),
        "runtime": "rust",
        "author": "FxxMorgan",
        "uptimeSeconds": state.started_at.elapsed().as_secs(),
    }))
}

async fn image_handler(State(state): State<AppState>, Query(query): Query<ProxyQuery>) -> Response {
    let Some(raw_url) = query.url.as_deref() else {
        return json_error(StatusCode::BAD_REQUEST, "Se requiere el parametro url");
    };

    let parsed = match validate_public_url_dns(raw_url).await {
        Ok(u) => u,
        Err(err) => return json_error(err.status, err.message),
    };

    let origin = parsed.origin().ascii_serialization();
    let req = apply_upstream_headers(state.client.get(parsed.as_str()), origin, query.referer.as_deref());

    let upstream = match req.send().await {
        Ok(resp) => resp,
        Err(err) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                format!("Error al obtener imagen remota: {err}"),
            );
        }
    };

    if !upstream.status().is_success() {
        return json_error(
            StatusCode::BAD_GATEWAY,
            format!("El servidor remoto respondio {}", upstream.status()),
        );
    }

    let content_type = upstream
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if !content_type.starts_with("image/") {
        return json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "El recurso remoto no es una imagen valida",
        );
    }

    if let Some(len) = upstream.content_length() {
        if len > state.max_image_bytes {
            return json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "La imagen excede el tamano maximo permitido",
            );
        }
    }

    let stream = upstream.bytes_stream();
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = StatusCode::OK;

    if let Ok(val) = HeaderValue::from_str(&content_type) {
        response.headers_mut().insert(header::CONTENT_TYPE, val);
    }
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );

    response
}

async fn hls_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ProxyQuery>,
) -> Response {
    let Some(raw_url) = query.url.as_deref() else {
        return json_error(StatusCode::BAD_REQUEST, "Se requiere el parametro url");
    };

    let parsed = match validate_public_url_dns(raw_url).await {
        Ok(u) => u,
        Err(err) => return json_error(err.status, err.message),
    };

    let origin = parsed.origin().ascii_serialization();
    let req = apply_upstream_headers(state.client.get(parsed.as_str()), origin, query.referer.as_deref());

    let upstream = match req.send().await {
        Ok(resp) => resp,
        Err(err) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                format!("Error al obtener playlist HLS: {err}"),
            );
        }
    };

    if !upstream.status().is_success() {
        return json_error(
            StatusCode::BAD_GATEWAY,
            format!("El servidor HLS respondio {}", upstream.status()),
        );
    }

    if let Some(len) = upstream.content_length() {
        if len > MAX_PLAYLIST_BYTES as u64 {
            return json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "La playlist HLS excede el limite de 2 MB",
            );
        }
    }

    let final_url = upstream.url().clone();
    let bytes = match upstream.bytes().await {
        Ok(b) => b,
        Err(err) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                format!("No se pudo leer la playlist HLS: {err}"),
            );
        }
    };

    if bytes.len() > MAX_PLAYLIST_BYTES {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "La playlist HLS excede el limite de 2 MB",
        );
    }

    let playlist_text = String::from_utf8_lossy(&bytes);
    let proxy_base = resolve_proxy_base(&state, &headers);
    let rewritten = rewrite_m3u8(&playlist_text, &final_url, &proxy_base, query.referer.as_deref());

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/vnd.apple.mpegurl"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        rewritten,
    )
        .into_response()
}

async fn segment_handler(
    State(state): State<AppState>,
    incoming_headers: HeaderMap,
    Query(query): Query<ProxyQuery>,
) -> Response {
    let Some(raw_url) = query.url.as_deref() else {
        return json_error(StatusCode::BAD_REQUEST, "Se requiere el parametro url");
    };

    let parsed = match validate_public_url_dns(raw_url).await {
        Ok(u) => u,
        Err(err) => return json_error(err.status, err.message),
    };

    let origin = parsed.origin().ascii_serialization();
    let mut req =
        apply_upstream_headers(state.client.get(parsed.as_str()), origin, query.referer.as_deref());

    if let Some(range) = incoming_headers.get(header::RANGE) {
        if let Ok(range_str) = range.to_str() {
            req = req.header(reqwest::header::RANGE, range_str);
        }
    }

    let upstream = match req.send().await {
        Ok(resp) => resp,
        Err(err) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                format!("Error al obtener segmento remoto: {err}"),
            );
        }
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if !(status.is_success() || status == StatusCode::PARTIAL_CONTENT) {
        return json_error(
            StatusCode::BAD_GATEWAY,
            format!("El servidor de segmentos respondio {status}"),
        );
    }

    let upstream_headers = upstream.headers().clone();
    let stream = upstream.bytes_stream();
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = status;

    for key in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(val) = upstream_headers.get(key.as_str()) {
            if let Ok(copied) = HeaderValue::from_bytes(val.as_bytes()) {
                response.headers_mut().insert(key, copied);
            }
        }
    }

    response
}

pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .route("/health", get(health_handler))
        .route("/image", get(image_handler))
        .route("/hls", get(hls_handler))
        .route("/segment", get(segment_handler))
        .with_state(state)
        .layer(cors)
        .layer(SetResponseHeaderLayer::overriding(
            header::HeaderName::from_static("x-powered-by"),
            HeaderValue::from_static(POWERED_BY_VALUE),
        ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use std::time::Duration;
    use tower::ServiceExt;

    fn test_state() -> AppState {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        AppState {
            client,
            started_at: Instant::now(),
            max_image_bytes: 10 * 1024 * 1024,
            public_base_url: None,
        }
    }

    #[tokio::test]
    async fn health_returns_ok_and_attribution_header() {
        let app = build_router(test_state());
        let resp = app
            .oneshot(Request::builder().uri("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("x-powered-by")
                .and_then(|v| v.to_str().ok()),
            Some(POWERED_BY_VALUE)
        );

        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["success"], true);
        assert_eq!(json["runtime"], "rust");
        assert_eq!(json["service"], "anime1v-media-proxy");
    }

    #[tokio::test]
    async fn blocks_ssrf_on_image_hls_and_segment_routes() {
        let endpoints = [
            "/image?url=http://127.0.0.1:3000/secret.png",
            "/hls?url=http://169.254.169.254/latest/meta-data/",
            "/segment?url=http://localhost:3000/health",
            "/hls",
        ];

        for uri in endpoints {
            let app = build_router(test_state());
            let resp = app
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri: {uri}");
        }
    }
}
