// settings.js - 单机设置: 数据、旧存档迁移、画质预设、应用到渲染器 / 声音 / HUD。界面在 settingsView.js (照离线端 SettingsScreen)。
// 设置与存档分开存 (sdc_settings_v1); 编辑草稿只有在「保存」时才写入。
import { EQUIP_DEFAULTS, EQUIP_LABELS } from './equipKeys.js';
import { controls, layoutBattle, SCALE, OPACITY } from './layout.js';
import * as THREE from '../lib/three.module.js';
import { screen } from './upscale.js';
import { readSafe } from './saveStore.js';
import { isMobile, gpuName } from './platform.js';
import { RELIEF, Pacer } from './framebudget.js';
export { openSettings } from './settingsView.js';
export const STORAGE = 'sdc_settings_v1';
const $ = s => document.querySelector(s);
const clone = value => JSON.parse(JSON.stringify(value));
const nav = globalThis.navigator || {};
// 手机 / 平板 (iPad 的 Safari 报成 Mac, 靠触点数认)
export const MOBILE = isMobile();

// ---------- 图像选项 (名称和顺序照离线端「图像」页; 只列真有作用的) ----------
// 分辨率 = 屏幕原生像素的百分比 (长边); 超过 100 的只给电脑 (离线端叫「超级采样」)
export const RESOLUTIONS = MOBILE ? [100, 85, 75, 67, 50] : [200, 150, 125, 100, 85, 75, 67, 50];
export const FPS_CAPS = [30, 60, 120, 0];
// 阴影质量: 阴影图边长 (0 = 关), 近处那层多大、采样几次、会动的隔几帧画一次见 shadowConfig; 阴影可见度: 远处那层的半边长 (米), 到这么远为止有实时阴影
export const SHADOW_SIZE = [0, 512, 1024, 2048], SHADOW_DIST = [20, 40, 70, 100, 150];
export const ANISO = [1, 2, 4, 8, 16];
// 纹理质量: 首级最大边长 / 按屏幕需要的像素数打几折。流式贴图 (texstream.js) 按它挑 mip。海关桌面实测 151 / 560 / 2258 MB
export const TEXTURE = [{ cap: 256, k: .5 }, { cap: 512, k: .75 }, { cap: 4096, k: 1 }];
// 场景视距倍率、LOD 距离倍率、草 [可见距离 m, 抽稀步长, 小物件可见距离倍率], 每帧三角形预算 (动态性能调节用)、同时载入的网格数
// NEAR = 按草那一项: [小于 0.6 米, 0.6–2 米, 更大的] 至少画多远 (米); BIAS = 手机上原版距离的倍率 (按可见度 / 细节那两项); PCGRASS = 离线端细节草 [距离倍率, 密度]
const NEAR = [[22, 40, 64], [36, 64, 64], [64, 64, 64], [64, 64, 64]], BIAS = [1, 1, 1.5, 2], PCGRASS = MOBILE ? [[0, 0], [.35, .5], [.7, .85], [1, 1]] : [[0, 0], [.5, .7], [1, 1], [1, 1]];
export const VIEW = [0.45, 0.6, 0.8, 1.05], LODS = [0.45, 0.6, 0.8, 1.1], GRASS = [[0, 1, 0.7], [22, 2, 0.85], [35, 1, 1], [50, 1, 1.25]];
// 地形允许的屏幕误差 (像素, pcterrain.js 按它给每块选细分)
const TERRAIN_ERROR = [9, 5, 3, 2];
const BUDGET = [700000, 1100000, 1600000, 2600000], LOADERS = [3, 4, 6, 8];
// 画质预设: 一键改下面这些子项; 改了任何一项就显示「自定义」(quality = 4)。
// 手机「均衡」的 3D 像素数 = 改版前的默认 (iPhone 1266×585), 只是多了放大到屏幕原生分辨率和 MSAA。抗锯齿一律用 MSAA: 实测超分前用 FXAA 比不开还糊 (analysis/settings_fsr/REPORT.md)
const P = (resolution, upscale, algo, sharp, aa, textures, shadows, shadowDist, lodDetail, viewDist, aniso, grass, fps, dynRes, pip, ao = false, lens = false) => ({ resolution, upscale, algo, sharp, aa, textures, shadows, shadowDist, lodDetail, viewDist, aniso, grass, dynRes, ao, lens, ...(MOBILE ? { fps, pip } : {}) });   // fps 只作首次初始化的建议值；之后切画质不再改变用户的帧限
export const PRESETS = MOBILE ? [
  P(67, 4, 1, 40, 0, 0, 0, 20, 0, 0, 1, 0, 30, true, false),    // 省电: 低端机稳 30 帧
  P(75, 4, 3, 40, 0, 1, 1, 40, 0, 1, 2, 1, 0, true, false),    // 流畅
  P(100, 4, 3, 40, 0, 2, 2, 70, 2, 1, 4, 2, 0, true, true),    // 均衡
  P(100, 2, 3, 40, 3, 2, 2, 70, 2, 2, 8, 3, 0, true, true, true, true),    // 画质: 可见距离 = 调整前 iPad 上实际的样子
] : [
  P(100, 4, 3, 40, 0, 1, 1, 40, 0, 1, 2, 1, 0, false),   // 低
  P(100, 2, 3, 40, 0, 2, 1, 70, 1, 1, 4, 2, 0, false),   // 中
  P(100, 0, 3, 0, 3, 2, 2, 70, 2, 1, 8, 2, 0, false, false, true, true),    // 高
  P(100, 0, 3, 0, 3, 2, 3, 100, 3, 2, 16, 3, 0, false, false, true, true),  // 极致
];
// 时间超分 (FSR 2 一代) 2026-12-21 删了: iPad Pro M5 上一开就十几帧, 还糊 (用户真机)。代码留在 analysis/temporal_removed/。存着 algo 2 / 33% 的一律换成 SGSR 1
// 以前几版的手机预设: 存着的设置和其中一档一模一样 (算法、帧数限制除外) 就换成现在的同名档 (settings.tune = 换过几次)
// 抗锯齿 (用户 2026-12-22 定): 预设里最高 MSAA 2×, 均衡和更低的不开, 4× 只能自己选。存的值: 0 关 1 FXAA 2 = 4× 3 = 2×
// 超分算法 (algo) 存的值: 0 FSR 1, 1 SGSR 1, 2 时间超分 (删了), 3 拆采样 (2026-12-22 起的默认; upscale.js 的 SPLIT / LATTICE)。它自带 2× 采样, 抗锯齿那一项选关闭 / FXAA 也一样, 选 4× 就用 4×。
//   流畅 / 均衡 / 电脑低: 以前是 59% + SGSR 1 不开抗锯齿, 现在是 50% + 拆采样, 显卡多花 -2% 到 +11%, 边缘和地面更清楚。
//   省电档留在 SGSR 1: 低端机的显卡带宽小, 一点都不多花。换到第 4 版时把存着的 0 / 1 一律换成 3 (用户嫌旧的糊), 之后自己选的不动
const TUNE = 4, OLD_PC = [[100, 3, 1, 40, 0, 1, 1, 40, 0, 1, 2, 1], [100, 2, 0, 40, 2, 2, 1, 70, 1, 1, 4, 2], [100, 0, 0, 0, 2, 2, 2, 70, 2, 1, 8, 2], [100, 0, 0, 0, 2, 2, 3, 100, 3, 2, 16, 3]], OLD_MOBILE = [[67, 4, 1, 40, 0, 0, 0, 20, 0, 0, 2, 1], [75, 3, 2, 40, 2, 1, 1, 40, 0, 1, 2, 1], [100, 4, 2, 40, 2, 2, 2, 70, 2, 1, 4, 2], [100, 2, 2, 40, 2, 2, 2, 70, 2, 1, 8, 2],
  [67, 4, 1, 40, 0, 0, 0, 20, 0, 0, 1, 0], [75, 3, 2, 40, 2, 1, 1, 40, 0, 1, 2, 1], [100, 4, 2, 40, 2, 2, 2, 70, 2, 1, 4, 2], [100, 2, 2, 40, 2, 2, 2, 70, 2, 2, 8, 3],
  [67, 4, 1, 40, 0, 0, 0, 20, 0, 0, 1, 0], [75, 3, 1, 40, 2, 1, 1, 40, 0, 1, 2, 1], [100, 3, 1, 40, 2, 2, 2, 70, 2, 1, 4, 2], [100, 2, 1, 40, 2, 2, 2, 70, 2, 2, 8, 3]];
const PKEYS = ['resolution', 'upscale', 'algo', 'sharp', 'aa', 'textures', 'shadows', 'shadowDist', 'lodDetail', 'viewDist', 'aniso', 'grass'];
const retune = p => { const same = q => PKEYS.every(k => (k === 'algo' || k === 'upscale') && p.tune !== TUNE || p[k] === q[k]); if (p.algo === 2) p.algo = 1; if (p.upscale === 5) p.upscale = 4;
  if (p.ao === undefined) p.ao = !!PRESETS.find(same)?.ao;   // 环境遮蔽是后加的: 存着的是哪一档就照那一档, 自己改过的不替他开
  if (p.lens === undefined) { const q = PRESETS.find(same); p.lens = q ? q.lens : p.textures === 2 && p.shadows >= 2; }   // 目镜透视也是后加的; 自己调过的, 纹理和阴影都在中高就开 (不多画场景)
  if (p.tune === TUNE) return; if (p.tune === 3) { const i = PRESETS.findIndex((q, i) => PKEYS.every(k => k === 'algo' || p[k] === (k === 'upscale' && (MOBILE ? i === 1 || i === 2 : i === 0) ? 3 : q[k]))); if (i >= 0) { p.upscale = PRESETS[i].upscale; p.algo = PRESETS[i].algo; } else p.algo = 3; return; } const i = (MOBILE ? OLD_MOBILE : OLD_PC).findIndex(q => PKEYS.every((k, j) => k === 'algo' && MOBILE && p.tune !== 2 || p[k] === q[j])); if (i >= 0) { const fps = p.fps; Object.assign(p, PRESETS[i % 4]); if (FPS_CAPS.includes(fps)) p.fps = fps; } else p.algo = 3; };
export const PRESET_NAMES = MOBILE ? ['省电', '流畅', '均衡', '画质', '自定义'] : ['低', '中', '高', '极致', '自定义'];
export const CUSTOM = 4;
// 分辨率、贴图等随画质切换，帧数限制单独记。手机弱机第一次启动仍按推荐档省电。
export function selectQuality(draft, quality) {
  const preset = PRESETS[quality];
  if (!preset) return;
  const { fps } = draft;
  Object.assign(draft, preset, { quality, fps });
  if (MOBILE) draft.autoQuality = true;
}
export const presetOf = s => { const i = PRESETS.findIndex(p => Object.keys(p).every(k => k === 'fps' || p[k] === s[k])); return i < 0 ? CUSTOM : i; };
// 安卓能拿到显卡型号: 老的 / 入门的 → 省电, 中端 → 流畅, 其余 null (按下面的规则)。iPhone / iPad 一律只说「Apple GPU」
export function androidTier(name) {
  if (name === undefined) { if (!MOBILE || /iPhone|iPad|iPod|Macintosh/i.test(nav.userAgent || '') || !(name = gpuName())) return null; }
  const ad = +(/Adreno[^0-9]*(\d{3})/i.exec(name)?.[1] || 0), g = +(/Mali-G(\d{2,3})/i.exec(name)?.[1] || 0);
  if (ad) return ad < 620 || ad >= 700 && ad < 720 ? 0 : ad < 650 ? 1 : null; if (g) return [31, 51, 52, 57].includes(g) ? 0 : [68, 71, 72, 76, 77, 610, 615].includes(g) ? 1 : null;
  if (/Mali-[T4]|PowerVR/i.test(name)) return 0; return (nav.deviceMemory || 8) <= 3 || (nav.hardwareConcurrency || 8) <= 4 ? 0 : null;
}
// 初始档: 网页只能拿到「Apple GPU」, 认不出芯片, 按屏幕逻辑尺寸判断 —— 667 / 736 (SE)、812、896 高的多是 A13 及以前 → 流畅; 其余手机和平板 → 均衡; 电脑 → 高
export function autoPreset() {
  if (!MOBILE) return 2; if (/iPhone|iPod/.test(nav.userAgent || '')) return 1;   // iPhone 一律流畅: 2026-12-22 线上 iPhone (852 高) 均衡档十几帧, 卡在绘制数和面数, 不是像素
  const t = androidTier(); if (t !== null) return t; const w = globalThis.screen?.width || 0, h = globalThis.screen?.height || 0;
  return [667, 736, 812, 896].includes(Math.max(w, h)) && Math.min(w, h) < 500 ? 1 : 2;
}

// 操作方式: 0 触屏 / 1 键鼠, 只在设置里换 (input.js 的 wantsTouch)。默认按设备: 手机平板触屏; 有精确指针的电脑 (含触屏笔记本) 键鼠。判断要和 input.js 的 deviceTouch 一致
const fine = globalThis.matchMedia?.('(pointer: fine)').matches ?? true;
const deviceControl = MOBILE || !fine && ('ontouchstart' in globalThis || nav.maxTouchPoints > 0) ? 0 : 1;
export const defaults = {
  gfx: 3, tune: TUNE, hud: 3, nickname: '独行者', quality: autoPreset(), fps: 0, ...PRESETS[autoPreset()], perf: true, autoQuality: true, pip: MOBILE ? PRESETS[autoPreset()].pip : true, lightStyle: 0, lightPower: 100,
  postfx: true, brightness: 100, saturation: 0, vibrance: 0, clarity: 0,
  master: 60, guns: 100, steps: 100, interface: 85, alerts: 100, music: 50, raidEndMusic: true, menuBg: 0, control: deviceControl,
  turn: 100, mouse: 100, ads: 50, hold: false, invert: false, gyro: 0, gyroSensitivity: 100, gyroAds: 100, gyro2: 100, gyro4: 100, gyro8: 100, gyro9: 100, gyroV: 100, gyroInvert: false, gyroInvertX: false, aimLock: true, fireLock: false,
  leanMode: 2, sprint: 1, fixedStick: false, uiPinch: false, leftFire: true, opacity: 100, keyOpacity: 100, size: 100, labels: false, clean: false, cross: true, hudHealth: 0, hudMap: true, radarSize: 100, radarAlpha: 100, radarRange: 60, radarNorth: false, hudStance: 0, malfGlow: true, exitBeam: true, layout: {}, layoutScale: {}, layoutHide: {}, layoutOpacity: {}, bagLayout: 0, uiSize: 100, edgeX: 0, edgeY: 0,
  keys: { forward:'KeyW', left:'KeyA', back:'KeyS', right:'KeyD', sprint:'ShiftLeft', crouch:'KeyC', prone:'KeyZ', leanleft:'KeyQ', leanright:'KeyE', jump:'Space',
    reload:'KeyR', interact:'KeyF', inventory:'Tab', exits:'KeyO', map:'KeyM', med:'KeyV', health:'KeyH', w1:'Digit1', w2:'Digit2', w3:'Digit3', knife:'KeyU',
    checkmag:'KeyT', checkchamber:'KeyY', inspect:'KeyL', patrol:'Backslash', checkmode:'AltKeyB', firemode:'KeyB', zoomin:'Equal', zoomout:'Minus', sight:'KeyX', comms:'KeyK', voice:'KeyJ', grenade:'KeyG', freelook:'Mouse2', ...EQUIP_DEFAULTS }
};
// 检查弹匣 / 检查枪膛 / 检视武器 / 切换模式 / 增大·减小瞄具倍率: 原版键位表 (0x64fbeec) 里的项, 名称照原版 (默认键是自定的)
export const keyLabels = {forward:'前进',left:'左移',back:'后退',right:'右移',sprint:'冲刺',crouch:'下蹲',prone:'趴下 / 起身',leanleft:'左探头',leanright:'右探头',jump:'跳跃',reload:'换弹',
  interact:'互动 / 搜索',inventory:'背包',exits:'剩余时间（双击 = 撤离点）',map:'地图',med:'医疗',health:'身体状态',w1:'主武器（吊索）',w2:'主武器（背部）',w3:'枪套',knife:'拿刀（双击 = 刀击）',
  checkmag:'检查弹匣',checkchamber:'检查枪膛 / 修复故障',inspect:'检视武器',patrol:'低姿持枪 / 举枪',checkmode:'检查射击模式',firemode:'切换模式',zoomin:'增大瞄具倍率',zoomout:'减小瞄具倍率',sight:'切换瞄具',comms:'打开语音指令菜单',voice:'快速语音指令',grenade:'手雷',freelook:'自由查看（按住）',...EQUIP_LABELS};
export const limits = {lightPower:[0,150],radarSize:[70,150],radarAlpha:[30,100],radarRange:[30,120],brightness:[65,140],saturation:[-100,100],vibrance:[-100,100],clarity:[-100,100],sharp:[0,100],master:[0,100],guns:[0,100],steps:[0,100],interface:[0,100],alerts:[0,100],music:[0,100],
  turn:[10,250],ads:[5,200],mouse:[10,250],gyroSensitivity:[10,400],gyroAds:[10,400],gyro2:[10,400],gyro4:[10,400],gyro8:[10,400],gyro9:[10,400],gyroV:[20,200],opacity:[20,100],keyOpacity:OPACITY,size:[70,135],uiSize:[80,140],edgeX:[-60,120],edgeY:[-40,80]};
export const allowed = {quality:[0,1,2,3,4], resolution:RESOLUTIONS, upscale:[0,1,2,3,4], algo:[3,1,0], aa:[0,1,3,2], fps:FPS_CAPS, textures:[0,1,2], shadows:[0,1,2,3], shadowDist:SHADOW_DIST, aniso:ANISO,
  viewDist:[0,1,2,3], lodDetail:[0,1,2,3], grass:[0,1,2,3], lightStyle:[0,1], control:[0,1], gyro:[0,1,2], leanMode:[0,1,2], sprint:[0,1,2], bagLayout:[0,1,2], menuBg:[0,1,2], hudHealth:[0,1,2], hudStance:[0,1,2]};
export const validName = s => typeof s === 'string' && /^[a-zA-Z0-9_㐀-鿿 -]{1,8}$/u.test(s) && s.trim().length > 0;
const clamp = (v,lo,hi) => Math.min(hi,Math.max(lo,v));
const near = (list, v) => list.reduce((a, b) => Math.abs(b - v) < Math.abs(a - v) ? b : a);

// 旧版画质设置 (没有 gfx 字段) → 新选项。旧「渲染分辨率」是 min(1.5, 屏幕像素比) 的百分比, 顺带决定阴影和各向异性; 旧「抗锯齿」= 画布放大 1.25 倍
const OLD_PRESETS = [{ resolution: 55, viewDist: 0, lodDetail: 0, grass: 1 }, { resolution: 75, viewDist: 1, lodDetail: 0, grass: 2 }, { resolution: 100, viewDist: 1, lodDetail: 2, grass: 2 }, { resolution: 120, viewDist: 2, lodDetail: 3, grass: 3 }];
const OLD_SHADOW = { 55: [0, 20, 2], 65: [0, 20, 2], 75: [1, 40, 4], 90: [1, 40, 4], 110: [1, 40, 4], 100: [2, 70, 4], 120: [2, 70, 4], 140: [2, 70, 4], 160: [2, 70, 4], 180: [2, 70, 4], 0: [2, 70, 4] };
export function migrateVideo(p, dpr = globalThis.devicePixelRatio || 1) {
  const q = [0, 1, 2, 3].includes(p.quality) ? p.quality : 2, base = OLD_PRESETS[q], old = { ...base }; for (const k in base) if (Number.isFinite(p[k])) old[k] = p[k];
  const fps = p.fps === 45 ? 60 : p.fps === 90 ? 120 : FPS_CAPS.includes(p.fps) ? p.fps : null;
  if (Object.keys(base).every(k => old[k] === base[k]) && p.aa !== true) { const out = { ...PRESETS[q], quality: q }; if (fps !== null && !(MOBILE && fps === [30, 60, 0, 0][q])) out.fps = fps; out.quality = presetOf(out); return out; }
  // 改过子项的: 照搬子项, 3D 像素数保持原来那么多, 能用超分就用超分补到原生
  const ratio = (old.resolution === 0 ? dpr : Math.min(1.5, dpr) * old.resolution / 100) * (p.aa === true ? 1.25 : 1) / dpr, [shadows, shadowDist, aniso] = OLD_SHADOW[old.resolution] || OLD_SHADOW[100];
  const out = { ...PRESETS[q], viewDist: clamp(old.viewDist, 0, 3), lodDetail: clamp(old.lodDetail, 0, 3), grass: clamp(old.grass, 0, 3), shadows: q ? shadows : 0, shadowDist, aniso, sharp: 0, dynRes: MOBILE };
  if (ratio > .9) Object.assign(out, { resolution: near(RESOLUTIONS, ratio * 100), upscale: 0 });
  else { out.resolution = ratio < .45 ? 75 : 100; const k = ratio * 100 / out.resolution; out.upscale = 1 + [.77, .65, .57, .5].reduce((a, v, i, l) => Math.abs(v - k) < Math.abs(l[a] - k) ? i : a, 0); out.sharp = 40; }
  if (fps !== null) out.fps = fps; out.quality = presetOf(out); return out;
}
// 存着的设置 (主份坏了用备份, saveStore.js); 没有或读不了 = null, 用默认值
const stored = () => { try { return readSafe(STORAGE, t => { const p = JSON.parse(t); if (!p || typeof p !== 'object') throw Error('设置损坏'); return t; }).value; } catch { return null; } };
export function read(text = stored()) {
  const s = clone(defaults);
  try {
    const p = JSON.parse(text); if (!p || typeof p !== 'object') return s;
    if (p.gfx >= 2) retune(p);
    if (p.gfx === 2) { /* 上面换过了 */ } else if (p.gfx !== 3) Object.assign(p, migrateVideo(p));
    if(p.keys&&!p.keys.leanleft&&p.keys.med==='KeyQ')p.keys.med='KeyV';
    if (validName(p.nickname)) s.nickname = p.nickname.trim();
    for (const k in s) if (typeof s[k] === 'boolean' && typeof p[k] === 'boolean') s[k] = p[k];
    if (p.hud !== 3) s.hudMap = true;   // 雷达 2026-12-21 重做后默认开: 旧存档里被自动关掉的打开一次, 之后自己关的才算数
    for (const [k,values] of Object.entries(allowed)) if (values.includes(p[k])) s[k] = p[k];
    if (Number.isFinite(p.gyroAds) && p.gyro2 === undefined) p.gyro2 = p.gyro4 = p.gyro8 = p.gyro9 = p.gyroAds;   // 以前开镜只有一条: 各倍率先沿用那个数
    for (const [k,[lo,hi]] of Object.entries(limits)) if (Number.isFinite(p[k])) s[k] = clamp(p[k],lo,hi);
    s.quality = presetOf(s);
    // 新增的动作 (如跳跃) 在旧存档里没有键位：用默认键补上，不让整套自定义键位作废；补完仍冲突才整体回退
    const actions = Object.keys(keyLabels), valid = c => /^[A-Za-z0-9]{1,24}$/.test(c || '') && c !== 'Escape';
    const saved = actions.filter(k=>valid(p.keys?.[k]));
    if (saved.length) {
      // 默认键已被旧存档占用时，换一个没人用的键 (之后可在设置里改)
      const used = new Set(saved.map(k=>p.keys[k])), own = new Set(actions.filter(k=>!valid(p.keys[k])).map(k=>s.keys[k])), spare = ['KeyV','KeyX','KeyB','KeyG','KeyH','KeyJ','KeyK','KeyL','KeyN','KeyU','KeyI','KeyO','KeyP','KeyY','KeyZ','KeyF','KeyR','KeyT','KeyC','KeyE','KeyQ','KeyM','BracketLeft','BracketRight','Semicolon','Quote','Comma','Period','Slash','Backslash','Digit4','Digit5','Digit6','Digit7','Digit8','Digit9','Digit0'].filter(c=>!own.has(c));   // 别的新动作的默认键先留着 (手雷的 G)
      const merged = Object.fromEntries(actions.map(k=>{
        if (valid(p.keys[k])) return [k, p.keys[k]];
        const code = used.has(s.keys[k]) ? spare.find(c=>!used.has(c)) : s.keys[k]; used.add(code); return [k, code];
      }));
      if (new Set(Object.values(merged)).size === actions.length) s.keys = merged;
    }
    for (const id in controls) {
      const xy = p.layout?.[id];
      if (Array.isArray(xy) && xy.length===2 && xy.every(Number.isFinite)) s.layout[id] = xy.map(n=>clamp(n,0,1));
      const k = p.layoutScale?.[id]; if (Number.isFinite(k) && k !== 100) s.layoutScale[id] = clamp(Math.round(k),...SCALE);
      if (p.layoutHide?.[id] === true) s.layoutHide[id] = true;
      const alpha = p.layoutOpacity?.[id]; if (Number.isFinite(alpha)) s.layoutOpacity[id] = clamp(Math.round(alpha),...OPACITY);
    }
  } catch { /* 保留其他存档，损坏的设置单独回退 */ }
  return s;
}
export const settings = read();
// 同一图像配置可以跨局保留自动帧限。用户主动改画质或帧限后，旧的锁档、失败次数和缩短的视距不再适用。
export const autoPacer = new Pacer();
const PACING_KEYS = [...PKEYS, 'fps', 'ao', 'dynRes', 'autoQuality', 'pip', 'postfx'];
const pacingSetup = PACING_KEYS.map(k => settings[k]);
function retime(raid, world) {
  if (!PACING_KEYS.some((k, i) => settings[k] !== pacingSetup[i])) return;
  for (let i = 0; i < PACING_KEYS.length; i++) pacingSetup[i] = settings[PACING_KEYS[i]];
  autoPacer.reset(); screen.dyn.reset(); screen.pace = 0;
  if (raid.relief) { raid.relief.reset(); raid.nextFrame = raid.readyAt = 0; }
  if (world) world.relief = 0;
}

// 手机冲 120 帧 (限 120 或自动): 放大那一趟按输出尺寸算, 一帧只有 8 毫秒, 输出少三成多才放得下
export const highRate = (s = settings) => MOBILE && (s.fps === 120 || s.fps === 0 && !s.upscale);   // 自动 + 开着超分: 3D 本来就画得小, 输出照给足, 不变软
// 画布 (输出) 的像素尺寸: 屏幕原生 × 分辨率档。上限: 长边 5120、手机 600 万 / 电脑 950 万像素
export function outputSize(res = settings.resolution, w = innerWidth, h = innerHeight, dpr = window.devicePixelRatio || 1) {
  const r = Math.min(dpr * res / 100, 5120 / Math.max(w, h), Math.sqrt((MOBILE ? highRate() ? 3.8e6 : 6e6 : 9.5e6) / (w * h)));
  return { ratio: r, w: Math.floor(w * r), h: Math.floor(h * r) };
}
// 实时阴影 (shadows.js SunShadows.configure): size 每层边长, near 近处那层半边长 (米), far 远处那层, taps 采样档, every 会动的隔几帧画一次, quota 静态层每帧最多画几个, bots 近处最多几个人进阴影图, small 多大的物件才进近处那层 (米)
const SHADOW_TIER = [{ near: 12, taps: 1, every: 2, quota: 8, bots: 2, small: 1 }, { near: 12, taps: 1, every: 2, quota: 8, bots: 3, small: 1 }, { near: 14, taps: 4, every: 1, quota: 10, bots: 4, small: .6 }, { near: 16, taps: 9, every: 1, quota: 14, bots: 6, small: .35 }];
export const shadowConfig = (s = settings) => ({ enabled: s.shadows > 0, size: SHADOW_SIZE[s.shadows] || 512, far: s.shadowDist, ...SHADOW_TIER[s.shadows] });
export const pipeConfig = (s = settings) => ({ mode: s.upscale, algo: s.algo === 3 ? 'split' : s.algo === 1 ? 'sgsr' : 'fsr', sharp: s.sharp / 100, aa: s.aa, post: s.postfx, ao: s.ao ? 1 : 0, brightness: s.brightness, saturation: s.saturation, vibrance: s.vibrance, clarity: s.clarity, dynamic: s.dynRes, fps: s.fps });
export function applyVideo(state) {
  const r = state.renderer; if (!r) return;
  const map = state.map || state.raid?.map, world = map?.world;
  if (MOBILE) retime(state.raid || state, world);
  r.shadowMap.enabled = true;   // 关阴影由 shadows.js 管, 不动这个: 它进着色器的键
  (state.lighting || state.raid?.lighting)?.setShadows?.(shadowConfig());
  world?.setAnisotropy?.(settings.aniso); world?.setTextureQuality?.(TEXTURE[settings.textures]);
  (state.applyLightStyle ? state : state.raid)?.applyLightStyle?.();
  const target = outputSize().ratio; if (Math.abs(r.getPixelRatio()-target)>0.001) r.setPixelRatio(target);
  r.domElement.style.filter = '';   // 亮度以前用 CSS 滤镜, 现在和别的后期一起在最后一趟里做
  screen.configure(pipeConfig());   // 超分 / 锐化 / 抗锯齿 / 后期 (upscale.js)
  // 画质子项：战局中改设置也立即生效 (state 可以是 main 的全局状态，也可以是 Raid 自己)
  const view = VIEW[settings.viewDist], [grass,grassStride,detail] = GRASS[settings.grass];
  if (world) {
    world.budget = BUDGET[settings.lodDetail]; world.maxConcurrent = LOADERS[settings.lodDetail];
    // 手机: 原版距离的倍率跟档走 (电脑一律照原版 2); 减负 (framebudget.js Relief) 只在自动性能调节开着时收
    const R = settings.autoQuality ? RELIEF[world.relief || 0] : RELIEF[0], near = (MOBILE ? NEAR[settings.grass] : NEAR[2]).map((v, i) => i < 2 ? Math.max(18, v * R.near) : v);
    world.configure({view:view*R.view, lod:LODS[settings.lodDetail], detail, grass, grassStride, near, biasView:MOBILE?BIAS[settings.viewDist]:2, biasLod:MOBILE?BIAS[settings.lodDetail]:2, fogFar:map?.lightingConfig ? 800 : 420, auto:settings.autoQuality});   // 原版高度雾到相机远平面也不会全遮住, 地形不再按雾终点裁
  }
  if (map?.pcTerrain && map.pcTerrain.pixelError !== TERRAIN_ERROR[settings.lodDetail]) { map.pcTerrain.pixelError = TERRAIN_ERROR[settings.lodDetail]; map.pcTerrain.dirty = true; }
  const T = map?.pcTerrain; if (T) { const [far, density] = PCGRASS[settings.grass], low = MOBILE && settings.lodDetail === 0 && settings.textures === 0; T.grass?.configure?.({ far, density }); T.configure?.({ layers: low ? 2 : 4, normals: !low, aniso: MOBILE ? Math.max(1, settings.aniso) : 8 }); map.impostors?.configure?.({ far: MOBILE ? [.5, .75, 1, 1][settings.viewDist] : 1, cheap: low }); }
  if (map?.doors) map.doors.view = Math.max(MOBILE && settings.viewDist === 0 ? .6 : 1,view);   // 门没有淡入，只放大不缩小 (默认 70 m)
}
// UI 边距 (用户要的: 直角屏 / 圆角屏自己调界面离屏幕边多远): 在系统安全边距上加减像素, 全部界面共用 --safe-* (frontend.css)
export function applyEdges(s = settings, relayout = true) {
  const root = document.documentElement.style; root.setProperty('--edge-mx', (s.edgeX || 0) + 'px'); root.setProperty('--edge-my', (s.edgeY || 0) + 'px');
  if (relayout) dispatchEvent(new Event('resize'));   // 背包、地图这类按像素排版的界面要重新量一遍 (设置页自己也会重画, 所以拖滑条时不发)
}
export function applySettings(state) {
  applyEdges();
  applyVideo(state); state.audio?.configure(settings);
  const hud = $('#hud');
  hud.classList.toggle('no-perf',!settings.perf); hud.classList.toggle('no-labels',!settings.labels);
  hud.classList.toggle('minimal',settings.clean); hud.classList.toggle('no-cross',!settings.cross);
  hud.style.setProperty('--hud-opacity',settings.opacity/100);
  hud.classList.toggle('no-left',!settings.leftFire);hud.style.setProperty('--rd-map',settings.radarAlpha/100);
  if (state.input) { state.input.applyDevice?.(); state.input.reset(); }   // 操作方式改了: 马上换 HUD
  layoutBattle(settings);   // 姿势栏触屏和键鼠位置不同, 要在换完之后排
  if (state.raid) state.raid.visT=state.raid.hudT=0;   // 血量人形 / 小地图 / 姿态的开关马上生效 (hud.js visible())
  if (state.hud) { state.hud.resetPerf(); state.hud.updateBindings(); }
  for (const node of document.querySelectorAll('[data-player]')) node.textContent=settings.nickname;
}

export const formatKey = code => code.replace(/^Alt(?!Left$|Right$)/,'Alt + ').replace('AltLeft','左 Alt').replace('AltRight','右 Alt').replace('PageUp','Page Up').replace('PageDown','Page Down').replace(/(^| )(?:Key|Digit)/,'$1').replace('ShiftLeft','左 Shift').replace('ShiftRight','右 Shift').replace('Mouse2','鼠标中键').replace(/^Equal$/,'=').replace(/^Minus$/,'-');
