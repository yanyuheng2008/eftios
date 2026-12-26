// ammoBlast.js - 会炸的弹药 (40x46 榴弹、AGS-30 的 VOG-30): 引信、爆炸、声音。伤害 / 破片 / 脑震荡和手雷同一套 (throwblast.explode)。
// 出处 = PC 离线端 GameAssembly.dll 1.0.6.5 (RVA) (反汇编看的):
//   0x3015010 (打中东西时): 先结算直接命中 (Damage 199); 弹药带 GrenaderComponent 且「出膛后过了多久」([弹丸 +0xf0], 0x612400 每步 += dt) ≥ FuzeArmTimeSec 才炸, 没到就只算直接命中
//     爆心 = 命中点 + 法线 × 0.08 米 (0x3015663); ShowHitEffectOnExplode 为假时不再另外出弹着点
//   0x675b30: 飞过 AmmoLifeTimeSec (榴弹 40 秒) 就没了, 不炸
//   画面 smallgrenade_expl 和 Grenade_new2 是同一套粒子 (同一个 BasicParticleSystemMediator), 声音是 agsBank: 10 米内 / 10–60 米 / 60 米外三层, 有屋顶用室内那套, 音量 .65
import { ITEMS } from './items.js';
import { hasRoof } from './audio.js';
import { explode } from './throwblast.js';

export const LIFT = .08, CUE = 'boom40', NEAR = 10, FAR = 60, specs = new Map();
const v3 = a => ({ x: a[0], y: a[1], z: a[2] });
// ballistics.json 里弹药的 boom 字段 (tools/export_ballistics.py) → throwblast 认的写法
export function blastSpec(id, boom, name) {
  let s = specs.get(id); if (s?.boom === boom) return s;
  s = { id, boom, arm: boom.arm, life: boom.life, short: name || ITEMS[id]?.short || ITEMS[id]?.name || '榴弹', sourceFields: { ThrowType: 'frag_grenade', ExplosionEffectType: 'Grenade_new2', Strength: boom.strength, MinExplosionDistance: boom.min, MaxExplosionDistance: boom.max,
    FragmentsCount: boom.frags, FragmentType: boom.frag, Contusion: v3(boom.contusion), Blindness: { x: 0, y: 0, z: 0 }, ArmorDistanceDistanceDamage: v3(boom.wear) } }; specs.set(id, s); return s;
}
// 打中东西时炸不炸: t = 出膛后过了多久 (秒)
export const armed = (spec, t) => !!spec && t >= spec.arm;
// 炸。hit = 命中 (point, normal?, dir, cover?), item = 哪把枪打的 (任务 / 击杀记它的)
export function detonate(R, spec, hit, item = null) {
  const d = hit.dir || { x: 0, y: -1, z: 0 }, n = hit.normal || (hit.blocked && !hit.cover ? { x: 0, y: 1, z: 0 } : { x: -d.x, y: -d.y, z: -d.z }), at = { x: hit.point.x + n.x * LIFT, y: hit.point.y + n.y * LIFT, z: hit.point.z + n.z * LIFT };
  const report = explode(R, spec, at, { item }); R.throws?.fx?.explosion(spec, at); boomSound(R, at); return report;
}
function boomSound(R, at) {
  const L = R.player, d = Math.hypot(at.x - L.x, at.y - L.y, at.z - L.z), cue = CUE + (d <= NEAR ? '' : d <= FAR ? 'Far' : 'Distant') + (hasRoof(at, R.map) ? 'Room' : '');
  R.audio?.impact?.(cue, { ...at, map: R.map }, L, 1, 'throw');
}
// 拿着会炸的枪时先把爆炸声解好 (不常驻)
export function warmBlast(R, boom) { const A = R.audio?.recordings; if (boom && A?.index) Promise.resolve(A.index()).then(() => { for (const c of ['', 'Far', 'Distant', 'Room', 'FarRoom', 'DistantRoom']) A.warm?.('throw', CUE + c); }).catch(() => {}); }
