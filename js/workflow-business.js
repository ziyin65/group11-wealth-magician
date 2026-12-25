import { USD_TWD_RATE } from './assets-data.js';
import { normalizeWeights } from './quant-engine.js';

/**
 * 落地執行 Step 1：個人化風險體適能測驗 (RiskFit Check)
 */
// 年齡分段參考投資型保險風險屬性評估問卷範本（18～35／36～45／46～55／56～64／65 歲以上）
export const AGE_BANDS = {
  age18to35: { label: '18～35 歲', scoreDelta: 2, suggestedEquityPct: 80, note: '年輕、離退休還久，跌下來有時間等它漲回來，可以承受比較大的波動。' },
  age36to45: { label: '36～45 歲', scoreDelta: 1, suggestedEquityPct: 70, note: '還在累積資產階段，可承受中等偏高的波動，但要開始留意分散。' },
  age46to55: { label: '46～55 歲', scoreDelta: 0, suggestedEquityPct: 60, note: '接近退休規劃期，報酬與穩定要兼顧，建議保留債券緩衝。' },
  age56to64: { label: '56～64 歲', scoreDelta: -1, suggestedEquityPct: 50, note: '退休逐步接近，收入與彌補虧損的時間減少，建議提高債券與黃金等防禦資產比重。' },
  age65plus: { label: '65 歲以上', scoreDelta: -2, suggestedEquityPct: 40, note: '退休後收入來源減少，跌深了比較難補回來，建議偏保守、保護本金，並不宜選擇最高風險等級的標的（這不是禁止買股票，而是加強保守警示）。' },
};

export function evaluateRiskFit(answers, portfolioVol, portfolioMdd2008) {
  const ageBand = AGE_BANDS[answers.ageBand] || AGE_BANDS.age46to55;
  const baseScore = (answers.horizon || 2) + (answers.drawdownTolerance || 2) + (answers.goal || 2);
  const score = baseScore + ageBand.scoreDelta;

  let profile;
  if (score <= 4) {
    profile = {
      level: 'conservative',
      label: '保守防禦型',
      maxVol: 0.14,
      maxMdd: -0.22,
      description: '優先保護本金與降低帳面波動，適合股債黃金均衡或高股息防禦配置。',
      recommendedPresetId: 'balanced_defense',
    };
  } else if (score <= 7) {
    profile = {
      level: 'balanced',
      label: '穩健成長型',
      maxVol: 0.22,
      maxMdd: -0.35,
      description: '兼顧長期資本增值與股災抗跌力，建議以大盤核心搭配 20%–35% 債券緩衝。',
      recommendedPresetId: 'tw_core_income',
    };
  } else {
    profile = {
      level: 'growth',
      label: '積極成長型',
      maxVol: 0.34,
      maxMdd: -0.48,
      description: '能承受較大短期回撤以換取長期高複利，仍建議透過馬可維茲分散單一產業風險。',
      recommendedPresetId: 'default_pdf',
    };
  }

  const hasMdd2008 = Number.isFinite(portfolioMdd2008);
  const volOk = portfolioVol <= profile.maxVol;
  const mddOk = hasMdd2008 ? portfolioMdd2008 >= profile.maxMdd : true;
  const matched = volOk && mddOk;

  let matchMessage = '';
  if (matched) {
    const mddNote = hasMdd2008 ? '' : '（2008 年區間所選標的皆未上市，略過該項回撤檢核）';
    matchMessage = `✓ 目前配方完全符合您的「${profile.label}」風險體適能（組合波動 ${(portfolioVol * 100).toFixed(1)}% ≤ ${(profile.maxVol * 100).toFixed(0)}%）${mddNote}。`;
  } else {
    const issues = [];
    if (!volOk) issues.push(`組合波動 ${(portfolioVol * 100).toFixed(1)}% 高於上限 ${(profile.maxVol * 100).toFixed(0)}%`);
    if (!mddOk) issues.push(`2008 真實回測回撤 ${(portfolioMdd2008 * 100).toFixed(1)}% 深於容忍底線 ${(profile.maxMdd * 100).toFixed(0)}%`);
    matchMessage = `⚠ 風險超標提醒：${issues.join('，')}。建議一鍵套用馬可維茲最低風險配比或防禦範例。`;
  }

  const ageNote = `年齡評估（${ageBand.label}，分段參考投資型保險風險屬性評估問卷）：${ageBand.note}以「110 減年齡」粗估，股票類資產建議約 ${ageBand.suggestedEquityPct}% 上下，僅供參考、不是投資建議。`;
  return { score, baseScore, ageBand, ageNote, profile, matched, volOk, mddOk, matchMessage };
}

/**
 * 落地執行 Step 2：產出具體進場建議清單 (台股張數/零股 + 美股整股 + 預估手續費)
 */
export function buildActionableOrderSheet(assets, rawWeights, budgetTwd, usdTwdRate = USD_TWD_RATE) {
  const weights = normalizeWeights(rawWeights);
  let totalAllocatedTwd = 0;
  let totalFeeTwd = 0;

  const items = assets.map((asset, i) => {
    const targetTwd = budgetTwd * weights[i];
    const isTw = asset.currency === 'TWD';
    const priceTwd = isTw ? asset.price : asset.price * usdTwdRate;

    let displayOrder = '';
    let exactShares = 0;
    let actualTwd = 0;

    if (isTw) {
      exactShares = Math.floor(targetTwd / priceTwd);
      const lots = Math.floor(exactShares / 1000);
      const oddShares = exactShares % 1000;
      actualTwd = exactShares * priceTwd;
      displayOrder = lots > 0 ? `${lots} 張 ${oddShares > 0 ? `+ ${oddShares} 股` : ''}`.trim() : `${oddShares} 股 (零股)`;
    } else {
      exactShares = Math.floor(targetTwd / priceTwd);
      actualTwd = exactShares * priceTwd;
      displayOrder = `${exactShares} 股 (US)`;
    }

    const estFeeTwd = exactShares > 0 ? Math.max(isTw ? 20 : 30, Math.round(actualTwd * (isTw ? 0.000855 : 0.001))) : 0;
    totalAllocatedTwd += actualTwd;
    totalFeeTwd += estFeeTwd;

    return {
      ticker: asset.ticker,
      shortName: asset.shortName,
      currency: asset.currency,
      price: asset.price,
      priceTwd,
      weight: weights[i],
      targetTwd,
      exactShares,
      displayOrder,
      actualTwd,
      estFeeTwd,
    };
  });

  const residualCashTwd = Math.max(0, budgetTwd - totalAllocatedTwd - totalFeeTwd);
  return {
    items,
    totalAllocatedTwd,
    totalFeeTwd,
    residualCashTwd,
    usdTwdRate,
  };
}

export function formatOrderSheetCsv(orderSheet, privacyMode = false) {
  const header = '代號,名稱,幣別,參考價,目標權重,建議下單數量,預估成交金額(TWD),預估手續費(TWD)\n';
  const rows = orderSheet.items
    .map((it) => {
      const amt = privacyMode ? '***' : Math.round(it.actualTwd);
      const fee = privacyMode ? '***' : it.estFeeTwd;
      const qty = privacyMode ? '***' : it.displayOrder;
      return `${it.ticker},${it.shortName},${it.currency},${it.price},${(it.weight * 100).toFixed(1)}%,${qty},${amt},${fee}`;
    })
    .join('\n');
  return header + rows;
}

export function formatDesensitizedShareSummary(assets, weights, metrics, stress2008, privacyMode = true) {
  const stressLine =
    stress2008 && stress2008.available
      ? `真實歷史區間回測 (${stress2008.scenario.period})：組合最大回撤 ${(stress2008.portfolioMaxDrawdown * 100).toFixed(1)}%（基準 0050+SPY ${(stress2008.marketMaxDrawdown * 100).toFixed(1)}%）`
      : '真實歷史區間回測 (2008 金融海嘯)：所選標的於該期間皆尚未上市或資料不足，無法回測';

  const lines = [
    '【理財魔術師｜我的量化投資配方報告】',
    `配置比例：${assets.map((a, i) => `${a.shortName} ${(weights[i] * 100).toFixed(1)}%`).join(' / ')}`,
    `樣本算術年化報酬（非未來預測）：${(metrics.expectedReturn * 100).toFixed(1)}%｜年化波動：${(metrics.volatility * 100).toFixed(1)}%｜夏普值：${metrics.sharpeRatio.toFixed(2)}`,
    stressLine,
    privacyMode ? '隱私保護：已開啟個人本金與下單張數脫敏遮罩' : '附註：含完整資金試算',
    '※ 月頻資料無法呈現月內回撤、未計交易成本與稅負，歷史績效不代表未來表現；本報告不構成任何投資建議。',
  ];
  return lines.join('\n');
}

export function computeBusinessModelFinOps({
  mau = 5000,
  proConversionPct = 3,
  proPriceTwd = 199,
  brokerConversionPct = 0.6,
  brokerCpaTwd = 600,
  cacTwd = 250,
  fixedInfraCost = 8000,
  dataLicenseCost = 6000,
  supportCost = 5000,
  variableCostPerThousandMau = 300,
  retentionMonths = 8,
} = {}) {
  const paidUsers = Math.round(mau * (proConversionPct / 100));
  const subRevenue = paidUsers * proPriceTwd;
  const brokerLeads = Math.round(mau * (brokerConversionPct / 100));
  const brokerRevenue = brokerLeads * brokerCpaTwd;
  const totalMonthlyRevenue = subRevenue + brokerRevenue;
  const variableComputeCost = Math.round((mau / 1000) * variableCostPerThousandMau);
  const totalMonthlyCost = fixedInfraCost + dataLicenseCost + supportCost + variableComputeCost;
  const traditionalLlmMonthlyCost = Math.round(mau * 6 * 0.45);
  const netProfit = totalMonthlyRevenue - totalMonthlyCost;
  const grossMargin = totalMonthlyRevenue > 0 ? netProfit / totalMonthlyRevenue : 0;
  const ltvTwd = proPriceTwd * retentionMonths;
  const ltvCacRatio = cacTwd > 0 ? ltvTwd / cacTwd : 0;
  const breakEvenPaidUsers = Math.ceil(totalMonthlyCost / Math.max(1, proPriceTwd));
  return {
    paidUsers, subRevenue, brokerLeads, brokerRevenue, totalMonthlyRevenue,
    fixedInfraCost, dataLicenseCost, supportCost, variableComputeCost,
    totalMonthlyCost, traditionalLlmMonthlyCost,
    aiCostSavings: Math.max(0, traditionalLlmMonthlyCost - variableComputeCost),
    netProfit, grossMargin, ltvTwd, ltvCacRatio, breakEvenPaidUsers,
    assumptions: { mau, proConversionPct, proPriceTwd, brokerConversionPct, brokerCpaTwd, cacTwd, retentionMonths },
  };
}

/**
 * 依年齡建議股票比例與 RiskFit 屬性，產生可直接套用的起始範本。
 * 股票類以 0050/SPY/00878 分散，防禦類以 IEF/GLD 緩衝；僅為教育試算起點。
 */
export function buildAgeFitTemplate(riskFit) {
  const ageEquity = riskFit?.ageBand?.suggestedEquityPct ?? 60;
  const profileCap = { conservative: 50, balanced: 70, growth: 80 }[riskFit?.profile?.level] ?? 60;
  const equityPct = Math.min(ageEquity, profileCap);
  const templates = {
    80: [['0050.TW',35],['SPY',25],['00878.TW',20],['IEF',15],['GLD',5]],
    70: [['0050.TW',35],['SPY',20],['00878.TW',15],['IEF',20],['GLD',10]],
    60: [['0050.TW',30],['SPY',15],['00878.TW',15],['IEF',25],['GLD',15]],
    50: [['0050.TW',25],['SPY',10],['00878.TW',15],['IEF',35],['GLD',15]],
    40: [['0050.TW',20],['SPY',5],['00878.TW',15],['IEF',45],['GLD',15]],
  };
  const key = [80,70,60,50,40].reduce((best, v) => Math.abs(v-equityPct)<Math.abs(best-equityPct)?v:best, 60);
  const holdings = templates[key].map(([ticker, weight]) => ({ ticker, weight }));
  return {
    equityPct: key,
    ageEquityPct: ageEquity,
    profileCapPct: profileCap,
    holdings,
    note: `已依年齡粗估股票約 ${ageEquity}% 與「${riskFit?.profile?.label || '穩健成長型'}」屬性，套用股票類約 ${key}% 的起始範本（0050／SPY／00878 為股票類，IEF／GLD 為防禦緩衝）。這只是試算起點，可再自行調整，不是投資建議。`,
  };
}

/**
 * 定期定額歷史試算：每月初投入固定金額，依目前配方權重與歷史月報酬累積。
 * 未計手續費、稅負與滑價；歷史試算不代表未來。
 */
export function computeDollarCostAveraging(assets, rawWeights, monthlyAmount = 5000) {
  const weights = normalizeWeights(rawWeights);
  const months = Math.min(...assets.map((a) => a.monthlyReturns?.length || 0));
  const amount = Number.isFinite(monthlyAmount) && monthlyAmount > 0 ? monthlyAmount : 0;
  let balance = 0;
  const path = [];
  for (let t = 0; t < months; t++) {
    balance += amount;
    const portRet = assets.reduce((sum, a, i) => sum + weights[i] * (a.monthlyReturns[t] || 0), 0);
    balance *= 1 + portRet;
    path.push(balance);
  }
  const totalInvested = amount * months;
  const profit = balance - totalInvested;
  return {
    monthlyAmount: amount,
    months,
    totalInvested,
    finalValue: balance,
    profit,
    totalReturnPct: totalInvested > 0 ? profit / totalInvested : 0,
    path,
  };
}
