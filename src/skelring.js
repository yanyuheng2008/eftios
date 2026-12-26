// skelring.js - 骨骼贴图轮换着写 (给 THREE.Skeleton 打补丁, main.js 引入一次)
//   Three 每帧往同一张骨骼小贴图里写。Safari 26 的显卡进程往「显卡正在用的贴图」写数据时, 会先等它之前的活全部干完 (苹果 2026-11 才修, 正式版还没有),
//   处理器和显卡就变成一前一后地跑, 画面里每多一个人多等一次。这里每副骨架用 4 张贴图轮流写, 共用同一份矩阵数组; 姿势没变 (躺平的尸体、开镜时的第二遍) 就不写。
//   localStorage.sdc_skelring = '0' 关掉对照
import * as THREE from '../lib/three.module.js';
const N = 4, S = THREE.Skeleton.prototype, update = S.update, dispose = S.dispose, compute = S.computeBoneTexture;
if (!S.sdcRing && globalThis.localStorage?.getItem('sdc_skelring') !== '0') {
  S.sdcRing = true;
  S.computeBoneTexture = function () { compute.call(this); const t = this.boneTexture, { width, height } = t.image; this.sdcR = [t]; for (let i = 1; i < N; i++) this.sdcR.push(new THREE.DataTexture(this.boneMatrices, width, height, t.format, t.type)); this.sdcI = 0; this.sdcWas = null; return this; };
  S.update = function () {
    const R = this.sdcR; if (!R || this.boneTexture !== R[this.sdcI]) return update.call(this); const cur = this.boneTexture, v = cur.version; update.call(this);
    // 自己改过 update 的骨架 (characters.js 收起一段身体) 算完还会动矩阵, 不比对, 照写
    if (!Object.hasOwn(this, 'update')) { const m = this.boneMatrices, w = this.sdcWas, n = this.bones.length * 16; if (w) { let i = 0; while (i < n && w[i] === m[i]) i++; if (i === n) { if (v) cur.source.version--, cur.version = v; return; } w.set(m); } else this.sdcWas = Float32Array.from(m); }
    cur.source.version--; cur.version = v;   // 刚才那次「要重传」是冲着旧的那张去的, 撤掉
    const t = this.boneTexture = R[this.sdcI = (this.sdcI + 1) % N]; t.needsUpdate = true;
  };
  S.dispose = function () { for (const t of this.sdcR || []) if (t !== this.boneTexture) t.dispose(); this.sdcR = null; return dispose.call(this); };
}
