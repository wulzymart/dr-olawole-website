import "server-only";
import { isIP } from "node:net";
import { ApiHttpError } from "@/lib/api/http";

const IMPORT_PROTOCOLS = new Set(["http:", "https:"]);

function invalidUrl(): ApiHttpError {
  return new ApiHttpError(400, "invalid_request", "Enter a public http(s) URL.");
}

function isPublicIpv4(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127) return false; // unspecified, private, loopback
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a >= 224) return false; // multicast and reserved
  return true;
}

/** Expands a validated IPv6 address into its 16 bytes (zone id ignored). */
function ipv6Bytes(address: string): number[] | null {
  const halves = address.split("%")[0].split("::");
  if (halves.length > 2) return null;

  const words = (part: string): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    for (const group of part.split(":")) {
      if (group.includes(".")) {
        const octets = group.split(".").map(Number);
        if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
        out.push(parseInt(group, 16));
      }
    }
    return out;
  };

  const left = words(halves[0]);
  const right = halves.length === 2 ? words(halves[1]) : [];
  if (!left || !right) return null;
  const fill = 8 - left.length - right.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  return [...left, ...Array<number>(fill).fill(0), ...right]
    .flatMap((word) => [word >> 8, word & 0xff]);
}

function isPublicIpv6(address: string): boolean {
  const bytes = ipv6Bytes(address);
  if (!bytes) return false;
  const zero = (from: number, to: number) => bytes.slice(from, to).every((byte) => byte === 0);

  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96) literals are refused
  // outright: they are only ever a way to smuggle an IPv4 target past a check.
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return false;
  if (zero(0, 12)) return false; // unspecified, loopback and compatible forms
  if ((bytes[0] & 0xfe) === 0xfc) return false; // unique-local fc00::/7
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return false; // link-local fe80::/10
  if (bytes[0] === 0xff) return false; // multicast
  return true;
}

/** True when an IP literal is a globally routable address and not an internal target. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

/**
 * Accepts only http(s) URLs without credentials whose host is neither a local
 * name nor a private IP literal. Hostnames still need resolving in the route.
 */
export function assertImportUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidUrl();
  }
  if (!IMPORT_PROTOCOLS.has(url.protocol) || url.username || url.password) throw invalidUrl();

  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local")) throw invalidUrl();
  if (isIP(host) && !isPublicAddress(host)) throw invalidUrl();
  return url;
}
