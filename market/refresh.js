/**
 * ZAYO market data collector — 100% free. Runs on GitHub Actions (free for public repos) and writes to
 * Firestore on the free Spark plan. No AI, no paid API, no Blaze plan.
 *
 *   node market/refresh.js        → news + all figures
 *
 * Secret (GitHub → Settings → Secrets and variables → Actions):
 *   FIREBASE_SERVICE_ACCOUNT — service account JSON key with the "Cloud Datastore User" role
 *
 * Never fabricates: every figure is read directly from an official page (CBK, NSE, EPRA, US Federal Reserve)
 * and stored with that page's link, the date the page gives, and the exact text it was read from.
 * If a page changes layout and a figure can't be found, it is skipped and the run log says so.
 * Logs show counts and source status only (the repo is public).
 */
const admin = require('firebase-admin');
const crypto = require('crypto');
const https = require('https');
const { XMLParser } = require('fast-xml-parser');
const SOURCES = require('./sources');
const P = require('./parsers');

const SA = process.env.FIREBASE_SERVICE_ACCOUNT;
const TZ = 'Africa/Nairobi';
const UA = 'Mozilla/5.0 (compatible; ZayoDataCollector/2.0; personal finance app; +https://github.com/waikar-stack/ZAYO)';
if (!SA) { console.error('::error::Secret FIREBASE_SERVICE_ACCOUNT is missing'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(SA)) });
const db = admin.firestore();

const RUN_SOURCES = {};
const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 20);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const nowISO = () => new Date().toISOString();
const normTitle = (t) => String(t || '').toLowerCase().replace(/\s+-\s+[^-]+$/, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const strip = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&#39;|&rsquo;/g, "'").replace(/&#8220;|&#8221;|&quot;/g, '"').replace(/&#8211;/g, '–').replace(/\s+/g, ' ').trim();
const domainOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
/** A short, sentence-bounded preview (publishers include it in their feeds for this purpose). */
const preview = (s) => { s = strip(s); if (s.length <= 220) return s; const cut = s.slice(0, 220); const end = cut.lastIndexOf('. '); return (end > 80 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '…'); };

/** Fetch with browser-style redirect handling: follows redirects manually and keeps cookies
 *  (some government sites sit behind firewalls that set a cookie and redirect back to the same page). */
async function fetchText(url, ms = 25000) {
  const jar = {};
  let cur = url;
  for (let hop = 0; hop < 8; hop++) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
    try {
      let r;
      try {
        const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
        r = await fetch(cur, { headers: Object.assign({ 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml,application/rss+xml,*/*', 'Accept-Language': 'en-KE,en;q=0.9' }, cookie ? { Cookie: cookie } : {}), signal: ctl.signal, redirect: 'manual' });
      } catch (e) {
        const c = e.cause || {};
        // Some servers send a slightly malformed HTTP header that Node's strict parser rejects; browsers accept it.
        if (/^HPE_/.test(c.code || '')) return await lenientGet(cur, ms);
        if (e.name === 'AbortError') throw new Error('timeout');
        throw new Error('fetch failed' + (c.code ? ' (' + c.code + ')' : '') + (c.message ? ': ' + c.message : ''));
      }
      const sc = (r.headers.getSetCookie ? r.headers.getSetCookie() : []);
      sc.forEach(c => { const m = /^([^=;]+)=([^;]*)/.exec(c); if (m) jar[m[1].trim()] = m[2]; });
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get('location');
        if (r.body) { try { await r.body.cancel(); } catch (e) {} }
        if (!loc && !sc.length) throw new Error('HTTP ' + r.status + ' (redirect with no location)');
        cur = loc ? new URL(loc, cur).toString() : cur; // no Location: retry same URL with the new cookie
        continue;
      }
      if (!r.ok) { if (r.body) { try { await r.body.cancel(); } catch (e) {} } throw new Error('HTTP ' + r.status); }
      return await r.text(); // still inside the timeout
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('timeout');
      throw e;
    } finally { clearTimeout(t); }
  }
  throw new Error('too many redirects');
}
/** Plain HTTPS GET with lenient header parsing (TLS certificate checks stay on). */
function lenientGet(url, ms, hops = 0) {
  return new Promise((resolve, reject) => {
    const hard = setTimeout(() => { try { req.destroy(new Error('timeout')); } catch (e) {} }, ms);
    const done = (fn) => (v) => { clearTimeout(hard); fn(v); };
    resolve = done(resolve); reject = done(reject);
    const req = https.get(url, { insecureHTTPParser: true, timeout: ms, headers: { 'User-Agent': UA, Accept: 'text/html,*/*' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) { res.resume(); return resolve(lenientGet(new URL(res.headers.location, url).toString(), ms, hops + 1)); }
      if (res.statusCode < 200 || res.statusCode >= 300) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let body = ''; res.setEncoding('utf8'); res.on('data', (d) => body += d); res.on('end', () => resolve(body));
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}
/** Give up on a source after `ms`, whatever it is doing. */
const within = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('gave up after ' + Math.round(ms / 1000) + 's')), ms).unref())]);
/** Try several addresses for the same page (e.g. with and without www). */
async function fetchAny(urls) {
  let last;
  for (const u of urls) { try { return { html: await fetchText(u), url: u }; } catch (e) { last = e; } }
  throw last;
}

// ---------- Figures ----------
const INDICATORS = {
  cbr: { name: 'CBK policy rate (CBR)', unit: '%' },
  kesonia: { name: 'KESONIA overnight rate', unit: '%' },
  tbill91: { name: '91-day T-bill yield', unit: '%' },
  inflation: { name: 'Inflation (year-on-year)', unit: '%' },
  lending: { name: 'Average bank lending rate', unit: '%' },
  deposit: { name: 'Average bank deposit rate', unit: '%' },
  savings: { name: 'Average savings rate', unit: '%' },
  usdkes: { name: 'USD/KES', unit: 'KES' },
  gbpkes: { name: 'GBP/KES', unit: 'KES' },
  eurkes: { name: 'EUR/KES', unit: 'KES' },
  nasi: { name: 'NSE All Share Index', unit: 'pts' },
  nse20: { name: 'NSE 20 Share Index', unit: 'pts' },
  nse25: { name: 'NSE 25 Share Index', unit: 'pts' },
  petrol: { name: 'Super petrol, Nairobi', unit: 'KES/L' },
  diesel: { name: 'Diesel, Nairobi', unit: 'KES/L' },
  kerosene: { name: 'Kerosene, Nairobi', unit: 'KES/L' },
  fedrate: { name: 'US Fed funds rate (upper)', unit: '%' }
};
const PAGES = [
  { id: 'cbk', url: 'https://www.centralbank.go.ke/', alt: ['https://centralbank.go.ke/', 'https://www.centralbank.go.ke/'], parse: (h) => P.parseCBK(h), expect: ['cbr', 'usdkes', 'inflation', 'tbill91'] },
  { id: 'nse', url: 'https://www.nse.co.ke/', alt: ['https://www.nse.co.ke/', 'https://nse.co.ke/'], parse: (h) => P.parseNSE(h), expect: ['nasi', 'nse20'] },
  { id: 'epra', url: 'https://www.epra.go.ke/', parse: (h) => P.parseEPRA(h, today()), expect: ['petrol', 'diesel'] },
  { id: 'fed', url: 'https://www.federalreserve.gov/monetarypolicy/openmarket.htm', parse: (h) => P.parseFed(h), expect: ['fedrate'] }
];

async function saveIndicator(key, f, page) {
  const meta = INDICATORS[key]; if (!meta) return;
  const ref = db.doc('marketIndicators/' + key);
  await db.runTransaction(async (tx) => {
    const d = await tx.get(ref); const hist = (d.exists && d.get('history')) || [];
    const point = { date: f.date, value: f.value, source: domainOf(page.url), sourceUrl: page.url, verified: true, quote: f.quote, dateLabel: f.dateLabel || f.date, fetchedAt: nowISO() };
    if (f.dateIsCheckDate) point.dateIsCheckDate = true;
    const last = hist[hist.length - 1];
    // Prices with no published date (EPRA): only add a point when the price actually changes
    if (f.dateIsCheckDate && last && last.value === point.value) { last.fetchedAt = point.fetchedAt; }
    else { const i = hist.findIndex(h => h.date === point.date); if (i >= 0) hist[i] = point; else hist.push(point); }
    hist.sort((a, b) => (a.date < b.date ? -1 : 1));
    tx.set(ref, { key, name: meta.name, unit: meta.unit, history: hist.slice(-180), updatedAt: nowISO() });
  });
}

async function refreshFigures() {
  const sources = {}; const got = {};
  for (const page of PAGES) {
    try {
      const t1 = Date.now(); const got1 = await within(fetchAny(page.alt || [page.url]), 45000); page.url = got1.url; console.log('  fetched', page.id, Math.round((Date.now() - t1) / 1000) + 's');
      const found = page.parse(got1.html);
      const keys = Object.keys(found);
      for (const k of keys) { await within(saveIndicator(k, found[k], page), 30000); got[k] = Object.assign({ sourceUrl: page.url }, found[k]); }
      console.log('  saved', page.id, keys.length, 'figures');
      const missing = page.expect.filter(k => !found[k]);
      sources['page:' + page.id] = missing.length ? { ok: false, items: keys.length, error: 'layout changed? missing ' + missing.join(', '), at: nowISO() } : { ok: true, items: keys.length, at: nowISO() };
    } catch (e) { console.log('  failed', page.id, String(e.message || e).slice(0, 120)); sources['page:' + page.id] = { ok: false, error: String(e.message || e).slice(0, 200), at: nowISO() }; }
  }
  Object.assign(RUN_SOURCES, sources);
  await db.doc('marketMeta/status').set({ lastIndicatorRefresh: nowISO(), lastRefresh: nowISO() }, { merge: true });
  return got;
}

// ---------- Opportunities (built only from the official figures above) ----------
async function refreshOpportunities(got) {
  const opps = [];
  if (got.tbill91) opps.push({ id: 'cbk-tbill91', provider: 'Central Bank of Kenya', type: 'Treasury bill', name: '91-day Treasury bill', returnPct: got.tbill91.value, returnKind: 'historical', minInvestment: null, durationMonths: 3, duration: '91 days', risk: 'Low', liquidity: 'Medium', fees: null, taxNote: null, requirements: 'Buy through a CBK DhowCSD account or your bank. Check the current offer on the CBK site.', closingDate: null, asOf: got.tbill91.date, sourceUrl: 'https://www.centralbank.go.ke/treasury-bills-on-offer/', quote: got.tbill91.quote });
  if (got.deposit) opps.push({ id: 'cbk-deposit-avg', provider: 'Commercial banks (CBK average)', type: 'Fixed deposit', name: 'Bank deposits — average rate across banks', returnPct: got.deposit.value, returnKind: 'historical', minInvestment: null, durationMonths: null, duration: 'Varies by bank', risk: 'Low', liquidity: 'Medium', fees: null, taxNote: null, requirements: 'An average, not an offer. Ask your bank for its own rate.', closingDate: null, asOf: got.deposit.date, sourceUrl: 'https://www.centralbank.go.ke/', quote: got.deposit.quote });
  for (const o of opps) await within(db.doc('marketOpportunities/' + o.id).set(Object.assign(o, { verified: true, source: domainOf(o.sourceUrl), fetchedAt: nowISO(), query: 'free' })), 20000);
  // Remove anything left over from the old AI collector
  const all = await db.collection('marketOpportunities').get(); const keep = new Set(opps.map(o => o.id));
  const b = db.batch(); let n = 0; all.docs.forEach(d => { if (!keep.has(d.id) && d.get('query') !== 'free') { b.delete(d.ref); n++; } }); if (n) await b.commit();
  await db.doc('marketMeta/status').set({ lastOpportunityRefresh: nowISO() }, { merge: true });
  return opps.length;
}

// ---------- News ----------
async function refreshNews() {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@' });
  const since = Date.now() - 7 * 864e5; const sources = {};
  const recent = await db.collection('marketNews').orderBy('publishedAt', 'desc').limit(400).get();
  const seen = new Set(recent.docs.map(d => d.get('titleKey')));
  const fresh = [];
  const add = (a) => { const key = normTitle(a.title); if (!key || seen.has(key)) return false; seen.add(key); fresh.push(Object.assign(a, { id: sha(key), titleKey: key, fetchedAt: nowISO() })); return true; };

  // Official CBK announcements (from its home page)
  try {
    const items = P.parseCBKNews((await within(fetchAny(['https://centralbank.go.ke/', 'https://www.centralbank.go.ke/']), 45000)).html);
    let n = 0;
    for (const it of items) if (new Date(it.publishedAt).getTime() >= Date.now() - 30 * 864e5 && add({ title: it.title, url: it.url, source: 'Central Bank of Kenya', publisherUrl: 'https://www.centralbank.go.ke/', viaAggregator: false, publishedAt: it.publishedAt, excerpt: '', categories: /MPC|CBR|monetary/i.test(it.title + it.section) ? ['Monetary policy'] : ['Banking'], verifiedSource: true, official: true })) n++;
    sources['news:cbk'] = { ok: true, items: n, at: nowISO() };
  } catch (e) { sources['news:cbk'] = { ok: false, error: String(e.message || e).slice(0, 200), at: nowISO() }; }

  for (const f of SOURCES.news) {
    try {
      const x = parser.parse(await within(fetchText(f.url), 45000));
      const items = [].concat((x.rss && x.rss.channel && x.rss.channel.item) || (x.feed && x.feed.entry) || []);
      let n = 0;
      for (const it of items) {
        const title = strip(it.title && (it.title['#text'] || it.title));
        const url = typeof it.link === 'string' ? it.link : (it.link && (it.link['@href'] || it.link['#text'])) || '';
        const pub = new Date(it.pubDate || it.published || it.updated || Date.now());
        if (!title || !url || isNaN(pub) || pub.getTime() < since) continue;
        const srcName = f.aggregator ? strip((it.source && (it.source['#text'] || it.source)) || '') : f.name;
        const srcUrl = f.aggregator ? (it.source && it.source['@url']) || '' : f.url;
        const cleanTitle = f.aggregator && srcName ? title.replace(new RegExp('\\s+-\\s+' + srcName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), '') : title;
        const verifiedSource = SOURCES.verifiedPublishers.some(v => srcName.includes(v) || domainOf(srcUrl).endsWith(v) || domainOf(url).endsWith(v));
        // Google News descriptions just repeat the headline, so only publisher feeds get a preview
        const excerpt = f.aggregator ? '' : preview(it.description || it.summary || '');
        if (add({ title: cleanTitle, url, source: srcName || domainOf(url), publisherUrl: srcUrl, viaAggregator: !!f.aggregator, publishedAt: pub.toISOString(), excerpt, categories: f.categories, verifiedSource })) n++;
      }
      sources['news:' + f.id] = { ok: true, items: n, at: nowISO() };
    } catch (e) { sources['news:' + f.id] = { ok: false, error: String(e.message || e).slice(0, 200), at: nowISO() }; }
  }
  fresh.sort((a, b) => (b.verifiedSource - a.verifiedSource) || (a.publishedAt < b.publishedAt ? 1 : -1));
  const toSave = fresh.slice(0, 80);
  for (let i = 0; i < toSave.length; i += 400) { const b = db.batch(); toSave.slice(i, i + 400).forEach(a => b.set(db.doc('marketNews/' + a.id), a, { merge: true })); await within(b.commit(), 30000); }
  // Keep 45 days of news
  const old = await db.collection('marketNews').where('publishedAt', '<', new Date(Date.now() - 45 * 864e5).toISOString()).limit(400).get();
  if (!old.empty) { const b = db.batch(); old.docs.forEach(d => b.delete(d.ref)); await b.commit(); }
  Object.assign(RUN_SOURCES, sources);
  await db.doc('marketMeta/status').set({ lastNewsRefresh: nowISO(), lastRefresh: nowISO() }, { merge: true });
  return toSave.length;
}

async function main() {
  const t0 = Date.now();
  setTimeout(() => { console.error('::error::Run took over 8 minutes; stopping'); process.exit(1); }, 8 * 60e3).unref();
  // Spark (free) plan allows 20,000 writes a day. If they're used up, writes stall — check first and stop cleanly.
  try { await within(db.doc('marketMeta/heartbeat').set({ at: nowISO() }), 20000); }
  catch (e) { console.log('::warning::Firestore is not accepting writes (the free daily write limit is probably used up; it resets at midnight US Pacific time, 11:00 in Nairobi). Will try again on the next run.'); process.exit(0); }
  const got = await refreshFigures(); console.log('figures:', Object.keys(got).length);
  console.log('opportunities:', await refreshOpportunities(got));
  console.log('news added:', await refreshNews());
  // The old AI commentary is not used any more
  await db.doc('marketMeta/commentary').delete().catch(() => {});
  // Replace (not merge) the per-source status so it only lists sources from this run
  await db.doc('marketMeta/status').update({ sources: RUN_SOURCES });
  const src = RUN_SOURCES;
  Object.entries(src).forEach(([k, v]) => console.log((v.ok ? '  ok  ' : '  FAIL') + ' ' + k + (v.items != null ? ' items=' + v.items : '') + (v.ok ? '' : ' — ' + v.error)));
  console.log('finished in', Math.round((Date.now() - t0) / 1000), 's');
}
main().then(() => process.exit(0)).catch(e => { console.error('::error::' + (e.message || e)); process.exit(1); });
