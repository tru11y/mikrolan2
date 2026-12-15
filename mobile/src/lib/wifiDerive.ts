// iOS n'expose ni DHCP ni passerelle : on la déduit de l'IP et du masque Wi-Fi. Pur, pour `node --test`.

const DEFAULT_NETMASK = '255.255.255.0';

function toInt(ip: string | null | undefined): number | null {
  const parts = (ip ?? '').split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const octet = Number(p);
    if (octet > 255) return null;
    n = n * 256 + octet;
  }
  return n;
}

function toIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export interface DerivedWifiInfo {
  ipAddress: string;
  gateway: string;
  netmask: string;
}

/**
 * Passerelle supposée = première adresse du sous-réseau (convention quasi universelle, dont
 * MikroTik). Ce n'est qu'un indice : seule l'identité RouterOS lue sur l'hôte fait foi.
 */
export function deriveWifiInfo(
  ipAddress: string | null | undefined,
  subnet: string | null | undefined,
): DerivedWifiInfo | null {
  const ip = toInt(ipAddress);
  if (ip === null || ip === 0) return null;
  const maskInt = toInt(subnet);
  const mask = maskInt === null || maskInt === 0 ? toInt(DEFAULT_NETMASK)! : maskInt;
  const network = (ip & mask) >>> 0;
  return { ipAddress: toIp(ip), gateway: toIp(network + 1), netmask: toIp(mask) };
}
