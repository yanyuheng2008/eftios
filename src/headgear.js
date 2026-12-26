// headgear.js - 头上能掀起 / 放下的东西: 夜视仪、热成像、面罩 (离线端 ToggleGoggles, 默认 N)
//   一个键管三样, 有夜视先动夜视, 其次热成像, 再是面罩 (三样同时装得上的头盔现在没有; 先后是推断)
//   带转轴 (HasHinge) 的面罩才能掀; 放下 = 挡子弹 + 视野有遮罩, 掀起 = 两样都没有 (离线端护甲组件看 Togglable.On)
//   状态存在那件物品上: item.on。没有这一项的面罩算放下 (新拿到的、旧存档), 夜视 / 热成像算掀起
import { EQUIP, walkItem, tplOf } from './equipData.js';
const HEAD = ['helmet', 'face', 'eyewear', 'headset'];
export function gearKind(item) { const t = tplOf(item?.id); return EQUIP.nvg[t] ? 'night' : EQUIP.thermal[t] ? 'thermal' : EQUIP.shields[t] ? 'shield' : null; }
export const isDown = item => { const k = gearKind(item); return k === 'shield' ? !EQUIP.shields[tplOf(item.id)].hinge || item.on !== false : !!k && !!item.on; };
// 装备栏 {helmet: 物品, face: …} → [{item, kind, hinge}]
export function headItems(slots) {
  const out = []; for (const s of HEAD) for (const [it] of walkItem(slots?.[s])) { const kind = gearKind(it); if (kind) out.push({ item: it, kind, hinge: kind !== 'shield' || EQUIP.shields[tplOf(it.id)].hinge }); }
  return out;
}
export function toggleTarget(slots) { const L = headItems(slots).filter(e => e.hinge); return ['night', 'thermal', 'shield'].map(k => L.find(e => e.kind === k)).find(Boolean) || null; }
// 手上的动作和到第几成时真的翻下来 / 通电 (动作里没有事件, 按手到位的时刻取的)
export const HEAD_ACT = { night: { on: 'hand_nv_on', off: 'hand_nv_off', at: .62 }, thermal: { on: 'hand_nv_on', off: 'hand_nv_off', at: .62 }, shield: { on: 'fshield_on', off: 'fshield_off', at: .55 } };
// 现在画面上该有什么: {night: 参数 | null, thermal, shield: {mask, blind} | null}。坏掉的面罩 (耐久 0) 遮罩还在, 只是不挡弹 (damage.js 自己看耐久)
export function vision(slots) {
  const v = { night: null, thermal: null, shield: null };
  for (const { item, kind } of headItems(slots)) if (isDown(item)) { const t = tplOf(item.id); if (kind === 'shield') { if (!v.shield || EQUIP.shields[t].blind > v.shield.blind) v.shield = EQUIP.shields[t]; } else v[kind] ||= EQUIP[kind === 'night' ? 'nvg' : 'thermal'][t]; }
  return v;
}
// 护甲组件过滤 (damage.js eftGear 之后): 掀起来的面罩不挡子弹。armors: [{it: 物品, c: {tpl}}]; 面罩可能是头盔上的一个组件, 也可能自己是一件
export function dropRaised(armors) {
  return armors.filter(({ it, c }) => { if (gearKind(it) === 'shield') return isDown(it); const t = c?.tpl; if (!t || !EQUIP.shields[t]) return true; for (const [p] of walkItem(it)) if (tplOf(p.id) === t) return isDown(p); return !EQUIP.shields[t].hinge || it.visor !== 'up'; });
}
