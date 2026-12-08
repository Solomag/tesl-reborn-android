// The Reborn 1.4.0 collection search query language, on plain card data.
const vm = require('node:vm'), assert = require('node:assert/strict');
const { transformSync } = require('esbuild');
const context = {}; vm.createContext(context);
vm.runInContext(transformSync(require('./source.cjs')('collection-search'), {loader:'ts'}).code +
  '\nthis.api={parseCollectionQuery,collectionCardMatches,collectionDescriptionIcons,collectionInitials,collectionPlain};', context);
const { parseCollectionQuery: parse, collectionCardMatches: matches } = context.api;
const words = {premium:'premium', unique:'unique', isNew:'new', double:'double'};
let metaReads = 0;
function card(o) {
  const meta = {name:'', abbreviation:'', description:'', icons:new Set(), keywords:new Set(), subTypes:new Set(),
    mechanics:new Set(), tokens:new Set(), ...o.meta};
  return {subtypes:o.subtypes||[], premium:!!o.premium, unique:!!o.unique, isNew:()=>!!o.isNew, double:()=>!!o.double,
    meta:()=>{metaReads++;return meta;}};
}
const q = text => JSON.parse(JSON.stringify(parse(text)));
assert.deepEqual(q('#Guard -c:hlaalu  wolf'), [
  {excluded:false,keyword:'guard',type:'keyword'},{excluded:true,keyword:'hlaalu',type:'class'},{excluded:false,keyword:'wolf',type:'term'}]);
assert.deepEqual(q('$tel @orc !summon /tw a:x t:y m:z k:w -'), ['class','subtype','mechanic','abbreviation','abbreviation','subtype','mechanic','keyword']
  .map((type,i)=>({excluded:false,keyword:['tel','orc','summon','tw','x','y','z','w'][i],type})));

const wolf = card({subtypes:[0,9,11,12,40], meta:{name:'grim wolf', abbreviation:'gw', description:'summon: deal 1 damage.',
  keywords:new Set(['guard','prophecy']), subTypes:new Set(['creature','wolf']), mechanics:new Set(['summon']), icons:new Set(['strength'])}});
const m = (text, c=wolf) => matches(parse(text), c, words);
assert(m(''), 'an empty query shows every card');
assert(m('$hlaalu') && m('c:hl') && !m('$redoran') && !m('$crusader'), 'house needs exactly its attributes');
assert(m('#guard') && m('#gu') && !m('#ward') && m('k:prop'), 'keyword matches whole or from the start');
assert(m('@wol') && m('t:creature') && !m('@orc'), 'type contains');
assert(m('!summ') && !m('!last'), 'mechanic contains');
assert(m('/gw') && !m('/g') && m('gw'), 'initials match whole, also as a plain word');
assert(m('wolf') && m('damage') && m('strength') && m('creat'), 'name, text, colour icon, type');
assert(!m('wo'), 'a plain word under 3 letters is only initials or keyword');
assert(m('gu'), 'a short plain word still finds a keyword prefix');
const dragon = card({meta:{name:'古龙', description:'召唤：抽一张牌。', subTypes:new Set(['生物','龙']), tokens:new Set(['道具'])}});
assert(m('龙', dragon) && m('抽', dragon) && m('召唤', dragon) && m('生物', dragon) && m('道具', dragon) && !m('行动', dragon),
  'Chinese words of one or two characters search name, text, type and tokens');
assert(m('ドラ', card({meta:{name:'ドラゴン'}})) && m('용', card({meta:{name:'용의 숨결'}})), 'Japanese and Korean too');
assert(m('grim -orc') && !m('grim -wolf') && !m('grim orc'), 'every word must hold; - excludes');
assert(!m('$zzz'), 'unknown class matches nothing');
const plain = card({unique:true, premium:true, isNew:true, double:true, meta:{name:'x'}});
assert(m('uniq', plain) && m('prem', plain) && m('new', plain) && m('doub', plain));
assert(!m('uniq') && !m('prem') && !m('new'));
const token = card({subtypes:[84], meta:{tokens:new Set(['smuggler'])}});
assert(m('@smugg', token) && m('smugg', token), 'subtype 84 also searches its tokens');
metaReads = 0; m('$hlaalu'); assert.equal(metaReads, 0, 'a class query reads no card text');
assert.deepEqual([...context.api.collectionDescriptionIcons('Gain <sprite name="iconStrength"> and <sprite name=iconAgility> <sprite name="x">')],
  ['Glossary.Strength.Name','Glossary.Agility.Name']);
assert.equal(context.api.collectionInitials('Grim  Wolf of a Pack'), 'gwop');
assert.equal(context.api.collectionPlain('<b>Summon:</b> Deal'), 'summon: deal');
console.log('PASS: collection search query language (Reborn 1.4.0)');
