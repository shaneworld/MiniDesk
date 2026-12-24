const { openStore } = require('../src/security/store.cts')
const { initialize, readAccount } = require('../src/security/password.cts')
async function fixture(password, file) {
  const store = openStore(file)
  if (!readAccount(store.db)) await initialize(store.db, 'tester', password)
  return { store }
}
async function launchClient() {
  const executablePath = require('../src/config.cts').findTool('chrome')
  if (!executablePath) throw Error('Tests require Chrome or Chromium')
  return require('playwright-core').chromium.launch({ executablePath })
}
// Fresh macOS runners may have no unlocked login keychain. Only launch
// disposable test profiles through this wrapper, never a user's Chrome.
function testChrome(dir, executable) {
  if (process.platform !== 'darwin') return executable
  const shim = require('node:path').join(dir, 'test-chrome')
  const quoted = executable.replaceAll("'", "'\\''")
  require('node:fs').writeFileSync(shim, `#!/bin/sh\nexec '${quoted}' --use-mock-keychain "$@"\n`, {
    mode: 0o700,
  })
  return shim
}
module.exports = { fixture, launchClient, testChrome }
