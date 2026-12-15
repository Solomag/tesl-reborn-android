// Keep the already device-tested bridge snapshot while rebuilding our source.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { transformSync } from 'esbuild';
import { createRequire } from 'node:module';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
// hook/*.ts joined in name order (tools/hook-source.cjs).
const source = createRequire(import.meta.url)('./hook-source.cjs')();
const imports = source.match(/^import "frida-il2cpp-bridge";$/gm);
if (imports?.length !== 1) throw Error('Expected exactly one bridge import');
const code = transformSync(source.replace(/^import "frida-il2cpp-bridge";$/m, ''), {
  loader: 'ts', target: 'es2020', legalComments: 'inline'
}).code;
// The core runs inside the loader's function wrapper (update-engine evaluate),
// so the guard may return before any hook is installed (runtime/process-guard.js).
const guard = readFileSync('runtime/process-guard.js', 'utf8');
const core = '// TESL-REBORN-ANDROID-CORE v1\n' + guard + "if (teslRebornSecondCopy('TESL_REBORN_CORE', 'core')) return;\n" + readFileSync('runtime/load-trace.js', 'utf8') + '\n' + readFileSync('runtime/port-log.js', 'utf8') + '\n' + readFileSync('runtime/il2cpp-bridge.js', 'utf8') + '\n' + readFileSync('runtime/il2cpp-wait.js', 'utf8') + '\n// hook.ts\n' + code;
const old = JSON.parse(readFileSync('runtime/manifest.json', 'utf8'));
const meta = { ...old, sourceSha256: createHash('sha256').update(source).digest('hex'), bytes: Buffer.byteLength(core), sha256: createHash('sha256').update(core).digest('hex') };
writeFileSync('runtime/core.js', core);
writeFileSync('runtime/manifest.json', JSON.stringify(meta, null, 2) + '\n');
const glue = readFileSync('runtime/loader-glue.js', 'utf8');
const { feedUrl, publicKey, allowedFeeds } = JSON.parse(readFileSync('runtime/channel.json', 'utf8'));
if (typeof feedUrl !== 'string' || feedUrl && !/^https:\/\/[a-z0-9.-]+\/[^\s?#\\]*$/i.test(feedUrl)) throw Error('Invalid HTTPS channel URL');
if (typeof publicKey !== 'string' || !/^[a-f0-9]{64}$/.test(publicKey)) throw Error('channel.json needs the release publicKey (tools/core_signing.py public)');
// Each prefix names owner/repository/branch/updates/ (no dot segments or empty
// ones): a shorter prefix would let the loader read any branch or repository.
const channels = Object.values(JSON.parse(readFileSync('runtime/channel.json', 'utf8')).channels || {});
if (!Array.isArray(allowedFeeds) || !allowedFeeds.length ||
    !allowedFeeds.every(p => typeof p === 'string' && /^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*\/updates\/$/.test(p) && !/\/\.{1,2}\//.test(p)) ||
    ![feedUrl, ...channels].every(url => !url || allowedFeeds.some(p => url.startsWith(p)))) throw Error('channel.json allowedFeeds must be owner/repo/branch/updates/ prefixes covering feedUrl and every channel');
if (glue.split('__EMBEDDED_RELEASE__').length !== 2) throw Error('Invalid loader template');
// The loader checks release signatures with the same ed25519 code as the core.
const nacl = transformSync(readFileSync('hook/05-tweetnacl-verify.ts', 'utf8'), { loader: 'ts', target: 'es2020', legalComments: 'inline' }).code;
const loader = nacl + '\n' + guard + '\n' + readFileSync('runtime/update-engine.js', 'utf8') + '\n' +
  // A function: a string replacement would expand $& or $' inside the core.
  glue.replace('__EMBEDDED_RELEASE__', () => JSON.stringify({ meta, code: core, feedUrl, publicKey, allowedFeeds }));
writeFileSync('hook.js', loader);
console.log(`Built core (${meta.bytes} bytes) and APK loader (${Buffer.byteLength(loader)} bytes); revision ${meta.revision}`);
