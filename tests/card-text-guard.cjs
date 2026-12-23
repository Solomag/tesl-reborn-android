// "[if:]" in a card text (French Call Dragon) sent the game's parser into
// endless recursion; the guard empties only conditions without a comma.
const vm = require('node:vm'), assert = require('node:assert/strict');
const { transformSync } = require('esbuild');
function str(text) {   // an Il2CppString in memory
  const bytes = Buffer.alloc(0x14 + text.length * 2 + 8);
  bytes.writeInt32LE(text.length, 0x10); bytes.write(text, 0x14, 'utf16le');
  const at = offset => ({ text, isNull: () => false, add: n => at(offset + n), readS32: () => bytes.readInt32LE(offset),
    readU32: () => bytes.readUInt32LE(offset), readU16: () => bytes.readUInt16LE(offset),
    readUtf16String: n => bytes.toString('utf16le', offset, offset + n * 2) });
  return at(0);
}
const hooks = {}, logs = [];
const context = { img: {}, log: x => logs.push(x), section: (_, f) => f(), Il2Cpp: { string: x => ({ handle: str(x) }) },
  cls: (_, name) => ({ method: m => ({ virtualAddress: `${name}.${m}` }) }),
  Interceptor: { attach: (address, h) => hooks[address] = h } };
vm.createContext(context);
vm.runInContext(transformSync(require('./source.cjs')('card-text-guard'), { loader: 'ts' }).code, context);
const hook = hooks['SPTESL.DynamicTextUtilities.RecurseStringDynamicTags'];
// The parser reads the text the hook leaves in args[1]; args[0] is unused.
const enter = text => { const args = ['unused', text === null ? { isNull: () => true } : str(text)]; hook.onEnter(args); return args[1].text; };
for (const text of ['if:', 'if:IsEntity', 'if:103552=0']) assert.equal(enter(text), '', text);
for (const text of ['', 'i', 'if', 'IF:', 'iffy', 'add:1', 'wax:x', 'if:103552=0,Invoquez', 'if:,', 'if:IsEntity,[if:103552=0,a][if:],b',
  'Améliorez tous vos cris.<br>[if:IsEntity,[if:],b]']) assert.equal(enter(text), text, 'left as is: ' + text);
assert.equal(enter(null), undefined, 'no text');
assert.equal(logs.length, 1, 'reported once');
console.log('PASS: a condition without a comma no longer hangs the card text parser');
