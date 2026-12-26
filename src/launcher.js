// launcher.js - 启动流程, 照 PC 版 LoginUIScene (level47) 原样排版 (tools/export_pc_login_ui.py 导出, 节点 / 贴图 / 位置都取自原版):
//   欢迎页 EFTWelcomeScreen = 首屏 (#entry): 燃烧城市背景 + 红色侧光 + 左右两名 PMC + 「准备就绪」与中文说明 + 语言按钮 + 「下一步」(= #play);
//   载入页 (#loading) 照 Loading Profile / 欢迎页 Loader 的样式, 只用 CSS (launcher.css), main.js 照旧写 #loadtext / #loadbar;
//   新档 (profile.side === null) 才走 EFTSideSelectionScreen: 选择你的阵营 (BEAR / USEC 原版人物离屏渲染) -> 选择外观 (昵称面板) -> 大厅。
// 坐标在 1920×1080 参考画布上, 由 pcViewport 按屏幕比例扩展、整体缩放 (与商人 / 仓库界面同一套)。
// 原版欢迎页没有设置 / 公告 / 昵称入口, 这三个是本作的角落按钮 (#entry-settings / #entry-news / #edit-name, 测试和 main.js 依赖这些 id)。
import * as THREE from '../lib/three.module.js';
import { mountPCUI, bindPCButton, setPCText, component, pcSpriteURL } from './pcSourceUI.js';
import { createPCViewport } from './pcViewport.js';
import { writeSafe } from './saveStore.js';
import { settings } from './settings.js';
import { waitTextures, snapshot } from './figureShot.js';

const BASE = new URL('../assets/frontend/login/pc-ui/', import.meta.url);
const SPRITE = { bg: 'sharedassets47.assets_32', mask: 'resources.assets_5668', godlight: 'sharedassets47.assets_45', spinner: 'resources.assets_5563', spinFill: 'resources.assets_4759' };
// 原版 ch.json 里没有 "Profile data loading..." (英文原文 = 正在加载个人资料数据), 其余文案都查 layout.locale
const MISSING = { 'profile data loading...': '正在加载个人资料数据...' };
const NAME_RULE = /^[a-zA-Z0-9_㐀-鿿 -]{1,8}$/u;   // 与 settings.js 的 validName 相同: 1-8 个汉字 / 字母 / 数字 / 空格 / 下划线 / 短横线
const NAME_MAX = 8;
export const DISCLAIMER = '免责声明：本作是个人出于学习和技术交流目的制作的非商业作品，与《逃离塔科夫》的开发商 Battlestate Games 没有任何关系。游戏中的模型、贴图、声音等素材，版权归原权利人所有。请勿用于商业用途，也请勿传播；如有侵权，请联系删除。';

let dataPromise;
// 导出的 layout.json: 贴图路径换成绝对地址 (pcSpriteURL 会按商人 / 角色目录解析相对路径), 并建大小写不敏感的文案表; 可重复调用
export function adoptLayout(d, base) {
  if (d.low) return d;
  if (base) for (const s of Object.values(d.sprites)) s.image = new URL(s.image, base).href;
  d.low = {}; for (const [k, v] of Object.entries(d.locale || {})) d.low[k.toLowerCase()] ??= v;
  return d;
}
export const loadLayout = (base, what) => fetch(new URL('layout.json', base)).then(r => { if (!r.ok) throw Error(what + '数据加载失败'); return r.json(); }).then(d => adoptLayout(d, base));
export function loadLoginUI() {
  return dataPromise ??= loadLayout(BASE, '启动界面').catch(e => { dataPromise = null; throw e; });
}
const sprite = (d, id) => d.sprites[id].image;
export const loc = (d, key, fallback) => d.locale?.[key] ?? d.low?.[String(key).toLowerCase()] ?? MISSING[String(key).toLowerCase()] ?? fallback ?? key;
const textOf = n => n.comps?.find(c => c.text !== undefined && c.enabled !== false);
export const setText = (n, v) => { for (const c of n.comps || []) if (c.text !== undefined) c.text = String(v); };
const has = (n, type) => n.comps?.some(c => c.type === type);

// 原版 LocalizedText / DefaultUIButton 的文案键 -> 中文 (大小写不敏感, EFT 的本地化键大小写不一)
function localize(d, n) {
  const key = component(n, 'LocalizedText')?.strings?.[0]; if (key) setText(n, loc(d, key));
}
function buttonText(d, n) {
  const key = component(n, 'DefaultUIButton')?.strings?.[0]; if (!key) return;
  const label = n.children?.find(c => c.name === 'SizeLabel');
  if (label) { setText(label, loc(d, key)); for (const c of label.children || []) if (c.name === 'Label') setText(c, loc(d, key)); }
}
// AnimatedToggle 的 Animator 状态 (Normal / Highlighted / Pressed / Disabled) = 常量曲线; rel = 相对开关根的路径
function toggleState(d, n, rel, state) {
  for (const b of d.animationStates?.AnimatedToggle?.[state]?.bindings || []) {
    if (b.path !== rel) continue;
    const [field, ch] = b.field.split('.'), i = 'rgba'.indexOf(ch);
    if (field === 'm_Color') { const c = component(n, 'Image'); if (c) c.color[i] = b.value; }
    else { const t = textOf(n); if (t) t.color[i] = Math.round(b.value * 255); }
  }
}
// 公共的节点默认处理: 本地化、按钮文案、按钮里 hover 才出现的底图 / 图标先画出来 (显隐交给 CSS)
function defaults(d, n, path, inButton) {
  localize(d, n); buttonText(d, n);
  if (inButton && (n.name === 'Background_inside' || n.name === 'Icon')) { const c = component(n, 'Image'); if (c?.color && c.sprite) c.color[3] = 1; }   // 没有贴图的图标保持透明
  if (n.name === 'Noise') n.active = false;   // 原版 1/20 透明度的抖动噪点, 在网页上缩放后只剩脏点
}
// 挂载后的皮肤: SoftMask 变成 CSS 遮罩, DefaultUIButton / AnimatedToggle 加状态类, 原版 Shadowed 字体加投影
function skin(view) {
  for (const h of view.map.values()) {
    const n = h.source;
    if (has(n, 'SoftMask')) {
      const img = component(n, 'Image'), s = img && view.data.sprites[img.sprite];
      h.el.querySelectorAll(':scope > .pc-graphic').forEach(e => e.remove());
      if (s) { const [l, b, r, t] = s.border; h.el.style.webkitMaskBoxImage = `url("${pcSpriteURL(view.data, img.sprite)}") ${t} ${r} ${b} ${l} fill / ${t}px ${r}px ${b}px ${l}px stretch`; }
      h.el.classList.add('ln-bg');
    }
    if (has(n, 'DefaultUIButton')) h.el.classList.add('ln-btn');
    if (has(n, 'AnimatedToggle')) h.el.classList.add('ln-tg');
    const t = textOf(n); if (t && h.text && /Shadowed/.test(t.font || '')) h.text.classList.add('ln-shadow');
  }
}
// 小屏上按比例缩放后的长段文字太小: 抬到至少 11 个屏幕像素, 再在原版文本框里往回收到放得下
export function readable(h, scale, min = 11) {
  const el = h?.text; if (!el) return;
  const base = parseFloat(el.style.fontSize) || 24; let size = Math.max(base, min / scale);
  el.style.fontSize = size + 'px';
  while (size > base && el.scrollHeight > el.clientHeight + 1) { size = Math.max(base, size * 0.94); el.style.fontSize = size + 'px'; }
}
// 挂一棵原版界面树: 本地化、按钮皮肤 (DefaultUIButton 子树里 hover 才出现的底图 / 图标先画出来)、SoftMask → CSS 遮罩
export function mount(d, root, stage, viewport, configure) {
  const buttons = [];
  const v = mountPCUI(d, d.roots[root], stage, { width: viewport.width, height: viewport.height, configure(n, p) {
    if (p === root) { n.active = true; const cg = component(n, 'CanvasGroup'); if (cg) cg.alpha = 1; }
    if (has(n, 'DefaultUIButton')) buttons.push(p);
    defaults(d, n, p, buttons.some(b => p.startsWith(b + '/'))); configure(n, p.slice(root.length + 1));
  } });
  v.data = d; skin(v); return v;
}
export { toggleState, bindPCButton };
export function stageIn(outer, label) {
  const stage = document.createElement('section'); stage.className = 'pc-stage ln-stage'; stage.setAttribute('aria-label', label);
  outer.prepend(stage); return stage;
}

// ---------------- 欢迎页 (首屏) ----------------
// 「下一步」等这一页的图载完、免责声明画出来才给 (用户 2026-12-22): index.html 里 #entry 一开始就带 .ln-wait (按钮藏着, 原位显示「正在加载…」), 这里去掉
const WAIT_MAX = 60000;   // 某张图一直没回应时最多等这么久, 免得永远进不去
function picturesOf(outer, stage) {   // 整屏背景 + 舞台里用到的全部贴图 (底图 / 九宫格 / 遮罩)
  const css = [getComputedStyle(outer).backgroundImage, ...[...stage.querySelectorAll('[style*="url("]')].filter(e => !e.closest('[hidden]')).map(e => e.style.cssText)].join(' ');
  return [...new Set([...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map(m => m[1]).filter(u => !u.startsWith('#')))];
}
const picture = url => new Promise(done => { const i = new Image(); i.onload = () => (i.decode?.() ?? Promise.resolve()).then(done, done); i.onerror = done; i.src = url; });
async function openNext(outer, urls) {
  await Promise.race([Promise.all([...urls.map(picture), document.fonts?.ready]), new Promise(r => setTimeout(r, WAIT_MAX))]);
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));   // 声明和图先画上屏幕
  outer.classList.remove('ln-wait');
}
const disclaimer = cls => { const p = document.createElement('p'); p.className = cls; p.textContent = DISCLAIMER; return p; };
// 小屏上声明抬到至少 10 个屏幕像素; 和上面的说明文字挤到时, 说明文字往回收 (不小于原版字号)
function fitDisclaimer(text, note, scale) {
  note.style.fontSize = Math.max(19, 10 / scale) + 'px'; if (!text || !note.getBoundingClientRect().height) return;
  const range = document.createRange(); range.selectNodeContents(text); const hit = () => range.getBoundingClientRect().bottom > note.getBoundingClientRect().top - 5 * scale;
  for (let size = parseFloat(text.style.fontSize); size > 24 && hit();) { size = Math.max(24, size * 0.97); text.style.fontSize = size + 'px'; }
}
export function welcomeScreen(outer) {
  outer.classList.add('ln');
  const play = outer.querySelector('#play');
  play?.addEventListener('click', e => { if (outer.classList.contains('ln-wait')) e.stopImmediatePropagation(); }, true);   // 回车键也走 #play.click()
  loadLoginUI().then(d => {
    const stage = stageIn(outer, '欢迎'); let viewport;
    const render = () => {
      stage.replaceChildren();
      const v = mount(d, 'EFTWelcomeScreen', stage, viewport, (n, p) => {
        if (p === 'BG_Main') n.active = false;   // 背景画在 #entry 上 (cover, 铺满含安全区的整屏), 不在缩放舞台里拉伸
        if (p === 'TogglesContainer/LocalizationButtonCap') { n.active = true; for (const c of n.children) c.active = c.name === 'ToggleTemplate'; }
        if (p === 'TogglesContainer/LocalizationButtonCap/ToggleTemplate') for (const c of n.children) c.active = true;
        const t = 'TogglesContainer/LocalizationButtonCap/ToggleTemplate/ToggleTemplate';
        if (p === t || p.startsWith(t + '/')) {   // 只有中文: 一个「简体中文」开关, 选中态 (原版 Highlighted 曲线)
          toggleState(d, n, p.slice(t.length + 1), 'Highlighted');
          if (n.name === 'SizeLabel' || n.name === 'Label') setText(n, '简体中文');
        }
      });
      readable(v.get('DescriptionText'), +stage.dataset.scale || 1);
      // 本作的免责声明 (用户 2026-12-22): 放在原版说明框底部、语言按钮上方那块空白里
      const desc = v.get('DescriptionText'); if (desc) { const note = disclaimer('ln-disclaimer'); desc.el.append(note); fitDisclaimer(desc.text, note, +stage.dataset.scale || 1); }
      const next = v.get('NextButton');
      if (next && play) { next.el.append(play); play.classList.add('ln-mounted'); next.el.dataset.lnButton = 'next'; }
      const lang = v.get('TogglesContainer/LocalizationButtonCap/ToggleTemplate/ToggleTemplate');
      if (lang) { lang.el.classList.add('on'); bindPCButton(lang, () => {}, '简体中文'); lang.el.setAttribute('aria-pressed', 'true'); }
    };
    viewport = createPCViewport(outer, stage, render); render(); return openNext(outer, picturesOf(outer, stage));
  }).catch(e => { console.warn('welcome screen', e); if (!outer.querySelector('.ln-disclaimer')) outer.append(disclaimer('ln-disclaimer ln-plain')); return openNext(outer, []); });   // 失败时 #play 仍是普通按钮 (launcher.css 的回退样式), 声明照样给
}

// ---------------- 原版人物离屏渲染 (阵营选择的 PlayerModelView) ----------------
// 原版 PlayerModelView 是 3D 相机画面; 这里离屏渲染一次 (2 倍超采样), 存成 canvas, 舞台重排时直接拷贝
const BODY = { BEAR: 'BEARField', USEC: 'USECCommando' };
const POSE = { BEAR: { yaw: -0.28 }, USEC: { yaw: 0.28 } };
// 空手自然站立。原版身体动作片段全是持枪姿势 (宽站姿、屈膝、手指握枪), 直接拿来空手站会很怪:
// 从绑定姿态起 (脊柱 / 头回正), 双脚落在胯下、膝盖朝前; 双臂按全臂长自然下垂, 掌心朝大腿; 手指轻微弯曲。
// 模型空间: +X 前, +Y 上, +Z 右 (左侧 s = -1)。
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
function standPose(ch) {
  const lib = ch.lib, L = ch.L, B = lib.bone;
  for (let i = 0; i < L.length; i++) { L[i].copy(lib.bindQ[i]); ch.bones[i].position.copy(lib.bindT[i]); }
  const pel = lib.bindT[B.pelvis]; ch.bones[B.pelvis].position.set(pel.x, pel.y - 0.012, pel.z);
  ch.forwardKinematics();
  for (const [C, s] of [[lib.legL, -1], [lib.legR, 1]]) ch.solveIK(C, V3(-0.01, 0.078, s * 0.125), V3(1, 0, s * 0.12).normalize(), null);
  ch.forwardKinematics();
  for (const [C, s] of [[lib.armL, -1], [lib.armR, 1]]) {
    const sh = ch.P[C.a], len = (C.La + C.Lb) * 0.965;
    ch.solveIK(C, V3(sh.x + 0.025, sh.y - len, sh.z + s * 0.085), V3(-1, 0, s * 0.2).normalize(), [V3(0.06, -1, s * 0.05).normalize(), V3(0, 0, -s)]);
    ch.curl(C, 0.2, 0.32);
  }
  for (let i = 0; i < L.length; i++) ch.bones[i].quaternion.copy(L[i]);
}
// parts: 身体 + 装备网格名; opts.weapon (物品) + opts.items: 手里拿枪 (原版持枪站姿), 否则空手自然站立 (standPose)
export async function renderFigure(renderer, chars, parts, opts = {}) {
  if (typeof parts === 'string') parts = chars.playerParts?.(null, parts) || [BODY[parts]];   // 离线端阵营默认外观 (pcchars.js), 没有 pc.json 时用 Lite 身体
  const W = opts.W ?? 810, H = opts.H ?? 870;
  const ch = chars.create(parts); await ch.ready;
  let armed = false;
  if (opts.weapon && opts.items) { try { const gun = opts.items.createHeld(opts.weapon, ch, 0); await gun.userData.ready; armed = true; } catch (e) { console.warn('figure weapon', e); } }
  const P = { camY: 1.05, dist: 6.6, fov: 25, lookY: 1.0, yaw: 0, ...opts };   // 调参: sdc.launcherPose (人物约占屏高一半, 头在标题下、脚在阵营说明框上沿)
  const scene = new THREE.Scene(); scene.add(ch.root); ch.root.rotation.y = P.yaw;
  scene.add(new THREE.HemisphereLight(0xb3b8b0, 0x15130f, 1.05));
  const key = new THREE.DirectionalLight(0xfff0dc, 2.3); key.position.set(-1.4, 3.2, -2.6); scene.add(key);
  const rim = new THREE.DirectionalLight(0xc9d2c8, 1.5); rim.position.set(2.4, 2.2, 1.8); scene.add(rim);
  for (let i = 0; i < 40; i++) ch.update(1 / 30, { vx: 0, vz: 0, yaw: P.yaw, crouch: false, pitch: 0, aiming: false, dist: 0 });
  if (!armed && ch.lib?.armL && ch.solveIK) standPose(ch);
  await waitTextures(ch.root, 30000);   // 只拍一张, 一定要等到齐; 这期间界面上转圈
  const cam = new THREE.PerspectiveCamera(P.fov, W / H, 0.1, 40); cam.position.set(0, P.camY, -P.dist); cam.lookAt(0, P.lookY, 0);
  try { return snapshot(renderer, scene, cam, W, H, opts.who || 'menu'); } finally { ch.root.removeFromParent(); }
}
export function figureInto(host, fig, d, light) {
  if (!host) return;
  const box = document.createElement('div'); box.className = 'ln-figure';
  if (light && d.sprites[SPRITE.godlight]) { const g = document.createElement('img'); g.className = 'ln-godlight'; g.src = sprite(d, SPRITE.godlight); g.alt = ''; box.append(g); }
  if (fig) { const c = document.createElement('canvas'); c.width = fig.width; c.height = fig.height; c.getContext('2d').drawImage(fig, 0, 0); box.append(c); }
  else if (d.sprites[SPRITE.spinner]) { const s = document.createElement('div'); s.className = 'ln-spinner'; s.style.setProperty('--back', `url("${sprite(d, SPRITE.spinner)}")`); s.style.setProperty('--fill', `url("${sprite(d, SPRITE.spinFill)}")`); box.append(s); }
  host.el.append(box);
}

// ---------------- 阵营 / 外观 (新档) ----------------
// 返回 { side: 'BEAR'|'USEC', nickname }。自动化测试 (navigator.webdriver) 不弹这一步, 直接 USEC + 当前昵称, 网址加 ?intro 可强制显示。
export async function chooseSide({ renderer, chars, showScreen, sync }) {
  if (navigator.webdriver && !/[?&]intro\b/.test(location.search)) return { side: 'USEC', nickname: settings.nickname };
  const d = await loadLoginUI();
  let outer = document.getElementById('sidesel');
  if (!outer) { outer = document.createElement('section'); outer.id = 'sidesel'; outer.className = 'screen front ln'; outer.setAttribute('aria-label', '选择阵营'); document.body.append(outer); }
  outer.replaceChildren(); showScreen('#sidesel');
  const stage = stageIn(outer, '选择阵营'); let viewport, step = 'side', side = null, hover = null, name = settings.nickname, error = '', done = false;
  const figs = {}, wait = {}; let redraw = () => {};
  const fig = s => { if (!figs[s] && !wait[s] && renderer && chars) wait[s] = renderFigure(renderer, chars, s, POSE[s]).then(f => { figs[s] = f; if (!done) redraw(); }).catch(e => console.warn('side figure', e)); return figs[s]; };
  return new Promise(resolve => {
    let saving = false, initialName = name;
    const finish = async () => {
      if (saving || done) return;
      let n = name.normalize('NFKC').trim().replace(/ +/g, ' '); if (!check(n)) { render(); return; }
      if (sync?.rec) {
        saving = true; outer.inert = true;
        try {
          n = n === initialName && sync.nickname ? sync.nickname : await sync.rename(n, initialName);
        } catch (err) {
          initialName = sync.nickname; error = err.message; render(); return;
        } finally { saving = false; outer.inert = false; }
      }
      settings.nickname = n; try { writeSafe('sdc_settings_v1', JSON.stringify(settings)); } catch { /* 本机存储满时只在这次会话里生效 */ }
      for (const node of document.querySelectorAll('[data-player]')) node.textContent = n;
      done = true; viewport.close(); removeEventListener('keydown', key); outer.classList.remove('show'); resolve({ side, nickname: n });
    };
    const check = n => {
      error = !n ? loc(d, 'ENicknameError/TooShort') : [...n].length > NAME_MAX ? loc(d, 'ENicknameError/CharacterLimit') : !NAME_RULE.test(n) ? loc(d, 'ENicknameError/WrongSymbol') : '';
      return !error;
    };
    const next = () => { if (step === 'side') { if (!side) return; step = 'face'; render(); outer.querySelector('.ln-name')?.focus(); } else finish(); };
    const back = () => { if (!saving && step === 'face') { step = 'side'; error = ''; render(); } };
    const key = e => { if (!outer.classList.contains('show') || !document.getElementById('prefs')?.hidden) return; if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); next(); } else if (e.key === 'Escape') back(); };
    addEventListener('keydown', key);
    const pick = s => { side = s; render(); };
    function render() {
      if (done) return;
      const focus = document.activeElement?.classList.contains('ln-name');
      stage.replaceChildren();
      const v = mount(d, 'EFTSideSelectionScreen', stage, viewport, (n, p) => {
        if (p === 'BG') n.active = false;   // 黑色 78% 遮罩画在 #sidesel 上, 连安全区一起盖住背景
        if (p === 'SideSelection') n.active = step === 'side';
        if (p === 'FaceSelection') n.active = step === 'face';
        if (p === 'PlayerModelViews') n.active = false;   // 原版运行时把三个 PlayerModelView 挪到 *ViewportPosition / PreviewPosition, 这里直接画在那几个矩形里
        if (p === 'HeadSelectionBearIcon') n.active = step === 'face' && side === 'BEAR';
        if (p === 'HeadSelectionUsecIcon') n.active = step === 'face' && side === 'USEC';
        if (/^SideDescriptions\/Additional(Bear|Usec)DesctiptionContainer$/.test(p)) n.active = step === 'side';   // 显隐在挂载后按 选中 / 悬停 切换
        // 场景里已存着布局组算好的矩形; pcSourceUI 的纵向布局不按可用宽度夹紧 TMP 的单行宽度, 这两层直接用存好的矩形
        if (/^SideDescriptions\/Additional(Bear|Usec)DesctiptionContainer(\/DesctiptionContainer(Bear|Usec))?$/.test(p)) for (const c of n.comps) if (['VerticalLayoutGroup', 'ContentSizeFitter'].includes(c.type)) c.enabled = false;
        for (const s of ['Bear', 'Usec']) {
          const t = `SideSelection/${s}UIElements/${s}ButtonPanel/AnimatedToggle`;
          if (p === t || p.startsWith(t + '/')) toggleState(d, n, p.slice(t.length + 1), side === s.toUpperCase() ? 'Highlighted' : 'Normal');
        }
        if (['FaceSelection/LeftPanel/FaceSelector', 'FaceSelection/LeftPanel/VoiceSelector'].includes(p)) n.active = false;   // 本作没有可换的脸和声音
        if (p.endsWith('NicknameInfoLabel')) setText(n, loc(d, 'Enter Nickname'));
        if (p.endsWith('NickNamePanel/UsedSymbols')) setText(n, error || loc(d, 'Used symbols: {0}').replace('{0}', [...name].length + '/' + NAME_MAX));
        if (p.endsWith('NickNameInputField (TMP)/Text Area/Text') || p.endsWith('Text Area/Placeholder')) setText(n, '');
      });
      const scale = +stage.dataset.scale || 1;
      for (const s of ['BEAR', 'USEC']) {
        const k = s === 'BEAR' ? 'Bear' : 'Usec';
        if (step === 'side') {
          figureInto(v.get(`SideSelection/${k}ViewportPosition`), fig(s), d, side === s);
          const choose = () => pick(s);
          bindPCButton(v.get(`SideSelection/${k}UIElements/${k}SelectionToggle`), choose, s);
          const tg = v.get(`SideSelection/${k}UIElements/${k}ButtonPanel/AnimatedToggle`);
          if (tg) { bindPCButton(tg, choose, s); tg.el.classList.toggle('on', side === s); tg.el.setAttribute('aria-pressed', String(side === s)); }
          for (const h of [v.get(`SideSelection/${k}UIElements/${k}SelectionToggle`), tg]) if (h) { h.el.onpointerenter = () => { hover = s; describe(); }; h.el.onpointerleave = () => { if (hover === s) { hover = null; describe(); } }; }
          const desc = v.get(`SideDescriptions/Additional${k}DesctiptionContainer`); if (desc) desc.el.hidden = false;
          readable(v.get(`SideDescriptions/Additional${k}DesctiptionContainer/DesctiptionContainer${k}/DescriptionLabel${k}`), scale);
        }
      }
      // 说明: 选中的阵营常显, 没选时跟着悬停 (只切显隐, 不重建 DOM, 免得吞掉正在进行的点击)
      const describe = () => { for (const k of ['Bear', 'Usec']) { const h = v.get(`SideDescriptions/Additional${k}DesctiptionContainer`); if (h) h.el.hidden = (side || hover) !== k.toUpperCase(); } };
      if (step === 'side') describe();
      if (step === 'face') {
        figureInto(v.get('FaceSelection/PreviewPosition'), fig(side), d, true);
        const field = v.get('FaceSelection/LeftPanel/NickNamePanel/NickNameInputField (TMP)/Text Area');
        if (field) {
          const input = document.createElement('input'); input.className = 'ln-name'; input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false;
          input.maxLength = 16; input.value = name; input.setAttribute('aria-label', loc(d, 'NICKNAME')); input.placeholder = loc(d, 'Choose your nickname');
          input.oninput = () => { name = input.value; check(name.trim()); const u = v.get('FaceSelection/LeftPanel/NickNamePanel/UsedSymbols'); setPCText(u, error || loc(d, 'Used symbols: {0}').replace('{0}', [...name].length + '/' + NAME_MAX)); u?.el.classList.toggle('ln-error', !!error); };
          field.el.append(input); if (focus) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
        }
        v.get('FaceSelection/LeftPanel/NickNamePanel/UsedSymbols')?.el.classList.toggle('ln-error', !!error);
      }
      const nb = v.get('ScreenDefaultButtons/NextButton'), bb = v.get('ScreenDefaultButtons/BackButton');
      bindPCButton(nb, next, loc(d, 'Next')); if (nb) { nb.el.dataset.lnButton = 'side-next'; nb.el.setAttribute('aria-disabled', String(step === 'side' && !side)); }
      bindPCButton(bb, back, loc(d, 'Back')); if (bb) { bb.el.dataset.lnButton = 'side-back'; bb.el.setAttribute('aria-disabled', String(step === 'side')); }
    }
    viewport = createPCViewport(outer, stage, render); redraw = render;
    if (window.sdc) window.sdc.launcherPose = POSE;
    render(); fig('BEAR'); fig('USEC');
  });
}
