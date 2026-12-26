// UI 事件号来自离线端 UISoundsWrapper。所有声音经界面总线，失败不影响存档。
import { decodeClip } from './offlineaudio.js';

const root = new URL('../assets/frontend/traders/audio/', import.meta.url);
const clips = {
  hover: 'button_over', trader: 'menu_trader_press', trade: 'trade_operation_complete',
  repair: 'repair_complete', started: 'quest_started', subtask: 'quest_subtask_completed',
  ready: 'quest_completed', success: 'quest_finished', fail: 'quest_failed',
};
const contexts = new WeakMap();

export function canPlayTradeSound(a) {
  return a?.ctx && a.ctx.state !== 'closed' && a.bus?.interface &&
    a.levels?.master > 0 && a.levels.interface > 0 && !globalThis.document?.hidden;
}
function buffer(ctx, key) {
  let cache = contexts.get(ctx);
  if (!cache) contexts.set(ctx, cache = new Map());
  if (!cache.has(key)) {
    cache.set(key, decodeClip(ctx, new URL(clips[key] + '.m4a', root)).catch(() => {
      cache.delete(key); // 网络或设备暂不可用，下次操作再试
      return null;
    }));
  }
  return cache.get(key);
}
async function play(key, a) {
  try {
    const ctx = a.ctx, at = performance.now(), clip = await buffer(ctx, key);
    if (!clip || ctx !== a.ctx || !canPlayTradeSound(a) || ctx.state !== 'running' ||
        performance.now() - at > (key === 'hover' ? 180 : 1800)) return;
    const source = ctx.createBufferSource();
    source.buffer = clip;
    source.connect(a.bus.interface);
    source.onended = () => source.disconnect();
    source.start();
  } catch { /* 无音频设备时也允许成交和交付 */ }
}

export function tradeSound(key, a = globalThis.sdc?.audio) {
  if (canPlayTradeSound(a)) void play(key, a);
}

// 同一次结算可能同时满足数个目标。先等失败判定和同局进度回撤结束。
// 只合并同一轮的相同提示。交付成功 (28) 与可交付 (26) 是两次独立的状态变化。
const pending = new WeakMap();
export function questSound(key, a = globalThis.sdc?.audio) {
  if (!canPlayTradeSound(a)) return;
  let batch = pending.get(a);
  if (!batch) {
    pending.set(a, batch = new Set());
    queueMicrotask(() => {
      pending.delete(a);
      for (const k of batch) tradeSound(k, a);
    });
  }
  batch.add(key);
}

// 只对源预制体有 ButtonFeedback / DefaultUIButton 的控件启用 4 (悬停)、3 (点击)。
// 商人列表的大卡片使用独立的 25。货物、任务行、数量框没有通用按钮反馈。
export function bindTradeSounds(outer, signal) {
  const a = globalThis.sdc?.audio;
  if (canPlayTradeSound(a)) for (const key of Object.keys(clips)) buffer(a.ctx, key);
  const commands = /^(?:back|trade|tasks|buy-mode|sell-mode|fill|clear|deal|refresh|quest-accept|quest-handover|loyalty-.+|category-.+)$/;
  function target(e) {
    const b = e.target.closest?.('[data-pc-command],[data-dealer]');
    if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return;
    if (b.dataset.dealer || commands.test(b.dataset.pcCommand)) return b;
  }
  const panel = b => b.dataset.dealer && b.closest('[data-pc-screen="select"]');
  const press = e => {
    const b = target(e);
    if (!b) return;
    if (panel(b)) tradeSound('trader');
    else {
      const audio = globalThis.sdc?.audio;
      try { if (canPlayTradeSound(audio)) audio.click?.(); } catch { /* 音频设备切换中 */ }
    }
  };
  const options = { capture: true, signal };
  outer.addEventListener('pointerover', e => {
    if (e.pointerType !== 'mouse' || e.buttons) return;
    const b = target(e);
    if (b && !panel(b) && !(e.relatedTarget?.nodeType && b.contains(e.relatedTarget))) tradeSound('hover');
  }, options);
  outer.addEventListener('click', press, options);
  outer.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"]:not(button)')) press(e);
  }, options);
}
