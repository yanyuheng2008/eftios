// deploy.js - 进局部署界面, 照 PC 版《逃离塔科夫》的「正在部署至地点」一比一排版:
//   顶部标题 / 区域; 左侧名字栏 + 进图前配好装备的玩家 (离屏渲染原版人物网格, 持枪站姿); 右侧地点名 + 轮播图与介绍 + 分页方块;
//   底部大标志 + 「正在加载物资……(91%)(03:15)」+ 转圈; 左下版本号。
// 素材: PC 客户端 resources.assets (tools/export_eft_ui.py -> assets/frontend/eft); 文案: SPT 中文本地化 (analysis/spt/ch.json)。
// 加载本身: 战局建好后先暂停, 按出生点把周围的网格 / 贴图载完、人物模型到齐、着色器编译好、贴图传上 GPU 再开始计时。
import { woundLayer } from './wounds.js';
import * as THREE from '../lib/three.module.js';
import { settings } from './settings.js';
import { applyWeaponFinish,weaponFinish } from './weaponFinish.js';
import { waitTextures, measure, frame, applyFrame, snapshot } from './figureShot.js';
import { meter, mb, sizeOf, assetPath, cache } from './assetCache.js';
import { rehearse } from './fxwarm.js';

const $ = s => document.querySelector(s);
const EFT = './assets/frontend/eft/';
// 轮播条目 [图, 名称, 介绍]: 图 = banner_*, 名称 / 介绍 = ch.json 的 "<id> Name / Description"
const LORE = {
  interchange: ['banner_interchange', '立交桥', '南部立交桥是城市交通系统的关键点。这个战略要地连接着塔科夫的海港区和市郊工业区。位于立交桥区域中心的是一个巨型 ULTRA 购物中心，曾被用作 EMERCOM 疏散行动的主基地。'],
  customs: ['banner_bigmap', '海关', '一个位于工厂附近的大型工业园区。此区域设有海关站、燃料储存设施、办公室、宿舍以及其它基础设施。'],
  factory4_day: ['loc/banner_factory4', '工厂', '16 号化工厂的厂区和设施曾被非法租用给 Terra Group 公司。这个工厂在“契约战争”期间成为了 USEC 和 BEAR 双方争夺塔科夫市工业区控制权的激战战场。随着之后的混乱加剧，工厂变成了幸存的市民、Scav 和各种武装人员的避风港，其中也包括残存的 USEC 和 BEAR 行动人员。'],
  woods: ['loc/banner_woods', '森林', 'Priozersk自然保护区最近被西北联邦行政区纳入特区野生动物保护区。'],
  labs: ['loc/banner_laboratory', '实验室', '错综复杂的Terragroup地下实验室是一个隐藏在塔科夫市中心之下的机密项目。官方从未承认过这个研究中心的存在，但是零散的信息显示，这个研究中心一直用于化学、物理学、生物学及其它高科技领域的研发、测试和模拟。'],
  reserve: ['loc/banner_RezervBase', '储备站', '根据都市传说，这个联邦国家储备局的秘密基地有足够维持多年的物资，包括食物、药物和其他资源，足以在全面核战争中生存下来。'],
  ground_zero: ['loc/banner_Sandbox', '中心区', '塔科夫的经济中心，也是TerraGroup的总部驻地。这里就是一切开始的地方。'],
  streets: ['loc/banner_TarkovStreets', '塔科夫街区', '塔科夫市中心拥有所有诸如银行，购物中心和旅馆等大都市需要的便利设施。'],
  lighthouse: ['loc/banner_lighthouse', '灯塔', '位于达尔尼海角的灯塔是通往塔科夫的路上极为重要的一处战略据点。在契约战争期间，灯塔曾是USEC们的主要登陆地点，同时也作为他们的行动基地。冲突结束之后，Scav们看中了这里，直到灯塔的老东家们回到这里，这些人打算驻扎在塔科夫，建立属于他们的新秩序。'],
  shoreline: ['loc/banner_shoreline', '海岸线', '临近港口的海岸线占塔科夫郊区的很大一部分。 这个区域包含被废弃的村庄、现代化私人住宅、遍布海岸线的船运设施、加油站、气象观测站、通讯基站及其他商业设施。海岸线的核心区域是“Azure Coast”疗养院。这个疗养院由数栋奢华的建筑组成，由附近的水电站提供独立供电。为了准备塔科夫港口的撤离行动，这里曾被TerraGroup及其相关部门用作临时员工宿舍。'],
  usec: ['banner_usec', '联合保安公司', 'USEC私营军事公司成立于1999年，由KerniSEC和Safe Sea两家公司合并而成。在2004年，一位来自Terra Group国际控股公司的代理人与USEC取得了联系，USEC其后渐渐成为了Terra Group的私人军队，在世界各地设有办事处，拥有超过7500名员工。'],
  bear: ['banner_bear', 'BEAR', 'BEAR 私营军事公司是由俄罗斯联邦政府下令秘密成立的雇佣军团，以对抗在俄罗斯境内进行非法行动的 Terra Group 。'],
  terragroup: ['banner_terragroup', 'TERRAGROUP', 'Terra集团是一家跨国控股公司，其子公司的业务范围非常广泛。它控制着超过40家大型企业，在全球的120多个国家设立了分部。'],
  tarkov: ['banner_tarkov', '塔科夫市', '塔科夫市位于俄罗斯西北方，是诺文斯克区域的一个市政实体，也是诺文斯克经济特区两大主要城市之一。'],
  scav: ['banner_scav', '拾荒者', '在秩序混乱、无法无天，缺少重要物资和地盘的时期，所有法律条文都不过是一张废纸，第一批当上头目的都是心狠手辣的角色，道德或伦理对他们而言都是狗屁。他们三五成群，互相厮杀，按照黑吃黑的规矩生存着。昨日的平民，就是这样成为今天的 Scav。'],
  raider: ['banner_scavraider', 'Scav 掠夺者', '传闻这些臭名昭著的武装分子是由前 PMC 行动人员、当地居民组成。他们具有很强的战斗战术技巧。'],
  sherpa: ['banner_sherpa', '夏尔巴人', '夏尔巴人是一群热心的玩家，他们会帮助新手熟悉游戏，锻炼新手们在混乱的塔科夫中的生存技巧。这份充满挑战和荣誉感的任务落在了这些最友善、最有耐心，经验最丰富的玩家的肩上。'],
  emissary: ['banner_emissary', '使者', '使者是一群来自世界各地，在《逃离塔科夫》社区中积极活跃，并且为Battlestate Games提供支持的志愿者。使者们是内容生产者，他们致力于让社区中的每一个声音都被听见，同时也确保世界各地的玩家都能方便准确地获取官方消息。'],
};
// 迷宫: 离线端没有这张图的横幅 (resources.assets 只有 10 张地点横幅), 用本图实拍; 介绍 = 离线端英文 (6733700029c367a3d40b02af Description), 旧中文表里没有, 自译
LORE.labyrinth = ['loc/banner_labyrinth', '迷宫', 'TerraGroup 承包商 Knossos LLC 名下的一处设施。公开资料显示，这家公司修建游乐园和主题公园。但这里更像一座层层加固的地堡，而不是什么新的主题乐园。'];
LORE.factory4_night = LORE.factory4_day; LORE.ground_zero_high = LORE.ground_zero;
const PLACE = { interchange: '立交桥', customs: '海关', factory4_day: '工厂', factory4_night: '工厂', woods: '森林', labs: '实验室', shoreline: '海岸线', reserve: '储备站', ground_zero: '中心区', ground_zero_high: '中心区', streets: '塔科夫街区', lighthouse: '灯塔', icebreaker: '破冰船', labyrinth: '迷宫' };
export const placeName = map => PLACE[map] || map, placeShot = map => LORE[map]?.[0] || null;   // 不在选图里的图 (迷宫) 结算页也要有名字和图
// 阶段文案 (ch.json): LoadingBundles / Loading loot... LoadingBundles / Loading objects... / Preparing the game...
const STAGE = { bundles: '正在加载数据文件......', loot: '正在加载物资......', objects: '正在加载物品......', prepare: '正在准备游戏...' };

let timer = 0, slideT = 0, t0 = 0, last = { label: STAGE.bundles, f: 0 }, bytes = null, queued = 0;
const mmss = s => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');
function paintStatus() { $('#deploy-status').textContent = `${last.label} (${Math.round(last.f * 100)}%) (${mmss((performance.now() - t0) / 1000)})` + (bytes?.net > 1e5 ? ` ${mb(bytes.got)} / ${mb(Math.max(bytes.got, bytes.want + queued))}` : ''); }   // 有东西在现下载才写字节数
// 还排着队没开始要的网格和贴图一共多少字节 (清单里有大小)
function queuedBytes(world) {
  let n = 0; const s = world.stream, shared = world.base.replace(/[^/]+\/?$/, '_shared/tex/'); for (const e of world.queue) n += sizeOf(assetPath(world.meshURL(e.id)));
  for (const en of s.queue) {
    const a = s.lod ? s.lod(en) : world.pcAstc && en.tm?.astc, tex = `${world.base}/tex/${en.name}`, big = a && en.goal > Math.max(a.w, a.h) >> (a.mips - a.s);
    n += a && world.pcAstc ? sizeOf(assetPath(shared + a.f + '.s.astc')) + (big ? sizeOf(assetPath(shared + a.f + '.astc')) : 0)
      : a ? sizeOf(assetPath(tex + '.s.dxt')) + (big ? sizeOf(assetPath(tex + '.b.dxt')) : 0)   // 电脑拆过的 DXT
      : sizeOf(assetPath(`${tex}.${en.tm?.dxt && world.s3tc ? 'dxt' : en.tm?.fallback}`));
  }
  return n;
}
export function deployProgress(label, f) { last = { label, f: Math.max(last.f, Math.max(0, Math.min(1, f))) }; paintStatus(); }

import { legacyXP, levelInfo } from './progression.js';
export function levelOf(stats={},xp=legacyXP(stats)) { return levelInfo(xp).level; }

export function deployScreen({ mapName, scav, stats, xp }) {
  const box = $('#deploy'); t0 = performance.now(); last = { label: STAGE.bundles, f: 0 }; bytes = cache.on ? meter() : null; queued = 0;
  const lv = levelOf(stats,xp); $('#dp-level').textContent = String(lv).padStart(2, '0');
  $('#dp-rank').src = EFT + 'rank' + Math.min(80, Math.max(5, Math.ceil(lv / 5) * 5)) + '.png';
  $('#dp-nick').textContent = settings.nickname; $('#dp-place').textContent = PLACE[mapName] || mapName;
  $('#deploy-char').classList.remove('ready'); $('#deploy-char').getContext('2d')?.clearRect(0, 0, 1e4, 1e4);
  const keys = [mapName, ...(scav ? ['scav', 'raider'] : ['usec', 'bear']), 'sherpa', 'tarkov'].filter(k => LORE[k]);
  const dots = $('#dp-dots'); dots.replaceChildren(...keys.map((k, i) => { const d = document.createElement('i'); d.onclick = () => show(i); return d; }));
  let cur = (Math.random() * keys.length) | 0;
  function show(i) {
    cur = (i + keys.length) % keys.length; const [img, name, text] = LORE[keys[cur]];
    const shot = $('#dp-shot'); shot.classList.remove('in'); void shot.offsetWidth; shot.style.backgroundImage = `url('${EFT}${img}.jpg')`; shot.classList.add('in');
    $('#dp-card-name').textContent = name; $('#dp-card-text').textContent = text;
    [...dots.children].forEach((d, j) => d.classList.toggle('on', j === cur));
    clearTimeout(slideT); slideT = setTimeout(() => show(cur + 1), 6000);
  }
  show(cur); paintStatus(); clearInterval(timer); timer = setInterval(paintStatus, 250);
  box.classList.add('show');
}
export function hideDeploy() { clearInterval(timer); clearTimeout(slideT); $('#deploy').classList.remove('show'); }

// 进图前配好装备的玩家: PMC 用 USEC 身体 (和第一人称手臂一致), Scav 用本局随机的 Scav 身体;
// 原版人物装备网格只按槽位分 (Equip_helmet_00…), 没有和物品一一对应, 按物品 ID 稳定地选同槽位的一件。手里拿主武器 (没有就背上的, 再没有就枪套里的), 原版低姿持枪。
// 离线端 (pc.json, pcchars.js) 优先: PMC = SPT 阵营默认外观, Scav = 本局 Scav 外观 (scavLook = raid.playerLook),
// 装备栏物品 → 该物品自己的离线端穿戴网格 (一一对应); 下面的 Lite 按槽位挑网格只在没有 pc.json 时用。
export function playerParts(chars, loadout, scav, fpBody, side, scavLook) {
  const pc = chars.playerParts?.(loadout, side, scav ? (scavLook || chars.look?.('scav', Math.random, { equip: false })?.parts) : null);
  if (pc) return pc;
  const M = chars.meta.meshes, parts = [scav ? (fpBody || chars.randomScav()[0]) : side === 'BEAR' && M.BEARField ? 'BEARField' : 'USECCommando'];   // side: 新档选的阵营 (launcher.js)
  for (const slot of ['armor', 'rig', 'backpack', 'helmet', 'headset', 'face']) {   // 眼镜没有人物网格
    const it = loadout.slots[slot]; if (!it) continue;
    const pool = Object.keys(M).filter(k => M[k].kind === 'equip' && M[k].slot === slot && !M[k].pc).sort(); let h = 7;
    for (const c of String(it.id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    if (pool.length) parts.push(pool[h % pool.length]);
  }
  return parts;
}
async function renderPlayer({ renderer, chars, items, raid, scav, side }) {
  const canvas = $('#deploy-char'); if (!chars || !canvas) return;
  const ch = chars.create(playerParts(chars, raid.loadout, scav, raid.fp?.parts?.[0], side, raid.playerLook)); await ch.ready;
  const w = raid.weapon?.item || raid.loadout.guns[0];   // 已有手持选择时，展示实际那一把
  if (w && items) {
    const gun = items.createHeld(w, ch, 0);
    await gun.userData.ready;
  }
  const P = raid.deployPose || (raid.deployPose = { yaw: 0.55, camY: 1.38, dist: 2.75, fov: 25, lookY: 1.3, at: 0.42 });   // 调参: sdc.raid.deployPose
  const scene = new THREE.Scene(); scene.add(ch.root); ch.root.rotation.y = P.yaw;
  scene.add(new THREE.HemisphereLight(0xaab6a4, 0x14160f, 1.0));
  const key = new THREE.DirectionalLight(0xfff0dc, 2.4); key.position.set(-1.6, 2.6, -2.4); scene.add(key);
  const rim = new THREE.DirectionalLight(0x9db6a8, 1.4); rim.position.set(2.2, 1.8, 1.6); scene.add(rim);
  // gui: PC 原版菜单人物姿势 (Player_anim_controller GUI 层 inv_idle / inv_idle_hands_down, botmotion.js)
  for (let i = 0; i < 40; i++) ch.update(1 / 30, { vx: 0, vz: 0, yaw: P.yaw, crouch: false, pitch: 0, aiming: false, dist: 0, gui: w ? 'armed' : 'unarmed' });
  // 取景照这把枪的实际长度来: 人靠左, 枪口留在画布里 (画布右边就是地点图), 长枪整体缩小一点
  const draw = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.max(64, Math.round(canvas.clientWidth * dpr)), H = Math.max(64, Math.round(canvas.clientHeight * dpr));
    const cam = new THREE.PerspectiveCamera(P.fov, W / H, 0.1, 30); cam.position.set(0, P.camY, -P.dist); cam.lookAt(0, P.lookY, 0); cam.updateMatrixWorld();
    applyFrame(cam, frame(measure(renderer, scene, cam), W / H, { at: P.at, floor: [.68, .28] }), W / H);
    const fig = snapshot(renderer, scene, cam, W, H, 'deploy'); canvas.width = W; canvas.height = H; canvas.getContext('2d').drawImage(fig, 0, 0); canvas.classList.add('ready');
  };
  // 贴图没到齐先不画 (最多等 5 s, 缺的用灰的顶上), 到齐了再画定稿; 界面关了就算了, 别在战局里画
  const gone = () => !$('#deploy').classList.contains('show');
  if (!await waitTextures(ch.root, 5000)) { if (gone()) { ch.root.removeFromParent(); return; } draw(); if (!await waitTextures(ch.root, 60000, gone)) { ch.root.removeFromParent(); return; } }   // 已经进局了就不画: 这一张的着色器 (离屏、没雾) 会在战局的帧里现场编
  draw(); ch.root.removeFromParent();
}

// 人机和人机手里的枪: 开局时还没刷出来、或刷了还藏着 (primer 传完贴图前不画, compile 只编看得见的) 的材质变体, 进局前用代用品先编好。
//   人物件一律是 Lambert (characters.js material), 枪是 itemmodels.js 那几种; 着色器只看蒙皮 / 有没有贴图 / 镂空 / 透明, 每种编一个就够。
//   还有人物投影用的蒙皮深度材质 (shadows.js mats.skin)。线上 iPhone 刷人机那一下现场编了 680 + 881 毫秒 (analysis/perf/LIVE_TKF_REPORT.md 第 5 节)
//   代用品不 dispose: 材质一释放, 共用的程序引用数到 0 就被删掉, 等于白编
const warmed = new WeakMap();
function botWarmScene(r, raid, chars) {
  const w = warmed.get(r) || botProxies(r, chars), S = raid.lighting?.shadows?.mats;
  // 投影: 蒙皮件和枪的深度材质。每局的灯光是新建的 (材质也是新的), 这一组每局重搭; shadows.js 画影子时不带场景 (没有雾), 所以另放一个场景
  w.depth = new THREE.Scene();
  if (S?.skin) { const sm = new THREE.SkinnedMesh(w.skinGeo, S.skin); sm.bind(w.skel, new THREE.Matrix4()); sm.frustumCulled = false; w.depth.add(sm); }
  if (S?.mesh) { const m = new THREE.Mesh(w.geo, S.mesh); m.frustumCulled = false; w.depth.add(m); }
  const vol = raid.volume?.(); if (vol) w.scene.traverse(o => { if (o.isMesh) for (const x of [].concat(o.material)) vol.apply(x); });   // 人和枪进局后都接灯光体积 (raid.js), 那是另一种着色器变体, 要编的是它
  return w;
}
// 换图时 (main.js dropMap): 这一组接的是上一张图的灯光体积, 编出来的程序新图用不上了
export function dropProxies(r) { warmed.get(r)?.scene.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) m.dispose(); }); }
// 一局结束 (main.js releaseRaid): 代用品上还挂着这一局的回调 (primer.js stage), 摘掉
const idle = () => {}; export function restProxies(r) { warmed.get(r)?.scene.traverse(o => { if (o.isMesh) o.onBeforeRender = idle; }); }
function botProxies(r, chars) {
  const tri = (skin) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array([0, 0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0]), 4, true)); g.setAttribute('uv', new THREE.Float16BufferAttribute(new Uint16Array(6), 2));   // 顶点格式和真网格一样 (characters.js parseSKB / meshworld.js parseSMB): 苹果的管线按「程序 + 顶点格式」建
    if (skin) { g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint8Array(12), 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]), 4, true)); } return g; };
  const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true;
  const scene = new THREE.Scene(), skinGeo = tri(true), geo = tri(false), bone = new THREE.Bone(), skel = new THREE.Skeleton([bone]); scene.add(bone);
  const lambert = (map, cut) => { const m = new THREE.MeshLambertMaterial({ map: map ? tex : null, color: map ? 0xffffff : 0x6b6b60 }); if (cut) { m.alphaTest = cut; m.side = THREE.DoubleSide; } return m; };
  const skinned = (mat) => { const sm = new THREE.SkinnedMesh(skinGeo, mat); sm.bind(skel, new THREE.Matrix4()); sm.frustumCulled = false; scene.add(sm); };
  const plain = (mat) => { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; scene.add(m); };
  // 人物件: 只编这张图的人物表里真有的组合 (没有表就四种都编)
  const M = chars?.meta?.materials, kinds = new Set(M ? Object.values(M).map(m => (m.base ? 1 : 0) + (m.alphaTest ? 2 : 0)) : [0, 1, 2, 3]); kinds.add(0);   // 0: 没写材质的件 (pc_Default-Material)
  for (const k of kinds) skinned(woundLayer(lambert(k & 1, k & 2 ? .5 : 0)));   // 带弹孔层, 和 characters.js material 一样
  // 人机的枪 (itemmodels.js): 普通有 / 无贴图、镂空、玻璃、准星
  plain(lambert(true, 0)); plain(lambert(false, 0)); plain(lambert(true, .4));
  const finish=weaponFinish('offline',{base:'weapon_receiver'});
  plain(applyWeaponFinish(lambert(true,0),finish));
  skinned(applyWeaponFinish(lambert(true,0),finish));
  plain(new THREE.MeshLambertMaterial({ color: 0x9ab0c0, transparent: true, opacity: 0.22, depthWrite: false }));
  plain(new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
  for (const m of [lambert(true, 0), lambert(false, 0), lambert(true, .4)]) skinned(m);   // 人机换弹时枪换成按部件动的 (tpweapon.js TPGunParts)
  { const tinted = (g, uv) => { if (!uv) g.deleteAttribute('uv'); g.setAttribute('color', new THREE.BufferAttribute(new Uint16Array(12).fill(65535), 4, true)); return g; }, mat = new THREE.MeshLambertMaterial({ vertexColors: true });   // 人机枪的小零件和远处那级: 颜色在顶点上 (botguns.js)
    for (const uv of [0, 1]) { const m = new THREE.Mesh(tinted(tri(false), uv), mat); m.frustumCulled = false; scene.add(m); }
    const sm = new THREE.SkinnedMesh(tinted(tri(true), 1), mat); sm.bind(skel, new THREE.Matrix4()); sm.frustumCulled = false; scene.add(sm);
    skinned(new THREE.MeshLambertMaterial({ color: 0x9ab0c0, transparent: true, opacity: 0.22, depthWrite: false })); }   // 换弹时瞄具的玻璃也跟着枪按部件动
  const out = { scene, skinGeo, geo, skel, rt: new THREE.WebGLRenderTarget(4, 4) }; warmed.set(r, out); return out;
}

// 进局预热; 网格 30 s / 人物 8 s 超时就直接开局 (和以前一样边玩边载)
export async function deploy(state, raid, scav) {
  const start = performance.now(), wait = ms => new Promise(r => setTimeout(r, ms));
  raid.pause(true);
  state.deployFigure = () => renderPlayer({ renderer: state.renderer, chars: state.chars, items: state.items, raid, scav, side: state.profile?.side });   // 调试: 改 sdc.raid.deployPose 后重画。一局结束就清掉 (main.js releaseRaid), 不然整局的人都被它留着
  const figure = state.deployFigure().catch(e => console.warn('deploy figure', e));
  try {
    const p = raid.player, eye = p.camPos(), world = state.map.world, r = state.renderer;
    raid.camera.position.set(eye.x, eye.y, eye.z); raid.camera.rotation.set(p.pitch, p.yaw, 0); raid.camera.updateMatrixWorld();
    if (state.map.doors) { state.map.doors.visT = 0; state.map.doors.update(0, raid.camera.position); }
    // 有清单就按真实字节算 (到了多少 / 要了的 + 排队的), 没有才按个数
    if (world) await world.preload(eye, (m, mn, t, tn) => { if (bytes) queued = queuedBytes(world); deployProgress(m < mn ? STAGE.bundles : STAGE.loot, bytes?.want ? 0.85 * bytes.got / (bytes.want + queued) : 0.6 * (mn ? m / mn : 1) + 0.25 * (tn ? t / tn : 1)); }); queued = 0;
    deployProgress(STAGE.objects, 0.85);
    const parts = [raid.audioReady, ...raid.bots.map(b => b.char?.ready), raid.fp?.ready, raid.bodyView?.ready, raid.effects?.ready].filter(Boolean);
    await Promise.race([Promise.allSettled(parts), wait(8000)]);
    deployProgress(STAGE.prepare, 0.9);
    raid.lighting?.update(raid.camera.position, raid.t, settings.shadows ? 3 : 0);   // 先按画质把投影灯开关定好: 着色器的键里有投影灯的盏数, 不然关阴影的档预编译的全对不上, 开局再编一遍
    await raid.primer?.warm();   // 在场的人机、前几个要刷的: 贴图 / 网格 / 材质先备完 (primer.js)
    try {
      const compile = (s, c) => r.compileAsync ? r.compileAsync(s, c) : r.compile(s, c);
      await compile(raid.scene, raid.camera); if (raid.vmScene) await compile(raid.vmScene, raid.vmCamera); raid.hitfx?.warm(); raid.effects?.blood?.warm?.(r);   // 受伤画面的着色器也先编好, 第一次中弹不卡
    } catch (e) { console.warn('compile', e); }
    try {   // 后刷出来的人机和枪 (见 botWarmScene)。compileAsync 当场就把程序建好, 之后只等编完, 所以雾摘掉马上能放回去
      const w = botWarmScene(r, raid, state.chars || raid.chars), go = (s) => r.compileAsync ? r.compileAsync(s, raid.camera, raid.scene) : r.compile(s, raid.camera, raid.scene);
      // 影子画在阴影图上 (离屏目标: 线性色彩、不做色调映射, 这两项也在着色器的键里), 所以深度那一组也绑一个离屏目标再编
      const lit = go(w.scene), fog = raid.scene.fog, back = r.getRenderTarget(); raid.scene.fog = null; r.setRenderTarget(w.rt); let dark; try { dark = go(w.depth); } finally { raid.scene.fog = fog; r.setRenderTarget(back); } await Promise.all([lit, dark]); raid.primer?.stage(w.scene, w.depth);   // 跟着下面那一帧真画一遍 (primer.js)
    } catch (e) { console.warn('bot warm', e); }
    deployProgress(STAGE.prepare, 0.95);
    // 预编译本图全部网格材质的着色器 + 贴图一次传完 (meshworld.prewarm); 旧版只编译了出生点附近已载入的材质, 走动中遇到新材质会现场编译卡一下
    if (world?.prewarm) await world.prewarm(raid.scene, raid.camera);
    else if (world) for (const t of world.textures.values()) if (t && (t.mipmaps?.length || t.image?.width)) r.initTexture(t);
    try { await raid.exposure?.prepareQuery?.(); } catch (e) { console.warn('exposure warm', e); }
    await rehearse(raid);   // 真画一帧, 开火特效 / 手和枪 / 倍镜也捎带画过 (fxwarm.js), 头一次开枪不现场建
    await raid.exposure?.settleQuery?.();
    await Promise.race([figure, wait(4000)]); deployProgress(STAGE.prepare, 1);
    await wait(Math.max(0, 2000 - (performance.now() - start)));   // 至少停 2 s, 看得清界面
  } catch (e) { console.warn('deploy', e); }
  raid.deployMs = Math.round(performance.now() - start);
  hideDeploy();
  if (state.raid === raid && !raid.ended) raid.pause(false);
}
