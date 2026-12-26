// healthModel.js - 健康页要显示的东西：每个部位身上有哪些状态、还剩多久。只读 Player / Body，不改它们。
// 名称是离线端本地化原文 (ch.json)，图标是离线端 effect_* 贴图 (tools/export_health_icons.py)。
// 挂在哪个部位：出血 / 骨折 / 疼痛在受伤的部位；全身的 (止痛药、兴奋剂、手抖) 照原版挂头部，脱水 / 疲劳挂胃部，超重挂胸腔 (后三个是推断)。
import { PARTS, HEALTH } from './player.js';

const ICON = new URL('../assets/frontend/raid/effects/', import.meta.url);
export const effectIcon = name => new URL(name + '.png', ICON).href;
const LIMBS = ['stomach', 'larm', 'rarm', 'lleg', 'rleg'];
export const BUFF_NAMES = { HealthRate: '生命恢复', EnergyRate: '能量恢复', HydrationRate: '水分恢复', StaminaRate: '耐力恢复', MaxStamina: '最大耐力', WeightLimit: '重量限制', HandsTremor: '双手颤栗', RemoveAllBloodLosses: '止血',
  Antidote: '解毒剂', BodyTemperature: '体温', DamageModifier: '受到伤害（头部除外）', Contusion: '脑震荡', Pain: '疼痛', QuantumTunnelling: '管视效应', SkillRate: '技能' };
const num = v => (Math.round(v * 100) / 100).toString();
const signed = v => (v > 0 ? '+' : '−') + num(Math.abs(v));
// 秒 → 「1:05」；不到一分钟写「42 秒」
export const clock = s => { const t = Math.max(0, Math.ceil(s)); return t < 60 ? t + ' 秒' : Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
// 好的还是坏的：按数值正负；双手颤栗 / 脑震荡 / 疼痛 / 管视效应总是副作用；体温升高、受到伤害增加是坏事
export function buffGood(b) {
  if (['HandsTremor', 'Contusion', 'Pain', 'QuantumTunnelling'].includes(b.type)) return false;
  if (['RemoveAllBloodLosses', 'Antidote'].includes(b.type)) return true;
  if (['BodyTemperature', 'DamageModifier'].includes(b.type)) return !(b.value > 0);
  return !(b.value < 0);
}
export function buffText(b, skillName = id => id) {
  const name = b.type === 'SkillRate' ? skillName(b.skill) : BUFF_NAMES[b.type] || b.type;
  if (!b.value) return name;
  if (b.type === 'WeightLimit' || b.type === 'DamageModifier') return name + ' ' + signed(b.value * 100) + '%';
  return name + ' ' + signed(b.value) + (/Rate$/.test(b.type) && b.type !== 'SkillRate' ? ' / 秒' : '');
}
// 返回 [{part, key, name, icon, good, left 剩余秒数 | null, text 说明}]
export function bodyEffects(p, skillName) {
  const b = p.body, out = [], add = (part, key, name, icon, text = '', left = null, good = false) => out.push({ part, key, name, icon, good, left: left > 0 ? left : null, text });
  for (const type of ['HeavyBleeding', 'LightBleeding']) for (const e of b.effects || []) {
    if (e.type !== type) continue;
    const H = HEALTH[type], dry = p.hydration <= 0;
    add(e.part, type, type === 'HeavyBleeding' ? '大出血' : '轻微出血', type === 'HeavyBleeding' ? 'heavy_bleeding' : 'light_bleeding',
      '每 ' + (dry ? H.HealthLoopTimeDehydrated : H.HealthLoopTime) + ' 秒 −' + num((dry ? H.DamageHealthDehydrated : H.DamageHealth) * (b.bleedRate ?? 1)) + ' 生命', b.eliteVitality ? H.EliteVitalityDuration - e.age : null);
  }
  for (const q of PARTS) if (b.fracture[q] && b.hp[q] > 0) add(q, 'Fracture', '骨折', 'fracture', '需要夹板或手术');
  const calm = b.analgesia > 0;
  if (!calm) for (const q of LIMBS) if (b.fracture[q] || b.hp[q] <= 0) add(q, 'Pain', '疼痛', 'pain', '治好前一直疼；止痛药可以压住');
  if (!calm && b.pain > .05) add('head', 'Pain', '疼痛', 'pain', '中弹后的短暂疼痛', (b.pain - .05) / .02);   // Body.tick 每秒退 0.02
  if (calm) add('head', 'Painkiller', '止疼药生效中', 'painkiller', '压住疼痛，腿伤也能跑', b.analgesia, true);
  if (b.tremor || b.tremorBuff) add('head', 'Tremor', '颤栗', 'tremor', '双手发抖，瞄准不稳');
  for (const x of p.buffs || []) {
    if (x.delay > 0 || !(x.left > 0)) continue;
    const good = buffGood(x);
    add('head', 'Buff:' + x.type + (x.skill ? ':' + x.skill : ''), buffText(x, skillName), good ? 'stim_buff' : 'stim_debuff', '', x.left, good);
  }
  if (p.hydration <= 0) add('stomach', 'Dehydration', '脱水', 'dehydrated', '水分耗尽，持续掉血，喝水解除');
  if (p.energy <= 0) add('stomach', 'Exhaustion', '疲劳', 'exhausted', '能量耗尽，持续掉血，进食解除');
  if (p.load?.over > 0) add('thorax', 'Overweight', p.load.over >= 1 ? '严重超重' : '超重', p.load.over >= 1 ? 'overencumbered' : 'encumbered', num(p.kg || 0) + ' 千克，移动变慢、体力消耗增加');
  return out;
}
// 部位颜色：离线端「彩色」健康配色 (GreenToRed)：满血绿 → 半血黄 → 见底红；损毁灰黑
// bright = PC 血条：底图 health_bar_fill 是一条灰度渐变，要乘上去，所以给亮的
const COLORS = [[158, 34, 26], [197, 178, 63], [92, 138, 58]], BRIGHT = [[255, 48, 36], [255, 226, 70], [120, 235, 70]];
export function partColor(ratio, bright = false) {
  if (!(ratio > 0)) return '#2b2b2b';
  const r = Math.min(1, ratio), [bad, half, good] = bright ? BRIGHT : COLORS, a = r > .5 ? [half, good, (r - .5) * 2] : [bad, half, r * 2];
  return 'rgb(' + a[0].map((v, i) => Math.round(v + (a[1][i] - v) * a[2])).join(',') + ')';
}
