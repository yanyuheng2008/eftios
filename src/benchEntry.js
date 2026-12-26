// benchEntry.js - 不经过仓库界面直接改枪: 藏身处工作台的入口。先选枪, 再进同一个改装界面 (workbenchView.js), 件从仓库和身上拿。
import { ITEMS } from './items.js';
import { el, overlay } from './ui.js';
import { Workshop } from './workshop.js';
import { picture } from './kit.js';
import { openWorkbench } from './workbenchView.js';
import { benchSound } from './benchSounds.js';

export function openBenchFrom({profile,partOffer,buyPart,supply,presets=false,onChange,onClose=()=>{}}) {
  const root=document.getElementById('overlay'), shell=el('div','bench-shell'), bench=new Workshop(profile.loadout,profile.stash);
  let close=null, done=false;
  root.replaceChildren(shell);root.classList.add('kit');root.dataset.mode='stash';overlay(true);root.style.zIndex='60';document.body.classList.add('kit-open');
  const finish=()=>{if (done) return;done=true;removeEventListener('keydown',keys,true);document.body.classList.remove('kit-open');root.classList.remove('kit');delete root.dataset.mode;root.replaceChildren();root.style.zIndex='';overlay(false);onClose();};
  const keys=e=>{if (e.key!=='Escape') return;e.preventDefault();e.stopImmediatePropagation();if (e.repeat) return;close ? close(true) : finish();};
  addEventListener('keydown',keys,true);
  function pick() {
    close=null;
    const page=el('section','wbm bench-pick'), sheet=el('div','wbm-sheet'), box=el('div','wbm-sheet-box wbm-open'), head=el('div','wbm-sheet-head'), list=el('div','wbm-sheet-list'), back=el('button');
    page.dataset.place='stash';const title=el('strong');title.textContent='选择要改装的武器';back.type='button';back.textContent='返回';back.dataset.bench='close';back.onclick=finish;head.append(title,back);
    const guns=[...bench.rows()].filter(r=>presets?bench.isBuildGun(r.item):ITEMS[r.item.id].build && bench.owned(r.item));
    for (const r of guns) {
      const row=el('div','wbm-sheet-row'), b=el('button'), name=el('strong'), where=el('small');b.type='button';b.dataset.bench='gun';b.dataset.id=r.item.id;
      name.textContent=ITEMS[r.item.id].name;where.textContent=(r.grid?'仓库':'身上')+' · 弹匣 '+(r.item.loaded||0)+' 发';b.append(picture(ITEMS[r.item.id],false,r.item),name,where);
      b.onclick=()=>{benchSound('pick');page.remove();close=openWorkbench({root,shell,item:r.item,bench,picture,balance:profile.money,buyPart,partOffer,supply,presets,onChange,onClose:pick});};row.append(b);list.append(row);
    }
    if (!guns.length) {const p=el('p','wbm-none');p.textContent=presets?'请先将武器放入仓库':'仓库和身上都没有枪';list.append(p);}
    page.classList.toggle('touch',matchMedia('(pointer: coarse)').matches || innerHeight<620);box.append(head,list);sheet.append(box);page.append(sheet);root.append(page);
  }
  pick();return finish;
}
