'use strict'
import type { IncomingMessage } from 'node:http'
const http: typeof import('node:http') = require('node:http')
const fs: typeof import('node:fs/promises') = require('node:fs/promises')
const { constants }: typeof import('node:fs') = require('node:fs')
const path: typeof import('node:path') = require('node:path')
const { randomUUID }: typeof import('node:crypto') = require('node:crypto')
const { tmpdir }: typeof import('node:os') = require('node:os')
const { promisify }: typeof import('node:util') = require('node:util')
const exec = promisify(
  require('node:child_process').execFile as typeof import('node:child_process').execFile
)
type Device = { id: string; name: string; system: string }
type Source = { list(): Promise<Device[]>; read(id: string): Promise<Buffer> }
type DeviceInfo = { udid: string; name: string; state: string; isAvailable?: boolean }

function iosDevices(groups: Record<string, DeviceInfo[]>) {
  return Object.entries(groups).flatMap(([runtime, group]) => {
    const version = /\.iOS-([\d-]+)$/.exec(runtime)?.[1]
    if (!version) return []
    return group
      .filter((d) => d.state === 'Booted' && d.isAvailable !== false)
      .map((d) => ({
        id: d.udid,
        name: d.name,
        system: 'iOS ' + version.replaceAll('-', '.'),
      }))
  })
}

async function image(file: string) {
  const f = await fs.open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)
  )
  try {
    const stat = await f.stat()
    if (!stat.isFile() || !stat.size || stat.size > 16 * 1024 * 1024) throw Error()
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await f.read(data, offset, data.length - offset)
      if (!bytesRead) throw Error()
      offset += bytesRead
    }
    return data
  } finally {
    await f.close()
  }
}

function format(data: Buffer) {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (data.readUIntBE(0, 3) === 0xffd8ff) return 'jpeg'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP')
    return 'webp'
  throw Error()
}

function fileSource(file: string): Source {
  return {
    async list() {
      return [{ id: 'image', name: path.basename(file), system: '本地图片' }]
    },
    read() {
      return image(file)
    },
  }
}

function simulatorSource(): Source {
  const simctl = (...args: string[]) =>
    exec('/usr/bin/xcrun', ['simctl', ...args], { timeout: 12000, maxBuffer: 4 * 1024 * 1024 })
  return {
    async list() {
      const { stdout } = await simctl('list', 'devices', 'booted', '-j')
      return iosDevices(JSON.parse(stdout).devices)
    },
    async read(id) {
      const folder = await fs.mkdtemp(path.join(tmpdir(), 'minidesk-frame-'))
      try {
        const file = path.join(folder, 'screen.png')
        await simctl('io', id, 'screenshot', file)
        return await image(file)
      } finally {
        await fs.rm(folder, { recursive: true, force: true })
      }
    },
  }
}

function local(req: IncomingMessage) {
  const port = req.socket.localPort
  const host = req.headers.host
  return (
    (host === 'localhost:' + port || host === '127.0.0.1:' + port) &&
    (!req.headers.origin || req.headers.origin === 'http://' + host)
  )
}

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/preview.js', ['preview.js', 'text/javascript; charset=utf-8']],
  ['/preview.css', ['preview.css', 'text/css; charset=utf-8']],
])

function createPreview(source: Source, saveDir?: string) {
  let devices: Device[] = []
  let until = 0
  let busy = false
  let frame: { data: Buffer; id: string; ext: string; saved?: string } | undefined
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src blob:; frame-ancestors 'none'; base-uri 'none'"
    )
    function end(code: number, data: Buffer | string = '', mime = 'application/json') {
      res.writeHead(code, { 'Content-Type': mime })
      res.end(data)
    }
    if (!local(req)) return end(403)
    const url = req.url || '/'
    if (req.method === 'GET' && url === '/favicon.ico') return end(204)
    const asset = assets.get(url)
    if (req.method === 'GET' && asset) {
      try {
        return end(
          200,
          await fs.readFile(path.join(__dirname, '../scripts/preview', asset[0])),
          asset[1]
        )
      } catch {
        return end(500)
      }
    }
    if (req.headers['x-preview'] !== '1') return end(403)
    if (busy) return end(429)
    busy = true
    try {
      if (req.method === 'POST' && url === '/save' && saveDir) {
        if (!frame || req.headers['x-frame'] !== frame.id) return end(409)
        if (!frame.saved) {
          const name = 'screen-' + Date.now() + '-' + frame.id.slice(0, 8) + '.' + frame.ext
          await fs.writeFile(path.join(saveDir, name), frame.data, { flag: 'wx', mode: 0o600 })
          frame.saved = name
        }
        return end(200, JSON.stringify({ name: frame.saved }))
      }
      if (req.method !== 'GET') return end(405)
      if (url === '/devices') {
        if (Date.now() >= until) {
          devices = await source.list()
          until = Date.now() + 2000
        }
        return end(200, JSON.stringify({ devices, save: Boolean(saveDir) }))
      }
      const device = devices.find((d) => url === '/frame/' + d.id)
      if (!device) return end(404)
      const data = await source.read(device.id)
      frame = { data, id: randomUUID(), ext: format(data) }
      res.setHeader('X-Frame', frame.id)
      return end(200, data, 'image/' + frame.ext)
    } catch {
      end(503)
    } finally {
      busy = false
    }
  })
}
const api = { createPreview, iosDevices, fileSource, simulatorSource }
export type API = typeof api
module.exports = api
