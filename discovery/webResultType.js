function classifyWebResult(url, title = '') {
  const text = String(title).toLowerCase();
  if (/rynekinstalacyjny\.pl$/.test(url.hostname) || /\/zlecenia(?:\/|$)|\/ogloszenia(?:\/|$)/i.test(url.pathname) || /szukam wykonawcy|zlec[eę]|zlecenia, oferty/.test(text)) return 'job_listing';
  if (/(^|\.)(pkt\.pl|panoramafirm\.pl|oferteo\.pl|fixly\.pl|naprawa\.pl)$/.test(url.hostname) || /\d+\s+(firm|wykonawc)|najlepsz|ranking|katalog firm/.test(text)) return 'directory';
  if (/poradnik|jak (naprawi|wybra|zrobi)|krok po kroku/.test(text) || /\/(blog|poradniki|artykuly)\//i.test(url.pathname)) return 'article';
  return 'web_result';
}
module.exports = { classifyWebResult };
