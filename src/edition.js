// edition.js - 游戏版本 (离线端按购买的版本给不同的开局)。本作一律按最高档「The Unheard」(蓝边) 给, 旧档读档时也升上来 (任务 42)。
//   版本          仓库      安全箱           口袋                      出处: 客户端 1.0.6.5 TestItemTemplates 的仓库 / 安全箱 / 口袋模板 + SPT 档案模板 (哪一版配哪个)
//   标准版        10×30     Alpha 2×2        1×1 四格
//   Left Behind   10×40     Alpha 2×2        1×1 四格
//   预备逃脱      10×50     Beta 3×2         1×1 四格
//   黑边 EOD      10×68     Gamma 3×3        1×1 四格
//   蓝边 Unheard  10×72     Gamma 3×3        1×1、1×2、1×2、1×1        ← 用这个。俄方 / 美方只差起始物资
// 三个特殊装备槽每一版都有。口袋和安全箱的格子在 inventory.js 的 Loadout 里 (读旧档时自动换), 这里管仓库大小和起始物资。
import { ITEMS, makeItem } from './items.js';
import { renew } from './gearMods.js';
import { containerGrid } from './inventory.js';
import { areaOf as area } from './itemSize.js';
import { AREA, HIDEOUT, stashLevelFor } from './hideout.js';
import { EDITION_KIT } from './editionKit.js';

export const EDITION = Object.freeze({ id: 'unheard', name: 'The Unheard', cols: 10, rows: 72 });
const FLAG = 'unheardKit';   // profile.gifts 里的标记: 起始物资发过了

// 仓库升到这一档: 只变大不变小, 坐标不动。藏身处「仓库」这个区域跟着到顶级 (离线端高档版本开局就是 4 级), 正在建的那一级也算建好
export function applyEdition(p) {
  let changed = false;
  if (p.stash.h < EDITION.rows) { p.stash.h = EDITION.rows; changed = true; }
  const area = p.hideout?.areas?.[AREA.STASH], top = HIDEOUT.byType[AREA.STASH] && stashLevelFor(EDITION.rows);
  if (area && top && area.level < top) { Object.assign(area, { level: top, build: null, ready: false }); changed = true; }
  return changed;
}

const BOXES = ['59fb023c86f7746d0d4b423c', '5aafbde786f774389d0cbc0f', '5b7c710788a4506dec015957'];   // 自带的武器箱、弹药箱、幸运 Scav 垃圾箱
// 旧版 profile_unheard 与 5.0 Unheard 模板共同列出的臂带。只随原礼包发一次。
const UNHEARD_ARMS = ['660312cc4d6cdfa6f500c703'];
export function editionItems(side, edition = EDITION.id) {
  const out = [];
  const kit = EDITION_KIT[side === 'BEAR' ? 'bear' : 'usec'];
  const arms = edition === 'unheard' && (side === 'BEAR' || side === 'USEC')
    ? UNHEARD_ARMS.filter(id => !kit.some(([k]) => k === id)).map(id => [id, 1]) : [];
  for (const [id, n] of [...kit, ...arms]) {
    const d = ITEMS[id]; if (!d) continue;
    for (let left = n; left > 0; left -= d.stack || 1) { const it = makeItem(id, Math.min(left, d.stack || 1)); renew(it); if (d.cat === 'weapon') it.loaded = d.mag; out.push(it); }
  }
  // 能装的先装进自带的箱子, 再装进自带的背包, 省仓库格子 (全摊开要 400 格)。现金直接摆出来, 商人和界面顶上的余额照样算
  const cat = it => ITEMS[it.id].cat, bags = out.filter(it => cat(it) === 'backpack').sort((a, b) => ITEMS[b.id].gw * ITEMS[b.id].gh - ITEMS[a.id].gw * ITEMS[a.id].gh);
  const boxes = [...BOXES.map(id => out.find(it => it.id === id)).filter(Boolean), ...bags], rest = out.filter(it => !boxes.includes(it)).sort((a, b) => area(b) - area(a));
  const loose = rest.filter(it => cat(it) === 'money' || !boxes.some(b => containerGrid(b).add(it))); return [...boxes, ...loose];
}
// 起始物资按阵营给, 所以等选完阵营再发 (和自带的刀一样, main.js)。只发一次; 仓库放不下的进整理台, 不丢
export function grantEdition(p, send = items => p.stash.receiveScav(items)) {   // send: 旧档补发时改成发到消息里 (main.js)
  if (p.gifts?.[FLAG] || p.side === null) return null;
  const r = send(editionItems(p.side, p.edition ?? EDITION.id)); p.gifts = { ...p.gifts, [FLAG]: Date.now() }; return r;
}
export const editionText = r => `按最高档「${EDITION.name}」补齐了：仓库 ${EDITION.cols}×${EDITION.rows}、Gamma 安全箱 3×3、扩大口袋和多出来的起始物资` + (r?.mail ? '，物资在「消息」里领' : '') + (r?.pending ? `（${r.pending} 件放不下，在整理台里）` : '') + '。';
