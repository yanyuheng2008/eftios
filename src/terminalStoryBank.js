// Original silent storyboards for the project's offline campaign. Timings are
// rounded from the local curve audit in tools/compile_terminal_scenes.mjs.
// They are authored film lengths, not native stop callbacks. Each panorama
// uses the existing live map, with its own dolly, target, FOV and captions.
const shots={
  hall:[[-128,-58.44,-419],[-127,-58.52,-417],[-126,-59,-408],53],
  gate:[[-126,-58.5,-416],[-125.8,-58.5,-414],[-126,-59,-408],44],
  roof:[[-151,-38,-441],[-98,-36,-436],[-126,-60,-375],53],
  yard:[[-178,-32,-299],[-212,-36,-247],[-176,-59,-240],53],
  tower:[[-52,-28,-169],[-17,-29,-104],[-78,-57,-130],49],
  oil:[[-128,-27,72],[-108,-36,15],[-72,-59,49],55],
  quay:[[186,-29,286],[252,-22,300],[269,-59,350],58],
  fleet:[[239,-28,42],[258,-36,93],[297,-59,73],49],
  ship:[[293,-39,103],[294,-40,69],[303,-60,63],47],
  wake:[[293,-36,30],[354,-18,66],[252,-57,89],59],
  harbour:[[354,-16,184],[287,-14,248],[124,-57,117],57],
  inland:[[231,-12,81],[149,-14,147],[-8,-46,-119],58],
  north:[[204,-25,367],[269,-34,398],[270,-56,265],54],
};
const rows=[
  ['入港安检',64.9,'roof hall yard gate tower hall gate',[
    '无线电里报出了我的编号。隔着两道铁门，有人回了一声「收到」。',
    '值班员  ·  通行凭据放在台面上。等红灯熄灭。',
    '窗户蒙着灰，远处一辆空车停在装卸区。',
    '值班员  ·  等会儿去军械库交接。拿好自己的登记条。',
    '塔台  ·  各岗报告。燃料区又断电了。',
    '对讲机里响了一声短促的蜂鸣。没人接着说话。',
    '值班员  ·  先留在安检室。门外有动静。',
  ]],
  ['封锁解除',47.867,'yard tower roof gate hall gate',[
    '外围岗  ·  库房方向有人。找掩体！',
    '一排探照灯依次熄灭，塔台从频道里消失了。',
    '值班员  ·  控制室，收到请回答。我们还有人没出去！',
    '门锁连续跳了两次。门外传来一阵脚步声。',
    '值班员  ·  出门后先找军械库，再到值班室领通行证。',
    '值班员  ·  绿灯了，快走！',
  ]],
  ['幸存者',91.217,'ship fleet quay tower harbour wake inland north wake',[
    '接应员收走登记条，在我的名字后面打了个勾。',
    '甲板上没有座位。我把背包压在膝盖下。',
    '码头最北端的灯还亮着。有人在岸边挥动一块布。',
    '通信员  ·  列表上的人都到了，准备离港。',
    '我把通行信的信封从口袋里摸了出来。',
    '油墨已经被汗水洇开，只剩收件人那一行能看清。',
    '隔着水面，仓库、油罐和哨塔挤成了一条线。',
    '我把信封折好，留在了座位下面。',
    '第一次，有人问我下一站要去哪儿。',
  ]],
  ['陨落之人',123.819,'fleet ship tower quay wake oil inland north ship harbour wake fleet',[
    '值班员把门卡翻过来，指了指背面的识别码。',
    '值班员  ·  你这张卡已经有人用过了。',
    '频道里传来另一个声音，声音里带着风声。',
    '无线电  ·  名单上有两个人用同一个编号。留一个。',
    '船身忽然偏向一侧。栏杆从手里滑了出去。',
    '水面上方闪过一圈黄光，像燃料区那盏坏掉的灯。',
    '有人在叫我的名字。也可能只是我想听见。',
    '岸上的灯一盏一盏暗下去。',
    '甲板上那只没有主人的背包还留在原处。',
    '次日，港务处收到一张浸湿的登记表。',
    '最后一行的墨水已经散了。',
    '登记员重新抄了一份。那个编号旁，空着。',
  ]],
  ['救星',172.8,'gate yard oil quay fleet ship tower inland wake quay north ship harbour tower inland wake',[
    '我还记得安检室里，值班员贴封条时手在发抖。',
    '军械库的登记条上写着一行小字。交付时请核对号码。',
    '我在泵房的灯下把号码抄在了手套上。',
    '接应员  ·  箱子给我。封条完整吗？',
    '我把左手摊开，让他也看清那行号码。',
    '接应员  ·  对得上。去船舱里等。',
    '岸上的塔台重新上线，呼叫所有仍在港区的人。',
    '长久的沉默过后，第一个人报了自己的位置。',
    '接着是第二个、第三个。',
    '通信员  ·  新增名单已经收到。再派一条船过来。',
    '港口值班室开始逐一核对失踪者的姓名。',
    '接应员从舱门里递出一张薄薄的收据。',
    '我在签名栏里写下自己的名字。',
    '无线电  ·  证据已送达。请保留原始记录。',
    '岸边，下一条接驳船亮起航行灯。',
    '这一次，灯照着回去的方向。',
  ]],
  ['旧债沉疴',188.825,'ship north inland wake tower fleet oil yard gate tower quay north harbour fleet wake inland ship harbour',[
    '登船时没人问我从哪里来。有人替我留了个位子。',
    '隔着一层灰白色的雾，我看见北边一道光。',
    '有人把一只旧无线电放在我的背包上。',
    '陌生的声音  ·  把频率调到卡背面写的数字。',
    '我照做了。台里传来纸张翻动的声音。',
    '无线电  ·  地形图收到了。你标的路确实走得通。',
    '我盯着岸上的油罐。泵房门边还有我的脚印。',
    '那些藏过地图的地方，一个个从脑子里掠过。',
    '无线电  ·  那张无名门卡，带出来了吗？',
    '我摸了摸口袋。里面只有一张皱巴巴的登记条。',
    '无线电  ·  很好。接下来有人会去把它取走。',
    '北边的光又亮起来。这一次我数了闪烁的间隔。',
    '三短，一长。和接头时约定的一样。',
    '无线电  ·  你的船票已经付清。下次见面，记得带上地图。',
    '我把电台关掉，放进背包最深处。',
    '离岸已经很远了，那道光还在。',
    '轮机声盖过了身后的一切。',
    '背包里，无线电的指示灯又亮了。',
  ]],
];
const opening=[
  ['dressLocalPlayer_1 camera_reparent_1 deactivate_objs_1_1 pause_players_effetcs_1 camera_ref_settings_dynamic cutscene_bots_deactivate Red_light_room_on Green_light_room_off disable_camera_effects disable_equipment_lights manage_timeline_assets_1 vsync_1 Final_trkv_1_subtitles_variants',
   'fade_out_1 init_timer_betvween_1_2 reset_camera_setting_to_gamessettings camera_to_origin_1 timer_1_2 activate_door_after_1_1 unpause_players_effetcs_1 start_alarm_timer'],
  ['camera_reparent_2 camera_ref_settings_dynamic pause_players_effetcs_1 shake_camer_ref fade_out_2 disable_camera_effects show_cutscene_uploaded_players_2 disable_equipment_lights vsync_1 activate_season_track_01_attack',
   'fade_out_1 enable_fianal_exit open_door_1 enable_door_lamp_1 camera_to_origin_2 reset_camera_setting_to_gamessettings unpause_players_effetcs_1 cutscene_bots_activate open_door_1_sound Green_light_room_on Red_light_room_off'],
];
function commands(i){
  if(i<2)return opening[i];
  const n='0'+(i-2);
  return ['pause_players_effetcs_1 disable_camera_effects dressLocalPlayer_1 cutscene_bots_deactivate camera_reparent_3 camera_ref_settings_dynamic deactivate_objects_ending_1 disable_camera_effects disable_equipment_lights terminal_eniding_weather_1 vsync_1 activate_player_voice_track_'+n+' grenade_effects_off_1 activate_season_track_ending_'+n,
    'unpause_players_effetcs_1 start_ending_subtitles exit_survived reset_camera_setting_to_gamessettings activate_black_screen_1 camera_to_origin_3'];
}
export const STORY_BANK=Object.freeze(rows.map(([title,duration,path,lines],index)=>{
  const id=index<2?'Final_trkv_'+(index+1):'Final_trkv_evac_'+(index-1);
  const clips=path.split(' ').map((name,i)=>{
    const [a,b,target,fov]=shots[name];
    return Object.freeze({a:Object.freeze(a),b:Object.freeze(b),target:Object.freeze(target),fov,text:lines[i]});
  });
  return Object.freeze({id,title,duration,index,commands:Object.freeze(commands(index)),clips:Object.freeze(clips)});
}));
export function validStoryboard(m,t){
  return m===STORY_BANK[m?.index] && m?.id===t?.id && m.clips.length>=6 &&
    m.clips.every(c=>c.text?.trim()&&[...c.a,...c.b,...c.target,c.fov].every(Number.isFinite)) &&
    m.commands[0]===t.onStart.join(' ') && m.commands[1]===t.onComplete.join(' ');
}
