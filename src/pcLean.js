// PC offline 1.0.6.5.46221, GameAssembly.dll: 0x226b730 / 0x2dfc8d0 /
// 0x298b1a0 / 0x196ee30 / 0x35d68d0 and transform consumer 0x1e2a860.
// These are independently validated source kernels, not a complete pose chain.
// Integration must also reproduce the source movement, animator, spring and
// transform consumers; these values are not camera-local pose-table rotations.
const f = Math.fround;
const sign = value => value < 0 ? -1 : 1;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
export const PC_TILT_PLANE = Object.freeze({
  A: -0.8999999761581421,
  B: -0.699999988079071,
  C: -0.6299999952316284,
  D: -1.600000023841858,
});

export function pcTiltPlane(speed, pose) {
  const { A, B, C, D } = PC_TILT_PLANE;
  const value = f(f(f(D - f(f(speed) * A)) - f(f(pose) * B)) / C);
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function pcPossibleTilt(speed, pose, tiltBlenderValue) {
  const blend = f(tiltBlenderValue);
  // Do not clamp the source ValueBlender input: >= 1 returns it verbatim.
  return blend >= 1 ? blend : Math.max(blend, pcTiltPlane(speed, pose));
}

export function pcTiltZeros(smoothedTilt, possibleTilt, out = {}) {
  const angle = f(f(smoothedTilt) * f(possibleTilt));
  // These are different LOCAL axes, not two different user-tuned angles.
  // Return the lean contribution only; other source spring-zero contributors
  // belong to their own consumer and must be composed by the caller.
  const hands = out.hands ||= [0, 0, 0], camera = out.camera ||= [0, 0, 0];
  hands[0] = hands[2] = camera[0] = camera[1] = 0;
  hands[1] = camera[2] = angle;
  return out;
}

// PC local-player 0x17b2100 -> 0x1a86370. State layout:
// [MC+b0 current, MC+270 velocity, MC+274 previous target, PWA+348 tilt].
// Parameters are source [step, multiplier, backward coefficient, max speed].
// The caller supplies the original frame dt; there is no invented fixed-step
// accumulator, exponential smoothing, sensitivity gain or frame-rate correction.
export function pcLeanStep(state, target, dt, parameters, flags = {}) {
  let current = f(state[0]), velocity = f(state[1]), previous = f(state[2]);
  target = f(target); dt = f(dt);
  const gap = Math.abs(f(current - target));
  if (gap < f(1.401298464324817e-45)) return state;
  const [step, multiplier, backward, maxSpeed] = Array.from(parameters, f);
  if (previous === target) {
    let forecast = 0, forecastSpeed = velocity;
    while (forecastSpeed > 0) {
      forecast = f(forecast + f(f(multiplier * forecastSpeed) * dt));
      forecastSpeed = clamp(f(forecastSpeed - step), 0, maxSpeed);
    }
    const brakeTest = f(f(gap - forecast) + f(0.1));
    if (target === 0) {
      const change = f(f(sign(f(brakeTest * current)) * step) * backward);
      velocity = clamp(f(velocity - change), -maxSpeed, maxSpeed);
    } else velocity = clamp(f(velocity + f(sign(brakeTest) * step)), -maxSpeed, maxSpeed);
  } else if (Math.abs(velocity) > step) {
    velocity = clamp(f(velocity - f(sign(velocity) * step)), -maxSpeed, maxSpeed);
  } else {
    velocity = 0;
    previous = target;
  }
  const move = f(f(f(velocity * multiplier) * sign(previous)) * dt);
  if (gap <= Math.abs(move)) {
    if (!flags.frozen && !flags.special) current = target;
    velocity = 0;
  } else if (!flags.frozen && !flags.special) current = clamp(f(current + move), -5, 5);
  state[0] = current; state[1] = velocity; state[2] = previous;
  state[3] = flags.special ? f(flags.alternate ?? 0) : current;
  return state;
}

export class PcLeanState {
  constructor(parameters) {
    this.state = new Float32Array(4);
    this.parameters = parameters && Float32Array.from(parameters);
  }
  reset() { this.state.fill(0); }
  setParameters(parameters) { this.parameters = Float32Array.from(parameters); }
  update(target, dt, flags) {
    if (!this.parameters) throw new Error('PC source tilt parameters are required');
    pcLeanStep(this.state, target, dt, this.parameters, flags);
    return this.state[3];
  }
}

// T7049 ValueBlender: target+10, changedTime+14, oldValue+18, Speed+1c.
// Speed=5 comes from the original playersuperior prefab, not feel tuning.
export class PcTiltBlender {
  constructor(speed = 5) { this.state = Float32Array.from([0, 0, 0, speed]); }
  value(now) {
    const [target, changed, old, speed] = this.state;
    const elapsed = Math.max(0, f(f(now) - changed));
    const value = f(old + f(f(elapsed * speed) * sign(f(target - old))));
    return clamp(value, Math.min(target, old), Math.max(target, old));
  }
  setTarget(target, now) {
    target = f(target); now = f(now);
    if (this.state[0] === target) return;
    const old = this.value(now);
    this.state[0] = target; this.state[1] = now; this.state[2] = old;
  }
  setSourceState(code, now) {
    // 0x187e2a0 receives the raw state byte from MC state-object+11.
    // Keep numeric source states here; do not guess a port's enum mapping.
    this.setTarget(code === 1 || code === 2 ? 1 : 0, now);
  }
}

// Quaternion layout XYZW, Hamilton multiplication. No normalization: the
// source uses unit-pose quaternions and its Unity Inverse kernel is conjugate.
function multiply(a, b) {
  const [x, y, z, w] = a, [X, Y, Z, W] = b;
  return [w * X + x * W + y * Z - z * Y,
    w * Y + y * W + z * X - x * Z,
    w * Z + z * W + x * Y - y * X,
    w * W - x * X - y * Y - z * Z];
}

export function pcUnityEuler(degrees) {
  // Native 0x20c3580 converts degrees to float32 radians before UnityPlayer's
  // FromEulerRad kernel. Euler is qY*qX*qZ (applies Z, then X, then Y).
  // JS libm differs from the original sinf/cosf: validated to 2e-6, not bits.
  const [x, y, z] = degrees.map(value => f(f(value) * f(Math.PI / 180)) / 2);
  return multiply(multiply([0, Math.sin(y), 0, Math.cos(y)],
    [Math.sin(x), 0, 0, Math.cos(x)]),
  [0, 0, Math.sin(z), Math.cos(z)]).map(f);
}

export function pcHandsTransform({ handsDegrees, parentWorld, localOld, worldOld,
  positionOld, pivotWorld }, out = {}) {
  // GameAssembly 0x1e2a860 + 0x3b07cc0. The pivot is supplied in WORLD space
  // by the source caller, not substituted with a sight point or camera axis.
  // Preserve the split XZ/Y order; a single Euler(x,y,z) is not equivalent.
  const [x, y, z] = handsDegrees;
  const local = multiply(multiply(pcUnityEuler([x, 0, z]),
    pcUnityEuler([0, y, 0])), Array.from(localOld, f)).map(f);
  const world = multiply(Array.from(parentWorld, f), local).map(f);
  const old = Array.from(worldOld, f);
  const delta = multiply(world, [-old[0], -old[1], -old[2], old[3]]).map(f);
  const pivot = Array.from(pivotWorld, f);
  const [X, Y, Z] = Array.from(positionOld, (value, i) => f(value) - pivot[i]);
  const [qx, qy, qz, qw] = delta;
  const position = [
    (1 - 2*qy*qy - 2*qz*qz)*X + (2*qx*qy - 2*qw*qz)*Y + (2*qx*qz + 2*qw*qy)*Z,
    (2*qx*qy + 2*qw*qz)*X + (1 - 2*qx*qx - 2*qz*qz)*Y + (2*qy*qz - 2*qw*qx)*Z,
    (2*qx*qz - 2*qw*qy)*X + (2*qy*qz + 2*qw*qx)*Y + (1 - 2*qx*qx - 2*qy*qy)*Z,
  ].map((value, i) => f(value + pivot[i]));
  // Compute everything before writing so callers may reuse their old buffers.
  for (const [key, values] of [['localNew', local], ['worldNew', world], ['positionNew', position]]) {
    const target = out[key] ||= new Float32Array(values.length);
    values.forEach((value, i) => { target[i] = value; });
  }
  return out;
}
