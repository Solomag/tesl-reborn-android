// The fixed release test key of tests/test_publish_and_apk.py (seed 1..32):
// signs manifests the way tools/core_signing.py does, checks like the loader.
const crypto = require('node:crypto');
const seed = Buffer.from(Array.from({length: 32}, (_, i) => i + 1));
const privateKey = crypto.createPrivateKey({key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8'});
const publicKey = '79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664';
const signedText = m => ['tesl-reborn-core-v1', m.format, m.loaderApi, m.gameVersionCode, m.abi, m.revision, m.version, m.bytes, m.sha256].join('\n');
const sign = m => ({...m, signature: crypto.sign(null, Buffer.from(signedText(m)), privateKey).toString('hex')});
const verifySignature = (message, signature, key) => crypto.verify(null, Buffer.from(message),
  crypto.createPublicKey({key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki'}),
  Buffer.from(signature));
module.exports = {publicKey, sign, verifySignature};
