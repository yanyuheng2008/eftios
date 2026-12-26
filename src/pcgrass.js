// pcgrass.js - 离线端 (EFT) 地形上的细节草: GPUInstancer.GPUInstancerDetailManager 的细节原型 + 密度图 (tools/export_unity_terrain.py → tile_<i>.grass.bin)
//
// 原版分布: 每块地形一张 N² 密度图 / 原型 (海关 640², 立交桥 512²; 行 = z, 列 = x, 同 Unity 细节层), 值 = 这一格放几株 (0–16)。
// 本模块照这个放: 每格放「值」株, 格内位置 / 朝向 / 尺寸用格坐标的哈希取随机 (原版在 GPU 上随机, 具体随机数拿不到),
// 尺寸在原型的 (最小宽, 最大宽, 最小高, 最大高) 里取。颜色照着色器 GPUInstancer/Foliage (globalgamemanagers #161) 延迟渲染那一遍 (2026-12-23):
//   底色 = 贴图 × clamp(健康色 + n × (干枯色 − 健康色)) × (1 − AO × (1 − 离地高度)), 全在 Gamma 空间乘; n = sqrt(r·g·b), 取自 Fractal_Simplex_grayscale, 每 20 ÷ 散布 米重复;
//   没有高光、没有透光, 法线用地形的。以前颜色在线性空间乘 (偏亮)、还叠了树叶那套逆光透亮, 地面又缺了高光那半 → 黑地配荧光草 (用户「地皮黑 草高亮」)。
// 绘制距离 = 原型的 maxDistance (150 m), 最后 20% 按距离缩小消失。两片交叉面片。
// 草不投影 (原版 GPUI 草投影, 距离 25 m; 先省掉)。
// 运行时按块 (32 格, 海关 35 m / 立交桥 44 m) 在相机周围现场生成实例, 离开绘制距离就释放; 所有原型的贴图合成一张纹理数组, 全部草一个材质。
// update() (每 0.3 s) 只排队, pump(毫秒) 每帧由近到远做一点, 一块没做完下一帧接着做; 部署预热时 flush() 一次做完。画质档走 configure({ far, density })。
import * as THREE from '../lib/three.module.js';
import { PX } from './outdoor.js';

const BLOCK = 32;               // 每块 32×32 格
const PER_PUMP = 2;             // 每次 pump 最多交出几块有草的 (一块约 100 KB, 免得一帧传太多)
const CHECK = 192;              // 每生成这么多株看一次表
const THIN = [45, 130, .5];     // 远处的草画稀一点: 多少米开始, 多少米到底, 最少留几成。留下的加宽补上, 看着一样厚 (九成的草在 45 米外, 一株只有几个像素高)
const keepAt = (d) => { const t = Math.min(1, Math.max(0, (d - THIN[0]) / (THIN[1] - THIN[0]))); return 1 - (1 - THIN[2]) * t * t * (3 - 2 * t); };
const FADE = 0.2;               // 最后 20% 距离缩小消失

async function fetchBuffer(url) {
  const r = await fetch(url); if (!r.ok) throw Error(url + ' HTTP ' + r.status);
  let buf = await r.arrayBuffer(); const h = new Uint8Array(buf, 0, 2);
  if (h[0] === 0x1f && h[1] === 0x8b) buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return buf;
}

export function parseGrass(buf) {
  const dv = new DataView(buf); if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'GRS1') throw Error('not GRS1');
  const N = dv.getUint32(8, true), n = dv.getUint32(12, true);
  return { N, maps: Array.from({ length: n }, (_, i) => new Uint8Array(buf, 16 + i * N * N, N * N)) };
}

// 整数哈希 → [0, 1): 种子 = a·H0 + b·H1 + c·H2 + d·H3 (按 2^32 取模, 可以分开加), mix 打散
const H0 = 374761393, H1 = 668265263, H2 = 2147483647, H3 = 1274126177, imul = Math.imul, Q2 = 2 * H0 | 0, Q3 = 3 * H0 | 0;
const seed = (a, b, c, d) => imul(a, H0) + imul(b, H1) + imul(c, H2) + imul(d, H3) | 0;
function mix(h) { h = imul(h ^ (h >>> 13), H3); h ^= h >>> 16; return (h >>> 0) / 4294967296; }
// Fractal_Simplex_grayscale (resources.assets #941) 的 sqrt(r·g·b), 512² 缩到 64²
const FRACTAL = Uint8Array.from(atob('a3IjDyRIK2ailFs9dIFnP0lessOKXzhpeXthU3NnUmJrcmpQgJmUdldIVmh2kXaLlpKVrYWIt5lgYWBTan19TkF4UFRgb2xxiqJXO2lMJjFUVYidinKCon2NkYJzhJVvTV18k5x8eHFuh4mGZIVnlKSklINye6qMW3uJg4qkfz+LmpBsbKS0dnZ6XWuUX0RmcTxSeJWotMWaj6R/VVKRbVRddomOeV1Zf5mloniEbGJ4kXplXkFZdnd/pJB5pX9rlZ6XXlJ9eFY9R0png25uc3FZRWyFrpeZjI2BQ0x6gkJGVXVfiLJtOFyOpqWkhUcuO190QVRQW3NocYZdWG1HRoWGc11gcmA4KT9DSVVUcWA2YZOqlKJvcXV5az1YfYFcUWpbVnudalJjbW1jfYxySzFLaDVZZ2V2dmJQJycyM0h0VEFMb4iYZGtlWFtOR2Z0cKi8w359UEmAoG5ebGU+aWVcXFuFiW9ugYNpd5SnlWZKY39wjo5ugZ6KTU9VdYlsiXRDRGF3a4CPd42spVQ4eJixuKuVc1NXcoN0aUlBMFp4TFNvi4NxgKmQeoaTsnxLWYuQlcGheKiTc1t9qJuqiJyEZHJxhWN/fnNvhYtVKluFloZhdn2IcmWAnpdkVkdbY1JNbY9eOGqPhpaYinpdUlyClL7CiGGFVS1fg4uZoIemiKuwd2dXXXGAZUZXXnGFf3xeWmqWsp+Ip7SaeGJoentuX6qgVkRIWGp+cYdoVlRga33HsnFsTzovW4F1mJmepIysqWdNX2+TnZhhWV97gk5cX4B8iZWZqbWykpKNg4SFf5jcs3dTUlpSeHaZimtvgHpVf6V0kXtkX3Jyb6fCtrKXs4tgXmhuhpONa1RjPmNbfIGEd1A7kbDGzq/FvdLJqZ6wwqNzR01JQHaFs6SVqqBVMmuZl599dnaJcXumnrapsZeQkYdwa4mNlHVYRTx0eZi0mmM7J3anxuLj28bK1reOh49xaFlZXFiFhp6nrcamVlFJlcp2SHGOl3N8l6LAiI57YWtwaWh6hqmhRzNKiJuLg4qQXkJjjpGn0bNwZ3d4UUxobZl/dG1mcF9XZ2mQk2FfS3S/hUZHVWRodo6rk3JUXUpyYVhobm+fpU1HZWialW+IoYVeXHF3c4eHQCYnQVJqcGWAZHmTimI+NkFIYmtiaHBnj3BkUnCLloCAkoxfbGRfj2tWQk1KdYhuXHZkeIFbg4VcU2aHf298cEQpL1ODtraDe1yHjX9sXGpoeYx8c3WKdFR9jGhkhYVdc5B/TFtvi5dxZkRaNz5ZSzR+cmt2Z3FQSk5ei3lmT2BrUDtUn9jOkW6MkXZTPERkbnmMk42ImIJDfI6AdH5qMkyCgVOUnIZxboV2eUtJcFMxaIOPd2OBWzZXbqirajw9T2JSZ6bEuptwhoV8MiU9Q1CCjo+IjJR6SUB/no2MXz9XVEd9nqJwTXCSn45OVYNqO2Gbq4tfgGwkLj+DlIN4QklKPV1ye352dXWBiWRlbVhifYyNfoN8kGxnqK1zZ2pkbFNafIh8ZluAiqqJU0RMVj9jaoOIZm1XUy5QZp6PmYVuXGJJO1VrdHFfamFpfJJ5WDtZbWplaI+RjYSUgWOCeE5maYN9Tm2Itax/WkxSY0Y7UmiUcmhob5uAlJW1nXCTknhjV11PeJCTZztMXYqmoXhZf2RcUmNvWlh0lZGQrJR5enCqlGFniJiURkBpjo9fRT9sbk9rcGyJhH6LopyEjYlZe4+AZHqqmH9JZWGAfaykaG97c2xnTj9DjY2hvcTIt6KmiF1UX05fXzM3bZ6GX0k7TkQ/QVBfW3KCdnyIhVlqcomTWmx4hI15WVFiSz+HsHVjXlRQgIJsUH6Zt8C31tbKpU0tUpFaPzwxQGyUc1o3N1FJSiQyV0xmgop+ZGtQbKCYjHiit4iNcTw2Jiw6fIWNcUFDSJ6Tiodxiq+zlbe8tnhCK0qJZUIwJT98g15TOTNNWVhOgoZshY1uRlNeYIWOgqS10c2Uol0wPCswPFdtjo1qQSNieY+NiIavupKakoBhTEF3jY5pSGxpZlVmc1hEUFtmd6KpnZWPXElURkFlh6DN28m8o692XmFMRmOMeniAeE4wQ2txeWqEncfStoFWS2txla/SyJNdPS0nX4aVlG5gco662+DXtIRoRUA3MW+k0sm8qZiYenN1VFx+hHJdcXhcZEpKRE1fgJWxxsmIRztYfqS909OcQhIROGlwls6keWx2lZ+PrZ+ciV1qXT5meaCmsIlrcHF+ZCUwU3N1dGxuam9TPk5kS2F1jIyhkzMnXpOuuJylmUISNW1hQmmFgWhIUV99eoJyeIJKX2ZJUjt4yc53RkRIYT8tNnWsh2VXZ46Da2eJcFBCU35th5JeMYFxgI2Cj3xGJFZrYFBOP0ZuZ3hwZ21qTVNsY1RUbFpBbqjHZT9PWU06O1ejy49acHJ9e3mFkIB3XXFwYaigjl52cmdcYXFZTj1WX102SzVNprmtk0tPf29JS25oYo9kRmdxglE0ZKhxbXV5p9C2kJx1TWlyjIV5k4WNcIGccqOMVmRRW1xtYztQe2RMN2xolM6vqZdCToqWRVqCkqK7cT1nfGFQSpa1jIqIdl6CkWBicn2hhpWFgXxmh3COjnyhhGtPU0tzgGtGUGdgUTpVh7WyjnBsNVp2bzlCfJ2qnIRzlIVSVFumm5udjH1UcoFeWnuEspiuvrSRZYVwWmhwYmyseGVTPGNeVl1DWZR1T16dpIZXZmBucU9bg42Ytq2Di5WGZjc7eoeMl5BzYVVUdXB4gXdossPIqHWOSzFeQkeUs4VpYkVfR088SmeaXEg4bINvUmylk5iCi3uFdoZ4W3Nsc3RYKU1QXXakdnd9Xp+ta2mCW1WhyKR4n35Xb0lMoYhvYGd+flFZOzVFSiQWPD92nnlyqK+/e492bk81VFZ8iHhrb3tqOVhphWltd4CcplxVcm5uZWd6YHu4oGJmcJeclIJ+ZGJxgEo0Mik6LzowaLCda3N2knd6aGZpRnCQtpp4T09nT16EcIppipSKoataU4CqlmRbUVB2pYdZYYvKqqSys3lzkaaSZUAsOk9rVmaLc1JcWnN3YWl8q6rMvZlNLC9McXN/YlFxha2/nKeQfV9semVia2Vbenp9cnCFs7Ccp7WPioujtKGPeVZQS3FqY3l3gHaOqXBTgpTC1I58SVhYbHZaaFVWSE5vdXh8Tk0iGio1cYyDfX96eFVrlrOlua+ztXhac5RjYmhOTzxdgW6Fqaqal6mxh5R6kZZ5dllrd4uTVk2BcU4YNE5ceVI9HhcSFXSFcXKBlYBgaJ2rh66jho5QP3eaXENxXzweUnZ9d5KWnoiPuoeIkpuejqORgKGtrIRnelVBIk5gaWhmbXNkOi1sZV5sgXBVZ22LjmCbl2p5VEJjhWxMdnpvSFh5fFtqdYBkcYJod5eioZ+7j4Srt52dpp5YSk1ecZmDjp2Ub1dsdW1sXnV3TFBoh29JZI53cUpBQ2CCeHVac3lYYYNiV4atk3tbbn6AhH1tiXCEinyLs694RkxSQ2ivq492YmFrgXtrS0ZPgmp1gYhnVGKLhW9ohWlxZmt4VW+cjXOUjY+YybdoPD5sX19wPSs6Z3Rif8KedmJoamV2o7WVfGuBgHmcjEsfGFtjZnRXTo2okoxYVYhvSTVFbWOEgYxtd5d/iq2RVTU6RiodQ08ZKG9xZmd8Z3+CaXp4Z4aWn2lyf4qAiJ2daDhOPTBXZVSnuaiSdmt9coFZW2BOZFFJXmVpUFeclXpdNi4XDjJzZWNueWVLXVR7n2BkfnJyfH1NRmV/koqZwc1nQkQfTmh7gk9lc1GIpJ6ei4lzR2JbLDc9PUxHhX2HhlJROz5Xm7V9NmqFY3VgfqZUOHByTjtKdVJFaHOOtKSmhFwqFk52dks0UYhzoaqfopV8WGWHpG5VREdhcnBkjY6RgWhhdam6byNNgXuVaX5dIDCTjk07c65qPkp5h319ZoNkEBZkiGdIY4uPcoJ5kqFxXTZig5h/h4J9gY1gfIOKpXpYZm50iHFRUlpYa2x9YUBVgo5XPHqrgFFUZF9SRGOCYzBWdm1OaVqAhYx/YJydakNAUExof4yDi5CYkId7l5pXNlZyW2p9gVxCNE5IUniFmnh2XGhXiJx2a2dVMRxVcVFIeltMbTowaHt3kH+Wg1FUZlhGc4yTbGSEtaiTj7OzVSA7bJmVf3pQOElaY3idz8eglXd5M09vYVdmWiodM092am4yM2lHNlp6eIlyb3RTYIN1SUtjZkVEa39vf3aThlVEXHupfH2CbktTbY640NzQrIWIfiYqTlx2WF9RMjQ0cXZUOS1LSkVhkZOKWVVhQ2yUrq2OfzonLGN2bmlseVtdfFFecmCFxq6DV3PD2Mmlkn5iVUY/VlyBp4pwb0kZDDEyKUg5TDY3WYSNiWliWDZnebHgxJ5dVkBceH13dUpFdn5RZXJtfrWoileBqqx/cXl+fWBBboZ0lqWEeHtFGy83JEiMd1FLcnhjeoxoSUlRUl664bCfkol0Yklzm6ZmOHl+gpBien+hkX9jTHSFf5Sll2BhcGJvcGSGaYR9SkliWE2Zq3BqfqudUkqBi1I5KC9LiLJ3i5uGmXxfSmyjfWunlHScemhyeYxnUx0aV4e0t6J3ZGlXZH5RSj6FfWtie31ogJh1f4V9mH5OepV/WiMuUDZUUmtzjqJ3e3B5lmtylXxSa3lpfISQbmInH2eYe1+KhHBYcHmERDtBbHBpU116cG55fpJ2fZSnind6eWBFM1Q5TGdiT3GbdUiBeHF7fZWNfnJ9jp6vt5SMRC+LpX1MX2NXNjxRV0FKaGVpZFhDc32IiX56gHZwgZRjUmh1l2RcXmR0Z1VJWUsiWElrnIqRl5mLl77U3sK2yI5Xc6uWcVlQcEEUOUVUYIhcYol3Q2hph4SCkaGCWHp9dlNTlb+if3RbOUZPSVxdZHV1hKSdgHF9qdXFtK+irsacfYG1woVgQVxRFyVCXnSGa2+BXFRubYKuvqqNbFN+lp6BbYOCeoigeGFhbWaDmYOPm4ySp3NYWoaJj5CMhouHhJeLkLFmKS5dUi9BhZaUhnltX197pqaMvrCYiLSQiqmchnuDpF5xqZeVilJDeKmRh6Olk5V1QT5XaJGphGtkfJaOYmF9YCc5Ly8/WLbCsJFyX1JNZ6eubo2EfoieeYqqj25KdaWGns+2qY5GSJObp4SLvaWah083UVJ8topxiZiYbTNFPks6Mhw/PEqPdod/eZlfVGyAgVaCZWF+hkxBRWJWQoe5krnOm3NUJU6wkYSGs6aurV45VWRTg7uceolkemRFQD9bdl8yNGBoZT9dYlx6cICPkaSOlFVZiJhAExZASmqap4aWro1hKidupYx+YWt5n6dOOmVMV565j2NiQoB9dlg0SIWMbFBxkIpxf297g291opOPc3FkWg=='), c => c.charCodeAt(0));
const toLin = x => { x = Math.min(1, Math.max(0, x)); return x * x * (.72 + .28 * x); };   // Gamma 乘数 → 线性乘数 (约 2.2 次方)

// 静止的组 (组和子节点都没有位移): 每帧不再往下重算矩阵, 只在父节点的世界矩阵变了时整组算一次; 新加的子节点当场算好
const IDENT = new THREE.Matrix4().elements;
export function stillGroup(g) {
  const last = new Float64Array(16).fill(NaN), full = g.updateMatrixWorld; g.matrixAutoUpdate = false;
  g.updateMatrixWorld = function () {
    const p = this.parent ? this.parent.matrixWorld.elements : IDENT; let same = !this.matrixWorldNeedsUpdate; for (let i = 0; same && i < 16; i++) same = p[i] === last[i];
    if (same) return; last.set(p); full.call(this, true);
  };
  g.addEventListener('childadded', e => e.child.updateMatrixWorld(true)); return g;
}

// 两片交叉面片, 根在 y = 0; 贴图数据是从上往下存的 → 顶部 v = 0
function crossQuads() {
  const P = [], U = [], I = [];
  for (const ang of [0, Math.PI / 2]) {
    const c = Math.cos(ang), s = Math.sin(ang), o = P.length / 3;
    for (const [x, y] of [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]]) { P.push(x * c, y, x * s); U.push(x + 0.5, 1 - y); }
    I.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(P.length / 3).fill([0, 1, 0]).flat(), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setIndex(I);
  return g;
}

export function grassMaterial(tex, far) {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff, alphaTest: 0.5, side: THREE.DoubleSide, alphaToCoverage: true });
  m.name = 'pcgrass';
  const uniforms = { sdcGrassTex: { value: tex }, sdcTime: { value: 0 }, sdcGrassFar: { value: far }, sdcWind: { value: 0.06 }, sdcThin: { value: 0 } };
  m.userData.sdcGrass = uniforms;
  m.customProgramCacheKey = () => 'pcgrass';
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = `attribute vec3 iPos;
      attribute vec4 iRSL;
      attribute vec3 iCol;
      attribute vec4 iNrm;     // 地形法线 + 草根压暗多少
      attribute float iRank;   // 0–1 的随机名次: 远处名次靠后的不画
      uniform float sdcThin;
      uniform float sdcTime;
      uniform float sdcGrassFar;
      uniform float sdcWind;
      varying vec3 vSdcGrassUV;
      varying vec3 vSdcGrassCol;
      varying float vSdcGrassAO;
      ` + sh.vertexShader.replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(iNrm.xyz);').replace('#include <begin_vertex>', `
      vec3 transformed = position;
      // 绘制距离的最后 ${FADE * 100}% 缩小消失; 风: 顶部按位置相位摆动
      float sdcFade = clamp((sdcGrassFar - distance(iPos.xz, cameraPosition.xz)) / (${FADE.toFixed(2)} * sdcGrassFar), 0.0, 1.0);
      float sdcKeep = 1.0 - ${(1 - THIN[2]).toFixed(3)} * sdcThin * smoothstep(${THIN[0].toFixed(1)}, ${THIN[1].toFixed(1)}, distance(iPos.xz, cameraPosition.xz));
      sdcFade *= clamp((sdcKeep - iRank) * 16.0 + step(0.9999, sdcKeep) * 16.0, 0.0, 1.0);
      // Whole clump already collapsed to a line. Identical decision for all eight vertices.
      if (sdcFade <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
      transformed *= vec3(iRSL.y / sdcKeep, iRSL.z, iRSL.y / sdcKeep) * sdcFade;
      float sdcSway = sin(sdcTime * 1.7 + dot(iPos.xz, vec2(0.21, 0.17))) * sdcWind * position.y * iRSL.z;
      transformed.xz += vec2(sdcSway, 0.6 * sdcSway);
      float sdcC = cos(iRSL.x), sdcS = sin(iRSL.x);
      transformed = vec3(sdcC * transformed.x + sdcS * transformed.z, transformed.y, -sdcS * transformed.x + sdcC * transformed.z) + iPos;
      vSdcGrassUV = vec3(uv, iRSL.w); vSdcGrassCol = iCol; vSdcGrassAO = 1.0 - iNrm.w * (1.0 - position.y);`);
    sh.fragmentShader = '#define SDC_LEAF\n#define SDC_GRASS\nuniform mediump sampler2DArray sdcGrassTex;\nvarying vec3 vSdcGrassUV;\nvarying vec3 vSdcGrassCol;\nvarying float vSdcGrassAO;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', 'vec4 sdcG = texture(sdcGrassTex, vSdcGrassUV, sdcMip[0]); diffuseColor *= vec4(sdcG.rgb * vSdcGrassCol * (vSdcGrassAO * vSdcGrassAO), sdcG.a);')
      // 双面材质的背面 Three 会把法线翻成朝下 → 拿不到日光 / 天光 (草发黑), 这里用不翻的朝上法线
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(vNormal);');
  };
  return m;
}

// The shuffle and iRank are global to the original block. Partition AFTER
// that shuffle so clipping a quadrant cannot move or re-randomize a plant.
function quadrants(g, x, z) {
  const a = g.attributes.iPos.array, n = g.instanceCount, bins = new Uint8Array(n), counts = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) counts[bins[i] = +(a[i * 3] > x) + 2 * (a[i * 3 + 2] > z)]++;
  const pieces = counts.map(k => {
    if (!k) return null;
    const q = new THREE.InstancedBufferGeometry(); q.index = g.index; q.instanceCount = k;
    for (const key in g.attributes) {
      const attr = g.attributes[key], size = attr.itemSize;
      q.setAttribute(key, attr.isInstancedBufferAttribute ? new THREE.InstancedBufferAttribute(new attr.array.constructor(k * size), size, attr.normalized) : attr);
    }
    return q;
  });
  for (const key in g.attributes) {
    const from = g.attributes[key]; if (!from.isInstancedBufferAttribute) continue;
    const arrays = pieces.map(q => q?.attributes[key].array), d = from.itemSize, offsets = [0, 0, 0, 0];
    for (let i = 0, p = 0; i < n; i++) {
      const bin = bins[i], dst = arrays[bin]; let j = offsets[bin];
      for (let end = j + d; j < end; j++) dst[j] = from.array[p++];
      offsets[bin] = j;
    }
  }
  return pieces.filter(Boolean);
}
function plantBounds(g) {
  const pos = g.attributes.iPos.array, size = g.attributes.iRSL.array;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0, j = 0; i < pos.length; i += 3, j += 4) {
    // Half the width divided by the minimum keep fraction + maximum wind
    // displacement in either horizontal direction. Pad float rounding.
    const h = size[j + 2], r = size[j + 1] * .5 / THIN[2] + h * .08 + .02;
    x0 = Math.min(x0, pos[i] - r); x1 = Math.max(x1, pos[i] + r);
    y0 = Math.min(y0, pos[i + 1] - .02); y1 = Math.max(y1, pos[i + 1] + h + .02);
    z0 = Math.min(z0, pos[i + 2] - r); z1 = Math.max(z1, pos[i + 2] + r);
  }
  g.boundingBox = new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
}
// Upper bound on the prefix visible to this exact camera. The shader still
// evaluates each root and its rank, including the original smooth transition.
function visiblePrefix(g, camera, uniforms) {
  const a = g.attributes.iRank.array, b = g.boundingBox, e = camera.matrixWorld.elements;
  const x = Math.max(b.min.x - e[12], 0, e[12] - b.max.x), z = Math.max(b.min.z - e[14], 0, e[14] - b.max.z);
  const d = Math.sqrt(x*x + z*z);
  if (d > uniforms.sdcGrassFar.value + .02) return 0;
  let hi = a.length;
  if (!uniforms.sdcThin.value || d <= THIN[0]) return hi;
  const k = keepAt(d - .02) + .00002; if (k >= .99985) return hi;
  let lo = 0;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (a[mid] < k) lo = mid + 1; else hi = mid; }
  return lo;
}

export class PcGrass {
  constructor(terrain, doc) {
    this.terrain = terrain; this.doc = doc; this.group = stillGroup(new THREE.Group()); this.group.name = 'pcgrass';
    this.blocks = new Map(); this.base = crossQuads(); this.density = 1; this.distanceScale = 1; this.on = true; this.cam = null;
    this.queue = []; this.job = null;   // 排队的块 (近的在前) / 正在做的那一块
    this.tick = (r, scene, camera, geo) => {
      const u = this.material.userData.sdcGrass; u.sdcTime.value = performance.now() / 1000;
      if (geo?.attributes.iRank && camera) geo.instanceCount = visiblePrefix(geo, camera, u);
    };
    this.stats = { blocks: 0, instances: 0, built: 0, pending: 0 };
  }

  static async load(terrain, base, renderer) {
    const doc = terrain.doc; if (!terrain.tiles.some(t => t.meta.grass)) return null;
    const g = new PcGrass(terrain, doc);
    const used = [...new Set(terrain.tiles.flatMap(t => t.meta.grass?.prototypes.map(p => p.tex) || []))];
    const layer = new Map(used.map((ti, i) => [ti, i]));
    const S = 512, data = new Uint8Array(S * S * 4 * used.length);
    await Promise.all(used.map(async (ti, i) => { const b = new Uint8Array(await fetchBuffer(`${base}/${doc.grassTextures[ti].file}`)); data.set(b.subarray(0, S * S * 4), i * S * S * 4); }));
    await Promise.all(terrain.tiles.map(async t => { if (t.meta.grass) t.grass = parseGrass(await fetchBuffer(`${base}/${t.meta.grass.file}`)); }));
    return g.init(data, S, used.length, layer, renderer);
  }

  // 不连 GPU 也能建 (测试用): data = 各层 RGBA8 拼接
  init(data, S, L, layer, renderer = null) {
    const tex = new THREE.DataArrayTexture(data, S, S, L);
    Object.assign(tex, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, colorSpace: THREE.SRGBColorSpace, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, flipY: false, unpackAlignment: 1,
      anisotropy: Math.min(4, renderer?.capabilities?.getMaxAnisotropy?.() || 1) });
    tex.needsUpdate = true; this.texture = tex; this.thins = !!renderer;   // 单测没有显卡: 顺序照旧
    this.far = Math.max(...this.terrain.tiles.flatMap(t => t.meta.grass?.prototypes.map(p => p.maxDistance) || [150]));
    this.material = grassMaterial(tex, this.far);
    for (const t of this.terrain.tiles) if (t.meta.grass) {
      t.grassProtos = t.meta.grass.prototypes.map(p => ({ ...p, layer: layer.get(p.tex) }));
      t.grassNb = Math.ceil(t.grass.N / BLOCK);
    }
    return this;
  }

  // 画质档: far = 距离倍率 0–1 (0 = 整个关掉, 已生成的全部释放), density = 密度 0–1 (变了清块重建)。1 / 1 = 原版
  configure({ far = this.distanceScale, density = this.density } = {}) {
    far = Math.min(1, Math.max(0, far)); density = Math.min(1, Math.max(0, density)); const on = far > 0 && density > 0;
    if (far === this.distanceScale && density === this.density && on === this.on) return this;
    if (!on || density !== this.density) this.clear();
    this.distanceScale = far; this.density = density; this.on = this.group.visible = on; if (on && this.cam) this.update(this.cam); return this;
  }
  clear() { for (const [k, b] of this.blocks) this.drop(k, b); this.queue = []; this.job = null; this.count(); }
  drop(key, b) {
    for (const m of b.meshes || (b.mesh ? [b.mesh] : [])) this.group.remove(m);
    for (const g of b.patches || []) { g.index = null; for (const k of ['position', 'normal', 'uv']) g.deleteAttribute(k); g.dispose(); }   // 面片是各块共用的, 先摘下来再释放
    this.blocks.delete(key);
  }
  count() { let n = 0, m = 0; for (const b of this.blocks.values()) if (b.meshes?.length || b.mesh) { n += b.n; m++; } const s = this.stats; s.blocks = m; s.instances = n; s.pending = this.queue.length + (this.job ? 1 : 0); }

  // 一格放几株 (密度 < 1 时按格子的哈希取舍)
  thin(v, i, j, pi) { const f = v * this.density, w = Math.floor(f); return w + (mix(seed(i, j, pi, 999)) < f - w ? 1 : 0); }

  // 一块 (32×32 格里所有原型的所有株) 分三步: start 数株数 + 分配, step 填 (到点就停, 返回做没做完), finish 建网格
  start(t, bx, bz) {
    const N = t.grass.N, i0 = bx * BLOCK, j0 = bz * BLOCK, i1 = Math.min(N, i0 + BLOCK), j1 = Math.min(N, j0 + BLOCK), full = this.density === 1; let total = 0; const per = [];
    t.grass.maps.forEach((map, pi) => { let s = 0; for (let j = j0; j < j1; j++) for (let i = i0, o = j * N + i0; i < i1; i++, o++) { const v = map[o]; if (v) s += full ? v : this.thin(v, i, j, pi); } per.push(s); total += s; });
    const b = { t, bx, bz, i0, j0, i1, j1, per, n: 0, pi: 0, j: j0, lo: Infinity, hi: -Infinity, P: new Float32Array(total * 3), R: new Float32Array(total * 4), C: new Float32Array(total * 3), M: new Int8Array(total * 4) };
    return b;
  }
  step(b, end = Infinity) {
    const { t, i0, i1, j0, j1, P, R, C, M } = b, N = t.grass.N, cx = t.size[0] / N, cz = t.size[2] / N, px = t.pos[0], pz = t.pos[2], tid = this.terrain.tiles.indexOf(t), full = this.density === 1, PI2 = Math.PI * 2;
    const H = t.H, holes = t.holes, res = t.res, hn = res - 1, cell = t.cell, cellZ = t.cellZ; let { n, lo, hi } = b, seen = 0, done = true;
    for (; b.pi < b.per.length; b.pi++, b.j = j0) {
      const pi = b.pi; if (!b.per[pi]) continue;
      const p = t.grassProtos[pi], map = t.grass.maps[pi], [a0, a1, h0, h1] = p.scale, d = p.dry, hl = p.healthy, d0 = d[0], d1 = d[1], d2 = d[2], e0 = hl[0] - d0, e1 = hl[1] - d1, e2 = hl[2] - d2, layer = p.layer, spread = (p.misc?.[0] ?? 2) * 3.2, ao = Math.round(127 * Math.min(1, Math.max(0, p.misc?.[1] ?? .3))), nm = t.normals;   // spread: 噪声图坐标 = 世界坐标 × 散布 × .05 → 64 格
      for (let j = b.j; j < j1; j++) {
        if (seen >= CHECK) { seen = 0; if (performance.now() >= end) { b.j = j; done = false; break; } }
        for (let i = i0, o = j * N + i0; i < i1; i++, o++) {
          let v = map[o]; if (!v) continue; if (!full) v = this.thin(v, i, j, pi); seen += v;
          for (let k = 0; k < v; k++) {
            const s = seed(i * 4, j, pi * 32 + k, tid), x = -(px + (i + mix(s)) * cx), z = pz + (j + mix(s + H0 | 0)) * cz;
            // 贴地高度 = Tile.heightAt 展开; 出界 / 地形洞里不放
            const fi = (-x - px) / cell, fj = (z - pz) / cellZ; if (!(fi >= 0 && fj >= 0 && fi <= hn && fj <= hn)) continue;
            const ii = Math.min(hn - 1, Math.floor(fi)), jj = Math.min(hn - 1, Math.floor(fj)); if (holes && holes[jj * hn + ii] === 0) continue;
            const hu = fi - ii, hv = fj - jj, g = jj * res + ii, hb = H[g + 1], hc = H[g + res], q = hu + hv <= 1 ? H[g] : H[g + res + 1];
            const y = hu + hv <= 1 ? q + (hb - q) * hu + (hc - q) * hv : q + (hc - q) * (1 - hu) + (hb - q) * (1 - hv); if (y < -500) continue;
            const r3 = mix(s + Q3 | 0), yy = y - 0.03, n3 = n * 3, n4 = n * 4;
            P[n3] = x; P[n3 + 1] = yy; P[n3 + 2] = z; if (yy < lo) lo = yy; if (yy > hi) hi = yy;
            R[n4] = mix(s + Q2 | 0) * PI2; R[n4 + 1] = a0 + (a1 - a0) * r3; R[n4 + 2] = h0 + (h1 - h0) * r3 * 0.7 + (h1 - h0) * 0.3 * mix(seed(i, j, k, pi)); R[n4 + 3] = layer;
            // 健康色 → 干枯色: 噪声图 (Unity 世界坐标, x 没取反), m = 健康的比例
            const nx = -x * spread, nz = z * spread, xi = Math.floor(nx), zi = Math.floor(nz), u = nx - xi, w = nz - zi, k0 = xi & 63, k1 = xi + 1 & 63, r0 = (zi & 63) * 64, r1 = (zi + 1 & 63) * 64;
            const m = 1 - ((FRACTAL[r0 + k0] * (1 - u) + FRACTAL[r0 + k1] * u) * (1 - w) + (FRACTAL[r1 + k0] * (1 - u) + FRACTAL[r1 + k1] * u) * w) / 255;
            C[n3] = toLin(d0 + e0 * m); C[n3 + 1] = toLin(d1 + e1 * m); C[n3 + 2] = toLin(d2 + e2 * m); const gn = g * 4; if (nm) { M[n4] = nm[gn] - 128; M[n4 + 1] = nm[gn + 1] - 128; M[n4 + 2] = nm[gn + 2] - 128; } else M[n4 + 1] = 127; M[n4 + 3] = ao; n++;
          }
        }
      }
      if (!done) break;
    }
    b.n = n; b.lo = lo; b.hi = hi; return done;
  }
  finish(b) {
    const { t, bx, bz, n, lo, hi, i0, i1, j0, j1 } = b, N = t.grass.N, cx = t.size[0] / N, cz = t.size[2] / N; if (!n) return { mesh: null, n: 0, t, bx, bz };
    let rank = null; if (this.thins) {   // 打乱先后, 前几成就是均匀的一部分 (固定的伪随机, 每次一样)
      rank = new Float32Array(n); let h = seed(bx, bz, n, 77); const sw = (A, k, x, y) => { for (let q = 0; q < k; q++) { const v = A[x * k + q]; A[x * k + q] = A[y * k + q]; A[y * k + q] = v; } }; for (let i = n - 1; i > 0; i--) { h = h + H1 | 0; const j = Math.floor(mix(h) * (i + 1)); if (j !== i) { sw(b.P, 3, i, j); sw(b.R, 4, i, j); sw(b.C, 3, i, j); sw(b.M, 4, i, j); } } for (let i = 0; i < n; i++) rank[i] = i / n; }
    const g = new THREE.InstancedBufferGeometry(), cut = (a, k) => new THREE.InstancedBufferAttribute(a.length === n * k ? a : a.slice(0, n * k), k); g.index = this.base.index;
    for (const k of ['position', 'normal', 'uv']) g.setAttribute(k, this.base.attributes[k]);
    g.setAttribute('iPos', cut(b.P, 3)); g.setAttribute('iRSL', cut(b.R, 4)); g.setAttribute('iCol', cut(b.C, 3)); g.setAttribute('iNrm', new THREE.InstancedBufferAttribute(b.M.length === n * 4 ? b.M : b.M.slice(0, n * 4), 4, true)); if (rank) g.setAttribute('iRank', new THREE.InstancedBufferAttribute(rank, 1)); g.instanceCount = n;
    const box = new THREE.Box3(new THREE.Vector3(-(t.pos[0] + i1 * cx) - 1, lo - 0.5, t.pos[2] + j0 * cz - 1), new THREE.Vector3(-(t.pos[0] + i0 * cx) + 1, hi + 2.5, t.pos[2] + j1 * cz + 1));
    g.boundingBox = box; g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const patches = rank && n >= 1024 ? quadrants(g, (box.min.x + box.max.x) * .5, (box.min.z + box.max.z) * .5) : [g];
    const meshes = [];
    for (const patch of patches) {
      if (rank) plantBounds(patch);
      const m = new THREE.Mesh(patch, this.material); m.name = 'pcgrass'; m.receiveShadow = true; m.castShadow = false; m.matrixAutoUpdate = false; m.sdcStill = true; m.sdcCullBox = !!rank; m.onBeforeRender = this.tick;
      // Keep every quadrant as a direct child of the static grass group.
      meshes.push(m);
    }
    return { mesh: meshes[0] || null, meshes, patches, n, t, bx, bz };
  }
  build(t, bx, bz) { const b = this.start(t, bx, bz); this.step(b); return this.finish(b); }

  // 相机周围绘制距离内还没有的块排队 (近的在前), 超出距离 + 20 m 的释放。真正生成在 pump()
  update(cam) {
    if (!cam) return; this.cam = { x: cam.x, y: cam.y, z: cam.z }; if (!this.on) return;
    const far = this.far * this.distanceScale; this.material.userData.sdcGrass.sdcGrassFar.value = far;
    const dist = (t, bx, bz) => {
      const N = t.grass.N, bw = BLOCK * (t.size[0] / N), bd = BLOCK * (t.size[2] / N), x1 = -(t.pos[0] + bx * bw), x0 = x1 - bw, z0 = t.pos[2] + bz * bd, z1 = z0 + bd;
      return Math.hypot(Math.max(x0 - cam.x, 0, cam.x - x1), Math.max(z0 - cam.z, 0, cam.z - z1));
    };
    for (const [key, b] of this.blocks) { const d = dist(b.t, b.bx, b.bz); if (d > far + 20) this.drop(key, b); }
    this.material.userData.sdcGrass.sdcThin.value = this.thins && PX.grass > 0 ? 1 : 0;
    const want = this.queue = [], job = this.job; let keep = false;
    for (const t of this.terrain.tiles) {
      if (!t.grass) continue; const N = t.grass.N, nb = t.grassNb, bw = BLOCK * (t.size[0] / N), bd = BLOCK * (t.size[2] / N), u = -cam.x - t.pos[0], v = cam.z - t.pos[2];
      const cl = q => Math.min(nb - 1, Math.max(0, Math.floor(q))), x0 = cl((u - far) / bw - .01), x1 = cl((u + far) / bw + .01), z0 = cl((v - far) / bd - .01), z1 = cl((v + far) / bd + .01);
      for (let bz = z0; bz <= z1; bz++) for (let bx = x0; bx <= x1; bx++) {
        const d = dist(t, bx, bz); if (!(d < far)) continue; const key = `${t.meta.name}:${bx}:${bz}`; if (this.blocks.has(key)) continue;
        if (job?.key === key) keep = true; else want.push({ d, key, t, bx, bz });
      }
    }
    if (!keep) this.job = null; want.sort((a, b) => a.d - b.d); this.count();
  }
  // 每帧调一次: 由近到远接着做, 到点就停 (做到一半的块下一帧继续)。返回还剩几块
  pump(budgetMs = 1.5) {
    if (!this.on || !this.job && !this.queue.length) return 0;
    const end = performance.now() + budgetMs; let made = 0;
    do {
      if (!this.job) { const w = this.queue.shift(); if (!w) break; this.job = this.start(w.t, w.bx, w.bz); this.job.key = w.key; }
      if (!this.step(this.job, end)) break;
      const b = this.finish(this.job); this.blocks.set(this.job.key, b); this.job = null; this.stats.built++;
      if (b.meshes?.length || b.mesh) { for (const m of b.meshes || [b.mesh]) this.group.add(m); made++; }
    } while (performance.now() < end && (budgetMs === Infinity || made < PER_PUMP));
    this.count(); return this.stats.pending;
  }
  flush() { return this.pump(Infinity); }

  dispose() { this.clear(); this.material.dispose(); this.texture.dispose(); this.base.dispose(); }
}
