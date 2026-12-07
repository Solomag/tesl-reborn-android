// Report 145: a device login that fails on the HTTP level goes on to the password login.
const vm = require('node:vm'), assert = require('node:assert/strict');
const { transformSync } = require('esbuild');
const context = {}; vm.createContext(context);
vm.runInContext(transformSync(require('./source.cjs')('device-login-fallback'), {loader:'ts'}).code +
  '\nthis.api={deviceLoginFallback,DEVICE_LOGIN_NO_DEVICE_SESSION};', context);
const { deviceLoginFallback: fallback, DEVICE_LOGIN_NO_DEVICE_SESSION: unknown } = context.api;
assert.equal(unknown, 15);
for (const code of [2, 5000, 5008, 5010, 5013, 5017, 5037]) assert.equal(fallback(code), true, code);
// Success, "unknown account" itself, server answers and other client errors stay.
for (const code of [0, 17, 15, 1, 3, 5001, 5007, 5038, 6000, -1]) assert.equal(fallback(code), false, code);
