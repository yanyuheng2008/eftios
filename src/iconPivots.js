// iconPivots.js - 原版物品图标视角 (PC 离线端预制体 PreviewPivot.Icon)。
// 数据由 tools/export_item_icon_pivots.py 生成: 每个模板 ID 一条 {q, boundsScale, offset, fov, ortho, orthoSize},
// q 已换到本项目物品网格 (SM_Loot) 的 three.js 视图空间: 物品按 q 旋转后, 相机看 -Z 拍摄。没有记录的物品沿用旧的自动选视角。
let table = null, loading = null;
export function loadIconPivots() {
  return loading ??= fetch(new URL('../assets/items/icon_pivots.json', import.meta.url))
    .then(r => (r.ok ? r.json() : { items: {} }))
    .then(j => (table = j.items || {}))
    .catch(e => { console.warn('icon pivots', e); return (table = {}); });
}
export const iconPivot = id => (id && table?.[id]) || null;
