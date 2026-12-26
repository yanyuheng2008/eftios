// At most two active jobs, off the render thread.
import {deflate} from './cacheCodec.js';
self.onmessage=async ({data:{id,bytes}})=>{
  try {
    const out=await deflate(bytes);
    self.postMessage({id,out},out?[out]:[]);
  } catch { self.postMessage({id,error:true}); }
};
