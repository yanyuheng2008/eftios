// pcmaterials.js - PC 离线端 (EFT, Unity 2022.3) 材质 → 本作画法的映射表。meshworld.material 用。
// 输入: maps_pc/<map>/materials.json 里每个材质的 unity 原始参数 (tools/export_pc_map.py):
//   { shader, queue, keywords, tex: {槽名: {t: 贴图名, s: [sx, sy], o: [ox, oy]}}, colors: {名: [r,g,b,a]}, floats: {名: 值} }
// 输出: meshworld 的材质记录 { mode, base, normal, uv, tint, opacity, cutoff, decal, offset, double, emissive, emissiveMap, layers }
//   mode: opaque / masked / foliage / translucent / glass / invisible (同 Lite 记录); decal = polygonOffset 贴花 (offset = [factor, units])
//   layers: Vert Paint 三层混合 (顶点色 rgb = 各层权重, a = 软边透明度), 见 meshworld.vertPaint
// EFT p0 着色器的高光 / 反射 / 立方体贴图不复刻 (柔和风格是 Lambert + 光照管线)。

import { rockRecord } from './rockdetail.js';
import { fogSheetRecord } from './fogsheet.js';
const first = (tex, names) => { for (const n of names) if (tex[n]?.t) return tex[n]; return null; };
const uvOf = (slot) => slot && (slot.s[0] !== 1 || slot.s[1] !== 1 || slot.o[0] !== 0 || slot.o[1] !== 0) ? [slot.s[0], slot.s[1], slot.o[0], slot.o[1]] : null;
const BASE = ['_MainTex', '_MainTex0', '_BaseAlbedoASmoothness', '_Albedo', '_BaseMap', '_DiffuseMap', '_Aldebo'];   // _Aldebo: MK4/Rock 原版就这么拼
const NORMAL = ['_BumpMap', '_BumpMap0', '_BaseNormalMap', '_NormalMap', '_NormalMap1', '_Normalmap'];

// 着色器名 → 画法 (按顺序匹配第一条)。未知着色器按不透明 + _MainTex 画, 统计里会列出来。
export const SHADER_MAP = [
  [/^shadow/i, () => ({ mode: 'invisible' })],                                            // 只投影的假阴影体
  [/^Hidden\/Tree Billboard LOD/, () => ({ mode: 'foliage', billboard: true })],          // 树最远一级 (烘焙成网格的公告板)
  [/^Hidden\/Water\/SurfaceBack$/, () => ({ mode: 'invisible' })],                        // 码头水下背面辅助层。海面由 pcwater 画，按普通材质绘制会在波峰间露出黑块。
  [/^Nature\/SpeedTree8/, () => ({ mode: 'foliage' })],                                   // 新一代: 树干树叶一张图, 一律按 A 镂空, 材质里没有 _Cutoff 也没有 GEOM_TYPE (中心区的盆栽橄榄树、女贞树篱原来画成一整块)
  [/^Nature\/SpeedTree/, (m) => ({ mode: (m.keywords || []).some(k => /GEOM_TYPE_(LEAF|FROND)/.test(k)) || !(m.keywords || []).some(k => /GEOM_TYPE_BRANCH/.test(k)) && m.floats._Cutoff > 0 ? 'foliage' : 'opaque' })],
  [/^Custom\/RainDrops/, () => ({ mode: 'invisible' })],                                   // 场景原点上的雨滴模板片, 离线端下雨时才由脚本画 (本作的雨在 rain.js)
  [/^Custom\/Billboard_FogSheet_Simple$/, (m) => ({ mode: 'translucent', fogSheet: fogSheetRecord(m) })],
  [/^FX\/SimpleWater/, () => ({ mode: 'translucent', water: true })],                       // 水池 / 积水: 没有贴图, 颜色在 _BaseColor (原来落到不透明那条, 画成一片白)
  [/^Decal\/Water Deferred Decal/, () => ({ mode: 'invisible', puddle: true })],          // 水坑: 延迟反射, 前向渲染下画出来是黑斑, 先不画
  [/^Decal\//, () => ({ mode: 'translucent', decal: true })],                              // 路面标线 / 污渍: 贴在表面的网格, alpha 混合 + polygonOffset
  [/^Custom\/(Vert Paint|Swamp) SoftCutout/, () => ({ mode: 'translucent', decal: true, vertPaint: true })],   // 路面: 三层混合, 顶点 alpha 软边盖在地形上
  [/^Custom\/(Vert Paint|Swamp Shader)/, () => ({ mode: 'opaque', vertPaint: true })],
  [/^Cloth\//, (m) => ({ mode: m.floats._Mode === 1 ? 'masked' : 'opaque' })],                 // 布: 贴图 A 是光滑度, 不透明; _Mode 1 (工厂地下积水上的苔藓) 才按 A 镂空
  [/Transparent Cutoff|Cutout|Cutoff/, () => ({ mode: 'masked' })],
  [/^Global Fog\/Transparent|Glass/i, () => ({ mode: 'glass' })],
  [/Transparent|Particles\//, () => ({ mode: 'translucent' })],
  [/^Standard/, (m) => ({ mode: [, 'masked', 'translucent', 'translucent'][m.floats._Mode | 0] || 'opaque' })],
  [/Black_2sided/, () => ({ mode: 'opaque', double: true })],
  [/./, () => ({ mode: 'opaque' })],
];

// exact = 底色颜色照离线端的算法 (2026-12-23, 只给中心区开, 见 meshworld.js 的 EXACT_TINT):
//   ① 离线端是 Gamma 色彩空间, 底色 = 贴图码值 × _Color 直接相乘; 我们的 tint 是线性空间的系数, 要先 ^2.2, 不然 .82 当成 .92、.19 当成 .47, 白墙偏亮、深色大理石发灰
//   ② p0 着色器写进 GBuffer 的底色还要乘 _DefVals.x + _DefVals.y × (1 − N·V)² / 2 (反汇编 globalgamemanagers.assets #19 #29 #87 #118 #182 #268 #272, 七个都一样); 半球上按投影面积平均 = x + y / 12
//      停车场的白灰墙 _DefVals = (.68, .2), 以前少乘这一项, 比原版亮四成
//   树叶和草不动 (柔和风格另外压过荧光绿, lightingpipe.js 的 SDC_LEAF)
//   很深的颜色 (< .7) 少压一点: 原版还有反射立方体贴图和色调曲线的暗部抬升托着, 我们没有, 照原值乘下去, 夜里没灯的房间里深色地板、门、通风管是一块死黑 (72 个机位死黑格 1.5% → 5.5%)。只调明暗, 色相不变 (这条是按画面定的, 不是原版数值)
const gamTint = (c, k = 1) => { const m = Math.min(1.7, Math.max(1e-4, Math.max(c[0], c[1], c[2]) * k)), t = Math.min(1, m / .7), q = .52 + .48 * t * t * (3 - 2 * t), f = m ** q / Math.max(1e-4, Math.max(c[0], c[1], c[2])); return [...[0, 1, 2].map(i => Math.max(0, c[i] * f) ** 2.2), c[3]]; };
export function pcRecord(u, texmeta, exact = false) {
  const tex = u.tex || {}, col = u.colors || {}, fl = u.floats || {};
  let r = { mode: 'opaque' };
  for (const [re, fn] of SHADER_MAP) if (re.test(u.shader || '')) { r = fn(u); break; }
  r.shader = u.shader;
  const b = first(tex, BASE), n = first(tex, NORMAL);
  if (b && texmeta?.[b.t]) { r.base = b.t; r.uv = uvOf(b); }
  // 底图和法线图各用各的平铺 (反汇编 2026-12-23: Decal of God / Bumped Specular / Cutout Bumped Diffuse 有 _MainTex_ST 和 _BumpMap_ST; Bumped Specular SMap 只有 _MainTex_ST × _BumpTiling × _NormalUVMultiplier)。
  // 以前底图没写平铺时错拿了法线图的 (贴花多是 12×25): 水渍、污渍、涂鸦、纸被缩成一片细麻点, 九张图几千处
  if (n && texmeta?.[n.t]) {
    r.normal = n.t; const bt = (fl._BumpTiling ?? 1) * (fl._NormalUVMultiplier ?? 1), sm = /SMap/.test(u.shader || '');
    if (!r.base) r.uv = uvOf(n); else if (sm ? bt !== 1 && bt > 0 : /^Decal\/|^p0\//.test(u.shader || '')) { const q = sm ? [b.s[0] * bt, b.s[1] * bt, b.o[0] * bt, b.o[1] * bt] : uvOf(n) || [1, 1, 0, 0]; if (q.some((v, i) => v !== (r.uv || [1, 1, 0, 0])[i])) r.nuv = q; }
    if (/^Decal\//.test(u.shader || '') && r.base && (fl._NormalIntensity ?? 1) < .1) { delete r.normal; delete r.nuv; }   // 贴花写法线的分量 = A × _NormalIntensity: 0 = 不动底下那面的法线
  }
  // p0 的 _HasTint = Toggle(TINTMASK): 没开这个关键字时原版不染色, _BaseTintColor 只是编辑时的残留 (森林的铁皮残留黑色, 会画成纯黑)
  const tinted = !('_HasTint' in fl) || (u.keywords || []).includes('TINTMASK');
  const c = col._Color || [1, 1, 1, 1], t = tinted && col._BaseTintColor || [1, 1, 1, 1];
  r.tint = [c[0] * t[0], c[1] * t[1], c[2] * t[2], c[3]];
  if (exact && r.mode !== 'foliage') { const d = /^p0\/(Reflective|Cutout)/.test(u.shader || '') && col._DefVals; r.tint = gamTint(r.tint, d ? Math.min(1.7, Math.max(.2, d[0] + d[1] / 12)) : 1); }
  // 镜子 (底色纯黑、全靠反射探头): 本作没有反射探头, 照原样画是一块死黑 → 给一个中灰当室内的平均反射 (中心区饭店、立交桥、实验室的 mirror)
  if (r.mode === 'opaque' && /^p0\/Reflective/.test(u.shader || '') && /mall_glass_clear/.test(r.base || '') && !c[0] && !c[1] && !c[2]) { r.tint = [.17, .19, .2, 1]; delete r.base; }
  const rock = r.mode === 'opaque' && rockRecord(u, texmeta); if (rock) r.rock = rock;   // 没有底色图的大岩山: 细节层 (rockdetail.js)
  if (r.water) { const w = col._BaseColor || [.05, .09, .1, .85]; r.tint = [0, 1, 2].map(i => w[i] * .6 + [.1, .12, .13][i]); r.tint[3] = Math.max(.72, w[3]); }   // 反射只当成一层淡淡的天光, 没有波纹和倒影
  const hue = col._HueVariation || col._HueVariationColor; if (/^Nature\/SpeedTree/.test(u.shader || '') && hue?.[3] > 0 && (u.keywords || []).includes('EFFECT_HUE_VARIATION')) r.hue = hue;   // 每棵树往这个颜色偏多少 (meshworld.foliageNormals)
  if (r.mode === 'masked' || r.mode === 'foliage') r.cutoff = fl._Cutoff ?? (/^Nature\/SpeedTree8/.test(u.shader || '') ? 1 / 3 : 0.5);   // SpeedTree8 的阈值写死在着色器里: clip(a - 0.3333)
  // EFT 玻璃 (反汇编原版像素着色器): 贴图 A 是光泽度, 不透明度 = A^_DirtStrength + _AlphaOffset, _Color 的 A 没用上。按像素算在 meshworld.glassAlpha
  if (/^Global Fog\/Transparent Reflective Specular/.test(u.shader || '')) { r.glass = [fl._DirtStrength ?? 3, fl._AlphaOffset ?? 0]; r.tint[3] = 1; r.opacity = 1; }
  else if (r.mode === 'translucent' || r.mode === 'glass') r.opacity = r.decal ? 1 : Math.max(0.12, c[3] > 0 ? c[3] : 0.25);
  if (r.decal) {
    // Unity 的 Offset 写在材质参数 _Factor / _Units (多为 -1 / -1); 至少 -1 才不和路面打架
    r.offset = [Math.min(-1, fl._Factor ?? -1), Math.min(-1, fl._Units ?? -1)];
    if (fl._AddAlpha !== undefined) r.addAlpha = fl._AddAlpha;
  } else if (fl._Factor || fl._Units) r.offset = [fl._Factor || 0, fl._Units || 0];   // 别的着色器也会设 Offset (标志牌、墙上的软边贴花): 不照用就和墙面抢着画, 一闪一闪发花 (用户 2026-12-22 立交桥商场)
  if (r.vertPaint) {
    // 三层: _MainTex0/1/2 + _BumpMap0/1/2 (各自平铺) × _Color0/1/2, _Heights 高度遮罩 (rgb 对应三层) 让交界按高度咬合
    r.layers = [0, 1, 2].map(i => {
      const m = tex['_MainTex' + i], nn = tex['_BumpMap' + i], cc = col['_Color' + i] || [1, 1, 1, 1];
      return m && texmeta?.[m.t] ? { base: m.t, uv: uvOf(m) || [1, 1, 0, 0], normal: nn && texmeta?.[nn.t] ? nn.t : null, nuv: uvOf(nn) || uvOf(m) || [1, 1, 0, 0], tint: exact ? gamTint(cc) : cc } : null;
    });
    const h = tex._Heights; if (h && texmeta?.[h.t]) r.heights = { t: h.t, uv: uvOf(h) || [1, 1, 0, 0] };
    const dv = col._DefVals || [1, 1, 0, 0]; r.blend = dv[0] || 1;   // _DefVals.x 看作混合锐度 (推断)
    if (!r.layers.some(Boolean)) { delete r.layers; r.vertPaint = false; }
  }
  // 自发光: p0 Emissive = _EmissionMap × _EmissiveColor × _EmissionPower; 也有直接 _EmissionColor (HDR) 的
  if (/Emissive|TextureGlitch/.test(u.shader || '')) {   // TextureGlitch: 广告屏 / 电脑屏, 画面在 _EmissionMap (抖动、条纹没做)
    const em = tex._EmissionMap;
    // 声明过遮罩但没有导出贴图时保留底图，避免整张网格发光。
    if (em && !texmeta?.[em.t]) return r;
    // 甲板平面图复用了灯具材质的 HDR 默认色。无发光遮罩、功率和可见性均为零的图集只画底图。
    if (!em && fl._EmissionPower === 0 && fl._EmissionVisibility === 0 && /(?:^|_)atlas(?:_|$)/i.test(b?.t || '')) return r;
    const p = (fl._EmissionPower ?? 1) * (fl._EmissionVisibility ?? 1);
    // Cutout 标牌只给 _EmissionColor，额外补一层白色会盖住破冰船的箭头和文字。
    const direct = /^p0\/Cutout\//.test(u.shader) && !col._EmissiveColor && col._EmissionColor;
    const ec = col._EmissiveColor || [1, 1, 1], e2 = col._EmissionColor || [0, 0, 0];
    const power = /Glitch/.test(u.shader) ? Math.min(p, 1.1) : p;
    const e = [0, 1, 2].map(i => direct ? direct[i] * p : ec[i] * power + e2[i]);
    if (Math.max(...e) > 0.01) { r.emissive = e; if (em) r.emissiveMap = em.t; }
  } else if (/^Standard/.test(u.shader || '') && (u.keywords || []).includes('_EMISSION') && r.mode !== 'invisible') {
    // Unity 自带的 Standard 着色器: 开了 _EMISSION 就自发光 = _EmissionMap × _EmissionColor (2026-12-23 才接上: 荧光棒、lamp2 灯泡、吊灯、紧急出口灯以前都是不亮的塑料壳)
    // 离线端在 Gamma 空间直接相加, 这里先换成线性的, 着色器里转回去颜色才不变白; 离线端亮到 2–5 倍靠泛光化开, 我们没有泛光 → 最亮的通道封顶 1.3, 色相不变
    const e = (col._EmissionColor || [0, 0, 0]).slice(0, 3), top = Math.max(...e), em = tex._EmissionMap;
    if (top > .02 && (!em || texmeta?.[em.t])) { const k = Math.min(1, 1.3 / top); r.emissive = e.map(x => (x * k) ** 2.2); if (em) r.emissiveMap = em.t; }
  }
  return r;
}

// 统计: 每个着色器多少材质、映射成什么 (调试用: sdc.map.world.shaderStats())
export function shaderStats(mats, texmeta) {
  const out = {};
  for (const u of Object.values(mats)) { const r = pcRecord(u, texmeta); const k = u.shader || '?'; const s = out[k] ||= { n: 0, mode: {} }; s.n++; const m = r.mode + (r.decal ? '+decal' : '') + (r.vertPaint ? '+vp' : ''); s.mode[m] = (s.mode[m] || 0) + 1; }
  return out;
}
