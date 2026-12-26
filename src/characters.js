// characters.js - 原版 SKB1 人物 + FAKP/ACL 移动动作；武器适配用手臂 IK，死亡保留倒地控制
// 坐标: 模型空间 = 导出网格空间 (Three, 米): 前 +X, 上 +Y, 右 +Z; Character.inner 绕 Y 转 +90° 让角色面朝 -Z (与 Bot.yaw 约定一致)
import { woundLayer } from './wounds.js';
import * as THREE from '../lib/three.module.js';
import { BodyMotion, BodyAnimator } from './bodymotion.js';
import { samplePcLeanPose } from './pcLeanRuntime.js';
import { BotMotionLayers } from './botmotion.js';   // PC 原版 Bot 叠加层 / 原地转身 / GUI 待机 (botmotion.bin)
import { Ragdoll } from './ragdoll.js';             // 原版布娃娃倒地 (ragdoll.json)
import { TPWeapon } from './tpweapon.js';           // 第三人称换弹 / 开火 (这把枪的 Lite 第一人称原版动作)
import { loadPCMotion, PCBodyAnimator, PC_CFG } from './pcmotion.js';   // 基础移动: 离线端原版 Bot 控制器 Base Layer (pcmotion.bin); 缺文件时回到 Lite 移动

// 低头看到的玩家双腿：站姿 MOVE 与玩家控制器共用 24 个片段，时长倍率在混合树节点上。
// 仅为玩家调整时长和对应的根速度，帧数据不复制，Bot 继续用原始参数。
function playerWalkBank(bank) {
  const clips = { ...bank.meta.clips };
  for (const {clip, duration} of bank.meta.states.MOVE.tree) {
    if (!clip || !/^(walk|run)_aim_/.test(clip) || !(duration > 0) || duration === 1) continue;
    const c = bank.meta.clips[clip];
    clips[clip] = { ...c, duration:c.duration * duration, velocity:c.velocity.map(v => v / duration) };
  }
  return new BodyMotion({ ...bank.meta, clips }, bank.data.buffer);
}

// 有玩家步态时，站姿走路只推进这一帧实际走出的相位。
// 保留状态机的入场偏移，不硬切到绝对相位；蹲、冲刺、淡出仍走原来的过渡。
class WalkingBody extends PCBodyAnimator {
  enter(name, dur, offset) {
    // 仅本人的身体显示：过短的起落过渡在低帧率下一帧就能走完。
    // 不足两个采样才补到约三帧，补偿上限取已有站走过渡；不改物理与操作时机。
    const frame = Math.max(this.frameTime, this.previousFrame || 0);
    if (/^(Jump_|Land_)/.test(name) && dur < 2 * frame)
      dur = Math.max(dur, Math.min(3 * frame, .15));
    super.enter(name, dur, offset);
    if (name === 'MOVE') this.walkStart = this.nt;
    // 本帧只剩过零后的部分用于淡出；公共播放器随后会加上整个 dt。
    if (this.zeroOffset && name === 'Idle_Aim' && this.fade) this.fade.t = -this.zeroOffset;
  }
  update(ch, dt, s) {
    this.previousFrame = this.frameTime;
    this.frameTime = dt;
    const d = s.phase - this.phase;
    this.phase = s.phase;
    if (s.poseTransition && !this.fresh && this.state !== 'prone' && !this.fade?.snap &&
        (this.state === 'MOVE' || this.state === 'Sprint' || this.fade?.from)) {
      // 普通走路按素材一帧收脚。刚从走切到冲时，冲刺层单独用已有的冲刺刹停时长。
      const walkT = 1 / this.meta.clips.walk_aim_0.rate;
      this.exitWalk = { state:this.state, phase:this.nt, rate:this.moveRate, mix:this.fade,
        duration:walkT, walkT };
      if (this.state === 'Sprint' && this.fade?.from === 'MOVE') {
        this.exitWalk.over = s.poseTransition.sprintOver || 0;
        const stop = this.meta.transitions.Sprint.find(t => t.dst === 'Transition_Sprint_to_Stand');
        if (stop?.duration > 0) this.exitWalk.duration = stop.duration * (stop.fixed ? 1 : this.stateDuration(this.W));
      }
    }
    this.moveRate = 0;
    this.walkDelta = d > 0 && d < .25 && !s.crouch && !s.sprint && s.grounded ? d : 0;
    // 显示帧可能跨过急反向的零速样本。仅给腿部补一次停步条件，沿用原走→停→走。
    // 正常采到停步、正在混合、空中、转镜头和全速变向不补。
    const walking = s.grounded && !s.sprint && !s.poseTransition && !s.prone && !s.action;
    const dot = (this.lastVX || 0) * s.vx + (this.lastVZ || 0) * s.vz;
    if (walking && this.state === 'MOVE' && !this.fade && dot < 0 &&
        this.nt - this.walkStart >= .5) {
      const before = Math.hypot(this.lastVX, this.lastVZ), after = Math.hypot(s.vx, s.vz);
      const slow = Math.min(before, after), sy = Math.sin(s.yaw || 0), cy = Math.cos(s.yaw || 0);
      const localDot = this.P.Direct_X * (s.vx*cy - s.vz*sy) - this.P.Direct_Y * (s.vx*sy + s.vz*cy);
      // 只处理对向（含相邻斜向），落地或点按还没走满半个动作循环时不插入第二次起停。
      if (dot <= -Math.SQRT1_2 * before * after && localDot < 0 &&
          slow > PC_CFG.inertSpeed && slow < this.speedAt(0, this.P.Level))
        this.zeroOffset = dt * before / (before + after);
    }
    this.lastVX = walking ? s.vx : 0;
    this.lastVZ = walking ? s.vz : 0;
    super.update(ch, dt, this.zeroOffset ? {...s, vx:0, vz:0} : s);
    this.zeroOffset = 0;
    if (this.state !== 'prone' && this.fade?.snap) this.keep(ch);
    if (this.state !== 'prone' || !this.fade?.snap) this.exitWalk = null;
    if (this.state !== 'Land_Move' && this.fade?.from !== 'Land_Move') this.landMix = null;
  }
  play(ch, name, nt, dt, k, W, total) {
    // 起身的过渡还没结束就再次趴下，沿用上一帧实际混合出来的姿势。
    if (dt === 0 && this.fade?.snap && this.snap.P.length) {
      for (let i = 0; i < ch.L.length; i++) {
        ch.L[i].copy(this.snap.Q[i]);
        ch.bones[i].position.copy(this.snap.P[i]);
      }
      return nt;
    }
    const moving = dt > 0 && name === 'MOVE' && name === this.state;
    const d = moving && this.walkDelta;
    // 落地期间重新迈步或停住：只平滑混合树权重，不改起落判定和过渡时间。
    const target = this.P.InertFloat;
    if (name === 'Land_Move') {
      this.landMix ??= target;
      this.landMix += (target - this.landMix) * -Math.expm1(-PC_CFG.paramRate * dt);
      this.P.InertFloat = this.landMix;
    }
    const next = super.play(ch, name, d ? nt + d : nt, d ? 0 : dt, k, W, total);
    this.P.InertFloat = target;
    if (moving) this.moveRate = (next - nt) / dt;
    return next;
  }
  blendFade(ch, dt) {
    const step = this.exitWalk, fade = this.fade;
    if (step && fade?.snap && fade.t < step.duration && fade.t + dt < fade.d) {
      // 走转趴：沿原步态减速到零，不在抬脚途中定格。只更新淡出的基础姿势，
      // 不挪动玩家，不额外触发脚步，也不改变趴下片段和淡入时长。
      const t = Math.min(fade.t + dt, step.duration);
      const elapsed = t * (1 - .5 * t / step.duration);
      const pose = this.stepPose ||= {L:this.snap.Q, bones:this.snap.P.map(position=>({position}))};
      // 入场尚未结束时两段都要取样，不能直接把目标姿势当作上一帧。
      const f = step.mix;
      // 冲刺刚起步时还有一层走路动作，走路仍按自己的步幅收尾。
      const tw = Math.min(t, step.walkT);
      const tail = f?.from === 'MOVE' ? tw * (1 - .5 * tw / step.walkT) : elapsed;
      const w = f ? Math.min(1, (f.t + elapsed) / f.d) : 1;
      this.used.length = 0;
      if (w < 1) super.play(pose, f.from, f.nt, tail, 1 - w, this.W0, 0);
      const phase = step.phase + step.rate * elapsed;
      super.play(pose, step.state, phase, step.rate ? 0 : elapsed, w, this.W, w < 1 ? this.total : 0);
      fade.held = false;
    }
    super.blendFade(ch, dt);
    if (step?.over && fade?.snap && fade.t > 0 && fade.t < fade.d) {
      // 只削平重装走冲重叠时的收腿速度峰，不拖慢躯干或眼位。任一层退出时自然归零。
      // 原权重 w=u²(3-2u)，向匀速靠拢 4u(1-u)×负重×重叠量，从已混合姿势回算。
      const u = fade.t / fade.d, sprint = step.mix.t / step.mix.d;
      const overlap = Math.min(sprint, 1 - sprint);
      const k = step.over * overlap * 4 * (1-u) * (u - 1/(3-2*u));
      this.legBones ??= [ch.lib.legL,ch.lib.legR].flatMap(l=>[l.a,...l.mids,l.b,l.c]);
      for (const i of this.legBones) {
        ch.L[i].slerp(this.from.Q[i], k);
        ch.bones[i].position.lerp(this.from.P[i], k);
      }
    }
  }
}
import { touch, lastUse, texUnits, geoBytes, freeGeos } from './assetKeep.js';   // 跨局留着的按字节设上限
import { loadPC, pcLook, pcPlayerParts, resolveVariants } from './pcchars.js';   // 离线端人物外观 (pc.json); 缺文件时回到 Lite 网格
const ASTC_FMT = { '4x4': THREE.RGBA_ASTC_4x4_Format, '6x6': THREE.RGBA_ASTC_6x6_Format, '8x8': THREE.RGBA_ASTC_8x8_Format };
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const FWD = V(1, 0, 0), UP = V(0, 1, 0), RIGHT = V(0, 0, 1);
const LOD_DIST = [14, 38];   // 米: <14 LOD0, <38 LOD1, 其余 LOD2

// ---------- SKB1 解析 ----------
export function parseSKB(buf) {
  const dv = new DataView(buf); if (dv.getUint32(0, true) !== 0x31424b53) throw new Error('not SKB1');
  const nlod = dv.getUint32(8, true); let o = 16; const bbox = Array.from(new Float32Array(buf, o, 6)); o += 24; const lods = [];
  for (let l = 0; l < nlod; l++) {
    const nv = dv.getUint32(o, true), ntri = dv.getUint32(o + 4, true), nsec = dv.getUint32(o + 8, true), use32 = dv.getUint32(o + 12, true) & 1; o += 16; const secs = [];
    for (let s = 0; s < nsec; s++) { secs.push([dv.getUint32(o, true), dv.getUint32(o + 4, true), dv.getUint32(o + 8, true)]); o += 12; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, o, nv * 3), 3)); o += nv * 12;
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(buf, o, nv * 4), 4, true)); o += nv * 4;
    g.setAttribute('uv', new THREE.Float16BufferAttribute(new Uint16Array(buf, o, nv * 2), 2)); o += nv * 4;
    g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint8Array(buf, o, nv * 4), 4)); o += nv * 4;
    g.setAttribute('skinWeight', new THREE.BufferAttribute(new Uint8Array(buf, o, nv * 4), 4, true)); o += nv * 4;
    const cnt = ntri * 3; g.setIndex(new THREE.BufferAttribute(use32 ? new Uint32Array(buf, o, cnt) : new Uint16Array(buf, o, cnt), 1)); o += cnt * (use32 ? 4 : 2); if (!use32 && cnt % 2) o += 2;
    for (const [m, f, c] of secs) g.addGroup(f, c, m);
    g.boundingSphere = new THREE.Sphere(V(0, 0.9, 0), 1.3); g.boundingBox = new THREE.Box3(V(bbox[0], bbox[1], bbox[2]), V(bbox[3], bbox[4], bbox[5]));
    lods.push(g);
  }
  return { lods, bbox };
}

// Keep only triangles attached to the two arm chains. Reuse the attributes
// but not the body index buffer, so this never edits the world character.
export function armGeometry(source, armBones) {
  const attr=source.attributes, n=attr.skinIndex.count;
  const keep=new Uint8Array(256), weights=new Uint8Array(n), index=[];
  for(const i of armBones)keep[i]=1;
  const sk=attr.skinIndex.array, sw=attr.skinWeight.array;
  for(let i=0;i<n;i++) {
    let w=0;
    for(let j=i*4;j<i*4+4;j++)if(keep[sk[j]])w+=sw[j];
    weights[i]=w;
  }
  const g=new THREE.BufferGeometry(), base=source.index.array;
  // Compact the arm-only material slots; preload and draw see no null entries.
  const slots=g.userData.materialSlots=[];
  for(const [name,a] of Object.entries(attr))g.setAttribute(name,a);
  for(const group of source.groups){
    const start=index.length;
    for(let j=group.start;j<group.start+group.count;j+=3) {
      const a=base[j], b=base[j+1], c=base[j+2];
      if(Math.min(weights[a],weights[b],weights[c])>=128)index.push(a,b,c);
    }
    if(index.length>start) {
      let slot=slots.indexOf(group.materialIndex);
      if(slot<0)slot=slots.push(group.materialIndex)-1;
      g.addGroup(start,index.length-start,slot);
    }
  }
  g.setIndex(index);
  return g;
}

// ---------- 资源库 (几何/材质/贴图 在所有角色间共享) ----------
export class Characters {
  constructor(base, renderer) { this.base = base; this.astc = !!renderer.extensions.get('WEBGL_compressed_texture_astc'); this.geo = new Map(); this.mats = new Map(); this.tex = new Map(); this.loader = new THREE.TextureLoader(); }
  async load() {
    this.meta = await (await fetch(`${this.base}/characters.json`)).json(); const S = this.meta.skeleton; const n = S.length;
    this.pc = await loadPC(this).catch(e => { console.warn('pc characters', e); return null; });   // 离线端网格并进 meta.meshes / materials / textures
    this.actions = await loadPCMotion(this.base,'actions').catch(e=>{console.warn('actions',e);return null;});   // 踹门 / 翻越的全身动作 (tools/export_actions.py)
    this.melee = await loadPCMotion(this.base,'melee').catch(e=>{console.warn('melee',e);return null;});   // 刀 / 大锤的全身动作 (tools/export_melee.py body)
    this.nade = await loadPCMotion(this.base,'nade').catch(e=>{console.warn('nade',e);return null;});   // Bot 掏雷 / 投掷 (tools/export_bot_nade_anims.py)
    [this.motion,this.proneMotion] = await Promise.all([BodyMotion.load(this.base),BodyMotion.load(this.base,'pronemotion')]);
    for(const bank of [this.motion,this.proneMotion])if(bank.meta.bones.length!==S.length||bank.meta.bones.some((name,i)=>name!==S[i]?.name))throw Error('Body motion skeleton mismatch');
    // 可选: 缺文件时 Bot 回到旧的程序化俯仰 / 倒地
    [this.botMotion,this.ragdoll,this.pcMotion]=await Promise.all([BodyMotion.load(this.base,'botmotion').catch(e=>{console.warn('botmotion',e);return null;}),
      fetch(`${this.base}/ragdoll.json`).then(r=>r.ok?r.json():null).catch(()=>null),
      loadPCMotion(this.base).catch(e=>{console.warn('pcmotion',e);return null;})]);
    for(const bank of [this.botMotion,this.pcMotion])if(bank&&bank.meta.bones.some((name,i)=>name!==S[i]?.name))throw Error('PC motion skeleton mismatch');
    this.names = S.map(b => b.name); this.parent = S.map(b => b.parent); this.index = Object.fromEntries(this.names.map((nm, i) => [nm, i]));
    this.bindT = S.map(b => V(...b.t)); this.bindQ = S.map(b => new THREE.Quaternion(...b.q)); this.bindS = S.map(b => V(...b.s));
    this.Wb = []; this.Pb = []; this.inverses = []; const M = []; const tmp = new THREE.Matrix4();
    for (let i = 0; i < n; i++) {
      const p = this.parent[i]; tmp.compose(this.bindT[i], this.bindQ[i], this.bindS[i]);
      M[i] = p < 0 ? tmp.clone() : M[p].clone().multiply(tmp); this.inverses[i] = M[i].clone().invert();
      this.Wb[i] = p < 0 ? this.bindQ[i].clone() : this.Wb[p].clone().multiply(this.bindQ[i]); this.Pb[i] = V().setFromMatrixPosition(M[i]);
    }
    this.WbInv = this.Wb.map(q => q.clone().invert());
    const I = this.index, B = (s) => I['Base_Human' + s];
    this.bone = { pelvis: B('Pelvis'), spine1: B('Spine1'), spine2: B('Spine2'), spine3: B('Spine3'), ribcage: B('Ribcage'), neck: B('Neck'), head: B('Head') };
    // IK 链: a=上段根, mid=中间保持绑定的骨 (大腿扭转/前臂扭转), b=中关节, c=末端
    const chain = (a, mids, b, twist, c, d1, d2) => { const C = { a, mids, b, twist, c }; C.La = this.Pb[b].distanceTo(this.Pb[a]); C.Lb = this.Pb[c].distanceTo(this.Pb[b]);
      C.ub = this.Pb[b].clone().sub(this.Pb[a]).normalize(); C.lb = this.Pb[c].clone().sub(this.Pb[b]).normalize(); C.hb = C.ub.clone().cross(C.lb).normalize();
      if (d1 !== undefined) this.handData(C, c, d1);
      return C; };
    this.legL = chain(B('LThigh1'), [B('LThigh2')], B('LCalf'), [], B('LFoot'));
    this.legR = chain(B('RThigh1'), [B('RThigh2')], B('RCalf'), [], B('RFoot'));
    this.armL = chain(B('LUpperarm'), [], B('LForearm1'), [B('LForearm2'), B('LForearm3')], B('LPalm'), B('LDigit31'), B('LDigit11'));
    this.armR = chain(B('RUpperarm'), [], B('RForearm1'), [B('RForearm2'), B('RForearm3')], B('RPalm'), B('RDigit31'), B('RDigit11'));
    // 预解只需要两手上游的骨骼；维持与最终 FK 一样的父→子次序，包含扭转骨。
    const paths = (...tips) => {
      const ids = new Set();
      for(let i of tips)for(;i>=0&&!ids.has(i);i=this.parent[i])ids.add(i);
      return [...ids].sort((a,b)=>a-b);
    };
    this.gripFK = paths(this.armR.c,this.armL.c,this.bone.spine3,this.bone.ribcage);
    // Original socket convention: +X up, -Y muzzle, +Z right.
    // Calibrate against the source standing hand, never against procedural IK in a prone pose.
    // 离线端 idle_aim 为准 (与 Lite stance_stand_center 的手→Weapon_root_3rd_anim 关系逐位相同, 0.00°)
    const gripBank=this.pcMotion?.meta.clips.idle_aim?this.pcMotion:this.motion,gripClip=gripBank.meta.clips[gripBank===this.pcMotion?'idle_aim':'stance_stand_center'],world=[];
    for(let i=0;i<n;i++){const q=new THREE.Quaternion().fromArray(gripBank.data,gripClip.offset+i*7+3);world[i]=this.parent[i]<0?q:world[this.parent[i]].clone().multiply(q);}
    const socketBasis=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(0,0,1),V(1,0,0),V(0,1,0)));
    this.sourceGripQ=world[this.armR.c].clone().invert().multiply(world[I.Weapon_root_3rd_anim]).multiply(socketBasis);
    this.scavs = this.meta.roster.filter(r => r.side === 'Scav' && this.meta.meshes[r.body]);
    return this;
  }
  // 手: hd = 手腕→中指根, np = 掌心法线 (由绑定姿态手指的弯曲方向求出, 与 hd 正交); 每根手指 3 节的弯曲轴 (模型空间)
  handData(C, palm, mid) {
    const P = this.Pb, side = this.names[palm].includes('LPalm') ? 'L' : 'R'; const dg = (f, j) => this.index[`Base_Human${side}Digit${f}${j}`];
    C.hd = P[mid].clone().sub(P[palm]).normalize(); const np = V();
    for (const f of [2, 3, 4, 5]) { const a = P[dg(f, 1)], b = P[dg(f, 2)], c = P[dg(f, 3)]; const d1 = b.clone().sub(a).normalize(), d2 = c.clone().sub(b).normalize(); np.add(d2.sub(d1)); }
    C.np = orth(np, C.hd); C.fingers = [];
    for (const f of [1, 2, 3, 4, 5]) { const ids = [1, 2, 3].map(j => dg(f, j)); const dir = P[ids[1]].clone().sub(P[ids[0]]).normalize(); C.fingers.push({ f, ids, axis: dir.cross(C.np).normalize() }); }
  }
  texture(name) {
    if (this.tex.has(name)) return touch(this.tex.get(name)); const tm = this.meta.textures[name]; if (!tm) return null; let t;
    if (this.astc && tm.block) { t = new THREE.CompressedTexture([], tm.w, tm.h, ASTC_FMT[`${tm.block[0]}x${tm.block[1]}`] || THREE.RGBA_ASTC_8x8_Format, THREE.UnsignedByteType); t.minFilter = THREE.LinearMipmapLinearFilter;
      t.userData.ready = fetch(`${this.base}/${tm.astc || `tex/${name}.astc`}`).then(r => {
        if (!r.ok) throw Error('HTTP ' + r.status);
        return r.arrayBuffer();
      }).then(buf => {
        const dv = new DataView(buf), nm = dv.getUint16(6, true), mips = [];
        let o = 16;
        for (let i = 0; i < nm; i++) {
          const w = dv.getUint32(o, true), h = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12;
          mips.push({ data: new Uint8Array(buf, o, sz), width: w, height: h }); o += sz;
        }
        t.mipmaps = mips; t.image = { width: mips[0].width, height: mips[0].height };
        if (nm === 1) t.minFilter = THREE.LinearFilter;
        t.needsUpdate = true;
      }).catch(e => console.warn('character texture', name, e));
    } else {
      // 与物品贴图共用完成通知：装备架静止时不逐帧绘制，最后一张贴图到齐要补一帧。
      let done;
      const ready = new Promise(resolve => { done = () => resolve(); });
      t = this.loader.load(`${this.base}/${tm.file || `tex/${name}.${tm.fallback}`}`, done, undefined, done);
      t.userData.ready = ready;
    }
    t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; this.tex.set(name, t); return touch(t);
  }
  material(name) {
    if (this.mats.has(name)) { const o = this.mats.get(name); touch(o.map); return o; } const m = this.meta.materials[name] || {}; const tex = m.base ? this.texture(m.base) : null;
    const mat = new THREE.MeshLambertMaterial({ map: tex, color: tex ? 0xffffff : 0x6b6b60 }); mat.name = name; woundLayer(mat);   // 弹孔层 (wounds.js)
    if (m.color) mat.color.setRGB(m.color[0], m.color[1], m.color[2], THREE.SRGBColorSpace);   // 离线端材质 _Color
    if (m.alphaTest) { mat.alphaTest = m.alphaTest; mat.side = THREE.DoubleSide; }                // 离线端镂空材质 (发丝 / 网眼)
    this.mats.set(name, mat); return mat;
  }
  geometry(name) {
    if (this.geo.has(name)) return touch(this.geo.get(name));
    const file = this.meta.meshes[name]?.file;   // 离线端网格在 pc/ 下
    const p = fetch(file ? `${this.base}/${file}` : `${this.base}/meshes/${name}.skb`).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(parseSKB).catch(e => { console.warn('character mesh', name, e); return null; });
    p.then(g => { p.got = g; }); this.geo.set(name, p); return touch(p);
  }
  // 放得掉的 (assetKeep.js sweep)。网格库里存的是 Promise, 结果到了记在 got 上; 头盔附件那几份 (gearModel.js 直接放进来的) 第一次看到时才记, 下次再算
  kept() {
    const out = texUnits(this.tex, this.mats); for (const [name, p] of this.geo) { if (p.got === undefined) { p.got = null; p.then(g => { p.got = g; }); } const g = p.got, l = g && [...g.lods, g.arms, ...(g.legs || [])]; if (l) out.push({ at: lastUse(p), bytes: geoBytes(l), drop: () => { this.geo.delete(name); freeGeos(l); } }); } return out;
  }
  // 这几件标成刚用过 (玩家自己穿的)
  pin(parts) { for (const n of resolveVariants(this, parts || [])) { touch(this.geo.get(n)); for (const m of this.meta.meshes[n]?.mats || []) touch(this.mats.get(m)?.map); } }
  // 随机 Scav 外观: 离线端 SPT assault 预设 (pcchars.js); 没有 pc.json 时用 Lite
  randomScav(rng) { return this.look('scav', rng)?.parts || this.randomScavLite(); }
  // 离线端外观 + 身上装备物品 (kind: scav / usec / bear / killa)
  //   stock (botstock.js): 局里将要刷的人提前抽好、载好的外观, 先用它; 指定了随机数或选项的照旧现抽
  look(kind, rng, opts) { return !opts && (!rng || rng === Math.random) && this.stock?.get(kind)?.shift() || this.roll(kind, rng, opts); }
  roll(kind, rng, opts) { return pcLook(this, kind, rng, opts); }
  // 玩家 (部署界面 / 菜单 / 低头下半身): scavLook = 本局 Scav 外观的网格名
  playerParts(loadout, side, scavLook) { return pcPlayerParts(this, loadout, side, scavLook); }
  // Lite 原版 MobileAiRoster 的 Scav 组合 + 少量随机头部装备 (第一人称手臂仍用 Lite 身体, 归开火会话)
  randomScavLite() {
    const r = this.scavs[(Math.random() * this.scavs.length) | 0]; const parts = [r.body, ...r.equip.filter(e => this.meta.meshes[e])]; const M = this.meta.meshes;
    const has = (slot) => parts.some(p => M[p]?.slot === slot);
    const pick = (slot) => { const c = Object.keys(M).filter(k => M[k].slot === slot && !M[k].pc); return c[(Math.random() * c.length) | 0]; };
    if (!has('face') && Math.random() < 0.3) parts.push(pick('face'));
    if (!has('helmet') && Math.random() < 0.25) { const h = pick('helmet'); if (!(M[h].blocks_headset && has('headset'))) parts.push(h); }
    else if (!has('headset') && Math.random() < 0.15) parts.push(pick('headset'));
    return parts;
  }
  boss() { return pcLook(this, 'killa')?.parts || ['Killa', 'Equip_armor_00', 'Equip_helmet_02'].filter(p => this.meta.meshes[p]); }
  create(parts, opts) { return new Character(this, resolveVariants(this, parts), opts); }   // 离线端件按穿戴组合换防穿模变体
}

// ---------- 数学工具 ----------
const _m = new THREE.Matrix4(), _mt = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _a = V(), _b = V(), _c = V(), _d = V(), _e = V(), _f = V();
// 旋转 R 使 (d1,h1) -> (d2,h2) (h 已与 d 正交), 结果写入 out
function alignFrames(d1, h1, d2, h2, out) {
  _a.copy(d1).cross(h1); _m.makeBasis(d1, h1, _a); const m1t = _mt.copy(_m).transpose();
  _b.copy(d2).cross(h2); _m.makeBasis(d2, h2, _b); _m.multiply(m1t); return out.setFromRotationMatrix(_m);
}
const orth = (v, n) => v.sub(_f.copy(n).multiplyScalar(v.dot(n))).normalize();
const smooth = (cur, want, k, dt) => cur + (want - cur) * Math.min(1, dt * k);
// 握枪和 IK 每帧反复用的临时量: 跨步骤要留着的各占一个, 不和上面的 _a.._f / _q / _q2 / _m 混用 (orth / alignFrames 会改那几个)
const Q = () => new THREE.Quaternion(), ik = { t: V(), p: V(), u: V(), B: V(), T: V(), l: V(), h: V(), n: V(), Wa: Q(), Wb: Q(), Wc: Q(), Wm: Q() };
const SIDES = ['R', 'L'], gp = { d: V(), free: V(), pole: V(), q: Q(), dq: Q(), frame: [V(), V()], offset: [V(), V()], prior: [] };
// 骨骼和枪的四元数每帧整批改写。Three 默认每次都顺手反算一遍欧拉角 (rotation), 这里没人读, 去掉。
// 反过来写 rotation 仍然会改到四元数; 只是改了四元数以后 rotation 不再跟着变
const noEuler = () => {}, worldMatrices = THREE.Object3D.prototype.updateMatrixWorld;

// ---------- 单个角色 ----------
export class Character {
  constructor(lib, parts, opts = {}) {
    this.lib = lib; this.parts = parts; const n = lib.names.length; this.fp = !!opts.fp; this.lowerBody = !!opts.lowerBody;
    this.root = new THREE.Group(); this.tilt = new THREE.Group(); this.inner = new THREE.Group(); this.inner.rotation.y = Math.PI / 2; this.root.add(this.tilt); this.tilt.add(this.inner);
    this.bones = lib.names.map((nm, i) => { const b = new THREE.Bone(); b.name = nm; b.position.copy(lib.bindT[i]); b.quaternion.copy(lib.bindQ[i]); b.scale.copy(lib.bindS[i]); b.quaternion._onChange(noEuler); return b; });
    this.bones.forEach((b, i) => { const p = lib.parent[i]; if (p >= 0) this.bones[p].add(b); else this.inner.add(b); });
    this.skeleton = new THREE.Skeleton(this.bones, lib.inverses.map(m => m.clone()));
    this.meshes = []; this.lod = 0; this.ready = Promise.all(parts.map(p => lib.geometry(p).then(g => { if (g) this.addPart(p, g); })));
    this.L = Array.from({ length: n }, (_, i) => lib.bindQ[i].clone()); this.W = Array.from({ length: n }, () => new THREE.Quaternion()); this.P = Array.from({ length: n }, () => V());
    this.gun = new THREE.Group(); this.gun.visible = false; this.gun.quaternion._onChange(noEuler); this.inner.add(this.gun); this.gunDim = { L: 0.8, h: 0.2 };
    this.phase = Math.random(); this.move = 0; this.crouchK = 0; this.pitch = 0; this.raise = 0; this.lean = 0; this.dead = false; this.deadT = 0; this.frame = 0;
    this.vel = V(); this.fallDir = 1; this.fallRoll = 0;
    // 场景每次画之前都会把整棵树的矩阵重算一遍 (79 根骨骼 + 部件)。不显示的人 (画面外的 Bot、没低头时自己的身体) 整个跳过, 显示出来的那一帧自然会算;
    // 躺平不动的尸体 (settled) 算完最后一次就定住。只要一处世界位置的 (枪口、死亡镜头) 用 updateWorldMatrix, 不走这里
    this.still = false; if (!this.fp) this.root.updateMatrixWorld = force => { if (!this.root.visible || this.still) return; worldMatrices.call(this.root, force); if (this.settled) this.still = true; };
    if (this.fp) this.hideAllButArms();
  }
  // 把蒙皮矩阵里的一组骨骼塌缩到一点 (隐藏对应顶点, 不改网格); hide: 骨骼索引列表, anchor: 塌缩到的骨骼
  collapse(hide, anchor) {
    const sk = this.skeleton; const base = sk.update.bind(sk); const a = this.bones[anchor];
    sk.update = () => { base(); const m = sk.boneMatrices, e = a.matrixWorld.elements; for (const i of hide) { const o = i * 16; m.fill(0, o, o + 12); m[o + 12] = e[12]; m[o + 13] = e[13]; m[o + 14] = e[14]; m[o + 15] = 1; } };
  }
  // 第一人称: 只保留两条手臂 (锁骨及其子骨骼), 其余骨骼在蒙皮矩阵里塌缩到胸口一点 (隐藏头/躯干/腿, 不改网格)
  hideAllButArms() {
    const lib = this.lib, keep = new Set(); const roots = [lib.index.Base_HumanLCollarbone, lib.index.Base_HumanRCollarbone];
    for (let i = 0; i < lib.names.length; i++) { let j = i; while (j >= 0 && !roots.includes(j)) j = lib.parent[j]; if (j >= 0) keep.add(i); }
    this.collapse(lib.names.map((_, i) => i).filter(i => !keep.has(i)), lib.bone.spine3);
    this.armBones = [...keep];
  }
  // 第一人称更新: frame = {center, d, up} 为模型空间的枪坐标系 (由视角枪模换算), reload 0..1 换弹进度
  updateFP(dt, frame, reload = 0) {
    const lib = this.lib; for (let i = 0; i < this.L.length; i++) { this.L[i].copy(lib.bindQ[i]); this.W[i].copy(lib.Wb[i]); this.P[i].copy(lib.Pb[i]); }
    this.gripGun(frame.center, frame.d, frame.up, reload);
    for (const i of this.armBones) this.bones[i].quaternion.copy(this.L[i]);
  }
  addPart(name, g) {
    if(this.fp){
      g.arms ||= armGeometry(g.lods[0],this.armBones);
      if(!g.arms.index.count)return;
      g={lods:[g.arms]};
    }
    // PlayerBodyView 的裤子和上衣是独立分段。只绘制延伸到脚面的分段，
    // 不改动骨骼或共用材质；把脊柱压到骨盆会让混合权重顶点拉成一个圆盘。
    if (this.lowerBody) {
      if (!g.legs) g.legs = g.lods.map(source => {
        const geo = new THREE.BufferGeometry();
        for (const [key, attr] of Object.entries(source.attributes)) geo.setAttribute(key, attr);
        geo.setIndex(source.index);
        for (const group of source.groups) {
          for (let j = group.start; j < group.start + group.count; j++) {
            if (source.attributes.position.getY(source.index.getX(j)) < 0.2) {
              geo.addGroup(group.start, group.count, group.materialIndex); break;
            }
          }
        }
        return geo;
      });
      if (!g.legs[0].groups.length) return;
      g = { lods: g.legs };
    }
    const geo = g.lods[Math.min(this.lod, g.lods.length - 1)];
    const names=this.lib.meta.meshes[name].mats || [];
    const mats=(this.fp ? geo.userData.materialSlots.map(i=>names[i]) : names)
      .map(m=>this.lib.material(m));
    // 离线端「精确」件 (pc.json binds: 绑定姿态与骨架差得多, 烘焙误差 >3 mm): 用自己的逆绑定矩阵, 每个 LOD 一个 Skeleton, 共用同一组 Bone
    const binds = !this.fp && this.lib.meta.meshes[name]?.binds, skels = binds ? g.lods.map((_, l) => this.partSkeleton(binds[Math.min(l, binds.length - 1)])) : null;
    const sm = new THREE.SkinnedMesh(geo, mats.length > 1 ? mats : mats[0]); sm.bind(skels ? skels[Math.min(this.lod, skels.length - 1)] : this.skeleton, new THREE.Matrix4()); sm.boundingSphere = new THREE.Sphere(V(0, 0.9, 0), 1.6); sm.name = name;
    sm.receiveShadow=!this.fp;
    this.inner.add(sm); this.still = false; this.meshes.push({ sm, lods: g.lods, skels });   // 尸体定住以后才载到的部件: 再算一次
  }
  partSkeleton(b) {
    const inv = this.lib.inverses.map(m => m.clone()); for (const [i, a] of Object.entries(b || {})) inv[+i].fromArray(a);
    return new THREE.Skeleton(this.bones, inv);
  }
  // 武器: obj 为已按 weaponPose 摆好 (枪口 -Z, 中心在原点) 的组; dims = {L 长度, h 高度}
  setWeapon(obj, dims) { for (const c of [...this.gun.children]) this.gun.remove(c); if (obj) this.gun.add(obj); if (dims) this.gunDim = dims; this.gun.visible = !!obj && !this.dead; }
  setLOD(dist) {
    // 迟滞: 超过阈值 1.1× 才换粗模, 回到 0.9× 以内才换细模 (原来 Bot 在 14 / 38 m 附近走动时每帧来回切)
    let l = this.lod ?? (dist < LOD_DIST[0] ? 0 : dist < LOD_DIST[1] ? 1 : 2);
    while (l < 2 && dist > LOD_DIST[l] * 1.1) l++;
    while (l > 0 && dist < LOD_DIST[l - 1] * 0.9) l--;
    if (l === this.lod) return; this.lod = l;
    for (const m of this.meshes) { const i = Math.min(l, m.lods.length - 1); m.sm.geometry = m.lods[i]; if (m.skels) m.sm.bind(m.skels[Math.min(i, m.skels.length - 1)], m.sm.bindMatrix); }
    const gu = this.gun.children[0]?.userData; if (gu?.mesh && gu.lods?.length > 1) gu.mesh.geometry = gu.lods[Math.min(gu.lods.length - 1, l === 0 ? 1 : 2)];   // 整枪 LOD0 太重, Bot 用 LOD1/2
  }
  // opts (ai.js): {map, y, velocity: Vector3 世界, impulse: {dir, bone}}; 有 ragdoll.json 时用原版布娃娃, 否则旧的整体倒下
  die(opts = {}) {
    if (this.dead) return; this.dead = true; this.deadT = 0; this.fallDir = Math.random() < 0.65 ? 1 : -1; this.fallRoll = (Math.random() - 0.5) * 0.5; this.gun.visible = false;
    this.tpw?.cancel(); const seen = this.root.visible; this.root.visible = true;   // 布娃娃的起始姿势要读世界矩阵, 在画面外被打死也得算
    if (this.lib.ragdoll && this.lib.motion && !this.fp && !this.lowerBody) { try { this.ragdoll = new Ragdoll(this, this.lib.ragdoll, opts); } catch (e) { console.warn('ragdoll', e); this.ragdoll = null; } }
    this.root.visible = seen;
  }
  // 第三人称武器动作 (Bot): kind 'prepare' (预载) / 'reload' {total, loaded, got} / 'fire'; weapon = itemdb 条目 (先找离线端第三人称片段, 没有再用 Lite .fpa)
  weaponAction(kind, o = {}) {
    const src = o.weapon || o.model;
    if (this.dead || !src && !this.tpw) return false;
    if (!this.tpw || (o.weapon && this.tpw.def !== o.weapon) || (!o.weapon && o.model && this.tpw.model !== o.model)) { this.tpw?.gunParts?.dispose(); this.tpw = new TPWeapon(src, o.items || this.tpw?.items || null); }
    if (kind === 'prepare') return true;
    if (kind === 'reload') return this.tpw.reload(o.total, o.loaded ?? 0, o.got ?? 30);
    if (kind === 'fire') this.tpw.fire();
    return true;
  }
  // s: {vx, vz (世界速度), yaw, crouch(bool), pitch(瞄准俯仰, 弧度), aiming(bool), dist(到相机)}
  update(dt, s) {
    this.setLOD(s.dist); this.frame++;
    if (this.dead && this.ragdoll) { this.deadT += dt; if (!this.ragdoll.done) this.ragdoll.step(dt); this.settled = this.ragdoll.done; return; }
    if (this.dead) { this.deadT += dt; if (this.deadT > 2.5 && this.settled) return; }
    else {
      this.pendingMotionDt=(this.pendingMotionDt||0)+dt;
      if(s.dist>90&&this.frame%4)return;
      dt=this.pendingMotionDt;this.pendingMotionDt=0;
      if(this.lib.motion){this.updateSource(dt,s);return;}
    }
    const lib = this.lib; const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
    // 世界速度 -> 模型空间 (前 = (-sin yaw, -cos yaw), 右 = (cos yaw, -sin yaw))
    const vF = -s.vx * sy - s.vz * cy, vR = s.vx * cy - s.vz * sy; const spd = Math.hypot(vF, vR);
    this.vel.set(smooth(this.vel.x, vF, 8, dt), 0, smooth(this.vel.z, vR, 8, dt));
    const sp = Math.hypot(this.vel.x, this.vel.z); this.move = smooth(this.move, Math.min(1, spd / 0.8), 6, dt);
    // 原地转身: 偏航角速度大且几乎没走时, 两脚交替抬起踏步 (不前后迈), 否则脚贴着地面跟着身体转、像在滑
    let dyaw = this.lastYaw === undefined ? 0 : s.yaw - this.lastYaw; this.lastYaw = s.yaw; dyaw -= Math.round(dyaw / (2 * Math.PI)) * 2 * Math.PI;
    this.turn = smooth(this.turn || 0, this.dead || sp > 0.6 ? 0 : Math.min(1, Math.abs(dyaw) / Math.max(dt, 1e-3) / 2), 8, dt);
    const stride = Math.min(1.0, 0.45 + 0.16 * sp); if (sp > 0.05 || this.turn > 0.05) this.phase = (this.phase + dt * (sp / (2 * stride) + 1.1 * this.turn)) % 1;
    this.crouchK = this.lowerBody ? Number(!!s.crouch) : smooth(this.crouchK, s.crouch && !this.dead ? 1 : 0, 5, dt); this.pitch = smooth(this.pitch, s.pitch || 0, 6, dt); this.raise = smooth(this.raise, s.aiming ? 1 : 0, 5, dt);
    const run = Math.min(1, Math.max(0, (sp - 2.2) / 1.5));
    // ---- 死亡: 整体绕脚底倒下 ----
    let deadK = 0;
    if (this.dead) { const t = Math.min(1, this.deadT / 0.8); deadK = t * t; const bounce = this.deadT > 0.8 ? Math.exp(-(this.deadT - 0.8) * 7) * Math.sin((this.deadT - 0.8) * 22) * 0.04 : 0;
      this.tilt.rotation.set(this.fallDir * (Math.PI / 2 - 0.06) * deadK + bounce, this.fallRoll * deadK, 0); this.tilt.position.y = (this.fallDir > 0 ? 0.13 : 0.16) * deadK; this.settled = this.deadT > 2.5; }
    for(let i=0;i<lib.bindT.length;i++)this.bones[i].position.copy(lib.bindT[i]);
    // ---- 局部旋转: 骨盆/脊柱/头 ----
    const L = this.L, W = this.W, P = this.P, bindQ = lib.bindQ, B = lib.bone;
    for (let i = 0; i < L.length; i++) L[i].copy(bindQ[i]);
    const rotLocal = (i, axis, ang) => { if (!ang) return; const p = lib.parent[i]; _a.copy(axis).applyQuaternion(lib.WbInv[p]); _q.setFromAxisAngle(_a, ang); L[i].premultiply(_q); };
    const ck = this.crouchK * (1 - deadK), gait = 2 * Math.PI * this.phase, mv = this.move * (1 - deadK);
    const leanF = -0.1 * run * mv - 0.28 * ck;                // 前倾 (负 = 向前)
    const aimP = this.pitch * (1 - deadK);
    rotLocal(B.spine1, RIGHT, leanF * 0.5); rotLocal(B.spine2, RIGHT, leanF * 0.5 + aimP * 0.3); rotLocal(B.spine3, RIGHT, aimP * 0.3);
    rotLocal(B.spine2, UP, Math.sin(gait) * 0.06 * mv);       // 步态扭转
    rotLocal(B.neck, RIGHT, aimP * 0.15 - leanF * 0.4 - 0.25 * deadK); rotLocal(B.head, RIGHT, aimP * 0.2 - leanF * 0.3); rotLocal(B.head, UP, 0.35 * deadK * this.fallDir);
    // 骨盆平移: 蹲下 / 步态起伏 / 死亡放松
    const pel = lib.bindT[B.pelvis]; const bob = (1 - Math.cos(2 * gait)) * 0.5 * (0.02 + 0.03 * run) * mv;
    if (this.lowerBody) {
      // 眼睛俯身时骨盆后移，踝关节仍在脚下，防止相机从腰口看进模型内部。
      this.bones[B.pelvis].position.set(pel.x - 0.085 * ck, pel.y - 0.08 - 0.37 * ck - bob * 0.5, pel.z);
    } else this.bones[B.pelvis].position.set(pel.x - 0.1 * ck + 0.04 * run * mv, pel.y - 0.02 - 0.42 * ck - bob - 0.05 * deadK, pel.z);
    // ---- 正向运动学 (模型空间) ----
    const par = lib.parent, T = lib.bindT;
    for (let i = 0; i < L.length; i++) { const p = par[i]; if (p < 0) { W[i].copy(L[i]); P[i].copy(T[i]); continue; }
      const t = i === B.pelvis ? this.bones[B.pelvis].position : T[i]; W[i].copy(W[p]).multiply(L[i]); P[i].copy(t).applyQuaternion(W[p]).add(P[p]); }
    // ---- 腿: 步态脚位 + IK ----
    const vdir = sp > 0.05 ? _e.set(this.vel.x / sp, 0, this.vel.z / sp) : _e.set(1, 0, 0); const amp = stride * 0.5 * mv, lift = (0.07 + 0.07 * run) * mv + 0.06 * this.turn * (1 - mv) * (1 - deadK);
    for (const [C, side, ph] of [[lib.legL, -1, gait], [lib.legR, 1, gait + Math.PI]]) {
      const s1 = Math.sin(ph), c1 = Math.cos(ph);
      const tgt = _d.set(-0.02 + (side < 0 ? 0.14 : -0.12) * ck, 0.075 + lift * Math.max(0, c1), side * (0.115 + 0.05 * ck + 0.08 * deadK)).addScaledVector(vdir, amp * s1);
      if (this.lowerBody) {
        const lead = (side < 0 ? 0.055 : -0.045) * (1 + ck);
        tgt.set((s.foot ?? 0.39 - 0.06 * ck) + lead, 0.082 + lift * Math.max(0, c1), side * (0.155 + 0.04 * ck));   // s.foot: 脚踝在模型前方的距离 (raid.updateBodyView 按俯视角算)
        tgt.addScaledVector(vdir, amp * 0.55 * s1);
      }
      this.solveIK(C, tgt, _c.set(1, 0, side * (this.lowerBody ? 0.35 : 0.15)).normalize(), null);
    }
    if (this.lowerBody) {
      for(let i=0;i<L.length;i++)this.bones[i].quaternion.copy(L[i]);
      return;
    }
    // ---- 手臂: 握枪或自然下垂 ----
    if (this.gun.visible && !this.dead) this.poseGun(aimP, ck); else {
      for (const [C, side] of [[lib.armL, -1], [lib.armR, 1]]) { const sh = P[C.a];
        const tgt = deadK ? _d.set(sh.x + 0.05, sh.y - 0.2, sh.z + side * 0.5) : _d.set(sh.x + 0.05 + 0.1 * Math.sin(gait * (side < 0 ? 1 : -1)) * mv, sh.y - 0.52, sh.z + side * 0.1);
        this.solveIK(C, tgt, _c.set(-1, 0, side * 0.3).normalize(), null); }
    }
    for (let i = 0; i < L.length; i++) this.bones[i].quaternion.copy(L[i]);
  }
  // 推迟算的姿势 (ai.js poseBots): dt 是攒下来的总时间, 换弹 / 开火动作的钟 (tpw) 已经每帧走过了
  pose(dt,s) { this.setLOD(s.dist); this.pendingMotionDt=0; this.updateSource(dt,s,true); }
  // Every living lower-body pose comes from the extracted local tracks, without a second leg IK pass.
  updateSource(dt,s,late=false) {
    const lib=this.lib,B=lib.bone;
    if (!this.animator) {
      const lite = new BodyAnimator(lib.motion);
      // 只有实际玩家提供完整步态时钟。无时钟的展示等仍用原来的速度驱动。
      this.animator = !lib.pcMotion ? lite : this.lowerBody && Number.isFinite(s.phase)
        ? new WalkingBody(playerWalkBank(lib.pcMotion),lite,{lagYaw:!!s.leanPlayer})
        : new PCBodyAnimator(lib.pcMotion,lite,{lagYaw:!this.lowerBody});
    }
    this.animator.update(this,dt,{...s,pistol:this.gunDim.pistol});
    // 一次性全身动作 (踹门 / 翻越): s.action = {clip, t 0..1, w}, 盖在移动动作上
    const bank=s.action&&[lib.actions,lib.melee,lib.nade].find(b=>b?.meta.clips[s.action.clip]),act=bank?s.action:null,aw=act?act.w??1:0;
    if(act?.from&&bank.meta.clips[act.from])bank.apply(this,act.from,act.ft,aw,false);if(act)bank.apply(this,act.clip,act.t,act.from?aw*act.k:aw,false);   // from / ft / k: 从上一段淡过来 (botnadeview.js)
    this.tilt.rotation.y=(this.bodyYawOffset||0)*(1-aw);   // 站立不动时身体偏航落后于瞄准 (原版 DeltaRotation), 上身靠叠加层扭过去
    // Resolve the local eye and Spine1 from the same collision-limited key.
    // Only the player passes a pending pose. NPCs keep their own aim layer.
    const local = s.leanPlayer;
    if (local) local.leanState.resolve(local, s.yaw + this.tilt.rotation.y);
    this.pitch=this.lowerBody?s.pitch||0:smooth(this.pitch,s.pitch||0,6,dt);this.raise=smooth(this.raise,s.aiming?1:0,5,dt);   // 低头看到的自己要和镜头同一帧
    if(!late)this.tpw?.update(dt);this.tpw?.updateParts(this.gun, dt);   // 换弹时枪上的弹匣 / 枪机按离线端第一人称同名片段动 (tpweapon.TPGunParts)
    // 原版 Bot 叠加层 (九向瞄准 / 换弹上身 / 呼吸) 与 GUI 待机, 取代下面的程序化脊柱俯仰
    if(lib.botMotion){   // 低头看到的自己也要: 离线端靠这层弯腰让腰口落在画面外 (fpbody.js)
      this.botLayers ||= new BotMotionLayers(lib.botMotion);
      this.botLayers.update(this,dt,{gui:s.gui,prone:s.prone,poseTransition:s.poseTransition,
        pitch:this.pitch*(1-aw),reloading:!!this.tpw?.busy,deltaRotation:this.animator.deltaRotation||0});
    }
    else if(!this.lowerBody&&!s.prone&&!s.poseTransition){
      for(const [i,w] of [[B.spine2,.3],[B.spine3,.3],[B.neck,.15],[B.head,.2]]){
        _a.copy(RIGHT).applyQuaternion(lib.WbInv[lib.parent[i]]);_q.setFromAxisAngle(_a,this.pitch*w);this.L[i].premultiply(_q);
      }
    }
    if((local ? local.lean : s.lean) && !s.prone && !s.poseTransition){
      const pose = local?.leanState.pose || s.leanPose || samplePcLeanPose(s.lean,s.stance ?? 1,undefined,
        this.animator.deltaRotation||0,-this.pitch*180/Math.PI);
      const i = B.spine1 ?? B.spine2;
      this.L[i].premultiply(_q.fromArray(pose,3)).normalize();
    }
    if(!this.lowerBody&&this.gun.visible){
      this.forwardKinematics(lib.gripFK);
      const grip=this.weaponGrip();
      if(grip){
        // Keep the original body clip's weapon axis. Rotating a native wrist mount
        // into a guessed low-ready angle lifts the stock through the neck.
        this.gun.quaternion.copy(this.W[lib.armR.c]).multiply(lib.sourceGripQ);
        this.gun.position.copy(this.P[lib.armR.c]).sub(gp.d.copy(grip.R.p).applyQuaternion(this.gun.quaternion));
        // GUI 双腕原本相隔一个长护木。短枪不能只锁右腕，否则左袖横穿胸口。
        // 取原姿势双腕中点，保留低姿俯角。
        if(s.gui==='armed' && grip.pistol && this.botLayers?.whole?.[0]?.[0]==='gui_idle'){
          const mid=gp.free.lerpVectors(this.P[lib.armL.c],this.P[lib.armR.c],.5);
          // 枪托不再隔开双手与胸挂。低姿时保留双腕高度，沿身体前方给袖口留空间，
          // 前伸量以原待机支撑腕到胸骨的距离为准，不超过短臂可达范围。
          mid.x=Math.max(mid.x,this.P[lib.armL.c].x);
          mid.z=(mid.z+this.P[B.spine3].z)*.5;
          // 参考原支撑手指向，避免武器沿右前臂横扫左袖。
          const dir=gp.d.subVectors(this.P[lib.armL.c],this.P[B.spine3]);
          const pitch=_a.set(0,0,-1).applyQuaternion(this.gun.quaternion).y;
          dir.y=0;
          if(dir.lengthSq()>1e-6){
            dir.setLength(Math.sqrt(Math.max(0,1-pitch*pitch)));dir.y=pitch;
            const right=_a.crossVectors(dir,UP).normalize(),up=_b.crossVectors(right,dir);
            this.gun.quaternion.setFromRotationMatrix(_m.makeBasis(right,up,dir.negate()));
            this.gun.position.copy(mid).sub(gp.d.lerpVectors(grip.L.p,grip.R.p,.5).applyQuaternion(this.gun.quaternion));
          }
        }
        const carry=s.aiming||s.prone||s.poseTransition?0:THREE.MathUtils.smoothstep(this.animator.sprint,0,1);
        // The original get-up/down clip owns the planted/free left hand.
        const want=s.poseTransition?0:grip.pistol?1-carry:1;this.handK=this.handK===undefined?want:this.handK+Math.max(-dt/.15,Math.min(dt/.15,want-this.handK));   // 松手 / 扶上去用 0.15 秒, 不一帧跳过去
        const soft=this.handK*(act?.hand??1),offhand=soft;   // hand: 左手还扶不扶着枪
        // 换弹 / 开火: 枪和双手按这把枪的第一人称原版动作走; 左手离枪 (卸弹匣) 时不拿它把枪拽过去
        if(this.tpw?.active&&!s.prone&&!s.poseTransition)this.applySourceGrip(this.tpw.apply(this.gun,grip),1,false);
        else this.applySourceGrip(grip,offhand,soft>0,soft);
      }else if((this.animator.sprint>.5&&!s.aiming)||s.prone||s.poseTransition){
        const hand=lib.armR.c,{L:len,h,pistol}=this.gunDim;
        this.gun.quaternion.copy(this.W[hand]).multiply(lib.sourceGripQ);
        const zR=len*.5-Math.min(.33,.4*len),grip=V(0,pistol?-.06:-(this.tune?.gy??.28)*h,pistol?.03:zR);
        this.gun.position.copy(this.P[hand]).sub(grip.applyQuaternion(this.gun.quaternion));
      }else this.poseGun(this.pitch,this.crouchK);
    }
    this.forwardKinematics();
    for(let i=0;i<this.L.length;i++)this.bones[i].quaternion.copy(this.L[i]);
  }
  hitVolumes(origin=this.root.position,yaw=this.root.rotation.y+this.tilt.rotation.y){
    const lib=this.lib,B=lib.bone,c=Math.cos(yaw),s=Math.sin(yaw);
    const world=p=>({x:origin.x-s*p.x+c*p.z,y:origin.y+p.y,z:origin.z-c*p.x-s*p.z});
    const volumes=[],add=(part,a,b,r)=>volumes.push({part,a:world(a),b:world(b),r});
    const P=this.P,head=P[B.head].clone().addScaledVector(P[B.head].clone().sub(P[B.neck]).normalize(),.06);
    add('head',head,head,.125);
    add('stomach',P[B.pelvis],P[B.spine2],.16);add('thorax',P[B.spine2],P[B.neck],.18);
    for(const [part,chain,r1,r2] of [['larm',lib.armL,.075,.065],['rarm',lib.armR,.075,.065],['lleg',lib.legL,.105,.082],['rleg',lib.legR,.105,.082]]){
      add(part,P[chain.a],P[chain.b],r1);add(part,P[chain.b],P[chain.c],r2);
    }
    return volumes;
  }
  forwardKinematics(ids) {
    const lib=this.lib,n=ids?ids.length:this.L.length;
    for(let j=0;j<n;j++) {
      const i=ids?ids[j]:j;
      const p=lib.parent[i];
      if(p<0){this.W[i].copy(this.L[i]);this.P[i].copy(this.bones[i].position);}
      else{this.W[i].copy(this.W[p]).multiply(this.L[i]);this.P[i].copy(this.bones[i].position).applyQuaternion(this.W[p]).add(this.P[p]);}
    }
  }
  weaponGrip() { return this.gunDim.grip || this.gun.children[0]?.userData.weaponGrip; }
  // soft < 1: 左手正在松开 / 扶上去, 为了够着左手而挪枪的那一段也按比例, 不然一松手枪会跳一下
  applySourceGrip(grip, offhand = 1, projectL = offhand >= .999, soft = 1) {
    const lib=this.lib,gun=this.gun;this.gripTargets ||= {R:V(),L:V()};(this.gripWeights ||= {R:1,L:1}).L=offhand;
    // Project the rigid weapon into both arm reach spheres. Do not stretch bones or
    // publish an unreachable IK target as if the skin had reached it.
    const free=soft<1?gp.free.copy(gun.position):null;
    // 迭代中只平移枪，旋转后的两个握点偏移不变。
    gp.offset[0].copy(grip.R.p).applyQuaternion(gun.quaternion);
    if(projectL||offhand>.0001)gp.offset[1].copy(grip.L.p).applyQuaternion(gun.quaternion);
    for(let pass=0;pass<12;pass++) {
      let adjusted=false;
      for(let k=0;k<2;k++) {
        if(k&&!projectL)continue;
        const arm=k?lib.armL:lib.armR,delta=gp.d.copy(gp.offset[k]).add(gun.position).sub(this.P[arm.a]);
        const reach=arm.La+arm.Lb-.004,minimum=Math.abs(arm.La-arm.Lb)+.004,length=delta.length();
        if(length>reach){gun.position.addScaledVector(delta,(reach-length)/length);adjusted=true;}
        else if(length<minimum&&length>1e-8){gun.position.addScaledVector(delta,(minimum-length)/length);adjusted=true;}
      }
      if(!adjusted)break;
    }
    if(free)gun.position.lerp(free,1-soft);
    for(let k=0;k<2;k++) {
      const side=SIDES[k],arm=k?lib.armL:lib.armR,weight=k?offhand:1;
      if(weight<=.0001)continue;
      // 骨骼号表每条手臂只拼一次: ids 整只手, chain 要摆回绑定位置的, rest 要摆回绑定旋转的
      const ids=arm.ids ||= [arm.a,arm.b,...arm.twist,arm.c,...arm.fingers.flatMap(f=>f.ids)],chain=arm.chain ||= [...arm.mids,arm.b,...arm.twist,arm.c],rest=arm.rest ||= [...arm.mids,...arm.twist];
      const mix=weight<.999,prior=gp.prior;
      if(mix)for(let j=0;j<ids.length;j++){const o=prior[j] ||= {q:Q(),p:V()};o.q.copy(this.L[ids[j]]);o.p.copy(this.bones[ids[j]].position);}
      const hand=grip[side],target=this.gripTargets[side].copy(gp.offset[k]).add(gun.position);
      const delta=gp.dq.copy(gp.q.copy(gun.quaternion).multiply(hand.q)).multiply(lib.WbInv[arm.c]);
      gp.frame[0].copy(arm.hd).applyQuaternion(delta);gp.frame[1].copy(arm.np).applyQuaternion(delta);
      const pole=gp.pole.copy(this.P[arm.b]).sub(this.P[arm.a]).normalize();
      // The analytic solver uses the bind chain, not yesterday's animated twist rotations.
      for(const i of chain)this.bones[i].position.copy(lib.bindT[i]);
      for(const i of rest)this.L[i].copy(lib.bindQ[i]);
      this.solveIK(arm,target,pole,gp.frame);
      const fingers=hand.fingers;
      for(const name in fingers) {
        const i=lib.index[name];if(i===undefined)continue;
        const transform=fingers[name];this.L[i].fromArray(transform.q);this.bones[i].position.fromArray(transform.p);
      }
      if(mix)for(let j=0;j<ids.length;j++){this.L[ids[j]].slerp(prior[j].q,1-weight);this.bones[ids[j]].position.lerp(prior[j].p,1-weight);}
    }
  }
  // 手指弯曲: amt = [拇指, 其余四指] 弧度 (每节按比例), 绕绑定姿态求得的弯曲轴, 在父骨绑定坐标系里施加
  curl(C, thumb, fingers) {
    const lib = this.lib, L = this.L;
    for (const F of C.fingers) { const base = F.f === 1 ? thumb : fingers; const k = F.f === 1 ? [0.5, 0.8, 0.6] : [0.9, 1.1, 0.75];
      F.ids.forEach((j, n) => { _a.copy(F.axis).applyQuaternion(lib.WbInv[lib.parent[j]]); _q.setFromAxisAngle(_a, base * k[n]); L[j].copy(lib.bindQ[j]).premultiply(_q); }); }
  }
  // 两骨 IK: 设置 C.a / C.b (以及末端 C.c, 若给定 handFrame = [手指方向, 掌心法线]) 的局部旋转
  solveIK(C, target, pole, handFrame) {
    const lib = this.lib, L = this.L, W = this.W, P = this.P, par = lib.parent;
    const A = P[C.a]; const t = ik.t.subVectors(target, A); let d = t.length(); const La = C.La, Lb = C.Lb;
    d = Math.min(Math.max(d, Math.abs(La - Lb) + 1e-3), La + Lb - 1e-3); t.normalize();
    const ca = (La * La + d * d - Lb * Lb) / (2 * La * d), sa = Math.sqrt(Math.max(0, 1 - ca * ca));
    const p = orth(ik.p.copy(pole), t); if (!isFinite(p.x)) p.set(1, 0, 0);
    const u = ik.u.copy(t).multiplyScalar(ca).addScaledVector(p, sa);            // 上段方向
    const Bp = ik.B.copy(A).addScaledVector(u, La); const Tt = ik.T.copy(A).addScaledVector(t, d);
    const l = ik.l.subVectors(Tt, Bp).normalize(); const h = ik.h.copy(p).cross(t).normalize();
    // 上段
    const Ra = alignFrames(C.ub, C.hb, u, h, ik.Wa); const Wa = Ra.multiply(lib.Wb[C.a]);
    L[C.a].copy(W[par[C.a]]).invert().multiply(Wa); W[C.a].copy(Wa); P[C.b].copy(Bp);
    let wp = Wa; for (const m of C.mids) { W[m].copy(wp).multiply(L[m]); wp = W[m]; }
    const Rb = alignFrames(C.lb, C.hb, l, h, ik.Wb); const Wbq = Rb.multiply(lib.Wb[C.b]);
    L[C.b].copy(wp).invert().multiply(Wbq); W[C.b].copy(Wbq); wp = Wbq;
    for (const m of C.twist) { W[m].copy(wp).multiply(L[m]); wp = W[m]; }
    // 末端: 脚保持绑定朝向 (平放), 手按 handFrame 对齐
    let Wc;
    if (handFrame) Wc = alignFrames(C.hd, C.np, handFrame[0], orth(ik.n.copy(handFrame[1]), handFrame[0]), ik.Wc).multiply(lib.Wb[C.c]);
    else Wc = ik.Wc.copy(lib.Wb[C.c]);
    if (C.twist.length && handFrame) {   // 前臂扭转骨分摊手腕扭转 (绕前臂轴的 twist 分量), 避免“糖纸”扭曲
      const free = _q2.copy(wp).multiply(lib.bindQ[C.c]); const delta = _q.copy(Wc).multiply(free.invert());   // 手相对“前臂带动的绑定朝向”的世界增量
      const tw = 2 * Math.atan2(delta.x * l.x + delta.y * l.y + delta.z * l.z, delta.w); const nt = C.twist.length + 1; let prev = Wbq;
      for (let k = 0; k < C.twist.length; k++) { const m = C.twist[k], Wm = ik.Wm.setFromAxisAngle(l, tw * (k + 1) / nt).multiply(Wbq);
        for (let j = 0; j <= k; j++) Wm.multiply(lib.bindQ[C.twist[j]]);
        L[m].copy(prev).invert().multiply(Wm); W[m].copy(Wm); prev = W[m]; }
      wp = prev;
    }
    L[C.c].copy(wp).invert().multiply(Wc); W[C.c].copy(Wc); P[C.c].copy(Tt);
  }
  // 握枪姿态: 枪托抵右肩 (步枪) 或双手前伸 (手枪), 未交战时枪口压低
  poseGun(aimP, ck) {
    const lib = this.lib, P = this.P; const { L: len, h } = this.gunDim; const pistol = this.gunDim.pistol ?? len < 0.34;
    const p = aimP - (1 - this.raise) * (pistol ? 0.7 : 0.45);
    const d = V(Math.cos(p), Math.sin(p), 0), up = V(-Math.sin(p), Math.cos(p), 0), rt = RIGHT;
    const sh = P[lib.armR.a]; let center;
    if (pistol) center = V().copy(P[lib.bone.ribcage]).addScaledVector(FWD, 0.05).addScaledVector(d, 0.42).addScaledVector(rt, 0.06).addScaledVector(UP, -0.06);
    else center = V().copy(sh).addScaledVector(d, len * 0.5 + 0.06).addScaledVector(up, 0.03 * this.raise).addScaledVector(rt, -0.09);
    this.gun.position.copy(center); _m.makeBasis(_a.copy(d).cross(up), up, _b.copy(d).negate()); this.gun.quaternion.setFromRotationMatrix(_m);
    const grip=this.weaponGrip();
    if(grip)this.applySourceGrip(grip);else this.gripGun(center, d, up, 0);
  }
  // 双手握枪: center / d (枪口方向) / up 为模型空间的枪坐标系 (枪模中心); reload 0..1 时左手去弹匣
  gripGun(center, d, up, reload) {
    const lib = this.lib; const { L: len, h } = this.gunDim; const pistol = this.gunDim.pistol ?? len < 0.34; const rt = V().copy(d).cross(up).normalize();
    const at = (x, y, z) => V().copy(center).addScaledVector(rt, x).addScaledVector(up, y).addScaledVector(d, -z);   // z 正向朝枪托
    const T = this.tune || {};
    const zR = len * 0.5 - Math.min(0.33, 0.4 * len), zL = Math.min(len * 0.5 - Math.min(0.62, 0.7 * len), zR - 0.17);   // 只有机匣的短枪模: 左手至少在右手前 17cm
    const gR = pistol ? at(0, -0.06, 0.03) : at(0, -(T.gy ?? 0.28) * h, zR);
    let gL = pistol ? at(-0.02, -0.07, 0.04) : at(0, -0.08 * h, zL);
    // 右手: 手指向前下包住握把, 掌心朝左 (贴握把); 左手: 托住护木, 手指向前偏右, 掌心朝上偏右
    const hdR = V().copy(d).multiplyScalar(T.rd ?? 0.55).addScaledVector(up, T.ru ?? -0.75).addScaledVector(rt, T.rr ?? -0.15).normalize(); const npR = V().copy(rt).multiplyScalar(-1).addScaledVector(up, T.rnu ?? 0.2);
    let hdL = pistol ? V().copy(d).multiplyScalar(0.6).addScaledVector(up, -0.5).addScaledVector(rt, 0.4).normalize() : V().copy(d).multiplyScalar(T.ld ?? 0.8).addScaledVector(up, T.lu ?? 0.15).addScaledVector(rt, T.lr ?? 0.5).normalize();
    let thL = pistol ? V().copy(rt) : V().copy(up).addScaledVector(rt, T.lnr ?? 0.5);
    if (reload > 0) {   // 换弹: 0-0.25 左手移到弹匣, 0.25-0.75 拔出/插入 (下探), 0.75-1 回到护木
      const k = reload < 0.25 ? reload / 0.25 : reload > 0.75 ? (1 - reload) / 0.25 : 1; const e = k * k * (3 - 2 * k);
      const dip = reload > 0.25 && reload < 0.75 ? Math.sin((reload - 0.25) / 0.5 * Math.PI) * 0.14 : 0;
      const mag = pistol ? at(0, -0.12 - dip, 0.03) : at(0, -0.55 * h - 0.04 - dip, len * 0.5 - Math.min(0.42, 0.52 * len));
      gL = gL.lerp(mag, e); hdL = hdL.lerp(V().copy(rt).multiplyScalar(0.6).addScaledVector(d, 0.5).addScaledVector(up, 0.2), e).normalize(); thL.lerp(V().copy(rt).addScaledVector(up, 0.5), e);
    }
    const npRo = orth(npR, hdR), npLo = orth(thL, hdL), off = T.palm ?? 0.03;   // 握持点在掌心一侧: 手腕 = 握点 - 手指方向×7cm - 掌心法线×3cm
    this.solveIK(lib.armR, gR.addScaledVector(hdR, -0.07).addScaledVector(npRo, -off), V().copy(d).multiplyScalar(-0.3).addScaledVector(up, -1).addScaledVector(rt, 0.7), [hdR, npRo]);
    this.solveIK(lib.armL, gL.addScaledVector(hdL, -0.07).addScaledVector(npLo, -off), V().copy(d).multiplyScalar(-0.2).addScaledVector(up, -1).addScaledVector(rt, -0.6), [hdL, npLo]);
    this.curl(lib.armR, T.rt ?? 0.5, T.rf ?? 1.0); this.curl(lib.armL, T.lt ?? 0.85, T.lf ?? (reload > 0 ? 0.9 : 0.75));
  }
}
