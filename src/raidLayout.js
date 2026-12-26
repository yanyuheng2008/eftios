// 战局背包 / 搜刮 / 摸尸用哪套布局：PC 原版（pcRaidLayout.js）或手机大格子（mobileRaidLayout.js）。
// 设置 → 游戏 →「战局背包布局」：0 自动 / 1 PC 原版 / 2 手机大格子。
// 自动 = 触屏（粗指针，或有触点且不能悬停）用手机大格子，鼠标 / 触控板用 PC 原版。PC 原版的格子按 1920×1080 画布缩放后
// 手机 19–23 px、iPad 34–45 px，顶栏与菜单按钮只有 11–20 px（原版 18–20 画布像素，任何触屏上都点不准），所以触屏一律用大格子。
// （用户已确认；最初按「触屏且短边 < 600」切，iPad 留在 PC 版，test_frontend 查出 iPad 上按钮 11–29 px 后改。）
// 设置改了或窗口尺寸变了（转屏、分屏）就地切换，物品和选择不受影响。
import {settings} from './settings.js';
import {createPCRaidLayout} from './pcRaidLayout.js';
import {createMobileRaidLayout} from './mobileRaidLayout.js';

export function raidLayoutMode(){
  if(settings.bagLayout===1)return 'pc';
  if(settings.bagLayout===2)return 'mobile';
  const touch=matchMedia('(pointer:coarse)').matches||(navigator.maxTouchPoints>0&&!matchMedia('(hover:hover)').matches);
  return touch?'mobile':'pc';
}
// 设置「背包界面大小」80–140%，两种布局都读它
export const uiScale=()=>Math.max(.8,Math.min(1.4,(settings.uiSize||100)/100));
export function createRaidLayout(opts){
  opts={...opts,ui:uiScale};
  let mode=raidLayoutMode(),layout=make(),closed=false;
  function make(){opts.shell.dataset.raidLayout=mode;return mode==='mobile'?createMobileRaidLayout(opts):createPCRaidLayout(opts);}
  function check(){
    if(closed)return;const next=raidLayoutMode();if(next===mode)return layout.fit();   // 同一套布局：按新窗口 / 新的界面大小重排
    layout.close();mode=next;layout=make();opts.redraw();
  }
  window.addEventListener('resize',check);
  return {get mode(){return mode;},fit:()=>layout.fit(),draw:part=>layout.draw(part),menu:()=>layout.menu(),stats:()=>layout.stats?.(),get scale(){return layout.scale;},
    close(){closed=true;window.removeEventListener('resize',check);layout.close();delete opts.shell.dataset.raidLayout;}};
}
