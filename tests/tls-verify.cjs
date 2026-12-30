// Report 157: endless loading after a match. The TLS check called Java with
// Frida's default "steal", which takes the SIGSEGVs ART raises and handles
// itself. This runs hook/09 against a small fake JNI and il2cpp: every call that
// can run Java or game code must be made with exceptions: "propagate"; a wrong
// host is still refused; a failure of the check itself allows the connection
// and says where it failed and how many times.
const vm = require('node:vm'), assert = require('node:assert/strict'), { transformSync } = require('esbuild');
const source = require('./source.cjs')('tls-verify');

const memory = new Map(), natives = new Map(), made = [], lines = [];
let heap = 0x900000, replaced = null, failAt = '';
class P {
  constructor(v) { this.v = Number(v); }
  add(n) { return new P(this.v + Number(n)); }
  isNull() { return this.v === 0; }
  equals(o) { return this.v === o.v; }
  toString() { return `0x${this.v.toString(16)}`; }
  get() { return memory.get(this.v); }
  set(v) { memory.set(this.v, v); return this; }
  readPointer() { return this.get() || new P(0); }
  writePointer(v) { return this.set(v); }
  writeS64(v) { return this.set(v); }
  writeByteArray() { return this; }
  readInt() { return this.get(); }
  readUtf8String() { return this.get(); }
  readUtf16String() { return this.get(); }
  readByteArray() { return this.get(); }
}
const NULL = new P(0);
const alloc = size => { const p = new P(heap); heap += Math.max(8, size) + 8; return p; };
const put = value => alloc(8).set(value);
const native = (address, fn) => { natives.set(address, fn); return new P(address); };

// Java objects are pointers to {cls, ...}; method ids point to a name.
let pending = false;
const object = value => put(value);
const names = ['tesl-reborn.com', '*.tesl-reborn.com'];
const call = (self, _cls, id, args) => {
  const name = id.get(), o = self.get();
  if (name === failAt) throw Error('access violation accessing 0x0');
  if (name === 'generateCertificate') return object({ cls: 'cert' });
  if (name === 'getTrustManagers') return object([object({ cls: 'tm' })]);
  if (name === 'getSubjectAlternativeNames') return object({ cls: 'list' });
  if (name === 'iterator') return object({ cls: 'iterator', next: 0 });
  if (name === 'hasNext') return o.next < names.length ? 1 : 0;
  if (name === 'next') return object({ cls: 'entry', name: names[o.next++] });
  if (name === 'get') return object(args.get() === 0 ? { cls: 'Integer' } : { cls: 'String', text: o.name });
  if (name === 'intValue') return 2;
  return NULL;
};
const env = new P(0x1000), envTable = new P(0x2000), javaVm = new P(0x3000), vmTable = new P(0x4000);
env.set(envTable); javaVm.set(vmTable);
const jni = (index, fn) => envTable.add(index * 8).set(native(0x10000 + index, (_env, ...a) => fn(...a)));
const id = (_cls, name) => put(name.get());
jni(6, name => object({ cls: name.get() })); jni(17, () => { pending = false; });
jni(19, () => 0); jni(20, () => NULL); jni(21, o => o); jni(30, () => object({ cls: 'new' }));
jni(31, () => object({ cls: 'class' })); jni(33, id); jni(113, id);
for (const index of [66, 69, 81, 93]) jni(index, call);
jni(116, () => object({ cls: 'static result' }));
jni(167, text => object({ cls: 'String', text: text.get() }));
jni(169, o => put(o.get().text)); jni(170, () => {});
jni(172, () => object([])); jni(173, (array, i) => array.get()[i]); jni(174, () => {});
jni(176, () => object({ cls: 'byte[]' })); jni(208, () => {}); jni(228, () => pending ? 1 : 0);
vmTable.add(6 * 8).set(native(0x20006, (_vm, out) => { out.writePointer(env); return 0; }));
vmTable.add(7 * 8).set(native(0x20007, () => -1)); vmTable.add(5 * 8).set(native(0x20005, () => 0));

const exports_ = {}, il2cpp = (name, fn) => { exports_[name] = native(0x30000 + Object.keys(exports_).length, fn); };
let host = 'tesl-reborn.com';
il2cpp('il2cpp_runtime_invoke', method => method.get() === 'get_Host' ? put(host) : put('DER'));
il2cpp('il2cpp_class_get_method_from_name', (_cls, name) => put(name.get()));
il2cpp('il2cpp_object_get_class', () => put('class')); il2cpp('il2cpp_array_length', () => 1);
il2cpp('il2cpp_string_chars', s => s); il2cpp('il2cpp_string_length', s => s.get().length);
for (const name of ['il2cpp_class_from_name', 'il2cpp_domain_get', 'il2cpp_domain_get_assemblies', 'il2cpp_assembly_get_image']) il2cpp(name, () => NULL);

const BASE = new P(0x70000000);
BASE.add(0x129b2cc).set(Uint8Array.from([0xe0, 3, 0, 0x32, 0xc0, 3, 0x5f, 0xd6]).buffer);
const context = {
  NULL, log: line => lines.push(line), unityPlayerLoop: { jvm: () => javaVm },
  Process: { pointerSize: 8, findModuleByName: () => null }, Module: {},
  Memory: { alloc, allocUtf8String: put, copy() {} },
  NativeFunction: function (address, _ret, _args, options) {
    made.push({ address: address.v, options });
    return (...args) => natives.get(address.v)(...args);
  },
  NativeCallback: function (fn) { return fn; },
  Interceptor: { replace(address, fn) { assert.equal(address.v, BASE.v + 0x129b2cc); replaced = fn; } },
  setInterval: () => 0, clearInterval() {},
};
vm.createContext(context);
vm.runInContext(transformSync(source, { loader: 'ts' }).code, context);
context.teslRebornOnIl2cppReady({ base: BASE, path: '', findExportByName: name => exports_[name] });
assert(replaced, 'IsValid is replaced');

const certs = alloc(64); certs.add(0x20).writePointer(put('cert'));
const check = name => { host = name; lines.length = 0; return replaced(NULL, put('uri'), certs, NULL); };

assert.equal(check('tesl-reborn.com'), 1, 'the real host passes');
assert(lines.some(l => /TLS: VALID tesl-reborn\.com/.test(l)), lines.join('\n'));
assert.equal(check('pubsub.tesl-reborn.com'), 1, 'a wildcard host passes');
assert.equal(check('evil.example'), 0, 'a certificate for another host is refused');
assert(lines.some(l => /TLS: REJECT evil\.example/.test(l)));

// Everything reached through the JNI tables, and il2cpp_runtime_invoke, runs
// code whose faults belong to ART or IL2CPP.
const runs = made.filter(f => f.address < 0x30000 || f.address === exports_.il2cpp_runtime_invoke.v);
assert(runs.length > 20, 'the check went through JNI');
for (const f of runs) assert.equal(f.options?.exceptions, 'propagate', `0x${f.address.toString(16)} must leave ART its own signals`);

failAt = 'checkServerTrusted';
assert.equal(check('tesl-reborn.com'), 1, 'a failure of the check itself allows');
assert.deepEqual(lines, ['TLS: error #1 on tesl-reborn.com while checking the chain (allowing): Error: access violation accessing 0x0']);
check('tesl-reborn.com');
assert(/^TLS: error #2 on tesl-reborn\.com/.test(lines[0]), 'a repeat is logged with its number');
failAt = 'generateCertificate';
check('matchserver.tesl-reborn.com');
assert(/error #1 on matchserver\.tesl-reborn\.com while parsing certificate 0/.test(lines[0]), 'errors are counted per host');
failAt = 'checkServerTrusted';
for (let i = 0; i < 17; i++) check('tesl-reborn.com');
assert.equal(check('tesl-reborn.com') && lines.length, 1, 'the 20th error is logged');
check('tesl-reborn.com'); assert.equal(lines.length, 0, 'the 21st is not');
failAt = '';
check('tesl-reborn.com');
assert(/VALID tesl-reborn\.com/.test(lines[0]), 'the next good check shows it recovered');

console.log('PASS: the TLS check leaves ART its own signals, refuses a wrong host and counts its own failures');
