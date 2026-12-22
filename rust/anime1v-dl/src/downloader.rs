use futures_util::StreamExt;
use indicatif::{ProgressBar, ProgressStyle};
use reqwest::{header, Client};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use url::Url;

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

pub fn sanitize_filename(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
            out.push(ch);
        } else if ch.is_whitespace() {
            out.push('-');
        }
    }
    let cleaned = out.trim_matches(|c| c == '-' || c == '.').to_string();
    if cleaned.is_empty() {
        "video.mp4".to_string()
    } else {
        cleaned
    }
}

pub fn is_master_playlist(content: &str) -> bool {
    content.contains("#EXT-X-STREAM-INF")
}

fn parse_attr_u64(line: &str, key: &str) -> Option<u64> {
    let needle = format!("{key}=");
    let start = line.find(&needle)? + needle.len();
    let tail = &line[start..];
    let raw = tail.split(',').next()?.trim();
    raw.parse::<u64>().ok()
}

fn parse_resolution_pixels(line: &str) -> u64 {
    let Some(start) = line.find("RESOLUTION=") else {
        return 0;
    };
    let tail = &line[start + 11..];
    let raw = tail.split(',').next().unwrap_or("");
    let mut parts = raw.split('x');
    let w = parts.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    let h = parts.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    w.saturating_mul(h)
}

pub fn pick_best_variant(master: &str, base_url: &Url) -> Option<Url> {
    let lines: Vec<&str> = master.lines().collect();
    let mut best: Option<(u64, u64, Url)> = None;

    for i in 0..lines.len() {
        let trimmed = lines[i].trim();
        if !trimmed.starts_with("#EXT-X-STREAM-INF") {
            continue;
        }
        let bandwidth = parse_attr_u64(trimmed, "BANDWIDTH").unwrap_or(0);
        let pixels = parse_resolution_pixels(trimmed);

        for next_line in lines.iter().skip(i + 1) {
            let candidate = next_line.trim();
            if candidate.is_empty() || candidate.starts_with('#') {
                continue;
            }
            if let Ok(resolved) = base_url.join(candidate) {
                let score = (bandwidth, pixels);
                let replace = match &best {
                    None => true,
                    Some((best_bw, best_px, _)) => score > (*best_bw, *best_px),
                };
                if replace {
                    best = Some((bandwidth, pixels, resolved));
                }
            }
            break;
        }
    }

    best.map(|(_, _, url)| url)
}

fn extract_quoted_uri(line: &str) -> Option<&str> {
    let start = line.find("URI=\"")? + 5;
    let rest = &line[start..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

pub fn parse_media_segments(playlist: &str, base_url: &Url) -> Result<Vec<Url>, String> {
    let mut init_segments = Vec::new();
    let mut segments = Vec::new();

    for line in playlist.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if trimmed.starts_with("#EXT-X-KEY") {
            let upper = trimmed.to_ascii_uppercase();
            if let Some(pos) = upper.find("METHOD=") {
                let method = upper[pos + 7..].split(',').next().unwrap_or("").trim();
                if method != "NONE" && !method.is_empty() {
                    return Err(format!(
                        "Stream HLS cifrado ({method}) no soportado por descarga paralela nativa; usa FFmpeg o la API."
                    ));
                }
            }
            continue;
        }

        if trimmed.starts_with("#EXT-X-MAP") {
            if let Some(raw_uri) = extract_quoted_uri(trimmed) {
                if let Ok(resolved) = base_url.join(raw_uri.trim()) {
                    init_segments.push(resolved);
                }
            }
            continue;
        }

        if trimmed.starts_with('#') {
            continue;
        }

        if let Ok(resolved) = base_url.join(trimmed) {
            segments.push(resolved);
        }
    }

    init_segments.extend(segments);
    Ok(init_segments)
}

async fn fetch_text(client: &Client, url: &Url, referer: &str) -> Result<(Url, String), String> {
    let resp = client
        .get(url.as_str())
        .header(header::USER_AGENT, DEFAULT_UA)
        .header(header::REFERER, referer)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch playlist {url}: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Playlist HTTP {} for {url}", resp.status()));
    }

    let final_url = resp.url().clone();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read playlist body: {e}"))?;
    Ok((final_url, text))
}

pub fn parse_episode_selection(input: &str, max_ep: usize) -> Result<Vec<usize>, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Debes ingresar al menos un numero de episodio (ej: 1, 1-3, 1,3,5)".to_string());
    }

    let mut picked = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        if let Some((start_s, end_s)) = token.split_once('-') {
            let start = start_s
                .trim()
                .parse::<usize>()
                .map_err(|_| format!("Rango invalido: '{token}'"))?;
            let end = end_s
                .trim()
                .parse::<usize>()
                .map_err(|_| format!("Rango invalido: '{token}'"))?;
            if start == 0 || end < start || (max_ep > 0 && end > max_ep) {
                return Err(format!(
                    "Rango fuera de limite '{token}' (disponibles: 1-{max_ep})"
                ));
            }
            for n in start..=end {
                picked.push(n);
            }
        } else {
            let n = token
                .parse::<usize>()
                .map_err(|_| format!("Numero invalido: '{token}'"))?;
            if n == 0 || (max_ep > 0 && n > max_ep) {
                return Err(format!(
                    "Episodio fuera de limite '{n}' (disponibles: 1-{max_ep})"
                ));
            }
            picked.push(n);
        }
    }

    picked.sort_unstable();
    picked.dedup();
    if picked.is_empty() {
        return Err("No se selecciono ningun episodio valido".to_string());
    }
    Ok(picked)
}

async fn ensure_parent_dir(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
        }
    }
    Ok(())
}

async fn fetch_segment_with_retry(
    client: &Client,
    url: &Url,
    referer: &str,
    retries: usize,
) -> Result<bytes::Bytes, String> {
    let mut last_err = String::new();
    for attempt in 0..=retries {
        match client
            .get(url.as_str())
            .header(header::USER_AGENT, DEFAULT_UA)
            .header(header::REFERER, referer)
            .header(header::ACCEPT_ENCODING, "identity")
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                Ok(b) => return Ok(b),
                Err(e) => last_err = e.to_string(),
            },
            Ok(resp) => {
                last_err = format!("HTTP {}", resp.status());
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
        if attempt < retries {
            tokio::time::sleep(std::time::Duration::from_millis(300 * (attempt as u64 + 1))).await;
        }
    }
    Err(format!("Segment failed ({url}): {last_err}"))
}

fn part_path_for(output_path: &Path) -> PathBuf {
    let mut part = output_path.as_os_str().to_os_string();
    part.push(".part");
    PathBuf::from(part)
}

pub async fn download_hls_parallel(
    client: &Client,
    m3u8_url: &str,
    output_path: &Path,
    referer: Option<&str>,
    concurrency: usize,
) -> Result<u64, String> {
    let parsed_url = Url::parse(m3u8_url).map_err(|e| format!("Invalid HLS URL: {e}"))?;
    let default_ref = parsed_url.origin().ascii_serialization();
    let effective_ref = referer
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_ref);

    let (playlist_url, mut playlist_text) = fetch_text(client, &parsed_url, effective_ref).await?;
    let mut active_url = playlist_url;

    if is_master_playlist(&playlist_text) {
        let best = pick_best_variant(&playlist_text, &active_url)
            .ok_or_else(|| "Master playlist did not contain any valid variants".to_string())?;
        println!("Selected variant: {best}");
        let (variant_url, variant_text) = fetch_text(client, &best, effective_ref).await?;
        active_url = variant_url;
        playlist_text = variant_text;
    }

    let segments = parse_media_segments(&playlist_text, &active_url)?;
    if segments.is_empty() {
        return Err("No downloadable HLS segments found in playlist".to_string());
    }

    let pb = ProgressBar::new(segments.len() as u64);
    pb.set_style(
        ProgressStyle::with_template(
            "[{elapsed_precise}] [{bar:32.cyan/blue}] {pos}/{len} segs ({eta})",
        )
        .unwrap()
        .progress_chars("━╸─"),
    );

    let semaphore = Arc::new(Semaphore::new(concurrency.max(1)));
    let mut set: JoinSet<Result<(usize, bytes::Bytes), String>> = JoinSet::new();
    let ref_owned = effective_ref.to_string();

    for (idx, seg_url) in segments.into_iter().enumerate() {
        let permit_sem = Arc::clone(&semaphore);
        let client_clone = client.clone();
        let ref_clone = ref_owned.clone();
        let pb_clone = pb.clone();

        set.spawn(async move {
            let _permit = permit_sem
                .acquire_owned()
                .await
                .map_err(|_| "Semaphore closed".to_string())?;
            let data = fetch_segment_with_retry(&client_clone, &seg_url, &ref_clone, 2).await?;
            pb_clone.inc(1);
            Ok((idx, data))
        });
    }

    let mut ordered: Vec<(usize, bytes::Bytes)> = Vec::new();
    while let Some(joined) = set.join_next().await {
        match joined {
            Ok(Ok(pair)) => ordered.push(pair),
            Ok(Err(e)) => {
                pb.abandon_with_message("failed");
                return Err(e);
            }
            Err(e) => {
                pb.abandon_with_message("task error");
                return Err(format!("Segment worker panicked: {e}"));
            }
        }
    }

    pb.finish_with_message("done");
    ordered.sort_by_key(|(idx, _)| *idx);

    ensure_parent_dir(output_path).await?;
    let temp_path = part_path_for(output_path);
    let mut file = tokio::fs::File::create(&temp_path)
        .await
        .map_err(|e| format!("Failed to create output file {}: {e}", temp_path.display()))?;

    let mut total_bytes: u64 = 0;
    for (_, chunk) in ordered {
        total_bytes += chunk.len() as u64;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Write failed: {e}"))?;
    }
    file.flush()
        .await
        .map_err(|e| format!("Flush failed: {e}"))?;
    drop(file);

    tokio::fs::rename(&temp_path, output_path)
        .await
        .map_err(|e| format!("Failed to finalize {}: {e}", output_path.display()))?;

    Ok(total_bytes)
}

pub async fn download_direct(
    client: &Client,
    url_str: &str,
    output_path: &Path,
    referer: Option<&str>,
) -> Result<u64, String> {
    const MAX_RESUME_RETRIES: usize = 4;

    let parsed_url = Url::parse(url_str).map_err(|e| format!("Invalid URL: {e}"))?;
    let default_ref = parsed_url.origin().ascii_serialization();
    let effective_ref = referer
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_ref);

    ensure_parent_dir(output_path).await?;
    let temp_path = part_path_for(output_path);
    let mut file = tokio::fs::File::create(&temp_path)
        .await
        .map_err(|e| format!("Failed to create {}: {e}", temp_path.display()))?;

    let mut downloaded: u64 = 0;
    let mut total_size: u64 = 0;
    let mut pb: Option<ProgressBar> = None;

    for attempt in 0..=MAX_RESUME_RETRIES {
        let mut req = client
            .get(parsed_url.as_str())
            .header(header::USER_AGENT, DEFAULT_UA)
            .header(header::REFERER, effective_ref)
            .header(header::ACCEPT_ENCODING, "identity");

        let resuming = downloaded > 0;
        if resuming {
            req = req.header(header::RANGE, format!("bytes={downloaded}-"));
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                if attempt < MAX_RESUME_RETRIES {
                    eprintln!(
                        "\nConnection interrupted ({e}), resuming from {:.2} MB (attempt {}/{})...",
                        downloaded as f64 / (1024.0 * 1024.0),
                        attempt + 1,
                        MAX_RESUME_RETRIES
                    );
                    tokio::time::sleep(std::time::Duration::from_millis(800 * (attempt as u64 + 1)))
                        .await;
                    continue;
                }
                return Err(format!("Download request failed: {e}"));
            }
        };

        let status = resp.status();
        if !(status.is_success() || status == reqwest::StatusCode::PARTIAL_CONTENT) {
            return Err(format!("Remote server returned HTTP {status}"));
        }

        // If server ignored Range on resume and returned 200 OK, restart file cleanly from 0
        if resuming && status == reqwest::StatusCode::OK {
            downloaded = 0;
            file.set_len(0)
                .await
                .map_err(|e| format!("Failed to reset partial file: {e}"))?;
            tokio::io::AsyncSeekExt::seek(&mut file, std::io::SeekFrom::Start(0))
                .await
                .map_err(|e| format!("Failed to seek partial file: {e}"))?;
            if let Some(ref bar) = pb {
                bar.set_position(0);
            }
        }

        if total_size == 0 {
            if let Some(len) = resp.content_length() {
                total_size = if status == reqwest::StatusCode::PARTIAL_CONTENT {
                    downloaded.saturating_add(len)
                } else {
                    len
                };
            }
        }

        if pb.is_none() {
            let bar = if total_size > 0 {
                let b = ProgressBar::new(total_size);
                b.set_style(
                    ProgressStyle::with_template(
                        "[{elapsed_precise}] [{bar:32.cyan/blue}] {bytes}/{total_bytes} ({bytes_per_sec}, {eta})",
                    )
                    .unwrap()
                    .progress_chars("━╸─"),
                );
                b
            } else {
                let b = ProgressBar::new_spinner();
                b.set_style(
                    ProgressStyle::with_template(
                        "[{elapsed_precise}] {spinner} {bytes} ({bytes_per_sec})",
                    )
                    .unwrap(),
                );
                b
            };
            pb = Some(bar);
        }

        let mut stream = resp.bytes_stream();
        let mut interrupted: Option<String> = None;

        while let Some(chunk_res) = stream.next().await {
            match chunk_res {
                Ok(chunk) => {
                    file.write_all(&chunk)
                        .await
                        .map_err(|e| format!("Write failed: {e}"))?;
                    downloaded += chunk.len() as u64;
                    if let Some(ref bar) = pb {
                        bar.inc(chunk.len() as u64);
                    }
                }
                Err(e) => {
                    interrupted = Some(e.to_string());
                    break;
                }
            }
        }

        if let Some(err_msg) = interrupted {
            file.flush()
                .await
                .map_err(|e| format!("Flush failed: {e}"))?;
            if attempt < MAX_RESUME_RETRIES && downloaded > 0 {
                if let Some(ref bar) = pb {
                    bar.println(format!(
                        "Stream dropped ({err_msg}), resuming at {:.2} MB (attempt {}/{})...",
                        downloaded as f64 / (1024.0 * 1024.0),
                        attempt + 1,
                        MAX_RESUME_RETRIES
                    ));
                }
                tokio::time::sleep(std::time::Duration::from_millis(800 * (attempt as u64 + 1)))
                    .await;
                continue;
            }
            return Err(format!("Stream read error: {err_msg}"));
        }

        // Completed cleanly
        break;
    }

    file.flush()
        .await
        .map_err(|e| format!("Flush failed: {e}"))?;
    drop(file);
    if let Some(bar) = pb {
        bar.finish_with_message("done");
    }

    tokio::fs::rename(&temp_path, output_path)
        .await
        .map_err(|e| format!("Failed to finalize {}: {e}", output_path.display()))?;

    Ok(downloaded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_highest_bandwidth_variant() {
        let base = Url::parse("https://cdn.example.com/ep1/master.m3u8").unwrap();
        let master = "\
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480
480p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080
1080p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720
720p/index.m3u8
";
        let best = pick_best_variant(master, &base).unwrap();
        assert_eq!(
            best.as_str(),
            "https://cdn.example.com/ep1/1080p/index.m3u8"
        );
    }

    #[test]
    fn parses_media_segments_and_rejects_aes128() {
        let base = Url::parse("https://cdn.example.com/ep1/1080p/index.m3u8").unwrap();
        let ok_playlist = "\
#EXTM3U
#EXT-X-KEY:METHOD=NONE
#EXTINF:5.0,
seg1.ts
#EXTINF:5.0,
https://other.example.com/seg2.ts
#EXT-X-ENDLIST
";
        let segs = parse_media_segments(ok_playlist, &base).unwrap();
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].as_str(), "https://cdn.example.com/ep1/1080p/seg1.ts");
        assert_eq!(segs[1].as_str(), "https://other.example.com/seg2.ts");

        let encrypted = "\
#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"
#EXTINF:5.0,
seg1.ts
";
        let err = parse_media_segments(encrypted, &base).unwrap_err();
        assert!(err.contains("AES-128"));
    }

    #[test]
    fn sanitizes_filenames() {
        assert_eq!(sanitize_filename("Cyber Horizon Ep 1.mp4"), "Cyber-Horizon-Ep-1.mp4");
        assert_eq!(sanitize_filename("///:::***"), "video.mp4");
    }

    #[test]
    fn prepends_ext_x_map_init_segment_for_fmp4_hls() {
        let base = Url::parse("https://player.zilla-networks.com/m3u8/abc123").unwrap();
        let playlist = "\
#EXTM3U
#EXT-X-VERSION:7
#EXT-X-MAP:URI=\"https://cdn.example.com/init.mp4\"
#EXTINF:6.0,
https://cdn.example.com/chunk-1.m4s
#EXTINF:6.0,
chunk-2.m4s
#EXT-X-ENDLIST
";
        let segs = parse_media_segments(playlist, &base).unwrap();
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0].as_str(), "https://cdn.example.com/init.mp4");
        assert_eq!(segs[1].as_str(), "https://cdn.example.com/chunk-1.m4s");
        assert_eq!(segs[2].as_str(), "https://player.zilla-networks.com/m3u8/chunk-2.m4s");
    }

    #[test]
    fn parses_episode_selections_and_ranges() {
        assert_eq!(parse_episode_selection("1", 12).unwrap(), vec![1]);
        assert_eq!(parse_episode_selection("1, 3, 2-4", 12).unwrap(), vec![1, 2, 3, 4]);
        assert!(parse_episode_selection("0", 12).is_err());
        assert!(parse_episode_selection("13", 12).is_err());
        assert!(parse_episode_selection("5-2", 12).is_err());
        assert!(parse_episode_selection("", 12).is_err());
    }
}
