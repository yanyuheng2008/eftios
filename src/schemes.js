// schemes.js - 画质方案和操作方案: 把现在这页的设置起个名字存下来, 以后一键换回。改枪预设是另外一套 (weaponBuilds.js)。
import { PRESETS, read } from './settings.js';
import { writeSafe, readSafe } from './saveStore.js';
const KEY = 'sdc_schemes_v1', MAX = 12;
export const GROUPS = {
  gfx: { title: '画质方案', get keys() { return this.list ||= [...Object.keys(PRESETS[0]), 'quality', 'fps', 'autoQuality', 'pip', 'lightStyle', 'lightPower', 'postfx', 'brightness', 'saturation', 'vibrance', 'clarity']; } },   // 用到时才读 PRESETS: 这个文件比 settings.js 先跑
  ctl: { title: '操作方案', keys: ['control', 'keys', 'layout', 'layoutScale', 'layoutHide', 'layoutOpacity', 'keyOpacity', 'size', 'labels', 'leftFire', 'uiPinch', 'turn', 'mouse', 'ads', 'hold', 'invert', 'gyro', 'gyroSensitivity', 'gyroAds', 'gyro2', 'gyro4', 'gyro8', 'gyro9', 'gyroV', 'gyroInvert', 'gyroInvertX', 'aimLock', 'fireLock', 'leanMode', 'sprint', 'fixedStick'] },
};
const load = () => { const v = readSafe(KEY).value || {}; return { gfx: rows(v.gfx), ctl: rows(v.ctl) }; }, rows = a => (Array.isArray(a) ? a : []).filter(r => r && typeof r.name === 'string' && r.data && typeof r.data === 'object');
const pick = (group, s) => JSON.parse(JSON.stringify(Object.fromEntries(GROUPS[group].keys.filter(k => s[k] !== undefined).map(k => [k, s[k]])))), store = all => writeSafe(KEY, JSON.stringify(all));
export const listSchemes = group => load()[group];
export const cleanName = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 12);
export function saveScheme(group, name, s) { name = cleanName(name); if (!name) throw Error('名字不能空着。'); const all = load(), at = all[group].findIndex(r => r.name === name), row = { name, data: pick(group, s) }; if (at >= 0) all[group][at] = row; else { if (all[group].length >= MAX) throw Error('最多存 ' + MAX + ' 套，先删掉不用的。'); all[group].push(row); } store(all); return name; }
export function renameScheme(group, from, to) { to = cleanName(to); if (!to) throw Error('名字不能空着。'); const all = load(), row = all[group].find(r => r.name === from); if (!row) return from; if (to !== from && all[group].some(r => r.name === to)) throw Error('已经有一套叫「' + to + '」。'); row.name = to; store(all); return to; }
export function deleteScheme(group, name) { const all = load(); all[group] = all[group].filter(r => r.name !== name); store(all); }
// 换上一套: 走一遍读设置时的检查, 别的设备存的、旧版本存的、这台用不了的值会换成能用的
export function applyScheme(group, row, draft) { const next = read(JSON.stringify({ ...draft, ...row.data })); for (const k of GROUPS[group].keys) draft[k] = next[k]; return draft; }
const canon = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
// 现在的设置正好是哪一套 (没有 = null)
export function currentScheme(group, draft) { const now = canon(pick(group, draft)); return listSchemes(group).find(r => canon(pick(group, applyScheme(group, r, { ...draft }))) === now)?.name ?? null; }
