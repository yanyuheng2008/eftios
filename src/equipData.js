// equipData.js - 对局里的装备操作要的数据: assets/equip/equip.json + assets/fpanim/fold/fold.json (tools/export_equip_ops.py / export_fold_anims.py, 照 PC 离线端)
import { ITEMS } from './items.js';
import { FOLD, NO_FOLD } from './foldData.js';   // 能不能折: 读存档就要用, 不等下载
export const EQUIP = { ready: false, devices: {}, cookies: {}, nvg: {}, thermal: {}, scopes: {}, shields: {}, zero: {}, irons: {}, fold: FOLD, noFold: NO_FOLD, foldAlt: {}, hands: {}, seats: {}, stock: {}, folds: {} };
export function setEquipData(j, folds) { if (j) Object.assign(EQUIP, j); if (folds) EQUIP.folds = folds; EQUIP.ready = !!j; return EQUIP; }
export function loadEquipData(base = './assets') {
  const get = u => fetch(base + u).then(r => r.ok ? r.json() : null);
  return EQUIP.promise ||= Promise.all([get('/equip/equip.json'), get('/fpanim/fold/fold.json')]).then(([j, f]) => { if (!j) EQUIP.promise = null; return setEquipData(j, f); }).catch(() => { EQUIP.promise = null; return EQUIP; });   // 断网失败的下次再试
}
// 物品树里的每一件 (前序, 含自己): [物品, 槽名, 父物品]
export function* walkItem(item, slot = '', parent = null) { if (!item) return; yield [item, slot, parent]; for (const [s, c] of Object.entries(item.mods || {})) yield* walkItem(c, s, item); }
// 物品 key → 离线端模板 id (Lite 原有的枪 key 是 aks74u 这种短名, 模板 id 在 id 字段)
export const tplOf = id => ITEMS[id]?.id || id;
