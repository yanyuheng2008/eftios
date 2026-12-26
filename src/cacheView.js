// cacheView.js - 设置里的「缓存」页 (素材缓存 + 存档导出导入) 和「我的方案」那几行 (图像 / 控制 / 触控页)。样式照 settings.css。
// 每个函数收 ctx = {draft, state, say(提示), redraw(), selects, button(字, 点了做什么, 类名), element(标签, 类名, 字)}, 返回要放进页里的一段。
import { cache, ready, onCache, clearAssets, compactAssets, diskUsage, mb, reloadManifest, cacheErrorText } from './assetCache.js';
import { setNames, setState, room, jobs, onJobs, startSet, pauseSet } from './assetDownload.js';
import { GROUPS, listSchemes, saveScheme, renameScheme, deleteScheme, applyScheme, currentScheme } from './schemes.js';
import { fileName, askPersist } from './saveStore.js';

const row = (ctx, name, ...right) => { const r = ctx.element('div', 'pref-row'); r.append(ctx.element('label', '', name), ...right); return r; };
const when = t => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---------- 方案 ----------
export const schemeRows = group => ctx => {
  const { draft, element, button } = ctx, title = GROUPS[group].title, all = listSchemes(group), now = currentScheme(group, draft), box = element('div', 'pref-scheme');
  const select = element('select'); select.id = 'pref-scheme-' + group; select.setAttribute('aria-label', '我的' + title); const none = element('option', '', all.length ? '（没有套用）' : '（还没有存过）'); none.value = ''; none.hidden = !!all.length && !!now; select.append(none); for (const r of all) { const o = element('option', '', r.name); o.value = r.name; select.append(o); } select.value = now || '';
  select.onchange = () => { const r = all.find(q => q.name === select.value); if (!r) return; applyScheme(group, r, draft); ctx.redraw(); ctx.say('已换成「' + r.name + '」，点「保存」生效。'); };
  const line = row(ctx, '我的' + title + '：', select); box.append(line); ctx.selects.enhance(select, line.firstChild); if (!all.length) select.disabled = true;
  const act = (fn, text) => { try { const name = fn(); if (name === undefined) return; ctx.redraw(); ctx.say(text(name)); } catch (e) { ctx.say(e.message); } }, tools = element('div', 'pref-tools');
  tools.append(button('存为新方案', () => act(() => { const name = prompt('给这套' + title + '起个名字（12 个字以内）', '方案 ' + (all.length + 1)); if (name === null) return; if (all.some(r => r.name === name.trim()) && !confirm('已经有「' + name.trim() + '」，用现在的设置盖掉它？')) return; return saveScheme(group, name, draft); }, n => '已存为「' + n + '」。'), 'pref-bind'));
  if (now) tools.append(button('改名', () => act(() => { const name = prompt('新名字（12 个字以内）', now); return name === null ? undefined : renameScheme(group, now, name); }, n => '改名为「' + n + '」。'), 'pref-bind'), button('删除', () => act(() => { if (!confirm('删掉方案「' + now + '」？现在的设置不变。')) return; deleteScheme(group, now); return now; }, n => '删掉了「' + n + '」。'), 'pref-bind'));
  box.append(tools); return box;
};

// ---------- 缓存 ----------
const HOW = { cache: '断网也能打开网页，已经存好的地图照常玩', idb: '局域网模式：打开网页要连着服务器，存好的素材不再重下' };
const LABEL = { wait: '排队中', run: '暂停', pause: '继续', error: '继续', full: '再试一次', done: '已存好' };
export function cacheRows(ctx) {
  const { element, button } = ctx, box = element('div', 'pref-cache'), live = [], paint = () => { if (!box.isConnected) { if (shown) stop(); return; } shown = true; for (const f of live) f(); }; let shown = false; const offs = [onJobs(paint), onCache(paint)], stop = () => offs.forEach(f => f());
  box.append(element('div', 'pref-group', '游戏素材'));
  const how = element('output', 'pref-value wide'), used = element('output', 'pref-value wide'); box.append(row(ctx, '存法：', how), row(ctx, '已经占用：', used)); const maps = element('div', 'pref-maps'); box.append(maps);
  how.textContent = '正在看…'; used.textContent = '—';
  const clear = row(ctx, '清除素材缓存：', button('清除', async () => { if (!confirm('把存在这台设备上的游戏素材全部删掉？\n\n存档、设置和方案不动。下次进图要重新下载。')) return; for (const n of jobs.keys()) pauseSet(n); await clearAssets(); jobs.clear(); ctx.redraw(); ctx.say('素材缓存清掉了，存档和设置没动。'); }, 'pref-bind')); clear.classList.add('pref-action'); clear.hidden = true; box.append(clear);
  void (async () => {
    await ready;
    if (!box.isConnected) return stop();
    // 本机存储已打开但总清单没取到，仍然允许在这里重试，不必重开游戏。
    if (!cache.on && (!cache.store || cache.manifest)) {
      how.textContent = '没有开';
      maps.append(element('div', 'pref-note', cache.why + '。素材照旧每次向服务器要，不影响玩。'));
      return stop();
    }
    let shownAt=0,controller,free;
    const compact=button('瘦身',async()=>{
      if(controller){controller.abort();return;}
      if(ctx.state.raid||ctx.state.busy)return ctx.say('回大厅后再整理缓存。');
      controller=new AbortController();compact.textContent='暂停';
      try{
        const r=await compactAssets({signal:controller.signal,progress:v=>{
          if(!box.isConnected){controller?.abort();return;}
          compact.textContent='暂停 '+Math.floor(v.done*100/v.total)+'%';
        }});
        ctx.say((r.paused?'已暂停，':'整理完成，')+'节省 '+mb(r.saved)+'。');
      }catch(e){ctx.say('整理暂停，原有素材仍保留。'+(e.name==='QuotaExceededError'?'请先腾一点空间。':''));}
      finally{controller=null;compact.textContent='瘦身';sum(true);}
    },'pref-bind');
    const shrink=row(ctx,'无损整理旧缓存：',compact);
    shrink.classList.add('pref-action');box.insertBefore(shrink,clear);
    const sum = now => {
      const t=performance.now();if(now!==true&&t-shownAt<900&&shownAt)return;shownAt=t;
      const {bytes,saved,eligible}=diskUsage();
      shrink.hidden=!cache.on||(!eligible&&!controller);
      used.textContent=mb(bytes)+(saved>0?'（已省 '+mb(saved)+'）':free?'（可用 '+mb(free.free)+'）':'');
    };live.push(sum);
    void room().then(r => { free = r; if (box.isConnected) sum(true); });
    let views = [], rootError = cache.manifestError, refreshing = false, refreshed = false;
    const note = element('div', 'pref-note pref-manifest-status');
    note.setAttribute('role', 'status');
    const refresh = button('重新获取清单', async () => {
      if (refresh.disabled) return;
      refreshing = true;
      refresh.disabled = true;
      note.dataset.error = 'false';
      note.textContent = '正在重新获取清单，已下载的素材会保留。';
      try { await reloadManifest(); rootError = ''; refreshed = true; }
      catch (e) { rootError = cacheErrorText(e); }
      if (!box.isConnected) return stop();
      // 总清单暂时取不到，也可以用现有清单重试失败的分清单；不打断下载队列。
      refreshing = false;
      list();
    }, 'pref-bind');
    const action = row(ctx, '地图清单：', refresh);
    action.classList.add('pref-action');
    box.insertBefore(action, maps);
    box.insertBefore(note, maps);
    function summary() {
      if (refreshing) return;
      const pending = views.filter(v => v.pending).length, failed = views.filter(v => v.error).length;
      const warning = rootError || (!cache.on && cache.why) || (cache.offline ? '暂时连不上服务器' : '');
      let state = warning ? warning + (cache.on ? '。正在使用本机清单。' : '。') : '';
      if (pending) state += '正在核对清单…';
      else if (failed) state += failed + ' 项清单获取失败，请点「重新获取清单」。';
      else if (!warning && refreshed) state = '清单已更新，已下载的素材会保留。';
      if (note.textContent !== state) note.textContent = state;
      note.dataset.error = String(!!(warning || failed || !cache.on));
      if (!pending) refresh.disabled = false;
    }
    function list() {
      how.textContent = cache.on ? HOW[cache.mode] : '等待清单';
      clear.hidden = !cache.on;
      maps.textContent = '';
      const batch = views = [];
      const current = () => box.isConnected && batch === views;
      for (const set of setNames()) {
        const view = mapRow(ctx, set, current, summary);
        views.push(view);
        maps.append(view.row);
        void view.count();
      }
      if (cache.on) maps.append(element('div', 'pref-note', '不点下载也会存：进过一次的图，用到的素材自动留在这台设备上。想断网玩某张图，把它和「枪械、人物、声音、界面」两样都下全。'));
      summary();
      paint();
    }
    live.push(() => { for (const view of views) view.show(); });
    list();
  })();
  box.append(element('div', 'pref-group', '存档'), ...saveRows(ctx)); return box;
}
function mapRow({ element, button }, { id, title }, current, summary) {
  const r = element('div', 'pref-row pref-map'), text = element('small'), bar = element('i', 'pref-bar');
  const b = button('下载', () => {
    const j = jobs.get(id);
    if (j?.state === 'run' || j?.state === 'wait') pauseSet(id);
    else startSet(id);
  }, 'pref-bind');
  r.dataset.set = id;
  const mid = element('div', 'pref-map-info');
  mid.append(text, bar); bar.append(element('b'));
  r.append(element('label', '', title), mid, b);
  const view = { row: r, show, count, pending: false, error: '' };
  let st, was = jobs.get(id)?.state, serial = 0;
  async function count() {
    const n = ++serial;
    view.pending = true;
    let result, error = '';
    try { result = await setState(id); } catch (e) { error = cacheErrorText(e); }
    if (!current() || n !== serial) return;
    st = result; view.error = error; view.pending = false;
    show();
    summary();
  }
  function show() {
    const j = jobs.get(id), going = j && j.state !== 'done', active = j?.state === 'run';
    // 只在本次任务刚刚完成时重算一次，失败后等手动重试，避免每次刷新进度都发请求。
    if (was !== j?.state) { was = j?.state; if (was === 'done') void count(); }
    const all = going && j.total ? j.total : st?.bytes || 0;
    const got = going && j.total ? Math.min(all, j.got + (active ? j.inFlight : 0)) : st?.have || 0;
    const status = active ? j.note || (j.speed > 0 ? rate(j.speed) + (all > got ? '，还要' + left((all - got) / j.speed) : '') : j.phase) :
      j?.state === 'error' || j?.state === 'full' ? j.note : j?.state === 'pause' ? '已暂停' : '';
    const failed = !!view.error && !active && j?.state !== 'wait', full = st && !st.left && !going;
    const detail = failed ? view.error : status;
    text.textContent = !st && !going ? view.error || '正在核对清单…' : mb(got) + ' / ' + mb(all) + (detail ? '　' + detail : '');
    r.dataset.error = String(failed || j?.state === 'error' || j?.state === 'full');
    r.dataset.complete = String(!!full);
    bar.firstChild.style.width = all ? Math.min(active && j.got < all ? 99.9 : 100, got / all * 100).toFixed(1) + '%' : '0';
    b.textContent = going ? LABEL[j.state] : full ? LABEL.done : st?.have > st?.bytes * .02 ? '补全' : '下载';
    b.setAttribute('aria-label', b.textContent + title);
    b.disabled = !!full || (!st && !going);
  }
  return view;
}
function rate(v) {
  if (v >= 1e6) return (v / 1e6).toFixed(1) + ' MB/s';
  if (v >= 1000) return (v / 1000).toFixed(1) + ' KB/s';
  return Math.max(1, Math.round(v)) + ' B/s';
}
const left = s => s < 60 ? ' ' + Math.ceil(s) + ' 秒' : ' ' + Math.ceil(s / 60) + ' 分钟';

// ---------- 存档 ----------
function saveRows(ctx) {
  const { element, button, state } = ctx, out = [], action = (name, b) => { const r = row(ctx, name, b); r.classList.add('pref-action'); out.push(r); return r; };
  const sync = state.account?.sync;
  const note = element('div', 'pref-note', '文件备份只在登录并联网后可用。只能恢复本账号导出的文件。旧备份请保留原件，联系管理员核实。');
  out.push(note);
  void askPersist();
  if (!sync?.loggedIn) return out;
  const run = fn => async () => {
    if (state.raid) return ctx.say('战局里不能换存档，请先出局。');
    try { await fn(); } catch (e) { ctx.say(e.message); }
  };
  action('导出存档：', button('导出成文件', run(async () => {
    const text = await sync.exportFile(), a = element('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = fileName(); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    ctx.say('已导出账号备份。画质和操作布局保留在本机。');
  }), 'pref-bind'));
  const file = element('input');
  file.type = 'file'; file.accept = '.json,application/json,text/plain'; file.hidden = true; file.id = 'pref-import-file';
  file.onchange = run(async () => {
    const f = file.files[0]; file.value = ''; if (!f) return;
    if (f.size > 19000000) throw Error('文件太大，请检查是否选对了备份。');
    await sync.importFile(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await f.arrayBuffer()), b => {
      const i = state.checkSave(b.data.sdc_profile_v1);
      return confirm('恢复账号「' + sync.name + '」在 ' + when(b.at) + ' 导出的备份？\n等级 ' + i.level +
        '，卢布 ' + Number(i.money || 0).toLocaleString('zh-CN') + (i.missing ? '\n当前版本不认识 ' + i.missing + ' 件物品。' : '') +
        '\n现在的云档会留在「以前的存档」里。');
    });
  });
  action('导入存档：', button('选文件', () => file.click(), 'pref-bind')).append(file);
  if (sync.rec.undo) action('导入前的存档：', button('换回去', run(async () => {
    if (confirm('要换回导入前的进度吗？现在的进度会留在账号历史里。')) await sync.undo();
  }), 'pref-bind'));
  return out;
}
