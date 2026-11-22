const BOT_UA_PATTERN =
  /bot|crawl|spider|slurp|google-inspectiontool|googlebot|adsbot-google|mediapartners-google|apis-google|storebot-google|bingbot|yandex|baiduspider|duckduckbot|facebookexternalhit|twitterbot|linkedinbot|whatsapp|telegrambot|discordbot|applebot|semrush|ahrefs|mj12bot|lighthouse|chrome-lighthouse|pagespeed|ptst|headlesschrome/i;

export function isAutomatedCrawler(): boolean {
  if (typeof navigator === 'undefined') return true;
  try {
    if (navigator.webdriver === true) return true;
    const ua = navigator.userAgent || '';
    return BOT_UA_PATTERN.test(ua);
  } catch {
    return false;
  }
}
