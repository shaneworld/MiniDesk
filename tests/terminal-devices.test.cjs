const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { randomUUID } = require('node:crypto')
const { execFileSync, spawnSync } = require('node:child_process')
const { devices } = require('playwright-core')
const { fixture, launchClient } = require('./helper.cjs')
const { createService } = require('../src/service.cts')
const { terminal } = require('../src/terminal.cts')
const { findTool } = require('../src/config.cts')

test(
  'mobile keys, gestures and window management keep desktop tmux isolated across reconnects',
  { skip: process.platform === 'win32', timeout: 25000 },
  async (t) => {
    const socket = 'devices-' + randomUUID()
    const executable = findTool('tmux')
    const session = 'desk'
    const tmux = (...args) =>
      execFileSync(executable, ['-L', socket, ...args], { encoding: 'utf8' }).trim()
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', session, 'cat')
    t.after(() => spawnSync(executable, ['-L', socket, 'kill-server']))
    tmux('set-option', '-g', 'default-command', 'stty -isig; seq 1 150; cat')
    const inputs = []
    const listener = require('node:net').createServer().listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const port = listener.address().port
    await new Promise((resolve) => listener.close(resolve))
    const origin = 'http://127.0.0.1:' + port
    const password = 'Test-devices1!'
    const app = createService({
      origin,
      security: await fixture(password),
      terminal: (ws) => {
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw)
          if (msg.type === 'input') inputs.push(msg.text)
        })
        terminal(ws, { executable, socket, session })
      },
    })
    app.server.listen(port, '127.0.0.1')
    await once(app.server, 'listening')
    const browser = await launchClient()
    t.after(async () => {
      await browser.close()
      await app.stop()
    })
    async function open(options) {
      const page = await browser.newPage(options)
      page.setDefaultTimeout(5000)
      await page.goto(origin + '/desk/')
      await page.fill('#username', 'tester')
      await page.fill('#key', password)
      await page.click('#login button')
      await page.waitForSelector('#status.good')
      return page
    }
    function clients() {
      const format = '#{session_name} #{pane_id} #{window_width} #{window_height} #{client_pid}'
      return Object.fromEntries(
        tmux('list-clients', '-F', format)
          .split('\n')
          .map((line) => {
            const [name, pane, width, height, pid] = line.split(' ')
            return [name, { pane, pid, width: Number(width), height: Number(height) }]
          })
      )
    }
    const desktop = await open({ viewport: { width: 1440, height: 900 } })
    await desktop.keyboard.type('desktop-only')
    await desktop.getByText('desktop-only').first().waitFor()
    const initial = clients().desk
    // Reproduce a launchd service without a UTF-8 locale, even when tests run inside tmux.
    for (const key of ['LANG', 'LC_ALL', 'LC_CTYPE', 'TMUX']) {
      const saved = process.env[key]
      delete process.env[key]
      t.after(() => {
        if (saved !== undefined) process.env[key] = saved
      })
    }
    const phone = await open(devices['iPhone 13'])
    async function checkMobile(ready) {
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        const state = clients()
        assert.deepEqual(state.desk, initial)
        const mobile = state['desk~mobile']
        if (mobile && ready(mobile)) return mobile
        await delay(60)
      }
      assert.fail(JSON.stringify(clients()))
    }
    const portrait = await checkMobile((m) => m.width < initial.width)
    assert.notEqual(portrait.pane, initial.pane)
    assert.equal(await desktop.isVisible('#touchKeys'), false)
    const tap = async (selector) => phone.locator(selector).tap()
    const focused = () =>
      phone.evaluate(() => document.activeElement.classList.contains('xterm-helper-textarea'))
    await tap('#touchKeyboard')
    assert.ok(await focused())
    await tap('#touchCtrl')
    await phone.keyboard.press('c')
    assert.equal(await phone.getAttribute('#touchCtrl', 'aria-pressed'), 'false')
    await tap('#touchKeyboard')
    assert.ok(!(await focused()))
    await tap('#touchKeys [data-dir=A]')
    assert.ok(!(await focused()))
    const cdp = await phone.context().newCDPSession(phone)
    async function swipe(points, dx, dy) {
      const dispatch = (type, touchPoints) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
      await dispatch('touchStart', points)
      for (let i = 1; i <= 6; i++)
        await dispatch(
          'touchMove',
          points.map(({ x, y }) => ({ x: x + (dx * i) / 6, y: y + (dy * i) / 6 }))
        )
      await dispatch('touchEnd', [])
    }
    assert.ok(inputs.includes('\x03'))
    const arrow = await phone.locator('#touchKeys [data-dir=A]').boundingBox()
    const touch = (type, touchPoints = []) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
    await touch('touchStart', [{ x: arrow.x + 10, y: arrow.y + 10 }])
    await phone.waitForTimeout(650)
    await touch('touchEnd')
    assert.ok(inputs.filter((s) => /^\x1b[O\[]A$/.test(s)).length >= 3)
    await phone.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          async writeText(text) {
            window.copied = text
          },
        },
      })
    )
    await touch('touchStart', [{ x: 16, y: 210 }])
    await phone.waitForTimeout(580)
    await touch('touchMove', [{ x: 100, y: 255 }])
    await touch('touchEnd')
    await phone.waitForFunction(() => /\d/.test(window.copied))
    await phone.touchscreen.tap(50, 250)
    await phone.waitForFunction(() =>
      document.querySelector('#historyRail').title.includes('拖动查看')
    )
    await swipe([{ x: 130, y: 200 }], 0, 200)
    await phone.waitForFunction(
      () => Number(document.querySelector('#historyRail').getAttribute('aria-valuenow')) < 100
    )
    await tap('#touchManage')
    await tap('[data-key=live]')
    await phone.waitForFunction(
      () => document.querySelector('#historyRail').getAttribute('aria-valuenow') === '100'
    )
    await tap('#touchManage')
    await phone.waitForSelector('#touchList .paneMap button')
    await tap('#touchList .windowEdit')
    assert.ok(await phone.getByText('关闭窗口', { exact: true }).isDisabled())
    await tap('[data-action=splitX]')
    const other = await checkMobile((m) => m.pane !== portrait.pane)
    await tap('#touchManage')
    await phone.waitForSelector('#touchList .paneMap button:nth-child(2)')
    await tap('#touchList .paneMap button:first-child')
    await checkMobile((m) => m.pane === portrait.pane)
    await phone.touchscreen.tap(290, 300)
    await checkMobile((m) => m.pane === other.pane)
    await phone.touchscreen.tap(75, 300)
    await phone.touchscreen.tap(75, 300)
    const zoom = () => tmux('display-message', '-p', '-t', portrait.pane, '#{window_zoomed_flag}')
    await checkMobile((m) => m.pane === portrait.pane && zoom() === '1')
    await tap('#touchManage')
    await phone.getByText('恢复窗格').tap()
    await checkMobile(() => zoom() === '0')
    await tap('#touchManage')
    await tap('[data-action=new]')
    const created = await checkMobile((m) => m.pane !== portrait.pane && m.pane !== other.pane)
    await swipe(
      [
        { x: 100, y: 200 },
        { x: 120, y: 250 },
      ],
      120,
      0
    )
    await checkMobile((m) => m.pane === portrait.pane)
    await swipe(
      [
        { x: 250, y: 200 },
        { x: 270, y: 250 },
      ],
      -120,
      0
    )
    await checkMobile((m) => m.pane === created.pane)
    await tap('#touchManage')
    await tap('#touchList article.current .windowEdit')
    phone.once('dialog', (d) => d.accept('测试窗口'))
    await phone.getByText('重命名', { exact: true }).tap()
    await phone.getByText(/· 测试窗口/).tap()
    await tap('#touchManage')
    await tap('#touchList article.current .windowEdit')
    phone.once('dialog', (d) => d.accept())
    await phone.getByText('关闭窗口', { exact: true }).tap()
    await checkMobile((m) => m.pane === portrait.pane)
    await tap('#touchDone')
    await phone.setViewportSize({ width: 844, height: 390 })
    const landscape = await checkMobile(
      (m) => m.width > portrait.width && m.height < portrait.height
    )
    assert.equal(landscape.pane, portrait.pane)
    await phone.reload()
    await phone.waitForSelector('#status.good')
    await checkMobile(
      (m) => m.pid !== portrait.pid && m.pane === portrait.pane && m.width === landscape.width
    )
    // A touch browser requesting a desktop UA still needs keys with the keyboard hidden.
    // Reuse the phone login. A third login would evict one of the two sessions.
    const storageState = await phone.context().storageState()
    await phone.close()
    const narrow = await browser.newPage({
      storageState,
      hasTouch: true,
      isMobile: true,
      viewport: { width: 320, height: 568 },
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0 Safari/537.36',
    })
    narrow.setDefaultTimeout(5000)
    await narrow.goto(origin + '/desk/')
    await narrow.waitForSelector('#status.good')
    await checkMobile((m) => m.width < landscape.width)
    const pane = tmux(
      'new-window',
      '-P',
      '-F',
      '#{pane_id}',
      '-t',
      'desk~mobile:',
      "env HISTFILE=/dev/null PS1='md> ' /bin/bash --noprofile --norc -i"
    )
    async function prompt(text) {
      const deadline = Date.now() + 2500
      while (Date.now() < deadline) {
        if (tmux('capture-pane', '-p', '-t', pane).endsWith(('md> ' + text).trim())) return
        await narrow.waitForTimeout(40)
      }
      assert.fail('command history did not recall ' + text)
    }
    tmux('send-keys', '-t', pane, 'echo first', 'Enter', 'echo second', 'Enter')
    await narrow.getByText('second', { exact: true }).first().waitFor()
    for (const dir of ['A', 'B']) {
      const key = narrow.locator('#touchKeys [data-dir=' + dir + ']')
      const box = await key.boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= 320 && box.y + box.height <= 568)
    }
    await narrow.tap('#touchKeys [data-dir=A]')
    await prompt('echo second')
    await narrow.tap('#touchManage')
    await narrow.getByText('↑ 上一条命令').tap()
    await prompt('echo first')
    await narrow.tap('#touchManage')
    await narrow.getByText('↓ 下一条命令').tap()
    await prompt('echo second')
    await narrow.tap('#touchKeys [data-dir=B]')
    await prompt('')
    assert.match(tmux('capture-pane', '-p', '-t', initial.pane), /desktop-only/)
  }
)
