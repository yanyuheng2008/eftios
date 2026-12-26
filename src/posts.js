// posts.js - 守位的敌人: 污水处理厂的 Rogue 上固定机枪 / 榴弹发射器, 灯塔岛的 Zryachiy 和两名护卫蹲各自的位置
// 数据: maps/<图>/hazards.json 的 guns (StationaryWeapon + AI_StationaryPositions 的站位) 和 watch (AIPlaceInfoLogicZryachiy 的八块区), tools/export_hazards.py。
//  * Rogue (exUsec): 25 米内有空着的固定武器就上去 (STATIONARY_WEAPON_MAX_DIST_TO_USE 25), 目标在转动范围里用它打, 出了范围换回自己的枪; 不追人, 打完回原位。
//    AGS 按一下 0.3 秒 (2 发), 隔 1 秒 (FINGER_HOLD / WAIT_NEXT_STATIONARY_GRENADE)。
//  * Zryachiy: 首领蹲 Boss 区, 护卫蹲 Follower1 / 2 区。玩家走进攻击区 (桥和岛) 才开火, 看区里只转过去盯着; 身上带着数字解码器就不打。打了他们照样翻脸。
// bot.post = {x, y, z, poly, yaw, arc 弧度 (左右各多少), gun?}, ai.js 见到它就不巡逻、不追。
import { Quaternion } from '../lib/three.module.js';
import { boxAt } from './hazards.js';
const D2R = Math.PI / 180, turn = a => Math.atan2(Math.sin(a), Math.cos(a));
// 弹药 / 枪的数值: 离线端模板 5cdeb229… (NSV 12.7×108) + 5cde8864…, 5d52cc5b… (AGS-30) + 5d70e500… (VOG-30)
const ROUND = { speed: 818, mass: .0483, diameter: .01301, bc: .623, damage: 182, penetration: 88, armorDamage: .88, tracer: true, pellets: 1, spread: 0, coi: .15, acc: 1, arf: 1 };
export const GUNS = {
  '5d319c3748f0354602135916': { key: 'utes', id: '5cdeb229d7f00c000e7ce174', name: 'NSV「山崖」12.7×108 重机枪', short: 'NSV', auto: true, rpm: 650, mag: 100, emptyReloadSec: 8, reloadSec: 8, round: ROUND, up: .15, falloff: 95 },
  '5d7296aea4b93651e424b443': { key: 'ags', id: '5d52cc5ba4b9367408500062', name: 'AGS-30 30×29 榴弹发射器', short: 'AGS-30', auto: true, rpm: 425, mag: 30, emptyReloadSec: 8, reloadSec: 8, grenade: { speed: 185, near: 4, far: 10, dmg: 100 }, burst: 2, wait: 1, min: 25, falloff: 120 },
};
// Unity 欧拉角朝向 → 本作 yaw (前 = (−sin, −cos))
export const yawOf = deg => turn(Math.PI - deg * D2R);
const role = b => b.role || '';

// 开局刷完首领后调一次: 给 Rogue 分固定武器, 给 Zryachiy 一伙定位置
export function manPosts(raid, data = raid.map.hazards) {
  if (!data) return []; const M = raid.map, out = [], taken = new Set();
  const guns = (data.guns || []).filter(g => g.seat && g.yaw != null && GUNS[g.id]).map(g => ({ ...g, def: GUNS[g.id], at: seatAt(M, g.seat) })).filter(g => g.at);
  for (const b of raid.bots) {
    if (role(b) !== 'exUsec' || b.post) continue; let best = null, bd = 25;
    for (const g of guns) { if (taken.has(g)) continue; const d = Math.hypot(g.at.x - b.x, (g.at.y - b.y) * 2, g.at.z - b.z); if (d < bd) { bd = d; best = g; } }
    if (best) { taken.add(best); out.push(place(b, best.at, yawOf(best.yaw), best.sweep[1] * D2R, best)); }
  }
  const area = n => (data.watch || []).find(w => w.name === n), spots = { bossZryachiy: [area('Boss')], followerZryachiy: [area('Follower1'), area('Follower2')] }, view = (data.watch || []).find(w => w.f[1] && !w.f[0]);
  for (const b of raid.bots) { const L = spots[role(b)]; if (!L?.length || !view) continue; const w = L.length > 1 ? L.shift() : L[0], at = w && perch(M, w.box); if (at) out.push(place(b, at, Math.atan2(at.x - view.box[0], at.z - view.box[2]), 40 * D2R)); }
  return out;
}
// 站位旁边能站的面: 同一层 (上下 1 米), 先要主块 (岗亭屋顶也在 2.5 米里, 不能挑到上面去)
function seatAt(M, s) { const N = M.nav; let b = null, bd = 1e9; for (let q = 0; q < N.n; q++) { if (N.low?.[q] || Math.abs(N.cy[q] - s[1]) > 1) continue; const d = Math.hypot(N.cx[q] - s[0], N.cz[q] - s[2]) + (N.comp[q] === N.main ? 0 : 2); if (d < bd && d < 4) { bd = d; b = { x: N.cx[q], y: N.cy[q], z: N.cz[q], poly: q }; } } return b; }
function place(b, at, yaw, arc, gun = null) {
  b.post = { x: at.x, y: at.y, z: at.z, poly: at.poly, yaw, arc, gun }; b.x = at.x; b.y = at.y; b.z = at.z; b.poly = at.poly; b.yaw = yaw; b.px = b.x; b.pz = b.z; b.syncMesh?.();
  if (gun) { b.sight = 180; b.own = null; const S = b.map?.stationary, g = S?.guns.find(g => Math.hypot(g.op[0] - gun.seat[0], g.op[2] - gun.seat[2]) < 1); if (g) { b.post.rigs = S; b.post.rig = g; g.bot = b; } } return b;
}
// 区里能站的最高的一块面 (岩石顶 / 观察台)
function perch(M, box) { const N = M.nav; let b = null, by = -1e9; for (let q = 0; q < N.n; q++) { if (N.low?.[q] > 0 || !boxAt(box, N.cx[q], N.cy[q] + .5, N.cz[q])) continue; const s = N.cy[q] - Math.hypot(N.cx[q] - box[0], N.cz[q] - box[2]) * .15; if (s > by) { by = s; b = { x: N.cx[q], y: N.cy[q], z: N.cz[q], poly: q }; } } return b; }

// 看区 / 攻击区: 2 = 开打, 1 = 盯着, 0 = 不理
export function guarded(raid, p) {
  const H = raid.hazards, W = raid.map.hazards?.watch; if (!W) return 2; if (H?.cleared) return 0; let r = 0;
  for (const w of W) if ((w.f[0] || w.f[1] || w.f[2] || w.f[3]) && boxAt(w.box, p.x, p.y + 1, p.z)) { if (w.f[1]) return 2; r = 1; } return r;
}
// 没事的时候: 走回位置, 左右慢慢扫视
export function stand(b, dt, spd) {
  const P = b.post, d = Math.hypot(P.x - b.x, P.z - b.z);
  if (d > 1.3 || Math.abs(P.y - b.y) > 1.5) { if (!b.path || b.pathI >= b.path.length) { if ((b.pathWait || 0) <= 0) b.setPathTo(P, true); } if (b.path) b.followPath(dt, spd); return; }
  b.path = null; b.scan = (b.scan ?? b.id) + dt; const want = P.yaw + Math.sin(b.scan * .45) * P.arc * .7; b.yaw += turn(want - b.yaw) * Math.min(1, dt * 1.8);
}
// 固定武器打得着吗: 人在位置上、目标在左右和俯仰范围里、榴弹不打脸前
export function inSector(b, p, dist) {
  const P = b.post, g = P?.gun; if (!g || Math.hypot(P.x - b.x, P.z - b.z) > 1.8 || dist < (g.def.min || 4)) return false;
  const y = turn(Math.atan2(b.x - p.x, b.z - p.z) - P.yaw), up = Math.atan2(p.y + 1 - g.p[1], dist) / D2R; return Math.abs(y) <= P.arc && up >= g.pitch[0] - 2 && up <= g.pitch[1] + 2;
}
// 换上 / 换下固定武器 (两边的余弹各记各的)
export function mount(b, on) {
  if (!!b.own === on) return; if (on) { b.own = { weapon: b.weapon, loaded: b.loaded, reload: b.reload }; const s = b.post.belt; b.weapon = b.post.gun.def; b.loaded = s ? s.loaded : b.weapon.mag; b.reload = s ? s.reload : 0; b.reloadSounds = null; b.burst = 0; b.cool = Math.max(b.cool, .35); }
  else { b.post.belt = { loaded: b.loaded, reload: b.reload }; Object.assign(b, b.own); b.reloadSounds = null; b.own = null; }
}
// 枪身跟着目标转 (stationary.js 那件会转的模型; 玩家正在用就不动)
export function track(b, p, dt = .1) {
  const g = b.post.rig, S = b.post.rigs; if (!g || S.using === g) return; const k = Math.min(1, dt * 5), y = Math.atan2(g.pv.x - p.x, g.pv.z - p.z), d = Math.hypot(p.x - g.pv.x, p.z - g.pv.z) || 1, v = Math.atan2(p.y + 1.1 - g.pv.y, d);
  g.yaw += turn(y - g.yaw) * k; g.pitch += (Math.max(-g.down, Math.min(g.up, v)) - g.pitch) * k; S.pose(g);
}
// 枪口位置
export function muzzleOf(b) { const g = b.post.rig, S = b.post.rigs; return g ? g.muz0.clone().applyQuaternion(S.turn(g, g.pitch, g.q ||= new Quaternion())).add(g.pv) : null; }
// AGS 一发: 散布随距离涨, 弹道高低换算成飞行时间, 落在能站的面上
export function lob(raid, b, p, hit) {
  const g = b.weapon.grenade, d = Math.hypot(p.x - b.x, p.z - b.z), e = (hit ? 1.5 : 5) + d * .02, a = Math.random() * 6.28, r = Math.sqrt(Math.random()) * e, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r, l = raid.map.locate(x, z, p.y, 4);
  raid.audio.shot(b.weapon, b, raid.player); raid.hazards?.grenade({ x, y: (l?.y ?? p.y) + .1, z }, d / g.speed * 1.12 + .05, { near: g.near, far: g.far, dmg: g.dmg, by: b });
}
