// A window API and the dedicated-worker API can differ. When present, hold
// the original v2 name too, so a still-open native-only release sees the lock.
// This worker receives only a lock mode, never credentials or save data.
self.onmessage = async e => {
  self.onmessage=null;
  try {
    const mode=e.data==='exclusive'?'exclusive':'shared';
    await navigator.locks.request('sdc-play-v2',{mode,ifAvailable:true},lock=>{
      if (!lock) { self.postMessage('busy'); return; }
      return new Promise(done=>{
        self.onmessage=()=>done();
        self.postMessage('held');
      });
    });
  } catch { self.postMessage('unsupported'); }
  self.close();
};
