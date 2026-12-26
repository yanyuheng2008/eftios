// viewportWatch.js - iPad / iPhone 的 Safari 收起、展开地址栏时, 窗口变高了却不一定发 resize, 3D 画布还停在旧尺寸, 底下空一条 (用户 2026-12-22 iPad 截图)。
// 每半秒看一次窗口大小 (visualViewport 变化时马上看), 变了就补发一次 resize, 各处已有的 resize 处理 (raid.js onResize 等) 照常重设画布。
let w = innerWidth, h = innerHeight, timer = 0;
const look = () => { if (innerWidth === w && innerHeight === h) return; w = innerWidth; h = innerHeight; dispatchEvent(new Event('resize')); };
addEventListener('resize', () => { w = innerWidth; h = innerHeight; });
globalThis.visualViewport?.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(look, 60); });
setInterval(() => { if (!document.hidden) look(); }, 500);
