// Local Icebreaker source contracts. Pure logic: no generated rules, server
// passcodes, synthetic NPC schedules, rendering, or hidden automatic payment.
export const ICEBREAKER_SCHEMA = 1;

export function insideIcebreakerBox(box, p) {
  if (!Array.isArray(box) || box.length !== 12 || !p) return false;
  const d = [p.x - box[0], p.y - box[1], p.z - box[2]];
  for (let i = 3; i < 12; i += 3) {
    const length2 = box[i] ** 2 + box[i + 1] ** 2 + box[i + 2] ** 2;
    if (!(length2 > 0) || Math.abs(d[0] * box[i] + d[1] * box[i + 1] + d[2] * box[i + 2]) > length2) return false;
  }
  return true;
}

export function validateIcebreakerConfig(data) {
  if (data?.version !== ICEBREAKER_SCHEMA || data.map !== 'icebreaker') throw new Error('Icebreaker source schema mismatch');
  const h = data.helicopter;
  if (!h || h.initial.event !== h.initialStatus.event || h.rally.event !== h.allowed.event ||
      h.flare.event !== h.call.event || h.conjunction.events.length !== 2 ||
      !h.conjunction.events.includes(h.allowed.success) || !h.conjunction.events.includes(h.call.success) ||
      h.departureDelay.event !== h.conjunction.output || h.landingDelay.event !== h.conjunction.output ||
      h.activate.event !== h.departureDelay.output || h.initialStatus.target.join() !== h.activate.target.join()) {
    throw new Error('Icebreaker event graph mismatch');
  }
  if (!(h.departureDelay.seconds >= 0) || !(h.landingDelay.seconds >= 0) || !(h.exit.seconds > 0) ||
      !(h.exit.payment.count > 0) || typeof h.exit.payment.item !== 'string') throw new Error('Icebreaker invalid timings/payment');
  const n=h.notification;
  if(!n || n.box?.length!==12 || n.enter.triggerType!==0 || n.leave.triggerType!==3 ||
     n.enable.event!==h.allowed.success || n.disable.event!==h.conjunction.output ||
     n.flareEnable.event!==n.enter.event || n.flareDisable.event!==n.leave.event ||
     n.initialActive!==false || h.flare.sourceActive!==false)throw new Error('Icebreaker notification graph mismatch');
  for (const t of data.terminals) if (!t.id || !t.door || !Number.isSafeInteger(t.mono)) throw new Error('Icebreaker invalid terminal');
  return true;
}

// Callers provide actual player/door interaction and a separately sourced
// configuration. Missing passcodes deliberately have no permissive fallback.
export class IcebreakerLogic {
  constructor(data, host = {}, rng = Math.random) {
    validateIcebreakerConfig(data);
    this.data = data; this.host = host; this.rng=rng; this.passcodes = null;
    if(data.passcodes)this.configurePasscodes(data.passcodes);
    this.reset();
  }
  reset() {
    const previous=this.raidPasscodes||{};
    this.raidPasscodes={};
    for(const p of this.data.pinboards||[]) {
      const u=this.rng();if(!Number.isFinite(u)||u<0||u>=1)throw new RangeError('Invalid passcode RNG');
      // Explicit compatibility policy: do not repeat the previous raid's value.
      // Map a uniform 0..9998 draw around that excluded integer (no retry loop).
      const old=previous[p.id],n=old===undefined?Math.floor(u*10000):Math.floor(u*9999);
      this.raidPasscodes[p.id]=String(old!==undefined&&n>=Number(old)?n+1:n).padStart(4,'0');
    }
    this.time = 0; this.sequence = 0; this.queue = []; this.events = [];
    this.signals = new Set(); this.rallied = false; this.called = false;
    this.flareActive = this.data.helicopter.flare.sourceActive;
    this.notificationActive=this.data.helicopter.notification.initialActive;
    this.notificationMembers=new Set();this.flareAttempts=[];
    this.status = this.data.helicopter.initialStatus.status;
    this.record(this.data.helicopter.initial.event);
    this.host.exfilStatus?.(this.status);
  }
  record(name) {
    const e = { name, time: this.time };
    this.events.push(e); this.host.event?.(e); return e;
  }
  setFlareObjectActive(active) {
    if (typeof active !== 'boolean') throw new TypeError('Source object state must be boolean');
    this.flareActive = active;
  }
  notificationParticipants(participants){
    const n=this.data.helicopter.notification;
    if(!this.notificationActive){this.notificationMembers.clear();return;}
    const next=new Set((participants||[]).filter(p=>p.alive!==false && (n.includeBots || !p.bot) && insideIcebreakerBox(n.box,p)).map(p=>p.id??p));
    // Source type 0 emits on each new entity, not each collider. Type 3
    // emits only when the final participant's collider count reaches zero.
    for(const id of next)if(!this.notificationMembers.has(id)){
      this.record(n.enter.event);this.setFlareObjectActive(!!n.flareEnable.flags[0]);
    }
    if(this.notificationMembers.size && !next.size){this.record(n.leave.event);this.setFlareObjectActive(!!n.flareDisable.flags[0]);}
    this.notificationMembers=next;
  }
  rally(players) {
    if (this.rallied || !Array.isArray(players) || !players.length) return false;
    // Source rally: all live human participants must be in the source box.
    // The single-player host supplies its one human, never nearby NPCs.
    if (!players.every(p => p.alive !== false && insideIcebreakerBox(this.data.helicopter.rally.box, p))) return false;
    this.rallied = true;
    this.record(this.data.helicopter.rally.event);
    this.signal(this.data.helicopter.allowed.success);
    return true;
  }
  flare(color,context={}) {
    const h = this.data.helicopter;
    // Native evidence establishes the participant-controlled RSP activation and
    // colour check, not an independent muzzle-position test. Keep launch origin
    // as observation only; a muzzle beyond the zone edge adds no invented veto.
    const origin=context.origin;
    this.flareAttempts.push({time:this.time,color,origin:origin?{x:origin.x,y:origin.y,z:origin.z}:null,
      notificationActive:this.notificationActive,flareActive:this.flareActive,participants:this.notificationMembers.size});
    if (color !== h.flare.flareColor || !this.flareActive || !this.notificationActive || this.called) return false;
    this.record(h.flare.event);
    if (this.flareActive !== h.call.requiredState) return false;
    this.signal(h.call.success); return true;
  }
  signal(event) {
    const h = this.data.helicopter;
    this.signals.add(event); this.record(event);
    if(event===h.notification.enable.event)this.notificationActive=!!h.notification.enable.flags[0];
    if (!this.called && h.conjunction.events.every(e => this.signals.has(e))) {
      this.called = true; this.record(h.conjunction.output);
      this.notificationActive=!!h.notification.disable.flags[0];this.notificationMembers.clear();
      for (const d of [h.landingDelay,h.departureDelay]) this.queue.push({ at: this.time+d.seconds, order:this.sequence++, name:d.output });
      this.queue.sort((a,b)=>a.at-b.at || a.order-b.order);
    }
  }
  update(dt) {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('Invalid Icebreaker delta');
    const end = this.time + dt;
    while (this.queue.length && this.queue[0].at <= end) {
      const e=this.queue.shift(); this.time=e.at; this.record(e.name);
      if (e.name===this.data.helicopter.activate.event) {
        this.status=this.data.helicopter.activate.status; this.host.exfilStatus?.(this.status);
      }
    }
    this.time=end;
  }
  get helicopterReady() { return this.status === this.data.helicopter.activate.status; }
  configurePasscodes(config) {
    if (config == null) { this.passcodes=null; return; }
    if (typeof config.source !== 'string' || !config.source.trim() || !config.values || typeof config.values !== 'object' || Array.isArray(config.values)) throw new TypeError('Passcode configuration requires an explicit source and values');
    const ids=new Set(this.data.terminals.map(t=>t.id)), values={};
    for(const [id,code] of Object.entries(config.values)) {
      if (!ids.has(id) || typeof code !== 'string' || !code.length) throw new TypeError('Unknown terminal or invalid passcode');
      values[id]=code;
    }
    this.passcodes=Object.freeze({source:config.source,values:Object.freeze(values)});
  }
  terminalStatus(mono) {
    const t=this.data.terminals.find(t=>t.mono===mono);
    if(!t) return {ok:false,reason:'unknown-terminal'};
    if(!Object.hasOwn(this.passcodes?.values || {},t.id)&&!Object.hasOwn(this.raidPasscodes,t.id)) return {ok:false,reason:'missing-source-passcode',terminal:t};
    return {ok:true,terminal:t};
  }
  submitPasscode(mono, code, interaction) {
    const check=this.terminalStatus(mono);
    if(!check.ok) return check;
    const t=check.terminal;
    if(this.host.canInteract?.(t,interaction)!==true) return {ok:false,reason:'not-interactable'};
    const expected=Object.hasOwn(this.passcodes?.values||{},t.id)?this.passcodes.values[t.id]:this.raidPasscodes[t.id];
    if(typeof code!=='string' || code!==expected) return {ok:false,reason:'incorrect-passcode'};
    if(this.host.unlockDoor?.(t.door,t)!==true) return {ok:false,reason:'missing-target-door'};
    // Door state events belong to the real door onOpen callback, not merely
    // to successful code entry. Quest completion is not fabricated here.
    return {ok:true,door:t.door};
  }
  dispose() { this.queue.length=0; this.host={}; }
}
