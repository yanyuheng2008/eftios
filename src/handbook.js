// Read-only catalog. Detail windows receive a preview, never an owned item.
import {ITEMS} from './items.js';
import {CATEGORIES, categoryOf} from './traderCategories.js';
import {openItemInfo, closeItemInfo} from './itemInfo.js';
import {el} from './ui.js';

export function openHandbook(picture, onClose) {
  const page = el('section'), header = el('header'), list = el('div','hb-list');
  page.id = 'handbook';
  page.setAttribute('aria-label','物品手册');
  const style = el('style');
  style.textContent = `
    #handbook {position:fixed;inset:0;z-index:39;background:linear-gradient(125deg,#202521,#101312 60%);color:#e8e3d6;display:flex;flex-direction:column;gap:12px;padding:max(10px,env(safe-area-inset-top)) max(14px,env(safe-area-inset-right)) max(10px,env(safe-area-inset-bottom)) max(14px,env(safe-area-inset-left))}
    #handbook header {display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    #handbook strong {color:#d7c29a;font-size:20px}
    #handbook :is(button,input,select) {appearance:auto;min-height:38px;padding:5px 10px;font:inherit;font-size:16px;color:inherit;background:#191c1a;border:1px solid #605e51;border-radius:0}
    #handbook input {min-width:96px;flex:1;user-select:text;-webkit-user-select:text}
    #handbook button {cursor:pointer}
    #handbook button:hover,#handbook button:focus-visible {background:#514a37;border-color:#bda477}
    #handbook .hb-list {overflow:auto;touch-action:pan-y;overscroll-behavior:contain;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(236px,100%),1fr));align-content:start;gap:6px}
    #handbook .hb-list button {display:flex;text-align:left;gap:10px;align-items:center;overflow-wrap:anywhere;min-height:60px;font-size:15px;touch-action:pan-y}
    #handbook .kit-pic {position:relative;inset:auto;flex:0 0 60px;height:44px}
    #handbook small {color:#c0b28f;display:block}
    #handbook .hb-list .hb-more {grid-column:1/-1;justify-content:center;min-height:42px}
  `;
  const title=el('strong'), search=el('input'), category=el('select'), back=el('button');
  title.textContent='手册'; back.textContent='返回';
  search.type='search'; search.placeholder='搜索物品名称或简称'; search.setAttribute('aria-label',search.placeholder);
  category.setAttribute('aria-label','物品分类');
  const names=new Map(CATEGORIES.map(([key,label])=>[key,label]));
  const rows=Object.entries(ITEMS).filter(([,d])=>d.name).map(([id,d])=>{
    const group=categoryOf(d);
    return {id,d,group:names.has(group)?group:'other',text:[d.name,d.short,id].join(' ').toLowerCase()};
  });
  names.set('other','其他');
  category.add(new Option('全部分类',''));
  for(const [key,label] of names) if(rows.some(r=>r.group===key)) category.add(new Option(label,key));
  function render() {
    const query=search.value.trim().toLowerCase();
    const hits=rows.filter(r=>(!category.value||category.value===r.group)&&r.text.includes(query));
    list.replaceChildren(); list.scrollTop=0;
    if(!hits.length) { list.textContent='没有找到匹配的物品'; return; }
    let pos=0;
    const more=el('button','hb-more');
    function append() {
      more.remove();
      for(const {id,d,group} of hits.slice(pos,pos+48)){
        const button=el('button'), label=el('span'), kind=el('small');
        kind.textContent=names.get(group); label.append(kind,d.name);
        button.append(picture(d),label);
        button.onclick=()=>openItemInfo({id,count:1},{picture});
        list.append(button);
      }
      pos+=48;
      if(pos<hits.length){more.textContent='显示更多（'+pos+' / '+hits.length+'）';list.append(more);}
    }
    more.onclick=append;
    append();
  }
  function close() {
    removeEventListener('keydown',key,true);
    closeItemInfo(); page.remove(); onClose();
  }
  function key(e) {
    if(e.key!=='Escape'||e.repeat)return;
    e.preventDefault(); e.stopImmediatePropagation(); close();
  }
  search.oninput=category.onchange=render;
  back.onclick=close;
  header.append(title,category,search,back);
  page.append(style,header,list); document.body.append(page);
  addEventListener('keydown',key,true);
  render();
}
