// 配方工作區分類篩選：一檔可同時屬於多個分類（例如輝達＝科技/半導體＋美股）。
export const ASSET_CATEGORIES = [
  { id: 'all', label: '全部', tickers: null },
  { id: 'tw-market-etf', label: '台股大盤ETF', tickers: ['0050.TW', '006208.TW', '00692.TW'] },
  { id: 'high-dividend-etf', label: '高股息ETF', tickers: ['0056.TW', '00878.TW', '00713.TW'] },
  { id: 'tech-semiconductor', label: '科技/半導體', tickers: ['2330.TW', '2454.TW', '2317.TW', '2308.TW', '3711.TW', '2382.TW', '3231.TW', 'NVDA', 'AAPL', 'MSFT', 'QQQ'] },
  { id: 'financial', label: '金融股', tickers: ['2881.TW', '2891.TW', '2882.TW', '2886.TW'] },
  { id: 'traditional', label: '傳產/內需/航運', tickers: ['1301.TW', '2002.TW', '1216.TW', '2912.TW', '2207.TW', '2603.TW'] },
  { id: 'telecom', label: '電信', tickers: ['2412.TW'] },
  { id: 'us-stocks', label: '美股', tickers: ['SPY', 'QQQ', 'NVDA', 'AAPL', 'MSFT', 'VOO', 'VT', 'BRK.B', 'UNH', 'COST', 'KO', 'VNQ'] },
  { id: 'bonds', label: '債券', tickers: ['TLT', 'IEF', '00679B.TW', 'SHY', 'LQD'] },
  { id: 'global-defensive', label: '全球/防禦/REITs', tickers: ['VT', 'BRK.B', 'UNH', 'COST', 'KO', 'VNQ', '1216.TW', '2912.TW', '2412.TW'] },
  { id: 'gold-hedge', label: '黃金避險', tickers: ['GLD'] },
];

export function assetsInCategory(assets, categoryId) {
  const category = ASSET_CATEGORIES.find((c) => c.id === categoryId) || ASSET_CATEGORIES[0];
  if (!category.tickers) return [...assets];
  const allowed = new Set(category.tickers);
  return assets.filter((a) => allowed.has(a.ticker));
}

export function categoryCounts(assets) {
  return Object.fromEntries(
    ASSET_CATEGORIES.map((c) => [
      c.id,
      assetsInCategory(assets, c.id).length,
    ])
  );
}
