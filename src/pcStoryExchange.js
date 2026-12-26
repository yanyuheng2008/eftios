import { storyOffers, storyCandidates, confirmExchange, storyBalance } from './story.js';
import {confirmSky} from './fallingSkies.js';
import {confirmBoreas} from './boreasStory.js';
import {confirmTicket} from './ticketStory.js';
import {confirmInvestigation} from './investigations.js';
import { ITEMS } from './items.js';
import { walkGrid } from './inventory.js';
import { mounted, chamberRound } from './itemTree.js';
import { TRADER_SOURCE } from './traderSource.js';
import { bindPCButton } from './pcSourceUI.js';
import { fmt } from './ui.js';

function node(parent, tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  parent.append(el);
  return el;
}

// Two identical weapons can have different attachments. Identify each by its
// current location and retain the instance itself until the final confirmation.
function locations(stash) {
  const labels = new Map();
  for (const [grid, name] of [[stash, '仓库'], [stash?.table, '整理台']]) {
    if (!grid) continue;
    for (const {item, path, entry} of walkGrid(grid)) {
      const parent = path.at(-1);
      const place = parent ? labels.get(parent) + ' / ' + (ITEMS[parent.id]?.short || ITEMS[parent.id]?.name) : name;
      labels.set(item, place + ' ' + (entry.y + 1) + ' 行 ' + (entry.x + 1) + ' 列');
    }
  }
  return labels;
}

function weaponParts(item) {
  const parts = [...mounted(item)];
  const rounds = [item, ...parts].flatMap(part => part.rounds || []).reduce((n, stack) => n + stack.count, chamberRound(item) ? 1 : 0);
  return [rounds + ' 发', ...parts.map(part => ITEMS[part.id]?.short || ITEMS[part.id]?.name || part.id)].join(' · ');
}

function openExchange(parent, profile, trader, offer, onSuccess, save) {
  const box = node(parent, 'dialog', 'pc-story-exchange');
  box.dataset.exchange = offer.id;
  box.setAttribute('aria-labelledby', 'pc-story-offer');
  box.addEventListener('close', () => box.remove(), { once:true });
  box.addEventListener('keydown', event => event.stopPropagation());
  const head = node(box, 'header');
  node(head, 'small', '', (offer.chapter||'旅程')+'  /  ' + TRADER_SOURCE.traders[trader].name);
  node(head, 'h2', '', offer.label).id = 'pc-story-offer';
  if(offer.choices){
    node(head,'p','',offer.detail);
    const status=node(box,'div','pc-exchange-alert',offer.reason);
    status.setAttribute('role','alert');
    const actions=node(box,'footer');
    const cancel=node(actions,'button','','取消');
    cancel.type='button';cancel.autofocus=true;cancel.dataset.exchangeAction='cancel';cancel.onclick=()=>box.close();
    let busy=false;
    for(const [id,label] of offer.choices){
      const b=node(actions,'button','',label);
      b.type='button';b.disabled=!!offer.reason;b.dataset.exchangeAction=id;
      b.onclick=()=>{
        if(!box.open||busy||b.disabled)return;
        busy=true;
        let result;
        const confirmAction=offer.id.startsWith('boreas-')?confirmBoreas:
          offer.id.startsWith('case-')?confirmInvestigation:offer.id.startsWith('ticket-')?confirmTicket:confirmSky;
        try{result=confirmAction(profile,trader,offer.id,id,save);}
        catch(e){console.error('章节操作中断',e);}
        if(!result){status.textContent='本次操作未提交，请检查物品和存档后重试。';busy=false;return;}
        box.close();onSuccess(result);
      };
    }
    box.showModal();
    return;
  }
  const chosen = new Set();
  const unit = offer.currency === 'dollar' ? ' 美元' : ' ₽';
  let status, list;
  if (offer.cost) {
    const money = storyBalance(profile,offer);
    node(head, 'p', '', offer.currency === 'dollar' ? '从仓库和整理台支付 8,000 美元。锁定的物品不参与支付。' : '支付 ' + fmt(offer.cost) + ' ₽ 后获得街区通行权限。');
    node(head, 'div', 'pc-exchange-money', '可用余额 ' + fmt(money) + unit);
    node(head, 'p', money < offer.cost ? 'pc-exchange-alert' : '',
      money < offer.cost ? '余额不足，还差 ' + fmt(offer.cost - money) + unit : '支付后剩余 ' + fmt(money - offer.cost) + unit);
  } else {
    const items = storyCandidates(profile, trader), positions = locations(profile.stash);
    if (offer.id === 'weapons') {
      node(head, 'p', 'pc-exchange-alert', '枪上已安装的附件、弹匣和弹药会一起交出。请先拆下想保留的物品。');
    }
    status = node(head, 'p', 'pc-exchange-status');
    status.setAttribute('aria-live', 'polite');
    list = node(box, 'div', 'pc-exchange-list');
    if (!items.length) node(list, 'p', '', '仓库和整理台里没有符合条件的物品。');
    for (const item of items) {
      const row = node(list, 'button');
      row.type = 'button';
      row.dataset.storyItem = item.uid;
      row.setAttribute('aria-pressed', 'false');
      node(row, 'span', '', ITEMS[item.id]?.name || item.id);
      if (offer.id === 'reservePass') node(row, 'small', '', item.dogtag.name + ' · 等级 ' + item.dogtag.level);
      node(row, 'small', '', positions.get(item));
      if (offer.id === 'weapons') node(row, 'small', 'pc-exchange-parts', weaponParts(item));
      row.onclick = () => {
        if (!chosen.delete(item)) {
          if (chosen.size >= offer.count) return;
          chosen.add(item);
        }
        row.setAttribute('aria-pressed', String(chosen.has(item)));
        update();
      };
    }
  }
  const error = node(box, 'div', 'pc-exchange-alert');
  error.setAttribute('role', 'alert');
  const actions = node(box, 'footer');
  const cancel = node(actions, 'button', '', '取消');
  cancel.type = 'button';
  cancel.autofocus = true;
  cancel.dataset.exchangeAction = 'cancel';
  cancel.onclick = () => box.close();
  const confirm = node(actions, 'button', '', offer.cost ? '确认支付 ' + fmt(offer.cost) + unit : '确认交付');
  confirm.type = 'button';
  confirm.dataset.exchangeAction = 'confirm';
  function update() {
    if (offer.cost) {
      confirm.disabled = storyBalance(profile,offer) < offer.cost;
    } else {
      confirm.disabled = chosen.size !== offer.count;
      const buttons = list.querySelectorAll('button');
      status.textContent = '已选 ' + chosen.size + ' / ' + offer.count + '　可交付 ' + buttons.length + ' 件';
      for (const b of buttons) b.disabled = chosen.size === offer.count && b.getAttribute('aria-pressed') !== 'true';
    }
  }
  confirm.onclick = () => {
    if (!box.open || confirm.disabled) return;
    confirm.disabled = true;
    let saving=false,result;
    try {
      result = confirmExchange(profile, trader, offer.id, [...chosen], ()=>{
        saving=true;
        return save();
      });
    } catch (e) {
      console.error('主线交付中断',e);
      error.textContent='交付中断，余额和物品已恢复。请重新确认。';
      update();
      return;
    }
    if (!result) {
      if(saving){
        error.textContent='存档未写入，余额和物品已恢复。请重试。';
        update();
        return;
      }
      error.textContent = '交付条件已变化，请取消后重新打开对话。';
      return;
    }
    box.close();
    onSuccess(result);
  };
  update();
  box.showModal();
}

function selectExchange(parent,profile,trader,offers,onSuccess,save){
  if(!offers.length||parent.querySelector('.pc-story-exchange[open]'))return;
  if(offers.length===1)return openExchange(parent,profile,trader,offers[0],onSuccess,save);
  const box=node(parent,'dialog','pc-story-exchange');
  box.setAttribute('aria-label','选择主线对话');
  box.addEventListener('close',()=>box.remove(),{once:true});
  box.addEventListener('keydown',event=>event.stopPropagation());
  node(node(box,'header'),'h2','','选择主线对话');
  const choices=node(box,'div','pc-story-choices');
  for(const offer of offers){
    const b=node(choices,'button','',(offer.chapter||'旅程')+' · '+offer.label);
    b.type='button';b.dataset.exchangeOffer=offer.id;
    b.onclick=()=>{
      if(!box.open)return;
      box.close();
      const live=storyOffers(profile,trader).find(o=>o.id===offer.id);
      if(live)openExchange(parent,profile,trader,live,onSuccess,save);
    };
  }
  const cancel=node(node(box,'footer'),'button','','取消');
  cancel.type='button';cancel.autofocus=true;cancel.dataset.exchangeAction='cancel';cancel.onclick=()=>box.close();
  box.showModal();
}

// A trading page reuses its controls when switching merchants.
export function bindStoryDialogue(view, outer, profile, getTrader, onSuccess, save) {
  if (!document.querySelector('link[data-story-exchange]')) {
    const link = node(document.head, 'link');
    link.dataset.storyExchange = '';
    link.rel = 'stylesheet';
    link.href = new URL('./pcStoryExchange.css', import.meta.url).href;
  }
  const handle = view.get('Tab Bar/DialogueStartButton');
  if (!handle) return () => {};
  const el = handle.el;
  el.dataset.pcCommand = 'dialogue';
  el.setAttribute('aria-haspopup', 'dialog');
  bindPCButton(handle, () => {
    const trader = getTrader();
    selectExchange(outer,profile,trader,storyOffers(profile,trader),onSuccess,save);
  });
  const refresh = () => {
    const label = storyOffers(profile,getTrader()).map(x=>x.label).join('、');
    el.setAttribute('aria-disabled', String(!label));
    el.setAttribute('aria-label', label ? '主线对话 · ' + label : '对话');
    el.tabIndex = label ? 0 : -1;
    el.title = label || '暂无可进行的主线对话';
  };
  refresh();
  return refresh;
}
