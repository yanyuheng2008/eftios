// gloss.js - 高光和反射 (光影第三版)。离线端 p0/Reflective 材质的 _SpecVals / _SpecColor / _ReflectColor 参数一直在 materials.json 里, 以前没用上, 所有东西都像纸糊的。
// 高光贴图 (_SpecMap) 没导出 (一张图要多几百 MB): 用材质类别 × 原版参数 × 底色亮度代替 —— 混凝土 / 砖 / 土 / 布基本不亮, 油漆铁皮 / 瓷砖 / 塑料 / 车漆亮。
// 不多采贴图: 太阳高光用已经算好的 (含阴影) 太阳光, 灯的高光用灯光体积里的来光方向, 环境反射用天空 / 地平线 / 地面三色按反射方向混, 都是算式。着色器在 lightingpipe.js 的 sdcGloss。
// uniform sdcGlossP = [高光强度, 高光集中度 (指数), 反射强度, 只用在电脑和画质档: 0]
import * as THREE from '../lib/three.module.js';
import { GLOSS_GLSL } from './lightingpipe.js';

// [名字, 光滑度 0–1, 反射倍数]。按顺序匹配第一条; 名字来自离线端材质名
const CLASS = [
  [/glass|window|mirror|display|monitor|screen/i, .95, 1.4], [/puddle|water|ice/i, .95, 1.5],
  [/cloth|fabric|carpet|rug|curtain|cardboard|paper|moss|grass|leaf|leaves|bark|foliage|tree|bush|soil|dirt|mud|sand|gravel|ground|terrain|snow|rubble|debris|trash|garbage_paper|sofa|mattress|bag|tent|rope/i, .05, .15],
  [/brick|plaster|stucco|asphalt|road|rough|concret|cement|conrete|stone|rock|wall(?!_?tile)/i, .22, .35],
  [/rust/i, .3, .5], [/car|vehicle|truck|suv|bus|van|uaz|kamaz|bmp|btr|tank(?!_top)/i, .8, 1.1],
  [/tile|ceramic|marble|linoleum|parquet|laminat|epoxy|floor|granite|porcelain|toilet|sink/i, .78, 1],
  [/chrome|steel|alumin|inox|stainless|clean/i, .85, 1.3], [/metal|iron|pipe|barrel|container|door|locker|rail|vent|duct|machine|generator|weapon|gun/i, .6, .85],
  [/plastic|rubber|paint|polymer|furniture|desk|table|chair|cabinet/i, .55, .7], [/wood|plank|board|pallet|crate/i, .3, .4],
];
// 车的外壳材质多半按车型起名, 上面那条「car / vehicle」认不出来, 原来当成普通哑光，Sand_Cruiser 还因为 Sand 被当成沙子 (只给 exact 的图用, 见 meshworld.js)
const CAR = /cruiser|cruze_(hull|police)|cruze_police|logan_outdoor|octavia_exterior|caravelle_vnesh|solaris_body|encashment_ext|acar_patrol_uv|class_body|hyundai_d|legacy_body|exterior_diffuse|uaz_ext|bmw5_e34_part|ural_cabin|gazel(_next)?_(hull|van|kuzov)|kabina_ext|kamaz_5490_cabine|paz_(civil|police)_part|man_(front|back)/i;
const m3 = c => c ? Math.max(c[0], c[1], c[2]) : 0, clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// 离线端材质记录 → [高光, 指数, 反射, 0]; 不该亮的返回 null (不挂着色器分支, 不花钱)
export function glossOf(name, u, exact = false) {
  if (!u || !/^p0\/|^Standard|^Global Fog\/Transparent|^Custom\/Vert Paint/.test(u.shader || '') || /Cutout/.test(u.shader)) return null;
  const k = exact && CAR.test(name) && CLASS.find(c => c[0].test('car')) || CLASS.find(c => c[0].test(name)) || [0, .4, .55], c = u.colors || {}, f = u.floats || {}, spec = clamp((c._SpecVals?.[0] ?? 1) * (m3(c._SpecColor) || .5), .15, 1.3), refl = clamp(m3(c._ReflectColor) || .2, .05, 1);
  const s = k[1], S = s * s * spec * 1.5, R = s * s * k[2] * (.45 + .55 * refl) * 1.1; if (S < .03 && R < .03) return null;
  return [S, 6 + 90 * s ** 2.2, R, 0];
}
export function applyGloss(mat, p) {
  if (!p || mat.userData.sdcGloss) return mat; const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey.bind(mat), u = { sdcGlossP: { value: new THREE.Vector4(...p) } }; mat.userData.sdcGloss = u.sdcGlossP.value;
  mat.onBeforeCompile = (sh, r) => { prev?.(sh, r); Object.assign(sh.uniforms, u); sh.fragmentShader = '#define SDC_GLOSS\nuniform vec4 sdcGlossP;\n' + GLOSS_GLSL + '\n' + sh.fragmentShader; };
  mat.customProgramCacheKey = () => key() + '|gl'; return mat;
}
