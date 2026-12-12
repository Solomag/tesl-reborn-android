const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {transformSync}=require('esbuild');const src=require('../tools/hook-source.cjs')();
const extract=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);if(i<0||j<0)throw new Error(`hook source marker not found: ${i<0?a:b}`);return transformSync(src.slice(i,j),{loader:'ts'}).code;};
const c={saved:[],pendingLogin:null,log:()=>{},isNull:x=>x==null,
 call:(o,n)=>({get_Uri:o.uri,get_State:o.state,get_Response:o.response,get_StatusCode:o?.status,get_DataAsText:{content:o?.body}}[n]),
 readSavedLogin:()=>c.saved.at(-1),writeSavedLogin:(u,p)=>c.saved.push({username:u,password:p})};
vm.createContext(c);
vm.runInContext(extract('function redactLog(', '\nconst log ='),c);
vm.runInContext(extract('function loginOutcome(', '  section("http trace"'),c);
for(const secret of ['before"SECRET_SUFFIX','back\\slash"SECRET_SUFFIX','new\nlineSECRET_SUFFIX']) {
 assert(!c.redactLog(JSON.stringify({password:secret})).includes('SECRET_SUFFIX'));
}
assert(!c.redactLog('{"encryptedAppTicket":"TRUNCATED_SECRET').includes('TRUNCATED_SECRET'));
assert(!c.redactLog('{"password":"TRUNCATED_SECRET' + String.fromCharCode(92)).includes('TRUNCATED_SECRET'));
assert(!c.redactLog('Authorization: Basic SECRET\nX-Session-Token: SECRET').includes('SECRET'));
assert.equal(c.redactLog('auto login as Someone'),'auto login as [omitted]');
// Other secret and account keys, and JSON logged inside a string.
for (const key of ['newPassword','currentPassword','authCode','username','email','sessionToken','deviceId','device_id','deviceUniqueIdentifier','fingerprint'])
 assert(!c.redactLog(JSON.stringify({[key]:'LEAKED_VALUE',ok:1})).includes('LEAKED_VALUE'),key);
assert(!c.redactLog(JSON.stringify(JSON.stringify({sessionToken:'LEAKED_VALUE'}))).includes('LEAKED_VALUE'),'escaped JSON');
{const s=c.redactLog(JSON.stringify(JSON.stringify({password:'ab"TAIL\\x',other:'KEEP'})));
 assert(!s.includes('TAIL'),'escaped JSON with an inner quote: '+s);assert(s.includes('KEEP'),'escaped JSON redacted past its value: '+s);}
for(const tail of ['\\\\','\\\\\\','\\\\\\"de\\\\','\\\\\\"de\\\\\\'])
 assert(!c.redactLog('\\"password\\":\\"abc'+tail).includes('abc'),'truncated escaped value ending in backslashes: '+tail);
{const t=Date.now();c.redactLog('"'+'token'.repeat(8000));c.redactLog('\\"'+'token'.repeat(8000));assert(Date.now()-t<100,'redaction backtracks on long keys');}
assert(c.redactLog(JSON.stringify({gameVersionCode:11009,status:'ok'})).includes('11009'),'plain fields stay');
function response(status,body,request='r1'){c.pendingLogin={username:'Alice',password:'correct',request:'r1'};c.reportHttpResult({handle:request,uri:'https://example.test/api/account/bnetUsernameAndPasswordLogin',state:'Finished',response:status?{status,body}:null},false);}
response(200,JSON.stringify({resultCode:0,data:{token:'synthetic-token'}}));assert.equal(c.saved.at(-1).password,'correct');
const before=c.saved.length;
for(const [status,body] of [[0,''],[503,''],[200,'invalid json'],[200,'{"resultCode":50}'],[200,'{"resultCode":0}']])response(status,body);
assert.equal(c.saved.length,before,'network or unknown result must preserve saved credentials');
// The answer to another login request does not save this one's credentials.
response(200,JSON.stringify({resultCode:0,data:{token:'t'}}),'r2');assert.equal(c.saved.length,before,'answer of another request');
response(200,'{"resultCode":15}');assert.equal(c.saved.at(-1).username,'Alice');assert.equal(c.saved.at(-1).password,'correct');
response(200,'{"resultCode":17}');assert.equal(c.saved.at(-1).password,'correct');
// Execute actual auto-login wrapper with both raw and managed callback representations.
for(const wrapped of [false,true]) {
 let invoked=0,freed=0,shown=0,scheduled=[];const methods={};
 const callback={method:()=>({invoke:()=>invoked++}),ref(){return{target:this,free:()=>freed++}}};
 const cred={field:()=>({set value(v){}}),unbox:()=>({})};
 const x={section:(_,f)=>f(),img:{},readSavedLogin:()=>({username:'Alice',password:'correct'}),prefillLoginUsername:()=>{},log:()=>{},
  schedule:(_,f)=>scheduled.push(f),NativeFunction:function(){return()=>shown++},
  cls:(_,n)=>n==='SparkleServices.UsernameAndPassword'?{alloc:()=>cred}:{method:m=>methods[m]??(methods[m]={virtualAddress:m})},
  Il2Cpp:{Object:function(handle){assert.equal(handle,'callback-pointer');return callback;},string:x=>x}};
 vm.createContext(x);vm.runInContext('let autoLoginAt=0;const autoLoginRecent=()=>Date.now()-autoLoginAt<60000;\n'+extract('  section("auto login",','  // CreditsLoaderPatch'),x);
 methods.OnLogin.implementation.call({handle:'self'},{handle:'title'},{handle:'desc'},wrapped?{handle:'callback-pointer'}:'callback-pointer');
 scheduled.splice(0).forEach(f=>f());assert.equal(invoked,1);assert.equal(freed,1);assert.equal(shown,0);
 methods.OnLogin.implementation.call({handle:'self'},{handle:'title'},{handle:'desc'},'callback-pointer');assert.equal(shown,1,'no second attempt within a minute');
 vm.runInContext('autoLoginAt-=61000',x);methods.OnLogin.implementation.call({handle:'self'},{handle:'title'},{handle:'desc'},'callback-pointer');scheduled.splice(0).forEach(f=>f());assert.equal(shown,1,'a later reconnect logs in again');assert.equal(invoked,2);
}
console.log('PASS: escaped/truncated log secrets, explicit auth outcomes, username retention and raw/managed callback invocation');
// Credential commits must replace the file only after a complete successful write.
const disk=new Map([['/private/tesl-login.json','previous']]);let fail=false;
const store={persistentPath:()=>'/sdcard',privateDir:()=>'/private',log:()=>{},atomicRename:(a,b)=>{if(fail)return false;disk.set(b,disk.get(a));disk.delete(a);return true;},writeTextFile:(p,s)=>{disk.set(p,s);return true;},
 readTextFile:p=>disk.get(p)||'',deleteFile:p=>disk.delete(p)};
vm.createContext(store);vm.runInContext('const LOGIN_FILE="tesl-login.json";\n'+extract('  function readSavedLogin(', '  function prefillLoginUsername('),store);
fail=true;store.writeSavedLogin('Alice','new');assert.equal(disk.get('/private/tesl-login.json'),'previous');
fail=false;store.writeSavedLogin('Alice','');assert.deepEqual(JSON.parse(disk.get('/private/tesl-login.json')),{username:'Alice',password:''});
// A login saved on /sdcard by an older patch moves to private storage once.
disk.clear();disk.set('/sdcard/tesl-login.json',JSON.stringify({username:'Bob',password:'pw'}));
assert.deepEqual(JSON.parse(JSON.stringify(store.readSavedLogin())),{username:'Bob',password:'pw'});
assert(!disk.has('/sdcard/tesl-login.json'),'old /sdcard copy removed');
assert.deepEqual(JSON.parse(disk.get('/private/tesl-login.json')),{username:'Bob',password:'pw'});
// If the private copy cannot be written, the old one is kept.
disk.clear();disk.set('/sdcard/tesl-login.json',JSON.stringify({username:'Bob',password:'pw'}));fail=true;
assert.equal(store.readSavedLogin().username,'Bob');assert(disk.has('/sdcard/tesl-login.json'));fail=false;
const delegate={Il2Cpp:{String:function(p){this.handle=p},Object:function(p){this.handle=p}}};vm.createContext(delegate);
vm.runInContext(extract('function invokeDelegateInt(', '\nfunction nested(')+extract('function invokeDelegatePtr(', '\n// Report 142 (MEIZU 21'),delegate);
let args=[];let boxedValue;
const enumType={isEnum:true,alloc:()=>({field:()=>({set value(v){boxedValue=v}}),unbox:()=>({enumValue:boxedValue})})};
delegate.invokeDelegateInt({method:()=>({parameters:[{type:{class:enumType}}],invoke:v=>args.push(v)})},8);assert.equal(args[0].enumValue,8);
delegate.invokeDelegatePtr({method:()=>({parameters:[{type:{name:'System.String'}}],invoke:v=>args.push(v)})},'managed-string');assert.equal(args[1].handle,'managed-string');
console.log('PASS: credential commit failure preserves the previous file; managed delegate enum/string marshalling');

const raw=Buffer.from(JSON.stringify({username:'Соло',password:'сложный"пароль'}),'utf8');
const captured={escape:undefined,call:()=>({handle:{isNull:()=>false},length:raw.length,get:i=>raw[i]}),log:()=>{}};
vm.createContext(captured);vm.runInContext(extract('  let pendingLogin:', '  // 2) Config redirect:'),captured);
captured.captureLogin({},'https://example.test/bnetUsernameAndPasswordLogin');
assert.equal(vm.runInContext('pendingLogin.username',captured),'Соло');
assert.equal(vm.runInContext('pendingLogin.password',captured),'сложный"пароль');
console.log('PASS: UTF-8 login capture without legacy escape() global');

let rewritten;
const request=Buffer.from(JSON.stringify({componentType:'android',platform:'ANDROID',loginPlatform:'Android',language:'en',password:'сложный"пароль',fingerprint:'game'}),'utf8');
function normalize(overrides,language){
 rewritten=undefined;
 const normalizer={escape:undefined,unescape:undefined,byteClass:{},overrides,textOverlay:()=>"",resourceLanguage:()=>language,shapedLanguage:()=>"ru",log:()=>{},
  call:(_,method,value)=>method==='get_RawData'?{handle:{isNull:()=>false},length:request.length,get:i=>request[i]}:(rewritten=value),
  Il2Cpp:{array:(_,length)=>{const bytes=new Uint8Array(length);bytes.set=(index,value)=>{bytes[index]=value};return bytes}}};
 vm.createContext(normalizer);vm.runInContext(extract('  function rewriteAuthBody(', '  // The credentials of the login'),normalizer);
 normalizer.rewriteAuthBody({},'https://tesl-reborn.com/api/account/bnetUsernameAndPasswordLogin');
 return rewritten&&JSON.parse(Buffer.from(rewritten).toString('utf8'));
}
assert.equal(normalize({},""),undefined,'without a language or tesl-hook.json the request goes out unmodified');
let normalized=normalize({},"ru_ru");
assert.equal(normalized.password,'сложный"пароль');assert.equal(normalized.language,'ru');
assert.equal(normalized.componentType,'android');assert.equal(normalized.platform,'ANDROID');assert.equal(normalized.loginPlatform,'Android');assert.equal(normalized.fingerprint,'game');
normalized=normalize({componentType:'win'},"ru_ru");
assert.equal(normalized.componentType,'win');assert.equal(normalized.fingerprint,'game');
console.log('PASS: Unicode auth normalization keeps the Android values and the game fingerprint; only language and debug overrides change');
