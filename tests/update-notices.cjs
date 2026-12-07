const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const { createHash } = require('node:crypto'), { transformSync } = require('esbuild');
const noticeSource = transformSync(require('./source.cjs')('update-notices'), {loader:'ts'}).code;
const engine = fs.readFileSync('runtime/update-engine.js','utf8');
const sha = value => createHash('sha256').update(value).digest('hex');
const code = revision => '// TESL-REBORN-ANDROID-CORE v1\n// test ' + revision;
const signing = require('./signing-fixture.cjs');
const meta = revision => signing.sign({schema:1,format:'tesl-reborn-hook-v1',loaderApi:1,gameVersionCode:11009,
  abi:'arm64-v8a',revision,version:'test-'+revision,bytes:Buffer.byteLength(code(revision)),sha256:sha(code(revision))});

// Exercise the notifications against the unchanged API 1 loader, including
// actual verification/staging. A completed HTTP request alone is not success.
function fixture() {
  const disk={config:{feedUrl:'https://example.com/manifest.json'},state:null,status:null}, cores={}, events=[], loaded=[];
  let journal=null;
  const context={};vm.createContext(context);vm.runInContext(engine+'\n'+noticeSource,context);
  function boot() {
    const updater=context.createRebornUpdater({readJSON:key=>disk[key],writeJSON:(key,value)=>disk[key]=structuredClone(value),
      readCore:hash=>cores[hash],writeCore:(hash,value)=>cores[hash]=value,sha256:sha,byteLength:value=>Buffer.byteLength(value),
      log:()=>{},verifySignature:signing.verifySignature,evaluate:value=>loaded.push(value)},
      {meta:meta(35),code:code(35),publicKey:signing.publicKey,allowedFeeds:['https://example.com/']});
    updater.boot();updater.ready();
    const notices=context.createUpdateNotices(updater,{readNotice:()=>journal,readStatus:()=>disk.status,
      writeNotice:value=>journal=structuredClone(value),emit:(kind,revision,onShown)=>{events.push({kind,revision});onShown?.();}});
    return {updater,notices};
  }
  return {disk,cores,events,loaded,boot};
}
let f=fixture(), live=f.boot(), requests=[];
assert.deepEqual(f.events,[],'first install is not announced as a newly applied OTA');
live.notices.check((url,callback)=>requests.push({url,callback}));
assert.deepEqual(f.events,[],'checking silently must not disturb login or offline play');
requests[0].callback(200,JSON.stringify({...meta(36),url:'https://example.com/core.js'}));
assert.equal(f.events.at(-1).kind,'downloading');assert.equal(f.disk.state,null);
requests[1].callback(200,code(36));assert.equal(f.events.at(-1).kind,'restart');
assert.equal(f.loaded.length,1,'never replace running hooks or restart the game');
live.notices.poll();live.notices.poll();assert.equal(f.events.filter(e=>e.kind==='restart').length,1);
live=f.boot();assert.equal(f.events.at(-1).kind,'applied');assert.equal(f.events.at(-1).revision,36);
const count=f.events.length;f.boot();assert.equal(f.events.length,count,'applied notice appears once per revision');

f=fixture();live=f.boot();requests=[];
live.notices.check((url,callback)=>requests.push({url,callback}));
requests[0].callback(200,JSON.stringify({...meta(36),url:'https://example.com/core.js'}));
requests[1].callback(200,'corrupt payload');
assert.deepEqual(f.events.map(e=>e.kind),['downloading','error']);assert.equal(f.disk.state,null);
assert.equal(f.loaded.length,1,'verification failure keeps the current game code');

for(const outcome of ['offline','current']) {
 f=fixture();live=f.boot();
 live.notices.check((url,callback)=>callback(outcome==='offline'?-1:200,outcome==='offline'?'offline':JSON.stringify({...meta(35),url:'https://example.com/core.js'})));
 assert.deepEqual(f.events,[],outcome+' checks must not create recurring notifications');
}
f=fixture();live=f.boot();requests=[];
live.notices.check((url,callback)=>requests.push({url,callback}));
requests[0].callback(200,JSON.stringify({...meta(36),url:'https://example.com/core.js'}));
requests[1].callback(-1,'offline');assert.equal(f.events.at(-1).kind,'error');

// When this UI itself first arrives over OTA, no notice journal exists yet.
const context={};vm.createContext(context);vm.runInContext(noticeSource,context);
const first=[];
context.createUpdateNotices({current:()=>meta(36)}, {readNotice:()=>null,readStatus:()=>({previous:meta(35)}),writeNotice:()=>{},emit:kind=>first.push(kind)});
assert.deepEqual(first,['applied']);
let acknowledged=null,persisted=null;
context.createUpdateNotices({current:()=>meta(36)}, {readNotice:()=>({revision:36}),readStatus:()=>({previous:meta(35)}),writeNotice:value=>persisted=value,emit:(kind,revision,onShown)=>acknowledged=onShown});
assert.equal(persisted,null,'an old attempted notice must not count as displayed');
acknowledged();assert.equal(persisted.shownRevision,36);
for(const language of ['en_us','ru_ru','de_de','es_es','es_mx','fr_fr','it_it','pl_pl','pt_br','tr_tr'])
 for(const kind of ['downloading','restart','applied','error']) assert(context.updateNoticeText(kind,36,language).length>10);
assert(context.updateNoticeText('applied',36,'ru_ru').includes('v4.36'));
assert(context.updateNoticeText('restart',36,'unknown').startsWith('Reborn'));

// Replay the actual renderer with strict fake managed objects. Startup fonts
// may be unavailable, scenes may change and the latest result must win.
let clock=1000, fontReady=false, screen={width:3120,height:1440}, canvasStripped=false, hosts=[], finds=0;
const objects=[],calls=[],placements=[],logs=[];
function object(name) {
 const value={name,active:true,dead:false,class:{type:{name:"UnityEngine.UI.Text"}}};
 value.tryMethod=(method)=>({parameters:[{type:{class:{isEnum:false}}}],invoke:(...args)=>{calls.push([value,method,...args]);}});
 const address='0x'+(objects.length+1).toString(16);value.handle={equals:other=>other===value.handle,toString:()=>address};
 value.method=method=>({overload:()=>({invoke:(...args)=>calls.push([value,method,...args])})});
 value.ref=()=>({target:value,free:()=>calls.push([value,'free'])});
 objects.push(value);return value;
}
const r={Date:class extends Date {static now(){return clock;}},PLUGIN_VERSION:'1.4.0-beta',
 globalThis:null,persistentPath:()=>'/files',readTextFile:()=>'{"androidBuild":38}',writeTextFile:()=>true,
 NULL:null,isNull:value=>value==null,
 // op_Equality(obj, null) is Unity's destroyed-object check.
 ucls:name=>({name,type:{object:name},
  // canvasStripped replays the phone's player: no managed Canvas.set_renderMode.
  tryMethod:method=>name==='UnityEngine.Canvas'&&method==='set_renderMode'&&canvasStripped?null:{},
  nested:n=>{assert.equal(name,'UnityEngine.UI.CanvasScaler');assert.equal(n,'ScaleMode');return {field:()=>({value:1})};},
  method:method=>({invoke:value=>method==='op_Equality'?Boolean(value.dead):undefined,overload:()=>({invoke:value=>{
   calls.push([value,method]);if(method==='Destroy')value.dead=true;
   if(method==='FindObjectsOfTypeAll'||method==='FindObjectsOfType'){finds++;return {length:hosts.length,get:i=>hosts[i]};}
  }})})}),
 newWith:(type,name)=>object(name),Il2Cpp:{string:value=>value,array:()=>[],corlib:{class:()=>({})}},
 uiAdd:(go,type)=>{assert(!/GraphicRaycaster|Button|EventTrigger/.test(type));return object(type);},
 uiEnum:(type,field)=>field,enumBox:(_,v)=>v,enumVal:v=>v,vec2:(x,y)=>({x,y}),rgba:(...values)=>values,
 uiNew:name=>object(name),uiRect:value=>value,uiStretch:()=>{},uiText:(go,text)=>object('label'),
 uiPlace:(...args)=>placements.push(args),chatScreen:()=>screen,textOverlay:()=>"",resourceLanguage:()=> 'ru_ru',log:value=>logs.push(value),
 call:(value,method,...args)=>{
  if(value.dead)throw Error('destroyed native object');
  calls.push([value,method,...args]);
  if(method==='get_activeSelf'||method==='get_activeInHierarchy')return value.active;
  if(method==='get_sortingOrder')return 100;
  if(method==='SetActive'){value.active=args[0];return;}
  if(method==='get_scaleFactor')return 2;
  if(method==='get_transform'||method==='get_gameObject')return value;
  if(method==='get_yMax')return screen.height-40;
 }};
// Screen.safeArea is optional in older Unity builds: emulate its absence.
r.globalThis=r;r.TeslRebornUpdater={current:()=>({revision:37})};
vm.createContext(r);vm.runInContext(noticeSource,r);
r.loadingVersionState=()=>({visible:true,scene:'Loading'});
r.uiSystemText=(go,text)=>{if(!fontReady)throw Error('font not loaded');return object('label');};
const banner=r.createUpdateBanner();banner.show('downloading',0);banner.tick();
assert(objects.filter(o=>o.name==='RebornUpdateNotice').every(o=>o.dead),'partial UI is discarded if the built-in font is not available yet');
banner.show('restart',0);fontReady=true;clock=9000;banner.tick();
const root=objects.find(o=>o.name==='RebornUpdateNotice'&&!o.dead);assert(root.active);
assert(calls.some(([o,m,v])=>m==='set_text'&&String(v).includes('Android v4.37') && String(v).includes('APK 38')),'loaded version is persistently visible');
assert(!objects.some(o=>o.name==='UnityEngine.CanvasGroup'));
assert(!objects.some(o=>o.name==='UnityEngine.UI.CanvasScaler'));
assert(calls.some(([o,m,v])=>m==='set_raycastTarget'&&v===false));
assert(calls.some(([o,m])=>o===root&&m==='DontDestroyOnLoad'));
assert(calls.some(([o,m,v])=>m==='set_text'&&v.includes('скачано и проверено')));
assert(!calls.some(([o,m,v])=>m==='set_text'&&String(v).includes('Скачивается')),'completion replaces a queued stale download notice');
clock=18000;screen={width:1440,height:3120};banner.tick();assert(root.active,'timeout starts when the UI is actually drawn');
assert(placements.at(-1)[7]<=1280-32,'banner follows resolution changes');
clock=19000;banner.tick();assert.equal(root.active,true,'version footer remains visible after the notification disappears');
assert.equal(objects.filter(o=>o.name==='Banner').at(-1).active,false);
let displayed=0;banner.show('applied',36,()=>displayed++);banner.tick();assert.equal(displayed,0);
clock+=250;banner.tick();assert.equal(displayed,1,'acknowledge only after a successful subsequent display tick');
assert.equal(objects.filter(o=>o.name==='RebornUpdateNotice'&&!o.dead).length,1,'reuse the persistent canvas');
root.dead=true;banner.show('downloading',0);banner.tick();
assert.equal(objects.filter(o=>o.name==='RebornUpdateNotice'&&!o.dead).length,1,'unexpectedly destroyed UI can be rebuilt safely');
assert(!calls.some(([o,m])=>/Quit|Pause|SetSelectedGameObject/.test(m)));

// The installed-core adapter initiates the request during bootstrap, without
// any login/token callback and without depending on native APK changes.
const scheduled=[],transport=[];
r.persistentPath=()=>'/files';r.readTextFile=()=>'';r.writeTextFile=()=>true;r.atomicRename=()=>true;
r.img={};r.cls=()=>({method:()=>({virtualAddress:'ServicesManager.Update'})});
r.Interceptor={attach:()=>{}};r.schedule=(delay,fn)=>scheduled.push({delay,fn});r.experiment=()=>false;
r.httpGet=(url,auth,callback,update)=>transport.push({url,auth,update});
// The check goes through the GitHub mirror wrapper (hook/13-shared-helpers.ts).
vm.runInContext(transformSync(require('./source.cjs')('update-mirror')+';var updateGet=withMirrors((url,cb)=>httpGet(url,false,cb,true));',{loader:'ts'}).code,r);
f=fixture();r.installUpdateNotices(f.boot().updater);
assert.equal(scheduled.length,2);const check=scheduled.find(s=>s.delay===1000);assert(check,'the update check runs a second after start');
check.fn();assert.equal(transport.length,1);
assert.equal(transport[0].auth,false);assert.equal(transport[0].update,true);
// The launcher checked a moment ago: skipped here, unless that check failed
// (an APK without the mirror, GitHub blocked): then this one runs.
for(const [status,runs] of [['up-to-date',false],['staged',false],['unavailable',true],['timeout',true]]){
  const before=transport.length;scheduled.length=0;
  r.readTextFile=p=>p.endsWith('prelaunch-status.json')?JSON.stringify({status,checkedAt:clock-5000}):'';
  r.installUpdateNotices(fixture().boot().updater);scheduled.find(s=>s.delay===1000).fn();
  assert.equal(transport.length>before,runs,`launcher status ${status}`);
}
// Mirrors first (experiment) with no launcher record (an older APK): the check still runs.
{
  const before=transport.length;scheduled.length=0;r.readTextFile=()=>'';r.experiment=name=>name==='updateMirrorFirst';
  r.installUpdateNotices(fixture().boot().updater);scheduled.find(s=>s.delay===1000).fn();
  assert(transport.length>before,'mirror-first check without a launcher record');r.experiment=()=>false;
}
r.readTextFile=()=>'';scheduled.length=0;r.installUpdateNotices(f.boot().updater);
// An APK older than the patches expect (no apkLevel: an APK before it) is asked
// to be replaced; a current one is not.
{
  const level=scheduled.find(s=>s.delay===8000);assert(level,'the APK level is checked after start');
  const logs=[],oldLog=r.log,oldRead=r.readTextFile;r.log=m=>logs.push(m);
  r.readTextFile=()=>'';level.fn();assert(logs.some(m=>/level 1, patches expect 4/.test(m)),'an old APK gets the notice');
  logs.length=0;r.readTextFile=p=>p.endsWith('tesl-reborn-setup.json')?JSON.stringify({apkLevel:4}):'';level.fn();
  assert(!logs.some(m=>/asking for a new APK/.test(m)),'a current APK does not');
  r.log=oldLog;r.readTextFile=oldRead;
  assert(/APK only/.test(r.updateNoticeText('apk',0,'en_us'))&&/Только APK/.test(r.updateNoticeText('apk',0,'ru_ru'))&&/仅 APK/.test(r.updateNoticeText('apk',0,'zh_cn')));
}
console.log('PASS: API 1 update notices, verified-only completion, once-only activation, offline silence, font retry, noninteractive scene-persistent UI and automatic expiry');

// Replay the missing managed Canvas setter found in the phone report. The
// native icall fallback was removed as unsafe, so a stripped managed binding
// must disable the banner instead of reaching into native code.
assert(!/il2cpp_resolve_icall/.test(noticeSource),'the unsafe native Canvas icall fallback must stay removed');
const stripped={handle:'canvas-object',tryMethod:()=>null};
assert.throws(()=>r.noticeCanvasProperty(stripped,'set_renderMode',0),error=>error.noticeCanvasUnavailable===true);
assert.throws(()=>r.noticeCanvasProperty(stripped,'set_sortingOrder',32760),error=>error.noticeCanvasUnavailable===true);
assert.throws(()=>r.noticeCanvasProperty(stripped,'set_scaleFactor',1.5),error=>error.noticeCanvasUnavailable===true);



assert(r.isLoadingVersionScreen('Loading',[]));assert(r.isLoadingVersionScreen('', ['LoadingScreen(Clone)']));
assert(!r.isLoadingVersionScreen('MainMenu',[]));assert(!r.isLoadingVersionScreen('Battle',[]));
assert(!r.isLoadingVersionScreen('Login',[]));
r.loadingVersionState=()=>({visible:false,scene:'Battle'});banner.tick();
assert.equal(objects.filter(o=>o.name==='PortVersion').at(-1).active,false,'version must not remain visible in combat');

const versionPlacements=placements.filter(p=>p[0].name==='PortVersion');
assert(versionPlacements.length);assert(versionPlacements.every(p=>p[1]===0.5&&p[2]===0.34),'caption centred below logo rather than over its text');

assert(r.startupVersionVisible('',false),'a missing first splash cannot hide the version mid-loading');
assert(!r.startupVersionVisible('',true),'real menu readiness hides the version even when Scene.get_name is stripped');
assert(!r.startupVersionVisible('Battle',false));

assert(calls.some(([o,m,v])=>m==='set_text'&&String(v).includes('Reborn 1.4.0-beta\n')&&String(v).includes('Android')),'original Reborn version and Android version have separate lines');

// The phone's player (report 24): set_renderMode is stripped and a new root
// Canvas is not an overlay. Without a game overlay Canvas to host it, nothing
// is built, and the host is looked for again only after 2 s.
canvasStripped=true;
const notices=()=>objects.filter(o=>o.name==='RebornUpdateNotice'&&!o.dead).length;
const before=notices(),strippedBanner=r.createUpdateBanner();
strippedBanner.show('applied',41);strippedBanner.tick();
assert.equal(notices(),before,'no GameObject is built without a host');
const looked=finds;strippedBanner.tick();clock+=1000;strippedBanner.tick();
assert.equal(finds,looked,'the host is not searched on every tick');
assert(!logs.some(m=>/^update notice: TypeError/.test(m)),'a tick without a host ends quietly instead of failing on a null Canvas (report 25)');
assert(logs.some(m=>m.startsWith('update notice: no screen Canvas to host it; live roots')),'the missing host is reported with the live roots');
// A live overlay root Canvas appears: our object is nested under it and
// sorts above it; game UI is not moved, and no DontDestroyOnLoad on a child.
const host=object('GameOverlayCanvas');
host.isRoot=true;host.renderMode=0;host.sortingOrder=5;host.scaleFactor=1.5;
const call=r.call;
r.call=(value,method,...args)=>{
 if(value===host&&method==='get_isRootCanvas')return host.isRoot;
 if(value===host&&method==='get_renderMode')return host.renderMode;
 if(value===host&&method==='get_scaleFactor')return host.scaleFactor;
 if(method==='get_rootCanvas')return host;
 return call(value,method,...args);
};
hosts=[host];clock+=1500;fontReady=true;strippedBanner.tick();
const nestedRoot=objects.find(o=>o.name==='RebornUpdateNotice'&&!o.dead&&calls.some(([v,m,p])=>v===o&&m==='SetParent'&&p===host));
assert(nestedRoot,'our object is parented under the game overlay Canvas');
assert(calls.some(([o,m,v])=>m==='set_overrideSorting'&&v===true),'the nested Canvas overrides the sorting');
assert(calls.some(([o,m,v])=>m==='set_sortingOrder'&&v===32760));
assert(!calls.some(([o,m])=>o===nestedRoot&&m==='DontDestroyOnLoad'),'DontDestroyOnLoad only applies to root objects');
assert(calls.some(([o,m,v])=>m==='set_text'&&String(v).includes('v4.37')),'the version badge is drawn');
// The host's scene ends: the destroyed banner is rebuilt under the next host.
host.dead=true;nestedRoot.dead=true;const second=object('NextOverlayCanvas');Object.assign(second,{isRoot:true,renderMode:0,sortingOrder:1});
r.call=(value,method,...args)=>{
 if(value===second&&method==='get_isRootCanvas')return true;
 if(value===second&&method==='get_renderMode')return 0;
 if(method==='get_rootCanvas')return second;
 return call(value,method,...args);
};
hosts=[host,second];clock+=3000;strippedBanner.tick();
assert(calls.some(([v,m,p])=>m==='SetParent'&&p===second),'rebuilt under the next live overlay Canvas');
r.call=call;canvasStripped=false;hosts=[];
console.log('PASS: with set_renderMode stripped the banner nests under a game overlay Canvas, waits for one, and follows scene changes');

// Report 26: the game's only root is CanvasRoot in ScreenSpaceCamera (mode 1).
// It hosts the notice; a WorldSpace root (2) never does, whatever its order.
{
 canvasStripped=true;
 const camera=object('CanvasRoot'),world=object('WorldRoot');
 const modes=new Map([[camera,1],[world,2]]),orders=new Map([[camera,1],[world,50]]);
 const call=r.call;
 r.call=(value,method,...args)=>{
  if(modes.has(value)&&method==='get_isRootCanvas')return true;
  if(modes.has(value)&&method==='get_renderMode')return modes.get(value);
  if(orders.has(value)&&method==='get_sortingOrder')return orders.get(value);
  if(method==='get_rootCanvas')return camera;
  if(method==='get_name')return {content:value.name};
  if(value===camera&&method==='get_layer')return 5;
  return call(value,method,...args);
 };
 hosts=[world,camera];clock+=60000;
 const cameraBanner=r.createUpdateBanner();cameraBanner.show('applied',80);cameraBanner.tick();
 assert(calls.some(([v,m,p])=>m==='SetParent'&&p===camera),'the camera-space CanvasRoot hosts the notice');
 // Report 28: the camera only draws its UI layer; the notice takes the host's layer before any child is made.
 const hosted=objects.filter(o=>o.name==='RebornUpdateNotice'&&!o.dead).at(-1);
 const layerAt=calls.findIndex(([v,m,l])=>v===hosted&&m==='set_layer'&&l===5);
 assert(layerAt>=0,'the notice root is moved to the host layer');
 assert(layerAt<calls.findIndex(([v,m])=>v===hosted&&m==='SetParent'),'before it is parented, so children made by uiNew copy it');
 assert(!calls.some(([v,m,p])=>m==='SetParent'&&p===world),'a WorldSpace root never hosts it');
 assert(logs.some(m=>m.startsWith('update notice: nested under CanvasRoot (order 1); live roots')));
 r.call=call;canvasStripped=false;hosts=[];
 console.log('PASS: the camera-space CanvasRoot hosts the notice, a world-space root never does');
}

// Report 27: built under CanvasRoot, yet never seen. A loading screen can add
// an overlay root later; while the badge should show, the notice moves there.
{
 canvasStripped=true;
 const camera=object('CanvasRoot'),overlay=object('LoadingOverlay');
 const modes=new Map([[camera,1],[overlay,0]]);
 const call=r.call;
 r.call=(value,method,...args)=>{
  if(modes.has(value)&&method==='get_isRootCanvas')return true;
  if(modes.has(value)&&method==='get_renderMode')return modes.get(value);
  if(modes.has(value)&&method==='get_sortingOrder')return 1;
  if(method==='get_rootCanvas')return camera;
  if(method==='get_name')return {content:value.name};
  return call(value,method,...args);
 };
 r.loadingVersionState=()=>({visible:true,scene:'Loading'});
 hosts=[camera];clock+=60000;
 const moving=r.createUpdateBanner();moving.tick();
 const first=objects.filter(o=>o.name==='RebornUpdateNotice'&&!o.dead).at(-1);
 assert(calls.some(([v,m,p])=>v===first&&m==='SetParent'&&p===camera));
 hosts=[camera,overlay];clock+=500;moving.tick();
 assert(!first.dead,'the host is not re-checked on every tick');
 clock+=2000;moving.tick();
 assert(first.dead,'the notice leaves the covered host');
 assert(calls.some(([v,m,p])=>m==='SetParent'&&p===overlay),'and is rebuilt under the overlay root');
 assert(logs.some(m=>m==='loading version: shown (scene "Loading")'));
 // Hidden badge and no message: no further host searches.
 r.loadingVersionState=()=>({visible:false,scene:'MainMenu'});
 const searches=finds;clock+=5000;moving.tick();clock+=5000;moving.tick();
 assert.equal(finds,searches,'no host search while nothing should show');
 r.call=call;canvasStripped=false;hosts=[];
 console.log('PASS: the notice moves to a screen Canvas that appears above its host while it should show');
}

// Report 33: on the login form the version covered the login button. While a
// LoginWin is open, the badge goes under its lowest button, by world Y within
// CanvasRoot (no TransformPoint: its overloads failed on the phone); otherwise
// below the splash logo as before.
{
 const vec=(x,y)=>({field:k=>({value:k==='x'?x:y})});
 // World units: the badge frame spans -5..5 (height 10); buttons by bottom edge.
 const node=(y,height,scale=1)=>({pos:y,rect:{yMin:-height/2,height},scale});
 const login={active:true,buttons:{_loginBtn:{go:{active:true},t:node(-1,1)},_unameForgotBtn:{go:{active:true},t:node(0.5,1)},_pwdForgotBtn:{go:{active:false},t:node(-4,1)}}};
 const frame=node(0,10);
 const saved={call:r.call,ucls:r.ucls,cls:r.cls,unityAlive:r.unityAlive};
 r.unityAlive=x=>x!=null;r.cls=()=>({type:{object:'LoginWin'}});
 r.ucls=name=>name==='UnityEngine.Resources'?{method:()=>({overload:()=>({invoke:()=>({length:login.active?1:0,get:()=>login})})})}:saved.ucls(name);
 login.field=n=>({value:login.buttons[n]});
 r.call=(o,n,...a)=>{
  if(o===login&&n==='get_gameObject')return {active:login.active};
  for(const b of Object.values(login.buttons)){if(o===b&&n==='get_gameObject')return b.go;if(o===b&&n==='get_transform')return b.t;}
  for(const t of [frame,...Object.values(login.buttons).map(b=>b.t)]){
   if(o!==t)continue;
   if(n==='get_position')return vec(0,t.pos);if(n==='get_lossyScale')return vec(t.scale,t.scale);
   if(n==='get_rect')return {field:k=>({value:k==='m_YMin'?t.rect.yMin:t.rect.height})};
  }
  if(n==='TransformPoint')throw Error('TransformPoint must not be used');
  if(n==='get_activeInHierarchy')return o.active;
  return saved.call(o,n,...a);
 };
 clock+=1000;const anchor=r.locateLoginVersion(frame);
 assert.equal(anchor.x,.5);
 // Lowest visible bottom: login button at -1 - 0.5 = -1.5 -> (-1.5 + 5) / 10 = 0.35, minus 0.02.
 assert(Math.abs(anchor.y-.33)<1e-9,'just under the lowest visible form button, hidden ones ignored: '+anchor.y);
 assert(logs.includes('loading version: below the login form at 0.33'));
 clock+=1000;login.active=false;assert.equal(r.locateLoginVersion(frame),null,'no form: the splash anchor applies');
 Object.assign(r,saved);
 console.log('PASS: on the login form the version goes under its lowest button, by world position within CanvasRoot');
}
