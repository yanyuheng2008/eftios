// doorActions.js - 站在门前能做的事 (离线端 Door 的交互: 开 / 关、用钥匙开锁、踹门; 刷卡在 switches.js 的读卡器上) 和它们的过程
// 离线端没有撬锁: 只有没人引用的动作片段 lockpick_* 和空的技能条目, 见 analysis/vault/RULES.md。
import { ITEMS } from './items.js';
import { spendKey } from './keyUsage.js';
export { spendKey };
import { Switches, NO_POWER } from './switches.js';
import { doorHeard, DOOR_OPEN, DOOR_BREACH } from './hearing.js';

// 用钥匙 (hand_key_use, 3.135 s): 0.45 s 从兜里掏出来, 1.2 s 插进锁孔, 1.5 s 拧到头 = 锁开了, 1.8 s 手离开锁孔, 这之前不能动 (从片段里手掌的位置和转角量的)
export const KEY = { clip: 'hand_key_use', at: 1.5, free: 1.8 };
// 踹门 (Stand_Kick / Stand_Kick_Fail 1.333 s, 状态机退出时间 0.9): 起脚后 0.6 s 踢中 (Lite 从 EFT 移植的版本用的时刻; 片段里没有事件)
export const KICK = { ok: 'Stand_Kick', fail: 'Stand_Kick_Fail', dur: 1.3333, at: .6, free: 1.2, reach: 1.15 };

const isDoor = d => d.cls === 'Door' || d.cls === 'DoorSwitch' || d.cls === 'KeycardDoor';
// 选项 [{id, label, off 灰的, tip 点了灰的给什么提示}], 第一个是默认。文案照离线端中文: 打开门 / 打开 / 关上 / 开锁 / 破门 (interactions.js 开头)
export function doorOptions(d, key) {
  if (d.remoteOnly) return [{ id: 'toggle', label: d.locked ? '打开门' : '关上', off: true,
    tip: d.locked ? d.remoteOnly : '由安全屋开关控制' }];
  const out = [];
  const open = isDoor(d) ? '打开门' : '打开';
  if (d.noPower) out.push({ id: 'toggle', label: open, off: true, tip: NO_POWER });
  else if (d.locked && (d.panelHint || d.reader)) out.push({ id: 'unlock', label: '开锁', off: true, tip: d.panelHint || Switches.lockHint(d) });
  else if (d.locked) out.push(key ? { id: 'unlock', label: '开锁' } : { id: 'unlock', label: '开锁', off: true, tip: d.key ? `需要${keyName(d.key)}` : '锁死了，没有钥匙孔' });
  else out.push({ id: 'toggle', label: d.target > .5 ? '关上' : open });
  if (d.kickable && !d.noPower) out.push({ id: 'breach', label: '破门' });
  return out;
}
// 准星下面那条字: 没电 / 门已上锁 / 会用哪把钥匙
export const doorName = (d, key) => d.noPower ? '没有电' : !d.locked ? '' : key ? ITEMS[key.id].name : isDoor(d) ? '门已上锁' : '已上锁';
const keyName = id => { const it = Object.values(ITEMS).find(v => v.id === id); return it ? it.name : '钥匙'; };
export class DoorActions {
  // R: 战局 (raid.js)
  constructor(R, say, fail = say) { this.R = R; this.say = say; this.fail = fail; this.op = null; }   // fail: 做不到的提示 (准星下面的红条)
  get busy() { return !!this.op; }
  // 正在踹: 全身动作 (characters.js s.action) 和双臂 (handsanim.js VaultArms) 用; null = 没在踹
  get motion() { const O = this.op; return O?.id === 'breach' && O.near < 0 ? { clip: O.clip, t: Math.min(1, O.t / KICK.dur), dur: KICK.dur, exit: KICK.free / KICK.dur, v: { hands: true } } : null; }
  cancel() { this.op = null; if (this.R?.player) this.R.player.kickCam = null; }
  run(d, id) {
    if (this.op) return; const { R } = this, p = R.player, key = R.doorKey(d), o = doorOptions(d, key).find(o => o.id === id); if (!o) return;
    if (o.off) { R.audio.click(); if (o.tip) this.fail(o.tip); return; }
    if (id === 'unlock') { this.op = { id, d, key, t: 0 }; if (R.fpa) R.hands?.play(KEY.clip); R.audio.keyUse?.(); return; }
    if (id === 'breach') {
      if (p.prone) { this.fail('趴着踹不了门'); return; } if (!d.breach(p.x, p.z)) { this.fail('正对着门才能踹'); return; }
      if (p.crouch) p.setCrouch(false); this.op = { id, d, t: 0, near: 0 }; return;
    }
    if (d.toggle()) { if (R.fpa) { const f = p.forward(); R.hands?.play(d.handsClip(p.x, p.z, f.x, f.z)); } this.noise(DOOR_OPEN); } else R.audio.click();
  }
  noise(power) { const { player: p, bots } = this.R; doorHeard(bots, { x: p.x, y: p.y, z: p.z }, power); }   // Bot 听见: 强度 × HearingSense (hearing.js)
  // 每帧; 返回这一帧替换掉的走路输入 (null = 不管)
  tick(dt) {
    const O = this.op; if (!O) return null; const { R } = this, p = R.player, d = O.d; if (R.ended || p.body.dead) { this.cancel(); return null; }
    const off = this.face(d, dt), still = { mx: 0, mz: 0, lean: 0, leanFine: false, sprint: false };
    if (O.id === 'unlock') {
      const t0 = O.t; O.t += dt;
      if (t0 < KEY.at && O.t >= KEY.at && d.locked) {
        // 只使用开始动作时选中的实例。中途断电、被其他机关接管、丢失钥匙都中止。
        const paid = !d.remoteOnly && !d.panelHint && R.doorKey(d) === O.key ? spendKey(R.loadout, O.key) : null;
        if (paid === null) { this.cancel(); this.fail(d.noPower ? NO_POWER : '当前无法使用这把钥匙'); return null; }
        d.locked = false; R.log.doorsUnlocked = (R.log.doorsUnlocked || 0) + 1;
        this.say(`已用${ITEMS[O.key.id].name}开锁${paid}`); this.noise(DOOR_OPEN);
      }
      if (O.t >= KEY.free) this.op = null; return still;
    }
    // 踹门: 先走到够得着的地方 (离线端的 Approach 状态), 再起脚
    if (O.near >= 0) {
      const h = d.handle({ copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }, multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }, applyAxisAngle() { return this; }, add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; } });
      if (off > .3 && O.near < .8) { O.near += dt * .5; return still; }   // 先转过去再迈步
      if (Math.hypot(h.x - p.x, h.z - p.z) > KICK.reach && O.near < .8) { O.near += dt; return { ...still, mz: .8 }; }
      if (O.near < .15) { O.near += dt; return still; }   // 转过去正对门
      O.near = -1; O.res = d.breach(p.x, p.z); O.clip = O.res === 2 ? KICK.ok : KICK.fail; O.t = 0; if (!O.res) { this.op = null; return still; }
    }
    const t0 = O.t; O.t += dt; p.kickCam = kickCam(R.player.vaultClips?.[O.clip], O.t);
    if (t0 < KICK.at && O.t >= KICK.at) {
      const ok = O.res === 2 && d.kick(true); if (!ok) d.kick(false); else R.log.doorsBreached = (R.log.doorsBreached || 0) + 1;
      this.noise(DOOR_BREACH); if (!ok) this.say(d.br?.can ? '从这一侧踹不开' : '踹不开');
    }
    if (O.t >= KICK.free) this.cancel(); return still;
  }
  face(d, dt) {
    const p = this.R.player, l = d.leaf, tx = d.o.x + l.x * .6 - p.x, tz = d.o.z + l.z * .6 - p.z, want = Math.atan2(-tx, -tz); let a = want - p.yaw; a = Math.atan2(Math.sin(a), Math.cos(a));
    if (this.op.t < .4) { p.yaw += a * -Math.expm1(-dt * 10); p.pitch += (-.12 - p.pitch) * -Math.expm1(-dt * 6); }
    return Math.abs(a);
  }
}
// 踹门时镜头跟着片段里的头走 (f 前, u 上, r 右), 自己的俯仰 / 偏航 (p, y; 先压到 −15°、偏左 7° 再回来) 取片段的镜头骨; 没有数据时用一个小幅度的后仰
function kickCam(C, t) {
  const k = Math.min(1, t / KICK.dur), f = Math.min(1, t / .12) * Math.min(1, Math.max(0, (KICK.free - t) / .25));
  if (!C) return { f: -.12 * Math.sin(Math.PI * k) * f, u: -.03 * f, r: 0, p: 0, y: 0 };
  const s = k * (C.hf.length - 1), i = Math.min(C.hf.length - 2, Math.floor(s)), w = s - i, g = a => (a[i] + (a[i + 1] - a[i]) * w) * f; return { f: g(C.hf), u: g(C.hu), r: g(C.hr), p: C.cp ? g(C.cp) : 0, y: C.cy ? g(C.cy) : 0 };
}
