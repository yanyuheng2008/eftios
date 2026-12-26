import {candidate,deflate,entry,usable} from './cacheCodec.js';
const pending=new Map(), queue=[];
let active=0, inUse=0;
const limitBytes=80*1024*1024;
function pump(){
  while(queue.length && active < 2 && inUse+queue[0].size<=limitBytes){
    const job=queue.shift();active++;inUse+=job.size;job.run();
  }
}
const acquire=size=>new Promise(run=>{queue.push({size,run});pump();});
function release(size){active--;inUse-=size;pump();}
const fighting=()=>{const g=globalThis.sdc;return !!(g?.raid&&!g.raid.paused&&!g.busy);};
let worker=null,unavailable=false,next=0,idle;
function stop(){
  clearTimeout(idle);
  const w=worker;worker=null;
  if(w){w.onmessage=w.onerror=w.onmessageerror=null;w.terminate();}
}
function broken(){
  unavailable=true;stop();
  for(const p of pending.values()){clearTimeout(p.alarm);p.done(undefined);}
  pending.clear();
}
function open(){
  worker=new Worker(new URL('./cacheZipWorker.js',import.meta.url),{type:'module'});
  worker.onmessage=({data:m})=>{
    const p=pending.get(m.id);if(!p)return;
    clearTimeout(p.alarm);pending.delete(m.id);p.done(m.error?undefined:m.out);
    if(!pending.size)idle=setTimeout(stop,12000);
  };
  worker.onerror=e=>{e.preventDefault?.();broken();};
  worker.onmessageerror=broken;
}
function viaWorker(bytes) {
  return new Promise(done=>{
    try{
      clearTimeout(idle);
      if(!worker)open();
      const id=++next,alarm=setTimeout(broken,25000);
      pending.set(id,{done,alarm});
      // The caller immediately consumes the same bytes; never detach them.
      worker.postMessage({id,bytes});
    }catch{broken();done(undefined);}
  });
}
export function canShrink(path,e){
  return !e.disk && candidate(path,e.size) && usable();
}
export async function forDisk(path,e,data){
  const raw={meta:entry(e),data};
  // Never add compression work while fighting. This also gives legacy entries
  // a later opportunity to be compacted from the cache tab without downloading.
  if(!canShrink(path,e)||data.byteLength!==e.size||fighting())return raw;
  await acquire(e.size);
  try{
    if(fighting())return raw;
    let out;
    if(globalThis.Worker&&!unavailable)out=await viaWorker(data);
    // Workers may fail on the first job. Retry only outside active gameplay.
    if(out===undefined){
      if(fighting())return raw;
      out=await deflate(data);
    }
    return {meta:entry(e,out?.byteLength||e.size),data:out||data};
  }catch{return raw;}
  finally{release(e.size);}
}
