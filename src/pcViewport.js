import { settings } from './settings.js';
// Expand the source canvas along the available aspect ratio; never stretch sprites.
export function createPCViewport(outer,stage,onLayout=()=>{}){
 let width=1920,height=1080,zoom=1,panX=0,panY=0,gesture=null,closed=false;
 const api={get width(){return width;},get height(){return height;},update:()=>update(false),close};
 function update(notify){
  if(closed)return;const css=getComputedStyle(outer),left=parseFloat(css.paddingLeft)||0,top=parseFloat(css.paddingTop)||0,right=parseFloat(css.paddingRight)||0,bottom=parseFloat(css.paddingBottom)||0;
  const w=Math.max(1,outer.clientWidth-left-right),h=Math.max(1,outer.clientHeight-top-bottom);
  // A screen may use a smaller logical canvas on touch phones. Keep pinch zoom independent.
  const base=Math.min(w/1920,h/1080)*(parseFloat(css.getPropertyValue('--pc-canvas-scale'))||1);
  const nw=w/base,nh=h/base,changed=Math.abs(nw-width)>.01||Math.abs(nh-height)>.01;width=nw;height=nh;
  stage.style.width=width+'px';stage.style.height=height+'px';const scale=base*zoom;
  // 折叠屏控件用安全区实际像素排版。仅抵消画布基础缩放，仍可随玩家捏合放大。
  if(stage.classList?.contains('ln-stage'))stage.style.setProperty('--ln-inverse',1/base);
  const maxX=w*(zoom-1)/2,maxY=h*(zoom-1)/2;panX=Math.max(-maxX,Math.min(maxX,panX));panY=Math.max(-maxY,Math.min(maxY,panY));
  stage.style.transform='translate('+(left+w*(1-zoom)/2+panX)+'px,'+(top+h*(1-zoom)/2+panY)+'px) scale('+scale+')';stage.dataset.scale=scale;stage.dataset.canvasWidth=width;stage.dataset.canvasHeight=height;
  if(notify&&changed)onLayout();
 }
 function start(e){if(!settings.uiPinch||e.touches.length!==2)return;const [a,b]=e.touches,d=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);if(d<1)return;gesture={d,z:zoom,x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2,px:panX,py:panY};outer.addEventListener('touchmove',move,{passive:false});}
 function move(e){if(!gesture||e.touches.length!==2)return;e.preventDefault();const [a,b]=e.touches;zoom=Math.max(1,Math.min(3,gesture.z*Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)/gesture.d));panX=gesture.px+(a.clientX+b.clientX)/2-gesture.x;panY=gesture.py+(a.clientY+b.clientY)/2-gesture.y;update(false);}
 function end(){gesture=null;outer.removeEventListener('touchmove',move);}   // 双指时才挂, 单指滚动不用等脚本
 const observer=new ResizeObserver(()=>update(true));observer.observe(outer);outer.addEventListener('touchstart',start,{passive:true});outer.addEventListener('touchend',end);outer.addEventListener('touchcancel',end);
 function close(){if(closed)return;closed=true;observer.disconnect();outer.removeEventListener('touchstart',start);outer.removeEventListener('touchmove',move);outer.removeEventListener('touchend',end);outer.removeEventListener('touchcancel',end);}
 update(false);return api;
}
