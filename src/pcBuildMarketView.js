// The preset buyer shares the market's real OfferViewList and RagfairOffer
// renderer. Mount the serialized controls omitted in ordinary single-buy mode.
import {createFlea} from './pcFleaView.js';
import {sameBuildOffer} from './buildMarket.js';
import {createPCViewport} from './pcViewport.js';
import {loadPCTraderUI,mountPCUI,bindPCButton} from './pcSourceUI.js';
import {sourceDefaults,sourceText} from './pcCharacterUI.js';
import {buildUI as data} from './pcBuildMarketData.js';
import {openItemInfo,closeItemInfo} from './itemInfo.js';
import {restockText} from './traderStock.js';
import {ITEMS} from './items.js';
import {el,fmt,toast} from './ui.js';

function mount(name,host,box,configure) {
  const prefix=data.paths[name].split('/').slice(0,-1).join('/');
  return mountPCUI(data,data.roots[name],host,{box,prefix,configure(n,path){
    if (path===data.paths[name]) n.active=true;
    configure?.(n,path);
  }});
}
function identify(el,name) {
  const ref=data.refs[name];
  Object.assign(el.dataset,{pcNode:name,sourceFile:ref.file,sourceId:ref.pathId});
}
function text(tag,cls,value) {
  const e=el(tag,cls); e.textContent=value; return e;
}
function button(cls,value,action) {
  const b=text('button',cls,value); b.type='button'; b.onclick=action; return b;
}

export function openBuildMarket({host,rows,note,draft,money,picture,previous,refresh,submit,onClose}) {
  const life=new AbortController(), {signal}=life;
  const outer=el('div'), stage=el('div','pc-stage'), bar=el('div');
  outer.dataset.wb='build-market';
  Object.assign(outer.style,{position:'absolute',inset:'0',zIndex:'30',overflow:'hidden',background:'#080a09',
    padding:'var(--safe-t,0px) var(--safe-r,0px) var(--safe-b,0px) var(--safe-l,0px)'});
  outer.append(stage); host.append(outer);
  stage.dataset.pcScreen='flea';
  const selected=new Map(), visible=new Map(), wanted=rows.filter(r=>r.n>0);
  let mode=previous?.mode||'all',key=previous?.key||'',allButton,sort={by:'price',dir:1},header,infoLayer,oldZ;
  const market={now:()=>Date.now()};
  const ui=createFlea({signal,market,buildQuote:s=>{sort=s;draw();},openInfo(item){
    openItemInfo(item,{picture});
    if (!infoLayer) {
      infoLayer=document.getElementById('item-info');
      oldZ=infoLayer.style.zIndex;
      infoLayer.style.zIndex=String(Math.max(45,(parseInt(getComputedStyle(host).zIndex)||0)+1));
    }
  }});
  const {root,body,tabs,opts,top,tree,box,head,list,offers}=ui;
  identify(root,'Ragfair Screen'); identify(body,'OfferViewList');
  stage.append(root,bar);
  const viewport=createPCViewport(outer,stage,()=>{drawHeader();draw();});
  const pass=o=>mode==='all'||(mode==='trader')===(o.kind==='trader');
  function choose(row,first) {
    for (const offer of row.offers) selected.delete(offer);
    let rest=row.n;
    for (const offer of first?[first,...row.offers.filter(o=>o!==first)]:row.offers) {
      if (!pass(offer)) continue;
      const n=Math.min(offer.left,rest);
      if (n) selected.set(offer,n);
      rest-=n;
      if (!rest) break;
    }
  }
  async function commit(lines) {
    if (signal.aborted || outer.inert || !lines.length) return;
    if (lines.reduce((v,l)=>v+l.n*l.offer.price,0)>money) return toast('余额不足');
    outer.inert=true;
    try { await submit(lines); }
    finally { if (!signal.aborted) outer.inert=false; }
  }
  // Header uses precisely the trader screen's two serialized tab spawners
  // and back button. The current preset is the market's active item filter.
  function drawHeader() {
    bar.replaceChildren();
    if (!header) return;
    const topBar=mountPCUI(header,header.roots['Trading Screen'],bar,{
      width:viewport.width,height:viewport.height,configure(n,p){
        sourceDefaults(n,header);
        if (p==='Trading Screen') {n.active=true;n.rect.size[0]=Math.min(n.rect.size[0],viewport.width);}
        if (n.name==='LockedIcon') n.active=false;
        if (p.includes('/Back Button /SizeLabel')) sourceText(n,'返回');
      }});
    const back=topBar.get('Back Button ');
    back.el.dataset.wb='sheet-close';
    bindPCButton(back,onClose,'返回');
    for (const [path,name,only] of [['Merchants Button Panel/Merchants Toggle Spawner','商人',true],
      ['Rag Fair Button Panel/Rag Fair Toggle Spawner','跳蚤市场',false]]) {
      const h=topBar.get('Toggles/'+path), active=only===(mode==='trader');
      h.el.replaceChildren();
      const v=mountPCUI(header,header.roots.AnimatedToggle,h.el,{box:{x:0,y:0,w:h.box.w,h:h.box.h},
        animationState:active?'Pressed':'Normal',configure(n){
          sourceDefaults(n,header); if (n.name==='SizeLabel'||n.name==='Label') sourceText(n,name);
        }});
      bindPCButton(v.get(''),()=>{if (!active) setMode(only?'trader':'all');},name);
      v.root.setAttribute('aria-pressed',String(active));
    }
  }
  loadPCTraderUI().then(d=>{if (!signal.aborted){header=d;drawHeader();}}).catch(()=>{
    if (!signal.aborted) top.append(button('fl-btn','返回',onClose));
  });
  function setMode(next) {
    mode=next;
    drawHeader(); draw();
  }
  const footer=el('div');
  Object.assign(footer.style,{position:'relative',flex:'none',height:data.roots.MassPurchasePanel.rect.size[1]+'px'});
  offers.append(footer);
  function update() {
    const lines=Array.from(selected,([offer,n])=>({offer,n})).filter(l=>visible.has(l.offer));
    const total=lines.reduce((sum,{offer,n})=>sum+offer.price*n,0);
    for (const [o,{mark,shade,check,amount,stock}] of visible) {
      const n=selected.get(o)||0;
      mark.hidden=shade.hidden=!n;
      check.setAttribute('aria-checked',String(n>0));
      amount.textContent=stock+(n?'　×'+n:'');
    }
    const required=new Set([...visible.values()].map(v=>v.row).filter(row=>!row.owned));
    const all=required.size>0 && [...required].every(row=>{
      const pool=row.offers.filter(pass);
      return pool.reduce((n,o)=>n+(selected.get(o)||0),0)>=Math.min(row.n,pool.reduce((n,o)=>n+o.left,0));
    });
    allButton.root.setAttribute('aria-checked',all?'true':lines.length?'mixed':'false');
    allButton.get('CheckboxImage/Mark').el.hidden=!all;
    footer.replaceChildren();
    const panel=mount('MassPurchasePanel',footer,{x:0,y:0,w:offers.clientWidth,h:footer.clientHeight},n=>{
      if (n.name==='Price') sourceText(n,fmt(total));
      if (n.name==='Description') sourceText(n,data.locale[lines.length?'Total (or estimated) price:':'UI/FleaMarket/no_selected_offers']);
      if (n.name==='SizeLabel'||n.name==='Label') sourceText(n,data.locale['purchase all']);
    });
    const buy=panel.get('PurchaseButton');
    buy.el.dataset.wb='buy-missing';
    buy.el.dataset.total=String(total);
    buy.el.dataset.quantity=String(lines.reduce((n,l)=>n+l.n,0));
    buy.el.setAttribute('aria-disabled',String(!lines.length || total>money));
    bindPCButton(buy,()=>commit(lines),data.locale['purchase all']);
  }
  function draw() {
    const query=box.value.trim().toLowerCase(), matches=wanted.filter(r=>{
      const d=ITEMS[r.key];return !query||[d.name,d.short].join(' ').toLowerCase().includes(query);
    });
    const def=ITEMS[draft?.id];
    const tab=button('fl-tab',def?.short||def?.name||'预设',()=>{key='';box.value='';draw();});
    tab.setAttribute('aria-pressed','true'); tabs.replaceChildren(tab);
    const filter=button('fl-check','去除商人报价单',()=>setMode(mode==='market'?'all':'market'));
    filter.setAttribute('role','checkbox');filter.setAttribute('aria-checked',String(mode==='market'));
    opts.replaceChildren(filter);
    const category=(id,label,n)=>{
      const b=button('fl-cat','',()=>{key=id;draw();});
      b.dataset.item=id;
      b.setAttribute('aria-pressed',String(id===key));
      b.append(el('u'),el('b'),text('span','',label),text('em','','('+n+')'));
      return b;
    };
    tree.replaceChildren(category('',data.locale['All offers'],matches.reduce((s,r)=>s+r.offers.filter(pass).length,0)));
    for (const r of matches) tree.append(category(r.key,(r.owned?'已持有 · ':'')+ITEMS[r.key].name+(r.owned?'':' ×'+r.n),r.offers.filter(pass).length));
    const subset=matches.filter(r=>!key||r.key===key);
    ui.drawHead();
    const headLeft=head.firstElementChild, headRight=head.lastElementChild;
    headLeft.style.position=headRight.style.position='relative';
    allButton=mount('Selected',headLeft,{x:0,y:0,w:45,h:head.clientHeight});
    bindPCButton(allButton.get(''),()=>{
      const clear=allButton.root.getAttribute('aria-checked')==='true';
      for (const r of subset) {
        if (clear) r.offers.filter(pass).forEach(o=>selected.delete(o));
        else if (!r.owned && r.offers.some(pass)) choose(r);
      }
      update();
    },'全选缺件报价');
    allButton.root.dataset.wb='select-missing';
    allButton.root.setAttribute('role','checkbox');
    const refreshButton=mount('RefreshButton',headRight,{x:headRight.clientWidth-30,y:(head.clientHeight-22)/2,w:20,h:22});
    bindPCButton(refreshButton.get(''),async()=>{
      if (signal.aborted || outer.inert) return;
      outer.inert=true;
      try { await refresh({mode,key,query:box.value,lines:[...selected]}); }
      finally { if (!signal.aborted) outer.inert=false; }
    },'刷新报价');
    refreshButton.root.dataset.wb='refresh-parts';
    list.replaceChildren(); visible.clear();
    const feed=[];
    for (const row of subset) {
      const pool=row.offers.filter(pass);
      const available=pool.reduce((n,o)=>n+o.left,0);
      if (!pool.length) list.append(text('p','fl-note',(row.owned?'已持有 · ':'')+ITEMS[row.key].name+' · '+(row.why||'找不到匹配请求')));
      else if (available<row.n) list.append(text('p','fl-note',ITEMS[row.key].name+' · 需要 '+row.n+' 件，当前报价仅有 '+available+' 件'));
      for (const o of pool) feed.push({row,o});
    }
    if (!subset.length) list.append(text('p','fl-empty','找不到匹配请求'));
    const score=o=>sort.by==='price'?o.price:o.kind==='trader'?1e6:o.rating;
    feed.sort(({o:a},{o:b})=>sort.dir*(sort.by==='name'?ITEMS[a.key].name.localeCompare(ITEMS[b.key].name,'zh-CN'):score(a)-score(b))||a.price-b.price);
    for (const {row,o} of feed) {
      const node=ui.row(o); identify(node,'RagfairOffer'); list.append(node);
      node.dataset.owned=String(!!row.owned);
      const cell=node.querySelector('.fl-kind'), go=node.querySelector('.fl-go');
      cell.style.position=go.style.position='relative';
      const check=mount('Checkbox',cell,{x:0,y:0,w:cell.clientWidth,h:cell.clientHeight});
      bindPCButton(check.get(''),()=>{
        if (selected.has(o)) selected.delete(o);
        else choose(row,o);
        update();
      },'选择 '+ITEMS[o.key].name+' '+o.seller);
      check.root.dataset.wb='include-part';
      check.root.setAttribute('role','checkbox');
      const shade=mount('SelectedBackground',node,{x:0,y:0,w:node.clientWidth,h:node.clientHeight});
      const amount=node.querySelector('.fl-what > div:nth-child(2) > span');
      visible.set(o,{row,check:check.root,mark:check.get('CheckboxImage/Mark').el,shade:shade.root,amount,
        stock:(row.owned?'已持有 · ':'')+amount.textContent});
      go.replaceChildren();
      const buy=mount('PurchaseButton',go,{x:0,y:0,w:go.clientWidth,h:go.clientHeight},n=>{
        if (n.name==='SizeLabel'||n.name==='Label') sourceText(n,'购买');
      });
      buy.root.dataset.pcCommand='flea-buy';
      bindPCButton(buy.get(''),()=>commit([{offer:o,n:Math.min(o.left,row.n)}]),'购买');
    }
    update();
  }
  box.oninput=()=>{key='';draw();};
  top.append(text('span','',note||''),text('span','fl-money',fmt(money)));
  if (previous) {
    box.value=previous.query;
    for (const [old,n] of previous.lines) {
      const row=wanted.find(r=>r.key===old.key), fresh=row?.offers.find(o=>sameBuildOffer(o,old));
      if (fresh && n<=row.n && n<=fresh.left) selected.set(fresh,n);
    }
    if (selected.size<previous.lines.length) toast('部分报价已变化，请重新选择。');
  } else for (const row of wanted) if (!row.owned) choose(row);
  draw();
  const clock=setInterval(()=>{
    for (const e of list.querySelectorAll('[data-until]')) ui.countdown(e);
    for (const e of list.querySelectorAll('[data-resupply]')) e.textContent='补货 '+restockText(+e.dataset.resupply);
  },1000);
  return ()=>{
    if (signal.aborted) return;
    clearInterval(clock); life.abort(); viewport.close();
    if (infoLayer){closeItemInfo();infoLayer.style.zIndex=oldZ;}
    outer.remove();
  };
}
