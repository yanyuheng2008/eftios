// attach.js - 背包 / 仓库 / 搜刮窗里把弹匣、配件直接拖到枪上 (或拖到能装东西的散件上)。照离线端, 依据和地址在 analysis/dragmod/REPORT.md:
//   弹匣只看枪自己的弹匣槽 (武器类 0x4098470); 别的配件把枪上的槽从外到里看一遍 (0x1df4740: 枪自己的槽按次序, 再一层层往里), 装进第一个装得上的空槽 (0x1b4e140)。
//   槽里已经有东西的不对调: 离线端这一版同样不让放 (对调的分支被写死的开关 0x23f1100 关掉了), 先拆下来再装。
//   战局里: 必需槽和「战局中无法安装」的件不能动 (Workshop.blocked); 仓库里没有这条。
import { ITEMS } from './items.js';
import { MAG, incomplete, ammoType, sockets } from './itemTree.js';
import { fitsSlot } from './workshop.js';

const nick = it => { const d = ITEMS[it.id]; return '「' + (d.short || d.name).trim() + '」'; };
const isMag = it => ITEMS[it?.id]?.cat === 'magazine';
export const isPart = it => { const d = ITEMS[it?.id]; return !!d && !d.build && !d.gear && !d.gearPart && (!!d.piece || d.cat === 'magazine'); };
// 能往上装东西的: 枪, 或者自己带槽的散件 (导轨、枪管…)。护甲和头盔另有一套 (Workshop.gearFit)
export const takesParts = it => { const d = ITEMS[it?.id]; return !!d?.mounts && !d.gear && Object.keys(d.mounts).length > 0; };
// 全部槽, 次序照离线端: 先是这件自己的, 再依次是每个槽里那件的 (由外到里)
export function slotsOf(it) {
  const own = Object.entries(ITEMS[it.id]?.mounts || {}).map(([name, slot]) => ({ owner: it, name, slot, child: it.mods?.[name] }));
  return [...own, ...own.flatMap(s => s.child ? slotsOf(s.child) : [])];
}
// 试装 / 真装一件。host = {item, grid, slot} 被装的那件在哪; from = 要装的件现在的格子
function put(bench, host, from, socket, part, dry) {
  if (!from?.canMove(part)) return false;
  return bench.rework({ item: host.item, grid: host.grid?.worn ? null : host.grid }, [from], [socket.owner], {   // 对方身上的枪在装备槽里, 不管占几格
    pull: () => from.remove(part), edit() { socket.owner.mods = { ...socket.owner.mods, [socket.name]: part }; }
  }, dry);
}
// 拖上去会怎样。null = 这两件之间谈不上装配件; {socket} = 能装, 装在这个槽; {why} = 不能, 为什么; match = 有对得上的槽 (只是现在装不了)
export function partFit(bench, host, from, part) {
  const root = host?.item; if (!root || root === part || !isPart(part) || !takesParts(root)) return null;
  const gun = !!ITEMS[root.id].build, no = '这把枪装不上' + nick(part);
  if (isMag(part) && ITEMS[root.id].mounts[MAG]) {   // 弹匣: 只看枪自己的弹匣槽
    const at = slotsOf(root)[Object.keys(ITEMS[root.id].mounts).indexOf(MAG)];
    if (!at.slot.allow.includes(part.id)) return { why: no };
    if (at.child) return { match: true, why: ITEMS[at.child.id].internal ? '这把枪的弹仓是固定的，不能换弹匣' : bench.raid ? '枪上已有弹匣，不能直接换。先选「卸除弹匣」，或拿着枪按换弹键' : '枪上已有弹匣，不能直接换。先选「卸除弹匣」再装' };
    if (part.loaded && ammoType(part) !== ITEMS[root.id].ammo) return { match: true, why: '弹匣里的子弹口径和这把枪不一样' };
  }
  const list = slotsOf(root).filter(s => fitsSlot(root, s, part)); if (!list.length) return { why: gun ? no : nick(root) + '上装不了' + nick(part) };
  const lack = host.slot || host.grid?.worn ? incomplete(part) : null;   // 穿在身上的枪不能装上缺零件的件 (0x40a8980)
  if (lack) return { match: true, why: nick(part) + '自己还缺基础部件，要先装齐' };
  let full = null, why = '';
  for (const s of list) {
    const stop = bench.blocked(s, part); if (stop) { why ||= stop; continue; }
    if (s.child) { full ||= s.child; continue; }
    const hit = bench.clashOf(root, s, part); if (hit) { why ||= '无法同时安装 ' + nick(hit[0]) + ' 和 ' + nick(hit[1]); continue; }
    if (put(bench, host, from, s, part, true)) return { match: true, socket: s, why: '' };
    why ||= bench.tight ? '装上以后占的格子变多，原地放不下，先把旁边的东西挪开' : '这件东西现在不能动';
  }
  return { match: true, why: why || '那个位置已经装着' + nick(full) + '，先拆下来再装' };
}
// 真的装上: 重新判一遍再动手, 只有全部成功才生效
export function attachPart(bench, host, from, part) {
  const fit = partFit(bench, host, from, part); if (!fit?.socket) return { ok: false, why: fit?.why || '这里装不上' };
  const at = Array.from(sockets(host.item)).find(s => s.owner === fit.socket.owner && s.name === fit.socket.name);
  return at && !at.child && put(bench, host, from, at, part, false) ? { ok: true, socket: at } : { ok: false, why: '物品已变动' };
}
