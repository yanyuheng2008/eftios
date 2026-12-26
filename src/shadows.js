// shadows.js - 太阳阴影 (任务 40, 2026-12-21 重做)。代替 Three 自带的「一张阴影图, 变了就一帧重画几百次」。
//
// 一张深度贴图数组 (DEPTH16, 硬件比较采样), 四层:
//   会动的一层  人物 / 正在开的门 / 自己的身体 (12–16 米内), 每帧或隔帧画, 只有十来次绘制; 附近没有会动的东西时整趟跳过
//   近处静态    以人为中心 12–16 米, 细, 小物件和散落物也投影
//   远处静态    到「阴影可见度」为止
//   备用        静态那两层要更新时先分很多帧画在这里 (每帧最多十几次绘制), 画完再和旧的换过来, 矩阵跟着层走 → 没有哪一帧突然多画几百次
// 所有层共用一个朝太阳的坐标系 (sdcSunView: 视空间 → 太阳空间, 米), 每层只是平移 + 缩放, 着色器里不用每层一个矩阵, 也不占 varying。
// 层的中心按纹素取整, 走动时边缘不爬。换上新的一层时, 两层都盖得到的地方影子一模一样, 只有边上「近处 → 远处 / 远处 → 没有」的过渡带会搬家: 分两步慢慢挪 (GLIDE), 不在一帧里跳 (2026-12-23)。
//更远的人 (近处那层外) 用胶囊算出来的软影子, 不用画。
// 画图的时机: WebGLShadowMap.render 里转到这里 (lib/three.module.js 的 sdcHook), 主画面还没开始画, 不打断手机显卡那一趟。
import * as THREE from '../lib/three.module.js';
import { budget } from './framebudget.js';
import { ExternalShadowCasters } from './externalShadowCasters.js';

const { sdcHook, ShaderChunk: C } = THREE, V4 = (n) => Array.from({ length: n }, () => new THREE.Vector4(0, 0, 0, -1)), BLOBS = 4;
export const sunUniforms = {
  sdcSunMap: { value: new THREE.DataArrayTexture(null, 1, 1, 1) }, sdcSunView: { value: new THREE.Matrix4() },
  sdcSunBox: { value: V4(3) }, sdcSunZ: { value: V4(3) },   // 0 会动的 / 1 近处 / 2 远处。Box = 中心 xy, 1 / 边长, 层号 (−1 没有); Z = 最靠太阳的 z, 1 / 深度范围, 一个纹素几米, 深度偏移 (米)
  sdcSunWin: { value: V4(2) },   // 近处 / 远处两层的过渡带照哪个框算 (和层的框取小的), 平时就是层自己的框
  sdcSunPrev: { value: V4(2) }, sdcSunMix: { value: new THREE.Vector2() },   // 里头的东西变了才换的一层 (载进来新房子、门关上): 刚换下来的旧层 [框, 深度] 和它还占几成、是哪一层, 淡过去
  sdcSunCfg: { value: new THREE.Vector4(4, 1, 1 / 1024, 1) },   // 采样档 1 / 4 / 9, 影子浓度, 1 / 贴图边长, 边缘柔和倍数
  sdcBlobA: { value: V4(BLOBS) }, sdcBlobB: { value: V4(BLOBS) }, sdcBlobN: { value: 0 },   // 远处的人: A = 脚 xy, 头 xy; B = 脚 z, 头 z, 半径, 浓度
};
Object.assign(sdcHook.uniforms, sunUniforms);

// ---------- 着色器 (装进 Three 的公共片段, 所有受光材质都走这里) ----------
export const SUN_GLSL = `
float sdcLeafSun = 1.0;   // 树叶这一点有没有太阳 (0–1): 逆光透亮要用, 楼影里的树不该透亮
float sdcSunLeak = 0.0;   // 影子里那点「掺的日光」占多少 (影子浓度不到 1): lightingpipe.js 在屋里收掉 (光影丙)
float sdcSunFar = 1.0;   // 1 = 这里没有阴影图管 (太远 / 没开阴影): lightingpipe.js 用室内遮光挡太阳
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	#define SDC_SUN_MAPS
	uniform highp sampler2DArrayShadow sdcSunMap; uniform highp mat4 sdcSunView; uniform highp vec4 sdcSunBox[ 3 ]; uniform highp vec4 sdcSunWin[ 2 ]; uniform highp vec4 sdcSunPrev[ 2 ]; uniform vec2 sdcSunMix; uniform highp vec4 sdcSunZ[ 3 ]; uniform vec4 sdcSunCfg;
	uniform highp vec4 sdcBlobA[ ${BLOBS} ]; uniform highp vec4 sdcBlobB[ ${BLOBS} ]; uniform int sdcBlobN;
	float sdcTap( vec3 q, float layer, vec2 o ) { return texture( sdcSunMap, vec4( q.xy + o, layer, q.z ) ); }
	float sdcQuad( vec3 q, float layer, float r ) {
		return ( sdcTap( q, layer, vec2( -.25, -.75 ) * r ) + sdcTap( q, layer, vec2( .75, -.25 ) * r ) + sdcTap( q, layer, vec2( .25, .75 ) * r ) + sdcTap( q, layer, vec2( -.75, .25 ) * r ) ) * .25;
	}
	// 一层的可见度。P / N = 太阳空间的位置 (米) 和法线。taps: 1 = 一次 (硬件 2×2), 4 = 四次, 9 = 近的硬、远的软 (挡着的东西离得远, 影子边就宽)
	float sdcSunLayer( vec4 B, vec4 Z, vec3 P, vec3 N, float taps ) {
		P += N * Z.z * ( .8 + 1.6 * sqrt( max( 0.0, 1.0 - N.z * N.z ) ) );   // 沿法线挪一点再比, 免得自己挡自己 (越斜挪越多)
		vec3 q = vec3( ( P.xy - B.xy ) * B.z + .5, ( Z.x - P.z - Z.w ) * Z.y ); float t = sdcSunCfg.z, s = sdcSunCfg.w;
		// 单出口：避免部分 WebGL/D3D 编译器在动态分支里把返回值判为未初始化。
		float v = 1.0;
		if ( taps < 2.0 ) {
			v = sdcTap( q, B.w, vec2( 0.0 ) );
		} else {
			float a = sdcQuad( q, B.w, t * s ); v = a;
			if ( taps >= 5.0 ) {
				// 半影: 只看离这里 1.2 米以外的遮挡物, 用宽的一圈 (约 7 厘米) 求软边; 1.2 米以内的照窄的算。全亮 / 全黑的地方省掉后一半
				vec3 f = vec3( q.xy, q.z - 1.2 * Z.y ); float w = .07 * s * B.z, b = ( sdcTap( f, B.w, vec2( 0.0 ) ) + 4.0 * sdcQuad( f, B.w, w ) ) * .2;
				v = b;
				if ( a <= .999 && b >= .001 ) v *= clamp( 1.0 - sdcQuad( f, B.w, t * s ) + a, 0.0, 1.0 );
			}
		}
		return v;
	}
	float sdcEdge( vec4 B, vec2 p ) { vec2 a = abs( p - B.xy ) * B.z * 2.0; return B.w < 0.0 ? 2.0 : max( a.x, a.y ); }
	float sdcSunFade( float v, float which, vec3 P, vec3 N, float taps ) { return sdcSunMix.y == which && sdcEdge( sdcSunPrev[ 0 ], P.xy ) < 1.0 ? mix( v, sdcSunLayer( sdcSunPrev[ 0 ], sdcSunPrev[ 1 ], P, N, taps ), sdcSunMix.x ) : v; }
	// 太阳可见度 0–1 (含影子浓度)。viewPos = 视空间位置, n = 视空间几何法线 (不带法线贴图)
	float sdcSunVisibility( vec3 viewPos, vec3 n ) {
		vec3 P = ( sdcSunView * vec4( viewPos, 1.0 ) ).xyz, N = mat3( sdcSunView ) * n; float v = 1.0, k = 0.0, taps = sdcSunCfg.x;
		float e = max( sdcEdge( sdcSunBox[ 1 ], P.xy ), sdcEdge( sdcSunWin[ 0 ], P.xy ) ); if ( e < 1.0 ) { k = 1.0 - smoothstep( .8, 1.0, e ); v = sdcSunFade( sdcSunLayer( sdcSunBox[ 1 ], sdcSunZ[ 1 ], P, N, taps ), 1.0, P, N, taps ); }
		sdcSunFar = 0.0;
		if ( k < 1.0 ) {
			float e2 = max( sdcEdge( sdcSunBox[ 2 ], P.xy ), sdcEdge( sdcSunWin[ 1 ], P.xy ) ), f = 1.0, o = smoothstep( .88, 1.0, e2 ); if ( e2 < 1.0 ) f = mix( sdcSunFade( sdcSunLayer( sdcSunBox[ 2 ], sdcSunZ[ 2 ], P, N, min( taps, 4.0 ) ), 2.0, P, N, min( taps, 4.0 ) ), 1.0, o );
			v = mix( f, v, k ); sdcSunFar = o * ( 1.0 - k );
		}
		float d = sdcEdge( sdcSunBox[ 0 ], P.xy ); if ( d < 1.0 ) v = min( v, mix( sdcSunLayer( sdcSunBox[ 0 ], sdcSunZ[ 0 ], P, N, min( taps, 4.0 ) ), 1.0, smoothstep( .85, 1.0, d ) ) );
		if ( sdcBlobN > 0 && v > 0.0 ) for ( int i = 0; i < ${BLOBS}; i ++ ) {
			if ( i >= sdcBlobN ) break; vec4 A = sdcBlobA[ i ], H = sdcBlobB[ i ]; vec2 u = A.zw - A.xy, w = P.xy - A.xy; float h = clamp( dot( w, u ) / max( dot( u, u ), 1e-4 ), 0.0, 1.0 );
			if ( P.z < mix( H.x, H.y, h ) ) v = min( v, 1.0 - H.w * ( 1.0 - smoothstep( H.z * .45, H.z * 1.35, length( w - u * h ) ) ) );
		}
		float w = mix( 1.0, v, sdcSunCfg.y ); sdcSunLeak = ( 1.0 - v ) * ( 1.0 - sdcSunCfg.y ) / max( w, 1e-3 ); return w;
	}
#endif
`;
{
  const cut = (s, a, b) => { const i = s.indexOf(a), j = b ? s.indexOf(b, i) : s.length; if (i < 0 || j < 0) throw Error('着色器片段变了, 阴影接不上: ' + a.slice(0, 40)); return [s.slice(0, i), s.slice(j)]; };
  // 片元: Three 的阴影采样整段不要 (全项目只有太阳有实时阴影)
  { const [a] = cut(C.shadowmap_pars_fragment, '#ifdef USE_SHADOWMAP'); C.shadowmap_pars_fragment = a + SUN_GLSL; }
  { const [a, b] = cut(C.lights_fragment_begin, '#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )', 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );\n\t}\n\t#pragma unroll_loop_end\n#endif\n#if ( NUM_RECT_AREA_LIGHTS');
    C.lights_fragment_begin = a + `#if UNROLLED_LOOP_INDEX == 0 && defined( SDC_SUN_MAPS )
		#ifdef SDC_LEAF
		vec3 sdcShAt = geometryPosition;
		#ifdef SDC_GRASS
		sdcShAt += viewMatrix[ 1 ].xyz * 0.2;   // 草: 抬高 20 厘米再查。草根埋在地面下 3 厘米, 照原位查是落在地形自己的影子里, 每丛底下一道黑线
		#endif
		if ( receiveShadow && sdcSunCfg.x > 0.0 ) { sdcLeafSun = sdcSunVisibility( sdcShAt, nonPerturbedNormal ); directLight.color *= sdcLeafSun; }   // 树叶背着光也要问一次: 逆光透亮 (lightingpipe.js) 只该在晒得到的地方
		#else
		if ( receiveShadow && sdcSunCfg.x > 0.0 && dot( geometryNormal, directLight.direction ) > 0.0 ) directLight.color *= sdcSunVisibility( geometryPosition, nonPerturbedNormal );   // 背光面本来就没有太阳, 不采
		#endif
		#endif
		` + b;
    const x = 'DirectionalLightShadow directionalLightShadow;', t = C.lights_fragment_begin; if (!t.includes(x)) throw Error('着色器片段变了: ' + x); C.lights_fragment_begin = t.replace(x, ''); }
  C.shadowmask_pars_fragment = 'float getShadowMask() { return 1.0; }';
  // 顶点: 不再传阴影坐标
  { const s = C.shadowmap_pars_vertex, [a, b] = cut(s, '#if NUM_DIR_LIGHT_SHADOWS > 0', '#if NUM_SPOT_LIGHT_SHADOWS > 0'); C.shadowmap_pars_vertex = a + b; }
  { const s = C.shadowmap_vertex, [a, b] = cut(s, '#if NUM_DIR_LIGHT_SHADOWS > 0\n\t\t#pragma', '#if NUM_POINT_LIGHT_SHADOWS > 0\n\t\t#pragma'); C.shadowmap_vertex = a + b; }
}

// ---------- 画阴影图 ----------
const depth = (o) => new THREE.MeshDepthMaterial({ depthPacking: THREE.BasicDepthPacking, side: THREE.DoubleSide, colorWrite: false, ...o });   // 双面: 单面的墙 / 屋顶朝哪边都挡光
const solidMat = (m) => m.visible && !m.transparent && !m.polygonOffset && !m.userData.water, holes = (m) => m.alphaTest > 0 && !!m.map;
const _v = new THREE.Vector3(), _p = new THREE.Vector4(), I4 = new THREE.Matrix4();
export const JOB = { near: 1, far: 2 };
// 换层: 新的画好以后先不换。过渡带照「两层都盖得到」慢慢收 (旧框不动, 另一个框从旧的挪到新的), 收完那一刻换层 —— 换前换后画面一样; 再照新的慢慢放开。各 GLIDE 秒, 不多画也不多采样
//   里头的东西变了的 (刚载进来的房子、关上的门, J.fresh): 换完再淡过去, 这 GLIDE 秒里那一层多采一次, 旧层留着不许画
const GLIDE = .18, LEAD = .3, ease = k => k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k);

export class SunShadows {
  constructor(lighting) {
    this.L = lighting; this.on = false; this.cfg = { size: 1024, near: 14, far: 70, taps: 4, every: 1, quota: 14, bots: 4, small: .5 };
    this.cam = new THREE.OrthographicCamera(); this.cam.matrixAutoUpdate = this.cam.matrixWorldAutoUpdate = false; this.right = new THREE.Vector3(1, 0, 0); this.up = new THREE.Vector3(0, 1, 0); this.dir = new THREE.Vector3(0, 0, 1);
    this.mats = { inst: depth(), mesh: depth(), skin: depth() }; this.holed = new Map(); this.light = { isDirectionalLight: true }; this.externalCasters = new ExternalShadowCasters();
    this.live = [null, null, null]; this.from = [null, null, null]; this.old = null; this.t = 0; this.vel = { x: 0, z: 0 }; this.eye0 = { x: 0, z: 0 }; this.at0 = -1; this.free = [1, 2, 3]; this.job = null; this.due = { 1: 0, 2: 0 }; this.dirty = { 1: true, 2: true }; this.dyn = []; this.frame = 0; this.stats = { near: 0, far: 0, dyn: 0, job: 0, maxDraws: 0, draws: 0, layers: 0 }; this.looseSig = 0;
    this.setSun(lighting.sunDir); sdcHook.shadow = this;
  }
  // 光照的东西从哪来: raid (地图、人、门、散落物、自己)
  attach(raid) {
    if (this.raid && this.raid !== raid) { this.externalCasters.clear(); this.externalChanged(); }
    this.raid = raid; this.topY = undefined; const w = this.world = raid.map?.world || null, T = raid.map?.pcTerrain;
    if (w && !w.sdcUnload) { const f = w.sdcUnload = w.unload; w.unload = (e) => { sdcHook.shadow?.forget?.(w.geo.get(e.id)); return f.call(w, e); }; }   // 网格卸载前: 停掉还要画它的那一轮
    this.extra = []; raid.map?.group?.traverse((o) => { if (o.isMesh && o.castShadow && !o.userData.sdcExternalShadowCaster && o.parent !== T?.group && !o.userData.sdcBatch && o.parent !== w?.shown && !/^door:/.test(o.parent?.name || '')) this.extra.push(o); });   // 自绘补给箱之类
  }
  // Explicit lifetime: sun/quality reset retains active providers; a new Raid or
  // disposal clears them. External actors never spend the normal Bot quota.
  addExternalCasters(owner, provider) { const ok = this.externalCasters.add(owner, provider); this.externalChanged(); return ok; }
  removeExternalCasters(owner) { const ok = this.externalCasters.remove(owner); if (ok) this.externalChanged(); return ok; }
  externalChanged() { this.dyn.length = 0; this.dynBox = this.live[0] = null; this.done = false; this.publish(); }
  setSun(d) {   // 太阳换方向: 所有层作废重画
    this.dir.copy(d).normalize(); this.right.set(0, 1, 0).cross(this.dir); if (this.right.lengthSq() < 1e-6) this.right.set(1, 0, 0); this.right.normalize(); this.up.crossVectors(this.dir, this.right);
    this.cam.matrixWorld.makeBasis(this.right, this.up, this.dir); this.cam.matrixWorldInverse.copy(this.cam.matrixWorld).transpose(); this.reset();
  }
  reset() { this.job = this.old = null; this.live[0] = null; for (const k of [1, 2]) { this.from[k] = null; if (this.live[k]) this.free.push(this.live[k].layer); this.live[k] = null; this.dirty[k] = true; this.due[k] = 0; } this.free = [1, 2, 3]; this.publish(); }
  configure(c) {
    if (!c.enabled) c = { ...c, size: 4 };   // 关了阴影: 着色器还是同一份 (每层都标「没有」, 一次也不采), 只要一张最小的深度图占位。以前关阴影 = 全部材质换一套着色器, 局里切到省电档走到哪编到哪, 一个 220–330 毫秒 (iPad 2026-12-23)
    // 设置没变就什么都不动; 只改了范围 / 细节: 旧影子留着用, 新的画好再换。以前一律 reset: 自动减负每换一级 (applyVideo) 影子当场全没、过几十帧才画回来, 整片一亮一暗 (安卓平板走动时闪, 2026-12-23)
    const C = this.cfg, old = C.size, was = this.on, same = was && Object.keys(c).every(k => C[k] === c[k]); if (same) return; Object.assign(C, c); this.on = !!C.enabled;
    if (old !== C.size || !this.on || !was) { this.drop(); this.reset(); } else { this.job = null; this.markDirty(); this.due[1] = this.due[2] = 0; }
    const U = sunUniforms.sdcSunCfg.value; U.x = this.on ? this.cfg.taps : 0; U.z = 1 / this.cfg.size; if (!this.on) sunUniforms.sdcBlobN.value = 0;
  }
  setStyle(st) { const U = sunUniforms.sdcSunCfg.value; U.y = st.shadowIntensity; U.w = st.shadowRadius > 1 ? 1.5 : .8; }
  markDirty() { this.dirty[1] = this.dirty[2] = true; }
  toSun(x, y, z, out) { const r = this.right, u = this.up, d = this.dir; return out.set(r.x * x + r.y * y + r.z * z, u.x * x + u.y * y + u.z * z, d.x * x + d.y * y + d.z * z); }
  box(x, y, z, half) {   // 以一点为中心的一层: 中心按纹素取整; 深度范围 = 盒子里的地面起伏 + 朝太阳那边的东西 (至少 70 米高, 有高楼的图按最高的楼算: 中心区正午有 28% 该在楼影里的街面被晒着)
    const p = this.toSun(x, y, z, new THREE.Vector3()), texel = 2 * half / this.cfg.size, s = Math.max(.2, this.dir.y), zr = half * Math.sqrt(1 - s * s) / s + 6;
    return { cx: Math.round(p.x / texel) * texel, cy: Math.round(p.y / texel) * texel, half, texel, top: p.z + zr + Math.min(900, this.tallAt(y) / s), bot: p.z - zr - 35, x, y, z };
  }
  // 这一点往上最高的投影件有多高 (米)
  tallAt(y) {
    const W = this.world; if (!W?.meshes?.length) return 70;
    if (this.topY === undefined) { let m = -1e9; for (const e of W.meshes) if (e.bounds && (e.kind === 'arch' || e.kind === 'detail') && e.wsize > 30) for (let k = 0; k < e.n; k++) m = Math.max(m, e.cy[k] + e.bounds[k * 3 + 1]); this.topY = m; }
    return Math.min(320, Math.max(70, this.topY - y));
  }
  // 每帧开画之前 (raid.renderFrame → lighting.update): 定这一帧要画什么, 只动脚本不碰显卡
  update(eye, t) {
    this.done = false; if (!this.on) return; this.frame++; this.t = t; const c = this.cfg, want = (k, half, step, gap) => {
      const L = this.live[k], d = L ? Math.hypot(L.x - eye.x, L.y - eye.y, L.z - eye.z) : Infinity;
      return !L || d > half * step || t >= this.due[k] && (this.dirty[k] || d > 1.5 && t > this.due[k] + gap);
    };
    if (this.job && Math.hypot(this.job.x - eye.x, this.job.y - eye.y, this.job.z - eye.z) > this.job.half * .6) this.cancel();   // 传送 / 跑太远: 这一轮白画了
    if (this.job?.ready != null && (t >= this.job.ready + GLIDE || t < this.job.ready)) this.swap(this.job);
    this.loot(eye, t);
    // 这一层要等画好、过渡带挪完 (约 LEAD 秒) 才换上去: 跑着的时候中心往前放一点, 换上去时人正好走到, 不然近处清楚的影子总落在后面
    const dt = t - this.at0, V = this.vel; if (dt > 0) { const q = dt < .2 ? Math.min(1, dt * 8) : 1; V.x += ((eye.x - this.eye0.x) / dt - V.x) * q; V.z += ((eye.z - this.eye0.z) / dt - V.z) * q; const n = Math.hypot(V.x, V.z); if (n > 9 || dt >= .2) V.x = V.z = 0; } this.at0 = t; this.eye0.x = eye.x; this.eye0.z = eye.z;
    if (!this.job && !this.old) { const n = want(1, c.near, .25, 6), f = want(2, c.far, .18, 8), N = this.live[1], soon = f && !this.ahead && N && Math.hypot(N.x - eye.x, N.z - eye.z) > N.half * .1, k = n && f ? this.last === 1 && N ? 2 : 1 : n || soon ? 1 : f ? 2 : 0; if (k) { this.last = k; this.ahead = k === 1 && f; this.start(k, { x: eye.x + V.x * LEAD, y: eye.y, z: eye.z + V.z * LEAD }); } }   // 两层都要换时轮着来: 一直跑的时候近处那层总也不够新, 不能把远处的饿死; 轮到远处时近处的也快该换了 (soon) → 先换一次近处的, 免得远处那轮没完近处的已经落后太多
    // 会动的
    const sun = this.L.sunSeen !== false; this.dyn.length = 0; let L = null;
    if (c.near && (this.frame % c.every === 0 || !this.live[0])) {
      const e = this.L.fwd, h = Math.min(c.near, 15); L = this.box(eye.x + (e ? e.x * h * .5 : 0), eye.y, eye.z + (e ? e.z * h * .5 : 0), h); this.gather(L, eye, sun); this.dynBox = L;
    }
    if (L && !this.dyn.length) { this.live[0] = null; this.dynBox = null; }
    this.blobs(eye); this.publish();
  }
  // 在不在会动的那一层里 (ai.js poseBots: 看不见的人只要影子可能看得见, 姿势也要算)
  wants(b) { const L = this.dynBox || this.live[0]; if (!this.on || !this.cfg.near) return false; const e = this._eye ||= new THREE.Vector3(); return Math.hypot(b.x - e.x, b.y - e.y, b.z - e.z) < Math.min(this.cfg.near, 15) * 1.2 && (!L || this.inside(L, b.x, b.y + .9, b.z, 1.2)) && this.casts(b.x, b.y, b.z); }
  inside(L, x, y, z, r) { const p = this.toSun(x, y, z, _v); return Math.abs(p.x - L.cx) < L.half + r && Math.abs(p.y - L.cy) < L.half + r; }
  // 一个站在 (x, y, z) 的人, 他的影子 (或他自己) 在不在画面里: 不在就不用画, 自己平视时影子在脚下, 根本看不到
  casts(x, y, z, tall = 1.75) {
    const c = this.raid?.camera; if (!c) return true; if (this._fk !== this.frame) { this._fk = this.frame; c.updateMatrixWorld(); (this._fr ||= new THREE.Frustum()).setFromProjectionMatrix((this._fm ||= new THREE.Matrix4()).multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)); }
    const d = this.dir, k = tall / Math.max(.25, d.y), S = this._sp ||= new THREE.Sphere(); S.radius = .45; for (const u of [.15, .55, .95]) { S.center.set(x - d.x * k * u, y + .05, z - d.z * k * u); if (this._fr.intersectsSphere(S)) return true; } return false;
  }
  // since: 停下来的门 / 不动了的尸体, 静态层里有了就不用再每帧画。新的一层还在淡进来 (old) 时照旧层算: 淡完再撤, 不然影子先没了再淡回来
  gather(L, eye, sun) {
    const R = this.raid, out = this.dyn, since = (this.old?.k === 1 ? this.old : this.live[1])?.at ?? -1; (this._eye ||= new THREE.Vector3()).copy(eye); if (!R) return;
    const near = []; for (const b of R.bots || []) { const ch = b.char; if (!ch || b.primed === 1 || ch.dead && ch.still && (ch.sunAt ??= this.t) < since) continue; if (!ch.root.visible && !ch.still && ch.dead) continue; if (this.inside(L, b.x, b.y + .9, b.z, .8) && (ch.root.visible || this.casts(b.x, b.y, b.z))) near.push([Math.hypot(b.x - eye.x, b.z - eye.z), ch]); }
    if (near.length > this.cfg.bots) { near.sort((a, b) => a[0] - b[0]); near.length = this.cfg.bots; }
    for (const [, ch] of near) this.person(ch, out);
    for (const d of R.doors?.list || []) { if (d.k !== d.target) { d.sunAt = this.t; d.sunMoved = true; } else if (d.sunMoved) { d.sunMoved = false; this.markDirty(); this.due[1] = 0; } if (d.sunAt == null || d.sunAt < since || !d.pivot.visible || !this.inside(L, d.o.x, d.o.y + 1, d.o.z, 1.5)) continue; for (const m of d.pivot.children) if (m.castShadow) out.push([m, this.mats.mesh]); }
    if (sun && R.bodyShadow && this.casts(R.player.x, R.player.y, R.player.z)) R.bodyShadow(out, this.mats.skin);
    this.externalCasters.collect(L, this, out, solidMat, holes);
  }
  person(ch, out) {
    if (!ch.root.visible && !ch.still) { ch.root.visible = true; ch.root.updateMatrixWorld(true); ch.root.visible = false; }   // 不在画面里的人, 世界矩阵没人算
    for (const q of ch.meshes) out.push([q.sm, this.mats.skin]); if (ch.gun?.visible) { const m = ch.gun.children[0]?.userData.mesh; if (m) out.push([m, this.mats.mesh]); } }
  // 更远的人: 胶囊影子, 着色器里算
  blobs(eye) {
    const R = this.raid, A = sunUniforms.sdcBlobA.value, B = sunUniforms.sdcBlobB.value, L = this.live[0] || this.dynBox; let n = 0; if (R?.bots && this.cfg.far) {
      const list = []; for (const b of R.bots) { if (!b.char || !b.char.root.visible || b.char.dead && b.char.still) continue; const d = Math.hypot(b.x - eye.x, b.z - eye.z); if (d < 90) list.push([d, b]); } list.sort((a, b) => a[0] - b[0]);
      for (const [, b] of list) {
        if (n >= BLOBS) break; let k = 1; const f = this.toSun(b.x, b.y, b.z, _v), fx = f.x, fy = f.y, fz = f.z; if (L) { const e = Math.max(Math.abs(fx - L.cx), Math.abs(fy - L.cy)) / L.half; k = Math.min(1, Math.max(0, (e - .85) / .15)); } if (k <= 0) continue;
        const low = b.char.dead || b.prone, h = this.toSun(b.x, b.y + (low ? .35 : b.crouch ? 1.15 : 1.68), b.z, _v); A[n].set(fx, fy, h.x, h.y); B[n].set(fz + .25, h.z, low ? .5 : .3, .85 * k); n++;
      }
    }
    sunUniforms.sdcBlobN.value = n;
  }
  // 这一层里的地形块 (put 逐块交出去), 返回一共多少个索引
  ground(J, put) {
    const T = this.raid?.map?.pcTerrain; let n = 0; if (!T?.group?.visible) return 0;
    for (const m of T.group.children) { const b = m.castShadow && m.visible && m.geometry.boundingBox; if (b) { const c = b.getCenter(_v), r = b.min.distanceTo(b.max) / 2, x = c.x, y = c.y, z = c.z; if (this.inside(J, x, y, z, r)) { n += m.geometry.index?.count || 0; put?.(m); } } } return n;
  }
  // 近处的散落物 / 尸体变了 (捡走、丢下): 每 0.3 秒看一次
  loot(eye, t) {
    if (t < (this.lootT || 0) || !this.raid) return; this.lootT = t + .3; let h = 0; const r = this.cfg.near;
    for (const l of this.raid.loose || []) if (!l.taken && l.mesh?.children.length && Math.abs(l.x - eye.x) < r && Math.abs(l.z - eye.z) < r && Math.abs(l.y - eye.y) < 6) h = (h * 31 + Math.round(l.x * 50) * 7 + Math.round(l.z * 50)) | 0;
    for (const b of this.raid.bots || []) if (b.char?.dead && b.char.still && Math.abs(b.x - eye.x) < r && Math.abs(b.z - eye.z) < r) h = (h * 31 + b.id + 1) | 0;
    // 画这一层时地形还是远处的粗块 (刚传送过来、跑得太快), 后来换细了: 粗块鼓出来的地方会留一条假影子, 重画
    for (const k of [1, 2]) { const L = this.live[k]; if (L?.ground && !this.dirty[k] && this.job?.k !== k && this.ground(L) > L.ground * 2) { this.dirty[k] = true; this.due[k] = 0; } }
    if (h !== this.looseSig) { if (this.live[1] && t - this.live[1].at > .1) { this.dirty[1] = true; this.due[1] = 0; } this.looseSig = h; }
  }
  // ---- 静态层: 一轮 = 挑投影件 (分帧) → 画到备用层 (分帧) → 换上去 ----
  start(k, eye) {
    const c = this.cfg, J = this.box(eye.x, eye.y, eye.z, k === 1 ? c.near : c.far); J.fresh = this.dirty[k]; this.dirty[k] = false; this.due[k] = this.t + (k === 1 ? 1.2 : 2.5);   // 「有网格载入」这类改动攒一会儿再重画; 门 / 散落物变了和人走开了不等
    Object.assign(J, { k, layer: this.free[this.free.length - 1], at: this.t, it: this.world ? this.world.geo.entries() : null, items: [], holed: [], pages: new Map(), i: -1, frames: 0, lit: this.world?.occl?.sunOk(this.L.sun) }); this.job = J;
    if (!this.world) this.others(J);
  }
  cancel() { const J = this.job; if (!J) return; this.dirty[J.k] = true; this.due[J.k] = 0; this.job = null; }
  forget(g) { if (!g) return; if (g.sunTwin) { for (const t of g.sunTwin) t?.im.dispose(); g.sunTwin = null; } if (this.job && this.job.ready == null) this.cancel(); }   // 已经画好在等换的不用停
  // 一种网格一级 LOD 的材质段 → 投影要画的段: 不镂空的挨着的并成一段, 一次画完
  plan(g, l) {
    const P = g.sunPlan ||= []; if (P[l]) return P[l]; const geo = g.lods[l], ms = [].concat(g.ims[l].material), all = geo.index ? geo.index.count : geo.attributes.position.count, out = [];
    const G = geo.groups.length ? geo.groups : [{ start: 0, count: all, materialIndex: 0 }];
    for (const { start, count, materialIndex } of G) { const m = ms[materialIndex] || ms[0]; if (!count || !solidMat(m)) continue; const h = holes(m) ? m : null, last = out[out.length - 1]; if (last && !h && !last.mat && last.start + last.count === start) last.count += count; else out.push({ start, count, materialIndex: 0, mat: h }); }
    return P[l] = out;
  }
  collect(J, ms) {
    const W = this.world, t0 = performance.now(), near = J.k === 1, r = this.right, u = this.up, d = this.dir, arx = Math.abs(r.x), ary = Math.abs(r.y), arz = Math.abs(r.z), aux = Math.abs(u.x), auy = Math.abs(u.y), auz = Math.abs(u.z), adx = Math.abs(d.x), ady = Math.abs(d.y), adz = Math.abs(d.z);
    const hit = (x, y, z, hx, hy, hz) => Math.abs(r.x * x + r.y * y + r.z * z - J.cx) < J.half + arx * hx + ary * hy + arz * hz && Math.abs(u.x * x + u.y * y + u.z * z - J.cy) < J.half + aux * hx + auy * hy + auz * hz && (z = d.x * x + d.y * y + d.z * z, y = adx * hx + ady * hy + adz * hz, z - y < J.top && z + y > J.bot);
    let n = 0; for (;;) {
      const next = J.it.next(); if (next.done) { J.it = null; this.others(J); return true; } const [id, g] = next.value, e = W.meshes[id];
      if (g.up && e.bounds && !g.fims && e.act && e.na && (e.kind === 'arch' || e.kind === 'detail') && e.wsize >= (near ? this.cfg.small : 2)) {
        const X = e.box; if (hit(X[0], X[1], X[2], X[3], X[4], X[5])) {
          const lit = J.lit && e.lit, b = e.bounds, un = e.unbaked, S = [null, null, null];
          for (let q = 0; q < e.na; q++) {
            const k = e.act[q], li = e.st[k] - 1; if (li < 0 || lit && !lit[k]) continue; const i = k * 3; if (!hit(e.cx[k], e.cy[k], e.cz[k], b[i], b[i + 1], b[i + 2])) continue;
            const bl = g.bk?.[li]; if (bl) { if (!g.committed) continue; if (!(un && un[k])) { for (const s of bl.secs) if (s.page && solidMat(s.mat)) this.seg(J, s.page, s.mat, s.i0 + k * s.ni, s.ni); continue; } }
            (S[li] ||= []).push(k);
          }
          for (let l = 0; l < 3; l++) if (S[l] && g.lods[l]) this.twin(J, g, l, e, S[l]);
        }
      }
      if (!(++n & 31) && performance.now() - t0 > ms) return false;
    }
  }
  // 合批页里的一段
  seg(J, page, mat, start, count) {
    let P = J.pages.get(page); if (!P) J.pages.set(page, P = { page, mat: holes(mat) ? mat : null, n: 0, s: new Int32Array(8), c: new Int32Array(8) });
    if (P.n && P.s[P.n - 1] + P.c[P.n - 1] * 2 === start * 2) { P.c[P.n - 1] += count; return; }
    if (P.n === P.s.length) { const a = new Int32Array(P.n * 2), b = new Int32Array(P.n * 2); a.set(P.s); b.set(P.c); P.s = a; P.c = b; } P.s[P.n] = start * 2; P.c[P.n++] = count;
  }
  // 实例化的: 影子自己一份实例矩阵 (不动主画面那份, 主画面那边不用再把「只投影」的排进去)
  twin(J, g, l, e, list) {
    const T = g.sunTwin ||= [null, null, null], n = list.length; let t = T[l]; if (!t || t.cap < n) { t?.im.dispose(); const cap = Math.min(e.n, Math.ceil(n * 1.5)); t = T[l] = { cap, im: new THREE.InstancedMesh(g.lods[l], this.mats.inst, cap) }; t.im.matrixAutoUpdate = false; t.im.frustumCulled = false; }
    const a = t.im.instanceMatrix, A = a.array, M = e.mats; for (let q = 0, o = 0; q < n; q++) for (let i = list[q] * 16, z = i + 16; i < z;) A[o++] = M[i++];
    a.clearUpdateRanges(); a.addUpdateRange(0, n * 16); a.needsUpdate = true; t.im.count = n;
    for (const p of this.plan(g, l)) (p.mat ? J.holed : J.items).push([t.im, p.mat ? this.holedMat(p.mat, 1) : this.mats.inst, p]);
  }
  holedMat(m, inst) {   // 镂空材质 (树叶、铁丝网) 的深度版; 实例化和普通网格各一份, 免得 Three 来回换程序
    let H = this.holed.get(m); if (!H) { this.holed.set(m, H = [null, null]); H.gone = () => { m.removeEventListener('dispose', H.gone); for (const x of H) x?.dispose(); this.holed.delete(m); }; m.addEventListener('dispose', H.gone); }
    const x = H[inst] ||= depth({ alphaTest: m.alphaTest, map: m.map }); if (x.map !== m.map) x.map = m.map; x.alphaTest = m.alphaTest; return x;
  }
  // 不在 meshworld 里的投影件
  others(J) {
    const R = this.raid, near = J.k === 1, T = R?.map?.pcTerrain, put = (m) => J.items.push([m, m.isSkinnedMesh ? this.mats.skin : m.isInstancedMesh ? this.mats.inst : this.mats.mesh]);
    J.ground = T ? this.ground(J, put) : 0;
    for (const m of this.extra || []) put(m);
    if (!R) return;
    for (const d of R.doors?.list || []) if (d.pivot.visible && d.k === d.target && this.inside(J, d.o.x, d.o.y + 1, d.o.z, 1.5)) for (const m of d.pivot.children) if (m.castShadow) put(m);
    if (near) {
      for (const l of R.loose || []) { const m = l.mesh?.children[0]; if (m && l.mesh.visible && !l.taken && l.size > .12 && this.inside(J, l.x, l.y, l.z, .3)) put(m); }
      for (const b of R.bots || []) if (b.char?.dead && b.char.still && this.inside(J, b.x, b.y + .3, b.z, 1)) for (const q of b.char.meshes) put(q.sm);
    }
  }
  // ---- 显卡这边 ----
  ensure(r) {
    if (this.tex) return true; const gl = r.getContext(), N = this.cfg.size, tex = this.tex = gl.createTexture(), st = r.state; this.gl = gl;
    st.activeTexture(gl.TEXTURE0); st.bindTexture(gl.TEXTURE_2D_ARRAY, tex); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT16, N, N, 4);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
    const w = this.wrap = new THREE.DataArrayTexture(null, N, N, 4); r.properties.get(w).__webglTexture = tex; sunUniforms.sdcSunMap.value = w;   // version 停在 0: Three 只管绑, 不会来传内容
    this.rts = [0, 1, 2, 3].map((i) => {
      const fbo = gl.createFramebuffer(), rt = new THREE.WebGLRenderTarget(N, N, { depthBuffer: true }); st.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, tex, 0, i); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
      if (!i && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) console.warn('阴影图帧缓冲不完整'); r.setRenderTargetFramebuffer(rt, fbo); return { rt, fbo };
    }); r.setRenderTarget(r.getRenderTarget(), r.getActiveCubeFace(), r.getActiveMipmapLevel()); this.r = r; return true;   // 建的时候改绑过帧缓冲: 换回正要画的那个
  }
  drop() { const gl = this.gl; if (!this.tex || !gl) return; for (const { rt, fbo } of this.rts) { this.r.state.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fbo); this.r.setRenderTargetFramebuffer(rt, undefined); } this.r.state.unbindTexture(); gl.deleteTexture(this.tex); this.r.properties.remove(this.wrap); this.tex = null; sunUniforms.sdcSunMap.value = this.blank ||= new THREE.DataArrayTexture(null, 1, 1, 1); }
  bind(r, layer, L, clear) {
    const { rt } = this.rts[layer], N = this.cfg.size, st = r.state, c = this.cam; this.moved = true; r.setRenderTarget(rt); st.viewport(_p.set(0, 0, N, N)); st.setScissorTest(false); st.buffers.depth.setTest(true); st.buffers.depth.setMask(true); st.setBlending(THREE.NoBlending);
    if (clear) this.gl.clearBufferfv(this.gl.DEPTH, 0, ONE);
    c.projectionMatrix.makeOrthographic(L.cx - L.half, L.cx + L.half, L.cy + L.half, L.cy - L.half, -L.top, -L.bot, c.coordinateSystem); c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
  }
  // Three 每次 render 都会调 (倍镜一帧两次): 参数按这一遍的相机换, 阴影图一帧只画一次
  render(r, scope, scene, camera) {
    this.ensure(r); if (!this.on) return; sunUniforms.sdcSunView.value.multiplyMatrices(this.cam.matrixWorldInverse, camera.matrixWorld);
    const sun = this.L.sun.shadow, warm = sun.needsUpdate && scene.children.find((o) => o.children[0]?.layers.mask === 1 << 31 >>> 0); sun.needsUpdate = false; if (this.done && !warm) return;
    const back = r.getRenderTarget(), face = r.getActiveCubeFace(), mip = r.getActiveMipmapLevel(), S = this.stats, Z = r.state.buffers?.depth, rev = Z?.getReversed?.(); let draws = 0; if (rev) Z.setReversed(false);   // 阴影图还是平常的 0 近 1 远 (世界用反向深度, 见 upscale.js reversed)
    try {
      if (warm) this.warm(r, scope, warm);
      if (!this.done) {
        this.done = true; const J = this.job, first = J && !this.live[J.k], busy = !first && budget.used > 0, quota = first ? this.cfg.quota * 3 : busy ? this.cfg.quota >> 1 : this.cfg.quota;   // 这一帧在上传新网格 / 贴图: 阴影让一半, 别叠在一起
        if (this.dyn.length) { const L = this.dynBox; this.bind(r, 0, L, true); for (const [o, m, group] of this.dyn) { scope.sdcDraw(o, this.cam, m, group || null); draws++; } L.layer = 0; this.live[0] = L; }
        S.dyn = this.dyn.length;
        if (J) { J.frames++; const open = first && this.L.opening; if (J.it) { do { this.collect(J, open ? 50 : busy ? .25 : .5); } while (open && J.it); } else if (J.ready == null) draws += this.paint(r, scope, J, open ? Infinity : quota); if (open && !J.it && J.ready == null && this.job === J) draws += this.paint(r, scope, J, Infinity); }
        S.job = J ? J.k : 0; S.draws = draws; S.maxDraws = Math.max(S.maxDraws, draws); this.publish();
      }
    // 绑过阴影图就一定要换回去, 不能看画了几个: 预热 (warm) 和「一层里一个投影件都没有、只清了一下」都是 0 个。没换回去的话世界会画进阴影图里, 边读边写 (Feedback loop), 那一遍全丢
    } finally { if (this.moved) { this.moved = false; r.setRenderTarget(back, face, mip); } if (rev) Z.setReversed(true); }
  }
  paint(r, scope, J, quota) {
    if (J.i < 0) { for (const P of J.pages.values()) (P.mat ? J.holed : J.items).push([null, P.mat ? this.holedMat(P.mat, 0) : this.mats.mesh, P]); J.list = J.items.concat(J.holed); J.i = 0; }
    this.bind(r, J.layer, J, J.i === 0); const pool = this.world?.batch, end = Math.min(J.list.length, J.i + quota); let n = 0;
    for (; J.i < end; J.i++) { const [o, m, p] = J.list[J.i]; n++; if (o) { scope.sdcDraw(o, this.cam, m, p || null); continue; } const g = p.page.geo; g.drawRange.start = p.s[0] >> 1; g.drawRange.count = p.c[0]; scope.sdcDraw(p.page.mesh, this.cam, m, null); if (p.n > 1) { pool.rest(p.n, p.s, p.c); n++; } }
    if (J.i >= J.list.length) { this.stats[J.k === 1 ? 'near' : 'far'] = J.list.length; this.stats.layers++; J.items = J.holed = J.pages = J.list = J.it = null; const o = this.live[J.k]; if (o && !this.L.opening && Math.hypot(o.x - J.x, o.y - J.y, o.z - J.z) < J.half) J.ready = this.t; else this.swap(J); }   // 传送过来的: 旧层在别处, 不用慢慢挪, 马上换
    return n;
  }
  // 画好的一层换上去
  swap(J) { const old = this.live[J.k]; this.free = this.free.filter(l => l !== J.layer); if (old) this.free.push(old.layer); this.from[J.k] = old && J.ready != null ? { cx: old.cx, cy: old.cy, half: old.half, at: this.t } : null; this.old = this.from[J.k] && J.fresh ? old : null; this.live[J.k] = J; this.job = null; }
  // 部署时 (meshworld 预热) 把深度着色器编好
  warm(r, scope, holder) { const J = this.box(0, 0, 0, 1); this.bind(r, this.free[this.free.length - 1], J, true); const seen = new Set(); for (const o of holder.children) { const m = [].concat(o.material)[0], k = o.isInstancedMesh ? 1 : 0, d = holes(m) ? this.holedMat(m, k) : k ? this.mats.inst : this.mats.mesh; if (seen.has(d) || !solidMat(m)) continue; seen.add(d); scope.sdcDraw(o, this.cam, d, null); } if (this.job) this.cancel(); }
  publish() {
    { const o = this.old, F = o && this.from[o.k], m = F && this.on ? 1 - ease((this.t - F.at) / GLIDE) : 0, M = sunUniforms.sdcSunMix.value; if (m > 0) { const [B, Z] = sunUniforms.sdcSunPrev.value; B.set(o.cx, o.cy, 1 / (2 * o.half), o.layer); Z.set(o.top, 1 / (o.top - o.bot), o.texel, o.texel * .7 + .012); M.set(m, o.k); } else { this.old = null; M.set(0, 0); } }
    const B = sunUniforms.sdcSunBox.value, Z = sunUniforms.sdcSunZ.value;
    for (let i = 0; i < 3; i++) { const L = this.on && this.live[i]; if (!L) { B[i].set(0, 0, 0, -1); continue; } B[i].set(L.cx, L.cy, 1 / (2 * L.half), L.layer); Z[i].set(L.top, 1 / (L.top - L.bot), L.texel, L.texel * .7 + .012);
      if (!i) continue; const J = this.job, on = J && J.k === i && J.ready != null, F = this.from[i], a = on ? L : F || L, b = on ? J : L, k = on ? ease((this.t - J.ready) / GLIDE) : F ? ease((this.t - F.at) / GLIDE) : 1; if (F && k >= 1 && !on) this.from[i] = null;
      sunUniforms.sdcSunWin.value[i - 1].set(a.cx + (b.cx - a.cx) * k, a.cy + (b.cy - a.cy) * k, 1 / (2 * (a.half + (b.half - a.half) * k)), 1); }
  }
  dispose() { this.externalCasters.clear(); this.dyn.length = 0; this.dynBox = null; this.job = null; if (this.world) for (const g of this.world.geo.values()) this.forget(g); this.drop(); this.on = false; this.live = [null, null, null]; this.from = [null, null, null]; this.old = null; this.publish(); sunUniforms.sdcBlobN.value = 0; for (const m of Object.values(this.mats)) m.dispose(); for (const H of [...this.holed.values()]) H.gone(); this.holed.clear();   /* 登记要从地图材质上摘掉: 材质跨局留着, 不摘的话每一局的影子系统都跟着留下 */ this.raid = this.world = this.extra = null; if (sdcHook.shadow === this) sdcHook.shadow = null; }
}
const ONE = new Float32Array([1]);
