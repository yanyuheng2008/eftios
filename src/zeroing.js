// zeroing.js - 归零距离 (离线端键位 OpticCalibrationSwitchUp / Down, 默认 PageUp / PageDown)。
// 每个瞄准点有自己的一串距离 (模板 CalibrationDistances, 一把枪上几个瞄具各记各的); 只有一档的和没装瞄具的 (枪身 IronSightRange) 调不了。
// 选中的档存在那件瞄具物品上 (item.zero = [每个瞄准点第几档]), 跟着瞄具走, 存档带得走。出弹方向照旧按这个距离解 (ballistics.solveAim, 离线端 0xe043a0): 分划不动, 弹着点动。
import { EQUIP } from './equipData.js';
import { zeroRange } from './recoil.js';
// mount = weaponRig 装配结果 (raid.fpa.mount): sightTid 瞄具模板, sightAt 瞄具上第几个瞄准点, nodes 每件配件
export const zeroList = (tid, at = 0) => { const z = EQUIP.zero[tid]; return z?.[at] ?? z?.[0] ?? null; };
export const sightItem = mount => mount?.nodes?.find(n => n.tid === mount.sightTid)?.item || null;
export function zeroNow(def, mount) {
  const tid = mount?.sightTid, at = mount?.sightAt || 0, L = zeroList(tid, at); if (!L) return zeroRange(def, tid, at);
  return L[Math.min(L.length - 1, sightItem(mount)?.zero?.[at] || 0)];
}
// d = ±1; 返回新的距离, 调不了 = null (到头了返回原来那档, 离线端也不循环)
export function stepZero(mount, d) {
  const at = mount?.sightAt || 0, L = zeroList(mount?.sightTid, at), it = sightItem(mount); if (!L || L.length < 2 || !it) return null;
  const i = Math.min(L.length - 1, Math.max(0, (it.zero?.[at] || 0) + d)), a = it.zero ? [...it.zero] : []; while (a.length <= at) a.push(0); a[at] = i;
  if (a.some(Boolean)) it.zero = a; else delete it.zero; return L[i];
}
