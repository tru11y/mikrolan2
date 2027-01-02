const cache = new Map<string, Intl.DateTimeFormat>();

/**
 * Formateur partagé par (locale, options). En créer un par ligne de rapport
 * alloue de la mémoire native ICU que le tas V8 ne voit pas : plus d'un Go sur
 * deux mois de ventes, jamais rendu au système.
 */
export function zonedFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = cache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    cache.set(key, formatter);
  }
  return formatter;
}
