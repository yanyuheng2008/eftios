// menuEnv.js - 主菜单背景: 原样重建 PC 版 EnvironmentUISceneFactory (level178) 这个小 3D 场景 (tools/export_pc_menu.py 导出):
//   相机在原点、垂直 FOV 59.75°; 3 段弧形全景网格贴 part1..4 (Standard 着色器, 反照率黑, 只有自发光 = 0.5 × 贴图);
//   EFT 标志贴片 (本作是 PvE, 用 mm_eftlogo_pve); 吊灯 patron_2 (灯头 / 灯丝发光 / 玻璃) + 4 盏点光源 (只照亮灯本身)。
// 没复刻: 吊灯刚体摆动 (这里用小幅单摆代替)、MultiFlare 镜头光晕 (用一个加色光点代替)、灰尘粒子、后期 LUT / 泛光。
// 画在共用的 WebGL 画布 #c 上, #menu 显示时每帧画, 不显示就自己停 (战局 / 仓库等界面接着用同一个渲染器)。
import * as THREE from '../lib/three.module.js';

// 另外两套是转生奖励 (tools/export_pc_menu.py --themes): 赛博 (level543: 全景 + 标志 + 一架无人机), 热线 (level690: 全景 + 标志 + 面具)。没复刻: 赛博的视频噪点层
export const MENU_THEMES = [{ name: '工厂', dir: 'env', level: 0 }, { name: '/ CyberTark /', dir: 'env-cyber', level: 2 }, { name: '塔科夫热线', dir: 'env-miami', level: 6 }];   // level = 转生几级解锁
let built, loop = 0, mode = 'menu', theme = () => 0, loading = -1;
// main.js 告诉这里现在该用哪一套 (设置 menuBg + 转生等级); 菜单开着时换了也会跟着换
export function bindMenuTheme(fn) { theme = fn; }
const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

async function build(renderer, which = 0) {
  const BASE = new URL('../assets/frontend/menu/' + MENU_THEMES[which].dir + '/', import.meta.url);
  const [info, bin] = await Promise.all([fetch(new URL('scene.json', BASE)).then(r => r.json()), fetch(new URL('meshes.bin', BASE)).then(r => r.arrayBuffer())]);
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x000000);
  const root = new THREE.Group(); root.scale.z = -1; scene.add(root);   // Unity 左手系 (+Z 向前) -> three.js 右手系: 根节点镜像 Z
  const loader = new THREE.TextureLoader(), tex = {};
  const T = f => tex[f] ??= (() => { const t = loader.load(new URL(f, BASE).href); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); return t; })();
  const geos = {};
  for (const m of info.meshes) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, m.position[0], m.position[1]), 3));
    if (m.normal) g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bin, m.normal[0], m.normal[1]), 3));
    if (m.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(bin, m.uv[0], m.uv[1]), 2));
    const total = m.groups.reduce((s, x) => s + x[1], 0), idx = new Uint32Array(total); let at = 0;
    m.groups.forEach(([off, n], i) => { idx.set(new Uint32Array(bin, off, n), at); g.addGroup(at, n, i); at += n; });
    g.setIndex(new THREE.BufferAttribute(idx, 1)); if (!m.normal) g.computeVertexNormals(); geos[m.name] = g;
  }
  const mats = {};
  const material = name => mats[name] ??= (() => {
    const m = info.materials[name] || {}, f = m.files || {}, c = m.colors || {};
    if (name.startsWith('part')) return new THREE.MeshBasicMaterial({ map: T(f._EmissionMap), color: lin(...(c._EmissionColor || [1, 1, 1]).slice(0, 3)), toneMapped: false });
    if (name === 'Escape_From') return new THREE.MeshBasicMaterial({ color: lin(...(c._Color || [1, 1, 1]).slice(0, 3)), transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    if (which && /^mm_/.test(name)) return new THREE.MeshBasicMaterial({ map: T(f._MainTex), color: lin(...(c._Color || [1, 1, 1]).slice(0, 3)), transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    if (which && f._MainTex) return new THREE.MeshStandardMaterial({ map: T(f._MainTex), roughness: 0.55, metalness: 0.3 });
    if (name.startsWith('mm_eftlogo')) return new THREE.MeshBasicMaterial({ map: T(f._MainTex), transparent: true, opacity: c._Color?.[3] ?? 1, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    if (name === 'glow') return new THREE.MeshBasicMaterial({ color: lin(1, 0.62, 0.3).multiplyScalar(3), toneMapped: false });   // _EmissionColor (62, 32, 12.8) HDR 灯丝
    // 玻璃 (Legacy Reflective, _Color 0.37 灰): 暗灰半透明 + 灯丝透出的暖光
    if (name === 'glass') return new THREE.MeshStandardMaterial({ map: T(f._MainTex), color: lin(...(c._Color || [1, 1, 1]).slice(0, 3)), emissive: lin(0.55, 0.3, 0.12), emissiveIntensity: 0.35, transparent: true, opacity: 0.32, roughness: 0.2, metalness: 0.1, depthWrite: false });
    return new THREE.MeshStandardMaterial({ map: f._MainTex ? T(f._MainTex) : null, color: lin(0.45, 0.45, 0.45), roughness: 0.6, metalness: 0.45 });
  })();
  const nodes = {}, logos = [], drone = new THREE.Group(); root.add(drone);
  for (const n of info.nodes) {
    const mesh = new THREE.Mesh(geos[n.mesh], n.materials.map(material));
    mesh.matrixAutoUpdate = false; mesh.matrix.fromArray(n.matrix); mesh.name = n.name;
    mesh.visible = n.name === 'decal_plane' ? false : n.name === 'decal_plane_pve' ? true : n.active;   // 本作只有 PvE 区域: 用 PvE 版标志
    if (which) { mesh.visible = !/panorama_noise|MiamiPVP/.test(n.path) && !(n.name === 'decal_plane' && /Cyberpunk/.test(n.path)); if (mesh.visible && /logo_decal|decal_plane|MaskContainer/.test(n.path)) logos.push(mesh); }
    (/Quadcopter/.test(n.path || '') ? drone : root).add(mesh); nodes[n.name] = mesh;
  }
  const lights = [];
  for (const l of info.lights) {
    const p = new THREE.PointLight(lin(...l.color), l.intensity * 0.35, l.range, 2);   // Unity 内置管线的点光衰减比 three.js 物理衰减平缓, 系数按画面调
    p.position.setFromMatrixPosition(new THREE.Matrix4().fromArray(l.matrix)); p.userData.base = p.intensity; p.name = l.name; root.add(p); lights.push(p);
  }
  scene.add(new THREE.AmbientLight(0xffffff, 0.08));
  // 吊灯: 绕灯线顶端 (网格最高点) 小幅单摆, 灯泡点光源和光点跟着走
  const bulb = nodes.bulb, bulbLight = lights.find(l => l.name === 'Point light_bulb');
  let swing = null;
  if (bulb) {
    const box = new THREE.Box3().setFromBufferAttribute(bulb.geometry.attributes.position).applyMatrix4(bulb.matrix);
    const pivot = new THREE.Group(); pivot.position.set((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2); root.add(pivot);
    const inv = new THREE.Matrix4().makeTranslation(-pivot.position.x, -pivot.position.y, -pivot.position.z);
    bulb.matrix.premultiply(inv); pivot.add(bulb);
    if (bulbLight) { bulbLight.position.applyMatrix4(inv); pivot.add(bulbLight); }
    const dot = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: lin(1, 0.62, 0.32), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }));
    dot.scale.setScalar(0.9); if (bulbLight) dot.position.copy(bulbLight.position); pivot.add(dot);
    swing = { pivot, dot };
  }
  const camera = new THREE.PerspectiveCamera(info.camera.fov, 16 / 9, info.camera.near, info.camera.far);   // 原点, 看 -Z (镜像后的 Unity +Z)
  return { which, scene, camera, nodes, lights, swing, bulbLight, info, logos, drone, dispose() { scene.traverse(o => { o.geometry?.dispose?.(); for (const m of [].concat(o.material || [])) m.dispose?.(); }); for (const t of Object.values(tex)) t.dispose(); } };
}
function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,220,170,.55)'); r.addColorStop(1, 'rgba(255,180,120,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// 'menu' = 主菜单 (显示 3D 标志贴片); 'side' = 选择阵营等后续界面 (界面自己有标志, 3D 标志淡出)
export function setMenuEnvMode(m) { mode = m; }
export async function startMenuEnv(renderer, host) {
  if (!renderer) return false;
  const want = theme();
  try { if (!built || built.which !== want && !loop) { const b = await build(renderer, want); built?.dispose(); built = b; } } catch (e) { console.warn('menu env', e); if (!want || !built) try { built = await build(renderer); } catch { built = null; return false; } }
  if (loop) return true;
  const t0 = performance.now(), size = new THREE.Vector2();
  let last = 0, logo = 1;
  const frame = now => {
    if (!host.classList.contains('show')) { loop = 0; return; }   // 离开主菜单就停, 渲染器交还给别的界面 / 战局
    loop = requestAnimationFrame(frame);
    if (now - last < 1000 / 31) return; last = now;   // 背景 30 帧就够
    const next = theme(); if (next !== built.which && loading !== next) { loading = next; build(renderer, next).then(b => { const old = built; built = b; old.dispose(); }).catch(e => console.warn('menu env', e)).finally(() => { if (built.which === next) loading = -1; }); }
    const { scene, camera, nodes, swing, bulbLight, logos, drone } = built;
    const w = innerWidth, h = innerHeight; renderer.getSize(size);
    if (size.x !== w || size.y !== h) renderer.setSize(w, h);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    const t = (now - t0) / 1000;
    if (swing) { swing.pivot.rotation.z = Math.sin(t * 1.7) * 0.018; swing.pivot.rotation.x = Math.sin(t * 1.13 + 1) * 0.012; }
    if (bulbLight) { const f = 1 + 0.05 * Math.sin(t * 23) * Math.sin(t * 3.1); bulbLight.intensity = bulbLight.userData.base * f; if (swing) swing.dot.material.opacity = 0.85 * f; }
    logo += ((mode === 'menu' ? 1 : 0) - logo) * 0.15;
    const pve = nodes.decal_plane_pve; if (pve) { pve.material[0].opacity = (built.info.materials.mm_eftlogo_pve?.colors?._Color?.[3] ?? 1) * logo; pve.visible = logo > 0.01; }
    for (const m of logos) { m.visible = logo > 0.01; for (const x of m.material) x.opacity = logo; }
    if (drone.children.length) { drone.position.set(Math.sin(t * .31) * .05, Math.sin(t * .9) * .025, 0); drone.visible = mode === 'menu'; }   // 无人机原版有飞行动画, 这里只轻轻飘
    renderer.setRenderTarget(null); renderer.render(scene, camera);
  };
  loop = requestAnimationFrame(frame);
  return true;
}
