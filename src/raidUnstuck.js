// 只按战局内的秒数计时，设置界面暂停时不走冷却。状态随本次 Raid 销毁。
import { moveToSafety, readyToMove } from './unstuck.js';

const COOLDOWN = 15;
export const unstuckHelp = `移到同层 3 米内能走开的地方。次数不限，成功后冷却 ${COOLDOWN} 秒。暂停时不计时。`;

// 战局时间带小数，浮点相减后向上取整偶尔会多显示一秒。
const remaining = raid => Math.min(COOLDOWN, Math.ceil((raid.unstuckReadyAt ?? 0) - raid.t));

export function unstuckLabel(raid) {
  const seconds = remaining(raid);
  return seconds > 0 ? `冷却 ${seconds} 秒` : '脱困';
}

const deny = message => ({ ok: false, message });

export function tryUnstuck(raid) {
  const p = raid?.player;
  if (!p || raid.ended || p.body.dead || !Number.isFinite(raid.t)) return deny('当前战局无法脱困');
  const seconds = remaining(raid);
  if (seconds > 0) return deny(`返回战局后还需等待 ${seconds} 秒`);
  if (raid.extractT > 0 || raid.countingExit || raid.transits?.left != null || raid.transits?.hold >= 0)
    return deny('撤离或转移中，请先离开倒计时区域');
  if (!readyToMove(p))
    return deny('请先落地，等动作结束再脱困');
  if (raid.inUI || raid.terminalCamera || raid.map?.stationary?.using || raid.doorActs?.busy ||
      raid.searching || raid.lootReach || raid.medT > 0 || raid.use?.busy || raid.throws?.busy ||
      raid.melee?.busy || raid.weapon?.reloading)
    return deny('请先结束当前操作再脱困');

  const moved = moveToSafety(p, (x, y, z) => {
    if (raid.bots?.some(b => b.alive && Math.abs(b.y - y) < 1.8 && (b.x - x)**2 + (b.z - z)**2 < 1)) return false;
    // 不把人送进撤离触发区。
    const to = { x, y, z };
    return !raid.extracts?.some(e => e.inside ? e.inside(to) : e.near ? e.near(to) :
      Math.abs(e.y - y) < 3 && (e.x - x)**2 + (e.z - z)**2 < 16);
  });
  if (!moved) return deny('附近没有合适的落脚点，可重试');
  raid.unstuckReadyAt = raid.t + COOLDOWN;
  raid.visT = raid.hudT = raid.mmT = 0;
  return { ok: true, message: `已脱困，${COOLDOWN} 秒后可再次使用` };
}
