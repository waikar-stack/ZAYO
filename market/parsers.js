/**
 * ZAYO free market-data parsers. Each reads an official page's HTML directly (no AI, no paid API).
 * If a figure isn't found exactly where expected, it is skipped — never guessed.
 */
{
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
const num = (s) => { const v = Number(String(s).replace(/,/g, '')); return isFinite(v) ? v : null; };

/** "08 Dec 2026" | "Oct 2026" | "18 December 2026" | "16-DEC-26" | "December 10" + year → YYYY-MM-DD */
function toISO(s, year) {
  s = String(s || '').trim();
  let m = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s-]+(\d{2,4})$/.exec(s);
  if (m) { const mo = MONTHS[m[2].slice(0, 3).toLowerCase()]; let y = +m[3]; if (y < 100) y += 2000; return mo ? `${y}-${pad(mo)}-${pad(m[1])}` : null; }
  m = /^([A-Za-z]{3,9})\s+(\d{4})$/.exec(s);
  if (m) { const mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; return mo ? `${m[2]}-${pad(mo)}-01` : null; }
  m = /^([A-Za-z]{3,9})\s+(\d{1,2})$/.exec(s);
  if (m && year) { const mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; return mo ? `${year}-${pad(mo)}-${pad(m[2])}` : null; }
  return null;
}

/** CBK home page: Key Rates table and the daily exchange-rate widget. */
function parseCBK(html) {
  const out = {};
  const KEYS = { 'CBR': 'cbr', 'KESONIA': 'kesonia', '91-Day T-Bill': 'tbill91', 'Inflation Rate': 'inflation', 'Lending Rate': 'lending', 'Deposit Rate': 'deposit', 'Savings Rate': 'savings' };
  const re = /<td class="krm-name">([^<]+)<\/td>\s*<td class="krm-value">\s*([\d.,]+)\s*%\s*<\/td>\s*<td class="krm-date">([^<]+)<\/td>/g;
  let m;
  while ((m = re.exec(html))) {
    const key = KEYS[m[1].trim()]; const value = num(m[2]); const date = toISO(m[3]);
    if (key && value != null && date && !out[key]) out[key] = { value, date, quote: `${m[1].trim()} ${m[2].trim()} % ${m[3].trim()}`, dateLabel: m[3].trim() };
  }
  const fxAt = html.indexOf('forex-widget');
  if (fxAt >= 0) {
    const seg = html.slice(fxAt, fxAt + 30000);
    const dm = /View More Exchange Rates[\s\S]{0,3000}?(\d{1,2} [A-Z][a-z]+ 20\d\d)/.exec(seg);
    const date = dm ? toISO(dm[1]) : null;
    const FX = { 'US DOLLAR': 'usdkes', 'STERLING POUND': 'gbpkes', 'EURO': 'eurkes' };
    for (const [label, key] of Object.entries(FX)) {
      const r = new RegExp('>\\s*' + label + '\\s*</span>[\\s\\S]{0,400}?forex-widget-rate">\\s*([\\d.,]+)\\s*<').exec(seg);
      const value = r ? num(r[1]) : null;
      if (value != null && date) out[key] = { value, date, quote: `${label} ${r[1]}`, dateLabel: dm[1] };
    }
  }
  return out;
}

/** NSE home page: Market Statistics Summary (NASI, NSE 20, NSE 25). */
function parseNSE(html) {
  const out = {};
  const dm = /Statistics As of\s*(\d{1,2}-[A-Za-z]{3}-\d{2,4})/.exec(html);
  const date = dm ? toISO(dm[1]) : null;
  if (!date) return out;
  const IDX = { 'NSE ALL SHARE INDEX': 'nasi', 'NSE 20 SHARE INDEX': 'nse20', 'NSE 25 SHARE INDEX': 'nse25' };
  for (const [label, key] of Object.entries(IDX)) {
    const r = new RegExp('<h3>\\s*' + label + '\\s*</h3>[\\s\\S]{0,300}?<p>\\s*([\\d,.]+)').exec(html);
    const value = r ? num(r[1]) : null;
    if (value != null) out[key] = { value, date, quote: `${label} ${r[1]}`, dateLabel: dm[1] };
  }
  return out;
}

/** EPRA home page: fuel price ticker (Nairobi). EPRA shows no date there, so the date is the day it was checked. */
function parseEPRA(html, checkedOn) {
  const out = {};
  const FUEL = { 'Nairobi PMS': 'petrol', 'Nairobi AGO': 'diesel', 'Nairobi IK': 'kerosene' };
  for (const [label, key] of Object.entries(FUEL)) {
    const r = new RegExp(label + '\\s+([\\d.,]+)').exec(html);
    const value = r ? num(r[1]) : null;
    if (value != null && value > 20 && value < 1000) out[key] = { value, date: checkedOn, quote: `${label} ${r[1]}`, dateLabel: 'shown on ' + checkedOn, dateIsCheckDate: true };
  }
  return out;
}

/** Federal Reserve: latest FOMC target-range change (upper bound). */
function parseFed(html) {
  const m = /<h4>\s*(20\d\d)\s*<\/h4>[\s\S]{0,3000}?<tbody>\s*<tr>\s*<td[^>]*>\s*([A-Za-z]+ \d{1,2})\*?\s*<\/td>(?:\s*<td[^>]*>[^<]*<\/td>){2}\s*<td[^>]*>\s*([\d.]+)\s*-\s*([\d.]+)\s*<\/td>/.exec(html);
  if (!m) return {};
  const date = toISO(m[2], m[1]); const value = num(m[4]);
  return date && value != null ? { fedrate: { value, date, quote: `${m[2]} ${m[1]}: ${m[3]}-${m[4]}`, dateLabel: `${m[2]}, ${m[1]}` } } : {};
}

/** CBK home page "Recent News and Events" → news items (official, so verified). */
function parseCBKNews(html) {
  const items = [];
  const clean = (s) => String(s).replace(/<[^>]+>/g, ' ').replace(/&#8217;|&rsquo;|&#039;/g, "'").replace(/&#8211;|&ndash;/g, '–').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const re = /tabbed-posts-category">\s*([^<]+?)\s*<\/span>\s*<span class="tabbed-posts-date">\s*([^<]+?)\s*<\/span>[\s\S]{0,400}?tabbed-posts-post-title[^>]*>\s*<a href="(https:\/\/(?:www\.)?centralbank\.go\.ke\/[^"]+)"[^>]*>([\s\S]{0,300}?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const title = clean(m[4]); const d = new Date(clean(m[2]) + ' 12:00 GMT+0300');
    if (title.length < 5 || isNaN(d)) continue;
    items.push({ title, url: m[3], publishedAt: d.toISOString(), section: clean(m[1]) });
  }
  return items.filter((x, i, a) => a.findIndex(y => y.url === x.url) === i);
}

const ZayoParsers = { toISO, parseCBK, parseNSE, parseEPRA, parseFed, parseCBKNews };
if (typeof module !== 'undefined' && module.exports) module.exports = ZayoParsers;
else if (typeof window !== 'undefined') window.ZayoParsers = ZayoParsers;

}
