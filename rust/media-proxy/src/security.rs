use axum::http::StatusCode;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use tokio::net::lookup_host;
use url::Url;

const BLOCKED_HOSTS: &[&str] = &["localhost", "metadata.google.internal", "metadata"];

#[derive(Debug, Clone)]
pub struct SecurityError {
    pub status: StatusCode,
    pub message: String,
}

impl SecurityError {
    fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: msg.into(),
        }
    }

    fn bad_gateway(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            message: msg.into(),
        }
    }
}

pub fn is_private_or_reserved_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 0 // 0.0.0.0/8
        || a == 10 // 10.0.0.0/8
        || (a == 100 && (64..=127).contains(&b)) // 100.64.0.0/10 (CGNAT)
        || a == 127 // 127.0.0.0/8 (loopback)
        || (a == 169 && b == 254) // 169.254.0.0/16 (link-local / cloud metadata)
        || (a == 172 && (16..=31).contains(&b)) // 172.16.0.0/12
        || (a == 192 && b == 168) // 192.168.0.0/16
        || (224..=239).contains(&a) // 224.0.0.0/4 (multicast)
        || a >= 240 // 240.0.0.0/4 (reserved / broadcast)
}

pub fn is_private_or_reserved_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() {
        return true;
    }

    if let Some(mapped_v4) = ip.to_ipv4_mapped() {
        return is_private_or_reserved_ipv4(mapped_v4);
    }

    let first = ip.segments()[0];
    // fc00::/7 (unique local)
    if (first & 0xfe00) == 0xfc00 {
        return true;
    }
    // fe80::/10 (link-local)
    if (first & 0xffc0) == 0xfe80 {
        return true;
    }

    false
}

pub fn is_private_or_reserved_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_private_or_reserved_ipv4(v4),
        IpAddr::V6(v6) => is_private_or_reserved_ipv6(v6),
    }
}

pub fn validate_public_url(raw: &str) -> Result<Url, SecurityError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(SecurityError::bad_request("Se requiere una URL valida"));
    }

    let parsed = Url::parse(trimmed)
        .map_err(|_| SecurityError::bad_request("Formato de URL invalido"))?;

    match parsed.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(SecurityError::bad_request(
                "Solo se permiten URLs con protocolo http o https",
            ));
        }
    }

    let host_raw = parsed
        .host_str()
        .ok_or_else(|| SecurityError::bad_request("La URL no contiene un host valido"))?;
    let host = host_raw
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();

    if host.is_empty()
        || BLOCKED_HOSTS.contains(&host.as_str())
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err(SecurityError::bad_request(
            "Host no permitido por politicas de seguridad",
        ));
    }

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_or_reserved_ip(ip) {
            return Err(SecurityError::bad_request(
                "Direccion IP privada o reservada no permitida",
            ));
        }
    }

    Ok(parsed)
}

pub async fn validate_public_url_dns(raw: &str) -> Result<Url, SecurityError> {
    let parsed = validate_public_url(raw)?;
    let host_raw = parsed.host_str().unwrap_or_default();
    let host = host_raw.trim_start_matches('[').trim_end_matches(']');

    if host.parse::<IpAddr>().is_ok() {
        return Ok(parsed);
    }

    let port = parsed
        .port_or_known_default()
        .unwrap_or_else(|| if parsed.scheme() == "https" { 443 } else { 80 });

    let addrs = lookup_host((host, port))
        .await
        .map_err(|e| SecurityError::bad_gateway(format!("No se pudo resolver {host}: {e}")))?;

    let mut found_any = false;
    for socket in addrs {
        found_any = true;
        if is_private_or_reserved_ip(socket.ip()) {
            return Err(SecurityError::bad_request(
                "El host remoto resuelve a una direccion IP privada o reservada",
            ));
        }
    }

    if !found_any {
        return Err(SecurityError::bad_gateway(format!(
            "No se encontraron direcciones IP para {host}"
        )));
    }

    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_public_urls() {
        assert!(validate_public_url("https://cdn.animeav1.com/covers/1.jpg").is_ok());
        assert!(validate_public_url("http://example.com/master.m3u8").is_ok());
        assert!(validate_public_url("http://8.8.8.8/test.png").is_ok());
    }

    #[test]
    fn blocks_ssrf_targets() {
        let blocked = [
            "",
            "not-a-url",
            "file:///etc/passwd",
            "ftp://example.com/video.mp4",
            "http://localhost:3000/health",
            "http://api.localhost/secret",
            "http://printer.local/status",
            "http://service.internal/env",
            "http://metadata.google.internal/computeMetadata/v1/",
            "http://127.0.0.1:3000/health",
            "http://10.0.0.1/admin",
            "http://100.64.0.1/internal",
            "http://169.254.169.254/latest/meta-data/",
            "http://172.16.0.1/internal",
            "http://192.168.1.1/router",
            "http://0.0.0.0/",
            "http://224.0.0.1/",
            "http://240.0.0.1/",
            "http://[::1]:3000/health",
            "http://[::]/",
            "http://[fc00::1]/",
            "http://[fd12:3456::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:127.0.0.1]/",
        ];

        for target in blocked {
            let err = validate_public_url(target).expect_err(&format!("should block {target}"));
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "target: {target}");
        }
    }

    #[test]
    fn classifies_ips_accurately() {
        assert!(is_private_or_reserved_ip("127.0.0.1".parse().unwrap()));
        assert!(is_private_or_reserved_ip("192.168.0.5".parse().unwrap()));
        assert!(is_private_or_reserved_ip("172.20.1.1".parse().unwrap()));
        assert!(is_private_or_reserved_ip("169.254.169.254".parse().unwrap()));
        assert!(is_private_or_reserved_ip("::1".parse().unwrap()));
        assert!(is_private_or_reserved_ip("::ffff:10.0.0.1".parse().unwrap()));
        assert!(is_private_or_reserved_ip("ff02::1".parse().unwrap()));
        assert!(!is_private_or_reserved_ip("1.1.1.1".parse().unwrap()));
        assert!(!is_private_or_reserved_ip("8.8.8.8".parse().unwrap()));
        assert!(!is_private_or_reserved_ip("2606:4700:4700::1111".parse().unwrap()));
    }
}
