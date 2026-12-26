// outdoor.js - 室外减面的开关 (不引用任何东西, 谁都能 import)。localStorage.sdc_outdoor = '0' 全部回到以前, 对照用
export const PX = globalThis.sdcOut ||= {
  terrain: .7,  // 地形按起伏省三角形: 误差占几个像素以内 (0 = 整齐的格子)
  grass: 1,     // 远处的草画稀一点、宽一点 (0 = 一样密)
};
if (globalThis.localStorage?.getItem('sdc_outdoor') === '0') for (const k in PX) PX[k] = 0;
