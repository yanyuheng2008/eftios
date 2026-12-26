// pcPrestigeView.js - 角色界面「转生」页 (离线端 level44 InventoryPrestigeTab = EFT.UI.Prestige.PrestigeScreen) 和转生流程 (level48 ObtainPrestigeScreen: 信息概览 → 物品转移 → 动画)。
// 尺寸、颜色、贴图照原版节点 (analysis/achievements/RE.md), 样式在 achievements.css。规则、备份、写存档在 prestige.js, 这里只管画和问。
// 原版没有第二次确认; 单机版清档没有客服能救, 所以在动画之前多问一次, 并写明备份在哪恢复。
import { unread } from './mail.js';
import { ITEMS } from './items.js';
import { sizeOf } from './itemSize.js';
import { SKILLS, levelInfo, skillLevel } from './progression.js';
import { streamItemIcon } from './itemicons.js';
import { createPCViewport } from './pcViewport.js';
import { toast, fmt } from './ui.js';
import { playClip } from './achievements.js';
import { areaLevels } from './hideout.js';
import { openCharacterPage, node, press, phoneSize } from './pcAchievementsView.js';
import { PRESTIGE_LEVELS, MAX_PRESTIGE, prestigeAsset, prestigeLevel, levelState, conditionRows, nextLevel, transferGrid, transferCheck, allowedItems } from './prestige.js';

const SKILL_ICONS = new URL('../assets/frontend/character/pc-ui/skills/', import.meta.url);
const picture = (src, cls = '', alt = '') => { const i = new Image(); i.src = src; i.alt = alt; i.className = cls; i.draggable = false; return i; };
const rewardImage = (r, big) => r.img ? prestigeAsset('reward/' + r.img + (big ? '_b' : '') + '.webp') : new URL(SKILLS[r.skill]?.icon || '', SKILL_ICONS).href;
const BLOCKED = { locked: '条件尚未满足', previous: '前序等级尚未领取' };   // ch.json Prestige/Levels/*

export function openPCPrestige(profile, save, onClose, { data, onSettings, embed, audio, obtain } = {}) {
  let level = nextLevel(profile) || MAX_PRESTIGE, picked = 0, page = null;
  function fill(host, phone) {
    const L = PRESTIGE_LEVELS[level - 1], st = levelState(profile, level), rows = conditionRows(profile, level), reward = L.rewards[picked] || L.rewards[0]; host.classList.add('pp-page');
    // 左: 解锁条件。同一类的归在一起 (原版一个条件块可以有几行)
    const cond = node('pp-col pp-cond'), list = node('pp-cond-list'); list.dataset.keepScroll = 'cond'; cond.append(node('pp-header', '解锁条件')); list.style.setProperty('--icon', 'url("' + prestigeAsset('reward/level' + level + '_b.webp') + '")');
    for (const group of new Set(rows.map(r => r.group))) {
      const mine = rows.filter(r => r.group === group), box = node('pp-cond-box' + (mine.every(r => r.ok) || st === 'claimed' ? ' ok' : '')); box.append(node('pp-cond-name', group));
      for (const r of mine) { const line = node('pp-cond-row' + (r.ok || st === 'claimed' ? ' ok' : '')); line.append(node('n', r.name, 'b'), node('d'), node('v', st === 'claimed' ? r.needText : r.haveText, 'b'), node('', '/', 'i'), node('', r.needText, 'span')); box.append(line); }
      list.append(box);
    }
    cond.append(list);
    // 中: 转生奖励 (格子 200×200, 宽图占两格)
    const mid = node('pp-col pp-rewards'), grid = node('pp-grid'), scroll = node('pp-grid-scroll'); scroll.dataset.keepScroll = 'rewards'; mid.append(node('pp-header', '转生奖励'));
    L.rewards.forEach((r, i) => {
      const b = press('pp-reward' + (r.wide ? ' wide' : '') + (i === picked ? ' on' : '') + (r.live ? '' : ' off') + (r.img ? '' : ' plain'), null, () => { picked = i; page.render(); }); b.dataset.reward = r.k; b.setAttribute('aria-pressed', String(i === picked));
      b.append(node('t', r.type, 'span'), node('n', r.name, 'span'), picture(rewardImage(r), '', '')); if (!r.live) b.append(node('tag', '本作没有', 'i')); grid.append(b);
    });
    scroll.append(grid); mid.append(scroll);
    // 右: 奖励概览
    const det = node('pp-col pp-detail'), pic = node('pp-pic' + (reward.img ? '' : ' plain')), name = node('pp-pic-name'); det.append(node('pp-header', '奖励概览'));
    name.append(node('', reward.type + '：', 'span'), node('', reward.name, 'b')); pic.append(picture(rewardImage(reward, true), '', reward.name), name);
    const info = node('pp-info'), chip = node('pp-chip' + (reward.live ? ' on' : ''), reward.live ? '可用' : '没有'); info.append(node('', '本作：', 'span'), chip);
    const words = node('pp-desc'); words.dataset.keepScroll = 'desc'; words.append(node('', '介绍：', 'small'), node('', reward.desc || '', 'p')); det.append(pic, info, words);
    // 下: 领取按钮和 6 档
    const claim = node('pp-claim'), ready = st === 'ready' && !embed;
    if (ready) { const b = press('pp-obtain', '领取', () => openObtain({ profile, level, audio, obtain, done: () => page.close('menu') })); b.dataset.pcCommand = 'prestige-claim'; claim.append(b); }
    else claim.append(node(st === 'claimed' ? 'pp-claimed' : 'pp-blocked', embed ? '战局中不可用' : st === 'claimed' ? '已领取' : BLOCKED[st] || ''));
    const levels = node('pp-levels'); for (const x of PRESTIGE_LEVELS) { const s = levelState(profile, x.level), b = press('pp-level ' + s + (x.level === level ? ' on' : ''), null, () => { level = x.level; picked = 0; page.render(); }); b.dataset.level = x.level; b.setAttribute('aria-label', '转生 ' + x.level + ' 级'); b.setAttribute('aria-pressed', String(x.level === level)); b.append(picture(prestigeAsset('reward/level' + x.level + '.webp'))); levels.append(b); }
    const tabs = node('pp-tabs'); tabs.append(cond, mid, det);
    if (phone) host.append(levels, tabs, claim); else host.append(tabs, claim, levels);
  }
  page = openCharacterPage('prestige', profile, save, onClose, { fill, label: '转生', data, onSettings, embed });
  return page;
}

// ---------------- 转生流程 ----------------
// obtain(level, items): main.js 给的, 备份 + 写存档 + 换成新角色, 失败抛错 (存档没动)。done: 全部看完以后
export function openObtain({ profile, level, audio, obtain, done }) {
  const L = PRESTIGE_LEVELS[level - 1], screen = node('ob-screen'), stage = node('ob-stage'), picks = transferGrid(level); let viewport = null, step = 'info', onlyAllowed = false, busy = false, closed = false, timers = [];
  screen.setAttribute('role', 'dialog'); screen.setAttribute('aria-modal', 'true'); screen.setAttribute('aria-label', '转生 ' + level + ' 级'); screen.append(stage); document.body.append(screen);
  // 选中的物品只记下来, 不从仓库里拿走: 取消、关网页都不影响存档
  const chosen = new Map();   // 仓库里的物品 → 右边格子里的影子
  function close() { if (closed) return; closed = true; timers.forEach(clearTimeout); viewport?.close(); removeEventListener('keydown', key, true); removeEventListener('resize', layout); screen.remove(); }
  function key(e) { if (e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); if (screen.querySelector('.ob-ask')) screen.querySelector('.ob-ask').remove(); else if (step === 'info') close(); else if (step === 'transfer') { step = 'info'; render(); } }
  function layout() { const phone = phoneSize(); if (screen.dataset.phone === String(phone)) { if (step === 'transfer') cells(); return; } screen.dataset.phone = phone; viewport?.close(); viewport = null; stage.className = phone ? 'ob-stage phone' : 'ob-stage pc-stage'; stage.removeAttribute('style'); if (!phone) viewport = createPCViewport(screen, stage, () => { if (step === 'transfer') cells(); }); if (step === 'info' || step === 'transfer') render(); }
  const caption = sub => { const c = node('ob-caption'); c.append(node('', '转生', 'h1'), node('', sub, 'h2')); return c; };
  const icon = (n, cls = '') => n >= 1 && n <= MAX_PRESTIGE ? picture(prestigeAsset('reward/level' + n + '_b.webp'), cls, '转生 ' + n + ' 级') : node(cls);
  function buttons(next, back) { const b = node('ob-buttons'); for (const [t, run, id] of [next, back]) { if (!t) continue; const x = press('ob-button', t, run); x.dataset.pcCommand = 'obtain-' + id; b.append(x); } return b; }

  function info() {
    const icons = node('ob-icons'), gold = node('ob-gold'), block = node('ob-block'); icons.append(icon(level - 1, 'side'), icon(level), node('side'));
    gold.append(node('', '恭喜，你已经满足了所有转生条件！', 'p'), node('', '在进行转生后，你将会从头开始游戏，\n但你可以保留部分装备与技能', 'p'));
    const S = Math.round(L.skills * 100), M = Math.round(L.mastering * 100), col = (cls, title, lines) => { const c = node('ob-col ' + cls); c.append(node('ob-col-head', title)); const u = node('', null, 'ul'); for (const [a, b] of lines) { const li = node('', a, 'li'); if (b) li.append(node('', b, 'small')); u.append(li); } c.append(u); return c; };
    const items = [...profile.stash.walk()].length + profile.loadout.allItems().length, tasks = Object.values(profile.quests?.tasks || {}).filter(t => t.s === 'success').length, areas = Object.values(areaLevels(profile)).reduce((a, b) => a + b, 0);
    const best = Object.keys(SKILLS).map(id => [SKILLS[id].name, skillLevel(profile.career, id)]).filter(x => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0] + ' ' + x[1] + ' 级').join('、');
    const cols = node('ob-cols'); cols.append(
      col('save', '保留', [[S + '% 技能', best ? '现在最高：' + best : ''], [M + '% 专精'], ['成就'], ['角色资料', '战绩、击杀数、在线时间'], ['转生进度'], ['自己挑的物品', L.grid[0] + '×' + L.grid[1] + ' 格，下一步选']]),
      col('lost', '重置', [['商人信任度', '所有商人回到初始'], ['任务进度', '已完成的 ' + tasks + ' 个任务全部重来'], ['角色等级', levelInfo(profile.career.xp).level + ' 级 → 1 级'], ['物品', '仓库和身上的 ' + items + ' 件，连同 ₽' + fmt(profile.money)], ['藏身处升级进度', '共 ' + areas + ' 级，全部拆掉']]));
    const head = node('ob-logo'); head.append(picture(prestigeAsset('ui/o-eft.png'))); block.append(head, cols);
    return [caption('信息概览'), icons, gold, block, node('ob-tip', '转生前会自动备份整份存档，后悔了可以在「设置 → 游戏」里恢复一次。'), buttons(['下一步', () => { step = 'transfer'; render(); }, 'next'], ['返回', close, 'back'])];
  }
  // ---- 物品转移: 左边是能带走的格子, 右边是仓库。点一下就带上 / 放回 ----
  function tile(e, grid, { cls = '', run, title }) {
    const d = ITEMS[e.item.id], [w, h] = grid.dims(e), b = press('ob-item' + cls, null, run); b.style.cssText = 'left:calc(var(--c)*' + e.x + ');top:calc(var(--c)*' + e.y + ');width:calc(var(--c)*' + w + ');height:calc(var(--c)*' + h + ')'; b.title = title || d.name; b.dataset.item = e.item.id;
    const art = node('ob-art'), [aw, ah] = sizeOf(e.item); art.style.cssText = 'width:calc(var(--c)*' + aw + ');height:calc(var(--c)*' + ah + ')' + (e.rot ? ';transform:translateX(calc(var(--c)*' + w + ')) rotate(90deg)' : ''); b.append(art, node('ob-item-name', (d.short || d.name).trim(), 'span')); if (e.item.count > 1) b.append(node('ob-item-count', String(e.item.count), 'i'));
    queueMicrotask(() => { if (b.isConnected) streamItemIcon(b, e.item, url => { art.replaceChildren(picture(url)); }); }); return b;
  }
  const gridBox = (w, h) => { const g = node('ob-grid'); g.style.cssText = 'width:calc(var(--c)*' + w + ');height:calc(var(--c)*' + h + ')'; g.dataset.cols = w; return g; };
  function toggle(item) {
    if (chosen.has(item)) { picks.items = picks.items.filter(e => e.item !== chosen.get(item)); chosen.delete(item); return render(); }
    const bad = transferCheck(item, level); if (bad) return toast(bad);
    const shadow = { ...item }; delete shadow.contents; if (!picks.add(shadow)) return toast('格子里放不下了（' + L.grid.join('×') + '）'); chosen.set(item, shadow); render();
  }
  function transfer() {
    const box = node('ob-transfer'), left = node('ob-carry'), right = node('ob-stash'), carry = gridBox(...L.grid), back = new Map([...chosen].map(([a, b]) => [b, a]));
    const lh = node('ob-bar'); lh.append(node('', '向自己发送物品', 'b'), node('', '(' + L.grid.join('x') + ')', 'span')); for (const e of picks.items) carry.append(tile(e, picks, { run: () => toggle(back.get(e.item)), title: ITEMS[e.item.id].name + '（点一下放回）' }));
    const lb = node('ob-carry-box'); lb.append(carry); left.append(lh, lb, node('ob-tip', '点仓库里的物品就带上，再点一下放回。没选的都会清掉。'));
    const rh = node('ob-bar'), sw = press('ob-allow' + (onlyAllowed ? ' on' : ''), '显示允许的物品', () => { onlyAllowed = !onlyAllowed; render(); }); sw.setAttribute('aria-pressed', String(onlyAllowed)); rh.append(node('', '仓库', 'b'), node('', '₽' + fmt(profile.money), 'span'), sw);
    const scroll = node('ob-scroll'); scroll.dataset.obScroll = ''; let any = false;
    for (const grid of [profile.stash, profile.stash.table]) {
      if (!grid?.items.length) continue; if (grid !== profile.stash) scroll.append(node('ob-sub', '整理台'));
      const g = gridBox(grid.w, Math.max(...grid.items.map(e => e.y + grid.dims(e)[1])));
      for (const e of grid.items) { const bad = transferCheck(e.item, level); if (bad && onlyAllowed) continue; any = true; g.append(tile(e, grid, { cls: (bad ? ' no' : '') + (chosen.has(e.item) ? ' on' : ''), run: () => toggle(e.item), title: ITEMS[e.item.id].name + (bad ? '：' + bad : '') })); }
      scroll.append(g);
    }
    if (!any) scroll.append(node('ob-tip', '仓库里没有能带走的物品。这一档允许 ' + allowedItems(level).length + ' 种。'));
    right.append(rh, scroll); box.append(left, right);
    return [caption('物品转移'), icon(level, 'ob-transfer-icon'), box, buttons(['下一步', ask, 'next'], ['返回', () => { step = 'info'; render(); }, 'back'])];
  }
  function cells() { for (const [sel, cols] of [['.ob-carry-box', L.grid[0]], ['.ob-scroll', profile.stash.w]]) { const e = stage.querySelector(sel); if (e) { const st = getComputedStyle(e), w = e.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight), c = Math.max(20, Math.min(stage.classList.contains('phone') ? 46 : 63, Math.floor(w / cols))); e.style.setProperty('--c', c + 'px'); } } }
  function ask() {
    const box = node('ob-ask'), card = node('ob-ask-card'); card.append(node('', '确定转生到 ' + level + ' 级？', 'h3'), node('', '等级、物品、现金、任务、商人信任度和藏身处会全部清空，从头开始。带走 ' + chosen.size + ' 件物品，保留 ' + Math.round(L.skills * 100) + '% 技能和 ' + Math.round(L.mastering * 100) + '% 专精。', 'p'), node('', '会先自动备份存档，可以在「设置 → 游戏」里恢复一次；恢复以后，转生之后玩的进度就没有了。', 'p')); if (unread(profile).clips) card.append(node('', '「消息」里还有 ' + unread(profile).clips + ' 封信的附件没收取，转生后会一起清掉。', 'p'));
    const go = press('danger', '确定转生', commit), no = press('', '再想想', () => box.remove()), foot = node('ob-ask-foot'); go.dataset.pcCommand = 'obtain-confirm'; no.dataset.pcCommand = 'obtain-cancel'; foot.append(no, go); card.append(foot); box.append(card); stage.append(box); no.focus({ preventScroll: true });
  }
  function commit() {
    if (busy) return; busy = true;
    try { obtain(level, [...chosen.keys()]); } catch (e) { console.error('prestige', e); busy = false; screen.querySelector('.ob-ask')?.remove(); toast(e.message); return; }
    animate();
  }
  // ---- 动画: 存档这时已经写好了, 中途关网页也没事 ----
  function animate() {
    step = 'anim'; stage.replaceChildren(); const box = node('ob-anim'), v = document.createElement('video'); v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto'; v.src = prestigeAsset('video/prestige_' + level + '.mp4'); box.append(v); stage.append(box);
    let ended = false; const end = () => { if (ended || closed) return; ended = true; finish(box); };
    v.onended = end; v.onerror = end; timers.push(setTimeout(end, 7000)); playClip(audio, prestigeAsset('audio/prestige_' + level + '.m4a')); Promise.resolve(v.play?.()).catch(end); box.onclick = end;
  }
  function finish(box) {
    step = 'done'; const words = node('ob-done'); words.append(node('', '转生 ' + level + ' 级', 'h1'), node('', '带走的物品和奖励在「消息」里收取。奖励：' + L.rewards.filter(r => r.item).map(r => r.name).join('、') + '。' + (L.rewards.some(r => r.k === 'EnvironmentUI') ? '新的主菜单背景在「设置 → 游戏」里换。' : ''), 'p'));
    const b = press('ob-button', '从头开始', () => { close(); done?.(); }); b.dataset.pcCommand = 'obtain-done'; words.append(b); box.replaceChildren(icon(level, 'ob-final'), words);
  }
  function render() {
    if (closed) return; const top = stage.querySelector('[data-ob-scroll]')?.scrollTop || 0; stage.replaceChildren(...(step === 'transfer' ? transfer() : info())); stage.dataset.step = step; stage.style.setProperty('--bg', 'url("' + prestigeAsset('ui/o-background.webp') + '")');
    if (step === 'transfer') { cells(); const s = stage.querySelector('[data-ob-scroll]'); if (s) s.scrollTop = top; }
  }
  addEventListener('keydown', key, true); addEventListener('resize', layout); layout();
  return { close };
}
