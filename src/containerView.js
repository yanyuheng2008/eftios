// 库存、战局和战利品共用。面板只记住物品实例，每次重绘都重新定位所属格，避免操作旧引用。
import { ITEMS } from './items.js';
import { containerGrid, walkGrid, unsearched } from './inventory.js';
import { emptyInto } from './stash.js';
import { el, toast } from './ui.js';

function action(id,label,run) {
  const b=el('button'); b.type='button'; b.dataset.cmd=id; b.textContent=label; b.onclick=run;
  return b;
}
const short=it=>ITEMS[it.id].short || ITEMS[it.id].name;

export function createContainerView({pane,content,shell,loadout,other,stash,corpse,redraw,clear,refresh,sort}) {
  const bar=el('div','kit-bar box-bar'), route=el('div','box-route');
  pane.pane.prepend(bar,route);
  let current=null, source=null, previous=null;
  function locate(it) {
    for (const row of loadout.walk()) if (row.item===it) {
      return row.slot ? null : {...row,external:false,origin:'随身'};
    }
    const roots=stash ? [other,other.table] : corpse ? corpse.grids() : other ? [other] : [];
    for (const root of roots) for (const row of walkGrid(root)) {
      if (row.item===it) return {...row,external:true,origin:root.name};
    }
    return null;
  }
  function show(item) {
    if (current===item) return;
    clear(); current=item; redraw();
  }
  const parent=()=>{
    const it=source?.path.at(-1);
    return it && !Object.values(loadout.slots).includes(it) ? it : null;
  };
  function back() { show(parent()); }
  // drawBox(格子)：没搜完的包由 kit.js 连同搜索条和「尚未搜索」遮罩一起画
  function render(drawBox) {
    source=current && locate(current);
    if (!source) current=null;
    shell.classList.toggle('using-box',!!current);
    pane.body.replaceChildren();
    if (!current) {previous=null;pane.pane.remove();return;}
    if (!pane.pane.isConnected) content.prepend(pane.pane);
    const grid=containerGrid(current), d=ITEMS[current.id];
    const heading=el('div','stash-label'), name=el('strong'), size=el('small');
    name.textContent=d.short || d.name; name.title=d.name;
    size.textContent=unsearched(grid)?grid.capacity+' 格 · 没搜完':grid.used+'/'+grid.capacity+' 格'+(grid.sealed?' · 已锁定':'');
    heading.append(name,size);
    const up=action('box-up','‹',back);up.setAttribute('aria-label','上层容器');
    const close=action('close-box','×',()=>show(null)); close.setAttribute('aria-label','关闭容器');
    const tidy=action('sort-box','整理',()=>sort([grid]));
    const empty=action('empty-box','全取出',()=>{
      if (!emptyInto(grid,source.grid)) return toast('上层容器不兼容或空间不足，已保留原位');
      refresh();
    });
    tidy.disabled=empty.disabled=!!grid.sealed || unsearched(grid) || !grid.items.length;
    bar.replaceChildren(heading,tidy,empty,close);
    const crumbs=[source.origin,...source.path.map(short),short(current)];
    const trail=el('span');trail.textContent=crumbs.join('  /  ');trail.title=trail.textContent;
    up.textContent='';route.replaceChildren(...(parent()?[up]:[]),trail);
    pane.body.append(drawBox(grid));
    if (previous!==current) pane.body.scrollTop=0;
    previous=current;
  }
  function fit(phone) {
    if (!current) return;
    const g=current.contents, width=pane.body.clientWidth-12;
    const cell=Math.max(1,Math.min(Math.floor(width/g.w),phone?50:74));
    pane.pane.style.setProperty('--cell',cell+'px');
    route.lastChild.scrollLeft=route.lastChild.scrollWidth;
  }
  return {
    render,show,fit,
    get item(){return current;}, get grid(){return current?.contents;},
    get parent(){return source?.grid;}, get external(){return !!source?.external;},
    reset(){current=null;source=null;},
    key(ev){if (!current || ev.code!=='Escape') return false; back();return true;}
  };
}
