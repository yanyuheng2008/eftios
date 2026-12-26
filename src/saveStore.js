import { fenced } from './raidGuard.js';
// saveStore.js - 存档 / 设置 / 方案怎么写进浏览器, 坏了、满了怎么办; 文件只走账号服务，旧的全局导入 / 撤销键不再读取。
//   每个键存两份: 主份 = 原来的键, 内容就是原来的 JSON; 备份 = <键>_bak, 是上一次写好的那份, 前面带 'sdc1|时间|长度|校验|'。<键>_seal 记着主份的校验。
//   先把旧的挪进备份再写主份, 任何一步断掉至少有一份完整的。读的时候主份解不开就用备份, 解不开的原样留在 <键>_broken。
//   浏览器存满: 主份写不进去时旧的原封不动 (setItem 要么整条写进去要么不变), 抛 SaveFull, 由界面告诉用户。
export class SaveFull extends Error { constructor() { super('浏览器的存储空间满了，这次的改动没存下来。之前的存档还在。'); this.name = 'SaveFull'; } }
export function digest(text) {   // cyrb53, 30 万字约 1 毫秒
  let a = 0xdeadbeef, b = 0x41c6ce57; for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909); b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909); return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
const mine = () => gameStorage(), seal = (text, at) => at + '|' + text.length + '|' + digest(text);
const json = text => { try { const v = JSON.parse(text); return v && typeof v === 'object'; } catch { return false; } };
const sealed = (storage, key, text) => { const s = storage.getItem(key + '_seal'); return !!s && s.slice(s.indexOf('|') + 1) === text.length + '|' + digest(text); };
export function unwrap(row) { const m = /^sdc1\|(\d+)\|(\d+)\|(\w+)\|/.exec(row || ''); if (!m) return null; const text = row.slice(m[0].length); return text.length === +m[2] && digest(text) === m[3] ? { text, at: +m[1] } : null; }

export const onWrite = new Set();   // 写好以后告诉谁 (accountSync.js 传到服务器), 收到的是键名
export function writeSafe(key, text, storage = mine(), now = Date.now()) {
  if (key === PROFILE && storage.checkProfile) storage.checkProfile(text);
  const prev = storage.getItem(key); if (prev === text) return 'same';
  let bak = true; if (prev && (sealed(storage, key, prev) || json(prev))) { const at = +(storage.getItem(key + '_seal') || '').split('|')[0] || now; try { storage.setItem(key + '_bak', 'sdc1|' + seal(prev, at) + '|' + prev); } catch { bak = false; } }
  try { storage.setItem(key, text); }
  catch {   // 满了: 主份里还是旧的, 先腾掉备份再试一次; 还不行就把备份放回去
    const old = storage.getItem(key + '_bak'); storage.removeItem(key + '_bak'); try { storage.setItem(key, text); bak = false; } catch { try { if (old) storage.setItem(key + '_bak', old); } catch { /* 主份还在 */ } throw new SaveFull(); }
  }
  if (storage.getItem(key) !== text) { if (prev !== null) storage.setItem(key, prev); throw Error('写进去和读出来不一样，这次的改动没存下来。之前的存档还在。'); }
  try { storage.setItem(key + '_seal', seal(text, now)); } catch { storage.removeItem(key + '_seal'); }
  if (storage === pageStorage || storage === globalThis.localStorage) for (const f of onWrite) f(key);
  return bak ? 'ok' : 'single';   // single = 存好了, 但空间紧, 没有备份
}
// parse(文字) 解不开就抛错。返回 {value, from: 'main' | 'backup' | null, at: 备份的时间, broken: 有解不开的}
export function readSafe(key, parse = JSON.parse, storage = mine()) {
  const text = storage.getItem(key), got = t => { try { return { value: parse(t) }; } catch (e) { console.warn(key, e); return null; } };
  if (text !== null) { const r = got(text); if (r) return { ...r, from: 'main', at: 0, broken: false }; }
  const b = unwrap(storage.getItem(key + '_bak')), r = b && got(b.text); if (text !== null) try { if (storage.getItem(key + '_broken') === null) storage.setItem(key + '_broken', text); } catch { /* 放不下就算了 */ }
  return r ? { ...r, from: 'backup', at: b.at, broken: text !== null } : { value: null, from: null, at: 0, broken: text !== null };
}
// 大改版前把当时的存档原样另存一份 (<键>_before_<名字>), 只存第一次、以后不覆盖、不进轮换。返回 'kept' 刚存好 / 'had' 早就有 / 'full' 放不下
export function keepBefore(key, name, storage = mine(), now = Date.now()) {
  const slot = key + '_before_' + name; if (unwrap(storage.getItem(slot))) return 'had';
  const main = storage.getItem(key), text = main !== null && json(main) ? main : unwrap(storage.getItem(key + '_bak'))?.text; if (!text) return 'had';
  const row = 'sdc1|' + seal(text, now) + '|' + text; try { storage.setItem(slot, row); if (storage.getItem(slot) === row) return 'kept'; } catch { /* 满了 */ } storage.removeItem(slot); return 'full';
}
export const readBefore = (key, name, storage = mine()) => unwrap(storage.getItem(key + '_before_' + name));
// 给只认 getItem / setItem 的代码用 (prestige.js): 存档键走两份轮换, 别的键照旧
export const safeStorage = (key, storage = mine()) => ({ getItem: k => storage.getItem(k), removeItem: k => storage.removeItem(k), setItem: (k, v) => { if (k === key) writeSafe(k, v, storage); else storage.setItem(k, v); } });
// 请浏览器别在空间紧张时清掉这个网站 (只有 HTTPS / localhost 能问); 返回 true / false / null (问不了)
export async function askPersist() { try { if (!navigator.storage?.persist) return null; return await navigator.storage.persisted() || await navigator.storage.persist(); } catch { return null; } }

// ---------- 导出 / 导入 ----------
export const PROFILE = 'sdc_profile_v1', SETTINGS = 'sdc_settings_v1', FORMAT = 2;
export const KEYS = { [PROFILE]: '存档', sdc_online_v1: '在线时长', [SETTINGS]: '设置和按键', sdc_schemes_v1: '画质 / 按键方案', sdc_weapon_builds_v1: '改枪预设', sdc_planmarks: '地图标记', sdc_map: '上次的地图', sdc_prestige_backup_v1: '转生前的备份' };
export const fileName = (now = new Date()) => { const p = n => String(n).padStart(2, '0'); return `搜打撤存档-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`; };

// 一个页面终生使用同一分区。切换账号或整套替换后必须重载，旧页不跟随新凭证。
export const RECORD = 'sdc_account_v2', PRESTIGE = 'sdc_prestige_backup_v1';
export function record(text) {
  try {
    const r = JSON.parse(text);
    if (/^[0-9a-f]{32}$/.test(r?.subject) && /^[0-9a-f]{32}$/.test(r.slot) &&
        Number.isSafeInteger(r.rev) && r.rev >= 0) return r;
  } catch {}
  return null;
}
export function checkOwner(text, subject) {
  const p = JSON.parse(text);
  if (!Array.isArray(p?.stash?.items) || !p.loadout || Array.isArray(p.loadout) ||
      typeof p.loadout !== 'object' || p._sdcOwner !== subject)
    throw Error('这份进度和账号对不上，已保留原件。请联系管理员。');
  return p;
}
export function partition(raw, r, guard = () => {}) {
  // A v1 session may have belonged to someone else. Leave its entire original progress namespace
  // untouched. A standalone guest with no old session continues in its existing local save.
  const prefix = r ? 'sdc2:' + r.subject + ':' + r.slot + ':' :
    raw.getItem('sdc_account_v1') !== null ? 'sdc2:guest:' : '';
  const path = k => {
    if (!r && (k === SETTINGS || k.startsWith(SETTINGS + '_'))) return k;
    if (r && k.startsWith(PROFILE + '_before_')) return 'sdc2:' + r.subject + ':' + k;
    return prefix && Object.keys(KEYS).some(key => k === key || k.startsWith(key + '_')) ? prefix + k : k;
  };
  return {
    subject: r?.subject,
    checkProfile(text) { guard(); checkOwner(text, r?.subject); },
    getItem: k => raw.getItem(path(k)),
    removeItem(k) { guard(); raw.removeItem(path(k)); },
    setItem(k, value) {
      guard();
      if (k === PROFILE || k === PRESTIGE) checkOwner(k === PROFILE ? value : JSON.parse(value).save, r?.subject);
      raw.setItem(path(k), value);
    }
  };
}
let pageStorage;
export function gameStorage() {
  if (pageStorage) return pageStorage;
  const raw = globalThis.localStorage, enabled = globalThis.document?.querySelector('meta[name="sdc-account"]');
  const bind = enabled ? record(raw.getItem(RECORD)) : null;
  pageStorage = partition(raw, bind, () => {
    if (fenced()) throw Error('请回到正在进行战局的页面。');
    const now = enabled ? record(raw.getItem(RECORD)) : null;
    if (now?.slot !== bind?.slot || now?.subject !== bind?.subject) throw Error('账号或进度已经切换，请刷新页面。');
  });
  return pageStorage;
}
