import { bindCash, cashBalances, savedMoney } from './cashBalance.js';
import { withAccess, claimRaid, freeRaid, ownsRaid, storageFailure, retrySettlement } from './raidGuard.js';
import { localId } from './raidLease.js';
import { prepareResults } from './resultAssets.js';
// main.js - 入口: 载入地图, 菜单 / 仓库配装 / 商人 / 出战 / 结算 / 存档
import './viewfix.js';   // 最先载入: 补 iPad 桌面图标打开时少报的高度
import { cache, ready as cacheReady, onCache, meter, mb, refreshManifest, renewRoot, retryMirrors } from './assetCache.js';   // 素材存在本机: 必须第一个引用 (它换掉 fetch, 后面的脚本取素材都经过它)
import { canFull, bindFull, resumeFull, homeTip } from './fullscreen.js';   // 安卓全屏按钮 / iOS「添加到主屏幕」提示
import './touchguard.js';   // 挡掉浏览器自己的双指 / 双击放大
import { startOnline } from './onlineCount.js';
import { showBrowserTip } from './browserTip.js';
import { settings, openSettings, applySettings, applyVideo } from './settings.js';
import * as THREE from '../lib/three.module.js';
import { GameMap } from './map.js';
import { Raid } from './raid.js';
import { loadSpawns } from './spawns.js';
import { Input, HUD } from './hud.js';
import { Audio } from './audio.js';
import { Loadout, walkGrid, drainRefit, resettle, roomy } from './inventory.js';
import { Stash } from './stash.js';
import { careerFrom, levelInfo, settleCareer, SKILLS, weaponClass, bindHideoutBonus } from './progression.js';
import { watchContext } from './ctxguard.js';
import { statsFrom, beginRaid, endRaid as recordRaid, RaidTally } from './careerStats.js';
import { openResult } from './resultView.js';
import { blackScreen } from './deathcam.js';
import { MenuMusic } from './menuMusic.js';
import { openPCOverall } from './pcOverallView.js';
import { openPCMap, questPoints } from './raidMapView.js';
import { loadHeadsets } from './headset.js';
import { bestOffer, buy, sell, quoteSale, loyalty, bestRepair, DEALERS } from './trading.js';
import { buildMarket } from './buildMarket.js';
import { openTrading } from './traderView.js';
import { fleaFrom, settleFlea, loadFlea } from './flea.js';
import { fleaPrices } from './fleaPrices.js';
import { PlayerMarket } from './playerMarket.js';
import { bindWish, wishFrom } from './wishlist.js';
import { mailFrom, post, SYSTEM } from './mail.js';
import { bindMail, mailChip, flushMail, setMailPage } from './mailView.js';
import { fixGuards } from './magMigration.js';
import { loadQuests, questsFrom, migrateLegacy, QuestRaid, bindQuestMoney } from './quests.js';
import { storyArrival, streetAccess } from './story.js';
import { ITEMS, makeItem, loadItemDB, LEGACY, restoreItemUids } from './items.js';
import { loadMalf } from './malfunction.js';
import { ItemModels } from './itemmodels.js';
import { opaqueOrder, transparentOrder } from './drawsort.js';
import './skelring.js';
import { MOBILE } from './platform.js';
import { restoreItem } from './itemTree.js';
import { renew } from './gearMods.js';
import { renameMags, fixMags } from './magMigration.js';
import { grantStarterGuns, giftText, grantSpareMags } from './starterKit.js';
import { scavLoadout } from './scavLoadout.js';
import { sortieHint } from './magload.js';
import { initIcons, keepPrograms } from './itemicons.js';
import { hookLens } from './lens.js';
import { hookWorn } from './gearModel.js';
import { Characters } from './characters.js';
import { $, el, fmt, toast } from './ui.js';

import { openKit, picture } from './kit.js';
import { deployScreen, deploy, hideDeploy, dropProxies, restProxies } from './deploy.js';
import { sweep, dropRetired, watchPrograms } from './assetKeep.js';   // 跨局留着的模型和贴图按字节设上限
import { trimBotAnims } from './tpweapon.js';
import { openLocationSelect } from './locsel.js';
import { accessCard, spendCard } from './mechs.js';
import { loadRules } from './raidrules.js';
import { welcomeScreen, chooseSide } from './launcher.js';
import { openMainMenu, openRaidSide, closeMainMenu } from './mainMenu.js';
import { loadHideout, hideoutFrom, applyStash, bindHideoutLoyalty, applyVitals, storeVitals, xpRate, skillBoost, questMoneyRate, areaLevel, isPowered, onHideout, HIDEOUT, AREA as HIDEOUT_AREA } from './hideout.js';
import { openHideout } from './hideoutView.js';
import { openBenchFrom } from './benchEntry.js';
import { openHandbook } from './handbook.js';
import { EDITION, applyEdition, grantEdition, editionText } from './edition.js';
import { gameStorage, checkOwner, PROFILE, writeSafe, readSafe, keepBefore, readBefore, safeStorage, askPersist, SaveFull } from './saveStore.js';
import { grantKnife, knifeLocked } from './melee.js';
import { achievementsFrom, checkAchievements, backfillAchievements, notifyAchievements, AchievementRaid } from './achievements.js';
import { prestigeFrom, prestigeLevel, obtainPrestige, readBackup, restoreBackup, registerPrestigeItems } from './prestige.js';
import { MENU_THEMES, bindMenuTheme } from './menuEnv.js';
import { openPCAchievements } from './pcAchievementsView.js';
import { openPCPrestige } from './pcPrestigeView.js';
import { bodyEffects } from './healthModel.js';
import { setNames, setState, startSet, pauseSet, jobs } from './assetDownload.js';
import { setupAccount } from './accountView.js';
import { transitFrom, ticket, bodyOf, putBody, askTransit, canArrive, consumeTransit } from './transit.js';
import { prepareTerminalRaid } from './terminalRaid.js';
import { placeName } from './deploy.js';

const SAVE_KEY = PROFILE;   // sdc_profile_v1; 两份轮换 + 校验见 saveStore.js
const state = { map: null, renderer: null, profile: null, raid: null };
window.sdc = state; // 调试句柄
bindWish(() => state.profile, () => { if (!state.raid) save(); });   // 战局里先不写存档 (身上的东西还没结算), 打完一局一起存

// 玩家自带一把刀: 新档选完阵营发、旧档刀鞘空着也补 (USEC = ER Fulcrum, BEAR = 6h5, 离线端新档默认)。刀死了不掉, 所以只有自己放进仓库才会空着
function equipKnife(fresh = false) { const p = state.profile; if (!p) return; const knife = grantKnife(p.loadout, String(p.side || 'usec').toLowerCase(), makeItem), kit = grantEdition(p, fresh ? undefined : items => { post(p, SYSTEM, { k: 'edition' }, { items }); return { mail: true }; }); if (kit) toast(editionText(kit)); if (knife || kit) save(); }   // 顺带发最高档版本的起始物资 (edition.js): 新档直接在仓库里, 旧档照离线端升级版本那样发到消息里
function newProfile() {
  const stash = new Stash(EDITION.cols, EDITION.rows); const give = (id, n) => { const it = makeItem(id, n); if (ITEMS[id].cat === 'weapon') it.loaded = ITEMS[id].mag; renew(it); stash.add(it); };
  give('ak74n'); give('a545', 60); give('a545', 60); give('a545', 60); give('pm'); give('a9x18', 50); give('a9x18', 50); give('bandage'); give('bandage'); give('ai2'); give('ai2'); give('water'); give('crackers'); give('paca'); give('bp_berkut'); give('rig_scav'); give('kolpak'); give('painkil'); give('splint');
  const kit = { stash }; grantStarterGuns(kit); grantSpareMags(kit);   // 自带的刀按阵营发, 见 equipKnife   // 满改枪和物资 (starterKit.js / starterSupplies.js), 发过的标记在 kit.gifts
  return bindCash({ _sdcOwner: gameStorage().subject, _sdcMarket: state.profile?._sdcMarket, money: 400000, gifts: { ...kit.gifts, cashV1:true, gunSizes: Date.now(), plates: Date.now() }, career:careerFrom(), stash, loadout: new Loadout(), stats: statsFrom({ raids: 0, extracts: 0, kills: 0, deaths: 0, earned: 0 }), created: Date.now(), side: null, quests: questsFrom(null), hideout: hideoutFrom(null, stash), achievements: achievementsFrom({}), prestige: prestigeFrom(null) }, !!account.sync?.economy);   // side null = 新档, 还没选阵营 (launcher.js)
}
// 在线时长 (角色总览「在线」): 页面在前台、存档已载入的时间 → stats.online。单独存在 ONLINE_KEY (按建档时间 created 对应存档, 重置存档自然归零),
// 不进存档 JSON: 时间流逝不算存档变化 (「什么都没变」的存档前后、刷新前后要逐字节一致, test_stash_browser)。开局 / 结算 / 打开总览 / 转入后台时结算。
const ONLINE_KEY = 'sdc_online_v1';
let onlineMark = 0, onlineFor = null;   // onlineFor: 计时对应的存档 (重置存档后不把旧档的时间记到新档)
function flushOnline() {
  const p = state.profile, now = performance.now();
  if (p?.stats && onlineMark && onlineFor === p) { p.stats.online += (now - onlineMark) / 1000; try { gameStorage().setItem(ONLINE_KEY, JSON.stringify({ created: p.created ?? null, sec: p.stats.online })); } catch {} }
  onlineFor = p; onlineMark = p && !document.hidden ? now : 0;
}
function readOnline(p) { try { const o = JSON.parse(gameStorage().getItem(ONLINE_KEY)); return o && o.created === (p.created ?? null) && Number.isFinite(o.sec) ? o.sec : null; } catch { return null; } }
document.addEventListener('visibilitychange', flushOnline); window.addEventListener('pagehide', flushOnline);
const pack = p => JSON.stringify({ _sdcOwner: p._sdcOwner, _sdcMarket: p._sdcMarket, money: savedMoney(p), gifts: p.gifts, career:p.career, stash: p.stash, loadout: p.loadout, stats: { ...p.stats, online: undefined }, created: p.created, side: p.side, edition: p.edition, quests: p.quests, hideout: p.hideout, achievements: p.achievements, prestige: p.prestige, flea: p.flea, wish: p.wish, mail: p.mail, unknown: p.unknown?.length ? p.unknown : undefined, transit: p.transit || undefined });
let saveWarned = 0;
function save() {
  if (state.restored) return;
  try { if (writeSafe(SAVE_KEY, pack(state.profile)) === 'single' && !saveWarned) { saveWarned = Infinity; toast('存好了，但浏览器的存储空间快满了，没地方留备份。可以在 设置 → 缓存 里导出存档。'); } return true; }
  catch (e) { console.error(e); if (performance.now() - saveWarned > 60000 || !saveWarned) { saveWarned = performance.now(); toast(e instanceof SaveFull ? '存储空间满了，刚才的进度没存下来，之前的存档还在。到 设置 → 缓存 里清掉素材，或者导出存档。' : e.message); } }
}   // restored: 刚恢复了转生前的存档, 等网页重新载入, 别拿内存里的盖掉
// 存档里有、物品库里没有的物品编号 (物品库是旧的, 或者存档来自更新的版本)
function strangers(o) { const out = new Set(), walk = v => { if (!v || typeof v !== 'object') return; if (typeof v.id === 'string' && 'uid' in v && !ITEMS[v.id] && !ITEMS[LEGACY[v.id]]) out.add(v.id); for (const k in v) if (k !== 'unknown') walk(v[k]); }; for (const k of ['stash', 'loadout', 'mail', 'flea', 'hideout']) walk(o?.[k]); return [...out]; }
// 多半是这台设备上的素材旧了 (清单来得慢、网页开着没关): 拿新清单重新载入网页, 存档一个字不动。十分钟里只试一次, 免得来回刷
async function renewOnce() {
  try { if (Date.now() - +sessionStorage.getItem('sdc_renew') < 6e5) return false; sessionStorage.setItem('sdc_renew', Date.now()); } catch { return false; }
  loadText('这台设备上的素材旧了，正在更新…'); if (!await renewRoot()) return false; try { sessionStorage.setItem('sdc_renewed', '1'); } catch {} location.reload(); return true;
}
let strange = [];
function migrate(o) { // 旧存档 key -> 新物品库
  const fix = (it) => { if (!it) return it; if (it.contents) fixGrid(it.contents); if (!ITEMS[it.id]) { const m = LEGACY[it.id]; if (m && ITEMS[m]) it.id = m; else { strange.push(it); return null; } } return it; };   // 不认识的不能扔: 收进 strange, 跟着存档走 (revive)
  const fixGrid = (g) => { if (!g) return g; g.items = (g.items || []).filter(e => fix(e.item)); return g; };
  fixGrid(o.stash); fixGrid(o.stash.table); if (o.loadout) { fixGrid(o.loadout.pockets); fixGrid(o.loadout.secure); fixGrid(o.loadout.special); fixGrid(o.loadout.rigGrid); fixGrid(o.loadout.bpGrid); for (const k in o.loadout.slots) o.loadout.slots[k] = fix(o.loadout.slots[k]); }
  return o;
}
function revive(text) { const named = renameMags(text), o = JSON.parse(named); if (!o?.stash) throw Error('存档不完整');
  restoreItemUids(o);
  strange = []; const mags = fixMags(o); if (!o.gifts?.valGuard) { fixGuards(o); o.gifts = { ...o.gifts, valGuard: Date.now() }; } migrate(o); drainRefit(null); o.stash.h = Math.max(o.stash.h || 0, EDITION.rows);   // 先扩到最高档的行数 (applyEdition 也会扩), 变大的枪才有地方重摆
  const p = { _sdcOwner: o._sdcOwner, _sdcMarket: o._sdcMarket, money: o.money, gifts: o.gifts || {}, career:careerFrom(o.career,o.stats), stash: Stash.from(o.stash), loadout: Loadout.from(o.loadout), stats: statsFrom(o.stats?.active?.fatal ? { ...o.stats, active:null } : o.stats), pendingDeath:o.stats?.active?.fatal, created: o.created, side: o.side, edition: o.edition, quests: questsFrom(o.quests), achievements: achievementsFrom(o.achievements), prestige: prestigeFrom(o.prestige), flea: fleaFrom(o.flea), wish: wishFrom(o.wish), mail: mailFrom(o.mail) }; p.transit = transitFrom(o.transit, p); const sec = readOnline(p); if (sec != null) p.stats.online = Math.max(p.stats.online, sec); const off = p.loadout.evicted || [], refit = drainRefit(roomy(p.stash)) - off.length, out = p.stash.table.items.length; p.unclash = off.length > 0; delete p.loadout.evicted;
  if (refit > 0) state.saveNote = '枪的格数、口袋和安全箱的规则照离线端改过，' + refit + ' 件原来的位置放不下，挪到了仓库' + (out ? '（整理台里现在有 ' + out + ' 件）' : '') + '，没有丢。'; if (off.length) state.saveNote = (refit > 0 ? state.saveNote : '') + '带防弹的胸挂和护甲不能一起穿（照离线端），「' + off.map(it => ITEMS[it.id].name).join('」「') + '」已脱下放回仓库，没有丢。';
  p.hideout = hideoutFrom(o.hideout, p.stash); applyStash(p); applyEdition(p); const kept = [...(o.unknown || []), ...strange], box = { stash: { items: kept.filter(it => ITEMS[it.id]).map(item => ({ item })) } }; strange = []; migrate(box);
  const back = box.stash.items.map(e => { restoreItem(e.item); return e.item; }); p.unknown = [...kept.filter(it => !ITEMS[it.id]), ...strange]; if (back.length) p.stash.receiveScav(back);   // 以前不认识、现在认识了的还给玩家
  if (mags.extra.length) p.stash.receiveScav(mags.extra); p.magFix = named !== text || mags.rounds ? { spear: text.includes('"mag_spear_50"'), rounds: mags.rounds } : null; p.resling = !!ITEMS[o.loadout?.slots?.secondary?.id]?.holster || !!ITEMS[o.loadout?.slots?.primary?.id]?.holster; return bindCash(p, !!(p._sdcOwner && account.sync?.economy)); }   // resling: 旧档的手枪刚从背部 / 主武器槽挪进枪套 (Loadout.rack), 不进存档
// 主份读不出来用同区备份；有进度但无法读取时停止，不用新档覆盖。
function load() {
  const st = gameStorage(), raw = st.getItem(SAVE_KEY);
  const r = readSafe(SAVE_KEY, t => { checkOwner(t, st.subject); return revive(t); });
  if (!r.value && (raw !== null || st.getItem(SAVE_KEY + '_bak') !== null || account.sync?.rec?.rev))
    throw Error('本机存档无法安全读取，已保留原件，没有开新档。请联系管理员或用另一台设备登录。');
  if (r.from === 'backup') state.saveNote = '存档读取出错，已换成上一份（' + new Date(r.at).toLocaleString('zh-CN') + ' 存的）。';
  if (r.value && !r.value.gifts?.unheardKit && keepBefore(SAVE_KEY, 'unheard') === 'full') state.saveNote = (state.saveNote || '') + '浏览器的存储空间快满了，升级前的存档没能另存一份。可以在 设置 → 缓存 里导出存档。';   // 升到最高档 (edition.js) 之前先原样留一份
  // 枪的格数照离线端 (itemSize.js) 之前的旧档: 枪变大要重新摆, 动之前原样留一份
  const full = () => { state.saveNote = (state.saveNote || '') + '浏览器的存储空间快满了，改之前的存档没能另存一份。可以在 设置 → 缓存 里导出存档。'; }; let kept = '';
  if (r.value && !r.value.gifts.gunSizes) { kept = keepBefore(SAVE_KEY, 'gunsize'); if (kept === 'full') full(); r.value.gifts = { ...r.value.gifts, gunSizes: Date.now() }; }
  if (r.value && !r.value.gifts.plates) { if (kept !== 'kept') { kept = keepBefore(SAVE_KEY, 'plates'); if (kept === 'full') full(); } r.value.gifts = { ...r.value.gifts, plates: Date.now() }; }   // 护甲的插板从此单独一件 (gearMods.js): 只加不减, 照例先原样留一份
  if (r.value?.resling && !kept && keepBefore(SAVE_KEY, 'holster') === 'full') full();   // 手枪挪进新的枪套槽之前也留一份 (上面刚留过的是同一份, 不重复占地方)
  if (r.value?.unclash && !kept && !r.value.resling && keepBefore(SAVE_KEY, 'armorrig') === 'full') full();   // 防弹胸挂和护甲同穿的旧档: 脱下护甲之前也留一份
  if (r.value?.magFix) {   // 默认弹匣照离线端改 (magMigration.js): 动之前也留一份
    if (kept !== 'kept' && keepBefore(SAVE_KEY, 'mags') === 'full') full(); const { spear, rounds: n } = r.value.magFix, say = [spear && 'SPEAR 的 50 发弹匣离线端没有，换成了 20 发的', n && '多出来的 ' + n + ' 发子弹放回了仓库，没有丢'].filter(Boolean); if (say.length) state.saveNote = (state.saveNote || '') + '弹匣照离线端改过：' + say.join('，') + '。';
  }
  if (r.value && raw && !r.value.gifts.cashV1) {
    if (kept !== 'kept' && keepBefore(SAVE_KEY, 'cashV1') === 'full') full();
    r.value.gifts.cashV1 = true;
  }
  return r.value;
}
// 导入存档前试读一遍: 返回摘要, 读不了就抛错。missing = 这个版本没有的物品件数 (还没点「开始」时物品库没载, 只查结构)
state.saveBefore = (name = 'unheard') => readBefore(SAVE_KEY, name);   // 升级前那份 {text, at}
state.checkSave = text => {
  const o = JSON.parse(renameMags(text)); if (!o?.stash?.items || !o.loadout) throw Error('内容不完整'); const info = { level: levelInfo(o.career?.xp || 0).level, money: cashBalances(o).rouble, raids: o.stats?.raids, missing: 0 }; if (!state.items) return info;
  const walk = v => { if (!v || typeof v !== 'object') return; if (typeof v.id === 'string' && 'uid' in v && !ITEMS[v.id] && !ITEMS[LEGACY[v.id]]) info.missing++; for (const k in v) walk(v[k]); }; walk(o.stash); walk(o.loadout); walk(o.mail); revive(text); return info;
};

// 载入界面的文字和进度条。有素材在现下载时, 文字后面带真实字节, 进度条在这一步里按字节往前走
const loading = { line: '', at: 0, of: 0, timer: 0, all: null, step: null };
function loadText(line, at = 0, of = 0) {
  Object.assign(loading, { line, at, of, step: meter() }); if (!loading.timer) { loading.all = meter(); loading.timer = setInterval(paintLoad, 200); } paintLoad();
}
function paintLoad() {
  const L = loading; if (!$('#loading').classList.contains('show') || !$('#load-back').hidden) {   // 返回键露出来 = 已经载入失败: 别让还在跑的进度盖掉错误文字
    clearInterval(L.timer); L.timer = 0; return; }
  $('#loadtext').textContent = L.line + (L.all.net > 1e5 ? '　已下载 ' + mb(L.all.net) : ''); if (L.of) $('#loadbar').style.width = (L.at + (L.step.net && L.step.want ? L.step.got / L.step.want * .9 : 0)) / L.of * 100 + '%';
}
onCache(what => { if (what === 'full') toast('这台设备的空间满了，新的素材不再存下来，游戏照常玩。可以在 设置 → 缓存 里清理。'); });
state.cache = window.sdcCache = cache;   // 调试
function showScreen(id) { for (const s of document.querySelectorAll('.screen')) s.classList.remove('show'); if (id) $(id).classList.add('show'); }

// 启动只展示轻量入口。点「开始游戏」后才初始化 WebGL、存档及地图。
state.audio = new Audio(); state.music = new MenuMusic(state.audio);
bindMail({ profile: () => state.profile, save: () => { if (!state.raid) save(); }, audio: state.audio, busy: () => !!state.raid || !!state.mailHold, picture });   // 消息窗口 (mailView.js); 战局里和结算页先不弹来信提示
applySettings(state);
const enter = () => showScreen('#entry');
welcomeScreen($('#entry'));   // 首屏 = PC 版欢迎页 (launcher.js), 「下一步」仍是 #play
startOnline();   // 主页的在线人数 (onlineCount.js)
showBrowserTip();
const account = state.account = setupAccount(state);   // 登录 / 注册和服务端存档 (accountView.js); 服务器没有账号功能时什么都不做
// A guest must never connect to the shared book, price feed or its cached reference prices.
fleaPrices.account = () => account.sync?.loggedIn && account.sync.matches() && !state.restored ? account.sync.rec : null;
account.sync?.listeners.add(() => { if (!account.sync.loggedIn) fleaPrices.stop(); });
const playerMarket = account.sync?.loggedIn && new PlayerMarket({
  sync: account.sync, profile: () => state.profile, save,
  ready: () => !state.restored && !state.raid && !state.settlementPending && !state.mailHold
});
const audioInit = () => state.audio.init();
// WebKit may interrupt an already-unlocked context on backgrounding or calls.
// Retry on a trusted gesture even after an earlier resume() was rejected.
for (const event of ['pointerdown','touchend','keydown']) {
  document.addEventListener(event, audioInit, {capture:true, passive:true});
}
const restoreAudio = () => {
  if (document.hidden) state.audio.stopGuns();
  else if (state.audio.ctx) audioInit();
};
document.addEventListener('visibilitychange', restoreAudio);
window.addEventListener('pageshow', restoreAudio);
if (canFull()) { $('#entry-full').hidden = false; bindFull($('#entry-full')); $('#play').addEventListener('click', resumeFull, true); } homeTip($('#entry'));
$('#entry-settings').onclick = () => openSettings(state);
$('#edit-name').onclick = () => openSettings(state,'game');
$('#battle-settings').onclick = () => { if(state.raid && !state.raid.paused && !state.raid.player.body.dead) openSettings(state); };
$('#entry-news').onclick = () => { $('#notice').hidden = false; };
$('#notice-close').onclick = () => { $('#notice').hidden = true; };
function clearLoadFailure() {
  $('#loading').classList.remove('failed');
  $('#load-retry').hidden = $('#load-back').hidden = true;
}
$('#load-back').onclick = () => { clearLoadFailure(); enter(); };
$('#load-retry').onclick = () => { if (!$('#load-retry').hidden) startLobby(true); };
document.addEventListener('keydown', e => {
  if (!$('#prefs').hidden || state.raid) return;
  if (!$('#notice').hidden) {if (e.key === 'Escape') $('#notice').hidden=true;return;}
  if (e.key === 'Enter' && $('#entry').classList.contains('show') && !e.target.closest('button,input,select')) $('#play').click();
});
async function loadFailed(error, retryLobby = false) {
  if (/^unknown item /.test(error?.message) && !state.raid && await renewOnce()) return;   // 新脚本配了旧物品库
  console.error(error);
  const stage = loading.timer ? loading.line.replace(/…+$/, '') : '';
  clearInterval(loading.timer); loading.timer = 0;
  showScreen('#loading'); $('#loading').classList.add('failed');
  const detail = cache.offline ? '暂时连不上服务器，请检查网络后重试。' : error.message;
  $('#loadtext').textContent = (stage ? stage + '失败' : '载入失败') + '：' + detail;
  $('#load-back').hidden = false; $('#load-retry').hidden = !retryLobby;
}
// 新档 (side === null) 先选阵营与昵称 (PC 版 EFTSideSelectionScreen); 旧存档没有 side 字段, 直接进大厅
async function pickSide() {
  const p = state.profile; if (!p || p.side !== null) return;
  const r = await chooseSide({ renderer: state.renderer, chars: state.chars, showScreen, sync: account.sync }); p.side = r.side; save();
}
async function init() {
  if (state.items && state.profile) { const fresh = state.profile.side === null; await pickSide(); equipKnife(fresh); menu(); return; }
  showScreen('#loading'); $('#load-back').hidden=true; $('#loadbar').style.width='3%';
  if (!state.renderer) {
    const canvas = $('#c');
    state.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: MOBILE ? 'default' : 'high-performance' }); state.renderer.setOpaqueSort(opaqueOrder); state.renderer.setTransparentSort(transparentOrder); watchPrograms(state.renderer); watchContext(canvas);
    state.renderer.debug.checkShaderErrors = !MOBILE || localStorage.getItem('sdc_shadercheck') === '1';   // 手机上每个新着色器少 4 次要等显卡进程回话的查询
    state.input = new Input(canvas); state.hud = new HUD(); state.maps = {};
  }
  applySettings(state); state.renderer.setSize(innerWidth,innerHeight);
  if (!state.items) {
    // 先存下规则和行情，以便这次联网后第一次点开市场时已经离线。
    if (fleaPrices.account() && document.querySelector('meta[name="sdc-flea"]')) {
      void fleaPrices.prime(); void loadFlea().catch(() => {});
    }
    loadText('载入物品库…'); await loadItemDB(); loadMalf(); await loadQuests(); registerPrestigeItems(); await loadHideout().catch(e => console.warn('hideout', e)); bindHideoutLoyalty(loyalty); bindHideoutBonus({ xp: () => state.profile?.hideout ? xpRate(state.profile) : 0, skill: id => state.profile?.hideout ? skillBoost(state.profile, id) : 0 }); bindQuestMoney(() => state.profile?.hideout ? questMoneyRate(state.profile) : 0); state.items = await new ItemModels('./assets/items', state.renderer).load(); initIcons(state.items);
    loadText('载入人物模型…'); state.chars = await new Characters('./assets/characters', state.renderer).load().catch(e => { console.warn('characters', e); return null; }); hookLens(state.chars); hookWorn(state.chars, state.items);
  }
  if (!state.profile) { const raw = readSafe(SAVE_KEY).value, odd = raw ? strangers(raw) : []; if (odd.length) { console.warn('存档里有不认识的物品', odd); if (await renewOnce()) return new Promise(() => {}); }   // 等网页重新载入
    state.profile = load() || newProfile(); resumeDeath(state.profile); state.gift = grantStarterGuns(state.profile); { const mags = grantSpareMags(state.profile); if (mags) state.gift = { ...state.gift, mags }; } resettle(state.profile.stash, state.profile.loadout); state.legacyQuests = migrateLegacy(state.profile); state.oldAchievements = backfillAchievements(state.profile); flushOnline(); save(); }   // flushOnline: 开始计在线时长
  // 进大厅不载地图 (以前先把上次的图整个载进来, 首次约 110 MB 用不上; 用户 2026-12-22「进游戏啥都下 浪费带宽」), 选完地点才载那一张
  const last = gameStorage().getItem('sdc_map'); state.mapName ??= Object.hasOwn(MAPS,last) ? last : 'factory4_day';
  const fresh = state.profile.side === null; await pickSide(); equipKnife(fresh); menu(); prefetchDefaults();
}
try { if (sessionStorage.getItem('sdc_renewed')) { sessionStorage.removeItem('sdc_renewed'); setTimeout(() => toast('素材已经更新好，再点一次开始就行，存档没有动。'), 600); } } catch {}
$('#play').onclick = () => startLobby(false);
async function startLobby(retry) {
  if (state.busy) return; state.busy = true; void askPersist();
  let entering = false;
  try {
    state.audio.init(); state.audio.click();
    if (retry) {
      clearLoadFailure(); $('#loadbar').style.width = '0%'; loadText('正在重新连接…');
      await refreshManifest(); retryMirrors();
    }
    await withAccess(async () => {
      if (!await account.ready()) { if (retry) enter(); return; }
      entering = true; await init();
    });
  } catch (err) {
    if (err.code === 'active_raid') { if (retry) enter(); }
    else await loadFailed(err, entering && !state.profile && !state.raid);
  } finally { state.busy = false; }
}

// 素材缓存开着时, 大厅里在后台先存「枪械、人物、声音、界面」和工厂 (用户定: 默认只下这两套; 别的图选了再下, 或在 设置 → 缓存 里下)
// 载图 / 战局里先停下 (别和进局抢带宽), 回到大厅接着下
let prefetched = false; const autoSets = new Set();
function prefetchDefaults() {
  if (prefetched) { for (const id of autoSets) startSet(id); return; } prefetched = true;
  setTimeout(async () => { try { await cacheReady; if (!cache.on || cache.offline || state.raid || state.busy) { prefetched = false; return; } const ids = new Set(setNames().map(s => s.id)); for (const id of ['common', 'factory4_day']) if (ids.has(id) && (await setState(id)).left) { autoSets.add(id); startSet(id); } } catch (e) { console.warn('prefetch', e); } }, 3000);
}
function holdPrefetch() { for (const id of autoSets) { const j = jobs.get(id); if (j?.state === 'done') autoSets.delete(id); else if (j && (j.state === 'run' || j.state === 'wait')) pauseSet(id); } }
const MAPS = { interchange: '立交桥 (Interchange)', customs: '海关 (Customs)', factory4_day: '工厂 (Factory)', factory4_night: '工厂 · 夜间 (Factory)', woods: '森林 (Woods)', labs: '实验室 (The Lab)', shoreline: '海岸线 (Shoreline)', reserve: '储备站 (Reserve)', ground_zero: '中心区 (Ground Zero)', ground_zero_high: '中心区 (Ground Zero)', streets: '塔科夫街区 (Streets of Tarkov)', lighthouse: '灯塔 (Lighthouse)', icebreaker: '破冰船 (Icebreaker)', labyrinth: '迷宫 (The Labyrinth)', terminal:'码头 (Terminal)' };   // 迷宫、破冰船、码头仅转移入场
// 同时只留一张图: 换图时在载新图之前把别的整个丢掉 (网格 / 贴图 / 地形 / 碰撞包; 一张图光 JS 侧就有 250 MB 以上, 手机上两张同时常驻会被系统杀)。换回来重新载几秒
function dropMap(name, m = state.maps[name]) {
  if (state.maps[name] === m) delete state.maps[name];
  // 删掉缓存还不够：下一张图 load 完才写 state.map，期间不能让旧图的导航、碰撞和网格与新图同时常驻。
  if (state.map === m) state.map = null;
  m.tod?.sky?.dispose?.();   // 云图、风雪噪声贴图由天空独占，材质释放时不会连带释放。
  m.world?.sleep?.(); m.pcTerrain?.dispose?.(); m.impostors?.dispose?.(); m.pcWater?.dispose?.(); const v = m.bakedLighting; v?.free ? v.free() : v?.dispose?.();
  m.group?.traverse(o => { o.geometry?.dispose?.(); for (const k of [].concat(o.material || [])) k.dispose?.(); });
  // 网格材质平时不挂在场景里, 上面走不到; 人、枪、物品的材质接过这张图的灯光体积, 换图以后着色器的键全变, 老的那一套再也用不上。不放的话每换一次图多攒五六十个程序。材质本身还能用, 下次画会重新编 (部署界面里)
  //   和灯光无关的程序 (键里没有「#批次」) 各图通用: 多记一次引用, 免得跟着删掉, 下一张图又要现编、第一次画又要慢一下
  for (const p of state.renderer.info.programs) if (!p.sdcPin && !/#\d/.test(p.cacheKey)) { p.sdcPin = true; p.usedTimes++; }
  keepPrograms();
  for (const l of [m.world?.materials, state.chars?.mats, state.items?.mats, state.items?.bots?.mats]) for (const k of l?.values() || []) k?.dispose?.(); state.items?.bots?.far.dispose(); dropProxies(state.renderer); dropRetired();   // 早先超上限出库的材质和给它们留着的程序
  for (const t of m.world?.textures?.values() || []) t?.dispose?.(); for (const l of Object.values(m.world?.variants || {})) for (const t of l) t?.dispose?.();
  const s = m.world?.stream; if (s?.entries) { for (const en of s.entries.values()) for (const t of en.proxies.values()) t.dispose(); for (const t of [s.flat, s.flatRA, s.grey]) t?.dispose(); }   // 占位小图
}
// 一局打完: 只有这一局用的马上还, 不等浏览器回收垃圾; 还把跨局留着的东西 (渲染器按场景记的灯、代用品、镜片、时刻) 和这一局之间的线都断开, 不然整局的人、网格要留到下一局部署完, 两局叠在一起
const still = () => {};
function releaseRaid(raid) {
  if (raid) Raid.stopResources(raid);
  // 同图重开也不能保留前局的跳跃搜索协程和已改变的动态机关碰撞。
  const m = raid?.map;
  m?.vaultExit?.clear(); m?.vaultReturn?.clear(); m?.vaultNarrow?.clear(); m?.vaultSpots?.clear();
  state.deployFigure = null; if (state.hud?.radarBots) state.hud.radarBots.length = 0; if (state.hud?.info?.rows) state.hud.info.rows = []; if (state.map?.tod) state.map.tod.onChange = null; const w = state.map?.switches; if (w?.mine) w.mine = []; if (w?.train) w.train.exit = null; for (const g of state.map?.stationary?.guns || []) g.bot = null; if (!raid) return; raid.vmCamera?.removeFromParent();   // 雷达、撤离列表和机关 (撤离条件连着战局)、架着的机枪、时刻的回调、镜片 (optic.js 记着上一个手部镜头) 会把整局留到下一局开始
  const bones = o => { if (o.isSkinnedMesh) o.skeleton?.dispose(); }; for (const b of raid.bots || []) b.char?.root.traverse(bones); raid.scene?.traverse(bones); raid.vmScene?.traverse(bones);
  for (const s of [raid.scene, raid.vmScene]) if (s) { s.onBeforeRender = s.onAfterRender = still; s.clear(); } restProxies(state.renderer);
  state.map?.world?.stream?.digest(true); trimBotAnims();   // 换清楚一级时换下来的旧贴图平时晚几秒还 (texstream.js bury), 大厅里那个钟不走, 会一直占到下一局
}
// 跨局留着的 (枪、配件、衣服、散落物品) 超过上限就放最久没用的; 玩家身上穿的、手里拿的先标成刚用过
function trimAssets() {
  if (state.raid || !state.items) return; const L = state.profile?.loadout;
  try { if (L) { state.items.pin(L.allItems()); state.items.pin(Object.values(L.slots).filter(Boolean)); state.chars?.pin(state.chars.playerParts?.(L, state.profile.side)); } } catch (e) { console.warn('keep pin', e); }
  sweep([state.items, state.items.bots, state.chars]);
}
async function loadMap(name) {
  holdPrefetch(); if (!state.maps[name]) await refreshManifest();   // 网页一直开着、素材更新过: 进图前拿新清单
  state.dropHideout?.(); for (const other of Object.keys(state.maps)) if (other !== name) dropMap(other);
  if (state.maps[name]) {
    state.map=state.maps[name]; state.mapName=name; gameStorage().setItem('sdc_map',name); applyVideo(state); return;
  }
  $('#load-back').hidden=true; $('#loadbar').style.width='4%';
  showScreen('#loading'); const steps = ['读取清单', '读取导航网格', '读取地形', '读取网格清单', '构建场景'];
  const map = new GameMap('./assets/maps/' + name, state.renderer);
  try {
    await map.load((t) => loadText(MAPS[name] + ' · ' + t + '…', steps.indexOf(t) + 1, steps.length + 1));
  } catch (error) {
    // 半途失败的地图未写入缓存，后续重试也走不到正常换图释放路径。
    try { dropMap(name, map); } catch (cleanup) { console.warn('map cleanup', cleanup); }
    throw error;
  }
  state.maps[name] = map; state.map = map; state.mapName = name; gameStorage().setItem('sdc_map', name); applyVideo(state);
}
// 大厅 = PC 版主菜单 (mainMenu.js): 逃离塔科夫 / 角色 / 交易 / 藏身处 / 退出 + 底部任务栏; 任务、技能在角色页页签里
// 成就: 够条件的记下来并弹右下角提示。旧档第一次进来按以前的战绩补发, 只弹一条汇总
function announceAchievements() {
  const old = state.oldAchievements, fresh = checkAchievements(state.profile); state.oldAchievements = null; if (fresh.length) save();
  if (old?.length) notifyAchievements(old, { audio: state.audio, summary: true }); notifyAchievements(fresh, { audio: state.audio });
}
function menu() {
  if (state.profile?.transit) return void resumeTransit();   // 上次转移没走完: 先问完再进大厅
  announceAchievements(); if (prefetched) prefetchDefaults();
  showScreen('#menu'); state.music.start();   // 大厅背景音乐 (menuMusic.js)，已经在放就不动
  openMainMenu($('#menu'), { renderer: state.renderer, go: characterRoute, play: () => raidSide(false), character: stashScreen, trade: () => traderScreen('store'), hideout: hideoutScreen, exit: enter,
    extras: [['menu-settings', '设置', () => openSettings(state)], ...(account.on ? [['account-open', '账号', account.open]] : []), ...(canFull() ? [['menu-full', '全屏', null]] : [])] }); if ($('#menu-full')) bindFull($('#menu-full')); if (document.body.classList.contains('touch')) $('#menu .mm-corner')?.prepend(mailChip());   // 触屏上任务栏很小, 右上角另放一个大的
  const tell = t => { toast(t); post(state.profile, SYSTEM, { k: 'sys', x: t }); save(); };   // 弹字一闪就过, 消息里留一份
  if(state.saveNote){tell(state.saveNote);state.saveNote=null;}
  if(state.gift){const g=state.gift;state.gift=null;tell(giftText(g));}
  if(state.legacyQuests){const l=state.legacyQuests;state.legacyQuests=null;tell('委托已换成原版任务：旧委托完成 '+l.done+' 次的奖励保留'+(l.cancelled?'，进行中的 '+l.cancelled+' 项已作废':'')+'。');}
  flushMail();
}
// 藏身处 (hideout.js / hideoutView.js): 原版区域建造 / 升级、发电机、生产; 关游戏期间按真实时间补算
// 3D 藏身处 = hideoutScene.js（「藏身处 3D 场景」会话做，接口见 PLAN.md「P0+ 藏身处」）：有就进 3D 场景、2D 界面叠在上面（overlay）；
// 没有这个文件、没有 enterHideout 或进场景失败时只开纯 2D 界面。返回 / Esc 都走 2D 界面的 onClose。
async function hideoutScreen() {
  if (state.busy) return;
  showScreen(null); closeMainMenu(); setMailPage(null); state.music.stop(1);   // 藏身处不放大厅音乐，离开时 menu() 再开始
  const p = state.profile; let ui = null, scene = null, left = false, off = null;
  // 照明（hideoutScene getLighting）：没电 = 1 蜡烛，发电机供电 = 2 灯泡，照明 3 级且供电 = 3 日光灯
  const lighting = () => !isPowered(p) ? 1 : areaLevel(p, HIDEOUT_AREA.LIGHT) >= 3 ? 3 : 2;
  const leave = () => { if (left) return; left = true; off?.(); ui?.close(); try { scene?.exit?.(); } catch (e) { console.warn('hideout scene exit', e); } menu(); };
  state.busy = true;
  try {
    const mod = await import('./hideoutScene.js').catch(() => null); state.dropHideout = mod?.dropHideout;
    if (mod?.enterHideout) {
      showScreen('#loading'); $('#load-back').hidden = true; $('#loadtext').textContent = '藏身处 · 载入中…'; $('#loadbar').style.width = '2%';
      scene = await mod.enterHideout({ renderer: state.renderer, input: state.input, profile: p, audio: state.audio, items: state.items, chars: state.chars, backButton: false,   // 返回按钮用 2D 叠层里的原版 BackButton
        getLevel: type => areaLevel(p, type), getLighting: lighting, areaName: type => HIDEOUT.byType[type]?.name,
        onInteract: type => ui?.select(type), onExit: leave,
        onProgress: (text, f) => { $('#loadtext').textContent = '藏身处 · ' + text + '…'; if (Number.isFinite(f)) $('#loadbar').style.width = Math.round(f * 100) + '%'; } });
      off = onHideout(() => scene?.setLighting?.(lighting()));   // 供电开关 / 燃料烧完 / 照明升级 → 换灯
      showScreen(null);
    }
  } catch (e) { console.warn('hideout scene', e); scene = null; showScreen(null); }
  finally { state.busy = false; }
  ui = openHideout(p, { onChange: save, onClose: leave, overlay: !!scene, scene, onSelect: type => { if (type != null) scene?.focusArea?.(type); }, onPanel: open => scene?.pause?.(open),
    onModding: () => openBenchFrom({profile:p,...benchTrade(p),onChange:save}) });
}
// 「逃离塔科夫」→ 选择角色 (PMC / Scav, 原版 MatchMaker Side Selection Screen) →「下一步」进选择地点
function raidSide(scav = false) {
  openRaidSide($('#menu'), { renderer: state.renderer, chars: state.chars, items: state.items, profile: state.profile, scav,
    onBack: menu, onNext: s => chooseLocation('raid', s, () => { showScreen('#menu'); raidSide(s); }) });
}
// 设置 → 游戏「重置存档」(settingsView.js 用; 用户 2026-12-22 从大厅挪过去)。存好新档后重新载入网页, 走一遍选阵营
state.wipeProfile = () => { if (!state.profile || state.raid) return; flushOnline(); state.profile = newProfile(); save(); state.restored = true; location.reload(); };

// 选择地点 (照 PC 版: 选角色 PMC / Scav -> 选择地点 -> 准备): 'raid' 时「下一步」「准备」都开局; 'pick' (旧大厅地点卡片) 「下一步」= 换图回大厅
// 返回 false = 没换界面 (正忙), 调用方的界面要留着能用; true = 已经换到选择地点或载入失败页
async function chooseLocation(mode, scav, back = menu) {
  if (state.busy) return false;
  try {
    await openLocationSelect({ mode, scav, streetAccess: streetAccess(state.profile), accessCard: keys => accessCard(state.profile, keys)?.item || null, current: state.mapName, level: levelInfo(state.profile.career?.xp || 0).level, onBack: back, onConfirm: async (name, keys) => {
      try { await loadMap(name); } catch (e) { loadFailed(e); return; }
      if (mode === 'raid') startRaid(scav, keys); else menu();
    } });
    const hint = mode === 'raid' && !scav && sortieHint(state.profile.loadout); if (hint && hint !== state.magHint) { state.magHint = hint; toast(hint, 6000, '76%'); }   // 带了散弹没带压满的备用弹匣: 提醒一次, 不拦人 (magload.js)。放右边, 不盖「下一步」和时间
  } catch (e) { loadFailed(e); }
  return true;
}

// 改枪界面买零件: 能买的商人里最便宜的那家 (trading.bestOffer)
function benchTrade(p) {
  return {
    supply:buildMarket(p,playerMarket && playerMarket.member(p) ? playerMarket : null,save),
    partOffer:key=>bestOffer(p,key),
    buyPart(key) {
      const q = (ITEMS[key]?.piece || ITEMS[key]?.gearPart) && bestOffer(p, key);
      return q && !q.locked && buy(p, q.trader, q.id).ok ? p.money : null;
    }
  };
}
// ---------------- 仓库 / 配装 ----------------
function stashScreen() {
  showScreen(null);
  const p = state.profile;
  openKit({loadout:p.loadout, other:p.stash, stash:true, balance:p.money, cashBalance:()=>cashBalances(p), packs:state.items.packs,
    ...benchTrade(p),
    repairItem:(it,commit)=>{const r=bestRepair(p,it,commit);return r && {...r,dealer:DEALERS[r.id].name,money:p.money};},
    onSellTable:()=>{
      const table=p.stash.table;
      sell(p,'fence',table.items.map(e=>e.item).filter(it=>quoteSale(p,'fence',it,table).ok),table);
      return p.money;
    },
    onChange:save, onClose:characterRoute});
}

function characterRoute(target){
  if(target==='presets'||target==='handbook'){
    showScreen(null); closeMainMenu(); setMailPage(null);
    if(target==='handbook')return openHandbook(picture,menu);
    const p=state.profile;
    return openBenchFrom({profile:p,...benchTrade(p),presets:true,onChange:save,onClose:menu});
  }
  if(target==='hideout')return hideoutScreen();
  if(target==='stash')return stashScreen();
  if(target==='overall')return overallScreen();
  if(target==='map')return mapScreen();
  if(target==='achievements'||target==='prestige')return progressScreen(target);
  if(['skills','jobs','store','tasks','flea'].includes(target))return traderScreen(target);
  menu();if(target==='settings')openSettings(state);
}

// 角色页「总览」: 战绩 + 统计数据 (pcOverallView.js / careerStats.js)
function overallScreen() {
  showScreen(null); flushOnline();   // 显示到当前为止的在线时长
  openPCOverall(state.profile, save, characterRoute, { onSettings: () => openSettings(state), renderer: state.renderer, chars: state.chars, items: state.items });
}

// 角色页「地图」(raidMapView.js openPCMap): 换图看、切楼层、先打好标记; 任务点 = 这个角色进行中的任务
function mapScreen() {
  showScreen(null);
  openPCMap(characterRoute, { onSettings: () => openSettings(state), quests: map => questPoints(new QuestRaid(state.profile, { map })) });
}

// 角色页「成就」「转生」(pcAchievementsView.js / pcPrestigeView.js)。转生: 先备份整份存档再清 (prestige.js), 存档写好以后才换掉内存里的角色
function progressScreen(tab) {
  showScreen(null); flushOnline(); announceAchievements();
  const common = { onSettings: () => openSettings(state), renderer: state.renderer, chars: state.chars, items: state.items };
  if (tab === 'achievements') { openPCAchievements(state.profile, save, characterRoute, common); return; }
  openPCPrestige(state.profile, save, characterRoute, { ...common, audio: state.audio, obtain: (level, carried) => {
    flushOnline(); state.profile = obtainPrestige({ storage: safeStorage(SAVE_KEY), key: SAVE_KEY, pack, profile: state.profile, level, carried, fresh: newProfile }); equipKnife(true); flushOnline();
  } });
}
// 设置 → 游戏「恢复转生前的存档」(settingsView.js 用): 没有备份时不列出来
state.prestigeBackup = () => readBackup(gameStorage());
// 主菜单背景: 转生 2 / 6 级解锁的两套 (menuEnv.js), 在设置里选; 重置存档或恢复以后等级不够就退回工厂
state.menuBgOpen = v => !v || !!state.profile && prestigeLevel(state.profile) >= MENU_THEMES[v]?.level;
bindMenuTheme(() => state.menuBgOpen(settings.menuBg) ? settings.menuBg : 0);
state.restorePrestige = () => {
  const old = readBackup(gameStorage());
  if (old && JSON.parse(old.save)._sdcMarket !== state.profile?._sdcMarket) throw Error('玩家交易已经结算，无法恢复交易之前的进度。');
  restoreBackup(safeStorage(SAVE_KEY), SAVE_KEY); state.restored = true; location.reload(); };

// ---------------- 商人 ----------------
function traderScreen(tab) {
  showScreen(null);
  openTrading(state.profile,tab,save,characterRoute,playerMarket && playerMarket.member() ? playerMarket : null);
}

// ---------------- 出战 ----------------
async function startRaid(scav, keys = null, arrive = null) {   // arrive = 转移过来的 (profile.transit)
  if (state.busy) return;
  const p = state.profile; const loadout = scav ? scavLoadout(p.career) : p.loadout;
  let cancelTerminal;
  state.busy = true;
  try {
    if (account.sync?.running) await account.sync.running;
    if (!await claimRaid()) return;
    if (account.sync && !account.sync.matches()) { location.reload(); return; }
    const warm = prepareResults();
    showScreen(null); deployScreen({ mapName: state.mapName, scav, stats: p.stats, xp:(scav?p.career.scav:p.career).xp });
    await new Promise(r => setTimeout(r, 30));   // 先把部署界面画出来 (建战局要卡一下)
    state.audio.init(); applyVideo(state); state.renderer.setSize(innerWidth,innerHeight);
    trimAssets(); await state.map.loadCover();   // 大厅里逛出来的也算进上限; 部署界面盖着, 放和重载都看不见
    state.map.spawns ??= await loadSpawns(state.map.base);   // 原版出生点 / Bot 波次 (spawns.js)
    const quests = state.questRaid = new QuestRaid(p, { map: state.mapName, scav });   // 原版任务: 本局进行中的目标 (quests.js)
    // 战绩: 旁听任务的命中 / 击杀回调, 记击杀分类、爆头、最远命中 (careerStats.js), 不改 raid.js
    const tally = state.raidTally = new RaidTally(w => weaponClass(ITEMS[w?.id]), () => state.raid ? state.raid.raidTime - state.raid.time : 0), heard = quests.shot.bind(quests);
    const ach = state.achRaid = new AchievementRaid(p, { map: state.mapName, scav, loadout, effects: pl => bodyEffects(pl, id => id).map(e => e.key) });   // 成就: 本局计数 (achievements.js)
    quests.shot = (b, info) => { tally.shot(b, info); ach.shot(b, info, weaponClass(ITEMS[info?.weapon?.id])); return heard(b, info); };
    await loadHeadsets(); state.audio.headsetOf = () => loadout.slots.headset;   // 耳机听觉效果 (headset.js), 局内换耳机即时生效
    state.resultCache = await warm;
    if (!ownsRaid()) return;
    if(state.mapName==='terminal'){
      cancelTerminal=await prepareTerminalRaid({quests,map:state.map,renderer:state.renderer,loadout,scavMode:scav,arrive});
      if(!ownsRaid()||state.profile!==p||state.mapName!=='terminal'||account.sync&&!account.sync.matches())return;
    }
    if (arrive && (scav || arrive!==p.transit || arrive.to!==state.mapName || !canArrive(loadout,arrive,p))) throw Error('转移路线或随身入场物品已改变');
    if (!arrive && !scav && keys?.length && !accessCard(p, keys)) throw Error('入场门禁卡已改变');
    const raid = state.raid = new Raid({ quests, career:p.career, side:p.side, renderer: state.renderer, map: state.map, loadout, hud: state.hud, input: state.input, audio: state.audio, items: state.items, chars: state.chars, scavMode: scav, rules: loadRules(), onSettings: () => openSettings(state), onEnd: (r) => {
      if (state.raid === raid) endRaid({ ...r, legs: (arrive?.count || 0) + 1 }, scav);
    } });
    // 战局建成才算出战: 资源载入失败不计局数、也不留「进行中」(下次读档会记成擅离)。紧跟在 new Raid 后面, 和 endRaid 的结算一一对应
    if (arrive) {
      if(!consumeTransit(loadout,arrive,p,raid)){state.raid=null; releaseRaid(raid); throw Error('未能扣除随身入场物品');}
    } else if (!scav && keys?.length && !spendCard(p, keys)) {   // 战局建成才扣卡，扣卡失败不能开始计局
      state.raid = null; releaseRaid(raid); throw Error('未能扣除入场门禁卡');
    }
    const arrivalNote=storyArrival(p,state.mapName,scav,arrive);
    if (arrivalNote) quests.note(arrivalNote);
    if (arrive) p.transit = null;   // 和扣卡、记一局同一次存盘: 要么都成, 要么还停在「正在转移」
    state.magHint = null; p.stats.raids++; beginRaid(p.stats, { scav, map: state.mapName });
    p.stats.active.id = raid.saveId = localId();
    raid.player.body.onFatal = () => markDeath(raid, scav, (arrive?.count || 0) + 1);
    flushOnline();
    if (!save()) {
      // Never run an unrecorded raid. No timer, end callback or lobby write may
      // later publish the partially initialized in-memory profile.
      state.restored = true; state.raid = null;releaseRaid(raid);
      storageFailure({name:'QuotaExceededError'}); return;
    }
    clearInterval(state.achTimer); state.achTimer = setInterval(() => { if (state.raid === raid && !raid.paused) ach.poll(raid.player); }, 500);
    if (arrive) putBody(raid.player, arrive.body); else if (!scav) applyVitals(p, raid.player);   // 藏身处: PMC 上局撤离时的伤势 / 能量 / 水分 (局外按原版速率恢复过)
    await deploy(state, raid, scav); state.music.stop(1.5);   // 进局部署界面 + 资源预热 (deploy.js)
  } catch (e) { if (state.raid) throw e; loadFailed(e);   // 战局没建成: 选择地点早已关掉, 不换到载入失败页就只剩背景、没有任何按钮
  } finally { if (!state.raid) {cancelTerminal?.();freeRaid();} state.busy = false; hideDeploy(); }
}
// One atomic profile contains either the in-progress raid, the lethal snapshot, or
// the settled result. Never infer death from an animation timer or from a missing heartbeat.
function markDeath(raid, scav, legs) {
  const active = state.profile.stats.active;
  if (raid !== state.raid || raid.ended || active?.id !== raid.saveId || active.fatal) return;
  const { log, kills, survivedSec, timeLeft, death } = raid.outcome('died');
  const { pmc, pistol, add, fx } = state.achRaid;
  active.fatal = { id:raid.saveId, scav, log, kills, survivedSec, timeLeft, death, legs,
    map:state.mapName, ach:{ pmc, pistol, add, fx },
    tally:state.raidTally, energy:raid.player.energy, hydration:raid.player.hydration };
  save(); // before returning from damage processing; secure/special slots are in the same profile
  // Complete after this hit's cause and damage have been recorded, before the next frame.
  queueMicrotask(() => {
    if (raid !== state.raid || raid.ended || raid.settlement) return;
    raid.finishStats(); raid.loadout.reveal();
    raid.settlement = commitRaid({ ...raid.outcome('died'), legs }, scav, raid);
  });
}
function resumeDeath(p) {
  const pending = p.pendingDeath;
  if (!pending) return;
  delete p.pendingDeath;
  if (!pending.id || pending.id === p.stats.settledId) return;
  state.raidTally = pending.tally;
  const opts = { map:pending.map, scav:pending.scav };
  state.questRaid = new QuestRaid(p, opts);
  state.achRaid = new AchievementRaid(p, opts);
  if (pending.ach) {
    const { pmc, pistol, add, fx } = pending.ach;
    Object.assign(state.achRaid, { pmc, pistol, add, fx });
  }
  p.loadout.reveal();
  commitRaid({ ...pending, result:'died', loadout:p.loadout }, pending.scav,
             { player:pending, saveId:pending.id });
  state.mailHold = false;
  state.saveNote = '上次战局已阵亡，结算已补完。';
}
function commitRaid(r, scav, ended) {
  const p = state.profile, moving = r.result === 'transit';
  if (p.stats.settledId === ended.saveId) return;
  p.stats.settledId = ended.saveId;
  state.mailHold = true; settleFlea(p);   // 跳蚤市场: 打完一局结算挂单、换一批货 (flea.js), 卖的钱发到消息里, 回大厅再提示
  p.stats.kills += r.kills; const result=settleCareer(p.career,r,scav,state.raidTally?.victims); let text = '', gained = 0;
  const questNotes = state.questRaid?.end(r, result.match.status) || []; state.questRaid = null;
  const tally = state.raidTally, status = recordRaid(p.stats, r, { scav, career: result, tally }); state.raidTally = null; flushOnline();   // 角色总览战绩 (careerStats.js)
  clearInterval(state.achTimer); state.achRaid?.end(r.result, status); state.achRaid = null; const unlocked = checkAchievements(p);   // 成就要在战绩记完之后判
  if (moving) return leaveFor(r, ended, { unlocked, notes: questNotes, career: result });
  if (!scav) storeVitals(p, ended?.player, r.result);   // 藏身处: PMC 体征带出战局 (单机版不做 Scav 冷却, 见 PLAN.md 工作方式)
  if (r.result === 'extracted') {
    p.stats.extracts++; const bonus = 15000 + r.kills * 8000; p.money += bonus; gained = bonus; p.stats.earned += bonus;
    if (scav) {
      const {moved,pending}=p.stash.receiveScav(r.loadout.rootItems());
      text = `Scav 撤离成功！${moved} 件物品已存入仓库${pending ? `，${pending} 件因仓库已满暂存在整理台` : ''}。`;
    }
    else text = `撤离成功！装备与战利品已保留在身上，可在仓库界面整理。`;
    text += ` 奖励 ₽${fmt(bonus)}。`;
  } else {
    if (r.result !== 'left') p.stats.deaths++; text = r.result === 'died' ? '你阵亡了。' : r.result === 'left' ? '你离开了战局。' : '超时未撤离 (MIA)。';
    if (!scav) { const lost = r.loadout.allItems().length - [r.loadout.secure, r.loadout.special].reduce((n, g) => n + Array.from(walkGrid(g)).length, 0); const knife = r.loadout.slots.scabbard, own = knifeLocked(knife, String(p.side || 'usec').toLowerCase()); p.loadout = new Loadout(); p.loadout.secure = r.loadout.secure; p.loadout.special = r.loadout.special;   /* 特殊装备槽离线端死了也不掉 */ if (own) p.loadout.slots.scabbard = knife; text += ` 安全箱外的 ${lost} 件物品全部丢失。`; if (own) text = text.replace(lost + ' 件', (lost - 1) + ' 件').replace('安全箱外', '安全箱和刀鞘外'); } else text += ' Scav 装备不影响仓库。';
  }
  const before = state.legs; state.legs = null; if (before) questNotes.unshift(...before.notes);   // 转移之前那几段: 各自的经验、击杀、任务也列出来
  const durable=save();
  return { durable, status, result, tally, questNotes, text, gained, unlocked };
}
function endRaid(r, scav) {
  const ended = state.raid, p = state.profile;
  if (!ended) return;
  state.raid = null;
  let committed;
  try { committed = ended.settlement || commitRaid(r, scav, ended); }
  catch(e) { freeRaid(); throw e; }
  const finish=()=>{
    state.settlementPending=false;
    freeRaid();
    showSettlement(committed,r,scav,p,ended);
  };
  if (committed && !committed.durable) {
    state.settlementPending=true;
    retrySettlement(save,finish);
  } else finish();
}
function showSettlement(committed,r,scav,p,ended) {
  state.audio.headsetOf = null; state.audio.syncHeadset();   // 出局摘耳机: 菜单 / 试听不过耳机
  if (!committed) return;
  if (committed.travel) return committed.travel();
  const { status, result, tally, questNotes, text, gained, unlocked } = committed;
  // 结算界面 = 离线端 SessionEndUI 五页 (resultView.js)；存档在这之前就写好了，关掉页面也不丢
  const m = $('#menu');
  openResult(m, { renderer: state.renderer, chars: state.chars, items: state.items, status, result: r, career: result, scav, profile: p, tally, notes: [...new Set(questNotes)].slice(-12), loot: text, money: gained, mapName: state.mapName, save, table: scav && p.stash.table.items.length > 0, skillName: id => SKILLS[id].name, onShow: () => { if (settings.raidEndMusic !== false) state.music.start(); notifyAchievements(unlocked, { audio: state.audio }); } })
    .then(next => { state.mailHold = false; if (next === 'stash') { stashScreen(); flushMail(); } else menu(); }).catch(e => { console.error('result', e); state.mailHold = false; blackScreen.set(0); menu(); });
  releaseRaid(ended); trimAssets();
}
// ---------------- 转移 (transit.js) ----------------
// 落盘只有两次, 每次都是整份存档一口气写完 (saveStore.writeSafe):
//   1 上一局结束: 战绩、经验、任务、身上的东西、伤势 + profile.transit (去哪、第几段)      2 下一局建成: 清掉 profile.transit + 扣入场卡 + 记一局
// 1 之前断了 = 上一局没结算, 和平时关网页一样回到开局时的样子; 1 和 2 之间断了 = resumeTransit 问要不要接着走; 2 之后断了 = 平时的「擅离」
function leaveFor(r, ended, { unlocked, notes, career }) {
  const p = state.profile, from = state.mapName; storeVitals(p, ended?.player, 'transit');
  p.transit = ticket(r.transit, from, { count: r.legs, body: ended?.player ? bodyOf(ended.player) : null });
  state.legs = { notes: [...(state.legs?.notes || []), `${placeName(from)}（转移前）：经验 +${fmt(career.earned)}，击杀 ${r.kills}`, ...notes] };
  // Use the same save retry as other settlements before taking admission
  // items or unloading the current map. Retrying must not repeat rewards.
  return {durable:save(),travel:()=>{
    releaseRaid(ended); trimAssets(); notifyAchievements(unlocked, { audio: state.audio }); return travel();
  }};
}
async function travel() {
  const p = state.profile, T = p.transit; if (!T || state.busy) return;
  state.busy = true; state.mailHold = true;
  try {
    if (!Object.hasOwn(MAPS, T.to)) throw Error('没有这张图：' + T.to);
    if (!canArrive(p.loadout,T,p)) throw Error('无法继续转移，请确认路线和随身入场物品');
    showScreen('#loading'); $('#load-back').hidden = true; loadText(MAPS[T.to] + ' · 正在转移…'); state.music.start();
    await new Promise(res => setTimeout(res, 30)); await loadMap(T.to);
  } catch (e) { state.busy = false; state.mailHold = false; loadFailed(e); $('#loadtext').textContent += '　身上的东西已经存好，返回后重新进大厅可以接着走。'; return; }   // 返回 → 入口页 → 「开始」→ 大厅, 大厅会问接不接着走
  state.busy = false; await startRaid(false, null, T); state.mailHold = false;
}
let asking = false;
async function resumeTransit() {
  if (asking) return; asking = true; const p = state.profile, T = p.transit;
  try {
    showScreen(null); if (await askTransit({ from: placeName(T.from), to: placeName(T.to) }) === 'go') { asking = false; return travel(); }
    p.transit = null; state.legs = null; save();
  } finally { asking = false; } menu();
}
