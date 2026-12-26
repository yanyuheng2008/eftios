// assetKeep.js - 跨局留着的模型和贴图 (物品 / 枪和配件 / Bot 的枪 / 人物和装备) 按字节设上限: 回大厅、进下一局之前, 最久没用的先放掉
//   以前没有上限: Bot 用真实配装以后 (158 把枪、几百种配件和衣服), 每打一局多出一批, 手机路径一局多 40–60 MB (显卡一份 + 内存一份), 电脑一局多 100–150 MB, 打到第四局平板的浏览器被系统杀了
//   为什么放掉不会变黑: 这些贴图和网格的原数据一直在自己手里 (和地图贴图不同, 那边传完就丢), 放 = 从库里除名 + 还显存。还拿着旧对象的 (仓库里开着的详情窗、画图标的小画布) 再画一次时 Three 会自动重传; 库里再要就重新下载一份新的
//   谁算「最近用过」: 每次从库里取都记一个越来越大的号 (touch)。取一份模型时先记模型、再记它的材质和贴图, 所以贴图的号总比用它的模型大 → 从小到大放, 贴图轮到时用它的模型已经先放了
//   只在大厅和部署界面盖着的时候做 (main.js), 战局里一件也不放
import { MOBILE } from './platform.js';
import { variantsOf } from './partlod.js';

const MB = 1048576, stamp = new WeakMap(); let clock = 0;
export const touch = o => { if (o) stamp.set(o, ++clock); return o; };
export const lastUse = o => stamp.get(o) || 0;
// 上限: 比打一局用到的多一点 (海关一局: 手机约 105 MB, 电脑约 380 MB), 这样上一局的东西多半还在, 再进同一张图不用重下
export const LIMIT = { bytes: (+globalThis.localStorage?.getItem('sdc_keep_mb') || (MOBILE ? 130 : 480)) * MB };   // sdc_keep_mb: 调试
// 一张贴图占多少: 压缩的 = 显卡一份 + 内存一份原数据; 图片 = 显卡里展开的 RGBA + mip。还没到的算 0
export function texBytes(t) { if (t?.isCompressedTexture && !t.mipmaps?.length) return 0; let n = 0; for (const m of t?.mipmaps || []) n += m.data?.byteLength || 0; if (n) return n * 2; const i = t?.image; return i?.width ? i.width * i.height * 16 / 3 : 0; }
// 几份网格占多少 (共用的顶点只算一次): 显卡一份 + 内存一份
export function geoBytes(list) { const seen = new Set(); let n = 0; for (const g of list) if (g?.attributes) for (const a of [...Object.values(g.attributes), g.index]) if (a?.array && !seen.has(a)) { seen.add(a); n += a.array.byteLength; } return n * 2; }
// 还显存。partlod.js 从它分出来的几份 (少画小零件的) 和它共用顶点, 各有各的顶点登记, 一起还才还得干净
export function freeGeos(list) { for (const g of new Set(list)) if (g) { for (const v of variantsOf(g)) v.dispose(); g.dispose(); } }

export const stats = { sweeps: 0, dropped: 0, droppedMB: 0, mb: 0, units: 0, ms: 0 };
// libs: 有 kept() 的几个库, 返回 [{at 最近一次用的号, bytes, drop()}]。放到 limit 以下为止
export function sweep(libs, limit = LIMIT.bytes) {
  const t0 = performance.now(), L = libs.flatMap(l => l?.kept?.() || []); let sum = L.reduce((s, u) => s + u.bytes, 0), n = 0, freed = 0;
  if (sum > limit) { L.sort((a, b) => a.at - b.at); for (const u of L) { if (sum <= limit) break; if (!u.bytes) continue; u.drop(); sum -= u.bytes; freed += u.bytes; n++; } }
  stats.sweeps++; stats.dropped += n; stats.droppedMB = +(stats.droppedMB + freed / MB).toFixed(1); stats.mb = +(sum / MB).toFixed(1); stats.units = L.length - n; stats.ms = +(performance.now() - t0).toFixed(1); return { n, freed, sum };
}
// 出库的材质: 不 dispose 的话它占着的那份程序引用永远还不掉, 每换一次图多留约 1 个旧程序; 直接 dispose 引用数会到 0, 程序被删, 同一张图下一局又要现编 (一个 50–110 毫秒)。
//   所以先替它给每个程序多记一次引用 (sdcHold) 再 dispose, 换图时 (main.js dropMap → dropRetired) 才还: 那时老图的程序本来就用不上了, 各图通用的另有 sdcPin 留着
const renderers = [], retired = []; export const watchPrograms = r => { renderers.push(r); };   // 主画面 + 画图标的小画布: dispose 对两边都生效
export function retire(m) {
  if (!m || m.isShaderMaterial) return;   // 红点 / 全息: 自带着色器的编号跟着最后一份材质走, 放掉再来就是新编号、新程序
  for (const r of renderers) if (r.properties.has(m)) for (const p of r.properties.get(m).programs?.values() || []) if (!p.sdcHold) { p.sdcHold = true; p.usedTimes++; }
  m.dispose(); retired.push(new WeakRef(m));   // 还有人拿着它再画 (开着的详情窗) 会重新占上, 换图时再放一次
}
export function dropRetired() {
  for (const w of retired.splice(0)) w.deref()?.dispose();
  for (const r of renderers) { const L = r.info.programs; for (const p of [...L || []]) if (p.sdcHold) { p.sdcHold = false; if (--p.usedTimes === 0) { L[L.indexOf(p)] = L.at(-1); L.pop(); p.destroy(); } } }   // 同 Three 的 releaseProgram
}
// 一张贴图连同用它的材质
const unshelve = (mats, k) => { const m = mats.get(k); mats.delete(k); retire(m); };
export const texUnits = (tex, mats) => {
  const by = new Map(); for (const [k, m] of mats) for (const t of [m.map, m.uniforms?.uMark?.value]) if (t) (by.get(t) || by.set(t, []).get(t)).push(k); const own = new Set(tex.values());
  const out = [...tex].filter(([, t]) => t).map(([k, t]) => ({ at: lastUse(t), bytes: texBytes(t), drop() { tex.delete(k); for (const q of by.get(t) || []) unshelve(mats, q); t.dispose(); } }));
  for (const [t, ks] of by) if (!own.has(t)) out.push({ at: Math.max(...ks.map(k => lastUse(mats.get(k)))), bytes: texBytes(t), drop() { for (const q of ks) unshelve(mats, q); t.dispose(); } });   // 红点 / 全息的准星图不在 tex 里
  return out;
};
globalThis.sdcKeep = { stats, LIMIT };   // 调试: 控制台看 sdcKeep.stats
