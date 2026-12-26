// Posed glove clearance. Coordinates inside the solver are millimetres in gun space.
// Three orthographic depth intervals per rigid part (not a box around the whole gun).
// The magazine, bolt and slide carry their fields with their actual skin matrices.
function depthField(step=3) {
  const field={step,inv:1/step};
  let xy,yz,zx,X,Y,Z,x0,y0,z0;
  field.reset=(a,b,c,d,e,f)=>{
    x0=a-3*step;y0=b-3*step;z0=c-3*step;
    X=Math.ceil((d-a)/step)+7;Y=Math.ceil((e-b)/step)+7;Z=Math.ceil((f-c)/step)+7;
    if(X*Y+Y*Z+Z*X>1500000)return false;
    const arrays=(v,n)=>{
      if(!v||v.length<n*2)v=new Float32Array(n*2+4096);
      v.fill(-1e8,0,n*2);return v;
    };
    xy=arrays(xy,X*Y);yz=arrays(yz,Y*Z);zx=arrays(zx,Z*X);
    field.bounds=[a-6,b-6,c-6,d+6,e+6,f+6];return true;
  };
  function span(m,i,t){
    if(-t>m[i])m[i]=-t;if(t>m[i+1])m[i+1]=t;
  }
  function put(m,n,x,y,t){
    const i=2*(y*n+x),s=n+n;
    span(m,i,t);span(m,i-2,t);span(m,i+2,t);
    span(m,i-s,t);span(m,i-2-s,t);span(m,i+2-s,t);
    span(m,i+s,t);span(m,i-2+s,t);span(m,i+2+s,t);
  }
  field.point=(x,y,z)=>{
    const a=(x-x0)/step|0,b=(y-y0)/step|0,c=(z-z0)/step|0;
    put(xy,X,a,b,z);put(yz,Y,b,c,x);put(zx,Z,c,a,y);
  };
  field.inside=(x,y,z,pad)=>{
    const i=(x-x0)/step|0,j=(y-y0)/step|0,k=(z-z0)/step|0;
    if(i<0||i>=X||j<0||j>=Y||k<0||k>=Z)return false;
    const a=(k*Y+j)*2,b=(i*Z+k)*2,c=(j*X+i)*2;
    return x+yz[a]>=-pad&&x-yz[a+1]<=pad&&y+zx[b]>=-pad&&y-zx[b+1]<=pad&&z+xy[c]>=-pad&&z-xy[c+1]<=pad;
  };
  field.exit=(x,y,z,pad,dirX,dirY,dirZ,scale)=>{
    const i=(x-x0)/step|0,j=(y-y0)/step|0,k=(z-z0)/step|0;
    const a=(k*Y+j)*2,b=(i*Z+k)*2,c=(j*X+i)*2;
    // Prefer the glove's inward normal. A grazing surface or a crease
    // may instead need the closest unobstructed side of the obstacle.
    let value=scale,axis=0,dist=0;
    const l=x+yz[a]+pad,r=yz[a+1]-x+pad,u=y+zx[b]+pad,v=zx[b+1]-y+pad,m=z+xy[c]+pad,n=xy[c+1]-z+pad;
    let t=l+5*(1+dirX);if(t<value){axis=1;dist=-l;value=t}
    t=r+5*(1-dirX);if(t<value){axis=1;dist=r;value=t}
    t=u+5*(1+dirY);if(t<value){axis=2;dist=-u;value=t}
    t=v+5*(1-dirY);if(t<value){axis=2;dist=v;value=t}
    t=m+5*(1+dirZ);if(t<value){axis=3;dist=-m;value=t}
    t=n+5*(1-dirZ);if(t<value){axis=3;dist=n;}
    field.dist=dist;return axis;
  };
  field.snapshot=()=>({xy,yz,zx,X,Y,Z,x0,y0,z0,bounds:field.bounds,k:field.k,step});
  field.restore=data=>{
    ({xy,yz,zx,X,Y,Z,x0,y0,z0}=data);field.bounds=data.bounds;field.k=data.k;return field;
  };
  return field;
}
function weaponFields(gun){
  const {bind:v,idx,tri}=gun,sets=[];
  for(let j=0;j<tri.length;j+=3){
    const k=idx[tri[j]*4];(sets[k]||=[]).push(tri[j]*3,tri[j+1]*3,tri[j+2]*3);
  }
  const fields=[];
  for(let k=0;k<sets.length;k++){
    const f=sets[k];if(!f)continue;
    let a=1e9,b=a,c=a,d=-a,e=d,h=d;
    for(const i of f){
      a=Math.min(a,v[i]);d=Math.max(d,v[i]);b=Math.min(b,v[i+1]);e=Math.max(e,v[i+1]);c=Math.min(c,v[i+2]);h=Math.max(h,v[i+2]);
    }
    const D=depthField(2.1);D.k=k;
    if(!D.reset(a*1000,b*1000,c*1000,d*1000,e*1000,h*1000))continue;
    for(let t=0;t<f.length;t+=3){
      const i=f[t],j=f[t+1],l=f[t+2],x=v[i]*1000,y=v[i+1]*1000,z=v[i+2]*1000;
      let u=v[j]*1000-x,w=v[j+1]*1000-y,r=v[j+2]*1000-z,U=v[l]*1000-x,W=v[l+1]*1000-y,R=v[l+2]*1000-z;
      const n=Math.min(192,Math.max(1,Math.ceil(Math.max(Math.abs(u),Math.abs(w),Math.abs(r),Math.abs(U),Math.abs(W),Math.abs(R))/1.85)));
      u/=n;w/=n;r/=n;U/=n;W/=n;R/=n;
      for(let s=0;s<=n;s++)for(let q=0;q<=n-s;q++)D.point(x+s*u+q*U,y+s*w+q*W,z+s*r+q*R);
    }
    fields.push(D);
  }
  return fields;
}
// Weld UV seams only for solving; vertex indices, skin weights and topology stay intact.
function gloveGraph(mesh){
  const v=mesh.bind,t=mesh.tri,n=v.length/3,remap=new Int32Array(n),map=new Map(),adj=[],sides=[[],[]],N=new Float32Array(v.length);
  for(let i=0;i<n;i++){
    const j=i*3,key=v[j]+','+v[j+1]+','+v[j+2];
    if(map.has(key)){remap[i]=map.get(key);continue}
    remap[i]=j;map.set(key,j);adj[i]=new Set();sides[mesh.sides[i]-1].push(j);
  }
  for(let i=0;i<t.length;i+=3){
    const a=remap[t[i]],b=remap[t[i+1]],c=remap[t[i+2]];
    const x=v[b]-v[a],y=v[b+1]-v[a+1],z=v[b+2]-v[a+2],u=v[c]-v[a],w=v[c+1]-v[a+1],q=v[c+2]-v[a+2];
    const nx=z*w-y*q,ny=x*q-z*u,nz=y*u-x*w,m=1/(Math.sqrt(nx*nx+ny*ny+nz*nz)||1);
    for(const j of [a,b,c]){adj[j/3].add(a).add(b).add(c);N[j]+=nx*m;N[j+1]+=ny*m;N[j+2]+=nz*m;}
  }
  const all=sides.flat(),start=new Int32Array(n+1),neighbors=[];
  for(let i=0;i<n;i++){start[i]=neighbors.length;if(adj[i])neighbors.push(...adj[i]);}start[n]=neighbors.length;
  for(let pass=0;pass<3;pass++){
    const m=N.slice();
    for(let i of all){
      let x=0,y=0,z=0;
      for(let p=start[i/3];p<start[i/3+1];p++){const j=neighbors[p];x+=m[j];y+=m[j+1];z+=m[j+2];}
      const r=1/(Math.sqrt(x*x+y*y+z*z)||1);N[i]=x*r;N[i+1]=y*r;N[i+2]=z*r;
    }
  }
  return {remap,start,neighbors:Int32Array.from(neighbors),sides:sides.map(a=>Int32Array.from(a)),N};
}
const identityField=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
function makeClearance(h,gun,prepared=null){
 const graph=prepared?.graph||gloveGraph(h),fields=prepared?prepared.fields.map(o=>depthField(o.step).restore(o)):weaponFields(gun),other=depthField(4);
 const {idx,w}=h,{remap,start,neighbors,sides,N}=graph,n=h.bind.length;
 const trigger=new Uint8Array(n/3);
 const tip=[],base=[],leftIndex=[],grip=[],palm=[],wrist=[];
 const short=fields.reduce((x,d)=>Math.max(x,d.bounds[3]-d.bounds[0]),0)<270;
 // A wide drum can occupy the entire space of the support forearm.
 const drum=fields.find(d=>{const [a,b,c,e,f,g]=d.bounds;return g-c>180&&c<-80&&g>80&&e-a<180&&f-b>155;});
 const sideBox=fields.some(d=>{const [a,b,c,e,f,g]=d.bounds;return g-c>130&&g<0&&e-a<150&&f-b>145;});
 const weights=new Float32Array(n/3),curl=new Float32Array(n/3);
 const uncurl=h.names.map(x=>/LDigit[2345]3$/.test(x)?1:/LDigit[2345]2$/.test(x)?.66:/LDigit[2345]1$/.test(x)?.21:0);
 const lift=h.names.map(x=>/HumanL(Palm|Digit)/.test(x)?1:x.endsWith('LForearm3')?.7:x.endsWith('LForearm2')?.3:0);
 const swing=h.names.map(x=>x.endsWith('LForearm3')?1:x.endsWith('LForearm2')?.82:x.endsWith('LForearm1')?.35:x.endsWith('LPalm')?.72:0);
 for(let j=0;j<remap.length;j++){
   if(remap[j]!==j*3)continue;
   const tag=h.groups[j];if(tag==='Base_HumanRDigit23'){tip.push(j*3);trigger[j]=1;}
   if(tag==='Base_HumanRDigit22'){base.push(j*3);trigger[j]=1;}
   if(tag==='Base_HumanLDigit22')leftIndex.push(j*3);
   if(tag==='Base_HumanRPalm')grip.push(j*3);
   if(tag==='Base_HumanLPalm')palm.push(j*3);
   if(tag==='Base_HumanLForearm3')wrist.push(j*3);
   for(let t=j*4;t<j*4+4;t++)if(w[t]){
     weights[j]+=w[t]*(drum?swing:lift)[idx[t]]/255;
     curl[j]+=w[t]*uncurl[idx[t]]/255;
   }
 }
 let extend=0;
 function escapeTrigger(){
   let a=0,b=0;
   for(let j=0;j<tip.length;j++)a+=V[tip[j]];
   for(let j=0;j<base.length;j++)b+=V[base[j]];
   let z=0;for(let j=0;j<tip.length;j++)z+=V[tip[j]+2];
   const k=(a/(tip.length||1)-b/(base.length||1)-5)/9;
   extend=Math.min(1,Math.max(0,k));
   // As the finger uncurls, clear the outside rim before extending forward.
   const shift=extend*Math.max(0,Math.min(19,17-z/(tip.length||1)));
   if(shift>0){
     const row=sides[1];
     for(let j=0;j<row.length;j++){
       const i=row[j],v=i/3*4;let influence=0;
       for(let a=v;a<v+4;a++)if(w[a])influence+=w[a]*bend[idx[a]];
       delta[i+2]=shift*influence/255;
     }
   }
 }
 const V=new Float32Array(n),normal=new Float32Array(n),delta=new Float32Array(n),next=new Float32Array(n),pressure=new Float32Array(n/3),mat=new Float32Array(n*3);
 const bend=Float32Array.from(h.names,n=>n==='Base_HumanRDigit23'?1:n==='Base_HumanRDigit22'?.32:0);
 function skin(H,pos,vs){
 for(let a=0;a<vs.length;a++){
   const i=vs[a],k=i/3*4,j=i*3;
   let A=0,B=0,C=0,D=0,E=0,F=0,L=0,M=0,O=0,X=0,Y=0,Z=0;
   for(let u=k;u<k+4;u++){
    const t=w[u]/255;if(!t)continue;const s=idx[u]*16;
    A+=H[s]*t;B+=H[s+4]*t;C+=H[s+8]*t;X+=H[s+12]*t;
    D+=H[s+1]*t;E+=H[s+5]*t;F+=H[s+9]*t;Y+=H[s+13]*t;
    L+=H[s+2]*t;M+=H[s+6]*t;O+=H[s+10]*t;Z+=H[s+14]*t;
   }
   mat[j]=A;mat[j+1]=B;mat[j+2]=C;mat[j+3]=D;mat[j+4]=E;mat[j+5]=F;mat[j+6]=L;mat[j+7]=M;mat[j+8]=O;
   const x=pos[i],y=pos[i+1],z=pos[i+2],p=N[i],q=N[i+1],r=N[i+2];
   V[i]=(A*x+B*y+C*z+X)*1000;V[i+1]=(D*x+E*y+F*z+Y)*1000;V[i+2]=(L*x+M*y+O*z+Z)*1000;
   normal[i]=A*p+B*q+C*r;normal[i+1]=D*p+E*q+F*r;normal[i+2]=L*p+M*q+O*r;
 }
 }
 function mean(ids,j){let x=0;for(let i=0;i<ids.length;i++)x+=V[ids[i]+j];return x/(ids.length||1);}
 function ease(x){x=Math.min(1,Math.max(x,0));return x*x*(3-2*x);}
 function clearWrist(G,vs){
   let dy=0,dz=0;
   if(drum){
     const i=16*drum.k,[a,b,c,e,f]=drum.bounds;
     const X=mean(wrist,0)-G[i+12]*1000,Y=mean(wrist,1)-G[i+13]*1000,Z=mean(wrist,2)-G[i+14]*1000;
     const x=G[i]*X+G[i+1]*Y+G[i+2]*Z,y=G[i+4]*X+G[i+5]*Y+G[i+6]*Z,z=G[i+8]*X+G[i+9]*Y+G[i+10]*Z;
     // Ease the forearm around the drum, not the whole gun. Release as the
     // magazine turns clear; never attach the arm to an ejected magazine.
     const k=ease((G[i+10]-.6)*2.5)*ease(Math.min(x-a+45,e-x+45,y-b+45,f-y+45)/55)*ease(-z/48);
     dz=-k*Math.min(58,Math.max(0,z-c+29));
   }else if(short&&leftIndex.length&&grip.length){
     // Underhand pistol release: keep the index below the heel of the grip
     // while the support palm is underneath, never during a slide check.
     const x=mean(leftIndex,0)-mean(grip,0),y=mean(leftIndex,1)-mean(grip,1),z=mean(leftIndex,2)-mean(grip,2);
     dy=-ease((mean(grip,1)-mean(palm,1)-65)/38)*ease((68-Math.abs(x-48))/38)*ease((58-Math.abs(z+25))/32)*ease((12-y)/22)*Math.min(25,Math.max(0,y+47));
   }
   // Some top-mounted support grips close fingers down through the receiver.
   // Open the outer joints as a group before projecting individual contacts.
   const front=ease((mean(palm,0)-mean(grip,0)-165)/100);
   const rise=drum?front*ease((mean(palm,1)+20)/40)*ease((mean(leftIndex,1)+10)/34)*ease((75-Math.abs(mean(leftIndex,2)))/42):0;
   const wrap=sideBox?front*ease((-mean(palm,1)-35)/45)*ease((mean(leftIndex,2)+8)/28)*ease((65-mean(leftIndex,2))/25):0;
   if(!dy&&!dz&&!rise&&!wrap)return;
   for(let j=0;j<vs.length;j++){
     const i=vs[j],k=weights[i/3];
     delta[i+1]=k*dy+(rise*12-wrap*4)*curl[i/3];
     delta[i+2]=k*dz+(rise*25+wrap*14)*curl[i/3];
   }
 }
 function handField(){
   let a=1e9,b=a,c=a,d=-a,e=d,f=d;
   const v=sides[1];
   for(let j=0;j<v.length;j++){const i=v[j],x=V[i]+delta[i],y=V[i+1]+delta[i+1],z=V[i+2]+delta[i+2];a=Math.min(x,a);b=Math.min(y,b);c=Math.min(z,c);d=Math.max(x,d);e=Math.max(y,e);f=Math.max(z,f);}
   if(!other.reset(a,b,c,d,e,f))return false;
   for(let j=0;j<v.length;j++){const i=v[j];other.point(V[i]+delta[i],V[i+1]+delta[i+1],V[i+2]+delta[i+2])}
   return true;
 }
 // Conservative broad phase in posed space. Refresh after smoothing. Any
 // correction only expands the block for later parts, never shrinks it.
 const block=48, boxes=new Float64Array(6*Math.ceil(Math.max(sides[0].length,sides[1].length)/block));
 function enclose(vs){
   for(let j=0,m=0;j<vs.length;j+=block,m+=6){
     const end=Math.min(j+block,vs.length);
     let a=Infinity,b=a,c=a,d=-a,e=d,f=d;
     for(let t=j;t<end;t++){
       const i=vs[t],x=V[i]+delta[i],y=V[i+1]+delta[i+1],z=V[i+2]+delta[i+2];
       a=Math.min(a,x);b=Math.min(b,y);c=Math.min(c,z);
       d=Math.max(d,x);e=Math.max(e,y);f=Math.max(f,z);
     }
     boxes[m]=a;boxes[m+1]=b;boxes[m+2]=c;boxes[m+3]=d;boxes[m+4]=e;boxes[m+5]=f;
   }
 }
 function push(D,G,s,vs,pad){
   const [a,b,c,d,e,f]=D.bounds;
   const A=G[s],B=G[s+1],C=G[s+2],E=G[s+4],F=G[s+5],J=G[s+6],L=G[s+8],M=G[s+9],O=G[s+10];
   if(A*A+B*B+C*C<.8)return 0;
   const X=1000*G[s+12],Y=1000*G[s+13],Z=1000*G[s+14];
   let hits=0;
   for(let start=0,m=0;start<vs.length;start+=block,m+=6){
     const hx=(boxes[m+3]-boxes[m])*.5,hy=(boxes[m+4]-boxes[m+1])*.5,hz=(boxes[m+5]-boxes[m+2])*.5;
     const u0=boxes[m]+hx-X,v0=boxes[m+1]+hy-Y,w0=boxes[m+2]+hz-Z;
     const cx=A*u0+B*v0+C*w0,rx=Math.abs(A)*hx+Math.abs(B)*hy+Math.abs(C)*hz+.0001;
     if(cx+rx<a||cx-rx>d)continue;
     const cz=L*u0+M*v0+O*w0,rz=Math.abs(L)*hx+Math.abs(M)*hy+Math.abs(O)*hz+.0001;
     if(cz+rz<c||cz-rz>f)continue;
     const cy=E*u0+F*v0+J*w0,ry=Math.abs(E)*hx+Math.abs(F)*hy+Math.abs(J)*hz+.0001;
     if(cy+ry<b||cy-ry>e)continue;
     for(let j=start,end=Math.min(start+block,vs.length);j<end;j++){
       const i=vs[j],u=V[i]+delta[i]-X,v=V[i+1]+delta[i+1]-Y,w=V[i+2]+delta[i+2]-Z,x=A*u+B*v+C*w;
       if(x<a||x>d)continue;
       const z=L*u+M*v+O*w;if(z<c||z>f)continue;
       const y=E*u+F*v+J*w;if(y<b||y>e||!D.inside(x,y,z,pad))continue;
       const free=trigger[i/3]?extend:0;
       let p=normal[i]*(1-free),q=normal[i+1]*(1-free),r=normal[i+2]*(1-free)+free;
       const dx=A*p+B*q+C*r,dy=E*p+F*q+J*r,dz=L*p+M*q+O*r;
       let t=1;
       while(t<25&&D.inside(x+t*dx,y+t*dy,z+t*dz,pad))t+=1.5;
       if(t>6&&free<.3){
         const axis=D.exit(x,y,z,pad+1,dx,dy,dz,t);
         if(axis){
           const sign=Math.sign(D.dist);
           p=(axis===1?A:axis===2?E:L)*sign;
           q=(axis===1?B:axis===2?F:M)*sign;
           r=(axis===1?C:axis===2?J:O)*sign;
           t=Math.abs(D.dist);
         }
       }
       const distance=Math.min(27-pressure[i/3],t+2);if(distance<=0)continue;
       delta[i]+=p*distance;delta[i+1]+=q*distance;delta[i+2]+=r*distance;
       pressure[i/3]+=distance;hits++;
       const px=V[i]+delta[i],py=V[i+1]+delta[i+1],pz=V[i+2]+delta[i+2];
       boxes[m]=Math.min(boxes[m],px);boxes[m+1]=Math.min(boxes[m+1],py);boxes[m+2]=Math.min(boxes[m+2],pz);
       boxes[m+3]=Math.max(boxes[m+3],px);boxes[m+4]=Math.max(boxes[m+4],py);boxes[m+5]=Math.max(boxes[m+5],pz);
     }
   }
   return hits;
 }
 function smooth(vs,mix){
   for(let j=0;j<vs.length;j++){
     const i=vs[j],b=start[i/3],e=start[i/3+1];
     let x=0,y=0,z=0;
     for(let t=b;t<e;t++){const u=neighbors[t];x+=delta[u];y+=delta[u+1];z+=delta[u+2]}
     const f=1/Math.max(1,e-b),k=pressure[i/3]?mix:.9;
     next[i]=delta[i]+k*(x*f-delta[i]);next[i+1]=delta[i+1]+k*(y*f-delta[i+1]);next[i+2]=delta[i+2]+k*(z*f-delta[i+2]);
   }
   for(let j=0;j<vs.length;j++){const i=vs[j];delta[i]=next[i];delta[i+1]=next[i+1];delta[i+2]=next[i+2];}
 }
 function write(pos,out){
   let peak=0;
   for(let v=0;v<remap.length;v++){
     const i=remap[v],x=delta[i],y=delta[i+1],z=delta[i+2];if(!x&&!y&&!z)continue;
     const j=i*3,A=mat[j],B=mat[j+1],C=mat[j+2],D=mat[j+3],E=mat[j+4],F=mat[j+5],L=mat[j+6],M=mat[j+7],O=mat[j+8];
     const a=E*O-F*M,b=F*L-D*O,c=D*M-E*L,det=A*a+B*b+C*c;if(Math.abs(det)<.08)continue;
     const s=.001/det,u=(a*x+(C*M-B*O)*y+(B*F-C*E)*z)*s,r=(b*x+(A*O-C*L)*y+(C*D-A*F)*z)*s,t=(c*x+(B*L-A*M)*y+(A*E-B*D)*z)*s;
     const lim=drum&&weights[i/3]>.1?.068:.046,len2=u*u+r*r+t*t;
     const scale=len2>lim*lim?lim/Math.sqrt(len2):1;
     const k=3*v;out[k]=pos[k]+u*scale;out[k+1]=pos[k+1]+r*scale;out[k+2]=pos[k+2]+t*scale;peak=Math.max(peak,(x*x+y*y+z*z)*scale*scale);
   }
   return Math.sqrt(peak);
 }
 return function correct(H,G,pos,out){
  delta.fill(0);pressure.fill(0);out.set(pos);
  for(let k=1;k>=0;k--){
    const vs=sides[k];skin(H,pos,vs);if(k)escapeTrigger();else if(short||drum||sideBox)clearWrist(G,vs);
    const hh=k===0&&handField();
    for(let pass=0;pass<4;pass++){
     enclose(vs);
     let hits=0;for(const D of fields)hits+=push(D,G,16*D.k,vs,3.25);
     if(hh)hits+=push(other,identityField,0,vs,3.75);
     if(!hits)break;
     smooth(vs,pass===3?.44:.6);if(pass!==3)smooth(vs,.55);
     for(let j=0;j<vs.length;j++){const i=vs[j];pressure[i/3]=Math.max(0,Math.sqrt(delta[i]**2+delta[i+1]**2+delta[i+2]**2)-(drum&&k===0?42*weights[i/3]:0));}
    }
  }
  return write(pos,out);
 };
}

export {makeClearance};

// Mobile only: run the same contact solve off the RAF thread. One pose in flight,
// no backlog. Keep *offsets*, not the posed hand or bone transforms: the grip,
// fingers and gun still follow this frame's animation, even during a frame drop.
export class GripPass {
  constructor(worker, size) {
    this.worker=worker;
    this.spare=new Float32Array(size);
    this.offset=new Float32Array(size);
    this.epoch=0;
    this.busy=this.active=this.valid=this.ready=false;
    this.frame=this.sent=this.applied=this.dropped=0;
    worker.onmessage=({data})=>{
      this.busy=false;
      if(data.epoch!==this.epoch||this.frame-data.frame>4){
        if(data.epoch===this.epoch)this.valid=this.ready=false;
        this.spare=data.buffer;this.dropped++;this.dirty=true;
        return;
      }
      this.spare=this.offset;this.offset=data.buffer;
      this.peak=data.peak;this.ready=true;this.valid=true;
    };
  }
  clear() {
    if(!this.active)return;
    this.active=this.ready=this.valid=false;
    this.epoch++;
  }
  apply(d,attr,blend,action,same) {
    const input=d.pressed.array;
    if(this.active&&this.action!==action)this.clear();
    if(!this.active){this.active=true;this.action=action;this.dirty=true}
    this.frame++;
    // A very slow worker can miss several presents on an entry-level phone.
    // Fall back to this frame's base pose, not a frozen offset from the last turn.
    if(this.busy&&this.frame-this.sentAt>4)this.valid=this.ready=false;
    if(d.pressed.needsUpdate)this.dirty=true;
    if(!this.busy&&(this.dirty||!same)){
      const buffer=this.spare;
      buffer.set(input);
      // Bone arrays are small and needed immediately by the next frame. Only
      // transfer the scratch array, never detach a live Three.js attribute.
      this.worker.postMessage({epoch:this.epoch,frame:this.frame,H:d.H,G:d.G,buffer},[buffer.buffer]);
      this.sent++;this.sentAt=this.frame;this.busy=true;this.dirty=false;
      d.prevH.set(d.H);d.prevG.set(d.G);
    }
    if(this.ready||d.pressed.needsUpdate||d.moved!==this.valid||d.blend!==blend){
      if(this.valid){
        for(let i=0;i<input.length;i++)attr.array[i]=input[i]+blend*this.offset[i];
        d.peak=this.peak;
      }else attr.array.set(input);
      if(this.ready)this.applied++;
      this.ready=false;attr.needsUpdate=true;
      d.pressed.needsUpdate=false;d.moved=!!this.valid;d.blend=blend;
    }
  }
}

if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope){
 self.onmessage=({data:{mesh,hand,live}})=>{
   const graph=gloveGraph(hand),fields=weaponFields(mesh).map(d=>d.snapshot());
   if(live&&fields.length){
     const solve=makeClearance(live,null,{graph,fields}),out=new Float32Array(hand.bind.length);
     self.onmessage=({data:{epoch,frame,H,G,buffer}})=>{
       const peak=solve(H,G,buffer,out);
       for(let i=0;i<out.length;i++)buffer[i]=out[i]-buffer[i];
       self.postMessage({epoch,frame,peak,buffer},[buffer.buffer]);
     };
     self.postMessage({live:true});
     return;
   }
   const buffers=[graph.remap,graph.N,graph.start,graph.neighbors,...graph.sides,...fields.flatMap(f=>[f.xy,f.yz,f.zx])];
   self.postMessage({graph,fields},buffers.map(x=>x.buffer));
 };
}
