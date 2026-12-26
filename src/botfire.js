// botfire.js - Bot 多久扣一次扳机 (ai.js 开火那一行用)。照离线端 GameAssembly.dll 的射击控制 + 各角色的 BotGlobalSettings.Shoot:
//  * 扣下 (0xe04ee0): 松手时刻 = 现在 + 按住时长; 单发档的按住时长 = FINGER_HOLD_SINGLE_SHOT (0x2de4b50), 全部角色都是 0.14 秒。
//  * 松手 (0x77d2b0 → 0x13f2160): 下次能扣 = 现在 + 等待 × Random.Range(0.5, 1.5)。等待 = WAIT_NEXT_SINGLE_SHOT (0x30761a0);
//    只有 marksman 这个角色 (Scav 狙击手) 换成 clamp(离目标几米 / MARKSMAN_DIST_SEK_COEF 44, LONG_MIN 0.8, LONG_MAX 3.3)。
//  * 所以单发间隔 = 0.14 + 等待 × (0.5–1.5), 但不会比枪本身快: 半自动看模板 SingleFireRate, 栓动 / 泵动看上膛动作放完要几秒。
//  * 四档难度 (easy / normal / hard / impossible) 的这几个数一样, 不随难度变。
//  * 松手那段还有「连着单发一阵再歇一下」(USE_SINGLE_SHOT_SERIES), 只有 hard 难度的感染者开着, 本作没有这种敌人, 不做。按住时长另乘这个 Bot 自己的难度系数, 这里当 1。
// 没做: 打完一枪重新瞄准要多久 (离线端瞄准那一套)。全自动枪的点射长短还是本作原来的。
import { RECOIL } from './recoil.js';

export const HOLD = .14, FAR = { coef: 44, min: .8, max: 3.3 };
// WAIT_NEXT_SINGLE_SHOT: <难度>_<角色>_BotGlobalSettings。没列的 (PMC、掠夺者、其余首领和护卫、邪教徒、Rogue) 都是 0.2
const WAIT = { assault: .3, marksman: .3, bossKojaniy: .1, followerKojaniy: .1, followerBirdEye: .1 };
export const waitOf = b => WAIT[b.role || (b.pmc || b.boss ? '' : 'assault')] ?? .2;

// 模板没有全自动档的枪 (M1A) 不许连发, 目录写了 auto 也不算; 固定机枪 (posts.js) 不在表里, 照自己的定义
export const fullAuto = def => !!def.auto && RECOIL.items[def.id]?.automatic !== false;
// 手动泵动 (目录里没有标记): 动作数据没下完 / 下载失败时靠它认, 不然会按模板 SingleFireRate 450 当半自动打
const PUMP = new Set(['ks23m', '5a7828548dc32e5a9c28b516', '5e870397991fd70db46995c8', '54491c4f4bdc2db1078b4568']);   // KS-23M、M870、590A1、MP-133
// 这把枪打完一发最快多久能打下一发 (秒)。gun = 离线端动作路线 (fpLib.gun): 栓动 / 泵动 = 开火 + 上膛那几段原速放完, 和玩家同一套 (raid.fpShot)
export function mechSecs(def, gun = null) {
  const s = RECOIL.items[def.id], steps = gun?.actions?.fire?.steps, bolt = gun?.boltAction || s?.bolt || def.boltAction || PUMP.has(def.key);
  if (bolt || steps?.[0]?.snd?.some(e => e[1].startsWith('Pump'))) { const t = steps?.length > (gun?.boltAction ? 1 : 0) ? steps.reduce((a, x) => a + (x.until - (x.at || 0)) / (x.sp || 1), 0) : 0; return t || (def.rpm < 90 ? 60 / def.rpm : 1.5); }
  return 60 / (s?.semi || def.semiRpm || def.rpm);
}
// 单发枪这一发到下一发隔几秒
export function shotGap(b, dist, gun = null, rng = Math.random) {
  const mech = mechSecs(b.weapon, gun);
  if (b.sight && dist > 50) return mech + .4 + rng() * 2.9;   // 狙击首领 (Zryachiy、护卫、Birdeye) 打远处: 本作原来的慢节奏, 保留 (离线端这一条只给 marksman, 他们用的是 0.1–0.2)
  const wait = b.marksman ? Math.min(FAR.max, Math.max(FAR.min, dist / FAR.coef)) : waitOf(b);
  return Math.max(mech, HOLD + wait * (.5 + rng()));
}
