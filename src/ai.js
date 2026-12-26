// ai.js - Scav 机器人: 巡逻 / 警觉 / 交战 / 搜索; 末尾 poseBots = 每帧只给看得见的 Bot 算姿势
import * as THREE from '../lib/three.module.js';
import { Body, GAIT, moveGait } from './player.js';
import { makeCargo } from './botCargo.js';
import { ITEMS, makeItem, pickWeighted } from './items.js';
import { playCues, reloadCues } from './guncues.js';
import { KICK } from './doorActions.js';
import { bodyAction } from './fpbody.js';
import { rollKnife } from './melee.js';
import { BotMelee, MELEE_ROLES } from './botmelee.js';
import { pickVoice } from './bottalk.js';
import { stand, inSector, mount, track } from './posts.js';
import { fullAuto, shotGap } from './botfire.js';
import { takeKit } from './botkit.js';
import { botGear } from './botGear.js';
import { observeTarget, onContact, normalScale, lineInfantry } from './botTargeting.js';
import { combatMove, searchTeam, investigate, rememberTip, reportContact, LOST_HOLD, SEARCH_TIME } from './botTactics.js';
// 死亡冲量作用的刚体 (命中部位 → 原版布娃娃刚体, ragdoll.json)
const HIT_BODY = { head: 'Base_HumanHead', thorax: 'Base_HumanSpine3', stomach: 'Base_HumanSpine2', larm: 'Base_HumanLUpperarm', rarm: 'Base_HumanRUpperarm', lleg: 'Base_HumanLThigh1', rleg: 'Base_HumanRThigh1' };
// 部位血量照离线端 EFT 的 Bot 数据 (SPT 3.9.8 bots/types，analysis/spt/bots/*.json 的 health.BodyParts；tools/test_health.mjs 对照)：
// Scav assault 两档随机取一；首领 Killa = bosskilla；PMC = 玩家同款 (usec / bear 与 PART_MAX 相同)。原来的 Lite BotProfiles 头 30、首领 ×3 不再用
export const BOT_HEALTH = [
  { head: 35, thorax: 100, stomach: 100, larm: 70, rarm: 70, lleg: 80, rleg: 80 },
  { head: 35, thorax: 85, stomach: 70, larm: 60, rarm: 60, lleg: 65, rleg: 65 },
];
export const BOSS_HEALTH = { head: 70, thorax: 210, stomach: 170, larm: 100, rarm: 100, lleg: 120, rleg: 120 };

// 配装表 (botkit.js) 没载到时才用的 Scav 枪表
const BOT_WEAPONS = [['ak74n', 5], ['akm', 4], ['aks74u', 4], ['mp5', 3], ['mosin', 2], ['m3', 2], ['pm', 2], ['mp443', 1], ['saiga12', 1], ['sa58', 1], ['vector9', 1], ['avt40', 1]];   // 物品库是运行时载入的, 挑选时再过滤
let botId = 1;
const BOT_ACC = 5;   // 起步加速度 m/s² (0→2.2 约 0.45s)，减速按 2 倍

// 海关的土坡边缘有近乎竖直的导航三角形。进入它之前相邻面已经把脚
// 抬高了 80 cm，因此要验当前面和相邻面；不能给所有上坡一律贴地。
function steepSeam(nav, p, x, z) {
  const { verts: v, vStart, cx, cz } = nav, i = vStart[p] * 3;
  if (vStart[p + 1] * 3 !== i + 9 || (cx[p] - x) ** 2 + (cz[p] - z) ** 2 > 1.5 ** 2) return false;
  const ax = v[i+3]-v[i], ay = v[i+4]-v[i+1], az = v[i+5]-v[i+2];
  const bx = v[i+6]-v[i], by = v[i+7]-v[i+1], bz = v[i+8]-v[i+2];
  return (ay*bz-az*by) ** 2 + (ax*by-ay*bx) ** 2 > 8 ** 2 * (ax*bz-az*bx) ** 2;
}

function botFootY(bot, px, pz, { poly, y: floor }) {
  const { map, x, y, z, seam } = bot, M = map.moveCover;
  if (seam) bot.seam = null;
  if (!map.pcTerrain || !M?.distance || !M.clearWalk || floor <= y) return floor;
  const dx = px-x, dz = pz-z, len = Math.hypot(dx, dz);
  if (!(len > 1e-7 && len <= .12001 && floor-y > .7*len)) return floor;
  const start = map.terrainHeight(x,z), end = map.terrainHeight(px,pz), rise = floor-end;
  if (!(Math.abs(start-y) < .32 && Math.abs(end-y) < .32 && Math.abs(end-start) <= len*1.19+.01 && rise > .24 && rise < 1.3)) return floor;
  const n = map.nav, tail = seam && seam.poly === bot.poly && seam.x === x && seam.z === z ? seam.left : 0;
  let near = steepSeam(n, poly, px, pz);
  for (let i = n.lStart[poly]; !near && i < n.lStart[poly+1]; i++) near = steepSeam(n, n.lnb[i], px, pz);
  if (!near && tail <= 0) return floor;
  // 只在两点之间有连续地形、脚下无实体楼板且全身能通过时调整脚高。
  // 离缝后最多跟随 2 m，每步仍核对实体和门；不改水平位置、分区或路径。
  if (M.distance({ x:px, y:floor+.15, z:pz }, { x:0, y:-1, z:0 }, rise+.3) !== Infinity ||
      map.doors?.blocks?.(x,z,px,pz,y) ||
      !M.clearWalk(x,start,z,dx/len,dz/len,len,end,(a,b)=>map.terrainHeight(a,b))) return floor;
  bot.seam = { x:px, z:pz, poly, left:near ? 2 : tail-len };
  return end;
}
const BREACH_CHANCE = .15;   // PMC Bot 过关着的门时踹开的概率 (离线端机器人设置 BREACH_CHANCE_100)
// 难度 (开局「游戏设置」的 AI 难度、波次自带的难度; raid.js 给 b.diff): 用户 2026-12-22「简单难度人机跟锁头一样」。
// 以前难度只乘命中率 0.85–1.3, 一看到人当帧就开火。现在四项一起变: 看到后多久才开第一枪 (秒)、命中率倍数、转身快慢、多远看得见 (米)
export const BOT_DIFF = {
  easy: { react: [1.1, 1.9], acc: .5, turn: .55, see: 50 },
  normal: { react: [.55, 1.05], acc: 1, turn: 1, see: 80 },
  hard: { react: [.3, .6], acc: 1.15, turn: 1.25, see: 95 },
  impossible: { react: [.12, .3], acc: 1.3, turn: 1.6, see: 110 },
};

// 所有难度和角色共用最后这一步。先把原先超过 100% 的近距离概率封顶，
// 再下调 10%，避免高技能首领仍然发发精准。「同在线」和随机只负责选档。
export function preciseShotChance(raw) { return Math.min(1, Math.max(0, raw)) * .9; }

export class Bot {
  constructor(map, world, pos, opts = {}) {
    this.id = botId++; this.map = map; this.world = world; this.x = pos.x; this.y = pos.y; this.z = pos.z; this.poly = pos.poly; this.yaw = Math.random() * Math.PI * 2;
    this.stationary = pos.stationary === true;
    if (this.stationary && Number.isFinite(pos.yaw)) this.yaw = pos.yaw;
    // PMC Bot (pmcbots.js): 玩家同款部位血量 (PART_MAX)、阵营 USEC / BEAR、原版人物搭配 opts.parts、身上装备 opts.gear (死后掉落)
    this.pmc = !!opts.pmc; this.side = opts.side || null; this.gearItems = opts.gear || null;
    this.body = new Body(1, this.pmc ? undefined : opts.health ? opts.health : opts.boss ? BOSS_HEALTH : BOT_HEALTH[Math.random() * BOT_HEALTH.length | 0]); this.boss = !!opts.boss; this.name = opts.name || (opts.boss ? '首领 基拉' : `Scav ${this.id}`);
    this.voice=opts.voice||(opts.boss?'Killa':pickVoice());   // 嗓子一局不变 (bottalk.js)
    this.cargoRole = opts.cargoRole || (this.pmc ? 'pmc'+this.side : opts.wearRole === 'marksman' ? 'marksman' : opts.kitRole || (opts.boss ? 'bossKilla' : 'assault'));
    this.carry = opts.carry || null; this.kit = opts.kit || (opts.weapon ? null : takeKit(opts.kitRole || 'assault')); this.reloads = 0;   // 配装: 改过的枪 / 弹种 / 备弹匣 (botkit.js)
    this.weapon = this.kit?.weapon || ITEMS[opts.weapon || pickWeighted(BOT_WEAPONS.filter(([k]) => ITEMS[k]))]; this.loaded = this.weapon.mag; this.cool = 0; this.reload = 0; this.burst = 0;
    this.state = 'patrol'; this.path = null; this.pathI = 0; this.target = null; this.lastSeen = null; this.seenT = -100; this.stateT = 0; this.speed = 2.2; this.height = 1.75; this.radius = 0.42;
    this.sight = opts.sight || 0; this.falloff = opts.falloff || 55; this.post = null; this.own = null;   // post: 守位 (posts.js); own: 上了固定武器时收起来的自己那把
    this.skill = opts.skill ?? (opts.boss ? 1.3 : 0.55 + Math.random() * 0.5); this.alive = true; this.lootRolled = false; this.hearT = 0;
    this.crouch = false; this.crouchT = 2 + Math.random() * 3; this.moving = false; this.px = this.x; this.pz = this.z; this.cur = 0; this.dirX = this.dirZ = 0;
    if (world.chars) { this.buildCharacter(world, opts); return; }
    this.initGear(opts.gear, !!opts.fullGear);
    // 可视 (人物资源不可用时的回退): 胶囊
    const g = new THREE.Group(); const matBody = new THREE.MeshLambertMaterial({ color: opts.boss ? 0x7a1f1f : (0x3d4a3a + ((Math.random() * 0x202020) | 0)) }); const matHead = new THREE.MeshLambertMaterial({ color: 0xc9a27e });
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.75, 4, 8), matBody); torso.position.y = 1.0; g.add(torso);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), matHead); head.position.y = this.height - 0.12; g.add(head);
    if (this.weapon.mesh && world.items) { const gun = world.items.create(this.weapon.key, 1, (grp, rec) => { const pose = world.items.constructor.weaponPose(rec); const inner = grp.children[0]; if (inner) inner.position.set(-pose.center[0], -pose.center[1], -pose.center[2]); grp.quaternion.copy(pose.q); }); gun.position.set(0.22, 1.25, -0.3); g.add(gun); }
    else { const gun = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, 0.7), new THREE.MeshLambertMaterial({ color: 0x222222 })); gun.position.set(0.2, 1.25, -0.35); g.add(gun); }
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.6, 0.26), new THREE.MeshLambertMaterial({ color: 0x2b2b30 })); legs.position.y = 0.3; g.add(legs);
    g.traverse(part=>{if(part.isMesh)part.receiveShadow=true;});
    this.mesh = g; this.world.scene.add(g); this.syncMesh();
  }
  // 原版人物骨骼网格 (characters.js): 身体 + 装备共用一套骨骼, 枪模由 IK 双手持握
  initGear(supplied, full) {
    const gear = botGear(supplied, this.char, full);
    this.gearSlots = gear.slots; this.gearItems = gear.items;
    this.gearState = this.world.gearOf?.(this.gearSlots);
    this.cargo = makeCargo(this.cargoRole, this.gearSlots);
  }
  buildCharacter(world, opts) {
    const wearRole = opts.wearRole || (opts.kitRole === 'marksman' ? 'marksman' : 'scav');
    const look = !opts.parts && !opts.boss ? world.chars.look?.(wearRole) : null;
    let parts = opts.parts || look?.parts || (opts.boss ? world.chars.boss() : world.chars.randomScav());
    let gear = opts.gear ?? (look ? Object.fromEntries(look.gear) : null);
    // Missing sniper appearance data may reuse a body, never the assault equipment pool.
    if (wearRole === 'marksman' && !look && !opts.parts) { parts = parts.filter(p => !world.chars.meta.meshes[p]?.slot); gear ??= {}; }
    const ch = world.chars.create(parts); this.char = ch; this.mesh = ch.root;
    this.initGear(gear, !!opts.fullGear);
    if (this.weapon.mesh && world.items) {
      world.items.createHeld(this.kit?.gun || this.weapon.key, ch, 1, this.kit ? 'bot' : true);
    } else ch.setWeapon(new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, 0.7), new THREE.MeshLambertMaterial({ color: 0x222222 })), { L: 0.7, h: 0.08 });
    ch.weaponAction?.('prepare', { weapon: this.weapon, items: world.items });   // 预载这把枪的第三人称原版动作 (离线端 simple 片段, 没有再用 Lite .fpa)
    this.world.scene.add(ch.root); this.syncMesh();
  }
  syncMesh() { this.mesh.position.set(this.x, this.y, this.z); this.mesh.rotation.y = this.yaw; }
  // 踹门: 站住播离线端 Stand_Kick 全身动作, 踢中那一刻门才开 (时刻和玩家同一套 doorActions.KICK); 没有骨骼模型时直接踹开
  startKick(door) { if (this.state === 'combat') return false; if (!this.char) return door.kick(true); this.kickOp = { d: door, t: 0, clip: KICK.ok, dur: KICK.dur, exit: KICK.free / KICK.dur }; return true; }
  stepKick(dt) {
    const O = this.kickOp; if (!O) return null; const s = (O.s || 0) + dt, d = O.d; if (!this.alive) return this.kickOp = null;
    const a = Math.atan2(-(d.o.x + d.leaf.x * .6 - this.x), -(d.o.z + d.leaf.z * .6 - this.z)) - this.yaw; if (s < .5) this.yaw += Math.atan2(Math.sin(a), Math.cos(a)) * -Math.expm1(-dt * 10);
    if ((O.s || 0) < KICK.at && s >= KICK.at && !d.kick(true) && d.target < .5) d.toggle();   // 这 0.6 秒里门被别人动过: 照常开
    O.s = s; O.t = Math.min(1, s / KICK.dur); if (s >= KICK.free) this.kickOp = null; return O;
  }
  animate(dt, player) {
    if (!this.char || dt <= 0) return; const kick = this.stepKick(dt); const vx = (this.x - this.px) / dt, vz = (this.z - this.pz) / dt; this.px = this.x; this.pz = this.z;
    const dist = Math.hypot(player.x - this.x, player.y - this.y, player.z - this.z); let pitch = 0;
    if (this.state === 'combat' && this.lastSeen) { const h = Math.hypot(this.lastSeen.x - this.x, this.lastSeen.z - this.z); pitch = Math.max(-0.9, Math.min(0.9, Math.atan2(this.lastSeen.y + 1.3 - (this.y + (this.crouch ? 1.05 : 1.45)), h || 1))); }
    const s = this.poseS ||= { grounded: true, sprint: false }; s.vx = this.alive ? vx : 0; s.vz = this.alive ? vz : 0; s.yaw = this.yaw; s.crouch = this.crouch; s.pitch = pitch; s.sprint = !!this.nade?.run && Math.hypot(vx, vz) > 3.5; s.aiming = this.state === 'combat' && !s.sprint;   /* 躲雷时是跑 (botnade.js), 枪不端着 */ s.action = bodyAction(kick) || this.melee?.pose(dt, Math.hypot(vx, vz)) || this.world?.botnades?.pose(this, dt); s.dist = dist; s.phase = (this.soundGait || 0) / 2;
    // 战局里 (raid.poseLate) 活人先不算姿势, 等镜头定了由 poseBots 只算看得见的; 踢门、挥锤 (上面) 和换弹 / 开火动作的钟照样每帧走。死人的布娃娃当场推进
    if (this.alive && this.world?.poseLate && this.char.lib.motion) { this.char.tpw?.update(dt); this.poseDt = (this.poseDt || 0) + dt; return; }
    this.poseDt = 0; if (this.culled && !this.world?.poseLate) { this.culled = false; this.mesh.visible = true; }
    this.char.update(dt, s);
  }
  // 把攒着没算的姿势现在补上 (重新进画面 / 轮到了 / 被打死 / 在近处看不见的地方开枪)。时间封顶 0.5 秒; 超过 1 秒没算过的身体直接朝向瞄准方向, 免得转过去时看到补播转身
  poseNow() {
    const c = this.char, t = this.poseDt || 0; if (!c || !(t > 0) || c.dead) return false; this.poseDt = 0;
    if (t > 1 && c.animator) c.animator.bodyYaw = null; c.pose(Math.min(t, .5), this.poseS); return true;
  }
  pos() { return { x: this.x, y: this.y, z: this.z, poly: this.poly }; }
  eye() { return { x: this.x, y: this.y + (this.crouch ? 1.1 : 1.6), z: this.z }; }
  die() { if (this.own) mount(this, false);
    if (!this.alive) return; this.poseNow();   // 布娃娃从死前那一刻的姿势开始倒
    if(this.friendlyHit)this.world.log[this.boss?'bossKills':'friendlyKills']++;
    this.alive = false; this.body.dead = true; this.crouch = false; this.melee?.die(); this.height = 1.75;
    if (this.char) {
      // 布娃娃: 身体整体速度 + 命中部位沿弹道方向的冲量 (只有玩家会打 Bot, 方向取玩家 → Bot)
      const pl = this.world.player, dir = pl ? new THREE.Vector3(this.x - pl.x, 0.15, this.z - pl.z).normalize() : null;
      this.char.die({ map: this.map, y: this.y, velocity: new THREE.Vector3(this.dirX * this.cur, 0, this.dirZ * this.cur), impulse: dir && { dir, bone: HIT_BODY[this.lastHit?.part] || 'Base_HumanSpine3' } });
    } else { this.mesh.rotation.z = Math.PI / 2; this.mesh.position.y = this.y + 0.3; this.mesh.rotation.y = this.yaw; }
    let items; if (this.kit) items = this.kit.loot(this.loaded, this.reloads);   // 手里那把真枪 (改法 / 剩的弹都一样)、背枪、手枪、没用完的弹匣
    else { const gun = makeItem(this.weapon.key); gun.loaded = Math.max(0, this.loaded); items = [gun]; }
    const ammo = !this.kit && Object.values(ITEMS).find(d => d.cat === 'ammo' && d.type === this.weapon.ammo);
    if (ammo) items.push(makeItem(ammo.key, 10 + ((Math.random() * 40) | 0)));
    if (this.cargo?.length) items.push(...this.cargo); // 已在出生时决定，不再额外塞通用池
    // 身上的装备在生成时已经物品化，死亡只转交原实例（含插板和耐久）。
    // Worn equipment was already created at spawn; no fixed extra armor on death.
    const knife = this.knife === undefined ? rollKnife({ role: this.role || (this.boss ? 'bossKilla' : null), side: this.side?.toLowerCase(), pmc: this.pmc }) : this.knife; if (knife) items.push(makeItem(knife));   // 刀鞘 (melee.js)
    this.world.wearBack?.(this.gearState);
    if (Array.isArray(this.gearItems)) items.push(...this.gearItems.filter(Boolean));   // 全部 Bot：身上的物品（带本局耐久），PMC 额外携带物也保留
    for (const id of this.carry || []) items.push(makeItem(id));   // 首领口袋里带的 (bosses.js carry)
    for (const id of this.world.botnades?.died(this) || []) items.push(makeItem(id));   // 身上剩下的手雷
    this.world.addCorpse(this, items);
  }
  // approach: 走不到的目标 (隔着锁着的门 / 站在箱顶这种孤岛上) 就走到离它最近的地方停下 (追玩家用); 否则返回 false。
  // 走不到的结果 1.5 s 内不重算 (原来搜索状态下每帧白算一次 A*)
  setPathTo(pt, approach = false) {
    if (this.stationary) { this.path = null; return false; }
    if (this.pathWait > 0) return false;
    const at = this.map.locate(pt.x, pt.z, pt.y, 3), dst = at ? { ...pt, poly: at.poly, y: at.y ?? pt.y } : this.map.nearestNav(pt.x, pt.y, pt.z, 4);
    if (!dst) { this.path = null; this.pathWait = 1.5; return false; }
    const Z = this.map.doorNav, reach = !Z || Z.joined(this.poly, dst.poly);
    this.path = reach || approach ? this.map.findPath(this.pos(), dst, reach ? 6000 : 2500, approach) : null;
    this.pathI = 0; this.pathDst = dst;
    // 临时终点或投影后的声源可能就在脚边，下一帧会立刻被当成已到达。等一会儿再试。
    if (approach && this.path?.length === 1) {
      const [x, y, z] = this.path[0];
      if (Math.hypot(x - this.x, z - this.z) < .5) {
        if (x !== dst.x || y !== dst.y || z !== dst.z) this.path = null;
        else this.pathWait = 1.5;
      }
    }
    if (!this.path || !reach) this.pathWait = 1.5;
    return !!this.path;
  }
  // 走路查门 (离线端: Bot 走到路上关着的门前停下, 开门, 等门扇让开再过; 锁着的门洞没有导航面 = 墙, 见 doornav.js)。
  // 返回 true = 这一帧站住。前方 1.2 m 的路上有没锁的门先开, 离门扇 0.45 m 还没让开就等; 锁着的门真要跨过去时停下重新寻路
  doorHold(fx, fz, st) {
    const D = this.map.doors; if (!D?.crossed) return false; if (this.kickOp) return true;
    let x = this.x, z = this.z, left = 1.2, near = null; const close = Math.max(st, 0.45);
    for (let i = this.pathI; i < this.path.length && left > 0; i++) {   // 沿折线往前看
      const dx = this.path[i][0] - x, dz = this.path[i][2] - z, d = Math.hypot(dx, dz); if (d < 1e-6) continue;
      const s = Math.min(d, left), nx = x + dx / d * s, nz = z + dz / d * s, door = D.crossed(x, z, nx, nz, this.y);
      // 沿路径 0.45 m 内要过的门 = near (按直线看会把拐弯前面、根本不经过的门也算进来, 站在那里等它开)
      const r = close - (1.2 - left); if (door && r > 0 && D.crossed(x, z, x + dx / d * Math.min(s, r), z + dz / d * Math.min(s, r), this.y)) near = door;
      if (door && !door.locked) {
        // PMC Bot 有 15% 直接踹开 (离线端 BREACH_CHANCE_100 = 15; 只踹没锁的, 站在踹得开的一侧才踹)
        if (door.target !== 1 && !(this.pmc && door.breach?.(this.x, this.z) === 2 && Math.random() < BREACH_CHANCE && this.startKick(door))) door.toggle(); break;
      }
      x = nx; z = nz; left -= s;
    }
    if (!near) return false;
    if (!near.locked) return true;
    if (!D.crossed(this.x, this.z, this.x + fx * st, this.z + fz * st, this.y)) return false;
    this.path = null; return true;   // 路径不会经过锁着的门 (findCorridor 跳过), 走到这里只会是起点就贴着它: 放弃这条路, 下次重新选
  }
  // 开着的门扇照样是一块板 (doors.openLeaf): 顺着板滑到外沿再绕过去。返回 true = 这一帧已经挪过了。
  // 2 秒还绕不开 (门扇贴着墙角) 就从门扇里穿过去, 不能卡死
  leafSlide(fx, fz, st, dt, gx, gz) {
    if (this.leafSkip > 0) { this.leafSkip -= dt; return false; }
    const L = this.map.doors?.openLeaf?.(this.x, this.z, this.x + fx * st, this.z + fz * st, this.y, .2); if (!L) { this.leafT = Math.max(0, (this.leafT || 0) - dt * .5); return false; }
    if ((this.leafT = (this.leafT || 0) + dt) > 2) { this.leafT = 0; this.leafSkip = 1.5; return false; }
    const ox = L.d.o.x, oz = L.d.o.z, gn = ((gx - ox) * -L.tz + (gz - oz) * L.tx) * L.side, gu = (gx - ox) * L.tx + (gz - oz) * L.tz, over = gn < .2 && gu > 0;
    if (Math.abs(gn) < .26 && gu > -.1 && gu < L.l + .2 && this.pathI < this.path.length - 1) this.pathI++;   // 这个拐点压在门扇上, 走不到: 直接朝下一个
      // 目标在板的另一面: 要从外沿绕过去
    let tx = L.tx, tz = L.tz, s = over ? 1 : fx * tx + fz * tz;
    if (L.u > L.l) { const rx = this.x - ox - tx * L.l, rz = this.z - oz - tz * L.l, n = Math.hypot(rx, rz) || 1; tx = rz / n; tz = -rx / n; s = over ? L.side : fx * tx + fz * tz; }   // 在外沿: 绕着圆头走
    s = Math.sign(s) || 1; for (const k of [s, -s]) { const x = this.x + tx * k * st, z = this.z + tz * k * st, l = this.map.locate(x, z, this.y, 2.2); if (!l) continue; this.x = x; this.z = z; this.y = l.y; this.poly = l.poly; return true; }
    return true;
  }
  // 沿路径走: 起步加速、终点前按剩余距离减速；到路点时把剩下的步长接着走向下一段 (原来每个路点原地停一帧, 腿会顿一下)。
  // 路径是走廊拉绳后的拐点 (map.findPath), 中间拐点必须真的走到 (提前转向会切过墙角走出导航网格), 只有终点允许 0.5 m 误差
  followPath(dt, speed, facePath = true) {
    if (this.stationary) { this.path = null; this.cur = 0; return false; }
    const path = this.path; if (!path || this.pathI >= path.length) return false;
    const last = path.length - 1; let left = Infinity;   // 最后几个路点内按剩余路程减速 (最后一段很短时也来得及)
    if (last - this.pathI < 4) { left = Math.hypot(path[this.pathI][0] - this.x, path[this.pathI][2] - this.z); for (let i = this.pathI; i < last; i++) left += Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][2] - path[i][2]); }
    // 铁丝限制的是 MOVE 树的 Speed 参数。Bot 路径使用米/秒，按当前姿态换算。
    const contactLimit=Math.min(this.barbedSpeedLimit??Infinity,this.obstacleSpeedLimit??Infinity);
    if (Number.isFinite(contactLimit)) speed = Math.min(speed, moveGait(contactLimit, this.crouch ? 0 : 1).v);
    const want = Math.min(speed, Math.sqrt(2 * BOT_ACC * Math.max(0, left - 0.5)) + 0.15);
    this.cur = Math.max(0, this.cur + Math.max(-2 * BOT_ACC * dt, Math.min(BOT_ACC * dt, want - this.cur)));
    let step = this.cur * dt, fx = 0, fz = 0;
    for (let guard = 0; guard < 8 && this.pathI < path.length; guard++) {
      const [tx, , tz] = path[this.pathI]; const dx = tx - this.x, dz = tz - this.z, d = Math.hypot(dx, dz);
      if (d < (this.pathI === last ? 0.5 : 1e-3)) { this.pathI++; continue; }
      fx = dx / d; fz = dz / d; if (step <= 1e-6) break;
      const st = Math.min(d, step); if (this.doorHold(fx, fz, st)) { this.cur = 0; break; }
      if (this.leafSlide(fx, fz, st, dt, tx, tz)) break;   // 顺着开着的门扇绕过去
      let nx = this.x + fx * st, nz = this.z + fz * st, l = this.map.locate(nx, nz, this.y, 2.2);
      // 被挤离路径 (滑停、状态切换) 后直线擦出导航网格: 先沿 x 或 z 单独滑, 再从当前位置重新规划, 都不行才跳过这个路点
      if (!l) for (const [ax, az] of [[fx * st, 0], [0, fz * st]]) { if (Math.abs(ax) + Math.abs(az) < 1e-4) continue; const t = this.map.locate(this.x + ax, this.z + az, this.y, 2.2); if (t) { nx = this.x + ax; nz = this.z + az; l = t; break; } }
      if (!l && this.pathDst && this.replanAt !== path) { const dst = this.pathDst, p = this.map.findPath(this.pos(), dst, 6000); if (p) { this.path = p; this.pathI = 0; this.replanAt = p; return true; } }
      if (!l) { this.pathI++; break; }
      this.y = botFootY(this, nx, nz, l);
      this.x = nx; this.z = nz; this.poly = l.poly; step -= st; if (step <= 1e-6) break;
    }
    if (fx || fz) {
      this.dirX = fx; this.dirZ = fz;
      if (facePath) {
        let dy = Math.atan2(-fx, -fz) - this.yaw;
        while (dy > Math.PI) dy -= 2 * Math.PI; while (dy < -Math.PI) dy += 2 * Math.PI;
        this.yaw += dy * Math.min(1, dt * 6);
      }
    }
    if (this.path && this.pathI >= path.length) this.cur = Math.min(this.cur, 0.3);
    return true;
  }
  // 这一帧没走路 (状态切换、到近距离停下射击) 时顺着原方向减速滑停, 不在一帧内从走速变成 0
  coast(dt) {
    if (this.stationary) { this.cur = 0; return; }
    if (this.cur <= 0) return; this.cur = Math.max(0, this.cur - 2 * BOT_ACC * dt); if (!this.cur || !this.dirX && !this.dirZ) return;
    const nx = this.x + this.dirX * this.cur * dt, nz = this.z + this.dirZ * this.cur * dt, l = this.map.locate(nx, nz, this.y, 2.2);
    if (l && !this.map.doors?.crossed?.(this.x, this.z, nx, nz, this.y) && !this.map.doors?.openLeaf?.(this.x, this.z, nx, nz, this.y, .2)) { this.x = nx; this.z = nz; this.y = l.y; this.poly = l.poly; } else this.cur = 0;
  }
  // 看人看哪几个点, 照离线端敌人感知 (EnemyInfo 构造 0x1eff1b0 / CheckLook 0x1464fe0): 躯干一定单独查, 头在远 / 中 / 近三张部位表里都有, 任一露出来就算看见。
  // 头 = 镜头 (蹲、趴、探头都跟着走), 躯干 = 身体模型的胸 (raid.updateBodyView 每帧给)。以前固定看脚上 1.31 米: 蹲着趴着也按站着算, 隔着矮掩体照样被看见。四肢 (90 米内也查) 没做
  // 多远看得见没动: 离线端 VisibleDistance 120 / 142 米要配「越远发现越慢」和 5 米外草木挡视线, 这两样没做, 单放远会变成隔着树丛立刻开枪
  canSee(p) { const e = this.eye(); if (this.blindT > 0 || this.world?.throws?.hides(e, p.camPos?.() ?? p)) return false;   // 被闪光弹闪瞎 / 隔着烟幕 (throwblast.js)
    const dx = p.x - this.x, dz = p.z - this.z; const d = Math.hypot(dx, dz); if (d > Math.max(this.sight, this.boss ? 70 : 55)*normalScale(this) || d > (this.world?.botnades?.sight(this) ?? Infinity)) return false;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw); const cos = (dx * fx + dz * fz) / (d || 1); if (this.state === 'patrol' && cos < 0.2) return false; // 约 ±78°
    const c = p.camPos?.() ?? {x:p.x,y:p.y+(p.height||1.75)*.75,z:p.z};
    return observeTarget(this,p,e,c,d);
  }
  clearTo(e, c) { const M = this.map; if (M.lineOfSight(e, c)) return true;
    // 隔着铁栅门 (杆距约 13 cm): 一条射线正好打在杆子上不算挡住, 左右各挪 6 cm 再看
    if (!M.doors?.barsBetween?.(e, c)) return false; const l = Math.hypot(c.x - e.x, c.z - e.z) || 1, sx = -(c.z - e.z) / l * .06, sz = (c.x - e.x) / l * .06;
    return [1, -1].some(s => M.lineOfSight({ x: e.x + sx * s, y: e.y, z: e.z + sz * s }, { x: c.x + sx * s, y: c.y, z: c.z + sz * s })); }
  hear(pos, loud) {
    if (this.world.hostile?.(this) === false || Math.hypot(pos.x-this.x,pos.z-this.z) >= loud) return;
    if (this.post || this.stationary || this.marksman) {
      if (this.state === 'patrol') { this.watch = { ...pos }; this.watchT = 5; }
      return;
    }
    if (this.state === 'combat' && this.sawLast) return; // 延迟到达的枪声不覆盖目击位置
    rememberTip(this, pos);
    if (this.state === 'patrol') { this.state = 'search'; this.stateT = 0; this.path = null; this.tactics = null; }
  }
  // 听到枪声 (hearing.js gunshotHeard, 离线端 HEAR_DELAY_WHEN_PEACE): 过 delay 秒才反应; 近的过去查看, 远的原地转向声音 3 秒
  listen(h) { if (this.world.botnades?.deaf(this)) return; if (this.world.hostile?.(this) !== false && (!this.noise || h.come && !this.noise.come)) this.noise = { ...h }; }
  reactNoise(dt) { const h = this.noise; if (!h || (h.delay -= dt) > 0) return; this.noise = null; if (h.come) { this.watchT = 0; this.hear(h.at, Infinity); } else if (this.state === 'patrol') { this.watch = h.at; this.watchT = 3; } }
  get prof() { return BOT_DIFF[this.diff] || BOT_DIFF.normal; }
  update(dt, player) {
    if (!this.alive) { this.animate(dt, player); return; } this.body.tick(dt, undefined, this.bodyStep ||= {}); if (this.body.dead) { this.die(); this.animate(dt, player); return; }
    this.cool = Math.max(0, this.cool - dt); this.reactNoise(dt); if (this.blindT > 0) this.blindT -= dt;
    // 第一枪可能早于下一次感知。短时受击记忆跨过巡逻/搜索到战斗的切换。
    if (this.lastHit !== this.observedHit) {
      this.observedHit = this.lastHit;
      if (this.lastHit?.dmg > 0) this.underFireT = 1.5;
    } else if (this.underFireT > 0) this.underFireT -= dt;
    if (this.reload > 0) {
      this.reload -= dt;
      if (this.reloadSounds?.length) {
        playCues(this.reloadSounds, this.reloadTotal - this.reload, this.world.audio, this.weapon, this, player);
      }
      if (this.reload <= 0) { this.loaded = this.weapon.mag; if (!this.own) this.reloads++; }
    }
    this.stateT += dt; this.pathWait = Math.max(0, (this.pathWait || 0) - dt); const px = player.x, py = player.y, pz = player.z; const dist = Math.hypot(px - this.x, pz - this.z);
    // 感知 (降频)
    this.perceiveT = (this.perceiveT || 0) - dt; let sees = false;
    // 开枪时提前采样并重置计时，防止刚躲回墙后还被跟枪。与下一次常规感知合并。
    const sample = this.perceiveT <= 0 || (this.sawLast && this.cool <= 0 &&
      this.reload <= 0 && this.loaded > 0 && this.reactT <= dt &&
      !this.nade?.op && !this.nade?.run && !this.melee?.on);
    if (sample) {
      this.perceiveT = 0.25 + Math.random() * 0.2;
      sees = !player.body.dead && dist < Math.max(this.prof.see, this.sight)*normalScale(this) && this.canSee(player) && this.world.hostile?.(this, true)!==false;
      this.contactDelay = sees ? onContact(this,player,dist) : 0;
    } else sees = this.sawLast && !player.body.dead;
    this.sawLast = sees;
    if (sees) { if (this.state !== 'combat' || this.seenT > 2.5) this.reactT = ((this.contactDelay||0) + this.prof.react[0] + Math.random() * (this.prof.react[1] - this.prof.react[0]) * (this.state === 'combat' ? .5 : 1))/normalScale(this); else if(this.contactDelay>0)this.reactT=Math.max(this.reactT||0,this.contactDelay); this.contactDelay=0;   // 刚发现 / 跟丢一会儿又看见: 先瞄一下才开枪
      if (sample || !this.lastSeen) this.lastSeen = { x: px, y: py, z: pz };
      this.seenT = 0;
      if (this.state !== 'combat') {
        this.state = 'combat'; this.stateT = 0; this.path = null; this.tactics = null; this.reportAt = 0;
        this.world.onBotAlert?.(this);
      }
      if (sample) reportContact(this);
    } else this.seenT += dt;
    const spd = this.speed * this.body.mobility(); const x0 = this.x, z0 = this.z;
    if (this.world.botnades?.step(this, dt, player, sees, dist)) { /* 扔雷 / 躲雷 (botnade.js) */ }
    else if (this.state === 'patrol') {
      if (this.watchT > 0) { this.watchT -= dt; let dy = Math.atan2(this.x - this.watch.x, this.z - this.watch.z) - this.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); this.yaw += dy * Math.min(1, dt * 4); }
      else if (this.post) stand(this, dt, spd * 0.8);
      else if (this.stationary) { /* Scene rooftop post: turn and shoot, no ground path. */ }
      else if (!this.path || this.pathI >= this.path.length) { if (this.stateT > 2 + Math.random() * 4) { const nav = this.map.nav, cc = nav.comp?.[this.poly], Z = this.map.doorNav; const t = this.map.randomNavPoint(p => Math.hypot(nav.cx[p] - this.x, nav.cz[p] - this.z) < 60 && Math.abs(nav.cy[p] - this.y) < 6 && (cc === undefined || nav.comp[p] === cc) && (!Z || Z.joined(this.poly, p))); if (t) this.setPathTo(t); this.stateT = 0; } }
      else this.followPath(dt, spd * 0.8);
    } else if (this.state === 'search') {
      const coordinated = searchTeam(this, dt, spd);
      if (!coordinated && this.lastSeen && (!this.path || this.pathI >= this.path.length)) {
        // 声源可能在眼睛高度，允许同层的身高差；不能隔一层楼就算搜过了。
        const q = this.lastSeen;
        if (Math.hypot(q.x - this.x, q.z - this.z) > 3 || Math.abs(q.y - this.y) > 2) investigate(this, q);
        else this.lastSeen = null;
      }
      if (!coordinated && this.path) this.followPath(dt, spd);
      if (this.stateT > SEARCH_TIME || (!this.lastSeen && this.stateT > 6)) {
        this.state = 'patrol'; this.stateT = 0; this.path = null; this.lastSeen = null; this.tactics = null;
      }
    } else if (this.state === 'combat') {
      if (MELEE_ROLES.has(this.role)) this.melee ||= new BotMelee(this, rollKnife({ role: this.role }));
      const melee = !!this.melee?.update(dt, player, sees, dist);   // 塔吉拉的大锤 (botmelee.js)
      // 面向玩家
      if (this.lastSeen) { const dx = this.lastSeen.x - this.x, dz = this.lastSeen.z - this.z; const want = Math.atan2(-dx, -dz); let dy = want - this.yaw; while (dy > Math.PI) dy -= 2 * Math.PI; while (dy < -Math.PI) dy += 2 * Math.PI; this.yaw += dy * Math.min(1, dt * (4 * this.skill + 2) * this.prof.turn * normalScale(this)); }
      if (melee) { /* 这一帧在冲 / 挥锤 */ }
      else if (sees) {
        // 仅交火分支要传出位置；和 lastSeen 保持独立，外部留存或修改目标不影响记忆。
        const pp = { x: px, y: py, z: pz };
        if (this.post?.gun) { mount(this, inSector(this, pp, dist)); if (this.own) track(this, pp, dt); }
        // 射击
        if (this.loaded <= 0 && this.reload <= 0) {
          const tp = !this.own && this.char?.tpw, got = this.weapon.mag, route = tp?.reloadSec?.(got) || 0, sec = this.weapon.emptyReloadSec || 0; this.reloadTotal = this.reload = route > sec * 1.6 ? route : sec || 2.5;   // 离线端第三人称的秒数, 没有的按换弹路线原速 (以前一律 2.5 秒); M3 那个秒数只是塞一发的, 逐发装满要按路线
          if (this.world.audio && !this.own) { const anim = tp?.cueAnim?.(got), k = anim && this.reload / (tp.reloadSec(got) || 1); this.reloadSounds = anim ? reloadCues(this.weapon, got, true, this.reload / k, anim).filter(c => c[1]).map(([t, s]) => [t * k, s]) : reloadCues(this.weapon, got, true, this.reload); }
          if (!this.own) this.char?.weaponAction('reload', { weapon: this.weapon, total: this.reloadTotal, loaded: 0, got: this.weapon.mag });   // 第三人称换弹动作 (tpweapon.js)
        }
        if ((this.reactT = (this.reactT || 0) - dt) <= 0 && this.cool <= 0 && this.reload <= 0 && this.loaded > 0) {
          const auto = fullAuto(this.weapon); this.loaded--; this.burst++;
          this.cool = auto ? 60 / Math.min(this.weapon.rpm, 420) : shotGap(this, dist, this.world.fpLib?.gun?.(this.weapon.key));   // 单发: 离线端 Bot 扣扳机的间隔 (botfire.js), 以前直接用目录的 rpm (手枪 2 秒一枪、SR-25 0.09 秒一枪)
          if (auto && this.burst >= (this.weapon.burst || (this.own ? 6 : 3) + ((Math.random() * 4) | 0))) { this.cool += this.weapon.wait || 0.5 + Math.random() * 0.8; this.burst = 0; }
          const baseAcc = this.skill * (this.weapon.pellets ? 0.55 : 0.7); let p = baseAcc * this.prof.acc * Math.exp(-dist / (this.own ? this.weapon.falloff : this.falloff)); if (player.crouch) p *= 0.75; if (player.moving > 0.3) p *= 0.75; if (player.sprint) p *= 0.6;
          if (dist < 22) this.poseNow();   // 20 米内看不见的枪也有枪口光 / 抛壳 (shoteffects), 要按现在的枪口位置
          this.fired = true;
          // When physical aim is available, do not roll a second generic hit/miss.
          const tracked=lineInfantry(this)&&this.contactTarget===player&&!!player.hitVolumes&&!this.weapon.grenade;
          this.world.botShot(this, pp, tracked || Math.random() < preciseShotChance(p*(player.hitVolumes ? normalScale(this) : 1)));
          if (!this.own) this.char?.weaponAction('fire', { weapon: this.weapon });
        }
        combatMove(this, dt, spd, true);
      } else if (this.world.botnades?.blindShoot(this, dt, player)) { /* 被闪瞎 / 隔着烟, 朝最后看见的地方打 */ }
      else {
        if (this.post || this.stationary || this.marksman) {
          if (this.seenT > 7) { this.state = 'patrol'; this.stateT = 0; this.path = null; this.watchT = 0; }
        } else if (this.seenT > (this.boss ? 12 : LOST_HOLD)) {
          this.state = 'search'; this.stateT = 0; this.path = null; this.tactics = null;
        } else combatMove(this, dt, spd, false);
      }
    }
    if (this.x === x0 && this.z === z0) this.coast(dt);
    // 蹲姿: 交战中原地射击时随机蹲下, 移动时起身 (蹲下时命中盒变矮)
    this.moving = Math.hypot(this.x - x0, this.z - z0) > 1e-4; this.crouchT -= dt;
    if (this.moving) this.crouch = false; else if (this.crouchT <= 0) { this.crouchT = 3 + Math.random() * 5; this.crouch = this.state === 'combat' && sees && dist > 10 && Math.random() < 0.5; }
    this.speedNow=dt>0?Math.hypot(this.x-x0,this.z-z0)/dt:0;
    this.target=this.crouch?GAIT.crouch:GAIT.stand;
    const before=Math.floor((this.soundGait||0)*2);
    if(this.speedNow>.1)this.soundGait=(this.soundGait||0)+2*dt/this.target.T*Math.min(1,this.speedNow/this.target.v);
    if(Math.floor((this.soundGait||0)*2)!==before)this.world.audio?.step(false,this,null,undefined,player);
    this.height = this.crouch ? 1.25 : 1.75;
    this.syncMesh(); this.animate(dt, player);
  }
}

// ---- 每帧只给看得见的 Bot 算姿势 ----
// 开关: raid.poseLate = true (进局时设一次)。这时 Bot.update 只攒时间, 由 raid.loop 在镜头最终确定以后 (后坐、死亡镜头、检视动画都加完, 画之前) 调一次 poseBots。没开时 Bot.update 里当场算, 和以前一样。
// 画面外: 不算姿势, 整个人不显示 (连带不算骨骼矩阵, characters.js)。画面里: 35 米内每帧, 90 米内每秒 30 次, 再远每秒 15 次, 按战局时间 (raid.t) 算, 各 Bot 错开; 一进画面当帧就算。
// scopeFov = 倍镜里那一层画面的视角 (度, 没开倍镜 = null): 远处的 Bot 按放大以后的距离算, 镜子里照样满帧。返回这一帧的人数 (raid.poseStats)
const _pm = new THREE.Matrix4(), _fr = new THREE.Frustum(), _sp = new THREE.Sphere(new THREE.Vector3(), 2), NEAR_POSE = 35, MID_POSE = 90;
export function poseBots(raid, camera, { scopeFov = null } = {}) {
  camera.updateMatrixWorld(); _fr.setFromProjectionMatrix(_pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const e = camera.matrixWorld.elements, near = Math.min(1, Math.tan(Math.min(camera.fov, scopeFov || 180) * Math.PI / 360) / Math.tan(25 * Math.PI / 180)), t = raid.t || 0, S = raid.poseStats ||= { bots: 0, seen: 0, posed: 0 }; S.bots = S.seen = S.posed = 0;
  for (const b of raid.bots) {
    const ch = b.char; if (!ch) continue; S.bots++; _sp.center.set(b.x, b.y + .9, b.z); const was = b.culled, seen = _fr.intersectsSphere(_sp);
    ch.root.visible = seen; b.culled = !seen; if (seen) S.seen++; else if (!b.alive || !raid.lighting?.shadows?.wants(b)) continue;   // 人不在画面里但影子可能在: 姿势照算 (shadows.js)
    if (!b.alive) continue;
    const d = Math.hypot(b.x - e[12], b.y + .9 - e[13], b.z - e[14]) * near, hz = d < NEAR_POSE ? 0 : d < MID_POSE ? 30 : 15, slot = hz && hz * 1e7 + Math.floor(t * hz + (b.id % 8 + .5) / 8);
    if (hz && slot === b.poseSlot && !was) continue; b.poseSlot = slot; if (b.poseNow()) S.posed++;
  }
  return S;
}
