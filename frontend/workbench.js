'use strict';

(() => {
  const $ = (selector, root = document) => root.querySelector(selector)
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
  const dateText = value => {
    if (!value) return '时间未标注'
    const date = new Date(value)
    return Number.isNaN(date.valueOf()) ? '时间未标注' : date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  }
  const categoryClass = value => value === '行业政策' ? 'policy' : value === '竞家公开信息' ? 'competitor' : 'market'
  const toast = message => {
    const node = $('#toast')
    node.textContent = message
    node.classList.add('visible')
    clearTimeout(toast.timer)
    toast.timer = setTimeout(() => node.classList.remove('visible'), 3200)
  }
  async function api(url, options = {}) {
    const response = await fetch(url, { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`)
    return data
  }

  const state = { page: 'dashboard', conversationId: null, conversations: [], messages: [], radarCategory: '', radarPage: 1, radarQuery: '', radarSort: 'published', radarPages: 1, radarItems: [], selectedRadarItem: null, model: 'local-search', llmModelName: '大模型', deepThinking: false, contextPaths: [], workspacePath: '.', previewPath: '', shenglanConnected: false, shenglanDyPaid: false }
  const pageIds = { dashboard: 'dashboard', chat: 'chat-page', radar: 'radar-page', profile: 'profile-page' }
  let dashboardMapInitialized = false
  let mapAppPromise = null
  const chatWelcomeHtml = $('#chat-welcome').outerHTML

  function initializeDashboardMap() {
    const map = window.YingxiaoMap
    if (!map) return
    if (!dashboardMapInitialized) { map.selectLayer('小区'); dashboardMapInitialized = true }
    if (state.page === 'dashboard') requestAnimationFrame(() => { map.resize(); syncDashboardMapLayers(); renderTwinChart(); renderRadarTrend() })
  }
  function loadMapApp() {
    if (window.YingxiaoMap) { initializeDashboardMap(); return Promise.resolve() }
    if (mapAppPromise) return mapAppPromise
    mapAppPromise = new Promise((resolve, reject) => {
      const readInlineBundle = () => {
        const bundle = $('#map-app-bundle')
        const source = bundle?.textContent || ''
        bundle?.remove()
        resolve(source)
      }
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', readInlineBundle, { once: true })
      else readInlineBundle()
    }).then(source => new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.onerror = () => {
        mapAppPromise = null
        const loading = $('#load'); loading.hidden = false; loading.textContent = '地图资源加载失败，请刷新页面重试。'
        reject(new Error('地图资源加载失败'))
      }
      if (source.trim()) {
        script.textContent = source
        document.body.append(script)
        script.remove()
        initializeDashboardMap()
        resolve()
      } else {
        script.src = '/map-app.js'
        script.onload = () => { initializeDashboardMap(); resolve() }
        document.head.append(script)
      }
    }))
    return mapAppPromise
  }

  function navigate(page, options = {}) {
    if (!Object.hasOwn(pageIds, page)) page = 'dashboard'
    state.page = page
    for (const button of $$('.side-link')) {
      const active = button.dataset.page === page
      if (active) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    }
    for (const key of Object.keys(pageIds)) $(`#${pageIds[key]}`).classList.toggle('active', key === page)
    const mapScreen = $('#map-screen')
    $('.twin-map-stage').append(mapScreen)
    mapScreen.dataset.embedded = 'true'
    mapScreen.classList.add('active')
    document.body.classList.remove('sidebar-open')
    if (location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`)
    if (page === 'dashboard') loadDashboard().finally(() => setTimeout(() => { if (state.page === 'dashboard') loadMapApp().catch(() => {}) }, 350))
    if (page === 'radar') loadRadar()
    if (page === 'chat') loadConversationList()
    if (page === 'profile') loadProfile()
    if (page === 'dashboard') requestAnimationFrame(() => {
      if (window.YingxiaoMap) initializeDashboardMap()
      else { renderTwinChart(); renderRadarTrend() }
    })
    if (options.addSource) {
      $('#source-form').classList.remove('hidden')
      $('#source-form').scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }

  function demoChip(isDemo) { return isDemo ? '<span class="chip demo">演示</span>' : '<span class="chip real">公开来源</span>' }
  function itemOrigin(item) { return item.origin === 'demo' || item.isDemo ? demoChip(true) : `<span class="chip real">${item.origin === 'source' ? '公开来源' : '手动录入'}</span>` }
  function categoryChip(category) { return `<span class="chip ${categoryClass(category)}">${escapeHtml(category || '未分类')}</span>` }

  const radarCategoryColors = ['#E60012', '#EF8791', '#A20B20']
  let latestDashboardData = null
  function renderRadarDistribution(categories = {}, totalItems = 0) {
    const canvas = $('#twin-radar-donut')
    const legend = $('#twin-category-legend')
    if (!canvas || !legend) return
    const labels = ['行业政策', '竞家公开信息', '市场信息']
    const values = labels.map(label => Math.max(0, Number(categories[label] || 0)))
    const total = Math.max(0, Number(totalItems) || values.reduce((sum, value) => sum + value, 0))
    const rect = canvas.getBoundingClientRect()
    if (rect.width >= 20 && rect.height >= 20) {
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.round(rect.width * ratio); canvas.height = Math.round(rect.height * ratio)
      const context = canvas.getContext('2d')
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      const width = rect.width, height = rect.height, cx = width / 2, cy = height / 2
      const radius = Math.min(width, height) * .37
      context.clearRect(0, 0, width, height)
      context.lineWidth = Math.max(8, radius * .28)
      context.lineCap = 'round'
      context.beginPath(); context.arc(cx, cy, radius, 0, Math.PI * 2)
      context.strokeStyle = 'rgba(58,125,164,.24)'; context.stroke()
      if (total > 0) {
        let start = -Math.PI / 2
        values.forEach((value, index) => {
          if (!value) return
          const sweep = Math.PI * 2 * value / total
          context.beginPath(); context.arc(cx, cy, radius, start + .025, start + sweep - .025)
          context.strokeStyle = radarCategoryColors[index]
          context.shadowColor = radarCategoryColors[index]; context.shadowBlur = 7
          context.stroke(); context.shadowBlur = 0
          start += sweep
        })
      }
      context.textAlign = 'center'; context.textBaseline = 'middle'
      context.fillStyle = '#f1fbff'; context.font = `700 ${Math.max(16, width * .19)}px "Microsoft YaHei",sans-serif`
      context.fillText(total.toLocaleString('zh-CN'), cx, cy - 3)
      context.fillStyle = '#82a9c2'; context.font = `9px "Microsoft YaHei",sans-serif`
      context.fillText('条情报', cx, cy + 14)
    }
    legend.innerHTML = labels.map((label, index) => `<div class="twin-category-row"><i class="twin-category-swatch" style="background:${radarCategoryColors[index]};color:${radarCategoryColors[index]}"></i><span>${label}</span><strong>${values[index].toLocaleString('zh-CN')}</strong></div>`).join('')
  }

  function renderSourceMonitor(data) {
    const host = $('#twin-source-status')
    if (!host) return
    if (!data) {
      host.innerHTML = '<div class="twin-source-overview"><span class="twin-source-dot"></span><div class="twin-source-copy"><strong>暂时无法读取来源状态</strong><small>确认本地服务连接后重试。</small></div></div>'
      return
    }
    const enabled = Math.max(0, Number(data.enabledSources) || 0)
    const failed = /error|fail|失败|异常/i.test(String(data.lastRefreshStatus || ''))
    const status = enabled === 0 ? '尚未配置信息源' : failed ? '最近刷新异常' : '信息源运行中'
    const detail = enabled === 0 ? '添加公开 RSS / JSON 来源后，可在此查看刷新状态。' : data.lastRefresh ? `最近刷新：${dateText(data.lastRefresh)} · ${data.lastRefreshStatus || '已完成'}` : '来源已启用，尚未执行首次刷新。'
    host.innerHTML = `<div class="twin-source-overview"><span class="twin-source-count"><strong>${enabled}</strong><small>启用中</small></span><div class="twin-source-copy"><strong><i class="twin-source-dot ${enabled && !failed ? 'active' : ''}"></i>${status}</strong><small>${escapeHtml(detail)}</small></div></div><button type="button" class="twin-source-link" data-go="radar" data-add-source="true">＋ 配置公开信息源</button>`
  }

  async function loadDashboard() {
    const feed = $('#dashboard-feed')
    try {
      const data = await api('/api/dashboard')
      latestDashboardData = data
      const categoryTotal = data.categories || {}
      renderRadarDistribution(categoryTotal, data.totalItems)
      renderSourceMonitor(data)
      const items = data.recent || []
      feed.innerHTML = items.length ? items.slice(0, 4).map(item => `<article class="radar-row" data-open-item="${item.id}"><div class="radar-row-meta">${categoryChip(item.category)}${itemOrigin(item)}<span>${escapeHtml(item.sourceName)}</span><span>·</span><span>${escapeHtml(dateText(item.publishedAt))}</span></div><div class="radar-title">${escapeHtml(item.title)}</div><div class="radar-summary">${escapeHtml(item.summary)}</div></article>`).join('') : `<div class="empty">尚无信息条目。<br><button class="link-btn" data-go="radar" data-add-source="true">添加公开信息源</button></div>`
      if (!data.hasRealSources) $('#dashboard').dataset.demo = 'true'
      else delete $('#dashboard').dataset.demo
      const todayLabel = $('#today-label')
      if (todayLabel) todayLabel.textContent = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })
    } catch (error) {
      latestDashboardData = null
      renderRadarDistribution({}, 0)
      renderSourceMonitor(null)
      feed.innerHTML = '<div class="empty">无法读取最新情报。</div>'
    }
  }

  const twinSeries = {
    market: { title: '市场热度', values: [39, 43, 41, 48, 52, 49, 56, 61, 58, 65, 69, 66, 73, 70, 77, 75, 82] },
    potential: { title: '营销潜力', values: [44, 46, 45, 50, 48, 55, 53, 58, 61, 60, 67, 64, 71, 74, 72, 79, 83] },
    network: { title: '网络资源', values: [67, 66, 69, 68, 71, 70, 72, 71, 74, 73, 76, 75, 77, 78, 76, 80, 81] },
  }
  let activeTwinSeries = 'market'
  function syncDashboardMapLayers() {
    const selected = window.YingxiaoMap?.getLayer()
    $$('[data-map-layer]').forEach(button => button.classList.toggle('active', button.dataset.mapLayer === selected))
  }
  function renderTwinChart() {
    const canvas = $('#twin-chart')
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    if (rect.width < 20 || rect.height < 20) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(rect.width * ratio)
    canvas.height = Math.round(rect.height * ratio)
    const context = canvas.getContext('2d')
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    const width = rect.width, height = rect.height
    context.clearRect(0, 0, width, height)
    const pad = { top: 9, right: 7, bottom: 10, left: 7 }
    const plotWidth = width - pad.left - pad.right, plotHeight = height - pad.top - pad.bottom
    context.strokeStyle = '#e9edf2'; context.lineWidth = 1
    for (let i = 0; i < 4; i++) {
      const y = pad.top + plotHeight * i / 3
      context.beginPath(); context.moveTo(pad.left, y); context.lineTo(width - pad.right, y); context.stroke()
    }
    const base = twinSeries[activeTwinSeries].values
    const phase = Date.now() / 1200
    const values = base.map((value, index) => value + Math.sin(phase + index * .72) * 1.8 + Math.cos(phase * .37 + index) * .8)
    const min = 30, max = 90
    const points = values.map((value, index) => ({
      x: pad.left + plotWidth * index / (values.length - 1),
      y: pad.top + plotHeight * (1 - (value - min) / (max - min)),
    }))
    context.beginPath(); context.moveTo(points[0].x, height - pad.bottom)
    for (const point of points) context.lineTo(point.x, point.y)
    context.lineTo(points.at(-1).x, height - pad.bottom); context.closePath()
    const fill = context.createLinearGradient(0, pad.top, 0, height - pad.bottom)
    fill.addColorStop(0, 'rgba(230,0,18,.20)'); fill.addColorStop(1, 'rgba(230,0,18,0)')
    context.fillStyle = fill; context.fill()
    context.beginPath(); points.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y))
    context.strokeStyle = '#E60012'; context.lineWidth = 2.2; context.lineJoin = 'round'; context.lineCap = 'round'; context.stroke()
    const last = points.at(-1)
    context.beginPath(); context.arc(last.x, last.y, 3.2, 0, Math.PI * 2); context.fillStyle = '#E60012'; context.fill()
    context.beginPath(); context.arc(last.x, last.y, 6, 0, Math.PI * 2); context.strokeStyle = 'rgba(230,0,18,.25)'; context.lineWidth = 2; context.stroke()
  }

  const radarTrendSeries = [
    { values: [39, 43, 42, 48, 47, 54, 51, 60, 59, 64, 62, 70, 68, 73, 72, 79], color: '#E60012' },
    { values: [28, 32, 30, 36, 41, 38, 45, 43, 49, 51, 47, 56, 53, 61, 58, 65], color: '#EF8791' },
    { values: [45, 42, 48, 44, 51, 49, 54, 52, 58, 55, 62, 59, 67, 63, 70, 68], color: '#A20B20' },
  ]
  function renderRadarTrend() {
    const canvas = $('#twin-radar-trend')
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    if (rect.width < 20 || rect.height < 20) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(rect.width * ratio); canvas.height = Math.round(rect.height * ratio)
    const context = canvas.getContext('2d')
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    const width = rect.width, height = rect.height, pad = { top: 8, right: 4, bottom: 7, left: 4 }
    const plotWidth = width - pad.left - pad.right, plotHeight = height - pad.top - pad.bottom
    context.clearRect(0, 0, width, height)
    context.strokeStyle = '#e9edf2'; context.lineWidth = 1
    for (let row = 0; row < 4; row++) {
      const y = pad.top + plotHeight * row / 3
      context.beginPath(); context.moveTo(pad.left, y); context.lineTo(width - pad.right, y); context.stroke()
    }
    const phase = Date.now() / 1700
    radarTrendSeries.forEach((series, seriesIndex) => {
      const values = series.values.map((value, index) => value + Math.sin(phase + index * .63 + seriesIndex) * 2.2)
      const points = values.map((value, index) => ({
        x: pad.left + plotWidth * index / (values.length - 1),
        y: pad.top + plotHeight * (1 - (value - 20) / 70),
      }))
      context.beginPath()
      points.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y))
      context.strokeStyle = series.color; context.lineWidth = 1.7; context.lineJoin = 'round'; context.lineCap = 'round'; context.stroke()
    })
  }
  function updateTwinClock() {
    const clock = $('#twin-clock')
    if (clock) clock.textContent = new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  }
  updateTwinClock()
  renderTwinChart()
  renderRadarTrend()
  setInterval(updateTwinClock, 1000)
  setInterval(() => { renderTwinChart(); renderRadarTrend() }, 1800)
  window.addEventListener('resize', () => { renderTwinChart(); renderRadarTrend(); renderRadarDistribution(latestDashboardData?.categories || {}, latestDashboardData?.totalItems || 0) })

  function renderConversationHistory() {
    const host = $('#sidebar-conversations')
    host.innerHTML = state.conversations.length ? state.conversations.map(c => `<div class="sidebar-conversation"><button class="sidebar-conversation-title ${c.id === state.conversationId ? 'active' : ''}" data-conversation="${escapeHtml(c.id)}" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</button><button class="sidebar-conversation-delete" data-delete-conversation="${escapeHtml(c.id)}" aria-label="删除会话" title="删除会话">×</button></div>`).join('') : '<div class="sidebar-history-empty">还没有历史对话</div>'
  }
  async function loadConversationList() {
    try {
      const result = await api('/api/conversations')
      state.conversations = result.conversations || []
      renderConversationHistory()
      if (state.conversationId && !state.conversations.some(c => c.id === state.conversationId)) state.conversationId = null
    } catch (error) { toast(error.message) }
  }
  function renderMessages() {
    const stream = $('#chat-stream')
    if (!state.messages.length) {
      stream.innerHTML = chatWelcomeHtml
      bindSuggestions()
      return
    }
    stream.innerHTML = state.messages.map(message => {
      if (message.role === 'user') return `<article class="chat-message"><div class="message-label">你 · ${escapeHtml(dateText(message.createdAt))}</div><div class="bubble user">${escapeHtml(message.content)}</div></article>`
      const citations = (message.citations || []).map((citation, index) => {
        const type = citation.type || citation.ref_type || ''
        const demo = citation.isDemo ? '<small> · 演示数据</small>' : ''
        return `<button type="button" class="citation" data-citation="${index}" data-ref-type="${escapeHtml(type)}" data-ref-id="${escapeHtml(citation.refId || citation.ref_id || '')}" data-title="${escapeHtml(citation.title)}" data-url="${escapeHtml(citation.url || '')}"><strong>${index + 1}. ${escapeHtml(citation.title)}${demo}</strong>${escapeHtml(citation.excerpt || citation.body || '')}<small>${escapeHtml(citation.category || type || '平台资料')}</small></button>`
      }).join('')
      const modelName = message.model === 'sentiment-analysis' ? '舆情分析引擎' : ['llm', 'llm-deep'].includes(message.model) ? `${state.llmModelName}${message.model === 'llm-deep' ? ' · 深度思考' : ''}` : '本地资料检索'
      return `<article class="chat-message"><div class="message-label">${escapeHtml(modelName)} · ${escapeHtml(dateText(message.createdAt))}</div><div class="bubble assistant">${escapeHtml(message.content)}${citations ? `<div class="citations">${citations}</div>` : ''}</div></article>`
    }).join('')
    stream.scrollTop = stream.scrollHeight
  }
  async function openConversation(conversationId) {
    state.conversationId = conversationId
    try {
      const result = await api(`/api/conversations/${encodeURIComponent(conversationId)}/messages`)
      state.messages = result.messages || []
      renderConversationHistory(); renderMessages()
    } catch (error) { toast(error.message) }
  }
  async function createConversation() {
    try {
      const conversation = await api('/api/conversations', { method: 'POST', body: JSON.stringify({}) })
      state.conversations.unshift(conversation)
      state.conversationId = conversation.id
      state.messages = []
      renderConversationHistory(); renderMessages(); $('#chat-input').focus()
    } catch (error) { toast(error.message) }
  }
  function bindSuggestions() {
    $$('[data-question]', $('#chat-stream')).forEach(button => button.addEventListener('click', () => {
      $('#chat-input').value = button.dataset.question || button.textContent
      $('#chat-form').requestSubmit()
    }))
  }
  async function sendMessage(event) {
    event.preventDefault()
    const input = $('#chat-input'), question = input.value.trim()
    if (!question) return
    try {
      if (!state.conversationId) {
        const conversation = await api('/api/conversations', { method: 'POST', body: JSON.stringify({ title: question.slice(0, 36) }) })
        state.conversationId = conversation.id; state.conversations.unshift(conversation)
      }
      input.value = ''
      const temporary = { role: 'user', content: question, createdAt: new Date().toISOString() }
      state.messages.push(temporary); renderMessages()
      const plugins = $$('[data-chat-plugin]:checked').map(input => input.dataset.chatPlugin)
      const response = await api(`/api/conversations/${encodeURIComponent(state.conversationId)}/messages`, { method: 'POST', body: JSON.stringify({ content: question, model: state.model, deepThinking: state.deepThinking, contextPaths: state.contextPaths, plugins }) })
      state.messages.splice(state.messages.length - 1, 1, response.userMessage, response.assistantMessage)
      renderMessages(); await loadConversationList()
    } catch (error) { toast(error.message); state.messages = state.messages.filter(message => message.content); renderMessages() }
  }

  function renderItems(result) {
    const host = $('#radar-items')
    if (!result.items?.length) { state.radarItems = []; host.innerHTML = '<div class="empty">没有符合条件的信息。<br>可以调整关键词，或添加一个信息源。</div>'; return }
    state.radarItems = result.items
    host.innerHTML = result.items.map(item => {
      const tone = item.sentiment?.label === '偏正面' ? 'positive' : item.sentiment?.label === '偏负面' ? 'negative' : ''
      const summary = item.summary || item.body || '暂无摘要'
      return `<article class="radar-entry" id="radar-item-${escapeHtml(item.id)}" data-radar-entry="${escapeHtml(item.id)}" tabindex="0" aria-label="${escapeHtml(item.title)}，悬停查看概要，双击查看详情"><div class="radar-entry-heading"><h3>${escapeHtml(item.title)}</h3><span class="radar-entry-open-hint">双击查看详情</span></div><div class="radar-entry-tags">${categoryChip(item.category)}${itemOrigin(item)}</div><div class="radar-entry-summary"><strong>信息概要</strong><span>${escapeHtml(summary)}</span><div class="radar-entry-tags radar-entry-detail-tags"><span class="chip radar-source-chip">来源：${escapeHtml(item.sourceName || '未注明来源')}</span><span class="sentiment-label ${tone}">${escapeHtml(item.sentiment?.label || '待分析')}</span></div><div class="radar-entry-meta"><span>发布 ${escapeHtml(dateText(item.publishedAt))}</span><span>采集 ${escapeHtml(dateText(item.collectedAt))}</span></div><small>双击词条可查看正文并跳转原文</small></div></article>`
    }).join('')
    const pagination = $('#radar-pagination')
    pagination.innerHTML = `<button class="mini-btn" data-radar-page="${Math.max(1, result.page - 1)}" ${result.page <= 1 ? 'disabled' : ''}>← 上一页</button><span>第 ${result.page} / ${Math.max(1, result.pages)} 页 · 共 ${result.total} 条</span><button class="mini-btn" data-radar-page="${Math.min(result.pages || 1, result.page + 1)}" ${result.page >= result.pages ? 'disabled' : ''}>下一页 →</button>`
  }
  function openRadarDetail(itemId) {
    const item = state.radarItems.find(entry => String(entry.id) === String(itemId))
    if (!item) return
    $('#radar-detail-title').textContent = item.title || '情报详情'
    const originLabel = item.origin === 'demo' || item.isDemo ? '演示数据' : item.origin === 'source' ? '公开来源' : '手动录入'
    $('#radar-detail-source').textContent = `${item.sourceName || '未注明来源'} · ${originLabel}`
    $('#radar-detail-tags').innerHTML = `${categoryChip(item.category)}${itemOrigin(item)}${item.sentiment?.label ? `<span class="sentiment-label">${escapeHtml(item.sentiment.label)}</span>` : ''}`
    $('#radar-detail-summary').textContent = item.summary || '暂无摘要'
    $('#radar-detail-content').textContent = item.body || item.summary || '暂无正文'
    $('#radar-detail-times').textContent = `发布时间：${dateText(item.publishedAt)}　·　采集时间：${dateText(item.collectedAt)}`
    const link = $('#radar-detail-link')
    link.classList.add('hidden'); link.removeAttribute('href')
    try {
      const target = new URL(item.url)
      if (target.protocol === 'https:' || target.protocol === 'http:') { link.href = target.href; link.classList.remove('hidden') }
    } catch {}
    const dialog = $('#radar-detail-dialog')
    if (!dialog.open) dialog.showModal()
  }
  async function loadSentiment() {
    const host = $('#sentiment-overview')
    try {
      const report = await api('/api/radar/sentiment')
      const counts = report.counts || {}
      const legacy = report.legacySignals || {}
      const liveThemes = (report.themes || []).slice(0, 7).map(topic => `<span class="chip">当前：${escapeHtml(topic.name)} · ${Number(topic.count)}</span>`).join('')
      const historicThemes = (legacy.themes || []).map(topic => `<span class="chip demo">历史：${escapeHtml(topic.name)} · ${Number(topic.count)}</span>`).join('')
      host.innerHTML = `<div class="sentiment-overview"><div class="sentiment-stat"><span>当前非演示情报样本</span><strong>${Number(report.sampleCount || 0)}</strong></div><div class="sentiment-stat"><span>偏正面线索</span><strong>${Number(counts['偏正面'] || 0)}</strong></div><div class="sentiment-stat"><span>偏负面线索</span><strong>${Number(counts['偏负面'] || 0)}</strong></div><div class="sentiment-stat"><span>中性或未命中</span><strong>${Number(counts['中性/未命中'] || 0)}</strong></div></div><div class="sentiment-themes">${liveThemes}${historicThemes || '<span class="muted" style="font-size:11px">暂无历史样本主题</span>'}</div><div class="sentiment-caveat">${escapeHtml(report.method || '')}。${escapeHtml(report.caveat || '')} 历史样本来自 ${escapeHtml(legacy.sourcePath || '未接入')}，含 ${Number(legacy.commentRecords || 0)} 条可见评论记录；${escapeHtml(legacy.caveat || '')} 当前已保存情报 ${Number(report.totalItems || 0)} 条。</div>`
    } catch (error) { host.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>` }
  }
  async function searchRadarIndex() {
    const query = $('#radar-search').value.trim(), host = $('#radar-search-results')
    if (!query) { host.classList.add('hidden'); host.replaceChildren(); return }
    const scope = $('#radar-scope').value || 'all'
    host.classList.remove('hidden'); host.innerHTML = '<div class="loading">正在搜索已采集情报与本地资料…</div>'
    try {
      const result = await api(`/api/search?q=${encodeURIComponent(query)}&scope=${encodeURIComponent(scope)}`)
      host.innerHTML = result.results.length ? result.results.map(item => `<article class="unified-result"><button type="button" data-citation="${escapeHtml(item.id)}" data-ref-type="${escapeHtml(item.type)}" data-ref-id="${escapeHtml(item.refId)}" data-title="${escapeHtml(item.title)}">${escapeHtml(item.title)}${item.sentiment ? `<span class="sentiment-label">${escapeHtml(item.sentiment.label)}</span>` : ''}</button><small>${escapeHtml(item.category || '平台资料')} · ${item.isDemo ? '演示样本' : '已采集/本地文件'}${item.path ? ` · ${escapeHtml(item.path)}` : ''}<br>${escapeHtml(item.excerpt)}</small></article>`).join('') : '<div class="empty">没有匹配到已采集或本地资料。联网内容请先配置并刷新 RSS / JSON 信息源。</div>'
    } catch (error) { host.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>` }
  }
  async function loadRadar() {
    const host = $('#radar-items')
    host.innerHTML = '<div class="loading">正在读取信息…</div>'
    try {
      const params = new URLSearchParams({ page: String(state.radarPage), limit: '20', sort: state.radarSort })
      if (state.radarCategory) params.set('category', state.radarCategory)
      if (state.radarQuery) params.set('q', state.radarQuery)
      const result = await api(`/api/radar/items?${params}`)
      state.radarPages = result.pages || 1
      renderItems(result)
      if (state.selectedRadarItem) document.getElementById(`radar-item-${state.selectedRadarItem}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      await loadSources()
      await loadSentiment()
      loadShenglanStatus()
    } catch (error) { host.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>` }
  }
  let lastSourceSummary = '正在读取信息源状态…'
  function updateListenerLabel() {
    $('#radar-listener-state').textContent = `${state.shenglanConnected ? '声澜舆情后台已连接 · ' : ''}${lastSourceSummary}`
  }
  async function loadSources() {
    try {
      const result = await api('/api/radar/sources')
      const host = $('#source-list')
      const enabledCount = (result.sources || []).filter(source => source.enabled).length
      lastSourceSummary = enabledCount ? `${enabledCount} 个已启用来源 · 手动刷新与后台同步` : '尚无启用来源 · 可添加 RSS / JSON 后刷新'
      updateListenerLabel()
      if (!result.sources.length) { host.innerHTML = '<div class="empty">暂无已配置来源。<br>可以添加 RSS / Atom 或公开 JSON API；演示情报不代表真实信息。</div>'; return }
      host.innerHTML = result.sources.map(source => `<article class="source-item" data-source-id="${source.id}"><div class="source-item-top"><div><div class="source-name">${escapeHtml(source.name)} ${source.enabled ? '' : '<span class="chip">已停用</span>'}</div><div class="source-status">${escapeHtml(source.category)} · ${source.type.toUpperCase()}<br><a class="source-feed-link" href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${source.type === 'rss' ? '查看 RSS 原地址 ↗' : '查看接口地址 ↗'}</a><br>${source.lastFetchedAt ? `最近刷新 ${escapeHtml(dateText(source.lastFetchedAt))}` : '尚未刷新'}${source.lastStatus ? ` · ${escapeHtml(source.lastStatus)}` : ''}${source.lastError ? `<br><span style="color:#b43c4b">${escapeHtml(source.lastError)}</span>` : ''}</div></div></div><div class="source-actions"><button class="mini-btn" data-source-action="refresh">刷新</button><button class="mini-btn" data-source-action="edit">编辑</button><button class="mini-btn" data-source-action="toggle">${source.enabled ? '停用' : '启用'}</button><button class="mini-btn" data-source-action="delete" title="删除来源">删除</button></div></article>`).join('')
    } catch (error) { $('#radar-listener-state').textContent = '无法读取信息源状态'; $('#source-list').innerHTML = `<div class="error">${escapeHtml(error.message)}</div>` }
  }
  let shenglanStatusPromise = null
  let shenglanStatusAt = 0
  function renderShenglanStatus(data) {
    state.shenglanConnected = Boolean(data.connected)
    state.shenglanDyPaid = Boolean(data.backend?.channels?.dyPaid)
    updateListenerLabel()
    const badge = $('#shenglan-badge')
    badge.className = data.connected ? 'chip real' : 'chip demo'
    badge.textContent = data.connected ? '已连接后台' : '未连接'
    $('#shenglan-sub').textContent = data.connected
      ? `声澜 · 郑州舆情监测台 · ${data.baseUrl}`
      : `目标后台：${data.baseUrl} · ${data.error || '未连接'}`
    $('#shenglan-open').href = data.baseUrl || 'http://127.0.0.1:18737'
    $('#shenglan-start-btn').classList.toggle('hidden', Boolean(data.connected))
    const statusRow = $('#shenglan-status-row')
    const insights = $('#shenglan-insights')
    if (!data.connected) {
      statusRow.innerHTML = `<span class="muted" style="font-size:12px">声澜监控程序作为本机后台提供小红书、运营商官网、渠道报价等实时检索。未运行时，点击下方「启动本地后台」可在后台拉起（不弹出浏览器）。</span>`
      insights.innerHTML = ''
      return
    }
    const backend = data.backend || {}, channels = backend.channels || {}, counts = backend.counts || {}, bySource = counts.bySource || {}
    statusRow.innerHTML = [
      `<span class="stat-chip ${channels.xhsMcp ? 'ok' : 'off'}">小红书 MCP ${channels.xhsMcp ? '在线' : '离线'}</span>`,
      '<span class="stat-chip ok">运营商官网 可用</span>',
      '<span class="stat-chip ok">渠道报价 可用</span>',
      `<span class="stat-chip ${channels.dyPaid ? 'ok' : ''}">抖音付费接口 ${channels.dyPaid ? '已配置' : '未配置'}</span>`,
      `<span class="stat-chip">后台累计 ${Number(counts.total || 0)} 条</span>`,
      `<span class="stat-chip">小红书 ${Number(bySource['小红书'] || 0)} · 官网 ${Number(bySource['运营商官网'] || 0)} · 报价 ${Number(bySource['渠道报价'] || 0)} · 抖音 ${Number(bySource['抖音'] || 0)}</span>`,
    ].join('')
    const topics = (backend.stats?.topics || []).slice(0, 7).map(t => `<button type="button" class="shenglan-chip" data-shenglan-filter="${escapeHtml(t.name)}" title="筛选信息雷达中该主题的条目">${escapeHtml(t.name)} ${Number(t.count)}</button>`).join('')
    const words = (backend.stats?.keywords || []).slice(0, 10).map(k => `<button type="button" class="shenglan-chip kw" data-shenglan-filter="${escapeHtml(k.word)}" title="筛选信息雷达中该关键词的条目">${escapeHtml(k.word)} ${Number(k.count)}</button>`).join('')
    insights.innerHTML = `${topics ? `<div class="shenglan-chip-row"><span class="label">后台主题分布</span>${topics}</div>` : ''}${words ? `<div class="shenglan-chip-row"><span class="label">后台高频关键词</span>${words}</div>` : ''}`
  }
  async function loadShenglanStatus(force = false) {
    if (!$('#shenglan-panel')) return
    if (shenglanStatusPromise) return shenglanStatusPromise
    if (!force && Date.now() - shenglanStatusAt < 8000) return
    shenglanStatusPromise = (async () => {
      try {
        const data = await api('/api/radar/backend/status')
        shenglanStatusAt = Date.now()
        renderShenglanStatus(data)
      } catch (error) { renderShenglanStatus({ connected: false, error: error.message, baseUrl: 'http://127.0.0.1:18737' }) }
    })().finally(() => { shenglanStatusPromise = null })
    return shenglanStatusPromise
  }
  function showFreshCollectedView() {
    state.radarQuery = ''; state.radarPage = 1; state.radarCategory = ''; state.radarSort = 'collected'
    $('#radar-search').value = ''; $('#radar-sort').value = 'collected'
    $$('.filter-tab', $('#radar-tabs')).forEach(node => node.classList.toggle('active', !node.dataset.category))
  }
  async function runShenglanSearch(event) {
    event.preventDefault()
    const q = $('#shenglan-q').value.trim()
    if (!q || q.length > 60) { toast('请输入 1–60 个字符的关键词'); return }
    const sources = $$('input[name="src"]:checked', $('#shenglan-search-form')).map(node => node.value)
    if (!sources.length) { toast('请至少勾选一个监测来源'); return }
    const paid = sources.includes('dy')
    if (paid && !window.confirm('本次包含抖音 FeedMCP 付费搜索，一页费用上限 0.03 美元，无结果也可能收费。确认继续吗？')) return
    const searchBtn = $('#shenglan-search-btn'), syncBtn = $('#shenglan-sync-btn')
    searchBtn.disabled = true; syncBtn.disabled = true
    const oldText = searchBtn.textContent; searchBtn.textContent = '后台实时检索中…'
    const names = { xhs: '小红书', official: '运营商官网', ads: '渠道报价', dy: '抖音' }
    $('#shenglan-feedback').innerHTML = `正在通过声澜后台并行检索：${sources.map(s => names[s]).join('、')}。小红书实时检索通常需要 10–30 秒，结果会自动写入下方信息雷达列表。`
    try {
      const result = await api('/api/radar/backend/search', { method: 'POST', body: JSON.stringify({ q, sources, paid }) })
      const errorLines = Object.entries(result.errors || {}).map(([key, message]) => `<div style="color:#b5542d">${escapeHtml(names[key] || key)}：${escapeHtml(message)}</div>`).join('')
      const dyLink = (sources.includes('dy') || result.errors?.dy) && result.douyinUrl ? `<a href="${escapeHtml(result.douyinUrl)}" target="_blank" rel="noopener noreferrer">打开抖音站内搜索 ↗</a>` : ''
      $('#shenglan-feedback').innerHTML = `<div><strong>实时搜索完成：</strong>${escapeHtml(result.statusText || `入库 ${result.imported} 条`)}（本次已入库/更新 ${Number(result.imported)} 条）${dyLink}</div>${errorLines}`
      showFreshCollectedView()
      await loadRadar()
      await loadShenglanStatus(true)
      toast(`声澜后台检索完成，已入库 ${result.imported} 条`)
    } catch (error) {
      $('#shenglan-feedback').innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`
      toast(error.message)
    } finally { searchBtn.disabled = false; syncBtn.disabled = false; searchBtn.textContent = oldText }
  }
  async function syncShenglanFeed() {
    const searchBtn = $('#shenglan-search-btn'), syncBtn = $('#shenglan-sync-btn')
    searchBtn.disabled = true; syncBtn.disabled = true
    $('#shenglan-feedback').textContent = '正在从声澜后台同步已积累的监测数据…'
    try {
      const result = await api('/api/radar/backend/sync', { method: 'POST', body: '{}' })
      $('#shenglan-feedback').textContent = `同步完成：本次处理 ${result.count} 条（后台累计 ${result.total} 条），已加入信息雷达列表、站内索引与舆情分析。`
      await loadRadar()
      await loadShenglanStatus(true)
      toast(`已同步 ${result.count} 条声澜监测数据`)
    } catch (error) {
      $('#shenglan-feedback').innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`
      toast(error.message)
    } finally { searchBtn.disabled = false; syncBtn.disabled = false }
  }
  async function startShenglanBackend() {
    const button = $('#shenglan-start-btn')
    button.disabled = true
    const oldText = button.textContent; button.textContent = '正在启动…'
    try {
      await api('/api/radar/backend/start', { method: 'POST', body: '{}' })
      toast('声澜舆情后台已在本地后台启动')
      await loadShenglanStatus(true)
      await loadRadar()
    } catch (error) {
      $('#shenglan-feedback').innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`
      toast(error.message)
    } finally { button.disabled = false; button.textContent = oldText }
  }
  async function refreshSource(sourceId) {
    toast('正在刷新来源…')
    try {
      const result = await api(`/api/radar/sources/${sourceId}/refresh`, { method: 'POST', body: '{}' })
      if (result.status === 'ok') toast(`刷新完成，处理 ${result.count} 条内容`)
      else toast(`刷新失败：${result.error}`)
      await loadRadar(); await searchRadarIndex()
    } catch (error) { toast(error.message) }
  }
  async function refreshAll() {
    const button = $('#refresh-all'); button.disabled = true; button.textContent = '正在刷新…'
    try {
      const result = await api('/api/radar/refresh', { method: 'POST', body: '{}' })
      const failed = result.results.filter(r => r.status === 'error').length
      toast(failed ? `${failed} 个来源刷新失败，已有内容已保留` : `刷新完成，共处理 ${result.results.reduce((n, r) => n + r.count, 0)} 条内容`)
      await loadRadar(); await searchRadarIndex()
    } catch (error) { toast(error.message) }
    finally { button.disabled = false; button.textContent = '刷新已配置来源' }
  }
  async function loadModelOptions() {
    try {
      const { models, defaultModel } = await api('/api/models')
      const select = $('#chat-model')
      state.llmModelName = models.find(model => model.id === 'llm' && model.configured)?.name || '大模型（未连接）'
      select.innerHTML = models.map(model => `<option value="${escapeHtml(model.id)}" ${model.configured === false ? 'disabled' : ''}>${escapeHtml(model.name)}</option>`).join('')
      state.model = defaultModel || 'local-search'
      select.value = state.model
      updatePrivacyNote()
    } catch (error) { toast(error.message) }
  }
  function updatePrivacyNote() {
    const note = $('#context-privacy-note')
    if (note) note.textContent = state.model === 'llm' ? '已选文件会发送至模型服务' : '本地文件只用于本机检索'
  }
  async function openModelConfig() {
    try {
      const config = await api('/api/model-config')
      const form = $('#model-config-form')
      form.elements.provider.value = config.provider || 'openai-compatible'
      const defaults = { 'openai-compatible': 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com/v1', dashscope: 'https://dashscope.aliyuncs.com/compatible-mode/v1', ollama: 'http://127.0.0.1:11434/v1' }
      form.elements.baseUrl.value = config.baseUrl || defaults[form.elements.provider.value] || ''
      form.elements.model.value = config.model || ''
      form.elements.apiKey.value = ''
      $('#model-config-dialog').showModal()
    } catch (error) { toast(error.message) }
  }
  async function loadProfile() {
    try {
      const [profile, config] = await Promise.all([api('/api/profile'), api('/api/model-config')])
      const form = $('#profile-form')
      form.elements.account.value = profile.account || ''
      form.elements.password.value = ''
      $('#profile-password-state').textContent = profile.passwordSet ? '密码已设置 · 原文不可回显' : '尚未设置本机个人密码'
      $('#profile-model-name').textContent = config.configured ? config.model : '尚未连接大模型'
      const providers = { 'openai-compatible': 'OpenAI 兼容接口', deepseek: 'DeepSeek', dashscope: '阿里云百炼 / Qwen', ollama: 'Ollama 本地服务' }
      $('#profile-model-detail').textContent = config.configured ? `${providers[config.provider] || config.provider} · ${config.baseUrl}${config.apiKeySet ? ' · API Key 已保存' : ' · 本地无密钥'}` : '先填写接口地址、模型名称和 API Key，再执行连通性测试。'
    } catch (error) {
      $('#profile-password-state').textContent = error.message
      $('#profile-model-name').textContent = '无法读取设置'
      $('#profile-model-detail').textContent = error.message
    }
  }
  async function loadExternalSources() {
    const host = $('#external-source-list')
    if (!host) return
    host.innerHTML = '<div class="loading">正在读取已保存的网址…</div>'
    try {
      const { sources } = await api('/api/external-search/sources')
      host.innerHTML = sources.length ? sources.map(source => `<article class="external-source-item" data-external-source-id="${source.id}"><div><strong>${escapeHtml(source.host || source.url)}</strong><small>${escapeHtml(source.url)}</small><small>${source.enabled ? '已启用' : '已停用'}${source.lastCheckedAt ? ` · 最近检索 ${escapeHtml(dateText(source.lastCheckedAt))}` : ''}${source.lastStatus ? ` · ${escapeHtml(source.lastStatus)}` : ''}${source.lastError ? ` · ${escapeHtml(source.lastError)}` : ''}</small></div><div class="external-source-actions"><button type="button" class="mini-btn" data-external-action="toggle">${source.enabled ? '停用' : '启用'}</button><button type="button" class="mini-btn" data-external-action="delete">删除</button></div></article>`).join('') : '<div class="empty">还没有指定网址。添加公开搜索页或 API URL 后，可在新对话中选择“指定网址检索”。</div>'
    } catch (error) { host.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>` }
  }
  function renderExternalSearch(result) {
    const host = $('#external-test-results')
    const errors = (result.errors || []).map(item => `<div class="error">${escapeHtml(item.host || '指定网址')}: ${escapeHtml(item.error)}</div>`).join('')
    const results = (result.results || []).map(item => `<a class="external-result" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.sourceName || item.category || '外部来源')}${item.excerpt ? ` · ${escapeHtml(item.excerpt)}` : ''}</small></a>`).join('')
    host.innerHTML = `${results || (!errors ? '<div class="empty">没有检索到结果。</div>' : '')}${errors}`
  }
  async function runExternalSearch(event) {
    event.preventDefault()
    const form = event.currentTarget, button = form.querySelector('button[type="submit"]')
    const query = $('#external-test-query').value.trim(), oldText = button.textContent
    if (!query) { toast('请输入测试关键词'); return }
    button.disabled = true; button.textContent = '正在检索…'
    $('#external-test-results').innerHTML = '<div class="loading">正在查询已启用的网址…</div>'
    try { renderExternalSearch(await api('/api/external-search', { method: 'POST', body: JSON.stringify({ query }) })); await loadExternalSources() }
    catch (error) { $('#external-test-results').innerHTML = `<div class="error">${escapeHtml(error.message)}</div>` }
    finally { button.disabled = false; button.textContent = oldText }
  }
  async function checkLangBotCli(button) {
    const status = $('#cli-status'), output = $('#cli-status-output'), oldText = button.textContent
    button.disabled = true; button.textContent = '正在检查…'; status.textContent = '检查中'
    output.classList.add('hidden'); output.textContent = ''
    try {
      const result = await api('/api/integrations/langbot/check', { method: 'POST', body: '{}' })
      status.textContent = '已连接'; output.textContent = result.output || 'CLI 已返回状态，但没有额外输出。'; output.classList.remove('hidden')
    } catch (error) { status.textContent = '未连接'; output.textContent = error.message; output.classList.remove('hidden') }
    finally { button.disabled = false; button.textContent = oldText }
  }
  async function checkRuntime(button) {
    const status = $('#runtime-check-status'), oldText = button.textContent
    button.disabled = true; button.textContent = '检查中…'
    status.innerHTML = '<strong>正在检查本机服务</strong><span>读取数据库、模型配置和外部来源状态。</span>'
    try {
      const result = await api('/api/runtime/check')
      status.innerHTML = `<strong>本机服务正常 · ${escapeHtml(result.node)}</strong><span>SQLite：${escapeHtml(result.database)} · 模型：${result.modelConfigured ? '已配置' : '未配置'} · 指定网址：${Number(result.externalSources.enabled)} 个启用 / ${Number(result.externalSources.total)} 个 · 检查时间 ${escapeHtml(dateText(result.checkedAt))}</span>`
    } catch (error) { status.innerHTML = `<strong>检查失败</strong><span>${escapeHtml(error.message)}</span>` }
    finally { button.disabled = false; button.textContent = oldText }
  }
  function selectProfileTab(name) {
    $$('[data-profile-tab]').forEach(button => {
      const active = button.dataset.profileTab === name
      button.classList.toggle('active', active); button.setAttribute('aria-selected', String(active))
    })
    $$('[data-profile-panel]').forEach(panel => {
      const active = panel.dataset.profilePanel === name
      panel.classList.toggle('active', active); panel.hidden = !active
    })
    if (name === 'external') loadExternalSources()
  }
  async function testModelConnection(form, statusNode, button) {
    const oldText = button.textContent
    button.disabled = true; button.textContent = '正在测试…'
    statusNode.className = 'model-test-status'; statusNode.textContent = '正在向模型服务发送最小连接请求…'
    try {
      const values = form ? Object.fromEntries(new FormData(form).entries()) : {}
      const result = await api('/api/model-config/test', { method: 'POST', body: JSON.stringify(values) })
      statusNode.className = 'model-test-status success'; statusNode.textContent = `${result.message} · ${result.model}`
      if (!form) toast('模型服务连接成功')
      return true
    } catch (error) {
      statusNode.className = 'model-test-status error'; statusNode.textContent = error.message
      if (!form) toast(error.message)
      return false
    } finally { button.disabled = false; button.textContent = oldText }
  }
  function closeChatTools() {
    $('#chat-tool-menu').classList.remove('open')
    $('#chat-tools-toggle').setAttribute('aria-expanded', 'false')
  }
  function renderSelectedFiles() {
    $('#selected-files').innerHTML = state.contextPaths.map(file => `<span class="file-chip">▣ ${escapeHtml(file)}<button type="button" data-remove-file="${escapeHtml(file)}" aria-label="移除文件">×</button></span>`).join('')
  }
  async function loadWorkspaceTree(folder = '.') {
    const tree = $('#workspace-tree')
    tree.innerHTML = '<div class="loading">正在读取目录…</div>'
    try {
      const data = await api(`/api/workspace/tree?path=${encodeURIComponent(folder)}`)
      state.workspacePath = data.path || '.'
      tree.innerHTML = `<div class="tree-path">工作目录 / ${escapeHtml(data.path || '')}</div><button type="button" class="tree-entry" data-workspace-dir="${escapeHtml(data.path === '.' ? '.' : data.path.split('/').slice(0, -1).join('/') || '.')}">↰ 上一级</button>${data.entries.map(entry => `<button type="button" class="tree-entry" ${entry.type === 'directory' ? `data-workspace-dir="${escapeHtml(entry.path)}"` : `data-workspace-file="${escapeHtml(entry.path)}"`}>${entry.type === 'directory' ? '▸' : '▤'} ${escapeHtml(entry.name)}</button>`).join('') || '<div class="empty">此目录没有可浏览的文本文件。</div>'}`
    } catch (error) { tree.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>` }
  }
  async function previewWorkspaceFile(relativePath) {
    try {
      const file = await api(`/api/workspace/file?path=${encodeURIComponent(relativePath)}`)
      state.previewPath = file.path
      $('#workspace-preview-title').textContent = `${file.path} · ${Number(file.size).toLocaleString('zh-CN')} 字节`
      $('#workspace-preview').textContent = file.content.slice(0, 18000) + (file.content.length > 18000 ? '\n\n…预览到此为止，完整文件仍由本地服务读取。' : '')
      $('#attach-workspace-file').disabled = false
    } catch (error) { $('#workspace-preview-title').textContent = '无法预览'; $('#workspace-preview').textContent = error.message; $('#attach-workspace-file').disabled = true }
  }
  async function openWorkspacePicker(filePath = '') {
    const dialog = $('#workspace-picker-dialog')
    if (!dialog.open) dialog.showModal()
    $('#attach-workspace-file').disabled = true
    state.previewPath = ''
    if (filePath) {
      const parent = filePath.split('/').slice(0, -1).join('/') || '.'
      await loadWorkspaceTree(parent)
      await previewWorkspaceFile(filePath)
    } else await loadWorkspaceTree(state.workspacePath || '.')
  }
  async function loadActionHistory() {
    try {
      const { actions } = await api('/api/workspace/actions')
      $('#tool-action-history').innerHTML = actions.length ? actions.slice(0, 5).map(action => `<div><b>${action.kind === 'plan' ? '计划' : action.kind === 'goal' ? '目标' : '审核'}：</b>${escapeHtml(action.title)}${action.kind === 'review' ? `<small> · ${escapeHtml(action.status)}</small>` : ''}</div>`).join('') : '暂无计划、目标或审核记录。'
    } catch (error) { $('#tool-action-history').textContent = error.message }
  }
  async function runWorkspaceReview() {
    const feedback = $('#tool-feedback')
    feedback.textContent = '正在审核来源状态、演示数据标记和本地索引…'
    try {
      const result = await api('/api/workspace/review', { method: 'POST', body: '{}' })
      feedback.textContent = result.summary
      await loadActionHistory()
      toast('工作台审核完成，报告已保存')
    } catch (error) { feedback.textContent = error.message }
  }
  function showForm(panelId) {
    const panel = $(`#${panelId}`)
    panel.classList.toggle('hidden')
    if (!panel.classList.contains('hidden')) panel.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  async function submitSource(event) {
    event.preventDefault()
    const form = event.currentTarget, values = Object.fromEntries(new FormData(form).entries())
    const body = { name: values.name, category: values.category, type: values.type, url: values.url, fieldMap: { itemsPath: values.itemsPath, titlePath: values.titlePath, linkPath: values.linkPath, summaryPath: values.summaryPath, datePath: values.datePath } }
    try {
      const editing = form.dataset.editId
      await api(editing ? `/api/radar/sources/${editing}` : '/api/radar/sources', { method: editing ? 'PUT' : 'POST', body: JSON.stringify(body) })
      form.reset(); delete form.dataset.editId; $('h3', form).textContent = '添加 RSS / JSON 来源'; $('button[type=submit]', form).textContent = '保存来源';
      $$('.field-map', form).forEach(node => node.classList.add('hidden')); $('#source-form').classList.add('hidden'); toast(editing ? '信息源已更新' : '信息源已保存'); await loadSources()
    } catch (error) { toast(error.message) }
  }
  async function submitManual(event) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget).entries())
    const body = { title: values.title, category: values.category, sourceName: values.sourceName, url: values.url, publishedAt: values.publishedAt ? new Date(values.publishedAt).toISOString() : '', summary: values.summary, body: values.body }
    try {
      const item = await api('/api/radar/items', { method: 'POST', body: JSON.stringify(body) })
      event.currentTarget.reset(); $('#manual-panel').classList.add('hidden'); state.selectedRadarItem = item.id; state.radarPage = 1; toast('信息已保存并加入站内索引'); await loadRadar()
    } catch (error) { toast(error.message) }
  }
  async function sourceAction(event) {
    const button = event.target.closest('[data-source-action]')
    if (!button) return
    const article = button.closest('[data-source-id]'), sourceId = Number(article.dataset.sourceId)
    const action = button.dataset.sourceAction
    try {
      if (action === 'refresh') return await refreshSource(sourceId)
      if (action === 'edit') {
        const result = await api('/api/radar/sources')
        const source = result.sources.find(item => item.id === sourceId)
        if (!source) return
        const form = $('#source-form'); form.dataset.editId = source.id
        form.elements.name.value = source.name; form.elements.category.value = source.category; form.elements.type.value = source.type; form.elements.url.value = source.url
        for (const key of ['itemsPath', 'titlePath', 'linkPath', 'summaryPath', 'datePath']) form.elements[key].value = source.fieldMap?.[key] || ''
        $$('.field-map', form).forEach(node => node.classList.toggle('hidden', source.type !== 'json'))
        $('h3', form).textContent = '编辑信息源'; $('button[type=submit]', form).textContent = '更新来源'
        form.classList.remove('hidden'); form.scrollIntoView({ behavior: 'smooth', block: 'center' }); return
      }
      if (action === 'delete') {
        if (!confirm('删除此信息源？已采集的情报会保留。')) return
        await api(`/api/radar/sources/${sourceId}`, { method: 'DELETE' }); toast('信息源已删除'); await loadSources(); await loadDashboard(); return
      }
      const result = await api('/api/radar/sources')
      const source = result.sources.find(item => item.id === sourceId)
      if (!source) return
      await api(`/api/radar/sources/${sourceId}`, { method: 'PUT', body: JSON.stringify({ ...source, enabled: !source.enabled }) })
      toast(source.enabled ? '信息源已停用' : '信息源已启用'); await loadSources(); await loadDashboard()
    } catch (error) { toast(error.message) }
  }

  document.addEventListener('click', async event => {
    const addWorkspaceDocs = event.target.closest('[data-open-workspace-picker]')
    if (addWorkspaceDocs) { closeChatTools(); await openWorkspacePicker(); return }
    const configureModel = event.target.closest('[data-model-config-open]')
    if (configureModel) { closeChatTools(); await openModelConfig(); return }
    const workspaceDir = event.target.closest('[data-workspace-dir]')
    if (workspaceDir) { await loadWorkspaceTree(workspaceDir.dataset.workspaceDir || '.'); return }
    const workspaceFile = event.target.closest('[data-workspace-file]')
    if (workspaceFile) { await previewWorkspaceFile(workspaceFile.dataset.workspaceFile); return }
    const removeFile = event.target.closest('[data-remove-file]')
    if (removeFile) { state.contextPaths = state.contextPaths.filter(file => file !== removeFile.dataset.removeFile); renderSelectedFiles(); return }
    const closeDialog = event.target.closest('[data-close-dialog]')
    if (closeDialog) { $(`#${closeDialog.dataset.closeDialog}`).close(); return }
    const skill = event.target.closest('[data-chat-skill]')
    if (skill) {
      if (skill.dataset.chatSkill === 'workspace') { closeChatTools(); await openWorkspacePicker(); return }
      state.model = skill.dataset.chatSkill
      $('#chat-model').value = state.model
      $('#tool-feedback').textContent = `当前对话已切换到${state.model === 'sentiment-analysis' ? '舆情分析引擎' : '本地资料检索'}。`
      closeChatTools(); return
    }
    const command = event.target.closest('[data-chat-command]')
    if (command) {
      const action = command.dataset.chatCommand
      closeChatTools()
      if (action === 'side-chat') { navigate('chat'); await createConversation(); return }
      if (action === 'spec') {
        const request = $('#chat-input').value.trim()
        $('#chat-input').value = `${request ? `请把以下内容整理成清晰的功能需求规格，包含目标、范围、功能点和验收标准：\n${request}` : '请把我的想法整理成清晰的功能需求规格，包含目标、范围、功能点和验收标准。'}`
        $('#chat-input').focus(); navigate('chat'); return
      }
      if (action === 'browser') {
        const query = $('#chat-input').value.trim()
        navigate('radar')
        if (query) { state.radarQuery = query; state.radarPage = 1; $('#radar-search').value = query; loadRadar(); searchRadarIndex() }
        $('#radar-search').focus(); return
      }
    }
    const createAction = event.target.closest('[data-create-action]')
    if (createAction) {
      closeChatTools()
      const kind = createAction.dataset.createAction
      $('#workspace-action-form').elements.kind.value = kind
      $('#workspace-action-title').textContent = kind === 'plan' ? '新建计划' : '新建目标'
      $('#workspace-action-form').reset(); $('#workspace-action-form').elements.kind.value = kind
      $('#workspace-action-dialog').showModal(); return
    }
    const mapLayerButton = event.target.closest('[data-map-layer]')
    if (mapLayerButton) {
      window.YingxiaoMap?.selectLayer(mapLayerButton.dataset.mapLayer)
      syncDashboardMapLayers(); return
    }
    const seriesButton = event.target.closest('[data-twin-series]')
    if (seriesButton) {
      activeTwinSeries = seriesButton.dataset.twinSeries
      $$('.twin-series-switch button').forEach(button => button.classList.toggle('active', button === seriesButton))
      $('#twin-series-title').textContent = twinSeries[activeTwinSeries]?.title || '趋势'
      renderTwinChart(); return
    }
    const topicButton = event.target.closest('[data-twin-topic]')
    if (topicButton) {
      const topic = topicButton.dataset.twinTopic
      $$('.twin-topic-list button').forEach(button => button.classList.toggle('active', button === topicButton))
      $('#twin-active-topic').textContent = topic
      window.YingxiaoMap?.selectTopic(topic)
      syncDashboardMapLayers(); return
    }
    const pageButton = event.target.closest('[data-page]')
    if (pageButton) { closeChatTools(); navigate(pageButton.dataset.page); return }
    const goButton = event.target.closest('[data-go]')
    if (goButton) { navigate(goButton.dataset.go, { addSource: goButton.dataset.addSource === 'true' }); if (goButton.dataset.addSource === 'true') $('#source-form').classList.remove('hidden'); return }
    const conversation = event.target.closest('[data-conversation]')
    if (conversation) { navigate('chat'); await openConversation(conversation.dataset.conversation); return }
    const deleteConversation = event.target.closest('[data-delete-conversation]')
    if (deleteConversation) {
      const conversationId = deleteConversation.dataset.deleteConversation
      if (!confirm('删除此对话及其消息？此操作无法撤销。')) return
      try {
        await api(`/api/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE' })
        state.conversations = state.conversations.filter(item => item.id !== conversationId)
        if (state.conversationId === conversationId) { state.conversationId = null; state.messages = []; renderMessages() }
        renderConversationHistory(); toast('对话已删除')
      } catch (error) { toast(error.message) }
      return
    }
    const cite = event.target.closest('[data-citation]')
    if (cite) {
      const type = cite.dataset.refType, refId = cite.dataset.refId, title = cite.dataset.title
      if (type === 'map' || type === 'topic') {
        navigate('dashboard')
        if (type === 'map') requestAnimationFrame(() => window.YingxiaoMap?.navigateTo(title))
        else requestAnimationFrame(() => { window.YingxiaoMap?.selectTopic(title.replace(/\s*·\s*指标口径$/, '')); syncDashboardMapLayers() })
      } else if (type === 'local') {
        await openWorkspacePicker(refId)
      } else if (type === 'radar') {
        state.selectedRadarItem = Number(refId); state.radarQuery = title; $('#radar-search').value = title; state.radarPage = 1; navigate('radar')
      } else if (cite.dataset.url) window.open(cite.dataset.url, '_blank', 'noopener,noreferrer')
      return
    }
    const item = event.target.closest('[data-open-item]')
    if (item) {
      state.selectedRadarItem = Number(item.dataset.openItem)
      state.radarQuery = $('.radar-title', item)?.textContent || ''
      $('#radar-search').value = state.radarQuery
      state.radarPage = 1; navigate('radar'); return
    }
    const tab = event.target.closest('[data-category]')
    if (tab && tab.closest('#radar-tabs')) {
      state.radarCategory = tab.dataset.category; state.radarPage = 1
      $$('.filter-tab', $('#radar-tabs')).forEach(node => node.classList.toggle('active', node === tab)); loadRadar(); return
    }
    const pagination = event.target.closest('[data-radar-page]')
    if (pagination && !pagination.disabled) { state.radarPage = Number(pagination.dataset.radarPage); loadRadar(); return }
    const cancel = event.target.closest('[data-cancel-form]')
    if (cancel) {
      const panel = $(`#${cancel.dataset.cancelForm}`)
      panel.classList.add('hidden')
      if (panel.id === 'source-form') { panel.reset(); delete panel.dataset.editId; $('h3', panel).textContent = '添加 RSS / JSON 来源'; $('button[type=submit]', panel).textContent = '保存来源'; $$('.field-map', panel).forEach(node => node.classList.add('hidden')) }
      return
    }
    const citation = event.target.closest('.citation')
    if (citation) return
  })
  $('#radar-items').addEventListener('dblclick', event => {
    const entry = event.target.closest('[data-radar-entry]')
    if (entry) openRadarDetail(entry.dataset.radarEntry)
  })
  $('#radar-items').addEventListener('keydown', event => {
    const entry = event.target.closest('[data-radar-entry]')
    if (entry && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openRadarDetail(entry.dataset.radarEntry) }
  })

  $('#menu-toggle').addEventListener('click', () => document.body.classList.toggle('sidebar-open'))
  function updateSidePanelControls() {
    const layout = $('#twin-layout')
    const leftExpanded = !layout.classList.contains('left-collapsed')
    const rightExpanded = !layout.classList.contains('right-collapsed')
    const bothCollapsed = !leftExpanded && !rightExpanded
    const topToggle = $('#twin-focus-toggle')
    topToggle.setAttribute('aria-pressed', String(bothCollapsed))
    topToggle.textContent = bothCollapsed ? '展开左右面板' : '收起左右面板'
    const leftToggle = $('#toggle-left-panel'), rightToggle = $('#toggle-right-panel')
    leftToggle.setAttribute('aria-expanded', String(leftExpanded))
    leftToggle.setAttribute('aria-label', `${leftExpanded ? '收起' : '展开'}左侧面板`)
    leftToggle.title = `${leftExpanded ? '收起' : '展开'}左侧面板`
    leftToggle.querySelector('span').textContent = leftExpanded ? '‹' : '›'
    rightToggle.setAttribute('aria-expanded', String(rightExpanded))
    rightToggle.setAttribute('aria-label', `${rightExpanded ? '收起' : '展开'}右侧面板`)
    rightToggle.title = `${rightExpanded ? '收起' : '展开'}右侧面板`
    rightToggle.querySelector('span').textContent = rightExpanded ? '›' : '‹'
  }
  function refreshTwinLayout() {
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'))
      window.YingxiaoMap?.resize()
      renderTwinChart(); renderRadarTrend(); renderRadarDistribution(latestDashboardData?.categories || {}, latestDashboardData?.totalItems || 0)
    }, 360)
  }
  $('#twin-focus-toggle').addEventListener('click', () => {
    const layout = $('#twin-layout')
    const bothCollapsed = layout.classList.contains('left-collapsed') && layout.classList.contains('right-collapsed')
    layout.classList.toggle('left-collapsed', !bothCollapsed)
    layout.classList.toggle('right-collapsed', !bothCollapsed)
    updateSidePanelControls()
    refreshTwinLayout()
  })
  $$('[data-toggle-rail]').forEach(button => button.addEventListener('click', () => {
    $('#twin-layout').classList.toggle(`${button.dataset.toggleRail}-collapsed`)
    updateSidePanelControls()
    refreshTwinLayout()
  }))
  updateSidePanelControls()
  $('#twin-map-search-form').addEventListener('submit', event => {
    event.preventDefault()
    const query = $('#twin-map-search-input').value.trim()
    if (!query) return
    if (!window.YingxiaoMap?.navigateTo(query)) toast('没有找到匹配的地图地点')
    syncDashboardMapLayers()
  })
  $('#new-chat').addEventListener('click', createConversation)
  $('#chat-form').addEventListener('submit', sendMessage)
  $('#chat-input').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('#chat-form').requestSubmit() } })
  $('#chat-model').addEventListener('change', event => { state.model = event.target.value; updatePrivacyNote() })
  $('#deep-thinking-toggle').addEventListener('change', event => { state.deepThinking = event.target.checked })
  $('#open-workspace-picker').addEventListener('click', () => openWorkspacePicker())
  $$('[data-tool-section]').forEach(button => button.addEventListener('click', () => {
    const section = button.dataset.toolSection
    $$('[data-tool-section]').forEach(item => item.classList.toggle('active', item === button))
    $$('[data-tool-panel]').forEach(panel => panel.classList.toggle('active', panel.dataset.toolPanel === section))
  }))
  $('#chat-tools-toggle').addEventListener('click', () => {
    const menu = $('#chat-tool-menu'), open = !menu.classList.contains('open')
    menu.classList.toggle('open', open)
    $('#chat-tools-toggle').setAttribute('aria-expanded', String(open))
    if (open) loadActionHistory()
  })
  document.addEventListener('pointerdown', event => { if (!$('#chat-tool-menu').contains(event.target)) closeChatTools() })
  $('#model-config-form').elements.provider.addEventListener('change', event => {
    const defaults = { 'openai-compatible': 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com/v1', dashscope: 'https://dashscope.aliyuncs.com/compatible-mode/v1', ollama: 'http://127.0.0.1:11434/v1' }
    $('#model-config-form').elements.baseUrl.value = defaults[event.target.value] || ''
  })
  $('#model-config-form').addEventListener('submit', async event => {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget).entries())
    try {
      const config = await api('/api/model-config', { method: 'POST', body: JSON.stringify(values) })
      state.llmModelName = config.model
      await loadModelOptions()
      state.model = 'llm'; $('#chat-model').value = 'llm'
      updatePrivacyNote()
      $('#model-config-dialog').close()
      await loadProfile()
      toast(`已启用大模型：${config.model}`)
    } catch (error) { toast(error.message) }
  })
  $('#test-model-config').addEventListener('click', event => testModelConnection($('#model-config-form'), $('#model-test-status'), event.currentTarget))
  $('#test-saved-model').addEventListener('click', event => testModelConnection(null, $('#profile-model-test-status'), event.currentTarget))
  $$('[data-profile-tab]').forEach(button => button.addEventListener('click', () => selectProfileTab(button.dataset.profileTab)))
  $('#profile-form').addEventListener('submit', async event => {
    event.preventDefault()
    const form = event.currentTarget
    const values = Object.fromEntries(new FormData(form).entries())
    try {
      const profile = await api('/api/profile', { method: 'POST', body: JSON.stringify(values) })
      form.elements.password.value = ''
      $('#profile-password-state').textContent = profile.passwordSet ? '密码已设置 · 原文不可回显' : '尚未设置本机个人密码'
      toast('个人资料已保存')
    } catch (error) { toast(error.message) }
  })
  $('#external-url-form').addEventListener('submit', async event => {
    event.preventDefault()
    const form = event.currentTarget, values = Object.fromEntries(new FormData(form).entries())
    try {
      await api('/api/external-search/sources', { method: 'POST', body: JSON.stringify(values) })
      form.reset(); await loadExternalSources(); toast('已添加指定网址')
    } catch (error) { toast(error.message) }
  })
  $('#external-source-list').addEventListener('click', async event => {
    const button = event.target.closest('[data-external-action]')
    if (!button) return
    const card = button.closest('[data-external-source-id]'), sourceId = card?.dataset.externalSourceId
    if (!sourceId) return
    try {
      if (button.dataset.externalAction === 'toggle') {
        const source = (await api('/api/external-search/sources')).sources.find(item => String(item.id) === sourceId)
        if (!source) return
        await api(`/api/external-search/sources/${sourceId}`, { method: 'PUT', body: JSON.stringify({ enabled: !source.enabled }) })
        toast(source.enabled ? '已停用指定网址' : '已启用指定网址')
      } else if (button.dataset.externalAction === 'delete') {
        if (!window.confirm('删除这个指定网址？')) return
        await api(`/api/external-search/sources/${sourceId}`, { method: 'DELETE' }); toast('已删除指定网址')
      }
      await loadExternalSources()
    } catch (error) { toast(error.message) }
  })
  $('#external-search-test').addEventListener('submit', runExternalSearch)
  $('#check-cli').addEventListener('click', event => checkLangBotCli(event.currentTarget))
  $('#check-runtime').addEventListener('click', event => checkRuntime(event.currentTarget))
  $('#attach-workspace-file').addEventListener('click', () => {
    if (!state.previewPath) return
    if (!state.contextPaths.includes(state.previewPath)) state.contextPaths.push(state.previewPath)
    renderSelectedFiles(); $('#workspace-picker-dialog').close(); toast('已加入本地检索资料')
  })
  $('#workspace-action-form').addEventListener('submit', async event => {
    event.preventDefault()
    const form = event.currentTarget, values = Object.fromEntries(new FormData(form))
    try { await api('/api/workspace/actions', { method: 'POST', body: JSON.stringify(values) }); $('#workspace-action-dialog').close(); form.reset(); await loadActionHistory(); $('#tool-feedback').textContent = `${values.kind === 'plan' ? '计划' : '目标'}已保存到本地数据库。`; toast('已保存') }
    catch (error) { toast(error.message) }
  })
  $('#run-workspace-review').addEventListener('click', () => { closeChatTools(); runWorkspaceReview() })
  $$('[data-chat-plugin]').forEach(input => input.addEventListener('change', () => { const selected = $$('[data-chat-plugin]:checked').map(node => node.parentElement.textContent.trim()); $('#tool-feedback').textContent = selected.length ? `已启用：${selected.join('、')}。检索范围会随本条消息提交。` : '未选插件时搜索全部已索引资料。' }))
  $('#radar-search').addEventListener('input', event => { clearTimeout(loadRadar.searchTimer); loadRadar.searchTimer = setTimeout(() => { state.radarQuery = event.target.value.trim(); state.radarPage = 1; loadRadar(); searchRadarIndex() }, 240) })
  $('#radar-search-run').addEventListener('click', searchRadarIndex)
  $('#radar-scope').addEventListener('change', () => { if ($('#radar-search').value.trim()) searchRadarIndex() })
  $('#radar-sort').addEventListener('change', event => { state.radarSort = event.target.value; state.radarPage = 1; loadRadar() })
  $('#toggle-manual').addEventListener('click', () => showForm('manual-panel'))
  $('#toggle-source').addEventListener('click', () => showForm('source-form'))
  $('#refresh-all').addEventListener('click', refreshAll)
  async function openShenglanApp() {
    const fallback = 'http://127.0.0.1:18737'
    const opened = window.open(fallback, '_blank')
    if (opened) { try { opened.opener = null } catch {} }
    try {
      const status = await api('/api/radar/backend/status')
      const targetUrl = `${status.baseUrl || fallback}/`
      if (!status.connected) {
        toast('正在后台启动声澜舆情监控服务…')
        await api('/api/radar/backend/start', { method: 'POST', body: '{}' })
        await loadShenglanStatus(true)
      }
      if (opened) { try { opened.location.href = targetUrl } catch {} }
      if (status.connected) toast('已打开声澜舆情监控台')
    } catch (error) {
      toast(`已打开页面，但声澜后台启动未完成：${error.message}`)
    }
  }
  $('#sidebar-shenglan-open').addEventListener('click', openShenglanApp)
  $('#shenglan-open').addEventListener('click', event => { event.preventDefault(); openShenglanApp() })
  $('#shenglan-search-form').addEventListener('submit', runShenglanSearch)
  $('#shenglan-sync-btn').addEventListener('click', syncShenglanFeed)
  $('#shenglan-start-btn').addEventListener('click', startShenglanBackend)
  $('#shenglan-dy').addEventListener('change', event => {
    if (event.target.checked && !state.shenglanDyPaid) {
      event.target.checked = false
      toast('抖音付费接口未配置（FEEDMCP_API_KEY），未勾选。可点「打开声澜控制台」跳转抖音站内搜索。')
    }
  })
  $('#shenglan-insights').addEventListener('click', event => {
    const chip = event.target.closest('[data-shenglan-filter]')
    if (!chip) return
    const keyword = chip.dataset.shenglanFilter
    state.radarQuery = keyword; $('#radar-search').value = keyword; state.radarPage = 1; state.radarCategory = ''
    $$('.filter-tab', $('#radar-tabs')).forEach(node => node.classList.toggle('active', !node.dataset.category))
    loadRadar()
  })
  $('#source-form').addEventListener('submit', submitSource)
  $('#manual-form').addEventListener('submit', submitManual)
  $('#source-list').addEventListener('click', sourceAction)
  loadModelOptions()
  loadConversationList()
  renderSelectedFiles()
  const itemsPathInput = document.createElement('input')
  itemsPathInput.name = 'itemsPath'
  itemsPathInput.placeholder = '数组字段路径，默认 items 或顶层数组'
  $('.field-map', $('#source-form')).prepend(itemsPathInput)
  $('#source-form select[name=type]').addEventListener('change', event => $$('.field-map', $('#source-form')).forEach(node => node.classList.toggle('hidden', event.target.value !== 'json')))
  window.addEventListener('hashchange', () => navigate(location.hash.slice(1)))
  const todayLabel = $('#today-label')
  if (todayLabel) todayLabel.textContent = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })
  bindSuggestions()
  const initialPage = ['dashboard', 'chat', 'radar', 'profile', 'map'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'dashboard'
  navigate(initialPage)
})()
