use crate::api::ApiClient;
use crate::downloader::{parse_episode_selection, sanitize_filename};
use crate::download_target;
use dialoguer::{theme::ColorfulTheme, Input, Select};
use std::path::PathBuf;

const PROVIDER_CHOICES: &[(&str, Option<&str>)] = &[
    ("Todos los proveedores (Recomendado)", None),
    ("AnimeAV1", Some("animeav1")),
    ("TioAnime", Some("tioanime")),
    ("MonosChinos", Some("monoschinos")),
    ("JKAnime", Some("jkanime")),
    ("HentaiLA (+18)", Some("hentaila")),
    ("Mock (Demo offline)", Some("mock")),
];

pub fn parse_dotenv_content(content: &str) -> (Option<String>, Option<String>) {
    let mut port: Option<String> = None;
    let mut api_key: Option<String> = None;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim().trim_matches('"').trim_matches('\'');
        if key == "PORT" && !val.is_empty() {
            port = Some(val.to_string());
        } else if key == "API_KEYS" && !val.is_empty() {
            if let Some(first) = val.split(',').map(str::trim).find(|s| !s.is_empty()) {
                api_key = Some(first.to_string());
            }
        }
    }

    let api_url = port.map(|p| format!("http://localhost:{p}"));
    (api_url, api_key)
}

pub fn load_dotenv_defaults() -> (Option<String>, Option<String>) {
    match std::fs::read_to_string(".env") {
        Ok(content) => parse_dotenv_content(&content),
        Err(_) => (None, None),
    }
}

fn looks_like_episode_page(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    if lower.contains(".m3u8") || lower.contains("/m3u8/") || lower.ends_with(".mp4") {
        return false;
    }
    ["animeav1.com", "tioanime.com", "monoschinos", "hentaila.com", "jkanime.net"]
        .iter()
        .any(|host| lower.contains(host))
}

fn make_episode_filename(title: &str, ep_num: usize) -> PathBuf {
    let slug = sanitize_filename(&title.to_ascii_lowercase());
    let file = format!("{slug}-ep{ep_num:03}.mp4");
    PathBuf::from("downloads").join(file)
}

async fn interactive_search_and_download(
    client: &ApiClient,
    theme: &ColorfulTheme,
) -> Result<(), String> {
    let query: String = Input::with_theme(theme)
        .with_prompt("¿Qué anime buscas?")
        .interact_text()
        .map_err(|e| format!("Input cancelado: {e}"))?;

    let provider_labels: Vec<&str> = PROVIDER_CHOICES.iter().map(|(label, _)| *label).collect();
    let prov_idx = Select::with_theme(theme)
        .with_prompt("Proveedor")
        .items(&provider_labels)
        .default(0)
        .interact()
        .map_err(|e| format!("Selección cancelada: {e}"))?;
    let provider = PROVIDER_CHOICES[prov_idx].1;

    println!("\nBuscando \"{query}\"...");
    let search = client.search(&query, provider).await?;
    if search.data.results.is_empty() {
        println!("No se encontraron resultados.\n");
        return Ok(());
    }

    let labels: Vec<String> = search
        .data
        .results
        .iter()
        .map(|item| {
            let prov = item.provider.as_deref().unwrap_or("?");
            let kind = item.media_type.as_deref().unwrap_or("-");
            format!("[{prov}] {} ({kind})", item.title)
        })
        .collect();

    let sel_idx = Select::with_theme(theme)
        .with_prompt("Elige un anime (flechas ↑↓ y Enter)")
        .items(&labels)
        .default(0)
        .interact()
        .map_err(|e| format!("Selección cancelada: {e}"))?;

    let chosen = &search.data.results[sel_idx];
    println!("\nCargando episodios de \"{}\"...", chosen.title);
    let info = client.info(&chosen.url).await?;
    let total_eps = info.data.episodes.len();
    if total_eps == 0 {
        println!("Este anime no reporta episodios disponibles.\n");
        return Ok(());
    }

    let anime_title = info
        .data
        .title
        .clone()
        .unwrap_or_else(|| chosen.title.clone());
    println!("{anime_title} — {total_eps} episodio(s) disponibles (1-{total_eps})");

    let ep_input: String = Input::with_theme(theme)
        .with_prompt("Episodio(s) a descargar (ej: 1, 1-3, 1,3,5)")
        .default("1".to_string())
        .interact_text()
        .map_err(|e| format!("Input cancelado: {e}"))?;

    let selected_nums = parse_episode_selection(&ep_input, total_eps)?;

    let mut completed = 0usize;
    let mut failed = 0usize;

    for ep_num in selected_nums {
        let ep_opt = info
            .data
            .episodes
            .iter()
            .find(|e| {
                e.number
                    .as_ref()
                    .and_then(|v| v.as_u64())
                    .map(|n| n as usize)
                    == Some(ep_num)
            })
            .or_else(|| info.data.episodes.get(ep_num.saturating_sub(1)));

        let Some(ep) = ep_opt else {
            eprintln!("Episodio {ep_num} no encontrado.");
            failed += 1;
            continue;
        };

        let out_path = make_episode_filename(&anime_title, ep_num);
        println!("\n── Episodio {ep_num} → {}", out_path.display());

        match download_target(client, &ep.url, Some(out_path), 6, None, true, None).await {
            Ok(()) => completed += 1,
            Err(err) => {
                eprintln!("Error en episodio {ep_num}: {err}");
                failed += 1;
            }
        }
    }

    println!("\nResumen: {completed} completado(s), {failed} fallido(s). Carpeta: downloads/\n");
    Ok(())
}

async fn interactive_url_download(
    client: &ApiClient,
    theme: &ColorfulTheme,
) -> Result<(), String> {
    let url: String = Input::with_theme(theme)
        .with_prompt("Pega la URL del episodio o enlace directo (.mp4 / .m3u8)")
        .interact_text()
        .map_err(|e| format!("Input cancelado: {e}"))?;

    let is_episode = looks_like_episode_page(&url);
    let suggested = PathBuf::from("downloads").join("episodio.mp4");
    let out_str: String = Input::with_theme(theme)
        .with_prompt("Guardar como")
        .default(suggested.display().to_string())
        .interact_text()
        .map_err(|e| format!("Input cancelado: {e}"))?;

    download_target(
        client,
        url.trim(),
        Some(PathBuf::from(out_str.trim())),
        6,
        None,
        is_episode,
        None,
    )
    .await
}

async fn show_status(client: &ApiClient, api_url: &str) {
    println!("\nConectando a {api_url}...");
    match client.health().await {
        Ok(health) => {
            println!(
                "API: {} | v{} | RAM: {} MB | Uptime: {}s",
                health.status,
                health.version.unwrap_or_else(|| "?".to_string()),
                health.memory_mb.unwrap_or(0.0),
                health.uptime_seconds.unwrap_or(0)
            );
            println!("Proveedores activos: {}", health.providers.join(", "));
            if let Some(proxy) = health.media_proxy_url {
                println!("Media Proxy Rust: {proxy}");
            }
        }
        Err(err) => {
            eprintln!("No se pudo conectar con la API ({api_url}): {err}");
            eprintln!("Tip: arráncala en otra terminal con `npm start`.");
        }
    }
    println!();
}

pub async fn run_interactive(client: &ApiClient, api_url: &str) -> Result<(), String> {
    let theme = ColorfulTheme::default();
    println!("╔════════════════════════════════════════════════════════════╗");
    println!("║  Anime1v Downloader (Rust) · v{}                        ║", env!("CARGO_PKG_VERSION"));
    println!("║  Creado por FxxMorgan (https://github.com/FxxMorgan)       ║");
    println!("╚════════════════════════════════════════════════════════════╝");

    show_status(client, api_url).await;

    let options = &[
        "Buscar anime y descargar",
        "Descargar desde URL (episodio o enlace directo)",
        "Ver estado de la API y proveedores",
        "Salir",
    ];

    loop {
        let choice = Select::with_theme(&theme)
            .with_prompt("¿Qué deseas hacer?")
            .items(options)
            .default(0)
            .interact()
            .map_err(|e| format!("Menu cancelado: {e}"))?;

        match choice {
            0 => {
                if let Err(err) = interactive_search_and_download(client, &theme).await {
                    eprintln!("Error: {err}\n");
                }
            }
            1 => {
                if let Err(err) = interactive_url_download(client, &theme).await {
                    eprintln!("Error: {err}\n");
                }
            }
            2 => show_status(client, api_url).await,
            _ => {
                println!("¡Hasta luego!");
                return Ok(());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dotenv_port_and_first_api_key() {
        let sample = "\
# comment
PORT=3001
API_KEYS=my-first-key, second-key
";
        let (url, key) = parse_dotenv_content(sample);
        assert_eq!(url.as_deref(), Some("http://localhost:3001"));
        assert_eq!(key.as_deref(), Some("my-first-key"));
    }

    #[test]
    fn handles_empty_or_missing_dotenv_values() {
        let (url, key) = parse_dotenv_content("# nothing here\nNODE_ENV=dev\n");
        assert!(url.is_none());
        assert!(key.is_none());
    }
}
