// tacdevice.js - 枪上和头盔上的手电 / 激光 (离线端 TacticalComboVisualController): 有哪些、开没开、第几档
//   默认键 (DefaultSharedSettings): 开关 Tactical = T, 换档 NextTacticalDevice = Ctrl+T, 头盔灯 ToggleHeadLight = H, 换档 SwitchHeadLight = Ctrl+H
//   一把枪上的战术设备一起开关 (有一个亮着 = 全关); 换档 = 每个都换下一档, 关着也能换。档数 = 模板 ModesCount (预制体 mode_000 是关, mode_001 起是各档)
//   状态存在那件配件上: item.lit (开着 = true), item.mode (第几档, 0 起)
//   红外的 (预制体带 IkLight) 只有开着夜视才看得见; 激光点和光束在夜视里亮 80 倍 (材质 _IkFactor)
import { EQUIP, walkItem, tplOf } from './equipData.js';
export const deviceOf = item => EQUIP.devices[tplOf(item?.id)] || null;
export const devicesOn = root => { const out = []; for (const [it] of walkItem(root)) if (deviceOf(it)) out.push(it); return out; };
export const anyLit = list => list.some(it => it.lit);
export function toggleDevices(list) { const on = !anyLit(list); for (const it of list) if (on) it.lit = true; else delete it.lit; return on; }
export function nextMode(list) { for (const it of list) { const n = deviceOf(it).count; if (n > 1) it.mode = ((it.mode || 0) + 1) % n; } return list.some(it => deviceOf(it).count > 1); }
export const modeOf = item => { const d = deviceOf(item); return d?.modes[(item.mode || 0) % d.count + 1] || null; };   // 只看档位, 不看开没开
const kindOf = m => [m.lights.some(l => !l.ir) && '手电', m.lights.some(l => l.ir) && '红外灯', m.lasers.some(l => !l.ir) && '激光', m.lasers.some(l => l.ir) && '红外激光'].filter(Boolean).join(' + ') || '无';
export const modeText = list => [...new Set((anyLit(list) ? list.filter(it => it.lit) : list).map(it => { const m = modeOf(it); return m ? kindOf(m) : ''; }).filter(Boolean).flatMap(t => t.split(' + ')))].join(' + ');
// 现在亮着的发光体。nodes: weaponRig.nodes(枪) (带 M 枪模系变换); night: 夜视开着 → 红外的才算
export function emitters(nodes, night = false) {
  const lights = [], lasers = [];
  for (const n of nodes || []) { if (!n.item?.lit) continue; const m = modeOf(n.item); if (!m) continue; for (const l of m.lights) if (!l.ir || night) lights.push({ n, l }); for (const l of m.lasers) if (!l.ir || night) lasers.push({ n, l }); }
  return { lights, lasers };
}
