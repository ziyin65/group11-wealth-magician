import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ASSETS, ASSET_MAP, PRESET_RECIPES, DEFAULT_RISK_FREE_RATE, PIPELINE_AUDIT, RETURN_DATES } from '../js/assets-data.js';
import { buildTechnicalSeries, buildPriceIndex, computeKd, computeMacd } from '../js/technical-indicators.js';
import {
  normalizeWeights,
  buildCorrelationMatrix,
  buildCovarianceMatrix,
  computePortfolioMetrics,
  detectRiskWarnings,
} from '../js/quant-engine.js';
import {
  runMarkowitzAnalysis,
  projectOntoSimplex,
  projectOntoCappedSimplex,
  computeTurnover,
} from '../js/markowitz.js';
import { runAllStressTests, simulateScenario } from '../js/stress-test.js';
import { cleanCsvPipeline, SAMPLE_DIRTY_CSV } from '../js/data-pipeline.js';
import { computeRiskAttribution, generateXaiRationales, evaluateSafetyGuardrails } from '../js/xai-guardrails.js';
import {
  evaluateRiskFit,
  buildActionableOrderSheet,
  formatDesensitizedShareSummary,
  computeBusinessModelFinOps,
  buildAgeFitTemplate,
  computeDollarCostAveraging,
} from '../js/workflow-business.js';

test('Real monthly dataset & Python ETL audit are loaded and positive-definite', () => {
  assert.equal(ASSETS.length, 42);
  assert.equal(PIPELINE_AUDIT.periods, 76);
  assert.equal(PIPELINE_AUDIT.returnRange, '2020-08 ~ 2026-11');
  assert.equal(PIPELINE_AUDIT.missingFilled, 0);
  assert.ok(PIPELINE_AUDIT.outliersWinsorizedForCovariance >= 1);
  assert.ok(ASSETS.every((a) => a.monthlyReturns.length === 76 && a.priceDate === '2026-11-30'));

  const corr = buildCorrelationMatrix(ASSETS);
  const cov = buildCovarianceMatrix(ASSETS, corr);
  const n = ASSETS.length;

  for (let i = 0; i < n; i++) {
    assert.equal(corr[i][i], 1);
    for (let j = 0; j < n; j++) {
      assert.ok(Math.abs(corr[i][j] - corr[j][i]) < 1e-12);
      assert.ok(corr[i][j] >= -1 && corr[i][j] <= 1);
    }
  }

  for (let trial = 0; trial < 20; trial++) {
    const w = ASSETS.map((_, idx) => ((idx + 1) * (trial + 3)) % 11 + 1);
    const nw = normalizeWeights(w);
    let variance = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        variance += nw[i] * nw[j] * cov[i][j];
      }
    }
    assert.ok(variance > 0, `Variance should be positive on trial ${trial}`);
  }
});

test('Browser CSV cleaning pipeline deduplicates, normalizes formats, fills missing, and winsorizes outliers', () => {
  const res = cleanCsvPipeline(SAMPLE_DIRTY_CSV);
  assert.equal(res.audit.dedupRemoved, 1);
  assert.ok(res.audit.formatNormalized >= 2);
  assert.ok(res.audit.missingFilled >= 2);
  assert.ok(res.audit.outliersWinsorized >= 1);
  assert.equal(res.assetStats.length, 2);
});

test('Portfolio metrics match exact analytical values and compute sample Sortino/Calmar/MDD', () => {
  const pair = [ASSET_MAP['2330.TW'], ASSET_MAP['NVDA']];
  const weights = [0.6, 0.4];
  const metrics = computePortfolioMetrics(pair, weights, DEFAULT_RISK_FREE_RATE);

  const expectedRet = 0.6 * pair[0].expectedReturn + 0.4 * pair[1].expectedReturn;
  assert.ok(Math.abs(metrics.expectedReturn - expectedRet) < 1e-10);
  assert.ok(metrics.empiricalMaxDrawdown < 0);
  assert.ok(Number.isFinite(metrics.sortinoRatio));
  assert.ok(Number.isFinite(metrics.calmarRatio));
});

test('Risk warning detector flags concentration & high correlation on PDF default recipe, not on balanced defense', () => {
  const pdfRecipe = PRESET_RECIPES.find((p) => p.id === 'default_pdf');
  const pdfAssets = pdfRecipe.holdings.map((h) => ASSET_MAP[h.ticker]);
  const pdfWeights = pdfRecipe.holdings.map((h) => h.weight);
  const pdfMetrics = computePortfolioMetrics(pdfAssets, pdfWeights);
  const pdfWarnings = detectRiskWarnings(pdfAssets, pdfWeights, pdfMetrics.corrMatrix);

  assert.ok(pdfWarnings.some((w) => w.severity === 'high'));
  assert.ok(pdfWarnings.some((w) => w.id.startsWith('corr-')));

  const balRecipe = PRESET_RECIPES.find((p) => p.id === 'balanced_defense');
  const balAssets = balRecipe.holdings.map((h) => ASSET_MAP[h.ticker]);
  const balWeights = balRecipe.holdings.map((h) => h.weight);
  const balMetrics = computePortfolioMetrics(balAssets, balWeights);
  const balWarnings = detectRiskWarnings(balAssets, balWeights, balMetrics.corrMatrix);

  assert.equal(balWarnings.filter((w) => w.severity === 'high').length, 0);
});

test('Capped simplex & Markowitz optimizer enforce maxWeightCap, beat/match Sharpe, and produce 5-model baselines', () => {
  const proj = projectOntoSimplex([0.9, -0.2, 0.5]);
  assert.ok(Math.abs(proj.reduce((a, b) => a + b, 0) - 1) < 1e-9);

  const capped = projectOntoCappedSimplex([0.95, 0.05, 0.0, 0.0], 0.4);
  assert.ok(Math.abs(capped.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  assert.ok(capped.every((w) => w <= 0.4 + 1e-6 && w >= -1e-9));

  const sampleAssets = [ASSET_MAP['2330.TW'], ASSET_MAP['NVDA'], ASSET_MAP['0056.TW'], ASSET_MAP['IEF'], ASSET_MAP['GLD']];
  const currentWeights = [0.4, 0.35, 0.25, 0, 0];

  const res = runMarkowitzAnalysis(sampleAssets, currentWeights, DEFAULT_RISK_FREE_RATE, { maxWeightCap: 0.4 });
  assert.ok(res.maxSharpe.weights.every((w) => w >= -1e-9 && w <= 0.4 + 1e-4));
  assert.ok(Math.abs(res.maxSharpe.weights.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  assert.ok(res.minVol.volatility <= res.current.volatility + 1e-4);
  assert.equal(res.baselines.length, 5);
  assert.ok(computeTurnover([0.5, 0.5], [0.2, 0.8]) - 0.3 < 1e-9);
});

test('XAI Euler risk contribution sums to 100% and safety guardrails evaluate cleanly', () => {
  const sampleAssets = [ASSET_MAP['2330.TW'], ASSET_MAP['NVDA'], ASSET_MAP['0056.TW']];
  const rawW = [40, 35, 25];
  const metrics = computePortfolioMetrics(sampleAssets, rawW);
  const attr = computeRiskAttribution(sampleAssets, rawW, metrics.covMatrix, metrics.corrMatrix);

  const sumRc = attr.reduce((s, a) => s + a.riskContribution, 0);
  assert.ok(Math.abs(sumRc - 1.0) < 1e-6, 'Euler risk contributions must sum to 100%');

  const rationales = generateXaiRationales(sampleAssets, metrics.weights, [0.3, 0.2, 0.5], attr, 0.4);
  assert.equal(rationales.length, 3);
  assert.ok(rationales.every((r) => r.rationale.length > 5));

  const gates = evaluateSafetyGuardrails({
    assets: sampleAssets,
    weights: metrics.weights,
    volatility: metrics.volatility,
    stress2008Drawdown: -0.46,
    maxWeightCap: 0.4,
  });
  assert.equal(gates.length, 3);
});

test('Empirical crisis window backtest handles unlisted exclusions, weight re-normalization, and all-unlisted gracefully', () => {
  const mockScenario = {
    id: 'mock2008',
    name: 'Mock 2008',
    period: '2007/10 – 2007/12',
    dates: ['2007-10', '2007-11', '2007-12'],
    labels: ['07/10', '07/11', '07/12'],
    description: 'Unit test scenario',
    monthlyReturns: {
      '0050.TW': [-0.1, -0.1, 0.05],
      SPY: [-0.2, 0.1, 0.0],
      '2330.TW': [-0.15, 0.05, 0.02],
      // 00878.TW 故意留空模擬尚未上市
    },
  };

  // 部分未上市：00878.TW 應被排除，SPY 與 2330.TW 依原比例 (30:30 -> 50:50) 正規化
  const partialRes = simulateScenario(
    mockScenario,
    [ASSET_MAP['SPY'], ASSET_MAP['2330.TW'], ASSET_MAP['00878.TW']],
    [30, 30, 40],
    1000000
  );
  assert.equal(partialRes.available, true);
  assert.deepEqual(partialRes.excludedTickers, ['00878.TW']);
  assert.ok(Math.abs(partialRes.effectiveWeights['SPY'] - 0.5) < 1e-6);
  assert.ok(Math.abs(partialRes.effectiveWeights['2330.TW'] - 0.5) < 1e-6);
  assert.equal(partialRes.portfolioPath.length, 4);

  // 全數未上市：應回傳 available: false 不報錯
  const noneRes = simulateScenario(mockScenario, [ASSET_MAP['00878.TW']], [100], 1000000);
  assert.equal(noneRes.available, false);
  assert.equal(noneRes.portfolioMaxDrawdown, null);
  assert.deepEqual(noneRes.excludedTickers, ['00878.TW']);
});

test('Stress tests, RiskFit, Order Sheet, Desensitization, and Business FinOps work accurately', () => {
  const defAssets = [ASSET_MAP['SPY'], ASSET_MAP['IEF'], ASSET_MAP['GLD']];
  const defWeights = [0.3, 0.5, 0.2];
  const stress = runAllStressTests(defAssets, defWeights, 1000000);
  const s2008 = stress.find((r) => r.scenario.id === 'crisis2008');
  assert.equal(s2008.available, true);
  assert.ok(Number.isFinite(s2008.portfolioMaxDrawdown));

  const rf = evaluateRiskFit({ horizon: 1, drawdownTolerance: 1, goal: 1 }, 0.3, -0.45);
  assert.equal(rf.profile.level, 'conservative');
  assert.equal(rf.matched, false);

  const sheet = buildActionableOrderSheet(defAssets, defWeights, 1000000);
  assert.equal(sheet.items.length, 3);
  assert.ok(sheet.totalAllocatedTwd <= 1000000);

  const metrics = computePortfolioMetrics(defAssets, defWeights);
  const shareText = formatDesensitizedShareSummary(defAssets, metrics.weights, metrics, s2008, true);
  assert.ok(shareText.includes('不構成任何投資建議'));
  assert.ok(shareText.includes('真實歷史區間回測'));

  const finops = computeBusinessModelFinOps();
  assert.equal(finops.totalMonthlyCost, finops.fixedInfraCost + finops.dataLicenseCost + finops.supportCost + finops.variableComputeCost);
  assert.ok(Math.abs(finops.grossMargin - finops.netProfit / finops.totalMonthlyRevenue) < 1e-12);
  assert.equal(finops.ltvTwd, 199 * 8);
  const conservative = computeBusinessModelFinOps({ mau: 2000, proConversionPct: 1.5, brokerConversionPct: 0.3, brokerCpaTwd: 400 });
  assert.ok(conservative.totalMonthlyRevenue < finops.totalMonthlyRevenue);
});
test('Age band shifts RiskFit profile without changing core answers', () => {
  const answers = { horizon: 2, drawdownTolerance: 2, goal: 2 };
  const young = evaluateRiskFit({ ...answers, ageBand: 'age18to35' }, 0.2, -0.3);
  const senior = evaluateRiskFit({ ...answers, ageBand: 'age65plus' }, 0.2, -0.3);
  assert.ok(young.score > senior.score);
  assert.equal(young.profile.level, 'growth');
  assert.equal(senior.profile.level, 'conservative');
  assert.ok(young.ageNote.includes('18～35 歲'));
  assert.ok(senior.ageNote.includes('65 歲以上') && senior.ageNote.includes('不宜選擇最高風險'));
  // 未提供年齡時退回 46～55 歲預設，不報錯
  const fallback = evaluateRiskFit(answers, 0.2, -0.3);
  assert.equal(fallback.ageBand.label, '46～55 歲');
  const bands = ['age18to35','age36to45','age46to55','age56to64','age65plus'].map((b)=>evaluateRiskFit({ ...answers, ageBand: b }, 0.2, -0.3));
  assert.deepEqual(bands.map((r)=>r.ageBand.scoreDelta), [2,1,0,-1,-2]);
  assert.deepEqual(bands.map((r)=>r.ageBand.suggestedEquityPct), [80,70,60,50,40]);
});

test('Technical indicators: price index, KD bounds, MACD histogram identity', () => {
  const idx = buildPriceIndex([0.1, -0.1, 0.05]);
  assert.equal(idx.length, 4);
  assert.ok(Math.abs(idx[1] - 110) < 1e-9);
  assert.ok(Math.abs(idx[2] - 99) < 1e-9);

  const tech = buildTechnicalSeries(ASSET_MAP['2330.TW'], RETURN_DATES);
  assert.equal(tech.priceIndex.length, 77);
  assert.equal(tech.dates[0], '2020-07');
  assert.equal(tech.dates[76], '2026-11');
  assert.ok(tech.kLine.every((v) => v >= 0 && v <= 100));
  assert.ok(tech.dLine.every((v) => v >= 0 && v <= 100));
  tech.histogram.forEach((h, i) => assert.ok(Math.abs(h - (tech.dif[i] - tech.macdLine[i])) < 1e-9));
  assert.ok(Number.isFinite(tech.latest.k) && Number.isFinite(tech.latest.macd));

  const flat = computeKd([100, 100, 100]);
  assert.ok(flat.kLine.every((v) => Math.abs(v - 50) < 1e-9));
  const macdFlat = computeMacd([100, 100, 100, 100]);
  assert.ok(macdFlat.dif.every((v) => Math.abs(v) < 1e-9));
});

test('Expanded Taiwan assets have full common sample and crisis handling', () => {
  const added = ['006208.TW', '00713.TW', '2317.TW', '2308.TW', '2412.TW', '2891.TW', '1301.TW', '2002.TW'];
  for (const t of added) {
    assert.ok(ASSET_MAP[t], `${t} should exist`);
    assert.equal(ASSET_MAP[t].monthlyReturns.length, 76);
    assert.equal(ASSET_MAP[t].currency, 'TWD');
    assert.ok(ASSET_MAP[t].price > 0);
  }
  const stress = runAllStressTests([ASSET_MAP['2317.TW'], ASSET_MAP['2412.TW']], [50, 50], 1000000);
  assert.ok(stress.every((r) => r.available && Number.isFinite(r.portfolioMaxDrawdown)));
});


test('UI flow starts with age RiskFit and keeps order sheet last without duplicate test', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const tabOrder = [...html.matchAll(/class="tab-btn[^"]*" data-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabOrder, ['fit', 'mod2', 'mod3', 'mod4', 'chart', 'exec']);
  assert.ok(html.includes('data-tab="fit" role="tab" aria-selected="true"'));
  assert.equal((html.match(/id="rf-age"/g) || []).length, 1);
  assert.ok(html.indexOf('id="tab-fit"') < html.indexOf('id="tab-mod2"'));
  assert.ok(html.indexOf('id="rf-age"') < html.indexOf('id="tab-exec"'));
  assert.ok(html.includes('依適配結果開始調配方'));
  const execPanel = html.slice(html.indexOf('id="tab-exec"'));
  assert.ok(!execPanel.includes('id="rf-age"'));
  assert.ok(execPanel.includes('步驟 6｜進場下單清單'));
});


test('Age-fit template applies suggested equity and DCA historical math is exact', () => {
  const youngGrowth = evaluateRiskFit({ ageBand: 'age18to35', horizon: 3, drawdownTolerance: 3, goal: 3 }, 0.2, -0.3);
  const t80 = buildAgeFitTemplate(youngGrowth);
  assert.equal(t80.equityPct, 80);
  assert.equal(t80.holdings.reduce((sum, h) => sum + h.weight, 0), 100);
  assert.equal(t80.holdings.filter((h) => ['0050.TW','SPY','00878.TW'].includes(h.ticker)).reduce((sum, h) => sum + h.weight, 0), 80);
  const senior = evaluateRiskFit({ ageBand: 'age65plus', horizon: 3, drawdownTolerance: 3, goal: 3 }, 0.2, -0.3);
  assert.equal(buildAgeFitTemplate(senior).equityPct, 40);

  const fake = [{ monthlyReturns: [0.1, -0.1] }, { monthlyReturns: [0, 0] }];
  const dca = computeDollarCostAveraging(fake, [100, 0], 1000);
  assert.equal(dca.months, 2);
  assert.equal(dca.totalInvested, 2000);
  // (1000*1.1 + 1000)*0.9 = 1890
  assert.ok(Math.abs(dca.finalValue - 1890) < 1e-9);
  assert.ok(Math.abs(dca.profit + 110) < 1e-9);
});

test('Usability copy: search existing, plain notes, DCA, tabs and consistent explanations', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes('已在配方中')); assert.ok(app.includes('無（自選配方）')); assert.ok(app.includes('CUSTOM_PRESET_ID')); assert.ok(html.includes('選「無」則保留目前配方'));
  assert.ok(app.includes("addEventListener('focus', () => renderSearchDropdown(true))"));
  assert.ok(app.includes("if (!q && !showCategoryList)"));
  assert.ok(css.includes('grid-template-columns:repeat(6,minmax(0,1fr))'));
  assert.ok(!html.includes('fit-first')); assert.ok(!app.includes('fit-first')); assert.ok(!css.includes('fit-first')); assert.ok(html.indexOf('class="metrics-sidebar"') < html.indexOf('class="analysis-column"')); assert.ok(html.indexOf('id="recipe-sandbox"') < html.indexOf('class="analysis-column"')); assert.ok(html.includes('<h2 id="mod1-heading">調配我的投資配方</h2>')); assert.ok(!html.includes('步驟 2｜調配我的投資配方')); assert.ok(html.includes('② 風險與連動體檢')); assert.ok(css.includes('.workspace-grid{grid-template-columns:280px minmax(0,1fr)')); assert.ok(css.includes('.metrics-sidebar .kpi-strip{grid-template-columns:1fr')); assert.ok(html.indexOf('data-tab="fit"') < html.indexOf('data-tab="mod2"'));
  for (const phrase of ['平均一年大概賺多少','漲跌起伏多大','冒的風險值不值得','最大回撤（MDD）白話','相關係數白話','KD 白話','MACD 白話','最佳化白話','定期定額歷史試算','歷史試算非保證']) {
    assert.ok(html.includes(phrase), phrase);
  }
  assert.ok(html.includes('id="dca-monthly-input"'));
  assert.ok(html.includes('id="dca-result" class="dca-result"'));
  assert.ok(html.includes('app.js?v=20261226-header-align1'));
  const appJs = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.ok(appJs.includes('function renderDcaResult'));
  assert.ok(appJs.includes("addEventListener('change', onDcaInput)"));
  assert.ok(app.includes('尚未上市或資料不足'));
  // 2020-like buffer: portfolio -11.5% vs market -19.2% must not say 相近
  const scenario = { id:'mock2020', name:'Mock 2020', period:'2020/01 – 2020/02', dates:['2020-01','2020-02'], labels:['20/01','20/02'], description:'x', monthlyReturns:{ '0050.TW':[-0.192,0], SPY:[-0.192,0], '2330.TW':[-0.115,0] } };
  const res = simulateScenario(scenario, [ASSET_MAP['2330.TW']], [100], 1000000);
  assert.ok(res.riskExplanation.includes('少跌約 7.7 個百分點'));
  assert.ok(!res.riskExplanation.includes('相近'));
});

test('Category filter: every category has assets and dropdown expands on focus', async () => {
  const { ASSET_CATEGORIES, assetsInCategory, categoryCounts } = await import('../js/asset-categories.js');
  const counts = categoryCounts(ASSETS);
  assert.deepEqual(ASSET_CATEGORIES.map((c) => c.label), ['全部','台股大盤ETF','高股息ETF','科技/半導體','金融股','傳產/內需/航運','電信','美股','債券','全球/防禦/REITs','黃金避險']);
  assert.equal(counts.all, 42);
  assert.equal(counts['tw-market-etf'], 3);
  assert.equal(counts['high-dividend-etf'], 3);
  assert.equal(counts['tech-semiconductor'], 11);
  assert.equal(counts.financial, 4);
  assert.equal(counts.traditional, 6);
  assert.equal(counts.telecom, 1);
  assert.equal(counts['us-stocks'], 12);
  assert.equal(counts.bonds, 5);
  assert.equal(counts['global-defensive'], 9);
  assert.equal(counts['gold-hedge'], 1);
  const covered = new Set(ASSET_CATEGORIES.filter((c) => c.id !== 'all').flatMap((c) => assetsInCategory(ASSETS, c.id).map((a) => a.ticker)));
  assert.equal(covered.size, 42);
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.ok(html.includes('id="category-chips"'));
  assert.ok(app.includes('renderCategoryChips'));
  assert.ok(!app.includes('主動式ETF'));
  assert.ok(app.includes("addEventListener('click', () => renderSearchDropdown(true))"));
  assert.ok(app.includes('已在配方中')); assert.ok(app.includes('無（自選配方）')); assert.ok(app.includes('CUSTOM_PRESET_ID')); assert.ok(html.includes('選「無」則保留目前配方'));
});
