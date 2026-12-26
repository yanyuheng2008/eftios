// settingsView.js - 设置界面, 照 PC 离线端 level44 的 SettingsScreen (布局数据 analysis/eft_ui/settings_*.json, tools/export_settings_ui.py; 样式 settings.css)。
// 页签 游戏 / 图像 / 后期 / 声音 / 控制 照离线端; 「触控」是手机才有的, 用同一套控件。离线端有而单机用不上的 (联机、显卡专用项、窗口模式) 不列。
// 文案优先用官方中文 (analysis/spt/ch.json 的 Settings/* 键)。改的是草稿, 点「保存」才写入并生效。
import { gyroHere, askGyro } from './gyro.js';
import { canFull, fullLabel, bindFull, IOS, standalone, HOME_STEPS } from './fullscreen.js';
import { comboOf } from './equipKeys.js';
import { settingsSelectLayer } from './settingsSelect.js';
import { controls, touchBoxes, placeControl, sized, isHidden, setHidden, SCALE, OPACITY, opacityOf } from './layout.js';
import { settings, STORAGE, defaults, limits, allowed, keyLabels, validName, formatKey, applySettings, applyEdges, PRESETS, PRESET_NAMES, CUSTOM, selectQuality, presetOf, outputSize, RESOLUTIONS, SHADOW_DIST, MOBILE } from './settings.js';
import { screen, UPSCALE_RATIO, measureRefresh } from './upscale.js';
import { perflog } from './perflog.js';
import { silenced } from './hearing.js';
import { writeSafe } from './saveStore.js';
import { schemeRows, cacheRows } from './cacheView.js';
import { tryUnstuck, unstuckHelp, unstuckLabel } from './raidUnstuck.js';

const $ = s => document.querySelector(s);
const clone = value => JSON.parse(JSON.stringify(value));
const touchable = () => (navigator.maxTouchPoints || 0) > 0;
const px = (w, h) => w + ' × ' + h;
const resolutionLabel = v => { const o = outputSize(v); return px(o.w, o.h) + (v === 100 ? '（原生）' : v > 100 ? '（超级采样 ' + v + '%）' : '（' + v + '%）'); };
const resolutionFits = v => v <= 100 || outputSize(v).ratio > (devicePixelRatio || 1) * v / 100 * .98;   // 超过画布上限的超采样档不列
const sceneSize = d => { const o = outputSize(d.resolution), k = UPSCALE_RATIO[d.upscale]; return [Math.round(o.w * k), Math.round(o.h * k), o.w, o.h]; };

// 一行 = [类型, 设置键, 名称, 选项 / 参数, 说明, [处理器, 显卡, 内存] 开销 0–3, 什么时候不能改 (返回原因)]
const UP_TIP = ['显卡够用时，画面最清楚', '几乎看不出差别', 'iPad、旗舰平板，只软一点', '手机、中端平板', '帧数不够时，看得出变软'];
// 刚才在战局里是谁在拖慢 (perflog 每 2 秒记一次, 开着界面的不算): 已经跑到上限 = 没得涨; 脚本占掉一帧的七成以上 = 处理器; 其余 = 显卡
const gain = () => { const p = perflog.recent; if (!p) return '进战局走一走再来看'; const top = Math.min(settings.fps || p.hz || 60, p.hz || 60); return p.gap <= 1000 / top * 1.06 ? '帧数已到上限' : p.cpu > p.gap * .7 ? '用处不大，处理器在拖' : '有用，显卡在拖'; };
const noUp = d => d.upscale ? '' : '先开超分辨率', noPost = d => d.postfx ? '' : '先开启后期特效';
const SHOW = ['保持显示', '自动隐藏', '保持隐藏'];   // 离线端 Ui/Settings/Visibility/*
let host = null;   // main.js 的 state (openSettings 时记下)
const prestigeBackup = () => host && !host.raid ? host.prestigeBackup?.() : null;
const TABS = [
  ['game', '游戏', () => [
    ...(host?.raid && !host.raid.ended ? [['action', 'unstuck', '角色脱困：', unstuckLabel(host.raid), unstuckHelp]] : []),
    ['text', 'nickname', '昵称'],
    ['select', 'menuBg', '主菜单背景：', ['工厂', '/ CyberTark /', '塔科夫热线'], '转生 2 级解锁「/ CyberTark /」，6 级解锁「塔科夫热线」。没解锁的不列。', null, null, v => !v || !!host?.menuBgOpen?.(v)],
    ...(host?.raid && !host.raid.ended ? [['action', 'leaveRaid', '退出战局：', '退出', '照离线端「离开战局」：什么都带不出来，安全箱和特殊装备槽以外的随身物品全部丢失，战绩记一次「离开」。']] : []),
    ['toggle', 'perf', '性能读数：', null, '战局里显示帧数、每帧耗时、3D 画面实际像素、绘制次数和三角形数。'],
    ['toggle', 'cross', '准星：', null, '只在腰射时显示，开镜时自动隐藏。'],
    ['toggle', 'clean', '纯净界面：', null, '战局里只留必要的读数和按键。打开时下面三项都不显示，关掉后各自照原来的设置。'],
    ['select', 'hudHealth', '健康状况：', SHOW, '左上角的人形：各部位血量和受伤图标。自动隐藏：血量或伤势有变化才出现，4 秒后淡出。隐藏时伤势照样能在背包的「健康」页看。'],
    ['toggle', 'hudMap', '雷达：', null, '左上角的圆形雷达：地形、楼层、撤离点和任务点，出了圈的贴在圈边、写着距离。点一下打开大地图。关掉以后，「地图」键和键盘 M 照样能看大地图。'],
    ['range', 'radarSize', '雷达大小：', '%', '位置可以在按键布局里拖。', null, d => d.hudMap ? '' : '先开雷达'],
    ['range', 'radarRange', '雷达范围：', ' 米', '圆圈里能看到多远。越小越清楚，越大看得越广。', null, d => d.hudMap ? '' : '先开雷达'],
    ['range', 'radarAlpha', '雷达底图不透明度：', '%', '只淡化底图，自己、撤离点和任务点不变淡。', null, d => d.hudMap ? '' : '先开雷达'],
    ['toggle', 'radarNorth', '雷达朝北固定：', null, '关：雷达跟着你的朝向转，前方永远朝上。开：正北永远朝上，转的是中间的箭头。', null, d => d.hudMap ? '' : '先开雷达'],
    ['select', 'hudStance', '耐力和姿势：', SHOW, '左下角的姿态、噪音、体力和能量。自动隐藏：姿势或体力有变化才出现，4 秒后淡出。'],
    ['toggle', 'malfGlow', '故障提醒：', null, '枪出故障、看出类型、排除完时，右下角亮红、黄、绿光。关掉后只留文字通知。'],
    ['toggle', 'exitBeam', '撤离点光柱：', null, '离线端没有光柱，这是本作加的。绿色是现在就能走的，黄色要先办一件事（比如通电），没开放的不显示；走近了会淡掉。'],
    ['range', 'opacity', '界面不透明度：', '%', '整体 HUD 的不透明度。只想淡化战斗按键，可在「触控」里调按键不透明度；两项会叠加。'],
    ['range', 'edgeX', 'UI 左右边距：', ' 像素', '界面离屏幕左右边多远。0 = 系统给的安全边距；圆角、刘海挡住了就调大，直角屏想更贴边就调小。拖动时会显示边框预览。'],
    ['range', 'edgeY', 'UI 上下边距：', ' 像素', '界面离屏幕上下边多远。0 = 系统给的安全边距；被圆角或底部横条挡住就调大。'],
    ['select', 'bagLayout', '战局背包布局：', ['自动', 'PC 原版', '手机布局'], '自动：手机、平板等触屏设备用手机布局，鼠标操作用 PC 离线端原版布局。下次打开背包生效。'],
    ['range', 'uiSize', '战局背包大小：', '%', '手机布局整体放大缩小格子、按钮和文字；PC 原版布局缩小时整块画面变小，放大时放大按钮、菜单和文字。'],
    ...(canFull() ? [['action', 'fullscreen', '全屏：', fullLabel(), '收起浏览器的网址栏。从屏幕边缘往里滑可以退出；下次打开网页，在首屏点「下一步」会自动回到全屏。']] : []),
    ...(IOS && !standalone() ? [['action', 'homeTip', '去掉网址栏：', '怎么做', '把网页添加到主屏幕，从桌面图标打开就没有网址栏。']] : []),
    ...(host?.profile && !host.raid ? [['action', 'wipeProfile', '重置存档：', '重置', '仓库、装备、战绩、商人进度、任务和技能全部清空，从选阵营重新开始。画质和按键设置不变。战局里不能用。']] : []),
    ...(prestigeBackup() ? [['action', 'restorePrestige', '转生前的存档：', '恢复', '回到转生之前的那一刻，只能用一次。转生以后玩的进度会没有。战局里不能用。']] : []),
  ]],
  ['graphics', '图像', d => [
    ['select', 'quality', '整体图像质量：', PRESET_NAMES, '只改带 ◆ 的选项，不改变帧数限制。单独改过其中任何一项就显示「自定义」。'],
    ['select', 'fps', '游戏内帧数限制：', allowed.fps.map(v => v ? String(v) : MOBILE ? '自动' : '不限'), (MOBILE ? '画质和帧数分开设置。想解除 30 帧限制，选「自动」或 60。自动会根据实际刷新率和运行情况调整。选了具体数字就一直往那个数跑，不会自动降。' : '') + '限低一点更省电、更不发热。120 只在网页真拿得到时列出。iPad 上 Safari 默认只给网页 60 帧，要 120：系统设置 → App → Safari → 高级 → 功能标志，关掉「Prefer Page Rendering Updates near 60fps」，再完全退出 Safari 重开；低电量模式也要关。选 120 时 3D 画面会稍软一点。', null, null, v => v !== 120 || screen.refresh >= 100 || d.fps === 120],
    ['custom', 'schemeGfx', '', schemeRows('gfx')],
    ['select', 'resolution', '屏幕分辨率：', RESOLUTIONS.map(resolutionLabel), '画布的实际像素。开了超分辨率以后，3D 画面按更低的分辨率画，再放大到这个尺寸；界面文字始终是屏幕原生分辨率。', [0, 3, 2]],
    ['select', 'upscale', '超分辨率：', ['关闭', '很清晰 77%', '清晰 65%', '适中 57%', '省显卡 50%'], '3D 画面缩小来画，再放大到屏幕分辨率。只有显卡忙不过来时才涨帧；是处理器在拖的话开了也没用，下面一行会告诉你是哪种。百分比是长和宽各缩到多少：77% 少画四成像素，65% 少画近六成，57% 少画三分之二，50% 少画四分之三。', [0, 1, 1]],
    ['info', 'upTip', '这一档适合：', () => UP_TIP[d.upscale]],
    ['info', 'upGain', '开超分有没有用：', gain],
    ['select', 'algo', '超分算法：', ['新版（推荐）', 'SGSR 1', 'AMD FSR 1'], '新版：把抗锯齿的两个采样点拆开，用来摆正栏杆、电线、铁丝网和树叶的边缘，地面和墙也更清楚；只看当前一帧，没有拖影。SGSR 1、FSR 1 是以前的做法，更糊一点，留着对比用。', [0, 1, 1], noUp],
    ['info', 'scene', '3D 画面实际尺寸：', () => { const [w, h, W, H] = sceneSize(d); return d.upscale ? px(w, h) + '  →  ' + px(W, H) : px(w, h); }],
    ['range', 'sharp', '锐化：', '%', '补回放大丢掉的清晰度，不会出现白边。新版超分只锐化有细节的地方，天空和平整的墙不动。开超分时建议 30–60%；不开超分时也能用。0 = 关闭。', [0, 1, 0]],
    ['toggle', 'dynRes', '动态分辨率：', null, '帧数不够时自动把 3D 画面再缩小一点（最多缩到六成），够了再慢慢升回来。', [0, 1, 0]],
    ['select', 'aa', '抗锯齿：', ['关闭', 'FXAA', 'MSAA 2×', 'MSAA 4×'], 'MSAA：边缘最干净，铁丝网和树叶也有效，4× 最费显卡，预设最高只用 2×。FXAA：便宜，但画面会变软。开着新版超分时它自带 2×，这里选「关闭」「FXAA」「2×」都一样，选 4× 边缘再干净一点。', [0, 2, 2]],
    ['select', 'textures', '纹理质量：', ['低', '中', '高'], '场景贴图最大用到 256 / 512 / 全部像素，越低越省显存（海关电脑实测 0.15 / 0.56 / 2.3 GB）。电脑上改了会重新载入贴图，有几秒是糊的。', [0, 1, 3]],
    ['select', 'shadows', '阴影质量：', ['关闭', '低', '中', '高'], '阴影分三层：会动的人和门、近处、远处。低：近处清楚，远处粗。中：更细，边缘平滑。高：离遮挡物越远影子越软。静止的阴影分很多帧慢慢画，不会一下子卡住。', [2, 2, 1]],
    ['steps', 'shadowDist', '阴影可见度：', SHADOW_DIST.map(v => v + ' 米'), '远处那层阴影到多远。越远越糊；近处的不受影响。', [1, 1, 0], v => v.shadows ? '' : '先开阴影'],
    ['toggle', 'ao', '环境遮蔽：', null, '墙角、箱子底下、草根这些光进不去的地方压暗一点，东西看起来是放在地上的。只多两趟半分辨率的计算，不多画场景。', [0, 2, 0]],
    ['steps', 'lodDetail', '物品和地形细节：', ['低', '中', '高', '极高'], '模型换成简化版的距离，和地形起伏的精细程度。主要影响三角形数。', [1, 2, 1]],
    ['steps', 'viewDist', '整体可见度：', ['近', '中', '远', '极远'], '物件多远消失。主要影响绘制次数，处理器吃紧时先调低它。', [3, 2, 1]],
    ['select', 'aniso', '各向异性过滤：', ['关闭', '2×', '4×', '8×', '16×'], '斜着看的路面、墙面更清楚。改了会重新载入贴图。', [0, 1, 0]],
    ['select', 'grass', '草和小物件：', ['关闭', '稀疏', '标准', '茂密'], '草的疏密和多远以内有草（关闭 = 完全没有草），以及小物件多远消失。', [1, 2, 0]],
    ['toggle', 'autoQuality', '动态性能调节：', null, '画面过重时先降低远处大件模型的细节；帧数还是上不去，再让远处和很小的物件早一点消失，稳住以后会自己放回来。', [0, 1, 0]],
    ['toggle', 'pip', '镜内放大：', null, '开：只有镜片里放大，和离线端一样，但开倍镜时整个场景要多画一遍。关：整个画面一起放大，开倍镜时帧数更高。机瞄和红点不受影响。'],
    ['toggle', 'lens', '目镜透视：', null, '开：没开镜时从倍镜目镜也能看见放大的画面和一圈黑影，和真倍镜一样。关：没开镜时镜片是黑的，和离线端一样。几乎不影响帧数。'],
    ['select', 'lightStyle', '光影风格：', ['柔和', '原版'], '柔和：暗部不压黑，阴影软边，更看得清。原版：照离线端的光照和色调曲线。'],
    ['range', 'lightPower', '光影强度：', '%', '太阳和影子的冷暖对比、灯的光晕、地面反光、空气里的光、逆光的树叶，一起加强或减弱。0 = 平光，100 = 默认。保存后马上生效，几乎不影响帧数。', null, d => d.lightStyle ? '原版风格不用调' : ''],
  ]],
  ['postfx', '后期', () => [
    ['toggle', 'postfx', '开启后期特效', null, '下面几项都是默认值时没有任何开销。只影响战局和藏身处的 3D 画面。'],
    ['range', 'brightness', '亮度：', '%', null, [0, 1, 0], noPost],
    ['range', 'saturation', '饱和度：', '', null, [0, 1, 0], noPost],
    ['range', 'clarity', '清晰度：', '', '加强中间调的局部对比，看远处轮廓更清楚。', [0, 2, 0], noPost],
    ['range', 'vibrance', '鲜艳度：', '', '只加强本来不鲜艳的颜色。', [0, 1, 0], noPost],
  ]],
  ['sound', '声音', () => [
    ['range', 'master', '整体音量：', '%'], ['range', 'guns', '枪声音量：', '%'], ['range', 'steps', '脚步声音量：', '%'], ['range', 'interface', '主界面音量：', '%'], ['range', 'alerts', '战况提示音量：', '%'],
    ['range', 'music', '音乐音量：', '%'], ['toggle', 'raidEndMusic', '战局结束音乐：', null, '开：战局一结束就放音乐。关：回到主菜单才放。'],
    ['action', 'gunPreview', '试听枪声：', '试听'], ['action', 'preview', '试听提示音：', '试听'],
  ]],
  ['control', '控制', () => [
    ['select', 'control', '操作方式：', ['触屏', '键鼠'], '点屏幕、动鼠标都不会自动切换，只认这里。保存后马上换；键鼠模式下，手机也能点战局右上角的齿轮回到这里改回来。'],
    ['custom', 'schemeCtl', '', schemeRows('ctl')],
    ['note', '', '点击战局画面锁定鼠标，Esc 释放。兼容模式下直接移动鼠标转向；碰到屏幕边缘时，按住 ~ 键把指针移回中央，松开继续转向。左键开火，右键开镜，滚轮切枪；开镜后滚轮调节可变倍瞄具，按住探头键时滚轮微调幅度。锁定后按住中键转头看。'],
    ['range', 'mouse', '鼠标灵敏度：', '%'], ['range', 'ads', '鼠标灵敏度（瞄准时）：', '%'], ['select', 'hold', '开镜方式：', ['点按', '按住']], ['toggle', 'invert', '反转 Y 轴：'],
    ['keys', '移动', ['forward', 'back', 'left', 'right', 'sprint', 'jump', 'crouch', 'prone', 'leanleft', 'leanright', 'freelook']],
    ['keys', '武器', ['w1', 'w2', 'w3', 'knife', 'grenade', 'reload', 'checkmag', 'checkchamber', 'firemode', 'inspect', 'patrol', 'checkmode', 'sight', 'zoomin', 'zoomout', 'breath', 'zeroup', 'zerodown', 'tactical', 'fold']],
    ['keys', '其他动作', ['interact', 'inventory', 'exits', 'map', 'health', 'med', 'goggles', 'headlight', 'comms', 'voice']],
  ]],
  ['touch', '触控', () => [
    ['select', 'control', '操作方式：', ['触屏', '键鼠'], '点屏幕、动鼠标都不会自动切换，只认这里。保存后马上换；键鼠模式下，手机也能点战局右上角的齿轮回到这里改回来。'],
    ['custom', 'schemeCtl', '', schemeRows('ctl')],
    ['action', 'layout', '战斗按键布局：', '调整布局', '每个按键都能单独拖动、调大小、不透明度、隐藏，也能单独恢复。'], ['range', 'size', '按键大小：', '%'], ['range', 'keyOpacity', '按键不透明度：', '%', '0% 全透明，100% 最清楚；触控区域不变，不影响雷达、血量和武器栏。布局里单独设置的按键优先使用自己的值。'], ['toggle', 'leftFire', '左侧开火键：'], ['toggle', 'labels', '按键文字：'], ['toggle', 'uiPinch', '双指放大界面：', null, '仓库、商人、藏身处等页面用两根手指放大。容易误触，默认关。'],
    ['range', 'turn', '转向灵敏度：', '%'], ['range', 'ads', '开镜灵敏度：', '%'], ['select', 'hold', '开镜方式：', ['点按', '按住']], ['toggle', 'aimLock', '禁止开镜键转动视角：', null, '开着：手指在开镜键上怎么滑，视角都不动。'], ['toggle', 'fireLock', '禁止开火键转动视角：', null, '打开以后，按着开火不能再拖动压枪。'], ['toggle', 'invert', '反转垂直视角：'],
    ['select', 'gyro', '陀螺仪瞄准：', ['关闭', '开镜时', '总是开启']], ...[['gyroSensitivity', '不开镜', d => d.gyro === 2 ? '' : d.gyro ? '「总是开启」时才用得到' : '先开陀螺仪瞄准', '100% = 手机转 1 度，视角转 2 度。左右两边的减号加号每次调 1%，按住连着调。'], ['gyroAds', '机瞄 / 红点'], ['gyro2', '2 倍镜'], ['gyro4', '3～4 倍镜', null, '倍镜里会按倍率自动变慢，这里是在那之上再调。'], ['gyro8', '5～8 倍镜'], ['gyro9', '8 倍以上'], ['gyroV', '上下力度', null, '只管上下，100% = 和左右一样。']].map(([k, t, off, tip]) => ['range', k, '陀螺仪 · ' + t + '：', '%', tip, null, off || (d => d.gyro ? '' : '先开陀螺仪瞄准')]), ['toggle', 'gyroInvert', '陀螺仪上下反转：'], ['toggle', 'gyroInvertX', '陀螺仪左右反转：'],
    ['select', 'fixedStick', '摇杆位置：', ['跟随手指', '固定']], ['select', 'sprint', '冲刺锁定：', ['手动', '上推冲刺', '上推锁定']], ['select', 'leanMode', '探头方式：', ['按住', '点按', '横滑微调'], '左右探头键横向拖动可以微调幅度。'],
  ]],
  ['cache', '缓存', () => [['custom', 'cache', '', cacheRows]]],
];

function element(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
function button(text, callback, cls = '') { const el = element('button', cls, text); el.type = 'button'; el.onclick = callback; return el; }

// 战斗按键布局编辑器: 点一个部件选中 → 拖动、调大小、不透明度、隐藏、单独恢复。改的是副本, 点「完成」才写回草稿
function editLayout(draft, done) {
  const pane = $('#layout-editor'), board = $('#layout-board'), tools = $('#layout-tools'), size = $('#layout-size'), alpha = $('#layout-opacity');
  const work = clone(draft), nodes = new Map(); let safe, rects, picked = null;
  pane.hidden = false; board.replaceChildren(); tools.style.translate = ''; [size.min, size.max] = SCALE; [alpha.min, alpha.max] = OPACITY;
  work.layoutOpacity ||= {};
  const choose = $('#layout-choose');
  choose.replaceChildren(new Option('选择按键', ''));
  choose.onpointerdown = ev => ev.stopPropagation();
  choose.onchange = () => {
    const id = choose.value; choose.value = '';
    if (!nodes.has(id)) return;
    pick(id);
    const r = nodes.get(id).getBoundingClientRect(), w = tools.offsetWidth;
    at = [Math.max(0,(innerWidth-w)/2-6) * (r.left+r.width/2 >= innerWidth/2 ? -1 : 1),0];
    tools.style.translate = at[0]+'px 0';
  };
  const previewAlpha = id => id === 'battle-settings' ? 100 : opacityOf(work,id === 'runlock' && work.layoutOpacity.runlock == null ? 'stick' : id);
  const scaleOf = id => work.layoutScale[id] ?? 100, boxOf = id => sized(rects[id], safe, scaleOf(id));
  for (const [id, title] of Object.entries(controls)) {
    if (draft.clean && ['bodyp', 'minimap', 'stance'].includes(id)) continue;   // 「纯净界面」开着: 这三块整个不显示, 摆了也看不到
    const source = document.getElementById(id);
    const e = element('button', 'layout-part'); e.type = 'button'; e.dataset.control = id;
    const preview = element('span', 'layout-preview'); preview.setAttribute('aria-hidden', 'true');
    if (source.classList.contains('btn')) preview.append(source.querySelector('.ico').cloneNode(true));
    e.append(preview, element('span', 'layout-title', title));
    if (!['ammo', 'bodyp', 'stance', 'prompt'].includes(id)) e.classList.add('round');
    choose.add(new Option(title,id));
    board.append(e); nodes.set(id, e);
    let drag;
    e.onfocus = () => pick(id);
    e.onpointerdown = ev => {
      if (drag) return;
      ev.preventDefault(); pick(id); e.setPointerCapture(ev.pointerId);
      const r = e.getBoundingClientRect();
      drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, dx: r.left + r.width / 2 - ev.clientX, dy: r.top + r.height / 2 - ev.clientY, on: false };
    };
    e.onpointermove = ev => {
      if (drag?.id !== ev.pointerId) return;
      if (!drag.on) { if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 4) return; drag.on = true; e.classList.add('dragging'); }   // 只是点一下选中: 不挪
      work.layout[id] = placeControl(e, boxOf(id), safe, [(ev.clientX + drag.dx) / innerWidth, (ev.clientY + drag.dy) / innerHeight]);
      if (id === 'stick' && !work.layout.runlock) paint(); else panel();
    };
    e.onlostpointercapture = () => { drag = null; e.classList.remove('dragging'); };
  }
  // 面板: 选中的是哪一个、多大、藏没藏
  function panel() {
    const id = picked, off = id && isHidden(work, id), k = id ? scaleOf(id) : 100;
    $('#layout-name').textContent = id ? controls[id] + (off ? '（已隐藏）' : '') : '点一个按键来调整'; tools.classList.toggle('none', !id);
    size.value = k; $('#layout-percent').textContent = k + '%'; size.disabled = !id; $('#layout-smaller').disabled = !id || k <= SCALE[0]; $('#layout-bigger').disabled = !id || k >= SCALE[1];
    const gear = id === 'battle-settings', lock = id === 'runlock';
    const hide = $('#layout-hide'); hide.disabled = !id || gear || lock; hide.textContent = off ? '显示' : '隐藏'; hide.setAttribute('aria-pressed', String(!!off));
    const own = id && Object.hasOwn(work.layoutOpacity, id), a = id ? previewAlpha(id) : 100;
    alpha.value = a; alpha.disabled = !id || gear; $('#layout-opacity-percent').textContent = a + '%';
    $('#layout-opacity-help').textContent = gear ? '设置入口保持可见，可移动和缩放。' : lock ? '只调整解锁键，上滑锁定仍跟随摇杆。' : id === 'prompt' ? '搜索、开门、拾取共用此键，准星不动。' : '0% 仍可操作；编辑轮廓和名称保留。';
    $('#layout-opacity-mode').textContent = own ? '单独设置' : '使用默认值'; $('#layout-opacity-default').disabled = !own;
    $('#layout-one').disabled = !id || !off && k === 100 && !work.layout[id] && !own;
  }
  function pick(id) { picked = id; nodes.forEach((el, k) => el.classList.toggle('picked', k === id)); panel(); }
  function paint() {
    safe = board.getBoundingClientRect(); if (!safe.width) return; rects = touchBoxes(safe,work);
    nodes.forEach((el, id) => { placeControl(el, boxOf(id), safe, work.layout[id]); el.classList.toggle('off', isHidden(work, id)); el.style.setProperty('--preview-opacity',id==='battle-settings' ? 1 : previewAlpha(id)/100*(work.opacity/100)); }); panel();
  }
  function resize(k) { if (!picked) return; k = Math.min(SCALE[1], Math.max(SCALE[0], Math.round(k / 5) * 5)); if (k === 100) delete work.layoutScale[picked]; else work.layoutScale[picked] = k; paint(); }
  function reset(id) { delete work.layout[id]; delete work.layoutScale[id]; delete work.layoutOpacity[id]; if (isHidden(work, id)) setHidden(work, id, false); }
  size.oninput = () => resize(+size.value); $('#layout-smaller').onclick = () => resize(scaleOf(picked) - 5); $('#layout-bigger').onclick = () => resize(scaleOf(picked) + 5);
  alpha.oninput = () => { if (picked) { work.layoutOpacity[picked] = Math.max(OPACITY[0],Math.min(OPACITY[1],+alpha.value)); paint(); } };
  $('#layout-opacity-default').onclick = () => { if (picked) { delete work.layoutOpacity[picked]; paint(); } };
  $('#layout-hide').onclick = () => { if (picked) { setHidden(work, picked, !isHidden(work, picked)); paint(); } };
  $('#layout-one').onclick = () => { if (picked) { reset(picked); paint(); } };
  // 面板挡住了要调的按键: 按住标题拖开
  const grip = $('#layout-grip'); let hold = null, at = [0, 0];
  grip.onpointerdown = ev => { ev.preventDefault(); grip.setPointerCapture(ev.pointerId); const r = tools.getBoundingClientRect(); hold = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, at: [...at], lo: [at[0] - r.left, at[1] - r.top], hi: [at[0] + innerWidth - r.right, at[1] + innerHeight - r.bottom] }; };
  grip.onpointermove = ev => { if (hold?.id !== ev.pointerId) return; at = [ev.clientX - hold.x, ev.clientY - hold.y].map((d, i) => Math.min(hold.hi[i], Math.max(hold.lo[i], hold.at[i] + d))); tools.style.translate = at[0] + 'px ' + at[1] + 'px'; };
  grip.onlostpointercapture = () => { hold = null; };
  const observer = new ResizeObserver(() => {
    const r = board.getBoundingClientRect();
    if (safe && (safe.width !== r.width || safe.height !== r.height)) { at = [0, 0]; tools.style.translate = ''; }
    paint();
  }); observer.observe(board); paint();
  function finish(save) {
    observer.disconnect(); if (save) Object.assign(draft, work);
    pane.hidden = true; board.replaceChildren(); done(save);
  }
  $('#layout-default').onclick = () => { for (const id of nodes.keys()) reset(id); paint(); };
  $('#layout-cancel').onclick = () => finish(false); $('#layout-ok').onclick = () => finish(true);
  // 快速拖动松手后的首次轻点，部分触屏浏览器只派发 touchend，不合成 click。
  // 只接管在「完成」按钮内开始、结束的单指轻点，滚动和多指手势不提交。
  const ok = $('#layout-ok');
  let startTap;
  ok.ontouchstart = e => { startTap = e.touches.length === 1 ? e.touches[0] : null; };
  ok.ontouchcancel = () => { startTap = null; };
  ok.ontouchmove = e => {
    const t = e.touches[0];
    if (startTap && (e.touches.length !== 1 || Math.hypot(t.clientX-startTap.clientX,t.clientY-startTap.clientY)>10)) startTap = null;
  };
  ok.ontouchend = e => {
    const t = e.changedTouches[0], start = startTap; startTap = null;
    if (!start || e.touches.length || !e.cancelable || t.identifier !== start.identifier || document.elementFromPoint(t.clientX,t.clientY) !== ok) return;
    e.preventDefault(); ok.click();
  };
}

// 拖 UI 边距时马上生效, 并画一圈框让人看清界面的边在哪, 停手 1.5 秒后消失
let edgeTimer = 0;
function previewEdges(draft) {
  applyEdges(draft, false); let f = document.getElementById('edge-frame'); if (!f) { f = element('div'); f.id = 'edge-frame'; f.setAttribute('aria-hidden', 'true'); document.body.append(f); }
  clearTimeout(edgeTimer); edgeTimer = setTimeout(() => f.remove(), 1500);
}

// 上次停在哪一页、滚到哪 (用户 2026-12-22: 每次打开都跳回画质)。记在这台设备上, 不进账号存档
const LAST = 'sdc_pref_tab'; let last = null;
const lastTab = () => { if (!last) { let id = null; try { id = localStorage.getItem(LAST); } catch { /* 隐私模式 */ } last = { id: id || 'graphics', top: 0 }; } return last; };
const remember = (id, top) => { if (lastTab().id !== id) try { localStorage.setItem(LAST, id); } catch { /* 记不住就算了 */ } last = { id, top }; };
// tab: 页签 id ('game' / 'graphics' / 'postfx' / 'sound' / 'control' / 'touch' / 'cache'), 不给 = 上次那一页
export function openSettings(state, tab = null) {
  const back = tab ? null : lastTab(); tab ??= back.id;
  const panel = $('#prefs'); if (!panel.hidden) return; host = state;
  const wasPlaying = state.raid && !state.raid.paused; if (wasPlaying) state.raid.pause(true);
  const draft = clone(settings), rows = $('#pref-rows'), nav = $('#pref-nav'), message = $('#pref-message'), tip = $('#pref-tip'), ask = $('#pref-ask');
  const tabs = TABS.filter(t => t[0] !== 'touch' || touchable()); if (!tabs.some(t => t[0] === tab)) tab = 'graphics';
  let pendingKey = null, editing = false, requesting = false, blockers = [];
  const before = document.activeElement, selects = settingsSelectLayer(panel);
  panel.classList.toggle('touch', matchMedia('(pointer:coarse)').matches); panel.classList.toggle('in-raid', !!state.raid);
  panel.hidden = false; tip.hidden = ask.hidden = true; nav.replaceChildren(); message.textContent = '';
  const alert = t => { message.textContent = t; };
  const changed = () => JSON.stringify(draft) !== JSON.stringify(settings);
  let initialName = draft.nickname;
  async function close(save) {
    if (requesting || editing) return;
    if (save) {
      draft.nickname = draft.nickname.normalize('NFKC').trim().replace(/ +/g, ' ');
      if (!validName(draft.nickname)) { show('game'); alert('昵称需为 1 至 8 个汉字、字母、数字、空格、下划线或短横线。'); return; }
      const sync = state.account?.sync;
      if (sync?.rec) {
        if (draft.nickname === initialName) draft.nickname = sync.nickname || settings.nickname;
        else if (state.raid) { ask.hidden = true; show('game'); alert('请在战局结束后修改市场昵称。'); return; }
        else {
          requesting = true; panel.inert = true; ask.hidden = true; alert('正在核对昵称…');
          try { draft.nickname = initialName = await sync.rename(draft.nickname, initialName); }
          catch (err) {
            initialName = sync.nickname || initialName; show('game'); alert(err.message);
            return;
          } finally { panel.inert = false; requesting = false; }
        }
      }
      try { writeSafe(STORAGE, JSON.stringify(draft)); } catch { alert('浏览器的存储空间满了，设置没存下来。可以在「缓存」页清掉素材再试。'); return; }
      Object.assign(settings, draft); applySettings(state);
    }
    if (draft.edgeX !== settings.edgeX || draft.edgeY !== settings.edgeY) applyEdges();   // 没保存: 边距退回去
    selects.dispose(); state.audio?.configure(settings); panel.hidden = true; rows.replaceChildren(); nav.replaceChildren(); tip.hidden = ask.hidden = true;
    document.removeEventListener('keydown', onKey, true); document.removeEventListener('keyup', onUp, true); document.removeEventListener('mousedown', onMiddle, true); removeEventListener('resize', onSize); if (wasPlaying) state.raid?.pause(false); before?.focus({ preventScroll: true });
  }
  // 返回: 有改动先问 (离线端「部分设置已改变。你想要保存它们吗？」)
  function leave() { if (requesting || editing) return; if (!ask.hidden) { ask.hidden = true; return; } if (changed()) { ask.hidden = false; $('#pref-keep').focus({ preventScroll: true }); } else close(false); }
  function onKey(ev) {
    if (selects.key(ev)) return;
    if (editing) { if (ev.key === 'Escape') $('#layout-cancel').click(); return; }
    if (pendingKey) {
      ev.preventDefault(); ev.stopPropagation(); if (ev.repeat) return;
      if (/^Alt/.test(ev.code)) return;   // 可能是组合的前一半: 单独松开才算 Alt 自己 (onUp)
      bind(comboOf(ev)); return;
    }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); leave(); }
    else if (ev.key === 'Enter' && ev.target.id === 'pref-nickname' && !ev.isComposing) close(true);
  }
  function bind(code) {
    if (code !== 'Escape' && code !== 'AltEscape' && /^[A-Za-z0-9]{1,24}$/.test(code)) { const old = Object.keys(draft.keys).find(k => draft.keys[k] === code); if (old) draft.keys[old] = draft.keys[pendingKey]; draft.keys[pendingKey] = code; }
    pendingKey = null; draw(true);
  }
  // 按键也能绑鼠标中键 (离线端自由查看的默认键); 左右键留给开火和开镜
  function onMiddle(ev) { if (!pendingKey || editing || ev.button !== 1) return; ev.preventDefault(); ev.stopPropagation(); bind('Mouse2'); }
  function onUp(ev) { if (pendingKey && /^Alt/.test(ev.code)) { ev.preventDefault(); ev.stopPropagation(); bind(ev.code); } }
  // 说明框 (离线端 SettingsTooltip): 鼠标停在一行上显示; 触屏点名称显示, 点别处收起
  function hint(row, name, text, use, reason) {
    if (!text && !use && !reason) { tip.hidden = true; return; }
    tip.replaceChildren(); if (reason) tip.append(element('i', 'pref-tip-why', '* ' + reason)); if (text) tip.append(element('p', '', text));
    if (use) { const box = element('div', 'pref-use'); [['处理器', use[0]], ['显卡', use[1]], ['内存', use[2]]].forEach(([label, v], i) => { if (!v) return; const s = element('span', 'u' + v, label + ' ' + ['', '低', '中', '高'][v]); s.prepend(element('i', 'pref-hw h' + i)); box.append(s); }); if (box.children.length) tip.append(box); }
    tip.hidden = false; const r = row.getBoundingClientRect(), p = $('.pref-panel').getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, right = p.right + 12 + w < innerWidth - 8;
    // 右边放得下就放面板右边 (离线端的位置), 否则压在这一行下面 / 上面
    const x = right ? p.right + 12 : Math.max(8, Math.min(r.left, innerWidth - w - 8)), y = right ? r.top : r.bottom + h + 6 < innerHeight ? r.bottom + 4 : r.top - h - 4;
    Object.assign(tip.style, { left: x + 'px', top: Math.max(8, Math.min(y, innerHeight - h - 8)) + 'px' });
  }
  const sync = () => { for (const f of blockers) f(); };
  function touched(key) {
    if (key === 'quality') return;
    if (key !== 'fps' && key in PRESETS[0]) { draft.quality = presetOf(draft); const q = $('#pref-quality'); if (q) { q.querySelector('option[value="' + CUSTOM + '"]').hidden = draft.quality !== CUSTOM; if (q.selectedIndex !== draft.quality) { q.selectedIndex = draft.quality; q.dispatchEvent(new Event('sync')); } } }
    sync();
  }
  function keyRow(host, k) {
    const id = 'pref-' + (k === 'back' ? 'key-back' : k), row = element('div', 'pref-key'), label = element('label', '', keyLabels[k]); label.htmlFor = id;
    const b = button(formatKey(draft.keys[k]), () => { if (pendingKey) draw(true); pendingKey = k; const cur = document.getElementById(id); cur.textContent = '按任意键...'; cur.classList.add('listening'); alert('按 Esc 取消，和别的动作冲突时自动互换。'); }, 'pref-bind');
    b.id = id; b.setAttribute('aria-label', keyLabels[k]); row.append(label, b); host.append(row);
  }
  function show(id) { tab = id; draw(); remember(id, 0); }
  function draw(keep = false) {
    const scroll = keep ? rows.scrollTop : 0; selects.reset(); rows.replaceChildren(); alert(''); pendingKey = null; blockers = []; tip.hidden = true; rows.dataset.tab = tab; $('#pref-reset').hidden = tab === 'cache';   // 缓存页没有「默认值」
    [...nav.children].forEach(n => n.setAttribute('aria-pressed', String(n.dataset.tab === tab)));
    let table = null;
    for (const [kind, key, name, opts, text, use, blocked, filter] of tabs.find(t => t[0] === tab)[2](draft)) {
      if (kind === 'note') { rows.append(element('div', 'pref-note', name)); continue; }
      if (kind === 'custom') { rows.append(opts({ draft, state, say: alert, redraw: () => { draw(true); sync(); }, selects, button, element })); continue; }
      if (kind === 'keys') {
        if (!table) { table = element('div', 'pref-keys'); for (let i = 0; i < 2; i++) { const h = element('div', 'pref-key head'); h.append(element('span', '', '动作'), element('span', '', '按键')); table.append(h); } rows.append(table); }
        table.append(element('div', 'pref-group', key)); for (const k of name) keyRow(table, k); continue;
      }
      const row = element('div', 'pref-row pref-' + kind), label = element('label', '', name), id = 'pref-' + key; if (key !== 'fps' && key in PRESETS[0]) label.append(element('i', 'pref-dot', '◆'));
      row.append(label); rows.append(row); label.htmlFor = id; let widget, value = null;
      if (kind === 'select') {
        widget = element('select'); const values = allowed[key] || [false, true];
        opts.forEach((t, i) => { const o = element('option', '', t); o.value = i; if (filter && !filter(values[i]) || key === 'resolution' && !resolutionFits(values[i]) && values[i] !== draft[key] || key === 'quality' && i === CUSTOM && draft.quality !== CUSTOM) o.hidden = true; widget.append(o); });
        widget.selectedIndex = values.indexOf(draft[key]);
        widget.onchange = async () => {
          const v = values[widget.selectedIndex];
          if (key === 'gyro' && v) {
            requesting = true; widget.disabled = true;
            try { if (!gyroHere()) throw Error('这台设备用不了陀螺仪：要用 https 的网址打开，而且设备得有陀螺仪。'); if (!await askGyro()) throw Error('没拿到体感权限。关掉这个网页重新打开，再点一次并选「允许」。'); }
            catch (e) { alert(e.message); widget.selectedIndex = values.indexOf(draft[key]); return; }
            finally { requesting = false; widget.disabled = false; }
          }
          const was = draft[key]; draft[key] = v;
          if (key === 'quality') { selectQuality(draft, v); draw(true); return; }
          if (key === 'upscale' && !was && v && !draft.sharp) { draft.sharp = 40; touched(key); draw(true); return; }   // 从关到开: 锐化还是 0 的话补上默认的 40%
          touched(key);
        };
      } else if (kind === 'toggle') {
        widget = button('', () => { draft[key] = !draft[key]; paint(); touched(key); }, 'pref-switch');
        const paint = () => widget.setAttribute('aria-checked', String(draft[key])); widget.setAttribute('role', 'switch'); widget.append(element('i')); paint();
      } else if (kind === 'range' || kind === 'steps') {
        const list = kind === 'steps' ? allowed[key] : null; widget = element('input'); widget.type = 'range'; [widget.min, widget.max] = list ? [0, list.length - 1] : limits[key]; widget.value = list ? list.indexOf(draft[key]) : draft[key];
        value = element('output'); value.htmlFor = id; const wrap = element('div', 'pref-slider'), track = element('div', 'pref-track');
        if (list) for (let i = 0; i < list.length; i++) { const n = element('i', 'pref-notch'); n.style.setProperty('--at', i / (list.length - 1)); track.append(n); }
        track.append(widget); wrap.append(track, value); row.append(wrap);
        if (/^gyro/.test(key)) {   // 一格一格微调: 手机上滑条拖不准
          const nudge = (text, by, say) => { const b = button(text, () => {}, 'pref-step'); b.setAttribute('aria-label', name.replace('：', '') + say); let t = 0; const go = () => { if (widget.disabled) return; widget.value = +widget.value + by; widget.oninput(); }, stop = () => { clearTimeout(t); t = 0; };
            b.onclick = e => { if (!e.detail) go(); }; b.onpointerdown = e => { if (e.button) return; e.preventDefault(); stop(); go(); const again = () => { if (!b.isConnected) return stop(); go(); t = setTimeout(again, 60); }; t = setTimeout(again, 400); }; b.onpointerup = b.onpointercancel = b.onpointerleave = stop; b.oncontextmenu = e => e.preventDefault(); return b; };
          track.before(nudge('−', -1, '减 1')); value.before(nudge('+', 1, '加 1'));
        }
        const paint = () => { const n = +widget.value; draft[key] = list ? list[n] : n; value.textContent = list ? opts[n] : n + (opts || ''); widget.setAttribute('aria-valuetext', value.textContent); };
        widget.oninput = () => { paint(); if (tab === 'sound') state.audio?.configure(draft); if (key === 'edgeX' || key === 'edgeY') previewEdges(draft); touched(key); }; paint();
      } else if (kind === 'info') { widget = element('output', 'pref-value'); blockers.push(() => { widget.textContent = opts(); }); }
      else if (kind === 'text') {
        widget = element('input'); widget.type = 'text'; widget.autocomplete = 'off'; widget.spellcheck = false; widget.maxLength = 8; widget.value = draft.nickname;
        if (state.raid && state.account?.sync?.rec) { widget.readOnly = true; widget.title = '战局结束后可以修改昵称'; }
        const used = element('small'), count = () => { used.textContent = '使用的符号：' + [...widget.value].length + '/8'; }; row.append(used); count();
        widget.oninput = () => { draft.nickname = widget.value; count(); alert(''); };
      } else if (key === 'layout') widget = button(opts, () => { editing = true; editLayout(draft, save => { editing = false; if (save) { draw(true); alert('布局改好了，点「保存」生效。'); } }); }, 'pref-bind');
      else if (key === 'unstuck') {
        const raid = state.raid;
        widget = button(opts, () => {
          if (!widget.isConnected || state.raid !== raid || !raid.paused) return;
          const result = tryUnstuck(raid);
          widget.textContent = unstuckLabel(raid);
          if (result.ok && !changed()) {
            close(false);
            raid.hud.message(result.message, 3);
          } else alert(result.message);
        }, 'pref-bind');
      }
      else if (key === 'leaveRaid') widget = button(opts, () => {
        const R = state.raid; if (!R || R.ended || !confirm('确定退出战局？\n\n什么都带不出来，安全箱以外的随身物品全部丢失，记为「离开战局」。')) return;
        close(false); R.end('left');
      }, 'pref-bind');
      else if (key === 'fullscreen') widget = bindFull(button(opts, () => {}, 'pref-bind'));
      else if (key === 'homeTip') widget = button(opts, () => alert(HOME_STEPS.map((t, i) => (i + 1) + '. ' + t).join('；') + '。'), 'pref-bind');
      else if (key === 'wipeProfile') widget = button(opts, () => {
        if (state.raid || !confirm('确定重置存档？\n\n仓库、装备、战绩、商人进度、任务和技能全部清空，没法恢复。')) return;
        try { state.wipeProfile(); } catch (e) { alert(e.message); }
      }, 'pref-bind');
      else if (key === 'restorePrestige') widget = button(opts, () => {
        const b = prestigeBackup(); if (!b || !confirm('恢复到 ' + new Date(b.at).toLocaleString('zh-CN') + ' 转生 ' + b.level + ' 级之前的存档？\n\n转生以后玩的进度会全部没有，而且只能恢复这一次。')) return;
        try { state.restorePrestige(); } catch (e) { alert(e.message); }
      }, 'pref-bind');
      else if (key === 'preview' || key === 'gunPreview') {
        widget = button(opts, async () => {
          state.audio?.init(); state.audio?.configure(draft);
          if (key === 'gunPreview') {
            const held = state.raid?.weapon, def = held?.def, quiet = held ? silenced(held.item) : undefined;   // 手上的枪装了消音器就放消音声
            await state.audio?.audioReady;
            if (def) await state.audio?.recordings?.load(state.audio.gunBank(def, quiet));
            if (document.getElementById('pref-gunPreview') === widget) state.audio?.shot(def, undefined, undefined, undefined, quiet);
          } else state.audio?.tone(620);
        }, 'pref-bind');
      }
      widget.id = id; widget.setAttribute('aria-label', label.textContent.replace(/[：◆]/g, '')); if (!value) row.append(widget);
      if (kind === 'select') selects.enhance(widget, label);
      let why = ''; if (blocked) blockers.push(() => { why = blocked(draft); row.classList.toggle('blocked', !!why); widget.disabled = !!why; });
      row.onpointerenter = e => { if (e.pointerType === 'mouse') hint(row, name, text, use, why); };
      row.onpointerleave = e => { if (e.pointerType === 'mouse') tip.hidden = true; };
      label.onclick = e => { if (e.detail === 0 || matchMedia('(hover:hover)').matches && !panel.classList.contains('touch')) return; e.preventDefault(); hint(row, name, text, use, why); };
    }
    sync(); rows.scrollTop = scroll;
  }
  panel.onpointerdown = e => { if (!e.target.closest('.pref-row label')) tip.hidden = true; }; rows.onscroll = () => { tip.hidden = true; if (lastTab().id === tab) last.top = rows.scrollTop; };
  const onSize = () => { if (!editing && !pendingKey) draw(true); }; addEventListener('resize', onSize);   // 转屏 / 改窗口: 分辨率那几行的像素数要跟着变
  document.addEventListener('keydown', onKey, true); document.addEventListener('keyup', onUp, true); document.addEventListener('mousedown', onMiddle, true);
  for (const [id, name] of tabs) { const b = button(name, () => { if (!requesting) show(id); }, 'pref-tab'); b.dataset.tab = id; nav.append(b); }
  $('#pref-reset').onclick = () => {
    for (const [kind, key] of tabs.find(t => t[0] === tab)[2](draft)) {
      if (key === 'nickname' && state.account?.sync?.rec) continue;
      if (kind === 'keys') draft.keys = clone(defaults.keys); else if (Object.hasOwn(defaults, key)) draft[key] = clone(defaults[key]);
    }
    if (tab === 'touch') { draft.layout = {}; draft.layoutScale = {}; draft.layoutHide = {}; draft.layoutOpacity = {}; } draft.quality = presetOf(draft);
    if (tab === 'sound') state.audio?.configure(draft); draw(); alert('本页已恢复默认值，保存后生效。');
  };
  $('#pref-back').onclick = leave; $('#pref-save').onclick = () => close(true); $('#pref-keep').onclick = () => close(true); $('#pref-discard').onclick = () => close(false); $('#pref-stay').onclick = () => { ask.hidden = true; };
  const top = back?.top || 0; draw(); if (top) rows.scrollTop = top;
  if (!document.hidden && !state.raid) measureRefresh().then(hz => { const o = document.querySelector('#pref-fps option[value="' + allowed.fps.indexOf(120) + '"]'); if (o && hz >= 100) o.hidden = false; });   // 量出高刷新率: 只把 120 那一项放出来, 不重画 (人可能正在点)
}
