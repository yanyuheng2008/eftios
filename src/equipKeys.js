// equipKeys.js - 装备操作的键位和触屏菜单。默认键取自离线端 DefaultSharedSettings (analysis/melee/default_keybindings.json); 和本作已有的键撞了、或浏览器拦不住的换了一个:
//   屏息 LeftAlt、归零 PageUp / PageDown、夜视 / 面罩 N、折叠枪托 Alt+L = 离线端原样
//   战术设备: 离线端 T, 本作 T 是检查弹匣 → I; 头盔灯: 离线端 H, 本作 H 是健康 → P。换档: 离线端 Ctrl+T / Ctrl+H, 浏览器里 Ctrl+T 开新标签页拦不住 → 按住同一个键
// 键写成一个字符串存在 settings.keys 里; 带 Alt 的组合 = 'Alt' + 键 (AltKeyL)
export const EQUIP_DEFAULTS = { breath: 'AltLeft', zeroup: 'PageUp', zerodown: 'PageDown', goggles: 'KeyN', fold: 'AltKeyL', tactical: 'KeyI', headlight: 'KeyP' };
// 名称 = 官方中文 (键位表)
export const EQUIP_LABELS = { breath: '屏住呼吸', zeroup: '调高瞄具归零值', zerodown: '调低瞄具归零值', goggles: '夜视仪 / 热成像 / 面罩', fold: '折叠枪托', tactical: '战术设备（按住 = 换档）', headlight: '头盔灯（按住 = 换档）' };
export const HELD = new Set(['breath', 'freelook']);   // 只看按没按着, 不进动作队列
// 按下的键在键位表里写成什么。Alt 自己不算组合
export const comboOf = e => e.altKey && !/^Alt/.test(e.code) ? 'Alt' + e.code : e.code;
// 按下的键 → 动作。按着 Alt 时先认组合; 没有这个组合、而屏息正好按着 (默认就是左 Alt), 就当没按 Alt: 屏着息照样能走路、换弹
export function keyAction(e, keys, down = {}) {
  const find = c => Object.keys(keys).find(k => keys[k] === c), code = comboOf(e); return find(code) || (code !== e.code && down.breath && /^Alt/.test(keys.breath) ? find(e.code) : undefined);
}
// 三条杠菜单的「装备」一类 (触屏): 没有自己按键的几样; 有按键的那两样只有在「调整布局」里把按键藏掉时才列。show / label 拿到 raid
const S = r => r?.equip?.menuState() || {}, off = (r, id) => !!r?.equip?.hidden?.(id);
export const EQUIP_MENU = [
  { action: 'tactical', label: r => S(r).lit ? '关战术设备' : '开战术设备', show: r => S(r).devices && off(r, 'tacb') },
  { action: 'tactmode', label: '战术设备换档', show: r => S(r).modes && off(r, 'tacb') },
  { action: 'goggles', label: r => (S(r).down ? '掀起' : '放下') + (KIND[S(r).gear] || ''), show: r => S(r).gear && off(r, 'nvgb') },
  { action: 'headlight', label: r => S(r).lamp ? '关头盔灯' : '开头盔灯', show: r => S(r).lamps },
  { action: 'headmode', label: '头盔灯换档', show: r => S(r).lampModes },
  { action: 'fold', label: r => S(r).folded ? '展开枪托' : '折叠枪托', show: r => S(r).fold },
  { action: 'zeroup', label: r => '归零调远（' + S(r).zero + ' 米）', show: r => S(r).zeros },
  { action: 'zerodown', label: '归零调近', show: r => S(r).zeros },
];
export const KIND = { night: '夜视仪', thermal: '热成像', shield: '面罩' };
