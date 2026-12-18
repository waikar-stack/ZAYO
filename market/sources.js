/**
 * ZAYO data service — where market news comes from (all free, no API keys).
 * Figures (rates, indices, fuel prices) are read straight from official pages: see parsers.js.
 * Every article is stored with its publisher, publication date and direct link.
 */
module.exports = {
  // Publisher RSS feeds (direct links to the original article). Most WordPress-based sites serve /feed/.
  news: [
    { id: 'capitalfm', name: 'Capital FM Business', url: 'https://www.capitalfm.co.ke/business/feed/', categories: ['Kenyan economy'] },
    { id: 'kenyanwallstreet', name: 'Kenyan Wall Street', url: 'https://kenyanwallstreet.com/feed/', categories: ['NSE', 'Investment markets'] },
    // Google News search feeds: broad discovery; links go through news.google.com, so items are flagged `viaAggregator`.
    { id: 'gn-economy', name: 'Google News', url: 'https://news.google.com/rss/search?q=Kenya+economy+when:3d&hl=en-KE&gl=KE&ceid=KE:en', categories: ['Kenyan economy'], aggregator: true },
    { id: 'gn-cbk', name: 'Google News', url: 'https://news.google.com/rss/search?q=%22Central+Bank+of+Kenya%22+when:3d&hl=en-KE&gl=KE&ceid=KE:en', categories: ['Monetary policy', 'Banking'], aggregator: true },
    { id: 'gn-nse', name: 'Google News', url: 'https://news.google.com/rss/search?q=%22Nairobi+Securities+Exchange%22+OR+NSE+Kenya+when:3d&hl=en-KE&gl=KE&ceid=KE:en', categories: ['NSE'], aggregator: true },
    { id: 'gn-bonds', name: 'Google News', url: 'https://news.google.com/rss/search?q=Kenya+treasury+bills+OR+bonds+when:7d&hl=en-KE&gl=KE&ceid=KE:en', categories: ['Bonds & fixed income'], aggregator: true },
    { id: 'gn-global', name: 'Google News', url: 'https://news.google.com/rss/search?q=global+economy+interest+rates+when:2d&hl=en&gl=US&ceid=US:en', categories: ['Global economy'], aggregator: true }
  ],
  // Publishers treated as verified/credible (articles from these rank higher).
  verifiedPublishers: ['businessdailyafrica.com', 'nation.africa', 'the-star.co.ke', 'capitalfm.co.ke', 'standardmedia.co.ke', 'theeastafrican.co.ke', 'kenyanwallstreet.com', 'citizen.digital', 'reuters.com', 'bloomberg.com', 'ft.com', 'centralbank.go.ke', 'knbs.or.ke', 'treasury.go.ke', 'cma.or.ke', 'nse.co.ke', 'imf.org', 'worldbank.org',
    'Business Daily', 'Nation', 'The Star', 'Capital FM', 'The Standard', 'The EastAfrican', 'Kenyan Wall Street', 'Citizen Digital', 'Reuters', 'Bloomberg', 'Financial Times']
};
