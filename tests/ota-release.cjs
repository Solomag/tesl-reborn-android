const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const manifest=JSON.parse(fs.readFileSync('updates/test/manifest.json','utf8'));
const sha=code=>crypto.createHash('sha256').update(code).digest('hex');
const payload=fs.readFileSync('updates/payloads/'+manifest.sha256+'.js','utf8');
assert.equal(sha(payload),manifest.sha256);assert.equal(Buffer.byteLength(payload),manifest.bytes);
const embeddedCode='// TESL-REBORN-ANDROID-CORE v1\n// Simulated installed APK 31';
// The real release key and feeds the APK pins: the committed manifest must be signed.
const {publicKey,allowedFeeds}=JSON.parse(fs.readFileSync('runtime/channel.json','utf8'));
const {verifySignature}=require('./signing-fixture.cjs');
const embedded={code:embeddedCode,publicKey,allowedFeeds,feedUrl:'https://raw.githubusercontent.com/Solomag/tesl-reborn-android/android-ui-and-update-loader/updates/test/manifest.json',
 meta:{schema:1,format:'tesl-reborn-hook-v1',loaderApi:1,gameVersionCode:11009,abi:'arm64-v8a',revision:manifest.revision-1,version:'older-apk',bytes:Buffer.byteLength(embeddedCode),sha256:sha(embeddedCode)}};
const disk={},cores={};let loaded;
const c={};vm.createContext(c);vm.runInContext(fs.readFileSync('runtime/update-engine.js','utf8'),c);
function boot(){const u=c.createRebornUpdater({readJSON:key=>disk[key]||null,writeJSON:(key,value)=>disk[key]=JSON.parse(JSON.stringify(value)),readCore:key=>cores[key],writeCore:(key,code)=>cores[key]=code,sha256:sha,byteLength:code=>Buffer.byteLength(code),verifySignature,log:()=>{},evaluate:code=>loaded=code},embedded);u.boot();return u;}
let u=boot();u.ready();const requests=[];
u.check((url,cb)=>{requests.push(url);cb(200,url===embedded.feedUrl?JSON.stringify(manifest):payload);});
assert.equal(requests.length,2);assert.equal(requests[1],manifest.url);assert.equal(disk.state.pending.revision,manifest.revision);assert.equal(loaded,embeddedCode,'running hook stays unchanged until restart');
u=boot();assert.equal(loaded,payload);u.ready();assert.equal(disk.state.active.revision,manifest.revision);assert.equal(disk.state.pending,null);
console.log('PASS: actual prepared GitHub payload and manifest download, verify, stage and boot on an older APK loader');
// Every published channel, stable included: its payload is committed, matches
// the manifest byte for byte, and is served from the branch that channel lives on.
const branches={stable:'main',test:'android-ui-and-update-loader'};
for(const channel of fs.readdirSync('updates',{withFileTypes:true}).filter(e=>e.isDirectory()&&e.name!=='payloads').map(e=>e.name)){
 const raw=fs.readFileSync(`updates/${channel}/manifest.json`);
 assert(!raw.includes(13),`${channel} manifest has CRLF`);
 const m=JSON.parse(raw);const body=fs.readFileSync(`updates/payloads/${m.sha256}.js`);
 assert.equal(sha(body),m.sha256,channel);assert.equal(body.length,m.bytes,channel);
 assert(branches[channel],`unknown channel ${channel}`);
 // Patches published before the repository moved (26.11.2026) name ssorgatem;
 // GitHub serves both owners.
 assert(['Solomag','ssorgatem'].some(owner=>m.url===`https://raw.githubusercontent.com/${owner}/tesl-reborn-android/${branches[channel]}/updates/payloads/${m.sha256}.js`),channel);
}
console.log('PASS: every channel manifest points at its committed payload on its own branch');
