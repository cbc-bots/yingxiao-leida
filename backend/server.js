'use strict'

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const dns = require('node:dns').promises
const net = require('node:net')
const zlib = require('node:zlib')
const { spawn } = require('node:child_process')
const { DatabaseSync } = require('node:sqlite')
const sentiment = require('./sentiment')
const shenglan = require('./shenglan')

const ROOT = path.resolve(__dirname, '..')
const FRONTEND_ROOT = path.join(ROOT, 'frontend')
const DATA_DIR = path.join(ROOT, '.data')
const DB_PATH = path.join(DATA_DIR, 'yingxiao-leida.sqlite')
const MODEL_CONFIG_PATH = path.join(DATA_DIR, 'model-config.json')
const WORKSPACE_ROOT = path.resolve(ROOT, '..')
const LOCAL_CORPUS_ROOT = path.join(WORKSPACE_ROOT, 'xinxi-fuwushang-tongji')
const HOST = '127.0.0.1'
const PORT = Number(process.env.PORT || 4173)
const CATEGORIES = ['行业政策', '竞家公开信息', '市场信息']
const TOPICS = [
  ['市场份额', '联通宽带账户 ÷ 三家宽带账户。'],
  ['用户密度', '联通宽带账户数 ÷ 区域面积；独立楼宇按占地面积计算。'],
  ['收入贡献', '本月联通模拟宽带收入；ARPU 为月收入除以联通账户数。'],
  ['用户流失', '本月流失户数 ÷ 月初联通账户数。'],
  ['营销潜力', '按潜在客户、千兆可达户数及模拟转化率估算新增户数，上限为可用端口数。'],
  ['竞品活动', '近 30 天模拟竞品驻点和促销活动次数合计。'],
  ['网络资源', '千兆可达账户 ÷ 三家宽带账户，另列联通端口余量。'],
]

fs.mkdirSync(DATA_DIR, { recursive: true })
const db = new DatabaseSync(DB_PATH)
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
db.exec(`
  CREATE TABLE IF NOT EXISTS radar_sources (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('rss','json')),
    url TEXT NOT NULL,
    field_map TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_fetched_at TEXT,
    last_status TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS radar_items (
    id INTEGER PRIMARY KEY,
    source_id INTEGER REFERENCES radar_sources(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    source_name TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    published_at TEXT,
    collected_at TEXT NOT NULL,
    is_demo INTEGER NOT NULL DEFAULT 0,
    dedupe_key TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'manual' CHECK(origin IN ('manual','source','demo'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS radar_items_source_dedupe
    ON radar_items(source_id, dedupe_key) WHERE source_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS radar_items_published ON radar_items(published_at DESC);
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '新对话',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    content TEXT NOT NULL,
    citations TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'local-search'
  );
  CREATE INDEX IF NOT EXISTS messages_by_conversation
    ON messages(conversation_id, created_at);
  CREATE TABLE IF NOT EXISTS search_documents (
    id INTEGER PRIMARY KEY,
    ref_type TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    is_demo INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE(ref_type, ref_id)
  );
  CREATE TABLE IF NOT EXISTS search_terms (
    document_id INTEGER NOT NULL REFERENCES search_documents(id) ON DELETE CASCADE,
    term TEXT NOT NULL,
    weight INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(document_id,term)
  );
  CREATE INDEX IF NOT EXISTS search_terms_term ON search_terms(term,document_id);
  CREATE TABLE IF NOT EXISTS workspace_actions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('plan','goal','review')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`)
db.exec(`CREATE TABLE IF NOT EXISTS profile_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  account TEXT NOT NULL,
  password_salt TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
)`)
db.prepare('INSERT OR IGNORE INTO profile_settings(id,account,updated_at) VALUES(1,?,?)').run('欧坤', new Date().toISOString())
db.exec(`CREATE TABLE IF NOT EXISTS external_search_sources (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_checked_at TEXT,
  last_status TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`)

const messageColumns = db.prepare('PRAGMA table_info(messages)').all().map(row => row.name)
if (!messageColumns.includes('model')) db.exec("ALTER TABLE messages ADD COLUMN model TEXT NOT NULL DEFAULT 'local-search'")

const statements = {
  getDoc: db.prepare('SELECT id FROM search_documents WHERE ref_type=? AND ref_id=?'),
  insertDoc: db.prepare(`INSERT INTO search_documents(ref_type,ref_id,title,body,url,category,is_demo,updated_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(ref_type,ref_id) DO UPDATE SET
    title=excluded.title,body=excluded.body,url=excluded.url,category=excluded.category,is_demo=excluded.is_demo,updated_at=excluded.updated_at`),
  getDocId: db.prepare('SELECT id FROM search_documents WHERE ref_type=? AND ref_id=?'),
  deleteTerms: db.prepare('DELETE FROM search_terms WHERE document_id=?'),
  insertTerm: db.prepare(`INSERT INTO search_terms(document_id,term,weight) VALUES(?,?,?)
    ON CONFLICT(document_id,term) DO UPDATE SET weight=excluded.weight`),
}

function now() { return new Date().toISOString() }
function id() { return crypto.randomUUID() }
function stableHash(value) { return crypto.createHash('sha256').update(String(value)).digest('hex') }
function asText(value, max = 12000) { return String(value ?? '').trim().slice(0, max) }
function validCategory(value) { return CATEGORIES.includes(value) }
function safeWorkspacePath(input = '.') {
  const resolved = path.resolve(WORKSPACE_ROOT, String(input || '.'))
  const relative = path.relative(WORKSPACE_ROOT, resolved)
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw Object.assign(new Error('路径必须位于本地工作目录内'), { status: 400 })
  const blocked = relative.split(path.sep).some(part => !part || part.startsWith('.') || ['node_modules', 'vendor'].includes(part.toLowerCase()))
  if (relative && blocked) throw Object.assign(new Error('该目录不开放浏览'), { status: 403 })
  if (fs.existsSync(resolved)) {
    const actual = fs.realpathSync(resolved), actualRelative = path.relative(fs.realpathSync(WORKSPACE_ROOT), actual)
    if (actualRelative.startsWith('..') || path.isAbsolute(actualRelative)) throw Object.assign(new Error('不允许通过符号链接访问工作目录外的路径'), { status: 403 })
  }
  return { resolved, relative: relative.split(path.sep).join('/') }
}
const WORKSPACE_TEXT_EXTENSIONS = new Set(['.md', '.txt', '.csv', '.json', '.html', '.js', '.css', '.py', '.sql', '.log', '.yaml', '.yml'])
function readWorkspaceText(input, maxBytes = 750 * 1024) {
  const { resolved, relative } = safeWorkspacePath(input)
  const stat = fs.statSync(resolved)
  if (!stat.isFile() || !WORKSPACE_TEXT_EXTENSIONS.has(path.extname(resolved).toLowerCase())) throw Object.assign(new Error('仅支持预览工作目录中的文本文件'), { status: 415 })
  if (stat.size > maxBytes) throw Object.assign(new Error('文件超过预览大小上限'), { status: 413 })
  return { path: relative, content: fs.readFileSync(resolved, 'utf8'), size: stat.size, updatedAt: stat.mtime.toISOString() }
}
function normalizeUrl(value) {
  try {
    const u = new URL(value)
    if (!['http:', 'https:'].includes(u.protocol)) return ''
    if (u.username || u.password) return ''
    u.hash = ''
    for (const key of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(key)) u.searchParams.delete(key)
    return u.toString().replace(/\/$/, '')
  } catch { return '' }
}
function dedupeKey(item) { return stableHash(normalizeUrl(item.url) || `${item.sourceName}|${item.title}`.toLowerCase()) }
function safeJson(text, fallback = {}) { try { return JSON.parse(text) } catch { return fallback } }
function readModelConfig() {
  const saved = fs.existsSync(MODEL_CONFIG_PATH) ? safeJson(fs.readFileSync(MODEL_CONFIG_PATH, 'utf8'), {}) : {}
  const envKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || ''
  const baseUrl = process.env.LLM_BASE_URL || process.env.OPENAI_BASE_URL || saved.baseUrl || (envKey ? 'https://api.openai.com/v1' : '')
  const model = process.env.LLM_MODEL || process.env.OPENAI_MODEL || saved.model || ''
  const provider = process.env.LLM_PROVIDER || saved.provider || 'openai-compatible'
  const apiKey = envKey || saved.apiKey || ''
  let localEndpoint = provider === 'ollama'
  try { localEndpoint ||= ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname) } catch {}
  return { provider, baseUrl, model, apiKey, configured: Boolean(baseUrl && model && (apiKey || localEndpoint)) }
}
function modelConfigView(config = readModelConfig()) {
  return { configured: config.configured, provider: config.provider, baseUrl: config.baseUrl, model: config.model, apiKeySet: Boolean(config.apiKey) }
}
function profileView() {
  const row = db.prepare('SELECT account,password_hash,updated_at FROM profile_settings WHERE id=1').get()
  return { account: row?.account || '本机用户', passwordSet: Boolean(row?.password_hash), updatedAt: row?.updated_at || null }
}
function normalizeModelBaseUrl(value) {
  let url
  try { url = new URL(asText(value, 1000)) } catch { throw Object.assign(new Error('请输入有效的模型接口地址'), { status: 400 }) }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw Object.assign(new Error('模型接口地址必须是有效的 HTTP 或 HTTPS 地址'), { status: 400 })
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
  return url.toString().replace(/\/$/, '')
}
async function requestLlmAnswer(config, question, history, citations, deepThinking, projectFiles = []) {
  const base = new URL(config.baseUrl)
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/chat/completions`.replace(/^\/\/chat/, '/chat')
  let projectBudget = 80000
  const projectContent = new Map(projectFiles.map(file => {
    const body = String(file.content || '').slice(0, Math.max(0, Math.min(16000, projectBudget)))
    projectBudget -= body.length
    return [file.path, body]
  }))
  const sourceText = citations.length ? citations.map(item => {
    const projectBody = item.type === 'local' ? projectContent.get(item.refId) : ''
    return `[${item.index}] ${item.title}｜${item.category || item.type || '平台资料'}\n${projectBody || item.excerpt || item.body || ''}`
  }).join('\n\n') : '本次站内检索没有找到匹配资料。'
  const system = `你是营销雷达工作台的中文分析助手。只根据给定的资料引用陈述平台事实，不得编造来源或数据；资料不足时明确说明未找到依据。引用请使用 [1]、[2] 等编号。${deepThinking ? '请更充分地比较证据、检查假设，并给出简明的“结论、依据、待核实事项”；不要输出隐藏的逐步思维过程。' : '回答保持清楚、简洁，并列出相关引用。'}`
  const messages = [{ role: 'system', content: system }, ...history.map(item => ({ role: item.role, content: item.content }))]
  messages.push({ role: 'user', content: `问题：\n${question}\n\n平台检索资料：\n${sourceText}` })
  const payload = { model: config.model, messages, stream: false }
  const provider = String(config.provider || '').toLowerCase(), model = config.model.toLowerCase()
  if (deepThinking) {
    if (provider === 'dashscope' || /dashscope|aliyun|bailian/.test(config.baseUrl.toLowerCase())) payload.enable_thinking = true
    else if (/^(gpt-5|o1|o3|o4)/i.test(config.model)) { payload.reasoning_effort = 'high'; payload.max_completion_tokens = 2500; delete payload.max_tokens }
    else payload.max_tokens = 2500
  } else payload.max_tokens = 2000
  const headers = { 'Content-Type': 'application/json' }
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 90000)
  let response
  try { response = await fetch(base, { method: 'POST', headers, body: JSON.stringify(payload), signal: controller.signal }) }
  catch (error) { throw Object.assign(new Error(error.name === 'AbortError' ? '模型响应超时，请稍后重试' : `无法连接大模型服务：${error.message}`), { status: 502 }) }
  finally { clearTimeout(timer) }
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(asText(result.error?.message || result.message || `模型服务返回 ${response.status}`, 500)), { status: 502 })
  const content = result.choices?.[0]?.message?.content
  const answer = Array.isArray(content) ? content.map(part => part.text || '').join('') : content
  if (!answer) throw Object.assign(new Error('模型服务没有返回可显示的回答'), { status: 502 })
  return String(answer).trim()
}
function workspaceEntries(input = '.') {
  const { resolved, relative } = safeWorkspacePath(input)
  const entries = fs.readdirSync(resolved, { withFileTypes: true }).filter(entry => !entry.isSymbolicLink() && !entry.name.startsWith('.') && !['node_modules', 'vendor'].includes(entry.name.toLowerCase())).map(entry => {
    const fullPath = path.join(resolved, entry.name)
    const stat = fs.statSync(fullPath)
    return { name: entry.name, path: [relative, entry.name].filter(Boolean).join('/'), type: entry.isDirectory() ? 'directory' : 'file', size: entry.isFile() ? stat.size : undefined }
  }).filter(entry => entry.type === 'directory' || (WORKSPACE_TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase()) && entry.size <= 2 * 1024 * 1024)).sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'directory' ? -1 : 1)
  return { path: relative || '.', entries: entries.slice(0, 250) }
}
function jsonResponse(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(body)
}
function errorResponse(res, status, message) { jsonResponse(res, status, { error: message }) }
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0
    req.on('data', chunk => { size += chunk.length; if (size > limit) { reject(Object.assign(new Error('请求内容过大'), { status: 413 })); req.destroy(); return } chunks.push(chunk) })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { reject(Object.assign(new Error('请求 JSON 格式无效'), { status: 400 })) }
    })
    req.on('error', reject)
  })
}
function insertDocument(doc) {
  const timestamp = now()
  const title = asText(doc.title, 500) || '未命名内容'
  const body = asText(doc.body, 30000)
  statements.insertDoc.run(doc.type, String(doc.ref), title, body, asText(doc.url, 2000), asText(doc.category, 80), doc.isDemo ? 1 : 0, timestamp)
  const row = statements.getDocId.get(doc.type, String(doc.ref))
  if (!row) return
  statements.deleteTerms.run(row.id)
  const terms = new Map()
  for (const term of ftsTerms(title)) terms.set(term, (terms.get(term) || 0) + 5)
  for (const term of ftsTerms(body)) terms.set(term, (terms.get(term) || 0) + 1)
  for (const [term, weight] of terms) statements.insertTerm.run(row.id, term, weight)
}
function removeDocument(type, ref) {
  const row = statements.getDoc.get(type, String(ref))
  if (!row) return
  db.prepare('DELETE FROM search_documents WHERE id=?').run(row.id)
}

function ftsTerms(text) {
  const runs = String(text || '').toLocaleLowerCase().match(/[\u3400-\u9fff]+|[a-z0-9]+/g) || []
  const terms = new Set()
  for (const run of runs) {
    if (/^[\u3400-\u9fff]+$/.test(run)) {
      for (const ch of run) terms.add(ch)
      for (let i = 0; i < run.length - 1; i++) terms.add(run.slice(i, i + 2))
    } else terms.add(run)
  }
  return [...terms].filter(term => term.length > 0).slice(0, 80)
}
function searchDocuments(query, scope = '', limit = 12) {
  const terms = ftsTerms(query)
  if (!terms.length) return []
  const safeLimit = Math.max(1, Math.min(30, Number(limit) || 12))
  const placeholders = terms.map(() => '?').join(',')
  const rows = db.prepare(`SELECT d.*,SUM(t.weight) AS rank,COUNT(*) AS matched_terms FROM search_terms t
    JOIN search_documents d ON d.id=t.document_id
    WHERE t.term IN (${placeholders}) ${scope ? 'AND d.ref_type=?' : ''}
    GROUP BY d.id ORDER BY rank DESC,matched_terms DESC,d.updated_at DESC LIMIT ?`)
    .all(...(scope ? [...terms, scope, safeLimit] : [...terms, safeLimit]))
  return rows.map(({ id: docId, ref_type, ref_id, title, body, url, category, is_demo }) => ({
    id: `${ref_type}:${ref_id}`, type: ref_type, refId: ref_id, title, excerpt: excerpt(body, query), url,
    path: ref_type === 'local' ? ref_id : '', category, isDemo: Boolean(is_demo),
  }))
}
function excerpt(body, query) {
  const text = asText(body, 30000).replace(/\s+/g, ' ')
  if (text.length <= 240) return text
  const terms = ftsTerms(query).sort((a, b) => b.length - a.length)
  const at = terms.map(t => text.toLowerCase().indexOf(t.toLowerCase())).filter(n => n >= 0).sort((a, b) => a - b)[0] ?? 0
  const start = Math.max(0, at - 70)
  return `${start ? '…' : ''}${text.slice(start, start + 220)}${start + 220 < text.length ? '…' : ''}`
}

function seedStaticDocuments() {
  const load = name => JSON.parse(fs.readFileSync(path.join(FRONTEND_ROOT, `${name}.json`), 'utf8'))
  const [buildings, streets, areas, pois] = load('map')
  const marketRows = load('market')[0]
  const sqm = load('areas')
  const docs = []
  for (const [name, kind, ,] of areas) if (name) docs.push({ type: 'map', ref: `area:${name}:${kind}`, title: name, body: `郑州地图区域：${name}，类别：${kind}。`, category: '地图地点' })
  for (const [, name, kind, ,] of streets) if (name) docs.push({ type: 'map', ref: `road:${name}:${kind}`, title: name, body: `郑州道路：${name}，类别：${kind}。`, category: '地图地点' })
  for (const [osm, name, height, heightSource, , kind, style] of buildings) if (name) docs.push({ type: 'map', ref: `building:${osm}`, title: name, body: `郑州建筑：${name}，类型：${kind || '建筑'}，高度 ${height} 米（${heightSource}），楼型 ${style || '普通'}。地图位置为示意数据。`, category: '地图地点' })
  for (const [name, kind, coordinate] of pois) if (name) docs.push({ type: 'map', ref: `poi:${name}:${kind}`, title: name, body: `郑州地图地点：${name}，类别：${kind}，坐标 ${coordinate?.join(', ') || '未标注'}。`, category: '地图地点' })

  const totals = ['income', 'opening', 'lost', 'leads', 'gain', 'visits', 'promo', 'ports', 'free', 'fiber']
  const samples = marketRows.map((row, i) => {
    const [layer, key, name, , , u, m, t, st, count] = row
    return { layer, key: String(key), name, u, m, t, st, count, total: u + m + t, area: Number(sqm[i]) || 1, rate: u + m + t ? u / (u + m + t) : 0 }
  })
  for (const a of samples) {
    if (a.layer === 3) { for (const key of totals) a[key] = 0; continue }
    let seed = 2166136261
    for (const ch of a.key) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619)
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    a.income = a.u * Math.round(a.layer === 2 ? 260 + random() * 980 : 59 + random() * 100)
    a.opening = Math.max(1, Math.round(a.u * (.96 + random() * .10)))
    a.lost = Math.round(a.opening * (.003 + .065 * random()))
    a.leads = Math.round((a.total - a.u) * (.24 + .66 * random()))
    a.ports = Math.max(a.u, Math.round(a.total * (.52 + .8 * random())))
    a.free = Math.max(0, a.ports - a.u)
    a.fiber = Math.round(a.total * (.30 + .70 * random()))
    a.gain = Math.min(a.free, Math.round(Math.min(a.leads, a.fiber) * (.035 + random() * .19)))
    a.visits = Math.floor(random() * 11); a.promo = Math.floor(random() * 8)
  }
  for (const a of samples) if (a.st >= 0 && samples[a.st]) for (const key of totals) samples[a.st][key] += a[key] || 0
  const layerNames = { 1: '小区', 2: '办公区', 3: '街道' }
  const pct = n => `${(n * 100).toFixed(1)}%`
  const compact = n => Math.round(n).toLocaleString('zh-CN')
  for (const a of samples) {
    const metric = a.total ? [
      `市场份额 ${pct(a.rate)}`,
      `用户密度 ${(a.u * 10000 / a.area).toFixed(2)} 户/公顷`,
      `收入贡献 ${compact(a.income)} 元/月`,
      `用户流失 ${pct(a.opening ? a.lost / a.opening : 0)}`,
      `营销潜力 ${compact(a.gain)} 户`,
      `竞品活动 ${a.visits + a.promo} 次（模拟）`,
      `网络资源 ${pct(a.total ? a.fiber / a.total : 0)}`,
    ].join('；') : '无可用模拟经营样本。'
    docs.push({ type: 'map', ref: `market:${a.key}`, title: a.name, body: `郑州${layerNames[a.layer] || '区域'}经营样本，所有经营指标为模拟数据。${metric}。样本量 ${a.count || 0}。`, category: '地图经营数据', isDemo: true })
  }
  for (const [name, description] of TOPICS) docs.push({ type: 'topic', ref: name, title: `${name} · 指标口径`, body: `${description}此专题数据为模拟演示数据，不代表实际经营情况。`, category: '专题说明', isDemo: true })
  db.exec('BEGIN')
  try { for (const doc of docs) insertDocument(doc); db.exec('COMMIT') }
  catch (error) { db.exec('ROLLBACK'); throw error }
  console.log(`Indexed ${docs.length} map, metric and topic records.`)
}

function seedLocalCorpusDocuments() {
  if (!fs.existsSync(LOCAL_CORPUS_ROOT)) return
  const allowedRoots = ['README.md', 'knowledge', 'samples']
  const files = []
  const collect = folder => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ['node_modules', 'output'].includes(entry.name.toLowerCase())) continue
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) collect(full)
      else if (['.md', '.csv', '.txt', '.html'].includes(path.extname(entry.name).toLowerCase()) && fs.statSync(full).size <= 1024 * 1024) files.push(full)
    }
  }
  for (const name of allowedRoots) {
    const full = path.join(LOCAL_CORPUS_ROOT, name)
    if (fs.existsSync(full) && fs.statSync(full).isDirectory()) collect(full)
    else if (fs.existsSync(full) && fs.statSync(full).isFile()) files.push(full)
  }
  const docs = files.map(file => {
    const relative = path.relative(WORKSPACE_ROOT, file).split(path.sep).join('/')
    let body = fs.readFileSync(file, 'utf8')
    if (path.extname(file).toLowerCase() === '.html') body = body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    return { type: 'local', ref: relative, title: path.basename(file), body: `本地舆情与市场资料，来源文件：${relative}\n${body}`, category: '本地知识库', isDemo: false }
  })
  db.exec('BEGIN')
  try { for (const doc of docs) insertDocument(doc); db.exec('COMMIT') }
  catch (error) { db.exec('ROLLBACK'); throw error }
  console.log(`Indexed ${docs.length} local knowledge files from xinxi-fuwushang-tongji.`)
}
function importedOpinionSignals() {
  const file = path.join(LOCAL_CORPUS_ROOT, 'knowledge', '2026-12-23', 'README.md')
  if (!fs.existsSync(file)) return { commentRecords: 0, themes: [], sourcePath: '' }
  const body = fs.readFileSync(file, 'utf8')
  const commentRecords = Number(body.match(/共返回\s*(\d+)\s*条可见评论记录/)?.[1] || 0)
  const themes = []
  for (const match of body.matchAll(/^\|\s*(办理咨询|费用|合约|号码限制|体验)\s*\|[^|]*\|\s*(\d+)\s*\|/gm)) themes.push({ name: match[1], count: Number(match[2]) })
  return { commentRecords, themes, sourcePath: path.relative(WORKSPACE_ROOT, file).split(path.sep).join('/'), caveat: '历史项目的人工关键词统计，一条评论可命中多个主题；未完整翻页，不等于人数、情绪比例或郑州总体态度。' }
}

const itemById = db.prepare('SELECT * FROM radar_items WHERE id=?')
function itemDocument(item) {
  insertDocument({ type: 'radar', ref: item.id, title: item.title, body: `${item.category}。来源：${item.source_name}。${item.summary}\n${item.body}`, url: item.url, category: item.category, isDemo: Boolean(item.is_demo) })
}
function hydrateItem(row) {
  if (!row) return null
  const analysis = sentiment.analyze(`${row.title} ${row.summary} ${row.body}`)
  return { id: row.id, title: row.title, category: row.category, summary: row.summary, body: row.body, sourceName: row.source_name, url: row.url, publishedAt: row.published_at, collectedAt: row.collected_at, isDemo: Boolean(row.is_demo), sourceId: row.source_id, origin: row.origin, sentiment: analysis }
}
function addItem(item, sourceId = null, isDemo = false) {
  const title = asText(item.title, 240)
  const category = asText(item.category, 80)
  const sourceName = asText(item.sourceName, 160)
  const rawUrl = asText(item.url, 2000)
  const url = normalizeUrl(rawUrl)
  if (!title || !validCategory(category) || !sourceName) throw Object.assign(new Error('标题、有效类别和来源名称为必填项'), { status: 400 })
  if (rawUrl && !url) throw Object.assign(new Error('原文链接必须是有效的 HTTP(S) URL'), { status: 400 })
  const publishedAt = item.publishedAt ? new Date(item.publishedAt) : null
  const published = publishedAt && !Number.isNaN(publishedAt.valueOf()) ? publishedAt.toISOString() : null
  const value = { title, category, sourceName, url, summary: asText(item.summary, 3000), body: asText(item.body, 20000), publishedAt: published }
  const key = item.dedupeKey ? stableHash(String(item.dedupeKey)) : dedupeKey(value)
  const timestamp = now()
  let result
  if (sourceId) {
    const existing = db.prepare('SELECT id FROM radar_items WHERE source_id=? AND dedupe_key=?').get(sourceId, key)
    if (existing) {
      result = { lastInsertRowid: existing.id }
      db.prepare(`UPDATE radar_items SET title=?,category=?,summary=?,body=?,source_name=?,url=?,published_at=COALESCE(?,published_at),collected_at=?,is_demo=?,origin=? WHERE id=?`)
        .run(title, category, value.summary, value.body, sourceName, url, published, timestamp, isDemo ? 1 : 0, isDemo ? 'demo' : 'source', existing.id)
    } else {
      result = db.prepare(`INSERT INTO radar_items(source_id,title,category,summary,body,source_name,url,published_at,collected_at,is_demo,dedupe_key,origin)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(sourceId, title, category, value.summary, value.body, sourceName, url, published, timestamp, isDemo ? 1 : 0, key, isDemo ? 'demo' : 'source')
    }
  } else {
    const found = db.prepare('SELECT id FROM radar_items WHERE source_id IS NULL AND dedupe_key=? LIMIT 1').get(key)
    if (found) result = { lastInsertRowid: found.id }
    else result = db.prepare(`INSERT INTO radar_items(source_id,title,category,summary,body,source_name,url,published_at,collected_at,is_demo,dedupe_key,origin)
      VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?)`).run(title, category, value.summary, value.body, sourceName, url, published, timestamp, isDemo ? 1 : 0, key, isDemo ? 'demo' : 'manual')
  }
  const row = sourceId
    ? db.prepare('SELECT * FROM radar_items WHERE source_id=? AND dedupe_key=?').get(sourceId, key)
    : itemById.get(Number(result.lastInsertRowid))
  itemDocument(row)
  return hydrateItem(row)
}

function seedDemoItems() {
  if (db.prepare('SELECT 1 FROM radar_items WHERE is_demo=1 LIMIT 1').get()) return
  const samples = [
    { title: '示例：行业政策动态观察', category: '行业政策', sourceName: '营销雷达演示数据', summary: '这是界面演示条目，不对应真实政策或正式文件。添加信息源后可查看实际公开内容。', body: '模拟政策摘要，仅用于展示类别、来源、摘要和引用样式。请勿作为业务决策依据。' },
    { title: '示例：竞家公开信息跟踪', category: '竞家公开信息', sourceName: '营销雷达演示数据', summary: '这是模拟的公开信息卡片，不代表任何真实企业的活动或经营情况。', body: '演示内容用于展示竞家信息的存储与引用流程。' },
    { title: '示例：区域市场趋势摘要', category: '市场信息', sourceName: '营销雷达演示数据', summary: '这是模拟市场信息，未连接真实市场数据源。', body: '配置 RSS 或公开 JSON 来源后，可在此查看对应来源的公开内容。' },
  ]
  for (const item of samples) addItem({ ...item, publishedAt: now() }, null, true)
}

const STARTER_RADAR_FEEDS = [
  { name: 'IT之家 RSS · 科技资讯', category: '市场信息', url: 'https://www.ithome.com/rss/', legacyNames: ['Google 新闻聚合 · 行业政策', 'Google 新闻聚合 · 运营商公开动态', 'Bing 新闻 RSS · 行业政策', 'Bing 新闻 RSS · 运营商公开动态'] },
  { name: '钛媒体 RSS · 科技商业', category: '市场信息', url: 'https://www.tmtpost.com/feed', legacyNames: ['Google 新闻聚合 · 通信市场', 'Bing 新闻 RSS · 通信市场'] },
]
function seedStarterRadarFeeds() {
  const knownNames = new Set(db.prepare('SELECT name FROM radar_sources').all().map(row => row.name))
  const insert = db.prepare(`INSERT INTO radar_sources(name,category,type,url,field_map,enabled,created_at,updated_at)
    VALUES(?,?,'rss',?,'{}',1,?,?)`)
  for (const feed of STARTER_RADAR_FEEDS) {
    if (knownNames.has(feed.name)) continue
    const timestamp = now()
    const old = feed.legacyNames.map(name => db.prepare('SELECT id,url FROM radar_sources WHERE name=?').get(name)).find(row => row && (row.url.startsWith('https://news.google.com/rss/search?') || row.url.startsWith('https://www.bing.com/news/search?')))
    if (old) {
      db.prepare(`UPDATE radar_sources SET name=?,category=?,type='rss',url=?,field_map='{}',last_fetched_at=NULL,last_status=NULL,last_error=NULL,updated_at=? WHERE id=?`)
        .run(feed.name, feed.category, feed.url, timestamp, old.id)
    } else {
      insert.run(feed.name, feed.category, feed.url, timestamp, timestamp)
    }
    knownNames.add(feed.name)
  }
  db.prepare(`DELETE FROM radar_sources WHERE name IN ('Google 新闻聚合 · 行业政策','Google 新闻聚合 · 运营商公开动态','Google 新闻聚合 · 通信市场','Bing 新闻 RSS · 行业政策','Bing 新闻 RSS · 运营商公开动态','Bing 新闻 RSS · 通信市场')
    AND url LIKE 'https://www.bing.com/news/search?%' AND NOT EXISTS (SELECT 1 FROM radar_items WHERE radar_items.source_id=radar_sources.id)`).run()
}

function sourceView(row) {
  return { id: row.id, name: row.name, category: row.category, type: row.type, url: row.url, fieldMap: safeJson(row.field_map), enabled: Boolean(row.enabled), lastFetchedAt: row.last_fetched_at, lastStatus: row.last_status, lastError: row.last_error, createdAt: row.created_at }
}
function validateSource(body) {
  const name = asText(body.name, 100), category = asText(body.category, 80), type = asText(body.type, 10)
  const url = normalizeUrl(asText(body.url, 2000))
  if (!name || !validCategory(category) || !['rss', 'json'].includes(type) || !url) throw Object.assign(new Error('请填写名称、有效类别、来源类型和 HTTP(S) 地址'), { status: 400 })
  const parsed = new URL(url)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw Object.assign(new Error('来源地址只支持不含凭据的 HTTP(S) URL'), { status: 400 })
  const fieldMap = {}
  for (const key of ['itemsPath', 'titlePath', 'linkPath', 'summaryPath', 'datePath']) fieldMap[key] = asText(body.fieldMap?.[key], 180)
  return { name, category, type, url, fieldMap, enabled: body.enabled === false ? 0 : 1 }
}

function ipv4Private(ip) {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b] = p
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51) || (a === 203 && b === 0)
}
function privateAddress(ip) {
  const family = net.isIP(ip)
  if (family === 4) return ipv4Private(ip)
  if (family === 6) {
    const lower = ip.toLowerCase()
    if (lower.startsWith('::ffff:')) return ipv4Private(lower.slice(7))
    return lower === '::' || lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb') || lower.startsWith('ff')
  }
  return true
}
async function assertPublicUrl(value) {
  const u = new URL(value)
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('仅支持 HTTP(S) 来源地址')
  if (u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || u.hostname.endsWith('.local')) throw new Error('不允许访问本机或本地域名')
  if (net.isIP(u.hostname)) {
    if (privateAddress(u.hostname)) throw new Error('不允许访问本机或内网地址')
  } else {
    const addresses = await dns.lookup(u.hostname, { all: true, verbatim: true })
    if (!addresses.length || addresses.some(entry => privateAddress(entry.address))) throw new Error('来源域名解析到本机或内网地址，已拒绝访问')
  }
}
async function fetchBounded(url) {
  await assertPublicUrl(url)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 9000)
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'manual', headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, application/json;q=0.9, */*;q=0.2', 'User-Agent': 'YingxiaoLeida-Local/1.0' } })
    if (response.status >= 300 && response.status < 400) throw new Error('来源返回跳转；为避免访问未审核地址，请直接配置最终公开地址')
    if (!response.ok) throw new Error(`来源返回 HTTP ${response.status}`)
    const chunks = []; let total = 0
    if (!response.body) throw new Error('来源响应为空')
    const reader = response.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > 2 * 1024 * 1024) { await reader.cancel(); throw new Error('来源响应超过 2 MB 限制') }
      chunks.push(Buffer.from(value))
    }
    return { text: Buffer.concat(chunks).toString('utf8'), contentType: response.headers.get('content-type') || '' }
  } finally { clearTimeout(timeout) }
}
function decodeXml(value) {
  return String(value || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/\s+/g, ' ').trim()
}
function tagText(block, names) {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}\\s*>`, 'i'))
    if (match) return decodeXml(match[1])
  }
  return ''
}
function parseFeed(xml) {
  const blocks = [...xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi)].map(match => match[2])
  return blocks.slice(0, 100).map(block => {
    const linkTag = block.match(/<link\b([^>]*)\/?\s*>/i)
    const linkAttr = linkTag?.[1]?.match(/href\s*=\s*["']([^"']+)["']/i)?.[1]
    return {
      title: tagText(block, ['title']),
      url: tagText(block, ['link', 'guid']) || linkAttr || '',
      summary: tagText(block, ['description', 'summary', 'subtitle', 'content:encoded', 'content']),
      body: tagText(block, ['content:encoded', 'content', 'description', 'summary']),
      publishedAt: tagText(block, ['pubDate', 'published', 'updated', 'dc:date']),
    }
  }).filter(item => item.title)
}
function valueAtPath(object, fieldPath) {
  if (!fieldPath) return ''
  return fieldPath.split('.').reduce((value, key) => value == null ? undefined : value[key], object) ?? ''
}
function parseJsonFeed(text, fieldMap) {
  const data = JSON.parse(text)
  const rows = Array.isArray(data) ? data : valueAtPath(data, fieldMap.itemsPath || 'items')
  if (!Array.isArray(rows)) throw new Error('JSON 数据中未找到数组；可设置 itemsPath 字段路径')
  return rows.slice(0, 100).map(row => ({
    title: valueAtPath(row, fieldMap.titlePath || 'title'),
    url: valueAtPath(row, fieldMap.linkPath || 'url'),
    summary: valueAtPath(row, fieldMap.summaryPath || 'summary') || valueAtPath(row, fieldMap.summaryPath || 'description'),
    body: valueAtPath(row, fieldMap.summaryPath || 'summary') || valueAtPath(row, fieldMap.summaryPath || 'description'),
    publishedAt: valueAtPath(row, fieldMap.datePath || 'published_at'),
  })).filter(item => asText(item.title, 240))
}
async function validateExternalSearchUrl(value) {
  const raw = asText(value, 1800)
  if (!raw) throw Object.assign(new Error('请填写检索 URL'), { status: 400 })
  const probe = raw.replace(/\{query\}/gi, '检索词')
  let parsed
  try { parsed = new URL(probe) } catch { throw Object.assign(new Error('请输入有效 URL；搜索词位置可以用 {query} 表示'), { status: 400 }) }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) throw Object.assign(new Error('指定网址必须是 HTTPS 公网地址，且不能包含账号密码或片段'), { status: 400 })
  try { await assertPublicUrl(probe) } catch (error) { throw Object.assign(error, { status: 400 }) }
  return raw
}
function externalQueryUrl(sourceUrl, query) {
  const encoded = encodeURIComponent(asText(query, 240))
  if (/\{query\}/i.test(sourceUrl)) return sourceUrl.replace(/\{query\}/gi, encoded)
  const target = new URL(sourceUrl)
  target.searchParams.set('q', asText(query, 240))
  return target.href
}
function parseExternalSearch(text, contentType, query, baseUrl) {
  let items = []
  if (/json/i.test(contentType) || /^[\s]*[\[{]/.test(text)) {
    let payload
    try { payload = JSON.parse(text) } catch { throw new Error('URL 返回了无效 JSON') }
    let rows = Array.isArray(payload) ? payload : null
    for (const candidate of ['results', 'items', 'data.results', 'data.items', 'data', 'articles']) {
      if (rows) break
      const value = valueAtPath(payload, candidate)
      if (Array.isArray(value)) rows = value
    }
    if (!rows) throw new Error('JSON 响应中没有找到结果数组（results、items 或 data）')
    items = rows.slice(0, 20).map(row => ({
      title: asText(row?.title || row?.name || row?.heading, 240),
      url: asText(row?.url || row?.link || row?.href || row?.web_url, 1800),
      summary: asText(row?.summary || row?.snippet || row?.description || row?.content || row?.text, 1200),
      publishedAt: asText(row?.published_at || row?.publishedAt || row?.date, 80),
    }))
  } else if (/xml|rss|atom/i.test(contentType) || /<(rss|feed|channel)\b/i.test(text)) {
    items = parseFeed(text)
  } else {
    for (const match of text.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const rawUrl = match[1].match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] || ''
      const title = decodeXml(match[2])
      if (!title || !rawUrl) continue
      items.push({ title: title.slice(0, 240), url: rawUrl, summary: '来自指定网址搜索结果', publishedAt: '' })
      if (items.length >= 20) break
    }
  }
  const results = []
  const seen = new Set()
  for (const item of items) {
    if (!item.title || !item.url) continue
    try {
      const target = new URL(item.url, baseUrl)
      if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password || seen.has(target.href)) continue
      seen.add(target.href)
      results.push({ title: item.title, url: target.href, excerpt: item.summary || item.body || '', publishedAt: item.publishedAt || '' })
    } catch {}
    if (results.length >= 8) break
  }
  if (!results.length) throw new Error('网址有响应，但没有识别到标题和链接；请填写搜索结果页或 JSON/RSS API URL')
  return { query, results }
}
async function searchExternalSource(source, query) {
  const target = externalQueryUrl(source.url, query)
  const response = await fetchBounded(target)
  const parsed = parseExternalSearch(response.text, response.contentType, asText(query, 240), target)
  return parsed.results.map(item => ({
    id: `external:${source.id}:${stableHash(item.url).slice(0, 16)}`,
    type: 'external',
    refId: item.url,
    title: item.title,
    excerpt: item.excerpt || '',
    url: item.url,
    category: `指定网址 · ${new URL(source.url.replace(/\{query\}/gi, 'query')).hostname}`,
    sourceName: new URL(source.url.replace(/\{query\}/gi, 'query')).hostname,
    isDemo: false,
    publishedAt: item.publishedAt || '',
  }))
}
function runLbctlStatus() {
  return new Promise((resolve, reject) => {
    let child
    try { child = spawn(process.platform === 'win32' ? 'lbctl.exe' : 'lbctl', ['status'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch { reject(new Error('无法启动 lbctl CLI')); return }
    let stdout = '', stderr = '', settled = false
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value) }
    const timer = setTimeout(() => { child.kill(); finish(new Error('lbctl 状态检查超时（8 秒）')) }, 8000)
    child.stdout.on('data', chunk => { stdout += chunk.toString(); if (stdout.length > 128_000) { child.kill(); finish(new Error('lbctl 输出超过 128 KB')) } })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000) })
    child.on('error', error => finish(new Error(error.code === 'ENOENT' ? '未检测到 lbctl；安装 LangBot CLI 后可再次检查' : '无法启动 lbctl CLI')))
    child.on('close', code => code === 0 ? finish(null, { command: 'lbctl status', output: stdout.trim().slice(0, 12000) }) : finish(new Error(`lbctl 状态检查退出码 ${code}${stderr.trim() ? `：${stderr.trim().slice(0, 400)}` : ''}`)))
  })
}
function externalSearchSourceView(row) {
  const url = row.url.replace(/\{query\}/gi, 'query')
  let host = ''
  try { host = new URL(url).hostname } catch {}
  return { id: row.id, url: row.url, host, enabled: Boolean(row.enabled), lastCheckedAt: row.last_checked_at, lastStatus: row.last_status, lastError: row.last_error }
}
async function searchEnabledExternalSources(query) {
  const sources = db.prepare('SELECT * FROM external_search_sources WHERE enabled=1 ORDER BY id DESC LIMIT 5').all()
  const results = [], errors = []
  await Promise.all(sources.map(async source => {
    const checkedAt = now()
    try {
      const items = await searchExternalSource(source, query)
      results.push(...items)
      db.prepare('UPDATE external_search_sources SET last_checked_at=?,last_status=?,last_error=NULL,updated_at=? WHERE id=?').run(checkedAt, `成功 · ${items.length} 条`, checkedAt, source.id)
    } catch (error) {
      const message = asText(error.message || '指定网址检索失败', 400)
      errors.push({ sourceId: source.id, host: externalSearchSourceView(source).host, error: message })
      db.prepare('UPDATE external_search_sources SET last_checked_at=?,last_status=?,last_error=?,updated_at=? WHERE id=?').run(checkedAt, '失败', message, checkedAt, source.id)
    }
  }))
  return { results: results.slice(0, 20), errors, sourceCount: sources.length }
}
async function refreshShenglanFeed(row, query = '') {
  const fetchedAt = now()
  try {
    const params = new URLSearchParams({ limit: '500' })
    if (query) params.set('q', asText(query, 60))
    const feed = await shenglan.request(`/api/feed?${params}`, { timeoutMs: 20000 })
    const entries = (Array.isArray(feed.items) ? feed.items : []).map(shenglan.mapEntry)
    let count = 0
    db.exec('BEGIN')
    try {
      for (const entry of entries) {
        const item = addItem(entry, row.id, Boolean(entry.isDemo))
        if (item) count++
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    const status = `成功 · ${count} 条（声澜后台同步）`
    db.prepare('UPDATE radar_sources SET last_fetched_at=?,last_status=?,last_error=NULL,updated_at=? WHERE id=?').run(fetchedAt, status, fetchedAt, row.id)
    return { sourceId: row.id, status: 'ok', count, total: feed.total || count, stats: feed.stats || null, backend: 'shenglan' }
  } catch (error) {
    const message = asText(error.message || '声澜后台同步失败', 400)
    db.prepare('UPDATE radar_sources SET last_fetched_at=?,last_status=?,last_error=?,updated_at=? WHERE id=?').run(fetchedAt, '失败', message, fetchedAt, row.id)
    return { sourceId: row.id, status: 'error', error: message, count: 0, backend: 'shenglan' }
  }
}
async function searchShenglanBackend(body = {}) {
  const q = asText(body.q, 60)
  if (!q) throw Object.assign(new Error('请输入实时监测关键词'), { status: 400 })
  const allowedSources = ['xhs', 'official', 'ads', 'dy']
  const sources = Array.isArray(body.sources) ? [...new Set(body.sources.filter(value => allowedSources.includes(value)))] : ['xhs', 'official', 'ads']
  if (!sources.length) throw Object.assign(new Error('请至少选择一个搜索来源'), { status: 400 })
  const result = await shenglan.request('/api/search', { method: 'POST', body: { q, sources, paid: body.paid === true }, timeoutMs: 105000 })
  const row = seedShenglanSource()
  const entries = (Array.isArray(result.items) ? result.items : []).map(shenglan.mapEntry)
  let imported = 0
  const fetchedAt = now()
  db.exec('BEGIN')
  try {
    for (const entry of entries) {
      const item = addItem(entry, row.id, Boolean(entry.isDemo))
      if (item) imported++
    }
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  const statusText = asText(result.statusText || `成功 · ${imported} 条`, 400)
  db.prepare('UPDATE radar_sources SET last_fetched_at=?,last_status=?,last_error=NULL,updated_at=? WHERE id=?').run(fetchedAt, statusText, fetchedAt, row.id)
  return {
    ok: true,
    imported,
    total: (result.items || []).length,
    statusText: result.statusText || '',
    errors: result.errors || {},
    bySource: Object.fromEntries(Object.entries(result.results || {}).map(([key, value]) => [key, Number(value?.count || 0)])),
    douyinUrl: result.douyinUrl || '',
    searchedAt: result.searchedAt || fetchedAt,
  }
}
function findShenglanSource() {
  const feed = shenglan.feedUrl()
  return db.prepare('SELECT * FROM radar_sources WHERE url=? OR name=? LIMIT 1').get(feed, shenglan.SOURCE_NAME) || null
}
function seedShenglanSource() {
  const feed = shenglan.feedUrl(), timestamp = now()
  const existing = findShenglanSource()
  if (existing) {
    if (existing.url !== feed) db.prepare('UPDATE radar_sources SET url=?,type=?,updated_at=? WHERE id=?').run(feed, 'json', timestamp, existing.id)
    return db.prepare('SELECT * FROM radar_sources WHERE id=?').get(existing.id)
  }
  const result = db.prepare(`INSERT INTO radar_sources(name,category,type,url,field_map,enabled,created_at,updated_at) VALUES(?,?,'json',?,'{}',1,?,?)`)
    .run(shenglan.SOURCE_NAME, '市场信息', feed, timestamp, timestamp)
  return db.prepare('SELECT * FROM radar_sources WHERE id=?').get(Number(result.lastInsertRowid))
}
async function refreshSource(sourceId) {
  const row = db.prepare('SELECT * FROM radar_sources WHERE id=?').get(sourceId)
  if (!row) throw Object.assign(new Error('未找到信息源'), { status: 404 })
  if (!row.enabled) throw Object.assign(new Error('该信息源已停用'), { status: 409 })
  if (shenglan.isRadarFeedUrl(row.url)) return refreshShenglanFeed(row)
  let fetchedAt = now()
  try {
    const response = await fetchBounded(row.url)
    const fieldMap = safeJson(row.field_map)
    const entries = row.type === 'rss' ? parseFeed(response.text) : parseJsonFeed(response.text, fieldMap)
    let count = 0
    db.exec('BEGIN')
    try {
      for (const entry of entries) {
        const item = addItem({ ...entry, category: row.category, sourceName: row.name }, row.id, false)
        if (item) count++
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    db.prepare('UPDATE radar_sources SET last_fetched_at=?,last_status=?,last_error=NULL,updated_at=? WHERE id=?').run(fetchedAt, `成功 · ${count} 条`, fetchedAt, row.id)
    return { sourceId: row.id, status: 'ok', count }
  } catch (error) {
    const cause = error.cause
    const detail = cause?.code ? `${cause.code}: ${cause.message || error.message}` : error.message
    const message = asText(detail || '刷新失败', 500)
    console.warn(`Radar source ${row.id} (${row.name}) refresh failed: ${message}`)
    db.prepare('UPDATE radar_sources SET last_fetched_at=?,last_status=?,last_error=?,updated_at=? WHERE id=?').run(fetchedAt, '失败', message, fetchedAt, row.id)
    return { sourceId: row.id, status: 'error', error: message, count: 0 }
  }
}

let cachedMapApp = null
let cachedMapAppGzip = null
function renderIndex() {
  return fs.readFileSync(path.join(FRONTEND_ROOT, 'template.html'), 'utf8')
    .replace('<!--WORKBENCH-->', '<script src="/workbench.js" defer></script>')
    .replace('/*APP*/', '')
}
function renderMapApp() {
  const read = name => fs.readFileSync(path.join(FRONTEND_ROOT, name), 'utf8')
  const escapedJson = name => read(`${name}.json`).replace(/</g, '\\u003c')
  const assets = ['map', 'market', 'geometry', 'areas'].map((file, index) => `const ${['data','market','dimensions','sqm'][index]}=${escapedJson(file)};`).join('\n')
  const scripts = read('map.js').replace('/*MARKET*/', () => read('market.js').replace('/*TOPICS*/', () => read('topics.js')))
  return [read('three.min.js'), assets, scripts].join('\n')
}

function mapSourceId(row) { return `${row.ref_type}:${row.ref_id}` }
function dashboardData() {
  const itemCount = db.prepare('SELECT COUNT(*) AS n FROM radar_items').get().n
  const counts = db.prepare('SELECT category,COUNT(*) AS n FROM radar_items GROUP BY category').all()
  const sources = db.prepare('SELECT COUNT(*) AS n FROM radar_sources WHERE enabled=1').get().n
  const configuredSources = db.prepare('SELECT COUNT(*) AS n FROM radar_sources').get().n
  const recent = db.prepare('SELECT * FROM radar_items ORDER BY COALESCE(published_at,collected_at) DESC,id DESC LIMIT 8').all().map(hydrateItem)
  const refresh = db.prepare('SELECT last_fetched_at,last_status FROM radar_sources WHERE last_fetched_at IS NOT NULL ORDER BY last_fetched_at DESC LIMIT 1').get()
  return { totalItems: itemCount, categories: Object.fromEntries(CATEGORIES.map(category => [category, counts.find(row => row.category === category)?.n || 0])), enabledSources: sources, lastRefresh: refresh?.last_fetched_at || null, lastRefreshStatus: refresh?.last_status || null, hasRealSources: configuredSources > 0, recent }
}
function listItems(url) {
  const category = url.searchParams.get('category') || ''
  const query = asText(url.searchParams.get('q'), 200)
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1)
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20))
  const sort = url.searchParams.get('sort') === 'collected' ? 'collected_at' : 'COALESCE(published_at,collected_at)'
  const where = []; const args = []
  if (category) { if (!validCategory(category)) throw Object.assign(new Error('无效的信息类别'), { status: 400 }); where.push('category=?'); args.push(category) }
  if (query) { where.push('(title LIKE ? OR summary LIKE ? OR body LIKE ? OR source_name LIKE ?)'); const value = `%${query}%`; args.push(value, value, value, value) }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) AS n FROM radar_items ${clause}`).get(...args).n
  const items = db.prepare(`SELECT * FROM radar_items ${clause} ORDER BY ${sort} DESC,id DESC LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit).map(hydrateItem)
  return { items, page, limit, total, pages: Math.ceil(total / limit) }
}
function listMessages(conversationId) {
  if (!db.prepare('SELECT id FROM conversations WHERE id=?').get(conversationId)) throw Object.assign(new Error('未找到会话'), { status: 404 })
  return db.prepare('SELECT id,role,content,citations,created_at,model FROM messages WHERE conversation_id=? ORDER BY id').all(conversationId).map(row => ({ id: row.id, role: row.role, content: row.content, citations: safeJson(row.citations, []), createdAt: row.created_at, model: row.model }))
}
async function routeApi(req, res, url) {
  const method = req.method || 'GET'
  const pathname = url.pathname
  if (method === 'GET' && pathname === '/api/health') return jsonResponse(res, 200, { ok: true, database: 'sqlite', path: path.relative(ROOT, DB_PATH), time: now() })
  if (method === 'GET' && pathname === '/api/runtime/check') {
    const model = readModelConfig()
    const sources = db.prepare('SELECT COUNT(*) AS total,SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END) AS enabled FROM external_search_sources').get()
    return jsonResponse(res, 200, { ok: true, node: process.version, database: path.relative(ROOT, DB_PATH).split(path.sep).join('/'), modelConfigured: model.configured, externalSources: { total: sources.total, enabled: sources.enabled || 0 }, checkedAt: now() })
  }
  if (method === 'POST' && pathname === '/api/integrations/langbot/check') {
    try { return jsonResponse(res, 200, await runLbctlStatus()) }
    catch (error) { return errorResponse(res, error.status || 503, error.message) }
  }
  if (method === 'GET' && pathname === '/api/profile') return jsonResponse(res, 200, profileView())
  if (method === 'POST' && pathname === '/api/profile') {
    const body = await readBody(req)
    const account = asText(body.account, 80)
    const password = String(body.password || '')
    if (!account) return errorResponse(res, 400, '账号名称不能为空')
    if (password && password.length < 8) return errorResponse(res, 400, '密码至少需要 8 个字符')
    const timestamp = now()
    if (password) {
      const salt = crypto.randomBytes(16).toString('hex')
      const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex')
      db.prepare('UPDATE profile_settings SET account=?,password_salt=?,password_hash=?,updated_at=? WHERE id=1').run(account, salt, passwordHash, timestamp)
    } else {
      db.prepare('UPDATE profile_settings SET account=?,updated_at=? WHERE id=1').run(account, timestamp)
    }
    return jsonResponse(res, 200, profileView())
  }
  if (method === 'GET' && pathname === '/api/model-config') return jsonResponse(res, 200, modelConfigView())
  if (method === 'POST' && pathname === '/api/model-config/test') {
    const body = await readBody(req), old = readModelConfig()
    const provider = ['openai-compatible', 'deepseek', 'dashscope', 'ollama'].includes(body.provider) ? body.provider : old.provider
    const baseUrl = normalizeModelBaseUrl(asText(body.baseUrl, 1000) || old.baseUrl)
    const model = asText(body.model, 160) || old.model
    const apiKey = asText(body.apiKey, 2000) || old.apiKey
    if (!model) return errorResponse(res, 400, '请先填写模型名称')
    let localEndpoint = provider === 'ollama'
    try { localEndpoint ||= ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname) } catch {}
    if (!apiKey && !localEndpoint) return errorResponse(res, 400, '请填写 API Key；本地 Ollama 可以留空')
    try {
      await requestLlmAnswer({ provider, baseUrl, model, apiKey, configured: true }, '连接测试：请只回复“连接成功”。', [], [], false)
      return jsonResponse(res, 200, { ok: true, model, message: '模型服务连接成功，已收到回复。' })
    } catch (error) {
      return errorResponse(res, error.status || 502, `连接失败：${error.message}`)
    }
  }
  if (method === 'POST' && pathname === '/api/model-config') {
    const body = await readBody(req), old = readModelConfig()
    const model = asText(body.model, 160)
    if (!model) return errorResponse(res, 400, '模型名称不能为空')
    const provider = ['openai-compatible', 'deepseek', 'dashscope', 'ollama'].includes(body.provider) ? body.provider : 'openai-compatible'
    const baseUrl = normalizeModelBaseUrl(body.baseUrl)
    const apiKey = asText(body.apiKey, 2000) || old.apiKey || ''
    let localEndpoint = provider === 'ollama'
    try { localEndpoint ||= ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname) } catch {}
    if (!apiKey && !localEndpoint) return errorResponse(res, 400, '请填写该模型服务的 API Key；本地 Ollama 可以留空')
    const config = {
      provider,
      baseUrl,
      model,
      apiKey,
    }
    fs.writeFileSync(MODEL_CONFIG_PATH, JSON.stringify(config, null, 2), { mode: 0o600 })
    return jsonResponse(res, 200, modelConfigView({ ...config, configured: true }))
  }
  if (method === 'GET' && pathname === '/api/models') {
    const config = readModelConfig()
    return jsonResponse(res, 200, { defaultModel: config.configured ? 'llm' : 'local-search', models: [
      { id: 'llm', name: config.configured ? config.model : '大模型（未连接）', description: config.configured ? '已连接用户配置的大模型服务' : '点击加号中的“配置大模型”进行连接', configured: config.configured },
      { id: 'local-search', name: '本地资料检索', description: '引用地图、情报与本地知识库内容' },
      { id: 'sentiment-analysis', name: '舆情分析引擎', description: '本地关键词规则研判' },
    ] })
  }
  if (method === 'GET' && pathname === '/api/external-search/sources') {
    const sources = db.prepare('SELECT * FROM external_search_sources ORDER BY id DESC').all().map(externalSearchSourceView)
    return jsonResponse(res, 200, { sources })
  }
  if (method === 'POST' && pathname === '/api/external-search/sources') {
    const body = await readBody(req), sourceUrl = await validateExternalSearchUrl(body.url)
    const count = db.prepare('SELECT COUNT(*) AS n FROM external_search_sources').get().n
    if (count >= 20 && !db.prepare('SELECT id FROM external_search_sources WHERE url=?').get(sourceUrl)) return errorResponse(res, 400, '最多保存 20 个指定网址')
    const timestamp = now()
    db.prepare(`INSERT INTO external_search_sources(url,enabled,created_at,updated_at) VALUES(?,1,?,?)
      ON CONFLICT(url) DO UPDATE SET enabled=1,updated_at=excluded.updated_at`).run(sourceUrl, timestamp, timestamp)
    return jsonResponse(res, 201, externalSearchSourceView(db.prepare('SELECT * FROM external_search_sources WHERE url=?').get(sourceUrl)))
  }
  const externalSourceMatch = pathname.match(/^\/api\/external-search\/sources\/(\d+)$/)
  if (externalSourceMatch && method === 'PUT') {
    const sourceId = Number(externalSourceMatch[1]), body = await readBody(req)
    if (!db.prepare('SELECT id FROM external_search_sources WHERE id=?').get(sourceId)) return errorResponse(res, 404, '未找到指定网址')
    if (typeof body.enabled !== 'boolean') return errorResponse(res, 400, '启用状态必须是布尔值')
    db.prepare('UPDATE external_search_sources SET enabled=?,updated_at=? WHERE id=?').run(body.enabled ? 1 : 0, now(), sourceId)
    return jsonResponse(res, 200, externalSearchSourceView(db.prepare('SELECT * FROM external_search_sources WHERE id=?').get(sourceId)))
  }
  if (externalSourceMatch && method === 'DELETE') {
    const sourceId = Number(externalSourceMatch[1])
    if (!db.prepare('SELECT id FROM external_search_sources WHERE id=?').get(sourceId)) return errorResponse(res, 404, '未找到指定网址')
    db.prepare('DELETE FROM external_search_sources WHERE id=?').run(sourceId)
    return jsonResponse(res, 200, { ok: true })
  }
  if (method === 'POST' && pathname === '/api/external-search') {
    const body = await readBody(req), query = asText(body.query, 240)
    if (!query) return errorResponse(res, 400, '请输入检索关键词')
    return jsonResponse(res, 200, { query, ...(await searchEnabledExternalSources(query)) })
  }
  if (method === 'GET' && pathname === '/api/dashboard') return jsonResponse(res, 200, dashboardData())
  if (method === 'GET' && pathname === '/api/workspace/tree') {
    const queryPath = url.searchParams.get('path') || '.'
    if (!fs.existsSync(safeWorkspacePath(queryPath).resolved)) return errorResponse(res, 404, '目录不存在')
    return jsonResponse(res, 200, workspaceEntries(queryPath))
  }
  if (method === 'GET' && pathname === '/api/workspace/file') {
    const file = readWorkspaceText(url.searchParams.get('path') || '')
    return jsonResponse(res, 200, file)
  }
  if (method === 'GET' && pathname === '/api/workspace/actions') {
    const actions = db.prepare('SELECT * FROM workspace_actions ORDER BY updated_at DESC LIMIT 50').all()
    return jsonResponse(res, 200, { actions: actions.map(item => ({ id: item.id, kind: item.kind, title: item.title, body: item.body, status: item.status, createdAt: item.created_at, updatedAt: item.updated_at })) })
  }
  if (method === 'POST' && pathname === '/api/workspace/actions') {
    const body = await readBody(req), kind = asText(body.kind, 20), title = asText(body.title, 160), description = asText(body.body, 4000)
    if (!['plan', 'goal'].includes(kind)) return errorResponse(res, 400, '只支持创建计划或目标')
    if (!title) return errorResponse(res, 400, '标题不能为空')
    const actionId = id(), timestamp = now()
    db.prepare('INSERT INTO workspace_actions(id,kind,title,body,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(actionId, kind, title, description, 'active', timestamp, timestamp)
    return jsonResponse(res, 201, { id: actionId, kind, title, body: description, status: 'active', createdAt: timestamp, updatedAt: timestamp })
  }
  if (method === 'POST' && pathname === '/api/workspace/review') {
    const sources = db.prepare('SELECT COUNT(*) AS all_count,SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END) AS enabled_count,SUM(CASE WHEN last_status=\'失败\' THEN 1 ELSE 0 END) AS failed_count FROM radar_sources').get()
    const items = db.prepare('SELECT COUNT(*) AS all_count,SUM(CASE WHEN is_demo=0 THEN 1 ELSE 0 END) AS real_count FROM radar_items').get()
    const localDocs = db.prepare("SELECT COUNT(*) AS n FROM search_documents WHERE ref_type='local'").get().n
    const findings = [
      `${items.real_count || 0} 条真实采集/手动情报，${items.all_count - (items.real_count || 0)} 条演示情报。`,
      `${sources.enabled_count || 0} 个已启用信息源，${sources.failed_count || 0} 个最近刷新失败。`,
      `本地知识库索引 ${localDocs} 份文件；公开样本和关键词分析均需结合来源与时间核实。`,
    ]
    const actionId = id(), timestamp = now(), title = '工作台数据审核', body = findings.join('\n')
    db.prepare('INSERT INTO workspace_actions(id,kind,title,body,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(actionId, 'review', title, body, 'completed', timestamp, timestamp)
    return jsonResponse(res, 200, { id: actionId, title, findings, summary: body })
  }
  if (method === 'GET' && pathname === '/api/search') {
    const query = asText(url.searchParams.get('q'), 500)
    const requestedScope = asText(url.searchParams.get('scope'), 20)
    const allowed = ['', 'all', 'map', 'topic', 'radar', 'message', 'local', 'sentiment']
    if (!allowed.includes(requestedScope)) return errorResponse(res, 400, '无效的搜索范围')
    const scope = requestedScope === 'all' ? '' : requestedScope === 'sentiment' ? 'radar' : requestedScope
    let results = query ? requestedScope === 'sentiment' ? [...searchDocuments(query, 'radar', 20), ...searchDocuments(query, 'local', 10)] : searchDocuments(query, scope, 30) : []
    if (requestedScope === 'sentiment') results = results.map(result => {
      const item = result.type === 'radar' ? db.prepare('SELECT title,summary,body FROM radar_items WHERE id=?').get(Number(result.refId)) : null
      return item ? { ...result, sentiment: sentiment.analyze(`${item.title} ${item.summary} ${item.body}`) } : { ...result, sentiment: { label: '历史主题样本', score: 0 } }
    })
    return jsonResponse(res, 200, { query, scope: requestedScope, results })
  }
  if (method === 'GET' && pathname === '/api/radar/sentiment') {
    const rows = db.prepare('SELECT * FROM radar_items ORDER BY COALESCE(published_at,collected_at) DESC,id DESC LIMIT 500').all().map(row => ({ title: row.title, summary: row.summary, body: row.body, isDemo: Boolean(row.is_demo) }))
    return jsonResponse(res, 200, { ...sentiment.summarize(rows), legacySignals: importedOpinionSignals(), totalItems: db.prepare('SELECT COUNT(*) AS n FROM radar_items').get().n })
  }
  if (method === 'GET' && pathname === '/api/radar/items') return jsonResponse(res, 200, listItems(url))
  if (method === 'POST' && pathname === '/api/radar/items') {
    const body = await readBody(req)
    const item = addItem({ ...body, sourceName: body.sourceName || '手动录入' }, null, false)
    return jsonResponse(res, 201, item)
  }
  if (method === 'GET' && pathname === '/api/radar/sources') {
    return jsonResponse(res, 200, { sources: db.prepare('SELECT * FROM radar_sources ORDER BY id DESC').all().map(sourceView) })
  }
  if (method === 'POST' && pathname === '/api/radar/sources') {
    const body = await readBody(req), source = validateSource(body), timestamp = now()
    const result = db.prepare(`INSERT INTO radar_sources(name,category,type,url,field_map,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`).run(source.name, source.category, source.type, source.url, JSON.stringify(source.fieldMap), source.enabled, timestamp, timestamp)
    return jsonResponse(res, 201, sourceView(db.prepare('SELECT * FROM radar_sources WHERE id=?').get(Number(result.lastInsertRowid))))
  }
  const sourceMatch = pathname.match(/^\/api\/radar\/sources\/(\d+)(?:\/(refresh))?$/)
  if (sourceMatch && sourceMatch[2] && method === 'POST') return jsonResponse(res, 200, await refreshSource(Number(sourceMatch[1])))
  if (sourceMatch && !sourceMatch[2] && method === 'PUT') {
    const old = db.prepare('SELECT * FROM radar_sources WHERE id=?').get(Number(sourceMatch[1]))
    if (!old) return errorResponse(res, 404, '未找到信息源')
    const body = await readBody(req), source = validateSource(body)
    const timestamp = now()
    db.prepare('UPDATE radar_sources SET name=?,category=?,type=?,url=?,field_map=?,enabled=?,updated_at=? WHERE id=?').run(source.name, source.category, source.type, source.url, JSON.stringify(source.fieldMap), source.enabled, timestamp, old.id)
    return jsonResponse(res, 200, sourceView(db.prepare('SELECT * FROM radar_sources WHERE id=?').get(old.id)))
  }
  if (sourceMatch && !sourceMatch[2] && method === 'DELETE') {
    const sourceId = Number(sourceMatch[1])
    if (!db.prepare('SELECT id FROM radar_sources WHERE id=?').get(sourceId)) return errorResponse(res, 404, '未找到信息源')
    db.prepare('DELETE FROM radar_sources WHERE id=?').run(sourceId)
    return jsonResponse(res, 200, { ok: true })
  }
  if (method === 'POST' && pathname === '/api/radar/refresh') {
    const sources = db.prepare('SELECT id FROM radar_sources WHERE enabled=1 ORDER BY id').all()
    const results = []
    for (const source of sources) results.push(await refreshSource(source.id))
    return jsonResponse(res, 200, { results })
  }
  if (method === 'GET' && pathname === '/api/radar/backend/status') {
    const source = findShenglanSource()
    try {
      const status = await shenglan.request('/api/status', { timeoutMs: 5000 })
      return jsonResponse(res, 200, { connected: true, baseUrl: shenglan.baseUrl(), sourceId: source?.id || null, sourceEnabled: source ? Boolean(source.enabled) : false, backend: status })
    } catch (error) {
      return jsonResponse(res, 200, { connected: false, baseUrl: shenglan.baseUrl(), sourceId: source?.id || null, error: asText(error.message || '未连接', 300) })
    }
  }
  if (method === 'POST' && pathname === '/api/radar/backend/sync') {
    const body = await readBody(req)
    const row = seedShenglanSource()
    const result = await refreshShenglanFeed(row, asText(body?.q, 60))
    if (result.status !== 'ok') return errorResponse(res, 503, result.error || '声澜后台同步失败')
    return jsonResponse(res, 200, result)
  }
  if (method === 'POST' && pathname === '/api/radar/backend/search') {
    return jsonResponse(res, 200, await searchShenglanBackend(await readBody(req)))
  }
  if (method === 'POST' && pathname === '/api/radar/backend/start') {
    const candidates = [
      process.env.RADAR_SERVER_DIR,
      path.join(WORKSPACE_ROOT, 'radar'),
      path.join(WORKSPACE_ROOT, 'xinxi-fuwushang-tongji', 'radar'),
      path.join(ROOT, 'radar'),
      'D:\\codex\\赛题37\\radar',
    ]
    const started = await shenglan.startLocalServer(candidates)
    seedShenglanSource()
    return jsonResponse(res, 200, started)
  }
  if (method === 'GET' && pathname === '/api/conversations') {
    const conversations = db.prepare(`SELECT c.id,c.title,c.created_at,c.updated_at,COUNT(m.id) AS message_count
      FROM conversations c LEFT JOIN messages m ON m.conversation_id=c.id GROUP BY c.id ORDER BY c.updated_at DESC LIMIT 100`).all()
    return jsonResponse(res, 200, { conversations: conversations.map(c => ({ id: c.id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at, messageCount: c.message_count })) })
  }
  if (method === 'POST' && pathname === '/api/conversations') {
    const body = await readBody(req), conversationId = id(), timestamp = now(), title = asText(body.title, 120) || '新对话'
    db.prepare('INSERT INTO conversations(id,title,created_at,updated_at) VALUES(?,?,?,?)').run(conversationId, title, timestamp, timestamp)
    return jsonResponse(res, 201, { id: conversationId, title, createdAt: timestamp, updatedAt: timestamp })
  }
  const conversationMatch = pathname.match(/^\/api\/conversations\/([\w-]+)(?:\/(messages))?$/)
  if (conversationMatch && !conversationMatch[2] && method === 'DELETE') {
    const conversationId = conversationMatch[1]
    if (!db.prepare('SELECT id FROM conversations WHERE id=?').get(conversationId)) return errorResponse(res, 404, '未找到会话')
    const messages = db.prepare('SELECT id FROM messages WHERE conversation_id=?').all(conversationId)
    db.exec('BEGIN')
    try { for (const message of messages) removeDocument('message', message.id); db.prepare('DELETE FROM conversations WHERE id=?').run(conversationId); db.exec('COMMIT') }
    catch (error) { db.exec('ROLLBACK'); throw error }
    return jsonResponse(res, 200, { ok: true })
  }
  if (conversationMatch && conversationMatch[2] && method === 'GET') return jsonResponse(res, 200, { messages: listMessages(conversationMatch[1]) })
  if (conversationMatch && conversationMatch[2] && method === 'POST') {
    const conversationId = conversationMatch[1]
    if (!db.prepare('SELECT id FROM conversations WHERE id=?').get(conversationId)) return errorResponse(res, 404, '未找到会话')
    const body = await readBody(req), question = asText(body.content, 6000)
    if (!question) return errorResponse(res, 400, '问题不能为空')
    const requestedModel = ['llm', 'local-search', 'sentiment-analysis'].includes(body.model) ? body.model : 'local-search'
    const config = requestedModel === 'llm' ? readModelConfig() : null
    if (requestedModel === 'llm' && !config.configured) return errorResponse(res, 503, '尚未连接大模型。请点加号并配置模型服务。')
    const model = requestedModel
    const deepThinking = body.deepThinking === true
    const storedModel = model === 'llm' && deepThinking ? 'llm-deep' : model
    const contextPaths = [...new Set((Array.isArray(body.contextPaths) ? body.contextPaths : []).slice(0, 8).map(value => asText(value, 500)).filter(Boolean))]
    const plugins = [...new Set((Array.isArray(body.plugins) ? body.plugins : []).filter(value => ['radar', 'map', 'knowledge', 'external'].includes(value)))]
    const timestamp = now()
    const userMessage = db.prepare('INSERT INTO messages(conversation_id,role,content,citations,created_at,model) VALUES(?,?,?,?,?,?)').run(conversationId, 'user', question, '[]', timestamp, storedModel)
    const userId = Number(userMessage.lastInsertRowid)
    insertDocument({ type: 'message', ref: userId, title: `对话提问：${question.slice(0, 120)}`, body: question, category: '历史对话' })
    const attached = [], projectFiles = []
    for (const relativePath of contextPaths) {
      const file = readWorkspaceText(relativePath)
      insertDocument({ type: 'local', ref: file.path, title: path.basename(file.path), body: `工作目录附件：${file.path}\n${file.content}`, category: '本地工作目录' })
      projectFiles.push({ path: file.path, content: file.content })
      attached.push({ id: `local:${file.path}`, type: 'local', refId: file.path, path: file.path, title: path.basename(file.path), excerpt: excerpt(file.content, question), url: '', category: '本地工作目录', isDemo: false })
    }
    const pluginScopes = plugins.flatMap(value => value === 'radar' ? ['radar'] : value === 'map' ? ['map', 'topic'] : value === 'knowledge' ? ['local'] : [])
    const searched = plugins.length ? pluginScopes.flatMap(scope => searchDocuments(question, scope, 12)) : searchDocuments(question, '', 12)
    const externalSearch = plugins.includes('external') ? await searchEnabledExternalSources(question) : { results: [], errors: [], sourceCount: 0 }
    const results = searched.filter(result => !(result.type === 'message' && result.refId === String(userId)))
    const unique = new Map(results.map(result => [result.id, result]))
    for (const item of attached) unique.set(item.id, item)
    const matched = [...externalSearch.results, ...unique.values()].slice(0, 12)
    const citations = matched.map((result, index) => ({ index: index + 1, ...result }))
    let answer
    if (model === 'llm') {
      const history = db.prepare('SELECT role,content FROM messages WHERE conversation_id=? AND id<>? ORDER BY id DESC LIMIT 10').all(conversationId, userId).reverse()
      answer = await requestLlmAnswer(config, question, history, citations, deepThinking, projectFiles)
    } else if (model === 'sentiment-analysis') {
      const matchedItemIds = matched.filter(result => result.type === 'radar').map(result => Number(result.refId)).filter(Number.isFinite)
      const matchedRows = matchedItemIds.length ? db.prepare(`SELECT title,summary,body,is_demo AS isDemo FROM radar_items WHERE id IN (${matchedItemIds.map(() => '?').join(',')})`).all(...matchedItemIds) : []
      matchedRows.push(...matched.filter(result => result.type === 'local').map(result => ({ title: result.title, summary: '', body: result.excerpt, isDemo: false })))
      const report = sentiment.summarize(matchedRows)
      const themes = report.themes.slice(0, 4).map(theme => `${theme.name} ${theme.count} 次`).join('、') || '暂无明显主题命中'
      const imported = importedOpinionSignals()
      const legacy = imported.themes.length ? `\n下载项目的历史样本为 ${imported.commentRecords} 条可见评论记录，主题词命中：${imported.themes.map(item => `${item.name} ${item.count}`).join('、')}。${imported.caveat}` : ''
      answer = `舆情分析引擎检索到 ${citations.length} 条相关资料；其中分析了 ${report.sampleCount} 份非演示情报或本地资料摘要（不是评论条数）。${themes}。${report.caveat}${legacy}`
    } else {
      answer = citations.length
        ? `在平台索引和本地工作目录中找到 ${citations.length} 条相关资料。下面列出可追溯引用；当前使用本地检索引擎，不调用外部大模型生成额外结论。`
        : '暂未在平台索引和本地知识库中找到匹配资料。你可以换关键词、接入公开信息源，或选择本地文件作为对话资料。'
    }
    if (plugins.includes('external')) {
      answer += externalSearch.sourceCount
        ? `\n指定网址检索完成：查询了 ${externalSearch.sourceCount} 个已启用网址，取得 ${externalSearch.results.length} 条结果${externalSearch.errors.length ? `，${externalSearch.errors.length} 个网址失败` : ''}。`
        : '\n指定网址检索未执行：请先在个人页的外部接入中添加并启用网址。'
    }
    if (plugins.length) answer += `\n本条消息启用了：${plugins.map(value => ({ radar: '信息雷达', map: '郑州地图与专题', knowledge: '本地舆情知识库', external: '指定网址检索' })[value]).join('、')}。`
    const assistantCreatedAt = now()
    const assistantMessage = db.prepare('INSERT INTO messages(conversation_id,role,content,citations,created_at,model) VALUES(?,?,?,?,?,?)').run(conversationId, 'assistant', answer, JSON.stringify(citations), assistantCreatedAt, storedModel)
    const assistantId = Number(assistantMessage.lastInsertRowid)
    insertDocument({ type: 'message', ref: assistantId, title: '平台检索回答', body: `${answer}\n${citations.map(citation => `${citation.title}：${citation.excerpt}`).join('\n')}`, category: '历史对话' })
    db.prepare('UPDATE conversations SET updated_at=?,title=CASE WHEN title=\'新对话\' THEN ? ELSE title END WHERE id=?').run(now(), question.slice(0, 36), conversationId)
    return jsonResponse(res, 201, { userMessage: { id: userId, role: 'user', content: question, createdAt: timestamp, model: storedModel }, assistantMessage: { id: assistantId, role: 'assistant', content: answer, citations, createdAt: assistantCreatedAt, model: storedModel } })
  }
  return errorResponse(res, 404, '未找到 API 路由')
}

seedStaticDocuments()
seedLocalCorpusDocuments()
seedDemoItems()
seedStarterRadarFeeds()
seedShenglanSource()

const requestHandler = async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`)
  try {
    if (url.pathname.startsWith('/api/')) return await routeApi(req, res, url)
    if (req.method !== 'GET' && req.method !== 'HEAD') return errorResponse(res, 405, '仅支持 GET 和 HEAD 请求')
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = renderIndex()
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      return req.method === 'HEAD' ? res.end() : res.end(html)
    }
    if (url.pathname === '/map-app.js') {
      cachedMapApp ||= Buffer.from(renderMapApp())
      const wantsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '')
      const body = wantsGzip ? (cachedMapAppGzip ||= zlib.gzipSync(cachedMapApp, { level: zlib.constants.Z_BEST_SPEED })) : cachedMapApp
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'public, max-age=3600', 'Vary': 'Accept-Encoding', ...(wantsGzip ? { 'Content-Encoding': 'gzip' } : {}), 'X-Content-Type-Options': 'nosniff' })
      return req.method === 'HEAD' ? res.end() : res.end(body)
    }
    if (url.pathname === '/workbench.js') {
      const script = fs.readFileSync(path.join(FRONTEND_ROOT, 'workbench.js'))
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': script.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      return req.method === 'HEAD' ? res.end() : res.end(script)
    }
    return errorResponse(res, 404, '未找到文件')
  } catch (error) {
    console.error(`${req.method} ${url.pathname}:`, error.stack || error.message)
    if (!res.headersSent) errorResponse(res, error.status || 500, error.status ? error.message : '本地服务处理请求时发生错误')
    else res.destroy()
  }
}
let server

function listen(port, remainingFallbacks = 12) {
  const candidate = http.createServer(requestHandler)
  candidate.once('error', error => {
    if (error.code === 'EADDRINUSE' && !process.env.PORT && remainingFallbacks > 0) {
      const nextPort = port + 1
      console.warn(`端口 ${port} 已被占用，尝试本机端口 ${nextPort}`)
      listen(nextPort, remainingFallbacks - 1)
      return
    }
    console.error('本地服务无法监听端口：', error.message)
    db.close()
  })
  candidate.listen(port, HOST, () => {
    server = candidate
    console.log(`营销雷达工作台已启动：http://${HOST}:${port}`)
  })
}
listen(PORT)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (server) server.close(() => { db.close(); process.exit(0) })
  else { db.close(); process.exit(0) }
})
