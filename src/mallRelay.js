// Shopping_Mall_DesignMain (520), analysis/interact_1225/tail.py。
// 两个门开关的门引用在 NextSwitches 数组之后，旧导出只保留了数组。
// 位置使用原始开关坐标，选取盒从对应地图的 pick.json 取。
const button = (name, tip, p, duration, snd) => ({
  name, tip, p, x: p[0], y: p[1], z: p[2], duration, snd
});

export class MallRelay {
  constructor(switches, reader, container) {
    this.switches = switches;
    this.reader = reader;
    this.container = container;
    this.leave = button('Node_Start_Exfiltration', '锁上门', [50.621,22.632,45.617], 1);
    this.power = button('Container_power_switch', '为 OBJECT-14 供电', [47.698,22.891,42.6198], .5,
      { open: ['entity_bigswitch_on'] });
    this.flush = button('urinal (3)', '冲', [51.547,36.86,-125.4407], 1,
      { squeak: ['toilet_secret_move'] }); // 15740: 只有 SqueakSound
    this.buttons = [this.leave, this.power, this.flush];
    // Mono 15740 平移 0.751 米，门卡面板留在原位。只选这一间里的这一件。
    const world = switches.lids.world;
    for (const e of world?.meshes || []) {
      if (e.md?.name !== 'urinal_LOD0' || !e.mats) continue;
      for (let j=0; j<e.n; j++) {
        const off = j*16, m = e.mats.slice(off, off+16);
        if (this.atBasin(m,12)) this.basin = { world, id:e.id, j, m };
      }
    }
    // 15142 的 Operatable = 0，只有远程开关能操作。关门时 Bot 也不能直接穿行。
    container.remoteOnly = '在安全屋内为 OBJECT-14 供电';
    container.lockedInit = container.locked = true;
    this.reset();
  }
  reset() {
    for (const b of this.buttons) { b.left = 0; b.done = false; }
    this.moveBasin(0);
  }
  atBasin(m, i) {
    return Math.hypot(m[i]-this.flush.x,m[i+1]-this.flush.y,m[i+2]-this.flush.z) < .01;
  }
  moveBasin(k) {
    if (this.position === k) return;
    this.position = k;
    const dy = .751 * k*k*(3-2*k);
    if (this.basin) {
      const {world,id,j,m} = this.basin, t = m.slice();
      t[13] += dy;
      world.setInstanceMatrix(id,j,t);
    }
    // 只移动所选盆体的碰撞，不动背后读卡器的两块碰撞。
    const map = this.reader.door.lib?.nav?.map;
    if (!this.solids && map?.shotCover && map.moveCover) {
      this.solids = [];
      for (const [w,i,model,layer] of [[map.shotCover,62447,390,12],[map.moveCover,44741,208,18]]) {
        if (w.ids?.[i*38] !== model || w.ids[i*38+1] !== layer) continue;
        const m = w.matrixOf(i);
        if (this.atBasin(m,9)) this.solids.push({w,i,m});
      }
    }
    for (const {w,i,m} of this.solids || []) {
      const t=m.slice(); t[10]+=dy; w.move(i,t);
    }
  }
  link(e, source) {
    if (source.name !== 'Saferoom Exfil') return;
    // 15096 合闸后状态 6（等待按钮）。15655 要求 6，再切换到状态 3（倒数）。
    const powered = e.power;
    e.power = () => powered() && this.leave.done;
    Object.defineProperty(e, 'hint', { configurable: true, enumerable: true,
      get: () => !powered() ? source.hint : this.leave.done ? '' : '锁上门后撤离' });
  }
  enabled(b) {
    return !b.left && !b.done && (b === this.power || b === this.flush ||
      b === this.leave && !this.reader.door.locked && !this.reader.door.noPower);
  }
  *usable() { for (const b of this.buttons) if (this.enabled(b)) yield b; }
  use(b) {
    if (!this.enabled(b)) return false;
    b.left = b.duration;
    this.switches.cue(b);
    return true;
  }
  update(dt, raid) {
    for (const b of this.buttons) {
      if (!b.left) continue;
      b.left -= dt;
      if (b === this.flush) this.moveBasin(b.left > 1e-7 ? 1-b.left/b.duration : 1);
      if (b.left > 1e-7) continue;
      b.left = 0;
      if (b === this.power) {
        // 15843 → Door 15142，动作 0（开）。
        this.container.locked = false;
        if (!this.container.target) this.switches.toggleLinkedDoor(this.container, raid);
      } else if (b === this.leave) {
        // 15655 → KeycardDoor 15367，动作 1（关）。关闭读卡器要排在关门之后。
        const d = this.reader.door;
        if (d.locked || d.noPower) continue;
        if (d.target) this.switches.toggleLinkedDoor(d, raid);
        this.switches.operate(this.reader.node, 1);
      }
      b.done = true;
    }
  }
}
