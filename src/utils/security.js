const dns = require("node:dns");
const net = require("node:net");
const { URL } = require("node:url");
const { ApiError } = require("./api-error");

const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata.google.internal", "metadata"]);

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split(".").map((segment) => Number(segment));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }

  const [a, b] = parts;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224 && a <= 239) return true; // 224.0.0.0/4 (multicast)
  if (a >= 240) return true; // 240.0.0.0/4 (reserved / broadcast)

  return false;
}

function isPrivateOrReservedIpv6(ip) {
  const normalized = ip.toLowerCase().split("%")[0];

  if (normalized === "::" || normalized === "::1") {
    return true;
  }

  // IPv4-mapped IPv6 address (e.g. ::ffff:127.0.0.1)
  if (normalized.startsWith("::ffff:")) {
    const tail = normalized.slice(7);
    if (net.isIP(tail) === 4) {
      return isPrivateOrReservedIpv4(tail);
    }
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateOrReservedIpv4(v4);
    }
  }

  // Unique local addresses fc00::/7 (fc00..fdff)
  if (/^f[cd][0-9a-f]{2}:/.test(normalized) || normalized === "fc00::" || normalized === "fd00::") {
    return true;
  }

  // Link-local addresses fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) {
    return true;
  }

  // Multicast ff00::/8
  if (normalized.startsWith("ff")) {
    return true;
  }

  return false;
}

function isPrivateOrReservedIp(ip) {
  if (!ip || typeof ip !== "string") {
    return true;
  }

  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version === 6) {
    return isPrivateOrReservedIpv6(ip);
  }

  return false;
}

function stripIpv6Brackets(hostname) {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function assertSafePublicUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new ApiError(400, "Se requiere una URL valida");
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (_err) {
    throw new ApiError(400, "Formato de URL invalido");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ApiError(400, "Solo se permiten URLs con protocolo http o https");
  }

  const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase());
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new ApiError(400, "Host no permitido por politicas de seguridad");
  }

  if (net.isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    throw new ApiError(400, "Direccion IP privada o reservada no permitida");
  }

  return parsed;
}

async function assertSafePublicUrlAsync(rawUrl) {
  const parsed = assertSafePublicUrl(rawUrl);
  const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase());

  if (net.isIP(hostname) === 0) {
    let records;
    try {
      records = await dns.promises.lookup(hostname, { all: true });
    } catch (err) {
      throw new ApiError(502, `No se pudo resolver el host remoto: ${hostname}`, err.message);
    }

    if (!records || records.length === 0) {
      throw new ApiError(502, `No se encontraron direcciones IP para ${hostname}`);
    }

    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new ApiError(400, "El host remoto resuelve a una direccion IP privada o reservada");
      }
    }
  }

  return parsed;
}

module.exports = {
  isPrivateOrReservedIp,
  assertSafePublicUrl,
  assertSafePublicUrlAsync,
};
