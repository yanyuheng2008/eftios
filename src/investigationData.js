// Chapters 4–8 are independent investigations. Coordinates and item keys are
// from the supplied point audit, door and item catalogues. Local search areas,
// the challenge thresholds and the order within groups are game settings.
import {ZONES as Z} from './investigationZones.js';

export const CASE_RULES=Object.freeze({kills:5,skill:1,replyMs:60000,reissue:20000});
export const CASE_ITEMS={
  patch:['68dbc04cd700686fbf0d77bd','勇士小队臂章',.11],
  recorder:['68fd5aa1c85d51c0130623c9','Voevoda 的录音机',.6,2],
  phone:['68d271fc17de6a40270d5657','Moreman 的手机',.3],
  charm:['68da4fe6f0e86677fe06bfe4','Strelets 的护符',.001],
  tag:['68da4fa81ddecb1cc0077aee','Moreman 的身份牌',.001],
  postcard:['68da51d8f0e86677fe06c9b7','Taran 的明信片',.005,2],
  one:['688896b3ea36baf84d085544','Moreman 录音 1',.065],
  two:['68889737562720383f0f8548','Moreman 录音 2',.065],
  disk:['68e7d35483bb1cc4ac02d8c7','Rzhevsky 的车载硬盘',.25,2],
  slider:['67ee77389fcc485cf10615f3','标有 A.P. 的闪存盘',.08],
  fragment:['68e638cf85c63c556c0272db','未知装置碎片',3.2,3,2],
  spec:['689b52d6886e9848a4085917','实验品 #1156 规格',.12],
  damaged:['68c721ef980898142c0b3c5a','损坏的 14-4 站门卡',.01],
  arrsDrive:['68c725b516027530a50f0d4b','ARRS 站点闪存盘',.08],
  letter:['68d2fd018c12620073059934','Kozlov 房间的信',.01],
  mail:['68d2fc914aae290cf704e373','信箱里的信件',.01],
  address:['68d2f09fb350a6169f04bea9','写给 Kozlov 的便条',.005],
};
export const CASE_TEMPLATES=Object.fromEntries(Object.values(CASE_ITEMS)
  .map(([id,name,weight,w=1,h=1])=>[id,{name,short:name,weight,w,h}]));
export const KEYS={
  corporate:'67ee7680562d5057e60ccc3a',green:'68c14b734a7e0bada00f8fd4',
  victim:'68e96180901b9b10270f1eed',kord:'68cc09872bdcc15c010c2668',
  dorm:'59136e1e86f774432f15d133',bunk:'68e95f4fa4a577e907015787',
  zmeisky:'68e960db934bf7b02d005dab',van:'68e63b56ad8cba49190ea529',
};
const spot=(x,y,z,r=2.5)=>({c:[x,y,z],y0:y-.8,y1:y+.8,r});
const field=(id,text,map,zone,verb='调查',extra={})=>({id,text,map,zone,verb,...extra});
const take=(id,text,map,zone,item=id,keys=[])=>field(id,text,map,zone,'拾取',{item,keys});
const desk=(id,text,detail,extra={})=>({id,text,detail,where:'journal',...extra});
const talk=(id,text,where,detail,extra={})=>desk(id,text,detail,{...extra,where});
const listen=(id,text,detail,need=[])=>desk(id,text,detail,{need,action:'收听'});
const read=(id,text,detail,need=[])=>desk(id,text,detail,{need,action:'阅读'});
const closing=(text,detail,verb='阅读')=>desk('review',text,detail,{action:verb,need:['proof']});
const {customs:C,woods:W,interchange:I,streets:S,labs:L,lighthouse:H,shoreline:B,reserve:R}=Z;
const keepsakes=['recorder','tag','postcard','charm','phone'];
const east=spot(283.4,3.1,-86,4.4);
const testLab=spot(133,5,-347,5);
const station={keys:['kord']};
const access={keys:['corporate','green']};
const apFile=(id,text,zone)=>field(id,text,'streets',zone,'阅读',access);
const aPost=(id,text,zone)=>field(id,text,'streets',zone,'取证');
const {kills}=CASE_RULES;
const father=[
  take('patch','在森林北侧营地带出勇士小队臂章','woods',W.patch),
  read('inspect','查看臂章背面的编号','缝线下压着一段呼号。Prapor 或许认得这支小队。',['patch']),
  talk('ask','向 Prapor 核对小队来历','prapor','沿森林西侧寻找 Ryabina 营地的行动记录。'),
  field('ryabina','调查森林 Ryabina 营地的队员档案','woods',W.ryabina),
  field('nest','在立交桥 Gnezdo 营地核对撤退记录','interchange',I.nest),
  take('recorder','在营地带出 Voevoda 的录音机','interchange',I.nest),
  take('one','在营地取走第一盘录音','interchange',I.nest),
  take('postcard','到立交桥 Carousel 搜索明信片','interchange',I.carousel),
  take('charm','在 Carousel 营地带出护符','interchange',I.carousel),
  take('two','在 Carousel 营地取走第二盘录音','interchange',I.carousel),
  listen('play1','收听第一盘录音','第一段记录提到了森林里的伏击。',['recorder','one']),
  listen('play2','收听第二盘录音','幸存者在伏击点附近留下一枚身份牌。',['recorder','two']),
  take('tag','回到森林伏击点，收回 Moreman 的身份牌','woods',W.ryabina),
  take('phone','从森林墓地带出 Moreman 的手机','woods',W.grave),
  desk('restore','在工作台整理录音','用录音机校正两盘磁带，保留手机和录音机。',{facility:10,consume:['one','two'],need:['recorder','phone'],action:'整理'}),
  listen('last','收听整理后的录音','录音末尾传来一组短促的电台呼叫。'),
  desk('radio','在情报中心尝试联络','使用电台向灯塔商人转告小队的呼号。',{facility:11}),
  desk('keepsakes','交给灯塔商人五件纪念物','交出录音机、身份牌、明信片、护符和手机。等待一分钟接收答复。',{consume:keepsakes,wait:true}),
  desk('reply','接收灯塔商人的答复','Voevoda 要求你通过训练和生存考验。',{delay:true}),
  desk('training','核验体能与武器训练','耐力、力量及任意一项枪械技能均需达到 1 级。',{training:true}),
  {id:'streak',text:'以 PMC 身份连续击杀 '+kills+' 名敌人并生还，可跨局，死亡、失踪或擅离重置',trial:true},
  desk('call','联络 Voevoda','他让你比对三处 BEAR 营地的留守记录。'),
  field('bear1','搜查立交桥 BEAR 营地','interchange',I.bear),
  field('bear2','搜查储备站地下 BEAR 营地','reserve',R.bear),
  field('bear3','搜查灯塔 BEAR 营地','lighthouse',H.bear),
  field('mole','到海关宿舍标记房调查内鬼和邪教的关系','customs',C.cult),
  desk('report','向灯塔商人汇报内鬼的行动','他会把特工网络部署报告放进任务仓库。',{grantProof:true}),
  closing('阅读特工网络部署报告','行动代号与三处营地的记录吻合。报告现在可交给 Kerman。'),
];

const unheard=[
  field('purification','在街区阅读净化便条，商务区和东侧公寓各有一处','streets',[S.purify,S.purify2],'阅读'),
  field('research','在实验室二楼管理区查看集团文件','labs',spot(170.3,6,-343,5),'阅读'),
  field('fax','在工厂办公室寻找运输记录','factory',spot(-21.1,8.38,40.67,4),'阅读'),
  talk('skier','向 Skier 询问司机身份','skier','司机最后一次停车的位置在街区南段。'),
  take('disk','从街区 Rzhevsky 车内带出硬盘','streets',S.car),
  desk('recover','在情报中心提取硬盘数据','硬盘将交给技术员，处理完成后可查看运输清单。',{facility:11,consume:['disk'],action:'处理硬盘'}),
  read('print','阅读硬盘打印件','记录指向工厂仓储区的一批研究资料。'),
  field('depot','在工厂仓储区查看研究资料','factory',spot(-5,1.5,17,4),'阅读'),
  field('meeting1','在实验室一楼机房收听会议录音上篇','labs',spot(127.2,1.9,-305.2,3),'收听'),
  field('meeting2','在实验室分子研究区收听会议录音下篇','labs',testLab,'收听'),
  field('board','查看分子研究办公室白板','labs',testLab),
  field('notes','在海岸线疗养院东楼 305 搜索 A.P. 的笔记','shoreline',east,'阅读'),
  take('slider','从东楼 305 带出标有 A.P. 的闪存盘','shoreline',east),
  desk('process','在情报中心整理闪存盘与公寓钥匙','处理闪存盘，取出随附的集团公寓钥匙。',{facility:11,consume:['slider'],give:['corporate']}),
  talk('mechanic','向 Mechanic 查询公寓门锁','mechanic','公寓有第二道门，需将锁的编号交给 Kerman。'),
  desk('write','请 Kerman 写入绿色门卡','在情报中心领取绿色门卡。出发前带上门卡和集团公寓钥匙。',{facility:11,give:['green']}),
  apFile('protocol','打开街区集团公寓和门禁，阅读协议文件',S.protocol),
  apFile('copy','核查集团报告副本',S.copy),
  apFile('warden','阅读提及 Warden 的文件',S.warden),
  apFile('order','阅读总部指令',S.order),
  take('conversation','从街区 Cardinal 公寓带出与 A 女士的谈话记录','streets',S.interview,'proof'),
  closing('阅读与 A 女士的谈话记录','已比对公寓内四份文件，谈话记录可以提交。'),
];
const blue=[
  field('leaflet','在森林或立交桥寻找应急部门的传单',['woods','interchange'],[W.ryabina,I.carousel],'阅读'),
  talk('device','向 Mechanic 询问装置碎片','mechanic','街区的 Scav 据点里遗落了一块特殊装置碎片。'),
  take('fragment','从街区 Scav 据点带出装置碎片','streets',S.fragment),
  talk('kit','向 Mechanic 领取服务器测试装置','mechanic','碎片留在任务仓库。到实验室机架旁安装测试装置。',{need:['fragment']}),
  field('place','在实验室机房任选一处指定机架安装装置','labs',[L.rack1,L.rack2,L.rack3],'放置',{need:['fragment'],timed:5}),
  talk('decision','决定装置碎片的去向','mechanic','两条路线都能继续调查，选择交付会从任务仓库扣除碎片。',{need:['fragment'],choices:[['give','交付碎片'],['keep','保留碎片']]}),
  read('note','阅读提到实验品 #1156 的便条','寻找邮局里标有 11 月 5 日的三份录音。'),
  aPost('post1','在街区邮局查找录音 001',S.tape1),
  aPost('post2','在街区邮局查找录音 002',S.tape2),
  aPost('post3','在街区邮局内侧查找录音 003',S.post),
  listen('hear1','收听邮局录音 001','第一段提到了特殊运输车辆。'),
  listen('hear2','收听邮局录音 002','第二段记载了交接地点。'),
  desk('hear3','收听邮局录音 003','最后一段提到邮政车。领取邮政车钥匙后带入街区。',{action:'收听',give:['van']}),
  take('spec','打开蓝色邮政车，带出实验品 #1156 规格','streets',S.van,'spec',['van']),
  desk('compile','比对规格与燃料催化剂测试记录','核对三段录音和规格文件，整理出燃料催化剂测试报告。',{need:['spec'],grantProof:true}),
  closing('阅读燃料催化剂测试报告','文件已整理完毕，可提交给 Kerman。'),
];
const here=[
  field('sign','调查海关宿舍标记房的符号','customs',C.cult),
  field('record2','在灯塔废村的刑讯屋找到录音二及钥匙','lighthouse',H.house),
  desk('hear2','收听受害者录音二，领取公寓钥匙','录音里的人提到了自己在街区的住处。',{give:['victim'],action:'收听'}),
  field('flat','打开街区受害者公寓，查找录音一和书','streets',S.victim,'调查',{keys:['victim']}),
  field('hear1','收听公寓录音一','streets',S.victim,'收听',{keys:['victim']}),
  field('paper','阅读受害者留下的便条','streets',S.victim,'阅读',{keys:['victim']}),
  talk('contact','请 Mechanic 辨认便条上的符号','mechanic','对方建议核查祭司的记录。'),
  read('priest','阅读祭司便条','需要从海岸线、森林和灯塔的三个地点收集线索。'),
  field('shore','在海岸线东侧核实记录','shoreline',B.base),
  field('panel','查验海岸线设备面板','shoreline',B.panel),
  field('altar','在森林祭坛调查祭司留下的痕迹','woods',W.altar),
  field('station','调查灯塔通讯站','lighthouse',H.station),
  field('antenna','核对通讯站的天线设置','lighthouse',H.antenna),
  take('damaged','从灯塔通讯站带出损坏的 KORD 门卡','lighthouse',H.pass),
  talk('repair','把损坏的门卡交给 Mechanic','mechanic','取回修复的门卡。Mechanic 同时将采集用闪存盘交给你。',{consume:['damaged'],give:['kord']}),
  field('power','到立交桥电站地下，接通电源','interchange',I.power,'供电'),
  field('reader','用修复的门卡打开 14-4 站，核对读卡结果','interchange',I.power,'核对',station),
  field('cool','启动站内冷却系统','interchange',I.cooling,'启动',station),
  field('server','启动服务器','interchange',I.server,'启动',station),
  field('usb','插入 Mechanic 的闪存盘','interchange',I.plug,'插入',{...station,timed:5}),
  field('listen','收听保险箱内的录音','interchange',I.safe,'收听',station),
  {id:'leave',text:'从立交桥撤离，下一局再返回地下站',depart:'interchange'},
  field('return','再次进入站内，阅读维修员的便条','interchange',I.agent,'阅读',station),
  field('disconnect','断开外部代理','interchange',I.agent,'断开',{...station,timed:5}),
  take('arrsDrive','取回已写入的闪存盘并带出','interchange',I.plug,'arrsDrive',['kord']),
  talk('hand','把闪存盘交还 Mechanic','mechanic','交付写满数据的闪存盘，取回 ARRS 系统规格。',{consume:['arrsDrive'],grantProof:true}),
  closing('阅读 ARRS 系统规格','两次进站的记录已经核实，规格可作为证据提交。'),
];

const witness=[
  field('crash','在海关宿舍附近调查受损的红车','customs',C.car),
  field('hall','查看宿舍 110 号房前的痕迹','customs',C.hall),
  field('kitchen','搜查同层厨房，核对仓库 17 的柜号','customs',spot(-232,.9,155,4)),
  desk('locker','从柜中线索辨认 110 号房钥匙','领取后将钥匙带回海关。',{give:['dorm']}),
  take('letter','打开海关宿舍 110 号房，带出信件','customs',C.room,'letter',['dorm']),
  read('readLetter','阅读 Kozlov 房间的信','信封上写有街区的收件地址。',['letter']),
  talk('skier','向 Skier 出示信件','skier','交出信件，取走 Zmeisky 巷 3 号公寓钥匙。',{consume:['letter'],give:['zmeisky']}),
  field('flat','打开街区 Zmeisky 巷 3 号公寓','streets',S.three,'调查',{keys:['zmeisky']}),
  field('files','阅读公寓内的调查资料','streets',S.files,'阅读',{keys:['zmeisky']}),
  talk('ask','把调查结果告诉 Skier','skier','他让你向 Ragman 核对住户信息。'),
  talk('list','向 Ragman 确认住址','ragman','到契卡纳亚街 13 号调查住户的信箱。'),
  field('check','调查街区契卡纳亚街 13 号','streets',S.mailbox),
  field('news','查看信箱里的第一封来信和剪报','streets',S.paper,'阅读'),
  take('mail','从信箱里带出第二封来信','streets',S.letter),
  read('letters','对照两封信件','送信人骑车经过海关宿舍时失去了联系。',['mail']),
  field('bike','在海关自行车伏击点找到遗落的信封','customs',C.bike),
  talk('bunk','向 Skier 询问送信人的下落','skier','交出信件，取走 Reshala 工棚钥匙。',{consume:['mail'],give:['bunk']}),
  ...['一','二','三'].map((n,i)=>field('note'+(i+1),'在海关 Reshala 工棚阅读第'+n+'张便条','customs',C.hut,'阅读',{keys:['bunk']})),
  take('address','从工棚带出写给 Kozlov 的便条','customs',C.hut,'address',['bunk']),
  read('locate','确认便条上的地址','在海岸线西侧村落搜索门被破坏的房屋。',['address']),
  take('tape','在海岸线西村花盆和铲子旁带出证据录音','shoreline',B.village,'proof'),
  closing('收听录音，核实证人身份','录音已归档，可以交给 Kerman。','收听'),
];

export const INVESTIGATIONS=[
  {id:'68da36cf7cff54fc6109874a',key:'father',proof:'spy',name:'父亲',steps:father,
    hint:'先到森林寻找臂章。录音机、身份牌、明信片、护符、手机都要带出。纪念物交付后，连续击杀考验失败只清空当次连胜。'},
  {id:'6900927ab7d28358f80b9421',key:'unheard',proof:'conversation',name:'未闻之声',steps:unheard,
    hint:'从街区的净化便条开始。硬盘和闪存盘都要在情报中心处理。前往集团公寓时携带实体钥匙和绿色门卡。'},
  {id:'68e784b7fa3f1fa3770094ba',key:'blue',proof:'catalyst',name:'蓝火',steps:blue,
    hint:'在森林或立交桥调查应急部门的传单。测试装置随任务携带，碎片的去向由你决定。听完三段录音后再核对车内文件。'},
  {id:'6903d779fdfc4078740a4bd0',key:'here',proof:'arrs',name:'他们已在这里',steps:here,
    hint:'先在海关宿舍标记房找线索。两次进站都要带门卡，第一次录音后需撤离。闪存盘留在机器内，回来后再取。'},
  {id:'69052e18e680c2d3e3034d3a',key:'witness',proof:'witness',name:'意外目击者',steps:witness,
    hint:'先在海关宿舍前找受损的红车。未带出的任务物品可回原处寻找，读过的线索保留。'},
];
