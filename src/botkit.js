// botkit.js - Bot 的配装: 拿哪把枪、怎么改、装什么弹、带几个弹匣。数据 assets/characters/botkits.json (tools/build_bot_kits.mjs, 来源写在那里)
//   抽样类 (首领 / 护卫 / 掠夺者 / Rogue / 邪教徒): 15 份真实配装里等权抽一整份; SPT 类 (Scav / Scav 狙击手 / PMC / Zryachiy 护卫): 按权重抽枪, 再从事先配好的几种改法里抽
//   手里画的、开火用的弹和属性、尸体上搜出来的是同一件物品 (kit.gun)。数据没载到时 rollKit 返回 null, 各处照旧走原来的武器表
import { ITEMS, makeItem } from './items.js';
import { MAG, fromTree, capacity, feed, ammoFor } from './itemTree.js';
import { gunStats } from './gunstats.js';
let D = null, loading = null, queue = null;   // queue: botstock.js 提前配好、枪已经载好的, 到点先用它
export const setBotKits = d => { D = d; };
export const loadBotKits = (url = './assets/characters/botkits.json') => loading ||= fetch(url).then(r => { if (!r.ok) throw Error(r.status); return r.json(); }).then(setBotKits).catch(e => { loading = null; console.warn('bot kits', e); });
export const kitsReady = () => !!D;
export const setKitQueue = q => { queue = q; };
const table = role => { let r = D?.roles[role]; if (typeof r === 'string') r = D.roles[r]; return r || null; };
export const hasKit = role => !!table(role);
const pick = (list, at, rng) => { let s = 0; for (const e of list) s += e[at]; let r = rng() * s; for (const e of list) { r -= e[at]; if (r < 0) return e; } return list[list.length - 1]; };
const unpack = t => Object.fromEntries(t.map(([s, p, sub]) => [D.slots[s], [D.parts[p], sub ? unpack(sub) : {}]]));
const stripes = (ids, cap) => { const n = ids.length, out = []; for (let i = 0, a = 0; i < n; i++) { const b = Math.round(cap * (i + 1) / n); if (b > a) out.push([ids[i], b - a]); a = b; } return out; };
// 弹匣里装的几种弹: 抽样只写了有哪几种、没写各几发, 平分成几段
function fillRounds(item, ids, n = Infinity) {
  const f = feed(item), cap = capacity(item); if (!f || !cap) return; f.rounds = []; let left = Math.min(n, cap); for (const [id, c] of stripes(ids, cap)) { const k = Math.min(c, left); if (k > 0) f.rounds.push(makeItem(id, k)); left -= k; }
}
const defaultAmmo = gun => ammoFor(ITEMS[gun.id].ammo)?.key;
function makeGun(ix, ammo) { const [g, tree] = D.builds[ix], gun = fromTree(D.guns[g], unpack(tree)); gun.dur = ITEMS[gun.id].dur ?? 100; if (!ammo.length) { const a = defaultAmmo(gun); if (a) ammo = [a]; } if (ammo.length) fillRounds(gun, ammo); return { gun, ammo }; }
// SPT 类: 这把枪能用的弹里按权重抽一种
function rollAmmo(R, ix, rng) { const [g, tree] = D.builds[ix], key = D.guns[g], mag = tree.find(t => D.slots[t[0]] === MAG), types = ITEMS[key].ammo ? [ITEMS[key].ammo] : ITEMS[mag && D.parts[mag[1]]]?.types || []; for (const t of types) { const l = R.ammo[t]; if (l?.length) return [D.ammo[pick(l, 1, rng)[0]]]; } return []; }
function rollGun(R, slot, rng) { const l = R.guns[slot]; if (!l?.length) return null; const row = pick(l, 0, rng), ix = row[1 + Math.floor(rng() * (row.length - 1))]; return makeGun(ix, rollAmmo(R, ix, rng)); }
const loose = (id, n) => { const out = [], max = ITEMS[id].stack || 60; while (n > 0) { const k = Math.min(max, n); out.push(makeItem(id, k)); n -= k; } return out; };

export class BotKit {
  constructor(role, p, s, h, spares) {
    this.role = role; this.gun = p.gun; this.mix = p.ammo; this.secondary = s?.gun || null; this.holster = h?.gun || null; this.spares = spares; this.cap = capacity(p.gun);
    // 枪的定义: 原定义打底, 弹匣容量按装着的那只; held = 手里那把真的物品 (枪模、枪口火焰、枪声按它的配件来)
    const w = this.weapon = Object.create(ITEMS[p.gun.id]); w.mag = this.cap; w.held = p.gun;
  }
  // 弹匣里还剩 n 发时最上面那发是哪种
  roundAt(n) { const m = this.mix; return m.length ? ITEMS[m[Math.max(0, Math.min(m.length - 1, Math.ceil(n * m.length / this.cap) - 1))]] : null; }
  get stats() { return this._stats ||= gunStats(this.gun, { ammo: ITEMS[this.mix.at(-1)] }); }
  // 死的时候身上的枪弹: 枪里剩几发就是几发; 换过几次弹就少几个备弹匣 (先用和枪上同一种的)
  loot(loaded, reloads = 0) {
    fillRounds(this.gun, this.mix, Math.max(0, loaded)); let l = [...this.spares]; const mag = this.gun.mods?.[MAG]?.id;
    for (let i = 0; i < reloads; i++) { let k = l.findIndex(x => mag && x.id === mag); if (k < 0) k = l.findIndex(x => mag ? ITEMS[this.gun.id].mounts?.[MAG]?.allow.includes(x.id) : this.mix.includes(x.id)); if (k < 0) break; if (ITEMS[l[k].id].cat === 'ammo' && l[k].count > this.cap) l[k].count -= this.cap; else l.splice(k, 1); }
    return [this.gun, this.secondary, this.holster, ...l].filter(Boolean);
  }
}
export function rollKit(role, rng = Math.random) {
  const R = table(role); if (!R) return null;
  if (R.kits) {
    const k = R.kits[Math.floor(rng() * R.kits.length)], gun = r => r && makeGun(r[0], r.slice(1).map(i => D.ammo[i])), p = gun(k.p), out = [];
    for (const [m, ...am] of k.m || []) { const ids = am.map(i => D.ammo[i]); if (m < 0) out.push(...loose(ids[0], Math.min(capacity(p.gun), ITEMS[ids[0]].stack || 60))); else { const mag = makeItem(D.parts[m]); fillRounds(mag, ids); out.push(mag); } }
    return new BotKit(role, p, gun(k.s), gun(k.h), out);
  }
  // SPT BotInventoryGenerator: 没掷中主枪的一定拿手枪; 掷中了才再掷背枪和手枪
  const hit = v => rng() * 100 < v, main = hit(R.chance.p) || !R.guns.h; let p = main ? rollGun(R, 'p', rng) : rollGun(R, 'h', rng); const s = main && hit(R.chance.s) ? rollGun(R, 's', rng) : null, h = main && hit(R.chance.h) ? rollGun(R, 'h', rng) : null, out = [];
  // 备弹匣 (SPT generation.items.magazines): 和枪上同一种; 管状 / 内置弹仓的给散弹, 数量 = 个数 × 容量
  for (const g of [p, s, h]) { if (!g) continue; const n = pick(R.mags, 1, rng)[0], mag = g.gun.mods?.[MAG]?.id; if (mag && !ITEMS[mag].internal) for (let i = 0; i < n; i++) { const m = makeItem(mag); fillRounds(m, g.ammo); out.push(m); } else if (g.ammo.length) out.push(...loose(g.ammo[0], n * capacity(g.gun))); }
  return new BotKit(role, p, s, h, out);
}
// 刷人时用: 队里有提前备好的先拿
export const takeKit = (role, rng = Math.random) => (rng === Math.random && queue?.get(role)?.shift()) || rollKit(role, rng);
