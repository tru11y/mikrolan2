/** Formats propres à l'écran Rapport (unités FCFA courtes, octets, jour/mois). */

import { formatNumber } from '@/src/lib/format';

export function fmtXof(n: number, lang: string | undefined): string {
  return formatNumber(n, lang) + ' FCFA';
}

export function fmtBytes(bytesStr: string): string {
  const bytes = Number(bytesStr);
  if (!bytes || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val < 10 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
}

export function fmtDay(dateStr: string): string {
  const d = new Date(dateStr);
  return `${d.getDate()}/${d.getMonth() + 1}`;
}
