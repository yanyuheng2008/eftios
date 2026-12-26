// Original mono one-shots. Render once at a fixed rate, then let Web Audio
// resample the cached buffers. Sound variation must not change gameplay RNG.
const RATE = 32000;
const TAU = 2 * Math.PI;
// Low resonance (Hz), blast bandwidth (Hz), time scale, crack, mechanical clack.
const reports = {
  pistol:    [141, 4300, .68, .86, .21],
  smg:       [128, 3600, .64, .73, .26],
  pdw:       [154, 5200, .62, .94, .17],
  rifle:     [106, 4600, .93, 1.10, .13],
  carbine:   [119, 5600, .84, 1.28, .15],
  ak:        [ 91, 3300, 1.02, .93, .22],
  heavy:     [ 79, 3700, 1.17, 1.16, .17],
  belt:      [ 82, 4100, 1.05, 1.15, .30],
  bolt:      [ 72, 4900, 1.37, 1.32, 0],
  shotgun:   [ 74, 2300, 1.19, .54, .13],
  magnum:    [ 86, 3000, 1.13, 1.03, .08],
  launcher:  [ 62, 1150, 1.05, .23, .22],
  quiet:     [142, 1130, .54, .18, .47],
  quietLong: [105, 1800, .78, .38, .33],
  quietShell:[ 83, 1050, .81, .20, .31],
};

// Only the dedicated viewmodels use the original loadout's audio preset.
// Many unsuppressed weapons borrow MP5SD / M3 animations.
const quietModels = new Set(['AKM','P90','MP7A2','M3','MDR762','SPEAR','ASVAL','MP5SD']);
export function gunProfile(def, assemblies) {
  const parts = def.useOfflineMesh && assemblies?.[def.offlineModel]?.components;
  const quiet = def.suppressed ?? (parts
    ? parts.some(c => c.bundle?.includes('/mods/silencers/'))
    : quietModels.has(def.model));
  const ammo = def.ammo, sub = (def.sub || '').toLowerCase();
  const pistol = sub.startsWith('pistol'), smg = sub.startsWith('smg');
  const shell = ['12g','20g','23'].includes(ammo);
  const bolt = def.boltAction || def.motion === 'DVL10' || def.model === 'MOSIN';
  let name = 'rifle', gain = .77;
  if (ammo === '20x1mm') { name = 'dry'; gain = .19; }
  else if (quiet) {
    name = shell ? 'quietShell' : pistol || smg || ammo === '9x39' ? 'quiet' : 'quietLong';
    gain = name === 'quiet' ? .31 : .42;
  }
  else if (ammo === '40x46') name = 'launcher';
  else if (shell) name = 'shotgun';
  else if (ammo === '127' || ammo === '9x33r') name = 'magnum';
  else if (pistol) { name = 'pistol'; gain = .64; }
  else if (smg) { name = ['46','57'].includes(ammo) ? 'pdw' : 'smg'; gain = .63; }
  else if (bolt || ammo === '338') { name = 'bolt'; gain = .86; }
  else if (sub.startsWith('machine')) name = 'belt';
  else if (['762r','762x51','68'].includes(ammo)) name = 'heavy';
  else if (['762','762x35','366tkm','9x39'].includes(ammo)) name = 'ak';
  else if (ammo === '556' || def.model === 'AKS74U') name = 'carbine';
  let hash = 0;
  for (const c of def.key || name) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0;
  const size = ammo === '338' || ammo === '23' ? .86 : ammo === '9x18' ? 1.12 : 1;
  const rate = size * (.945 + (hash % 111) / 1000);
  return { name, gain, rate, actionRate: rate * (pistol ? 1.18 : shell || bolt ? .88 : 1) };
}

// [offset ms, level, resonance, bandwidth, decay ms, optional scrape attack ms].
const mechanics = {
  dry:      [[0,.72,820,6400,6],[9,1,470,3900,12],[23,.32,1300,5800,5]],
  selector: [[0,.5,640,2800,7],[29,1,1280,7600,8]],
  unlock:   [[0,.76,1000,5800,9],[14,.58,525,2600,12]],
  magOut:   [[0,.78,405,3200,11],[12,.68,176,1750,66,18],[105,.62,435,4700,13]],
  magIn:    [[0,.48,210,1700,49,12],[67,1,195,2400,30],[97,.64,870,6700,9]],
  round:    [[0,.44,640,2400,25,6],[25,.75,1320,6600,10],[62,.68,440,3000,17]],
  pull:     [[0,.73,470,4300,11],[9,.77,215,2900,73,25],[124,.91,635,5700,16]],
  close:    [[0,.64,290,2750,24,4],[18,.97,325,5100,20],[35,.58,1140,7300,12]],
  handle:   [[0,.7,130,950,65,23],[47,.39,305,1400,41],[93,.35,560,2100,13]],
};
// Contact time (ms), first mode (Hz), level and decay (ms). Inharmonic
// resonances separate the spring, magazine body and locking surfaces.
const contacts = {
  dry:      [[9,1160,.68,11],[23,2570,.27,6]],
  selector: [[29,1810,.73,8]],
  unlock:   [[0,2280,.59,7],[14,1540,.45,13]],
  magOut:   [[0,490,.53,18],[105,1070,.48,14]],
  magIn:    [[66,287,.81,29],[97,1260,.59,15],[110,2030,.25,13]],
  round:    [[25,2330,.57,23],[61,1330,.45,16]],
  pull:     [[0,1510,.53,13],[124,843,.77,21]],
  close:    [[18,525,.88,19],[36,1880,.55,21],[68,980,.19,12]],
};
export const actionGain = {
  dry:.29, selector:.23, unlock:.19, magOut:.32, magIn:.39, round:.32, pull:.35, close:.44, handle:.16
};

export function renderGunBuffer(ctx, name, variant = 0) {
  const report = reports[name], length = report ? .62 * report[2] : .30;
  const buffer = ctx.createBuffer(1, Math.ceil(RATE * length), RATE);
  const data = buffer.getChannelData(0);
  let seed = (0x5e2d13 + variant * 9301 + name.charCodeAt(0) * 761 + name.length * 37) >>> 0;
  // Band-limited noise plus a rapidly falling resonant impulse. The noise
  // layers decay independently, keeping the sharp initial transient on phones.
  function burst(at, level, hz, cutoff, decay, attack = .16) {
    const first = Math.round(at * RATE / 1000);
    const end = Math.min(data.length, first + Math.ceil((attack + 7 * decay) * RATE / 1000));
    const lo = 1 - Math.exp(-TAU * cutoff / RATE);
    const hi = 1 - Math.exp(-TAU * hz * .65 / RATE);
    const fall = Math.exp(-1000 / (decay * RATE)), rise = Math.exp(-1000 / (attack * RATE));
    const pitch = TAU * hz / RATE, sweep = Math.exp(-3000 / (decay * RATE));
    let lp = 0, hp = 0, phase = 0, env = 1, start = 1, bend = 1;
    for (let i = first; i < end; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      lp += (seed / 2147483648 - 1 - lp) * lo;
      hp += (lp - hp) * hi;
      phase += pitch * (1 + bend * (report ? 1.6 : .11));
      data[i] += level * env * (1 - start) *
        ((lp - hp) * 1.6 + Math.sin(phase) * (report ? .57 : .26) * env);
      env *= fall; start *= rise; bend *= sweep;
    }
  }
  function strike(at, hz, level, decay) {
    const first = Math.round(at * RATE / 1000);
    const count = Math.min(data.length - first, Math.ceil(decay * 5 * RATE / 1000));
    const fall = Math.exp(-1000 / (decay * RATE)), pitch = TAU * hz / RATE;
    for (let i = 0, amp = level; i < count; i++, amp *= fall) {
      const t = i * pitch;
      data[first + i] += amp * (.65 * Math.sin(t) + .38 * Math.sin(1.69*t) + .27 * Math.sin(2.84*t));
    }
  }
  if (report) {
    const [hz, band, scale, crack, clack] = report;
    burst(0, crack, 890, 9200, 3.7 * scale, .07);
    burst(.32, .98, hz, band, 19 * scale);
    burst(1.6, .77, hz * .78, 645, 38 * scale, 1.2);
    if (clack) {
      burst(32 * scale, clack, 690, 6500, 9);
      strike(35 * scale, 1170 + variant * 60, clack * .72, 11);
    }
    // Early reflections and diffuse tail, with no synthetic loop on release.
    burst(14 * scale, .24, 314, 2600, 13 * scale);
    burst(49 * scale + variant * 5, .2, 191, 1750, 33 * scale, 3);
    burst(33 * scale, .31, 124, 1520, 103 * scale, 23);
    burst(121 * scale, .095, 215, 1070, 83 * scale, 7);
  } else {
    for (const hit of mechanics[name]) burst(...hit);
    for (const contact of contacts[name] || []) strike(...contact);
    if (name === 'pull') {
      for (let i = 0; i < 8; i++) strike(20 + i * 11, 940 - i * 43, .095, 7);
    }
  }
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.tanh(data[i] * 1.25) * Math.min(1, (data.length - i - 1) / 320);
    peak = Math.max(peak, Math.abs(data[i]));
  }
  for (let i = 0; i < data.length; i++) data[i] /= peak;
  return buffer;
}

// Render a short, damped reflection pattern from the dry shot. Reusing the
// result keeps continuous fire to one source per round, even inside buildings.
export function reflectedBuffer(ctx, dry) {
  const input = dry.getChannelData(0);
  const buffer = ctx.createBuffer(1, input.length, RATE);
  const data = buffer.getChannelData(0);
  data.set(input);
  let wall = 0;
  const end = Math.min(input.length - 5504, Math.floor(RATE * .24));
  for (let i = 0; i < end; i++) {
    wall += .46 * (input[i] - wall);
    const v = wall * Math.min(1, (end - i) / 650);
    data[i+480] += .41*v; data[i+832] -= .31*v;
    data[i+1376] += .24*v; data[i+1952] += .19*v;
    data[i+2912] -= .14*v; data[i+4032] += .10*v; data[i+5504] += .065*v;
  }
  return buffer;
}
