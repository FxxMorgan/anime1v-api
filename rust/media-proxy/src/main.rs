mod hls;
mod routes;
mod security;

use routes::{build_router, AppState};
use std::env;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

const DEFAULT_MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[tokio::main]
async fn main() {
    let bind_ip = env::var("PROXY_BIND").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port: u16 = env::var("PROXY_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3002);
    let max_image_bytes: u64 = env::var("MAX_IMAGE_BYTES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_MAX_IMAGE_BYTES);
    let public_base_url = env::var("PUBLIC_PROXY_URL").ok().filter(|s| !s.trim().is_empty());

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .pool_max_idle_per_host(16)
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .expect("Failed to initialize HTTP client");

    let state = AppState {
        client,
        started_at: Instant::now(),
        max_image_bytes,
        public_base_url,
    };

    let app = build_router(state);
    let addr: SocketAddr = format!("{bind_ip}:{port}")
        .parse()
        .expect("Invalid PROXY_BIND or PROXY_PORT");

    println!(
        "\n[Anime1V Media Proxy (Rust)] Creado y mantenido por FxxMorgan (https://github.com/FxxMorgan)"
    );
    println!("Listening on http://{addr}");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind media-proxy socket");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("Server error");
}
