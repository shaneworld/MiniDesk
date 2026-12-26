const { parseArgs } = require('node:util')
const { mkdirSync } = require('node:fs')
const { resolve } = require('node:path')
const { createPreview, fileSource, simulatorSource } = require('../../src/preview.cts')

const usage = 'npm run preview -- (--ios | --file <image>) [--port 8765] [--save-dir <directory>]'
function main() {
  const { values: args } = parseArgs({
    options: {
      ios: { type: 'boolean' },
      file: { type: 'string' },
      port: { type: 'string', default: '8765' },
      'save-dir': { type: 'string' },
      help: { type: 'boolean' },
    },
  })
  if (args.help) return console.log(usage)
  const port = Number(args.port)
  if (
    Boolean(args.ios) === Boolean(args.file) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  )
    throw Error(usage)
  if (args.ios && process.platform !== 'darwin') throw Error('--ios requires macOS and Xcode')
  const saveDir = args['save-dir'] && resolve(args['save-dir'])
  if (saveDir) mkdirSync(saveDir, { recursive: true, mode: 0o700 })
  const server = createPreview(
    args.ios ? simulatorSource() : fileSource(resolve(args.file)),
    saveDir
  )
  server.on('error', (err) => {
    console.error('Preview: ' + err.code)
    process.exitCode = 1
  })
  server.listen(port, '127.0.0.1', () => {
    console.log('MiniDesk → http://127.0.0.1:' + port + '  ·  Ctrl+C to stop')
    if (saveDir) console.log('Save to ' + saveDir)
  })
}
try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
