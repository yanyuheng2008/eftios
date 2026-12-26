// On-disk representation only. Keep the manifest and every network response in
// its original form. No texture transcoding or resampling. Cache one complete
// deflate stream only if the device can also read it and the saving is useful.
const MIN_BYTES=32*1024, MAX_BYTES=80*1024*1024;
export function candidate(path,size) {
  return size>=MIN_BYTES && size<=MAX_BYTES && /\.(?:bin|json|skb|fpa|dxt|astc|txa)$/i.test(path);
}
export const packed = e => e.disk>0 && e.disk<e.size;
export function entry(e,n) {
  return {fp:e.fp,size:e.size,...(n?{disk:n}:{})};
}
export function usable() {
  return typeof CompressionStream==='function' && typeof DecompressionStream==='function';
}
export async function deflate(data) {
  if(!usable()||data.byteLength<MIN_BYTES||data.byteLength>MAX_BYTES)return null;
  const head=new Uint8Array(data,0,2);
  if(head[0]===31&&head[1]===139)return null;
  const stream=new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  const out=await new Response(stream).arrayBuffer();
  return out.byteLength+64<data.byteLength*.94?out:null;
}
// The reader also verifies the checksum in the native decoder. Truncated or
// invalid entries are a cache miss, never passed to the mesh/texture loaders.
export async function inflate(stream,e) {
  if(!packed(e)||e.size>MAX_BYTES||!stream||typeof DecompressionStream!=='function')return null;
  try {
    const rd=stream.pipeThrough(new DecompressionStream('deflate')).getReader();
    const buf=new Uint8Array(e.size);let n=0;
    for(;;){
      const {value,done}=await rd.read();
      if(done)return n===e.size?buf.buffer:null;
      if(n+value.byteLength>buf.length){await rd.cancel();return null;}
      buf.set(value,n);n+=value.byteLength;
    }
  }catch{return null;}
}
