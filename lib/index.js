// DSH 插件宿主入口：/mail 路由 + 定时整理 + IMAP 抓取 + AI 整理 + 落库。
// 与独立 Web 服务共享 lib/shared.js、lib/db.js、lib/imap.js、lib/mime.js、lib/analyze.js。

import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

import { Store, STATUSES, todayString } from './db.js'
import { ImapConnection, ImapError } from './imap.js'
import { parseMessage, parseHeaders, decodeWords } from './mime.js'
import { analyzeMail } from './analyze.js'
import { normalizeSubject } from './sync-policy.js'
import {
  nowIso,
  safeIsoDate,
  shortDate,
  summarizeSubject,
  customerOf,
  addressOf,
  atTime,
  statusLabel,
  sourceLabel,
  saveUploadFile,
  removeStoredFiles,
  clearFilesDirectory,
  streamAttachmentFile,
  caseMarkdown,
  sendJson,
  sendDownload,
  readJson,
} from './shared.js'

const DATA_DIR =
  process.env.DSH_MAIL_DIR ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'dsh-mail-cases')
const DB_FILE = path.join(DATA_DIR, 'cases.db')
const FILES_DIR = path.join(DATA_DIR, 'files')
const MAX_PER_RUN = 60
const ANALYZE_PER_RUN = 30
const FIRST_RUN_DAYS = 7
const MANUAL_LOOKBACK_HOURS = 26

const state = {
  store: null,
  openError: null,
  running: false,
  run: null,
  ctx: null,
}

export const name = 'mail-cases'
export const inject = ['webServer']

function log (...args) {
  console.log('[mail-cases]', ...args)
}

function computeWindow (account, mode, now, forceDays) {
  if (forceDays > 0) return { from: new Date(now.getTime() - forceDays * 86400000), to: now }
  const last = account.lastRunAt ? new Date(account.lastRunAt) : null
  const floor = new Date(now.getTime() - Math.max(1, Number(account.syncDays) || 30) * 86400000)

  if (mode === 'scheduled') {
    const anchor = atTime(now, account.scheduleTime)
    let from = new Date(anchor.getTime() - 86400000)
    if (last && last < from) from = last
    if (from < floor) from = floor
    return { from, to: now }
  }
  if (!last) {
    const days = Math.min(FIRST_RUN_DAYS, Math.max(1, Number(account.syncDays) || 30))
    return { from: new Date(now.getTime() - days * 86400000), to: now }
  }
  const lookback = new Date(now.getTime() - MANUAL_LOOKBACK_HOURS * 3600000)
  let from = last < lookback ? last : lookback
  if (from < floor) from = floor
  return { from, to: now }
}

// ---------- 模型 ----------

function resolveRoute (ctx) {
  try {
    const service = ctx && ctx.get ? ctx.get('agentDefaultModel') : null
    if (!service || typeof service.currentSelection !== 'function') return null
    const selection = service.currentSelection()
    if (selection && typeof selection === 'object') {
      const provider = selection.provider || selection.providerId
      const model = selection.model || selection.modelId
      if (provider && model) return { provider: String(provider), model: String(model) }
    }
  } catch (err) {
    log('取默认模型失败：', err && err.message)
  }
  return null
}

function getLlm (ctx) {
  try {
    return ctx && ctx.get ? ctx.get('llm') : null
  } catch {
    return null
  }
}

async function analyzeOne (messageId, ctx, options = {}) {
  const store = state.store
  const mail = store.messageForAnalysis(messageId)
  if (!mail) return { ok: false, error: '邮件不存在' }
  if (!store.claimAnalysis(messageId, { force: !!options.force })) {
    return { ok: false, skipped: true, error: '正在分析或已完成' }
  }

  const llm = getLlm(ctx)
  const route = resolveRoute(ctx)
  if (!llm) {
    store.setAnalysisState(messageId, 'failed', '模型服务不可用')
    return { ok: false, error: '模型服务不可用' }
  }
  if (!route) {
    store.setAnalysisState(messageId, 'failed', '没有可用的默认模型')
    return { ok: false, error: '没有可用的默认模型' }
  }

  try {
    const caseRow = mail.caseId ? store.getCase(mail.caseId, true) : null
    const priorSummary = options.priorSummary ?? (caseRow && caseRow.summary ? caseRow.summary : '')
    const result = await analyzeMail(llm, route, mail, { priorSummary })
    store.updateMessageAnalysis(messageId, { ...result, state: 'done' })
    if (mail.caseId) {
      if (options.setTitle !== false && result.title) {
        const stamp = new Date(mail.receivedAt || Date.now())
        store.setCaseTitle(mail.caseId, shortDate(stamp) + ' ' + summarizeSubject(result.title, 26))
      }
      store.recomputeCase(mail.caseId)
    }
    return { ok: true }
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    store.setAnalysisState(messageId, 'failed', message)
    if (mail.caseId) store.recomputeCase(mail.caseId)
    return { ok: false, error: message }
  }
}

// ---------- 整理 ----------

async function runOnce (mode = 'manual', options = {}) {
  if (state.running) return { ok: false, error: '正在整理中，请稍等' }
  const store = state.store
  const ctx = state.ctx
  if (!store) return { ok: false, error: '数据库不可用：' + (state.openError ? state.openError.message : '未知原因') }

  const account = store.getAccount()
  if (!account || !account.email) return { ok: false, error: '还没有配置邮箱账号' }
  if (!account.authCode) return { ok: false, error: '还没有填写客户端授权码' }

  state.running = true
  const run = {
    mode,
    startedAt: nowIso(),
    finishedAt: '',
    phase: '准备',
    created: 0,
    merged: 0,
    skipped: 0,
    total: 0,
    steps: 0,
    done: 0,
    current: '',
    caseId: 0,
    analyzed: 0,
    analyzeFailed: 0,
    error: '',
    window: null,
  }
  state.run = run

  const now = new Date()
  const forceDays = Math.max(0, Math.min(365, Number(options.days) || 0))
  const window = computeWindow(account, mode, now, forceDays)
  run.window = { from: window.from.toISOString(), to: window.to.toISOString() }
  run.mode = forceDays > 0 ? 'catchup' : mode

  let conn = null
  const toAnalyzeIds = []
  try {
    run.phase = '连接邮箱'
    conn = new ImapConnection({ host: account.imapHost, port: Number(account.imapPort) || 993 })
    await conn.connect()
    run.phase = '登录'
    await conn.identify()
    await conn.login(account.email, account.authCode)
    run.phase = '打开收件箱'
    const box = await conn.select('INBOX')

    const sameUidValidity = String(account.uidValidity || '') === String(box.uidValidity || '')
    const knownUids = sameUidValidity ? store.knownUids('INBOX', box.uidValidity) : new Set()
    const knownIds = store.knownMessageIds()

    run.phase = '搜索邮件'
    const uids = await conn.searchSince(new Date(window.from.getTime() - 86400000), { unseen: false })

    run.phase = '读取邮件头'
    const headers = uids.length ? await conn.fetchHeaders(uids) : []
    const inWindow = headers.filter((h) => h.receivedAt >= window.from && h.receivedAt < window.to)

    const unreadOnly = Number(account.unreadOnly) === 1
    const candidates = []
    for (const header of inWindow) {
      if (knownUids.has(header.uid)) {
        run.skipped++
        continue
      }
      const head = parseHeaders(header.rawHeaders ? header.rawHeaders.toString('utf8') : '')
      const messageId = String(head['message-id'] || '').trim().replace(/^<|>$/g, '')
      if (messageId && knownIds.has(messageId.toLowerCase())) {
        run.skipped++
        continue
      }
      const senderAddr = addressOf(head.from)
      const seen = (header.flags || []).some((flag) => flag.toLowerCase() === '\\seen')
      if (unreadOnly && seen) {
        const subject = decodeWords(String(head.subject || ''))
        const threadKey = normalizeSubject(subject)
        let known = null
        for (const ref of [head['in-reply-to'], ...(String(head.references || '').split(/\s+/))]) {
          const clean = String(ref || '').trim().replace(/^<|>$/g, '')
          if (!clean) continue
          const hit = store.findByMessageId(clean)
          if (hit) {
            known = hit
            break
          }
        }
        if (!known && threadKey) known = store.findOpenCaseByThread(threadKey, senderAddr)
        if (!known) {
          run.skipped++
          continue
        }
      }
      candidates.push({ ...header, messageId, head, seen })
    }

    candidates.sort((a, b) => a.receivedAt - b.receivedAt)
    run.total = candidates.length
    const limited = candidates.slice(0, MAX_PER_RUN)
    run.steps = limited.length

    for (const candidate of limited) {
      run.done = run.created + run.merged
      run.phase = '读取第 ' + (run.done + 1) + '/' + limited.length + ' 封'
      const raw = await conn.fetchBody(candidate.uid)
      const parsed = parseMessage(raw)
      const receivedAt = candidate.receivedAt
      const subject = parsed.subject || String((candidate.head && candidate.head.subject) || '').trim()
      const threadKey = normalizeSubject(subject)

      let caseRow = null
      for (const ref of [parsed.inReplyTo, ...(parsed.references || [])].filter(Boolean)) {
        const hit = store.findByMessageId(ref)
        if (hit && hit.caseId) {
          caseRow = store.getCase(hit.caseId)
          if (caseRow) break
        }
      }
      if (!caseRow) caseRow = store.findOpenCaseByThread(threadKey, parsed.fromAddr)

      const baseMessage = {
        mailbox: 'INBOX',
        uid: candidate.uid,
        uidValidity: box.uidValidity,
        messageId: parsed.messageId || candidate.messageId,
        subject,
        fromName: parsed.fromName,
        fromAddr: parsed.fromAddr,
        toAddrs: parsed.toAddrs,
        ccAddrs: parsed.ccAddrs,
        receivedAt: receivedAt.toISOString(),
        size: candidate.size,
        bodyText: parsed.bodyText,
        hasAttachments: parsed.hasAttachments,
        attachNames: parsed.attachments.map((a) => a.name),
      }

      let targetCaseId = caseRow ? caseRow.id : 0
      let insertedMessageId = 0

      store.tx(() => {
        if (caseRow) {
          insertedMessageId = store.insertMessage({ ...baseMessage, caseId: caseRow.id })
          if (!insertedMessageId) return
          store.touchCase(caseRow.id, { activityAt: receivedAt.toISOString(), addMessages: 1 })
          const manualAt = store.latestManualAt(caseRow.id)
          const late = !!candidate.seen && (forceDays > 0 || (!!manualAt && receivedAt.toISOString() < manualAt))
          const reopened = late ? null : store.reopenOnReply(caseRow.id)
          store.addRecord(caseRow.id, {
            kind: 'email',
            at: receivedAt.toISOString(),
            status: reopened ? 'todo' : caseRow.status,
            action: late
              ? '补录邮件（' + shortDate(receivedAt) + ' 收到）：' + summarizeSubject(subject, 60)
              : '收到同一事项的新邮件：' + summarizeSubject(subject, 60),
            detail: parsed.fromAddr ? '来自 ' + parsed.fromAddr : '',
          })
          if (reopened) {
            store.addRecord(caseRow.id, {
              kind: 'status',
              at: receivedAt.toISOString(),
              status: 'todo',
              action: '自动改回「未开始」',
              detail: '客户回了新邮件，原来是「' + (reopened.from === 'waiting' ? '等待客户' : '已完成') + '」',
            })
            run.reopened = (run.reopened || 0) + 1
          }
          run.merged++
        } else {
          const title = shortDate(receivedAt) + ' ' + summarizeSubject(subject)
          const customer = customerOf(parsed.fromName, parsed.fromAddr)
          targetCaseId = store.createCase({
            title,
            threadKey,
            customer,
            fromAddrs: parsed.fromAddr,
            status: 'todo',
            primaryDate: todayString(receivedAt),
            lastActivityAt: receivedAt.toISOString(),
            messageCount: 1,
            searchText: [title, customer, parsed.fromAddr, subject, (parsed.bodyText || '').slice(0, 4000)].join(' '),
          })
          insertedMessageId = store.insertMessage({ ...baseMessage, caseId: targetCaseId })
          store.addRecord(targetCaseId, {
            kind: 'email',
            at: receivedAt.toISOString(),
            status: 'todo',
            action: '收到邮件：' + summarizeSubject(subject, 60),
            detail: parsed.fromAddr ? '来自 ' + parsed.fromAddr : '',
          })
          run.created++
        }
      })

      if (insertedMessageId && toAnalyzeIds.length < ANALYZE_PER_RUN) toAnalyzeIds.push(insertedMessageId)
      run.current = summarizeSubject(subject, 30)
      run.caseId = targetCaseId
      run.done = run.created + run.merged
    }

    store.saveAccount({ uidValidity: String(box.uidValidity || '') })
    await conn.logout()
    conn = null

    // Stage 2：释放 IMAP 连接后再集中调用模型分析
    const leftovers = store.pendingMessages(5).map((r) => r.id)
    const queue = Array.from(new Set([...toAnalyzeIds, ...leftovers])).slice(0, ANALYZE_PER_RUN + 5)
    for (let i = 0; i < queue.length; i++) {
      run.phase = '翻译第 ' + (i + 1) + '/' + queue.length + ' 封'
      const result = await analyzeOne(queue[i], ctx)
      if (result.ok) run.analyzed++
      else if (!result.skipped) run.analyzeFailed++
    }

    run.finishedAt = nowIso()
    run.phase = '完成'
    const summaryText =
      '新 ' + run.created +
      ' · 合并 ' + run.merged +
      ' · 跳过 ' + run.skipped +
      (run.reopened ? ' · 重开 ' + run.reopened : '') +
      (run.analyzed ? ' · 已译 ' + run.analyzed : '') +
      (run.analyzeFailed ? ' · 翻译失败 ' + run.analyzeFailed : '') +
      (candidates.length > limited.length ? ' · 余 ' + (candidates.length - limited.length) : '')
    store.markRun({ at: run.finishedAt, result: summaryText })
    log('整理完成', summaryText)
    return { ok: true, run }
  } catch (err) {
    const message = err instanceof ImapError ? err.message : err && err.message ? err.message : String(err)
    run.error = message
    run.finishedAt = nowIso()
    run.phase = '失败'
    if (store) store.markFailure({ at: run.finishedAt, error: message })
    log('整理失败：', message)
    return { ok: false, error: message, run }
  } finally {
    if (conn) conn.close()
    state.running = false
  }
}

// ---------- 定时 ----------

function tick () {
  const store = state.store
  if (!store || state.running) return
  const account = store.getAccount()
  if (!account || !account.email || !account.authCode) return
  const now = new Date()
  const anchor = atTime(now, account.scheduleTime)
  if (now < anchor) return
  const last = account.lastRunAt ? new Date(account.lastRunAt) : null
  if (last && last >= anchor) return
  runOnce(last ? 'scheduled' : 'initial').catch((err) => log('定时任务异常：', err && err.message))
}

function storageInfo () {
  return {
    file: DB_FILE,
    ok: !!state.store,
    error: !state.store && state.openError ? state.openError.message : '',
  }
}

function summaryPayload () {
  const store = state.store
  const account = store ? store.getAccount() : null
  return {
    ok: true,
    configured: !!(account && account.email && account.authCode),
    email: account ? account.email : '',
    scheduleTime: account ? account.scheduleTime : '08:30',
    unreadOnly: account ? Number(account.unreadOnly) === 1 : true,
    lastRunAt: account ? account.lastRunAt || '' : '',
    lastResult: account ? account.lastResult || '' : '',
    lastError: account ? account.lastError || '' : '',
    running: state.running,
    run: state.run,
    counts: store ? store.counts() : { open: 0, active: 0, waiting: 0, done: 0, doneRecent: 0, deleted: 0, today: 0 },
    storage: storageInfo(),
    version: '0.9.1',
  }
}

// ---------- HTTP ----------

async function handle (req, res) {
  const url = new URL(req.url || '/', 'http://localhost')
  const route = url.pathname.replace(/^\/mail/, '') || '/'
  const method = (req.method || 'GET').toUpperCase()
  const store = state.store
  const ctx = state.ctx

  try {
    if (route === '/diag' && method === 'GET') {
      let selectionRaw = ''
      try {
        const service = ctx && ctx.get ? ctx.get('agentDefaultModel') : null
        if (service && typeof service.currentSelection === 'function') selectionRaw = JSON.stringify(service.currentSelection())
      } catch (err) {
        selectionRaw = 'ERR ' + (err && err.message)
      }
      return sendJson(res, 200, {
        ok: true,
        node: process.versions.node,
        electron: process.versions.electron || '',
        dataDir: DATA_DIR,
        dbFile: DB_FILE,
        storage: storageInfo(),
        hasLlm: !!getLlm(ctx),
        modelSelection: selectionRaw,
        route: resolveRoute(ctx),
      })
    }

    if (route === '/summary' && method === 'GET') return sendJson(res, 200, summaryPayload())

    if (route === '/selftest-llm' && method === 'POST') {
      const llm = getLlm(ctx)
      const routeInfo = resolveRoute(ctx)
      if (!llm) return sendJson(res, 200, { ok: false, error: '模型服务不可用' })
      if (!routeInfo) return sendJson(res, 200, { ok: false, error: '没有可用的默认模型' })
      try {
        const result = await analyzeMail(
          llm,
          routeInfo,
          {
            subject: 'Quotation request',
            fromName: 'Test Buyer',
            fromAddr: 'buyer@example.com',
            receivedAt: nowIso(),
            bodyText: 'Hi, please send your quotation for 2000pcs by this Friday. We also need the CE certificate.',
            attachNames: [],
          },
          { maxTokens: 1500, timeoutMs: 90000 },
        )
        return sendJson(res, 200, { ok: true, route: routeInfo, result })
      } catch (err) {
        return sendJson(res, 200, { ok: false, error: err && err.message ? err.message : String(err) })
      }
    }

    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })

    if (route === '/probe' && method === 'GET') {
      const account = store.getAccount()
      if (!account || !account.email || !account.authCode) {
        return sendJson(res, 400, { ok: false, error: '还没有配置邮箱账号' })
      }
      const days = Math.max(1, Math.min(30, Number(url.searchParams.get('days')) || 3))
      const conn = new ImapConnection({ host: account.imapHost, port: Number(account.imapPort) || 993 })
      try {
        await conn.connect()
        await conn.identify()
        await conn.login(account.email, account.authCode)
        const box = await conn.select('INBOX')
        const knownIds = store.knownMessageIds()
        const knownUids = store.knownUids('INBOX', box.uidValidity)
        const since = new Date(Date.now() - days * 86400000)
        const uids = await conn.searchSince(since, { unseen: false })
        const headers = uids.length ? await conn.fetchHeaders(uids) : []
        const rows = []
        for (const header of headers) {
          if (header.receivedAt < since) continue
          const head = parseHeaders(header.rawHeaders ? header.rawHeaders.toString('utf8') : '')
          const messageId = String(head['message-id'] || '').trim().replace(/^<|>$/g, '')
          const seen = (header.flags || []).some((flag) => flag.toLowerCase() === '\\seen')
          const subject = decodeWords(String(head.subject || ''))
          const fromAddr = addressOf(head.from)
          const domain = String(fromAddr || '').split('@')[1] || ''
          const inDb = (!!messageId && knownIds.has(messageId.toLowerCase())) || knownUids.has(header.uid)
          let verdict = '会收（未读，新建）'
          if (inDb) verdict = '已在库里'
          else if (seen) {
            const threadKey = normalizeSubject(subject)
            let mergeTo = null
            for (const ref of [head['in-reply-to'], ...(String(head.references || '').split(/\s+/))]) {
              const clean = String(ref || '').trim().replace(/^<|>$/g, '')
              if (!clean) continue
              const hit = store.findByMessageId(clean)
              if (hit) {
                mergeTo = store.getCase(hit.caseId)
                break
              }
            }
            if (!mergeTo && threadKey) mergeTo = store.findOpenCaseByThread(threadKey, fromAddr)
            verdict = mergeTo ? '会收（已读，并入：' + String(mergeTo.title || '').slice(0, 24) + '）' : '跳过（已读，没有对应 Case）'
          }
          rows.push({
            uid: header.uid,
            at: header.receivedAt.toISOString(),
            seen,
            from: fromAddr,
            domain,
            subject: subject.slice(0, 70),
            to: decodeWords(String(head.to || '')).toLowerCase().slice(0, 90),
            inDb,
            verdict,
          })
        }
        rows.sort((a, b) => String(b.at).localeCompare(String(a.at)))
        return sendJson(res, 200, { ok: true, mailbox: 'INBOX', exists: box.exists, uidValidity: box.uidValidity, days, scanned: rows.length, rows: rows.slice(0, 60) })
      } catch (err) {
        return sendJson(res, 200, { ok: false, error: err && err.message ? err.message : String(err) })
      } finally {
        conn.close()
      }
    }

    if (route === '/settings' && method === 'GET') {
      const account = store.getAccount()
      return sendJson(res, 200, {
        ok: true,
        email: account.email || '',
        hasAuthCode: !!account.authCode,
        imapHost: account.imapHost || 'imap.qiye.163.com',
        imapPort: account.imapPort || 993,
        syncDays: account.syncDays || 30,
        scheduleTime: account.scheduleTime || '08:30',
        unreadOnly: Number(account.unreadOnly) === 1,
      })
    }

    if (route === '/settings' && method === 'POST') {
      const body = await readJson(req)
      const patch = {}
      if (typeof body.email === 'string') patch.email = body.email.trim()
      if (typeof body.authCode === 'string' && body.authCode.trim()) patch.authCode = body.authCode.trim()
      if (typeof body.imapHost === 'string' && body.imapHost.trim()) patch.imapHost = body.imapHost.trim()
      if (body.imapPort) patch.imapPort = Math.max(1, Math.min(65535, Number(body.imapPort) || 993))
      if (body.syncDays) patch.syncDays = Math.max(1, Math.min(365, Number(body.syncDays) || 30))
      if (typeof body.scheduleTime === 'string' && /^\d{1,2}:\d{2}$/.test(body.scheduleTime)) patch.scheduleTime = body.scheduleTime
      if (typeof body.unreadOnly === 'boolean') patch.unreadOnly = body.unreadOnly ? 1 : 0
      store.saveAccount(patch)
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/account/test' && method === 'POST') {
      const body = await readJson(req)
      const account = store.getAccount()
      const email = String(body.email || account.email || '').trim()
      const authCode = String(body.authCode || account.authCode || '').trim()
      const host = String(body.imapHost || account.imapHost || 'imap.qiye.163.com').trim()
      const port = Number(body.imapPort || account.imapPort || 993)
      if (!email || !authCode) return sendJson(res, 400, { ok: false, error: '请先填写邮箱地址和客户端授权码' })
      const conn = new ImapConnection({ host, port })
      try {
        await conn.connect()
        await conn.identify()
        await conn.login(email, authCode)
        const box = await conn.select('INBOX')
        await conn.logout()
        return sendJson(res, 200, { ok: true, exists: box.exists, uidValidity: box.uidValidity })
      } catch (err) {
        conn.close()
        return sendJson(res, 200, { ok: false, error: err && err.message ? err.message : String(err) })
      }
    }

    if (route === '/run' && method === 'POST') {
      if (state.running) return sendJson(res, 409, { ok: false, error: '正在整理中' })
      const body = await readJson(req).catch(() => ({}))
      const days = Math.max(0, Math.min(365, Number(body && body.days) || 0))
      const result = await runOnce(days > 0 ? 'catchup' : 'manual', days > 0 ? { days } : {})
      return sendJson(res, result.ok ? 200 : 500, result)
    }

    if (route === '/analyze' && method === 'POST') {
      const body = await readJson(req)
      const caseId = Number(body.caseId)
      if (!caseId) return sendJson(res, 400, { ok: false, error: '缺少 caseId' })
      const targets = store.messagesOfCase(caseId).filter((m) => m.analysisState !== 'done')
      let analyzed = 0
      let failed = 0
      for (const message of targets) {
        const result = await analyzeOne(message.id, ctx)
        if (result.ok) analyzed++
        else if (!result.skipped) failed++
      }
      return sendJson(res, 200, { ok: true, analyzed, failed })
    }

    if (route === '/clear' && method === 'POST') {
      if (state.running) return sendJson(res, 409, { ok: false, error: '正在同步邮件中，请稍后再清空' })
      store.clearAll()
      clearFilesDirectory(FILES_DIR)
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/cases' && method === 'GET') {
      const p = url.searchParams
      const cases = store.listCases({
        status: p.get('status') || 'all',
        q: p.get('q') || '',
        from: p.get('from') || '',
        to: p.get('to') || '',
        sort: p.get('sort') || 'activity',
      })
      return sendJson(res, 200, { ok: true, cases, total: cases.length })
    }

    if (route === '/case' && method === 'GET') {
      const id = Number(url.searchParams.get('id'))
      if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
      const caseRow = store.getCase(id, true)
      if (!caseRow) return sendJson(res, 404, { ok: false, error: 'Case 不存在' })
      return sendJson(res, 200, { ok: true, case: caseRow, messages: store.messagesOfCase(id), records: store.recordsOfCase(id) })
    }

    if (route === '/file' && (method === 'GET' || method === 'HEAD')) {
      const row = store.getAttachment(Number(url.searchParams.get('id')))
      if (!row) return sendJson(res, 404, { ok: false, error: '附件不存在' })
      const streamed = streamAttachmentFile(req, res, FILES_DIR, row, {
        forceDownload: url.searchParams.get('download') === '1',
      })
      if (streamed.error) return sendJson(res, streamed.status, { ok: false, error: streamed.error })
      return
    }

    if (route === '/case/manual' && method === 'POST') {
      const body = await readJson(req, 25 * 1024 * 1024)
      const text = String(body.text || '').trim()
      const files = Array.isArray(body.files) ? body.files : []
      if (!text && !files.length) return sendJson(res, 400, { ok: false, error: '写点内容，或者加一张图片/附件' })
      const source = ['wechat', 'qq', 'other'].includes(body.source) ? body.source : 'other'
      const customer = String(body.customer || '').trim()
      const now = new Date()
      const autoTitle = summarizeSubject(String(body.title || '').trim() || text || (files.length ? String(files[0].name || '图片') : '手动记录'), 22)
      const title = shortDate(now) + ' ' + autoTitle
      let caseId = 0
      let messageId = 0
      const saved = []
      store.tx(() => {
        caseId = store.createCase({
          title,
          threadKey: '',
          customer,
          source,
          fromAddrs: '',
          status: 'todo',
          primaryDate: todayString(now),
          lastActivityAt: now.toISOString(),
          messageCount: 1,
          searchText: [title, customer, text].join(' '),
        })
        messageId = store.insertMessage({
          mailbox: 'manual',
          kind: 'text',
          source,
          uid: store.nextManualUid(),
          uidValidity: '',
          messageId: '',
          subject: autoTitle,
          fromName: customer,
          fromAddr: '',
          receivedAt: now.toISOString(),
          size: Buffer.byteLength(text, 'utf8'),
          bodyText: text,
          hasAttachments: files.length > 0,
          attachNames: files.map((item) => String(item.name || '')),
          caseId,
        })
        for (const file of files) {
          try {
            const stored = saveUploadFile(FILES_DIR, caseId, file)
            store.addAttachment({ caseId, messageId, ...stored })
            saved.push(stored.name)
          } catch (err) {
            log('附件保存失败：', err && err.message)
          }
        }
        store.addRecord(caseId, {
          kind: 'manual',
          action: '手动创建（来源：' + sourceLabel(source) + '）',
          detail: [customer ? '联系人：' + customer : '', saved.length ? '附件 ' + saved.length + ' 个' : ''].filter(Boolean).join(' · '),
        })
      })
      if (text) analyzeOne(messageId, ctx).catch((err) => log('手动事项整理失败：', err && err.message))
      return sendJson(res, 200, { ok: true, caseId })
    }

    if (route === '/case/append' && method === 'POST') {
      const body = await readJson(req, 25 * 1024 * 1024)
      const caseId = Number(body.caseId)
      const text = String(body.text || '').trim()
      const files = Array.isArray(body.files) ? body.files : []
      if (!caseId) return sendJson(res, 400, { ok: false, error: '缺少 caseId' })
      const existing = store.getCase(caseId)
      if (!existing) return sendJson(res, 404, { ok: false, error: 'Case 不存在' })
      if (!text && !files.length) return sendJson(res, 400, { ok: false, error: '写点内容，或者加一张图片' })
      const source = ['wechat', 'qq', 'other', 'email'].includes(body.source) ? body.source : 'wechat'
      const now = new Date()
      let messageId = 0
      const saved = []
      store.tx(() => {
        messageId = store.insertMessage({
          mailbox: 'manual',
          kind: 'text',
          source,
          uid: store.nextManualUid(),
          uidValidity: '',
          messageId: '',
          subject: summarizeSubject(text || (files.length ? String(files[0].name || '图片') : '追加消息'), 24),
          fromName: String(body.customer || existing.customer || '').trim(),
          fromAddr: '',
          receivedAt: now.toISOString(),
          size: Buffer.byteLength(text, 'utf8'),
          bodyText: text,
          hasAttachments: files.length > 0,
          attachNames: files.map((item) => String(item.name || '')),
          caseId,
        })
        for (const file of files) {
          try {
            const stored = saveUploadFile(FILES_DIR, caseId, file)
            store.addAttachment({ caseId, messageId, ...stored })
            saved.push(stored.name)
          } catch (err) {
            log('附件保存失败：', err && err.message)
          }
        }
        store.syncCaseCount(caseId)
        store.addRecord(caseId, {
          kind: 'manual',
          action: '追加一条' + sourceLabel(source) + '消息',
          detail: [summarizeSubject(text, 40), saved.length ? '附件 ' + saved.length + ' 个' : ''].filter(Boolean).join(' · '),
        })
      })
      if (text) analyzeOne(messageId, ctx, { setTitle: false, priorSummary: existing.summary || '' }).catch((err) => log('追加消息整理失败：', err && err.message))
      return sendJson(res, 200, { ok: true, messageId })
    }

    if (route === '/case/split' && method === 'POST') {
      const body = await readJson(req)
      const newCaseId = store.splitMessage(Number(body.messageId))
      if (!newCaseId) return sendJson(res, 400, { ok: false, error: '只有包含多封邮件的事项才能拆' })
      return sendJson(res, 200, { ok: true, caseId: newCaseId })
    }

    if (route === '/case/restore' && method === 'POST') {
      const id = Number((await readJson(req)).id)
      if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
      store.restoreCase(id)
      store.addRecord(id, { kind: 'status', action: '从回收站恢复' })
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/case/analysis' && method === 'POST') {
      const body = await readJson(req)
      const caseId = Number(body.caseId)
      if (!caseId) return sendJson(res, 400, { ok: false, error: '缺少 caseId' })
      store.setAnalysis(caseId, {
        summary: String(body.summary || ''),
        asks: Array.isArray(body.asks) ? body.asks : [],
        suggestions: Array.isArray(body.suggestions) ? body.suggestions : [],
      })
      store.addRecord(caseId, { kind: 'status', action: '手动修正摘要与需求' })
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/message/delete' && method === 'POST') {
      const messageId = Number((await readJson(req)).messageId)
      if (!messageId) return sendJson(res, 400, { ok: false, error: '缺少 messageId' })
      const removed = store.deleteMessage(messageId)
      if (!removed) return sendJson(res, 404, { ok: false, error: '消息不存在' })
      removeStoredFiles(FILES_DIR, removed.files || [])
      if (removed.caseId) {
        store.addRecord(removed.caseId, { kind: 'status', action: '删除了一条消息', detail: summarizeSubject(removed.subject, 40) })
      }
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/export' && method === 'GET') {
      const caseRow = store.getCase(Number(url.searchParams.get('id')), true)
      if (!caseRow) return sendJson(res, 404, { ok: false, error: 'Case 不存在' })
      return sendDownload(res, (caseRow.title || 'case').replace(/[\\/:*?"<>|]/g, '_') + '.md', 'text/markdown', caseMarkdown(store, caseRow))
    }

    if (route === '/export/all' && method === 'GET') {
      const dump = { exportedAt: nowIso(), version: '0.9.1', cases: store.exportAllCases(1000) }
      return sendDownload(res, 'mail-cases-' + todayString() + '.json', 'application/json', JSON.stringify(dump, null, 2))
    }

    if (route === '/case/state' && method === 'POST') {
      const body = await readJson(req)
      const id = Number(body.id)
      if (!id || !STATUSES.includes(body.status)) return sendJson(res, 400, { ok: false, error: '参数不完整' })
      store.setState(id, body.status)
      store.addRecord(id, {
        kind: 'status',
        status: body.status,
        action: body.status === 'done' ? '标记完成，移入「已完成」' : '状态改为「' + statusLabel(body.status) + '」',
      })
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/case/pin' && method === 'POST') {
      const body = await readJson(req)
      if (!Number(body.id)) return sendJson(res, 400, { ok: false, error: '缺少 id' })
      store.setPinned(Number(body.id), body.pinned !== false)
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/case/record' && method === 'POST') {
      const body = await readJson(req)
      const id = Number(body.id)
      const action = String(body.action || '').trim()
      if (!id || !action) return sendJson(res, 400, { ok: false, error: '请填写「做了什么」' })
      store.addRecord(id, {
        kind: 'manual',
        at: safeIsoDate(body.at),
        status: body.status || '',
        action,
        detail: String(body.detail || '').trim(),
        nextStep: String(body.nextStep || '').trim(),
      })
      if (body.status && STATUSES.includes(body.status)) store.setState(id, body.status)
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/case/complete' && method === 'POST') {
      const body = await readJson(req)
      const id = Number(body.id)
      if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
      const done = body.done !== false
      store.setArchived(id, done)
      store.addRecord(id, {
        kind: 'status',
        status: done ? 'done' : 'doing',
        action: done ? '标记完成，移入「已完成」' : '重新打开，移回「未完成」',
      })
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/case/delete' && method === 'POST') {
      const body = await readJson(req)
      const id = Number(body.id)
      if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
      if (body.hard) {
        removeStoredFiles(FILES_DIR, store.attachmentFilesOfCase(id), id)
        store.deleteCase(id)
      } else {
        store.softDeleteCase(id)
      }
      return sendJson(res, 200, { ok: true })
    }

    if (route === '/record/delete' && method === 'POST') {
      const id = Number((await readJson(req)).id)
      if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
      store.deleteRecord(id)
      return sendJson(res, 200, { ok: true })
    }

    return sendJson(res, 404, { ok: false, error: '未知路由：' + route })
  } catch (err) {
    log('路由异常：', err)
    return sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) })
  }
}

export function apply (ctx) {
  state.ctx = ctx
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    state.store = new Store(DB_FILE)
    log('数据库就绪：', DB_FILE)
  } catch (err) {
    state.openError = err instanceof Error ? err : new Error(String(err))
    log('数据库不可用：', state.openError.message)
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: '/mail',
        handler: (req, res) => {
          handle(req, res).catch((err) => {
            log('未捕获异常：', err)
            sendJson(res, 500, { ok: false, error: String(err && err.message ? err.message : err) })
          })
        },
      }),
    'mail-cases: /mail routes',
  )

  try {
    ctx.effect(() => ctx.setInterval(tick, 60000), 'mail-cases: scheduler')
  } catch (err) {
    const timer = setInterval(tick, 60000)
    ctx.effect(() => () => clearInterval(timer), 'mail-cases: scheduler-fallback')
    log('定时器走兜底实现：', err && err.message)
  }

  Promise.resolve().then(() => tick()).catch((err) => log('启动检查失败：', err && err.message))
  log('已挂载 /mail，数据目录：', DATA_DIR)
}
