mod api;
mod downloader;
mod interactive;

use api::ApiClient;
use clap::{Parser, Subcommand};
use downloader::{download_direct, download_hls_parallel, sanitize_filename};
use std::path::PathBuf;
use url::Url;

#[derive(Parser)]
#[command(
    name = "anime1v-dl",
    version,
    about = "Native Rust interactive CLI & parallel HLS/MP4 downloader for Anime1v API (by FxxMorgan)",
    after_help = "Run without arguments to open the interactive menu. Credits: FxxMorgan (https://github.com/FxxMorgan)"
)]
struct Cli {
    /// Base URL of the Anime1v API server (auto-reads PORT from .env if present)
    #[arg(long, env = "ANIME1V_API_URL")]
    api_url: Option<String>,

    /// API key sent via X-API-Key header (auto-reads API_KEYS from .env if present)
    #[arg(long, env = "ANIME1V_API_KEY")]
    api_key: Option<String>,

    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// Check API server health
    Health,
    /// List registered providers
    Providers,
    /// Search anime across providers (or use --provider mock offline)
    Search {
        /// Search term
        query: String,
        /// Optional provider ID or domain (e.g. animeav1, jkanime, monoschinos.st, mock)
        #[arg(long)]
        provider: Option<String>,
    },
    /// Show metadata and episode list for an anime URL
    Info {
        /// Anime page URL
        url: String,
    },
    /// Download a direct MP4/HLS stream URL (or resolve an episode page with --episode)
    Download {
        /// Direct stream URL (.m3u8 / .mp4) or episode page URL when --episode is set
        url: String,
        /// Output file path
        #[arg(short, long)]
        output: Option<PathBuf>,
        /// Max concurrent HLS segment downloads
        #[arg(short, long, default_value_t = 6)]
        concurrency: usize,
        /// Optional Referer header for upstream stream requests
        #[arg(long)]
        referer: Option<String>,
        /// Treat URL as an episode page and resolve it via the Anime1v API first
        #[arg(long)]
        episode: bool,
        /// Optional server filter when using --episode (e.g. voe, yourupload, streamwish)
        #[arg(long)]
        server: Option<String>,
    },
}

fn infer_output_filename(target_url: &str, is_hls: bool) -> PathBuf {
    let default_ext = if is_hls { "mp4" } else { "mp4" };
    if let Ok(parsed) = Url::parse(target_url) {
        if let Some(last) = parsed.path_segments().and_then(|s| s.last()) {
            let trimmed = last.trim();
            if !trimmed.is_empty() && trimmed != "master.m3u8" && trimmed != "index.m3u8" {
                let sanitized = sanitize_filename(trimmed);
                if sanitized.ends_with(".m3u8") {
                    return PathBuf::from(sanitized.trim_end_matches(".m3u8").to_string() + ".mp4");
                }
                if !sanitized.contains('.') {
                    return PathBuf::from(format!("{sanitized}.{default_ext}"));
                }
                return PathBuf::from(sanitized);
            }
        }
    }
    PathBuf::from(format!("anime1v-download.{default_ext}"))
}

fn push_unique_candidate(target: &mut Vec<String>, url: String) {
    let lower = url.to_ascii_lowercase();
    // Skip file-host links that cannot be resolved as direct streaming embeds
    if lower.contains("mega.nz") || lower.contains("1fichier.com") {
        return;
    }
    if !target.iter().any(|existing| existing == &url) {
        target.push(url);
    }
}

pub async fn download_target(
    client: &ApiClient,
    url: &str,
    output: Option<PathBuf>,
    concurrency: usize,
    referer: Option<String>,
    episode: bool,
    server: Option<String>,
) -> Result<(), String> {
    let (stream_url, is_hls, effective_referer) = if episode {
        println!("Fetching episode links from API...");
        let ep = client.episode_links(url).await?;
        let mut candidates: Vec<String> = Vec::new();
        if let Some(servers) = ep.data.servers {
            for s in servers.sub {
                push_unique_candidate(&mut candidates, s.url);
            }
            for s in servers.dub {
                push_unique_candidate(&mut candidates, s.url);
            }
        }
        if let Some(streams) = ep.data.stream_links {
            for s in streams.sub {
                push_unique_candidate(&mut candidates, s.url);
            }
            for s in streams.dub {
                push_unique_candidate(&mut candidates, s.url);
            }
        }
        if let Some(downloads) = ep.data.download_links {
            for s in downloads.sub {
                push_unique_candidate(&mut candidates, s.url);
            }
            for s in downloads.dub {
                push_unique_candidate(&mut candidates, s.url);
            }
        }
        if let Some(ref filter) = server {
            let needle = filter.trim().to_ascii_lowercase();
            if !needle.is_empty() {
                candidates.retain(|c| c.to_ascii_lowercase().contains(&needle));
            }
        } else {
            // Skip known 403-gated HLS host by default unless explicitly requested
            candidates.retain(|c| !c.to_ascii_lowercase().contains("zilla-networks.com"));
        }
        if candidates.is_empty() {
            return Err("No streaming servers found for this episode".to_string());
        }
        println!(
            "Resolving {} server candidate(s) in parallel...",
            candidates.len()
        );
        let resolved = client.resolve_urls(&candidates).await?;
        let lower_stream = resolved.stream_url.to_ascii_lowercase();
        let hls = resolved.media_type.as_deref() == Some("hls")
            || lower_stream.contains(".m3u8")
            || lower_stream.contains("/m3u8/");
        println!(
            "Resolved via {} ({})",
            resolved.server.unwrap_or_else(|| "unknown".to_string()),
            if hls { "HLS" } else { "MP4" }
        );
        let ref_url = referer.or(resolved.resolved_from);
        (resolved.stream_url, hls, ref_url)
    } else {
        let lower_url = url.to_ascii_lowercase();
        let hls = lower_url.contains(".m3u8") || lower_url.contains("/m3u8/");
        (url.to_string(), hls, referer)
    };

    let target_path = output.unwrap_or_else(|| infer_output_filename(&stream_url, is_hls));
    println!("Downloading to {}...", target_path.display());

    let bytes = if is_hls {
        download_hls_parallel(
            client.download_client(),
            &stream_url,
            &target_path,
            effective_referer.as_deref(),
            concurrency,
        )
        .await?
    } else {
        download_direct(
            client.download_client(),
            &stream_url,
            &target_path,
            effective_referer.as_deref(),
        )
        .await?
    };

    let mb = bytes as f64 / (1024.0 * 1024.0);
    println!("Completed: {} ({mb:.2} MB)", target_path.display());
    Ok(())
}

async fn run() -> Result<(), String> {
    let cli = Cli::parse();
    let (env_url, env_key) = interactive::load_dotenv_defaults();

    let api_url = cli
        .api_url
        .or(env_url)
        .unwrap_or_else(|| "http://localhost:3000".to_string());
    let api_key = cli
        .api_key
        .or(env_key)
        .unwrap_or_else(|| "dev-anime1v-key".to_string());

    let client = ApiClient::new(&api_url, &api_key)?;

    let Some(command) = cli.command else {
        return interactive::run_interactive(&client, &api_url).await;
    };

    match command {
        Commands::Health => {
            let health = client.health().await?;
            println!(
                "Status: {} | Version: {} | Uptime: {}s | Memory: {} MB",
                health.status,
                health.version.unwrap_or_else(|| "?".to_string()),
                health.uptime_seconds.unwrap_or(0),
                health.memory_mb.unwrap_or(0.0)
            );
            println!("Providers: {}", health.providers.join(", "));
            if let Some(proxy) = health.media_proxy_url {
                println!("Media Proxy: {proxy}");
            }
        }
        Commands::Providers => {
            let resp = client.providers().await?;
            for p in resp.data.providers {
                let catalog_tag = if p.supports_catalog {
                    "catalog"
                } else {
                    "no-catalog"
                };
                println!(
                    "- {:12} ({}) [{}] {}",
                    p.id,
                    p.label,
                    catalog_tag,
                    p.domains.join(", ")
                );
            }
        }
        Commands::Search { query, provider } => {
            let resp = client.search(&query, provider.as_deref()).await?;
            println!(
                "Found {} result(s) (source: {}):",
                resp.data.count,
                resp.source.unwrap_or_else(|| "unknown".to_string())
            );
            for item in resp.data.results {
                let prov = item.provider.unwrap_or_else(|| "?".to_string());
                let kind = item.media_type.unwrap_or_else(|| "-".to_string());
                let year = item
                    .year
                    .map(|y| y.to_string().trim_matches('"').to_string())
                    .unwrap_or_else(|| "-".to_string());
                println!("  [{prov}] {} ({kind}, {year})\n    {}", item.title, item.url);
            }
        }
        Commands::Info { url } => {
            let resp = client.info(&url).await?;
            let title = resp.data.title.unwrap_or_else(|| "(sin titulo)".to_string());
            let status = resp.data.status.unwrap_or_else(|| "-".to_string());
            let year = resp.data.year.unwrap_or_else(|| "-".to_string());
            println!(
                "{title} [{status}, {year}] — {} episodio(s) (source: {})",
                resp.data.episodes.len(),
                resp.source.unwrap_or_else(|| "unknown".to_string())
            );
            if let Some(desc) = resp.data.description {
                let snippet: String = desc.chars().take(240).collect();
                println!("  {snippet}");
            }
            for ep in resp.data.episodes.iter().take(15) {
                let num = ep
                    .number
                    .as_ref()
                    .map(|n| n.to_string().trim_matches('"').to_string())
                    .unwrap_or_else(|| "?".to_string());
                println!("  Ep {num}: {} -> {}", ep.title.as_deref().unwrap_or(""), ep.url);
            }
            if resp.data.episodes.len() > 15 {
                println!("  ... (+{} episodios mas)", resp.data.episodes.len() - 15);
            }
        }
        Commands::Download {
            url,
            output,
            concurrency,
            referer,
            episode,
            server,
        } => {
            download_target(&client, &url, output, concurrency, referer, episode, server).await?;
        }
    }

    Ok(())
}

#[tokio::main]
async fn main() {
    if let Err(err) = run().await {
        eprintln!("Error: {err}");
        std::process::exit(1);
    }
}
