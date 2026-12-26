// Streets-only Cardinal event graph. Source: export_streets_mechs.py / level415.
// HandlerGOState has two event strings and one GO, unlike HandlerGameObjectState.
// The painting's original render and collision instances move together; no wall is removed.
import * as THREE from '../lib/three.module.js';
import { Switches, SHUT, OPEN } from './switches.js';
import { boxAt } from './hazards.js';

const BUSY = 8;
const smooth = k => k * k * (3 - 2 * k);

export class Streets extends Switches {
  constructor(data, world = null, doors = null) {
    super({ nodes: data.nodes, alarms: [], doors: {}, readers: [], exits: [] }, world, doors);
    this.data = data; this.world = world; this.lib = doors; this.raid = null;
    this.time = 0; this.log = []; this.subs = new Map(); this.collision = new Map();
    this.handlesFlare = true; this.flareImmune = new WeakSet();
    this.zones = (data.zones || []).map(z => ({ ...z, inside: false, fired: false }));
    for (const n of this.nodes) { n.enabled = n.active !== false; n.op = 0; }
    const on = (ev, run) => { if (!ev) return; const a = this.subs.get(ev) || []; a.push(run); this.subs.set(ev, a); };
    for (const s of data.states || []) {
      on(s.on, () => { this.nodes[s.node].enabled = true; });
      on(s.off, () => { this.nodes[s.node].enabled = false; });
    }
    for (const r of data.requirements || []) on(r.on, () => {
      // ItemTriggerRequirement only carries a template ID. This is a presence test,
      // not a Door KeyId interaction; no charge or invented item consumption.
      this.emit(r.items.every(id => !!this.raid?.keyItem?.(id)) ? r.success : r.failed);
    });
    for (const r of data.unlock || []) on(r.on, () => {
      if (r.action !== 1) throw new Error(`Unsupported Streets interaction ${r.action}`);
      const door = this.lib?.list?.find(d => d.id === r.door);
      if (door) door.locked = false; // Source unlock action does not open the safe door.
    });
    for (const r of data.notifications || []) on(r.on, () => this.say?.(r.text));
  }
  get map() { return this.lib?.nav?.map || this.raid?.map || null; }
  begin(raid) { this.raid = raid; this.say = t => raid.hud?.info?.notify?.(t); }
  reset(audio = this.audio) {
    super.reset(audio); this.time = 0; this.log.length = 0;
    for (const n of this.nodes) { n.enabled = n.active !== false; n.op = 0; this.pose(n, 0); }
    for (const z of this.zones) { z.inside = false; z.fired = false; }
    this.raid = null;
    this.flareImmune = new WeakSet();
  }
  // The ordinary native detector uses Collider.bounds.Contains(shot origin),
  // not the rotated trigger box and not an arbitrary sky-height requirement.
  flareLaunched(color, { origin, player } = {}) {
    const f = this.data.flare, p = player || this.raid?.player;
    if (!f || !origin || !p || ![origin.x, origin.y, origin.z].every(Number.isFinite) || color !== f.currentInventoryColor ||
        (f.excludesSavage && this.raid?.scavMode)) return false;
    const b = f.originBounds;
    if (origin.x < b[0] || origin.y < b[1] || origin.z < b[2] ||
        origin.x > b[3] || origin.y > b[4] || origin.z > b[5]) return false;
    if (!this.flareImmune.has(p)) {
      this.flareImmune.add(p);
      this.say?.('信号已发出，克里莫夫街狙击手已确认');
      this.log.push({ t: this.time, event: 'source-flare-immunity', collector: f.collector });
    }
    return true;
  }
  sniperImmune(zone, player) {
    return !!player && this.flareImmune.has(player) && !!this.data.flare?.sniperPaths.includes(zone?.path);
  }
  *usable() { for (const n of this.nodes) if (n.enabled && n.box && n.state === SHUT && !n.op) yield n; }
  use(n) {
    if (this.nodes[n.id] !== n || !n.enabled || !n.box || n.state !== SHUT || n.op) return false;
    n.state = BUSY; n.op = n.dur; this.cue(n); return true;
  }
  emit(ev) {
    if (!ev) return false;
    this.log.push({ t: this.time, ev }); if (this.log.length > 400) this.log.splice(0, 200);
    for (const f of this.subs.get(ev) || []) f();
    return true;
  }
  update(dt, listener, yaw = 0, raid = null) {
    if (raid && raid !== this.raid) this.begin(raid);
    this.listener = listener; this.time += dt;
    const p = this.raid?.player;
    if (p && !p.body?.dead) for (const z of this.zones) {
      const inside = !!boxAt(z.box, p.x, p.y + .9, p.z);
      const enter = inside && !z.inside, leave = !inside && z.inside;
      if (([0, 2].includes(z.kind) && enter) || ([1, 3].includes(z.kind) && leave) ||
          (z.kind === 4 && enter && !z.fired)) { this.emit(z.on); z.fired = true; }
      z.inside = inside;
    }
    for (const n of this.nodes) {
      if (n.op > 0) {
        n.op = Math.max(0, n.op - dt); this.pose(n, 1 - n.op / n.dur);
        if (!n.op) { n.state = OPEN; for (const [state, ev] of n.fire) if (state === OPEN) this.emit(ev); }
      } else if (n.lid) this.pose(n, n.state === OPEN ? 1 : 0); // Also binds late-loaded collision packages.
    }
  }
  // Exact CID→instance bindings are rebuilt by the exporter after collision export.
  // Both source colliders share origin, layer and bounds; nearest-match is ambiguous.
  solids(n) {
    const map = this.map;
    if (!map?.moveCover?.move || !map?.shotCover?.move) return null;
    const cached = this.collision.get(n);
    if (cached?.worlds[0] === map.moveCover && cached?.worlds[1] === map.shotCover) return cached.rows;
    const rows = [];
    for (const b of n.collisionBindings || []) {
      const W = map[b.world], i = b.instance;
      if (!W || i >= W.count || W.ids[i * 38] !== b.model || W.ids[i * 38 + 1] !== b.layer)
        throw new Error(`Stale Cardinal collision binding ${b.world}/${i}`);
      const matrix = Float32Array.from(W.matrixOf(i));
      if (matrix.some((v, k) => Math.abs(v - b.matrix[k]) > .001))
        throw new Error(`Changed Cardinal collision transform ${b.world}/${i}`);
      rows.push({ W, i, matrix });
    }
    this.collision.set(n, { worlds: [map.moveCover, map.shotCover], rows });
    return rows;
  }
  pose(n, k) {
    if (!n.lid) return;
    const lid = this.lids.list.get(n.id);
    if (lid) { lid.k = lid.target = k; this.lids.apply(lid); }
    const cols = this.solids(n); if (!cols?.length) return;
    const c = n.poseCache ||= (() => {
      const pc = new THREE.Vector3(), qc = new THREE.Quaternion(), sc = new THREE.Vector3();
      const po = new THREE.Vector3(), qo = new THREE.Quaternion(), so = new THREE.Vector3();
      new THREE.Matrix4().set(...n.lid.c).decompose(pc, qc, sc);
      new THREE.Matrix4().set(...n.lid.o).decompose(po, qo, so);
      return { pc, qc, sc, po, qo, so, inv: new THREE.Matrix4().set(...n.lid.s).invert() };
    })();
    const f = smooth(k), D = new THREE.Matrix4().compose(
      new THREE.Vector3().lerpVectors(c.pc, c.po, f), new THREE.Quaternion().slerpQuaternions(c.qc, c.qo, f),
      new THREE.Vector3().lerpVectors(c.sc, c.so, f)).multiply(c.inv);
    if (n.collisionK === k && n.collisionWorld === cols) return;
    n.collisionK = k; n.collisionWorld = cols;
    const e = D.elements;
    for (const { W, i, matrix: m } of cols) {
      const out = new Float32Array(12);
      for (let q = 0; q < 12; q += 3) {
        const x = m[q], y = m[q + 1], z = m[q + 2], t = q === 9;
        out[q] = e[0] * x + e[4] * y + e[8] * z + (t ? e[12] : 0);
        out[q + 1] = e[1] * x + e[5] * y + e[9] * z + (t ? e[13] : 0);
        out[q + 2] = e[2] * x + e[6] * y + e[10] * z + (t ? e[14] : 0);
      }
      W.move(i, out);
    }
    this.map.vaultSpots?.clear(); this.map.vaultNarrow?.clear(); this.map.vaultExit?.clear();
  }
}
