// perfMetrics.js - 性能采样里的纯计算 (perflog.js 用, tools/perf_baseline.mjs 汇总)。帧间隔不是显卡时间, 显卡时间没有测
export const METRICS_VERSION = 1;
export const HIST_UNIT_MS = .1;
const rounded = (n, digits = 3) => Number.isFinite(n) ? +n.toFixed(digits) : null;
const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0;

export function quantile(values, fraction) {
  const sorted = values.filter(n => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1))];
}

// 0.1 毫秒一格的稀疏直方图: 各段的能加起来算整局的 P99 (把每段的 P99 平均一下不是整局的 P99)
export function histogram(values) {
  const bins = new Map();
  for (const n of values) if (Number.isFinite(n) && n >= 0) {
    const bin = Math.round(n / HIST_UNIT_MS);
    bins.set(bin, (bins.get(bin) || 0) + 1);
  }
  return [...bins].sort((a, b) => a[0] - b[0]);
}

const summary = values => ({
  p50: rounded(quantile(values, .5)), p95: rounded(quantile(values, .95)),
  p99: rounded(quantile(values, .99)), max: rounded(quantile(values, 1)),
  hist: histogram(values),
});

export function measurementTarget(declared, configured) {
  if (positive(declared) && declared <= 360) return { fps: declared, source: 'baseline' };
  if (positive(configured)) return { fps: configured, source: 'settings' };
  return { fps: 60, source: 'auto-default' };
}

export function frameMetrics(gaps, cpus, target = measurementTarget()) {
  const frames = gaps.filter(positive), work = cpus.filter(n => Number.isFinite(n) && n >= 0);
  const fps = positive(target.fps) ? target.fps : 60, budgetMs = 1000 / fps;
  return {
    v: METRICS_VERSION, histUnitMs: HIST_UNIT_MS, n: frames.length,
    elapsedMs: rounded(frames.reduce((a, b) => a + b, 0)),
    cpuMs: rounded(work.reduce((a, b) => a + b, 0)), cpuN: work.length,
    targetFps: fps, targetSource: target.source || 'unspecified', budgetMs: rounded(budgetMs),
    gap: summary(frames), cpu: summary(work),
    overBudget: frames.filter(ms => ms > budgetMs).length,
    overBudget10: frames.filter(ms => ms > budgetMs * 1.1).length,
    overCpuBudget: work.filter(ms => ms > budgetMs).length,
    over50: frames.filter(ms => ms > 50).length,
    over100: frames.filter(ms => ms > 100).length,
  };
}

// 采样链接里只认这几个标签, 整条网址、账号、昵称、存档都不记。标签只是说明, 不会改设置 / 随机数 / 人机数 / 缓存
export const BASELINE_FIELDS = ['run', 'device', 'route', 'phase', 'cache', 'power', 'thermal', 'seed', 'bots', 'build', 'resources', 'fold', 'os', 'browser'];
export function baselineFromSearch(search = '') {
  const params = new URLSearchParams(search), result = {};
  for (const key of BASELINE_FIELDS) {
    const value = params.get('perf_' + key);
    if (value) result[key] = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
  }
  const target = Number(params.get('perf_target'));
  if (positive(target) && target <= 360) result.target = target;
  return result;
}

export function queueSnapshot(world) {
  if (!world) return null;
  const stream = world.stream;
  return {
    meshFetch: world.loading?.size || 0, meshRequest: world.queue?.length || 0,
    meshParse: world.parsed?.length || 0, meshUpload: world.waiting?.size || 0,
    textureFetch: stream?.fetching || 0, textureRequest: stream?.queue?.length || 0,
    textureUpload: stream?.decoded?.length || 0, textureDisposal: (stream?.graves?.length || 0) / 2,
  };
}
