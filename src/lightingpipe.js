// lightingpipe.js - 照 Tarkov Lite (UE 5.8 移动端 HDR) 的后段: UE 胶片色调映射 + 指数高度雾 + 自动曝光
// 参数来自关卡 PostProcessVolume / ExponentialHeightFog (tools/export_lighting.py -> lighting.json)，
// 公式照 UE 5 的 TonemapCommon.ush (FilmToneMap)、ExponentialHeightFogCommon.ush、PostProcessEyeAdaptation。
import * as THREE from '../lib/three.module.js';
import { seg } from './perfseg.js';
import { MOBILE } from './platform.js';

// 与 bakedlighting.js 共用: 当前曝光 (场景亮度 × 曝光 = 进色调映射前的值, 即 UE 的 PreExposure 空间)
export const exposureUniform = { value: 1 };
// 高光 / 反射共用 (gloss.js): 太阳方向 (世界, xyz; w = 1 开就近反射, raid.applyLightStyle 按画质给)、地平线颜色 (Gamma)。todlight.js / map.js 写
// sdcFx = 光影强度分到各处的倍数 (raid.applyLightStyle, 设置里的滑条): 高光反光, 空气里的光, 逆光透叶, 灯光颜色浓度
// sdcLampDay = 白天室外的灯打几折 (todlight.js TOD_STYLES.lampDay): 柔和风格的曝光是离线端的三倍多, 路灯照原样加上去, 灯下的地和墙直接顶到纯白; 屋里和夜里不打折
export const skyUniforms = { sdcLampDay: { value: 1 }, sdcPop: { value: 0 },  sdcFx: { value: new THREE.Vector4(1, 1, 1, 1) },  sdcFogC: { value: new THREE.Vector3(.5, .6, .7) },  sdcFogSun: { value: new THREE.Vector3() }, sdcFogDir: { value: new THREE.Vector3(0, 1, 0) }, sdcSunC: { value: new THREE.Vector3() },  sdcLeafK: { value: 1 },  sdcSkyL: { value: new THREE.Vector4(0, 1, 0, 0) }, sdcSkyM: { value: new THREE.Vector3(.2, .2, .2) } };
Object.assign(THREE.sdcHook.uniforms, skyUniforms);

const FILM_DEFAULT = { filmSlope: 0.88, filmToe: 0.55, filmShoulder: 0.26, filmBlackClip: 0, filmWhiteClip: 0.04 };
// 「柔和」光影风格 (用户 2026-12-21:「做柔和光影吧」「锐化太严重了」; 不是原版数值, 是按观感定的):
// 色调曲线暗部不压 (Toe .55→.30)、整体对比降低 (Slope .88→.80)、高光更缓 (Shoulder .26→.32); 阴影边缘软化、阴影里留 25% 日光、
// 天光 ×1.5、曝光 +0.35 EV、草叶法线朝上一半 (不再一面白一面黑)、地面细节凹凸 ×0.55。设置 → 画面 → 光影风格 可切回原版。
export const FILM_SOFT = { filmSlope: 0.80, filmToe: 0.30, filmShoulder: 0.32, filmBlackClip: 0, filmWhiteClip: 0.04 };
export const SOFT_STYLE = { shadowRadius: 3, shadowIntensity: 0.75, skyLight: 1.5, exposureBias: 0.35, foliageUp: 0.5, groundNormal: 0.55 };
export const ORIGINAL_STYLE = { shadowRadius: 1, shadowIntensity: 1, skyLight: 1, exposureBias: 0, foliageUp: 0, groundNormal: 1 };
// 材质共用的风格 uniform (草叶法线、地面细节); 色调曲线由 toneMappingExposure 的正负号选 (正 = 柔和, 负 = 原版), 切换不用重编着色器
export const styleUniforms = { soft: { value: 1 }, foliageUp: { value: SOFT_STYLE.foliageUp }, groundNormal: { value: SOFT_STYLE.groundNormal } };
const num = v => (Number.isFinite(v) ? v : 0).toFixed(7);

// UE FilmToneMap 的匹配点 (CPU 预计算, 与着色器同一套公式)
export function filmConstants(f = FILM_DEFAULT) {
  const slope = f.filmSlope, toe = f.filmToe, shoulder = f.filmShoulder, black = f.filmBlackClip, white = f.filmWhiteClip;
  const toeScale = 1 + black - toe, shoulderScale = 1 + white - shoulder, inMatch = 0.18, outMatch = 0.18;
  let toeMatch;
  if (toe > 0.8) toeMatch = (1 - toe - outMatch) / slope + Math.log10(inMatch);
  else { const bt = (outMatch + black) / toeScale - 1; toeMatch = Math.log10(inMatch) - 0.5 * Math.log((1 + bt) / (1 - bt)) * (toeScale / slope); }
  const straightMatch = (1 - toe) / slope - toeMatch, shoulderMatch = shoulder / slope - straightMatch;
  return { slope, toe, shoulder, black, white, toeScale, shoulderScale, toeMatch, straightMatch, shoulderMatch };
}

// 灰阶曲线 (CPU, 给自动曝光反推场景亮度用): 输入已曝光的线性值, 输出显示线性值
export function filmGray(x, k) {
  const L = Math.log10(Math.max(x, 1e-10));
  const S = k.slope * (L + k.straightMatch);
  const T = L < k.toeMatch ? -k.black + 2 * k.toeScale / (1 + Math.exp(-2 * k.slope / k.toeScale * (L - k.toeMatch))) : S;
  const H = L > k.shoulderMatch ? 1 + k.white - 2 * k.shoulderScale / (1 + Math.exp(2 * k.slope / k.shoulderScale * (L - k.shoulderMatch))) : S;
  let t = Math.min(1, Math.max(0, (L - k.toeMatch) / (k.shoulderMatch - k.toeMatch)));
  if (k.shoulderMatch < k.toeMatch) t = 1 - t;
  t = (3 - 2 * t) * t * t;
  return Math.min(1, Math.max(0, T + (H - T) * t));
}

export function filmGLSL(k0, k1 = k0) {
  const m = (a, b) => `mix(${num(a)}, ${num(b)}, s)`;
  const k = {}; for (const key of Object.keys(k0)) k[key] = m(k0[key], k1[key]);
  return `
const mat3 SDC_SRGB_2_AP1 = mat3(0.6131324224, 0.0701243808, 0.0205876575, 0.3395380158, 0.9163940113, 0.1095745716, 0.0474166960, 0.0134515240, 0.8697854040);
const mat3 SDC_AP1_2_SRGB = mat3(1.7050509927, -0.1302564175, -0.0240033568, -0.6217921207, 1.1408047366, -0.1289689761, -0.0832588720, -0.0105483191, 1.1529723329);
const vec3 SDC_AP1_Y = vec3(0.2722287168, 0.6740817658, 0.0536895174);
vec3 sdcFilmic(vec3 linearColor, float s) {
  vec3 w = max(SDC_SRGB_2_AP1 * linearColor, vec3(0.0));
  w = mix(vec3(dot(w, SDC_AP1_Y)), w, 0.96);
  vec3 L = log(max(w, vec3(1e-10))) * 0.4342944819;
  vec3 S = ${k.slope} * (L + ${k.straightMatch});
  vec3 T = -${k.black} + (2.0 * ${k.toeScale}) / (1.0 + exp((-2.0 * ${k.slope} / ${k.toeScale}) * (L - ${k.toeMatch})));
  vec3 H = (1.0 + ${k.white}) - (2.0 * ${k.shoulderScale}) / (1.0 + exp((2.0 * ${k.slope} / ${k.shoulderScale}) * (L - ${k.shoulderMatch})));
  T = mix(S, T, vec3(lessThan(L, vec3(${k.toeMatch}))));
  H = mix(S, H, vec3(greaterThan(L, vec3(${k.shoulderMatch}))));
  float sdcTM = ${k.toeMatch}, sdcSM = ${k.shoulderMatch};
  vec3 t = clamp((L - sdcTM) / (sdcSM - sdcTM), 0.0, 1.0);
  if (sdcSM < sdcTM) t = 1.0 - t;
  t = (3.0 - 2.0 * t) * t * t;
  vec3 r = mix(T, H, t);
  r = max(mix(vec3(dot(r, SDC_AP1_Y)), r, 0.93), vec3(0.0));
  return clamp(SDC_AP1_2_SRGB * r, 0.0, 1.0);
}`;
}

// UE 指数高度雾 (每像素): fogNear = 相机处的 RayOriginTerms (密度/米, exp2 底), fogFar = 高度衰减 (每米, exp2 底)
// 雾在色调映射之前、线性 HDR 里叠 (Three 原本在色调映射和 sRGB 编码之后叠雾, 物理单位下不对)
const FOG_GLSL = `
#ifdef USE_FOG
  {
    float sdcFogZ = vSdcFogRel.y;
    float sdcFall = max(-127.0, fogFar * sdcFogZ);
    float sdcLine = abs(sdcFall) > 0.01 ? (1.0 - exp2(-sdcFall)) / sdcFall : (0.6931472 - 0.2402265 * sdcFall);
    float sdcKeep = clamp(exp2(-fogNear * sdcLine * length(vSdcFogRel)), 0.0, 1.0);
    gl_FragColor.rgb = gl_FragColor.rgb * sdcKeep + fogColor * (1.0 - sdcKeep);
  }
#endif`;

// ---------- 离线端 (EFT) 时间天气管线: gamma 空间光照 + 雾 + PrismEffects 色调映射 (todlight.js / tod.js) ----------
// PrismEffects 参数 (战局相机预制体 Cam2_obshaga_zalupa4, sharedassets15): 胶片曲线 toneValues (7, .3, .3) / secondary (-.043, .25, 0)、
// 阴影 shadowParams (.25, .5, 2, .5)、自动曝光 中灰 .12 / 上限 .9; 之后 CC_Vintage 查找表 Jason × .498 (这里用三次多项式拟合, 暗部和低饱和度加权, 省一个采样器)
export const PRISM = { tone: [7, .3, .3], second: [-.043, .25, 0], shadow: [.25, .5, 2, .5], middleGrey: .12, lowerLimit: -10, upperLimit: .9 };
const VINTAGE = [[0.0156, 0.0156, 0.0156], [0.5231, 0.0291, -0.0053], [0.0136, 0.5477, 0.0337], [-0.0123, -0.0394, 0.3233], [1.6573, -0.044, 0.055], [-0.1663, 1.1098, -0.0949], [0.2394, 0.4398, 1.7895],
  [-0.1952, 0.0501, 0.1329], [0.0617, -0.1656, 0.0818], [-0.0349, 0.0058, -0.0335], [-1.1518, 0.0792, -0.0834], [0.1923, -0.7863, 0.0162], [-0.1743, -0.235, -1.2287]];
// 灰阶 (CPU, 自动曝光反推用): gamma 场景值 × 曝光 → 显示码值
export function prismGray(c) {
  const [A, B, C] = PRISM.tone, [off, D] = PRISM.second, [s0, s1, , s3] = PRISM.shadow;
  const x = Math.min(1, Math.max(0, (s0 - c) / s0)), l = c * (1 + s1 * x * x), y = Math.max(0, l + x * s3 * (c - l) - off), v = y * (y * A + B) / (y * (y * A + C) + D), t = v * v;
  const o = VINTAGE, f = i => o[0][i] + (o[1][i] + o[2][i] + o[3][i]) * t + (o[4][i] + o[5][i] + o[6][i] + o[7][i] + o[8][i] + o[9][i]) * t * t + (o[10][i] + o[11][i] + o[12][i]) * t * t * t;
  return Math.min(1, Math.max(0, .22 * f(0) + .707 * f(1) + .071 * f(2)));
}
const v3 = a => `vec3(${a.map(num).join(', ')})`;
const GAMMA_GLSL = `
vec3 sdcTodGam(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(0.4166667)) - 0.055, step(vec3(0.0031308), c)); }
vec3 sdcTodLin(vec3 c) { c = max(c, vec3(0.0)); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }`;
// 光影第三版 (analysis/lighting_v3/fit_tone.py): 把「转线性 → UE 胶片曲线 → 去饱和 → 转 sRGB」整串拟合成一条有理式, 每像素少 5 次 pow / log / exp, 和原来平均差 1.2/255; 柔和风格另外加了一点反差和饱和度 (暗部压、亮部抬、中灰不动), 自动曝光的反查表跟着这条曲线 (fastGray), 曝光不变。
// sdcFast*: 输入 Gamma 场景值 × 曝光 (或线性值的开方), 直接给显示值 (已经是 sRGB 编码, 后面不再编一遍: SDC_ENC)
const ratio = (name, [a, b, c, d], sat) => `vec3 ${name}(vec3 x) { x = max(mix(vec3(dot(x, vec3(0.299, 0.587, 0.114))), x, ${num(sat)}), vec3(0.0)); return clamp(x * (x * ${num(a)} + ${num(b)}) / (x * (x * ${num(c)} + ${num(d)}) + 1.0), 0.0, 1.0); }`;
// Soft curves: open shadow detail and keep a shoulder for daylight on
// pale concrete, foliage and brushed steel. Both LUTs and the sky consume
// these coefficients so exposure and the horizon follow the same curve.
export const FAST = { tod: [[2.07, .488, 2.216, -.216], .906], soft: [[2.84, .55, 2.962, -.098], .924], orig: [[4.770357, -.248948, 4.804359, -.61372], .8388] };
// 灰阶 (CPU, 自动曝光反查用): x = 进有理式的值
export const fastGray = (x, [[a, b, c, d]]) => Math.min(1, Math.max(0, x * (x * a + b) / (x * (x * c + d) + 1)));
const FAST_GLSL = `
uniform float sdcLeafK; uniform float sdcLampDay; uniform vec3 sdcSunC; uniform float sdcPop;
vec3 sdcPopIt(vec3 y) { return clamp(y + sdcPop * (y - 0.44) * y * (1.0 - y), 0.0, 1.0); }   // 光影强度: 反差比默认多多少 (0 = 默认曲线, −1.36 = 抵消第三版加的反差)
${ratio('sdcFastTod', ...FAST.tod)}
${ratio('sdcFastSoft', ...FAST.soft)}
${ratio('sdcFastOrig', ...FAST.orig)}
vec3 sdcFastGam(vec3 c) { vec3 s = sqrt(max(c, vec3(0.0))), q = sqrt(s); return max(s * 0.82448 + q * 0.30625 - c * 0.0523 - 0.07884, c * 12.92 * step(c, vec3(0.0031308))); }
uniform vec4 sdcSkyL; uniform vec4 sdcFx;
vec3 sdcFastLin(vec3 c) { return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878); }`;
const PRISM_GLSL = `
vec3 sdcPrism(vec3 c) {
  float l = max(dot(c, vec3(0.299, 0.587, 0.114)), 1e-4), x = clamp((${num(.25)} - l) / ${num(.25)}, 0.0, 1.0), m = l * (1.0 + ${num(.5)} * x * x);
  c = max(c * ((m + x * ${num(.5)} * (l - m)) / l) + ${num(.043)}, vec3(0.0));
  vec3 n = c * (c * ${num(7)} + ${num(.3)}), v = n / (n + ${num(.25)}); v *= v;
  vec3 v2 = v * v, vv = v2 * v;
  return clamp(${v3(VINTAGE[0])} + ${v3(VINTAGE[1])} * v.r + ${v3(VINTAGE[2])} * v.g + ${v3(VINTAGE[3])} * v.b + ${v3(VINTAGE[4])} * v2.r + ${v3(VINTAGE[5])} * v2.g + ${v3(VINTAGE[6])} * v2.b
    + ${v3(VINTAGE[7])} * v.r * v.g + ${v3(VINTAGE[8])} * v.r * v.b + ${v3(VINTAGE[9])} * v.g * v.b + ${v3(VINTAGE[10])} * vv.r + ${v3(VINTAGE[11])} * vv.g + ${v3(VINTAGE[12])} * vv.b, 0.0, 1.0);
}
// g = gamma 场景值 × 曝光; 返回线性显示值 (Three 之后再编码)
vec3 sdcTodTone(vec3 g, float soft) { return soft > 0.5 ? sdcFilmic(sdcTodLin(g), 1.0) : sdcTodLin(sdcPrism(g)); }`;
// 雾 (MBOIT_Scattering 的 Scattering Slices): 量 = 1 − exp(−高度项 × 距离 × 密度), 高度项取终点高度; 颜色 = 大气散射色 (scene.fog.color)
const TOD_FOG_FN = `
float sdcTodFog(vec3 rel, float camY, float density, float falloff, float zero) {
  float h = 1.0 / (1.0 + max(0.0, (rel.y + camY - zero) * falloff)); return 1.0 - exp(-min(10.0, h * length(rel) * density));
}`;
// 高光 + 反射 (gloss.js 给了参数的材质才有)。全是 Gamma 值, 直接加在颜色上。N / V 世界坐标 (V = 相机 → 表面), sun = 太阳照度 (含阴影和 N·L), L = 太阳方向, S / D = 灯光总量和来光方向, up / mid / dn = 上 / 平 / 下三个方向的环境色, k = 环境能见度
export const GLOSS_GLSL = `
#if defined( TONE_MAPPING )
uniform vec3 sdcSkyM;
vec3 sdcGloss(vec3 N, vec3 V, vec3 alb, vec3 sun, vec3 L, vec3 S, vec3 D, vec3 up, vec3 mid, vec3 dn, float k) {
  float nv = clamp(-dot(N, V), 0.0, 1.0), f = 1.0 - nv, f2 = f * f; vec3 R = V - 2.0 * dot(N, V) * N;
  float mask = clamp(dot(alb, vec3(0.45, 0.8, 0.35)) + 0.22, 0.25, 1.0), fr = mix(0.22, 1.0, f2 * f);
  float n = sdcGlossP.y, dl = clamp(length(D), 0.0, 1.0);
  vec3 H = normalize(L - V); float nh = max(dot(N, H), 0.0), sp = exp2((nh - 1.0) * n * 2.9);
  float rd = max(dot(R, D) / max(dl, 1e-3), 0.0), lp = exp2((rd - 1.0) * (n * 0.18 + 2.0)) * dl;
  vec3 e = R.y > 0.0 ? mix(mid, up, sqrt(R.y)) : mix(mid, dn, min(1.0, -R.y * 3.0));
  return sdcFx.x * ((sun * sp * (0.6 + n * 0.012) + S * lp * 0.42) * sdcGlossP.x * mask * mix(0.55, 1.0, f2) + (e * k + S * 0.05) * sdcGlossP.z * fr * mask);
}
#endif`;
// 天空和物体用同一条色调曲线 (柔和 = FAST.tod), 直接给显示值; 以前天空走旧的胶片曲线, 同样的亮度白天比雾和海暗、夜里比它们亮, 海平线和远山边上接不上
export const SKY_TONE = `
uniform float sdcPop;
vec3 sdcPopIt(vec3 y) { return clamp(y + sdcPop * (y - 0.44) * y * (1.0 - y), 0.0, 1.0); }
${ratio('sdcFastTod', ...FAST.tod)}
vec3 sdcSkyTone(vec3 g, float soft) { return soft > 0.5 ? sdcPopIt(sdcFastTod(g)) : sdcPrism(g); }`;
export const TOD_GLSL = filmGLSL(filmConstants(FILM_DEFAULT), filmConstants(FILM_SOFT)) + GAMMA_GLSL + PRISM_GLSL + TOD_FOG_FN;
// 光照合成 (所有带灯光的内置材质, lights_fragment_end 之后): 贴图转回 gamma × (太阳 + 环境光), 环境光 = 线性 SH → sRGB (Hidden/WriteScreenAmbient)
export const LAMP_KNEE = .25;
const TOD_LIGHTS = `
#define LAMPKNEE ${LAMP_KNEE.toFixed(3)}
#if defined( TONE_MAPPING )
#define SDC_GAMMA_OUT
if ( abs( toneMappingExposure ) > 500.0 ) {
  vec3 sdcInvD = PI / max( material.diffuseColor, vec3( 1e-4 ) ), sdcAlb = sdcFastGam( material.diffuseColor );
  #if defined( SDC_LEAF ) && ! defined( SDC_GRASS )
    sdcAlb = mix( sdcAlb, ( sdcAlb * 0.82 + dot( sdcAlb, vec3( 0.3, 0.59, 0.11 ) ) * 0.18 ) * vec3( 0.82, 0.75, 0.70 ), sdcLeafK );   // 树叶: 贴图本身偏荧光绿, 柔和风格压一点 (草的颜色照离线端算对了, 不用压: pcgrass.js)
  #endif
  #ifdef SDC_GRASS
    sdcAlb = mix( sdcAlb, ( sdcAlb * 0.80 + dot( sdcAlb, vec3( 0.3, 0.59, 0.11 ) ) * 0.20 ) * vec3( 1.08, 0.97, 0.90 ), sdcLeafK );   // 草: 亮度不动, 只往橄榄色收 —— 离线端最后有 CC_Vintage 查色表 (PRISM 那条曲线里有), 柔和风格没用它, 草会翠得发假
  #endif
  vec3 sdcAmb = sdcFastGam( reflectedLight.indirectDiffuse * sdcInvD ), sdcSunE = reflectedLight.directDiffuse * sdcInvD, sdcLitS = vec3( 0.0 ), sdcLitD = vec3( 0.0 );
  float sdcVis = 1.0;
  #ifdef SDC_INDOOR
    vec3 sdcNw = inverseTransformDirection( normal, viewMatrix ); float sdcK = 1.0 - sdcShade( sdcNw );
    #ifdef SDC_GLASS
      sdcK = mix( 1.0 / max( 1.0, toneMappingExposure - 1000.0 ), 1.0, smoothstep( 0.32, 0.62, sdcK ) );   // 没窗的深处 (地下停车场的车窗): 离线端曝光上限 .9, 我们拉到 5 倍, 玻璃上那层天光跟着放大就成了一块死白 → 除掉曝光 (和下面自发光同一个道理)。靠窗和室外还是 1:
      // Global Fog/Transparent Reflective Specular 的基础 pass 用场景 SH, 不查 _StencilShadow
    #endif
    sdcAmb = mix( sdcAmb, sdcAmbUp, 1.0 - sdcK * sqrt( sdcK ) ) * sdcK; sdcVis = sdcK;
    #ifndef SDC_GLASS
      sdcSunE *= 1.0 - sdcSunLeak * ( 1.0 - smoothstep( 0.35, 0.75, sdcK ) );   // 影子浓度 .92 留的那 8% 日光只该在室外: 屋里 / 地下曝光高, 黄昏时整面墙被照黄 (海关地堡)
      sdcSunE *= mix( 1.0, smoothstep( 0.45, 0.85, sdcK ), sdcSunFar );   // 没有阴影图管的地方 (省电档 / 阴影可见度以外): 太阳会直接照进屋里, 地板一片白; 用室内遮光把它挡掉
    #endif
  #endif
  #ifdef SDC_LAMPS
    sdcLampS *= mix( 1.0, sdcLampDay, smoothstep( 0.35, 0.8, sdcK ) ); if ( toneMappingExposure > 0.0 ) sdcLampS /= 1.0 + max( dot( sdcLampS, vec3( 0.3, 0.59, 0.11 ) ), 0.8 * max( sdcLampS.r, max( sdcLampS.g, sdcLampS.b ) ) ) * ( toneMappingExposure - 1000.0 ) * LAMPKNEE;   // 只按明度收的话纯红 / 纯蓝的灯几乎不收 (明度只占三成 / 一成), 车尾灯照出一大片艳红 → 至少按最亮通道的八成算; 白灯和暖黄灯不变
    // 灯下收一收: 曝光拉高 (夜里、暗屋) 时灯光中心会顶到纯白, 地砖和墙的花纹全没了 (柔和风格的曝光是离线端两三倍; 原版风格不动)
     sdcAmb += sdcLampE( sdcNw ); sdcLitS = sdcLampS; sdcLitD = sdcLampD;   // 场景灯 (lampbricks.js), Gamma 值直接相加
    #if defined( SDC_CABIN ) && ! defined( SDC_GLASS )
      // 舱内的背光面也接一点漫反射。直接使用当前位置已有的遮光和灯色，尤其是朝上照的荧光棒。
      // 强光处压低补光，台阶踏面多接一点冷色天光，甲板不加。没有新增灯或纹理采样。
      float cabin = 1.0 - smoothstep( 0.30, 0.72, sdcK );
      float peak = max( sdcLampS.r, max( sdcLampS.g, sdcLampS.b ) );
      vec3 bounce = ( vec3( 0.023, 0.030, 0.041 ) * ( 1.0 + 0.38 * sdcNw.y ) + 0.38 * sdcLampS ) / ( 1.0 + 5.0 * peak );
      sdcAmb += cabin * bounce;
    #endif
  #endif
  #if defined( SDC_LEAF ) && ! defined( SDC_GRASS ) && defined( USE_FOG )   // 草没有这一项: 离线端 GPUInstancer/Foliage 只写底色和法线, 加了就是背光一片刺眼的黄绿
    { float sdcTr = max( 0.0, dot( normalize( vSdcFogRel ), sdcFogDir ) ); sdcSunE += sdcSunC * vec3( 0.72, 0.92, 0.42 ) * ( 0.03 + 0.42 * sdcTr * sdcTr * sdcTr ) * sdcVis * sdcVis * sdcLeafSun * sdcFx.z; }   // 逆光时叶子透亮
  #endif
  reflectedLight.directDiffuse = sdcSunE * sdcAlb; reflectedLight.indirectDiffuse = sdcAlb * sdcAmb;
  #if defined( SDC_GROUND ) && defined( SDC_INDOOR ) && defined( USE_FOG )
    {   // 地形的另一半光 (2026-12-23, 森林「地皮黑」): 离线端 MicroSplat 的漫反射只有 .779, 剩下 .221 是高光 F0。地面又粗又暗, 高光那半比漫反射还大, 漏了就黑了一半多
      //   太阳: Internal-DeferredShadingEFT 的 sqrt(V·D·π) (Gamma 项目开了方, 粗糙面也有 .7 左右); 这里 D 取正对时的值, 粗糙度 .8 以上差不到一成
      //   天空: Hidden/WriteScreenAmbient 的 反射探针 × 菲涅尔 × (1 − .28r³) × AO × saturate(R.y + .2) × (1 − 室内遮光)。探针 128² 只拍天空, 这种粗糙度取的是最糊的两级, 用朝上的环境光代替
      vec3 sdcVg = - normalize( vSdcFogRel ), sdcLg = sdcSkyL.xyz; float sdcNv = abs( dot( sdcNw, sdcVg ) ), sdcNl = max( dot( sdcNw, sdcLg ), 0.0 ), sdcR1 = 1.0 - sdcGroundSm, sdcR2 = sdcR1 * sdcR1, sdcFv = 1.0 - sdcNv, sdcFh = 1.0 - sqrt( max( 0.0, 0.5 + 0.5 * dot( sdcLg, sdcVg ) ) ); sdcFv *= sdcFv * sdcFv * sdcFv * sdcFv; sdcFh *= sdcFh * sdcFh * sdcFh * sdcFh;
      float sdcSp = sqrt( 0.5 / ( sdcR2 * ( ( sdcNl + sdcNv ) * sdcR2 + 2.0 * sdcNl * sdcNv * ( 1.0 - sdcR2 ) + 1e-2 ) ) );
      reflectedLight.directDiffuse = sdcSunE * ( sdcAlb * 0.779 + min( sdcSp, 1.6 ) * ( 0.221 + 0.779 * sdcFh ) );
      reflectedLight.indirectDiffuse = sdcAlb * sdcAmb * 0.779 + sdcAmbUp * ( mix( 0.221, min( 1.0, sdcGroundSm + 0.221 ), sdcFv ) * ( 1.0 - 0.28 * sdcR2 * sdcR1 ) * clamp( 2.0 * dot( sdcNw, sdcVg ) * sdcNw.y - sdcVg.y + 0.2, 0.0, 1.0 ) * sdcVis );
      #ifdef SDC_LAMPS
        reflectedLight.indirectDiffuse += sdcLampE( sdcNw ) * 0.14;   // 灯的高光那半, 同一条式子取平均
      #endif
    }
  #endif
  #if defined( SDC_GLASS ) && defined( SDC_INDOOR )
    reflectedLight.indirectDiffuse += sdcFastGam( diffuse ) * sdcAmbUp * 0.5 * sdcK;   // 同一个 pass 的 _Color × _EFT_Ambient (和贴图无关的一层)。_EFT_Ambient 的值没核到, 用朝上环境光的一半代替 (推断, 按画面定)
  #endif
  #ifdef SDC_INDOOR
    { float sdcL = dot( sdcAlb, vec3( 0.2126, 0.7152, 0.0722 ) ); reflectedLight.indirectDiffuse += sdcL * sdcL * sdcFloor; }
    #if defined( SDC_GLOSS ) && defined( USE_FOG )
      reflectedLight.indirectDiffuse += sdcGloss( sdcNw, normalize( vSdcFogRel ), sdcAlb, sdcSunE, sdcSkyL.xyz, sdcLitS, sdcLitD, sdcAmbUp * 1.5, sdcSkyM, sdcAmbUp * 0.45, sdcVis * sdcVis );
    #endif
  #endif
  #ifdef USE_EMISSIVEMAP
    totalEmissiveRadiance = sdcFastGam( totalEmissiveRadiance );
  #else
    totalEmissiveRadiance = sdcTodGam( totalEmissiveRadiance );
  #endif
  #ifdef SDC_LAMPS
    if ( toneMappingExposure > 1001.0 ) totalEmissiveRadiance /= toneMappingExposure - 1000.0;   // 屏幕、灯泡不跟着自动曝光一起放大 (离线端曝光上限 .9, 我们暗屋里到 5.5), 不然顶成一块纯白 (光影丙)
    totalEmissiveRadiance *= sdcGlow;   // 开局灭着的灯, 灯泡不发光
  #endif
}
// 室内图 (工厂 / 实验室, lampvolume.js 的 LampField): 底色 × 灯光 + 高光反射在 Gamma 空间相加, 再转线性 × 照度单位
#ifdef SDC_FIELD
else if ( sdcFK.z > 0.0 ) {
  vec3 sdcFG = normalize( gl_FrontFacing ? vSdcInNrm : - vSdcInNrm ), sdcNw = inverseTransformDirection( normal, viewMatrix ), sdcAlb = sdcFastGam( material.diffuseColor );
  #ifdef SDC_LEAF
    sdcAlb = mix( sdcAlb, ( sdcAlb * 0.82 + dot( sdcAlb, vec3( 0.3, 0.59, 0.11 ) ) * 0.18 ) * vec3( 0.82, 0.75, 0.70 ), sdcLeafK );
  #endif
  reflectedLight.directDiffuse *= 1.0 - max( sdcSunLeak, sdcSunFar );   // 室内图: 影子里掺的 25% 日光、阴影图管不到的远处都不算, 不然工厂连地下室都被照黄 (光影丙)
  sdcField( vSdcInPos + sdcFG * 0.32 ); sdcFS = max( vec3( 0.0 ), mix( vec3( dot( sdcFS, vec3( 0.3, 0.59, 0.11 ) ) ), sdcFS, 1.0 + 0.22 * sdcFx.w ) );   // 灯光颜色提浓一点
  vec3 sdcO = sdcAlb * sdcFS * sdcFE( sdcNw );
  #if defined( SDC_GLOSS ) && defined( USE_FOG )
    { vec3 sdcEs = sdcFastGam( reflectedLight.directDiffuse * PI / ( max( material.diffuseColor, vec3( 1e-4 ) ) * sdcFK.z ) ), sdcE0 = sdcFS * ( 0.25 + 0.5 * sdcFA ), sdcVd = normalize( vSdcFogRel ), sdcS0 = sdcFS, sdcD0 = sdcFD;
      // 就近反射 (画质 / 高 / 极致, sdcSkyL.w = 1): 朝反射方向走两米多再取一次灯光体积, 光滑的地面映出前面和头顶的亮处
      if ( sdcSkyL.w > 0.5 && sdcGlossP.z * sdcFx.x > 0.2 && sdcFG.y > 0.7 ) { vec3 sdcRf = reflect( sdcVd, sdcFG ); vec3 sdcRs = sdcFieldS( vSdcInPos + sdcFG * 0.35 + sdcRf * 2.4 ); sdcE0 = sdcRs * min( sdcRs, vec3( 2.0 ) ) * 0.55; }
      sdcO += sdcGloss( sdcNw, sdcVd, sdcAlb, sdcEs, sdcSkyL.xyz, sdcS0, sdcD0, sdcE0 * 1.1, sdcE0 * 0.8, sdcE0 * 0.45, 1.0 ); }
  #endif
  #if defined( USE_FOG ) && ! defined( SDC_LEAF )
    float sdcLen = length( vSdcFogRel ); if ( sdcFx.y > 0.0 && sdcLen > 8.0 ) {   // 空气里的光: 视线中段的灯光 × 走过的距离。灯多的地方远处发亮、带颜色, 暗处还是暗的
      sdcO += sdcFieldS( vSdcInPos - vSdcFogRel * 0.45 ) * ( sdcLen - 8.0 ) / ( sdcLen + 60.0 ) * 0.19 * sdcFx.y;
    }
  #endif
  totalEmissiveRadiance *= 2.4; reflectedLight.indirectDiffuse = sdcFastLin( sdcO ) * ( sdcFK.z * RECIPROCAL_PI );
}
#endif
#endif`;
const TOD_OUT = `
#if defined( TONE_MAPPING )
#define SDC_ENC
bool sdcEnc = true;   // 下面几条都直接写显示值, colorspace_fragment 不再编码
if ( abs( toneMappingExposure ) > 500.0 ) {
  #ifdef SDC_GAMMA_OUT
    vec3 sdcG = gl_FragColor.rgb;
  #else
    vec3 sdcG = sdcTodGam( gl_FragColor.rgb );
  #endif
  #ifdef USE_FOG
    { float sdcPh = max( 0.0, dot( normalize( vSdcFogRel ), sdcFogDir ) ); sdcPh *= sdcPh; sdcPh *= sdcPh; sdcG = mix( sdcG, sdcFogC + sdcFogSun * sdcPh, sdcTodFog( vSdcFogRel, cameraPosition.y, fogNear, fract( fogFar ), floor( fogFar ) * 0.1 ) ); }
  #endif
  sdcG *= abs( toneMappingExposure ) - 1000.0; gl_FragColor.rgb = toneMappingExposure > 0.0 ? sdcPopIt( sdcFastTod( sdcG ) ) : sdcPrism( sdcG );
} else {
#else
{
#endif`;

let installed = null;
export function installLightingPipeline(film) {
  const k = filmConstants({ ...FILM_DEFAULT, ...(film || {}) }), ks = filmConstants(FILM_SOFT);
  const key = JSON.stringify([k, ks]);
  if (installed === key) return k;
  const C = THREE.ShaderChunk;
  if (!installed) {
    C.fog_pars_vertex = '#ifdef USE_FOG\n\tvarying float vFogDepth;\n\tvarying vec3 vSdcFogRel;\n#endif';
    // 相机到顶点的世界向量 = transpose(mat3(viewMatrix)) × 视空间坐标 (所有标准材质在这里都有 mvPosition)
    C.fog_vertex = '#ifdef USE_FOG\n\tvFogDepth = - mvPosition.z;\n\tvSdcFogRel = mvPosition.xyz * mat3( viewMatrix );\n#endif';
    C.fog_pars_fragment = '#ifdef USE_FOG\n\tuniform vec3 sdcFogSun; uniform vec3 sdcFogDir; uniform vec3 sdcFogC;\n\tuniform vec3 fogColor;\n\tvarying float vFogDepth;\n\tvarying vec3 vSdcFogRel;\n\tuniform float fogNear;\n\tuniform float fogFar;\n#endif';
    C.fog_fragment = '';
    C.tonemapping_fragment = TOD_OUT + FOG_GLSL + '\n#if defined( TONE_MAPPING )\n\t{ vec3 sdcQ = sqrt( max( gl_FragColor.rgb, vec3( 0.0 ) ) * abs( toneMappingExposure ) ); gl_FragColor.rgb = toneMappingExposure > 0.0 ? sdcPopIt( sdcFastSoft( sdcQ ) ) : sdcFastOrig( sdcQ ); }\n#endif\n}';
    C.project_vertex += '\n#ifdef SDC_LAYERS\n\t{ float sdcLy = sdcLayer(); if ( sdcLy > 0.0 ) gl_Position.z += sdcLy * ( sdcLayerK.y * gl_Position.z - sdcLayerK.x * gl_Position.w ); }   // 贴着的面: 外面那层往镜头挪几格深度 (tools/mark_layers.mjs)\n#endif';
    C.colorspace_fragment = '#ifdef SDC_ENC\n\tif ( ! sdcEnc )\n#endif\n' + C.colorspace_fragment;
    C.lights_fragment_end += TOD_LIGHTS;
    C.sdc_filmic = '';
  }
  const stub = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  const base = C.tonemapping_pars_fragment.split('// sdc-filmic')[0].replace(stub, '');
  C.tonemapping_pars_fragment = base + '// sdc-filmic\n' + filmGLSL(k, ks) + GAMMA_GLSL + FAST_GLSL + PRISM_GLSL + TOD_FOG_FN + '\nvec3 CustomToneMapping( vec3 color ) { return sdcFilmic( color * abs( toneMappingExposure ), step( 0.0, toneMappingExposure ) ); }';
  C.sdc_filmic = filmGLSL(k, ks);
  installed = key;
  return k;
}

// UE 高度雾对象: 用 THREE.Fog 的 near/far 传两个参数 (见 FOG_GLSL)
export class HeightFog extends THREE.Fog {
  constructor(cfg = {}) {
    super(0xffffff, 0, 1);
    this.cfg = cfg;
    // UE: 编辑器里的密度 / 衰减是 ×1000 的 (FExponentialHeightFogSceneInfo 除以 1000), 单位 1/厘米 → 换成 1/米
    this.density = (cfg.density ?? 0.02) / 1000 * 100;
    this.falloff = (cfg.heightFalloff ?? 0.2) / 1000 * 100;
    this.height = cfg.height ?? 0;
    this.far = this.falloff;
    const L = cfg.inscatteringLuminance || [0.447, 0.638, 1.0], A = cfg.skyAmbient || [0, 0, 0];
    // 雾色 = 内散射亮度 + 天空大气环境贡献 (SkyAtmosphereAmbientContributionColorScale 默认白)
    this.color.setRGB(L[0] + A[0], L[1] + A[1], L[2] + A[2], THREE.LinearSRGBColorSpace);
  }
  update(eyeY) {
    // ExponentialFogParameters.x = Density · 2^(-Falloff · (观察点高度 - 雾高度)), 观察点高度上限 = 雾高度 + 65536/Falloff·... (此处用相机)
    this.near = this.density * Math.pow(2, -this.falloff * (eyeY - this.height));
    this.far = Math.max(1e-6, this.falloff);
  }
}

// 自动曝光的第二条读数路 (2026-12-23, analysis/perf/online/fps_exposure.md): Chromium 148 起显卡排队时 getBufferSubData 会让主线程干等几十毫秒, 每秒四次。
// 这里不读像素: 64×36 小图在显卡上算出平均值, 编成 12 位, 每位画一次、配一个遮挡查询 (那一位是 0 就 discard), 查询好了才取, 没好下一帧再问, 从不等。
// 不用 uniform 也不查位置 (问位置要和显卡进程来回一趟, 一样会等): 采样器和 uniform 块默认就在 0 号, 风格 / 第几位用 gl_VertexID 传。
const EQ_VS = '#version 300 es\nflat out highp int k; void main() { int i = gl_VertexID % 3; k = gl_VertexID / 3; gl_Position = vec4(i == 1 ? 3.0 : -1.0, i == 2 ? 3.0 : -1.0, 0.0, 1.0); }';
export const EQ_FS = '#version 300 es\nprecision highp float; precision highp int; uniform highp sampler2D s; flat in highp int k; out vec4 o; vec3 at8(int x, int y) { return floor(texelFetch(s, ivec2(x, y), 0).rgb * 255.0 + 0.5); }\n';
// 平均值的对数 (−20…8) 编成 12 位, 一格 0.007 档 = 0.5%, 误差最多一半
// RGBA8 每通道只存 4 位，相邻码值相差 17。避免高字节偏 1 就把测光放大 3.36 倍。
export const EQ_OUT = ' int v = int(clamp((l + 20.0) / 28.0, 0.0, 1.0) * 4095.0 + 0.5); o = vec4(float(v & 15), float((v >> 4) & 15), float(v >> 8), 15.0) / 15.0; }';
export const EQ_INV = 'layout(std140) uniform Lut { highp vec4 t[514]; }; vec2 at(int i) { vec4 v = t[k * 257 + (i >> 1)]; return (i & 1) == 0 ? v.xy : v.zw; }\nfloat inv(float y) { vec2 a = at(0), b = at(512); if (y <= a.x) return a.y; if (y >= b.x) return b.y; int lo = 0, hi = 512; for (int j = 0; j < 9; j++) { int m = (lo + hi) >> 1; if (at(m).x < y) lo = m; else hi = m; } a = at(lo); b = at(hi); return a.y + (b.y - a.y) * (y - a.x) / max(1e-9, b.x - a.x); }\n';
const EQ_BIT = EQ_FS + 'void main() { ivec3 c = ivec3(at8(0, 0) / 17.0 + 0.5); int v = c.r + (c.g << 4) + (c.b << 8); if (((v >> k) & 1) == 0) discard; o = vec4(1.0); }';
const eqQuery = { bad: false, hits: 0 };   // 整个网页记着: 这台机器卡过几次、着色器编不过就别再试
export class ExposureQuery {
  // passes: 每一趟的片元着色器, 最后一趟输出 1×1 的 12 位数; luts: [原版, 柔和] 反查表
  constructor(renderer, gl, passes, luts) {
    this.r = renderer; this.gl = gl; this.ready = this.failed = false; this.src = [...passes, EQ_BIT]; this.progs = []; this.job = null; this.vp = new THREE.Vector4();
    this.par = gl.getExtension('KHR_parallel_shader_compile'); this.luts = luts;
  }
  // 一次只编一个, 编好了才问结果; 全部好了才建贴图
  step(deploying = false) {
    const gl = this.gl; if (this.ready || this.failed) return;
    if (gl.isContextLost()) { this.failed = true; return; }
    if (this.job) {
      const P = this.job.P;
      if (this.par ? !gl.getProgramParameter(P, this.par.COMPLETION_STATUS_KHR) : !deploying && this.job.n < 60) {
        if (++this.job.n > 600) this.failed = true;
        return;
      }
      if (!gl.getProgramParameter(P, gl.LINK_STATUS)) { this.failed = true; if (!gl.isContextLost()) { eqQuery.bad = true; console.warn('曝光查询的着色器没编成，用旧读法', gl.getProgramInfoLog(P), gl.getShaderInfoLog(this.job.f)); } }
      for (const h of [this.job.v, this.job.f]) { gl.detachShader(P, h); gl.deleteShader(h); } this.job = null; if (this.failed) return;
    }
    if (this.progs.length < this.src.length) {
      const P = gl.createProgram(), sh = (t, c) => { const h = gl.createShader(t); gl.shaderSource(h, c); gl.compileShader(h); gl.attachShader(P, h); return h; };
      this.job = { P, v: sh(gl.VERTEX_SHADER, EQ_VS), f: sh(gl.FRAGMENT_SHADER, this.src[this.progs.length]), n: 0 }; gl.linkProgram(P); this.progs.push(P); return;
    }
    this.build(); this.ready = true;
  }
  build() {
    const gl = this.gl, st = this.r.state, n = this.src.length - 2; this.tex = []; this.fbo = [];
    // 0 = 缩小的画面, 1…n = 中间结果 (64×36), n+1 = 那个数 (1×1), n+2 = 画查询用的 (1×1, 内容没人看)
    for (let i = 0; i <= n + 2; i++) {
      const t = gl.createTexture(), f = gl.createFramebuffer(), big = i <= n; st.activeTexture(gl.TEXTURE0); st.bindTexture(gl.TEXTURE_2D, t, gl.TEXTURE0); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, big ? 64 : 1, big ? 36 : 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); this.tex.push(t); this.fbo.push(f);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const d = new Float32Array(514 * 4); this.luts.forEach((L, r) => { for (let i = 0; i < 514; i++) d.set(L[Math.min(i, 512)], r * 1028 + i * 2); });
    this.ubo = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo); gl.bufferData(gl.UNIFORM_BUFFER, d, gl.STATIC_DRAW); gl.bindBuffer(gl.UNIFORM_BUFFER, null);
    this.vao = gl.createVertexArray(); this.q = Array.from({ length: 12 }, () => gl.createQuery());
  }
  // 画完一帧之后: 缩小、算、发 12 个查询。Three 记着的状态都经它自己的接口改, 它没露出来的 (VAO) 读出来再放回去; 帧缓冲和旧读法一样收尾到画布
  draw(fb, W, H, soft) {
    const gl = this.gl, st = this.r.state, n = this.src.length - 2, vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING), pass = (P, i, w, h) => { gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[i]); st.viewport(this.vp.set(0, 0, w, h)); st.bindTexture(gl.TEXTURE_2D, this.tex[i - 1], gl.TEXTURE0); st.useProgram(P); };
    st.setScissorTest(false); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbo[0]); gl.blitFramebuffer(0, 0, W, H, 0, 0, 64, 36, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    st.setBlending(THREE.NoBlending); for (const c of [gl.CULL_FACE, gl.DEPTH_TEST, gl.STENCIL_TEST]) st.disable(c); st.buffers.color.setMask(true); gl.bindVertexArray(this.vao); gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.ubo);
    // 数据贴图的中间值也按字节存储，不能让颜色抖动改变数字。
    const dither = gl.isEnabled(gl.DITHER);
    if (dither) gl.disable(gl.DITHER);
    for (let i = 0; i <= n; i++) { pass(this.progs[i], i + 1, i < n ? 64 : 1, i < n ? 36 : 1); gl.drawArrays(gl.TRIANGLES, i ? 0 : soft ? 3 : 0, 3); }
    if (dither) gl.enable(gl.DITHER);
    pass(this.progs[n + 1], n + 2, 1, 1); for (let i = 0; i < 12; i++) { gl.beginQuery(gl.ANY_SAMPLES_PASSED, this.q[i]); gl.drawArrays(gl.TRIANGLES, i * 3, 3); gl.endQuery(gl.ANY_SAMPLES_PASSED); }
    gl.bindVertexArray(vao); gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, null); gl.bindFramebuffer(gl.FRAMEBUFFER, null); st.viewport(this.r.getCurrentViewport(this.vp)); st.setScissorTest(this.r.getScissorTest());
  }
  // 平均值 (× 曝光之后的), 没好返回 null。先问最后一个: 前面的一般都已经好了
  result() {
    const gl = this.gl; for (let i = 11; i >= 0; i--) if (!gl.getQueryParameter(this.q[i], gl.QUERY_RESULT_AVAILABLE)) return null;
    let v = 0; for (let i = 0; i < 12; i++) if (gl.getQueryParameter(this.q[i], gl.QUERY_RESULT)) v |= 1 << i; return 2 ** (v / 4095 * 28 - 20);
  }
  dispose() {
    const gl = this.gl;
    if (this.job) {
      // ANGLE 并行链接被中途取消时，后台仍可能查询已删除的程序。仅在退出中途链接时收尾。
      if (this.par && !gl.isContextLost() && !this.failed) gl.getProgramParameter(this.job.P, gl.LINK_STATUS);
      gl.deleteShader(this.job.v); gl.deleteShader(this.job.f); this.job = null;
    }
    for (const p of this.progs) gl.deleteProgram(p);
    this.progs.length = 0;
    if (this.ready) { this.tex.forEach(t => gl.deleteTexture(t)); this.fbo.forEach(f => gl.deleteFramebuffer(f)); this.q.forEach(q => gl.deleteQuery(q)); gl.deleteBuffer(this.ubo); gl.deleteVertexArray(this.vao); } this.ready = false; this.failed = true;
  }
}

// UE 直方图自动曝光的移动端做法: 每 0.1 s 把画面缩到 64×36, PBO 异步读回 (不卡 GPU),
// 反推色调映射前的亮度, 取 10–90% 的对数平均 → EV100 = log2(L·100/12.5), 夹在关卡范围, 加补偿, 按升 / 降速度过渡。
export class AutoExposure {
  constructor(renderer, cfg = {}, film) {
    this.renderer = renderer; this.k = filmConstants({ ...FILM_DEFAULT, ...(film || {}) });
    this.configure(cfg); this.ev = null; this.target = null; this.pending = null; this.age = 0; this.w = 64; this.h = 36;
    this.enabled = true; this.fixedEV = null; this.every = .25; this.lag = 3;
    // 显示值 → 场景值 反查表 (灰阶)
    this.floor = 1e-6; this.q = null; this.trusted = this.slow = false; this.calm = 0; let f = null; try { f = globalThis.localStorage?.getItem('sdc_exq'); } catch { /* 隐私模式 */ } this.mode = f === '0' || f === '1' ? f : ''; this.hits = this.mode === '1' ? 2 : this.mode ? 0 : eqQuery.hits; if (this.hits > 1) this.every = 2;   // sdc_exq: '0' = 一直用旧读法, '1' = 不等卡过就换
    this.soft = true; this.biasOffset = SOFT_STYLE.exposureBias; const ks = filmConstants(FILM_SOFT);
    const g2l = y => y <= .04045 ? y / 12.92 : ((y + .055) / 1.055) ** 2.4, lut = k => { const t = []; let m = 0; for (let i = 0; i <= 512; i++) { const x = Math.pow(2, -14 + i * 22 / 512); t.push([m = Math.max(m, g2l(fastGray(Math.sqrt(x), k))), x]); } return t; };   // 反查表和着色器同一条曲线
    this.luts = { original: lut(FAST.orig), soft: lut(FAST.soft) }; this.lut = this.luts.soft;
  }
  configure(cfg) {
    this.cfg = { minEV100: cfg.minEV100 ?? -10, maxEV100: cfg.maxEV100 ?? 20, bias: cfg.bias ?? 1, speedUp: cfg.speedUp ?? 3, speedDown: cfg.speedDown ?? 1,
      lowPercent: cfg.lowPercent ?? 10, highPercent: cfg.highPercent ?? 90 };
  }
  exposureFor(ev) { return Math.pow(2, this.cfg.bias + (this.biasOffset || 0)) / (1.2 * Math.pow(2, ev)); }
  setStyle(soft, biasOffset) { this.soft = !!soft; this.biasOffset = biasOffset || 0; this.lut = soft ? this.luts.soft : this.luts.original; }
  invert(y) {
    const t = this.lut; if (y <= t[0][0]) return t[0][1]; if (y >= t[t.length - 1][0]) return t[t.length - 1][1];
    let lo = 0, hi = t.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m][0] < y) lo = m; else hi = m; }
    const a = t[lo], b = t[hi], f = (y - a[0]) / Math.max(1e-9, b[0] - a[0]); return a[1] + (b[1] - a[1]) * f;
  }
  ensureGL() {
    if (this.gl) return true;
    const gl = this.renderer.getContext(); if (!(gl instanceof WebGL2RenderingContext)) return false;
    this.gl = gl; this.fbo = gl.createFramebuffer(); this.rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, this.w, this.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.rb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.pbo = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, this.w * this.h * 4, gl.STREAM_READ); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.pixels = new Uint8Array(this.w * this.h * 4);
    return true;
  }
  // 遮挡查询用的几趟: 反查 + 取对数, 存成 (第几格, 格内位置) → 每行数一遍每格几个 → 去掉头尾求平均。64 格, 格内再分 255 份, 平均值几乎没有误差
  passes() {
    const N = this.w * this.h, a = Math.floor(N * this.cfg.lowPercent / 100), b = Math.max(a + 1, Math.ceil(N * this.cfg.highPercent / 100));
    return [EQ_FS + EQ_INV + 'float g(float c) { return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }\nvoid main() { vec3 c = texelFetch(s, ivec2(gl_FragCoord.xy), 0).rgb; float u = clamp((log2(max(inv(min(0.2126 * g(c.r) + 0.7152 * g(c.g) + 0.0722 * g(c.b), 0.999)), 1e-9)) + 14.0) / 22.0, 0.0, 1.0) * 64.0, b = min(63.0, floor(u)); o = vec4(b / 255.0, min(1.0, u - b), 0.0, 1.0); }',
      EQ_FS + 'void main() { int n = 0, f = 0, b = int(gl_FragCoord.x), y = int(gl_FragCoord.y); for (int x = 0; x < 64; x++) { vec3 v = at8(x, y); if (int(v.r) == b) { n++; f += int(v.g); } } o = vec4(float(n), float(f & 255), float(f >> 8), 255.0) / 255.0; }',
      EQ_FS + `void main() { float sum = 0.0; int c = 0; for (int b = 0; b < 64; b++) { int n = 0, f = 0; for (int y = 0; y < 36; y++) { vec3 v = at8(b, y); n += int(v.r); f += int(v.g) + int(v.b) * 256; } int m = min(c + n, ${b}) - max(c, ${a}); if (m > 0) sum += float(m) * (float(b) + float(f) / float(n) / 255.0); c += n; } float l = sum / ${b - a}.0 / 64.0 * 22.0 - 14.0;` + EQ_OUT];
  }
  // 平板的桌面模式也走这里。把查询着色器的编译和首次两路校准放在部署页，
  // 不等玩家转身时发生两次 GPU 同步卡顿。仍然要同帧比对通过才停用像素读回。
  async prepareQuery() {
    if (!MOBILE || !this.enabled || this.mode === '0' || eqQuery.bad || this.slow ||
        this.fixedEV != null || this.fixedE != null || this.renderer.getRenderTarget?.() ||
        !this.ensureGL() || this.gl.isContextLost()) return;
    const q = this.q ||= new ExposureQuery(this.renderer, this.gl, this.passes(), [this.luts.original, this.luts.soft]);
    const end = performance.now() + 400;
    while (this.q === q && !q.ready && !q.failed && performance.now() < end) {
      q.step(true);
      if (q.job) await new Promise(resolve => setTimeout(resolve, 5));
    }
    if (this.q !== q) return;
    if (q.failed) { this.giveUp('预编译'); return; }
    if (q.ready) this.age = this.gap();
  }
  async settleQuery() {
    if (!MOBILE || !this.pending?.q || this.trusted) return;
    const end = performance.now() + 300;
    while (this.pending && performance.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 5));
      this.poll();
    }
  }
  // 隔多久量一次: 还没有读数、或换成遮挡查询以后 0.25 秒; 旧读法卡过就 2 秒
  gap() { return this.measured == null || this.q?.ready && !this.dark ? Math.min(.25, this.every) : this.every; }
  // 旧读法这一次等了多久。4 毫秒以上算卡: 先放慢, 卡满两次换遮挡查询; 只卡过一次、后面连着 3 次都顺, 当是碰巧, 放回 0.25 秒
  timed(ms) {
    if (this.mode === '0' || this.slow || this.q) return;
    if (ms >= 4) { this.hits++; eqQuery.hits = Math.max(eqQuery.hits, this.hits); this.every = 2; this.calm = 0; } else if (this.hits === 1 && ++this.calm >= 3) this.every = .25;
  }
  // 遮挡查询用不了: 本局一直 2 秒读一次
  giveUp(why) { console.warn('曝光查询不用了: ' + why); this.q?.dispose(); this.q = null; this.slow = true; this.trusted = false; this.every = 2; if (this.pending) { if (this.pending.sync) this.gl.deleteSync(this.pending.sync); this.pending = null; } }
  // 画完一帧 (渲染到屏幕) 之后调用
  sample() {
    if (!this.enabled || this.fixedEV != null || this.fixedE != null || this.pending || this.age < this.gap() || !this.ensureGL() || this.gl.isContextLost()) return;
    const gl = this.gl, S = this.source, W = S?.w ?? gl.drawingBufferWidth, H = S?.h ?? gl.drawingBufferHeight;   // source {fb, w, h}: 受击画面开着时量没加效果的离屏图 (hiteffects.js)
    const q = this.q?.ready ? this.q : null; if (q) { q.draw(S?.fb ?? null, W, H, this.soft); if (this.trusted) { this.pending = { q, exposure: Math.abs(this.renderer.toneMappingExposure), lut: this.lut }; this.age = 0; this.wait = 0; return; } }   // 还没信它: 同一帧两种都量, poll 里比
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, S?.fb ?? null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbo);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, this.w, this.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) { this.age = 0; return; }
    this.pending = { q, sync, exposure: Math.abs(this.renderer.toneMappingExposure), lut: this.lut };
    gl.flush(); this.age = 0; this.wait = this.lag;
  }
  poll() {
    if (this.gl?.isContextLost()) { this.dispose(); return; }
    if (this.hits > 1 && !this.q && !this.slow && this.gl) { if (eqQuery.bad) this.slow = true; else this.q = new ExposureQuery(this.renderer, this.gl, this.passes(), [this.luts.original, this.luts.soft]); }
    if (this.q && !this.q.ready) { this.q.step(); if (this.q.failed) this.giveUp('着色器'); }
    const p = this.pending; if (!p || this.wait-- > 0) return; this.wait = p.sync ? 1 : 0; const gl = this.gl;
    seg.at(8); let v = null, got = true;   // 这一段单独记成「曝光读回」(perfseg.js 第 19 项), 以前混在「解析」里
    if (p.q && (v = p.q.result()) == null) { got = false; if (this.age > 5) this.giveUp('查询一直没结果'); }
    if (got && p.sync) {
      const t = performance.now(), st = gl.clientWaitSync(p.sync, 0, 0); got = st === gl.ALREADY_SIGNALED || st === gl.CONDITION_SATISFIED;
      if (!got && (st === gl.WAIT_FAILED || this.age > 5)) { this.giveUp('读回超时'); seg.at(19); return; }
      if (got) { gl.deleteSync(p.sync); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pixels); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); this.timed(performance.now() - t); }
    }
    seg.at(19); if (!got) return; this.pending = null;
    // 风格切换前采的画面不能用新反查表解释，尤其不能据此判定显卡读法不可靠。
    if (p.lut && p.lut !== this.lut) { this.age = this.every; return; }
    const byQ = v == null ? null : Math.max(this.floor, v / p.exposure), m = p.sync ? this.average(p.exposure) : byQ;
    // 先除以采样帧曝光再比较。突变超过一档时保留旧目标，下一帧用同一画面复核两路。
    // 真实进出门只多等一次异步读回，稳定画面仍只发查询。
    if (!p.sync && (!Number.isFinite(m) || m <= this.floor || this.isJump(m))) {
      this.trusted = false;
      this.age = this.gap();
      return;
    }
    if (!Number.isFinite(m) || m <= 0) return;
    if (p.sync && byQ != null) {
      this.dark = m <= this.floor * 1.01;
      this.checked = [m, byQ];
      if (!this.dark) {
        if (!Number.isFinite(byQ) || Math.abs(byQ / m - 1) > .05) this.giveUp('和旧读法差太多 ' + m + ' / ' + byQ);
        else { this.trusted = true; this.every = .25; }
      }
    }
    this.accept(m, !!p.sync && byQ != null && this.trusted);
  }
  isJump(m) { return this.measured != null && (m > 2 * this.measured || m < .5 * this.measured); }
  // 读回来的 64×36 像素 → 10–90% 的对数平均亮度
  average(exposure) {
    const px = this.pixels, logs = new Float32Array(this.w * this.h), lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const y = 0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]);
      logs[j] = Math.log2(Math.max(1e-6, this.invert(Math.min(y, 0.999)) / exposure));
    }
    logs.sort();
    const a = Math.floor(logs.length * this.cfg.lowPercent / 100), b = Math.max(a + 1, Math.ceil(logs.length * this.cfg.highPercent / 100));
    let s = 0; for (let i = a; i < b; i++) s += logs[i];
    return Math.pow(2, s / (b - a));
  }
  accept(avg) {
    this.measured = avg;
    this.target = Math.min(this.cfg.maxEV100, Math.max(this.cfg.minEV100, Math.log2(avg * 100 / 12.5)));
    if (this.ev == null) this.ev = this.target;
  }
  update(dt) {
    this.age += dt; this.poll();
    if (this.fixedEV != null) this.ev = this.fixedEV;
    else if (this.target != null && this.ev != null) {
      // 目标曝光比当前大 (画面要变亮, EV 变小) 用 SpeedUp, 反之 SpeedDown; 差 1.5 EV 以内指数逼近, 更远线性
      const d = this.target - this.ev, speed = d < 0 ? this.cfg.speedUp : this.cfg.speedDown, dist = 1.5;
      if (Math.abs(d) > dist) this.ev += Math.sign(d) * Math.min(Math.abs(d) - dist, speed * dt * 2) || 0;
      const d2 = this.target - this.ev; this.ev += d2 * (1 - Math.pow(2, -dt * speed));
    }
    const ev = this.ev ?? 10;
    const e = this.exposureFor(ev); this.renderer.toneMappingExposure = this.soft ? e : -e; exposureUniform.value = e; styleUniforms.soft.value = this.soft ? 1 : 0;
    return e;
  }
  dispose() { const gl = this.gl; if (!gl) return; if (this.pending?.sync) gl.deleteSync(this.pending.sync); this.pending = null; this.q?.dispose(); this.q = null; this.trusted = false; gl.deleteFramebuffer(this.fbo); gl.deleteRenderbuffer(this.rb); gl.deleteBuffer(this.pbo); this.gl = null; }
}

// 天空穹顶: Lite 的半球鱼眼天空贴图 (UV = 0.5 + UE 方向 xy, 等距), 亮度 = sRGB 解码 × 标定系数 (cd/m²), 同样叠雾、色调映射
export function skyMaterial(tex, cfg, fog) {
  const rot = THREE.MathUtils.degToRad(cfg.rotate || 0);
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, toneMapped: false, fog: false,
    uniforms: { skyTex: { value: tex }, skyScale: { value: cfg.scale || 1 }, skyHorizon: { value: cfg.horizon || 0.87 }, skyRot: { value: new THREE.Vector2(Math.cos(rot), Math.sin(rot)) },
      exposure: exposureUniform, styleSoft: styleUniforms.soft, fogP: { value: new THREE.Vector3() }, fogC: { value: new THREE.Color() } },
    vertexShader: 'varying vec3 vDir; varying vec3 vRel; void main(){ vDir = position; vec4 mv = modelViewMatrix * vec4(position,1.0); vRel = mv.xyz * mat3(viewMatrix); gl_Position = projectionMatrix * mv; }',
    fragmentShader: `uniform sampler2D skyTex; uniform float skyScale; uniform float skyHorizon; uniform vec2 skyRot; uniform float exposure; uniform float styleSoft; uniform vec3 fogP; uniform vec3 fogC;
      varying vec3 vDir; varying vec3 vRel;
      ${THREE.ShaderChunk.sdc_filmic || ''}
      void main(){
        vec3 d = normalize(vDir);
        // Three (x, 上, z) → UE (x, y=Three z, 上); 立交桥借用海关穹顶时绕竖轴转到本图太阳方位
        vec2 ue = vec2(d.x, d.z); ue = vec2(ue.x * skyRot.x + ue.y * skyRot.y, -ue.x * skyRot.y + ue.y * skyRot.x);
        float elev = asin(clamp(d.y, -1.0, 1.0));
        float r = skyHorizon * (1.0 - elev / 1.5707963);
        vec2 uv = 0.5 + 0.5 * r * (length(ue) > 1e-5 ? normalize(ue) : vec2(0.0));
        vec3 c = texture2D(skyTex, clamp(uv, 0.0, 1.0)).rgb;
        c = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)) * skyScale;
        float fall = max(-127.0, fogP.y * vRel.y);
        float line = abs(fall) > 0.01 ? (1.0 - exp2(-fall)) / fall : (0.6931472 - 0.2402265 * fall);
        float keep = clamp(exp2(-fogP.x * line * length(vRel)), 0.0, 1.0);
        c = c * keep + fogC * (1.0 - keep);
        gl_FragColor = vec4(sdcFilmic(c * exposure, styleSoft), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}
