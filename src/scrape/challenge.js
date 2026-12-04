// Recognises bot-protection interstitials so the scraper can escalate to a real
// browser (and a configured proxy) and, if still blocked, say so explicitly.

const VENDORS = [
  {
    name: 'cloudflare',
    markers: [
      /<title>\s*Just a moment\.\.\.\s*<\/title>/i,
      /challenges\.cloudflare\.com\/(cdn-cgi|turnstile)/i,
      /cf-chl-|cf_chl_opt|__cf_chl_/i,
      /Attention Required! \| Cloudflare/i,
    ],
  },
  { name: 'datadome', markers: [/geo\.captcha-delivery\.com|ct\.captcha-delivery\.com/i] },
  { name: 'perimeterx', markers: [/px-captcha|_pxCaptcha/i] },
  { name: 'akamai', markers: [/<title>\s*Access Denied\s*<\/title>[\s\S]{0,3000}Reference #[\d.a-f]+/i] },
  { name: 'imperva', markers: [/_Incapsula_Resource|Incapsula incident ID/i] },
  { name: 'aws-waf', markers: [/awswaf-captcha|aws-waf-token/i] },
  { name: 'vercel', markers: [/<title>\s*Vercel Security Checkpoint\s*<\/title>/i] },
];

const GENERIC = [
  /g-recaptcha|hcaptcha\.com\/1\/api\.js|challenges\.cloudflare\.com\/turnstile/i,
  /verify (that )?you are (a )?human|are you a robot|unusual traffic from your computer/i,
];

/**
 * @param {number} statusCode
 * @param {string} html
 * @returns {string|null} vendor name ("captcha" for a generic challenge) or null
 */
export function detectChallenge(statusCode, html = '') {
  // Interstitials are small; a long real page that merely mentions a vendor is not a block.
  if (html.length > 150_000 && statusCode < 400) return null;
  const sample = html.slice(0, 200_000);
  for (const vendor of VENDORS) {
    if (vendor.markers.some((re) => re.test(sample))) return vendor.name;
  }
  if ([401, 403, 429, 503].includes(statusCode) && GENERIC.some((re) => re.test(sample))) return 'captcha';
  return null;
}
