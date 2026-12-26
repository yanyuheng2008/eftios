// 离线 SimpleStashPanel 的移动端视图。分类/货币/工具的顺序由场景绑定生成。
import { ITEMS } from './items.js';
import { canDiscard } from './inventory.js';
import { el, fmt, toast } from './ui.js';
import { STASH_CONTROLS, STASH_FILTERS, SEARCH_SWITCHES } from './stashBindings.js';
import { salePrice, stashQuery } from './stash.js';

const glyphs = {
  Pin:'M8 3h8m-7 0v6l-4 5h14l-4-5V3M12 14v7',
  Lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  PriorityButton:'M3 6h18v14H3zM6 3h12M8 13h8m-3-3 3 3-3 3',
  SortButton:'M3 5h10M3 10h7M3 15h4M17 4v15m-4-4 4 4 4-4',
};
function glyph(name) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path'); path.setAttribute('d',glyphs[name]);
  svg.append(path); return svg;
}
function control(cmd,label,onclick) {
  const b=el('button'); b.type='button'; b.dataset.cmd=cmd; b.textContent=label;
  b.onclick=onclick; return b;
}
const pressed=(button,on)=>button.setAttribute('aria-pressed',String(on));
const rows=g=>g.used+'/'+g.capacity;

export function createStashView({stash,remote,bar,tablePane,shell,filters,buttons,loadout,bins,picture,select,clear,redraw,refresh,sort,sell,packs,confirm=async()=>true}) {
  const table=stash.table;
  let open=!!table.items.length, priority=true, mode='', active='all', cursor=0, results=[];
  let listing=false, page=0;
  const perPage=8;
  const resultPane=el('div','result-pane'), list=el('div','kit-scroll result-list'), pages=el('div','result-pages');
  resultPane.hidden=true; resultPane.append(list,pages);
  const viewButton=control('result-view','列表',()=>{
    clear(); listing=!listing; page=Math.floor(cursor/perPage); drawResults(); input.blur();
  });
  const body=el('div','stash-body'), rail=el('div','stash-rail');
  const categories=el('div','kit-filters'), tools=el('div','stash-tools');
  categories.setAttribute('role','group'); categories.setAttribute('aria-label','仓库分类');
  const kinds=STASH_FILTERS.map(id=>filters.find(f=>f[0]===id));
  const controls=new Map();
  const label=el('div','stash-label'), title=el('strong'), used=el('small');
  const search=control('stash-search','搜索',openSearch), toggle=control('toggle-table','整理台',()=>toggleTable(!open));
  const heading=el('div','stash-heading'), find=el('div','stash-find');
  const input=el('input'), next=control('next-result','',()=>jump(1));
  const prev=control('prev-result','‹',()=>jump(-1));prev.setAttribute('aria-label','上一个匹配物品');
  next.setAttribute('aria-label','下一个匹配物品');
  input.type='search'; input.placeholder='名称 / 口径'; input.maxLength=80; input.autocomplete='off';
  input.setAttribute('aria-label','搜索仓库'); input.setAttribute('enterkeyhint','search');
  input.oninput=()=>{clear();paint(true);};
  input.onkeydown=ev=>{if (ev.key==='Enter' && !ev.isComposing) {ev.preventDefault();jump(1);}};
  label.append(title,used); heading.append(label,search,toggle);
  find.append(input,prev,next,viewButton,control('close-search','取消',closeSearch)); find.hidden=true;
  bar.append(heading,find);
  const scopes=el('div','stash-scopes');scopes.hidden=true;bar.after(scopes);
  const options={equipment:false,stash:true,inside:true,locked:true,components:false,raid:false};
  const switches={
    EquipmentSearchToggle:['equipment','随身','在装备和随身物品中查找'],
    ContainerSearchToggle:['stash','仓库','在仓库中查找'],
    SearchContainersToggle:['inside','包内','查找各层容器内的物品'],
    SearchLockedToggle:['locked','含锁定','包含锁定的物品'],
    SearchComponentsToggle:['components','配件','匹配武器的装配部件'],
    FindSpawnedInSessionToggle:['raid','战利品','仅战局中找到的物品']
  };
  const searchingGear=()=>!find.hidden && options.equipment;
  const tableVisible=()=>open && !searchingGear();   // 和打开的箱子各是各的窗口，可以同时开
  for (const name of SEARCH_SWITCHES) {
    const [k,label,hint]=switches[name];
    const b=control('query-'+k,label,()=>{
      clear();
      if (k==='equipment' || k==='stash') {
        options.equipment=k==='equipment';options.stash=!options.equipment;active='all';
        bins.reset();redraw();
      } else options[k]=!options[k];
      paint(true);
    });
    b.dataset.scope=k;b.setAttribute('aria-label',hint);b.title=hint;scopes.append(b);
  }
  const tableBar=el('div','kit-bar table-bar'); tablePane.pane.prepend(tableBar);
  for (const [id,name] of kinds) {
    const b=control('filter','',()=>{clear();active=active===id?'all':id;paint(true);});
    const icon=el('i'), hint=id==='foundinraid'?'战局中找到':name;
    b.dataset.filter=id; b.setAttribute('aria-label',hint); b.title=hint;
    icon.style.backgroundImage='url("./assets/frontend/eft/search/'+(id==='keys'?id:'icon_itemtype_'+id)+'.png")';
    b.append(icon); categories.append(b);
  }
  const config={
    PriorityButton:['stash-priority','仓库优先',()=>{
      if (searchingGear()) closeSearch();
      priority=!priority;
      if (!open) toggleTable(true);
      paint();toast('随身物品快速转移至'+(priority?'仓库':'整理台'));
    }],
    Pin:['pin-mode','固定',()=>setMode('pin')],
    Lock:['lock-mode','锁定',()=>setMode('lock')],
    SortButton:['sort-stash','整理',sort]
  };
  for (const name of STASH_CONTROLS) {
    const [cmd,hint,action]=config[name], b=control(cmd,'',action);
    b.title=hint; b.setAttribute('aria-label',hint); b.append(glyph(name));
    tools.append(b);   // 离线端 BottomLeftPanel 的顺序: 优先 / 固定 / 锁定 / 整理
    controls.set(name,b);
  }
  rail.append(categories,tools); body.append(rail,remote.body,resultPane); remote.pane.append(body);

  function setMode(value) {
    clear(); mode=mode===value?'':value;
    if (mode && !find.hidden) closeSearch();
    paint();
    if (mode) toast(mode==='pin'?'点物品固定或取消固定，整理时不移位':'点物品锁定或解锁，锁定后不能移动、使用或出售');
  }
  function openSearch() {
    clear();mode='';heading.hidden=true;find.hidden=false;scopes.hidden=false;
    const notice=document.getElementById('toast');if(notice) notice.style.display='none';
    paint(true);input.focus({preventScroll:true});
  }
  function closeSearch() {
    input.blur();input.value=''; listing=false; find.hidden=true;heading.hidden=false;scopes.hidden=true;
    options.equipment=false;options.stash=true;clear();redraw();
  }
  function jump(step,choose=false) {
    if (!results.length) return;
    if (step) clear();
    cursor=(cursor+step+results.length)%results.length;
    const hit=results[cursor];
    listing=false;drawResults();
    // 已穿戴的第一层本来就在中栏。更深的命中打开直接父容器，而不是一个复制品。
    const parent=hit.path.at(-1);
    const box=parent && !Object.values(loadout.slots).includes(parent) ? parent : null;
    if (box || hit.root===table || searchingGear()) bins.show(box);
    const node=buttons.get(hit.item); if (!node) return;
    if (searchingGear() && shell.classList.contains('narrow')) shell.classList.toggle('show-gear',!!node.closest('[data-pane=gear]'));
    shell.querySelectorAll('.query-hit').forEach(n=>n.classList.remove('query-hit'));
    if (!find.hidden) node.classList.add('query-hit');
    node.scrollIntoView({block:'nearest',inline:'nearest'});
    next.textContent=(cursor+1)+'/'+results.length+' ›';
    if (choose) {input.blur();select(hit);}
  }
  function drawResults() {
    const visible=listing && !find.hidden;
    resultPane.hidden=!visible;remote.body.hidden=visible;
    viewButton.textContent=visible?'格子':'列表';pressed(viewButton,visible);
    if (!visible) return;
    const count=Math.max(1,Math.ceil(results.length/perPage));
    page=Math.min(page,count-1);
    list.replaceChildren(); list.scrollTop=0;
    const start=page*perPage;
    for (const [n,row] of results.slice(start,start+perPage).entries()) {
      const {item,root,path,entry,grid,locked}=row, d=ITEMS[item.id];
      const b=control('reveal-result','',()=>{cursor=start+n;jump(0,true);});
      b.dataset.result=item.id;
      const icon=el('span','result-pic'), label=el('span','result-copy'), name=el('strong'), trail=el('small'), tail=el('b');
      icon.append(picture(d,false,row.item));name.textContent=d.name;
      const origin=root?.name || (!path.length && grid ? grid.name : '随身');
      const coords=entry?' · '+(entry.y+1)+'行 '+(entry.x+1)+'列':'';
      trail.textContent=[origin,...path.map(it=>ITEMS[it.id].short || ITEMS[it.id].name)].join(' › ')+coords;
      label.append(name,trail);
      tail.textContent=(locked?'锁定 ':item.count>1?'×'+fmt(item.count)+' ':'')+'›';
      b.append(icon,label,tail); list.append(b);
    }
    if (!results.length) {const empty=el('p','result-none');empty.textContent='没有匹配物品'; list.append(empty);}
    const flip=step=>{page+=step;drawResults();};
    const back=control('page-prev','上一页',()=>flip(-1)), more=control('page-next','下一页',()=>flip(1));
    back.disabled=!page;more.disabled=page>=count-1;
    const label=el('span');label.setAttribute('role','status');
    label.textContent=(page+1)+' / '+count+' · '+results.length+' 件';pages.replaceChildren(back,label,more);
  }
  function category([id,,...cats],item) {
    const d=ITEMS[item.id];
    if (id==='all') return true;
    if (id==='foundinraid') return !!item.foundInRaid;
    if (id==='info') return d.sub==='Info items';
    return cats.includes(d.cat);
  }
  function paint(reveal=false) {
    const gear=searchingGear(), searching=!find.hidden;
    scopes.childNodes.forEach(b=>{
      const k=b.dataset.scope;
      b.hidden=k==='locked' && gear;
      pressed(b,options[k]);
    });
    const items=gear ? [...loadout.walk(options.inside)] : [...stash.walk(!searching || options.inside)]
      .filter(e=>e.root!==table || (searching && open));
    const available=kinds.map(f=>f[0]==='all' || items.some(e=>category(f,e.item)));
    if (!available[kinds.findIndex(f=>f[0]===active)]) active='all';
    const k=kinds.find(f=>f[0]===active), test=stashQuery(input.value,searching && options.components?packs:null);
    categories.childNodes.forEach((b,i)=>{b.disabled=!available[i];pressed(b,b.dataset.filter===active);});
    results=items.filter(e=>category(k,e.item) && test(e.item) && (!searching ||
      ((options.locked || !e.locked) && (!options.raid || e.item.foundInRaid))));
    const matches=new Set(results.map(e=>e.item));
    const parents=new Set(results.flatMap(e=>e.path));
    for (const [item,b] of buttons) {
      const g=b.src.grid, outside=g===stash || g===table || (g===bins.grid && bins.external);
      const scoped=gear?!outside:outside && (g!==table || searching);
      b.classList.toggle('dimmed',scoped && !matches.has(item) && !parents.has(item));
      b.classList.toggle('contains-match',scoped && !matches.has(item) && parents.has(item));
      if (!searching || !matches.has(item)) b.classList.remove('query-hit');
    }
    if (reveal) {cursor=0;page=0;}
    cursor=Math.max(0,Math.min(cursor,results.length-1));
    prev.disabled=results.length<2;next.disabled=!results.length;
    next.textContent=results.length?(cursor+1)+'/'+results.length+' ›':'无结果';
    drawResults();
    if (reveal && !listing && (searching || active!=='all')) jump(0);
    const current=active==='all'?'仓库':active==='foundinraid'?'战局中找到':k[1];
    title.textContent=mode==='pin'?'固定模式':mode==='lock'?'锁定模式':current;
    used.textContent=active==='all'?rows(stash):results.length+' 件';
    toggle.textContent='整理台'+(table.items.length?' '+table.items.length:'');
    pressed(toggle,open);pressed(controls.get('Pin'),mode==='pin');pressed(controls.get('Lock'),mode==='lock');
    pressed(controls.get('PriorityButton'),priority && open);
    controls.get('PriorityButton').title=open ? (priority?'随身物品优先入库':'随身物品优先暂存') : '启用整理台优先';
    remote.pane.dataset.mark=mode;
  }
  function toggleTable(value) {
    if (!value && table.items.length && !stash.returnTable()) {
      toast('转移物品时出错。请手动转移这些物品。');return false;
    }
    mode='';open=value;refresh();return true;
  }
  // 整理台是单独的小窗 (离线端 SortingTableWindow, 位置和拖动在 pcStashLayout.js)。关窗 = 里面的东西全部回仓库；
  // 放不下就关不掉，一件都不动，提示用官方那句，自己腾地方或拖出来
  function tableHeader() {
    const use=el('div','stash-label'), txt=el('strong'), size=el('small');
    txt.textContent='整理台';size.textContent=rows(table);use.append(txt,size);
    const eligible=table.items.filter(e=>canDiscard(e.item) && table.canMove(e.item) && salePrice(e.item,true)>0);
    const offer=control('sell-table',eligible.length===table.items.length?'全部出售':'出售 '+eligible.length+' 件',async()=>{
      const value=eligible.reduce((n,e)=>n+salePrice(e.item,true),0);
      if (await confirm('你真的想将物品出售给 Fence 吗？你将会得到 '+fmt(value)+' 卢布')) {sell();refresh();}
    });
    offer.disabled=!eligible.length;offer.title='禁收、锁定和装着东西的物品会保留';
    const close=control('close-table','×',()=>toggleTable(false));close.setAttribute('aria-label','关闭整理台，里面的东西回仓库');
    tableBar.replaceChildren(use,...(sell?[offer]:[]),close);
  }
  function render(drawGrid) {
    shell.classList.toggle('using-table',tableVisible()); tablePane.pane.hidden=!tableVisible();
    tablePane.body.replaceChildren();
    if (tableVisible()) {tableHeader(); tablePane.body.append(drawGrid(table,'table'));}
    paint();
  }
  return {
    get open(){return tableVisible();}, get marking(){return !!mode;},
    render,
    dest(grid,loadout) {
      if (grid===table) return stash;
      if (grid===stash) return tableVisible()?table:loadout;
      return tableVisible() && !priority?table:stash;
    },
    applyMark(item) {
      if (!stash.setPinLock(item,mode)) return toast('请先解锁');
      refresh();
    },
    showTable(){if (!find.hidden) closeSearch();toggleTable(true);},
    close() {
      if (!table.items.length) return true;
      if (!stash.returnTable()) {this.showTable();toast('转移物品时出错。请手动转移这些物品。');return false;}
      refresh();return true;
    },
    key(ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.code==='KeyF') {openSearch();return true;}
      if (ev.code!=='Escape') return false;
      if (listing) {listing=false;drawResults();return true;}
      if (!find.hidden) {closeSearch();return true;}
      if (mode) {setMode('');return true;}
      return false;
    }
  };
}
