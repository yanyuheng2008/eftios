// itemsounds.js - 拿起 / 放下 / 装上物品的声音。照 PC 离线端 (GameAssembly.dll 的 RVA, 全文 analysis/offline_audio/HEARING.md):
//   每件物品模板有 ItemSound, 录音 =「<ItemSound>_<pickup|drop|use>」(0x3534de0)。拖起来、快速转移 = pickup;
//   放下时目的地是格子 = drop, 是装备栏 / 弹匣的弹仓 = use (0x26ed760, 0x3dbb4c0); 搜出一件 = 那件的 drop (0xf71230)。
//   枪和弹匣落到地上另有按地面材质的一条 (ItemDropSounds)。
// 录音不常驻内存 (125 条解码后有几十 MB): 用到前先载 (warm), 第一次没载好就等一下再放, 超过 LATE 就用载好的别的顶上。
const LATE = 450, FEW = 4, GAP = 90;   // 毫秒 / 一批最多几种 / 一批里两条的间隔
const now = () => performance.now(), current = () => globalThis.sdc?.audio;

const group = audio => { const b = audio?.recordings, g = b?.meta?.groups.items; if (b?.meta && !g) b.refresh?.(); return g; };   // 清单里没有这组 = 旧清单, 去取新的
export function soundCue(audio, id, action) {
  const g = group(audio), cue = (g?.settings.sounds[id] || 'generic') + '_' + action;
  return !g ? null : g.cues[cue] ? cue : g.cues['generic_' + action] ? 'generic_' + action : null;
}

export const played = [];   // 最近放过的, 给测试看
function play(audio, cue) {
  const from = now(), go = () => {
    if (!audio.ctx || !audio.levels.master || !audio.levels.interface) return;
    let c = cue, v = audio.recorded('items', c, 'interface', 1);
    if (!v && now() - from >= LATE) {   // 等不到了: 用同一件的另一条, 再没有就用 generic (一直留在内存里)
      const [, kind, action] = cue.match(/^(.*)_(\w+?)$/), generic = 'generic_' + (action === 'pickup' ? 'pickup' : 'drop');
      c = audio.recordings?.spare?.('items', [kind + '_drop', kind + '_pickup', generic]); v = c && audio.recorded('items', c, 'interface', 1);
    } else if (!v) return void setTimeout(go, 25);   // 还在载, 或 iOS 的音频刚被这次触摸唤醒
    if (v) { played.push(c); if (played.length > 60) played.shift(); }
  };
  go();
}
// items: 一件或一批 (全部拿取)。一批里同一种声音只放一次, 最多 FEW 种, 依次错开。离线端没有「全部拿取」, 逐件拿时一件一声
export function itemSound(items, action, audio = current()) {
  const cues = new Set();
  for (const it of [items].flat()) { const c = it && soundCue(audio, it.id, action); if (c) cues.add(c); }
  [...cues].slice(0, FEW).forEach((c, i) => i ? setTimeout(play, i * GAP, audio, c) : play(audio, c));
}
// 先载一批物品的拿起 / 放下声 (打开背包、准星对上地上的东西时), 一条一条来, 不和画面抢
export async function warmSounds(items, audio = current()) {
  const cues = new Set();
  for (const it of items) for (const a of ['pickup', 'drop', 'use']) { const c = it && soundCue(audio, it.id, a); if (c) cues.add(c); }
  for (const c of cues) await audio.recordings.clip(group(audio).cues[c][0]);
}
// 丢到地上: 枪和弹匣落地那一下, 按脚下的材质
export function landSound(item, at, listener, audio = current()) {
  const s = group(audio)?.settings.sounds[item.id], cue = s && s + '|' + audio.surfaceOf(at, at.map || listener?.map);
  if (!audio?.recordings?.meta?.groups.itemdrop?.cues[cue]) return;
  const from = now(), go = () => { if (!audio.impact(cue, at, listener, 1, 'itemdrop') && now() - from < LATE) setTimeout(go, 25); };
  audio.recordings.warm('itemdrop', cue); setTimeout(go, 120);
}
