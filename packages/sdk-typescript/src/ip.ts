/**
 * Client IP privacy: `captureIp` / `anonymizeIp`. Port of the Python SDK's
 * `apply_ip_policy` / `anonymize_ip` and the Java SDK's `IpPrivacy` (same
 * results for the same input), applied before a record is queued.
 *
 * Besides the record's own IP, the address also arrives in the forwarding
 * headers proxies and CDNs add, so `serializeHeaders` applies the same policy
 * to those (see `isIpHeader`).
 */

export const ENV_CAPTURE_IP = "APILENS_CAPTURE_IP";
export const ENV_ANONYMIZE_IP = "APILENS_ANONYMIZE_IP";

const TRUTHY = new Set(["1", "true", "yes", "on", "enabled"]);
const FALSEY = new Set(["0", "false", "no", "off", "disabled"]);

/** What may be sent of a client IP. */
export type IpPolicy = {
  /** False: no IP is sent at all (wins over `anonymizeIp`). */
  readonly captureIp: boolean;
  /** True: IPv4 is cut to its /24 and IPv6 to its /48. */
  readonly anonymizeIp: boolean;
};

export type IpOptions = { captureIp?: boolean; anonymizeIp?: boolean };

function envValue(name: string): string {
  // Guarded so the SDK still loads in runtimes without `process` (edge workers).
  const raw = typeof process !== "undefined" && process.env ? process.env[name] : undefined;
  return String(raw ?? "").trim().toLowerCase();
}

/**
 * The strictest of every `options` and the environment:
 * `APILENS_CAPTURE_IP=false` and `APILENS_ANONYMIZE_IP=true` win over code,
 * never the other way round.
 */
export function resolveIpPolicy(...options: IpOptions[]): IpPolicy {
  return {
    captureIp:
      options.every((o) => o.captureIp !== false) && !FALSEY.has(envValue(ENV_CAPTURE_IP)),
    anonymizeIp:
      options.some((o) => o.anonymizeIp === true) || TRUTHY.has(envValue(ENV_ANONYMIZE_IP)),
  };
}

/** The client IP to send under `policy` (`""` for none). */
export function applyIpPolicy(ip: string, policy: IpPolicy): string {
  if (!policy.captureIp) {
    return "";
  }
  return policy.anonymizeIp ? anonymizeIp(ip) : ip;
}

/** A strict dotted quad (no leading zeros), as its four octets. */
function parseIpv4(value: string): number[] | undefined {
  const parts = value.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p))) {
    return undefined;
  }
  const octets = parts.map(Number);
  return octets.every((n) => n <= 255) ? octets : undefined;
}

/** The eight 16-bit groups of an IPv6 address, or undefined when it is not one. */
function parseIpv6(value: string): number[] | undefined {
  let text = value;
  const tailAt = text.lastIndexOf(":") + 1;
  if (tailAt > 0 && text.includes(".", tailAt)) {
    const v4 = parseIpv4(text.slice(tailAt));
    if (!v4) {
      return undefined;
    }
    const hex = (hi: number, lo: number): string => ((hi << 8) | lo).toString(16);
    text = `${text.slice(0, tailAt)}${hex(v4[0], v4[1])}:${hex(v4[2], v4[3])}`;
  }
  const halves = text.split("::").map((half) => (half === "" ? [] : half.split(":")));
  const written = halves.flat();
  if (halves.length > 2 || !written.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) {
    return undefined;
  }
  if (halves.length === 1 ? written.length !== 8 : written.length > 7) {
    return undefined;
  }
  const zeros = new Array<string>(8 - written.length).fill("0");
  return [...halves[0], ...zeros, ...(halves[1] ?? [])].map((g) => Number.parseInt(g, 16));
}

/**
 * Truncate a client IP: IPv4 keeps its /24, IPv6 its /48, and IPv4-mapped
 * IPv6 (`::ffff:1.2.3.4`) is treated as IPv4. Accepts the shapes proxies send:
 * the first entry of a list, a port, brackets, a zone id. Anything else
 * returns `""`: it cannot be anonymised safely, so it is dropped.
 */
export function anonymizeIp(raw: string): string {
  let value = String(raw || "").split(",", 1)[0].trim();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end === -1) {
      return "";
    }
    value = value.slice(1, end);
  } else if (value.split(":").length === 2) {
    // IPv4 with a port; a bare IPv6 address always has two or more colons.
    value = value.slice(0, value.indexOf(":"));
  }
  value = value.split("%", 1)[0];

  const v4 = parseIpv4(value);
  if (v4) {
    return `${v4[0]}.${v4[1]}.${v4[2]}.0`;
  }
  const v6 = parseIpv6(value);
  if (!v6) {
    return "";
  }
  if (v6.slice(0, 5).every((g) => g === 0) && v6[5] === 0xffff) {
    return `${v6[6] >> 8}.${v6[6] & 0xff}.${v6[7] >> 8}.0`;
  }
  // The five zeroed groups are the longest zero run, so they are the `::`.
  const kept = v6.slice(0, 3);
  while (kept.length > 0 && kept[kept.length - 1] === 0) {
    kept.pop();
  }
  return `${kept.map((g) => g.toString(16)).join(":")}::`;
}

// `forwarded`, `x-forwarded-for`, `x-vercel-proxied-for`; any `...-ip`
// (`x-real-ip`, `cf-connecting-ip`, `x-azure-clientip`, `cf-pseudo-ipv4`);
// any `...-addr` / `...-address` (`x-remote-addr`, `cloudfront-viewer-address`).
// The same rule as the Python and Java SDKs, held together by the shared table
// `tests/data/ip_headers.json`.
const IP_HEADER =
  /^(?:x-)?forwarded$|(?:forwarded|proxied)-for|(?:^|-|client|socket)ip(?:v?[46])?$|-ip-addr(?:ess)?$|(?:^|-)(?:client|external|peer|remote|source|viewer)-?addr(?:ess)?$/;

/** Whether the header `name` (lower-cased) carries a client or proxy address. */
export function isIpHeader(name: string): boolean {
  return IP_HEADER.test(name.replace(/_/g, "-"));
}
