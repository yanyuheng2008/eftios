import { GYRO_GAIN, gyroStep } from './gyro.js';
import { clearWeaponRounds, updateWeaponRounds } from './roundModels.js';
import { takeTerminalMission, renderTerminalFrame } from './terminalRaid.js';
import { terminalCanFinish } from './terminalRun.js';
import { settings, applyVideo, shadowConfig, MOBILE, autoPacer as PACER } from './settings.js';
import { screen } from './upscale.js';
import { HitScreen } from './hiteffects.js';
import { applyPcCameraRoll } from './pcLeanRuntime.js';
import { DeathCam, deathCause } from './deathcam.js';
import { MapLighting } from './maplighting.js';
import { skyUniforms, AutoExposure, HeightFog, SOFT_STYLE, ORIGINAL_STYLE, styleUniforms } from './lightingpipe.js';
import { TodExposure, TodFog, TOD_STYLES, powered, icebreakerSky } from './todlight.js';
// raid.js - 战局: 三维场景、主循环、掉落、撤离、机器人与射击
import * as THREE from '../lib/three.module.js';
import { bindBoreasFolder } from './boreasStory.js';
import { fitted, toggleTube, loadTube, fireTube } from './underbarrel.js';
import { Player, PARTS, PART_NAMES, POSE_EYE_BLEND_SECONDS } from './player.js';
import { WeaponState, AMMO_FOR } from './weapons.js';
import { actionCues, animCues, reloadCues, playCues } from './guncues.js';
import { beginWindowGlass } from './windowGlass.js';
import { applyDynamicContainers, restoreDynamicContainers } from './dynamicContainers.js';
import { advanceRound, traceShot } from './flight.js';
import { solveAim, coiSpread, pelletDirs, energyFraction, roundFor, loadBallistics } from './ballistics.js';
import { EquipOps } from './equipOps.js';
import { zeroNow } from './zeroing.js';
import { dropRaised } from './headgear.js';
import { loadRecoil, poseRecoil, IdleSway, POSE_SWAY, zeroRange } from './recoil.js';
import { EFT, loadEFT, PART_INDEX, eftGear, eftWearBack, eftPlateSet, eftEvents, eftLocal, overlapsPoseHead, eftLimbCollider, eftArmorEvent, eftWounds, eftBodyCollider } from './damage.js';
import { collide } from './penetration.js';
import { feed, nextRound, chamberFromFeed } from './itemTree.js';
import { TUNING } from './weapondata.js';
import { ShotEffects } from './shoteffects.js';
import { Bot, poseBots } from './ai.js';
import { assaultPoint, lineInfantry, trackedRound, suppressImpact, clearHeadAxis } from './botTargeting.js';
import { silenced, gunshotHeard, GUNSHOT_EVERY } from './hearing.js';
import { SearchSound, openSound } from './searchsound.js';
import { itemSound, warmSounds, landSound } from './itemsounds.js';
import { ITEMS, rollContainer, rollTable, LOOSE_LOOT, CONTAINER_LOOT, makeItem } from './items.js';
import { usableKey } from './keyUsage.js';
import { Grid, encloses, gridTree } from './inventory.js';
import { GUN_SLOTS } from './itemSize.js';
import { openKit } from './kit.js';
import { toggleFull } from './fullscreen.js';
import { openRaidPage } from './raidPages.js';
import { spawnPMCs } from './pmcbots.js';
import { DEFAULTS as RULES0, skyOf, botsOf, bossesOf, SKILL } from './raidrules.js';   // 开局前的「游戏设置」
import { Rain } from './rain.js';
import { Snow } from './snow.js';
import { ShipBeams } from './shipBeams.js';
import { shipStyle } from './shipNight.js';
import { Talk } from './bottalk.js';
import { PlayerComms } from './playerComms.js';
import { Melee, meleeBatch, strike } from './melee.js';
import { UseItems } from './useitems.js';
import { Throwables } from './throws.js';
import { blastSpec, armed, detonate, warmBlast } from './ammoBlast.js';
import { BotNades } from './botnade.js';
import { raidLog, lootXP, recoveryXP, skillEffects, skillValues, skillLevel, isElite, weaponClass, weaponPractice, fenceRules, selectExits, scavHostile, SkillTrainer, masteryOf } from './progression.js';
import { loadWeights, carried, itemWeight } from './weight.js';
import { MoveSway } from './movesway.js';
import { WalkView } from './walkview.js';
import { loadMeds, medData, medKind, medTarget, resourceOf, isFood, canUse, applyMedUse, stopMedUse, MedRun, medCount, medSeconds, bestMed, handyMeds } from './meds.js';
import { pickPlayerSpawn, pickBosses, BotDirector, groupPoints, exitsForEntry, rollExits } from './spawns.js';
import { kabanBorn } from './streetsKaban.js';
import { Factions } from './factions.js';
import { LootSearch } from './lootsearch.js';
import { CorpseLoot } from './corpse.js';
import { GroundSpot, bagSlot } from './groundloot.js';
import { clash } from './gearBlocks.js';
import { linkContainers, fallbackCrates } from './lootmodels.js';
import { isTouch } from './input.js';
import { pickTarget } from './pick.js';   // 准星对着什么 (离线端的交互射线)
import { selectRaidContainers, rollRaidSpot, rollRaidContainer, lootDoor } from './pcloot.js';
import { placeOn, GUN_FRAME, MOD_FRAME } from './lootplace.js';
import { LootPlacer } from './lootjob.js';   // 开局那一批在后台线程算
import { settleAdded } from './lootSeparate.js';
import { Lids } from './lids.js';
import { Switches, NO_POWER } from './switches.js';
import { ExitReqs, stepExtraction } from './exitreq.js';
import { Transits, TRANSITS } from './transit.js';
import { Hazards } from './hazards.js';
import { manPosts, guarded, lob, GUNS } from './posts.js';   // 雷区 / 边界狙击; 守位的敌人和固定武器
import { climbGap } from './mechs.js';   // 储备站峭壁撤离的装备条件
import { Raiders } from './raiders.js';   // 实验室的掠夺者
import { BOSSES, bossOf, bossOpts, bossGear, nightBoss } from './bosses.js';
import { hasKit } from './botkit.js';
import { overlay, el, toast, $ } from './ui.js';
import { FPAnimLib, FPAnimator, FPRig, FPParts, reloadQueue, reloadRoute, gunWithMags, routeStep, leftHandRetarget, ribcageScale, aimForward, offlineAim, lerpK, AIM_RATE } from './fpanim.js';
import { HandLayer, VaultArms } from './handsanim.js';
import { mountFor, MountedParts } from './assembly.js';
import { ScopeView } from './scope.js';
import { updateSightControls, openSights, nextSight, pickSight, zoomSpec } from './sightControls.js';
import { MALF, MALF_NAME, MD, loadMalf, rollMalf, shotWear, gunSpec, checkText } from './malfunction.js';
import { jamAction } from './raidmenu.js';
import { MagCheck, setMagCheck } from './magcheck.js';
import { reloadHint } from './magload.js';
import { OpticView, opticSens } from './optic.js';
import { budget, Relief, RefreshMeter, frameDue, BagPace } from './framebudget.js';
import { DoorBatch } from './doorbatch.js';   // 不在转的门合在一起画
import { seg } from './perfseg.js';
import { tagPrograms } from './drawsort.js';
import { trimParts } from './partlod.js';
import { Primer } from './primer.js';
import { perflog } from './perflog.js';   // 自动采集帧数 (服务器收才开)
import { DoorNav } from './doornav.js';
import { FreeLook } from './freelook.js';   // 小眼睛: 转头不转身
import { DoorActions, spendKey } from './doorActions.js';
import { SearchHands, hideRight, REACH } from './searchhands.js';   // 搜东西 / 开背包时的手, 界面背后的画面
import { BagBlur } from './bagblur.js';
import { waistRing, waistShift, bodyAction } from './fpbody.js';   // 低头看到的自己: 腰口不进画面
import { describe, nextPick, NO_ROOM } from './interactions.js';   // 交互菜单有哪些选项
import { actionMenu } from './actionMenu.js';
import { beamColor } from './raidinfo.js';   // 撤离点光柱跟着名单走

// 战局时长 (秒): 地点 base 的 EscapeTimeLimit (分钟), tools/export_spawns.py 写进 spawns.json 的 director.time; 没有时按 40 分钟
export const raidTime = (m) => (m?.spawns?.director?.time ?? 40) * 60;
export const BOT_COUNT = 15;   // 每局 Bot 数 (另有 35% 概率刷首领); 选择地点界面显示人数用
// 视场角 (原版 Factory/Weapons/Data/SourceView.tsv 第一列 65, 夹在 50–75; 每帧 0x67821d4: 开镜混合 += (目标-当前)·min(10·dt,1),
// 目标 FOV = 65 - 15·开镜混合, 当前 FOV += (目标-当前)·min(6·dt,1)。是 EFT 习惯的垂直 FOV, 原版用 2·atan(tan(v/2)·宽高比) 换成 UE 水平 FOV;
// 第一人称手臂和世界用同一个 FOV (倍镜另算)。Three 的 fov 就是垂直的, 直接用)
const VIEW = { fov: 65, aimDrop: 15, sprintRate: 5.832 };
// 开镜 / 关镜 / 换瞄具时视场的走法 (0x6405e0 SetFov(目标, 1 秒) → 协程 0x3dea700): 每帧 视场 = 目标 + (现在 − 目标) × k, k 从 1 起每秒减 1 → 起步慢、中间快、收尾慢, 0.15 秒走一半, 0.32 秒走完 95%。
// 60 帧下连乘的极限 = exp(60·∫ln(1−t)dt), 这样写和帧率无关
const _fovInt = t => t >= 1 ? -1 : -(1 - t) * Math.log(1 - t) - t;
export const fovStep = (t, dt) => t + dt >= 1 ? 0 : Math.exp(60 * (_fovInt(t + dt) - _fovInt(t)));
// 倍镜 (0x6782ea4 分支, 设置「关 全屏放大」= 默认): 只有 pak Factory/Weapons/Data/Loadout.json 里 optic_high_magnification > 1 的枪
//   (SPEAR / M1AX: TANGO6T 1–6×, AXMC: Hensoldt 4–16×), 加上出厂配件瞄具 zoom > 1 的 (装枪 0x65bfe44 用 Workbench.json 选项覆盖:
//   DVL10 的 ADO P4 3–9×, Loadout 没写视场 → 默认 24° / 3.2°)。开镜混合 b ≥ 0.58 时 sm = smoothstep((b−0.58)/0.4) (≥0.98 取 1):
//   第一人称 FOV → lerp(T, 35, sm); 世界 FOV = 2·atan(tan(T/2) / lerp(1, 倍率, sm)) (整个画面放大); 两者照常 6/s 逼近。T = 65 − 15·b。
//   倍率 (0x664d644): 缩放档 z∈[0,1] (0x664d5d8, 键位「增大 / 减小瞄具倍率」每次 ±0.25, 换弹 / 动作中不能调) 先在 scope_low_fov…scope_high_fov 间插值,
//   再按 1/tan(fov/2) 在两端之间的比例映射到 optic_magnification…optic_high_magnification。「开 仅镜内放大」(镜内画中画) 没做。
const SCOPES = { SPEAR: { mag: [1, 6], fov: [24, 3.2] }, M1AX: { mag: [1, 6], fov: [24, 3.2] }, AXMC: { mag: [4, 16], fov: [6, 1.2] }, DVL10: { mag: [3, 9], fov: [24, 3.2] } };
// Lite 网格自带的倍镜 = 离线端哪面镜子 (模板 id, partrig.json): TANGO6T 1-6x / Hensoldt FF 4-16x56 / NcSTAR ADO P4 3-9x42
const LITE_SCOPES = { SPEAR: '6567e7681265c8a131069b0f', M1AX: '6567e7681265c8a131069b0f', AXMC: '56ea70acd2720b844b8b4594', DVL10: '5dfe6104585a0c3e995c7b82' };
export function scopeMag(sc, z) {
  const c = d => 1 / Math.tan(d * Math.PI / 360), lo = c(sc.fov[0]), hi = c(sc.fov[1]), cur = c(sc.fov[0] + (sc.fov[1] - sc.fov[0]) * z);
  const t = Math.abs(hi - lo) > 1e-8 ? (cur - lo) / (hi - lo) : (hi <= cur ? 1 : 0);
  return sc.mag[0] + (sc.mag[1] - sc.mag[0]) * Math.min(1, Math.max(0, t));
}
export function scopeFov(sc, base, blend, z) {   // -> [世界 FOV, 第一人称 FOV]
  const x = Math.min(1, Math.max(0, (blend - 0.58) / 0.4)), sm = !sc || blend < 0.58 ? 0 : blend >= 0.98 ? 1 : x * x * (3 - 2 * x);
  if (!sm) return [base, base];
  const m = 1 + (scopeMag(sc, z) - 1) * sm;
  return [Math.atan(Math.tan(base * Math.PI / 360) / m) * 360 / Math.PI, base + (35 - base) * sm];
}
const fpLib = new FPAnimLib('./assets/fpanim'), magTpl = mag => { const d = ITEMS[mag?.id]; return d && (d.id in (fpLib.json?.magIndex || {}) ? d.id : d.piece?.[2] || d.id); };   // 补容量的弹匣用它参照的那只
const vaultArms = new VaultArms('./assets/fpanim');   // 翻越 / 攀爬的双臂和镜头轨迹 (tools/export_vault.py)
const handLayer = new HandLayer('./assets/fpanim');   // 原版左手交互动作 (tools/export_loot_hands.py)
// 搜容器 / 摸尸: 先伸手 REACH 秒再打开搜刮界面, 界面背后手接着翻 (searchhands.js)
const opticView = new OpticView('./assets/weapons/offline');   // PC 离线端倍镜画中画 (optic.js)
const scopeView = new ScopeView('./assets/weapons');   // 倍镜开孔 + 分划 / 遮罩 (tools/export_scopes.py, scope.js)
const smoothstep = (x) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
// 武器操作 → 原版动作名; 没有动作的枪用 AK74N 的时长 (秒)
import { walkItem as mountedParts, tplOf as partTemplate } from './equipData.js';
import { foldable as foldedStock } from './foldstock.js';
const OPS = { checkmode: 'firemode_check', checkmag: 'check_0', checkchamber: 'check_chamber', inspect: 'look', firemode: 'firemode_0' };
const OP_DUR = { check_0: 4.3667, check_chamber: 2.8667, look: 3.3333, firemode_0: 1.1667 };
// 冲刺镜头 (原版 SprintCamera.bin, 0x670e5e4): 步态相位小数部分 × (点数-1) 线性插值, 返回 [前, 右, 上] 厘米
function sprintCamAt(sc, phase) {
  const n = sc.pts.length; if (n < 2) return sc.pts[0] || [0, 0, 0];
  const f = (phase - Math.floor(phase)) * (n - 1), i = Math.min(n - 2, Math.floor(f)), a = f - i, p = sc.pts[i], q = sc.pts[i + 1];
  return [p[0] + (q[0] - p[0]) * a, p[1] + (q[1] - p[1]) * a, p[2] + (q[2] - p[2]) * a];
}
// 第一人称手臂: 身体网格挂在相机下, 眼睛 (头骨前上方) 对准相机原点; 视角枪模位置 (相机空间)
const FP = { rig: new THREE.Vector3(0, -1.69, -0.06), rigAim: new THREE.Vector3(-0.02, -0.11, -0.17), hip: new THREE.Vector3(0.17, -0.2, -0.36), aim: new THREE.Vector3(0, -0.082, -0.48), hipPistol: new THREE.Vector3(0.13, -0.17, -0.44), aimPistol: new THREE.Vector3(0, -0.06, -0.56) };
const aimCue = d => /pistol|revolver/i.test(d.sub || '') || d.holster ? 'Pistol' : /smg|submachine/i.test(d.sub || '') ? 'Smg' : /machine|lmg/i.test(d.sub || '') ? 'Machinegun' : 'Riffle';   // 举枪声分四类
const _qRcInv=new THREE.Quaternion(),_vRc=new THREE.Vector3();
const _fm = new THREE.Matrix4(), _fx = new THREE.Vector3(), _fy = new THREE.Vector3(), _fz = new THREE.Vector3();
const METER = new RefreshMeter(), still = () => {}, pacing = () => MOBILE && !settings.fps;   // 锁帧: 只有帧数限制选「自动」才管 (用户 2026-12-22 定: 选了 120 就使劲往满了跑, 不许替他降) (冲更高帧数时动态分辨率和上传预算仍按 60 算, 不为了冲帧降画面), 不看动态性能调节开没开; 锁在哪一档和刷新率跨局留着
// 这几个遍历在每帧的主视图和开镜路径上共用。不给每扇门、每个人的枪创建捕获当前判定的临时函数。
// nV 只管主画面，镜内的 nL 和投影不能跟着隐藏。地形和草的包围盒已经是世界坐标。
function wallTerrain(group, S) {
  if (!group || S && !group.visible) return;
  const objects = group.children;
  for (let i = 0; i < objects.length; i++) {
    const m = objects[i]; if (!m.isMesh || S && !m.visible) continue;
    const b = m.geometry.boundingBox; if (!b) continue;
    const a = b.min, z = b.max;
    m.nV = S && S.hidden((a.x + z.x) / 2, (a.y + z.y) / 2, (a.z + z.z) / 2, (z.x - a.x) / 2, (z.y - a.y) / 2, (z.z - a.z) / 2) ? 0 : undefined;
  }
}
function wallLoose(l, S) {
  const m = l?.mesh?.children[0]; if (!m || S && !l.mesh.visible || !l.size) return;
  const r = l.size / 2 + .05;
  m.nV = S && S.hidden(l.x, l.y, l.z, r, r, r) ? 0 : undefined;
}
function wallHideGun(o) { if (o.isMesh) o.nV = 0; }

// 按原有日志的实际增量显示，经验仍只在战局结束时入账。
const LOOT_ACTION={found:'发现物品',searches:'搜索完成',picked:'拾取物品'};
function recordLoot(raid,key,count=1){
  raid.log[key]+=count;
  raid.hud?.experience?.(LOOT_ACTION[key],lootXP({[key]:count},raid.bonuses?.attentionElite),count);
}
function recordRecovery(raid,r){
  const log=raid.log, before=recoveryXP(log), food=Math.max(0,r.energy), water=Math.max(0,r.hydration);
  log.healed+=r.healed;log.food+=food;log.water+=water;
  // 恢复量可以有小数。用累计值的整数差，避免每次治疗单独四舍五入。
  const points=Math.floor(recoveryXP(log))-Math.floor(before);
  if(points>0)raid.hud?.experience?.(r.healed>0?'治疗':food>0&&water>0?'补充能量和水分':water>0?'补水':'进食',points);
}
function wallShowGun(o) { if (o.isMesh) o.nV = undefined; }

export class Raid {
  constructor(ctx) {
    Object.assign(this, ctx); // renderer, map, loadout, hud, input, audio, onEnd, scavMode
    this.terminalMission = takeTerminalMission(this);
    const m = this.map; this.scene = new THREE.Scene(); this.scene.background = new THREE.Color(0x9fb3c8); this.scene.fog = new THREE.Fog(0x9fb3c8, 60, 420); this.setupLighting(m);
    this.camera = new THREE.PerspectiveCamera(VIEW.fov, innerWidth / innerHeight, 0.08, 900); this.camera.rotation.order = 'YXZ'; this.aimBlend = 0; this.sprintCamK = 0; this.look = new FreeLook(); this.viewCfg = VIEW; fpLib.index().then(i => { this.sprintCam = i?.sprintCamera || null; });
    this.lighting = new MapLighting(this.scene,m.lights,m.lightingConfig); this.lighting.setShadows(shadowConfig()); this.applyLightStyle();
    this.sun = this.lighting.sun; if (m.lightingConfig?.sun?.lux === 0) this.sun.visible = false;   // 夜间室内图 (工厂夜) 没有平行光: 整盏关掉, 连同阴影图 (视角场景的那盏是克隆的, 跟着关)
    this.scene.add(m.group);
    this.player = new Player(m);this.player.proneClips=this.chars?.proneMotion?.meta.clips;vaultArms.load().then(()=>{this.player.vaultClips=vaultArms.clips;});
    this.log=raidLog();this.trainer=new SkillTrainer();this.trainT=0;this.groundLoot=new WeakSet();this.bonuses=skillEffects(this.scavMode?ctx.career?.scav:ctx.career);this.player.applySkills(this.bonuses);
    // 负重 (weight.js)：力量技能「负重能力」放大全部负重上限，精英力量已装备武器不计重
    {const c=this.scavMode?ctx.career?.scav:ctx.career;this.carryK=1+(skillValues(c).fx.carry||0);this.eliteStrength=isElite(c,'Strength');this.loadT=0;loadWeights();loadMeds();this.player.body.eliteVitality=isElite(c,'Vitality');}   // 精英活力：出血自停 (离线端 EliteVitalityDuration)
    const spawnPt = this.spawn = pickPlayerSpawn(m, m.spawns, this.scavMode ? 'scav' : 'pmc'); this.entry = spawnPt.entry;   // 原版出生点 + 入场区 (spawns.js)
    this.player.spawnAt(spawnPt.x, spawnPt.y, spawnPt.z, spawnPt.yaw);
    this.player.armor = this.loadout.slots.armor; this.player.helmet = this.loadout.slots.helmet;
    this.scavRules=this.scavMode?fenceRules(ctx.career):null;
    this.hazards=new Hazards(this,m.hazards||null);this.factions=new Factions({side:this.scavMode?'scav':'pmc',fence:this.scavRules,faction:this.scavMode?null:String(this.side||'usec').toLowerCase(),guard:m.hazards?.watch?pl=>guarded(this,pl):null,onEvent:(type,bot)=>this.onFaction(type,bot)});   // 敌我关系 (factions.js)
    const exits=m.raidExtracts?.(this.scavMode) || m.extracts;   // 原版撤离点 (map.js loadExtracts)
    // PMC: 只开放本局入场区的撤离点, 按 Lite Chance 开放 (spawns.js); Scav: 只有分到的那几个 (progression.js selectExits)
    this.extracts=!this.scavMode&&m.spawns?rollExits(exitsForEntry(exits,m.spawns,this.entry),m.spawns):selectExits(exits,this.scavRules,Math.random,this.spawn);
    this.time = this.raidTime = raidTime(m); this.kills = 0; this.ended = false; this.extractT = 0; this.searching = null; this.medT = 0; this.rounds = []; this.hitfx = new HitScreen(this.renderer, screen); this.effects = new ShotEffects(this.scene, this); loadBallistics(); loadEFT(); loadRecoil(); loadMalf(); this.weaponIdx = 0; this.visT = 0; this.hudT = 0; this.mmT = 0; this.t = 0;
    this.doors = m.doors || null; this.doors?.reset(); if (this.doors) m.doorNav ||= this.doors.nav = new DoorNav(m, this.doors); if (this.doors) this.doors.audio = this.audio; this.melee = new Melee(this); this.use = new UseItems(this); this.throws = new Throwables(this); this.botnades = new BotNades(this); this.setupWeapons(); this.setupLoot(); this.setupQuests(); this.setupBots(); if (this.botRules !== null) { spawnPMCs(this); } this.tuneBots(); this.buildViewmodel(); this.buildExtractMarkers();
    // 破窗和碰撞覆盖属于本局；换装也会调用 setupWeapons，不能重新挂载或复原窗格。
    this.windowGlass = beginWindowGlass(m);
    this.audio.voice=this.scavMode?'scav1':String(this.side).toUpperCase()==='BEAR'?'bear1':'usec4'; this.talk = new Talk(this); this.comms = new PlayerComms(this);   // 人机说话 (bottalk.js) / 玩家的手势和语音 (playerComms.js)
    this.audioReady = this.audio.prepareGuns([...this.weapons, ...this.bots.map(b => b.weapon), ...this.hazardSounds()],
      this.items?.packs.offline?.meta?.meshes, this.map);
    this.equip = new EquipOps(this, opticView); this.input.setEnabled(true); this.hud.show(true);
    for (const e of this.extracts) e.wasOn = undefined;
    { const c = this.scavMode ? ctx.career?.scav : ctx.career; setMagCheck(this.magCheck = new MagCheck({ skill: () => skillLevel(c, 'MagDrills'), speed: () => this.bonuses.magDrills, owned: it => isElite(c, 'MagDrills') && this.loadout.allItems().includes(it) })); this.magCheck.start(this.loadout); }

    this.relief = new Relief(); this.primer = new Primer(this.renderer, this); this.lighting.shadows.attach(this); this.poseLate = true;   // 人机的姿势等镜头定了再算, 看不见的不算 (ai.js poseBots)
     screen.dyn.reset(); this.loop = this.loop.bind(this); this.last = performance.now(); requestAnimationFrame(this.loop);
    this.onResize = () => { this.camera.aspect = this.vmCamera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix(); this.vmCamera.updateProjectionMatrix(); applyVideo(this); this.renderer.setSize(innerWidth, innerHeight); if (this.closeKit) this.renderFrame(); }; addEventListener('resize', this.onResize);   // 开着背包转屏: 画布被清空了, 补画一帧当背景
  }
  setupWeapons() {
    const prev=this.weapons || [];
    this.weapons=GUN_SLOTS.map(slot=>{
      const item=this.loadout.slots[slot];
      if (!item) return null;
      const prior=prev.find(w=>w?.item===item);
      if (prior) prior.syncBuild();
      const w=prior || new WeaponState(item);
      const tube=fitted(w);
      w.hasTube=!!tube;
      if(w.tube && w.tube!==tube)w.tube=null;
      return w;
    });
    if(!this.weapons[this.weaponIdx])this.weaponIdx=Math.max(0,this.weapons.findIndex(Boolean));
    loadBallistics().then(()=>{for(const w of this.weapons)if(w&&roundFor(w.def,this.topRound(w)).boom){warmBlast(this,true);break;}});   // 榴弹发射器: 爆炸声先解好
    // Pin newly looted/equipped weapons too, not only the spawn loadout.
    const defs=[...this.weapons,...this.botGuns()];   // 自己的枪给 WeaponState: 枪声按实际装没装消音器挑
    const token=this.audioPrepareToken={};
    this.audioPending=!!this.audio.ctx&&this.weapons.some(w=>w&&!this.audio.gunReady(w));
    this.audioReady=this.audio.prepareGuns?.(defs,this.items?.packs.offline?.meta?.meshes,this.map);
    Promise.resolve(this.audioReady).then(()=>{if(this.audioPrepareToken===token)this.audioPending=false;})
      .catch(e=>{if(this.audioPrepareToken===token)this.audioPending=false;console.warn('weapon audio preload',e);});
    this.hudT=0;
  }
  get weapon() { return this.melee?.active || this.use?.active || this.throws?.active ? null : this.weapons[this.weaponIdx] || null; }   // 拿着刀 (melee.js)、药、手雷 (throws.js) 时手里没有枪
  // 视角模型 (枪 + 第一人称手臂) 单独一个场景/相机渲染: 固定视场角 (瞄准缩放不放大手臂), 清深度后叠加 (不穿墙)
  buildViewmodel() {
    this.vmScene = new THREE.Scene(); this.vmCamera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.03, 10); this.vmScene.add(this.vmCamera);
    for (const l of this.scene.children) if (l.isLight) { const c = l.clone(); c.castShadow=false; if (l.isDirectionalLight) { c.position.copy(l.position); c.target.position.copy(l.target.position); this.vmScene.add(c.target); } this.vmScene.add(c); }
    this.vm = new THREE.Group(); this.vmGun = new THREE.Group(); this.vm.add(this.vmGun);
    this.flash=this.effects.flash(); this.flash.position.set(0,.02,-.55);this.vm.add(this.flash);
    this.vmFrame = new THREE.Object3D(); this.vmGun.add(this.vmFrame); this.reloadK = 0; this.sprintK = 0; this.aimK = 0; this.breathK = 0; this.fpCfg = FP;
    if (this.chars) {   // 第一人称手臂: 用身体网格, 只保留手臂骨骼 (Scav 模式随机 Scav 身体, PMC 用 USEC)
      // PC 离线端第一人称手臂 = 独立的 hands 外观 (人物模型会话导出, pc.json kind 'hands'; PMC 按阵营 player.<side>.hands, Scav 用 wild_body_1_firsthands); 没有时退回 Lite 身体
      const M = this.chars.meta.meshes, pcHands = this.scavMode ? 'wild_body_1_firsthands' : (this.chars.playerParts?.(null, this.side, this.playerLook)?.find(n => M[n]?.kind === 'hands') || (String(this.side).toUpperCase() === 'BEAR' ? 'bear_hands_skin' : 'usec_hands_skin'));
      const body = M[pcHands] ? pcHands : this.scavMode ? this.chars.randomScavLite()[0] : 'USECCommando'; this.fp = this.chars.create([body], { fp: true }); this.fp.root.position.copy(FP.rig); this.vmCamera.add(this.fp.root);
      // 原版动作用的枪模 / 枪口火光: 挂在手臂模型空间 (fp.inner), 每帧按 weapon / fireport 骨骼摆
      this.fpGun = new THREE.Group(); this.fpGun.visible = false; this.fp.inner.add(this.fpGun);
      this.fpFlash=this.effects.flash();this.fp.inner.add(this.fpFlash);
      this.fpLib = fpLib; this.hands = handLayer; handLayer.cancel(); handLayer.load();
      for (const w of this.weapons) if (w) fpLib.get(w.def.motion || w.def.model || mountFor(w.item.id)?.motion);
      // 低头看得到的自己: 原版 SK_PlayerBodyView* (只有骨盆/腿/躯干, 没有头和手臂), 放在主场景里随步态/蹲姿动画
      // 离线端: 本局玩家外观 (PMC = 阵营默认, Scav = 随机 Scav 外观, pcchars.js), 低头看到的是外观里的裤子 (pants_* 自带靴子)
      this.playerLook = this.scavMode ? this.chars.look?.('scav', Math.random, { equip: false })?.parts || null : null;
      const legs = this.chars.playerParts?.(null, this.side, this.playerLook)?.find(n => this.chars.meta.meshes[n]?.kind === 'feet');
      const bv = [legs, this.scavMode ? null : 'PlayerBodyView_USECCommando', 'PlayerBodyView'].find(n => n && this.chars.meta.meshes[n]);
      if (bv) { this.bodyView = this.chars.create([bv], { lowerBody: true }); this.scene.add(this.bodyView.root); this.setupBodyShadow(bv); }
    }
    this.vm.position.copy(this.fp ? FP.hip : new THREE.Vector3(0.22, -0.2, -0.45)); this.vmCamera.add(this.vm); this.scene.add(this.camera); this.refreshViewmodel();
  }
  // 第一人称枪模: 使用武器的原版网格 (枪身沿 X 轴, 旋转到朝 -Z); drawIn: 切枪后播原版拔枪动作 (switch_hands_in), 播完才能开火
  needsDrawArm(w,A) {
    return !!(w && A?.weapon===w && this.handLoaded?.has(w.item) && w.loaded>0 && !w.missing && !w.malf && !w.reloading && A.anim.has('draw_arm'));
  }
  refreshViewmodel(drawIn = false) {
    this.fpa?.skin?.skeleton.dispose();
    for (const c of [...this.vmGun.children]) this.vmGun.remove(c); this.vmGun.add(this.vmFrame); this.vmGun.visible = true;
    if (this.fpa) { clearWeaponRounds(this.fpa); if (this.fpa.rig.cam) this.aimCam = this.fpa.rig.cam; this.fpa.rig.reset(); this.fpa = null; } this.sightFrom = null; this.vmPending = false; if (this.fpGun) { for (const c of [...this.fpGun.children]) this.fpGun.remove(c); this.fpGun.visible = false; }
    const token = this.fpToken = {}, finish = () => { if (drawIn && this.fpToken === token) this.switching = null; };
    const w = this.weapon; if (!w) return finish();
    const d = w.def, plain = () => this.plainGun(w, d, token);
    // 离线端装配 (weaponRig.js) 的枪: 瞄准点 / 左手 / 枪口点按实际配件算。Lite 网格的枪没改过配件时照旧 (出厂带倍镜的离线枪也走离线端网格)
    const lite = d.useOfflineMesh === false && !w.custom && d.offlineMount?.sight?.kind !== 'scope';
    let mount = mountFor(w.item.id, lite ? null : d.offlineMount);
    // motion: 动作 (fpanim.json weapons 的键; PC 离线端动作族 'eft/<族>', tools/export_offline_fpanim.py), model: Lite 网格名 (离线整枪没有)
    const motion = d.motion || d.model || mount?.motion, model = d.model || motion;
    const setup = data => {
      if (this.fpToken !== token || this.ended) return; this.vmPending = false;
      if (!data) { plain(); return finish(); }
      const info = fpLib.info(motion), gun = fpLib.gun(w.item.id, w.fireMode);
      const donor=this.items.packs.weapons.meta?.meshes?.[model]?.parts;
      // PC 离线端: 弹匣显隐按 EFT 事件 MagHide / MagShow, 空仓挂机按模板 isBoltCatch, 挂机时枪机姿势 = EFT Catch 层片段 (FPParts.catchL)
      const layers = gun ? { eft: true, magHide: gun.magHide, mode: gun.boltCatch ? 1 : 0, trigger: 0, release: 1, catchClip: gun.catchClip, sel: gun.layers?.sel || {}, disarmed: gun.layers?.disarmed } : info?.layers;
      if (!lite) mount = this.rigMount(w, motion, data) || mount;
      const pm = mount?.fpParts ? { ...mount.fpParts, fp: true } : mount ? { bones: ['receiver', 'magazine', 'slide'] } : donor;
      const fpa = this.fpa = { data, model, motion, gun, weapon:w, info, mount, hand: mount?.nodes ? mount.hand : motion.startsWith('eft/') ? d.offlineMount?.hand : null, layers, sight: mount ? null : this.liteSight(model), anim:new FPAnimator(data), rig:null };
      fpa.rig=new FPRig(this.fp, data, mount?.aim || (fpa.sight ? fpa.sight.aim : offlineAim(fpLib.aim(model), gun)), w.item.id);
      fpa.rig.animator=fpa.anim;fpa.anim.graspBlend=!w.melee;
      if(!w.melee)fpa.rig.fitGlove(data,w.item.id,fpa.hand,w.kind()==='pistol',w.custom);
      fpa.rig.cam = this.aimCam || null;   // 镜头从上一把枪停下的地方接着走 (离线端镜头不跟着换枪复位)
      fpa.anim.setRoutes(gun);
      if (mount?.fpParts) fpa.parts = new FPParts(mount.fpParts, data, layers, w);   // 离线整枪: 按本族动作的骨骼刚性蒙皮 (tools/export_offline_fp_parts.py)
      else if(donor){
        const parts=new FPParts(donor,data,layers,w);
        fpa.parts=mount ? new MountedParts(mount,parts) : parts;
      }
      const onMesh = (g, rec, mesh) => {
        if (this.fpToken !== token || this.ended) return;
        if (mount) { g.position.copy(mount.pose); const L = mount.sight?.kind === 'collimator' && mount.sight.lens; if (L) for (const m of [].concat(mesh.material)) if (!m.userData.placed) m.uniforms?.uLens?.value.fromArray(L.c); }
        else if (fpa.sight) fpa.hideMats = [].concat(mesh.material).filter(m => fpa.sight.hide.includes(m.name));   // Lite 网格的镜片 / 隐形材质段, 开镜时由 optic.js 画
        else scopeView.ready.then(() => { if (this.fpToken === token) scopeView.patch(mesh, scopeView.get(model)); });
        if (pm) mesh.visible = false;   // 还没蒙皮的网格各部件都在原点, 不能画
        if (pm) this.fpSkin(g, rec, mesh, pm).then(r => {
          if (!r) return;
          if (this.fpToken !== token || this.ended) return r.sm.skeleton.dispose();
          fpa.bones = r.bones; fpa.skin = r.sm;
        }).catch(e => { mesh.visible = true; console.warn('fp parts', model, e); });
      };
      this.fpGun.add(mount?.nodes && !mount.baked ? this.items.createRigged(w.item, w.sight?.modes, onMesh) : this.items.create(w.item, 0, onMesh, !!mount && d.useOfflineMesh === false)); this.vmGun.visible = false;
      if (w.malf) this.malfPose(w);
      if (drawIn && this.fpa.anim.has('switch_hands_in')) {
        const arm=this.needsDrawArm(w,fpa);
        fpa.anim.action([arm?'draw_arm':'switch_hands_in'], {fade:0,exit:.15,onDone:()=>{
          if(arm)this.handLoaded.delete(w.item);finish();
        }});
      } else finish();
    };
    if (this.fp && this.items && motion && (mount || this.items.packs.weapons.meta?.meshes?.[model])) {
      const ready = fpLib.peek(motion); if (ready) setup(ready); else { this.vmPending = true; fpLib.get(motion).then(setup, () => setup(null)); }   // 动作还在下载: 先空着手, 不拿没有动作的备用枪模顶上 (会闪一下别的姿势)
    }
    else { plain(); finish(); }
  }
  // 没有原版动作的枪: 整枪网格挂在镜头前
  plainGun(w, d, token) {
    if (d.mesh && this.items) {
      const g = this.items.create(w.item, 0, (grp, rec) => { if (this.fpToken !== token || this.fpa) return; const pose = this.items.constructor.weaponPose(rec); const inner = grp.children[0]; if (inner) { inner.position.set(-pose.center[0], -pose.center[1], -pose.center[2]); } grp.quaternion.copy(pose.q); grp.position.set(0, 0, -pose.length * 0.15); this.flash.position.set(0, 0.02, -(pose.length * 0.65 + 0.05)); this.vmFrame.position.copy(grp.position); if (this.fp) this.fp.gunDim = { L: pose.length, h: pose.height, pistol: w.kind() === 'pistol' }; });
      this.vmGun.add(g); }
    else { const body = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.12, 0.62), new THREE.MeshLambertMaterial({ color: 0x2a2a2a })); body.position.set(0, 0, -0.2); this.vmGun.add(body); this.vmFrame.position.set(0, 0, -0.2); if (this.fp) this.fp.gunDim = { L: 0.62, h: 0.12, pistol: w.kind() === 'pistol' }; }
  }
  // 按实际配件装配 (weaponRig.js)。出厂配置用整枪网格 (baked, 部件表照 catalog); 改过配件的、带折叠机瞄 / 多档瞄具的用单件拼装。w.sight = {index 当前瞄具, modes {瞄具路由: 档位}}
  rigMount(w, motion, data) {
    const R = this.items?.assemblies?.rig, d = w.def, prefab = fpLib.gun(w.item.id)?.prefab; if (!R || !(d.offlineModel || d.aa12Rig) || !motion?.startsWith('eft/') || !prefab) return null;
    const state=w.sight ||= { index: 0, modes: {} };
    const m = R.mount(w.item, motion, fpLib.info(motion), prefab, null, w.tube?{...state,tube:ITEMS[w.tube.id].id}:state); if (!m?.aim) return null;
    m.key = w.item.id; m.baked = !w.custom && !R.dynamic(m.nodes) && !!d.offlineMount?.fpParts; m.fpParts = m.baked ? d.offlineMount.fpParts : R.parts4(m.nodes, data.bones); return m;
  }
  // Lite 网格自带倍镜的枪 (出厂没有这面镜子的物品, 但模型上有): 镜内放大照离线端同一面镜子的参数 (partrig.json), 镜片位置取 Lite 网格的
  liteSight(model) {
    const sc = scopeView.get(model), R = this.items?.assemblies?.rig, m = sc && R?.parts[LITE_SCOPES[model]]?.m?.[0], a = fpLib.aim(model); if (!m?.lens?.img || !a?.pt) return null;
    const rec = R.parts[LITE_SCOPES[model]], modes = rec.m.filter(x => x.kind === 'scope'), k = Math.min(modes.length - 1, this.weapon?.sight?.modes?.[''] || 0), s = modes[k];
    return { kind: 'scope', lens: { ...s.lens, c: sc.center, r: sc.radius }, fov: s.fov, distance: s.d, modes: modes.length, mode: k, route: '', zoom: rec.zoom?.[0], sens: s.fov.length > 1 ? rec.sens?.[0] : [rec.sens?.[0]?.[k] ?? rec.sens?.[0]?.[0]], hide: sc.hide,
      aim: { ...a, kind: 'scope', off: [s.d - a.pt[0], a.off[1], a.off[2]], eye_cm: s.d * 100 } };
  }
  // 当前瞄具 (离线端装配 / Lite 网格自带的镜子)
  get fpSight() { return this.fpa?.mount?.sight || this.fpa?.sight || null; }
  // 重新按配件算瞄准点 / 左手 / 枪口点; mesh = 连网格一起换 (档位变了、换弹时装上另一种弹匣)
  reRig(mesh = false) {
    const A = this.fpa, w = this.weapon; if (!A || A.weapon !== w) return;
    if (mesh && w.def.assembled && !w.def.aa12Rig) {   // 老式 Lite 装配只换网格。三槽 AA-12 须同步重建节点和蒙皮。
      const token = this.fpToken, old = [...this.fpGun.children], pm = this.items.packs.weapons.meta.meshes[A.model].parts;
      const g = this.items.create(w.item, 0, (g, rec, m) => { m.visible = false; this.fpSkin(g, rec, m, pm).then(r => {
        if (!r) return; if (this.fpToken !== token || this.ended) { this.fpGun.remove(g); return r.sm.skeleton.dispose(); }
        A.skin?.skeleton.dispose(); A.bones = r.bones; A.skin = r.sm; for (const c of old) this.fpGun.remove(c);
      }).catch(e => console.warn('fp parts', A.model, e)); });
      this.fpGun.add(g); return;
    }
    if (!A.mount?.nodes && !w.custom) { if (A.sight) { A.sight = this.liteSight(A.model); A.rig.setAim(A.sight.aim); } return; }
    const mount = this.rigMount(w, A.motion, A.data); if (!mount) return; if (!A.mount?.nodes) { mesh = true; A.sight = A.hideMats = null; }   // Lite 网格的枪刚变成改装枪
    const same = A.mount?.baked && mount.baked;   // 出厂整枪换上同款弹匣: 模型没变, 不用重拼
    if (A.mount && A.mount.sightIndex !== mount.sightIndex) {   // 换瞄具: 记下旧的那只, 镜内画面跟着眼睛离开它的过程收掉 (sightNow)
      const a = A.rig.aim?.off, b = mount.aim?.off, span = a && b ? Math.hypot(a[1] - b[1], a[2] - b[2]) : 0; this.sightFrom = span > .003 && this.aimBlend > .5 ? { A, sight: A.mount.sight, aim: A.rig.aim, span, zoom: w.zoomV || 0 } : null; w.zoomV = w.zoom || 0;
    }
    A.mount = mount; A.hand = mount.hand; A.rig.setAim(mount.aim); if (!mesh || same) return;
    const token = this.fpToken, old = [...this.fpGun.children], pm = { ...mount.fpParts, fp: true };
    const make = cb => mount.baked ? this.items.create(w.item, 0, cb, w.def.useOfflineMesh === false) : this.items.createRigged(w.item, w.sight.modes, cb);   // 换回出厂配置: 用整枪网格, 和拿出枪时一样 (setup)
    const g = make((g, rec, m) => { m.visible = false; g.position.copy(mount.pose); this.fpSkin(g, rec, m, pm).then(r => {
      if (!r) return; if (this.fpToken !== token || this.ended || A.mount !== mount) { this.fpGun.remove(g); return r.sm.skeleton.dispose(); }
      const parts = new FPParts(mount.fpParts, A.data, A.layers, w); parts.off = A.parts?.off || null; A.skin?.skeleton.dispose(); A.parts = parts; A.bones = r.bones; A.skin = r.sm; for (const c of old) this.fpGun.remove(c);
    }).catch(e => console.warn('fp parts', A.motion, e)); });
    this.fpGun.add(g);
  }
  // 现在眼睛正对着哪个瞄具、对上了多少 → {s, k, zoom} (镜内画面用)。换瞄具的路上: 先是旧的收掉, 再是新的打开
  sightNow() {
    const now = { s: this.fpSight, k: this.aimBlend, zoom: this.weapon?.zoomV ?? this.weapon?.zoom ?? 0 }, F = this.sightFrom, rig = this.fpa?.rig; if (!F) return now;
    const a = F.A === this.fpa ? rig.sightK(F.aim, F.span) : null, b = a == null ? null : rig.sightK(rig.aim, F.span);
    if (b == null || b > .99 || this.aimBlend < .3) { this.sightFrom = null; return now; }
    return a > .5 ? { s: F.sight, k: Math.min(this.aimBlend, a), zoom: F.zoom } : { ...now, k: Math.min(this.aimBlend, b) };
  }
  // 无级变倍 (离线端 0x306eae0): 视场匀速推到新的倍率, 速度 = 这次要变的量 × MinMaxFieldOfView.z → 每次正好用 1/z 秒 (多数镜子 0.2–0.25 秒)
  tickZoom(dt) {
    const w = this.weapon; if (!w) return; const z = w.zoom || 0, v = w.zoomV ??= z, d = z - v; if (!d) { w.zoomAt = null; return; }
    if (w.zoomAt !== z) { w.zoomRate = Math.max(w.zoomAt == null ? 0 : w.zoomRate, Math.abs(d) * (this.fpSight?.fov?.[2] || 4)); w.zoomAt = z; }
    w.zoomV = Math.abs(d) <= w.zoomRate * dt ? z : v + Math.sign(d) * w.zoomRate * dt;
  }
  // 切换瞄具 (枪上装了几个时依次轮换, 顺序见 weaponRig.sights)
  cycleSight() {
    const A = this.fpa, w = this.weapon; if (!A?.mount?.nodes || A.mount.sightCount < 2 || w.reloading || this.switching || A.anim.busy) return false;
    pickSight(w, A.mount.sightIndex, (A.mount.sightIndex + 1) % A.mount.sightCount); this.reRig(); this.audio.mechanism('selector', w.def); return true;
  }
  // 第一人称枪模换成 SkinnedMesh: 顶点按 parts/<W>.bin 的部件序号刚性蒙皮 (几何与 Bot 手里的同款枪共用, 多出的属性对普通 Mesh 无影响)。
  // 骨骼不进场景, 每帧直接写 matrixWorld = FPParts.M (枪模系), detached 绑定 + 单位逆矩阵 → 蒙皮结果就在枪模系里
  fpSkin(g, rec, mesh, pm) {
    const geo = rec.geo;
    // pm.fp: 离线整枪按本族动作骨骼的部件表 (parts/<tid>.fp.bin, 与 3 组刚体的 parts/<tid>.bin 二选一, 同一几何只用一种)
    const parts=()=>rec.part && !pm.fp ? Promise.resolve(rec.part) :
      fetch(`${rec.partsBase || this.items.packs.weapons.base}/${pm.fp ? pm.file : rec.partsFile || pm.file}`).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then(buf => new Uint8Array(buf,8,new DataView(buf).getUint32(4,true)));
    const pk = pm.fp ? 'fpPartsP' : 'partsP';
    rec[pk] ||= (pm.index ? Promise.resolve(pm.index) : parts()).then(idx => {
      const nv=idx.length; if(nv!==geo.attributes.position.count) throw new Error('weapon part count mismatch');
      const si = new Uint8Array(nv * 4), sw = new Uint8Array(nv * 4); for (let i = 0; i < nv; i++) { si[i * 4] = idx[i]; sw[i * 4] = 255; }
      geo.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(si, 4)); geo.setAttribute('skinWeight', new THREE.Uint8BufferAttribute(sw, 4, true)); return true;
    });
    return rec[pk].then(() => {
      if (mesh.parent !== g) return null;
      const sm = new THREE.SkinnedMesh(geo, mesh.material); sm.bindMode = 'detached'; sm.frustumCulled = false; sm.name = mesh.name;
      const bones = pm.bones.map(() => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; });
      sm.bind(new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4())), new THREE.Matrix4());
      g.remove(mesh); g.add(sm); g.userData.mesh = sm; return { sm, bones };
    });
  }
  // 原版 (Lite) 光照: 物理单位 + UE 高度雾 + 自动曝光 + UE 胶片色调映射 (lightingpipe.js / lighting.json); 没有 lighting.json 的地图保持旧画面
  setupLighting(m) {
    // 游戏设置里的天气 / 时间: 地图对象跨局留着, 每局都重算一遍 (没选的用默认的 11:31 晴间多云)
    this.rules ||= RULES0;
    const ship = m.world?.mapKey === 'icebreaker' || /(^|\/)icebreaker\/?$/.test(m.base);
    this.sky = ship ? icebreakerSky(m.tod?.data) : skyOf(this.rules);
    if (this.sky.snow) {
      this.snow = new Snow(m.tod);
      this.shipBeams = new ShipBeams(m);
      this.scene.add(this.snow.mesh, this.shipBeams.mesh);
    }
    if(this.terminalMission?.film)this.sky={...this.sky,hour:15};
    if (m.tod && m.lightingConfig?.tod) { const S = this.sky, o = {}; if (S.cloudiness != null) o.cloudiness = S.cloudiness; if (S.fog != null) o.fog = S.fog; m.lightingConfig = m.tod.update(S.hour ?? (+(globalThis.localStorage?.getItem('sdc_hour') || NaN) || 11.52), o); if (S.rain) { this.rain = new Rain(S.rain); this.scene.add(this.rain.mesh); } }
    const cfg = m.lightingConfig, r = this.renderer; this.lightCfg = cfg;
    if (!cfg) { r.toneMapping = THREE.NoToneMapping; r.toneMappingExposure = 1; return; }
    // 离线端时间天气光照 (todlight.js): gamma 空间合成 + 离线端雾 + Prism 色调映射和自动曝光
    if (cfg.tod) {
      this.scene.background = new THREE.Color(0, 0, 0); this.scene.fog = new TodFog(cfg.tod); r.toneMapping = THREE.CustomToneMapping; this.exposure = new TodExposure(r); this.exposureLast = null;
      cfg.tod.onChange = c => { this.lightCfg = m.lightingConfig = c; this.lighting?.setConfig(c); this.scene.fog.set(c.tod); this.applyLightStyle(); };   // 调试换时刻: sdc.map.tod.setHour(h)
      return;
    }
    if (cfg.sun?.direction) { const L = skyUniforms.sdcSkyL.value; L.set(...cfg.sun.direction, L.w); }
    this.scene.background = new THREE.Color(0, 0, 0); this.scene.fog = new HeightFog({ ...cfg.fog, skyAmbient: cfg.skyAverage });
    r.toneMapping = THREE.CustomToneMapping; this.exposure = new AutoExposure(r, cfg.exposure, cfg.tonemap); this.exposureLast = null;
  }
  // 设置 → 画面 → 光影风格: 0 柔和 (默认) / 1 原版; 战局里改了立即生效 (色调曲线按曝光正负号切, 不重编着色器)
  applyLightStyle() {
    const tod = this.map.tod, orig = settings.lightStyle === 1, fx = (settings.lightPower ?? 100) / 100, baseStyle = tod ? powered(TOD_STYLES[orig ? 'original' : 'soft'], fx) : orig ? ORIGINAL_STYLE : SOFT_STYLE;
    const st = tod?.ship ? shipStyle(baseStyle, !orig) : baseStyle;
    if (tod) { this.lighting?.setConfig(tod.setStyle(st)); this.scene.fog?.set?.(tod); } this.lighting?.setStyle?.(st); this.exposure?.setStyle(!orig, tod?.ship ? st : st.exposureBias);
    styleUniforms.foliageUp.value = st.foliageUp; skyUniforms.sdcLeafK.value = orig ? 0 : 1; skyUniforms.sdcSkyL.value.w = settings.ao ? 1 : 0; skyUniforms.sdcPop.value = orig ? 0 : (fx - 1) * 1.36; skyUniforms.sdcFx.value.set(orig ? .7 : fx, orig ? 0 : fx * (settings.ao ? 1 : 0), orig ? 0 : fx, orig ? 0 : fx); if (this.map.glow) this.map.glow.uniforms.gain.value = orig ? .6 : fx * .85; styleUniforms.groundNormal.value = st.groundNormal;
    if (this.vmScene) { const p = this.vmScene.children.find(l => l.isLightProbe), d = tod && this.vmScene.children.find(l => l.isDirectionalLight); if (p && this.lighting?.probe) p.intensity = this.lighting.probe.intensity; if (d) d.color.copy(this.lighting.sun.color); }
  }
  updateExposure(now) {
    const ex = this.exposure; if (!ex) return;
    const dt = this.exposureLast == null ? 0 : Math.min(0.25, Math.max(0, (now - this.exposureLast) / 1000)); this.exposureLast = now;
    const fog = this.scene.fog; fog.update?.(this.camera.position.y);
    // 室内图的灯光体积 (lampvolume.js): 人物 / 掉落物 / 第一人称手臂用的探针跟着相机处的灯光变
    if (this.map.bakedLighting?.updateProbes) this.map.bakedLighting.updateProbes(this.camera.position, [this.lighting.probe, this.vmProbe ||= this.vmScene?.children.find(l => l.isLightProbe)], dt);
    const u = this.map.sky?.material?.uniforms; if (u?.fogP) { u.fogP.value.set(this.lightCfg?.sky?.fog === false ? 0 : fog.near, fog.far, 0);   /* 工厂: Unity 的雾不盖天空盒 */ u.fogC.value.copy(fog.color); }
    ex.update(dt);
    // 第一人称手臂 / 枪单独一个场景画 (没有阴影); 原版是在场景里受 CSM 阴影的: 每 0.2 s 从镜头附近朝太阳打 3 条射线, 按被挡比例调视角太阳
    // 遮挡用离线端碰撞包 (渲染离线端场景时 map.shotCover, 窗玻璃 / 铁丝网不挡光 = sightSkip), 否则 Lite 的 map.cover
    const vs = this.vmSun ||= this.vmScene?.children.find(l => l.isDirectionalLight), cover = this.map.shotCover ?? this.map.cover;
    if (vs && cover) {
      this.sunVisT = (this.sunVisT || 0) - dt;
      if (this.sunVisT <= 0) {
        this.sunVisT = 0.2; const d = this.lighting.sunDir, c = this.camera.position; let lit = 0;
        for (const [ox, oy, oz] of [[0, -0.15, 0], [0.25, -0.35, 0.25], [-0.25, -0.35, -0.25]]) {
          const o = new THREE.Vector3(c.x + ox, c.y + oy, c.z + oz).addScaledVector(d, 0.3);
          if (!Number.isFinite(cover.distance(o, d, 300, null, cover.sightSkip)) && !Number.isFinite(this.map.doors?.shotDistance?.(o, d, 300, this.map.doors.sightSkip))) lit++;
        }
        this.sunVisTarget = lit / 3;
      }
      this.sunVis = this.sunVis == null ? this.sunVisTarget ?? 1 : this.sunVis + ((this.sunVisTarget ?? 1) - this.sunVis) * Math.min(1, dt * 6);
      vs.intensity = this.lighting.sun.intensity * this.sunVis;
    }
    // 室内遮光体积 (todlight.js) 不进视角场景: 按镜头处的值压手臂 / 枪的环境光 (gamma 值 ×(1−a) = 线性系数 ×(1−a)^2.4)
    const vol = this.map.tod?.indoor, vp = vol && (this.vmProbe ||= this.vmScene?.children.find(l => l.isLightProbe)); if (vp) { const c = this.camera.position; if (vol.viewProbe) vol.viewProbe(vp, this.lighting.probe, c.x, c.y, c.z, dt); else vp.intensity = this.lighting.probe.intensity * vol.viewScale(c.x, c.y, c.z) ** 2.4; }
    // Bot / 尸体的材质也接上遮光体积 (人物异步建好, 每 0.5 s 看一次新来的)
    const lit = this.volume(); if (lit && (this.lightBotsT = (this.lightBotsT ?? 0) - dt) <= 0) { this.lightBotsT = .5; this.map.tod?.setPower?.(this.map.switches?.nodes.find(n => n.mains || n.name === 'reserve_electric_switcher_lever')?.state === 4)?.then(() => { this.map.addGlow?.(); this.applyLightStyle(); });   // 合闸后灯亮了: 光晕重新认一遍
      for (const b of this.bots) if (b.mesh && b.litParts !== b.mesh.children.length) { b.litParts = b.mesh.children.length; b.mesh.traverse(o => { if (o.isMesh) for (const x of [].concat(o.material)) lit.apply(x); }); } }
  }
  buildExtractMarkers() {
    const H = this.map.lightingConfig?.lamps ? 3 : 40; // 室内图 (工厂): 光柱不穿楼板
    for (const e of this.extracts) {
      const radius = e.beamRadius ?? 2.5;
      const mk = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, H, 12, 1, true),
        new THREE.MeshBasicMaterial({ forceSinglePass: true, color: 0xc4ccd0, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false, toneMapped: false, fog: false }));
      mk.position.set(e.x, e.y + H / 2, e.z);
      mk.visible = false; // 等首次按镜头距离和设置更新，避免部署时闪现。
      this.scene.add(mk); e.marker = mk;
    }
  }
  // 只淡出场景光柱，不改名单和雷达。通常 16→5 米；大停机坪在玩家进场前淡完。
  fadeBeams() {
    const c = this.camera.position;
    for (const e of this.extracts) {
      const m = e.marker;
      if (!m) continue;
      const col = settings.exitBeam ? beamColor(e) : null;
      const k = col === null ? 0 : Math.min(1, Math.max(0, (Math.hypot(e.x - c.x, e.z - c.z) - (e.beamNear ?? 5)) / 11));
      m.visible = k > 0; m.material.opacity = .18 * k;
      if (k) m.material.color.set(col);
    }
  }
  seeExit() { this.hud.info?.show(this, true); }   // 走进撤离点、通了电: 弹一次名单
  // ---------- 原版任务 (quests.js) ----------
  setupQuests() {
    const q = this.quests; if (!q) return;
    q.attach(this);
    this.boreasFolder=bindBoreasFolder(this,THREE,(ref,exact)=>!!pickTarget(this.map,this.doors,this.player,[['loose',ref]],isTouch&&!exact));
    // 进行中的「找到任务物品」：按原版刷点放一件，朝向 / 重力用离线端快照里同一个点的 (loot.json 的 quest)
    for (const l of q.questLoot()) {
      const near = this.map.loot.quest?.[l.item.id]?.find(s => Math.hypot(s.p[0] - l.x, s.p[1] - l.y, s.p[2] - l.z) < .02);
      if (near?.at) [l.x, l.y, l.z] = near.at;   // 坐垫之类比碰撞面高的地方, 手工定的位置
      this.groundLoot.add(l.item); this.placeLoose(l, near || { rr: 1 }); this.loose.push(l);
    }
    const goals = q.objectives(['visit', 'plantItem', 'plantQuestItem', 'mark', 'findQuestItem', 'shoot', 'extract', 'findItem']);
    if (goals.length) this.hud.feed('任务目标 ' + goals.length + ' 项：' + [...new Set(goals.map(([t]) => t.name))].slice(0, 3).join('、'));
  }
  // 放置类任务做完：东西就摆在面前 (原版也留在原地), 不能再捡
  questPlaced(item) {
    const p = this.player, f = p.forward(); this.placeLoose({ x: p.x + f.x * .7, y: p.y, z: p.z + f.z * .7, item }, { lay: 1 });
  }
  questTick(dt) {
    const p = this.player, b = p.body, log = this.log;
    this.quests?.tick(dt, p);
    this.boreasFolder?.update();
    // 抗压 / 活力的原版经验来源：低生命值持续时间、疼痛、出血
    if (b.total() < 130) log.lowHP += dt;
    const pain = b.pain > 0.05, bleeds = Object.keys(b.bleed || {}).length;
    if (pain && !this.painWas) log.painFx++; this.painWas = pain;
    if (bleeds > (this.bleedWas || 0)) log.bleedFx += bleeds - (this.bleedWas || 0); this.bleedWas = bleeds;
    this.trainT -= dt; if (this.trainT <= 0) { this.trainT = 0.5; this.trainer.sync(log, this.t); }
  }
  // ---------- 掉落 ----------
  setupLoot() {
    const m = this.map;
    m.lootAnchors ??= linkContainers(m.world,m.loot.containers);
    // PC 离线端 (loot.json 有 tables, pcloot.js): 容器按原版出现率决定这局刷不刷, 带原版模板 / 格子尺寸
    const L = m.loot, rec = c => L.containers[c.idx];
    // 场景模型、碰撞和可搜索状态一致。按组在开局抽一次，空保险柜在首次开盖时处理。
    this.lootMap = m.base?.split('/').filter(Boolean).pop();
    const stock = L.tables && selectRaidContainers(L, this.lootMap);
    const hidden = applyDynamicContainers(m, stock);
    this.containers=m.lootAnchors.filter(c=>!hidden.has(c.idx) && (!L.tables || c.meshId!=null || !m.world && stock[c.idx])).map(c=>({...c, tpl:rec(c).tpl, grid:rec(c).grid, stocked:!stock || !!stock[c.idx], items:null, searched:false,
      label:c.name?.startsWith('Festive airdrop') ? '空投补给箱' : c.name || CONTAINER_LOOT[c.type]?.label || '物资箱'}));
    // 盖子 / 抽屉开合 (lids.js, PC 离线端 LootableContainer 的 OpenAngle / ClosedPosition…): 每张图建一次, 每局全部关上
    m.stationary?.reset(); m.switches?.reset(this.audio); m.switches?.linkExits(this.extracts, m.spawns?.exits, () => !!this.loadout.slots.backpack, () => climbGap(this.loadout)); this.exitReqs = new ExitReqs(this, this.extracts); this.transits = new Transits(this, TRANSITS[this.map.base?.split('/').filter(Boolean).pop()]);   // 电闸 / 警报 / 关警报的控制台 (switches.js, 立交桥 KIBA)
    if (L.tables) { m.lids ??= new Lids(m.world, L.containers); m.lids.reset(); m.lids.audio = this.audio; }
    m.switches?.train?.bindCargo?.(m,this.containers);
    const crates=fallbackCrates(this.containers,m);
    if (crates) this.scene.add(crates);
    const mat = new THREE.Matrix4(), col = new THREE.Color();
    // 散落物: PC 离线端 = 每个刷新点按原版出现率 (快照出现次数 / 6) 刷一件该类别的原版物品; 旧 Lite 数据才用 ×2.6 和本地表。摆法见 lootplace.js
    this.loose = []; const mult = 2.6, occupied = new Set(); this.placer = this.items ? LootPlacer.make(m) : null;
    for (const s of m.loot.loose) {
      if (!L.tables && Math.random() > Math.min(0.9, s.prob * mult)) continue;
      const o = L.tables ? rollRaidSpot(L.tables, s, occupied, this.loose) :
        { item: rollTable(LOOSE_LOOT[s.cat] || 'junk'), p: s.p, how: { rr: 1 } };
      if (!o?.item || ITEMS[o.item.id]?.quest) continue;   // 任务物品只在接了任务时由 questLoot 放
      const l = { x: o.p[0], y: o.p[1], z: o.p[2], item: o.item, taken: false };
      if(s.id==='table_loot (1)8308570'&&this.quests?.boreas?.reserveDesk(this.loadout)){l.x=-35.53;l.z=-846.51;}
      if (L.tables && s.add) l.addedSpot = s.id;
      const door = lootDoor(s);
      if (door) l.behindDoor = door;
      this.groundLoot.add(o.item); this.placeLoose(l, o.how); this.loose.push(l);
    }
    if (L.tables) m.switches?.basement?.stock(this);
    this.corpses = [];
    if (this.items && this.loose.some(l => l.addedSpot)) this.lootSettled = settleAdded(this);
  }
  // 把一件散落物 l = {x, y, z, item} 摆好 (lootplace.js): how = {r Unity 欧拉角, g 0 = 不受重力, rr 随机朝向} 是原版刷新点的字段;
  // how.lay = 没有原版朝向的 (玩家丢的 / 尸体旁的枪): 从网格正立开始, yaw 不给就随机。网格载入后 l.x / y / z 改成物品真正所在的位置 (拾取按它判定)
  placeLoose(l, how = {}) {
    const key = l.item?.id ? l.item : l.item || l.key, spot = { x: l.x, y: l.y, z: l.z, r: how.r, g: how.g, yaw: how.yaw ?? (how.rr || how.lay ? Math.random() * Math.PI * 2 : 0) };
    l.idx = -1; if (!this.items) return l;
    const g = l.mesh = this.items.create(key, ITEMS[key.id || key]?.model ? 1 : 0, (grp, rec, mesh) => {
      const u = how.lay ? null : rec.u || (ITEMS[key.id || key]?.piece ? MOD_FRAME : GUN_FRAME), P = this.placer, put = at => {
      grp.quaternion.copy(at.q); grp.position.copy(at.p); l.x = at.x; l.y = at.y; l.z = at.z; l.grounded = at.grounded; if (!l.taken) grp.visible = true; this.litModel(grp); const s = mesh.geometry.boundingSphere || (mesh.geometry.computeBoundingSphere(), mesh.geometry.boundingSphere); l.size = s.radius * 2; grp.updateMatrixWorld(true); grp.updateMatrixWorld = still;   // 摆好就不动了, 不用每帧重算矩阵
      }; if (P?.ok) l.placement = P.place(mesh.geometry, u, spot).then(put); else put(placeOn(this.map, mesh.geometry, u, spot));
    }, how.bot && 'bot');
    g.position.set(l.x, l.y, l.z); g.visible = false; this.scene.add(g); return l;
  }
  // 掉落物 / 尸体旁的枪接上室内遮光和场景灯 (todlight.js 的 indoor 体积; 没有的图不动)
  // 能按位置取光的体积: 室外图的分块体积 (todlight) 或室内图的灯光体积 (lampvolume 的 LampField); 旧的整块体积不接
  volume() { return this.map.tod?.indoor || (this.map.bakedLighting?.field ? this.map.bakedLighting : null); }
  litModel(g) { const vol = this.volume(); if (vol) g.traverse(o => { if (o.isMesh) for (const x of [].concat(o.material)) vol.apply(x); }); }
  addCorpse(bot, items) {
    const loot = new CorpseLoot(bot, items);
    const c = { x:bot.x, y:bot.y, z:bot.z, name:bot.name, loot, bot };
    this.corpses.push(c);
    if (bot.weapon?.mesh && this.items) {
      c.gun = items.find(it=>it.id===bot.weapon.key);
      c.gunLoose = this.placeLoose({x:bot.x+.6, y:bot.y, z:bot.z+.3, item:bot.kit?.gun||bot.weapon.key}, {lay:1, yaw:bot.yaw+1.2, bot:!!bot.kit}); c.gunMesh = c.gunLoose.mesh;
    }
    return c;
  }
  // ---------- 机器人 ----------
  hostile(bot, seen = false) { const h = this.factions.hostile(bot,this.player,this.t,seen); if (!h && seen && bot.post && !bot.post.gun && guarded(this, this.player) === 1) { bot.watch = { x: this.player.x, y: this.player.y, z: this.player.z }; bot.watchT = 1.5; } return h; }   // Zryachiy: 进了看区先盯着
  // 雷 / 固定武器的声音 (这张图有才载)
  hazardSounds() { const d = this.map.hazards; return !d ? [] : [{ key: 'blast' }, ...new Set((d.guns || []).map(g => GUNS[g.id]).filter(Boolean)), ...(d.snipers?.length && ITEMS.sv98 ? [ITEMS.sv98] : [])]; }
  onFaction(type,bot) {
    if(type==='warn'){this.talk?.warn(bot);this.hud.feed(bot.name+'：警告 · 离开这里');this.hud.message(bot.name+' 警告你：离开这里，不然就开火',4);return;}
    if(type==='ignored'){this.hud.feed(bot.name+' 开火 · 警告无效');return;}
    if(this.scavMode&&/^pmc(USEC|BEAR)$/.test(bot.role||''))return;   // Scav 打 PMC 本来就是对头: 不是袭击友军, 不提示 (用户 2026-12-23 反馈)
    this.provoked=true;this.hud.feed(this.scavMode&&bot.boss?'袭击 '+bot.name+' · 首领已转为敌对':this.factions.friendlyByDefault(bot)?'袭击友军 · 该组 Scav 已转为敌对':'袭击 '+bot.name+' · 已转为敌对');
  }
  setupBots() {
    const m = this.map; this.bots = []; const p = this.player;
    this.director = null; this.raiders = null;
    const R = this.rules, A = this.botRules = botsOf(R); this.player.noHunger = R.noHunger;
    if (!A || !m.spawns) { this.botRules = null; return; }
    if (m.spawns) {   // 原版: Lite 波次 + Bot 导演 (spawns.js); 首领按 PC base BossLocationSpawn
      this.raiders = m.spawns.raiders ? new Raiders(m.spawns, m, bossesOf(R, m.spawns.raiders).filter(b => BOSSES[b.role] && (!b.escort || BOSSES[b.escort])), Math.random, A) : null;
      this.director = m.spawns.director.fill === false ? null : new BotDirector(m.spawns, m, Math.random, A);
      for (let i = 0; i < 64 && this.directorStep(0); i++);   // 开局 0 s 到点的波次: 玩家附近能刷的立刻刷, 其余等玩家靠近
      const hour = m.tod?.hour ?? (/factory4_night/.test(m.base || m.name || '') ? 0 : 12), groups = pickBosses(m, { ...m.spawns, bosses: bossesOf(R, m.spawns.bosses).filter(b => BOSSES[b.role] && nightBoss(b.role, hour)) }, Math.random, p);
      for (const [gi, boss] of groups.entries()) { const group = gi ? 'boss' + gi : 'boss', o = bossOpts(boss.role, this.chars), b = new Bot(m, this, boss, o); b.bossGear = o.gear; b.yaw = boss.yaw; b.role = boss.role; b.group = group; b.zone = boss.zone; b.syncMesh(); this.bots.push(b); if (bossOf(boss.role).intel) this.hud.feed(`情报: ${bossOf(boss.role).intel}`);
        // 护卫 (BossEscortType / BossEscortAmount): 和首领同一组, 围着他刷; bosses.js 里没有这个角色 (还没模型) 就不刷
        const squad = (boss.squad || Array(boss.escorts || 0).fill(boss.escort)).filter(r => BOSSES[r]);
        for (const [i, pt] of squad.length ? groupPoints(m, boss, squad.length + 1).slice(1).entries() : []) { const o = bossOpts(squad[i], this.chars), b = new Bot(m, this, pt, o); b.bossGear = o.gear; b.yaw = boss.yaw; b.role = squad[i]; b.group = group; b.zone = boss.zone; b.syncMesh(); this.bots.push(b); }
        if(b.role==='bossBoar')kabanBorn(this,b,post=>{
          const opts=bossOpts(post.role,this.chars),sniper=new Bot(m,this,post,opts);
          sniper.bossGear=opts.gear;sniper.role=post.role;sniper.group=post.group;sniper.zone=post.zone;
          sniper.syncMesh();this.bots.push(sniper);return sniper;
        });
      }
      manPosts(this); return;
    }

  }
  // 游戏设置「AI难度」: 普通 Scav 的难度在导演里换掉了, 首领 / 护卫 / PMC 没有难度这一说, 按同一组倍率调准头
  tuneBots() { const A = this.botRules; if (A?.forced) for (const b of this.bots) if (!b.tuned && b.role !== 'assault') { b.tuned = true; b.diff = A.diff('normal'); b.skill *= SKILL[b.diff]; } }
  // 「被标记诅咒」(离线端 Tagged and Cursed): 附近的敌人一直知道你在哪, 会找过来
  curse(dt) { if ((this.curseT = (this.curseT ?? 8) - dt) > 0) return; this.curseT = 5; const p = this.player; if (p.body.dead) return; for (const b of this.bots) if (b.alive && Math.hypot(b.x - p.x, b.z - p.z) < 220) b.hear?.({ x: p.x, y: p.y, z: p.z }, Infinity); }
  // 雨跟着镜头; 时间流速: 离线端在线局是现实的 7 倍 (x1)。光照每 15 秒换一次, 不用每帧重算
  tickSky(dt) {
    this.snow?.update(dt, this.camera.position, this.map.shotCover || this.map.cover);
    this.shipBeams?.update(dt, this.camera.position);
    const clock = this.map.tod?.sky?.uniforms?.seconds;
    if (clock) clock.value += dt;
    const S = this.sky, tod = this.map.tod; if (!S || !tod) return; if (this.rain) { const e = this.map.shotCover || this.map.cover, up = { x: 0, y: 1, z: 0 }; this.rain.update(dt, this.camera.position, eye => !!e && e.distance(eye, up, 45) < 45, .2 + .8 * Math.min(1, Math.max(0, tod.state.day ?? 1))); }
    if (!S.flow || (this.skyT = (this.skyT || 0) + dt) < 15) return; const h = (tod.hour + this.skyT * 7 * S.flow / 3600) % 24; this.skyT = 0; tod.setHour(h);
  }
  // Bot 导演每秒一次: 到点的波次 / 预备队刷一组 (spawns.js BotDirector)
  directorStep(now, wave) {
    const p = this.player, s = wave ?? this.director?.tick(now, { player: { x: p.x, y: p.y, z: p.z, vx: p.vx, vz: p.vz }, bots: this.bots, exits: this.extracts });
    if (!s) return false;
    // 波次类型 / 难度 (PC base WildSpawnType / BotPreset): 狙击 Scav 拿栓动步枪; 难度 → 本地 skill 倍率 (原版 AI 参数在 IL2CPP 代码里)
    const opts = { wearRole: s.type === 'marksman' ? 'marksman' : 'scav', skill: { easy: 0.85, normal: 1, hard: 1.15, impossible: 1.3 }[s.diff] ?? 1, ...(s.type !== 'marksman' ? {} : hasKit('marksman') ? { kitRole: 'marksman' } : ITEMS.mosin ? { weapon: 'mosin' } : {}) };
    for (const pt of groupPoints(this.map, s.at, s.count)) { const b = new Bot(this.map, this, pt, opts); b.role = 'assault'; b.marksman = s.type === 'marksman'; b.diff = s.diff; b.group = s.group; b.zone = s.zone; this.bots.push(b); }
    (this.spawnLog ??= []).push({ t: now, kind: s.kind, zone: s.zone, n: s.count, x: s.at.x, z: s.at.z });
    if (now > 0) this.newBotGuns();
    return true;
  }
  // 掠夺者: 到点或有人动了开关就来一组 (raiders.js)
  raiderStep(now) {
    const p = this.player, S = this.map.switches, s = this.raiders?.tick(now, { player: { x: p.x, y: p.y, z: p.z }, bots: this.bots, exits: this.extracts, fired: S?.fired, clock: S?.time ?? now }); if (!s) return false;
    groupPoints(this.map, s.at, s.count).forEach((pt, i) => { const role = i ? s.escort : s.role, o = bossOpts(role, this.chars), b = new Bot(this.map, this, pt, o); b.bossGear = o.gear; b.yaw = s.yaw; b.role = role; b.diff = this.botRules?.diff('normal') || 'normal'; b.group = s.group; b.zone = s.zone; b.syncMesh(); this.bots.push(b); });
    (this.spawnLog ??= []).push({ t: now, kind: 'raider', zone: s.zone, n: s.count, x: s.at.x, z: s.at.z, why: s.why }); this.newBotGuns(); return true;
  }
  // 枪声要常驻的 Bot 枪: 活着的 + 排着队要刷的 (botstock.js); 死人的不用
  botGuns() { return [...(this.bots || []).filter(b => b.alive).map(b => b.weapon), ...(this.primer?.stock?.weapons?.() || [])]; }
  newBotGuns() {
    const guns = this.botGuns(), keys = new Set(guns.map(w => w && (w.held ? this.audio.gunBank?.(w) : w.key)));
    if ([...keys].some(k => !this.botGunKeys?.has(k))) { this.botGunKeys = keys; Promise.resolve(this.audio.prepareGuns?.([...this.weapons, ...guns, ...this.hazardSounds()], this.items?.packs.offline?.meta?.meshes, this.map)).catch(() => {}); }
  }
  // 调试 / 浏览器测试用: 在玩家约 dist m 外刷同一组 n 个普通 Scav (原版只按波次刷, 开局身边常常没有 Bot)
  spawnBotNear(dist = 20, n = 1) {
    const p = this.player, nav = this.map.nav, cc = nav.comp?.[p.poly] ?? nav.main;
    const at = this.map.randomNavPoint(q => nav.comp[q] === cc && Math.abs(nav.cy[q] - p.y) < 3 && Math.abs(Math.hypot(nav.cx[q] - p.x, nav.cz[q] - p.z) - dist) < 5) || this.map.randomNavPoint(q => nav.comp[q] === nav.main);
    if (!at) return [];
    const g = 'debug' + this.bots.length, out = groupPoints(this.map, at, n).map(pt => { const b = new Bot(this.map, this, pt); b.role = 'assault'; b.group = g; b.zone = null; return b; });
    this.bots.push(...out); return out;
  }
  onBotAlert(bot) { bot.visibleOnMap = true; }
  // Both sides launch rounds. AI skill influences initial aim, not whether damage
  // is applied through cover. The player can move before an incoming shot arrives.
  botShot(bot, pp, accurate, spot=null) {   // spot: 瞎打时朝这个地方 (最后看见的位置) 打, 不看玩家现在在哪 (botnade.blindShoot)
    const p=this.player;
    const def=bot.weapon,tune=TUNING[def.key]||TUNING.ak74n;
    if(def.grenade){bot.visibleOnMap=true;lob(this,bot,pp,accurate);return;}   // AGS-30 (posts.js)
    this.audio.shot(def, bot, p);
    bot.visibleOnMap=true;if(!bot.own)this.effects.shotBot(bot);   // 枪口火焰 / 烟 / 灯 (shoteffects.js)
    const from=bot.own?this.hazards.muzzle(bot):bot.eye();
    const tracking=!spot&&p.hitVolumes&&lineInfantry(bot)?trackedRound(bot,p):null;
    let target;
    if(tracking)target=assaultPoint(bot,p,from);
    else {
      const r=Math.random();
      target=spot?{x:spot.x,y:spot.y+1.6,z:spot.z}:{...p.camPos()};
      const part=r<.018?'head':r<.5?'thorax':r<.78?'stomach':r<.89?'lleg':'rleg',volume=spot?null:p.hitVolumes?.find(v=>v.part===part);
      bot.aimPart=spot?null:part;
      if(volume){target.x=(volume.a.x+volume.b.x)*.5;target.y=(volume.a.y+volume.b.y)*.5;target.z=(volume.a.z+volume.b.z)*.5;}
      else target.y-=accurate ? (r<.018?0:r<.5 ? .3:r<.78 ? .55:p.eyeHeight()*.68) : .3+Math.random()*.7;
      const side=accurate ? (Math.random()-.5)*.2 : (Math.random()<.5?-1:1)*(.48+Math.random()*1.45);
      target.x+=Math.cos(bot.yaw)*side; target.z-=Math.sin(bot.yaw)*side;
      if(!spot&&accurate)clearHeadAxis(from,target,p,r,side);
    }
    // 和玩家同一套原版弹道: 归零 (0x64399cc) → coi 散布 → 霰弹黄金角; 曳光按这发弹的 tracer
    const K=bot.own?null:bot.kit, ammo=K?.roundAt(bot.loaded+1)||AMMO_FOR(def.ammo), round=def.round||roundFor(def,ammo,tune); if(K?.stats){round.coi=K.stats.coi;round.speed*=K.stats.muzzle;}   // 弹种、散布、初速按他手里那把 (botkit.js)
    const dirs=pelletDirs(coiSpread(solveAim(from,target,round).dir,round.coi,round.acc),round.pellets,round.spread);
    const batch={enemy:true,ammo,round,by:bot,tracking};   // by: 谁打的 (死亡时「击杀者」, deathcam.js)
    dirs.forEach((d,i)=>this.launchRound(from,d,round,batch,i===0 && round.tracer));
  }

  // 原版弹丸记录 (0x6438de0): 位置、速度 = 方向 × 弹速、飞行时间 / 距离、整份弹药参数
  launchRound(from,dir,round,batch,visible){
    const b={pos:{x:from.x,y:from.y,z:from.z},v:{x:dir.x*round.speed,y:dir.y*round.speed,z:dir.z*round.speed},ammo:round,time:0,dist:0};
    if(batch.blast?.life)b.maxTime=batch.blast.life;   // 榴弹飞 40 秒才算没了 (AmmoLifeTimeSec), 高抛不会半路消失
    b.batch=batch; b.visible=visible; b.eft=true; b.life=1; b.rico=0;   // eft: 打到碰撞体走 penetration.collide (flight.coverDistance)
    this.rounds.push(b);
  }
  // 命中人 (PC 离线端 EFT 规则, damage.js 下半部分): 伤害 = 弹药 damage × 动能比 (Lite 0x6432704 的做法, 离线端没复核);
  // 本项目命中体积 → EFT 命中碰撞体 (插板在前、身体在后), 每个事件过身上护甲 (判挡 / 跳弹 / 钝伤 / 击穿 / 掉耐久)。
  // 部位以 EFT 碰撞体为准: 颈属于胸, 本项目胸胶囊的下段 (Spine2 往上一截) 在 EFT 里是腹。gear: gearOf(); yaw: 被击者朝向 (前 = (−sin, −cos))
  // 返回 {raw, part, col, plate, dmg, blunt, armor, pen, round}
  bulletDamage(batch,r,gear,yaw){
    const round=r.round||batch.round, v=r.vel||{x:r.dir.x*round.speed,y:r.dir.y*round.speed,z:r.dir.z*round.speed};
    const raw=round.damage*energyFraction(v,round.speed), armors=gear?.armors||[];
    const shot={damage:raw,pen:round.penetration,armorDamage:round.armorDamage??0};
    let part=r.part,events=null;
    if(EFT.ready&&(part==='head'||part==='thorax'||part==='stomach')){
      const head=part==='head'||overlapsPoseHead(r.target?.capsules,r.point,r.dir,r.vol?.r);
      events=eftEvents(part,eftLocal(part,r.vol||this.hitAnchor(r.target,part),r.point,r.dir,yaw),eftPlateSet(armors),EFT.colliders,head);
    }
    if(!events?.length){
      let angle=0;   // 四肢: 胶囊法线 (跳弹判定用)
      if(r.vol){const a=r.vol.a,b=r.vol.b,ab={x:b.x-a.x,y:b.y-a.y,z:b.z-a.z},l2=ab.x*ab.x+ab.y*ab.y+ab.z*ab.z||1,p=r.point;
        const u=Math.max(0,Math.min(1,((p.x-a.x)*ab.x+(p.y-a.y)*ab.y+(p.z-a.z)*ab.z)/l2)),n={x:p.x-a.x-ab.x*u,y:p.y-a.y-ab.y*u,z:p.z-a.z-ab.z*u},nl=Math.hypot(n.x,n.y,n.z)||1;
        angle=Math.acos(Math.max(-1,Math.min(1,-(r.dir.x*n.x+r.dir.y*n.y+r.dir.z*n.z)/nl)))*180/Math.PI;}
      events=[{part,col:part==='head'?'HeadCommon':part==='thorax'?'RibcageUp':part==='stomach'?'RibcageLow':eftLimbCollider(part,r.vol),angle}];
    }
    let dmg=raw,blunt=false,armor=null,col=null,plate=null;
    for(const ev of events){
      const res=eftArmorEvent(armors,ev,shot);
      if(res.hits.length)armor=res.blocked||res.deflected||res.hits[0].a;
      part=ev.part;col=ev.col;
      if(ev.plate){plate=ev.plate;if(res.stop){dmg=res.damage;blunt=true;break;}continue;}   // 插板被击穿: 本次 0 伤, 子弹原样打到后面的身体碰撞体
      dmg=res.damage;blunt=res.stop;shot.pen=res.pen;
    }
    return {raw,part,col,plate,dmg,blunt,pen:shot.pen,round,armor:armor&&{id:armor.c.key,tpl:armor.c.tpl,cls:armor.c.cls,cur:Math.round(armor.st.cur*10)/10,max:armor.c.max}};
  }
  // 没有骨骼体积 (胶囊回退) 时按身高比例给出 头球心 / Spine2→颈 / 骨盆→Spine2 (EFT 站姿骨骼高度 ÷ 1.8 m)
  hitAnchor(t,part){
    const k=(t?.height||1.75)/1.8,y=t?.y??0,at=h=>({x:t?.x??0,y:y+h*k,z:t?.z??0});
    return part==='head'?{a:at(1.69),b:at(1.69),r:.125}:part==='stomach'?{a:at(.928),b:at(1.135),r:.16}:{a:at(1.135),b:at(1.524),r:.18};
  }
  // 身上装备 → EFT 护甲组件 (damage.eftGear: 内置软甲 + 默认插板 + 头盔护甲, 组件耐久存 item.armor, item.dur 是总耐久)
  gearOf(slots){
    const armors=dropRaised(eftGear(slots,it=>ITEMS[it.id]||it.def||{id:it.id}));
    return {armors,gear:armors,slots,ready:EFT.ready};
  }
  wearBack(gear){eftWearBack(gear?.armors||[]);}
  // 大锤 / 双刃斧 / 镰刀打中人附带的效果 (模板 StimulatorBuffs = Buffs_hultafors): 脑震荡 20 s、打中的部位骨折、疼痛 20 s
  meleeBuffs(target,name,part){
    const b=target?.body;if(name!=='Buffs_hultafors'||!b||b.dead)return;const p=part||target.lastHit?.part;
    if(target===this.player)(this.player.buffs??=[]).push({type:'Contusion',value:0,delay:0,left:20});
    if(p&&p!=='head'&&p!=='thorax'&&p!=='stomach')b.fracture[p]=true;b.pain=1;
  }

  // 一颗弹丸打中人。返回 >0 = 子弹穿过这个部位碰撞体继续飞的伤害系数 (TestGlobals BodyPartColliderSettings, fly() 接着推进)
  resolveHit(batch,r) {
    const {enemy}=batch;let part=r.part;
    if(!r.target || !batch.round)return 0;
    // 伤口按 EFT (damage.eftWounds, 位 1 轻 / 2 重出血 / 4 骨折) 先掷好交给 Body.shot 的第 5 个参数 wounds; 部位穿透只在没被护甲挡住时
    const wound=(hit,body)=>eftWounds(PART_INDEX[hit.part],hit.dmg,body.max[hit.part],hit.round,hit.blunt);
    const pass=hit=>hit.blunt?null:eftBodyCollider(hit.col);   // 没被护甲挡住时, 这段部位碰撞体交给 penetration.collide 判能否打穿
    if(enemy){
      if(this.player.body.dead)return 0;
      if(suppressImpact(batch,this.player,part)){r.suppressed=true;return 0}
      const gear=this.gearOf(this.loadout.slots), hit=this.bulletDamage(batch,r,gear,this.player.yaw);part=hit.part;
      this.wearBack(gear);if(!hit.blunt&&!batch.melee)this.effects.blood?.behind(r.point,r.dir);   // 打穿自己: 身后的墙也溅血 (blood.js)
      // Body.onFatal runs inside shot. Make the source available to the emergency checkpoint.
      this.hurtBy={type:batch.grenade?'GrenadeFragment':undefined,name:batch.grenade,melee:!!batch.melee,bot:batch.by||null,weapon:batch.melee?batch.def:batch.grenade?null:batch.by?.weapon||null,part,dist:r.dist,dir:r.dir,fatal:true};
      const dmg=Math.round(this.player.body.shot(part,hit.dmg,hit.raw,Math.random,wound(hit,this.player.body)).dmg*10)/10, cls=hit.armor?1:0;
      this.lastHit={part,zone:hit.col,col:hit.col,plate:hit.plate,raw:hit.raw,dmg,blunt:hit.blunt,armor:hit.armor?.id||null,armorState:hit.armor};
      this.hurtBy.fatal=this.player.body.dead;
      this.log.hurt+=Math.max(0,dmg);this.hitfx.hit({part,dmg:Math.max(0,dmg),absorbed:Math.max(0,hit.raw-hit.dmg),painkiller:this.player.body.analgesia>0});this.audio.hurt({armor:!!cls,part,damage:dmg,dead:this.player.body.dead,critical:this.player.body.total()/this.player.body.totalMax()<.2});this.hud.feed(PART_NAMES[part]+' -'+Math.round(dmg)+(cls?' (护甲)':''));if(dmg>0)this.talk?.struck(batch.by,this.player.body.dead);
      return pass(hit);
    }
    const b=r.target;
    if(!b.alive)return 0;
    // Bot 装备: 所有角色使用生成时创建的实际穿戴物品；受击与死亡搜身共用实例。
    // 生成时离线端护甲表还没载完的, 载完后按原装备重算一次
    if(!b.gearState)b.gearState=this.gearOf(b.gearSlots || {});
    else if(!b.gearState.ready&&b.gearState.slots&&EFT.ready)b.gearState=this.gearOf(b.gearState.slots);
    const hit=this.bulletDamage(batch,r,b.gearState,b.yaw), armor=!!hit.armor;part=hit.part;
    this.wearBack(b.gearState);
    const damage=b.body.shot(part,hit.dmg,hit.raw,Math.random,wound(hit,b.body)).dmg;
    b.lastHit={part,zone:hit.col,col:hit.col,plate:hit.plate,raw:hit.raw,dmg:damage,blunt:hit.blunt,dist:r.dist,armor:hit.armor};
    if(batch.by){this.effects.bodyHit(r,hit,false);if(b.body.dead){b.friendlyHit=false;b.die();}return pass(hit);}   // Bot 扔的雷的破片打到别的 Bot: 不算玩家命中 / 击杀 / 袭击友军
    // 每颗弹丸都可能独立误伤友军，命中反馈按整发去重。
    // Scav 局: 打伤 → 这一组敌对; 打死 → 60 m 内的同类也敌对 (factions.js)。新敌对的 Bot 立刻知道玩家位置。
    if((this.scavMode||this.factions.soft(b)) && damage>0){
      if(this.factions.friendlyByDefault(b))b.friendlyHit=true;
      const p=this.player,pos={x:p.x,y:p.y,z:p.z};
      for(const o of this.factions.onPlayerHit(b,this.bots,b.body.dead))if(o.alive&&!o.body.dead)o.hear(pos,Infinity);
    }
    if(damage>0 && batch.def && masteryOf(batch.def))this.log.mastery[masteryOf(batch.def).name]=(this.log.mastery[masteryOf(batch.def).name]||0)+1;   // 熟练度：每颗弹丸命中 1 点
    if(!batch.confirmed){
      if(!batch.melee&&!batch.grenade)this.log.hits++;if(batch.def){weaponPractice(this.log,batch.def,'WeaponShotAction',1);if(batch.aimed)this.log.aimHits++;}
      this.quests?.shot(b,{part,dist:r.dist,weapon:batch.weapon,kill:false});
      this.audio.hit(b,this.player,{armor,part});batch.confirmed=true;
    }
    this.effects.bodyHit(r,hit,!!batch.melee);
    this.talk?.hit(b,damage,part);
    if(b.body.dead && b.alive){
      b.die();this.kills++;if(batch.melee)this.log.meleeKills=(this.log.meleeKills||0)+1;this.quests?.shot(b,{part,dist:r.dist,weapon:batch.weapon,kill:true});
    }
    return pass(hit);
  }
  // 子弹打到碰撞体以后 (penetration.js, 离线端 0x8fe970): 跳弹 / 打穿 / 碎裂生成新弹丸, 继承这颗的批次 (命中反馈去重) 和已穿过的实例。
  // c: 碰撞体 (障碍物来自碰撞包 BallisticCollider 表, 身体来自 damage.eftBodyCollider); skip: 身体从胶囊另一侧出 (米)
  spawnChildren(b,hit,c,skip=0){
    const speed=Math.hypot(hit.vel.x,hit.vel.y,hit.vel.z), res=collide(b,c,{point:hit.point,normal:hit.normal,dir:hit.dir,speed});
    for(const ch of res.children){
      const k=res.action==='penetrate'?skip:0, pos={x:ch.pos.x+ch.dir.x*k,y:ch.pos.y+ch.dir.y*k,z:ch.pos.z+ch.dir.z*k};
      this.rounds.push({pos,v:{x:ch.dir.x*ch.speed,y:ch.dir.y*ch.speed,z:ch.dir.z*ch.speed},ammo:ch.ammo,time:b.time,dist:hit.dist+k,
        batch:b.batch,visible:b.visible&&res.action!=='fragment',eft:true,life:ch.life,rico:ch.rico,passed:new Set(b.passed||[]).add(hit.cover?.instance??-1)});
    }
    if(res.action!=='stop')(this.penLog||=[]).push({action:res.action,n:res.children.length,mat:c.mat,at:hit.point,from:b.ammo.damage,to:res.children.map(x=>Math.round(x.ammo.damage*10)/10)});
    if(this.penLog?.length>50)this.penLog.shift();
    return res;
  }
  // 障碍物的 BallisticCollider (碰撞包 shot_pc_ball.bin); 法线: 碰撞包给了就用, 没给就在同一实例上偏 1 cm 再射两条线求面法线
  coverCollider(hit){
    const S=hit.cover.world||this.map.shotCover,i=hit.cover.index??hit.cover.instance;   // world: 门板 (doors.shot)
    if(!S?.penLevel||!(S.penLevel[i]<1e8))return null;
    if(!hit.normal){
      const d=hit.dir,o={x:hit.point.x-d.x*.05,y:hit.point.y-d.y*.05,z:hit.point.z-d.z*.05},u=Math.abs(d.y)<.9?{x:0,y:1,z:0}:{x:1,y:0,z:0};
      const e1={x:d.y*u.z-d.z*u.y,y:d.z*u.x-d.x*u.z,z:d.x*u.y-d.y*u.x},l1=Math.hypot(e1.x,e1.y,e1.z);e1.x/=l1;e1.y/=l1;e1.z/=l1;
      const e2={x:d.y*e1.z-d.z*e1.y,y:d.z*e1.x-d.x*e1.z,z:d.x*e1.y-d.y*e1.x},only=j=>j!==i;
      const at=e=>{const q={x:o.x+e.x*.01,y:o.y+e.y*.01,z:o.z+e.z*.01},t=S.distance(q,d,.2,null,only);return t<.2?{x:q.x+d.x*t,y:q.y+d.y*t,z:q.z+d.z*t}:null;};
      const p0=at({x:0,y:0,z:0}),p1=at(e1),p2=at(e2);
      if(p0&&p1&&p2){const a={x:p1.x-p0.x,y:p1.y-p0.y,z:p1.z-p0.z},b={x:p2.x-p0.x,y:p2.y-p0.y,z:p2.z-p0.z};
        let n={x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x};const l=Math.hypot(n.x,n.y,n.z);
        if(l>1e-9){n={x:n.x/l,y:n.y/l,z:n.z/l};if(n.x*d.x+n.y*d.y+n.z*d.z>0)n={x:-n.x,y:-n.y,z:-n.z};hit.normal=n;}}
    }
    return {level:S.penLevel[i],chance:S.penChance[i],ric:S.ricochet[i],frag:S.frag?.[i]||0,devChance:S.devChance?.[i]||0,dev:S.dev?.[i]||0,mat:S.materials?.[S.material[i]]??S.material[i],matId:S.material[i]};
  }

  fly(dt) {
    this.effects.tick(dt);
    if(!this.rounds.length)return;
    const p=this.player,player=[{x:p.x,y:p.y+p.jumpY,z:p.z,yaw:p.yaw,height:p.eyeHeight()+.14,capsules:p.hitVolumes,body:p.body}];
    for(let i=this.rounds.length-1;i>=0;i--){
      const b=this.rounds[i], prev=b.pos, batch=b.batch;
      const hit=advanceRound(b,dt,batch.enemy?player:this.bots,this.map);
      if(b.visible)this.effects.trail(prev,b.pos,batch.enemy);
      this.effects.corpseHits(prev,b.pos,b);
      if(!hit)continue;
      this.rounds.splice(i,1);
      if(hit.expired)continue;
      const boom=armed(batch.blast,b.time);   // 榴弹: 飞够了解除保险的时间, 碰到什么都炸; 没飞够只算直接命中 (ammoBlast.js)
      if(hit.blocked){
        this.map.switches?.hitSurface?.(hit);
        let c=null,res=null;if(hit.cover){hit.normal=hit.cover.normal;c=this.coverCollider(hit);if(c&&!boom)res=this.spawnChildren(b,hit,c);}
        if(!boom)this.effects.impactRound(hit,c,res,b);   // 碎屑 / 弹孔 / 声音, 打穿时连出口 (impacts.js)
      }
      if(hit.target){hit.round=b.ammo;const c=this.resolveHit(batch,hit);if(c&&!boom)this.spawnChildren(b,hit,c,hit.vol?2*hit.vol.r+.01:.25);}
      if(boom)detonate(this,batch.blast,hit,batch.weapon);
      // Only after the original collision, penetration/exit and any blast have resolved.
      if(hit.blocked && hit.cover) this.windowGlass?.hit(hit.cover,hit.point);
    }
  }

  muzzlePosition(){
    const flash=this.fpa?this.fpFlash:this.flash;
    this.vmCamera.quaternion.copy(this.camera.quaternion);
    return flash.getWorldPosition(new THREE.Vector3()).add(this.camera.position);
  }

  fire() {
    const w=this.weapon,p=this.player;
    if(!w)return;
    const eye=this.camera.position.clone(), forward=this.camera.getWorldDirection(new THREE.Vector3());
    const port=this.muzzlePosition(), toward=port.clone().sub(eye);
    // 这一发的弹药 (原版 0x643928c 字段): Lite 原有枪 = Loadout 每枪固定弹, 离线端整枪 = 刚从弹匣里取走那发的 EFT 模板 (ballistics.roundFor)
    const ammo=this.firedRound(w), round=roundFor(w.def,ammo,w.tune), st=w.stats();
    if(st){round.coi=st.coi;round.speed*=st.muzzle;}   // 散布和初速按实际配件 (gunstats.js, 离线端 0x409c9a0 / 0x40a1c50)
    const batch={ammo,round,skill:weaponClass(w.def),aimed:this.aimBlend>=.6,weapon:w.item,def:w.def,blast:round.boom?blastSpec(ammo.id,round.boom):null};
    this.log.shots++;if(batch.aimed)this.log.aimShots++;
    const quiet=silenced(w.item);this.audio.shot(w.def, null, p, undefined, quiet);
    this.effects.shotView();if(this.fpa)this.fpShot(w);this.effects.shellView(w,ammo);   // 抛弹壳 (shells.js)
    // 后坐 (recoil.js): 每发冲量 (离线端 0x377ec50: 按姿势的三轴强度, 全自动计连发, × 弹药后坐系数 × 技能加成), 弹簧在 tickRecoil 每帧推进; 腰射另有枪身晃动
    const pose=this.poseName();(this.idleSway||=new IdleSway()).shot(this.aiming,POSE_SWAY[pose]);
    w.kick(pose,(round.arf||1)*this.bonuses.recoil*this.bonuses[batch.skill],this.fpa?.model,this.t);
    // Bot 听枪声 (hearing.js, 离线端 0x391a590): 强度 280 m, 装了消音器 60 m, 最多每秒通知一次
    if(!(this.t<this.gunHeardT)){this.gunHeardT=this.t+GUNSHOT_EVERY;gunshotHeard(this.bots,eye,quiet);this.talk?.shot(eye,forward,quiet);}
    // The viewmodel renders over the wall. Never spawn on the far side of it.
    const reach=toward.length();
    const near=traceShot(eye,toward.normalize(),this.bots,this.map,reach);
    if(near.blocked){this.effects.impactNear(eye,toward,reach,round);return;}
    if(near.target){
      // 原版 MuzzleOcclusion: 镜头到枪口之间挡着的话从镜头直接打向挡住的点; 整组弹丸都打在那里
      near.dir=toward.clone(); near.vel=null;
      for(let i=0;i<round.pellets && near.target.alive;i++)this.resolveHit(batch,near);
      return;
    }
    // 离线端 0x197c1a0 / 0x160d660: 子弹从枪口沿枪管走, 方向是按当前瞄具归零距离 (机瞄 25 / 50 / 100 米, 瞄具第一档) 校准好的, 不看准星指着什么 ——
    // 到归零距离才和瞄准线重合, 贴近时弹着点低于准星 (枪口到瞄准线的高差)。solveAim 解出补偿下坠的方向, 再按精度 × 弹药系数散布, 霰弹黄金角排开。
    const {pt,axis}=this.gunSight(eye,forward);
    const mount=this.fpa?.mount, zero=zeroNow(w.def,mount), target=pt.clone().addScaledVector(axis,zero);
    const dir=coiSpread(solveAim(port,target,round).dir,round.coi,round.acc);
    this.lastShot={port:port.clone(),eye,target:{x:target.x,y:target.y,z:target.z},dir,pt:pt.clone(),axis:axis.clone(),round:w.def.model||w.def.key};
    pelletDirs(dir,round.pellets,round.spread).forEach((d,i)=>this.launchRound(port,d,round,batch,i===0 && round.tracer));
  }
  // 刚打出去的 (或哑火的) 那一发: 扣弹之前记在枪上的 (weapons.tryFire); 没经过扣弹就调的 (测试) 看弹匣顶上
  firedRound(w){return ITEMS[w.fired]||this.topRound(w);}
  topRound(w){return ITEMS[nextRound(w.item)?.id]||AMMO_FOR(w.def.ammo);}
  poseName(){const p=this.player;return p.prone?'prone':p.crouch?'crouch':'stand';}
  // 枪自己的瞄准线 (世界): 瞄准骨骼位置 + weapon 骨骼相对参考姿势转过之后的「前」(参考姿势下 = 镜头正前);
  // 程序化手臂的枪没有骨骼数据, 退回镜头中心线
  gunSight(eye,forward){
    const R=this.fpa?.rig, inner=this.fp?.inner;
    if(!R?.aimP || !inner)return {pt:eye.clone(),axis:forward.clone()};
    this.vmCamera.quaternion.copy(this.camera.quaternion); inner.updateWorldMatrix(true,false);
    const pt=R.aimP.clone().applyMatrix4(inner.matrixWorld).add(this.camera.position);
    const tilt=R.tiltNow||0,axis=new THREE.Vector3(Math.cos(tilt),Math.sin(tilt),0).applyQuaternion(R.wRel).transformDirection(inner.matrixWorld);   // 含胸腔缩放
    return {pt,axis};
  }
  // 原版后坐每帧 (recoil.js, REPORT §7.2「后坐」): 弹簧 0x6695878 + 曲线 0x669525c → 第一人称整体绕转动中心转 / 平移 (recoilView.pose, 给 FPRig.apply);
  // 开镜时镜头跟手 0x66960a4 + 镜头后坐 0x6787940 → recoilView.q / t (Three 镜头局部)。按住连发 = 原版 [0x12fa] 全自动 && 扳机 && 膛内有弹 && 不冲刺 / 不忙。
  tickRecoil(dt) {
    const S = this.recoilView || (this.recoilView = { q: new THREE.Quaternion(), t: new THREE.Vector3(), pose: null, cur: new Float64Array(9), cq: [0, 0, 0, 1] });
    S.q.identity(); S.t.set(0, 0, 0); S.pose = null;
    const w = this.weapon, A = this.fpa, p = this.player;
    if (!w || !A || !(dt > 0) || p.body.dead) return;
    const rc = w.recoilState(A.model); if (!rc) return;
    const R = rc.rec, ads = this.aimBlend, hold = !!(w.auto && this.shootHeld && w.loaded > 0 && !p.sprint && !w.reloading && !A.anim.busy && !this.switching);
    const eft = rc.key.startsWith('eft:'), on = eft ? +!!this.aiming : ads, idle = this.idleSway ||= new IdleSway(), fs = A.rig.S || 1;
    // 待机晃动 (游走 + 呼吸 + 体力低 / 手抖 / 手臂骨折): 体力 = 手臂和腿部里较低的 (离线端 0x24f50f0); 屏息没有接 (本作还没有这个操作)
    idle.tick(dt, { aiming: !!this.aiming, power: POSE_SWAY[this.poseName()], energy: Math.min(p.handStamina / p.maxHandStamina, p.stamina / p.maxStamina), oxygen: this.equip?.oxygen ?? 1, hold: !!this.equip?.hold, tremor: !!p.body.tremor, fracture: !!(p.body.fracture.larm || p.body.fracture.rarm) && !(p.body.analgesia > 0) });
    // 转镜头时枪落后一点、走停 / 侧移 / 起落时枪和镜头的摆动 (movesway.js)。弹簧是线性的，和待机晃动各算各的再相加
    const ms = this.moveSway ||= new MoveSway(), mx = S.mix ||= { off: [0, 0, 0], rot: [0, 0, 0], lift: 0, side: 0, fwd: 0 };
    if (ms.gun !== w || this.t > ms.next) { ms.gun = w; ms.next = this.t + .5; ms.setWeapon(itemWeight(w.item), Math.min(1, p.load.over)); }
    // 慢走松手时沿用最后一步的参数淡出，不能在收尾时跳回全速。
    if (p.walkClock) ms.stride = p.walkClock;
    const mo = ms.tick(dt, { yaw: p.yaw, pitch: p.pitch, vx: p.vx, vy: p.grounded ? 0 : p.vy, vz: p.vz, aiming: !!this.aiming,
      S: ms.stride?.S ?? p.glide.S, stepT: ms.stride?.stepT ?? (p.target?.T || 1.5) / 4, walking: p.walkClock && p.grounded ? 1 : 0, crouch: p.crouch });
    for (let i = 0; i < 3; i++) { mx.off[i] = idle.off[i] + mo.off[i]; mx.rot[i] = idle.rot[i] + mo.rot[i]; } mx.lift = idle.lift + mo.pos[2] * 100; mx.side = mo.pos[0] * 100; mx.fwd = mo.pos[1] * 100;
    // PC HandsRotation.Zero.y is the roll component of the converted hands
    // frame (see MoveSway). poseRecoil applies it to the whole skeleton
    // around pivRot *before* ADS offsets, sight cant and camera following.
    mx.rot[2] += p.viewHandsRoll ?? p.leanState?.handsRoll ?? 0;
    R.frame(hold, dt, on);   // 离线端开镜状态一按下, 冲量就 ×0.75 (0xb9d900)
    const tss = w.shotN ? this.t - w.lastShotT : 0, cur = w.shotN ? R.curves(tss, ads, S.cur) : S.cur.fill(0);
    const o = A.rig.aim?.off, aim = o ? [aimForward(A.rig.aim, A.rig.S) * 100, o[2] * 100, o[1] * 100] : [0, 0, 0];   // 开镜偏移 [0x1338] (SKB 米 → UE 厘米)
    const T = poseRecoil(R.out, cur, rc.piv, aim, S.ue || (S.ue = { q: [0, 0, 0, 1], t: [0, 0, 0], vec: [0, 0, 0] }), fs, mx, rc.pivRot); T.vec[0] *= fs;   // 前后方向画面上压缩了 fs 倍
    R.follow(hold, T.vec, dt, ads, tss, eft ? w.stats(this.loadout)?.aimSpeed || 1 : 1);
    const cq = R.camQuat([R.out[6] + cur[6] + idle.cam - mo.cam[0], R.out[7] + cur[7], R.out[8] + cur[8] - mo.cam[2] + (p.viewLeanRoll ?? p.leanRoll ?? 0)], ads, S.cq);
    // UE 镜头局部 (X 前 Y 右 Z 上, 厘米) → Three 镜头局部 (−Z 前 +X 右 +Y 上, 米): v → (y, z, −x)/100, q → (−qy, −qz, qx, qw)
    S.q.set(-cq[1], -cq[2], cq[0], cq[3]); S.t.set(R.cam[1] / 100, R.cam[2] / 100, -R.cam[0] / 100);
    // UE 动作空间 → SKB 模型空间 (前 +X 上 +Y 右 +Z, 米): v → (x, z, y)/100, q → (−qx, −qz, −qy, qw)
    const P = S.poseS || (S.poseS = { q: new THREE.Quaternion(), t: new THREE.Vector3() });
    P.q.set(-T.q[0], -T.q[2], -T.q[1], T.q[3]); P.t.set(T.t[0] / 100, T.t[2] / 100, T.t[1] / 100); S.pose = P;
  }
  // 原版动作: 开火叠扳机指/枪机; 栓动/泵动 (有 rechamber 的 MOSIN/AXMC/DVL10/KS23M) 每发后拉一次枪机, 射速按动作时长
  fpShot(w) {
    const A = this.fpa.anim, F = this.fpa.gun?.actions?.fire, bolt = this.fpa.gun?.boltAction;
    // 打完还要拉栓 / 泵动的枪: 照离线端把开火和后面那段按原速放完, 放完才能打下一发 (最后一发栓动枪不拉)
    if ((bolt ? w.loaded > 0 && F?.steps.length > 1 : F?.steps[0]?.snd?.some(e => e[1].startsWith('Pump'))) && F.steps.every(s => A.d.clips[s.n])) w.cooldown = Math.max(w.cooldown, A.action(F.steps.map(routeStep), { aim: true, fade: 0.04, exit: Math.max(.05, F.exit) }));
    else if (A.has('rechamber') && (w.def.boltAction ?? w.item.id==='sv98') && w.loaded > 0) w.cooldown = Math.max(w.cooldown, A.action([{ name: 'fire', until: 0.25 }, 'rechamber'], { aim: true, fade: 0.04 }));
    else A.fire(w.rpm);
    if (this.fpa.weapon === w) this.fpa.parts?.fired(this.t, w.rpm, w.loaded <= 0);   // 空仓挂机 (ActionLayers mode last, 原版开火 0x6788114)
  }
  // ---------- 故障 (PC 离线端; 算式和出处见 malfunction.js / analysis/hud_offline/NOTES.md) ----------
  // 扣下一发 (0x2318420 → 0x2e26ae0): 「无法开火」这发不响; 其余四种是打出去以后才卡住。打出去的每一发都给枪管加热、掉耐久
  shootRound(w) {
    const id = this.firedRound(w)?.id, heat = w.heat ||= { v: 0, t: 0 }, kind = this.rollMalfunction(w, id, heat);
    if (kind !== MALF.MISFIRE) { this.fire(); shotWear(w.item, heat, id, this.t, { skill: this.bonuses.gunCare || 0 }); }
    if (kind) this.jam(w, kind);
    this.magCheck.forget(feed(w.item));   // 打过就不知道还剩几发了
  }
  rollMalfunction(w, ammo, heat) { const r = rollMalf(w.item, { ammo, heat, t: this.t, roundsLeft: w.loaded, reduce: w.malfReduce }); if (r.kind) w.malfSource = r.source; return r.kind; }
  // 出故障: 播 EFT 进故障的动作, 待机换成故障姿势; 0.15 秒后右下角亮红光 (0x1df0f70), 不写是哪种 —— 要检视武器才认得出 (排障技能精英直接认出)
  jam(w, kind) {
    w.malf = kind; w.malfSeen = true; w.malfKnown = !!this.bonuses.malfElite; w.malfTry = null; const A = this.fpa?.weapon === w ? this.fpa.anim : null;
    if (A?.has('malf' + kind)) A.action(['malf' + kind], { fade: 0.03, exit: 0.1, onDone: () => { if (w.malf) this.malfPose(w); } });
    this.audio.mechanism('dry', w.def); w.resetTrigger(); setTimeout(() => { if (!this.ended && w.malf) { this.malfGlow('red'); this.audio.click(); } }, 150); this.hudT = 0;
  }
  malfPose(w) { const A = this.fpa?.weapon === w ? this.fpa : null; A?.anim.setIdle(w.malf ? A.gun?.actions?.['malf' + w.malf]?.steps?.at(-1)?.n : null); }
  malfGlow(kind) { if (settings.malfGlow) this.hud.info?.glow(kind); }
  // 带着故障扣扳机 / 查弹匣 / 查枪膛: 2 秒内满 3 次才再亮红光并弹通知
  malfNudge(w) {
    const g = w.malfTry ||= { t: -9, n: 0 }; if (this.t - g.t > 2) { g.t = this.t; g.n = 0; } if (++g.n < MD.malf.ShowGlowAttemptsCount) return;
    g.n = -1000; this.malfGlow('red'); this.hud.info?.notify(w.malfKnown ? `修复故障：“${MALF_NAME[w.malf]}”` : '故障！检查你的武器');
  }
  // 检视武器看出是哪种故障 (0x15cd610): 黄光 + 通知
  malfExamined(w) { if (!w.malfKnown) { w.malfKnown = true; this.malfGlow('yellow'); } this.hud.info?.notify('故障：' + MALF_NAME[w.malf]); this.hudT = 0; }
  repairMalfunction(w) {
    const k = w.malf, A = this.fpa?.weapon === w ? this.fpa.anim : null, f = this.player.body.fracture; if (!k) return false; if (A?.act && !A.act.soft) return true;
    const done = () => { if (!w.malf) return; w.malf = 0; w.malfSeen = w.malfKnown = false; this.log.malfFixes = (this.log.malfFixes || 0) + 1; if (this.bonuses.malfElite) (w.malfReduce ||= new Set()).add(w.malfSource); A?.setIdle(null); this.malfGlow('green'); this.hudT = 0; };
    // 排除速度: 排障技能, 断一只手 ×0.9、两只 ×0.8 (MalfRepairOneHandBrokenMult / TwoHands)
    const M = MD.malf, hurt = Number(!!f.larm) + Number(!!f.rarm), speed = (this.bonuses.malfFix || 1) * (hurt === 2 ? M.MalfRepairTwoHandsBrokenMult ?? .8 : hurt ? M.MalfRepairOneHandBrokenMult ?? .9 : 1);
    this.effects.shellRepair(w, k, k === MALF.MISFIRE || k === MALF.JAM ? this.firedRound(w) : this.topRound(w));   // 哑火 / 卡壳退出来的是打的那发, 上弹失败 / 枪闩卡住退的是弹匣里下一发
    if (A?.has('repair' + k)) { A.action(['repair' + k], { tag: 'repair', speed, fade: 0.15, exit: 0.2, onDone: done, onCancel: done }); } else done();
    return true;
  }
  // 换弹: 有原版动作时按原版换弹队列 (fpanim.reloadQueue: ReloadRoutes.json / 按供弹类型) 播放, 换弹时长 = 队列总时长
  beginReload(w) {
    const F = this.fpa && this.fpa.weapon === w ? this.fpa : null, A = F?.anim;
    const oldMag = feed(w.item), drop = it => { this.dropItem(it); toast('身上放不下，换下来的弹匣丢在脚下', 3000); }, ok = w.startReload(this.loadout, A ? (got, loaded) => {
      if (!got) {
        const clip=['rechamber','draw_arm'].find(n=>A.has(n));
        return clip ? A.action([clip],{fade:.12,exit:.15}) : 0;
      }
      w.reloadEmpty = loaded <= 0; if (A) queueMicrotask(() => this.effects.shellReload(w, route, w.reloadTotal)); let route = null;
      // PC 离线端: EFT 状态机路线 (fpanim.reloadRoute); 没有路线时照旧按 Lite 换弹队列
      const nextMag = feed(w.item), source = F.gun || (!oldMag && F.motion === 'AA12' ? fpLib.gun('lite:AA12') : null);
      const rr = reloadRoute(A, gunWithMags(fpLib, source, magTpl(oldMag), magTpl(nextMag), oldMag === nextMag), got, loaded, !!F.parts?.caught);
      route = rr?.steps; if (F.parts) F.parts.off = F.parts.caught && rr?.off || null; return rr ? A.action(rr.steps, { fade: 0.12, exit: rr.exit, tag: 'reload' }) : A.action(reloadQueue(A, F.info?.reload, got, loaded, !!F.parts?.caught), { fade: 0.12, exit: 0.25, tag: 'reload' });
    } : null, drop);
    if (ok && !w.reloadCount) { w.reloadSounds=null; return true; }
    if (!ok) toast(reloadHint(w, this.loadout), 3000);   // 按换弹键、打空后扣扳机都走这里
    if (ok) { this.magCheck.forget(oldMag); perflog.event('换弹'); }
    // 无旧匣可收：立刻准备新网格，起手阶段隐藏弹匣，避免低帧时跳过很短的 MagShow 前窗口。
    if (ok && !oldMag && w.modelDirty && A?.act?.seq[0]?.beforeMag && (F.mount?.nodes || w.custom || w.def.assembled)) {
      w.modelDirty = false; this.reRig(true);
    }
    if (ok) w.reloadSounds = reloadCues(w.def, w.reloadCount, w.reloadEmpty, w.reloadTotal, A, F?.info, F && !F.gun ? fpLib.gun('lite:' + F.motion) : null);
    return ok;
  }
  // 切枪: 原版 switch_hands_out → 换枪模 → switch_hands_in (refreshViewmodel(true)); 期间不能开火/换弹/开镜
  // 调倍镜缩放档 (0x664d5d8): 只对可变倍率的枪, 换弹 / 切枪 / 有动作时不能调
  scopeZoom(d) {
    const w = this.weapon, s = this.fpSight, sc = s || this.fpa?.mount ? s?.kind === 'scope' && s.fov?.length > 1 && { mag: [1, 2] } : SCOPES[w?.def.model]; if (!w || w.reloading || this.switching || this.fpa?.anim.busy) return false;
    if (s && s.modes > 1 && !(s.fov?.length > 1)) {   // EFT: 分档的瞄具 (1× / 4×、放大镜掀开、分划亮度) 一档一档换
      const S = w.sight ||= { index: 0, modes: {} }; S.modes[s.route] = (s.mode + (d > 0 ? 1 : d < 0 ? s.modes - 1 : 1)) % s.modes; this.reRig(!!this.fpa?.mount?.nodes); this.audio.mechanism('selector', w.def); return true;
    }
    if (!sc || sc.mag[1] <= sc.mag[0]) return false;
    w.zoom = d === 0 ? ((w.zoom || 0) > 0.99 ? 0 : Math.min(1, (w.zoom || 0) + 0.25)) : Math.min(1, Math.max(0, (w.zoom || 0) + d)); return true;   // d = 0: 触屏按钮, 循环
  }
  // Lite 整枪自带的变倍镜 (没有按配件装配的枪)
  get liteScope() { return this.fpSight || this.fpa?.mount ? null : SCOPES[this.weapon?.def.model] || null; }
  // 现在这个瞄具几倍 (屏幕上显示的那个数); 机瞄、红点 = 1。每帧问, 没变就用上次算的
  sightMag() {
    const s = this.fpSight || this.liteScope, z = this.weapon?.zoom || 0, C = this.magCache ||= {}; if (!s || this.fpSight && s.kind !== 'scope') return 1;
    if (C.s !== s || C.z !== z || C.m !== s.mode) { C.s = s; C.z = z; C.m = s.mode; const v = zoomSpec(this.fpSight, z, this.liteScope).now; C.v = v > 0 ? v : 1; } return C.v;
  }
  // 倍镜键 / 竖条 (sightControls.js) 直接调到: {z} 无级缩放 0–1 / {mode} 第几档 / {sight} 第几个瞄具
  zoomTo({ z, mode, sight }) {
    const w = this.weapon, A = this.fpa, s = this.fpSight; if (!w || !A || w.reloading || this.switching || A.anim.busy) return false;
    if (sight != null) { if (!A.mount?.nodes || sight === A.mount.sightIndex || !(sight < A.mount.sightCount)) return false; pickSight(w, A.mount.sightIndex, sight); this.reRig(); }
    else if (mode != null) { if (!s || mode === s.mode) return false; (w.sight ||= { index: 0, modes: {} }).modes[s.route] = mode; this.reRig(!!A.mount?.nodes); }
    else { w.zoom = Math.min(1, Math.max(0, z)); this.hudT = 0; return true; }
    this.audio.mechanism('selector', w.def); this.hudT = 0; return true;
  }
  // w1 / w2 / w3 = 吊索 / 背部 / 枪套; cycle = 下一把有枪的槽 (滚轮往上转是上一把)
  gunSlot(a) {
    if(a!=='cycle')return +a[1]-1;
    const n=this.weapons.length,d=this.input.wheelUp ? n-1 : 1; let i=this.weaponIdx;
    for(let k=1;k<n;k++)if(this.weapons[i=(i+d)%n])return i;
    return this.weaponIdx;
  }
  switchWeapon(i) {
    if (!this.weapons[i] || this.weaponIdx === i || this.switching) return;
    if(this.weapon?.reloading)return;
    if(this.weapon?.tube)this.weapon.tube=null;
    this.weapon?.resetTrigger(); this.fireRequest=0; perflog.event('切枪');
    const A = this.fpa, swap = () => { this.weaponIdx = i; this.switching = { to: i, in: true }; this.refreshViewmodel(true); this.hudT = 0; };
    if (A && this.weapon && A.anim.has('switch_hands_out')) { this.switching = { to: i }; A.anim.action(['switch_hands_out'], { fade: 0.1, onDone: swap }); }
    else swap();
  }
  // 原版武器操作 (触屏「小菜单」/ 键位): 检查弹匣 check_0、检查枪膛 check_chamber、检视武器 look、切换模式 firemode_0/1。
  // 冲刺和起跳不打断, 边跑边做 (离线端 0x3a78470 → 0x20a2470 → 0x2ac90b0 全程不看冲刺); 检查弹匣 / 枪膛时扣扳机不理会, 开着镜先放下, 做完前不能开镜 (0x24c6010、0x658150); 只有检视会被开火 / 开镜打断 (动作的 cancel)。换弹 / 切枪会顶掉; 换弹、切枪、治疗、搜索时不能做。没有原版动作的枪按 AK74N 的时长计时
  get checking() { const k = this.wop?.kind; return k === 'checkmag' || k === 'checkchamber' || k === 'checkmode'; }
  weaponOp(kind) {
    if (this.weapon?.tube && kind!=='inspect') {
      const w=this.weapon;
      if (w.reloading || w.cooldown) return false;
      this.hud.info?.flash(kind==='firemode'?'单发':w.tube.rounds?.length?'膛内有弹':'膛内无弹');
      return true;
    }
    const w = this.weapon, p = this.player, clip0 = kind === 'inspect' && w?.malf && this.fpa?.anim.has('jam_look') ? 'jam_look' : OPS[kind];   // 故障时检视 = EFT JAM_LOOK
    // 有故障: 检查枪膛键 = 修复故障 (没认出类型先不让修, 0x310ebe0); 「无法上弹」或带空仓挂机的枪不能查弹匣 (0x20a2470)
    if (w?.malf && !this.switching && !p.body.dead) { if (kind === 'checkchamber') return w.malfKnown ? this.repairMalfunction(w) : (this.malfNudge(w), false); if (kind === 'checkmag' && (w.malf === MALF.FEED || gunSpec(w.item)?.catch)) { this.malfNudge(w); return false; } }
    if (!w || !clip0 || this.wop || this.throws?.busy || this.switching || w.reloading > 0 || this.searching || this.medT > 0 || p.body.dead) return false;
    if (kind === 'firemode' && !w.canChangeMode()) { this.hud.info?.flash(w.dualMode && w.malf ? '请先排除故障' : w.dualMode && (w.boltCatch ?? -1) >= 0 ? '空仓挂机时不可切换模式' : w.modeLabel); return false; }   // 原版 select_fire 为假 (半自动 / 栓动 / PKM) 不能切
    const A = this.fpa?.weapon === w ? this.fpa.anim : null; if (A?.act && !A.act.soft) return false;
    if (kind === 'checkmag' && !feed(w.item)) { this.hud.info?.flash('无弹匣'); return false; }
    // 原版 0x678bcc0: 切到单发播 firemode_1 (没有就 firemode_0), 切到全自动播 firemode_0
    A?.setRoutes(gunWithMags(fpLib, this.fpa.gun, magTpl(feed(w.item))));   // 检查弹匣 / 检视按枪上这只弹匣选动作 (弹鼓另有一套)
    // CheckFireMode is not a selector change. No synthetic action when the
    // current weapon does not include this clip.
    if(kind==='checkmode'){
      this.hud.info?.flash(w.modeLabel);
      if(!A?.has('firemode_check')||w.malf)return false;
    }
    let spec;
    if(A&&!w.malf&&(kind==='checkmag'||kind==='checkchamber'||kind==='inspect'||kind==='firemode')){
      spec={caught:!!this.fpa.parts?.caught,noMag:!feed(w.item),fab:false,fore:false,optic:false,irons:false,receiver:false};
      for(const [part,slot] of mountedParts(w.item)){
        const id=partTemplate(part.id);
        if(id==='637784c5f7b3f4ac1a0d1a9a'||id==='648afce7ec6bb25b2608defb')spec.fab=true;
        if(/^mod_foregrip/.test(slot))spec.fore=true;
        if(/^mod_scope/.test(slot))spec.optic=true;
        if(/^mod_sight_(front|rear)/.test(slot))spec.irons=true;
        if(/^mod_(reciever|receiver)$/.test(slot))spec.receiver=true;
      }
    }
    const operation = kind === 'firemode' && (w.dualMode ? !w.pump : !w.item.single) && A?.has('firemode_1') ? 'firemode_1' : clip0;
    const clip =
      A&&!w.malf ? A.operationClip(operation,!w.readyRound,kind==='inspect'&&foldedStock(w.item)?.item.folded,spec) : operation, op = { kind, clip, t: 0 };
    if (A?.has(clip)) { op.anim = true; op.dur = A.action([A.operationStep(operation,clip)], { tag:kind, cancel: kind === 'inspect', run: true, fade: 0.2, exit: 0.25, onDone: () => this.endOp(op), onCancel: () => { if (this.wop === op) this.wop = null; } }); }
    else { op.dur = OP_DUR[clip0]; op.name = clip; }
    if(kind==='checkmag'){   // 离线端一按下就写结果, 动作随后播 (0x20a2470)
      const mag=feed(w.item), top=ITEMS[mag?.rounds?.at(-1)?.id];
      if(w.capacity){this.hud.info?.flash(checkText(w.magLoaded,w.capacity,this.magCheck.level(mag),gunSpec(w.item)?.open),top?.short||top?.name||'');this.magCheck.mark(mag);}else this.hud.info?.flash('无弹匣');
    }
    this.wop = op; this.hudT = 0; if (this.checking) { this.input.latchedAim = false; this.input.sync?.(); }
    if (kind === 'firemode') {
      w.switchFireMode();
      if (w.dualMode && this.fpa?.weapon === w) {
        const F = this.fpa;
        F.gun = fpLib.gun(w.item.id, w.fireMode);
        F.layers.mode = F.gun.boltCatch ? 1 : 0;
        A?.setRoutes(gunWithMags(fpLib, F.gun, magTpl(feed(w.item))));
      }
      this.hud.info?.flash(w.modeLabel);
      if (!(op.anim && A.act?.seq.some(s => s.snd))) this.audio.mechanism('selector', w.def);
    }   // 动作自己带拨快慢机的声音就由 animCues 按时刻放
    return true;
  }
  endOp(op) {
    if (this.wop !== op) return; this.wop = null; const w = this.weapon; if (!w) return;
    if(op.kind==='checkmag' && w.capacity)this.log.checks++;
    if(op.kind==='checkchamber')weaponPractice(this.log,w.def,'WeaponChamberAction');
    if (op.kind === 'checkchamber') {
      const round=ITEMS[w.chamber?.id];
      this.hud.info?.flash(w.readyRound ? '膛内有弹' : '膛内无弹', round?.short || round?.name || (w.needsCharge ? '按换弹键上膛' : ''));
    }
    else if (op.kind === 'inspect' && w.malf) this.malfExamined(w);
    this.hudT = 0;
  }
  // 没有原版动作 (程序化手臂) 时的武器操作: 按时长计时, 检视被开火/开镜打断
  tickOp(dt, shoot) {
    const op = this.wop; if (!op || op.anim) return;
    if (op.kind === 'inspect' && (shoot || this.player.aim)) { this.wop = null; return; }
    op.t += dt*(op.speed??1);
    if (this.weapon) actionCues(op, this.audio, this.weapon.def);
    if (op.t >= op.dur) this.endOp(op);
  }
  // ---------- 交互 ----------
  *pickables() {   // 10 米外的先跳过 (pick.js 只看眼前几米): 全图几百件东西不用每次都报一遍
    const { x, z } = this.player;
    // 容器、散落物和门的对象结构不同。各自读坐标，粗筛仍按同一 10 米半径和原有次序。
    for (let i = 0; i < this.containers.length; i++) {
      const c = this.containers[i], dx = c.x - x, dz = c.z - z;
      if (c.trainUnavailable) continue;
      if (dx * dx + dz * dz < 100 && (!c.searched || c.items?.items.length || (this.map.lids?.isOpen(c.idx) && this.map.lids.hinged(c.idx)))) yield ['container', c];
    }
    for (let i = 0; i < this.loose.length; i++) {
      const l = this.loose[i]; if (l.taken) continue;
      const dx = l.x - x, dz = l.z - z;
      if (dx * dx + dz * dz >= 100) continue;
      // 锁柜里的文件即使被触屏辅助选中也需先刷卡开柜。实际视线仍由 pickTarget 检查。
      if (l.behindDoor && !this.doors?.list.some(d => d.id === l.behindDoor && !d.locked && d.k > 0)) continue;
      yield ['loose', l];
    }
    for (const c of this.corpses) if (!c.loot.empty) yield ['corpse', c];
    const speaker=this.quests?.portCall?.target(this.player);
    if(speaker)yield ['switch',speaker];
    for (const s of this.map.switches?.usable(id => this.keyItem(id), this) || []) yield ['switch', s];
    const doors = this.doors?.list;  // 卷帘门 / 电梯门 / 感应门 (slidedoor.js) 不能用手开
    if (doors) for (let i = 0; i < doors.length; i++) {
      const d = doors[i]; if (d.slide) continue;
      const dx = d.o.x - x, dz = d.o.z - z;
      if (dx * dx + dz * dz < 100) yield ['door', d];
    }
  }
  nearestInteract() {
    const p = this.player; let best = pickTarget(this.map, this.doors, p, this.pickables(), isTouch);   // 看着才能摸, 隔着墙 / 门板 / 柜门不行 (pick.js)
    if (best?.kind==='loose' && !this.quests?.action && this.boreasFolder?.directHit()) {
      const folder=this.quests.boreas.current(p);
      if(folder)best={kind:'quest',ref:folder};
    }
    if(this.terminalMission&&!this.quests.action){
      const q=this.quests.interactables(p).find(q=>q.chapterKey?.startsWith('terminal-'));
      if(q)best={kind:'quest',ref:q};
    }
    if (!best && !this.quests?.action) { const q = this.quests?.interactables(p)?.[0]; if (q) best = { kind: 'quest', ref: q }; }
    if (!best) { const g = this.map.stationary?.near(p); if (g) best = { kind: 'gun', ref: g }; }
    { const t = this.transits?.usable; if (t && (!best || best.kind === 'door' && best.ref.lockedInit && !best.ref.key)) best = { kind: 'transit', ref: t }; }   // 转移点 (transit.js): 迷宫那扇打不开的大门就在区里, 对着它也算
    if (!best) { const r = this.exitReqs?.usable; if (r) best = { kind: 'exit', ref: r }; }   // 付费撤离点: 站在车旁就能交钱 (exitreq.js)   // 任务：放置 / 标记。人在区域里就行, 不用对着哪一点
    // 菜单: 选项 + 准星下面那条字 (interactions.js), 滚轮换选中的一项, 触屏直接点
    if (best) { Object.assign(best, describe(this, best)); if (best.kind === 'loose' && this.pick?.ref !== best.ref) warmSounds([best.ref.item], this.audio); if (this.pick?.ref !== best.ref || this.pick.i >= best.options.length) this.pick = { ref: best.ref, i: 0 }; best.pick = this.pick.i; best.label = [best.options[best.pick]?.label, best.name].filter(Boolean).join(' '); }
    return best;
  }
  menuCycle() { const n = this.nearestInteract()?.options?.length || 0; if (n < 2) return false; this.pick.i = nextPick(this.pick.i, n, this.input.wheelUp); return true; }
  interact(target, option) {
    if (!target) return; const p = this.player, opt = target.options?.[option ?? target.pick ?? 0];
    if (this.throws?.busy && !opt?.off) {   // 拿着手雷: 能开门、能捡; 踹门 / 固定武器先收起来再做; 拔了插销端着时只能开关门
      if (target.kind === 'gun' || target.kind === 'door' && opt?.id === 'breach') return this.throws.stow(null, () => { if (!p.body.dead && !this.inUI) this.interact(target, option); return false; });
      if (this.pinned && target.kind !== 'door' && target.kind !== 'container' && target.kind !== 'corpse') return;
    }
    if (opt?.off && target.kind !== 'door') { this.audio.click(); if (opt.tip) actionMenu.fail(opt.tip); return; }
    if (target.kind === 'transit') { const t = this.transits.begin(); if (t) { this.audio.click(); actionMenu.fail(t); } return; }
    if (target.kind === 'loose') {
      const l = target.ref;
      if (l.taken || (l.behindDoor && !this.doors?.list.some(d => d.id === l.behindDoor && !d.locked && d.k > 0))) return;
      if (bagSlot(l.item) && opt?.id === 'open' && !this.lootReach && (this.kitHands ||= new SearchHands(this)).reach()) { this.lootReach = { target, at: this.t + REACH, x: p.x, z: p.z }; return; }   // 翻地上的包也先伸手
      if (bagSlot(l.item)) return this.groundBag(l, opt?.id === 'open'); if (opt?.id === 'equip') return this.wearLoose(l);
      const g = this.loadout.add(l.item); if (g) { itemSound(l.item, 'pickup', this.audio); if (this.fpa) this.hands?.play('hand_take'); this.takeLoose(l); toast(`已拾取 ${ITEMS[l.item.id].name} → ${g.name}`); } else { this.audio.click(); actionMenu.fail(NO_ROOM); } return;
    }
    if (target.kind==='container' && target.ref.trainUnavailable) return;
    const lid=target.kind==='container' && this.map.lids?.hinged?.(target.ref.idx);
    if(opt?.id==='closeLid'){
      if(lid && !this.lootReach && !this.inUI && this.map.lids.close(target.ref.idx) && this.fpa && !this.use?.busy && !this.switching && !this.throws?.busy && !this.weapon?.reloading)this.hands?.play('hand_cover_close');
      return;
    }
    const cover=lid&&!this.map.lids.isOpen(target.ref.idx)&&this.fpa&&!this.use?.busy&&!this.switching&&!this.throws?.busy&&!this.weapon?.reloading;
    if ((target.kind === 'corpse' || target.kind === 'container') && !this.lootReach && (this.kitHands ||= new SearchHands(this)).reach(!!cover)) {
      this.lootReach = { target, at: this.t + REACH, x: p.x, z: p.z };   // 原版 0x6621854: 可搜索物件先播 hand_search(6)
      if (target.kind === 'container') this.openContainer(target.ref);   // 伸手的同时掀盖 / 拉抽屉
      return;
    }
    this.openLoot(target, option);
  }
  // 地上的一件被拿走: 记搜集数, 去掉场景里的模型
  takeLoose(l) { if (this.groundLoot.delete(l.item)) recordLoot(this,'picked'); l.taken = true; if (l.mesh) this.scene.remove(l.mesh); }
  // 地上的一件直接穿上 / 拿在手上 (菜单里的「装备」)
  wearLoose(l) { if (!this.loadout.equip(l.item)) { actionMenu.fail(clash(this.loadout.slots, this.loadout.slotFor(l.item), l.item)?.why || NO_ROOM); return false; } itemSound(l.item, 'pickup', this.audio); if (this.fpa) this.hands?.play('hand_take'); this.takeLoose(l); this.afterEquip(); toast(`已穿上 ${ITEMS[l.item.id].name}`); return true; }
  // 地上的胸挂 / 背包 (groundloot.js): 那一栏空着就连同内容直接穿上, 已经穿着一件就打开「地面」, 可以整个对调
  groundBag(l, look = false) {   // look: 菜单里选了「打开」, 不穿, 只翻
    const slot = bagSlot(l.item); if (!look && !this.loadout.slots[slot] && !clash(this.loadout.slots, slot, l.item) && this.wearLoose(l)) return;
    const spot = new GroundSpot(l.item);
    this.openInventory(spot, null, () => { if (spot.taken) this.takeLoose(l); for (const it of spot.left) this.dropItem(it); });
  }
  // 伸手结束后打开搜刮界面; 走开 / 倒地 / 战局结束则取消
  updateLootReach() {
    const R = this.lootReach; if (!R) return;
    const p = this.player;
    if (p.body.dead || this.ended || Math.hypot(p.x - R.x, p.z - R.z) > 1.0) { this.lootReach = null; this.kitHands.close(); return; }
    if (this.t < R.at) return;
    this.lootReach = null; this.openLoot(R.target);
    if (!this.closeKit) this.kitHands.close();
  }
  openContainer(c) {   // 有盖子的掀盖 (自带声音), 没盖子的只放开的声音; 顺带先载搜索声
    this.audio.recordings?.warm('loot', c.type);
    if (this.map.lids?.has(c.idx)) this.map.lids.open(c.idx); else openSound(this.audio, c, this.player);
  }
  openLoot(target, option) {
    if (target.kind === 'loose') return this.groundBag(target.ref, true);
    if (target.kind === 'corpse') {
      this.openInventory(target.ref.loot, target.ref);
      return;
    }
    if (target.kind === 'container') {
      const c = target.ref;
      if (c.trainUnavailable) return;
      this.openContainer(c);   // 没伸手 (程序化手臂的枪) 时在这里掀盖
      const grid = c.items ??= Grid.loot(...(c.grid || [5, 3]), c.label, this.map.loot.tables ? rollRaidContainer(this.map.loot.tables, c, this.lootMap) : rollContainer(c.type));
      if (!c.searched) grid.search ??= new LootSearch(grid, c.type);
      this.openInventory(grid, c);
      return;
    }
    if (target.kind === 'quest') { this.quests?.start(target.ref); return; }
    if (target.kind === 'gun') { this.map.stationary.enter(target.ref, this); return; }
    if (target.kind === 'exit') { const r = this.exitReqs.pay(target.ref); if (!r.ok) this.audio.click(); else this.seeExit(); if (r.text) toast(r.text); return; }
    if (target.kind === 'switch') {
      const port=this.quests?.portCall;
      if(port&&[port.button,port.cardButton,port.letterButton,port.finalButton].includes(target.ref)){port.use(target.ref,this.player);return;}
      const S = this.map.switches, r = target.ref; if (!r.door) { S.use(r, this); return; }
      // swipe 先检查供电、联动与锁状态，再调用一次刷卡回调。扣次失败保持门锁。
      if (this.ended || this.player.body.dead) return;
      let paid;
      const res = S.swipe(r, id => {
        const card = this.keyItem(id);
        if (!card) return false;
        paid = spendKey(this.loadout, card);
        return paid !== null;
      }, this);
      if (res.ok) res.text += paid || '';
      if (res.ok && this.fpa) this.hands?.play('hand_key_use'); if (!res.ok) this.audio.click(); if (res.text) toast(res.text); return;
    }
    if (target.kind === 'door') { perflog.event('开关门'); this.doorActs.run(target.ref, target.options[option ?? target.pick ?? 0]?.id); return; }
  }
  keyItem(id) { return this.loadout.allItems().find(it => usableKey(it, id)) || null; }
  doorKey(d) { return d.locked && d.key && !d.noPower && !d.reader ? this.keyItem(d.key) : null; }   // 背包里有对应钥匙 (SPT 模板 id = 门的 key_id); 有读卡器的在读卡器那里刷
  openInventory(other = null, source = null, settle = null, tab = 'gear') {   // settle: 关窗时把「地面」上的变动落回场景；tab: 打开后停在哪一页 (raidTabs.js)
    if (this.paused || this.ended || this.inUI || this.player.body.dead) return;
    // 只响自己的背包。地图、健康页和搜刮共用这个入口，容器有自己的开盖声。
    const ownBag = !other && !source && tab === 'gear';
    if (ownBag) this.audio?.backpackOpen?.();
    this.uiMode(true); this.medDone = false; if (this.throws?.busy && !this.throws.hand.leave) this.throws.stow();   // 战局不停 (离线端一样): 人机、时间、治疗、换弹照走, 只停手上的操作
    const hp = this.player.body.hp, rummage = this.rummage = new SearchSound(this.audio, () => [...(other?.grids?.() ?? [other]), ...this.loadout.grids()]);
    this.searching = other?.search && !other.search.done ? other.search : null;
    const searched = () => {
      if(source && !source.searched){recordLoot(this,'searches');source.searched=true;}
      this.searching=null;
    };
    if (source && !this.searching && (!source.loot || source.loot.searched)) searched();
    this.looting = other;
    // 本项目将膛弹计入 loaded。只记背包里原来空的枪，排除普通 R 换弹和带弹换枪。
    const empty=new Set(this.weapons.filter(w=>w&&!w.loaded&&!w.reloading).map(w=>w.item));
    this.closeKit = openKit({
      loadout:this.loadout, other, hotkey:settings.keys.inventory,
      canSearch:() => !this.paused && !this.ended && !this.player.body.dead,
      searchDelay:(hp.larm <= 0 || hp.rarm <= 0 ? 1.6 : 1)*this.bonuses.search,
      onFound:n=>recordLoot(this,'found',n), onSearched:searched,
      onAmmo:(key,n)=>this.log[key]+=n,
      busy:it => !!it && ((this.medT>0 && this.medItem===it) || (this.switching && this.weapons.some(w=>w?.item===it)) || this.weapons.some(w=>w?.item===it && w.reloading>0) || this.throwing(it)),
      onChange:gearChanged => {
        if (gearChanged) this.afterEquip();
        if (source?.gunMesh && !source.loot.sources().some(g=>g.entry(source.gun))) {
          this.scene.remove(source.gunMesh);
          source.gunMesh=source.gunLoose=null;
        }
        this.hudT=0;
      },
      onUse:it => this.useItem(it), onDrop:it => {
        this.dropItem(it);
        // 仅手动确认丢弃，不能抢搜索、用药、投掷、切枪或换弹的手；掉落旧弹匣不走这里。
        const A=this.fpa;
        if (A && !A.bare && !this.kitHands?.searching && !this.use.busy && !this.throws?.busy && !this.switching && !this.weapon?.reloading && (!A.anim.act || A.anim.act===this.kitHands?.act))
          this.hands?.play('hand_drop_stuff');
      },
      tabs:{ initial:tab, raid:{ player:this.player, reach:it=>this.reach(it), heal:(it,part)=>this.useItem(it,false,part), vitals:()=>{const p=this.player,b=p.body;return{hp:b.total(),max:b.totalMax(),hyd:p.hydration,energy:p.energy};}, tickMed:()=>{const d=this.medDone;this.medDone=false;return d;},   // 计时由主循环走, 界面只问「刚用完一件没有」

        med:()=>({ cancel:()=>{if(this.medT>0)this.cancelMed();}, t:this.medT, total:this.medTotal, item:this.medItem, part:this.medAt, label:this.medLabel }), open:(id,opts)=>openRaidPage(this,id,opts) } },
      status:() => { const p=this.player, b=p.body; return { hp:b.total(), max:b.totalMax(), hyd:p.hydration, energy:p.energy }; },
      onClose:() => {
        rummage.stop(); this.closeKit=this.looting=null; this.searching=null;
        if (!this.ended) settle?.();
        this.kitHands?.close(); this.uiMode(false);
        if(!this.ended&&!this.player.body.dead){
          this.handLoaded ||= new WeakSet();
          for(const w of this.weapons)if(w){
            if (empty.has(w.item) && !w.reloading && !w.missing && !w.malf && feed(w.item)!==w.item && w.magLoaded) {
              chamberFromFeed(w.item);
              this.handLoaded.add(w.item);
            }
            if (!w.readyRound) this.handLoaded.delete(w.item);
          }
          const w=this.weapon,A=this.fpa;
          if(this.needsDrawArm(w,A)&&!this.switching&&!this.medT&&!this.use.busy&&!this.throws?.busy&&(!A.anim.act||A.anim.act.cancel)){
            A.anim.action(['draw_arm'],{fade:.12,exit:.15,onDone:()=>this.handLoaded.delete(w.item)});
          }
        }
        if (ownBag && !this.ended && !this.player.body.dead) this.audio?.backpackClose?.();
      }
    }); (this.kitHands ||= new SearchHands(this)).open(); this.use.preload();
  }
  afterEquip() {
    this.player.armor=this.loadout.slots.armor; this.player.helmet=this.loadout.slots.helmet;
    const held=this.weapon, previous=held?.buildKey;
    this.setupWeapons();
    // A slot change can invalidate the in-flight holster callback, including
    // when only the destination slot changed while the backpack was open.
    if (held!==this.weapon || this.switching || previous!==held?.buildKey) {
      this.switching=this.wop=null;
      this.fireRequest=0;
      this.refreshViewmodel();
    }
  }
  // 正拿在手里的那颗手雷 (或装着它的胸挂): 不能拖、丢、换下
  throwing(it) { const k = this.throws?.locked; return !!k && (it === k || !!it.contents && this.loadout.grids().some(g => g.entry(k) && encloses(it, g))); }
  dropItem(it) {
    const p = this.player, a = Math.random() * Math.PI * 2, d = { x: Math.sin(a), y: 0, z: Math.cos(a) }, w = this.map.shotCover ?? this.map.cover;
    const o = { x: p.x, y: p.y + .3, z: p.z }, far = Math.min(.25 + Math.random() * .4, Math.max(0, Math.min(w ? w.distance(o, d, 1) : 1, this.doors?.panelDistance(o, d, 1) ?? 1) - .15));   // 不丢进墙里、门里
    this.loose.push(this.placeLoose({ x: p.x + d.x * far, y: p.y, z: p.z + d.z * far, item: it, taken: false }, { lay: 1 })); landSound(it, this.loose.at(-1), p, this.audio);
  }
  // 现在够得着的东西在哪: 自己身上, 或正开着的箱子 / 尸体 / 地上的包 (含里面的盒子)。离线端用药吃喝不要求先拿到身上 (analysis/dragmod/REPORT.md):
  // 剩余量记在物品上, 东西留在原处。没搜出来的、锁着的不算。关了窗还在用的那件认开始用时的地方 (medHome)
  reach(it) {
    if (!it) return null; if (this.loadout.allItems().includes(it)) return this.loadout; const at = this.looting;
    for (const top of at?.sources?.() ?? (at ? [at] : [])) for (const g of gridTree(top)) if (g.entry(it)) return g.canMove(it) ? g : null;
    const M = this.medHome; return M?.it === it && M.grid.entry?.(it) ? M.grid : null;
  }
  // 用光了: 从它现在待的地方拿掉。从地上的包里倒出来、关窗后落在地上的, 连模型一起去掉
  spend(it) {
    if (this.loadout.remove(it)) return; this.reach(it)?.remove(it);
    const l = this.loose.find(l => l.item === it && !l.taken); if (l) { this.groundLoot.delete(it); l.taken = true; if (l.mesh) this.scene.remove(l.mesh); }
  }
  // 用药 / 饮食 (meds.js，离线端模板字段)：用时 medUseTime / foodUseTime (急救 / 手术技能改用时)，期间不能开火、冲刺；到点 applyMed
  // part = 健康页指定的部位 (raidTabs.js)；不给就按急迫程度自动挑
  useItem(it, quiet = false, part = null) {
    const home = this.reach(it); if (!home) return false;
    const d = ITEMS[it.id], m = medData(it.id); if (d.flare) return home === this.loadout && this.exitReqs.flares.use(it);   // 信号弹 (flare.js)
    if (!m) { if (!quiet) toast('药品数据未加载'); return false; }
    if (this.medT>0) { if (it===this.medItem) this.cancelMed(); else if (!quiet) toast('正在治疗中'); return false; }   // 再点一次同一件 = 停下
    if (!canUse(this.player.body, m, it, part)) { if (!quiet) toast(part ? `${PART_NAMES[part]}用不上 ${d.name}` : `无需使用 ${d.name}`); return false; }
    this.medHome = { it, grid: home };
    if (this.throws?.busy) { this.throws.stow(null, back => { if (this.player.body.dead || !this.useItem(it, true, part) || !this.use.busy) return false; this.use.back = back; return true; }); return true; }   // 手雷先收好 (拔了插销的插回去) 再用
    // 一次操作只排开始时能治的部位。出血或新伤不能把已经治过的部位重新加回来。
    const b=this.player.body, res=resourceOf(it,m);
    const pending=part==null && medKind(m)==='medkit' ? new Set(PARTS.filter(p=>medTarget(b,m,res,p))) : null;
    return this.startMedPart(it,m,part,medTarget(b,m,res,part),pending);
  }
  startMedPart(it,m,part,tgt,pending) {
    pending?.delete(tgt);
    this.hudT=0;
    perflog.event('用药'); const d=ITEMS[it.id], surgery=!!m.effects_damage?.DestroyedPart&&!!tgt&&this.player.body.hp[tgt]<=0;
    const T=this.medPlan=medSeconds(m,{body:this.player.body,part:tgt,item:it,firstAid:this.bonuses.firstAid,surgery:this.bonuses.surgery});
    T.pending=pending; this.medT=this.medTotal=T.delay+T.work;this.medRun=null;this.medItem=it;this.medPart=part;this.medAt=tgt??part;   // 手术：手术速度
    this.medLabel=isFood(m)?(medKind(m)==='drink'?'饮用中':'进食中'):surgery?'手术中':'治疗中';
    if(!this.use.begin(it,{speed:T.speed})&&!this.paused)this.hud.info?.flash('使用 '+(d.short||d.name));   // 离线端看手上的动作、不写进度; 没有动作数据的才写一行
    return true;
  }
  // 仅战局主循环推进。背包 / 健康页只读取进度。
  tickMed(dt) {
    if (this.medT<=0 || this.use.waiting) return false; this.medT-=dt; const it=this.medItem;
    if (it && (this.medRun || this.reach(it))) (this.medRun ||= new MedRun(this.player, it, medData(it.id), { ...this.medPlan, part: this.medAt, food: this.bonuses.food || 1 })).advance(this.medTotal-this.medT);   // 边用边回血、边喝边补水
    if (this.medT>0) return false; this.medT=0; this.hudT=0; this.applyMed(it); this.medDone = true; return true;
  }
  // 用到一半停下: 再按一次、换枪 (离线端 0x1190810)。to: 停下后拿 0 / 1 号枪或 'knife'
  cancelMed(to = null) { this.hudT=0; this.settleMed(); this.use.next = null; this.use.cancel(to); }
  // 用到一半的药按已经用掉的算清 (停下 / 撤离时)
  settleMed() {
    if (!(this.medT > 0)) return; const it = this.medItem, m = it && medData(it.id), P = this.medPlan || {}, r = m && this.reach(it) ? stopMedUse(this.player, it, m, { t: this.medTotal - this.medT, ...P, part: this.medAt, food: this.bonuses.food || 1, run: this.medRun }) : null;
    this.medT = 0; this.medPlan = this.medRun = this.medItem = this.medPart = this.medAt = null; this.medDone = true;
    if (r) { if (r.consumed) this.spend(it); if (r.consumed || r.healed > 0) this.quests?.used?.(it); recordRecovery(this,r); }
    this.medHome = null;
  }
  applyMed(it) {
    const part=this.medPart??null, run=this.medRun, pending=this.medPlan?.pending; this.medPlan=this.medRun=this.medItem=this.medPart=this.medAt=null;
    if (!it || !this.reach(it)) return this.use.finish();
    const d = ITEMS[it.id], m = medData(it.id), b = this.player.body; if (!m) return this.use.finish();
    const r = applyMedUse(this.player, it, m, { run, part, painkiller: this.bonuses.painkiller || 1, food: this.bonuses.food || 1 });
    if (r.consumed) this.spend(it); this.quests?.used?.(it);   // 「不能使用任何医疗物品」的任务 (quests.js)
    recordRecovery(this,r);this.log.treated+=r.cured;if(r.surgery)this.log.surgeries++;   // 手术技能经验
    const what = r.part ? PART_NAMES[r.part]+' ' : '';
    toast(`已使用 ${d.name}${what?' · '+what:''}${r.healed?'+'+Math.round(r.healed):''}${!r.consumed&&it.res!=null?'（剩 '+(medCount(it)||Math.round(it.res))+'）':''}`);
    // 只在未处理的队列里按原优先级复核，跳过已满血、已损毁或余量不够的目标。
    const next=!r.consumed && pending?.size && medTarget(b,m,resourceOf(it,m),null,pending);
    if (next) this.startMedPart(it,m,null,next,pending);
    else { this.medHome=null; this.use.finish(); }
  }
  // ---------- 手雷 (throws.js): 离线端的按法 —— 拿出来, 按住左键 (高抛) / 右键 (低抛) 拔插销端着, 松手扔出去; 端着时引信不走, 再按 G 插回去 ----------
  get pinned() { const H = this.throws?.hand; return !!H?.want && !H.shot; }   // 正按着 (拔销 / 端着), 还没出手
  // G / 触屏手雷键点一下: 没拿 → 拿出来; 拿着 → 收起; 拔了插销端着 → 插回去
  grenadeKey() {
    const V = this.throws, H = V.hand; this.hudT = 0;
    if (V.busy) { if (H.shot) { const c = V.chosen(); if (c) V.next(c.id); } else if (this.pinned) V.abort(); else V.stow(); return; }   // 刚扔出去就又按: 接着掏下一颗
    this.drawGrenade();
  }
  drawGrenade(id = null) {
    const V = this.throws, p = this.player; if (V.busy) { if (!this.pinned && !(id && V.locked?.id === id && !V.hand.shot)) V.draw(id); return; }
    if (p.body.dead || p.vault || this.doorActs?.busy || this.searching || this.lootReach || this.map.stationary?.using) return;
    if (!V.chosen()) return toast('胸挂和口袋里没有手雷'); this.input.latchedAim = false; this.input.sync(); this.fireRequest = 0;
    if (!V.draw(id)) return; if (this.use.busy || this.medT > 0) this.cancelMed();   // 用药用到一半: 停下, 药收好直接换成手雷
  }
  // 每帧。按下的那一刻才算 (掏雷以前就按着的不算); 两个键都松开 = 扔; 端着时按另一个 = 改成那种抛法。
  // 切后台、失焦、开背包、手指被系统手势收走、翻越: 都当插回去, 不当松手
  throwInput({ shoot, aimHeld, cancelFire, cancelAim }) {
    const V = this.throws; if (!V || this.player.body.dead) return; const H = V.hand, K = this.nadeKeys ||= { high: false, low: false, next: null }, high = !!shoot, low = !!aimHeld; this.input.nadeOut = V.busy;
    if (cancelFire || cancelAim || this.inUI || this.player.vault) { K.high = high; K.low = low; K.next = null; if (H.want && (cancelFire || H.want === 'low' || this.inUI || this.player.vault)) V.abort(); return; }
    if (high && !K.high) K.next = 'high'; else if (low && !K.low) K.next = 'low'; K.high = high; K.low = low; if (!V.busy || !high && !low && !H.want) { K.next = null; return; }
    if (K.next && (!H.want ? V.press(K.next) : K.next === H.want || V.swap(K.next))) K.next = null;
    if (H.want && !high && !low) V.release();
  }
  // 医疗键点一下 / V: 胸挂和口袋里最该用的那件 (meds.js bestMed, 按保命的先后)
  autoMed() {
    if (this.medT > 0) return this.cancelMed(); const b = this.player.body, items = handyMeds(this.loadout), best = bestMed(b, items); if (!best) return toast('胸挂和口袋里没有药');
    if (!best.why) return toast(Object.keys(b.bleed).length ? '胸挂和口袋里没有止血的药' : b.total() < b.totalMax() ? '胸挂和口袋里没有对症的药' : '无需治疗'); this.useItem(best.item);
  }
  pause(v, keep) {   // keep: 不掐断的声音分类
    this.terminalMission?.setPaused?.(v || globalThis.document?.hidden);
    this.paused=v; if (v) { this.comms?.hush(); this.look.restore(); this.look.reset(this.player); }
    if(v)this.audio.stopGuns(keep);
    this.weapon?.resetTrigger();this.fireRequest=0;this.sprintBlock=0;
    this.input.setEnabled(!v && !this.inUI && !this.ended && !this.player.body.dead&&!this.terminalCamera,true);this.hud.resetPerf();this.nextFrame=0;
    if(!v)this.last=performance.now();
  }
  // 背包 / 搜刮 / 地图页开着: 不暂停, 键鼠和触屏的输入停掉 (人靠惯性停下), 背后的画面降到 30 帧 (慢机器最低 10 帧, framebudget.js 的 BagPace)、半分辨率再糊掉
  uiMode(v) {
    this.inUI = v; this.weapon?.resetTrigger(); this.fireRequest = 0; this.sprintBlock = 0; this.shootHeld = false; this.player.aim = false; this.input.setEnabled(!v && !this.paused && !this.ended && !this.player.body.dead, true); this.hud.resetPerf(); this.nextFrame = 0; this.bagT = 0; if (v) (this.bagPace ||= new BagPace()).open(); screen.dim = v && MOBILE ? .5 : 0;
    document.getElementById('overlay')?.classList.toggle('bag-live', v); if (v) perflog.event('开界面'); if (!v) this.last = performance.now();
  }
  renderBag(now) { const P = this.bagPace ||= new BagPace(); if (now - this.bagT < P.gap - 1.5) return; this.bagT = now; this.renderFrame(now); (this.bagBlur ||= new BagBlur()).draw(this.renderer); P.drawn(); }
  openMap() { this.openInventory(null, null, null, 'map'); }
  // ---------- 主循环 ----------
  loop(now) {
    if (this.ended) return;
    requestAnimationFrame(this.loop); const t0 = performance.now();
    if (METER.push(now - (this.rafAt || now)) && screen.refresh !== METER.hz) screen.refresh = METER.hz; perflog.raf(now - (this.rafAt || now)); this.rafAt = now;
    if (this.paused || document.hidden) { this.last=now; this.nextFrame=this.readyAt=0; if (!document.hidden) this.kitHands?.frame(now); return; }
    // 用计划时间而非上帧实际时间限帧，避免 60 Hz 屏上 45 FPS 退化成 30 FPS。
    const since = now - (this.bagAt || now), due = frameDue(this, now, pacing() ? PACER.cap || 60 : settings.fps, screen.refresh); this.bagAt = now; if (this.inUI) this.bagPace?.raf(since, screen.refresh, due);
    // 主动限帧时，第一次已经能画的时间才是负载信号，而不是被锁后的帧间隔。
    if (!due) { this.readyAt ||= now; return; }
    this.pace(now - this.last, (this.readyAt || now) - this.last); this.readyAt = 0; perflog.begin();
    const dt = Math.max(0, Math.min(0.05, (now-this.last)/1000)); this.last = now;
    if (this.terminalMission && renderTerminalFrame(this, dt, now)) { perflog.end(this.drawn?.[0] || 0, this.drawn?.[1] || 0); return; }
    this.t += dt; const p = this.player;
    if (!this.introShown) { this.introShown = true; (this.bagBlur ||= new BagBlur()).draw(this.renderer); perflog.open(this); this.hud.info?.show(this, true); }   // 离线端开局自动弹一次撤离点列表 (0x20a0690); 等部署界面收起、真正开始才弹
    let { actions, lookX, lookY, headX, headY, looking, gyroX, gyroY, shoot, pressed, cancelFire, aimHeld, cancelAim } = this.input.poll();
    if (this.inUI || p.body.dead) { actions = []; lookX = lookY = headX = headY = gyroX = gyroY = 0; looking = shoot = pressed = false; }
    if(cancelFire){ this.fireRequest=this.sprintBlock=0; this.weapon?.resetTrigger(); }
    p.aim = !this.inUI && !p.body.dead && this.input.aim && !this.melee.active && !this.throws?.busy;   // 拿着刀时开镜键 = 刺, 拿着手雷 = 低抛
    if (settings.gyro === 1 && !p.aim) gyroX = gyroY = 0;
    if (gyroY) gyroY *= settings.gyroV / 100;
    let gain = p.aim ? settings.ads / 100 : 1, tilt = gyroX || gyroY ? settings[gyroStep(p.aim ? this.sightMag() : 0)] / 100 * GYRO_GAIN : 0; const flat = gain;   // tilt: 陀螺仪自己的灵敏度, 倍镜的缩小和手指一样
    // Preserve screen-space sensitivity at high magnification.
    const os = this.fpSight; if (p.aim && os?.kind === 'scope' && os.lens?.img && os.sens) gain *= opticSens(os, this.weapon?.zoom || 0);   // EFT 模板 AimSensitivity
    else if(p.aim && this.camera.fov<50)gain*=Math.tan(this.camera.fov*Math.PI/360)/Math.tan(50*Math.PI/360);
    tilt *= gain / flat;
    // 按着小眼睛: 三种输入都转头。镜头这时退回正常视野, 不按开镜和倍镜减速
    if (looking) { const g = (settings.gyro === 1 && !p.aim ? 0 : settings.gyroSensitivity) / 100 * GYRO_GAIN; headX += gyroX * g * (settings.gyroInvertX ? -1 : 1); headY = headY * (settings.invert ? -1 : 1) - gyroY * g * (settings.gyroInvert ? -1 : 1); gyroX = gyroY = 0; }
    else if (headX || headY) headY *= settings.invert ? -1 : 1;
    if (p.body.dead) this.look.reset(p); else this.look.tick(dt, looking, headX, headY, !!this.aiming, p);
    p.turn(-lookX * gain - gyroX * tilt * (settings.gyroInvertX ? -1 : 1)); p.pitch -= lookY * gain * (settings.invert ? -1 : 1) + gyroY * tilt * (settings.gyroInvert ? -1 : 1);
    const post = this.map.stationary, manned = post?.using;   // 守着固定武器: 只能转枪、开火、下来
    for (const a of actions) {
      if (this.inUI || p.body.dead) break;   // 开包会清 Input，但这一帧已取出的动作也要停下
      this.hudT=0;
      if (manned && !/^(menu|page:|exit|esc|health|inventory|map)/.test(a)) { if (/^(interact|jump|crouch|prone|cycle|w\d|knife)/.test(a)) post.leave(); continue; }
      if (this.equip?.key(a)) { if (!/^zero/.test(a)) this.hud.menu?.toggle(false); }   // 屏息 / 归零 / 面罩 / 枪托 / 手电 / 夜视 (equipOps.js)
      else if (a==='reload') {
        const w=this.weapon;
        if(!w || w.reloading>0 || this.switching || this.throws?.busy)continue;
        if(w.tube){loadTube(this,w);pressed=false;continue;}
        if(w.malf){toast('你必须先修复故障');continue;}   // 官方文案 InventoryErrors/MalfunctionError
        if(w.missing){toast('缺少必要配件，请先改枪');continue;}
        if(!w.needsCharge && w.capacity && w.magLoaded>=w.capacity)continue;   // 不出声: 提示「已满」等于报余弹
        if(this.wop && !this.wop.anim)this.wop=null;   // 程序化手臂的检视/查弹被换弹顶掉 (有动作时由 anim.action 的 onCancel 清)
        this.beginReload(w);
      }
      else if (a === 'crouch') { if (p.grounded && p.setCrouch(!p.crouch) === false && !p.poseTransition) this.hud.message('头顶太矮，站不起来', 1.5); }
      else if(a==='prone'){if(!p.setProne(!p.prone))this.hud.message(p.poseTransition?'正在切换姿态':'当前空间不足，或尚未落地',1.5);}
      else if (a === 'jump') { if (!this.searching && !(this.medT > 0 && /leg$/.test(this.medAt)) && !this.doorActs?.busy) { const v = p.vaults, nade = this.throws?.busy; if (nade && p.grounded && !p.prone && p.vaultTarget()) { this.throws?.stow(null, () => { if (!this.inUI) p.jump(this.audio); return false; }); continue; }   // 拿着手雷要翻: 先收起来再翻
        p.jump(this.audio, nade || this.use.busy || this.medT > 0);   // 用药能跳, 治腿不能跳, 都不能翻
        if (p.vaults > v) this.hands?.stop(); } }
      else if (a === 'inventory') this.openInventory(); else if (a === 'map') this.openInventory(null, null, null, 'map'); else if (a === 'med') this.autoMed();
      else if (a === 'medcancel') { if (this.medT>0) this.cancelMed(); }
      else if (a === 'medwheel') { this.hud.nades.close(); if (!this.hud.wheel.open(this)) { this.input.wheel = null; toast('胸挂和口袋里没有药'); } }   // 按住医疗键: 环形圈 (medwheel.js)
      else if (a === 'medpick') { const W = this.input.wheel; if (W) this.hud.wheel.point(W.x, W.y); this.input.wheel = null; const it = this.hud.wheel.release(); if (it) this.useItem(it); }
      else if (a === 'medclose') { this.input.wheel = null; this.hud.wheel.close(); }
      else if (a === 'scopenext') nextSight(this); else if (a === 'scopebar') { if (!openSights(this)) this.input.slide = null; }   // 倍镜键 (sightControls.js)
      else if (a === 'cycle' && this.menuCycle()) continue;   // 站在门 / 物品前: 滚轮换选项
      else if (a === 'actmore') actionMenu.toggle();
      else if (a === 'grenade' || a === 'nade') this.grenadeKey();
      else if (a === 'nadewheel') { if (this.pinned) { this.input.wheel = null; this.throws?.abort(); } else if (!this.hud.nades.open(this)) { this.input.wheel = null; toast('胸挂和口袋里没有手雷'); } }   // 按住手雷键: 选种类 (nadewheel.js)
      else if (a === 'nadepick') { const W = this.input.wheel; if (W) this.hud.nades.point(W.x, W.y); this.input.wheel = null; const it = this.hud.nades.release(); if (it) this.drawGrenade(it.id); }
      else if (a === 'nadeclose') { this.input.wheel = null; this.hud.nades.close(); }
      else if (this.throws?.busy && (/^w\d$/.test(a) || a === 'cycle' || a === 'knife' || a === 'knifetap' || a === 'knifehold')) {   // 拿着手雷: 滚轮换种类; 换枪 / 拿刀 = 收起来 (拔了插销的先插回去)
        if (a === 'cycle') { if (!this.pinned) this.throws?.cycle(this.input.wheelUp ? -1 : 1); } else if (a[0] !== 'w') { if (this.melee.item) this.throws?.stow('knife'); } else if (this.weapons[this.gunSlot(a)]) this.throws?.stow(this.gunSlot(a));
      }
      else if ((this.use.busy || this.medT>0) && (/^w\d$/.test(a) || a === 'cycle' || a === 'knife' || a === 'knifetap' || a === 'knifehold')) this.cancelMed(/^w\d$/.test(a) ? this.gunSlot(a) : a === 'cycle' ? null : 'knife');   // 换枪 = 停下用药
      else if (/^w\d$/.test(a) || a === 'cycle') {
        if(this.melee.active){this.melee.putAway(a==='cycle' ? undefined : this.gunSlot(a));continue;}
        const slot=this.gunSlot(a);
        if(a!=='cycle' && slot===this.weaponIdx && toggleTube(this,this.weapon)){pressed=shoot=false;continue;}
        if(this.weapons[slot] && slot!==this.weaponIdx){this.wop=null;this.switchWeapon(slot);}
      }
      else if (a === 'knife') this.melee.key(); else if (a === 'knifetap') this.melee.tap(); else if (a === 'knifehold') this.melee.hold();
      else if (a === 'inspect' && this.melee.active) { this.hud.menu?.toggle(false); this.melee.look(); }
      else if(a==='patrol'){
        this.hud.menu?.toggle(false);
        if(this.weapon&&!this.weapon.malf&&!this.switching&&!this.inUI&&!this.weapon.reloading&&!this.wop&&!p.sprint&&!p.aim&&!this.aiming&&!this.medT&&!this.use.busy&&!this.throws?.busy)this.fpa?.anim.togglePatrol();
      }
      else if (a === 'clearjam') {
        const menu = this.hud.menu, step = jamAction(this);
        // 检视后菜单留在原地，下一次点按才修复。伤势、技能、动画与原键位共用。
        if (menu?.isOpen && menu.sub === 'weapon' && step && this.weaponOp(step) && step === 'checkchamber') menu.toggle(false);
      }
      else if (a in OPS) { this.hud.menu?.toggle(false); this.weaponOp(a); }
      else if (a === 'zoomin' || a === 'zoomout' || a === 'zoomnext') this.scopeZoom(a === 'zoomin' ? 0.25 : a === 'zoomout' ? -0.25 : 0);
      else if (a === 'sight') this.cycleSight();
      else if (a === 'comms' || a === 'voice') { perflog.event('手势'); this.hud.menu?.toggle(false); void this.comms?.key(a); }   // 手势和语音 (playerComms.js)
      else if (a === 'wmenu') { perflog.event('三条杠'); this.hud.menu?.toggle(undefined, this); } else if (a.startsWith('menu:')) this.hud.menu?.pick(a.slice(5), this);   // 三条杠: 一级 / 二级
      else if (a.startsWith('page:')) { this.hud.menu?.toggle(false); this.openInventory(null, null, null, a.slice(5)); }
      else if (a === 'fullscreen') { this.hud.menu?.toggle(false); toggleFull(); }   // 安卓三条杠 (fullscreen.js)
      else if (a === 'exitlist' || a === 'exittime') { this.hud.menu?.toggle(false); this.hud.info?.show(this, a === 'exitlist'); }
      else if (a === 'exits') { const twice = this.t - (this.exitTap ?? -9) <= .35; this.exitTap = twice ? -9 : this.t; this.hud.info?.show(this, twice); }   // O: 按一下剩余时间, 双击撤离点 (离线端 WatchTimerAndExits)
      else if (a.startsWith('interact') && !this.searching && this.medT<=0 && !this.weapon?.reloading && !p.vault && !this.doorActs?.busy) { actionMenu.close(); this.interact(this.nearestInteract(), a[8] === ':' ? +a.slice(9) : undefined); }
      else if (a === 'health') { this.hud.menu?.toggle(false); this.openInventory(null, null, null, 'health'); }
      else if (a === 'esc') this.onSettings();
      if (this.paused) return;
    }
    seg.at(0);
    this.hud.tools(this);
    this.updateLootReach();
    if (this.inUI || p.body.dead) { shoot = pressed = false; p.aim = false; this.fireRequest = this.sprintBlock = 0; }
    this.throwInput({ shoot, aimHeld, cancelFire, cancelAim });
    this.tickMed(dt);
    // 搜索由容器面板驱动，关闭后恢复移动。
    const weapon=this.weapon;
    const doorInput=(this.doorActs ||= new DoorActions(this, toast, t => actionMenu.fail(t))).tick(dt);
    const allowed=!!weapon && !this.inUI && !post?.using && !doorInput && !p.vault && !weapon.reloading && !p.body.dead && !this.searching && this.medT<=0 && !this.throws?.busy && !this.switching;
    // A short tap while sprinting should raise the gun and fire once, never fire
    // straight out of the lowered pose or keep sprinting through a burst.
    this.sprintBlock=(allowed && !this.checking || this.melee.active && !this.melee.blocked()) && shoot ? .26 : Math.max(0,(this.sprintBlock||0)-dt);
    const inp=this.inUI || p.body.dead || post?.using?{mx:0,mz:0,lean:0,leanFine:0,sprint:false}:doorInput||{mx:this.input.mx,mz:this.input.mz,lean:this.input.leanTarget,leanFine:this.input.leanFine,sprint:this.input.sprint && this.medT<=0 && !this.pinned && !this.sprintBlock};
    const x0=p.x,z0=p.z;
    if((this.loadT-=dt)<=0){this.loadT=.5;p.setLoad(carried(this.loadout,{eliteStrength:this.eliteStrength}),this.carryK);}   // 负重每 0.5 s 重算
    p.leanState.deferPose = !!this.bodyView?.lib.motion && dt > 0;
    p.update(dt,inp,this.audio);
    if(p.lastFallDamage){this.fell=p.body.dead;this.log.hurt+=p.lastFallDamage;for(const part of ['lleg','rleg'])this.hitfx.hit({part,dmg:p.lastFallDamage/2,fall:true,painkiller:p.body.analgesia>0});this.hud.feed('坠落 -'+Math.round(p.lastFallDamage));p.lastFallDamage=0;}   // 坠落伤害 (离线端 Health.Falling)
    this.updateBodyView(dt);
    p.leanState.resolve(p); // fallback if the body skipped its update
    const moved=Math.min(dt*8,Math.hypot(p.x-x0,p.z-z0));
    this.log.distance+=moved;if(p.sprint)this.log.running+=moved;else if(p.crouch)this.log.crouchDist+=moved;
    this.questTick(dt);
    for(const w of this.weapons)if(w){
      const loading=w.reloading>0,rounds=loading && w.pendingRounds?.length?w.reloadCount:0;w.update(dt);
      if(loading && !w.reloading){
        if (w.tube) { this.log.reloads++; this.log.loaded++; weaponPractice(this.log,{...ITEMS[w.tube.id],sub:'grenadeLauncher'},'WeaponReloadAction'); }
        else if (w.reloadCount) {this.log.reloads++;this.log.loaded+=rounds;weaponPractice(this.log,w.def,'WeaponReloadAction');}
        else weaponPractice(this.log,w.def,'WeaponChamberAction');
      }
    }
    if(weapon?.modelDirty && !weapon.reloading){weapon.modelDirty=false;this.refreshViewmodel();}
    if (weapon?.reloadSounds?.length && !p.body.dead) {
      playCues(weapon.reloadSounds, weapon.reloadTotal - weapon.reloading, this.audio, weapon.def);
    }
    this.shootHeld=!!shoot; this.tickOp(dt,shoot);
    this.fly(dt);
    seg.at(1);
    // 机器人
    if (this.director || this.raiders) { this.dirT = (this.dirT || 0) - dt; if (this.dirT <= 0) { this.dirT = 1; this.directorStep(this.t); this.raiderStep(this.t); } }
    if (this.rules.cursed) this.curse(dt); this.tickSky(dt);
    for (const b of this.bots) b.update(dt, p);
    this.audio.updateListener?.(p);
    this.talk?.update(); this.comms?.tick({ shoot, pressed }); seg.at(2);
    this.map.lids?.update(dt, this.camera.position); this.map.switches?.update(dt, this.camera.position, p.yaw + p.headYaw, this);
    if (this.doors) { const body = !p.vault && !p.body.dead && !this.doorActs?.busy ? p : null; this.doors.update(dt, this.camera.position, body); if (body) this.doors.settle(p, dt); }   // Bot 开门在 ai.js doorHold (只开路上要过的门)   // 开门声在 doors.js (原版每扇门自己的声音)
    // 撤离
    const at = this.exitAt = this.extracts.find(e => e.near ? e.near(p) : Math.hypot(e.x - p.x, e.z - p.z) < 4 && Math.abs(e.y - p.y) < 3) || null; let inExtract = at?.open ? at : null;   // near / inside: 实验室按原版的触发盒 (mechs.js)
    this.fadeBeams();
    this.exitReqs?.update(dt); this.hazards?.update(dt);
    for (const e of this.extracts) if (e.power) { const on = !!e.power(); if (e.wasOn !== undefined && e.wasOn !== on) this.seeExit(); e.wasOn = on; }   // 通了电 / 断了电
    if (at !== this.exitWas) { this.exitWas = at; if (at && !p.body.dead) this.seeExit(); }
    if (inExtract?.power && !inExtract.power()) { if (this.exitTip !== inExtract) toast(inExtract.hint); this.exitTip = inExtract; inExtract = null; } else { this.exitTip = null; if (inExtract?.inside && !inExtract.inside(p)) inExtract = null; }   // 要先合电闸的撤离点 (switches.js)
    if (stepExtraction(this,inExtract,dt)) return this.end('extracted', inExtract);
    if (this.transits?.tick(dt)) return this.end('transit', { id: this.transits.at.name, name: this.transits.at.text, transit: this.transits.at });
    // 时间 / 死亡
    if (p.body.dead) { this.death ||= new DeathCam(this); if (this.death.update(dt)) return this.end('died'); }   // 倒地 / 黑屏 / 心跳声 (deathcam.js); 战局计时停在死亡那一刻
    else { this.time -= dt; if (this.time <= 0) return this.end('mia'); }
    seg.at(3);
    // 相机
    // 镜头起伏跟步态相位走 (每步一次下沉, 跑步加一点左右摇摆)
    const cp = p.camPos(), gkTo = p.grounded && !p.poseEye ? Math.min(1.4, p.speedNow / p.walkSpeed)*(1-.65*this.aimBlend) : 0, gk = this.bobK = (this.bobK || 0) + (gkTo - (this.bobK || 0)) * -Math.expm1(-dt * 14), ph = p.gait * Math.PI * 2;
    this.breathK += ((p.exhausted ? 1 : p.stamina < p.maxStamina * 0.3 ? 0.4 : 0) - this.breathK) * Math.min(1, dt * 2);
    // 喘气时的晃动在 IdleSway 里 (离线端 StaminaExhaustionRocksCamera = 假: 镜头不晃, 枪晃), 这里只留喘气声
    // 冲刺镜头 (原版 0x64c0018): 位置 += SprintCamera(步态相位) × 冲刺权重, 角色朝向坐标系 (前/右/上, 厘米), 不减平均
    // → 冲刺时镜头前移约 9 cm、左移 5 cm、下沉 16 cm 并随步态晃动; 这时不再叠程序化的镜头起伏
    this.sprintCamK += ((p.sprint && p.speedNow > .4 && p.grounded ? 1 : 0) - this.sprintCamK) * -Math.expm1(-dt*(this.sprintBlock?15:VIEW.sprintRate));
    const sw = this.sprintCam && !p.body.dead ? smoothstep(this.sprintCamK) : 0, bk = 1 - sw;
    const eye = this.chars?.pcMotion && (this.walkView ||= new WalkView(this.chars.pcMotion));
    eye?.update(p, this.aimBlend, dt);
    const blend = eye?.mix || 0, kEye = blend * (eye?.amount || 0) * bk;
    const bob = (Math.cos(2 * ph) - 1) * 0.5 * 0.03 * gk * bk * (1 - blend) + (eye?.up || 0) * kEye;
    const side = (eye?.right || 0) * kEye;
    this.camera.position.set(cp.x + Math.cos(p.yaw) * side, cp.y + bob, cp.z - Math.sin(p.yaw) * side);
    if (sw > 1e-3) { const o = sprintCamAt(this.sprintCam, p.gait / 2), k = sw / 100, sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);   // p.gait 每单位 = 原版半个周期
      this.camera.position.x += (-sy * o[0] + cy * o[1]) * k; this.camera.position.y += o[2] * k; this.camera.position.z += (-cy * o[0] - sy * o[1]) * k; }
    if (this.map.sky) this.map.sky.position.copy(this.camera.position);
    this.look.restore();   // 先按身体摆, 头在开完火以后再转 (look.apply)
    this.camera.rotation.set(p.pitch + (p.kickCam?.p || 0), p.yaw + (p.kickCam?.y || 0), (this.recoilView?.pose && !p.sprint ? 0 : 1) * Math.sin(ph) * 0.004 * gk * (p.sprint ? 1.6 : 1) * bk);
    if (this.breathK > 0.5 && this.t - (this.breathT || 0) > 1.15) { this.breathT = this.t; this.audio.breath?.(this.breathK); }
    // 开镜混合与 FOV 按原版 (见 VIEW): 换弹/切枪/检视时不开镜
    const aimWant = weapon && p.aim && !weapon.reloading && !p.body.dead && !this.switching && !this.fpa?.anim.busy && !this.checking;
    if (aimWant && !this.aiming) this.audio.impact?.(aimCue(weapon.def), p, p, 1, 'aim');   // 举枪的衣料 / 装具声 (离线端 *AimingSounds, tools/export_aim_audio.py)
    this.aimSp = (weapon?.stats(this.loadout)?.aimSpeed ?? 1) * this.bonuses.aim; this.aiming = !!aimWant;   // 开镜速度按枪重和人机工效 (离线端 0x3a01cd0)
    this.aimBlend += ((aimWant ? 1 : 0) - this.aimBlend) * lerpK(aimWant ? AIM_RATE.on * this.aimSp : AIM_RATE.off, dt); this.aimSet = this.aimBlend; this.tickZoom(dt);   // 眼睛到瞄具视线的进度; 枪和手的实际位置见 FPRig.tickCam
    const pcOptic = this.fpSight?.kind === 'scope' && this.fpSight.lens?.img;   // EFT: 倍镜开镜主画面固定 35°, 放大只在镜片里 (optic.js)
    const fovTo = !aimWant || this.look.on ? VIEW.fov : pcOptic ? 35 : VIEW.fov - VIEW.aimDrop; if (fovTo !== this.fovTo) { this.fovTo = fovTo; this.fovT = 0; }
    if (dt > 0) { this.viewFov = fovTo + ((this.viewFov ?? VIEW.fov) - fovTo) * fovStep(this.fovT, dt); this.fovT = Math.min(1, this.fovT + dt); }
    const [fov, handsFov] = scopeFov(this.fpa?.mount || this.fpa?.sight ? null : SCOPES[this.weapon?.def.model], this.viewFov ?? VIEW.fov, this.aimBlend, this.weapon?.zoomV || 0);
    if (Math.abs(this.camera.fov - fov) > 1e-4) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    this.handsFov = handsFov;
    if (post) { post.tick(this, dt); if (post.using) { post.steer(this); if (post.using) { post.fire(this, shoot, dt); post.eye(post.using, this.camera.position); this.camera.rotation.set(p.pitch, p.yaw, 0); } } }
    this.equip?.tick(dt); this.tickRecoil(dt); this.hitfx.update(dt, p, this.recoilView);   // 镜头后坐乘在视角局部空间 (原版 0x64bcb98 取 0x678809c), 第一人称在 updateFPA 里补逆变换
    if (!this.recoilView?.pose && !post?.using) applyPcCameraRoll(this.camera, p.viewLeanRoll);
    if (this.recoilView) { const S = this.recoilView; _vRc.copy(S.t).applyQuaternion(this.camera.quaternion); this.camera.position.add(_vRc); this.camera.quaternion.multiply(S.q); }
    this.death?.view();   // 死后镜头跟着布娃娃的头
    this.melee.update(dt,shoot,pressed); this.use.update(dt); this.throws?.update(dt);
    (this.camQ0 ||= new THREE.Quaternion()).copy(this.camera.quaternion); if (this.inUI) this.kitHands?.live(dt); this.updateViewmodel(dt); this.melee.probe();
    if(weapon && this.weapon===weapon && allowed && !this.switching && !p.body.dead && !weapon.reloading) {
      const ready=!this.audioPending&&(this.fpa?.anim.sprintK??this.sprintK)<.24 && !this.fpa?.anim.busy && (!this.wop||this.wop.kind==='inspect');
      if(pressed && !ready && !this.wop)this.fireRequest=.23;
      const request=(this.fireRequest||0)>0;
      this.fireRequest=Math.max(0,(this.fireRequest||0)-dt);
      if(ready) {
        this.fireRequest=0;
        if(weapon.missing && pressed)toast('缺少必要配件，请先改枪');
        if(weapon.malf){ if(pressed||request){this.audio.mechanism('dry',weapon.def);this.malfNudge(weapon);} }
        else if(weapon.tube){if(pressed||request)fireTube(this,weapon);}
        else if(weapon.tryFire(shoot||request,pressed||request)){ this.shootRound(weapon); this.hudT=0; }
        else if((pressed || request || (weapon.auto && shoot && !weapon.dry)) && !weapon.missing && !weapon.readyRound && !weapon.cooldown){
          this.audio.mechanism('dry', weapon.def); weapon.dry=true; this.fpa?.anim.fireDry(weapon.disarmed,this.fpa?.parts?.caught); weapon.disarmed=true;
          if (weapon.needsCharge) this.hud.info?.flash('膛内无弹','按换弹键上膛');
          else this.beginReload(weapon);
        }
        if(!shoot || weapon.readyRound)weapon.dry=false;
      }else weapon.resetTrigger();
    } else {
      this.fireRequest=0;weapon?.resetTrigger();
    }
    this.look.apply(this.camera, this.fp?.root, this.vm); if (this.look.active !== !!this.lookWas) { this.lookWas = this.look.active; this.hud.el.classList.toggle('looking', this.lookWas); }   // 自由查看: 从这里到画完, 镜头是头的方向; 枪、子弹、扔手雷上面都按身体算完了
    // 可见性 / HUD
    seg.at(4); this.hud.tick(dt);
    this.hudT-=dt;
    if(this.hudT<=0){this.hudT=.1;this.hud.updateRaid(this,inExtract);updateSightControls(this);}
    seg.at(6); poseBots(this, this.camera, { scopeFov: opticView.open > 0 ? opticView.cam.fov : null }); this.hud.drawRadar(this); seg.at(7);
    perflog.mark(0); if (this.inUI) this.renderBag(now); else this.renderFrame(now);
    // 可见性刷新 / 地形和草的生成放在画完之后: 结果本来就是下几帧才用, 放前面白白推迟这一帧交给显卡的时间 (Safari 的绘制命令在另一个进程里执行, 画完再做的脚本和它同时跑)
    seg.last = performance.now(); this.visT -= dt; if (this.visT <= 0) { this.visT = 0.3; this.map.updateVisibility(this.camera.position, 0.3, true); this.looseDue = true; } else if (this.looseDue) { this.looseDue = false; this.cullLoose(); } else this.map.tick(this.inUI ? .5 : 1.5);
    seg.at(5); perflog.end(this.drawn?.[0] || 0, this.drawn?.[1] || 0); screen.cpu += (performance.now() - t0 - screen.cpu) * .1; if (this.preT > t0) screen.cpuPre = (screen.cpuPre ?? this.preT - t0) + (this.preT - t0 - (screen.cpuPre ?? 0)) * .1;
  }
  // 每帧开头: 按上一帧的间隔收放上传预算; 长时间达不到目标就减负 (settings.applyVideo 按 world.relief 收可见距离)
  pace(ms, ready = ms) {
    const W = this.map.world, hz = screen.refresh || 60; let target = 1000 / Math.min(settings.fps || 60, hz);
    screen.pace = 0; if (pacing()) { const P = this.pacer = PACER, was = P.cap; const D = screen.dyn; screen.pace = P.frame(ms, screen.cpuPre ?? screen.cpu, settings.fps, hz, this.inUI || this.t < 5, settings.dynRes && D.scale > .77 && !D.hold && (screen.cpuPre ?? 0) < 1000 / P.cap * .6, ready); if (P.fromIdle) D.clearIdle(); if (was && was !== P.cap) perflog.event('锁' + Math.round(P.cap)); if (!settings.fps) screen.pace = Math.min(screen.pace, 62); }   // 自动锁帧: 手机稳不住 60 就锁 40 / 30
    budget.frame(ms, screen.pace ? 1000 / screen.pace : target); target = Math.max(target, 1000 / 60);
    screen.loading = !!W && (W.waiting?.size > 0 || W.parsed?.length > 0 || W.stream.decoded.length > 0);
    if (!W || !settings.autoQuality) { if (W?.relief) { W.relief = 0; applyVideo(this); } return; }
    if (!this.inUI && this.relief.frame(ms, target, screen.cpu, settings.dynRes ? screen.dyn.scale : null, screen.loading, screen.pace ? ready : 0)) { W.relief = this.relief.level; applyVideo(this); perflog.event('减负到' + W.relief); }
  }
  // 眼前的墙整个挡住的地形块、草、门、散落物、人: 主画面不提交 (影子照旧)。nV = 0 是给引擎 renderObjects 的记号。倍镜画中画时只管主画面那一遍 (镜内看 nL, 这里不写, 照画)
  hideWalled(off) {
    // 判定停下来的那一帧, 现在没显示的 (离得远、在背后) 也要把记号清掉, 不然以后走近了 / 转过来还是不画
    const S = this.map.world?.soft, live = S?.live && !off, fresh = this.primer.jobs.length > 0; if (!live && !this.walled && !fresh) return; this.walled = live || fresh;
    const T = this.map.pcTerrain, active = live ? S : null;
    if (T) { wallTerrain(T.group, active); wallTerrain(T.grass?.group, active); }
    const doors = this.doors?.list;
    if (doors) for (let i = 0; i < doors.length; i++) {
      const d = doors[i], pivot = d.pivot;
      if (!pivot || live && !pivot.visible) continue;
      const R = d.reach ||= Math.hypot(d.leaf?.x || 1, d.leaf?.z || 1) + .4;
      const hid = live && S.hidden(d.o.x, d.o.y + ((d.ymin ?? 0) + (d.ymax ?? 2.4)) / 2, d.o.z, R, Math.abs((d.ymax ?? 2.4) - (d.ymin ?? 0)) / 2 + .3, R) ? 0 : undefined;
      const parts = pivot.children;
      for (let j = 0; j < parts.length; j++) parts[j].nV = hid;
    }
    for (let i = 0; i < this.loose.length; i++) wallLoose(this.loose[i], active);
    for (let i = 0; i < this.corpses.length; i++) wallLoose(this.corpses[i].gunLoose, active);
    // 人放宽到 2.2 米见方、高 2.7 米。停用剔除时画面外的也要复位，否则转过来还留着 0。
    for (let i = 0; i < this.bots.length; i++) {
      const b = this.bots[i], ch = b.char; if (!ch) continue;
      const hid = b.alive && live && ch.root.visible && S.hidden(b.x, b.y + 1, b.z, 1.1, 1.35, 1.1, .03) || b.alive && b.primed === 1 && this.t > 1 ? 0 : undefined;
      const meshes = ch.meshes;
      for (let j = 0; j < meshes.length; j++) meshes[j].sm.nV = hid;
      ch.gun?.traverse(hid === 0 ? wallHideGun : wallShowGun);
    }
  }
  // 地上的散落物: 画出来不到几个像素的不画 (以前没有距离限制, 几百米外隔着墙的一包子弹也要一次绘制; 立交桥室外一眼就有三四百次)。15 米内一定显示 (拾取靠它判断模型载没载入)
  cullLoose() {
    // 还没备过贴图的人机 / 散落物排队 (primer.js)
    const eye = this.camera.position; for (const b of this.bots) if (!b.primed && b.char) { b.primed = 1; const ch = b.char, d = Math.hypot(b.x - eye.x, b.z - eye.z); (ch.ready || Promise.resolve()).then(() => this.primer.add(ch.root, d, () => { b.primed = 2; }), () => { b.primed = 2; }); }
    let more = 12; for (const l of this.loose) if (more && l.size && !l.primed && !l.taken && Math.hypot(l.x - eye.x, l.z - eye.z) < 45) { l.primed = true; more--; this.primer.add(l.mesh, 100); }
    const c = this.camera, p = c.position, h = screen.stats.h || this.renderer.domElement.height, min = [6, 5, 4, 3.5][settings.grass], lens = opticView.open > 0 && !opticView.flat ? opticView.cam : null;
    let k = h / 2 * c.projectionMatrix.elements[5]; if (lens) k = Math.max(k, h / 2 * lens.projectionMatrix.elements[5] * opticView.view[3]);
    const one = (l) => { const g = l?.mesh; if (!g || !l.size || l.taken) return; const d = Math.hypot(l.x - p.x, l.y - p.y, l.z - p.z), show = d < 15 || l.size * k > min * d * (g.visible ? .85 : 1); if (g.visible !== show) g.visible = show; if (show) trimParts(g.children[0], k, d); };
    for (const l of this.loose) one(l); for (const q of this.corpses) one(q.gunLoose);
    for (const b of this.bots) { const m = b.alive && b.char?.gun?.children[0]?.userData.mesh; if (m) trimParts(m, k, Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z)); }   // 人机手里的枪
  }
  renderFrame(now = performance.now()) {
    const r = this.renderer;
    if (this.map.world?.shadowDirty) { this.lighting.dirty = true; this.map.world.shadowDirty = false; }   // 投影的东西变了: 重画阴影 (门 / 人 / 散落物 shadows.js 自己看)
    this.lighting.fwd = this.camera.getWorldDirection(this.lighting.fwd || new THREE.Vector3()); this.lighting.sunSeen = this.sunVis > .02 || this.sunVisTarget > 0;
    this.lighting.update(this.camera.position,this.t,settings.shadows ? 3 : 0); this.updateExposure(now);
    // Three 每次 render 默认清零。分别采集世界和手臂/武器，不拿模拟 dt 估算 FPS。
    let calls = 0, triangles = 0; this.vmCamera.quaternion.copy(this.camera.quaternion);
    const sn = this.sightNow(); opticView.glass = settings.lens;
    opticView.update(this.vm.visible ? sn.s : null, this.fpGun, this.vmCamera, this.camera, settings.pip === false ? sn.k * (1 - this.look.wide) : sn.k, sn.zoom, this.aimBlend);   // 关掉镜内放大时整个画面跟着倍镜走: 转头时先退出放大
    opticView.setIdle(this.vm.visible ? this.fpa?.mount?.lenses : null, this.fpGun); opticView.flat = settings.pip === false;
    // 剔除 + 把新东西传上显卡放在开画之前, 不夹在画世界中间 (手机显卡上会打断那一趟)。倍镜画中画: 镜内和主画面两个视锥一次剔完
    { const pip = opticView.open > 0 && !opticView.flat, main = opticView.open > 0 && opticView.flat ? opticView.wide(this.camera) : this.camera; this.map.world?.cull(main, this.lighting.sun, pip ? opticView.cam : null); this.hideWalled(false); if (this.doors?.group) (this.doors.batch ||= new DoorBatch(this.doors)).update(main, this.map.world?.pxPerM || 850, pip); seg.at(16); perflog.mark(1); const n = this.lighting.shadows.stats.draws; if (n > 40) perflog.event('阴影一帧画了' + n); }
    this.primer.step(); this.hitfx.render();   // 受伤画面 (hiteffects.js): 更新溅血小贴图，效果合进 screen.end 的最后一趟
    screen.cam = this.camera; screen.aoFade = this.inUI ? 0 : opticView.flat ? 1 : 1 - opticView.open; screen.begin(r);   // 超分 / 抗锯齿 / 后期 (upscale.js): 到 end 为止画到离屏目标; 都没开时什么也不做
    seg.at(17); this.preT = performance.now(); opticView.world(r, this.scene, this.camera, this.vmCamera, this.map.sky, (cam) => { this.equip?.before(cam); r.render(this.scene, cam); if (!(this.tagN = (this.tagN || 0) + 1 & 7)) tagPrograms(r, this.scene); calls += r.info.render.calls; triangles += r.info.render.triangles; this.equip?.heat(r, cam); });
    seg.at(18); perflog.mark(2); if (!this.hideView) { const v = this.drawView(r); calls += v.calls; triangles += v.triangles; } perflog.mark(3);   // hideView: 拍界面背后的底图时不画手
    screen.end(r); this.drawn = [calls, triangles]; perflog.mark(4); if (this.vm.visible && !this.hideView) opticView.mark(r, this.vmCamera);   // 倍镜分划按原生分辨率补画
    if(this.terminalCamera&&calls>0&&triangles>0)this.terminalDraws=(this.terminalDraws||0)+1;
    this.hitfx.after(); if (this.exposure) { this.exposure.source = this.hitfx.source(); if (!this.inUI) this.exposure.sample(); }   // 画完才缩小读回 (异步, 下一次 update 取结果)。开着界面时背后糊着、人也站着: 环境遮蔽和量亮度都省掉, 关掉第一帧就恢复
    if (!this.inUI) this.hud.sampleFrame(now, { width: screen.stats.w, height: screen.stats.h }, calls, triangles, screen.cpu);   // 读数写 3D 画面实际像素 (开超分时比画布小)
  }
  // 手和枪这一层 (清深度后叠在世界上)。正常每帧在 renderFrame 里画; 开着背包时 searchhands.js 叠在底图上单独画
  drawView(r) {
    const out = { calls: 0, triangles: 0 }; if (!this.vm.visible) return out;
    this.vmCamera.quaternion.copy(this.camera.quaternion);
    // 倍镜 (scope.js): 开孔 uniform 只在画第一人称时打开; 分划 / 遮罩在手臂和枪之后画
    const w = this.weapon, sc = this.fpa && !this.fpa.mount && !this.fpa.sight && w ? scopeView.get(this.fpa.model) : null; this.scope = scopeView;
    // 镜内分划才用 CSS 尺寸。跟随 setSize 和转屏，不在 HUD 刚写完时强制同步布局。
    const size = sc && this.aimBlend >= .95 ? r.getSize(this.scopeSize ||= new THREE.Vector2()) : null;
    scopeView.update(this.fpGun, this.vmCamera, this.camera, { sc, aim: this.aimBlend, sprint: this.fpa?.anim.sprintK || 0, busy: !!this.fpa?.anim.busy || !!this.switching || w?.reloading > 0,
      fovGap: Math.abs((this.handsFov ?? 0) - (this.viewFov ?? VIEW.fov)), zoom: sc ? scopeMag(sc, w.zoomV ?? (w.zoom || 0)) : 1, W: size?.x, H: size?.y });
    r.autoClear = false;
    try {
      const hide = this.fpa?.hideMats; if (hide) for (const m of hide) m.visible = false;
      screen.hands(r); opticView.before(r, this.vmCamera); scopeView.begin(); const vol = this.volume(); vol?.viewPass(true);
      try { r.render(this.vmScene, this.vmCamera); } finally { vol?.viewPass(false); }
      out.calls += r.info.render.calls; out.triangles += r.info.render.triangles;
      opticView.split = screen.active && screen.w < screen.outW && !screen.fx?.active; opticView.after(r, this.vmCamera); scopeView.end(r); if (hide) for (const m of hide) m.visible = true;
    } finally { r.autoClear = true; screen.handsDone(r); }
    return out;
  }
  // 自己的影子: 低头看到的身体只有腿, 影子要全身 → 躯干 / 头 / 头盔 / 背包借同一套骨骼, 只进阴影图, 主画面不画
  setupBodyShadow(legs) {
    const C = this.chars, M = C.meta.meshes, bv = this.bodyView, S = this.bodyCast = []; if (M[legs]?.kind !== 'feet') return;
    const parts = C.playerParts?.(this.loadout, this.side, this.playerLook) || []; for (const n of new Set([legs, ...parts])) { const m = M[n]; if (!m || m.kind === 'hands' || n !== legs && m.kind === 'feet' || m.kind === 'equip' && !['helmet', 'backpack'].includes(m.slot)) continue;
      C.geometry(n).then(g => { if (!g) return; const l = Math.min(1, g.lods.length - 1), b = m.binds, sm = new THREE.SkinnedMesh(g.lods[l], this.lighting.shadows.mats.skin); sm.bind(b ? bv.partSkeleton(b[Math.min(l, b.length - 1)]) : bv.skeleton, new THREE.Matrix4()); S.push(sm); }); }
  }
  bodyShadow(out, mat) {
    const bv = this.bodyView; if (!bv || !this.bodyCast?.length || this.player.body.dead) return; if (!bv.root.visible) { bv.root.visible = true; bv.root.updateMatrixWorld(true); bv.root.visible = false; }   // 没低头时骨骼的世界矩阵没人算
    for (const sm of this.bodyCast) out.push([sm, mat]);
  }
  updateBodyView(dt) {
    const p=this.player,bv=this.bodyView;if(!bv||dt<=0)return;
    const act=bodyAction(this.doorActs?.motion||p.vault);   // 踹门 / 翻越: 看得到自己的腿
    const see=p.pitch+p.headPitch;bv.root.visible=!p.body.dead&&(see<-.45||!!act);
    // Keep the state machine advancing when looking up so looking down cannot restart a jump/stride.
    bv.root.position.set(p.x,p.y+p.jumpY,p.z);bv.root.rotation.y=p.yaw;
    const speed=Math.hypot(p.vx,p.vz),k=speed>1e-5?p.speedNow/speed:0;
    bv.gunDim.pistol=this.weapon?.kind()==='pistol';
    bv.update(dt,{vx:p.vx*k,vz:p.vz*k,yaw:p.yaw,crouch:p.crouch,stance:p.stance,prone:p.prone,poseTransition:p.poseTransition,leanPlayer:p,
      pitch:p.pitch,action:act,aiming:false,dist:0,phase:p.gait/2,sprint:p.sprint,grounded:p.grounded,jumpT:p.jumpT,
      jumpKind:p.sprint?'jump_sprint':p.jumpFrom>.5?'jump_move':'jump_idle'});
    // The body clips carry their authored eye anchor. Align it horizontally with the view,
    // otherwise the camera sits behind the crouched torso and looks into the waistband.
    const eye=bv.P[bv.lib.index.Camera_animated_3rd];
    const low=(p.prone||p.poseTransition)&&eye;this.eyeMix=Math.max(0,Math.min(1,(this.eyeMix||0)+(low?dt:-dt)/POSE_EYE_BLEND_SECONDS));
    if(eye&&this.eyeMix>0){const E=p.poseEye||={},k=this.eyeMix;E.x=eye.x;E.y=eye.y;E.z=eye.z;E.k=k*k*(3-2*k);}else p.poseEye=null;
    if(eye){const yaw=p.yaw+bv.tilt.rotation.y,sy=Math.sin(yaw),cy=Math.cos(yaw),view=p.camPos();
      bv.root.position.x=view.x+sy*eye.x-cy*eye.z;
      bv.root.position.z=view.z+cy*eye.x+sy*eye.z;
    }
    if(bv.root.visible&&bv.meshes[0]){
      const ring=bv.waist||=waistRing(bv.meshes[0].lods[0]),r=bv.root.position,s=waistShift(bv,ring,p.camPos(),{x:r.x,y:r.y,z:r.z,yaw:bv.root.rotation.y+bv.tilt.rotation.y,camYaw:p.yaw+p.headYaw+(p.kickCam?.y||0)},see+(p.kickCam?.p||0),p.viewLeanRoll*Math.PI/180,this.camera.fov);
      if(s>0){r.x+=Math.sin(p.yaw)*s;r.z+=Math.cos(p.yaw)*s;}
    }
    p.hitVolumes=bv.hitVolumes();
  }

  // 视角枪模 + 第一人称手臂: 瞄准/腰射位置, 后坐, 冲刺时枪口压低偏转, 换弹时枪身侧倾、左手去弹匣
  updateViewmodel(dt) {
    if (this.fpa) return this.updateFPA(dt); if (this.vmPending) { this.vm.visible = false; return; }
    if (this.vmCamera.fov !== 70) { this.vmCamera.fov = 70; this.vmCamera.updateProjectionMatrix(); } if (this.fp) this.fp.root.rotation.set(0, 0, 0);
    const p = this.player, w = this.weapon; const k = Math.min(1, dt * 10);
    this.sprintK += ((p.sprint && p.moving > 0.3 ? 1 : 0) - this.sprintK) * k; const rl = w && w.reloading > 0 ? 1 - w.reloading / (w.reloadTotal || 2.4) : 0; this.reloadK += ((rl > 0 ? 1 : 0) - this.reloadK) * k;
    this.aimK += ((p.aim ? 1 : 0) - this.aimK) * Math.min(1, dt * 14);
    const pistol = w && w.kind() === 'pistol', gd = this.fp && this.fp.gunDim;
    if (this.fp && gd) FP.aim.y = -Math.min(0.12, Math.max(0.06, gd.h * 0.5 + 0.015));   // 准星/照门约在枪模顶部: 让顶部对准视线
    const base = this.fp ? _fx.lerpVectors(pistol ? FP.hipPistol : FP.hip, pistol ? FP.aimPistol : FP.aim, this.aimK) : (p.aim ? new THREE.Vector3(0, -0.12, -0.45) : new THREE.Vector3(0.22, -0.2, -0.45));
    // 枪随步态相位上下、左右晃 (瞄准时收小)；跳起时枪略抬，落地下压；力竭时随呼吸起伏
    const gk = (p.grounded ? Math.min(1.4, p.speedNow / p.walkSpeed) : 0) * (1 - 0.7 * this.aimK), ph = p.gait * Math.PI * 2;
    const bob = (Math.cos(2 * ph) - 1) * 0.5 * 0.012 * gk + Math.sin(this.t * 3.1) * 0.005 * this.breathK + (p.grounded ? 0 : -p.vy * 0.004) - p.landDip() * 0.3;
    const sway = Math.sin(ph) * 0.008 * gk;
    this.vm.position.set(base.x - 0.03 * this.sprintK + sway, base.y - 0.04 * this.sprintK - 0.03 * this.reloadK + bob, base.z + (w ? w.recoil * 0.04 : 0) + 0.04 * this.sprintK);
    this.vmGun.rotation.set(-0.55 * this.sprintK + 0.25 * this.reloadK, 0.6 * this.sprintK, -0.5 * this.reloadK);
    this.vm.visible = !!w && !this.map.stationary?.using;
    if (!this.fp) return; const show = !!w && !p.body.dead; this.fp.root.visible = show; if (!show) return;
    this.fp.root.position.copy(FP.rig).addScaledVector(FP.rigAim, this.aimK); this.fp.tune = this.fp.tune || {}; this.fp.tune.lf = rl > 0 ? 0.9 : 0.75 - 0.35 * this.aimK;
    // 枪坐标系 (相机下) -> 手臂模型空间
    this.vmCamera.quaternion.copy(this.camera.quaternion); this.vmCamera.updateMatrixWorld(true); _fm.copy(this.fp.inner.matrixWorld).invert().multiply(this.vmFrame.matrixWorld); _fm.extractBasis(_fx, _fy, _fz);
    this.fpFrame = this.fpFrame || { center: new THREE.Vector3(), d: new THREE.Vector3(), up: new THREE.Vector3() };
    this.fpFrame.center.setFromMatrixPosition(_fm); this.fpFrame.d.copy(_fz).normalize().negate(); this.fpFrame.up.copy(_fy).normalize();
    this.fp.updateFP(dt, this.fpFrame, rl);
  }
  // 原版动作驱动的第一人称: 状态机 → 姿势 (+开镜把 aim_camera 对到镜头) → 手臂骨骼 / 枪模; 视角模型 FOV 与世界相同 (原版)。
  // 持枪时步态弹簧和呼吸、后坐已随 recoilView.pose 一起交给 rig.apply。
  updateFPA(dt) {
    const p = this.player, w = this.bareHands || this.weapon || this.melee.hands || this.use.hands || this.throws?.hands, A = this.fpa, show = !!w && !p.body.dead && !this.map.stationary?.using;
    this.vm.visible = show; this.vmGun.visible = false; this.fp.root.visible = show; this.fpGun.visible = show;
    const hf = this.handsFov ?? this.camera.fov; if (Math.abs(this.vmCamera.fov - hf) > 1e-4) { this.vmCamera.fov = hf; this.vmCamera.updateProjectionMatrix(); }   // 倍镜时手臂 FOV 单独 (见 SCOPES)
    if (!show) return;
    const sprint = p.sprint && p.speedNow > .4 && p.grounded;
    // sidearm: 原版按槽位 [0x260]==2 (手枪槽) 不做冲刺低头 IK (fpanim.js sprintPitchIK)
    this.fpState = { grounded: p.grounded && !(p.jumpT >= 0), sprint, strafe: this.input.mx || 0, phase: p.gait / 2, pitch: p.pitch - (A.melee ? this.melee.sprintLift : 0), sidearm: w.kind() === 'pistol', jumpKind: sprint || p.sprint ? 'jump_sprint' : p.speedNow > 0.5 ? 'jump_move' : 'jump_idle', cancel: !!(this.shootHeld || this.fireRequest>0 || p.aim) };
    this.fpState.interact=this.inUI||this.hands?.busy||this.switching||this.aiming||w.malf||w.reloading;
    A.anim.handOverlay8=!!(this.fpState.interact||this.comms?.gestures?.busy||this.equip?.head||p.vault||this.doorActs?.motion);
    A.anim.update(dt, this.fpState);
    if (this.fpa !== A) return this.updateViewmodel(0);   // 收枪动作刚好这一帧播完, 里面已经换成了新枪: 接着摆新枪。以前照旧往下走, 拿旧枪的举枪姿势把手摆出来一帧 (切枪闪的空手)
    vaultArms.apply(A.anim, p.vault || this.doorActs?.motion, p.pitch + (p.kickCam?.p || 0));   // 翻越 / 踹门的双臂
    this.hands?.apply(A.anim, dt);   // 原版左手交互动作 (0x65245ac), 在开镜对齐 / 手臂骨骼之前
    this.comms?.apply(A.anim, dt); this.equip?.apply(A.anim, dt);   // 手势
    if (A.hand) A.lhK = leftHandRetarget(A.data, A.anim.P, A.anim.Q, A.hand);   // 左手摆到所装护木 / 前握把的 GripPose (EFT HandPoser)
    if (!w.melee) animCues(A.anim, this.audio, w.def, A.gun ? null : fpLib.gun('lite:' + A.motion));   // 动作里的声音
    if (A.bare) hideRight(A);
    A.rig.tickAim(dt); A.rig.S = ribcageScale(VIEW.fov); if (this.aimBlend !== (this.aimSet ?? 0)) { this.aimSet = this.aimBlend; A.rig.snapCam(this.aimBlend); } else A.rig.tickCam(dt, this.aiming, this.aimSp || 1);   // EFT 胸腔缩放按设置 FOV (不是开镜后的 FOV)
    A.rig.apply(A.anim.P, A.anim.Q, this.aimBlend, this.fpGun, this.fpFlash, this.recoilView?.pose);   // 后坐: 全部骨骼绕转动中心转 + 平移 (tickRecoil)
    if (A.melee) this.fpGun.quaternion.copy(A.rig.wq);   // 刀的网格按握刀骨骼的局部系摆 (melee.js)
    else if (A.throw) this.throws?.hand.pose(A);   // 手雷的骨骼 (throwhands.js)
    else if (A.use) this.use.pose(A);   // 药品 / 食物的骨骼 (useitems.js)
    if (A.mount) this.fpFlash.position.copy(A.mount.port).add(A.mount.pose)
      .applyQuaternion(this.fpGun.quaternion).add(this.fpGun.position);
    if (A.parts && A.bones) {   // 活动部件: 弹匣随换弹出现 / 消失、枪机、快慢机、空仓挂机 (fpanim.FPParts)
      const act = A.anim.curAct, M = A.parts.update(A.anim.P, A.anim.Q, { act, reload: act?.tag === 'reload' ? { empty: !!w.reloadEmpty } : null, single: !!w.item.single, loaded: w.readyRound ? w.loaded : 0, clock: this.t });
      for (let i = 0; i < M.length; i++) A.bones[i].matrixWorld.copy(M[i]);
      updateWeaponRounds(this.items,A,w.item,M);
      A.rig.finishGrip(A,this.fpGun);
      if (w.modelDirty && w.reloading > 0 && A.parts.hidMag && (A.mount?.nodes || w.custom || w.def.assembled)) { w.modelDirty = false; this.reRig(true); }   // 换上另一种弹匣: 旧弹匣收起、新弹匣还没拿出来时换模型 (EFT MagHide → MagShow)
    }
    // NewWalk 已经驱动手的上下和左右位移。只有没有弹簧姿态、或趴姿 (不走 NewWalk) 才用旧波形；切换仍平滑收尾。
    const legacyWalk = !this.recoilView?.pose || p.prone;
    this.handBobK = (this.handBobK || 0) + ((legacyWalk && p.grounded && !sprint ? Math.min(1.4, p.speedNow / p.walkSpeed) : 0) - (this.handBobK || 0)) * -Math.expm1(-dt * 14);
    const ak = this.aimBlend, gk = this.handBobK * (1 - .97 * ak), ph = p.gait * Math.PI * 2;
    const bob = (Math.cos(2 * ph) - 1) * 0.5 * 0.012 * gk + 0;
    this.fp.root.position.set(Math.sin(ph) * 0.008 * gk, bob, 0);
    this.fp.root.rotation.set(0, 0, 0);
    // 镜头后坐不带第一人称 (原版网格挂在未加后坐的镜头组件上): vmCamera 跟着加了后坐的镜头, 这里补一个逆变换
    const S = this.recoilView; if (S?.pose) { _qRcInv.copy(S.q).invert(); this.fp.root.position.sub(S.t).applyQuaternion(_qRcInv); this.fp.root.quaternion.premultiply(_qRcInv); }
    // 动画镜头: 世界镜头跟着检视 / 换弹动作转 (EFT Camera_animated), 手和枪留在胸腔空间 (fpanim.FPRig.apply)
    if (A.rig.camOn) { this.camera.quaternion.multiply(A.rig.camQ); _qRcInv.copy(A.rig.camQ).invert(); this.fp.root.position.applyQuaternion(_qRcInv); this.fp.root.quaternion.premultiply(_qRcInv); }
  }
  outcome(result, exit = null) {
    return { result, exit: exit?.id || null, exitName: exit?.name || null, transit: exit?.transit || null, log:{...this.log,jumps:this.player.jumps||0}, kills: this.kills, timeLeft: this.time, loadout: this.loadout, survivedSec: this.raidTime - this.time, death: this.death?.cause || (result === 'died' ? deathCause(this) : null), look: this.playerLook || null };
  }
  finishStats() {
    if (this.statsFinished) return;
    this.statsFinished = true;
    this.settleMed(); this.trainer.sync(this.log, this.t); this.log.skills = { ...this.trainer.gain };
  }
  end(result, exit = null) {
    if(this.ended)return;
    if(!terminalCanFinish(this,result,exit))return;
    if (this.player.body.dead) { result = 'died'; exit = null; }
    this.finishStats();
    if(result==='extracted'||result==='transit')for(const w of this.weapons)w?.finishReload();
    Raid.stopResources(this);
    this.loadout.reveal();   // 没搜完的包带出来就全归自己
    this.onEnd(this.outcome(result, exit));
  }
  // 部署中断也要注销监听、停掉队列并归还显存；此处不结算、不改动存档。
  static stopResources(raid) {
    if (raid.ended) return;
    raid.ended = true;
    removeEventListener('resize', raid.onResize);
    raid.terminalMission?.dispose();
    raid.boreasFolder?.dispose();
    raid.lootStream?.dispose();
    raid.windowGlass?.dispose();
    restoreDynamicContainers(raid.map);
    raid.talk?.stop(); raid.comms?.dispose(); raid.audio.stopGuns(); raid.map.switches?.stop(); raid.exitReqs?.flares.dispose(); setMagCheck(null);
    raid.snow?.dispose(); raid.snow = null;
    raid.shipBeams?.dispose(); raid.shipBeams = null;
    raid.death?.dispose(); raid.lighting.dispose(); raid.equip?.dispose(); raid.hitfx.dispose(); raid.rain?.dispose(); raid.hazards?.dispose(); raid.bagBlur?.dispose(); raid.bagBlur = null; raid.exposure?.dispose(); raid.renderer.toneMapping = THREE.NoToneMapping; raid.renderer.toneMappingExposure = 1;
    raid.throws?.dispose();raid.effects.dispose();raid.rounds.length=0;
    raid.fpa?.skin?.skeleton.dispose();
    raid.fpa?.rig?.reset?.();
    raid.primer?.dispose(); raid.closeKit?.(); raid.closeMap?.(); raid.lootReach = null; raid.kitHands?.close(); raid.input.setEnabled(false); raid.hud.show(false); overlay(false);
    for (const b of raid.bots) raid.scene.remove(b.mesh); raid.scene.remove(raid.map.group);
    raid.fp?.dispose?.(); raid.bodyView?.dispose?.();
    for (const sm of raid.bodyCast || []) sm.skeleton?.dispose();
    if (raid.bodyCast) raid.bodyCast.length = 0;
  }
}
