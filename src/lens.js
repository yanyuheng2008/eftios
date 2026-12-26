// lens.js - 四副彩色镜片 (Dundukk 橙 / 雷硼绿 / M Frame 橙 / 圆框绿)。离线端的镜片底色很暗, 颜色靠反射图 × _ReflectColor 和高光 _SpecColor; 我们的漫反射材质两样都没有, 画出来是一块黑。
// 只给这四种材质换成带高光和反射图的; 数值和反射图 = tools/export_lens_cube.py。高光有多散 (shininess) 原着色器没有反汇编, 按画面定
import * as THREE from '../lib/three.module.js';
const LENS = {   // [反射色 × 贴图不透明度 (线性), 高光色 _SpecColor (sRGB)]
  sport_arena_bp_01: [[.5042, .017, .5042], [1, 0, 0]], aviator_glass_arena_bp_01: [[.0319, .0172, 0], [.915, .885, .203]],
  m_frame_glass_arena_bp_01: [[.0755, .0102, .004], [.914, .362, .204]], round_arena_bp_01: [[.0116, .0231, .0063], [.264, .264, .264]],
};
const SHINE = 18, cubes = new Map(); let sheet = null;
const load = url => sheet ??= new Promise((ok, no) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => ok(i); i.onerror = no; i.src = url; });
// 染好色的反射图: 六个面横排的一张图, 乘上反射色 (最亮的通道拉到 1, 剩下的交给 reflectivity)
function tinted(key, color, top) {
  if (cubes.has(key)) return cubes.get(key); const faces = Array.from({ length: 6 }, () => { const c = document.createElement('canvas'); c.width = c.height = 64; return c; }), t = new THREE.CubeTexture(faces); t.colorSpace = THREE.SRGBColorSpace; cubes.set(key, t);
  t.userData.ready = load(new URL('../assets/items/lens_cube.jpg', import.meta.url).href).then(img => { const s = new THREE.Color().setRGB(...color.map(v => v / top)).getStyle(THREE.SRGBColorSpace); faces.forEach((c, i) => { const g = c.getContext('2d'); g.drawImage(img, i * 128, 0, 128, 128, 0, 0, 64, 64); g.globalCompositeOperation = 'multiply'; g.fillStyle = s; g.fillRect(0, 0, 64, 64); }); t.needsUpdate = true; }).catch(() => {});
  return t;
}
// lib = 物品模型 (ItemModels) 或人物 (Characters): 包住它的 material(名字)
export function hookLens(lib) {
  if (!lib?.material || lib.lensHooked) return; lib.lensHooked = true; const base = lib.material.bind(lib), made = new WeakMap();   // 原材质被放掉 (assetKeep.js) 时这份跟着走
  lib.material = (name, ...more) => {
    const m = base(name, ...more), key = Object.keys(LENS).find(k => name?.includes(k)); if (!key || !m) return m; if (made.has(m)) return made.get(m);
    const [reflect, spec] = LENS[key], top = Math.max(...reflect), p = new THREE.MeshPhongMaterial({ map: m.map, color: m.color, specular: new THREE.Color().setRGB(...spec, THREE.SRGBColorSpace), shininess: SHINE, envMap: tinted(key, reflect, top), combine: THREE.AddOperation, reflectivity: top });
    // 反射图是固定的一张, 不乘这一处的光夜里会自己发亮: 按照到镜片上的光收小
    p.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <envmap_fragment>', THREE.ShaderChunk.envmap_fragment.replace('outgoingLight += envColor.xyz', 'outgoingLight += clamp( dot( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3( 1.0 ) ) / max( dot( diffuseColor.rgb, vec3( 1.0 ) ), 1e-4 ), 0.0, 1.0 ) * envColor.xyz')); };
    p.name = m.name; made.set(m, p); return p;
  };
}
