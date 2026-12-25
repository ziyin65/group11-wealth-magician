/**
 * 個股技術指標（月頻）：價格指數、KD、MACD
 * 資料來源：主樣本真實月報酬（2020-08～2026-11，Yahoo Finance 月頻調整後價格）。
 * 價格走勢以調整後價格指數呈現（2020-07 = 100），含股息再投資效果，非即時報價。
 * KD 以月收盤指數的 9 個月滾動高低估算 RSV，再以 1/3 平滑求 K、D；
 * 與券商日頻 KD（用每日高低價）不同，僅供趨勢參考。
 * MACD：EMA12 − EMA26 為 DIF，DIF 的 EMA9 為 MACD 線，柱狀 = DIF − MACD。
 */

export function buildPriceIndex(monthlyReturns, base = 100) {
  const index = [base];
  for (const r of monthlyReturns) index.push(index[index.length - 1] * (1 + r));
  return index;
}

export function emaSeries(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  let prev = null;
  for (const v of values) {
    prev = prev === null ? v : v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function computeKd(priceIndex, period = 9) {
  const kLine = [];
  const dLine = [];
  let k = 50;
  let d = 50;
  for (let i = 0; i < priceIndex.length; i++) {
    const window = priceIndex.slice(Math.max(0, i - period + 1), i + 1);
    const hi = Math.max(...window);
    const lo = Math.min(...window);
    const rsv = hi === lo ? 50 : ((priceIndex[i] - lo) / (hi - lo)) * 100;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
    kLine.push(k);
    dLine.push(d);
  }
  return { kLine, dLine };
}

export function computeMacd(priceIndex, fast = 12, slow = 26, signal = 9) {
  const emaFast = emaSeries(priceIndex, fast);
  const emaSlow = emaSeries(priceIndex, slow);
  const dif = priceIndex.map((_, i) => emaFast[i] - emaSlow[i]);
  const macdLine = emaSeries(dif, signal);
  const histogram = dif.map((v, i) => v - macdLine[i]);
  return { dif, macdLine, histogram };
}

export function buildTechnicalSeries(asset, returnDates) {
  const priceIndex = buildPriceIndex(asset.monthlyReturns);
  const dates = ['2020-07', ...returnDates];
  const { kLine, dLine } = computeKd(priceIndex);
  const { dif, macdLine, histogram } = computeMacd(priceIndex);
  const last = priceIndex.length - 1;
  return {
    ticker: asset.ticker,
    dates,
    priceIndex,
    kLine,
    dLine,
    dif,
    macdLine,
    histogram,
    latest: {
      date: dates[last],
      priceIndex: priceIndex[last],
      k: kLine[last],
      d: dLine[last],
      dif: dif[last],
      macd: macdLine[last],
      histogram: histogram[last],
    },
  };
}
