const NOTIF_DATE_FMT = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Africa/Abidjan',
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** Date lisible pour les notifications : `jj/mm/aa hh:mm:ss` (heure locale CI/GMT). */
export function formatNotifDate(date: Date): string {
  return NOTIF_DATE_FMT.format(date).replace(',', '');
}
