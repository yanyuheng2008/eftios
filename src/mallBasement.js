import { itemFrom } from './pcloot.js';

// 立交桥 14-4 站。场景 64 的触发器与门引用见 analysis/local_1225/safe_hud/mall.log
// 和 analysis/interact_1225/tail.log。操作盒来自 pick.json，不扩大可触达范围。
export const STATION_SAFE = 'door_Shopping_Mall_ARRS_00003';
export const STATION_PASS = '68cc09872bdcc15c010c2668';
export const STATION_NOTE = '6877c84d020406d3ea060551';
export const STATION_TAPE = '688895322f6b5b76380e6af5';
const control = (name, tip, p, duration, cue) => ({
  name, tip, p, x: p[0], y: p[1], z: p[2], duration, snd: cue ? {open: [cue]} : null
});

// 98 的触发盒中心由本地 z +0.14 变换而来，玩家胶囊触及才检验便条。
function nearReset(p) {
  return p && p.y <= 18.532 && p.y + 1.6 >= 17.532 &&
    Math.hypot(Math.max(0, Math.abs(p.x - 210.5601) - .5), Math.max(0, Math.abs(p.z + 364.599) - .5)) <= .366;
}
function hasNote(raid) {
  if (!nearReset(raid?.player)) return false;
  return raid.loadout?.allItems?.().some(it => it.id === STATION_NOTE && (it.count ?? 1) > 0) ||
    raid.quests?.p?.quests?.items?.some(it => it.id === STATION_NOTE && it.n > 0) ||
    raid.quests?.cases?.readStationNote?.();
}

export class MallBasement {
  constructor(switches, safe) {
    this.switches = switches;
    this.safe = safe;
    this.panel = control('Enable_Panel_Switch', '使用通行证', [203.822,19.044,-356.182], 1, 'entity_cardlock_swipe');
    this.panel.pass = STATION_PASS;
    this.lever = control('Safe_Switcher', '合上开关', [204.0959,19.132,-364.647], .5, 'switcher_generator_on');
    this.rollback = control('Error_Button_Switch', '按下按钮', [211.2801,18.032,-364.599], .5, 'entity_bigswitch_on');
    this.buttons = [this.panel, this.lever, this.rollback];
    this.reset();
  }
  reset() {
    this.pending = null;
    this.safe.panelHint = '先在旁边的面板使用修复的 14-4 通行证';
    for (const b of this.buttons) b.done = false;
  }
  stock(raid) {
    // 柜内物品来自录音带的原说明。没有原始刷新点记录，实测上层搁板高 19.01879。
    // 按本地保险保底规则开局放一件，保留未来表中已有的柜内物品。
    if (raid.loose.some(l => l.behindDoor === STATION_SAFE)) return;
    const item = itemFrom(raid.map.loot.tables, STATION_TAPE);
    if (!item) return;
    const l = {x:204.19, y:19.019, z:-357, item, taken:false, behindDoor:STATION_SAFE};
    raid.groundLoot.add(item);
    raid.placeLoose(l, {g:0});
    raid.loose.push(l);
  }
  *usable(raid) {
    if (this.pending) return;
    if (!this.panel.done) { yield this.panel; return; }
    if (!this.lever.done) yield this.lever;
    if (!this.rollback.done && hasNote(raid)) yield this.rollback;
  }
  use(b, raid) {
    if (![...this.usable(raid)].includes(b) || (b === this.panel && !raid?.keyItem?.(STATION_PASS))) return false;
    this.pending = {b, left:b.duration};
    this.switches.cue(b);
    return true;
  }
  update(dt, raid) {
    if (!this.pending || (this.pending.left -= dt) > 1e-7) return;
    const {b} = this.pending;
    this.pending = null;
    if (b === this.panel) {
      // 159916 只要求持有通行证。这里没有消耗卡片的动作。
      if (!raid?.keyItem?.(STATION_PASS)) return;
      this.safe.panelHint = '在机房内合上保险柜开关';
      raid.hud?.message?.('面板已启用', 2);
    } else if (b === this.lever) {
      // 159460 → 159972，操作 0。与商场总闸无关。
      this.safe.locked = false;
      if (!this.safe.target) this.switches.toggleLinkedDoor(this.safe, raid);
    } else {
      // Error_Button_01 切换 screen_on → screen_error，不改变保险门或总闸。
      if (!hasNote(raid)) return;
      raid.hud?.message?.('14-4 站面板显示错误', 2);
    }
    b.done = true;
  }
}
