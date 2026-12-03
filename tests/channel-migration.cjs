const vm=require('vm'),assert=require('assert/strict'),{transformSync}=require('esbuild');
// The OTA rewrites only the old ssorgatem test feed, keeps every other setting,
// and leaves stable, custom, missing or broken configs untouched.
const c={};vm.createContext(c);vm.runInContext(transformSync(require('./source.cjs')('channel-migration'),{loader:'ts'}).code,c);
const fork='https://raw.githubusercontent.com/ssorgatem/tesl-reborn-android/android-ui-and-update-loader/updates/test/manifest.json';
const test='https://raw.githubusercontent.com/Solomag/tesl-reborn-android/android-ui-and-update-loader/updates/test/manifest.json';
const stable='https://raw.githubusercontent.com/Solomag/tesl-reborn-android/main/updates/stable/manifest.json';
const oldStable='https://raw.githubusercontent.com/ssorgatem/tesl-reborn-android/main/updates/stable/manifest.json';
const run=(text,ok=true)=>{let written=null;const result=c.migrateUpdateChannel({read:()=>text,write:t=>{written=t;return ok;}});return {result,written};};
let r=run(JSON.stringify({enabled:false,safeMode:false,allowLocalUpdates:false,feedUrl:fork}));
assert.equal(r.result,'migrated');assert.deepEqual(JSON.parse(r.written),{enabled:false,safeMode:false,allowLocalUpdates:false,feedUrl:test},'only the feed changes');
for(const feed of [test,stable,oldStable,'https://example.test/custom.json'])assert.deepEqual(run(JSON.stringify({feedUrl:feed})),{result:'unchanged',written:null});
assert.deepEqual(run(''),{result:'unchanged',written:null});
assert.deepEqual(run('{broken'),{result:'unreadable',written:null});
assert.equal(run(JSON.stringify({feedUrl:fork}),false).result,'write-failed');
const channels=JSON.parse(require('fs').readFileSync('runtime/channel.json','utf8'));
assert.equal(channels.channels.test,test,'the migration target is the published test channel');
assert.equal(channels.channels.stable,stable);
console.log('PASS: the old ssorgatem test feed moves to Solomag once; other settings and feeds stay');
{
  // The new patch's health watch: frames for 15 s accept it; no frames for a
  // minute accept it only when the frame hook itself is missing.
  const run=(frameHook,frames)=>{const s={started:0,healthySince:0,lastFrame:0,frameHook};
    for(let t=1000;t<=120000;t+=1000){if(frames&&t>=frames)s.lastFrame=t;const step=c.patchHealth(s,t);if(step!=='wait')return [step,t];}return ['wait'];};
  assert.deepEqual(run(true,5000),['accept',20000]);
  assert.deepEqual(run(false,0),['accept-unchecked',61000],'no frame hook: accepted after a minute');
  assert.deepEqual(run(true,0),['wait'],'frame hook in place but no frame: never accepted');
  const s={started:0,healthySince:0,lastFrame:10000,frameHook:true};
  assert.equal(c.patchHealth(s,10000),'wait');assert.equal(c.patchHealth(s,14000),'wait','a 4 s gap starts the count again');assert.equal(s.healthySince,0);
  console.log('PASS: patch health watch accepts after 15 s of frames and never on a stuck loop');
}
