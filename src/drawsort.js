// drawsort.js - 不透明件的绘制顺序: 先不镂空再镂空, 同一个着色器程序的排一起, 再按材质
//   Three 默认按材质编号排, 编号 = 下载先后, 几乎每换一个材质就换一次程序, 灯光参数和共用贴图 (阴影图、室内灯光 3D 图) 跟着重绑 (工厂室内一帧 575 次换程序)。
//   镂空 (discard) 放最后: 苹果显卡碰到 discard 就得先把压着的像素画完, 夹在墙和地中间会白画一层。深度测试决定谁在前, 顺序不影响画面
const kind = (m) => m.polygonOffset ? 2 : m.alphaTest > 0 || m.userData.sdcCut ? 1 : 0;
const cut = (m) => m.sdcC ?? kind(m);   // sdcC: tagPrograms 顺手记下的 (排序一帧要比上万次)
// 贴着面的 (polygonOffset) 照旧按材质编号排在最后: 共面时谁后画谁在上
export function opaqueOrder(a, b) {
  const p = a.material, q = b.material;
  return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || (p === q ? 0 : cut(p) - cut(q) || (p.polygonOffset ? 0 : (p.sdcP | 0) - (q.sdcP | 0)) || p.id - q.id) || a.z - b.z || a.id - b.id;
}
// 半透明的: 地图的贴花 (标线 / 污渍) 排在一起, 同一个着色器程序的连着画。贴花都贴在写了深度的面上, 谁先画不看远近; 原来按对象编号 (= 载入先后) 排, 一百来个贴花要换五六十次程序。
//   玻璃、烟、水照旧从远到近。先分组再比, 组和组之间不混着比 (不然排序不满足传递性)。
//   只认地图的受光材质: 倍镜的分划 / 黑边、激光点也带 polygonOffset, 它们要按原来的先后叠
const decal = (m) => m.polygonOffset && m.isMeshLambertMaterial === true;
export function transparentOrder(a, b) {
  const g = a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder; if (g) return g;
  const p = a.material, q = b.material, d = decal(p); if (d !== decal(q)) return d ? -1 : 1;
  return d ? (p === q ? 0 : (p.sdcP | 0) - (q.sdcP | 0) || p.id - q.id) || a.id - b.id : b.z - a.z || a.id - b.id;
}
// 画完一遍之后记下每个材质用的是哪个程序 (下一帧排序用; 材质第一次出现时是 0, 只影响那一帧的先后)
export function tagPrograms(renderer, scene) {
  const P = renderer.properties, L = renderer.renderLists.get(scene, 0); let last = null;
  for (const list of [L.opaque, L.transparent]) for (const it of list) { const m = it.material; if (m === last) continue; last = m; const id = P.get(m).currentProgram?.id ?? 0; if (m.sdcP !== id) m.sdcP = id; const c = kind(m); if (m.sdcC !== c) m.sdcC = c; }
}

// 只接管本游戏的不透明队列。小段插排，逐层归并；相等保留原次序。
// work 中的引用都是同一层 renderItems 池的成员，池本身每帧 finish 清理多余字段。
// 材质键: 标志 2 位、程序编号 19 位、材质编号 31 位，合计 52 位；不合范围时回退原比较。
// z 仍然保留完整双精度，不能压进键里。
function orderKeys(a, b) {
  return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || a.sdcKey - b.sdcKey || a.z - b.z || a.id - b.id;
}
opaqueOrder.sdcSort = function sortOpaque(list, work) {
  const n = list.length, step = 12;
  for (let i = 0; i < n; i++) {
    const item = list[i], mat = item.material, k = cut(mat), p = mat.polygonOffset ? 0 : mat.sdcP | 0;
    if (k < 0 || k > 2 || k !== (k|0) || !!mat.polygonOffset !== (k === 2) || p < 0 || p >= 524288 || mat.id < 0 || mat.id !== (mat.id|0) || !Number.isFinite(item.z)) return list.sort(opaqueOrder);
    item.sdcKey = (k * 524288 + p) * 2147483648 + mat.id;
  }
  for (let a = 0; a < n; a += step) {
    const end = Math.min(a + step, n);
    for (let i = a + 1; i < end; i++) {
      const p = list[i]; let j = i;
      while (j > a && orderKeys(list[j - 1], p) > 0) { list[j] = list[j - 1]; j--; }
      list[j] = p;
    }
  }
  let A = list, B = work;
  for (let w = step; w < n; w *= 2) {
    for (let a = 0; a < n; a += 2 * w) {
      const m = Math.min(a + w, n), e = Math.min(a + 2 * w, n);
      let i = a, j = m, dest = a;
      if (m < e && orderKeys(A[m - 1], A[m]) > 0) {
        while (i < m && j < e) B[dest++] = orderKeys(A[i], A[j]) > 0 ? A[j++] : A[i++];
      }
      while (i < m) B[dest++] = A[i++];
      while (j < e) B[dest++] = A[j++];
    }
    const t = A; A = B; B = t;
  }
  if (A !== list) for (let i = 0; i < n; i++) list[i] = A[i];
};
