const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { createPreview, fileSource, iosDevices } = require('../src/preview.cts')
const png = Buffer.from('89504e470d0a1a0a00000000', 'hex')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minidesk-preview-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
async function serve(t, source, dir) {
  const server = createPreview(source, dir)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return (route, options = {}) =>
    fetch('http://127.0.0.1:' + server.address().port + route, {
      headers: { 'X-Preview': '1' },
      ...options,
    })
}

test('preview only lists available booted iOS devices, including iPads', () => {
  const ipad = { udid: 'one', name: 'Tablet', state: 'Booted' }
  assert.deepEqual(
    iosDevices({
      'vendor.iOS-18-2': [ipad, { ...ipad, state: 'Shutdown' }, { ...ipad, isAvailable: false }],
      'vendor.watchOS-11-0': [ipad],
    }),
    [{ id: 'one', name: 'Tablet', system: 'iOS 18.2' }]
  )
})

test('preview reads only the configured image, handles replacements and missing files', async (t) => {
  const root = await fixture(t)
  const file = path.join(root, 'a.png')
  const get = await serve(t, fileSource(file))
  assert.equal((await get('/')).status, 200)
  assert.equal((await get('/devices', { headers: {} })).status, 403)
  assert.equal(
    (await get('/devices', { headers: { 'X-Preview': '1', origin: 'https://elsewhere.invalid' } }))
      .status,
    403
  )
  assert.deepEqual(await (await get('/devices')).json(), {
    save: false,
    devices: [{ id: 'image', name: 'a.png', system: '本地图片' }],
  })
  assert.equal((await get('/frame/image')).status, 503)
  await fs.writeFile(file, '<html>')
  assert.equal((await get('/frame/image')).status, 503)
  await fs.writeFile(file, png)
  const frame = await get('/frame/image')
  assert.equal(frame.headers.get('cache-control'), 'no-store')
  assert.equal(frame.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await frame.arrayBuffer()), png)
  assert.equal((await get('/frame/other.png')).status, 404)
  assert.equal((await get('/package.json')).status, 404)
  assert.equal((await get('/save', { method: 'POST' })).status, 405)
  await fs.writeFile(file, Buffer.from('ffd8ff00', 'hex'))
  assert.equal((await get('/frame/image')).headers.get('content-type'), 'image/jpeg')
})

test('saving requires explicit opt-in and the current frame; duplicates do not write twice', async (t) => {
  const dir = await fixture(t)
  const get = await serve(t, { list: async () => [{ id: 'a' }], read: async () => png }, dir)
  await get('/devices')
  const key = async () => (await get('/frame/a')).headers.get('x-frame')
  const save = (id) =>
    get('/save', { method: 'POST', headers: { 'X-Preview': '1', 'X-Frame': id } })
  const past = await key()
  const current = await key()
  assert.equal((await save(past)).status, 409)
  const { name } = await (await save(current)).json()
  assert.match(name, /^screen-\d+-[a-f0-9]+\.png$/)
  assert.deepEqual(await (await save(current)).json(), { name })
  assert.deepEqual(await fs.readdir(dir), [name])
  assert.deepEqual(await fs.readFile(path.join(dir, name)), png)
})
