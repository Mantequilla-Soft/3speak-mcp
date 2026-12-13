import { BlockList, isIP } from "node:net";

// Lists of IP addresses and CIDR ranges ("10.0.0.0/8", "2400:cb00::/32",
// "127.0.0.1"), for trusted proxies and address checks.

const stripZone = (ip: string) => ip.replace(/%.*$/, "");

/** Builds a list from addresses and CIDR ranges. Throws on an entry that is neither. */
export function ipList(entries: readonly string[]): BlockList {
  const list = new BlockList();
  for (const raw of entries) {
    const entry = raw.trim();
    if (!entry) continue;
    const [addr, bits, extra] = entry.split("/");
    const v = isIP(addr);
    const max = v === 4 ? 32 : 128;
    if (!v || extra !== undefined || (bits !== undefined && (!/^\d{1,3}$/.test(bits) || Number(bits) > max))) {
      throw new Error(`not an IP address or CIDR range: ${entry}`);
    }
    const type = v === 4 ? "ipv4" : "ipv6";
    if (bits === undefined) list.addAddress(addr, type);
    else list.addSubnet(addr, Number(bits), type);
  }
  return list;
}

/** Whether `ip` is in `list`. IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) count as their IPv4 address. */
export function inIpList(list: BlockList, ip: string): boolean {
  let a = stripZone(ip.trim());
  if (/^::ffff:/i.test(a) && isIP(a.slice(7)) === 4) a = a.slice(7);
  const v = isIP(a);
  return v !== 0 && list.check(a, v === 4 ? "ipv4" : "ipv6");
}
