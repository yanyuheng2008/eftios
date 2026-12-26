// UGUI layout adapter. Positions and imagery come from exported PC RectTransforms.
const BASE=new URL('../assets/frontend/traders/pc-ui/',import.meta.url);
const CHARACTER_BASE=new URL('../assets/frontend/character/pc-ui/',import.meta.url);
let characterPromise,dataPromise,filterSerial=0;const filters=new Map();
export const loadPCTraderUI=()=>dataPromise??=fetch(new URL('layout.json',BASE)).then(r=>{if(!r.ok)throw Error('PC 界面数据加载失败');return r.json();}).catch(e=>{dataPromise=null;throw e;});
export const loadPCCharacterUI=()=>characterPromise??=fetch(new URL('layout.json',CHARACTER_BASE)).then(r=>{if(!r.ok)throw Error('PC 角色界面数据加载失败');return r.json();}).catch(e=>{characterPromise=null;throw e;});
export const pcSpriteURL=(data,id)=>new URL(data.sprites[id].image,data.roots.InventoryScreen?CHARACTER_BASE:BASE).href;
export const component=(n,type)=>n.comps?.find(c=>c.type===type&&c.enabled!==false);
const textComp=n=>n.comps?.find(c=>c.text!==undefined&&c.enabled!==false);
const cleanText=s=>String(s??'').replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,'');
export function rectInParent(r,pw,ph){
 const w=pw*(r.anchorMax[0]-r.anchorMin[0])+r.size[0],h=ph*(r.anchorMax[1]-r.anchorMin[1])+r.size[1];
 return {x:pw*r.anchorMin[0]+r.pos[0]-r.size[0]*r.pivot[0],y:ph*(1-r.anchorMax[1])-r.pos[1]-r.size[1]*(1-r.pivot[1]),w,h};
}
const measureCanvas=globalThis.document?.createElement('canvas'),measureContext=measureCanvas?.getContext('2d');   // Node 单测里没有 DOM
function measure(n){
 const r=n.rect||{size:[0,0]},out=r.size.map(v=>Math.max(0,v)),txt=textComp(n),le=component(n,'LayoutElement');
 if(txt){measureContext.font=(txt.weight||400)+' '+txt.size+'px Bender, "Microsoft YaHei", sans-serif';const lines=cleanText(txt.text).split('\n');out[0]=Math.max(out[0],...lines.map(s=>measureContext.measureText(s).width));out[1]=Math.max(out[1],lines.length*txt.size*1.1);}
 const group=n.comps?.find(c=>['HorizontalLayoutGroup','VerticalLayoutGroup'].includes(c.type)&&c.enabled!==false);
 if(group){const horizontal=group.type==='HorizontalLayoutGroup',axis=horizontal?0:1,other=1-axis,pad=group.padding,children=(n.children||[]).filter(c=>c.active&&!component(c,'LayoutElement')?.ignore).map(measure);out[axis]=children.reduce((s,v)=>s+v[axis],0)+Math.max(0,children.length-1)*group.spacing+pad[axis===0?0:2]+pad[axis===0?1:3];out[other]=Math.max(0,...children.map(v=>v[other]))+pad[other===0?0:2]+pad[other===0?1:3];}
 if(le)for(let i=0;i<2;i++)out[i]=Math.max(le.min[i],le.preferred[i]>=0?le.preferred[i]:out[i]);
 return out;
}
// SizeLabel is a transparent measurement node. Its icon and caption need separate cells.
function initializeInlineLabel(n){
 const label=n.children?.find(c=>c.name==='Label'&&textComp(c)),icon=n.children?.find(c=>c.name==='IconContainer'&&c.active);
 if(n.name!=='SizeLabel'||!label||!icon)return;
 const t=textComp(label),height=t.size*1.1,labelWidth=measure(label)[0];
 const overhang=Math.max(0,...(icon.children||[]).filter(c=>c.active).map(c=>(c.rect?.size?.[0]||0)/2));
 const rect=(w,h)=>({anchorMin:[0,.5],anchorMax:[0,.5],pos:[0,0],size:[w,h],pivot:[0,.5],scale:[1,1]});
 icon.rect=rect(height,height);label.rect=rect(labelWidth,height);
 n.comps.push({type:'HorizontalLayoutGroup',padding:[overhang,0,0,0],childAlignment:4,spacing:overhang+8,controlSize:[1,1],forceExpand:[0,0]});
 n.measureOnly=true;
}
function tabRects(children,pw,ph){
 const placed=new Map();let x=0;
 for(const n of children){
  if(!n.active||!component(n,'TabElement'))continue;
  const labels=(n.children||[]).filter(c=>['Normal','Selected'].includes(c.name)).flatMap(c=>c.children||[]).filter(c=>c.name==='Text');
  const width=Math.ceil(Math.max(80,...labels.map(c=>(c.rect?.pos[0]||0)+measure(c)[0]+28)));
  const box=fittedRect(n,pw,ph);placed.set(n,{...box,x,w:width});
  const shadow=n.children?.find(c=>c.name==='Shadow'&&c.active);
  const tail=shadow?Math.max(0,shadow.rect.pos[0]+shadow.rect.size[0]):0;
  x+=width+tail+2;
 }
 return placed;
}
const FULL_RECT={anchorMin:[0,0],anchorMax:[1,1],pos:[0,0],size:[0,0],pivot:[.5,.5],scale:[1,1]};
function fittedRect(n,pw,ph){
 let r=n.rect||FULL_RECT;const fit=component(n,'ContentSizeFitter');
 if(fit){r={...r,size:r.size.slice()};const pref=measure(n);for(let i=0;i<2;i++)if(fit.fit[i]>0)r.size[i]=pref[i]-(i?ph:pw)*(r.anchorMax[i]-r.anchorMin[i]);}
 return rectInParent(r,pw,ph);
}
export function groupRects(group,children,w,h){
 const result=new Map(),padding=group.padding||[0,0,0,0],align=group.childAlignment??0;
 const sizes=children.map(measure),available=[w-padding[0]-padding[1],h-padding[2]-padding[3]];
 if(group.type==='FlowLayoutGroup'||group.type==='GridLayoutGroup'){
  const gap=group.spacing||[0,0],rows=[];let row=[],used=0;
  for(let i=0;i<children.length;i++){const s=group.cellSize||sizes[i];if(row.length&&used+gap[0]+s[0]>available[0]+.01){rows.push(row);row=[];used=0;}row.push({n:children[i],s});used+=(row.length>1?gap[0]:0)+s[0];}if(row.length)rows.push(row);
  const rowHeights=rows.map(row=>Math.max(0,...row.map(r=>r.s[1]))),total=rowHeights.reduce((a,b)=>a+b,0)+Math.max(0,rows.length-1)*gap[1];let y=padding[2]+Math.max(0,available[1]-total)*Math.floor(align/3)/2;
  rows.forEach((row,ri)=>{const wide=row.reduce((s,r)=>s+r.s[0],0)+(row.length-1)*gap[0];let x=padding[0]+Math.max(0,available[0]-wide)*(align%3)/2;for(const r of row){result.set(r.n,{x,y,w:r.s[0],h:r.s[1]});x+=r.s[0]+gap[0];}y+=rowHeights[ri]+gap[1];});return result;
 }
 const axis=group.type==='HorizontalLayoutGroup'?0:1,other=1-axis,spacing=group.spacing||0;
 const dims=sizes.map((s,i)=>s.map((v,a)=>group.controlSize?.[a]===0?Math.max(0,children[i].rect?.size[a]||v):v));
 const sum=dims.reduce((s,v)=>s+v[axis],0)+Math.max(0,children.length-1)*spacing;
 let cursor=padding[axis===0?0:2]+Math.max(0,available[axis]-sum)*(axis===0?align%3:Math.floor(align/3))/2;
 if(group.forceExpand?.[axis])cursor=padding[axis===0?0:2];
 children.forEach((c,i)=>{const s=dims[i].slice();if(group.forceExpand?.[axis])s[axis]+=Math.max(0,available[axis]-sum)/children.length;if(group.controlSize?.[other]&&group.forceExpand?.[other])s[other]=available[other];const cross=padding[other===0?0:2]+Math.max(0,available[other]-s[other])*(other===0?align%3:Math.floor(align/3))/2;result.set(c,{x:axis?cross:cursor,y:axis?cursor:cross,w:s[0],h:s[1]});cursor+=s[axis]+spacing;});return result;
}
function tint(color){
 const c=color||[1,1,1,1];if(c.every(x=>x===1))return '';
 const key=c.join(',');if(filters.has(key))return filters.get(key);
 let svg=document.getElementById('pc-ui-filters');const NS='http://www.w3.org/2000/svg';if(!svg){svg=document.createElementNS(NS,'svg');svg.id='pc-ui-filters';svg.style.cssText='position:absolute;width:0;height:0;pointer-events:none';document.body.append(svg);}
 const f=document.createElementNS(NS,'filter'),m=document.createElementNS(NS,'feColorMatrix');const id='pc-ui-tint-'+filterSerial++;f.id=id;f.setAttribute('color-interpolation-filters','sRGB');m.setAttribute('type','matrix');m.setAttribute('values',c[0]+' 0 0 0 0 0 '+c[1]+' 0 0 0 0 0 '+c[2]+' 0 0 0 0 0 '+c[3]+' 0');f.append(m);svg.append(f);filters.set(key,'url(#'+id+')');return filters.get(key);
}
function paintImage(host,c,data){
 if(!c.sprite){if(c.color?.[3]){const layer=document.createElement('div');layer.className='pc-graphic';layer.style.backgroundColor='rgba('+c.color.slice(0,3).map(x=>x*255).join(',')+','+c.color[3]+')';host.append(layer);}return;}
 const sprite=data.sprites[c.sprite];if(!sprite)throw Error('PC sprite missing: '+c.sprite);
 const graphic=document.createElement('div');graphic.className='pc-graphic';graphic.dataset.pcSprite=c.sprite;graphic.style.filter=tint(c.color);const url=pcSpriteURL(data,c.sprite),b=sprite.border;
 if(c.imageType===1&&b.some(x=>x>0)){graphic.style.borderStyle='solid';graphic.style.borderColor='transparent';graphic.style.borderWidth=[b[3],b[2],b[1],b[0]].map(x=>x+'px').join(' ');graphic.style.borderImageSource='url("'+url+'")';graphic.style.borderImageSlice=[b[3],b[2],b[1],b[0]].join(' ')+(c.fillCenter?' fill':'');}
 else{graphic.style.backgroundImage='url("'+url+'")';graphic.style.backgroundSize=c.imageType===2?sprite.w+'px '+sprite.h+'px':c.preserveAspect?'contain':'100% 100%';graphic.style.backgroundRepeat=c.imageType===2?'repeat':'no-repeat';graphic.style.backgroundPosition='center';}
 host.append(graphic);
}
// 界面数据的副本: 调用的地方会改 active / rect / 组件的颜色和文字, 所以每次都要新的一份; 从不改的 (数字、来源) 直接共用。
// structuredClone 整棵复制一次要 2 毫秒 (720 个节点), 开一次背包要好几棵, 是开背包卡一下的主要原因 (2026-12-22)
const copyPart=v=>{if(!v||typeof v!=='object')return v;if(Array.isArray(v))return v.map(copyPart);const o={};for(const k in v)o[k]=copyPart(v[k]);return o;};
function copyTree(n){const o={...n};if(n.rect)o.rect=copyPart(n.rect);if(n.comps)o.comps=n.comps.map(copyPart);if(n.children)o.children=n.children.map(copyTree);return o;}
export function mountPCUI(data,tree,host,{width=1920,height=1080,box,configure=()=>{},prefix='',animationState}={}){
 const root=copyTree(tree),map=new Map();
 function prepare(n,p){const key=p?p+'/'+n.name:n.name;const state=data.animationStates?.[tree.name]?.[animationState];for(const b of state?.bindings||[]){if(key!==(prefix?prefix+'/':'')+root.name+(b.path?'/'+b.path:''))continue;const [field,channel]=b.field.split('.'),index='rgba'.indexOf(channel);if(field==='m_Color'){const c=component(n,'Image');if(c)c.color[index]=b.value;}else{const c=textComp(n);if(c)c.color[index]=b.value*255;}}configure(n,key);if(n.name==='SizeLabel'&&n.children?.some(c=>c.name==='Label'&&textComp(c)))n.measureOnly=true;n._path=key;for(const c of n.children||[])prepare(c,key);initializeInlineLabel(n);}prepare(root,prefix);
 function build(n,parent,pw,ph,override){
  const b=override||fittedRect(n,pw,ph),node=document.createElement('div');node.className='pc-node';node.dataset.pcNode=n.name;node.dataset.pcPath=n._path;node.dataset.sourceFile=n.source.file;node.dataset.sourceId=n.source.pathId;node.hidden=!n.active;
  Object.assign(node.style,{left:b.x+'px',top:b.y+'px',width:Math.max(0,b.w)+'px',height:Math.max(0,b.h)+'px'});
  const scale=n.rect?.scale||[1,1];if(scale.some(s=>s!==1)){node.style.transform='scale('+scale.join(',')+')';node.style.transformOrigin=(n.rect.pivot[0]*100)+'% '+((1-n.rect.pivot[1])*100)+'%';}
  const cg=component(n,'CanvasGroup');if(cg&&cg.alpha!==1)node.style.opacity=cg.alpha;
  const softMask=component(n,'SoftMask'),maskImage=component(n,'Image');if(softMask&&maskImage?.color?.[3]===0)node.style.opacity='0';
  const mask=component(n,'Mask');if(mask||component(n,'RectMask2D'))node.style.overflow='hidden';
  for(const c of n.comps||[])if(c.enabled!==false&&['Image','RawImage'].includes(c.type)&&(!mask||mask.showMaskGraphic!==false))paintImage(node,c,data);
  const t=textComp(n);if(t&&!n.measureOnly){const text=document.createElement('span');text.className='pc-text';text.textContent=cleanText(t.text);const col=t.color||[255,255,255,255];Object.assign(text.style,{fontSize:t.size+'px',fontWeight:t.weight||400,color:'rgba('+col.slice(0,3).join(',')+','+col[3]/255+')',textAlign:t.alignH===2?'center':t.alignH===4?'right':'left',alignItems:t.alignV===512?'center':t.alignV===1024?'flex-end':'flex-start',justifyContent:t.alignH===2?'center':t.alignH===4?'flex-end':'flex-start',textTransform:t.style&16?'uppercase':'none',letterSpacing:(t.charSpacing||0)/100*t.size+'px'});node.append(text);}
  parent.append(node);const handle={el:node,source:n,box:b,text:node.querySelector(':scope > .pc-text')};if(!map.has(n._path))map.set(n._path,handle);
  if(!n.active)return handle;
  const group=n.comps?.find(c=>['HorizontalLayoutGroup','VerticalLayoutGroup','FlowLayoutGroup','GridLayoutGroup'].includes(c.type)&&c.enabled!==false);
  const children=n.children||[],placed=group?groupRects(group,children.filter(c=>c.active&&!component(c,'LayoutElement')?.ignore),b.w,b.h):component(n,'TabSizeController')?tabRects(children,b.w,b.h):new Map();
  for(const c of children)build(c,node,b.w,b.h,placed.get(c));return handle;
 }
 const top=build(root,host,width,height,box);return {root:top.el,map,get:p=>map.get((prefix?prefix+'/':'')+root.name+(p?'/'+p:'')),remove:()=>top.el.remove()};
}
export function bindPCButton(handle,action,label){
 if(!handle)return;const e=handle.el;e.classList.add('pc-action');e.setAttribute('role','button');e.tabIndex=0;if(label)e.setAttribute('aria-label',label);e.onclick=action;e.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();action(event);}};
}
export function setPCText(handle,value){if(handle?.text)handle.text.textContent=value;}
export function setPCImage(handle,url,description=''){
 if(!handle)return;handle.el.querySelectorAll(':scope > .pc-graphic, :scope > .pc-art-placeholder').forEach(e=>e.remove());const img=document.createElement('img');img.className='pc-graphic pc-avatar';img.src=url;img.alt=description;img.draggable=false;handle.el.prepend(img);handle.el.hidden=false;
}
