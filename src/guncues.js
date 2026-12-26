// Cue times are on the simulation clock. Pausing, cancelling an inspection
// or ending the raid cannot leave a wall-clock timer playing in the menu.
export function playCues(queue, elapsed, audio, def, source, listener) {
  while (queue.length && elapsed >= queue[0][0]) {
    const [, sound, event] = queue.shift();
    audio.mechanism(sound, def, source, listener, undefined, event);
  }
}

// PC 离线端 (EFT) 动作的声音事件 (AnimatorControllerStaticData 的 Sound, 参数 = 声音名): 一共一百多种, 每种放这把枪自己的录音 (audio.mechanism 的 event)。
// 下表只是录音还没载好时临时顶一下的机械声类别, 不在表里的那时就不响; 不要靠它决定哪些提示要放
const EFT_SOUND = { HandOn: 'handle', HandOff: 'handle', HandOnHard: 'handle', MagTouch: 'handle', HandMag: 'handle', Button: 'unlock',
  MagOut: 'magOut', MagPullOut: 'magOut', MagSbrosnik: 'magOut', MagIn: 'magIn', BoltOut: 'pull', HandleOut: 'pull', ChamberCheck_in: 'pull',
  BoltIn: 'close', BoltInFast: 'close', HandleIn: 'close', OffBoltCatch: 'close', OffBoltCatchHit: 'close', ShaftLock: 'close', ChamberCheck_out: 'close',
  Selector: 'selector', DryFire: 'dry', AmmoIn: 'round', ShellIn: 'round', PatronIn: 'round', RoundIn: 'round' };

// gun: 动作用 Lite 的枪 (AA-12) 给离线端同一套动作的路线 (fpanim.json 的 lite:<动作>), 同名片段照它的声音时刻
export function reloadCues(def, rounds, empty, duration, anim, info, gun) {
  const cues = [];
  const steps = anim?.act?.tag === 'reload' && anim.act.seq;
  // EFT 路线 (fpanim.reloadRoute) 自带声音事件: 片段秒 → 真实时间 ((t − at) / speed), 循环状态每圈重复。
  // 一步退出后还要和下一步叠着播一段 (下一步的 fade, 最后一步是退回待机的 exit), Unity 这段里照样发事件: 旧弹匣塞回弹挂的 MagSbrosnik 常排在这里
  if (steps?.some?.(x => x.snd)) {
    let offset = 0;
    for (const [i, s] of steps.entries()) {
      const sp = s.speed || 1, at = s.at || 0, until = s.until ?? anim.dur(s.name), D = anim.d?.clips?.[s.name]?.dur || 0;
      const last = s.loop ? until : until + (steps[i + 1]?.fade ?? (i + 1 < steps.length ? .08 : anim.act.exit || 0)) * sp;
      for (const [ct, name] of s.snd || []) {
        for (let k = 0; k < (s.loop ? 64 : 1); k++) { const t = ct + k * D; if (t > last) break; if (t >= at) cues.push([Math.min(duration, offset + (t - at) / sp), EFT_SOUND[name], name]); if (D <= 0) break; }
      }
      offset += Math.max(0, until - at) / sp;
    }
    return cues.sort((a, b) => a[0] - b[0]);
  }
  if (!steps?.length) {
    // AI and procedural hands only have a total duration.
    if (['M3','MOSIN','KS23M'].includes(def.model || def.motion) || /^InternalMagazine$/.test(def.reloadMode || '')) {
      for (let i = 0; i < rounds; i++) cues.push([duration * .88 * (i + .65) / rounds, 'round']);
    } else {
      cues.push([duration * .21,'magOut'], [duration * .64,'magIn']);
    }
    if (empty) cues.push([duration * .91,'close']);
    return cues;
  }
  const type = info?.reload?.type, layers = info?.layers;
  const hasFirst = steps.some(x => x.name === 'reload_first'), own = {};
  for (const r of Object.values(gun?.routes || {})) for (const s of r.steps) if (s.snd) own[s.n === 'reload_end_idle' ? 'action_end' : s.n] = s.snd;
  let offset = 0;
  for (const { name } of steps) {
    const seconds = anim.dur(name);
    const mark = (k, sound) => cues.push([offset + seconds * k, sound]);
    if (own[name]) { for (const [t, n] of own[name]) if (t <= seconds) cues.push([offset + t, EFT_SOUND[n], n]); offset += seconds; continue; }
    switch (name) {
      case 'reload_start':
        mark(.46, type === 3 ? 'pull' : 'handle');
        break;
      case 'empty_reload_start':
        if (type === 1 && !hasFirst) {
          mark(.2,'pull'); mark(.48,'round'); mark(.76,'close');
        } else mark(.45,'handle');
        break;
      case 'reload_first':
        mark(.4,'round'); mark(layers?.release ?? .76,'close');
        break;
      case 'mag_out_0':
        mark(.28,'unlock'); mark(.47,'magOut'); mark(layers?.hide ?? .85,'handle');
        break;
      case 'mag_in_0':
        if (type === 1 || type === 3) mark(.62,'round');
        else { mark(layers?.show ?? .16,'handle'); mark(.68,'magIn'); }
        break;
      case 'reload_charge_0':
      case 'rechamber':
        mark(.33,'pull'); mark(.64,'close');
        break;
      case 'reload_catch_0':
        mark(layers?.release ?? .35,'close');
        break;
      case 'action_end':
        mark(.38, type === 3 ? 'close' : 'handle');
        break;
    }
    offset += seconds;
  }
  return cues;
}

const actions = {
  rechamber: [[.23,'pull'],[.66,'close']],
  switch_hands_in: [[.22,'handle']],
  switch_hands_out: [[.26,'handle']],
  check_0: [[.18,'unlock'],[.28,'magOut'],[.76,'magIn']],
  check_chamber: [[.32,'pull'],[.66,'close']],
  look: [[.12,'handle'],[.58,'handle']],
};

// 第一人称动作 (拔枪 / 收枪 / 检视 / 查弹匣 / 查枪膛 / 切模式 / 开火后拉栓泵动 / 排除故障) 的声音, 每帧调一次: 跟着动作片段自己走到的时刻放, 动作加速、打断都不用另算。
// 时刻在 EFT 路线的 snd 里 (fpanim.json); 一步正常放完后, 过渡里剩下的也放 (同 reloadCues)。换弹另走 reloadCues; 扣空和进故障那一下 raid.js 自己放, 这里跳过。
// lite: 动作用 Lite 的枪 (AA-12) 给离线端同一套动作的路线, 按操作名对
const LITE_OP = { switch_hands_in: 'draw', switch_hands_out: 'holster', look: 'look', check_0: 'check', check_chamber: 'chamber' };   // 切模式不在内: raid.js 按下时已经放了一声
const OWN = ['fire_dry', 'malf1', 'malf2', 'malf3', 'malf4', 'malf5'];
export function animCues(anim, audio, def, lite) {
  const A = anim.act, live = anim.cueing ||= [];
  function enqueue(step) {
    anim.cued = step.track;
    const x = step.seq[step.i], shot = anim.gun?.actions?.fire?.steps[0];
    const snd = x.snd || (x.name === shot?.n ? shot.snd : lite?.actions[LITE_OP[x.name]]?.steps[0]?.snd);
    if (snd && !OWN.some(n => anim.alias?.[n]?.steps.includes(x))) {
      const fade = step.seq[step.i + 1] ? step.seq[step.i + 1].fade ?? .08 : step.exit;
      live.push({ track: step.track, until: step.end, last: step.end + fade * (step.track.speed || 1), snd: snd.filter(e => e[0] >= (x.at || 0)), i: 0 });
    }
  }
  if (anim.passed?.length) { for (const step of anim.passed) enqueue(step); anim.passed.length = 0; }
  if (A?.track && A.tag !== 'reload' && anim.cued !== A.track) enqueue(A);
  if (!anim.gun && !lite && A?.track && A.tag !== 'reload') actionCues(A.track, audio, def);   // 没有路线的: 旧的粗略时刻
  for (let k = 0; k < live.length; k++) {
    const c = live[k], t = c.track.t, on = A?.track === c.track;
    if (on || t >= c.until - 1e-6) while (c.i < c.snd.length && c.snd[c.i][0] <= Math.min(t, c.last)) { const n = c.snd[c.i++][1]; audio.mechanism(EFT_SOUND[n], def, undefined, undefined, undefined, n); }
    if (c.i >= c.snd.length || t >= c.last || !on && (t < c.until - 1e-6 || !anim.tracks.includes(c.track))) live.splice(k--, 1);
  }
}

// 没有原版动作时按进度放粗略的几下。Tracks are unique per action, including repeated clips with the same name.
export function actionCues(track, audio, def) {
  const cues = actions[track.name];
  if (!cues) return;
  const progress = track.t / (track.c?.dur ?? track.dur);
  let i = track.soundIndex || 0;
  while (i < cues.length && progress >= cues[i][0]) {
    audio.mechanism(cues[i++][1], def);
  }
  track.soundIndex = i;
}
