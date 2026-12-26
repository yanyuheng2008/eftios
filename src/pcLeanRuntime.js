// Bridge between the supplied PC tilt fixtures, the character and the
// viewmodel. Units here are metres, degrees and seconds. +tilt = right.
import { PcLeanState, PcTiltBlender, pcPossibleTilt, pcTiltZeros } from './pcLean.js';
import { inertiaParams } from './inertia.js';
import { leanClearance } from './posture.js';
import { LEAN_GRID } from './pcLeanPoseData.js';
import { writeAimGrid } from './aimGrid.js';

const f = Math.fround;
const rad = Math.PI / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a,b,t) => a + (b-a)*t;
const parameters = inertia => {
  // Use the float32 inertia argument of AnimationCurve.Evaluate. Even the
  // order of this conversion matters on the supplied 30 kg trajectory.
  const {step,back,max} = inertiaParams(f(inertia)).tilt;
  return [step,25,back,max];
};

// Local Aiming keys are indexed by (DeltaRotation, Aim_angle) in degrees.
// Use the same directional interpolation as the existing body aim layer.
// The reference pose for each key already includes ordinary aiming.
const aimWeights = new Float64Array(9);
function sampleKey(grid,j,i,t) {
  let value=0;
  for (let index=0; index<9; index++) {
    const w=aimWeights[index];
    if (!w) continue;
    const keys=grid[index];
    value += w*lerp(keys[i][j],keys[i+1][j],t);
  }
  return value;
}
export function samplePcLeanPose(tilt, level, out = new Float32Array(7), deltaRotation=0, aimAngle=0) {
  const u = Math.min(4, Math.abs(tilt) * .8), i = Math.min(3, Math.floor(u)), t = u-i;
  const a = tilt < 0 ? LEAN_GRID.low_L : LEAN_GRID.low_R;
  const b = tilt < 0 ? LEAN_GRID.L : LEAN_GRID.R;
  writeAimGrid(aimWeights,deltaRotation,aimAngle);
  const k = clamp(level,0,1);
  for (let j=0;j<7;j++) {
    const low=k===1?0:sampleKey(a,j,i,t);
    out[j]=k===0?low:lerp(low,sampleKey(b,j,i,t),k);
  }
  const norm = Math.hypot(out[3],out[4],out[5],out[6]);
  for (let j=3;j<7;j++) out[j] /= norm;
  return out;
}

// The pose keys describe spine rotation about a fixed root. Add the transfer
// of weight onto the outside leg along the *view* right axis. The body capsule
// stays put. The animated body, eye, aiming rays and pickup all use this offset.
function displacement(pose, sin, cos, out, shift, rightX, rightZ) {
  out.x = cos*pose[0] - sin*pose[2] + rightX*shift;
  out.y = pose[1];
  out.z = -sin*pose[0] - cos*pose[2] + rightZ*shift;
}

// Tilt is a spring *zero*, not a force. Keep this component separate from
// sway, breath and recoil so that an ADS input multiplier cannot scale it.
// Reuse the same spring cadence as MoveSway and the supplied HandsContainer
// return speeds/damping. The movement integrator itself runs at render dt.
class LeanSpring {
  constructor(back, damping) {
    this.back = f(back); this.damping = f(damping); this.reset();
  }
  reset() { this.prev = this.pos = this.v = 0; }
  step(zero) {
    this.prev = this.pos;
    this.v = f(f(this.v + f(f(zero - this.pos) * this.back)) * this.damping);
    this.pos = f(this.pos + this.v);
    if (zero === 0 && Math.abs(this.pos) < 1e-7 && Math.abs(this.v) < 1e-7) this.reset();
  }
  value(t) { return lerp(this.prev, this.pos, t); }
}

export class PlayerLean extends PcLeanState {
  constructor() {
    super(parameters(0));
    this.blender = new PcTiltBlender();
    this.hand = new LeanSpring(.066,.66);
    this.camera = new LeanSpring(.05,.5);
    this.zeros = {hands:[0,0,0],camera:[0,0,0]};
    this.pose = new Float32Array(7);
    this.base = {x:0,y:0,z:0};
    this.reset();
  }
  setLoad(inertia) {
    if (this.inertia === inertia) return;
    this.inertia = inertia;
    this.parameters.set(parameters(inertia));
  }
  reset() {
    super.reset();
    this.blender.state.fill(0,0,3);
    this.hand.reset(); this.camera.reset(); this.pose.fill(0); this.pose[6] = 1;
    pcTiltZeros(0,1,this.zeros);
    this.deferPose = false; this.poseDt = null;
    this.deltaRotation = this.aimAngle = 0;
    this.possible = 1; this.time = this.clock = this.handsRoll = this.cameraRoll = 0;
  }
  tick(p, target, dt) {
    if (dt > 0) {
      target = f(clamp(target,-5,5));
      const s = this.state;
      // A non-zero target drives the PC step outwards. A finger/wheel moving
      // inwards on the same side must use its return stroke, stopping at the
      // requested intermediate tilt rather than continuing to full lean.
      if (target*s[0] > 0 && Math.abs(target) < Math.abs(s[0])) {
        this.update(0,dt);
        if ((s[0]-target)*target <= 0) {
          s[0] = s[2] = s[3] = target;
          s[1] = 0;
        }
      } else this.update(target,dt);
    }
    // A raid with a body animator resolves the pose after THIS frame's root
    // motion. Headless movement and missing character assets need no callback.
    this.poseDt = dt;
    if (!this.deferPose) this.resolve(p);
    this.deferPose = false;
  }
  resolve(p, yaw = p.yaw) {
    const dt = this.poseDt;
    if (dt === null) return;
    this.poseDt = null;
    const glide = p.glide;
    this.time += dt;
    // The port exposes locomotion names, not a raw state byte. Standing
    // still and prone idle allow the full plane despite a retained gait S.
    this.blender.setTarget(glide.state === 'idle' && p.grounded ? 1 : 0, this.time);
    const speed = glide.state === 'idle' ? 0 : glide.S;
    this.possible = pcPossibleTilt(speed, p.stance, this.blender.value(this.time));
    let tilt = this.state[3];
    const offset = p.leanOffset;
    const delta=this.deltaRotation=yaw===p.yaw?0:Math.atan2(Math.sin(yaw-p.yaw),Math.cos(yaw-p.yaw))/rad;
    const angle=this.aimAngle=-(p.pitch||0)/rad;
    if (tilt !== 0) {
      const sin=Math.sin(yaw), cos=Math.cos(yaw), base=this.base;
      const rightX=Math.cos(p.yaw), rightZ=-Math.sin(p.yaw);
      base.x = p.x; base.y = p.y + p.eyeHeight() + p.jumpY - p.landDip(); base.z = p.z;
      // Re-sample the curved path after any contact. Never accept an
      // unchecked final pose, including at a right-angle corner.
      for (let i=0;i<9;i++) {
        samplePcLeanPose(tilt,p.stance,this.pose,delta,angle);
        // 17 cm at full lean, inside the same sweep as the spine displacement.
        displacement(this.pose,sin,cos,offset,tilt*.034,rightX,rightZ);
        const clear = leanClearance(p.map,base,offset,p.yaw);
        if (clear >= 1) break;
        if (i === 8 || clear <= 0 || Math.abs(tilt*clear)<1e-6) { tilt = 0; break; }
        // Leave a sub-millimetre margin. Repeated float32 resampling at
        // the exact contact used to exhaust the loop and snap to zero.
        tilt = f(tilt*clear*.9999);
      }
      if(tilt!==this.state[3]){
        // A held key used to integrate to full lean *behind* the wall and
        // expose that state in one frame on release. Resume from contact.
        this.state[0]=this.state[3]=tilt;
        this.state[1]=0;
      }
    }
    if (tilt === 0) {
      offset.x = offset.y = offset.z = 0;
      this.pose.fill(0); this.pose[6]=1;
    }
    p.lean = tilt;
    pcTiltZeros(tilt, this.possible, this.zeros);
    this.clock = Math.min(.1,this.clock+dt);
    while (this.clock >= 1/60-1e-9) {
      this.hand.step(this.zeros.hands[1]); this.camera.step(this.zeros.camera[2]);
      this.clock -= 1/60;
    }
    const k = clamp(this.clock*60,0,1);
    this.handsRoll = this.hand.value(k);
    p.leanRoll = this.cameraRoll = this.camera.value(k);
  }
}

// Y rotation in the supplied PC hands frame becomes axial roll in the
// forward-X model frame. Together with the existing XZ terms the operation
// is Qxz * Qy. Restore world camera roll independently of the viewmodel.
export function applyPcCameraRoll(camera, roll) {
  if (roll) camera.rotateZ(-roll * rad);
}
