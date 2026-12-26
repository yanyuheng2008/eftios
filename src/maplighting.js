import * as THREE from '../lib/three.module.js';
import { SunShadows } from './shadows.js';

const fallbackSun = new THREE.Vector3(120,200,80).normalize();

// 照 Lite 关卡 (lighting.json, tools/export_lighting.py) 的物理单位光照:
//   太阳 = 可移动平行光, 关卡 lux (立交桥 11900 / 海关 15300), 白色;
//   天光 = SkyLight 0.8 × 原版 HDR 探针投影的 SH (下半球黑、去掉太阳盘), THREE.LightProbe 直接给照度;
//   局部灯 = lights.json 的流明 → 坎德拉 lm/4π, 衰减半径 + 平方反比 (与 UE 的窗口函数相同)。
// 离线端地图 (config.tod, todlight.js) 用同一个类: 太阳 = 时间天气曲线的方向 / 颜色 / 强度 (gamma 值, 强度 .8 不是 lux), 天光 = 大气采样的 SH,
//   局部灯还是 Lite 的灯位, 流明按 pointScale 折成 gamma 亮度 (离线端灯的开关 / 亮度由 LampController 在运行时给, 还没导)。
// 地图中数百盏灯不能同时传给移动端着色器: 复用固定数量的槽, 按距离排序。
// 实时阴影在 shadows.js: 近 / 远两层静态 + 一层会动的, 画质档由 settings.js 的 shadowConfig 给。
export class MapLighting {
  constructor(scene,lights=[],config=null) {
    this.lights=lights; this.config=config;
    const sunDir=config?.sun?.direction ? new THREE.Vector3(...config.sun.direction).normalize() : fallbackSun.clone();
    this.sunDir=sunDir;
    this.sun=new THREE.DirectionalLight(0xffffff,config?.sun?.lux ?? 1.85);
    if (config?.sun?.color) this.sun.color.setRGB(...config.sun.color,THREE.LinearSRGBColorSpace);
    const {sun}=this;
    sun.castShadow=true;
    sun.shadow.autoUpdate=false; sun.shadow.mapSize.set(1,1);   // Three 自带的那张不用; castShadow 只用来开着色器里的阴影分支
    this.opening=6;   // 刚开局那几帧: 阴影图一次画完, 不分帧
    this.shadows=new SunShadows(this); this.placeSun();
    scene.add(sun,sun.target);
    if (config?.skyLight?.sh) {
      const sh=new THREE.SphericalHarmonics3();
      sh.coefficients.forEach((c,i)=>c.fromArray(config.skyLight.sh[i]));
      this.probe=new THREE.LightProbe(sh,config.skyLight.intensity ?? 1);
      scene.add(this.probe);
    } else {
      scene.add(new THREE.HemisphereLight(0xcfd8e3,0x605646,1.1),new THREE.AmbientLight(0x888888,.45));
    }
    this.physical=!!config;
    this.slots=[];
    this.lastTime=-1;
    this.nextSelection=0;
    this.dirty=true;   // dirty: 投影的东西变了 (网格载入 / 换级、门、盖子、掉落物), raid.js 置位
    this.scene=scene;
  }

  // 光影风格 (lightingpipe.js 的 SOFT_STYLE / ORIGINAL_STYLE): 阴影边缘半径、阴影浓度、天光倍数
  setStyle(st) {
    this.shadows.setStyle(st); this.sun.shadow.radius=st.shadowRadius; this.sun.shadow.intensity=st.shadowIntensity;
    // TOD: 环境光在着色器里才转成 gamma, 想把 gamma 亮度乘 k, 线性系数要乘 k^2.4
    if (this.probe) this.probe.intensity=(this.config?.skyLight?.intensity ?? 1)*(this.config?.tod ? st.ambient**2.4 : st.skyLight);
    this.style=st;
  }

  setShadows(cfg) { this.shadows.configure(cfg); }   // castShadow 不跟着开关变: 它进着色器的键, 一变全部材质重编 (shadows.js configure)

  // sunOffset 只给「这张图的预计算太阳方向对不对」(occlusion.js sunOk) 和视角场景用
  placeSun() { this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir,100); }

  update(eye,time,quality) {
    const dt=Math.max(0,time-this.lastTime);
    this.lastTime=time;
    // 阴影 (shadows.js): 这里只定这一帧画什么, 真正画在 Three 的阴影通道里
    if (this.dirty) { this.dirty=false; this.shadows.markDirty(); }
    this.sun.castShadow=this.sun.visible; if (!this.shadows.on) this.sun.shadow.needsUpdate=false; else if (this.sun.castShadow) this.shadows.update(eye,time);
    this.opening=(this.opening||0)>1 ? this.opening-1 : 0;
    const count=Math.min(this.lights.length,[1,2,3,4][quality]);
    if (count!==this.slots.length) {
      while (this.slots.length>count) this.scene.remove(this.slots.pop().light);
      while (this.slots.length<count) {
        const light=new THREE.PointLight(0xffffff,0,1,2);
        this.scene.add(light);
        this.slots.push({light,source:null,target:0});
      }
      this.nextSelection=0;
    }
    if (!count) return;
    if (time>=this.nextSelection) {
      this.select(eye);
      this.nextSelection=time+.2;
    }
    for (const slot of this.slots) {
      slot.light.intensity+=(slot.target-slot.light.intensity)*-Math.expm1(-dt*12);
    }
  }

  select(eye) {
    const candidates=[];
    for (const src of this.lights) {
      const [x,y,z]=src.p, dy=y-eye.y, reach=src.r+6;
      if (dy < -1.8 || dy>src.r+1.5 || Math.abs(x-eye.x)>reach || Math.abs(z-eye.z)>reach) continue;
      const d2=(x-eye.x)**2+dy*dy+(z-eye.z)**2;
      if (d2>reach*reach || !(src.lm>0 && src.r>0)) continue;
      const kept=this.slots.some(slot=>slot.source===src);
      candidates.push({src,score:(kept?1.3:1)*src.lm/(2+d2),dist:Math.sqrt(d2)});
    }
    candidates.sort((a,b)=>b.score-a.score);
    const picked=candidates.slice(0,this.slots.length);
    for (const slot of this.slots) {
      if (!picked.some(c=>c.src===slot.source)) { slot.source=null; slot.target=0; }
    }
    for (const {src,dist} of picked) {
      let slot=this.slots.find(s=>s.source===src);
      if (!slot) {
        slot=this.slots.find(s=>!s.source);
        slot.source=src;
        slot.light.position.fromArray(src.p);
        slot.light.color.fromArray(src.c);
        slot.light.distance=src.r;
        slot.light.intensity=0;
      }
      // 物理: 坎德拉 = 流明 / 4π; 旧的非物理档沿用原来的经验值
      const cfg=this.config, full=cfg?.tod ? Math.min(cfg.pointMax,src.lm*cfg.pointScale) : this.physical ? src.lm/(4*Math.PI) : Math.min(18,src.lm*.01);
      slot.target=full*Math.min(1,(src.r+6-dist)/3);
    }
  }
  // 时间天气换了一个时刻 (Tod.setHour): 太阳方向 / 颜色 / 强度和环境光跟着换
  setConfig(config) {
    this.config=config; const old=this.sunDir.clone(); this.sunDir.set(...config.sun.direction).normalize(); this.placeSun(); if (old.distanceToSquared(this.sunDir)>1e-8) this.shadows.setSun(this.sunDir);
    this.sun.intensity=config.sun.lux; this.sun.color.setRGB(...config.sun.color,THREE.LinearSRGBColorSpace);
    this.probe?.sh.coefficients.forEach((c,i)=>c.fromArray(config.skyLight.sh[i]));
    if (this.style) this.setStyle(this.style);
  }
  dispose() { this.shadows.dispose(); this.sun.shadow.dispose(); }
}
