// Small original vector illustrations; shared by inventory cards, search rows and drag previews.
const icons=new Map();
const ink='#ddcfaa';
const symbols={
  ammo:'M-12 9V-5l3-6 3 6V9zm9 0V-5l3-6 3 6V9zm9 0V-5l3-6 3 6V9z',
  health:'M-4-12h8v8h8v8H4v8h-8V4h-8v-8h8z',
  cold:'M-1-13H1V-2l9-6 1 2-9 6 9 6-1 2-9-6v11H-1V2l-9 6-1-2 9-6-9-6 1-2 9 6z',
  weapon:'M-21-4h15v-3H5v3h6v2h11v3H8l2 7H6l-3-7h-7l-2 7h-4l2-7h-6l-7 4z',
  money:'M-12-8h24V8h-24zm3 3V5H9V-5zM-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  tool:'M-9-11h6l-3 4 4 4 5-4v6L1 1l10 9-3 3-10-10-6-1-4-5z',
  grenade:'M-4-12h9v3h4l5 9-2 1-6-8H4v2A9 9 0 1 1-4-5z',
  folder:'M-13-8h10l3 3h13V9h-26z',
  case:'M-12-9h24V9h-24zm3 3V6H9V-6zM-6-2H6V2H-6z'
};
function draw(d) {
  const name=d.name;
  if (name.includes('钱包')) return '<path fill="#48664b" stroke="#9a9978" stroke-width="2" d="M16 21L78 7l3 17H16z"/>'+
    '<rect x="8" y="16" width="84" height="56" rx="8" fill="#553929" stroke="#c09765" stroke-width="2"/>'+
    '<rect x="13" y="21" width="74" height="46" rx="5" stroke="#ae815c" stroke-dasharray="4 3" fill="none"/>'+
    '<path d="M92 34H65q-12 10 0 20h27z" fill="#30241d" stroke="#c09765"/><circle cx="69" cy="44" r="4" fill="#ceb583"/>';
  if (name.includes('钥匙')) return '<circle cx="37" cy="28" r="19" stroke="#b5b9aa" stroke-width="6" fill="none"/>'+
    '<path stroke="#262621" stroke-width="2" fill="#d2b06b" fill-rule="evenodd" d="M46 22a15 15 0 1 0 12 22l9 9-4 5 7 7 4-5 8 7 6-7-25-25Q60 21 46 22zm-1 6a5 5 0 1 1 0 10 5 5 0 1 1 0-10z"/>';
  const [color,sign]=name.includes('弹匣')?['#343f40','ammo']:name.includes('弹药')?['#46513a','ammo']:name.includes('武器')?['#373c40','weapon']:
    /医疗|注射/.test(name)?['#773934','health']:name.includes('保温')?['#3a5967','cold']:
    name.includes('垃圾')?['#645741','tool']:name.includes('手榴弹')?['#4e5236','grenade']:
    name.includes('钱')?['#375245','money']:/文件|S I C C/.test(name)?['#685039','folder']:['#434744','case'];
  return '<rect x="33" y="8" width="34" height="22" rx="5" fill="none" stroke="#9c9983" stroke-width="5"/>'+
    '<rect x="4" y="18" width="92" height="56" rx="6" fill="'+color+'" stroke="#b1ab91" stroke-width="2"/>'+
    '<path d="M6 22h88v8H6z" fill="#fff" opacity=".12"/><path d="M5 33h90M7 70h86" stroke="#171c1a" stroke-width="4"/>'+
    '<path fill="#262923" stroke="#a09b84" d="M14 25h10v16H14zM76 25h10v16H76z"/>'+
    '<path d="M15 29h8M77 29h8" stroke="#c4bca5" stroke-width="3"/>'+
    '<path fill-rule="evenodd" transform="translate(50 51)" fill="'+ink+'" d="'+symbols[sign]+'"/>';
}
export function caseIcon(d) {
  if (!icons.has(d.id)) {
    const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80">'+draw(d)+'</svg>';
    icons.set(d.id,'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg));
  }
  return icons.get(d.id);
}
