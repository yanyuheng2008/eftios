import { cashBalances } from './cashBalance.js';
import { withAccess, ownsRaid, restricted } from './raidGuard.js';
// accountView.js - 登录 / 注册弹窗、账号面板、两台设备进度冲突时的选择; 什么时候同步。逻辑在 accountSync.js, 服务器是 tools/accounts.py。
//   只有服务器说有账号功能 (index.html 里有 <meta name="sdc-account">, 由 serve_game.py 加) 才开, 别的地方 (安装包、测试用的小服务器) 和以前一样只存本机。
//   自动化测试 (navigator.webdriver) 不弹登录, 网址加 ?login 才弹。
import { AccountSync } from './accountSync.js';
import { PROFILE, onWrite, RECORD } from './saveStore.js';
import { defaults, MOBILE, settings, validName } from './settings.js';
import { GROUPS } from './schemes.js';
import { levelInfo } from './progression.js';
import { toast } from './ui.js';

const make = (tag, cls = '', text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const button = (text, cls, fn) => { const b = make('button', cls, text); b.type = 'button'; b.onclick = fn; return b; };
const when = t => t ? new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '时间不明';
const num = n => Math.round(n || 0).toLocaleString('zh-CN');
export function deviceName(ua = navigator.userAgent, touches = navigator.maxTouchPoints || 0, mobile = MOBILE) {
  if (/iPhone/.test(ua)) return 'iPhone'; if (/iPad/.test(ua) || /Macintosh/.test(ua) && touches > 1) return 'iPad';
  const m = /Android[^;)]*;\s*([^;)]+?)(?:\s+Build|[;)])/.exec(ua)?.[1]; if (/Android/.test(ua)) return '安卓' + (m && m !== 'K' && m !== 'wv' ? ' ' + m : '');
  if (mobile) return '安卓平板'; return (/Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '') + '电脑';
}
const describe = i => ['等级 ' + levelInfo(i.xp || 0).level, (i.fullCash ? '可用卢布 ' : '未入库卢布 ') + num(i.money), '仓库 ' + num(i.items) + ' 件', '出战 ' + num(i.raids) + ' 次'];
function infoOf(data) { try { const p = JSON.parse(data[PROFILE]); return { xp: p.career?.xp, money: cashBalances(p).rouble, fullCash: true, items: p.stash?.items?.length, raids: p.stats?.raids }; } catch { return {}; } }
const STATUS = { idle: '正在连服务器…', ok: '已经存到服务器', saving: '正在存到服务器…', offline: '连不上服务器，进度先存在这台设备，连上自动补传', error: '没存上去', stale: '别的设备有新进度，这一局打完再处理', conflict: '两台设备的进度不一样，等你选', expired: '登录失效了，请重新登录' };
const SHORT = { saving: '保存中', offline: '未连接', error: '没存上', stale: '有新进度', conflict: '等你选', expired: '请重新登录' };

export function setupAccount(state) {
  const off = { on: false, ready: async () => true, open() {} };
  if (!document.querySelector('meta[name="sdc-account"]')) {
    void withAccess(() => {}).catch(() => {});
    return off;
  }
  const auto = !navigator.webdriver || /[?&]login\b/.test(location.search); let skipped = !auto, told = false, box = null, closeBox = null, leaving = false;
  const leave = note => { leaving = true; state.restored = true; state.profile = null; if (note) try { sessionStorage.setItem('sdc_account_note', note); } catch { /* 不提示就是了 */ } location.reload(); };   // restored: 内存里的旧存档不许再写回去
  const sync = new AccountSync({
    deviceKeys: [...GROUPS.gfx.keys, 'gfx', 'tune', 'hud', 'perf', 'control', 'size', 'layout', 'layoutScale', 'layoutHide', 'layoutOpacity', 'keyOpacity', 'bagLayout', 'uiSize', 'edgeX', 'edgeY'], defaults, deviceName: deviceName(),
    busy: () => !!state.raid || !!state.settlementPending || !!state.busy && !!state.profile, onConflict: askConflict,
    onReplaced: ({ switched, old }) => { const note = switched ? '已切换到当前账号。本机未绑定的进度仍单独保留。' : old ? '已经换回以前的存档。' : '已取回账号里的最新进度。'; leave(note); },
  });

  // 登录名与玩家昵称分开。云档恢复、设备偏好和旧设置都不能替换服务器登记的公开昵称。
  const display = () => {
    if (!sync.rec || !validName(sync.nickname) || settings.nickname === sync.nickname) return;
    settings.nickname = sync.nickname;
    for (const el of document.querySelectorAll('[data-player]')) el.textContent = sync.nickname;
  };
  display(); sync.listeners.add(display);

  // ---------- 弹窗 ----------
  function show(label, fill, { onClose, closable = true } = {}) {
    hide(); const root = make('section', 'front', undefined), card = make('article'); root.id = 'account'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', label); root.append(card);
    const end = () => { if (closable) { hide(); onClose?.(); } }; root.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') end(); }); root.addEventListener('pointerdown', e => { if (e.target === root) e.preventDefault(); });
    card.append(make('h2', '', label)); fill(card, end); document.body.append(root); box = root; closeBox = onClose; return root;
  }
  function hide() { box?.remove(); box = null; closeBox = null; }
  let asking = null;   // 正开着的登录弹窗: 登录好了 / 先不登录 时兑现
  function askLogin(first) {
    if (asking && box) return asking.promise; let done; const promise = new Promise(r => { done = r; }); asking = { promise };
    const finish = v => { asking = null; hide(); done(v); }, skip = () => {
      if (sync.rec) { void withAccess(() => { sync.detach(); leave(); }).catch(e => toast(e.message)); return; }
      skipped = true; finish(false);
    };
    const start = () => show('账号', card => {
      if (!sync.rec && sync.storage.getItem('sdc_account_v1') !== null && sync.storage.getItem(PROFILE) !== null)
        card.append(make('p', 'acc-note', '这台设备有旧账号留下的进度，已单独保留。请登录原账号取回云档；如果缺少进度，请不要清理浏览器数据，联系管理员核实。'));
      card.append(make('p', '', sync.status === 'expired' ? '「' + sync.name + '」的登录失效了，重新登录后接着同步。' : '登录后使用账号云档和共享市场。游客只用本地模拟市场，进度与账号分开。'));
      const row = make('div', 'acc-big'); row.append(button('登录', 'primary', () => form('login')), button('注册', '', () => form('register'))); card.append(row, button('先不登录，只存在这台设备', 'flat acc-skip', skip));
    }, { onClose: skip });
    const form = kind => { const isNew = kind === 'register'; show(isNew ? '注册账号' : '登录', card => {
      const f = make('form'), field = (name, label, type, auto) => { const l = make('label'), i = make('input'); l.append(make('span', '', label), i); i.name = name; i.type = type; i.autocomplete = auto; i.required = true; i.autocapitalize = 'off'; i.spellcheck = false; i.maxLength = 64; f.append(l); return i; };
      const name = field('username', '账号', 'text', 'username'), pass = field('password', '密码', 'password', isNew ? 'new-password' : 'current-password'), again = isNew ? field('again', '再输一次密码', 'password', 'new-password') : null;
      if (!isNew && sync.name) name.value = sync.name; const say = make('p', 'acc-error'), go = make('button', 'primary', isNew ? '注册' : '登录'); say.setAttribute('role', 'alert'); go.type = 'submit';
      if (isNew) f.append(make('p', 'acc-note', '账号 2–16 个字，密码至少 6 位。注册自动分配唯一昵称，可在游戏设置中修改，市场只显示昵称。请勿重复使用其他地方的密码。' + (sync.has() && !sync.rec ? '未绑定的本机进度会单独保留，不会带进新账号。' : '')));
      const row = make('div', 'acc-row'); row.append(button('返回', 'flat', start), go); f.append(say, row); card.append(f);
      f.onsubmit = async e => {
        e.preventDefault(); if (go.disabled) return; if (again && again.value !== pass.value) { say.textContent = '两次输入的密码不一样。'; return; }
        go.disabled = true; say.textContent = isNew ? '正在注册…' : '正在登录…'; say.classList.add('wait');
        try { await sync.enter(kind, name.value.trim(), pass.value); if (!leaving) { if (sync.status === 'ok') toast((isNew ? '注册好了，' : '登录好了，') + '进度会自动存到「' + sync.name + '」。'); finish(true); } }
        catch (err) { say.classList.remove('wait'); say.textContent = err.message; go.disabled = false; }
      };
      if (!MOBILE) setTimeout(() => (name.value ? pass : name).focus());
    }, { onClose: start }); };
    if (first) form(first); else start(); return promise;
  }
  function askConflict({ server, local, traded }) {
    return new Promise(done => show('用哪边的进度？', card => {
      card.append(make('p', '', traded ? '玩家交易已经在服务器结算。本机旧进度会另存到历史中，请使用交易后的账号进度。' : '账号里和这台设备上都有对方没有的进度，只能选一份接着玩。没选的那份会留在账号的「以前的存档」里，以后能换回来。'));
      const row = make('div', 'acc-pick'), one = (title, sub, info, value) => { const b = button('', '', () => { hide(); done(value); }); b.dataset.pick = value; b.append(make('b', '', title), make('small', '', sub)); for (const t of describe(info)) b.append(make('span', '', t)); row.append(b); };
      one('账号里的', (server.device || '别的设备') + '　' + when(server.at), server.info, 'server'); if (!traded) one('这台设备上的', sync.device.name + '　' + when(local.at), infoOf(local.data), 'local'); card.append(row);
    }, { closable: false }));
  }
  function panel() {
    if (box) return; if (!sync.loggedIn) { void askLogin(); return; }
    show('账号「' + sync.name + '」', (card, end) => {
      const say = make('p', 'acc-state'), list = make('div', 'acc-list'), paint = () => { if (!card.isConnected && say.dataset.on) { sync.listeners.delete(paint); return; } say.dataset.on = '1'; say.textContent = (STATUS[sync.status] || '') + (sync.status === 'error' && sync.why ? '：' + sync.why : '') + (sync.status === 'ok' && sync.at ? '（' + when(sync.at) + '）' : '') + '。'; };
      const fail = e => { say.textContent = e.message; }; paint(); sync.listeners.add(paint); card.append(make('p', 'acc-note', '市场昵称：' + (sync.nickname || '同步中') + '　可在「设置 → 游戏」中修改'), say, make('h3', '', '以前的存档'), list); list.textContent = '正在读…';
      sync.history().then(rows => {
        list.textContent = ''; if (rows.length < 2) list.append(make('p', 'acc-note', '还没有。以后换设备接着玩，或者隔十来分钟存一次，会自动留一份，最多 40 份。'));
        for (const r of rows) { const line = make('div', 'acc-save'), text = make('div'); text.append(make('b', '', when(r.at) + '　' + (r.device || '')), make('small', '', describe(r.info).join('　'))); line.append(text);
          line.append(r.kind === 'now' ? make('i', '', '当前') : button('换回', '', async e => { if (state.raid) { say.textContent = '战局里不能换，先出局。'; return; } if (!confirm('换回 ' + when(r.at) + ' 的存档？\n\n现在的进度会留在「以前的存档」里。')) return; e.target.disabled = true; try { await sync.restore(r.rev); } catch (err) { e.target.disabled = false; fail(err); } })); list.append(line); }
      }).catch(e => { list.textContent = e.message; });
      const row = make('div', 'acc-row'); row.append(button('退出登录', 'flat', async e => { if (state.raid) { say.textContent = '战局里不能退出，先出局。'; return; } if (!confirm('退出「' + sync.name + '」？\n\n账号进度留在服务器上，本机副本单独保留。画质和按键设置不变。')) return; e.target.disabled = true; say.textContent = '正在存最后一次…'; try { await sync.logout(); leave(); } catch (err) { e.target.disabled = false; fail(err); } }),
        button('马上同步', '', () => { void sync.sync(); }), button('关闭', 'primary', end)); card.append(row);
    });
  }

  // ---------- 首屏角落的账号按钮 ----------
  const corner = button('', 'flat', panel); corner.id = 'entry-account'; document.querySelector('#entry .ln-corner')?.prepend(corner);
  const label = () => { corner.textContent = sync.loggedIn ? '账号：' + sync.name + (SHORT[sync.status] ? '（' + SHORT[sync.status] + '）' : '') : sync.rec ? '重新登录' : '登录 / 注册'; }; label(); sync.listeners.add(label);
  sync.listeners.add(s => { if (s === 'ok') told = false; if ((s === 'offline' || s === 'expired') && !told && !state.raid && sync.rec) { told = true; toast(STATUS[s] + '。'); } });
  onWrite.add(() => { if (!leaving) sync.wrote(); });
  addEventListener('storage', e => {
    if (ownsRaid() || restricted()) return;
    if ((e.key === RECORD || e.key === null) && !sync.matches() && !leaving)
      leave('另一个页面切换了账号或更新了存档，请确认进度。');
  });

  // ---------- 什么时候同步 ----------
  try { const note = sessionStorage.getItem('sdc_account_note'); if (note) { sessionStorage.removeItem('sdc_account_note'); toast(note); } } catch { /* 没有就算了 */ }
  void withAccess(() => { if (sync.loggedIn) void sync.sync(); else if (auto) void askLogin(); }).catch(() => {});
  const look = () => { if (document.hidden) { if (sync.timer) void sync.sync(); } else sync.poll(); };   // 切到后台: 等着传的马上传; 回到前台: 看别的设备有没有新进度
  document.addEventListener('visibilitychange', look); addEventListener('pageshow', look); addEventListener('online', look); setInterval(() => { if (!document.hidden) sync.poll(); }, 20000);
  return { on: true, sync, open: panel,
    // 点「下一步」时: 没登录先问, 登录了等存档取回来再读档。返回 false = 网页马上要重新载入, 别往下走
    async ready() {
      if (state.profile) return !leaving && sync.matches(); if (!sync.loggedIn && !skipped) { if (!await askLogin()) return !leaving; }
      if (sync.loggedIn) { let timer; const wait = new Promise(r => { const tick = () => { timer = setTimeout(() => { if (sync.status === 'conflict') tick(); else r(); }, 15000); }; tick(); }); await Promise.race([sync.running || sync.sync(), wait]); clearTimeout(timer); }   // 服务器太慢就先用本机的, 以后再比
      if (!sync.canPlay()) { toast('请先登录取回进度，或选择只玩本机存档。'); return false; }
      return !leaving;
    } };
}
