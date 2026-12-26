// 门锁、读卡器、机关和入场共用同一实例的剩余次数。剧情专用道具单走任务流程。
import { ITEMS, keyRemaining } from './items.js';

const validCount = item => !!item && Number.isSafeInteger(item.count ?? 1) && (item.count ?? 1) > 0;
export function usableKey(item, id) {
  const d = ITEMS[item?.id];
  return !!id && d?.id === id && !d.missionOnly && validCount(item) && keyRemaining(item) > 0;
}

// 普通钥匙和卡不叠放。兼容旧存档的多件实例，耗尽当前一件后再取下一件。
export function consumeOne(owner, item) {
  if (!validCount(item) || owner?.canMove?.(item) === false) return false;
  if (item.count > 1) {
    item.count--;
    delete item.used;
    delete item.uses;
    return true;
  }
  return typeof owner?.remove === 'function' && owner.remove(item) !== false;
}

// 成功返回提示后缀（不限次为空串）。失败返回 null，调用方须保留锁定状态。
export function spendKey(owner, item) {
  if (!validCount(item) || owner?.canMove?.(item) === false) return null;
  if (owner?.walk) {
    const row = Array.from(owner.walk(true)).find(e => e.item === item);
    if (!row || row.locked) return null;
  }
  const max = ITEMS[item.id]?.uses;
  if (!(max > 0)) return '';
  const left = keyRemaining(item);
  if (!left) return null;
  if (left === 1) {
    const stacked = item.count > 1;
    if (!consumeOne(owner, item)) return null;
    if (!stacked) item.used = max;
    return '，钥匙用完了';
  }
  item.used = max - left + 1;
  return `，还能用 ${left - 1} 次`;
}
