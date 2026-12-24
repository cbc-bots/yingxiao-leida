'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const DEFAULT_BASE = 'http://127.0.0.1:18737'
const SOURCE_NAME = '声澜舆情后台 · 监测数据'

function baseUrl() {
  const raw = String(process.env.RADAR_BACKEND_URL || DEFAULT_BASE).trim().replace(/\/+$/, '')
  try {
    const u = new URL(raw)
    if (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && !u.username && !u.password) return u.origin
  } catch {}
  return DEFAULT_BASE
}

function feedUrl() { return `${baseUrl()}/api/feed` }

function isRadarFeedUrl(value) {
  try {
    const u = new URL(value), b = new URL(baseUrl())
    return u.origin === b.origin && u.pathname.replace(/\/+$/, '') === '/api/feed'
  } catch { return false }
}

async function request(pathname, { method = 'GET', body, timeoutMs = 12000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${baseUrl()}${pathname}`, {
      method,
      signal: controller.signal,
      redirect: 'manual',
      headers: body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (response.status >= 300 && response.status < 400) throw Object.assign(new Error('声澜后台返回了跳转，已拒绝跟随'), { status: 502 })
    const reader = response.body?.getReader()
    let text = ''
    if (!reader) text = await response.text()
    else {
      const chunks = []
      let total = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > 4 * 1024 * 1024) { await reader.cancel(); throw Object.assign(new Error('声澜后台响应超过 4 MB 限制'), { status: 502 }) }
        chunks.push(Buffer.from(value))
      }
      text = Buffer.concat(chunks).toString('utf8')
    }
    let data
    try { data = JSON.parse(text) } catch { throw Object.assign(new Error(`声澜后台返回了非 JSON 响应 (HTTP ${response.status})`), { status: 502 }) }
    if (!response.ok) throw Object.assign(new Error(data.error || `声澜后台返回 HTTP ${response.status}`), { status: response.status >= 400 && response.status < 500 ? response.status : 502 })
    return data
  } catch (error) {
    if (error.name === 'AbortError') throw Object.assign(new Error('连接声澜舆情后台超时，请稍后重试'), { status: 504 })
    if (error.status) throw error
    throw Object.assign(new Error(`未连接到声澜舆情后台（${baseUrl()}）`), { status: 503 })
  } finally { clearTimeout(timer) }
}

function mapCategory(raw = {}) {
  const title = String(raw.title || '')
  const tag = String(raw.tag || '')
  if (/政策|工信部|通信管理局|法规|条例|管理办法/.test(title)) return '行业政策'
  if (raw.src === '运营商官网' || raw.src === '渠道报价' || tag === '渠道广告' || tag.startsWith('与存档')) return '竞家公开信息'
  return '市场信息'
}

function mapEntry(raw = {}) {
  const src = String(raw.src || '未知来源')
  const dateText = String(raw.date || '').trim()
  const publishedAt = /^\d{4}-\d{2}-\d{2}/.test(dateText) ? dateText.slice(0, 10) : ''
  const info = String(raw.info || raw.summary || '')
  const meta = [`来源渠道：${src}`, `标签：${raw.tag || '未标注'}`]
  if (raw.author) meta.push(`账号：${raw.author}`)
  if (raw.area) meta.push(`地域：${raw.area}`)
  if (raw.topic) meta.push(`主题：${raw.topic}`)
  if (raw.query) meta.push(`监测关键词：${raw.query}`)
  if (raw.date) meta.push(`原始日期：${raw.date}`)
  return {
    title: String(raw.title || '未命名监测条目').slice(0, 240),
    category: mapCategory(raw),
    sourceName: `声澜 · ${src}`.slice(0, 160),
    url: String(raw.url || ''),
    summary: (info || `${raw.topic || '舆情监测'} · ${raw.tag || ''}`).slice(0, 3000),
    body: `${info}\n${meta.join('　')}`,
    publishedAt,
    dedupeKey: `shenglan:${src}:${raw.id || raw.url || raw.title}`,
    isDemo: Boolean(raw.isDemo || raw.sim),
  }
}

async function startLocalServer(candidateDirs) {
  try {
    await request('/api/status', { timeoutMs: 2000 })
    return { ok: true, started: false, alreadyRunning: true, baseUrl: baseUrl() }
  } catch {}
  const dir = candidateDirs.find(d => d && fs.existsSync(path.join(d, 'server.py')))
  if (!dir) throw Object.assign(new Error('未在本机候选目录找到声澜 server.py；请下载 xinxi-fuwushang-tongji 仓库的 radar 目录，或设置环境变量 RADAR_SERVER_DIR'), { status: 404 })
  const python = process.env.RADAR_PYTHON || 'python.exe'
  let child
  let spawnError = null
  try {
    child = spawn(python, ['server.py'], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', error => { spawnError = error })
    child.unref()
  } catch (error) {
    throw Object.assign(new Error(`无法启动 Python：${error.message}`), { status: 500 })
  }
  for (let i = 0; i < 40; i++) {
    if (spawnError) throw Object.assign(new Error(`无法启动 Python（${python}）：${spawnError.message}`), { status: 500 })
    await new Promise(resolve => setTimeout(resolve, 500))
    try {
      await request('/api/status', { timeoutMs: 1500 })
      return { ok: true, started: true, alreadyRunning: false, directory: dir, baseUrl: baseUrl() }
    } catch {}
  }
  throw Object.assign(new Error('声澜后台启动超时（20 秒），请检查 Python 3.10+ 环境或端口 18737 是否被其他程序占用'), { status: 504 })
}

module.exports = { SOURCE_NAME, baseUrl, feedUrl, isRadarFeedUrl, request, mapEntry, startLocalServer }
