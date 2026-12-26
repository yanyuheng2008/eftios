// botstock.js - 将要刷的人机先备好: 外观提前抽好排队 (和到点再抽是同一套抽法、同样的概率, 只是早抽几秒), 网格 / 贴图 / 枪提前载、提前传上显卡。
//   到点刷人时 characters.js 的 look() 先从队里拿 → 几何和贴图都现成, 当帧就能站出来。什么时候刷、在哪刷、刷几个、什么难度仍由导演 (spawns.js / raiders.js) 到点决定。
//   枪也一样: 整套配装 (botkit.js) 提前抽好排队, 那把改过的枪先拼好、贴图先传; 配装表没载到时照旧把几种固定的枪都载一遍
import * as THREE from '../lib/three.module.js';
import { resolveVariants } from './pcchars.js';
import { bossOf } from './bosses.js';
import { ITEMS } from './items.js';
import { MOBILE } from './platform.js';
import { TPGunParts } from './tpweapon.js';
import { hasKit, rollKit, setKitQueue } from './botkit.js';
// 配装表没载到时才用
export const SCAV_GUNS = ['ak74n', 'akm', 'aks74u', 'mp5', 'mosin', 'm3', 'pm', 'mp443', 'saiga12', 'sa58', 'vector9', 'avt40'];   // = ai.js BOT_WEAPONS (test_botstock.mjs 核对)
const KEEP = MOBILE ? 4 : 6;   // 队里留几个 Scav (导演一次刷一组, 一组一般 1–4 个)
const gunId = w => Array.isArray(w) ? w[0] : w;

export class BotStock {
  constructor(raid, primer) { this.R = raid; this.P = primer; this.lib = raid.chars; this.lib.stock = new Map(); this.guns = null; this.gunI = 0; this.loading = 0; this.t = 0; this.ghosts = new Set(); this.stats = { looks: 0, guns: 0 }; this.kits = null; if (hasKit('assault')) setKitQueue(this.kits = new Map()); }
  // 这一局还会刷谁: [外观种类, 要留几个]
  kinds() {
    const R = this.R, D = R.director, out = []; if (D) { const n = D.waves?.reduce((s, w) => s + w.count, 0) || 0, more = D.cfg?.periodic !== false && (R.t || 0) < (D.cfg?.stop || 0) ? KEEP : 0; if (n + more > 0) out.push(['scav', Math.min(KEEP, n + more)]); }
    const boss = {}; for (const r of R.raiders?.wait || []) { const n = Math.max(0, ...(r.amounts || [0])); for (const [role, k] of [[r.role, 1], [r.escort, n]]) { const l = role && k && bossOf(role).look; if (l && l !== 'killa') boss[l] = Math.min(KEEP, Math.max(boss[l] || 0, (role === r.escort && r.role === r.escort ? n + 1 : k))); } }
    out.push(...Object.entries(boss)); return out;
  }
  // 还会刷的人各要留几套配装: [角色, 几套]
  kitRoles() {
    const R = this.R, out = {}; for (const [k, n] of this.kinds()) if (k === 'scav') { out.assault = n; if (R.director.waves?.some(w => w.type === 'marksman') || R.director.cfg?.snipe?.length) out.marksman = 1; }
    for (const r of R.raiders?.wait || []) { const n = Math.max(0, ...(r.amounts || [0])); if (r.role) out[r.role] = Math.max(out[r.role] || 0, 1 + (r.escort === r.role ? n : 0)); if (r.escort && n && r.escort !== r.role) out[r.escort] = Math.max(out[r.escort] || 0, n); } return Object.entries(out).map(([k, n]) => [k, Math.min(KEEP, n)]);
  }
  // 这把枪的火焰节点和弹壳先建好 (fxwarm.js 看到弹壳多了会补画一遍), 不然第一枪现建
  fx(kit) { const F = this.R.effects, S = F?.shells; F?.setFor?.(kit.gun); for (const id of kit.mix) { const t = ITEMS[id]?.id, k = S?.data?.ammo[t] || S?.byCal?.[S.type?.[t]]; if (k) S.kind?.(k[0]); } }
  // 排着队的枪 (枪声也先载: raid.newBotGuns)
  weapons() { return this.kits ? [...this.kits.values()].flat().map(k => k.weapon) : []; }
  gunList() { const R = this.R, s = new Set(R.director ? SCAV_GUNS : []); for (const r of R.raiders?.wait || []) for (const role of [r.role, r.escort]) if (role) for (const w of bossOf(role).weapons || []) s.add(gunId(w)); return [...s].filter(k => ITEMS[k]?.mesh); }
  // 补一个外观 / 一把枪; all = 部署时一次补齐外观
  fill(all = false) {
    const S = this.lib.stock; for (const [kind, want] of this.kinds()) { let q = S.get(kind); if (!q) S.set(kind, q = []); while (q.length < want) { const l = this.lib.roll(kind); if (!l) break; q.push(l); this.person(l.parts); if (!all) return true; } }
    if (this.kits) { let fresh = false; if (all) for (const b of this.R.bots || []) if (b.kit) this.fx(b.kit); for (const [role, want] of this.kitRoles()) { let q = this.kits.get(role); if (!q) this.kits.set(role, q = []); while (q.length < want) { const k = rollKit(role); if (!k) break; q.push(k); fresh = true; this.fx(k); this.gun(k.gun.id, k.gun); if (!all) { this.R.newBotGuns?.(); return true; } } } if (fresh) this.R.newBotGuns?.(); return false; }
    this.guns ||= this.gunList(); do { if (this.gunI >= this.guns.length) return false; this.gun(this.guns[this.gunI++]); } while (all); return true;
  }
  step() { if (this.R.t - this.t < .4 || this.loading > 2 || this.P.jobs.length > 3) return; this.t = this.R.t; this.fill(); }
  // 不进场景的替身: 只用来排队上传 (远处那一级网格: 刷出来都在几十米外)
  ghost(root) { this.R.litModel?.(root); this.P.add(root, 1e4, () => this.ghosts.delete(root)); this.ghosts.add(root); }
  async person(parts) {
    this.loading++; this.stats.looks++; const L = this.lib; try {
      const root = new THREE.Group(); for (const [n, g] of await Promise.all(resolveVariants(L, parts).map(async n => [n, await L.geometry(n)]))) if (g) { const mats = (L.meta.meshes[n].mats || []).map(m => L.material(m)); root.add(new THREE.SkinnedMesh(g.lods[Math.min(2, g.lods.length - 1)], mats.length > 1 ? mats : mats[0])); }
      if (!this.off) this.ghost(root);
    } catch (e) { console.warn('bot stock', e); } finally { this.loading--; }
  }
  async gun(key, held = null) {
    this.loading++; this.stats.guns++; const I = this.R.items; try {
      const rec = held && I?.bots ? await I.bots.get(held) : await I?.model(key); if (!rec || this.off) return; const root = new THREE.Group(), mat = rec.mats.length === 1 ? rec.mats[0] : rec.mats; for (const l of [1, 2]) root.add(new THREE.Mesh(rec.lods[Math.min(l, rec.lods.length - 1)], mat)); this.ghost(root);
      await TPGunParts.preload(key, I, held);   // 换弹时枪上弹匣 / 枪机的动作文件和部件表
    } catch (e) { console.warn('gun stock', key, e); } finally { this.loading--; }
  }
  dispose() { this.off = true; setKitQueue(null); this.R.items?.bots?.clear(); this.ghosts.clear(); this.lib.stock = null; }
}
