// 只画实际装填的首发和膛内子弹（含弹巢）。预览和第一人称共享已缓存的弹药几何与贴图。
// 导出的弹药有不同的落地朝向。rec.u 恢复预制体局部坐标，再将 +Z 指向枪模的 +X。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { feed, chamberRound, MAG, CHAMBER } from './itemTree.js';
import { matOf } from './weaponRig.js';

const forward = new THREE.Matrix4().makeRotationY(Math.PI / 2);
export function cartridgeFrame(u,bbox) {
  if (u?.length !== 7) return null;
  const frame = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(...u).normalize())
    .setPosition(u[4],u[5],u[6]).premultiply(forward);
  // 6 款弹药的导出根轴与网格轴相差 90°。它们的底缘在原始网格 -X、弹尖在 +X。
  // 只修复长轴明确为 X、且变换后 X 轴变成横向的网格，保留圆片弹的原始坐标。
  if (bbox && bbox[3]-bbox[0] > 1.5 * Math.max(bbox[4]-bbox[1],bbox[5]-bbox[2])
    && Math.abs(frame.elements[0]) < .01) {
    frame.makeTranslation(-bbox[0],-(bbox[1]+bbox[4])/2,-(bbox[2]+bbox[5])/2);
  }
  return frame;
}

function socket(node, name) {
  const joint = node?.rec.b?.find(b => b[0] === name);
  return joint && node.M.clone().multiply(matOf(joint[2]));
}

export function roundSockets(nodes, rig) {
  const root = nodes?.[0], d = ITEMS[root?.item.id], loose = d?.cat === 'magazine';
  const mag = loose ? root : nodes?.find(n => n.slot === MAG && n.parent === root);
  const top = socket(mag,'patron_001'), chamber = socket(root,CHAMBER), cells = [];
  // 弹巢的挂点只在对应的枪上。单独查看弹巢时，反乘弹巢绑定矩阵转回配件局部坐标。
  if (!top && root) {
    const gun = loose ? rig?.parts[d.piece?.[0]] : root.rec, mount = gun?.s?.[MAG];
    if (gun && (!loose || mount)) {
      const base = loose ? matOf(mount[0]).invert() : root.M;
      for (const [name,parent,t] of gun.b) {
        if (!/^patron_in_weapon_\d+$/.test(name)) continue;
        const bone = gun.b[parent]?.[0];
        if (loose && bone !== MAG) continue;
        cells.push({role:name,bone,position:base.clone().multiply(matOf(t))});
      }
      cells.sort((a,b) => a.role.localeCompare(b.role));
      // 单发内置装填的枪（GL-40）没有可拆弹匣，也没有独立的膛内物品。
      if (!cells.length && !loose && !d.chamberSlot && !d.mounts?.[MAG] && chamber)
        cells.push({role:CHAMBER,position:chamber});
    }
  }
  return {mag:top, chamber, cells};
}

function idOf(stack) {
  return stack?.count > 0 && ITEMS[stack.id]?.cat === 'ammo' ? stack.id : null;
}

// 与开火消耗顺序相同，栈尾先出。多膛最多 6 个位置，不分配摊平数组。
function cellAmmo(stacks, i) {
  for (let j = (stacks?.length || 0) - 1; j >= 0; --j) {
    if (i < stacks[j].count) return idOf(stacks[j]);
    i -= stacks[j].count;
  }
  return null;
}

export function roundKey(item) {
  const mag = feed(item), stacks = mag?.rounds;
  const shown = stacks && (ITEMS[mag.id]?.internal || ITEMS[mag.id]?.cat === 'weapon')
    ? stacks.map(s=>s.id+':'+s.count).join(',') : idOf(stacks?.at(-1));
  return [mag?.id,shown,idOf(chamberRound(item))].join('|');
}

async function visibleRound(models, position, id, role) {
  if (!position || !id) return null;
  const rec = await models.model(id);
  const frame = cartridgeFrame(rec?.u,rec?.bbox);
  if (!frame) return null;
  const mesh = new THREE.Mesh(rec.geo, rec.mats.length === 1 ? rec.mats[0] : rec.mats);
  mesh.name = 'round-' + role;
  mesh.userData.ammo = id;
  mesh.matrixAutoUpdate = false;
  mesh.matrix.multiplyMatrices(position, frame);
  return {rec,mesh};
}

export async function inspectRounds(models, item) {
  const stacks = feed(item)?.rounds, top = idOf(stacks?.at(-1)), chamber = idOf(chamberRound(item));
  if (!top && !chamber) return [];
  const rig = models.assemblies?.rig, sockets = roundSockets(rig?.nodes(item),rig);
  return (await Promise.all([
    visibleRound(models,sockets.mag,top,'mag'),
    visibleRound(models,sockets.chamber,chamber,'chamber'),
    ...sockets.cells.map((s,i) => visibleRound(models,s.position,cellAmmo(stacks,i),s.role))
  ])).filter(Boolean);
}

// 枪体 / 弹匣换模时各建一个挂件。切弹种或退弹立即移去旧模型，忽略迟到的下载。
function updateSlot(models, slot, parent, id, moving, hidden) {
  if (!slot.position) return;
  if (slot.id !== id) {
    if (slot.mesh) parent.remove(slot.mesh);
    slot.id = id;
    slot.mesh = null;
    const generation = ++slot.generation;
    if (id) visibleRound(models,slot.position,id,slot.role).then(round => {
      if (!round || generation !== slot.generation) return;
      slot.mesh = round.mesh;
      slot.rest = slot.mesh.matrix.clone();
      slot.mesh.visible = false;
      parent.add(slot.mesh);
    }).catch(err => console.warn('round model', id, err));
  }
  if (!slot.mesh) return;
  slot.mesh.visible = !hidden;
  if (moving && !hidden) {
    slot.mesh.matrix.multiplyMatrices(moving,slot.rest);
    slot.mesh.matrixWorldNeedsUpdate = true;
  }
}

export function clearWeaponRounds(A) {
  const state = A.roundState;
  if (!state) return;
  for (const slot of [state.mag,state.chamber,...state.cells]) {
    ++slot.generation;
    if (slot.mesh) state.skin.remove(slot.mesh);
  }
  A.roundState = null;
}

export function updateWeaponRounds(models, A, item, transforms) {
  if (!A.skin || !A.mount?.nodes) return;
  const skin = A.skin;
  if (A.roundState?.skin !== skin) {
    clearWeaponRounds(A);
    const sockets = roundSockets(A.mount.nodes);
    for (const cell of sockets.cells) {
      cell.generation = 0;
      cell.index = cell.bone === MAG ? A.parts.magIdx : A.parts.names?.indexOf(cell.bone);
    }
    A.roundState = {skin,mag:{position:sockets.mag,role:'mag',generation:0},
      chamber:{position:sockets.chamber,role:'chamber',generation:0},cells:sockets.cells};
  }
  const {mag,chamber,cells} = A.roundState, i = A.parts.magIdx, stacks = feed(item)?.rounds;
  updateSlot(models,mag,skin,idOf(stacks?.at(-1)),transforms[i],A.parts.hidMag);
  updateSlot(models,chamber,skin,idOf(chamberRound(item)),null,false);
  for (let j=0; j<cells.length; ++j) {
    const c = cells[j];
    updateSlot(models,c,skin,cellAmmo(stacks,j),transforms[c.index],c.bone === MAG && A.parts.hidMag);
  }
}
