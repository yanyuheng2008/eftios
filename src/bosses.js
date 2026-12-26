// bosses.js - 首领按角色 (PC base BossLocationSpawn.BossName) 分的武器 / 装备 / 血量 / 嗓音 / 文案。
// 加一个首领: ① 人物模型进 pc.json (tools/export_pc_characters.py); ② 这里加一条 (血量 / 枪 / 装备照 SPT bots/types/<角色>.json);
//   ③ tools/export_spawns.py 的 BOSS_MODELS 加角色名, 重跑各图; ④ 对 Scav 玩家的态度在 factions.js ROLES。三处都有才会刷。
import { ITEMS, BY_ID } from './items.js';
import { takeKit } from './botkit.js';
import { CUSTOMS_BOSSES } from './customsBossData.js';
import { STREETS_BOSSES } from './streetsBossData.js';
import { ICEBREAKER_BOSSES } from './icebreakerBossData.js';
const WEDGE_VEST = '69e2441a18cb3157560855ec';
export const BOSSES = {
  ...CUSTOMS_BOSSES,
  ...STREETS_BOSSES,
  // Savage profiles 3060 / 2941, Customization.Voice. No local audio bank
  // for the second ID. Leaving it unresolved avoids the default Killa voice.
  bossWedge: { ...ICEBREAKER_BOSSES.bossWedge, voice: 'Scav_6' },
  pmcBotBlackDiv: { ...ICEBREAKER_BOSSES.pmcBotBlackDiv, voice: '6899fcdea469e729c40cbbde' },
  bossKilla: {
    name: '首领 基拉', intel: '首领出现在商场内', voice: 'Killa', look: 'killa',   // look = characters.js pcLook 的名字
    weapons: ['rpk16', 'akm'],   // 取第一个物品库里有的
    // 离线端模板: Maska-1SCh 头盔 Killa 版 + 面罩 Killa 版 + 6B13 M Killa 版
    gear: { helmet: '5c0e874186f7745dc7616606', face: '5c0e842486f77443a74d2976', armor: '5c0e541586f7747fa54205c9' },
    health: null,   // null = ai.js BOSS_HEALTH (就是 Killa 的)
  },
  // 工厂 (地点 base: 30%, 开局刷, 无护卫)。外观 / 装备 / 枪权重 = pc.json bots.tagilla (tarkov.dev PvE 抽样 15 份), 血量 = 同一份数据 (合计 1220)
  bossTagilla: {
    name: '首领 塔吉拉', intel: '首领塔吉拉在工厂里', voice: 'Tagilla', look: 'tagilla',
    weapons: [['saiga12', 11], ['606dae0ab0e443224b421bb7', 2], ['rpk16', 1], ['583990e32459771419544dd2', 1]],
    gear: { helmet: '60a7acf20c5cb24b01346648', face: '60a7ad3a0c5cb24b0134664a', rig: '609e860ebd219504d8507525' },   // 抽不到外观时的回退
    health: { head: 100, thorax: 320, stomach: 260, larm: 130, rarm: 130, lleg: 140, rleg: 140 },
  },
  // 森林 (地点 base: 35%, 开局刷, 锯木厂 ZoneWoodCutter, 护卫 followerKojaniy × 2)。外观 / 枪 / 血量 = pc.json bots.kojaniy / followerkojaniy (tarkov.dev PvE 抽样各 15 份)
  bossKojaniy: {
    name: '首领 Shturman', intel: 'Shturman 带着护卫在锯木厂', voice: 'Boss_Sturman', look: 'kojaniy',   // 客户端里专门给他录的那套
    weapons: [['5c46fbd72e2216398b5a8c9c', 13]],   // SVDS; 抽样里另有 2/15 拿 TKPD 9.3x64, 离线端没有这把枪
    gear: {},   // 原版不穿护甲 / 头盔
    health: { head: 62, thorax: 180, stomach: 150, larm: 100, rarm: 100, lleg: 110, rleg: 110 },
  },
  // 护卫 (follower: true): 不算首领, 任务里算 Scav, 和首领同一组; 刷新在 raid.js setupBots
  followerKojaniy: {
    name: 'Shturman 的护卫', voice: null,   /* 没有专用录音, 随机一种 Scav 嗓子 (ai.js) */ look: 'followerkojaniy', follower: true, skill: 1.15,
    weapons: [['587e02ff24597743df3deaeb', 4], ['5c501a4d2e221602b412b540', 4], ['5c46fbd72e2216398b5a8c9c', 3], ['m1a', 2], ['5df8ce05b11454561e39243b', 1], ['mosin', 1]],
    gear: { armor: '5c0e5bab86f77461f55ed1f3' },
    health: { head: 62, thorax: 138, stomach: 120, larm: 100, rarm: 100, lleg: 110, rleg: 110 },
  },
};
// 掠夺者 (Raider, raiders.js 刷): 不算首领, 任务里算 Scav。外观 / 装备 = pc.json bots.pmcbot, 血量 / 枪的权重 = SPT 3.9.8 bots/types/pmcbot.json (33 把里本作有 11 把, 只在有的里面抽)
Object.assign(BOSSES, { pmcBot: {
  name: '掠夺者', voice: [['Bear_1', 193], ['Bear_2', 183], ['Bear_3', 189], ['Scav_1', 121], ['Scav_2', 118], ['Scav_3', 141], ['Scav_4', 140], ['Scav_5', 123], ['Scav_6', 124], ['Usec_1', 173], ['Usec_2', 181], ['Usec_3', 171]], look: 'pmcbot', follower: true, skill: 1.2,
  weapons: [['mp5', 349], ['m4a1', 230], ['aks74u', 169], ['hk416', 93], ['saiga12', 88], ['vector9', 31], ['sa58', 26], ['p90', 16], ['mp7a2', 14], ['asval', 9], ['m3', 7]],
  gear: { armor: '5b44d22286f774172b0c9de8' },
  health: { head: 42, thorax: 160, stomach: 130, larm: 100, rarm: 100, lleg: 110, rleg: 110 },
} });
// 海岸线 (地点 base): Sanitar 35% 带 2–3 名护卫; 邪教徒两组各 12%, 一名祭司带 3 名战士。外观 / 枪 / 血量 / 嗓子 = SPT 3.9.8 bots/types/<角色>.json (人物在 pc.json bots)
// night: 邪教徒只在夜里 (22 点到 7 点) 出来 —— 时段是原版联机的规则, 由服务器管, 客户端数据里没有
Object.assign(BOSSES, {
  bossSanitar: {
    name: '首领 Sanitar', intel: 'Sanitar 带着护卫在疗养院一带', voice: 'BossSanitar', look: 'sanitar',
    weapons: [['57838ad32459774a17445cd2', 1341], ['57f3c6bd24597738e730fa2f', 913], ['587e02ff24597743df3deaeb', 477], ['5a7828548dc32e5a9c28b516', 88]], gear: {},
    health: { head: 70, thorax: 360, stomach: 140, larm: 120, rarm: 120, lleg: 230, rleg: 230 },
  },
  followerSanitar: {
    name: 'Sanitar 的护卫', voice: [['Scav_1', 5], ['Scav_2', 5], ['Scav_3', 5], ['Scav_4', 6], ['Scav_5', 7], ['Scav_6', 4]], look: 'followersanitar', follower: true, skill: 1.15,
    weapons: [['akm', 113], ['59e6152586f77473dc057aa1', 99], ['saiga12', 92], ['5c501a4d2e221602b412b540', 91], ['5839a40f24597726f856b511', 85]], gear: { armor: '5f5f41476bdad616ad46d631' },
    health: { head: 55, thorax: 200, stomach: 180, larm: 140, rarm: 140, lleg: 170, rleg: 170 },
  },
  sectantPriest: {
    name: '邪教徒祭司', intel: '夜里有邪教徒活动', voice: 'SectantPriest', look: 'sectantpriest', night: true,
    weapons: [['5839a40f24597726f856b511', 1857], ['57f3c6bd24597738e730fa2f', 596], ['58948c8e86f77409493f7266', 545], ['mp5', 478], ['606587252535c57a13424cfd', 223]], gear: {},
    health: { head: 50, thorax: 200, stomach: 200, larm: 100, rarm: 100, lleg: 100, rleg: 100 },
  },
  sectantWarrior: {
    name: '邪教徒战士', voice: 'SectantWarrior', look: 'sectantwarrior', follower: true, skill: 1.15,
    weapons: [['59984ab886f7743e98271174', 515], ['5c46fbd72e2216398b5a8c9c', 471], ['akm', 461], ['5a0ec13bfcdbcb00165aa685', 445], ['5ac66d9b5acfc4001633997a', 442], ['583990e32459771419544dd2', 388], ['574d967124597745970e7c94', 375], ['rpk16', 267], ['5fb64bc92b1b027b1f50bcf2', 157], ['58948c8e86f77409493f7266', 138], ['60339954d62c9b14ed777c06', 133], ['628b9c37a733087d0d7fe84b', 84], ['asval', 74], ['5e00903ae9dc277128008b87', 39]],
    gear: { armor: 'paca' }, health: { head: 50, thorax: 220, stomach: 180, larm: 100, rarm: 100, lleg: 100, rleg: 100 },
  },
});
// 中心区 (21 级起的那一版): Kollontay 45% 带 2 名护卫。外观 / 枪 / 血量 / 嗓子 = SPT 3.9.8 bots/types/<角色>.json; 概率和人数 = SPT 3.9.8 locations/sandbox_high (离线端自带的地点 base 首领名单是空的, 场景的 ZoneSandbox 标了能刷首领)
Object.assign(BOSSES, {
  bossKolontay: {
    name: '首领 Kollontay', intel: 'Kollontay 带着护卫在中心区', voice: 'Boss_Kollontay', look: 'kolontay',
    weapons: [['aks74u', 602], ['ks23m', 550]], gear: { helmet: '5c0d2727d174af02a012cf58' },   // 原表 8 把枪, 物品库里有这两把
    health: { head: 65, thorax: 300, stomach: 150, larm: 150, rarm: 150, lleg: 120, rleg: 120 },
  },
  followerKolontaySecurity: {
    name: 'Kollontay 的护卫', voice: null, look: 'followerkolontaysecurity', follower: true, skill: 1.15,
    weapons: [['aks74u', 313], ['asval', 312], ['akm', 278]], gear: { armor: '5f5f41476bdad616ad46d631' },
    health: { head: 55, thorax: 180, stomach: 130, larm: 120, rarm: 120, lleg: 110, rleg: 110 },
  },
});
// 储备站 (地点 base): Glukhar 35%, 开局刷, 带突击 / 保安 / 侦察护卫各 2 名 (Supports); 掠夺者由人防门电闸 / D-2 总闸 / 定时触发。
// 外观 = SPT 3.9.8 bots/types 的 appearance, 枪 / 装备 / 血量 = tarkov.dev PvE 抽样各 15 份 (pc.json bots)
Object.assign(BOSSES, {
  bossGluhar: {
    name: '首领 Glukhar', intel: 'Glukhar 带着六名护卫在基地里', voice: 'BossGluhar', look: 'gluhar',
    weapons: [['ash12', 13]],   // 抽样里另有 2/15 拿 6871284e…, 离线端没有这把枪
    gear: {}, health: { head: 70, thorax: 220, stomach: 140, larm: 145, rarm: 145, lleg: 145, rleg: 145 },
  },
  followerGluharAssault: {
    name: 'Glukhar 的突击护卫', voice: [['Scav_1', 13], ['Scav_2', 8], ['Scav_3', 10], ['Scav_4', 12], ['Scav_5', 13], ['Scav_6', 12]], look: 'followergluharassault', follower: true, skill: 1.2,
    weapons: [['akm', 3], ['5a0ec13bfcdbcb00165aa685', 3], ['5ac4cd105acfc40016339859', 3], ['5ac66d725acfc43b321d4b60', 2], ['59ff346386f77477562ff5e2', 1], ['asval', 1], ['rpk16', 1], ['6499849fc93611967b034949', 1]],
    gear: { armor: '5c0e5bab86f77461f55ed1f3' }, health: { head: 45, thorax: 150, stomach: 125, larm: 100, rarm: 100, lleg: 120, rleg: 120 },
  },
  followerGluharSecurity: {
    name: 'Glukhar 的保安', voice: [['Scav_1', 7], ['Scav_2', 5], ['Scav_3', 2], ['Scav_4', 5], ['Scav_5', 3], ['Scav_6', 4]], look: 'followergluharsecurity', follower: true, skill: 1.2,
    weapons: [['5ac66d725acfc43b321d4b60', 4], ['65268d8ecb944ff1e90ea385', 3], ['saiga12', 3], ['62e14904c2699c0ec93adc47', 2], ['ks23m', 2], ['6513ef33e06849f06c0957ca', 1]],
    gear: { armor: '5c0e5bab86f77461f55ed1f3' }, health: { head: 41, thorax: 180, stomach: 125, larm: 115, rarm: 115, lleg: 115, rleg: 115 },
  },
  followerGluharScout: {
    name: 'Glukhar 的侦察兵', voice: [['Scav_1', 35], ['Scav_2', 24], ['Scav_3', 32], ['Scav_4', 24], ['Scav_5', 28], ['Scav_6', 31]], look: 'followergluharscout', follower: true, skill: 1.2,
    weapons: [['59984ab886f7743e98271174', 6], ['59ff346386f77477562ff5e2', 5], ['62e14904c2699c0ec93adc47', 2], ['5ac4cd105acfc40016339859', 2]],
    gear: {}, health: { head: 40, thorax: 140, stomach: 100, larm: 70, rarm: 70, lleg: 80, rleg: 80 },
  },
});
// 灯塔 (海岸线 / 海关 / 森林也用 Knight 小队)。外观是客户端原件; 枪 / 装备 / 血量 = tarkov.dev PvE 抽样各 15 份 (pc.json bots), exUsec = SPT 3.9.8 bots/types/exusec.json, 嗓子 = 离线端 Savage<角色>Profile
// Rogue 守位 / 上固定机枪、Zryachiy 只管岛上: posts.js
Object.assign(BOSSES, {
  exUsec: {
    name: 'Rogue', voice: [['Usec_1', 1], ['Usec_2', 2], ['Usec_3', 4]], look: 'exusec', follower: true, skill: 1.2,
    weapons: [['m4a1', 1068], ['akm', 617], ['618428466ef05c2ce828f218', 534], ['5ac66d725acfc43b321d4b60', 359], ['5fbcc1d9016cce60e8341ab3', 208], ['5ac4cd105acfc40016339859', 163], ['5df8ce05b11454561e39243b', 141], ['583990e32459771419544dd2', 134], ['hk416', 119], ['6184055050224f204c1da540', 111], ['628a60ae6b1d481ff772e9c8', 98], ['63171672192e68c5460cebc5', 49], ['606587252535c57a13424cfd', 44], ['5ac66d9b5acfc4001633997a', 31], ['5ac66d2e5acfc43b321d4b53', 30], ['sa58', 14], ['spear', 13]],
    gear: { armor: '609e8540d5c319764c2bc2e9' }, health: { head: 40, thorax: 180, stomach: 130, larm: 105, rarm: 105, lleg: 110, rleg: 110 },
  },
  bossKnight: {
    name: '首领 Knight', intel: 'Knight、Big Pipe 和 Birdeye 三人组在附近', voice: 'BossKnight', look: 'knight',
    weapons: [['6165ac306ef05c2ce828ef74', 7], ['mdr762', 3], ['spear', 3], ['606587252535c57a13424cfd', 1]], gear: { rig: '628b9c7d45122232a872358f', face: '62963c18dbc8ab5f0d382d0b' },
    health: { head: 80, thorax: 220, stomach: 220, larm: 150, rarm: 150, lleg: 150, rleg: 150 },
  },
  followerBigPipe: {
    name: '首领 Big Pipe', voice: 'BossBigPipe', look: 'bigpipe', skill: 1.3, weapons: [['5fbcc1d9016cce60e8341ab3', 12], ['mp7a2', 3]], gear: { rig: '628b9784bcf6e2659e09b8a2' },
    health: { head: 70, thorax: 220, stomach: 200, larm: 110, rarm: 110, lleg: 100, rleg: 100 },
  },
  followerBirdEye: {
    name: '首领 Birdeye', voice: 'BossBirdEye', look: 'birdeye', skill: 1.3, sight: 140, falloff: 110, weapons: [['5bfea6e90db834001b7347f3', 3], ['5df8ce05b11454561e39243b', 2], ['5a367e5dc4a282000e49738f', 1], ['m4a1', 1]], gear: { rig: '628baf0b967de16aab5a4f36' },
    health: { head: 70, thorax: 175, stomach: 150, larm: 100, rarm: 100, lleg: 100, rleg: 100 },
  },
  bossZryachiy: {
    name: '首领 Zryachiy', intel: 'Zryachiy 守着灯塔岛，没有数字解码器不要上桥', voice: 'SectantPriest', look: 'zryachiy', skill: 1.3, sight: 300, falloff: 260, weapons: [['5c46fbd72e2216398b5a8c9c', 14]], gear: { rig: '63611865ba5b90db0c0399d1' },
    health: { head: 175, thorax: 450, stomach: 270, larm: 190, rarm: 190, lleg: 190, rleg: 190 },
  },
  followerZryachiy: {
    name: 'Zryachiy 的护卫', voice: 'SectantPriest', look: 'followerzryachiy', follower: true, skill: 1.2, sight: 280, falloff: 220, weapons: [['sv98', 88], ['5c46fbd72e2216398b5a8c9c', 59]], gear: { rig: '63611865ba5b90db0c0399d1' },
    health: { head: 125, thorax: 360, stomach: 220, larm: 150, rarm: 150, lleg: 150, rleg: 150 },
  },
});
// 迷宫: 活动版塔吉拉 (离线端英文名 Shadow of Tagilla) 100% 开局刷, 带 1 名活动版基拉 (Vengeful Killa)。中文名是我们起的, 官方没翻。
// 枪 / 装备 / 血量 = tarkov.dev PvE 抽样各 15 份 (pc.json bots); 嗓子 = 离线端 SavagebossTagillaAgroProfile; 基拉那份离线端档案是半成品 (普通 Scav 的头、血量和嗓子), 外观和嗓子用普通基拉的
// carry = 口袋里带的东西 [模板, 几成会带] (同一份抽样: 15 份里有几份带着), 死后搜得到
Object.assign(BOSSES, {
  bossTagillaAgro: {
    name: '首领 塔吉拉之影', intel: '米诺陶和他的保镖在迷宫里', voice: 'BossAgroTagilla', look: 'tagillaagro',
    weapons: [['674fe9a75e51f1c47c04ec23', 9], ['6499849fc93611967b034949', 6]],
    gear: { face: '678f84bb9e85556ca60f0362', rig: '609e860ebd219504d8507525' },
    health: { head: 105, thorax: 360, stomach: 280, larm: 140, rarm: 140, lleg: 140, rleg: 140 },
    carry: [['67e183377c6c2011970f3149', 1], ['679b9819a2f2dd4da9023512', .2], ['679b992329acd1f2f60985a5', .2], ['679bab714e9ca6b3d80586b4', 1 / 15], ['5fca138c2a7b221b2852a5c6', 1], ['5ed515e03a40a50460332579', 2 / 3]],
  },
  bossKillaAgro: {
    name: '首领 复仇的基拉', voice: 'Killa', look: 'killaagro',
    weapons: [['rpk16', 11], ['59ff346386f77477562ff5e2', 4]],
    gear: { helmet: '5c0e874186f7745dc7616606', face: '5c0e842486f77443a74d2976', armor: '5c0e541586f7747fa54205c9' },
    health: { head: 80, thorax: 260, stomach: 180, larm: 100, rarm: 100, lleg: 120, rleg: 120 },
    carry: [['67e183377c6c2011970f3149', .8], ['5fca138c2a7b221b2852a5c6', 14 / 15], ['60098ad7c2240c0fe85c570a', 1], ['544fb3f34bdc2d03748b456a', 14 / 15]],
  },
});
// 口袋里的钥匙和门禁卡 [模板, 几成会带]: tarkov.dev PvE 每个角色 15 份抽样里有几份带着 (tools/install_lootfill.py 写的)
for (const [role, list] of Object.entries({ bossSanitar: [['5efde6b4f5448336730dbd61', 10 / 15]], bossKojaniy: [['5d08d21286f774736e7c94c3', 1]], bossGluhar: [['5c94bbff86f7747ee735c08f', 1 / 15]], followerGluharSecurity: [['5c94bbff86f7747ee735c08f', 4 / 15]], bossKnight: [['5c94bbff86f7747ee735c08f', 1 / 15], ['5a0ea64786f7741707720468', 1 / 15], ['5a13f46386f7741dd7384b04', 1 / 15]], followerKolontaySecurity: [['5c94bbff86f7747ee735c08f', 1 / 15]], followerBigPipe: [['5d80cb8786f774405611c7d9', 1 / 15]], bossTagilla: [['5ad5d20586f77449be26d877', 1 / 15], ['5a0dc95c86f77452440fc675', 1 / 15], ['62a09ec84f842e1bd12da3f2', 1 / 15], ['5938504186f7740991483f30', 1 / 15]], exUsec: [['66265d7be65f224b2e17c6aa', 2 / 15]], sectantPriest: [['5780cf7f2459777de4559322', 5 / 15], ['66acd6702b17692df20144c0', 4 / 15], ['5d80c62a86f7744036212b3f', 4 / 15], ['5d80c60f86f77440373c4ece', 1 / 15]], sectantWarrior: [['658199972dc4e60f6d556a2f', 2 / 15], ['66acd6702b17692df20144c0', 1 / 15], ['593aa4be86f77457f56379f8', 1 / 15], ['5a0eb6ac86f7743124037a28', 1 / 15], ['5a0ee76686f7743698200d5c', 1 / 15], ['5d80c78786f774403a401e3e', 1 / 15], ['5d9f1fa686f774726974a992', 1 / 15]] })) BOSSES[role].carry = [...(BOSSES[role].carry || []), ...list];
export const nightBoss = (role, hour) => !BOSSES[role]?.night || hour >= 22 || hour < 7;   // 这个钟点这一组能不能出来
// Local PvE maps snapshot, mobs[role].items[*].attributes.prevalence in percent.
// This represents observed carry rates only. It is independent of map loot and
// the sampled keys above. No entry for the zero-prevalence bossSanitar.
for (const [role, percent] of Object.entries({
  followerBirdEye: .04, sectantWarrior: .13, followerSanitar: .07,
  bossKojaniy: .04, followerKojaniy: .01
})) (BOSSES[role].carry ??= []).push(['699f09de81a6c812900a77b7', percent / 100]);

export const bossOf = role => { const b = BOSSES[role]; if (!b) throw new RangeError('Unsupported bot role: ' + role); return b; };
export const bossGear = role => Object.fromEntries(Object.entries(bossOf(role).gear).map(([slot, id]) => [slot, { id, def: { id } }]));   // 每次一套新的 (耐久各算各的)
// Bot 构造参数; 外观: Killa 走 characters.boss() (带 Lite 回退), 其余 pcLook(look)
export function bossOpts(role, chars, rng = Math.random) {
  const b = bossOf(role), kit = takeKit(role, rng), o = { cargoRole: role, fullGear: true, boss: !b.follower, name: b.name, voice: Array.isArray(b.voice) ? draw(b.voice, rng) : b.voice, ...(kit ? { kit, weapon: kit.gun.id } : { weapon: pickGun(b.weapons, rng) }) };   // 枪和改法: botkit.js; 上面各条的 weapons 只在配装表没载到时用
  if (b.carry) o.carry = b.carry.filter(([id, p]) => rng() < p && BY_ID[id]).map(([id]) => BY_ID[id].key);
  if (b.skill) o.skill = b.skill;
  if (b.health) o.health = b.health; if (b.sight) { o.sight = b.sight; o.falloff = b.falloff; }   // 看得多远 / 准头随距离掉得多慢 (狙击手)
  // LV-119 occurs in 15 of 30 local PvE TacticalVest samples. Use the offline
  // BD2 preset otherwise. Do not also put a second carrier into pocket loot.
  const lv119 = role === 'bossWedge' && BY_ID[WEDGE_VEST] && rng() < 15 / 30;
  const look = chars?.look?.(lv119 ? 'wedge_lv119' : b.look, rng); if (look?.parts) o.parts = look.parts;
  o.gear = look ? Object.fromEntries(look.gear) : bossGear(role);   // 身上画的那几件 = 护甲判定的那几件
  if (lv119 && !look) o.gear.rig = { id: WEDGE_VEST, def: BY_ID[WEDGE_VEST] };
  return o;
}
const draw = (list, rng) => { let r = rng() * list.reduce((s, [, w]) => s + w, 0); for (const [k, w] of list) { r -= w; if (r < 0) return k; } return list[list.length - 1][0]; };
// 枪: [名字, …] = 取第一个物品库里有的; [[名字, 权重], …] = 在有的里面按权重抽
function pickGun(list, rng) {
  const have = list.map(w => Array.isArray(w) ? w : [w, 0]).filter(([k]) => ITEMS[k]), sum = have.reduce((s, [, w]) => s + w, 0);
  if (!have.length) return undefined; if (!sum) return have[0][0];
  let r = rng() * sum; for (const [k, w] of have) { r -= w; if (r < 0) return k; } return have[have.length - 1][0];
}
