const get = (id) => document.getElementById(id)
const image = document.querySelector('img')
const notice = document.querySelector('output')
const source = get('source')
const interval = get('interval')
let paused = false
let frame
let timer
let toastTimer
let pending
let generation = 0
let options

function status(text, state = '') {
  get('status').textContent = text
  get('status').dataset.state = state
}
function hint(text) {
  get('hint').textContent = text
  get('hint').hidden = !text
  image.hidden = !!text
  if (text) {
    URL.revokeObjectURL(image.src)
    frame = null
    get('save').disabled = true
    get('size').textContent = '—'
    get('stamp').textContent = ''
  }
}
function toast(text) {
  clearTimeout(toastTimer)
  notice.textContent = text
  notice.hidden = false
  toastTimer = setTimeout(() => (notice.hidden = true), 4000)
}
async function request(path, signal) {
  const response = await fetch(path, { headers: { 'X-Preview': '1' }, signal })
  if (!response.ok) throw Error()
  return response
}
function schedule(delay = Number(interval.value)) {
  clearTimeout(timer)
  if (!paused && !document.hidden) timer = setTimeout(refresh, delay)
}
function cancel() {
  generation++
  clearTimeout(timer)
  pending?.abort()
}
async function refresh() {
  cancel()
  const current = generation
  pending = new AbortController()
  const { signal } = pending
  get('refresh').disabled = true
  get('save').disabled = true
  let url
  try {
    const { devices, save } = await (await request('/devices', signal)).json()
    if (signal.aborted) return
    get('save').hidden = !save
    const key = JSON.stringify(devices)
    if (key !== options) {
      const old = source.value
      source.replaceChildren(...devices.map((d) => new Option(d.name + ' · ' + d.system, d.id)))
      if (devices.some((d) => d.id === old)) source.value = old
      if (!devices.length) source.add(new Option('无可用设备', ''))
      source.disabled = devices.length < 2
      options = key
    }
    if (!devices.length) {
      status('等待设备', 'warn')
      hint('请先启动 iOS 模拟器。启动后可点击刷新或等待自动连接。')
      return
    }
    const response = await request('/frame/' + source.value, signal)
    url = URL.createObjectURL(await response.blob())
    const next = new Image()
    next.src = url
    await next.decode()
    if (signal.aborted) return
    URL.revokeObjectURL(image.src)
    image.src = url
    url = null
    frame = response.headers.get('X-Frame')
    hint('')
    get('size').textContent = next.naturalWidth + ' × ' + next.naturalHeight
    get('stamp').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    status(paused ? '已暂停' : '更新中', paused ? '' : 'ok')
  } catch {
    if (signal.aborted) return
    status(paused ? '未连接' : '重试中', 'warn')
    hint('无法获取画面，请检查服务、图片文件或模拟器状态。')
  } finally {
    if (url) URL.revokeObjectURL(url)
    if (current === generation) {
      pending = null
      get('refresh').disabled = false
      get('save').disabled = !frame
      schedule()
    }
  }
}
function pause() {
  paused = true
  clearTimeout(timer)
  get('pause').textContent = '继续'
  status('已暂停')
}
get('pause').onclick = () => {
  if (paused) {
    paused = false
    get('pause').textContent = '暂停'
    refresh()
  } else pause()
}
source.onchange = () => {
  hint('正在切换设备…')
  refresh()
}
interval.onchange = () => {
  if (!pending) schedule()
}
get('refresh').onclick = refresh
get('save').onclick = async () => {
  clearTimeout(timer)
  get('save').disabled = true
  try {
    const res = await fetch('/save', {
      method: 'POST',
      headers: { 'X-Preview': '1', 'X-Frame': frame },
    })
    if (!res.ok) throw Error()
    toast('已保存到主机 · ' + (await res.json()).name)
  } catch {
    toast('保存失败，请刷新画面后重试')
  } finally {
    get('save').disabled = !frame || !!pending
    if (!pending) schedule()
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(timer)
  } else if (!paused && !pending) refresh()
})
refresh()
