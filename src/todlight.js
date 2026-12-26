// todlight.js - 离线端 (EFT) 时间天气光照接进 Three: 太阳 / 环境光 / 雾 / 天空 / 色调映射 / 自动曝光 / 室内遮光体积
// 数值来自 tod.js (assets/maps_pc/_shared/tod/<map>.json)。map.js 载入 (loadTod), raid.js 用; 没有这份数据的图或 Lite 画面走原来的 lighting.json。
//
// 离线端是 Gamma 色彩空间的延迟渲染: 贴图原值 × (环境光 + 太阳 × N·L × 阴影) 直接相加, 再叠雾, 最后 PrismEffects 色调映射。
// 这里照搬: 灯光颜色按 gamma 值给, lights_fragment_end 之后把「贴图 (转回 gamma) × 光」算成 gamma 值写回 reflectedLight,
// tonemapping_fragment 里叠雾、曝光、Prism 曲线, 再转成线性交给 Three 编码。补丁装在 lightingpipe.js 的共用 ShaderChunk 里,
// 靠 toneMappingExposure 的绝对值 > 500 打开 (|值| − 1000 = 曝光, 正 = 柔和, 负 = 原版), 别的场景 (菜单、藏身处、图标) 不受影响。
import * as THREE from '../lib/three.module.js';
import { evaluate } from './tod.js';
import { SHIP_KEY, shipSkyFragment, driftMap } from './shipNight.js';
import { LampBricks, patchVolume } from './lampbricks.js';
import { skyUniforms, FAST, fastGray, AutoExposure, FILM_SOFT, filmConstants, filmGray, exposureUniform, styleUniforms, TOD_GLSL, SKY_TONE, PRISM, prismGray, EQ_FS, EQ_INV, EQ_OUT } from './lightingpipe.js';
import { pool } from './workpool.js';   // 灯光块在后台线程解包; 不行时原样交给 LampBricks, 它自己会解

// 昼夜 / 天气变化是后续, 先固定一个白天: 时刻 = 海关场景里存的 11:31; 天气 = 晴间多云 (云量 −.5 = 立交桥场景存的值; Fog .002 = 晴天的薄雾, 场景里存的 .0002–.0005 几乎没有雾)
export const DEFAULT_SKY = { hour: 11.52, cloudiness: -.5, fog: .002 };
// 破冰船是独立的夜间场景。转移前选的降雨和时间流速不带上船。
export function icebreakerSky(data) {
  const w = data?.weather?.debug;
  return { hour: data?.sky?.cycle?.hour ?? 23, cloudiness: w?.cloudiness ?? -.9,
    fog: w?.fog ?? .0011, rain: 0, snow: true, flow: 0 };
}
// 两种风格。原版 = 离线端数值不动 (场景灯见 lampbricks.js)。dark = 还没烘灯的图改用的值: 离线端室内靠场景灯补亮, 没有灯时照原值会一片黑。
// 原版的曝光上限离线端是 .9 (PRISM.upperLimit): 没窗没灯的房间 (遮光 82%) 显示出来只有几个灰阶, 手机屏上看不清路和人 → 放宽到 3 (本作适配)。室外的曝光在 .5–.6, 碰不到上限, 画面不变。
// 柔和 = 用户定的观感 (2026-12-21:「做柔和光影吧」「锐化太严重了」), 在离线端光照上重新调:
//   环境光 / 室内光抬高、阴影里留一部分日光、阴影边缘软、色调曲线换成平缓的一条 (FILM_SOFT)、太阳光的黄色中和一半多、整体更亮、草叶法线朝上一半、地面凹凸减弱
export const TOD_STYLES = {
  original: { shadowRadius: 1, shadowIntensity: 1, ambient: 1, indoor: 1, lamp: 1, dark: { indoor: .55 }, neutral: 0, skyNeutral: 0, foliageUp: 0, groundNormal: 1, middle: PRISM.middleGrey, limit: 3 },
  // 光影第三版: 天光有了遮挡 (tools/bake_sky.mjs), 影子不用再靠掺日光显得软 → 浓度 .78 → .92; 太阳的暖色多留一点, 和偏蓝的影子拉开; night = 夜里往月光蓝灰靠多少 (见 moonlit)
  soft: { shadowRadius: 3, shadowIntensity: .92, ambient: 1.12, sun: 1.38, cool: 1, haze: 1.7, fogSun: 1, indoor: .8, lamp: 1.2, lampDay: .6, dark: {}, neutral: .12, night: .8, skyNeutral: .15, foliageUp: .5, groundNormal: .55, middle: .46, limit: 5.5 },
};

// 设置里的「光影强度」 (k: 0 平光 … 1 默认 … 1.5): 只作用于柔和风格。0 = 太阳和天光的比例、冷暖都回到第二版那种平光
export function powered(st, k) { if (st !== TOD_STYLES.soft) return st; const m = (a, b) => a + (b - a) * k; return { ...st, ambient: Math.max(.95, m(1.35, st.ambient)), sun: m(1, st.sun), neutral: Math.max(0, m(.6, st.neutral)), haze: m(1, st.haze), cool: k, fogSun: k, indoor: m(.62, st.indoor), shadowIntensity: Math.min(1, m(.7, st.shadowIntensity)) }; }

async function gunzip(res) {
  const b = await res.arrayBuffer(), u = new Uint8Array(b, 0, 2); if (u[0] !== 0x1f || u[1] !== 0x8b) return b;   // 服务器 / 浏览器已经解过
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// 室内遮光体积 (StencilShadow 体素化, 格式见 tools/export_unity_weather.py): 环境光 ×(1 − 值)。接口同 BakedLighting (apply / dispose), 占一个采样器
export class IndoorVolume {
  constructor(buffer) {
    const v = new DataView(buffer), [nx, nz, ny] = [4, 8, 12].map(o => v.getUint32(o, true)), f = i => v.getFloat32(16 + 4 * i, true), n = nx * nz * ny;
    if (String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== 'IND1' || buffer.byteLength !== 40 + n) throw Error('Invalid indoor volume');
    this.dims = [nx, nz, ny]; this.origin = new THREE.Vector3(f(0), f(1), f(2)); this.cell = new THREE.Vector3(f(3), f(4), f(5)); this.data = new Uint8Array(buffer, 40, n);
    const t = this.texture = new THREE.Data3DTexture(this.data, nx, nz, ny);
    Object.assign(t, { format: THREE.RedFormat, type: THREE.UnsignedByteType, unpackAlignment: 1, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false }); t.needsUpdate = true;
    this.uniforms = { sdcIndoor: { value: t }, sdcInOrg: { value: this.origin }, sdcInInv: { value: new THREE.Vector3(1 / (nx * this.cell.x), 1 / (nz * this.cell.z), 1 / (ny * this.cell.y)) }, sdcAmbUp: { value: new THREE.Vector3(.3, .3, .3) }, sdcInScale: { value: 1 }, sdcFloor: { value: 0 } };
  }
  // 一点的遮光值 (0 室外 … .82 室内), CPU 版: 第一人称手臂 / 枪用镜头处的值
  at(x, y, z) {
    const [nx, nz, ny] = this.dims, u = (x - this.origin.x) / this.cell.x - .5, w = (z - this.origin.z) / this.cell.z - .5, v = (y - this.origin.y) / this.cell.y - .5, i = Math.floor(u), j = Math.floor(w), k = Math.floor(v);
    if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= nz - 1 || k >= ny - 1) return 0; let s = 0;
    for (let c = 0; c < 8; c++) { const a = c & 1, b = c >> 1 & 1, d = c >> 2; s += this.data[i + a + nx * (j + b + nz * (k + d))] * (a ? u - i : 1 - u + i) * (b ? w - j : 1 - w + j) * (d ? v - k : 1 - v + k); }
    return s / 255;
  }
  // 视角模型的环境光倍数 (gamma 值): 同着色器 —— 遮光处环境光改用朝上法线的值 (约是侧面的 1.85 倍) 再 ×(1 − 值)
  viewScale(x, y, z) { const k = 1 - this.at(x, y, z) * this.uniforms.sdcInScale.value; return k * (1 + .85 * (1 - k ** 1.54)); }
  setStyle(st) { this.uniforms.sdcInScale.value = this.scale = st.indoor; }
  viewPass(on) { this.uniforms.sdcInScale.value = on ? 0 : this.scale ?? 1; }
  // 沿法线外移 0.6 m 再采样: 外墙面取到室外的值, 内墙面取到室内的值
  apply(material) {
    return patchVolume(material, this.uniforms, `#define SDC_INDOOR
        uniform highp sampler3D sdcIndoor; uniform vec3 sdcInOrg; uniform vec3 sdcInInv; uniform vec3 sdcAmbUp; uniform float sdcInScale; uniform float sdcFloor;
        varying vec3 vSdcInPos; varying vec3 vSdcInNrm;
        float sdcShade(vec3 n) { vec3 p = (vSdcInPos + normalize(gl_FrontFacing ? vSdcInNrm : -vSdcInNrm) * 0.6 - sdcInOrg).xzy; return texture(sdcIndoor, p * sdcInInv).r * sdcInScale; }
        `, '|sdc-indoor');
  }
  dispose() { this.texture.dispose(); }
}

// Unity 的环境光 SH (线性) → THREE.LightProbe 的 9 个系数 (世界 x 取反)
export function probeSH(sh) {
  const { A, B, C } = sh.shader(), out = Array.from({ length: 9 }, () => new THREE.Vector3()), k1 = 2 * .511664, k2 = 2 * .429043;
  for (let c = 0; c < 3; c++) {
    const s6 = B[c][2] / .743125, set = [(A[c][3] + .247708 * s6) / .886227, A[c][1] / k1, A[c][2] / k1, -A[c][0] / k1, -B[c][0] / k2, B[c][1] / k2, s6, -B[c][3] / k2, C[c] / .429043];
    set.forEach((v, i) => out[i].setComponent(c, v));
  }
  return out;
}

let indexPromise = null;
const loadIndex = root => indexPromise ||= fetch(`${root}/index.json`).then(r => r.ok ? r.json() : null).catch(() => null);

// 载入一张图的时间天气数据; 没有 (Lite 画面 / 工厂、实验室这类没有天空的图) 返回 null。localStorage.sdc_light = 'lite' 退回 lighting.json
export async function loadTod(map) {
  const key = map.base.split('/').filter(Boolean).pop();
  // 破冰船只有 PC 包，没有对应的 Lite 天空和 lighting.json。
  if (key !== 'icebreaker' && globalThis.localStorage?.getItem('sdc_light') === 'lite') return null;
  const root = map.base.replace(/\/maps\/.*$/, '/maps_pc/_shared/tod'), file = (await loadIndex(root))?.maps?.[key];
  if (!file || (map.renderBase && map.renderBase === map.base)) return null;   // 没有清单或画的是 Lite 网格
  try {
    const data = await fetch(`${root}/${file}`).then(r => r.json()), bricks = (await loadIndex(root)).lamps?.[key]; let indoor = null;
    // 场景灯 + 室内遮光的分块体积 (lampbricks.js); 没烘过的图只有室内遮光
    if (bricks) indoor = await fetch(`${root}/${bricks}`).then(gunzip).then(b => pool.run('bricks', b, [], () => b)).then(b => new LampBricks(b, { cabin: key === 'icebreaker' })).catch(e => { console.warn('Lamp volume unavailable', e); return null; });
    if (!indoor && data.indoor) indoor = await fetch(`${root}/${data.indoor.file}`).then(gunzip).then(b => new IndoorVolume(b)).catch(e => { console.warn('Indoor volume unavailable', e); return null; });
    const tod = new Tod(data, indoor, root, key === 'icebreaker' ? icebreakerSky(data) : null), power = (await loadIndex(root)).power?.[key]; if (indoor?.lamps && power) tod.lampFiles = [bricks, power];   // [平时, 合上总闸以后]
    return tod;
  } catch (e) { console.warn('TOD lighting unavailable', e); return null; }
}

// 夜里的颜色 (只在柔和风格): 离线端 21:00–00:00 的光是地平线下残留的红光, 侧面和朝下的环境光是 0, 放大曝光后满屏紫红、墙面全黑。
// 照人眼暗处的样子: 颜色大半收掉、偏月光蓝, 亮度不变; 环境光垫一点底。n = 夜的程度 (太阳高度 .1 → −.1)
const MOON = [.80, 1.0, 1.42];
export const nightOf = e => { const t = Math.min(1, Math.max(0, (.1 - e.cel.sunDir[1]) / .2)); return t * t * (3 - 2 * t); };
export const moonlit = (c, k, p = 1) => { if (!k) return c; const l = .299 * c[0] + .587 * c[1] + .114 * c[2]; return c.map((x, i) => x + (l * MOON[i] ** p - x) * k); };
export class Tod {
  constructor(data, indoor = null, root = '', initial = null) {
    this.data = data; this.indoor = indoor; this.root = root; this.ship = !!initial?.snow;
    if (initial) this.update(initial.hour, { cloudiness:initial.cloudiness, fog:initial.fog });
    else this.update(+(globalThis.localStorage?.getItem('sdc_hour') || NaN) || DEFAULT_SKY.hour);
  }
  // 换时刻 (调试: sdc.map.tod.setHour(h); 天气: opt = { cloudiness, fog })。返回新的光照配置
  update(hour, opt = this.opt || {}) {
    this.hour = hour; this.opt = opt; const e = this.state = evaluate(this.data, { cloudiness: DEFAULT_SKY.cloudiness, fog: DEFAULT_SKY.fog, ...opt, hour });
    // 阴天 (云量 > 0.1: 积云、雷云、下雨): 云层图只有薄云, 铺不满天 → 天空整个盖一层灰云, 太阳变弱变灰, 影子跟着淡。默认的晴间多云 (−.5) 不受影响
    const over = this.overcast = Math.min(1, Math.max(0, ((opt.cloudiness ?? -1) - .1) / .6)); if (over) { const L = e.light, g = .299 * L.color[0] + .587 * L.color[1] + .114 * L.color[2]; e.light = { ...L, intensity: L.intensity * (1 - .85 * over), color: L.color.map(x => x + (g - x) * .8 * over) }; }
    const flip = v => [-v[0], v[1], v[2]]; this.sunDir = this.ship ? SHIP_KEY.slice() : flip(e.light.dir);
    if (this.ship) {
      e.light = {...e.light, color:[.53,.73,1], intensity:.048};
      e.fog = {...e.fog, density:.0062, color:[.071,.114,.161]};
    }
    // MapLighting / raid 用的配置 (形状同 lighting.json)
    this.config = { tod: this, source: this.data.source, sun: { direction: this.sunDir, lux: e.light.intensity, color: this.tint(e.light.color), shadowDistance: 170, shadow: e.light.shadow }, skyLight: { sh: probeSH(e.sh).map(v => v.toArray()), intensity: 1 }, pointScale: .003, pointMax: 4 };
    if (this.indoor) { const U = this.indoor.uniforms; U.sdcAmbUp.value.fromArray(e.sh.ambient([0, 1, 0])); U.sdcFloor.value = .05 * (1 - Math.abs(e.light.dir[1])); }   // sdcFloor: Hidden/WriteScreenAmbient 末尾的底光, 不受室内遮光影响 (0.05 + 0.05 × max(1.5 × TOD_Fogginess, 夜视)) × (1 − |太阳高度|) × 底色亮度²
    { const L = skyUniforms.sdcSkyL.value; L.set(...this.sunDir, L.w); } this.dusk();
    this.sky?.update(this); return this.config;
  }
  setHour(h, opt) { this.update(h, opt ?? this.opt); this.onChange?.(this.config); }
  // 风格里的「光色中和」: 原版太阳光偏黄 (0.70, 0.62, 0.41), 柔和风格拉向同亮度的灰
  tint(c) { const k = this.styleNow?.neutral ?? 0, l = .299 * c[0] + .587 * c[1] + .114 * c[2]; return moonlit(c.map(x => x + (l - x) * k), this.night); }
  get night() { return (this.styleNow?.night ?? 0) * nightOf(this.state); }
  // 跟着夜色走的几样: 环境光 SH (线性, 所以蓝的倍数取 2.4 次方) + 垫底、朝上环境光、地平线、雾
  dusk() {
    const e = this.state, n = this.night, up = moonlit(e.sh.ambient([0, 1, 0]), n), fog = this.ship ? e.fog.color : moonlit(e.fog.color, n), sh = probeSH(e.sh).map(v => moonlit(v.toArray(), n, 2.4)); if (this.styleNow?.cool) { const q = this.styleNow.cool; for (const v of sh) { v[0] *= 1 - .16 * q; v[2] *= 1 + .2 * q; } }   // 影子里偏冷, 和太阳的暖色拉开
    if (n) for (let i = 0; i < 3; i++) sh[0][i] += .0042 * n * MOON[i];
    this.config.skyLight.sh = sh; this.fogColor = fog; skyUniforms.sdcFogC.value.set(...fog);   // 雾色单独传: Three 画到屏幕时会把 fogColor 转成 sRGB, 我们存的已经是 Gamma 值, 等于多编码一次 (夜里亮 9 倍)
    if (this.indoor) this.indoor.uniforms.sdcAmbUp.value.fromArray(up); skyUniforms.sdcSkyM.value.set(...fog.map((v, i) => Math.min(1.1, v * .55 + up[i] * .55)));
  }
  setStyle(st) { this.styleNow = st; this.config.sun.color = this.tint(this.state.light.color); this.config.sun.lux = this.state.light.intensity * (1 + .7 * this.night) * (1 + ((st.sun ?? 1) - 1) * (1 - this.night)); this.dusk();
    { const c = this.config.sun.color, k = this.config.sun.lux * (1 - .8 * (this.overcast || 0)), low = 1 - Math.min(1, Math.max(0, this.sunDir[1]) * 1.4), on = st.fogSun ?? 0; skyUniforms.sdcFogDir.value.set(...this.sunDir); skyUniforms.sdcLampDay.value = this.ship ? (st.lampDay ?? 1) : 1 + ((st.lampDay ?? 1) - 1) * (1 - nightOf(this.state)); skyUniforms.sdcSunC.value.set(...c.map(x => x * k)); skyUniforms.sdcFogSun.value.set(...c.map(x => x * k * on * (.55 + .5 * low))); } this.indoor?.setStyle(this.indoor.lamps ? st : { ...st, ...st.dark }); this.sky?.update(this); return this.config; }
  // 合闸 / 断电: 换上对应的灯光体积 (立交桥)。raid.js 每 0.5 s 报一次总闸状态, 状态没变就什么都不做; 载入失败留着原来的
  setPower(on) {
    const F = this.lampFiles, i = +!!on; if (!F || this.powerAt === i || (this.powerAt == null && !i)) return null; this.powerAt = i;
    return fetch(`${this.root}/${F[i]}`).then(r => { if (!r.ok) throw Error('lamps HTTP ' + r.status); return gunzip(r); }).then(b => { if (this.powerAt === i) this.indoor.swap(b); }).catch(e => console.warn('Lamp volume switch failed', e));
  }
  makeSky(old) { this.sky = new TodSky(this); if (old) { this.sky.mesh.renderOrder = old.renderOrder; this.sky.mesh.name = old.name; } return this.sky.mesh; }
}

// 雾: THREE.Fog 的 near = 密度, far = 零高度 ×10 取整 + 高度衰减 (小数部分), 着色器里拆开 (lightingpipe.js 的 TOD 分支)
export class TodFog extends THREE.Fog {
  constructor(tod) { super(0xffffff, 0, 1); this.set(tod); }
  set(tod) {
    const f = tod.state.fog; this.color.setRGB(...(tod.fogColor || f.color), THREE.LinearSRGBColorSpace);
    this.near = f.density * (tod.styleNow?.haze ?? 1); this.far = Math.round(f.zeroLevel * 10) + Math.min(.99, f.heightFalloff);
  }
  update() {}
}

// 首帧渲染和反推场景亮度必须使用同一个曝光值。
const INITIAL_EXPOSURE = .6;
// 自动曝光 (PrismEffects): 画面平均亮度 (线性平均, 权重 .22/.707/.071) → 曝光 = 中灰 .12 ÷ 平均亮度, 上限 .9; 每帧 (60 fps) 向目标混 2.5%
export class TodExposure extends AutoExposure {
  constructor(renderer) {
    super(renderer, {}); this.floor = 1e-4; this.e = null; this.goal = null; this.st = TOD_STYLES.soft;
    const ks = filmConstants(FILM_SOFT), lin = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4, gam = c => c <= .0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - .055, o = [], s = [];
    // 显示值 (sRGB 码值) → 进色调映射前的 gamma 场景值 × 曝光
    for (let i = 0; i <= 512; i++) { const x = 5 * (i / 512) ** 2.5; o.push([prismGray(x), x]); s.push([Math.max(s.at(-1)?.[0] ?? 0, fastGray(x, FAST.tod)), x]); }
    this.luts = { original: o, soft: s }; this.lut = s;
  }
  setStyle(soft, override) { this.soft = !!soft; this.st = override?.middle ? override : soft ? TOD_STYLES.soft : TOD_STYLES.original; this.lut = soft ? this.luts.soft : this.luts.original; this.retarget(); }
  retarget() { if (this.measured) this.goal = Math.min(this.st.limit, Math.max(.02, this.st.middle / this.measured)); }
  sample() { super.sample(); if (this.pending && !this.pending.tod) { this.pending.tod = true; this.pending.exposure = this.e ?? INITIAL_EXPOSURE; } }
  average(exposure) { const px = this.pixels, n = px.length / 4; let s = 0; for (let i = 0; i < px.length; i += 4) s += this.invert((.22 * px[i] + .707 * px[i + 1] + .071 * px[i + 2]) / 255); return Math.max(1e-4, s / n / exposure); }
  accept(m, verified = false) {
    if (!Number.isFinite(m) || m <= this.floor) return;
    // 只用像素读回时，孤立的异常值也不能拉动曝光。同方向的第二次测量可确认换景。
    const step = !verified && this.isJump(m) ? Math.sign(m - this.measured) : 0;
    if (step && step !== this.pendingStep) {
      this.pendingStep = step;
      this.age = this.gap();
      return;
    }
    this.pendingStep = 0;
    this.measured = m; this.retarget(); if (this.e == null) this.e = this.goal;
  }
  // 遮挡查询用的两趟 (lightingpipe.js 的 ExposureQuery): 反查 (0–5) 存成 23 位 → 求平均
  passes() {
    return [EQ_FS + EQ_INV + 'void main() { uint v = uint(clamp(inv(dot(texelFetch(s, ivec2(gl_FragCoord.xy), 0).rgb, vec3(0.22, 0.707, 0.071))) / 5.0, 0.0, 1.0) * 8388607.0); o = vec4(float(v & 255u), float((v >> 8) & 255u), float(v >> 16), 255.0) / 255.0; }',
      EQ_FS + 'void main() { float a = 0.0; for (int y = 0; y < 36; y++) { float q = 0.0; for (int x = 0; x < 64; x++) q += dot(at8(x, y), vec3(1.0, 256.0, 65536.0)) / 8388607.0; a += q; } float l = log2(max(a / 2304.0 * 5.0, 1e-6));' + EQ_OUT];
  }
  update(dt) {
    this.age += dt; this.poll(); if (this.fixedE != null) this.e = this.fixedE;
    else if (this.e != null && this.goal != null) {
      // 小幅适应沿用原曲线，大跨度时每秒最多两档，避免单个慢帧突然提亮。
      const next = this.e + (this.goal - this.e) * (1 - Math.pow(1 - .025, dt * 60));
      const limit = 2 ** (2 * Math.min(dt, .1));
      this.e = Math.max(this.e / limit, Math.min(next, this.e * limit));
    }
    const e = this.e ?? INITIAL_EXPOSURE, v = 1000 + e; this.renderer.toneMappingExposure = this.soft ? v : -v; exposureUniform.value = e; styleUniforms.soft.value = this.soft ? 1 : 0; return e;
  }
  get ev() { return this.e; } set ev(v) {}
}

// 天空: Time of Day/Atmosphere 着色器 (逐顶点 4 段散射 + 逐像素相函数) + 太阳圆面, 再叠同一套雾 (天空按 3000 m 远算)
export class TodSky {
  constructor(tod) {
    const R = 500, N = 48, M = 40, pos = [], idx = [];
    for (let j = -6; j <= M; j++) { const a = j < 0 ? j / 6 * 1.57 : /* 一直盖到正下方: 站在高处往图外看, 以前下面是一块黑 */ (j / M) ** 2 * Math.PI / 2; for (let i = 0; i <= N; i++) { const p = i / N * 2 * Math.PI; pos.push(R * Math.cos(a) * Math.cos(p), R * Math.sin(a), R * Math.cos(a) * Math.sin(p)); } }
    for (let j = 0; j < M + 6; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i, b = a + N + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    const U = this.uniforms = { sunSky: { value: new THREE.Vector3() }, moonSky: { value: new THREE.Vector3() }, halo: { value: new THREE.Vector3() }, ground: { value: new THREE.Vector3() }, sunDir: { value: new THREE.Vector3() }, moonDir: { value: new THREE.Vector3() },
      kSun: { value: new THREE.Vector4() }, k4: { value: new THREE.Vector4() }, mie: { value: new THREE.Vector3() }, atm: { value: new THREE.Vector4() }, disc: { value: new THREE.Vector4() },
      todFogP: { value: new THREE.Vector3() }, todFogC: { value: new THREE.Vector3() }, sdcFogSun: skyUniforms.sdcFogSun, sdcFogDir: skyUniforms.sdcFogDir, sdcPop: skyUniforms.sdcPop, overcast: { value: 0 }, cloudMap: { value: null }, cloudOp: { value: new THREE.Vector3() }, cloudLit: { value: new THREE.Vector3() }, cloudAmb: { value: new THREE.Vector3() }, neutral: { value: 0 }, night: { value: 0 }, exposure: exposureUniform, styleSoft: styleUniforms.soft };
    this.material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false, fog: false, uniforms: U,
      vertexShader: `uniform vec3 sunSky, sunDir; uniform vec4 kSun, k4; varying vec3 vDir, vIn, vOut;
        float sc(float c) { float x = 1.0 - c; return 0.25 * exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.8 + x * 5.25)))); }
        void main() {
          vec3 d = normalize(position); vDir = d; float y = d.y > 0.03125 ? d.y : d.y > -0.03125 ? 8.0 * (d.y + 0.03125) * (d.y + 0.03125) : 0.0; d.y = y;
          float H = 1.0001, len = (sqrt(1.050625 + y * y - 1.0) - y) * 0.25, off = exp(-0.0001 * 160.0002) * sc(y); vec3 p = vec3(0.0, H, 0.0) + d * len * 0.5, s = vec3(0.0);
          for (int i = 0; i < 4; i++) {
            float h = length(p), inv = 1.0 / h, dep = exp(160.0002 * (1.0 - h)), t = off + dep * (sc(dot(sunDir, p) * inv) - sc(dot(d, p) * inv));
            s += exp(-t * (k4.xyz + k4.w)) * dep * len * 40.00004; p += d * len;
          }
          s *= sunSky; vIn = s * kSun.xyz; vOut = s * kSun.w; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `uniform vec3 todFogP, todFogC, sdcFogSun, sdcFogDir; uniform float overcast, night; uniform vec3 moonSky, halo, ground, sunDir, moonDir, mie, cloudOp, cloudLit, cloudAmb; uniform vec4 atm, disc; uniform float exposure, styleSoft, neutral; uniform sampler2D cloudMap; varying vec3 vDir, vIn, vOut;
        ${TOD_GLSL}${SKY_TONE}
        void main() {
          vec3 d = normalize(vDir); float c = dot(sunDir, d), c2 = c * c; vec3 v = vIn * (0.75 + 0.75 * c2) + vOut * ((c2 + 1.0) * mie.x / pow(mie.y + mie.z * c, 1.5));
          v += moonSky * (1.0 - d.y) + halo * pow(max(dot(moonDir, d), 0.0), 10.0);
          float g = clamp(-0.8 * d.y, 0.0, 1.0); v = mix(v, ground, g * g * (3.0 - 2.0 * g)); v = min(sqrt(pow(max(v * atm.x, 0.0), vec3(atm.y))), 4.0);
          v = mix(v, vec3(dot(v, vec3(0.299, 0.587, 0.114))), neutral);
          // 云层 (Hidden/HDRP/Sky/CloudLayer): 云图 = 上半球经纬图, 不透明度按云量; 原版沿太阳方向步进算厚度, 这里朝太阳偏一点再采一次代替
          float cloud = 0.0;
          if (d.y > 0.0) {
            vec2 uv = vec2(atan(-d.x, d.z) * 0.15915494 + 0.5, asin(min(d.y, 1.0)) * 0.63661977);
            vec3 e = normalize(d + sunDir * 0.05); float o2 = clamp(dot(texture2D(cloudMap, vec2(atan(-e.x, e.z) * 0.15915494 + 0.5, asin(clamp(e.y, 0.0, 1.0)) * 0.63661977)).rgb, cloudOp), 0.0, 1.0);
            cloud = clamp(dot(texture2D(cloudMap, uv).rgb, cloudOp), 0.0, 1.0) * smoothstep(0.01, 0.10, d.y);
            v = mix(v, cloudAmb + cloudLit * (0.45 + 0.55 * exp(-2.5 * o2)) * (1.0 + 0.6 * pow(max(c, 0.0), 8.0)), cloud);
          }
          if (overcast > 0.0) { float n = d.y > 0.0 ? dot(texture2D(cloudMap, vec2(atan(-d.x, d.z) * 0.15915494 + 0.5, asin(min(d.y, 1.0)) * 0.63661977)).rgb, vec3(0.5)) : 0.3; v = mix(v, vec3(dot(cloudAmb, vec3(0.299, 0.587, 0.114))) * vec3(0.93, 0.98, 1.05) * (0.72 + 0.5 * clamp(n, 0.0, 1.0)), overcast * 0.94); }
          v += disc.rgb * smoothstep(0.99965, 0.99985, c) * disc.w * (1.0 - cloud) * (1.0 - overcast);
          v = mix(v, dot(v, vec3(0.299, 0.587, 0.114)) * vec3(0.80, 1.0, 1.42), night);
          { float ph = max(0.0, dot(d, sdcFogDir)); ph *= ph; ph *= ph; v = mix(v, todFogC + sdcFogSun * ph, sdcTodFog(d * 3000.0, cameraPosition.y, todFogP.x, todFogP.y, todFogP.z)); }   // 和地面同一套雾 (天空按 3000 米远): 不盖的话海平线、远楼和天空接不上
          gl_FragColor = vec4(sdcSkyTone(v * exposure, styleSoft), 1.0);   // 已经是显示值, 不再编码
        }`,
    });
    if (tod.ship) {
      U.shipKey={value:new THREE.Vector3(...SHIP_KEY)};
      U.seconds={value:0};
      U.drift={value:driftMap()};
      this.material.vertexShader='varying vec3 vDir; void main(){ vDir=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }';
      this.material.fragmentShader=shipSkyFragment;
    }
    this.mesh = new THREE.Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.renderOrder = -1000;
    if (tod.data.clouds && globalThis.document) new THREE.TextureLoader().load(`${tod.root}/${tod.data.clouds.map}`, t => { if (this.disposed) { t.dispose(); return; } Object.assign(t, { colorSpace: THREE.NoColorSpace, flipY: false, generateMipmaps: false, minFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping }); t.needsUpdate = true; U.cloudMap.value = t; this.update(this.tod); });
    this.update(tod);
  }
  update(tod) {
    this.tod = tod; const e = tod.state, U = this.uniforms, c = e.colors, k = e.scatter, f = v => [-v[0], v[1], v[2]], sm = tod.data.sky.sun;
    U.sunSky.value.fromArray(c.sunSky); U.moonSky.value.fromArray(c.moonSky); U.halo.value.fromArray(c.moonHalo); U.ground.value.fromArray(c.ground); U.sunDir.value.fromArray(f(e.cel.sunDir)); U.moonDir.value.fromArray(f(e.cel.moonDir));
    U.kSun.value.fromArray(k.sun); U.k4.value.fromArray(k.pi4); U.mie.value.fromArray(k.betaMie); U.atm.value.set(e.atmosphere.scatteringBrightness, e.atmosphere.contrast, 0, 0);
    U.disc.value.set(1, .56, .25, e.day * (sm.brightness ?? 2));
    { const f = e.fog; U.todFogP.value.set(f.density * (tod.styleNow?.haze ?? 1), Math.min(.99, f.heightFalloff), Math.round(f.zeroLevel * 10) / 10); U.todFogC.value.fromArray(tod.fogColor || f.color); }
    // 云的亮度: 太阳光 × 1.35 + 环境光 (上下平均) × 1.3; 原版 CloudLayer 的倍率在 HDRP 设置里, 没有逐项对, 按画面定
    const S = tod.tint(e.light.color).map(x => x * e.light.intensity * 1.35), up = e.sh.ambient([0, 1, 0]), dn = e.sh.ambient([0, -1, 0]);
    U.cloudLit.value.fromArray(S); U.cloudAmb.value.set(...moonlit(up.map((x, i) => (x + dn[i]) * .65), tod.night || 0)); if (U.cloudMap.value) U.cloudOp.value.fromArray(e.cloudOpacity); U.neutral.value = tod.styleNow?.skyNeutral ?? 0; U.overcast.value = tod.overcast || 0; U.night.value = tod.night || 0;
  }
  dispose() {
    if(this.disposed)return;
    this.disposed=true;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose(); this.material.dispose(); this.uniforms.cloudMap.value?.dispose();
    this.uniforms.drift?.value.dispose();
  }
}
