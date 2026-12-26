// pcwater.js - 离线端的湖 / 河 / 沼泽水面 (EFT.Water.WaterRenderer / WaterContainer)。数据 tools/export_water.py。
// 原版是屏幕空间反射 + 折射的延迟着色 (WaterForSSRv3), 这里做前向近似: 原版的水面平面、4 层波的平铺 / 速度 / 强度、深浅两种水色都照数据;
// 水深 = 水面高 − 离线端地形高度 (载入时按每块水面采一张 256² 高度图), 岸边由浅到透明; 反射只取天空 (地平线 = 雾色, 天顶按天光), 加一个太阳亮斑。
// 没做: 树和山的倒影、泡沫、雨圈、水下折射。海关的河仍走 water.js (Lite 参数 + 探针)。
import * as THREE from '../lib/three.module.js';

const N = 256, FLOW = 0.1;      // 速度字段 × 0.1 = m/s (单位没核到, 按观感)
const buf = async u => { const r = await fetch(u); if (!r.ok) throw Error(u + ' HTTP ' + r.status); return r.arrayBuffer(); };

function material(type, tex, depth, U, deepSea) {
  // 码头的海面片有重叠，又没有地形可提供浅岸深度。固定深海按最近表面写色，
  // 避免每块叠加一次 94% 蓝色后出现深色方块。地形水岸和内陆池仍按水深混色。
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: !deepSea, depthWrite: true, side: THREE.DoubleSide, forceSinglePass: true });
  m.name = 'pcwater';
  const own = { wWaves: { value: type.waves.map(w => new THREE.Vector4(...w)) }, wDeep: { value: new THREE.Vector3(...type.deep) }, wShallow: { value: new THREE.Vector3(...type.shallow) }, wDepth: { value: depth.tex }, wRect: { value: depth.rect } };
  m.userData.water = true; m.customProgramCacheKey = () => 'pcwater';
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U, own, { wBroad: { value: tex[1] }, wFine: { value: tex[0] } });
    sh.vertexShader = 'varying vec3 vWater;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvWater = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = `varying vec3 vWater; uniform vec4 wWaves[4]; uniform vec3 wDeep, wShallow, wHorizon, wZenith, wSunDir, wSunCol; uniform sampler2D wDepth, wBroad, wFine; uniform vec4 wRect; uniform float wTime;
      vec3 wLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
      ` + sh.fragmentShader
      .replace('#include <map_fragment>', `
        vec2 wUV = (vWater.xz - wRect.xy) * wRect.zw;
        float wD = vWater.y - texture2D(wDepth, clamp(wUV, 0.002, 0.998)).r;
        if (any(lessThan(wUV, vec2(0.0))) || any(greaterThan(wUV, vec2(1.0)))) wD = 20.0;   // 地形外面的水
        if (wD < 0.0) discard;
        diffuseColor.rgb = wLin(mix(wShallow, wDeep, smoothstep(0.0, 3.5, wD)));
        diffuseColor.a = smoothstep(0.0, 1.6, wD) * 0.94;`)
      .replace('#include <normal_fragment_maps>', `
        vec2 wS = vec2(0.0);
        for (int i = 0; i < 4; i++) { vec4 q = wWaves[i]; vec2 p = (vWater.xz + vec2(-q.y, q.z) * wTime * ${FLOW}) * q.x; wS += ((i < 2 ? texture2D(wBroad, p).xy : texture2D(wFine, p).xy) * 2.0 - 1.0) * q.w; }
        wS *= 0.5 / (1.0 + distance(cameraPosition, vWater) / 45.0);   // 远处波纹压平, 不然反射碎成噪点
        vec3 wN = normalize(vec3(-wS.x, 1.0, wS.y)); normal = normalize(mat3(viewMatrix) * wN);`)
      .replace('#include <opaque_fragment>', `
        vec3 wV = normalize(cameraPosition - vWater), wR = reflect(-wV, wN); wR.y = abs(wR.y);
        float wF = 0.02 + 0.98 * pow(1.0 - clamp(dot(wN, wV), 0.0, 1.0), 5.0);
        vec3 wSky = mix(wHorizon, wZenith, pow(clamp(wR.y, 0.0, 1.0), 0.45));
        outgoingLight = mix(outgoingLight, wSky, wF) + wSunCol * pow(max(dot(wR, wSunDir), 0.0), 260.0) * smoothstep(0.0, 0.6, wD);
        diffuseColor.a = max(diffuseColor.a, wF * smoothstep(0.0, 0.25, wD));
        #include <opaque_fragment>`);
  };
  return m;
}

export class PcWater {
  constructor(doc, data, tex, heightAt) {
    this.doc = doc; this.group = new THREE.Group(); this.group.name = 'pcwater'; this.textures = [...tex];
    this.uniforms = { wTime: { value: 0 }, wHorizon: { value: new THREE.Vector3(.6, .68, .75) }, wZenith: { value: new THREE.Vector3(.25, .38, .6) }, wSunDir: { value: new THREE.Vector3(0, 1, 0) }, wSunCol: { value: new THREE.Vector3() } };
    const V = new Float32Array(data, 0, doc.nv * 3), I = new Uint32Array(data, doc.nv * 12, doc.ni), up = new Float32Array(doc.nv * 3).map((_, i) => i % 3 === 1 ? 1 : 0);
    for (const m of doc.meshes) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(V.subarray(m.v0 * 3, (m.v0 + m.nv) * 3), 3)); g.setAttribute('normal', new THREE.BufferAttribute(up.subarray(0, m.nv * 3), 3)); g.setIndex(new THREE.BufferAttribute(I.subarray(m.i0, m.i0 + m.ni), 1));
      const deepSea = !heightAt && /^Shoreline_Sea_Water_/.test(m.name);
      const d = this.depth(m, heightAt); this.textures.push(d.tex); const mat = material(doc.types[m.type], tex, d, this.uniforms, deepSea), o = new THREE.Mesh(g, mat); o.name = 'pcwater'; o.matrixAutoUpdate = false; o.receiveShadow = false; o.castShadow = false;
      mat.onBeforeRender = () => { this.uniforms.wTime.value = performance.now() / 1000 % 3600; if (this.tod && this.tod.state !== this.skyOf) this.setSky(this.tod); }; this.group.add(o);
    }
  }
  depth(m, heightAt) {
    const [x0, , z0, x1, , z1] = m.box, sx = (x1 - x0) / N, sz = (z1 - z0) / N, h = new Uint16Array(N * N), half = THREE.DataUtils.toHalfFloat;
    if (!heightAt) h.fill(half(m.y - 20));
    else for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const y = heightAt(x0 + (i + .5) * sx, z0 + (j + .5) * sz); h[j * N + i] = half(y > -500 ? y : m.y - 20); }   // 地形外 / 地形洞 = 深水
    const tex = new THREE.DataTexture(h, N, N, THREE.RedFormat, THREE.HalfFloatType); Object.assign(tex, { magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter }); tex.needsUpdate = true;
    return { tex, rect: new THREE.Vector4(x0, z0, 1 / (x1 - x0), 1 / (z1 - z0)) };
  }
  // 天气光照 (todlight.js) 换时刻 / 载入后: 反射用的天空色和太阳
  setSky(tod) {
    const s = tod?.state; if (!s) return; this.tod = tod; this.skyOf = s; const f = tod.fogColor || s.fog.color, l = .3 * f[0] + .59 * f[1] + .11 * f[2], U = this.uniforms, day = Math.max(0, tod.sunDir[1]);
    U.wHorizon.value.set(...f.map(c => (c * .4 + l * .6) * .88)); U.wZenith.value.set(l * .4, l * .54, l * .74);   // 雾色偏蓝, 往灰里收 (柔和风格)
    U.wSunDir.value.fromArray(tod.sunDir).normalize(); U.wSunCol.value.fromArray(s.light.color).multiplyScalar(1.6 * s.light.intensity * Math.min(1, day * 4));
  }
  setLighting(baked) { if (baked) for (const o of this.group.children) baked.apply(o.material); }
  dispose() { for (const o of this.group.children) { o.geometry.dispose(); o.material.dispose(); } for (const t of this.textures) t.dispose(); }
}

// map.js 用: 清单里列了这张图才读。没有Unity地形的源地图仍可有水面
// (如码头): 只缺水深采样，沿用depth()的源平面下20m深水fallback，不造地形/海岸。
// localStorage.sdc_water = '0' 关掉。
export async function attachWater(map) {
  if (map.renderBase === map.base || globalThis.localStorage?.getItem('sdc_water') === '0') return null;
  try {
    const base = map.renderBase, shared = `${base}/../_shared/water`, list = await fetch(`${shared}/maps.json`).then(r => r.ok ? r.json() : null).catch(() => null); if (!list?.maps?.[base.split('/').filter(Boolean).pop()]) return null;
    const doc = await (await fetch(`${base}/water.json`)).json(), L = new THREE.TextureLoader();
    const [data, ...tex] = await Promise.all([buf(`${base}/water.bin`), ...doc.normals.map(n => L.loadAsync(`${shared}/${n}`))]);
    for (const t of tex) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace; t.anisotropy = 4; t.needsUpdate = true; }
    const w = new PcWater(doc, data, tex, map.pcTerrain?.heightAt?.bind(map.pcTerrain)); map.group.add(w.group); return w;
  } catch (err) { console.warn('PC water unavailable', err); return null; }
}
