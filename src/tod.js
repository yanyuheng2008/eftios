// tod.js - PC 离线端 (EFT 1.0.6.5) 的时间天气光照: 太阳 / 月亮位置、光色、环境光 SH、雾、天空
// 数据 assets/maps_pc/_shared/tod/<map>.json (tools/export_unity_weather.py, 场景里 Weather 节点的序列化字段);
// 公式 = GameAssembly.dll 反汇编 (地址写在函数旁) + 着色器字节码, 说明见 analysis/lighting_reports/tod/REPORT.md。
// 离线端是 Gamma 色彩空间: 这里的颜色 / 强度都是 gamma 值 (贴图原值 × 光 直接相加), 换到线性管线在 todlight.js 里做。
// 坐标: 本模块内部用 Unity 世界坐标 (x 右, y 上, z 前); 输出给 Three 的方向把 x 取反 (和地图导出一致)。
// 纯计算, 不依赖 THREE (node 测试 tools/test_tod.mjs 直接用)。

const RAD = 0.0174532924, DEG = 57.29578, PI = Math.PI;
const { sin, cos, atan2, sqrt, pow, exp, max, min } = Math;
const sat = x => x < 0 ? 0 : x > 1 ? 1 : x;
const lerp = (a, b, t) => a + (b - a) * t;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const idiv = (a, b) => Math.trunc(a / b);

// Unity AnimationCurve (Hermite; 权重模式的键按贝塞尔解, 两端夹住)
export function curve(k, t) {
  const n = k.length; if (!n) return 0;
  if (t <= k[0][0]) return k[0][1]; if (t >= k[n - 1][0]) return k[n - 1][1];
  let i = 0; while (i < n - 2 && t >= k[i + 1][0]) i++;
  const a = k[i], b = k[i + 1], dt = b[0] - a[0]; if (dt <= 0) return a[1];
  const mOut = a[3], mIn = b[2]; if (!Number.isFinite(mOut) || !Number.isFinite(mIn)) return a[1];
  const wOut = a[4] & 2 ? a[6] : 1 / 3, wIn = b[4] & 1 ? b[5] : 1 / 3;
  let s = (t - a[0]) / dt;
  if (a[4] & 2 || b[4] & 1) {
    const x1 = wOut, x2 = 1 - wIn; let lo = 0, hi = 1, u = s;
    for (let j = 0; j < 40; j++) { const x = 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u; if (x < s) lo = u; else hi = u; u = (lo + hi) / 2; }
    const y0 = a[1], y3 = b[1], y1 = y0 + mOut * wOut * dt, y2 = y3 - mIn * wIn * dt, v = 1 - u;
    return v * v * v * y0 + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * y3;
  }
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * a[1] + (s3 - 2 * s2 + s) * dt * mOut + (-2 * s3 + 3 * s2) * b[1] + (s3 - s2) * dt * mIn;
}

// Unity Gradient (mode 0 线性混合, 1 固定); 返回 [r,g,b]
export function gradient(g, t) {
  const c = g.color, n = c.length; t = sat(t);
  if (t <= c[0][0]) return c[0].slice(1); if (t >= c[n - 1][0]) return c[n - 1].slice(1);
  let i = 0; while (i < n - 2 && t > c[i + 1][0]) i++;
  const a = c[i], b = c[i + 1]; if (g.mode === 1) return b.slice(1);
  const f = (t - a[0]) / max(1e-6, b[0] - a[0]); return [1, 2, 3].map(j => lerp(a[j], b[j], f));
}

// 天顶角 / 方位角 → Unity 方向 (TOD_Sky.OrbitalToLocal)
const orbital = (theta, phi) => [sin(theta) * sin(phi), cos(theta), sin(theta) * cos(phi)];

// 太阳和月亮的位置 (TOD_Sky 0x1395c80 前半, 天文公式同 stjarnhimlen.se): 返回天顶角 (度)、方向 (指向天体)
export function celestials(sky, hour, north = 180) {
  const { latitude, longitude, utc } = sky.world, { year: Y, month: M, day: D } = sky.cycle, h = hour - utc;
  const la = latitude * RAD, sLa = sin(la), cLa = cos(la);
  const d = 367 * Y - idiv(7 * (Y + idiv(M + 9, 12)), 4) + idiv(275 * M, 9) + D - 730530 + h / 24;
  const ecl = (23.4393 - 3.563e-7 * d) * RAD, sE = sin(ecl), cE = cos(ecl);
  const horizon = (ra, decl, lst) => {
    const HA = lst - ra, x = cos(HA) * cos(decl), y = sin(HA) * cos(decl), z = sin(decl);
    const xh = x * sLa - z * cLa, zh = x * cLa + z * sLa;
    return { theta: PI / 2 - atan2(zh, sqrt(xh * xh + y * y)), phi: -(atan2(y, xh) + north * RAD) };
  };
  // 太阳
  const w = 282.9404 + 4.70935e-5 * d, e = 0.016709 - 1.151e-9 * d, m = (356.047 + 0.9856002585 * d) * RAD;
  const E = m + e * sin(m) * (1 + e * cos(m)), xv = cos(E) - e, yv = sqrt(1 - e * e) * sin(E), v = atan2(yv, xv) * DEG, r = Math.hypot(xv, yv);
  const l = (v + w) * RAD, xs = r * cos(l), ys = r * sin(l), xe = xs, ye = ys * cE, ze = ys * sE;
  const lst = (v + w + 180 + h * 15 + longitude) * RAD;
  const sun = horizon(atan2(ye, xe), atan2(ze, Math.hypot(xe, ye)), lst);
  let moon;
  if (sky.moon.position === 1) {
    const N = (125.1228 - 0.0529538083 * d) * RAD, i = 5.1454 * RAD, mw = 318.0634 + 0.1643573223 * d, a = 60.2666, me = 0.0549, mm = (115.3654 + 13.0649929509 * d) * RAD;
    const mE = mm + me * sin(mm) * (1 + me * cos(mm)), mx = a * (cos(mE) - me), my = a * sqrt(1 - me * me) * sin(mE), mr = Math.hypot(mx, my), ml = (atan2(my, mx) * DEG + mw) * RAD;
    const xh = mr * (cos(N) * cos(ml) - sin(N) * sin(ml) * cos(i)), yh = mr * (sin(N) * cos(ml) + cos(N) * sin(ml) * cos(i)), zh = mr * sin(ml) * sin(i);
    const mye = yh * cE - zh * sE, mze = yh * sE + zh * cE;
    moon = horizon(atan2(mye, xh), atan2(mze, Math.hypot(xh, mye)), lst);
  } else moon = { theta: sun.theta - PI, phi: sun.phi };
  return { sunZenith: sun.theta * DEG, moonZenith: moon.theta * DEG, sunDir: orbital(sun.theta, sun.phi), moonDir: orbital(moon.theta, moon.phi), sun, moon };
}

// 大气散射常量 (TOD_Sky 0x3bb46a0): 瑞利 / 米氏, 半径, 高度尺度
export function scatterConstants(at) {
  const g = -at.directionality, g2 = g * g, R = at.rayleigh * 0.002, Mi = at.mie * 0.002, W = [5.2701645, 9.473284, 19.643803];
  return {
    betaMie: [1.5 * (1 - g2) / (2 + g2), 1 + g2, 2 * g],
    sun: [...W.map(x => R * 40 * x), Mi * 40], pi4: [...W.map(x => R * 4 * PI * x), Mi * 4 * PI],
    radius: [1, 1, 1.025, 1.050625], scale: [40.00004, 0.25, 160.0002, 0.0001],
  };
}
const scaleCos = c => { const x = 1 - c; return 0.25 * exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.8 + x * 5.25)))); };
// 单次散射积分 (O'Neil; CPU 0x718e30 用 2 段, 天空着色器用 4 段)
export function inscatter(k, dir, sunDir, samples = 2) {
  const dy = sat(dir[1]), D = [dir[0], dy, dir[2]], H = k.radius[1] + k.scale[3], outer2 = k.radius[3];
  const far = sqrt(outer2 + dy * dy - 1) - dy, startOffset = exp(-k.scale[3] * k.scale[2]) * scaleCos(H * dy / H);
  const len = far / samples, scaled = len * k.scale[0]; let p = [D[0] * len * .5, H + D[1] * len * .5, D[2] * len * .5]; const out = [0, 0, 0];
  for (let i = 0; i < samples; i++) {
    const hgt = max(1, Math.hypot(...p)), inv = 1 / hgt, depth = exp(k.scale[2] * (k.radius[0] - hgt));
    const sc = startOffset + depth * (scaleCos(dot(sunDir, p) * inv) - scaleCos(dot(D, p) * inv));
    for (let c = 0; c < 3; c++) out[c] += exp(-sc * (k.pi4[c] + k.pi4[3])) * depth * scaled;
    for (let c = 0; c < 3; c++) p[c] += D[c] * len;
  }
  return out;
}

// SphericalHarmonicsL2 (Unity 排列: 每通道 9 个系数)。加方向光: 0x32f2850 (dir = 光来的方向)
export class SH {
  constructor() { this.c = [new Array(9).fill(0), new Array(9).fill(0), new Array(9).fill(0)]; }
  addDirectional(dir, col, intensity) {
    const [x, y, z] = dir, q = sqrt(PI), n = 2.9567930857;
    const b = [.2820948, -.4886025 * y, .4886025 * z, -.4886025 * x, 1.0925484 * x * y, -1.0925484 * y * z, .9461747 * (z * z - 1 / 3), -1.0925484 * x * z, .5462742 * (x * x - y * y)];
    const s15 = sqrt(15) / (8 * q), s = [1 / (2 * q), -sqrt(3) / (3 * q), sqrt(3) / (3 * q), -sqrt(3) / (3 * q), s15, -s15, sqrt(5) / (16 * q), -s15, s15 / 2];
    for (let c = 0; c < 3; c++) for (let i = 0; i < 9; i++) this.c[c][i] += b[i] * s[i] * col[c] * 2 * intensity * n;
  }
  addAmbient(col) { for (let c = 0; c < 3; c++) this.c[c][0] += col[c]; }
  add(o) { for (let c = 0; c < 3; c++) for (let i = 0; i < 9; i++) this.c[c][i] += o.c[c][i]; }
  // 着色器用的 SHA / SHB / SHC (AmbientLight 0x2985300)
  shader() {
    const A = [], B = []; for (const s of this.c) { A.push([s[3], s[1], s[2], s[0] - s[6]]); B.push([s[4], s[5], s[6] * 3, s[7]]); }
    return { A, B, C: this.c.map(s => s[8]) };
  }
  // 法线 n 处的环境光, gamma 值 (Hidden/WriteScreenAmbient: 线性 SH → sRGB)
  ambient(n) {
    const { A, B, C } = this.shader(), [x, y, z] = n, q = x * x - y * y;
    return [0, 1, 2].map(c => max(0, 1.055 * pow(max(0, A[c][0] * x + A[c][1] * y + A[c][2] * z + A[c][3] + B[c][0] * x * y + B[c][1] * y * z + B[c][2] * z * z + B[c][3] * z * x + C[c] * q), 0.416667) - 0.055));
  }
}

const mul = (a, k) => a.map(x => x * k), addv = (a, b) => a.map((x, i) => x + b[i]), lerp3 = (a, b, t) => a.map((x, i) => lerp(x, b[i], t));

// 一个时刻 + 天气的全部光照。opt: { hour, cloudiness (-1 晴 … 1), fog (天气 Fog), north (LevelSettings.NorthDirection), fogginess }
export function evaluate(data, opt = {}) {
  const sky = data.sky, W = data.weather, hour = opt.hour ?? sky.cycle.hour, ls = data.level || {};
  const cloud = opt.cloudiness ?? W.debug.cloudiness, fogW = opt.fog ?? W.debug.fog, fogginess = opt.fogginess ?? 0;
  const cel = celestials(sky, hour, opt.north ?? ls.north ?? 180), h = cel.sunDir[1], t = .5 + .5 * h;
  // --- 大气参数随太阳高度 (WeatherController 内嵌配置 0x39b34e0); 对比度上限随云量 (0x15bce30) ---
  const r = (c, m = 1) => lerp(c.range[0], c.range[1], curve(c.curve, h));
  const brightness = r(W.brightness) * (1 - fogginess * W.brightnessFog), contrastMax = 1.5 - .5 * min(.4, max(-1, cloud));
  const at = {
    rayleigh: r(W.rayleigh), mie: r(W.mie), directionality: 1 - curve(W.directionality.curve, h) * W.directionality.scale, brightness,
    scatteringBrightness: curve(W.scattering.curve, h) * W.scattering.scale * brightness, contrast: lerp(W.contrast.range[0], opt.contrastMax ?? contrastMax, curve(W.contrast.curve, h)), fogginess,
  };
  const dayMul = lerp(W.dayColorMultiplier[0], W.dayColorMultiplier[1], .5 - .5 * dot(cel.sunDir, cel.moonDir));
  // --- TOD_Sky 颜色 (0x1395c80 后半) ---
  const day = sat((cel.sunZenith - 110) / -30), g = 1 - day, clear = 1 - fogginess, sunVis = sat((day - .1) * clear / .9), moonVis = sat(sat((sky.moon.position === 1 ? 90 - cel.moonZenith : 90 + cel.moonZenith) / 5) * clear);
  const D = sky.day, N = sky.night, G = (o, k, m) => mul(gradient(o[k], g), m), nm = N.colorMultiplier;
  const c = {
    sunSky: G(D, 'sky', dayMul), moonSky: G(N, 'sky', .25 * nm), sunLight: G(D, 'light', sunVis * dayMul), moonLight: G(N, 'light', moonVis * nm),
    ground: lerp3(G(N, 'ambient', .25 * nm), G(D, 'ambient', dayMul), day), ambient: lerp3(G(N, 'ambient', .5 * nm), G(D, 'ambient', dayMul), day),
    moonHalo: mul(gradient(sky.moon.halo, g), .25 * nm * sat((90 - cel.moonZenith) / 5)),
  };
  const isDay = day > .1, light = { isDay, dir: isDay ? cel.sunDir : cel.moonDir };
  light.intensity = isDay ? .05 + (D.lightIntensity - .05) * sunVis : .05 + (N.lightIntensity - .05) * moonVis;
  light.shadow = isDay ? D.shadowStrength : N.shadowStrength;
  const lc = gradient(W.light, t), avg = (lc[0] + lc[1] + lc[2]) / 3; light.color = lc.map(x => avg + (x - avg) * clear);

  // --- 大气色 (0x718e30 TOD_Sky.ShaderScatteringColor + 0x24d1010 SampleAtmosphere) ---
  const k = scatterConstants(at);
  const scatter = (dir, direct) => {
    const d = [dir[0], sat(dir[1]), dir[2]], ins = inscatter(k, d, cel.sunDir), cs = dot(d, cel.sunDir), ray = .75 + .75 * cs * cs, mie = direct ? (cs * cs + 1) * k.betaMie[0] / pow(k.betaMie[1] + k.betaMie[2] * cs, 1.5) : 0;
    return [0, 1, 2].map(i => { let v = c.sunSky[i] * ins[i] * (k.sun[i] * ray + k.sun[3] * mie) + c.moonSky[i] * (1 - d[1]); if (direct) v += c.moonHalo[i] * pow(max(0, dot(d, cel.moonDir)), 1 / sky.moon.haloSize); v += (c.ambient[i] - v) * .5; return pow(max(0, v * at.brightness), at.contrast); });
  };
  const sample = (dir, direct) => scatter(dir, direct).map(v => sqrt(max(0, 1 - pow(2, -at.brightness * v))));

  // --- 环境光 SH (0x23c4ce0): 上方 + 太阳水平方向 ± / 垂直 ± 五个方向采样大气色, 加按太阳高度的色带 ---
  const A = W.ambient, clr = -cloud, pivot = sat((h - .07) / .93) * .247 + .003, con = curve(A.contrast, h), sa = curve(A.saturation, h) * clear, lev = curve(A.level, h), fc = 1 - .7 * sat(fogginess), sunny = sat((clr + .4) / .6) + 1;
  const adj = col => { const a = col.map(x => ((x - .5) * con + .5 - pivot) * fc + pivot), m = (a[0] + a[1] + a[2]) / 3; return a.map(x => max(0, (m + (x - m) * sa) * lev)); };
  const s = [cel.sunDir[0], 0, cel.sunDir[2]], f = norm(s), dirs = [[0, 1, 0], f, [-f[0], 0, -f[2]], [f[2], 0, -f[0]], [-f[2], 0, f[0]]];
  const B = new SH();
  B.addDirectional(norm([-cel.sunDir[0], -cel.sunDir[1] - 1, -cel.sunDir[2]]), adj(light.color), curve(A.cloudSun, h) * max(0, 1 - (clr + fogginess) * 1.3));
  B.addAmbient(adj(addv(gradient(A.base, t), mul(A.dayAdd.slice(0, 3), sat(h) * sunny))));
  const S = new SH(); S.add(B); const sum = [0, 0, 0], up = curve(A.up, h) * sunny, side = curve(A.side, t);
  dirs.forEach((dir, i) => {
    let col = sample(dir, false);
    if (i === 1) { const m = gradient(A.sunTint, t), q = curve(A.sunward, t); col = col.map((x, j) => x * m[j] * 2 * q); }
    if (i === 2) { const m = gradient(A.antiSunTint, t); col = col.map((x, j) => x * m[j] * 2); }
    col = adj(col); S.addDirectional(dir, col, i === 0 ? up : side); for (let j = 0; j < 3; j++) sum[j] += col[j];
  });
  S.addDirectional([0, 1, 0], adj(gradient(A.zenith, t)), 1);

  // --- 天空像素 (Time of Day/Atmosphere, 4 段积分, 含直射相函数); 运行时天空在着色器里算, 这里给雾色和测试用 ---
  const skyColor = d0 => {
    const y = d0[1] > .03125 ? d0[1] : d0[1] > -.03125 ? 8 * (d0[1] + .03125) ** 2 : 0, ins = inscatter(k, [d0[0], y, d0[2]], cel.sunDir, 4), cs = dot(d0, cel.sunDir), ray = .75 + .75 * cs * cs, mie = (cs * cs + 1) * k.betaMie[0] / pow(k.betaMie[1] + k.betaMie[2] * cs, 1.5);
    return [0, 1, 2].map(i => min(4, sqrt(pow(max(0, (c.sunSky[i] * ins[i] * (k.sun[i] * ray + k.sun[3] * mie) + c.moonSky[i] * (1 - sat(d0[1]))) * at.scatteringBrightness), at.contrast))));
  };
  // --- 雾: x = 天气 Fog × 曲线(太阳高度) (0x15bce30) → FogRemapDataV2 的密度; 颜色 = 沿视线的大气散射色 (计算着色器 Scattering Slices)。
  //     每条视线都积分太贵, 这里取贴地平线 (仰角 2°) 一圈的平均, 所有方向共用 ---
  const x = max(1e-6, fogW * curve(W.fogByHeight, h)), R = data.fogRemap, density = R ? curve(R.density, x) : x, tint = R ? gradient(R.color, x / .255) : [1, 1, 1];
  let fogCol = [0, 0, 0]; for (let i = 0; i < 12; i++) { const a = i / 6 * PI; fogCol = addv(fogCol, skyColor([cos(.035) * sin(a), sin(.035), cos(.035) * cos(a)])); } fogCol = fogCol.map((v, i) => v / 12 * tint[i]);
  // --- 云: CloudRemapData 按 (云量 + 1) / 2 给四种云的不透明度 ---
  const cloudOpacity = data.clouds ? data.clouds.opacity.map(q => sat(curve(q, (cloud + 1) / 2))) : [0, 0, 0, 0];
  return { skyColor, cloudOpacity, hour, cel, sunHeight: h, day, atmosphere: at, scatter: k, colors: c, light, sh: S, shBase: B, ambientSum: sum, sample, scatterColor: scatter, fog: { density, heightFalloff: ls.heightFalloff ?? .029, zeroLevel: ls.zeroLevel ?? 15, color: fogCol }, dayColorMultiplier: dayMul };
}

// TOD_Sky.SampleFogColor (0x3966d00 写进 RenderSettings.fogColor): 朝正前方 (+Z) 的大气色; 只用来和场景里存的值核对
export const fogColorOf = (e, bias = 0, direct = false) => e.sample(norm([0, bias, 1 - bias]), direct);
