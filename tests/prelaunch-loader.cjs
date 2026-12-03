const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert/strict'),crypto=require('crypto');
const root=process.argv[2];if(!root)throw Error('JVM fixture directory required');
const files=path.join(root,'success/tesl-reborn-updater');const state=JSON.parse(fs.readFileSync(path.join(files,'state.json')));
// The fixed test key of tests/test_publish_and_apk.py signed the staged manifest.
const embedded={meta:JSON.parse(fs.readFileSync(path.join(root,'embedded.json'))),code:fs.readFileSync(path.join(root,'embedded.js'),'utf8'),
 publicKey:'79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664',allowedFeeds:['https://raw.githubusercontent.com/Solomag/tesl-reborn-android/main/updates/','https://raw.githubusercontent.com/Solomag/tesl-reborn-android/android-ui-and-update-loader/updates/']};
const verifySignature=(m,s,k)=>crypto.verify(null,Buffer.from(m),crypto.createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(k)]),format:'der',type:'spki'}),Buffer.from(s));
const c={};vm.createContext(c);vm.runInContext(fs.readFileSync('runtime/update-engine.js','utf8'),c);
let boots=0,saved=state;
c.TeslRebornUpdater=c.createRebornUpdater({readJSON:key=>key==='state'?saved:null,writeJSON:(key,value)=>{if(key==='state')saved=structuredClone(value);},readCore:hash=>fs.readFileSync(path.join(files,hash+'.js'),'utf8'),sha256:code=>crypto.createHash('sha256').update(code).digest('hex'),byteLength:code=>Buffer.byteLength(code),verifySignature,evaluate:code=>{boots++;vm.runInContext(code,c);},log:()=>{}},embedded);
c.TeslRebornUpdater.boot();assert.equal(boots,1);assert.equal(c.prelaunchLoaded,true);assert.equal(c.TeslRebornUpdater.current().revision,51);assert.equal(saved.active.revision,51);assert.equal(saved.pending,null);assert.equal(saved.booting,null);
console.log('PASS: actual Java-staged update loads and commits in first Unity boot through unchanged API 1');
