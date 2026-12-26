// platform.js - 这台设备是不是手机 / 平板。不引用别的模块, 谁都能用 (settings.js 转出同一个 MOBILE)
// 浏览器报的标识 (UA) 不可靠: iPad 的 Safari 自称 Macintosh; 安卓平板常默认「桌面版网站」, 自称 X11 Linux 或 Windows (小米平板 2026-12-22 真机)。
// 认错了会走电脑分支: 模型细节、消失距离、每帧上传量全翻倍, 也没有自动锁帧和减负。所以 UA 说是电脑时再看显卡型号, 型号看不出来才看是不是主要用手指点
let gpu;   // 显卡型号 (只查一次; 拿不到 = '')
export function gpuName() {
  if (gpu !== undefined) return gpu; gpu = ''; if (!globalThis.document?.createElement) return gpu;
  try { const gl = document.createElement('canvas').getContext?.('webgl'), x = gl?.getExtension('WEBGL_debug_renderer_info'); gpu = String(gl && gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || ''); gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* 没有 WebGL */ } return gpu;
}
// 手机芯片的显卡。骁龙的 Windows 笔记本也叫 Adreno, 但经 Direct3D 走, 不算
export const phoneGPU = name => /Adreno|Mali|Immortalis|PowerVR|Xclipse|Maleoon|Samsung|Tegra/i.test(name) && !/Direct3D|D3D1|SwiftShader/i.test(name);
const pcGPU = name => /Direct3D|D3D1|NVIDIA|GeForce|Quadro|Radeon|\bAMD\b|Intel|Apple|llvmpipe|SwiftShader|Mesa/i.test(name);
const finger = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches;
// touches = 最多几个触点, coarse = 主要用手指点, name = 显卡型号 (后两个传函数, 用到才查)
export function isMobile(ua = globalThis.navigator?.userAgent || '', touches = globalThis.navigator?.maxTouchPoints || 0, coarse = finger, name = gpuName) {
  if (/iPhone|iPad|iPod|Android|HarmonyOS|OpenHarmony/i.test(ua)) return true; if (/Macintosh/.test(ua) && touches > 1) return true;
  if (!touches && !/Linux/.test(ua)) return false;   // 没有触摸屏的电脑: 不用往下查。自称 Linux 的一律查 (有的浏览器连触点数也改成 0)
  const g = name(); return phoneGPU(g) || !pcGPU(g) && touches > 0 && coarse();
}
export const MOBILE = isMobile();
