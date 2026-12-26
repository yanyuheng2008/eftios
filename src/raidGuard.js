import { acquire, SIGNAL, signal, busy, shutDown, disconnectedPage, confirmClosed, storageProblem } from './raidLease.js';
const web = typeof window !== 'undefined' && typeof document !== 'undefined';
let owner, notice, retired=false, claiming=false;
export const restricted = () => !!notice || retired || disconnectedPage();
export const ownsRaid = () => !!owner && !fenced();
export const raidPath = () => owner?.path || null;
export function fenced() {
  if (!web) return false;
  if (restricted()) return true;
  try { return owner ? !owner.valid() : !!signal(); } catch { return true; }
}
function show(err) {
  if (notice || retired || !web) return;
  const el=notice=document.createElement('dialog');
  el.id=err.code==='active_raid'?'raid-occupied':'raid-storage';
  el.style.cssText='position:fixed;inset:0;margin:auto;width:min(85vw,430px);height:fit-content;max-height:90vh;overflow:auto;padding:24px;background:#1b1d1c;color:#eee;border:1px solid #8c8064;font:17px/1.6 sans-serif;z-index:2147483647;pointer-events:auto';
  const p=document.createElement('p');
  p.textContent=err.message;el.append(p);
  function button(text,click) {
    const b=document.createElement('button');
    b.type='button';b.textContent=text;b.onclick=click;
    b.style.cssText='padding:10px 18px;margin:16px 5px 0 0;color:#161714;background:#ddcea8;pointer-events:auto';
    el.append(b);
  }
  button('重新检查',()=>location.reload());
  if (err.uncertain) {
    p.textContent='当前环境无法判断原页面是否已经关闭。请先回原页继续，勿在战局中接管。';
    button('原页面已关闭',()=>{
      if (!confirm('确认已关闭其他游戏页面？仍在进行的战局会按离开处理。')) return;
      confirmClosed(err.uncertain);location.reload();
    });
  }
  el.oncancel=e=>e.preventDefault();document.body.append(el);
  try { el.showModal(); } catch {
    el.setAttribute('open','');el.setAttribute('role','alertdialog');
    el.style.display='block';el.style.boxShadow='0 0 0 200vmax #000b';
    for(const s of document.body.children) if(s!==el) { s.inert=true;s.style.pointerEvents='none'; }
  }
}
export function storageFailure(e) {
  const error=storageProblem(e);
  error.message='出战记录未能写入，本次没有开始战局。'+error.message;
  show(error);
}
// A quota failure at the end must NOT send the player to a lobby or trigger
// another model settlement. Keep the owner until the exact same profile saves.
export function retrySettlement(save,complete) {
  const box=document.createElement('dialog'),button=document.createElement('button');
  box.id='raid-retry';
  box.style.cssText='position:fixed;inset:0;margin:auto;max-width:85vw;height:fit-content;padding:20px;background:#242421;color:white;z-index:2147483646;pointer-events:auto';
  box.textContent='本局已结算，还没存好。请不要关页或刷新。请释放设备空间、允许本站保存数据，然后重试。请勿清除本站数据。';
  button.type='button';button.textContent='重新保存本局';button.style.cssText='display:block;padding:14px;color:black;background:#ddcea8;pointer-events:auto';
  box.oncancel=e=>e.preventDefault();box.append(button);document.body.append(box);
  try { box.showModal(); } catch { box.setAttribute('open','');box.style.display='block'; }
  button.onclick=()=>{
    if (!ownsRaid() || !save()) return;
    button.disabled=true;box.remove();complete();
  };
}
export async function withAccess(fn) {
  if (!web) return fn();
  if (restricted()) throw busy();
  if (owner && ownsRaid()) return fn();
  let lease;
  try { lease=await acquire(false); }
  catch(e) { show(e); throw e; }
  try {
    if (restricted() || !lease.valid()) throw busy();
    return await fn();
  } finally { lease.close(); }
}
export async function claimRaid() {
  if (owner || claiming || restricted()) return false;
  claiming=true;
  try {
    const lease=await acquire(true);
    if (restricted() || !lease.valid()) { lease.close();return false; }
    owner=lease;
    return true;
  } catch (e) { show(e);return false; }
  finally { claiming=false; }
}
export function freeRaid() {
  const lease=owner;owner=null;lease?.close();
}
if (web) {
  function recheck() {
    if (retired || notice || claiming) return;
    if (owner && !ownsRaid()) {
      show(Object.assign(busy(),{message:'页面已失去本局的存档权限，已停止写入。请回到原页面，或重新检查进度。'}));
    } else if (!owner) {
      try { if (signal()) void withAccess(()=>{}).catch(()=>{}); } catch(e) { storageFailure(e); }
    }
  }
  addEventListener('storage',e=>{ if (e.key===SIGNAL||e.key===null) recheck(); });
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) recheck();});
  document.addEventListener('resume',recheck);
  // Neither a hidden nor a frozen page is equivalent to a closed renderer.
  addEventListener('pagehide',()=>{retired=true;freeRaid();shutDown();});
  addEventListener('pageshow',e=>{if(e.persisted||retired) location.reload();else recheck();});
}
