// Strict byte loader for the Terminal source-content slice. Hashes are checked
// before decompression, so a valid-looking replacement cannot pass provenance.
export async function terminalBytes(url, sha256) {
  const response=await fetch(url);
  if(!response.ok)throw Error('Terminal asset '+response.status+': '+url);
  const bytes=await response.arrayBuffer();
  if(sha256) {
    const actual=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    if(actual!==sha256)throw Error('Terminal source asset changed: '+url);
  }
  return bytes;
}

export async function terminalInflate(bytes) {
  const u=new Uint8Array(bytes);
  return u[0]===31&&u[1]===139
    ?new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer():bytes;
}

export async function terminalJSON(url,sha256) {
  return JSON.parse(new TextDecoder().decode(await terminalInflate(await terminalBytes(url,sha256))));
}
