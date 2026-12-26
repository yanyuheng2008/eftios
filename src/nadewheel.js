// nadewheel.js - 触屏手雷键, 和按住它弹出的环形圈 (选种类)。圈和医疗键共用一个 (medwheel.js), 只认胸挂和口袋里的 (throws.js handyThrowables)。
// 手指由 input.js 管 (kind 'nade'); 拿出 / 收起 / 插回去走 raid.grenadeKey(), 选好一种走 raid.drawGrenade(id)
import { ITEMS } from './items.js';
import { itemIcon, warmIcons } from './itemicons.js';
import { fuseOf } from './throwables.js';
import { MedWheel } from './medwheel.js';

const KIND = { frag: '杀伤', flash: '闪光', smoke: '烟幕' };
export class NadeWheel extends MedWheel {
  // 身上没有手雷 (也没正拿着) → 整个键不显示。拿着 = 亮; 拔了插销端着 = 图标换成「插回去」
  update(raid) {
    if (this.isOpen && (!raid.input.wheel || raid.player.body.dead || raid.inUI)) this.close();
    const V = raid.throws, L = V.list(), c = V.chosen(L), on = V.busy, pin = on && !!V.hand.want && !V.hand.shot, sign = `${c?.id}|${c?.count}|${on}|${pin}`, kinds = L.map(r => r.id).join(); if (kinds !== this.kinds) { this.kinds = kinds; warmIcons(L.map(r => r.item), { first: true }); if (L.length) V.preload(); }   // 圈里的图、手上的模型和动作先备好 (路上捡到新种类也不会第一次掏的时候卡)
    if (sign === this.sign) return; this.sign = sign;
    const K = this.key, name = pin ? '插回' : on ? '收起' : '手雷'; K.hidden = !c && !on; K.classList.toggle('active', on); K.classList.toggle('pin', pin); this.amount.textContent = c?.count || '';
    K.querySelector('use').setAttribute('href', pin ? '#i-nade-back' : '#i-nade'); K.querySelector('span').textContent = name; K.setAttribute('aria-label', pin ? '把插销插回去' : c ? `${name}：${ITEMS[c.item.id].name}，按住选种类` : name);
    if (this.shown === c?.id) return; this.shown = c?.id; this.pic.hidden = true; if (!c) return;
    itemIcon(c.item, { isCurrent: () => this.shown === c.id, priority: () => true }).then(url => { if (this.shown === c.id) { if (url) this.pic.src = url; this.pic.hidden = !url; } });
  }
  open(raid) { raid.hud.wheel.close(); const L = raid.throws.list(); return this.spread(raid, L.map(r => ({ item: r.item, amount: `${ITEMS[r.item.id].short} ×${r.count}`, row: r })), raid.throws.chosen(L)?.item, '现在', '选手雷'); }
  words(r) { if (!r) return ['选手雷', '往手雷的方向滑', '停在中间松手取消']; const s = r.row.spec, f = s.sourceFields; return [ITEMS[r.item.id].short || ITEMS[r.item.id].name, KIND[r.row.kind], `引信 ${fuseOf(s)} 秒${f.MinTimeToContactExplode >= 0 ? '，碰到就炸' : ''}`]; }
}
