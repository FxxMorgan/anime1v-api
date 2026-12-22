use url::{form_urlencoded, Url};

const URI_TAG_PREFIXES: &[&str] = &[
    "#EXT-X-KEY",
    "#EXT-X-MAP",
    "#EXT-X-MEDIA",
    "#EXT-X-I-FRAME-STREAM-INF",
    "#EXT-X-PART",
];

fn build_proxy_url(proxy_base: &str, endpoint: &str, target: &str, referer: Option<&str>) -> String {
    let base = proxy_base.trim_end_matches('/');
    let mut serializer = form_urlencoded::Serializer::new(String::new());
    serializer.append_pair("url", target);
    if let Some(ref_val) = referer.filter(|s| !s.trim().is_empty()) {
        serializer.append_pair("referer", ref_val.trim());
    }
    let query = serializer.finish();
    format!("{base}/{endpoint}?{query}")
}

fn endpoint_for(resolved: &Url) -> &'static str {
    let lower = resolved.path().to_ascii_lowercase();
    if lower.ends_with(".m3u8") || lower.contains("/m3u8/") {
        "hls"
    } else {
        "segment"
    }
}

fn resolve_target(base_url: &Url, raw_uri: &str) -> Option<Url> {
    base_url.join(raw_uri.trim()).ok()
}

fn rewrite_uri_attributes(
    line: &str,
    base_url: &Url,
    proxy_base: &str,
    referer: Option<&str>,
) -> String {
    let mut out = String::with_capacity(line.len() + 64);
    let mut rest = line;

    while let Some(pos) = rest.find("URI=\"") {
        let after_key = pos + 5;
        out.push_str(&rest[..after_key]);
        let remainder = &rest[after_key..];
        if let Some(end_quote) = remainder.find('"') {
            let raw_uri = &remainder[..end_quote];
            if let Some(resolved) = resolve_target(base_url, raw_uri) {
                let endpoint = endpoint_for(&resolved);
                let proxied = build_proxy_url(proxy_base, endpoint, resolved.as_str(), referer);
                out.push_str(&proxied);
            } else {
                out.push_str(raw_uri);
            }
            out.push('"');
            rest = &remainder[end_quote + 1..];
        } else {
            out.push_str(remainder);
            return out;
        }
    }

    out.push_str(rest);
    out
}

pub fn rewrite_m3u8(
    playlist: &str,
    base_url: &Url,
    proxy_base: &str,
    referer: Option<&str>,
) -> String {
    let mut output = Vec::new();

    for line in playlist.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            output.push(String::new());
            continue;
        }

        if trimmed.starts_with('#') {
            let upper = trimmed.to_ascii_uppercase();
            if URI_TAG_PREFIXES.iter().any(|prefix| upper.starts_with(prefix))
                && trimmed.contains("URI=\"")
            {
                output.push(rewrite_uri_attributes(line, base_url, proxy_base, referer));
            } else {
                output.push(line.to_string());
            }
            continue;
        }

        if let Some(resolved) = resolve_target(base_url, trimmed) {
            let endpoint = endpoint_for(&resolved);
            output.push(build_proxy_url(
                proxy_base,
                endpoint,
                resolved.as_str(),
                referer,
            ));
        } else {
            output.push(line.to_string());
        }
    }

    let mut joined = output.join("\n");
    if playlist.ends_with('\n') {
        joined.push('\n');
    }
    joined
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_master_playlist_variants_and_audio_uri() {
        let base = Url::parse("https://cdn.example.com/videos/ep1/master.m3u8").unwrap();
        let master = "\
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"JP\",URI=\"audio/jp.m3u8\"
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
https://alt.example.com/1080p/index.m3u8?token=abc
";
        let rewritten = rewrite_m3u8(
            master,
            &base,
            "http://127.0.0.1:3002",
            Some("https://embed.example.com/"),
        );

        assert!(rewritten.contains(
            "URI=\"http://127.0.0.1:3002/hls?url=https%3A%2F%2Fcdn.example.com%2Fvideos%2Fep1%2Faudio%2Fjp.m3u8&referer=https%3A%2F%2Fembed.example.com%2F\""
        ));
        assert!(rewritten.contains(
            "http://127.0.0.1:3002/hls?url=https%3A%2F%2Fcdn.example.com%2Fvideos%2Fep1%2F720p%2Findex.m3u8&referer=https%3A%2F%2Fembed.example.com%2F"
        ));
        assert!(rewritten.contains(
            "http://127.0.0.1:3002/hls?url=https%3A%2F%2Falt.example.com%2F1080p%2Findex.m3u8%3Ftoken%3Dabc&referer=https%3A%2F%2Fembed.example.com%2F"
        ));
        assert!(rewritten.contains("#EXT-X-VERSION:3"));
    }

    #[test]
    fn rewrites_media_segments_keys_and_map() {
        let base = Url::parse("https://cdn.example.com/ep1/720p/index.m3u8").unwrap();
        let media = "\
#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-MAP:URI=\"init.mp4\"
#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"
#EXTINF:6.0,
seg-001.ts
#EXTINF:6.0,
../shared/seg-002.ts
#EXT-X-ENDLIST
";
        let rewritten = rewrite_m3u8(media, &base, "https://proxy.myhost.com/", None);

        assert!(rewritten.contains(
            "#EXT-X-MAP:URI=\"https://proxy.myhost.com/segment?url=https%3A%2F%2Fcdn.example.com%2Fep1%2F720p%2Finit.mp4\""
        ));
        assert!(rewritten.contains(
            "#EXT-X-KEY:METHOD=AES-128,URI=\"https://proxy.myhost.com/segment?url=https%3A%2F%2Fcdn.example.com%2Fep1%2F720p%2Fkey.bin\""
        ));
        assert!(rewritten.contains(
            "https://proxy.myhost.com/segment?url=https%3A%2F%2Fcdn.example.com%2Fep1%2F720p%2Fseg-001.ts"
        ));
        assert!(rewritten.contains(
            "https://proxy.myhost.com/segment?url=https%3A%2F%2Fcdn.example.com%2Fep1%2Fshared%2Fseg-002.ts"
        ));
        assert!(rewritten.ends_with("#EXT-X-ENDLIST\n"));
        assert!(!rewritten.contains("referer="));
    }

    #[test]
    fn routes_extensionless_m3u8_paths_through_hls_endpoint() {
        let base = Url::parse("https://player.zilla-networks.com/master").unwrap();
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\n/m3u8/abc123def\n";
        let rewritten = rewrite_m3u8(master, &base, "http://127.0.0.1:3002", None);
        assert!(rewritten.contains(
            "http://127.0.0.1:3002/hls?url=https%3A%2F%2Fplayer.zilla-networks.com%2Fm3u8%2Fabc123def"
        ));
    }
}
