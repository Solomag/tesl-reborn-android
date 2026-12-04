const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const engine = fs.readFileSync('runtime/update-engine.js', 'utf8');
const sha = code => crypto.createHash('sha256').update(code).digest('hex');
const header = '// TESL-REBORN-ANDROID-CORE v1\n';
const code = revision => header + `globalThis.loadedRevision = ${revision};`;
// The fixed test key of tests/test_publish_and_apk.py (seed 1..32) and the
// real ed25519 code the loader uses (hook/05, put before it by build-hook).
const nacl={};vm.createContext(nacl);vm.runInContext(fs.readFileSync('hook/05-tweetnacl-verify.ts','utf8'),nacl);
const NaclBytes=vm.runInContext('Uint8Array',nacl);
const naclVerify=(m,s,k)=>nacl.tweetnaclVerify(NaclBytes.from(m),NaclBytes.from(s),NaclBytes.from(k));
const signingKey=crypto.createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from(Array.from({length:32},(_,i)=>i+1))]),format:'der',type:'pkcs8'});
const publicKey='79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664';
const signedText=m=>[m.signedFor==='inbox'?'tesl-reborn-core-inbox-v1':'tesl-reborn-core-v1',m.format,m.loaderApi,m.gameVersionCode,m.abi,m.revision,m.version,m.bytes,m.sha256].join('\n');
const sign=m=>({...m,signature:crypto.sign(null,Buffer.from(signedText(m)),signingKey).toString('hex')});
function unsignedMeta(revision, text = code(revision)) {
 return { schema:1, format:'tesl-reborn-hook-v1', loaderApi:1, gameVersionCode:11009, abi:'arm64-v8a',
 revision, version:`test-${revision}`, bytes:Buffer.byteLength(text), sha256:sha(text) };
}
const meta=(revision, text)=>sign(unsignedMeta(revision, text));
const allowedFeeds=['https://updates.example/'];
const embedded = {meta:meta(5), code:code(5), publicKey, allowedFeeds};
function fixture(options = {}) {
 const disk={cores:{},state:null,config:options.config||{},inboxManifest:null,inbox:null};
 const events=[]; let loaded=[], shouldFail=false;
 function launch() {
  const io={
   readJSON:k=>disk[k] ? structuredClone(disk[k]) : null,
   writeJSON:(k,v)=>{ disk[k]=structuredClone(v); },
   readCore:h=>{ if(!disk.cores[h])throw Error('not found');return disk.cores[h]; },
   writeCore:(h,c)=>{disk.cores[h]=c;}, readInbox:()=>disk.inbox,
   sha256:sha,byteLength:x=>Buffer.byteLength(x),log:x=>events.push(x),
   verifySignature:naclVerify,
   evaluate:source=>{ loaded.push(source);if(shouldFail)throw Error('simulated partial hook installation'); }
  };
  const c={};vm.createContext(c);vm.runInContext(engine,c);
  const updater=c.createRebornUpdater(io,options.embedded||embedded);updater.boot();
  return updater;
 }
 return {disk,events,launch,get loaded(){return loaded;},set fail(v){shouldFail=v;}};
}
let scenarios=0;
{
 const f=fixture();const u=f.launch();assert.equal(f.loaded[0],code(5));u.ready();
 let network=0;u.check(()=>network++);assert.equal(network,0);assert.equal(u.status(),'no-feed');scenarios++;
}
{
 const f=fixture();const u=f.launch();u.ready();assert.equal(u.stage(meta(6),code(6)),true);
 assert.equal(f.loaded.length,1,'must not hot-swap live hooks');
 const next=f.launch();assert.equal(f.loaded.at(-1),code(6));assert.equal(f.disk.state.booting,meta(6).sha256);
 next.ready();assert.equal(f.disk.state.active.revision,6);assert.equal(f.disk.state.previous.revision,5);
 assert.equal(f.disk.state.pending,null);assert.equal(f.disk.state.booting,null);scenarios++;
}
{
 const f=fixture();f.launch().stage(meta(6),code(6));f.fail=true;
 const trial=f.launch();assert.equal(trial.status(),'load-failed-restart');
 assert.equal(f.loaded.length,2,'never evaluate a fallback after a partial hook installation');
 f.fail=false;const fallback=f.launch();assert.equal(f.loaded.at(-1),code(5));
 assert(f.disk.state.rejected.includes(meta(6).sha256));assert.equal(fallback.stage(meta(6),code(6)),false);scenarios++;
}
{
 // A trial killed from outside (no ready, no exception) is tried again;
 // only the third start in a row without ready() rejects it.
 const f=fixture();f.launch().stage(meta(6),code(6));
 f.launch();f.launch();assert.equal(f.loaded.at(-1),code(6));assert.equal(f.disk.state.bootTries,2);
 assert(!f.disk.state.rejected.includes(meta(6).sha256),'two interrupted trials do not reject');
 f.launch();assert.equal(f.loaded.at(-1),code(6));assert.equal(f.disk.state.bootTries,3);
 const after=f.launch();assert.equal(f.loaded.at(-1),code(5));assert(f.disk.state.rejected.includes(meta(6).sha256));
 after.ready();assert.equal(f.disk.state.bootTries,0);scenarios++;
}
{
 const f=fixture();f.launch().stage(meta(6),code(6));f.launch();
 const done=f.launch();done.ready();assert.equal(f.disk.state.active.revision,6);assert.equal(f.disk.state.bootTries,0);
 assert(!f.disk.state.rejected.includes(meta(6).sha256));scenarios++;
}
{
 const f=fixture();const u=f.launch();u.stage(meta(6),code(6));
 f.disk.cores[meta(6).sha256]='tampered';f.launch();assert.equal(f.loaded.at(-1),code(5));scenarios++;
}
{
 const f=fixture({config:{safeMode:true,allowLocalUpdates:true}});
 f.disk.inboxManifest=meta(6);f.disk.inbox=code(6);const u=f.launch();assert.equal(f.loaded.at(-1),code(5));
 assert.equal(f.disk.state,null);let calls=0;u.check(()=>calls++);assert.equal(calls,0);scenarios++;
}
{
 const f=fixture({config:{allowLocalUpdates:true}});f.disk.inboxManifest=meta(6);f.disk.inbox=code(6);
 const u=f.launch();assert.equal(f.loaded[0],code(6));u.ready();assert.equal(f.disk.state.active.revision,6);scenarios++;
}
{
 const f=fixture({config:{enabled:true,feedUrl:'https://updates.example/manifest.json'}});const u=f.launch();u.ready();
 const release={...meta(6),url:'https://updates.example/6/hook.js'};let paths=[];
 u.check((url,cb)=>{paths.push(url);cb(200,url.endsWith('manifest.json')?JSON.stringify(release):code(6));});
 assert.equal(paths.length,2);assert.equal(f.disk.state.pending.revision,6);assert.equal(f.loaded.length,1);
 u.check(()=>{throw Error('must check once per session');});scenarios++;
}
for (const kind of ['offline','bad-hash','other-origin','http','incompatible','old','bad-json']) {
 const f=fixture({config:{feedUrl:'https://updates.example/manifest.json'}});const u=f.launch();u.ready();
 const release={...meta(6),url:'https://updates.example/6/hook.js'};
 if(kind==='bad-hash')release.sha256='f'.repeat(64);
 if(kind==='other-origin')release.url='https://evil.example/hook.js';
 if(kind==='http')release.url='http://updates.example/hook.js';
 if(kind==='incompatible')release.gameVersionCode=12000;
 if(kind==='old')Object.assign(release,meta(4));
 u.check((url,cb)=>{if(kind==='offline')throw Error('network offline');
 cb(200,url.endsWith('manifest.json')?(kind==='bad-json'?'no json':JSON.stringify(release)):code(6));});
 assert.equal(f.disk.state?.pending || null,null,kind);assert.equal(f.loaded.length,1);scenarios++;
}
{
 const f=fixture();const u=f.launch();for(const url of ['http://x.test/a','https://u:p@x.test/a','https://x.test/a?token=secret','https://x.test/a#x','file:///x'])
 assert.throws(()=>u.httpsOrigin(url));
 assert.equal(u.httpsOrigin('https://UPDATES.example/hook.js'),'https://updates.example:443');
 assert.throws(()=>u.stage(meta(6),'wrong body'));assert.throws(()=>u.stage({...meta(6),bytes:9e6},code(6)));
 assert.throws(()=>u.stage({...meta(6),sha256:'../escape'},code(6)));scenarios++;
}
{
 // Interruption after publishing a hook but before publishing its state is harmless.
 const f=fixture();f.disk.cores[meta(6).sha256]=code(6);f.launch();assert.equal(f.loaded[0],code(5));scenarios++;
}
{
 // A trial that stops being a candidate (its file is gone) must not leave
 // the booting mark behind: the launcher waits on it before every update.
 const f=fixture();f.launch().stage(meta(6),code(6));f.launch();assert.equal(f.disk.state.booting,meta(6).sha256);
 delete f.disk.cores[meta(6).sha256];f.launch();assert.equal(f.loaded.at(-1),code(5));
 assert.equal(f.disk.state.booting,null);assert.equal(f.disk.state.bootTries,0);scenarios++;
}
console.log(`PASS: ${scenarios} update lifecycle, rollback, integrity, offline and compatibility scenarios`);
{
 const f=fixture();f.disk.state={schema:1,active:meta(4),previous:null,pending:null,booting:null,rejected:[]};
 f.disk.cores[meta(4).sha256]=code(4);f.launch();
 assert.equal(f.loaded.at(-1),code(5),'a new APK must not select a cached core older than its embedded core');
}
{
 const disk={};const context={};vm.createContext(context);vm.runInContext(engine,context);
 const u=context.createRebornUpdater({readJSON:()=>null,writeJSON:()=>{},log:()=>{},byteLength:s=>Buffer.byteLength(s),
  sha256:sha,verifySignature:naclVerify,evaluate:()=>{},writeCore:(h,c)=>disk[h]=c,readCore:h=>disk[h]},
  {...embedded,feedUrl:'https://updates.example/manifest.json'});
 u.boot();u.ready();let requests=0;
 u.check((url,cb)=>{requests++;cb(200,JSON.stringify({...meta(6),url:'https://updates.example/6/hook.js'}));});
 assert.equal(requests,2,'embedded update channel works without external configuration');
}
console.log('PASS: APK upgrade revision floor and embedded HTTPS feed');
{
 const f=fixture();let u=f.launch();u.stage(meta(6),code(6));u=f.launch();u.ready();
 const newer=sign({...unsignedMeta(6),revision:7,version:'test-7-identical-core'});
 assert(u.stage(newer,code(6)));u=f.launch();u.ready();
 assert.equal(f.disk.state.active.revision,7,'a manifest-only release must commit its new revision');
 assert.equal(f.disk.state.pending,null);
}
console.log('PASS: higher revision with unchanged payload commits and clears pending');
{
 // A cached patch that cannot be read once (storage busy) is not rejected
 // for good: the next start uses it again. A corrupted one is rejected.
 const f=fixture();f.launch().stage(meta(6),code(6));f.launch().ready();
 const saved=f.disk.cores[meta(6).sha256];delete f.disk.cores[meta(6).sha256];
 f.launch();assert.equal(f.loaded.at(-1),code(5),'falls back while unreadable');
 assert(!f.disk.state.rejected.includes(meta(6).sha256),'an unreadable file is not proof of a bad patch');
 f.disk.cores[meta(6).sha256]=saved;f.launch();assert.equal(f.loaded.at(-1),code(6),'used again once readable');
 f.disk.cores[meta(6).sha256]=code(6)+'tampered';f.launch();
 assert(f.disk.state.rejected.includes(meta(6).sha256),'a mismatching file is rejected');
}
console.log('PASS: unreadable cached patch kept, corrupted one rejected');
{
 // Release signatures: only manifests signed with the pinned key are staged.
 const f=fixture();const u=f.launch();u.ready();
 assert.throws(()=>u.stage(unsignedMeta(6),code(6)),/Unsigned/);
 const forged={...unsignedMeta(6),signature:'00'.repeat(64)};
 assert.throws(()=>u.stage(forged,code(6)),/signature does not match/);
 const resigned={...meta(6),version:'test-6-other'};
 assert.throws(()=>u.stage(resigned,code(6)),/signature does not match/,'a signed field changed after signing');
 assert.equal(f.disk.state?.pending??null,null);assert.deepEqual(f.disk.state?.rejected??[],[]);
 // The same text as tools/core_signing.py: its fixed-key signature checks
 // out here, so the next error is the size of the (fake) payload.
 const python={schema:1,format:'tesl-reborn-hook-v1',loaderApi:1,gameVersionCode:11009,abi:'arm64-v8a',revision:7,version:'test-7',bytes:10,sha256:'ab'.repeat(32),
  signature:'dc5847d95dffeb0449c0071144030b9e3cbc270ac878f02d913b23ca750bcb45eb2a7da1fffeba8d077c740e0e72cbc86d101de71949e3e633565a577eb2e500'};
 assert.throws(()=>u.stage(python,'0123456789'),/size, SHA-256/);
 assert(u.stage(meta(6),code(6)));
}
{
 // A pending patch staged by the launcher is checked at boot: unsigned (an
 // older loader saved it) or forged is dropped, never rejected: a forged
 // signature must not block the real release of the same file.
 const f=fixture();f.launch().ready();
 f.disk.cores[sha(code(6))]=code(6);f.disk.state={schema:1,active:null,previous:null,pending:unsignedMeta(6),booting:null,rejected:[]};f.launch();
 assert.equal(f.loaded.at(-1),code(5));assert.equal(f.disk.state.pending,null);
 assert(!f.disk.state.rejected.includes(sha(code(6))));
 f.disk.state.pending={...unsignedMeta(6),signature:'11'.repeat(64)};f.launch();
 assert.equal(f.loaded.at(-1),code(5));assert.equal(f.disk.state.pending,null);
 assert(!f.disk.state.rejected.includes(sha(code(6))));
 assert.deepEqual(f.disk.state.badSignatures,[sha(code(6))+':'+'11'.repeat(64)],'the launcher must not fetch that copy again');
 f.disk.state.pending=meta(6);f.launch();assert.equal(f.loaded.at(-1),code(6),'the signed release still installs');
}
{
 // A local test is signed as one: fine from the inbox, refused from a feed.
 const inboxSigned=sign({...unsignedMeta(6),signedFor:'inbox'});
 const f=fixture({config:{allowLocalUpdates:true}});f.disk.inboxManifest=inboxSigned;f.disk.inbox=code(6);
 f.launch();assert.equal(f.disk.state.pending.revision,6);assert.equal(f.disk.state.pending.signedFor,'inbox');
 f.launch();assert.equal(f.loaded.at(-1),code(6),'an inbox-signed pending patch boots');
 const g=fixture();const u=g.launch();u.ready();
 assert.throws(()=>u.stage(inboxSigned,code(6)),/signature does not match/,'stage() from a feed ignores signedFor');
 // A feed manifest that is not signed by the release key costs no download.
 for(const bad of [unsignedMeta(6),inboxSigned,{...meta(6),signature:'11'.repeat(64)}]){
  const h=fixture({config:{feedUrl:'https://updates.example/manifest.json'}});const v=h.launch();v.ready();const asked=[];
  v.check((asking,cb)=>{asked.push(asking);cb(200,JSON.stringify({...bad,url:'https://updates.example/6/hook.js'}));});
  assert.equal(asked.length,1,'no payload download for an unsigned manifest');assert.equal(h.disk.state?.pending??null,null);
  assert.deepEqual(h.disk.state?.rejected??[],[]);
 }
}
{
 // An inbox test does not hold back releases (it may be an old one another
 // app dropped into shared storage), and is not staged again while active.
 const inbox9=sign({...unsignedMeta(9),signedFor:'inbox'});
 const f=fixture({config:{allowLocalUpdates:true,feedUrl:'https://updates.example/manifest.json'}});
 f.disk.cores[sha(code(9))]=code(9);
 f.disk.state={schema:1,active:inbox9,previous:null,pending:null,booting:null,rejected:[]};
 f.disk.inboxManifest=inbox9;f.disk.inbox=code(9);
 const u=f.launch();assert.equal(f.loaded.at(-1),code(9));assert.equal(f.disk.state.pending,null,'active inbox test not restaged');
 u.ready();
 u.check((asking,cb)=>cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(6),url:'https://updates.example/6/hook.js'}):code(6)));
 assert.equal(f.disk.state.pending.revision,6,'a release below the inbox test still installs');
 // The test stays in the inbox: each later release keeps running, the old
 // test never comes back.
 f.disk.state.inboxStaged=[`${inbox9.sha256}:9`];
 for(const r of [6,7,8]){
  for(let i=0;i<2;i++){const v=f.launch();v.ready();
   v.check((asking,cb)=>cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(r),url:`https://updates.example/${r}/hook.js`}):code(r)));}
  const v=f.launch();v.ready();assert.equal(f.loaded.at(-1),code(r),`release ${r}`);assert.equal(f.disk.state.pending,null);
 }
}
{
 // While an inbox test runs, the release it replaced is not fetched again.
 const f=fixture({config:{allowLocalUpdates:true,feedUrl:'https://updates.example/manifest.json'}});
 f.disk.cores[sha(code(6))]=code(6);
 f.disk.state={schema:1,active:meta(6),previous:null,pending:null,booting:null,rejected:[]};
 f.disk.inboxManifest=sign({...unsignedMeta(7),signedFor:'inbox'});f.disk.inbox=code(7);
 f.launch();const u=f.launch();assert.equal(f.loaded.at(-1),code(7));u.ready();
 let asked=0;u.check((asking,cb)=>{asked++;cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(6),url:'https://updates.example/6/hook.js'}):code(6));});
 assert.equal(asked,1);assert.equal(f.disk.state.pending,null);assert.equal(u.status(),'up-to-date');
 const again=f.launch();assert.equal(f.loaded.at(-1),code(7),'the test keeps running');again.ready();
 // A wrongly signed feed manifest seen in the game is remembered for the launcher.
 const g=fixture({config:{feedUrl:'https://updates.example/manifest.json'}});const v=g.launch();v.ready();
 v.check((asking,cb)=>cb(200,JSON.stringify({...meta(6),signature:'22'.repeat(64),url:'https://updates.example/6/hook.js'})));
 assert.deepEqual(g.disk.state.badSignatures,[sha(code(6))+':'+'22'.repeat(64)]);
}
{
 // Two inbox tests in a row: previous stays the release, which is neither
 // fetched again nor offered; with local updates off a test never boots.
 const feed='https://updates.example/manifest.json';
 const f=fixture({config:{allowLocalUpdates:true,feedUrl:feed}});
 f.disk.cores[sha(code(6))]=code(6);
 f.disk.state={schema:1,active:meta(6),previous:null,pending:null,booting:null,rejected:[]};
 for(const r of [7,8]){f.disk.inboxManifest=sign({...unsignedMeta(r),signedFor:'inbox'});f.disk.inbox=code(r);f.launch();f.launch().ready();}
 assert.equal(f.loaded.at(-1),code(8));assert.equal(f.disk.state.previous.revision,6);
 const u=f.launch();u.ready();
 u.check((asking,cb)=>cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(6),url:'https://updates.example/6/hook.js'}):code(6)));
 assert.equal(f.disk.state.pending,null);assert.equal(u.status(),'up-to-date');
 const g=fixture({config:{allowLocalUpdates:false}});g.disk.cores[sha(code(9))]=code(9);g.disk.cores[sha(code(7))]=code(7);
 g.disk.state={schema:1,active:meta(7),previous:sign({...unsignedMeta(9),signedFor:'inbox'}),pending:null,booting:null,rejected:[]};
 delete g.disk.cores[sha(code(7))];g.launch().ready();
 assert.equal(g.loaded.at(-1),code(5),'an unreadable release falls back to the APK core, not to an old test');
 assert.equal(g.disk.state.active.revision,7,'the release stays active and comes back');
}
{
 // An inbox test of the same file as the active release keeps that release
 // as the floor: it is not fetched again.
 const f=fixture({config:{allowLocalUpdates:true,feedUrl:'https://updates.example/manifest.json'}});
 f.disk.cores[sha(code(7))]=code(7);
 f.disk.state={schema:1,active:meta(7),previous:meta(6),pending:null,booting:null,rejected:[]};
 f.disk.inboxManifest=sign({...unsignedMeta(9,code(7)),signedFor:'inbox'});f.disk.inbox=code(7);
 f.launch();const u=f.launch();u.ready();assert.equal(f.disk.state.active.revision,9);assert.equal(f.disk.state.previous.revision,7);
 let asked=0;u.check((asking,cb)=>{asked++;cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(7),url:'https://updates.example/7/hook.js'}):code(7));});
 assert.equal(asked,1);assert.equal(f.disk.state.pending,null);
}
{
 // The same build published as a release after its inbox test commits as a
 // release; an earlier inbox file put back is not staged again.
 const f=fixture({config:{allowLocalUpdates:true,feedUrl:'https://updates.example/manifest.json'}});
 f.disk.cores[sha(code(6))]=code(6);
 f.disk.state={schema:1,active:meta(6),previous:null,pending:null,booting:null,rejected:[]};
 const testA=sign({...unsignedMeta(7),signedFor:'inbox'}),testB=sign({...unsignedMeta(8),signedFor:'inbox'});
 f.disk.inboxManifest=testA;f.disk.inbox=code(7);f.launch();const u=f.launch();u.ready();
 u.check((asking,cb)=>cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(7),url:'https://updates.example/7/hook.js'}):code(7)));
 assert.equal(f.disk.state.pending.revision,7);
 f.launch().ready();assert.equal(f.disk.state.active.signedFor,undefined,'release 7 committed');assert.equal(f.disk.state.pending,null);
 f.disk.inboxManifest=testB;f.disk.inbox=code(8);f.launch();f.launch().ready();assert.equal(f.loaded.at(-1),code(8));
 f.disk.inboxManifest=null;const w=f.launch();w.ready();
 w.check((asking,cb)=>cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(9),url:'https://updates.example/9/hook.js'}):code(9)));
 f.launch().ready();assert.equal(f.loaded.at(-1),code(9));
}
{
 // Tests 20 and 21 ran, release 10 came after: neither old test file is
 // staged again when put back (another app could on Android 8-10).
 const f=fixture({config:{allowLocalUpdates:true,feedUrl:'https://updates.example/manifest.json'}});
 const tests=[20,21].map(r=>sign({...unsignedMeta(r),signedFor:'inbox'}));
 for(const [i,t] of tests.entries()){f.disk.inboxManifest=t;f.disk.inbox=code(20+i);f.launch();f.launch().ready();}
 f.disk.inboxManifest=null;const u=f.launch();u.ready();
 u.check((asking,cb)=>cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(10),url:'https://updates.example/10/hook.js'}):code(10)));
 f.launch().ready();assert.equal(f.loaded.at(-1),code(10));
 for(const [i,t] of tests.entries()){f.disk.inboxManifest=t;f.disk.inbox=code(20+i);f.launch();
  assert.equal(f.disk.state.pending,null,`test ${20+i} not staged again`);assert.equal(f.loaded.at(-1),code(10));}
}
{
 // Killed starts of a test of the active release's file do not reject that
 // working file.
 const f=fixture({config:{allowLocalUpdates:true,feedUrl:'https://updates.example/manifest.json'}});
 f.disk.cores[sha(code(6))]=code(6);
 f.disk.state={schema:1,active:meta(6),previous:null,pending:null,booting:null,rejected:[]};
 f.disk.inboxManifest=sign({...unsignedMeta(7,code(6)),signedFor:'inbox'});f.disk.inbox=code(6);
 for(let i=0;i<4;i++)f.launch();
 assert(!f.disk.state.rejected.includes(sha(code(6))),'a working file is not rejected');
 assert.equal(f.loaded.at(-1),code(6));assert.equal(f.disk.state.active.revision,6);
}
{
 // The running file republished under a new revision that then fails
 // (throws or is killed) is not fetched again; the file itself stays usable.
 for(const mode of ['throw','kill']){
  const f=fixture({config:{feedUrl:'https://updates.example/manifest.json'}});
  f.disk.cores[sha(code(7))]=code(7);
  f.disk.state={schema:1,active:meta(7),previous:null,pending:null,booting:null,rejected:[]};
  const again=meta(8,code(7));
  const u=f.launch();u.ready();
  u.check((asking,cb)=>cb(200,asking.endsWith('manifest.json')?JSON.stringify({...again,url:'https://updates.example/8/hook.js'}):code(7)));
  assert.equal(f.disk.state.pending.revision,8);
  if(mode==='throw'){f.fail=true;f.launch();f.fail=false;}else for(let i=0;i<3;i++)f.launch();
  const v=f.launch();v.ready();assert.equal(f.loaded.at(-1),code(7),mode);assert.equal(f.disk.state.active.revision,7);
  assert(!f.disk.state.rejected.includes(sha(code(7))));assert.deepEqual(f.disk.state.failedReleases,[sha(code(7))+':8']);
  let asked=0;v.check((asking,cb)=>{asked++;cb(200,JSON.stringify({...again,url:'https://updates.example/8/hook.js'}));});
  assert.equal(asked,1,mode);assert.equal(f.disk.state.pending,null);
 }
}
{
 // A fallback to previous that throws or hangs ends on the APK core, as it
 // always did. With local updates turned off under a test, the release it
 // replaced is active again: neither a throw nor killed starts reject it.
 for(const mode of ['throw','kill']){
  const f=fixture();f.disk.cores[sha(code(6))]=code(6);
  f.disk.state={schema:1,active:meta(7),previous:meta(6),pending:null,booting:null,rejected:[]};
  if(mode==='throw'){f.fail=true;f.launch();f.fail=false;}else for(let i=0;i<3;i++)f.launch();
  f.launch().ready();assert.equal(f.loaded.at(-1),code(5),mode);
  const g=fixture({config:{allowLocalUpdates:false}});g.disk.cores[sha(code(6))]=code(6);
  g.disk.state={schema:1,active:sign({...unsignedMeta(9,code(6)),signedFor:'inbox'}),previous:meta(6),pending:null,booting:null,rejected:[]};
  if(mode==='throw'){g.fail=true;g.launch();g.fail=false;}else for(let i=0;i<3;i++)g.launch();
  g.launch().ready();assert.equal(g.loaded.at(-1),code(6),'inbox '+mode);assert.equal(g.disk.state.booting,null);
  assert.equal(g.disk.state.active.revision,6);assert.equal(g.disk.state.active.signedFor,undefined);
  const h=fixture({config:{allowLocalUpdates:false}});h.disk.cores[sha(code(6))]=code(6);h.disk.cores[sha(code(100))]=code(100);
  h.disk.state={schema:1,active:sign({...unsignedMeta(100),signedFor:'inbox'}),previous:meta(6),pending:null,booting:null,rejected:[]};
  if(mode==='throw'){h.fail=true;h.launch();h.fail=false;}else for(let i=0;i<3;i++)h.launch();
  h.launch().ready();assert.equal(h.loaded.at(-1),code(6),'test off '+mode);
  assert.deepEqual(h.disk.state.rejected,[]);assert.equal(h.disk.state.active.revision,6);
  // A release of the test's file staged before local updates went off: its
  // failure marks only that entry, then the replaced release is active.
  const k=fixture({config:{allowLocalUpdates:false}});k.disk.cores[sha(code(6))]=code(6);k.disk.cores[sha(code(100))]=code(100);
  k.disk.state={schema:1,active:sign({...unsignedMeta(100),signedFor:'inbox'}),previous:meta(6),pending:meta(101,code(100)),booting:null,rejected:[]};
  if(mode==='throw'){k.fail=true;k.launch();k.fail=false;}else for(let i=0;i<3;i++)k.launch();
  const kv=k.launch();kv.ready();assert.equal(k.loaded.at(-1),code(6),'pending test file '+mode);
  assert.deepEqual(k.disk.state.rejected,[]);assert.deepEqual(k.disk.state.failedReleases,[sha(code(100))+':101']);
  assert.equal(kv.stage(meta(102,code(100)),code(100)),true,'a later release of the file still comes');
  // The same with a mis-signed release of the test's file pending: dropped,
  // then the replaced release is active (a throw does not reject it).
  const m=fixture({config:{allowLocalUpdates:false}});m.disk.cores[sha(code(6))]=code(6);m.disk.cores[sha(code(100))]=code(100);
  m.disk.state={schema:1,active:sign({...unsignedMeta(100),signedFor:'inbox'}),previous:meta(6),pending:{...meta(101,code(100)),signature:'00'.repeat(64)},booting:null,rejected:[]};
  if(mode==='throw'){m.fail=true;m.launch();m.fail=false;}else for(let i=0;i<3;i++)m.launch();
  m.launch().ready();assert.equal(m.loaded.at(-1),code(6),'bad pending '+mode);
  assert.deepEqual(m.disk.state.rejected,[]);assert.equal(m.disk.state.active.revision,6);
 }
}
{
 // A release that failed to read once and fell back to previous comes again.
 const f=fixture({config:{feedUrl:'https://updates.example/manifest.json'}});
 f.disk.cores[sha(code(6))]=code(6);
 f.disk.state={schema:1,active:meta(7),previous:meta(6),pending:null,booting:null,rejected:[]};
 const u=f.launch();assert.equal(f.loaded.at(-1),code(6));u.ready();
 assert.equal(f.disk.state.active.revision,6);
 u.check((asking,cb)=>cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(7),url:'https://updates.example/7/hook.js'}):code(7)));
 assert.equal(f.disk.state.pending?.revision,7,'release 7 is fetched again');
}
{
 // The old owner's address still finds the moved channel.
 const repo='https://raw.githubusercontent.com/Solomag/tesl-reborn-android/';
 const old='https://raw.githubusercontent.com/ssorgatem/tesl-reborn-android/';
 const f=fixture({config:{feedUrl:old+'main/updates/stable/manifest.json'},embedded:{...embedded,allowedFeeds:[repo+'main/updates/']}});
 const u=f.launch();u.ready();const asked=[];
 u.check((asking,cb)=>{asked.push(asking);cb(200,asking.endsWith('manifest.json')?JSON.stringify({...meta(6),url:repo+'main/updates/payloads/6.js'}):code(6));});
 assert.deepEqual(asked,[repo+'main/updates/stable/manifest.json',repo+'main/updates/payloads/6.js']);
 assert.equal(f.disk.state.pending.revision,6);
}
{
 // An active patch an older loader accepted (no signature) keeps working
 // after the APK update, so the revision floor does not strand the phone.
 const f=fixture();f.disk.state={schema:1,active:unsignedMeta(8),previous:null,pending:null,booting:null,rejected:[]};
 f.disk.cores[sha(code(8))]=code(8);f.launch();assert.equal(f.loaded.at(-1),code(8));
}
{
 // Feeds and payloads only from this project's channels.
 for(const [feed,url,ok] of [
   ['https://updates.example/manifest.json','https://updates.example/6/hook.js',true],
   ['https://evil.example/manifest.json','https://evil.example/6/hook.js',false],
   ['https://updates.example.evil/manifest.json','https://updates.example.evil/6/hook.js',false],
   ['https://updates.example/../x/manifest.json','https://updates.example/6/hook.js',false],
   ['https://updates.example/%2e%2e/manifest.json','https://updates.example/6/hook.js',false],
   ['https://updates.example/manifest.json','https://updates.example/a/../../hook.js',false]]) {
  const f=fixture({config:{feedUrl:feed}});const u=f.launch();u.ready();const asked=[];
  u.check((asking,cb)=>{asked.push(asking);cb(200,asking===feed?JSON.stringify({...meta(6),url}):code(6));});
  assert.equal(f.disk.state?.pending?.revision===6,ok,`${feed} ${url}`);
  if(!ok)assert(asked.length<2,'nothing downloaded from outside the channels');
 }
}
console.log('PASS: signed manifests only, launcher-staged patches checked at boot, older active patch kept, feed allowlist');
