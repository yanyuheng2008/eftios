// weaponBuilds.js - 武器预设的存取 (离线端 EditBuildScreen)。只存装配树, 不存物品本身。
// 存档键单独一份: [{id, name, gun: 枪 key, tree: {槽: [物品 key, 子树]}}]
import { ITEMS } from './items.js';
import { stockTree, buildIssue } from './itemTree.js';
import { STARTER_GUNS } from './starterGuns.js';
import { gameStorage, readSafe, writeSafe } from './saveStore.js';
import { renameMags, guardTree } from './magMigration.js';
const KEY='sdc_weapon_builds_v1';
// Don't silently overwrite a damaged file with an empty preset list. Preserve
// individual unavailable rows on disk (e.g. a catalogue that isn't loaded yet).
function read(s) {
  const r=readSafe(KEY,raw=>{
    const rows=JSON.parse(renameMags(raw));
    if (!Array.isArray(rows)) throw Error('预设列表格式错误');
    return rows;
  },s);
  if (!r.from && r.broken) throw Error('预设列表读取失败，未覆盖原记录');
  return r.value || [];
}
function usable(b) {
  if (!b || typeof b.id!=='string' || !b.id || typeof b.name!=='string' || typeof b.gun!=='string') return null;
  let tree=guardTree(b.gun,b.tree);
  const d=ITEMS[b.gun];
  if(d?.aa12Rig&&b.aa12Slots==null&&tree&&typeof tree==='object'&&!Array.isArray(tree)&&Object.keys(tree).every(s=>s==='mod_magazine')){
    const {mod_stock,mod_barrel}=stockTree(d.build);
    tree={mod_stock,...tree,mod_barrel};
  }
  return !buildIssue(b.gun,tree) ? {id:b.id,name:b.name,gun:b.gun,tree} : null;
}
export function loadBuilds() {
  try {return read(gameStorage()).map(usable).filter(Boolean);}
  catch {return [];}
}
export const stockBuild=gun=>({id:'stock',name:'基础预设',gun,tree:stockTree(ITEMS[gun].build),stock:true});   // ch.json: Stock build
// 自带的满改预设 (和默认仓库里那几把同一份装法), 不能删
export const fullBuilds=()=>STARTER_GUNS.map(r=>({id:'full-'+r.gun,name:r.name,gun:r.gun,tree:r.tree,stock:true}));

export function saveBuild(name,gun,tree,id=null) {
  name=name.trim();
  if (!name || name.length>40) throw Error('预设名称应为 1–40 个字符');
  const err=buildIssue(gun,tree);if (err) throw Error(err);
  const s=gameStorage(),rows=read(s),prior=rows.find(b=>b?.id===id && usable(b));
  if (id && !prior) throw Error('此预设已被删除，请另存为新预设');
  const filtered=rows.filter(b=>b!==prior && !(b?.name===name && usable(b)));
  const row={id:prior?.id||'b'+Date.now().toString(36)+Math.floor(Math.random()*1296).toString(36),name,gun,tree};
  if(ITEMS[gun].aa12Rig)row.aa12Slots=1;
  while (!prior && rows.some(b=>b?.id===row.id)) row.id+='x';
  filtered.push(row);writeSafe(KEY,JSON.stringify(filtered),s);return row;
}
export function deleteBuild(id) {
  const s=gameStorage(),rows=read(s),out=rows.filter(b=>b?.id!==id || !usable(b));
  if (out.length===rows.length) throw Error('找不到此预设');
  writeSafe(KEY,JSON.stringify(out),s);return out;
}
