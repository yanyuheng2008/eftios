// benchSounds.js - 改装界面的音效, 离线端 resources.assets 原件 (tools/export_modding_sounds.py)。走「界面」音量, 没有音频设备时什么都不做。
const BASE=new URL('../assets/frontend/modding/snd/',import.meta.url), buffers=new Map();
const FILE={open:'menu_modding_open',close:'menu_modding_close',list:'menu_dropdown',pick:'menu_dropdown_select',check:'menu_checkbox',context:'menu_context_menu',inspect:'menu_inspector_window_open',inspectOff:'menu_inspector_window_close',
  vital:'menu_install_mod_vital',func:'menu_install_mod_func',gear:'menu_install_mod_gear',mag:'menu_install_mag',assemble:'menu_weapon_assemble',disassemble:'menu_weapon_disassemble',click:'button_click',over:'button_over'};
const load=(ctx,name)=>{if (!buffers.has(name)) buffers.set(name,fetch(new URL(FILE[name]+'.wav',BASE)).then(r=>r.arrayBuffer()).then(b=>ctx.decodeAudioData(b)).catch(()=>{buffers.delete(name);return null;}));return buffers.get(name);};
export const played=[];   // 最近放过的, 给测试看
export function benchSound(name) {
  played.push(name);if (played.length>40) played.shift();
  const A=globalThis.sdc?.audio, ctx=A?.ctx;if (!ctx || !A.bus?.interface || !A.levels.interface || !FILE[name]) return;
  const at=performance.now();load(ctx,name).then(buf=>{
    if (!buf || performance.now()-at>600) return;   // 第一次载得慢就不补放, 免得对不上动作
    const s=ctx.createBufferSource();s.buffer=buf;s.connect(A.bus.interface);s.start();
  });
}
export function warmBenchSounds() {const ctx=globalThis.sdc?.audio?.ctx;if (ctx) for (const n of Object.keys(FILE)) load(ctx,n);}
