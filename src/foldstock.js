// foldstock.js - 折叠 / 展开枪托 (离线端 FoldStock, 默认 Alt+L)。
//   能不能折: 枪身或者枪托件的模板 Foldable (59 件); 枪身写了 FoldedSlot 的, 那个槽里要有东西, 而且那一串里没有标了 BlocksFolding 的件 (固定枪托、缓冲管, noFold)。状态存在带 Foldable 的那件上 (item.folded)
//   折着时: 后坐修正不算 FoldedSlot 下面那些件 (0x40a09b0, analysis/workbench/eft/RULES.md); 占格少一截 (那个槽撑出来的格子不算, 再减 SizeReduceRight)
//   画面: 折好的样子 = 动作族里 stock_folded 那一帧的枪托骨骼, 平时盖在动作上; 折 / 展的动作和声音照离线端 (assets/fpanim/fold/)
import { EQUIP, walkItem, tplOf } from './equipData.js';
// → {item 带 Foldable 的那件, slot 折的是它的哪个槽 (null = 自己整个), cut 少几格} | null
export function foldable(weapon) {
  for (const [it] of walkItem(weapon)) { const f = EQUIP.fold[tplOf(it.id)]; if (!f || f[0] && !it.mods?.[f[0]]) continue; let ok = true; for (const [c] of walkItem(f[0] ? it.mods[f[0]] : it)) if (c !== it && EQUIP.noFold.includes(tplOf(c.id))) ok = false; if (ok) return { item: it, slot: f[0], cut: f[1] }; }
  return null;
}
// 用哪一套动作: 同一族里枪托自己另有一套的 (乌兹 6 型) → 族名 + '#1', 片段名尾巴也是 '#1'
export function foldSet(weapon, fam) { for (const [it] of walkItem(weapon)) if (EQUIP.foldAlt[tplOf(it.id)] && EQUIP.folds[fam + '#1']) return '#1'; return ''; }
// 树里有没有哪件标着折着: 算占格一次开包要问几千次, 没折过的枪不走下面那趟全查
export const marked = item => { if (item?.folded) return true; const M = item?.mods; if (M) for (const k in M) if (marked(M[k])) return true; return false; };
export const isFolded = weapon => marked(weapon) && !!foldable(weapon)?.item.folded;
// 折着时不算进后坐的件 (整棵子树); 自己就是枪托件的 (TOZ-106、SV-98 的枪托) 连自己
export function foldedOut(weapon) {
  const f = marked(weapon) ? foldable(weapon) : null, out = new Set(); if (!f?.item.folded) return out; const root = f.slot ? f.item.mods[f.slot] : f.item === weapon ? null : f.item;
  if (root) for (const [it] of walkItem(root)) out.add(it); return out;
}
// size: itemSize.js 的 sizeOf。折着的大小 = 拿掉那个槽再量一遍, 宽再减 SizeReduceRight (最少留 1 格)
export function foldedSize(weapon, size) {
  const f = foldable(weapon); if (!f?.item.folded) return size(weapon);
  const drop = it => { if (it === f.item && f.slot) { const { [f.slot]: _, ...mods } = it.mods; it = { ...it, mods }; } return it.mods ? { ...it, mods: Object.fromEntries(Object.entries(it.mods).map(([k, c]) => [k, drop(c)])) } : it; };
  const [w, h] = size(drop(weapon)); return [Math.max(1, w - f.cut), h];
}

// ---------- 第一人称 ----------
// 折好的姿势盖在活动部件上: FPParts 里那几根骨骼改成「不跟动作, 用固定的局部变换」; 正在播折叠动作时还给动作
export class FoldPose {
  // A = raid.fpa ({data, parts}); data = 动作族 FPAData (折叠片段已并进去); bones = 折好后相对待机动了的骨骼名
  constructor(parts, data, bones, set = '') {
    this.parts = parts; this.on = false; this.keep = []; const P = new Float32Array(data.nb * 3), Q = new Float32Array(data.nb * 4), c = data.clips['folded' + set]; if (!parts || !c) return;
    data.sample(c, 0, false, P, Q); parts.fakp(P, Q);
    for (const b of bones) { const i = parts.names.indexOf(b); if (i <= 0 || parts.k[i] < 0) continue; const f = parts.F[i], p = parts.F[parts.par[i]], q = p.q.clone().invert(); this.keep.push({ i, k: parts.k[i], was: parts.local[i], at: { p: f.p.clone().sub(p.p).applyQuaternion(q), q: q.multiply(f.q) } }); }
  }
  set(on) { if (on === this.on) return; this.on = on; for (const e of this.keep) { this.parts.k[e.i] = on ? -1 : e.k; this.parts.local[e.i] = on ? e.at : e.was; } }
}
export class FoldAnims {
  constructor(base = './assets/fpanim') { this.base = base; this.files = new Map(); }
  // 把折叠片段并进这一族已经载好的 FPAData (骨骼表相同)。片段名 fold / unfold / folded
  async merge(fam, data, FPAData) {
    const m = EQUIP.folds[fam]; if (!m || !data) return null; if (data.clips['folded' + (fam.endsWith('#1') ? '#1' : '')]) return m;
    if (!this.files.has(fam)) this.files.set(fam, fetch(`${this.base}/${m.file}`).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null)); const b = await this.files.get(fam); if (!b) { this.files.delete(fam); return null; }
    const add = new FPAData(b); if (add.nb !== data.nb || add.bones.some((n, i) => n !== data.bones[i])) { console.warn('折叠动作和', fam, '的骨骼表对不上, 重跑 export_fold_anims.py'); return null; }
    for (const [n, c] of Object.entries(add.clips)) data.clips[n] ||= c; return m;
  }
}
