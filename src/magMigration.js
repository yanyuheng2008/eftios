// magMigration.js - 旧存档: 默认弹匣 2026-12-23 改成离线端的 (tools/gun_mags.py) 以后, 读档时要做的三件事。每次读档都跑, 已经改过的不会再变 (幂等), 子弹一发不丢。
//   ① 两只本作自己拼的弹匣换成离线端真有的: SPEAR 50 发 (离线端没有这东西) → Lancer L7AWM 20 发; AA-12 弹鼓 → 模板 6709133f… (同一只, 只是以前没认到)。
//      按文字换, 所以物品、跳蚤挂单、愿望单、改枪预设、转生备份里都一样有效。
//   ② 弹匣 / 弹仓里比容量多的子弹 (上面 50 → 20 发的) 从最底下拿出来, 由读档方放回仓库; 上面先打出去的那些不动。
//   ③ 更早的旧枪没有配件树, 只记着「装了几发」: 按它当时的出厂弹匣补上, 不换成现在的小弹匣。已经装着大弹匣的枪原样不动。
import { ITEMS, makeItem } from './items.js';
import { MAG, ammoFor, markRaid, restoreItem } from './itemTree.js';

export const RENAMED = { mag_spear_50: '65293c38fc460e50a509cb25', mag_aa12_20: '6709133fa532466d5403fb7c' };
// 改之前的出厂弹匣
export const OLD_STOCK = { mp153: '55d484b44bdc2d1d4e8b456d', asval: '5a9e81fba2750c00164f6b11', ash12: '5caf1109ae9215753c44119f', m1a: '5aaf8a0be5b5b00015693243', m3: '625ff2eb9f5537057932257d', mdr762: '65293c7a17e14363030ad308',
  mp7a2: '5ba26586d4351e44f824b340', sa58: '5b7bef5d5acfc43bca7067a3', spear: RENAMED.mag_spear_50, vector9: '630767c37d50ff5e8a1ea71a', aa12: RENAMED.mag_aa12_20 };
const NAMES = new RegExp('"(' + Object.keys(RENAMED).join('|') + ')"', 'g');
export const renameMags = text => text.replace(NAMES, (_, k) => '"' + RENAMED[k] + '"');

// o = 存档文字 (先过 renameMags) 解出来的对象, 就地改。返回 {extra: 退出来的子弹 (物品), rounds: 几发}
export function fixMags(o) {
  const out = new Map(); let rounds = 0;
  const back = (id, n, fir) => { rounds += n; const k = id + (fir ? '|1' : ''), r = out.get(k); if (r) r.n += n; else out.set(k, { id, n, fir }); };
  const fix = it => {
    const d = ITEMS[it.id]; if (!d) return;
    const old = OLD_STOCK[it.id], cap = d.mag;
    if (d.build && old && !it.mods && 'uid' in it) {
      const mag = makeItem(old), full = restoreItem({ id: it.id, foundInRaid: it.foundInRaid }); if (it.foundInRaid) markRaid(mag);
      it.mods = JSON.parse(JSON.stringify({ ...full.mods, [MAG]: mag }));
      const n = Math.floor(it.loaded) || 0, room = ITEMS[old].mag, ammo = ammoFor(d.ammo); if (n > room && ammo) { back(ammo.key, n - room, it.foundInRaid); it.loaded = room; }
    }
    if (!Array.isArray(it.rounds) || !(cap > 0)) return;
    let room = cap; const keep = [];
    for (const r of it.rounds.slice().reverse()) {   // 最后一叠先打
      const n = Math.max(0, Math.min(room, r.count)); if (r.count > n && ITEMS[r.id]) { back(r.id, r.count - n, r.foundInRaid); r.count = n; } room -= r.count; if (r.count > 0) keep.unshift(r);
    }
    if (keep.length !== it.rounds.length) it.rounds = keep;
  };
  const walk = v => { if (!v || typeof v !== 'object') return; if (typeof v.id === 'string') fix(v); for (const k in v) walk(v[k]); };
  walk(o);
  const extra = []; for (const { id, n, fir } of out.values()) for (let left = n, size = ITEMS[id].stack || 1; left > 0; left -= size) { const it = makeItem(id, Math.min(left, size)); if (fir) it.foundInRaid = true; extra.push(it); }
  return { extra, rounds };
}

// 2026-12-23: AS VAL / VSS 出厂就带护木, 而且是必需槽 (tools/add_val_guard.py)。以前的枪没有这件, 不补就变成「缺关键部件」不能带进局。只补一次 (存档 gifts.valGuard 记着), 之后自己拆掉的不再补
export const GUARDS = { asval: '651178336cad06c37c049eb4', '57838ad32459774a17445cd2': '6565bb7eb4b12a56eb04b084' };
export function fixGuards(o) {
  let n = 0; const walk = v => { if (!v || typeof v !== 'object') return; const hg = typeof v.id === 'string' && GUARDS[v.id]; if (hg && v.mods && !v.mods.mod_handguard && ITEMS[hg]) { const g = makeItem(hg); if (v.foundInRaid) markRaid(g); v.mods.mod_handguard = JSON.parse(JSON.stringify(g)); n++; } for (const k in v) walk(v[k]); };
  walk(o); return n;
}
// 改枪预设: 同样补上
export const guardTree = (gun, tree) => GUARDS[gun] && tree && !tree.mod_handguard ? { ...tree, mod_handguard: [GUARDS[gun], {}] } : tree;
