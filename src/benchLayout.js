// benchLayout.js - 改装界面里槽位方块的摆放。离线端预制体给了椭圆 (Ellipse Rect: 横向 20%–80%, 纵向画布高 − 430, 中心下移 25),
// 槽位分配算法未导出。按椭圆和真实挂点排布，避开标题、按钮、属性和相邻槽位。
export const CELL = { w: 87, h: 64 };   // modding_menu_item 85.11 × 64 (64 方块 + 右侧 23 宽的展开按钮)
const hit = (a, b, m = 0) => a.x < b.x + b.w + m && a.x + a.w + m > b.x && a.y < b.y + b.h + m && a.y + a.h + m > b.y;
export function ellipseOf(W, H) { return { cx: W / 2, cy: H / 2 + 25, a: W * 0.3, b: Math.max((H - 430) / 2, H * 0.27) }; }

// 能放方块的位置: 椭圆上等弧长取点, 不够就再往外 / 往里加圈
export function stations(W, H, need, blocked = [], gap = [10, 16], rings = [1, 1.3, 1.6, .72]) {
  const e = ellipseOf(W, H), out = [], { w, h } = CELL;
  const inside = r => r.x >= 6 && r.y >= 6 && r.x + r.w <= W - 6 && r.y + r.h <= H - 6;
  for (const k of rings) {
    if (out.length >= need) break;
    const a = Math.min(e.a * k, W / 2 - w / 2 - 6), b = Math.min(e.b * k, H - e.cy - h / 2 - 6), steps = 720;
    for (let i = 0; i < steps; i++) {
      const t = -Math.PI / 2 + i / steps * Math.PI * 2, r = { x: e.cx + a * Math.cos(t) - w / 2, y: e.cy + b * Math.sin(t) - h / 2, w, h };
      if (!inside(r) || blocked.some(q => hit(r, q, 4))) continue;
      if (out.some(q => q.x < r.x + w + gap[0] && q.x + w + gap[0] > r.x && q.y < r.y + h + gap[1] && q.y + h + gap[1] > r.y)) continue;
      r.angle = Math.atan2(r.y + h / 2 - e.cy, r.x + w / 2 - e.cx); out.push(r);
    }
  }
  return out;
}
// points: [{x, y, down}] 部件的画布坐标 (down = 放到枪下方) -> 每个挂点一个方块 {x, y}。放不下的返回 null (调用方提示缩放)
export function placeSlots(points, W, H, blocked = []) {
  const n = points.length; if (!n) return [];
  const e=ellipseOf(W,H);
  const extent=Math.max(...points.map(p=>Math.max(Math.abs(p.x-e.cx)/e.a,Math.abs(p.y-e.cy)/e.b)));
  const outset=Math.min(1.22,Math.max(1,extent+.16,n*94/(Math.PI*(e.a+e.b))));
  const clear=blocked.concat(points.map(p=>({x:p.x-12,y:p.y-12,w:24,h:24})));
  let st = [];
  // 优先沿完整的单圈分布。小屏如果排不下才增加第二圈。
  outer: for (const avoid of [clear,blocked]) for (const rings of [[outset],[outset+.15],[1.55],[outset,1.35,1.6,1,.72]]) for (const gap of [[10,16],[5,8],[2,3]]) {
    const candidates=stations(W,H,n,avoid,gap,rings);
    if(candidates.length>st.length)st=candidates;
    if(st.length>=n)break outer;
  }
  st.sort((p, q) => p.angle - q.angle); const m = st.length;
  if (m < n) { const some = placeSlots(points.slice(0, m), W, H, blocked); return points.map((_, i) => some[i] || null); }
  const goal = points.map(p => {   // 目标: 椭圆上同一侧、横向稍微拉开的点
    const x = Math.max(-0.97, Math.min(0.97, (p.x - e.cx) * 1.2 / e.a)); return { x: e.cx + x * e.a, y: e.cy + (p.down ? 1 : -1) * e.b * Math.sqrt(1 - x * x) };
  });
  const order = goal.map((p, i) => ({ p, i, a: Math.atan2(p.y - e.cy, p.x - e.cx) })).sort((x, y) => x.a - y.a);
  const cost = (p, s) => (p.x - s.x - CELL.w / 2) ** 2 + (p.y - s.y - CELL.h / 2) ** 2;
  let best = null;
  for (let shift = 0; shift < n; shift++) {   // 环形: 从哪个挂点开始对第一个位置
    let prev = new Float64Array(m + 1), back = [];
    for (let i = 0; i < n; i++) {
      const p = order[(i + shift) % n].p, cur = new Float64Array(m + 1).fill(Infinity), from = new Uint8Array(m + 1);
      for (let j = i + 1; j <= m - (n - 1 - i); j++) {
        const take = prev[j - 1] + cost(p, st[j - 1]);
        if (take < cur[j - 1]) { cur[j] = take; from[j] = 1; } else cur[j] = cur[j - 1];
      }
      back.push(from); prev = cur;
    }
    if (!best || prev[m] < best.cost) {
      const pick = []; let j = m;
      for (let i = n - 1; i >= 0; i--) { while (!back[i][j]) j--; pick[i] = j - 1; j--; }
      best = { cost: prev[m], shift, pick };
    }
  }
  const pick = []; for (let i = 0; i < n; i++) pick[order[(i + best.shift) % n].i] = best.pick[i];
  return untangle(points,st,pick,goal,blocked);
}

// 连线止于 64×64 图标边缘，横向的线不会穿过图标。右侧箭头仍留在点击区内。
export function connector(s,x,y) {
  const cx=s.x+32, cy=s.y+32, dx=x-cx, dy=y-cy;
  if (Math.abs(dy)>=Math.abs(dx)*.55) return [cx,cy+(dy<0?-32:32)];
  return [dx<0?s.x:s.x+CELL.w,cy];
}
function crossesBox(l,r) {
  const x0=r.x-2, x1=r.x+r.w+2, y0=r.y-2, y1=r.y+r.h+2;
  if(l.hiX<x0||l.loX>x1||l.hiY<y0||l.loY>y1)return false;
  // 两个对角最远的角点如果还在直线同一侧，线段与盒子分离。
  const a=l.dy*(l.x-(l.dy>0?x1:x0))+l.dx*((l.dx>0?y0:y1)-l.y);
  const b=l.dy*(l.x-(l.dy>0?x0:x1))+l.dx*((l.dx>0?y1:y0)-l.y);
  return a<=0&&b>=0;
}
const side=(a,x,y)=>a.dx*(y-a.y)-a.dy*(x-a.x);
function pair(a,b){
  const crosses=side(a,b.x,b.y)*side(a,b.u,b.v)<0 && side(b,a.x,a.y)*side(b,a.u,a.v)<0;
  return (crosses?5:0)+(crossesBox(a,b.s)?10:0)+(crossesBox(b,a.s)?10:0);
}

// 在原环形顺序的基础上按真实挂点解交叉。允许换到同圈空位，但不改变框的尺寸。
// 各种组合的端点只算一次。触屏旋转期间只更新连线，手放开时才重新分配。
function untangle(points,st,pick,goal,blocked) {
  const options=points.map(({x,y},i)=>st.map(s=>{
    const [u,v]=connector(s,x,y), dx=u-x,dy=v-y;
    const l={s,x,y,u,v,dx,dy,loX:Math.min(x,u),hiX:Math.max(x,u),loY:Math.min(y,v),hiY:Math.max(y,v)};
    const tx=s.x+CELL.w/2-goal[i].x,ty=s.y+CELL.h/2-goal[i].y;
    l.cost=(tx*tx+ty*ty+.42*(dx*dx+dy*dy))/120000+(blocked.some(r=>crossesBox(l,r))?3:0);
    return l;
  }));
  const current=pick.map((j,i)=>options[i][j]);
  const used=new Int32Array(st.length).fill(-1);
  pick.forEach((j,i)=>{used[j]=i;});
  function cost(i,a,j,b) {
    let sum=a.cost+(b?b.cost+pair(a,b):0);
    for(let k=0;k<current.length;k++)if(k!==i&&k!==j)sum+=pair(a,current[k])+(b?pair(b,current[k]):0);
    return sum;
  }
  for(let pass=0;pass<5;pass++){
    let changed=false;
    for(let i=0;i<pick.length;i++) {
      const old=pick[i];
      let next=old,save=.0001;
      for(let t=0;t<st.length;t++){
        const j=used[t];
        if(j>=0&&j<=i)continue;
        const gain=cost(i,current[i],j,current[j])-cost(i,options[i][t],j,j<0?null:options[j][old]);
        if(gain>save){next=t;save=gain;}
      }
      if(next===old)continue;
      const j=used[next];used[old]=j;used[next]=i;
      current[i]=options[i][next];pick[i]=next;
      if(j>=0){current[j]=options[j][old];pick[j]=old;}
      changed=true;
    }
    if(!changed)break;
  }
  return current.map(l=>l.s);
}
