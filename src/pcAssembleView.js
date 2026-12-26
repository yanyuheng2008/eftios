// EscapeFromTarkov_Data/level49 #805. Keep the prefab's serialized (post-layout)
// RectTransforms. Only the list content and its scrollbar change with row count.
import {mountPCUI,bindPCButton,component} from './pcSourceUI.js';
import {ITEMS} from './items.js';
import {fleaData,loadFlea} from './flea.js';
import {mounted} from './itemTree.js';

const BASE=new URL('../assets/frontend/modding/assemble/',import.meta.url);
const ROOT='AssemblePartsWindow', LIST='Window/Mods Panel/ContentArea', CONTENT=LIST+'/Content';
const at=(n,path)=>path.split('/').reduce((p,k)=>p.children.find(c=>c.name===k),n);
let ui;
export async function loadAssembleUI(){
  ui??=fetch(new URL('layout.json',BASE)).then(async r=>{
    if(!r.ok) throw Error('装配窗口资源加载失败');
    const data=await r.json();
    for(const image of Object.values(data.sprites))image.image=new URL(image.image,BASE).href;
    return data;
  }).catch(err=>{ui=null;throw err;});
  const [data]=await Promise.all([ui, fleaData() || loadFlea().catch(()=>null)]);
  return data;
}

function category(key){
  const data=fleaData(), names=[];
  let cat=data?.items[key]?.[0];
  while(cat && data.cats[cat]){names.unshift(data.cats[cat][0]);cat=data.cats[cat][1];}
  return names.join(' > ');
}

export function openAssemble({host,data,draft,missing,picture,buy,close,scale}){
  const source=data.roots[ROOT], windowRect=at(source,'Window').rect;
  const content=at(source,CONTENT),template=at(content,'AssembleModPanel');
  const layout=component(content,'VerticalLayoutGroup'), [left,right,top,bottom]=layout.padding;
  const parts=new Map();
  for(const {id} of mounted(draft)){
    if(!parts.has(id))parts.set(id,{key:id,total:0,lack:0});
    parts.get(id).total++;
  }
  for(const id of missing)parts.get(id).lack++;
  const layer=document.createElement('div');
  layer.className='wbm-assemble';host.append(layer);
  const phone=matchMedia('(pointer:coarse) and (max-height:540px), (pointer:coarse) and (max-width:540px)');
  const fit=()=>{
    const w=host.clientWidth,h=host.clientHeight;
    if(!w||!h)return;
    // Keep the prefab proportions and full-screen input blocker. Leave room around the dialog on phones.
    const maxW=phone.matches?w*.9:w, maxH=phone.matches?h*.8:h;
    const k=Math.min(scale(),maxW/windowRect.size[0],maxH/windowRect.size[1]);
    Object.assign(layer.style,{transform:'scale('+k+')',width:w/k+'px',height:h/k+'px'});
  };
  fit();
  const resize=new ResizeObserver(fit);resize.observe(host);
  function configure(n){
    for(const c of n.comps){
      if(['HorizontalLayoutGroup','VerticalLayoutGroup','ContentSizeFitter'].includes(c.type))c.enabled=false;
      if(c.text!==undefined){
        c.text=data.locale[c.text]??c.text;
        if(c.style&1)c.weight=700;
      }
    }
  }
  const view=mountPCUI(data,source,layer,{box:{x:0,y:0,w:0,h:0},configure(n){
    configure(n);
    if(n.name===ROOT)n.active=true;
    if(n.name==='Window')n.rect.pos=[0,0];
  }});
  // Keep source anchors when rotating the device. The source firewall fills the layer.
  Object.assign(view.root.style,{width:'100%',height:'100%',pointerEvents:'auto'});
  const firewall=view.get(source.children[0].name).el;
  Object.assign(firewall.style,{width:'100%',height:'100%'});
  const win=view.get('Window').el;
  Object.assign(win.style,{top:'50%',left:'50%',transform:'translate(-50%,-50%)'});
  win.setAttribute('role','dialog');win.setAttribute('aria-modal','true');
  const list=view.get(LIST).el, body=view.get(CONTENT).el;
  list.dataset.pcScroll='assemble-parts';
  Object.assign(list.style,{overflowY:'auto',scrollbarWidth:'none',touchAction:'pan-y',pointerEvents:'auto',overscrollBehavior:'contain'});
  const bar=view.get('Window/Mods Panel/Scrollbar').el;
  const handle=view.get('Window/Mods Panel/Scrollbar/Sliding Area/Handle').el;
  const mark=view.get('Window/ToggleInclude/Checkbox/Mark').el;
  let include=component(at(source,'Window/ToggleInclude'),'Toggle').isOn;
  function updateScroll(){
    const h=list.clientHeight, max=list.scrollHeight-h;
    bar.hidden=max<=0;
    if(max>0) {
      const size=Math.max(16,h*h/list.scrollHeight);
      handle.style.height=size+'px';
      handle.style.top=((h-size)*list.scrollTop/max-handle.parentElement.offsetTop)+'px';
    }
  }
  list.onscroll=updateScroll;
  function fill(){
    const rows=[...parts.values()].filter(p=>include || p.lack);
    mark.hidden=!include;
    toggle.setAttribute('aria-checked',String(include));
    body.replaceChildren();
    let y=top;
    for(const {key,lack,total} of rows){
      const d=ITEMS[key], box={x:left,y,w:view.get(CONTENT).box.w-left-right,h:template.rect.size[1]};
      const row=mountPCUI(data,template,body,{box,prefix:ROOT+'/'+CONTENT,configure(n,path){
        configure(n);
        if(n.name===template.name)n.active=true;
        if(path.endsWith('/Labels/Text')){
          const t=component(n,'TextMeshProUGUI');
          t.text=d.name+'  '+(total-lack)+'/'+total;t.weight=700;
        }
        if(path.endsWith('/Labels/Category')){
          // The source layout measures this label after localization.
          n.rect.size[0]=at(template,'Labels').rect.size[0];
          component(n,'TextMeshProUGUI').text=category(key);
        }
        if(path.endsWith('/Info Panel/Caption'))component(n,'TextMeshProUGUI').text=d.short||d.name;
        if(['Locked Icon','Secure Icon','ItemViewBottomLayoutGroup'].includes(n.name))n.active=false;
      }});
      row.root.dataset.key=key;
      const art=row.get('IconBack/AssembleBuildItemView/Image').el;
      art.hidden=false;Object.assign(art.style,{inset:'0',width:'100%',height:'100%'});
      art.replaceChildren(picture(d,false,null));
      y+=box.h+layout.spacing;
    }
    body.style.height=(y-layout.spacing+bottom)+'px';
    list.scrollTop=0;updateScroll();
  }
  function action(path,id,fn,label){
    const h=view.get('Window/'+path);
    bindPCButton(h,fn,label);
    h.el.dataset.wb=id;
    return h.el;
  }
  const toggle=action('ToggleInclude','include-owned',()=>{include=!include;fill();},data.locale['Include parts that you have']);
  toggle.setAttribute('role','checkbox');
  action('Caption Panel/Close Button','sheet-close',close,'关闭');
  action('ButtonsContainer/IgnoreButton','ignore-parts',close,data.locale.IGNORE);
  action('ButtonsContainer/BuyPartsButton','buy-parts',()=>buy(include),data.locale['BUY PARTS']);
  fill();
  return ()=>{resize.disconnect();layer.remove();};
}
