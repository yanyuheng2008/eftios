// upscale.js - 3D 画面的离屏目标 + 抗锯齿 + 超分 + 锐化 + 后期调色 (界面是 HTML, 始终是屏幕原生分辨率)
//
// 用法: screen.begin(renderer); ...照常 renderer.render(...)...; screen.end(renderer); 然后 exposure.sample()
//   begin 和 end 之间所有画到画布的东西自动改画到低分辨率离屏目标。目标带 isXRRenderTarget 标记, Three 会像画到画布一样做色调映射和 sRGB 编码,
//   着色器程序和直接画到画布时是同一份 (不重编), 目标里存的就是感知空间的 0–1 颜色 —— FSR 1 / SGSR 1 要求的输入。
//   renderer.setViewport / setScissor / setScissorTest 在这期间换成改离屏目标的版本, 倍镜画中画 (optic.js) 不用改。
//   什么都没开时 (原生分辨率、没有抗锯齿 / 后期 / 受击效果) begin 直接返回, 和以前一样画到画布, 不多一趟。
//
// 流程 (都只看当前一帧): 世界 + 手枪 → [MSAA 解析] → 最后一趟写画布 + 调色 + 受击效果。中间: 拆采样 (algo 'split', 默认) = 再解析一次拆开两个采样点 → SPLIT (低分辨率) → LATTICE 写画布;
//   SGSR 1 = 一趟写画布; FSR 1 = EASU 放大到输出尺寸 → RCAS 写画布; FXAA 在放大之前; 不放大只锐化 = RCAS
//
// 受击画面 (hiteffects.js) 的接口: screen.fx = { active, uniforms, glsl }, glsl 里实现 vec3 sdcFx(vec2 uv); 可用 sdcFetch(uv) (含放大 / 锐化 / 调色),
//   sdcTap(uv) (便宜的双线性原图), uScreen (画布像素)。active 为 false 时用不带这段的着色器。第一次启用前调 screen.warm(renderer) 预编译。
//
// ---------------------------------------------------------------------------------------------------------------------
// EASU / RCAS: 照 AMD FidelityFX Super Resolution 1.0 (ffx_fsr1.h) 的公开算法移植到 GLSL ES 3.00 (没有 textureGather, 改用 12 次取样)。
//   Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"),
//   to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,
//   and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
//   The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
//   IN THE SOFTWARE.
// SGSR 1: 照 Qualcomm Snapdragon Game Super Resolution 1 (移动版, 带边缘方向) 的公开算法移植, 同样把 textureGather 换成单点取样。
//   Copyright (c) 2023, Qualcomm Innovation Center, Inc. All rights reserved.  SPDX-License-Identifier: BSD-3-Clause
//   Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
//   1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
//   2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation
//      and/or other materials provided with the distribution.
//   3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software
//      without specific prior written permission.
//   THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES ARE DISCLAIMED. IN NO EVENT SHALL THE
//   COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES HOWEVER CAUSED.
// FXAA: 按 Timothy Lottes 2009 年白皮书的算法自己写的 (短边搜索的精简版), 没有用 NVIDIA 的源码。
// ---------------------------------------------------------------------------------------------------------------------
import * as THREE from '../lib/three.module.js';

// 超分档: 3D 画面的长宽 = 输出的几成。中间两档以前是 1/1.5 和 1/1.7, 各收了两个百分点: 拆采样比 SGSR 1 多花的那一点抵掉一部分
export const UPSCALE_RATIO = [1, .77, .65, .57, .5];

// 贴图 mip 偏移: 低分辨率画的时候按输出分辨率挑 mip (FSR 1 接入说明里的要求), 否则贴图糊、铁丝网这类细镂空会整片消失。只作用于底色图 (map)。
// uniform 的值是共用的 Float32Array: Three 复制材质 uniform 时按引用抄, 一处改全部材质生效, 不重编着色器
// [1] = 这一帧有没有 MSAA: 镂空材质 (铁丝网、树叶、草; alphaToCoverage) 用以阈值为中心的一像素过渡换算成覆盖率, 边缘也有抗锯齿; 没有 MSAA 时照旧硬切。
//   Three 自带的写法是从阈值往上过渡, 细铁丝会变细甚至断掉
// [2] = 其余贴图 (法线、多层混合材质、地形、远处树替身) 的偏移: SGSR 1 / FSR 1 是 0 (给了会闪), 拆采样时和 [0] 一样
// [3][4] = 拆采样时「留下的那个采样点」离像素中心多远 (0 = 没在拆)。镂空边只盖住一个采样点时, 硬件总是盖同一个, 位置信息就丢了;
//   所以在两个采样点的位置各取一次透明度 (再细一级贴图, 不然远处的铁丝被平均没了), 算出该盖哪一个, 记在透明通道里 (.56 = 留下的那个, .44 = 另一个), 拆的时候 (SPLIT) 发现放反了就对调
const mip = new Float32Array(5);
{
  const C = THREE.ShaderChunk;
  C.common += '\nuniform float sdcMip[ 5 ];\n';
  C.map_fragment = C.map_fragment.replace('texture2D( map, vMapUv )', 'texture2D( map, vMapUv, sdcMip[ 0 ] )');
  C.alphatest_pars_fragment = '#ifdef USE_ALPHATEST\n\tuniform float alphaTest;\n#endif';
  C.alphatest_fragment = `#ifdef USE_ALPHATEST
	#ifdef ALPHA_TO_COVERAGE
		float sdcCov = diffuseColor.a - alphaTest, sdcCovW = max( fwidth( diffuseColor.a ), 1e-4 );
		if ( sdcMip[ 3 ] != 0.0 ) {
			#if defined( USE_MAP ) && ! defined( USE_ALPHAMAP )
				vec2 sdcAt = dFdx( vMapUv ) * sdcMip[ 3 ] + dFdy( vMapUv ) * sdcMip[ 4 ];
				vec2 sdcAA = vec2( texture2D( map, vMapUv + sdcAt, sdcMip[ 0 ] - 1.0 ).a, texture2D( map, vMapUv - sdcAt, sdcMip[ 0 ] - 1.0 ).a ) - alphaTest;
			#else
				float sdcAt = dFdx( diffuseColor.a ) * sdcMip[ 3 ] + dFdy( diffuseColor.a ) * sdcMip[ 4 ]; vec2 sdcAA = sdcCov + vec2( sdcAt, - sdcAt );
			#endif
			diffuseColor.a = sdcAA.x >= 0.0 ? sdcAA.y >= 0.0 ? 1.0 : 0.56 : sdcAA.y >= 0.0 ? 0.44 : 0.0;
		}
		else diffuseColor.a = sdcMip[ 1 ] > 0.5 ? clamp( sdcCov / sdcCovW + 0.5, 0.0, 1.0 ) : step( 0.0, sdcCov );
		if ( diffuseColor.a == 0.0 ) discard;
	#else
		if ( diffuseColor.a < alphaTest ) discard;
	#endif
#endif`;
  // 镂空的 (草、树叶、铁丝网) 在画面的透明通道里留 0.98 当记号, 实心的是 1: 环境遮蔽靠它认出草和树叶, 不压暗 (AO_BLUR)。只在遮蔽开着时留 ([1] = 2), 免得动到 MSAA 的覆盖率
  C.opaque_fragment += '\n#ifdef USE_ALPHATEST\n\tif ( sdcMip[ 1 ] > 1.5 || sdcMip[ 1 ] < 0.5 ) gl_FragColor.a = min( gl_FragColor.a, 0.98 );\n#endif';
  for (const k of ['basic', 'lambert', 'phong', 'standard', 'physical']) THREE.ShaderLib[k].uniforms.sdcMip = { value: mip };
}
const VERT = `in vec3 position; void main(){ gl_Position = vec4(position.xy, 0., 1.); }`;
// uSrc = 取样图的 [有效宽, 有效高, 1/贴图宽, 1/贴图高] (动态分辨率只用左下角一块); uScreen = 这一趟输出的像素尺寸。uv 都是有效区里的 0–1
// float 的精度不管采样器。部分手机把默认精度的深度取样舍入到半精度，
// 斜面就变成一阶阶台阶，AO 再把它们当墙角压暗。只提高读取深度这一趟的精度。
const screenHead = (source = 'sampler2D') => `precision highp float; precision highp int; uniform ${source} tSrc; uniform vec4 uSrc; uniform vec2 uScreen; out vec4 outColor;
vec2 sdcST(vec2 uv){ return clamp(uv * uSrc.xy, vec2(.5), uSrc.xy - .5) * uSrc.zw; }
vec3 sdcTap(vec2 uv){ return textureLod(tSrc, sdcST(uv), 0.).rgb; }
vec3 sdcPx(ivec2 p){ return texelFetch(tSrc, clamp(p, ivec2(0), ivec2(uSrc.xy) - 1), 0).rgb; }
float sdcY(vec3 c){ return dot(c, vec3(.299, .587, .114)); }
`;
const HEAD = screenHead(), DEPTH_HEAD = screenHead('highp sampler2D');
const COPY = `vec3 sdcBase(vec2 uv){ return sdcTap(uv); }\n`;

// FXAA (白皮书精简版): 四个斜角的亮度估边缘方向, 沿边缘取 2 + 2 次双线性
const FXAA = `vec3 sdcBase(vec2 uv){
  vec2 px = 1. / uSrc.xy; vec3 m = sdcTap(uv);
  float lM = sdcY(m), lNW = sdcY(sdcTap(uv + vec2(-1., -1.) * px)), lNE = sdcY(sdcTap(uv + vec2(1., -1.) * px)), lSW = sdcY(sdcTap(uv + vec2(-1., 1.) * px)), lSE = sdcY(sdcTap(uv + vec2(1., 1.) * px));
  float lo = min(lM, min(min(lNW, lNE), min(lSW, lSE))), hi = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (hi - lo < max(.0312, hi * .125)) return m;
  vec2 d = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  float k = 1. / (min(abs(d.x), abs(d.y)) + max((lNW + lNE + lSW + lSE) * .03125, .0078125));
  d = clamp(d * k, vec2(-8.), vec2(8.)) * px;
  vec3 a = .5 * (sdcTap(uv + d * (1. / 3. - .5)) + sdcTap(uv + d * (2. / 3. - .5)));
  vec3 b = a * .5 + .25 * (sdcTap(uv - d * .5) + sdcTap(uv + d * .5)); float lB = sdcY(b);
  return lB < lo || lB > hi ? a : b;
}\n`;

// FSR 1 EASU: 12 点核, 按局部边缘方向和强度拉伸的近似 Lanczos2。中间四点几乎一样的地方 (天空、大墙面) 直接双线性返回, 省掉其余 8 次取样 (原版没有这一步, 差异 < 1/255)
const EASU = `void sdcEasuTap(inout vec3 aC, inout float aW, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec3 c){
  vec2 v = vec2(dot(off, dir), dot(off, vec2(-dir.y, dir.x))) * len; float d2 = min(dot(v, v), clp);
  float wB = .4 * d2 - 1., wA = lob * d2 - 1.; wB *= wB; wA *= wA; wB = 1.5625 * wB - .5625; float w = wB * wA; aC += c * w; aW += w; }
void sdcEasuSet(inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE){
  float dc = lD - lC, cb = lC - lB, dX = lD - lB, lx = max(abs(dc), abs(cb)); dir.x += dX * w; lx = lx > 0. ? clamp(abs(dX) / lx, 0., 1.) : 0.; len += lx * lx * w;
  float ec = lE - lC, ca = lC - lA, dY = lE - lA, ly = max(abs(ec), abs(ca)); dir.y += dY * w; ly = ly > 0. ? clamp(abs(dY) / ly, 0., 1.) : 0.; len += ly * ly * w; }
float sdcL2(vec3 c){ return c.b * .5 + (c.r * .5 + c.g); }
vec3 sdcBase(vec2 uv){
  vec2 pp = uv * uSrc.xy - .5, fp = floor(pp); pp -= fp; ivec2 ip = ivec2(fp);
  vec3 f = sdcPx(ip), g = sdcPx(ip + ivec2(1, 0)), j = sdcPx(ip + ivec2(0, 1)), k = sdcPx(ip + ivec2(1, 1));
  vec3 mn = min(min(f, g), min(j, k)), mx = max(max(f, g), max(j, k)), rg = mx - mn;
  if (max(rg.r, max(rg.g, rg.b)) < .0118) return mix(mix(f, g, pp.x), mix(j, k, pp.x), pp.y);
  vec3 b = sdcPx(ip + ivec2(0, -1)), c = sdcPx(ip + ivec2(1, -1)), e = sdcPx(ip + ivec2(-1, 0)), h = sdcPx(ip + ivec2(2, 0)), i = sdcPx(ip + ivec2(-1, 1)), l = sdcPx(ip + ivec2(2, 1)), n = sdcPx(ip + ivec2(0, 2)), o = sdcPx(ip + ivec2(1, 2));
  float bL = sdcL2(b), cL = sdcL2(c), eL = sdcL2(e), fL = sdcL2(f), gL = sdcL2(g), hL = sdcL2(h), iL = sdcL2(i), jL = sdcL2(j), kL = sdcL2(k), lL = sdcL2(l), nL = sdcL2(n), oL = sdcL2(o);
  vec2 dir = vec2(0.); float len = 0.;
  sdcEasuSet(dir, len, (1. - pp.x) * (1. - pp.y), bL, eL, fL, gL, jL);
  sdcEasuSet(dir, len, pp.x * (1. - pp.y), cL, fL, gL, hL, kL);
  sdcEasuSet(dir, len, (1. - pp.x) * pp.y, fL, iL, jL, kL, nL);
  sdcEasuSet(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);
  float dR = dot(dir, dir); if (dR < 1. / 32768.) dir = vec2(1., 0.); else dir *= inversesqrt(dR);
  len = len * .5; len *= len;
  float st = 1. / max(abs(dir.x), abs(dir.y)); vec2 len2 = vec2(1. + (st - 1.) * len, 1. - .5 * len); float lob = .5 - .29 * len, clp = 1. / lob;
  vec3 aC = vec3(0.); float aW = 0.;
  sdcEasuTap(aC, aW, vec2(0., -1.) - pp, dir, len2, lob, clp, b); sdcEasuTap(aC, aW, vec2(1., -1.) - pp, dir, len2, lob, clp, c);
  sdcEasuTap(aC, aW, vec2(-1., 1.) - pp, dir, len2, lob, clp, i); sdcEasuTap(aC, aW, vec2(0., 1.) - pp, dir, len2, lob, clp, j);
  sdcEasuTap(aC, aW, vec2(0., 0.) - pp, dir, len2, lob, clp, f); sdcEasuTap(aC, aW, vec2(-1., 0.) - pp, dir, len2, lob, clp, e);
  sdcEasuTap(aC, aW, vec2(1., 1.) - pp, dir, len2, lob, clp, k); sdcEasuTap(aC, aW, vec2(2., 1.) - pp, dir, len2, lob, clp, l);
  sdcEasuTap(aC, aW, vec2(2., 0.) - pp, dir, len2, lob, clp, h); sdcEasuTap(aC, aW, vec2(1., 0.) - pp, dir, len2, lob, clp, g);
  sdcEasuTap(aC, aW, vec2(1., 2.) - pp, dir, len2, lob, clp, o); sdcEasuTap(aC, aW, vec2(0., 2.) - pp, dir, len2, lob, clp, n);
  return clamp(aC / aW, mn, mx);
}\n`;

// 只在同一层内做局部对比。否则深色枪身/刀刃会拉低背景的均值，锐化和大半径清晰度把轮廓外提亮。
// uView.xy = 场景有效尺寸 (FSR + RCAS 末趟可能已放大)，z = 前景深度上界，负号表示反向深度，0 = 没画手。
const VIEW_MASK = `uniform highp sampler2D tViewZ; uniform vec3 uView;
bool sdcHand(vec2 uv){
  if (uView.z == 0.) return false;
  ivec2 p = ivec2(clamp(uv * uView.xy, vec2(0.), uView.xy - 1.));
  float d = texelFetch(tViewZ, p, 0).r;
  return (uView.z < 0. ? 1. - d : d) < abs(uView.z);
}
`;
// FSR 1 RCAS (带噪点抑制): 上下左右四点的稳健锐化。uSharp = exp2(-档位), 1 最锐
const RCAS = `uniform float uSharp;
vec3 sdcBase(vec2 uv){
  ivec2 p = ivec2(floor(uv * uSrc.xy)); vec3 e = sdcPx(p), b = sdcPx(p + ivec2(0, -1)), d = sdcPx(p + ivec2(-1, 0)), f = sdcPx(p + ivec2(1, 0)), h = sdcPx(p + ivec2(0, 1));
  if (uView.z != 0.) {
    vec2 px = 1. / uSrc.xy; bool hand = sdcHand(uv);
    if (sdcHand(uv - vec2(0., px.y)) != hand) b = e;
    if (sdcHand(uv - vec2(px.x, 0.)) != hand) d = e;
    if (sdcHand(uv + vec2(px.x, 0.)) != hand) f = e;
    if (sdcHand(uv + vec2(0., px.y)) != hand) h = e;
  }
  float bL = b.b * .5 + (b.r * .5 + b.g), dL = d.b * .5 + (d.r * .5 + d.g), eL = e.b * .5 + (e.r * .5 + e.g), fL = f.b * .5 + (f.r * .5 + f.g), hL = h.b * .5 + (h.r * .5 + h.g);
  float rng = max(max(max(bL, dL), max(eL, fL)), hL) - min(min(min(bL, dL), min(eL, fL)), hL);
  float nz = 1. - .5 * clamp(abs(.25 * (bL + dL + fL + hL) - eL) / max(rng, 1e-4), 0., 1.);
  vec3 mn = min(min(b, d), min(f, h)), mx = max(max(b, d), max(f, h));
  vec3 hitMin = min(mn, e) / max(4. * mx, vec3(1e-4)), hitMax = (1. - max(mx, e)) / min(4. * mn - 4., vec3(-1e-4)), lobe3 = max(-hitMin, hitMax);
  float lobe = max(-.1875, min(max(lobe3.r, max(lobe3.g, lobe3.b)), 0.)) * uSharp * nz;
  return clamp((lobe * (b + d + f + h) + e) / (4. * lobe + 1.), 0., 1.);
}\n`;

// SGSR 1 (移动版): 先双线性, 只有绿通道看出是边缘的地方才再取 12 点按边缘方向补高频。uSharp = 边缘锐度 1–2
const SGSR = `uniform float uSharp;
float sdcLz(float x){ float a = x - 4., b = x * a - a; return b * a * a; }
vec2 sdcSW(vec2 d, float c, vec3 q){ float e = d.x * q.y - d.y * q.z, x = dot(d, d) + e * e * (clamp(c * c * q.x, 0., 1.) * .7 - 1.), w = sdcLz(x); return vec2(w, w * c); }
float sdcG(ivec2 p){ return texelFetch(tSrc, clamp(p, ivec2(0), ivec2(uSrc.xy) - 1), 0).g; }
vec3 sdcBase(vec2 uv){
  vec3 col = sdcTap(uv); vec2 ic = uv * uSrc.xy - .5, ip = floor(ic), pl = ic - ip; ivec2 p = ivec2(ip);
  float a11 = sdcG(p), a21 = sdcG(p + ivec2(1, 0)), a12 = sdcG(p + ivec2(0, 1)), a22 = sdcG(p + ivec2(1, 1));
  if (max(max(a11, a21), max(a12, a22)) - min(min(a11, a21), min(a12, a22)) + abs(col.g - a11) < 8. / 255.) return col;
  float a01 = sdcG(p + ivec2(-1, 0)), a02 = sdcG(p + ivec2(-1, 1)), a31 = sdcG(p + ivec2(2, 0)), a32 = sdcG(p + ivec2(2, 1)), a10 = sdcG(p + ivec2(0, -1)), a20 = sdcG(p + ivec2(1, -1)), a13 = sdcG(p + ivec2(0, 2)), a23 = sdcG(p + ivec2(1, 2));
  float mean = (a11 + a21 + a12 + a22) * .25, cw = col.g - mean, hi = max(max(a11, a21), max(a12, a22)) - mean, lo = min(min(a11, a21), min(a12, a22)) - mean;
  a11 -= mean; a21 -= mean; a12 -= mean; a22 -= mean; a01 -= mean; a02 -= mean; a31 -= mean; a32 -= mean; a10 -= mean; a20 -= mean; a13 -= mean; a23 -= mean;
  float sum = abs(a11) + abs(a21) + abs(a12) + abs(a22) + abs(a01) + abs(a02) + abs(a31) + abs(a32) + abs(a10) + abs(a20) + abs(a13) + abs(a23), sm = 10.14185 / max(sum, 1e-5);
  float d1 = a22 - a11, d2 = a21 - a12; vec2 g = vec2(d1 + d2, d1 - d2); g *= inversesqrt(dot(g, g) + 3.07574e-5);   // 梯度 (x 右, y 下)
  vec3 q = vec3(sm * sm, g.y, g.x);   // 沿边缘的距离 = d.x·g.y − d.y·g.x
  vec2 w = sdcSW(pl - vec2(0., 0.), a11, q) + sdcSW(pl - vec2(1., 0.), a21, q) + sdcSW(pl - vec2(0., 1.), a12, q) + sdcSW(pl - vec2(1., 1.), a22, q)
    + sdcSW(pl - vec2(-1., 0.), a01, q) + sdcSW(pl - vec2(-1., 1.), a02, q) + sdcSW(pl - vec2(2., 0.), a31, q) + sdcSW(pl - vec2(2., 1.), a32, q)
    + sdcSW(pl - vec2(0., -1.), a10, q) + sdcSW(pl - vec2(1., -1.), a20, q) + sdcSW(pl - vec2(0., 2.), a13, q) + sdcSW(pl - vec2(1., 2.), a23, q);
  float dy = clamp(clamp(uSharp * w.y / w.x, lo, hi) - cw, -23. / 255., 23. / 255.);
  return clamp(col + dy, 0., 1.);
}\n`;

// 后期 (离线端「后期」页的亮度 / 饱和度 / 清晰度 / 鲜艳度; 原版的公式没逆向, 这里是常规写法)。uGrade = [亮度倍数, 饱和度, 鲜艳度, 清晰度]
const GRADE = `uniform vec4 uGrade;
// 清晰度的采样点和深度落在同一个纹素中心，避免双线性把相邻的刀刃混进亮墙。
float sdcLocal(vec2 uv, bool hand, float center){
  ivec2 p = ivec2(floor(uv * uSrc.xy));
  return sdcHand((vec2(p) + .5) / uSrc.xy) == hand ? sdcY(sdcPx(p)) : center;
}
vec3 sdcGrade(vec3 c, vec2 uv){
  if (uGrade.w != 0.) { vec2 r = 6. / vec2(uSrc.x / uSrc.y * 720., 720.);   // 清晰度: 大半径局部对比, 只动中间调
    bool hand = sdcHand(uv); float l = sdcY(c);
    float m = (sdcLocal(uv + r * vec2(.7, .7), hand, l) + sdcLocal(uv + r * vec2(-.7, .7), hand, l) + sdcLocal(uv + r * vec2(.7, -.7), hand, l) + sdcLocal(uv - r * vec2(.7, .7), hand, l)
      + sdcLocal(uv + r * vec2(2., 0.), hand, l) + sdcLocal(uv - r * vec2(2., 0.), hand, l) + sdcLocal(uv + r * vec2(0., 2.), hand, l) + sdcLocal(uv - r * vec2(0., 2.), hand, l)) * .125;
    c += clamp(l - m, -.25, .25) * uGrade.w * 4. * l * (1. - l); }
  float y = sdcY(c), hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b));
  c = mix(vec3(y), c, uGrade.y * (1. + uGrade.z * (1. - (hi - lo))));
  return clamp(c * uGrade.x, 0., 1.);
}\n`;
// 屏幕空间环境遮蔽 (「环境遮蔽」开关, 任务 40): 半分辨率, 只从这一帧的深度算, 不多画场景。三趟: 10 点估计 (Scalable Ambient Obscurance 的公式) → 横着抹 8 个 → 竖着抹 8 个;
//   用画手之前的世界深度算遮蔽，不能让枪和刀挡掉背景的遮蔽采样。放大后再按画手之后的深度剔除前景，免遮蔽区域不参与模糊。
//   uCam = [近, 远, 半视角正切 x, y], uAoR = [半径米, 多远开始淡出, 多远没有, 满屏高度几像素]。输出 r = 遮蔽, gb = 视距 (/64 米), a = 这里是不是实心的 (0 = 草、树叶、铁丝网)
// 2026-12-23 重做 (用户: 安卓平板走动时夹角闪; tools/test_flicker.cjs 量的是走动时同一个墙角逐帧跳多少)。跳的来源和对策, 按影响从大到小:
//   · 每个像素取样方向不同 (4×4 一组), 再抹 4×4: 图案跟着屏幕走, 墙角的明暗变化比 4 个像素还急, 抹不平 → 改成 2×2 一组、抹 8×8 (三角形权重, 正好抵消两遍), 总取样次数不变
//   · 只往一边取样, 转到哪个方向碰不碰得到墙全看运气 → 一对一对地往相反方向取
//   · 抹的时候深度差一点就少算 (斜着看的墙一格差很多), 有效个数忽多忽少 → 照着这面墙的坡度算, 够近的一律算满; 墙角两面都算 (深度是连着的), 只有前后错开的才不算
//   · 一两个像素宽的缝、铁丝一会儿采到一会儿采不到 → 中间那个像素比两边都深 / 都浅时照两边的算
//   · 「是不是草」以前逐像素判断, 墙上的破洞贴花也算, 边缘一格一格跳 → 改成跟着抹平一起算的比例 (下面 AO_BLUR)
export const HANDS_DEPTH = .05;
// 统一成近 1 远 0。反向深度直接参与计算，保留远处小数位，避免两个接近远裁面的数相减。
const AO_HEAD = `uniform float uRev; uniform vec4 uCam; uniform vec4 uAoR; float sdcZ(float d){ return uCam.x * uCam.y / (uCam.x + d * (uCam.y - uCam.x)); }\n`;
const AO = AO_HEAD + `uniform sampler2D tAoMask; float D(ivec2 p){ float d = texelFetch(tSrc, clamp(p, ivec2(0), ivec2(uSrc.xy) - 1), 0).r; return uRev > .5 ? d : 1. - d; }
vec3 P(ivec2 p){ vec2 uv = (vec2(p) + .5) / uSrc.xy * 2. - 1.; float z = sdcZ(D(p)); return vec3(uv * uCam.zw * z, -z); }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy * uScreen); float d = D(p); if (d <= .00001 || d > 1. - ${HANDS_DEPTH}) { outColor = vec4(1.); return; }
  vec3 C = P(p), l = P(p - ivec2(1, 0)), r = P(p + ivec2(1, 0)), b = P(p - ivec2(0, 1)), t = P(p + ivec2(0, 1));
  float cz = clamp(C.z, min(l.z, r.z), max(l.z, r.z)); C *= clamp(cz, min(b.z, t.z), max(b.z, t.z)) / C.z;
  float z = -C.z, zk = clamp(z / 64., 0., .996) * 255.; vec2 pz = vec2(floor(zk) / 255., fract(zk)); if (z > uAoR.z) { outColor = vec4(1., pz, 1.); return; }
  float solid = smoothstep(.985, .997, texelFetch(tAoMask, p, 0).a), R = uAoR.x, px = min(uAoR.w * R / (2. * uCam.w * z), uSrc.y * .12), s = 0.; if (px < 2.) { outColor = vec4(1., pz, solid); return; }
  vec3 dx = abs(r.z - C.z) < abs(C.z - l.z) ? r - C : C - l, dy = abs(t.z - C.z) < abs(C.z - b.z) ? t - C : C - b, n = normalize(cross(dx, dy));
  ivec2 q = ivec2(gl_FragCoord.xy) & 1; float j = float(q.x * 2 + (q.x ^ q.y)) * .25 + .125, k = fract(j * 2. + .125);   // 2×2 一组: 四个像素的方向和远近错开, 抹的时候正好抹平
  for (int i = 0; i < 5; i++) { float w = (float(i) + j) * .6283185, a = (float(i * 2 % 5) + k) / 5.; ivec2 o = ivec2(floor(vec2(cos(w), sin(w)) * (a * px + 1.) + .5));
    vec3 v = P(p + o) - C; float vv = dot(v, v), f = max(R * R - vv, 0.); s += f * f * f * max((dot(v, n) - .0014 * z - .01) / (vv + .014), 0.);
    v = P(p - o) - C; vv = dot(v, v); f = max(R * R - vv, 0.); s += f * f * f * max((dot(v, n) - .0014 * z - .01) / (vv + .014), 0.); }
  float ao = max(0., 1. - s * .5 / (R * R * R * R * R)); outColor = vec4(mix(1., ao, smoothstep(.5, 2., z) * (1. - smoothstep(uAoR.y, uAoR.z, z))), pz, solid);   // 贴着镜头的 (自己的腿) 和远处不算
}\n`;
// 草、树叶又细又密, 深度一格一跳: 每片叶子都会被当成墙角压暗, 抹平时周围又对不上深度, 剩一片噪点, 风一吹就闪 (用户 iPad 2026-12-22)。
//   所以抹平时顺便打分 (透明通道): 同一个面上的实心邻居 1 分, 前后错开的实心邻居 .92 (箱子边缘照样有遮蔽), 同一个面上的镂空 .5 (墙上的破洞贴花), 前后错开的镂空 0 (草、树叶) → 平均分低的地方不遮蔽
const AO_BLUR = (step, sum, out) => `float Z(vec4 t){ return (t.g + t.b / 255.) * 64.; }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy), m = ivec2(uSrc.xy) - 1; vec4 c = texelFetch(tSrc, min(p, m), 0), T[8]; float z = Z(c), s = 0., w = 0., g = 0.;
  for (int i = 0; i < 8; i++) T[i] = texelFetch(tSrc, clamp(p + ${step}, ivec2(0), m), 0);
  float up = Z(T[5]) - z, dn = z - Z(T[3]), slope = abs(up) < abs(dn) ? up : dn, lim = 1. / (.04 + z * .012);   // slope: 这个面一格的深度差
  for (int i = 0; i < 8; i++) { vec4 t = T[i]; float o = float(i) - 4., e = Z(t) - z, b = 4. - abs(o + .5), k = clamp(2. - min(abs(e), abs(e - slope * o)) * lim, 0., 1.); g += b * ${sum}; k = k * b + 1e-4; s += t.r * k; w += k; }
  outColor = ${out};
}\n`;
const AO_BLURX = AO_BLUR('ivec2(i - 4, 0)', 'mix(.92 * t.a, .5 + .5 * t.a, k)', 'vec4(s / w, c.gb, g / 16.)'), AO_BLURY = AO_BLUR('ivec2(0, i - 4)', 't.a', 'vec4(mix(1., s / w, smoothstep(.75, .97, g / 16.)), 0., 0., 1.)');
const AO_APPLY = `uniform sampler2D tAo; uniform vec4 uAo; uniform vec2 uAoT;   // uAo = [有效宽 / 贴图宽, 高, 强度, 空], uAoT = 半个纹素 (抹的时候整张往左下偏了半格, 这里挪回来)
vec3 sdcAo(vec3 c, vec2 uv){
  if (sdcHand(uv)) return c;
  float a = textureLod(tAo, min(uv * uAo.xy + uAoT, uAo.xy - uAoT), 0.).r;
  return c * mix(1., a, uAo.z * (1. - .55 * smoothstep(.45, .9, sdcY(c))));   // 太阳照亮的地方少压 (遮蔽只该管环境光)
}
`;
// 拆采样超分 (2026-12-22, analysis/upscale_v2/REPORT.md; 自己写的, 不是移植): 低分辨率 + MSAA 2× 画完后, 把同一个像素的两个采样点拆开 (ScreenPipe.end), 它们错开半个像素对角线,
//   所以栏杆、电线、墙角、铁丝网的位置信息是像素数的两倍 —— 普通做法把两个点平均掉, 只剩一圈灰边。只看当前一帧, 没有拖影。
// SPLIT: 低分辨率的一趟, 存「留下的那个点」和平均值的差 (另一个点正好是反过来的差)。镂空边盖错了点的在这里对调 (见上面 sdcMip[3])。uSpot = [留下的点离像素中心的 x, y, 采样数]
const SPLIT = `uniform sampler2D tKeep; uniform vec4 uSpot;
vec3 sdcBase(vec2 uv){
  ivec2 p = ivec2(gl_FragCoord.xy); vec4 a = texelFetch(tSrc, p, 0), k = 2. * texelFetch(tKeep, p, 0), o = 2. * a - k; vec3 d = (k.rgb - o.rgb) * .5;
  if (uSpot.z < 3.) { bool kc = abs(k.a - .5) < .15, oc = abs(o.a - .5) < .15; if (kc ? k.a < .5 && (!oc || o.a > .5) : oc && o.a > .5) d = -d; }
  else if (min(k.a, o.a) < .9) d = vec3(0.);   // 4×: 镂空边盖住哪几个点说不准, 这些像素只用平均值
  return d + .5;
}\n`;
// LATTICE: 放大 + 锐化一趟写完。最近四个像素几乎一样 (天空、墙面, 占画面三到七成) 就直接双线性返回; 否则平均值用 Catmull-Rom (5 次双线性), 夹在最近四个像素之间, 再加上两个采样点各自的差
//   (各在自己的位置上插值) 把边缘摆正, 最后夹在这四个像素的采样点真有过的颜色范围里 —— 细的暗线能恢复成暗线, 但不会比周围更亮更暗 (没有白边)。4 或 15 次取样。uSharp = 锐化 0–1
const LATTICE = `uniform sampler2D tCut; uniform vec4 uSpot; uniform float uSharp;
vec3 sdcAtPx(vec2 p){ return textureLod(tSrc, clamp(p, vec2(.5), uSrc.xy - .5) * uSrc.zw, 0.).rgb; }
vec3 sdcGap(ivec2 p){ return abs(texelFetch(tCut, clamp(p, ivec2(0), ivec2(uSrc.xy) - 1), 0).rgb - .5); }
vec3 sdcCut(vec2 p){ return textureLod(tCut, clamp(p, vec2(.5), uSrc.xy - .5) * uSrc.zw, 0.).rgb; }
vec3 sdcBase(vec2 uv){
  vec2 P = uv * uSrc.xy, q = P - .5, i = floor(q), f = q - i; float K = .5 + uSharp * .6; ivec2 ip = ivec2(i);
  vec3 a = sdcPx(ip), b = sdcPx(ip + ivec2(1, 0)), d = sdcPx(ip + ivec2(0, 1)), e = sdcPx(ip + ivec2(1, 1)), mn = min(min(a, b), min(d, e)), mx = max(max(a, b), max(d, e)), rg = mx - mn;
  if (max(rg.r, max(rg.g, rg.b)) < .03) return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
  vec2 w0 = ((-K * f + 2. * K) * f - K) * f, w3 = (K * f - K) * f * f, w2 = ((K - 2.) * f + 3. - 2. * K) * f * f + K * f, wm = 1. - w0 - w3, m = i + .5 + w2 / wm;
  vec3 c = sdcAtPx(m) * wm.x * wm.y + sdcAtPx(vec2(m.x, i.y - .5)) * wm.x * w0.y + sdcAtPx(vec2(m.x, i.y + 2.5)) * wm.x * w3.y + sdcAtPx(vec2(i.x - .5, m.y)) * w0.x * wm.y + sdcAtPx(vec2(i.x + 2.5, m.y)) * w3.x * wm.y;
  c /= wm.x * wm.y + wm.x * (w0.y + w3.y) + wm.y * (w0.x + w3.x);
  c = clamp(c, mn, mx) + (.4 + .2 * uSharp) * (sdcCut(P - uSpot.xy) - sdcCut(P + uSpot.xy));
  vec3 A = sdcGap(ip), B = sdcGap(ip + ivec2(1, 0)), D = sdcGap(ip + ivec2(0, 1)), E = sdcGap(ip + ivec2(1, 1));
  return clamp(c, min(min(a - A, b - B), min(d - D, e - E)), max(max(a + A, b + B), max(d + D, e + E)));
}\n`;
const BASES = { copy: COPY, fxaa: FXAA, easu: EASU, rcas: RCAS, sgsr: SGSR, split: SPLIT, lattice: LATTICE };

// 动态分辨率: 只改离屏目标里用多大一块 (不重新分配, 换档那一帧不会卡)。纯数字逻辑, 单测在 tools/test_upscale.mjs
export class DynRes {
  constructor() { this.reset(); }
  reset() {
    this.scale = 1; this.skip = 1000; this.acc = 0; this.n = 0; this.calm = 0; this.hold = 0; this.wait = 6; this.before = 0; this.fails = 0; this.blame = 0; this.up = false; this.ok = 0; this.win = []; this.usual = 0; this.odd = 0;
    this.cpuProbe = null; this.cpuCool = this.cpuTarget = 0; this.cancelProbe();
  }
  // 升档试探只影响动态渲染倍率。中途进入背包、加载、暂停或换刷新档，旧样本不再可比。
  cancelProbe() {
    if (this.cpuProbe) {
      this.scale = this.cpuProbe.previous;
      this.cpuProbe = null; this.cpuCool = 60; // 只禁止下一次试探，不干扰显卡吃紧时的正常降档
    }
    this.cpuBase = this.cpuTime = this.cpuSum = 0;
    this.cpuDirty = true;
  }
  // 画世界前的脚本长期吃掉大部分实际帧间隔时，缩小画面未必有用。只试一档，
  // 连续观察一秒；每次和最初的基线比较，避免逐档累积帧时间损失。
  recoverCPU(avg, t, stable) {
    if (this.cpuProbe) {
      if (!stable || avg > this.cpuBase * 1.04) this.cancelProbe();
      else if ((this.cpuProbe.left -= t) <= 0) this.cpuProbe = null;
      return;
    }
    if (!stable || this.scale === 1 || this.hold || this.cpuCool) {
      this.cpuBase = this.cpuTime = 0;
      return;
    }
    if (Math.abs(avg - this.cpuBase) > this.cpuBase * .04) { this.cpuBase = avg; this.cpuTime = 0; }
    if ((this.cpuTime += t) < 6) return;
    this.cpuProbe = { previous: this.scale, left: 1 };
    this.scale = Math.min(1, Math.round((this.scale + .08) * 100) / 100);
    this.cpuTime = this.before = this.fails = 0;
  }
  // 主动等刷新后恢复高帧：旧窗口里混着人为间隔，不能据此降分辨率。保留倍率与退避计时。
  clearIdle() {
    this.cancelProbe();
    this.acc = this.n = this.win.length = this.before = this.fails = this.usual = this.odd = 0;
    this.skip = Math.max(this.skip, 1); // 接下来的一帧间隔也属于旧档
  }
  // 这半秒算多慢: 平时一直够快、只夹着几个特别长的帧 (头一次开火、开门、垃圾回收: 现场建东西, 降分辨率没用, 还会糊十几秒) → 那几帧不算。
  //   特别长 = 平时一帧的 2.5 倍以上; 半秒里超过 5 帧, 或连着三个半秒都有, 就不是偶然, 照原来的平均算。一直低帧时每帧都差不多长, 没有特别长的, 反应和以前一样快
  steady(avg, target) {
    const s = this.win.slice().sort((a, b) => a - b), mid = s[s.length >> 1], base = Math.max(target, Math.min(mid, this.usual || mid)), calm = s.filter(v => v <= base * 2.5), out = s.length - calm.length; this.usual = mid;
    if (avg <= target * 1.12 || !out || out > 5 || ++this.odd > 2) { if (avg <= target * 1.12 || !out) this.odd = 0; return avg; }
    return calm.length ? calm.reduce((a, b) => a + b, 0) / calm.length : target;
  }
  // ms = 这一帧间隔, target = 目标间隔 (ms), loading = 这一帧在载入 / 上传东西, cpu = 这一帧脚本用了多少毫秒。返回 0.6–1 的倍率
  // 载入造成的卡顿不算 (降分辨率没用, 还会糊半分钟); 脚本自己就占满一帧时也不降
  frame(ms, target, loading = false, cpu = 0) {
    if (loading || ms > 200 || target !== this.cpuTarget) { this.cancelProbe(); this.cpuTarget = target; }
    // 载入: 只跳过被上传卡住的那几帧。以前整段不算, 边走边载入时一直不降, 自动锁帧先锁到 40 (2026-12-22 线上实玩 12 秒 40 帧)
    if (!(ms > 0)) return this.scale; if (loading && ms > target * 1.8) return this.scale;
    if (ms > 200) { this.acc = this.n = this.win.length = 0; this.skip = 1000; return this.scale; }   // 切后台 / 暂停 / 载入卡顿: 这一帧和之后一秒都不算
    if (this.skip > 0) { this.skip -= ms; return this.scale; }
    this.cpuSum += cpu; this.acc += ms; this.n++; this.win.push(ms); if (this.acc < 500) return this.scale;
    const raw = this.acc / this.n, avg = this.steady(raw, target), t = this.acc / 1000;
    // 不能只看最后一帧或目标间隔：例如目标 16.7ms、实际 33ms、脚本 13ms，仍可能受限于显卡。
    const share = this.cpuSum / this.acc, stable = !this.cpuDirty && share >= .75 && share <= 1.05 &&
      this.n >= 8 && avg <= target * 2.1 && raw <= avg * 1.04 && Math.abs(avg - this.usual) <= avg * .08;
    this.cpuDirty = false; this.cpuSum = 0; this.cpuCool = Math.max(0, this.cpuCool - t);
    this.acc = this.n = this.win.length = 0; this.hold = Math.max(0, this.hold - t);
    if (avg > target * 1.12) {
      this.calm = this.ok = 0;
      if (cpu > target * .7) { this.up = false; this.recoverCPU(avg, t, stable); return this.scale; }
      if (this.cpuProbe) { this.cancelProbe(); return this.scale; }
      this.cpuBase = this.cpuTime = 0;
      if (this.up) { this.up = false; this.wait = Math.min(60, this.wait * 2); }   // 刚升上去就掉帧: 下次等更久再试
      if (this.hold) return this.scale;
      // 连降三档帧时间都没好转 (两档时帧时间一抖就误判, 一下跳回原尺寸) → 不是像素的问题 (CPU / 绘制调用), 退回去, 半分钟内不再动 (再犯就 1 分钟、2 分钟…最多 5 分钟)
      if (this.before && avg > this.before * .95) { if (++this.fails >= 3) { this.scale = 1; this.fails = 0; this.before = 0; this.hold = Math.min(300, 30 * 2 ** this.blame++); return this.scale; } } else this.fails = 0;
      if (this.scale > .6) { this.before = avg; this.scale = Math.max(.6, Math.round((this.scale - .08) * 100) / 100); }
    } else {
      this.cpuProbe = null; this.cpuBase = this.cpuTime = 0;
      this.before = 0; this.fails = 0; this.calm += t; if ((this.ok += t) > 60) { this.ok = 0; this.blame = Math.max(0, this.blame - 1); }
      if (this.up && this.calm > 3) { this.up = false; this.wait = Math.max(6, this.wait * .75); }
      if (this.scale < 1 && this.calm >= this.wait) { this.scale = Math.min(1, Math.round((this.scale + .08) * 100) / 100); this.calm = 0; this.up = true; }
    }
    return this.scale;
  }
}

export class ScreenPipe {
  constructor() {
    this.cfg = { mode: 0, algo: 'fsr', sharp: .6, aa: 0, post: false, ao: 0, brightness: 100, saturation: 0, vibrance: 0, clarity: 0, dynamic: false, fps: 0 };
    this.fx = { active: false, uniforms: {}, glsl: '' }; this.aoOn = false; this.cam = null; this.dyn = new DynRes(); this.mats = new Map(); this.active = false; this.stats = { passes: [], w: 0, h: 0, outW: 0, outH: 0 };
    this.aoU = { tAo: { value: null }, uAo: { value: new THREE.Vector4(1, 1, 0, 0) }, uAoT: { value: new THREE.Vector2() } };
    this.viewU = { tViewZ: { value: null }, uView: { value: new THREE.Vector3(1, 1, 0) } };
    this.dirty = true; this.loading = false; this.cpu = 0; this.refresh = 60;
  }
  // 设置界面改了东西时调用 (settings.applyVideo)
  configure(cfg) { const old = JSON.stringify(this.cfg); Object.assign(this.cfg, cfg); if (JSON.stringify(this.cfg) !== old) { this.dirty = true; this.dyn.reset(); } }
  graded() { const c = this.cfg; return c.post && (c.brightness !== 100 || !!c.saturation || !!c.vibrance || !!c.clarity); }
  // 要不要离屏: 没有任何用得着的功能时直接画画布
  needed() { const c = this.cfg; return c.mode > 0 || c.aa > 0 || c.sharp > 0 || c.ao > 0 || this.graded() || !!(this.fx?.active && this.fx.glsl); }
  // 每一趟: [着色器基底, 从哪张图取, 输出到哪]。src / dst: 'scene' 低分辨率画面, 'aa' FXAA 结果, 'up' 输出尺寸的放大结果, 'cut' 两个采样点的差, null 画布
  plan(cut = this.cut) {
    const c = this.cfg, up = c.mode > 0 || cut; if (up && this.at) return [['split', 'scene', 'cut'], ['lattice', 'scene', null]];   // at = 采样点拆得开 (begin 里定)
    const fsr = c.mode > 0 && c.algo === 'fsr', sgsr = up && !fsr, rcas = c.sharp > 0 && !sgsr, fx = c.aa === 1, out = []; let src = 'scene';
    if (fx && (up || rcas)) { out.push(['fxaa', 'scene', 'aa']); src = 'aa'; }
    if (fsr && rcas) { out.push(['easu', src, 'up']); src = 'up'; }
    out.push([sgsr ? 'sgsr' : rcas ? 'rcas' : fsr ? 'easu' : fx ? 'fxaa' : 'copy', src, null]);
    return out;
  }
  material(base, final) {
    const ao = final && this.aoOn, grade = final && this.graded(), fx = final && !!(this.fx?.active && this.fx.glsl), key = base + (ao ? '+o' : '') + (grade ? '+g' : '') + (fx ? '+f' : ''), old = this.mats.get(key);
    if (old && (!fx || old.userData.glsl === this.fx.glsl)) return old; old?.dispose();
    const U = { tSrc: { value: null }, uSrc: { value: new THREE.Vector4(1, 1, 1, 1) }, uScreen: { value: new THREE.Vector2(1, 1) }, uSharp: { value: 1 }, uGrade: { value: new THREE.Vector4(1, 1, 0, 0) } }; if (base === 'split') { U.tKeep = { value: null }; U.uSpot = { value: new THREE.Vector4() }; } if (base === 'lattice') { U.tCut = { value: null }; U.uSpot = { value: new THREE.Vector4() }; }
    const mask = ao || grade || base === 'rcas';
    if (mask) Object.assign(U, this.viewU); if (ao) Object.assign(U, this.aoU); if (fx) Object.assign(U, this.fx.uniforms);
    const m = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false, uniforms: U, vertexShader: VERT, name: 'sdc-screen-' + key,
      fragmentShader: HEAD + (mask ? VIEW_MASK : '') + BASES[base] + (ao ? AO_APPLY : '') + (grade ? GRADE : '') + `vec3 sdcFetch(vec2 uv){ vec3 c = sdcBase(uv); ${ao ? 'c = sdcAo(c, uv);' : ''} ${grade ? 'c = sdcGrade(c, uv);' : ''} return c; }\n` + (fx ? this.fx.glsl + '\n' : '')
        + `void main(){ vec2 uv = gl_FragCoord.xy / uScreen; outColor = vec4(${fx ? 'sdcFx(uv)' : 'sdcFetch(uv)'}, 1.); }` });
    m.userData = { glsl: fx ? this.fx.glsl : '' }; this.mats.set(key, m); return m;
  }
  // 环境遮蔽的三趟 (在 end 里, 颜色解析完之后)。depth = 这一帧的单采样深度贴图
  aoMat(name, src) { const M = this.aoMats ||= {}; return M[name] ||= new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false, vertexShader: VERT, name: 'sdc-screen-' + name, fragmentShader: (name === 'ao' ? DEPTH_HEAD : HEAD) + src,
    uniforms: { tSrc: { value: null }, uSrc: { value: new THREE.Vector4(1, 1, 1, 1) }, uScreen: { value: new THREE.Vector2(1, 1) }, tAoMask: { value: null }, uRev: { value: 0 }, uCam: { value: new THREE.Vector4() }, uAoR: { value: new THREE.Vector4() } } }); }
  occlusion(r, depth) {
    const c = this.cam, e = c.projectionMatrix.elements, dv = this.H >= 1000 ? 3 : 2, W = Math.ceil(this.W / dv), H = Math.ceil(this.H / dv), w = Math.max(1, Math.floor(this.w / dv)), h = Math.max(1, Math.floor(this.h / dv)),   /* 遮蔽图缩几倍: 画面高 1000 像素以上三分之一就够 (大片的遮挡已经烘进灯光体积, 这里只管贴地的小暗角), 平板上省一成 */
      gl = r.getContext(), run = (m, tex, sw, sh, tw, th, dst) => { const U = m.uniforms; U.tSrc.value = tex; U.uSrc.value.set(sw, sh, 1 / tw, 1 / th); dst.viewport.set(0, 0, w, h); this.quad.material = m; r.setRenderTarget(dst); gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]); r.render(this.quadScene, this.quadCam); };   // 整块重画: 先说一声旧内容不要了, 手机显卡不用读回来
    const a = this.target('ao0', W, H, false, THREE.LinearFilter), b = this.target('ao1', W, H, false, THREE.LinearFilter), m = this.aoMat('ao', AO), U = m.uniforms; U.uRev.value = this.rev ? 1 : 0; U.uCam.value.set(c.near, c.far, 1 / e[0], 1 / e[5]); U.uAoR.value.set(.5, 22, 42, this.h); U.uScreen.value.set(this.w / w, this.h / h); U.tAoMask.value = this.targets.scene.texture;
    run(m, depth, this.w, this.h, this.W, this.H, a); run(this.aoMat('aoblur', AO_BLURX), a.texture, w, h, W, H, b); run(this.aoMat('aoblur2', AO_BLURY), b.texture, w, h, W, H, a); this.aoU.tAo.value = a.texture; this.aoU.uAo.value.set(w / W, h / H, .6 * this.aoK, 0); this.aoU.uAoT.value.set(.5 / W, .5 / H);
  }
  // 只在开启 AO 且真要画第一人称时留一份世界深度。颜色一直在同一目标上，保留 MSAA、镜片和拆采样。
  hands(r) {
    if (!this.active) { r.clearDepth(); return; }
    if (!this.aoOn) { r.clearDepth(); this.hasHands = this.readView; return; }
    const gl = r.getContext(), st = r.state;
    if (!this.hasHands) {
      const src = this.ms && this.rt === this.ms.rt ? this.ms.fbo : r.properties.get(this.rt).__webglFramebuffer;
      st.setScissorTest(false);
      try {
        this.resolve(r, src, this.ensureDepth(r, 'worldZ'), this.w, this.h, gl.DEPTH_BUFFER_BIT);
        this.hasHands = true;
      } finally {
        st.bindFramebuffer(gl.FRAMEBUFFER, src);
        st.setScissorTest(this.rt.scissorTest);
      }
    }
    gl.depthRange(this.rev ? 1 - HANDS_DEPTH : 0, this.rev ? 1 : HANDS_DEPTH);
  }
  handsDone(r) { r.getContext().depthRange(0, 1); }
  // 反向浮点深度 (近 1 远 0, 32 位浮点), 照离线端 (Unity 就是这么存的): 平常的 24 位深度近处细远处粗, 100 米外 7 毫米、200 米外 3 厘米以内的两层面分不清, 高楼的假窗 / 玻璃 / 招牌走动时一片片闪 (用户 2026-12-23 中心区)。
  // 只在画世界和手枪的这一段开 (begin → end), 阴影图、各趟后期照旧。显卡没有 EXT_clip_control 就还用原来的; localStorage.sdc_norevz = '1' 强制不用
  reversed(r) { return this.revOk ??= !!r.extensions.get('EXT_clip_control') && globalThis.localStorage?.getItem('sdc_norevz') !== '1'; }
  depthFormat(gl) { return this.revOk ? gl.DEPTH_COMPONENT32F : gl.DEPTH_COMPONENT24; }
  ensureQuad() {
    if (this.quad) return; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(g, null); this.quad.frustumCulled = false; this.quadScene = new THREE.Scene(); this.quadScene.matrixWorldAutoUpdate = false; this.quadScene.add(this.quad); this.quadCam = new THREE.Camera();
  }
  // 颜色目标: 存色调映射后的 sRGB 值, 贴图格式固定 RGBA8 (不让 Three 按 colorSpace 选 SRGB8, 否则会编码两次)
  target(name, w, h, depth, filter, readDepth = false) {
    const T = this.targets ||= {}; let t = T[name];
    if (!t) { t = T[name] = new THREE.WebGLRenderTarget(w, h, { depthBuffer: depth, stencilBuffer: false, generateMipmaps: false, minFilter: filter, magFilter: filter, internalFormat: 'RGBA8', ...(readDepth ? { depthTexture: new THREE.DepthTexture(w, h, this.revOk ? THREE.FloatType : THREE.UnsignedIntType) } : {}) }); t.isXRRenderTarget = true; t.texture.name = 'sdc-' + name; }
    else if (t.width !== w || t.height !== h) t.setSize(w, h);
    return t;
  }
  drop(name) { this.targets?.[name]?.depthTexture?.dispose(); this.targets?.[name]?.dispose(); if (this.targets) delete this.targets[name]; }
  dropMS(r) { const m = this.ms; if (!m) return; const gl = r.getContext(); gl.deleteFramebuffer(m.fbo); gl.deleteRenderbuffer(m.color); gl.deleteRenderbuffer(m.depth); m.rt.dispose(); this.ms = null; }
  // MSAA: 自己管多重采样缓冲。Three 自带的 samples 会在每次 render 之后解析一遍并丢掉深度, 倍镜画中画 (靠上一次 render 留下的深度挡住镜片) 会坏
  ensureMS(r, w, h, n) {
    if (this.ms && this.ms.w === w && this.ms.h === h && this.ms.n === n) return this.ms;
    this.dropMS(r); const gl = r.getContext(), fbo = gl.createFramebuffer(), color = gl.createRenderbuffer(), depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, color); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.RGBA8, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, this.depthFormat(gl), w, h); gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    r.state.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE; r.state.bindFramebuffer(gl.FRAMEBUFFER, null);
    const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, internalFormat: 'RGBA8' }); rt.isXRRenderTarget = true; r.setRenderTargetFramebuffer(rt, fbo);
    this.ms = { w, h, n, fbo, color, depth, rt }; if (!ok) { console.warn('MSAA 帧缓冲不完整, 改用 FXAA'); this.dropMS(r); this.noMS = true; return null; }
    return this.ms;
  }
  // 单采样深度贴图：worldZ 留世界，zt 在 MSAA 下接收包含手和枪的最终深度。
  ensureDepth(r, key = 'zt') {
    const { W, H } = this, z = this[key]; if (z && z.w === W && z.h === H) return z.fbo; this.dropDepth(r, key); const gl = r.getContext(), raw = gl.createTexture(), fbo = gl.createFramebuffer(), tex = new THREE.Texture();
    r.state.activeTexture(gl.TEXTURE0); r.state.bindTexture(gl.TEXTURE_2D, raw); gl.texStorage2D(gl.TEXTURE_2D, 1, this.depthFormat(gl), W, H); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST); for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, raw, 0); r.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); r.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo);
    r.properties.get(tex).__webglTexture = raw; this[key] = { w: W, h: H, raw, fbo, tex }; return fbo;
  }
  dropDepth(r, key = 'zt') { const z = this[key]; if (!z || !r) return; const gl = r.getContext(); gl.deleteFramebuffer(z.fbo); r.state.unbindTexture(); gl.deleteTexture(z.raw); r.properties.remove(z.tex); this[key] = null; }
  // 拆采样: WebGL2 不让着色器读多重采样缓冲, 所以分两次解析: 先解析一次 (全部平均) → 用采样遮罩 (sampleCoverage) 把一半采样点涂黑 → 再解析, 就是另一半的颜色 (减半), 两次相减得到被涂的那一半。
  //   涂掉的是哪一半、在像素里的什么位置, 各家显卡不一样 (还可能上下颠倒), 第一次用的时候画 16×2 像素量一次; 量出来不对劲 (按像素抖动、没有正好涂掉一半) 就退回普通做法
  // 两种涂法: 0 = sampleCoverage (标准就有); 1 = 着色器里写 gl_SampleMask (OES_sample_variables)。Adreno 上第一种拆不开 (2026-12-22 联想平板 Adreno 830), 再试第二种
  half(r, rt, n, by = this.halfBy || 0) {
    const gl = r.getContext(), M = this.halfMats ||= {}; this.ensureQuad();
    const m = M[by] ||= new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false, vertexShader: VERT, name: 'sdc-screen-half' + by, uniforms: { uMask: { value: 1 } },
      fragmentShader: by ? '#extension GL_OES_sample_variables : require\nprecision mediump float; precision highp int; uniform highp int uMask; out vec4 outColor; void main(){ gl_SampleMask[ 0 ] = uMask; outColor = vec4(0.); }' : 'precision mediump float; out vec4 outColor; void main(){ outColor = vec4(0.); }' });
    m.uniforms.uMask.value = (1 << (n >> 1)) - 1; this.quad.material = m; if (!by) { gl.enable(gl.SAMPLE_COVERAGE); gl.sampleCoverage(.5, false); } try { r.setRenderTarget(rt); r.render(this.quadScene, this.quadCam); } finally { if (!by) gl.disable(gl.SAMPLE_COVERAGE); }
  }
  resolve(r, src, dst, w, h, mask) { const gl = r.getContext(), st = r.state; st.bindFramebuffer(gl.READ_FRAMEBUFFER, src); st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, mask, gl.NEAREST); }
  // 量位置: 第 c 列画一块盖住像素左边 (c + .5) / 16 的方块 (上面一行改量竖直方向), 盖住得越早 = 采样点越靠左。返回留下的那一半离像素中心的 [x, y] (另一半在对面), 不能用就是 null
  spot(r, n) {
    const S = this.spotCache ||= {}; if (S[n] !== undefined) return S[n]; S[n] = null; this.spotLog = '';
    for (const by of r.getContext().getExtension('OES_sample_variables') ? [0, 1] : [0]) if (S[n] = this.trySpot(r, n, by)) { this.halfBy = by; break; }
    if (!S[n]) console.warn('MSAA 采样点拆不开, 超分改用 SGSR 1 ' + this.spotLog); return S[n];
  }
  trySpot(r, n, by) {
    let got = null; const gl = r.getContext(), keep = this.ms, no = this.noMS; this.ms = null; const m = this.ensureMS(r, 16, 2, n); if (!m) { this.ms = keep; this.noMS = no; this.spotLog += ` ${n}x 建不了缓冲`; return null; }
    const P = []; for (let c = 0; c < 16; c++) for (const [x, y, w, h] of [[c, 0, (c + .5) / 16, 1], [c, 1, 1, (c + .5) / 16]]) for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) P.push((x + u * w) / 8 - 1, y + v * h - 1, 0);
    const g = new THREE.BufferGeometry(), mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, blending: THREE.NoBlending, side: THREE.DoubleSide, vertexShader: VERT, fragmentShader: 'precision mediump float; out vec4 outColor; void main(){ outColor = vec4(1.); }' });
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3)); const mesh = new THREE.Mesh(g, mat), sc = new THREE.Scene(), t = this.target('spot', 16, 2, false, THREE.NearestFilter), rows = [], ac = r.autoClear; mesh.frustumCulled = false; sc.add(mesh); r.initRenderTarget(t); const fb = r.properties.get(t).__webglFramebuffer;
    try {
      r.autoClear = false; r.setRenderTarget(m.rt); gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]); r.render(sc, this.quadCam ||= new THREE.Camera());
      for (let k = 0; k < 2; k++) { if (k) this.half(r, m.rt, n, by); this.resolve(r, m.fbo, fb, 16, 2, gl.COLOR_BUFFER_BIT); r.state.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); const a = new Uint8Array(128); gl.readPixels(0, 0, 16, 2, gl.RGBA, gl.UNSIGNED_BYTE, a); rows.push(a); }
      got = ScreenPipe.spotOf(rows[0], rows[1]); if (!got) this.spotLog += ` ${n}x方法${by} ` + rows.map(a => [0, 1].map(y => Array.from({ length: 16 }, (_, c) => a[(y * 16 + c) * 4].toString(16)).join(' ')).join(' / ')).join(' | ');   // 拆不开时读回来的原样, perflog 带上去好查
    } finally { r.autoClear = ac; g.dispose(); mat.dispose(); this.drop('spot'); this.dropMS(r); this.ms = keep; r.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null); r.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); r.setRenderTarget(null); }
    return got;
  }
  // all / left = 两次解析读回的 16×2 像素 (RGBA): 每一半该从 0 单调升到 1; 平均位置 = 1 − 覆盖率之和 / 16
  static spotOf(all, left) {
    const P = [[], []]; for (let y = 0; y < 2; y++) for (let h = 0; h < 2; h++) { let was = 0, sum = 0; for (let c = 0; c < 16; c++) { const i = (y * 16 + c) * 4, v = (h ? 2 * all[i] - 2 * left[i] : 2 * left[i]) / 255; if (v < was - .05 || v > 1.05) return null; was = Math.max(was, v); sum += v; } if (was < .95) return null; P[h].push(1 - sum / 16 - .5); }
    const [a, b] = P; return Math.hypot(a[0] + b[0], a[1] + b[1]) < .1 && Math.hypot(...a) > .15 ? a.map(v => Math.round(v * 32) / 32) : null;
  }
  samples(r) { const gl = r.getContext(); this.maxS ??= Math.min(4, gl.getInternalformatParameter?.(gl.RENDERBUFFER, gl.RGBA8, gl.SAMPLES)?.[0] || 0); return this.maxS; }
  begin(r) {
    mip.fill(0); if (this.active) { this.active = false; Object.assign(r, this.orig); r.state.buffers.depth.setReversed(false); r.setRenderTarget(null); } const rev = this.reversed(r);
    if (!this.needed()) { if (this.targets && Object.keys(this.targets).length) this.free(r); this.stats.passes = []; this.stats.w = this.stats.outW = r.domElement.width; this.stats.h = this.stats.outH = r.domElement.height; return false; }
    this.aoK = this.cam ? Math.min(1, Math.max(0, this.aoFade ?? 1)) : 0; this.aoOn = this.cfg.ao > 0 && this.aoK > 0;   // cam / aoFade: raid.renderFrame 给 (开倍镜画中画时淡掉: 镜内的深度对不上)
    this.tick(performance.now()); const c = this.cfg, outW = r.domElement.width, outH = r.domElement.height, k = UPSCALE_RATIO[c.mode] || 1;
    const W = Math.max(16, Math.round(outW * k)), H = Math.max(16, Math.round(outH * k)), d = (c.dynamic ? this.dyn.scale : 1) * (c.mode > 0 && this.dim || 1);   // dim: 开着背包时背后的画面反正要糊掉, 少画一半
    const w = Math.min(W, Math.round(W * d)), h = Math.min(H, Math.round(H * d));
    this.cut = !c.mode && w < W;   // 没开超分但动态分辨率缩小了: 也用一趟放大
    const want = n => Math.min(n === 2 ? 4 : 2, this.samples(r)), split = c.algo === 'split' && (c.mode > 0 || c.aa >= 2) && !this.noMS && this.samples(r) > 1 && !!this.spot(r, want(c.aa)), n = (split || c.aa >= 2) && !this.noMS ? want(c.aa) : 0, ms = n > 1 ? this.ensureMS(r, W, H, n) : null; if (!ms) this.dropMS(r); this.at = split && ms && (c.mode > 0 || this.cut) ? this.spot(r, n) : null;
    this.hasHands = false;
    // 动态分辨率会在 RCAS 和放大间切换。按设置分配深度贴图，别随每帧尺寸反复销毁；只在本帧需要时解析。
    const clarity = c.post && !!c.clarity, rcas = c.sharp > 0 && (!c.mode || c.algo === 'fsr');
    this.readView = clarity || (rcas && !this.cut);
    const keepDepth = c.ao > 0 || clarity || rcas, readDepth = !ms && (keepDepth || rev);
    if (this.targets?.scene && (this.targets.scene.depthBuffer !== !ms || !!this.targets.scene.depthTexture !== readDepth)) this.drop('scene');
    if (!c.ao) { this.drop('ao0'); this.drop('ao1'); this.dropDepth(r, 'worldZ'); }
    if (!keepDepth || !ms) this.dropDepth(r);
    const scene = this.target('scene', W, H, !ms, THREE.LinearFilter, readDepth); if (ms) r.initRenderTarget(scene);
    const rt = ms ? ms.rt : scene; rt.texture.colorSpace = r.outputColorSpace; rt.viewport.set(0, 0, w, h); rt.scissor.set(0, 0, w, h); rt.scissorTest = false;
    // 期间 setViewport / setScissor 用的是 CSS 像素 → 换成离屏目标的像素
    const size = r.getSize(this._sz ||= new THREE.Vector2()), sx = w / size.x, sy = h / size.y, st = r.state, put = (v, x, y, a, b) => { if (x.isVector4) [x, y, a, b] = [x.x, x.y, x.z, x.w]; return v.set(x * sx, y * sy, a * sx, b * sy).round(); };
    this.orig ??= { setViewport: r.setViewport, setScissor: r.setScissor, setScissorTest: r.setScissorTest };   // 只记一次原函数: 上一帧中途出错没走到 end 也不会越包越深
    r.setViewport = (x, y, a, b) => st.viewport(put(rt.viewport, x, y, a, b)); r.setScissor = (x, y, a, b) => st.scissor(put(rt.scissor, x, y, a, b)); r.setScissorTest = b => st.setScissorTest(rt.scissorTest = b);
    this.sig = ms ? 'ms' + n : scene.depthTexture ? 'rtz' : 'rt';   // 这一帧的世界和手枪画到哪种目标 (fxwarm.js: 换了就要重新热身)
    this.active = true; this.rt = rt; this.w = w; this.h = h; this.W = W; this.H = H; this.outW = outW; this.outH = outH;
    mip[0] = c.mode > 0 || this.cut ? Math.log2(w / outW) * (this.mipK ?? 1) : 0; mip[1] = ms ? this.aoOn ? 2 : 1 : 0; mip[2] = this.at ? mip[0] * (this.mipR ?? 1) : 0; if (this.at && n === 2) { mip[3] = this.at[0]; mip[4] = this.at[1]; }   // 其余贴图 (地面、多层材质、法线) 也按输出分辨率挑清晰度: 拆采样以后闪烁有余量, 不然地面和墙一片糊
    r.setRenderTarget(rt); this.rev = rev; if (rev) r.state.buffers.depth.setReversed(true); return true;
  }
  // 画完世界和手枪之后: 解析 → 各趟 → 画布。出错也要把渲染器的函数还回去
  end(r) {
    if (!this.active) return; this.active = false; mip.fill(0); Object.assign(r, this.orig); if (this.rev) r.state.buffers.depth.setReversed(false);
    const c = this.cfg, gl = r.getContext(), st = r.state, plan = this.plan(), names = [], ac = r.autoClear, sh = r.shadowMap.autoUpdate;
    this.viewU.tViewZ.value = null; this.viewU.uView.value.set(this.w, this.h, 0);
    const todo = this.kindKey(); if (this.tried !== todo) this.rehearse(r, todo);
    if (this.ms && this.rt === this.ms.rt) {
      const M = this.ms, w = this.w, h = this.h, fbo = t => r.properties.get(t).__webglFramebuffer; st.setScissorTest(false);
      if (this.aoOn || this.hasHands) this.resolve(r, M.fbo, this.ensureDepth(r), w, h, gl.DEPTH_BUFFER_BIT);
      st.bindFramebuffer(gl.READ_FRAMEBUFFER, M.fbo); gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);   // 深度用完了: 赶在解析颜色之前说, 手机显卡就不用把它写回内存
      this.resolve(r, M.fbo, fbo(this.targets.scene), w, h, gl.COLOR_BUFFER_BIT);
      if (this.halfNext) { this.halfNext = false; if (!this.at) { r.autoClear = false; this.half(r, M.rt, M.n); } }
      if (this.at) { const k = this.target('keep', this.W, this.H, false, THREE.NearestFilter); r.initRenderTarget(k); r.autoClear = false; this.half(r, M.rt, M.n); this.resolve(r, M.fbo, fbo(k), w, h, gl.COLOR_BUFFER_BIT); }
      st.bindFramebuffer(gl.READ_FRAMEBUFFER, M.fbo);
      gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]); st.bindFramebuffer(gl.READ_FRAMEBUFFER, null); st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); names.push('msaa' + this.ms.n);
    } else if (!this.aoOn && !this.hasHands) { gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]); }
    this.ensureQuad(); r.autoClear = false; r.shadowMap.autoUpdate = false;
    try {
      if (this.aoOn || this.hasHands) {
        const viewZ = this.ms && this.rt === this.ms.rt ? this.zt.tex : this.targets.scene.depthTexture;
        if (this.hasHands) {
          this.viewU.tViewZ.value = viewZ;
          // 关 AO 时画手前已经清深度，非远平面即前景；开 AO 时使用保留的前 5%。
          this.viewU.uView.value.z = (this.rev ? -1 : 1) * (this.aoOn ? HANDS_DEPTH : 1);
        }
        if (this.aoOn) { this.occlusion(r, this.hasHands ? this.worldZ.tex : viewZ); names.push('ao', 'aoblur', 'aoblur2'); }
      }
      for (const [base, from, to] of plan) {
        const src = this.targets[from], low = from !== 'up', dst = to === 'aa' || to === 'cut' ? this.target(to, this.W, this.H, false, THREE.LinearFilter) : to === 'up' ? this.target('up', this.outW, this.outH, false, THREE.LinearFilter) : null;
        const m = this.material(base, !to), U = m.uniforms, small = to === 'aa' || to === 'cut', w = small ? this.w : this.outW, h = small ? this.h : this.outH;
        if (U.uSpot) { U.uSpot.value.set(...this.at, this.ms.n, 0); if (U.tKeep) U.tKeep.value = this.targets.keep.texture; if (U.tCut) U.tCut.value = this.targets.cut.texture; }
        U.tSrc.value = src.texture; U.uSrc.value.set(low ? this.w : this.outW, low ? this.h : this.outH, 1 / src.width, 1 / src.height); U.uScreen.value.set(w, h);
        U.uSharp.value = base === 'lattice' ? c.sharp : base === 'sgsr' ? 1 + c.sharp : Math.pow(2, -2 * (1 - c.sharp));   // RCAS 官方刻度 0 (最锐) – 2 档
        U.uGrade.value.set(c.brightness / 100, 1 + c.saturation / 100, c.vibrance / 100, c.clarity / 150);
        if (dst) { dst.viewport.set(0, 0, w, h); dst.texture.colorSpace = r.outputColorSpace; } this.quad.material = m; r.setRenderTarget(dst); r.render(this.quadScene, this.quadCam); names.push(m.name.slice(11));
      }
    } finally { r.autoClear = ac; r.shadowMap.autoUpdate = sh; r.setRenderTarget(null); }
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH]);   // 画布自带的深度没人用: 告诉手机显卡不用写回内存 (iPad 上一帧省 20 MB)
    if (!plan.some(p => p[2] === 'aa')) this.drop('aa'); if (!plan.some(p => p[2] === 'up')) this.drop('up'); if (!this.at) { this.drop('keep'); this.drop('cut'); }
    Object.assign(this.stats, { passes: names, w: this.w, h: this.h, outW: this.outW, outH: this.outH });
  }
  // 这套设置往后可能用到的每一趟先真画一遍 (只画一个像素, 随后被这一帧正常的画面盖掉): 动态分辨率第一次降、第一次中弹时不现场编着色器 (2026-12-23 iPad: 关超分后头一次降分辨率, sgsr 那一趟现编 133 毫秒)
  kindKey() { const c = this.cfg; return [c.mode, c.algo, c.aa, c.sharp > 0, c.ao > 0, this.graded(), c.dynamic, this.sig, !!this.fx?.glsl].join(); }
  rehearse(r, key) {
    this.tried = key; this.ensureQuad(); const c = this.cfg, was = [this.at, this.aoOn, this.fx?.active, r.autoClear, r.shadowMap.autoUpdate], M = this.ms && this.rt === this.ms.rt ? this.ms : null, list = [this.plan(false)]; r.autoClear = false; r.shadowMap.autoUpdate = false;
    try {
      if (c.dynamic && !c.mode) { this.at = M && c.algo === 'split' ? this.spot(r, M.n) : null; list.push(this.plan(true)); this.halfNext = !!this.at; }   // halfNext: 涂一半采样点那一趟也要先画, 等画面解析完才能涂 (end)
      const tiny = this.target('tiny', 4, 4, false, THREE.LinearFilter), seen = new Set(); this.quad.visible = true;
      for (const fx of this.fx?.glsl ? [false, true] : [false]) for (const ao of c.ao > 0 ? [true, false] : [false]) for (const [b, , to] of list.flat()) { if (this.fx) this.fx.active = fx; this.aoOn = ao; const m = this.material(b, !to), k = m.name + (to ? '>' : ''); if (seen.has(k)) continue; seen.add(k); this.quad.material = m; r.setRenderTarget(to ? tiny : null); if (!to) { r.setScissor(0, 0, 1, 1); r.setScissorTest(true); } try { r.render(this.quadScene, this.quadCam); } finally { if (!to) r.setScissorTest(false); } }
      this.drop('tiny');
    } catch (e) { console.warn('screen rehearse', e); } finally { [this.at, this.aoOn, , r.autoClear, r.shadowMap.autoUpdate] = was; if (this.fx) this.fx.active = was[2]; r.setRenderTarget(this.rt); }
  }
  // 动态分辨率: 两次 begin 的间隔就是帧间隔 (暂停 / 切后台的长间隔 DynRes 自己会丢)。没限帧时以 60 帧为目标, 不为了冲 120 帧降画面
  tick(now) {
    const ms = now - (this.last || now), c = this.cfg; this.last = now;
    if (!c.dynamic) return;
    if (this.dim) { this.dyn.cancelProbe(); return; }
    // 目标最多 60 帧；cpuPre 不含画世界时等待显卡的时间。
    this.dyn.frame(ms, 1000 / Math.min(this.pace || c.fps || 60, 60, this.refresh), this.loading, this.cpuPre ?? this.cpu);
  }
  // 预编译当前设置要用的着色器; 受击效果第一次出现前也调一次 (把 fx 那份编好)
  warm(r) {
    this.ensureQuad(); if (this.cfg.algo === 'split' && (this.cfg.mode > 0 || this.cfg.aa >= 2) && !this.noMS && this.samples(r) > 1) this.at = this.spot(r, Math.min(this.cfg.aa === 2 ? 4 : 2, this.samples(r))); const on = this.fx?.active, one = () => { for (const [b, , to] of [...this.plan(false), ...(this.cfg.dynamic ? this.plan(true) : [])]) { this.quad.material = this.material(b, !to); r.compile(this.quadScene, this.quadCam); } };
    const was = this.aoOn; if (this.cfg.ao > 0) { this.aoOn = true; for (const [n, s] of [['ao', AO], ['aoblur', AO_BLURX], ['aoblur2', AO_BLURY]]) { this.quad.material = this.aoMat(n, s); r.compile(this.quadScene, this.quadCam); } }
    one(); if (this.fx?.glsl && !on) { this.fx.active = true; try { one(); } finally { this.fx.active = false; } } this.aoOn = was;
  }
  free(r) { for (const n of Object.keys(this.targets || {})) this.drop(n); if (r) { this.dropMS(r); this.dropDepth(r); this.dropDepth(r, 'worldZ'); } }
}
export const screen = new ScreenPipe();

// 屏幕刷新率 (设置里 120 帧只在支持时列出; 动态分辨率的目标): 取 40 帧间隔的中位数, 取到最接近的常见值。页面在后台时测不准, 不更新
export async function measureRefresh() {
  if (document.hidden) return screen.refresh; const t = []; await new Promise(done => { const f = now => { t.push(now); if (t.length > 40) done(); else requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(done, 2500); });
  const d = t.slice(1).map((v, i) => v - t[i]).sort((a, b) => a - b); if (d.length < 20 || document.hidden) return screen.refresh;
  const hz = 1000 / d[d.length >> 1]; return screen.refresh = [30, 60, 75, 90, 120, 144, 165, 240].reduce((a, b) => Math.abs(b - hz) < Math.abs(a - hz) ? b : a);
}
