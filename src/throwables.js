// throwables.js - 手雷的规则: 引信、初速、拿在手里的状态。纯函数和纯状态, 不碰画面 / 背包 / 地图。
// 出处 = PC 离线端 1.0.6.5 GameAssembly.dll (RVA), 逐条证据在 analysis/roadmap/throwables/REPORT.md:
//   引信 0x2882b40: 爆炸倒计时 = 模板延时 (+0x14c) − timeSinceSafetyLevelRemoved。模板类只有这一个延时字段, JSON 里 ExplDelay / explDelay 两个键都落到它, 后写的 explDelay 生效
//     (反证: 「F-1 (Reduced delay)」和 F-1 只有 explDelay 不同, 1.5 / 3.5 秒)
//   从什么时候开始算: 正常投掷 0x209d960 传 0 → 出手那一刻开始; 快速投掷 RDG-2B 0x1fc1bf0 传「擦着火以后过了几秒」
//   初速 0x112a910 / 0x2607af0: 冲量 = 方向 × GrenadeForce 11.55 × 力度 + 人的速度, AddForce(Impulse) 加到刚体上 → 速度 = 冲量 ÷ 刚体质量 (0.6 或 0.5 千克, 不是物品重量)
//     力度: 低抛 0.66, 高抛 1 + 力量技能加成; 再 × (0.4 + 0.6 × clamp01(手部体力 + 0.5)); 手部体力低于一半时方向会偏
//     高抛和低抛的方向一样 (都是瞄哪扔哪, 没有额外上抬), 只差力度
//   拔了插销还能插回去: 控制器的 FIRE ABORT 状态 (grenade_pin_back)
//   碰炸 0x1b90cd0: MinTimeToContactExplode ≥ 0 且出手够久, 碰到东西就炸 (RGN / RGO)
// 温雷 (手里先松保险片) 离线端没有 → 用户点名要的「本作新增玩法」, 代码里一律叫 cook, 可以整个关掉 (allowCook)。
export const THROW = { force: 11.55, low: .66, base: 5, stamina: { high: 11, low: 8 },   // eftsettings +0x2ec; TestGlobals Stamina.GrenadeHighThrow / GrenadeLowThrow
  hands: [.4, .6, .5] };
export const THROW_MODES = Object.freeze(['high', 'low']);
const finite = (v, name) => { if (!Number.isFinite(v)) throw new TypeError(`${name} must be finite`); return v; };
const vec = (v, name) => { if (!v) throw new TypeError(`${name} missing`); return { x: finite(v.x, `${name}.x`), y: finite(v.y, `${name}.y`), z: finite(v.z, `${name}.z`) }; };
const c01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

export const fuseOf = spec => { const v = finite(spec?.sourceFields?.explDelay, 'explDelay'); if (v < 0) throw new RangeError('explDelay must be nonnegative'); return v; };
export const kindOf = spec => ({ frag_grenade: 'frag', flash_grenade: 'flash', smoke_grenade: 'smoke' })[spec.sourceFields.ThrowType];

// 单位球面随机方向 (Random.onUnitSphere)
export function onSphere(rnd = Math.random) { const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(Math.max(0, 1 - z * z)); return { x: r * Math.cos(a), y: z, z: r * Math.sin(a) }; }

// 出手速度 (米/秒)。forward 视线方向, body 人的速度, hands 手部体力 0–1, strength 力量技能的投掷加成 (0 = 没有), steady 满级投掷技能: 不受手部体力影响
export function throwVelocity({ forward, mass, mode = 'high', hands = 1, body = { x: 0, y: 0, z: 0 }, strength = 0, steady = false, force = THROW.force, rnd = Math.random }) {
  if (!THROW_MODES.includes(mode)) throw new TypeError('invalid throw mode'); const f = vec(forward, 'forward'), b = vec(body, 'body'); if (!(mass > 0)) throw new RangeError('mass');
  const l = Math.hypot(f.x, f.y, f.z); if (!l) throw new RangeError('forward must be nonzero'); let power = mode === 'low' ? THROW.low : 1 + strength, d = { x: f.x / l, y: f.y / l, z: f.z / l };
  if (!steady) {
    const k = c01(.5 - hands), s = onSphere(rnd); d = { x: s.x * k + d.x * THROW.base, y: s.y * k + d.y * THROW.base, z: s.z * k + d.z * THROW.base }; const n = Math.hypot(d.x, d.y, d.z); d.x /= n; d.y /= n; d.z /= n;
    power *= THROW.hands[0] + THROW.hands[1] * c01(hands + THROW.hands[2]);
  }
  const v = force * power; return { x: (d.x * v + b.x) / mass, y: (d.y * v + b.y) / mass, z: (d.z * v + b.z) / mass };
}

// 该不该炸: 'fuse' 到点 / 'contact' 碰炸 / null
export function detonationReason(projectile, now, contact = false) {
  finite(now, 'now'); if (now < projectile.releasedAt) return null; if (now >= projectile.detonateAt) return 'fuse';
  const t = projectile.spec.sourceFields.MinTimeToContactExplode; return contact && t >= 0 && now - projectile.releasedAt >= t ? 'contact' : null;
}

/** 手里那一颗。phase: idle → held → pin_pulled ⇄ held (插回去) → [armed 温雷] → 出手后归世界里的弹体管。
 *  consume(item): 同步、要么正好拿掉一颗返回 true、要么什么都没动返回 false。只在出手 (或温雷松保险片) 时调一次。
 *  占用锁 (拿着时不能拖走 / 丢掉) 归调用方: busy 时看 current.item。事件取一次就清。 */
export class ThrowableState {
  constructor({ consume, allowCook = false } = {}) {
    if (typeof consume !== 'function') throw new TypeError('consume transaction required');
    this.consume = consume; this.allowCook = !!allowCook; this.current = null; this.events = []; this.serial = 0; this.time = -Infinity;
  }
  get phase() { return this.current?.phase || 'idle'; }
  get busy() { return !!this.current; }
  clock(now) { finite(now, 'now'); if (now < this.time) throw new RangeError('time must be monotonic'); this.time = now; }
  emit(type, extra = {}) { const e = { type, ...extra }; this.events.push(e); return e; }
  drainEvents() { return this.events.splice(0); }
  hold(item, spec, now = 0) {
    this.clock(now); if (this.current) return false; if (!item || !spec?.sourceFields) throw new TypeError('item/spec missing');
    this.current = { token: ++this.serial, item, spec, fuse: fuseOf(spec), phase: 'held', consumed: false, armedAt: null, detonateAt: null }; this.emit('hold', { token: this.current.token, item, spec }); return true;
  }
  pullPin(now) { this.clock(now); const c = this.current; if (c?.phase !== 'held') return false; c.phase = 'pin_pulled'; this.emit('pin', { token: c.token }); return true; }
  // 插销插回去 (离线端 FIRE ABORT)。保险片已经松了就插不回去
  pinBack(now) { this.clock(now); const c = this.current; if (c?.phase !== 'pin_pulled') return false; c.phase = 'held'; this.emit('pin_back', { token: c.token }); return true; }
  take(c) {
    if (c.consumed) return true; const r = this.consume(c.item); if (r && typeof r.then === 'function') throw new TypeError('consume must be synchronous');
    if (r !== true) { this.emit('consume_failed', { token: c.token }); return false; } c.consumed = true; this.emit('consumed', { token: c.token, item: c.item, count: 1 }); return true;
  }
  // 本作新增: 温雷。松开保险片, 引信在手里开始走
  releaseLever(now) {
    this.clock(now); const c = this.current; if (!this.allowCook || c?.phase !== 'pin_pulled' || !this.take(c)) return false;
    c.phase = 'armed'; c.armedAt = now; c.detonateAt = now + c.fuse; this.emit('armed', { token: c.token, detonateAt: c.detonateAt }); return true;
  }
  tick(now) {
    this.clock(now); const c = this.current; if (c?.phase !== 'armed' || now < c.detonateAt) return null;
    this.current = null; return this.emit('detonate_held', { token: c.token, item: c.item, spec: c.spec, at: c.detonateAt, reason: 'fuse' });
  }
  // since: 松开保险片到出手已经过了几秒 (只有 RDG-2B 快速投掷会传, 其余 0)
  release(mode, now, { position, velocity, since = 0 } = {}) {
    if (!THROW_MODES.includes(mode) && mode !== 'drop') throw new TypeError('invalid throw mode'); const p = vec(position, 'position'), v = vec(velocity, 'velocity');
    this.tick(now); const c = this.current; if (!c || c.phase !== 'pin_pulled' && c.phase !== 'armed') return null; if (!this.take(c)) return null;
    const armedAt = c.armedAt ?? now - since, projectile = { token: c.token, item: c.item, templateId: c.spec.id, spec: c.spec, mode, position: p, velocity: v, releasedAt: now, armedAt, detonateAt: c.detonateAt ?? armedAt + c.fuse };
    this.current = null; this.emit('throw', { projectile }); return projectile;
  }
  // 被打断 (死了 / 换枪 / 开包)。没松保险片: 照离线端插回去, 手雷不丢; dead = 真的死了, 拔了插销的就掉在脚边照样炸 (离线端的这一条没从代码里核到)
  interrupt(reason, now, { dead = false, position, velocity = { x: 0, y: 0, z: 0 } } = {}) {
    this.tick(now); const c = this.current; if (!c) return null;
    if (c.phase === 'held' || c.phase === 'pin_pulled' && !dead) { this.current = null; return this.emit('cancel', { token: c.token, item: c.item, reason }); }
    const projectile = this.release('drop', now, { position, velocity }); if (projectile) this.emit('interrupted', { token: c.token, reason, disposition: 'drop' }); return projectile;
  }
}
