// ui.js - 格子/装备槽渲染与弹层
import { ITEMS, itemValue } from './items.js';
import { capacity, incomplete } from './itemTree.js';
import { magAmount } from './magcheck.js';
import { armorClass, durability } from './gearMods.js';
import { itemWeight } from './weight.js';
export const $ = (s) => document.querySelector(s);
export const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
const NUMBER = new Intl.NumberFormat('zh-CN'); NUMBER.format(1234);   // 先建好用一次: 第一次格式化要载语言数据 (电脑上约 10 毫秒), 别等到局里第一次开背包
export const fmt = (n) => NUMBER.format(Math.round(n));
export function describe(it) { const d = ITEMS[it.id]; let s = d.name; if (it.count > 1) s += ` ×${it.count}`; if (d.cat === 'weapon' || d.cat === 'magazine') s += capacity(it) ? ' ('+magAmount(it)+')' : ' · 未装弹匣'; if (it.mods && incomplete(it)) s += ' · 缺件'; const q = durability(it); if (q ? q.max : it.dur !== undefined) s += ` 耐久 ${q ? q.cur : Math.round(it.dur*10)/10}/${q ? q.max : d.dur}`; if (d.cat === 'ammo') s += ` 伤害${d.dmg} 穿透${d.pen}`; if (it.dogtag) s += ` · ${it.dogtag.name} · ${it.dogtag.side} Lv.${it.dogtag.level}`; const cls = typeof d.cls === 'number' ? armorClass(it) : 0; if (cls > 0) s += ` ${cls}级`; if (d.use) s += ` · ${({ bleed: '止血', heal: '治疗', pain: '止痛', fracture: '固定骨折' })[d.use]}`; const sign = v => (v > 0 ? '+' : '') + v; if (d.hydr) s += ` 水分${sign(d.hydr)}`; if (d.energy) s += ` 能量${sign(d.energy)}`; const kg = d.gear ? itemWeight(it) : (d.weight || 0) * (d.stack ? it.count || 1 : 1); if (kg > 0) s += ` · ${+kg.toFixed(kg < 1 ? 3 : 2)} kg`; return s + ` · ₽${fmt(itemValue(it))}`; }   // 重量 = PC 离线端模板 Weight (护甲含默认插板), 堆叠按数量
// 商人面板按列数等比缩放，同一套网格在小屏不裁去右边几列。
export function renderGrid(grid, onPick, selected) {
  const wrap=el('div','merchant-grid');
  wrap.append(el('h3','',grid.name+' '+grid.w+'×'+grid.h));
  const g=el('div','grid');
  g.style.gridTemplateColumns='repeat('+grid.w+',minmax(0,1fr))';
  g.style.gridTemplateRows='repeat('+grid.h+',minmax(0,1fr))';
  g.style.aspectRatio=grid.w+' / '+grid.h;
  g.style.backgroundSize=(100/grid.w)+'% '+(100/grid.h)+'%';
  for (const e of grid.items) {
    const {item}=e, d=ITEMS[item.id], [w,h]=grid.dims(e);
    const it=el('button','item '+d.cat+((item===selected || selected?.has?.(item))?' sel':''));
    it.type='button';it.dataset.sell=item.id;it.title=describe(item);
    it.style.gridArea=(e.y+1)+' / '+(e.x+1)+' / span '+h+' / span '+w;
    const name=el('span');name.textContent=(e.pinLock==='lock'?'锁 · ':'')+d.name; it.append(name);
    if (item.count>1 || d.cat==='weapon' || item.contents?.used) {
      const n=el('span','cnt');n.textContent=item.count>1?item.count:d.cat==='weapon'?item.loaded||0:item.contents.used+'/'+item.contents.capacity;
      it.append(n);
    }
    it.classList.toggle('locked',e.pinLock==='lock');
    it.onclick=()=>onPick(item,grid);g.append(it);
  }
  wrap.append(g);return wrap;
}
export function overlay(show) { const o = $('#overlay'); o.classList.toggle('show', show); if (!show) o.innerHTML = ''; return o; }
export function toast(t, ms = 1800, left = '50%') { let e = $('#toast'); if (!e) { e = el('div'); e.id = 'toast'; Object.assign(e.style, { position: 'fixed', left: '50%', bottom: '14%', transform: 'translateX(-50%)', background: 'rgba(0,0,0,.8)', color: '#eee', padding: '8px 16px', border: '1px solid #555', zIndex: 50, fontSize: '13px', pointerEvents: 'none' }); document.body.appendChild(e); } e.textContent = t; e.style.left = left; e.style.width = left === '50%' ? '' : 'max-content'; e.style.maxWidth = left === '50%' ? '' : '46vw'; e.style.display = 'block'; clearTimeout(e._t); e._t = setTimeout(() => e.style.display = 'none', ms); }
