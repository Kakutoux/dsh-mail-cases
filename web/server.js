// dsh-mail-cases 独立 Web 服务器（零第三方依赖，纯 ESM，Node.js 22.5+ / 24）。
// 启动：node web/server.js  或双击 web/start.bat

import './env.js'
import crypto from 'node:crypto'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

import { ImapConnection, ImapError } from '../lib/imap.js'
import { parseMessage, parseHeaders, decodeWords } from '../lib/mime.js'
import { evaluateMessage, parseDomains, normalizeSubject } from '../lib/sync-policy.js'
import { cleanEmailBody, filterAttachNames } from '../lib/clean-body.js'
import { WebStore, STATUSES, todayString } from './db.js'
import {
  hashPassword,
  verifyPassword,
  generateToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
  createRateLimiter,
  loadOrCreateSecretKey,
  maskSecret,
} from './auth.js'
import { analyzeMail, testLlmConnection, listLlmModels, chatWithCase, normalizeReasoningEffort } from './llm.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// ---------- 配置 ----------

const VERSION = '1.0.0-web'
const IS_PROD = process.env.NODE_ENV === 'production'
const PORT = Math.max(1, Math.min(65535, Number(process.env.PORT) || 3860))
const HOST = process.env.HOST || (IS_PROD ? '127.0.0.1' : '0.0.0.0')

// 提示：将环境变量 MAIL_DATA_DIR 指向 %LOCALAPPDATA%\dsh-mail-cases
// 即可直接与桌面版 DSH 插件共享同一个 SQLite 数据库（cases.db）和附件目录（files/）。
const DATA_DIR = path.resolve(process.env.MAIL_DATA_DIR || path.join(__dirname, 'data'))
const DB_FILE = path.join(DATA_DIR, 'cases.db')
const FILES_DIR = path.join(DATA_DIR, 'files')
const PUBLIC_DIR = path.join(__dirname, 'public')

const TRUST_PROXY = process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1'
const COOKIE_SECURE_ENV = String(process.env.COOKIE_SECURE || '').trim().toLowerCase()

const ADMIN_USERNAME = String(process.env.ADMIN_USERNAME || process.env.INIT_ADMIN_USER || 'admin').trim() || 'admin'
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || process.env.INIT_ADMIN_PASS || '')
const ADMIN_PASSWORD_SYNC = process.env.ADMIN_PASSWORD_SYNC === 'true' || process.env.ADMIN_PASSWORD_SYNC === '1'
const AUTH_SECRET = String(process.env.AUTH_SECRET || '').trim()
const ENCRYPTION_KEY = String(process.env.ENCRYPTION_KEY || '').trim()

const ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
)

const LOGIN_MAX_ATTEMPTS = Math.max(1, Number(process.env.LOGIN_MAX_ATTEMPTS) || 5)
const LOGIN_WINDOW_MINUTES = Math.max(1, Number(process.env.LOGIN_WINDOW_MINUTES) || 15)
const AI_CHAT_RATE_LIMIT = Math.max(1, Number(process.env.AI_CHAT_RATE_LIMIT) || 20)
const AI_ANALYZE_RATE_LIMIT = Math.max(1, Number(process.env.AI_ANALYZE_RATE_LIMIT) || 10)
const MAIL_SYNC_RATE_LIMIT = Math.max(1, Number(process.env.MAIL_SYNC_RATE_LIMIT) || 5)

// 当数据库 account 中未配置邮箱时，回退使用以下环境变量
const MAIL_EMAIL = String(process.env.MAIL_EMAIL || '').trim()
const MAIL_AUTH_CODE = String(process.env.MAIL_AUTH_CODE || '').trim()
const MAIL_IMAP_HOST = String(process.env.MAIL_IMAP_HOST || '').trim()
const MAIL_IMAP_PORT = Number(process.env.MAIL_IMAP_PORT) || 0
const MAIL_SENT_MAILBOX = String(process.env.MAIL_SENT_MAILBOX || '').trim()
const INTERNAL_DOMAINS = String(process.env.INTERNAL_DOMAINS || '').trim()
const SYNC_LOOKBACK_DAYS = Math.max(1, Math.min(365, Number(process.env.SYNC_LOOKBACK_DAYS) || 14))

// 当数据库 llm_config 中未配置 apiKey 时，回退使用以下环境变量
const LLM_BASE_URL = String(process.env.LLM_BASE_URL || '').trim()
const LLM_API_KEY = String(process.env.LLM_API_KEY || '').trim()
const LLM_MODEL = String(process.env.LLM_MODEL || '').trim()

const SESSION_COOKIE_NAME = 'mc_session'
const SESSION_TTL_NORMAL_SEC = 24 * 3600 // 1 天
const SESSION_TTL_REMEMBER_SEC = 30 * 24 * 3600 // 30 天

const MAX_PER_RUN = 60
const ANALYZE_PER_RUN = 30
const MAX_UPLOAD = 12 * 1024 * 1024
const TICK_INTERVAL_MS = 60_000
const PRUNE_INTERVAL_MS = 30 * 60_000

const SAFE_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
])

const STATIC_ASSETS = new Map([
  ['/', { file: 'index.html', mime: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', mime: 'text/html; charset=utf-8' }],
  ['/robots.txt', { file: 'robots.txt', mime: 'text/plain; charset=utf-8' }],
  ['/boot.js', { file: 'boot.js', mime: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', mime: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', mime: 'text/javascript; charset=utf-8' }],
  ['/liquid-interactions.js', { file: 'liquid-interactions.js', mime: 'text/javascript; charset=utf-8' }],
  ['/glass-ui.js', { file: 'glass-ui.js', mime: 'text/javascript; charset=utf-8' }],
  ['/bilal-lens.js', { file: 'bilal-lens.js', mime: 'text/javascript; charset=utf-8' }],
  ['/liquid-glass-gl.js', { file: 'liquid-glass-gl.js', mime: 'text/javascript; charset=utf-8' }],
  ['/smooth-corners.js', { file: 'smooth-corners.js', mime: 'text/javascript; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', mime: 'image/svg+xml' }],
  ['/wallpaper.jpg', { file: 'wallpaper.jpg', mime: 'image/jpeg' }],
])

const state = {
  store: null,
  openError: null,
  running: false,
  run: null,
}

const loginLimiter = createRateLimiter({
  maxAttempts: LOGIN_MAX_ATTEMPTS,
  windowMs: LOGIN_WINDOW_MINUTES * 60 * 1000,
})
const aiChatLimiter = createRateLimiter({
  maxAttempts: AI_CHAT_RATE_LIMIT,
  windowMs: 60 * 1000,
})
const aiAnalyzeLimiter = createRateLimiter({
  maxAttempts: AI_ANALYZE_RATE_LIMIT,
  windowMs: 60 * 1000,
})
const mailSyncLimiter = createRateLimiter({
  maxAttempts: MAIL_SYNC_RATE_LIMIT,
  windowMs: 5 * 60 * 1000,
})

// ---------- 通用工具 ----------

function collectKnownSecrets () {
  const list = [ADMIN_PASSWORD, AUTH_SECRET, ENCRYPTION_KEY, MAIL_AUTH_CODE, LLM_API_KEY]
  if (state.store) {
    try {
      const acc = state.store.getAccount()
      if (acc && acc.authCode) list.push(acc.authCode)
    } catch {}
    try {
      const llm = state.store.getLlmConfig()
      if (llm && llm.apiKey) list.push(llm.apiKey)
    } catch {}
  }
  return list.map((s) => String(s || '')).filter((s) => s.length >= 4)
}

function redactText (input) {
  let text = String(input ?? '')
  if (!text) return ''
  for (const secret of collectKnownSecrets()) {
    if (text.includes(secret)) {
      text = text.split(secret).join('[REDACTED]')
    }
  }
  text = text.replace(/Bearer\s+[A-Za-z0-9._\-~+/=]{6,}/gi, 'Bearer [REDACTED]')
  text = text.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[REDACTED]')
  text = text.replace(/\b(authCode|apiKey|password)\s*[:=]\s*["']?[^\s,;}"']+/gi, '$1=[REDACTED]')
  return text
}

function formatLogArg (arg) {
  if (arg instanceof Error) {
    return redactText(arg.message || arg.name || 'Error').slice(0, 400)
  }
  if (typeof arg === 'string') {
    return redactText(arg).slice(0, 400)
  }
  if (arg === null || arg === undefined || typeof arg === 'number' || typeof arg === 'boolean') {
    return String(arg)
  }
  try {
    return redactText(JSON.stringify(arg)).slice(0, 400)
  } catch {
    return '[Object]'
  }
}

function log (...args) {
  console.log('[mail-cases-web]', ...args.map(formatLogArg))
}

function publicErrorMessage (err, fallback = '服务器内部错误') {
  if (IS_PROD) return fallback
  const msg = err && err.message ? err.message : String(err || fallback)
  return redactText(msg)
}

function enforceRateLimit (limiter, req, res, label) {
  const result = limiter.consume(clientIp(req))
  if (result && result.allowed === false) {
    const retrySec = Math.max(1, Number(result.retryAfterSec) || 60)
    sendJson(
      res,
      429,
      {
        ok: false,
        error: `${label}过于频繁，请 ${retrySec} 秒后再试`,
        retryAfterSec: retrySec,
      },
      { 'retry-after': String(retrySec) },
    )
    return false
  }
  return true
}

function nowIso () {
  return new Date().toISOString()
}

function shortDate (date) {
  const d = date instanceof Date ? date : new Date(date)
  return (
    String(d.getFullYear()).slice(2) +
    '/' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '/' +
    String(d.getDate()).padStart(2, '0')
  )
}

function summarizeSubject (subject, max = 42) {
  const clean = String(subject || '')
    .replace(/^\s*((re|fw|fwd|aw|sv)\s*[:：]\s*)+/gi, '')
    .replace(/^\s*(答复|回复|转发)\s*[:：]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return '（无主题）'
  return clean.length > max ? clean.slice(0, max) + '…' : clean
}

function customerOf (fromName, fromAddr) {
  const name = String(fromName || '').trim()
  if (name) return name
  const domain = String(fromAddr || '').split('@')[1] || ''
  return domain || String(fromAddr || '')
}

function addressOf (value) {
  const text = String(value || '')
  const angled = /<([^>]+)>/.exec(text)
  return (angled ? angled[1] : text).trim().toLowerCase()
}

function atTime (base, hhmm) {
  const [hour, minute] = String(hhmm || '08:30')
    .split(':')
    .map((x) => Number(x))
  const d = new Date(base)
  d.setHours(Number.isFinite(hour) ? hour : 8, Number.isFinite(minute) ? minute : 30, 0, 0)
  return d
}

function statusLabel (status) {
  return { todo: '未开始', doing: '处理中', waiting: '等待客户', done: '已完成', muted: '已转交 / 停止追踪' }[status] || String(status || '')
}

function sourceLabel (source) {
  return { email: '邮箱', wechat: '微信', qq: 'QQ', other: '其他' }[source] || '其他'
}

function clientIp (req) {
  let raw = ''
  if (TRUST_PROXY) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    const realIp = String(req.headers['x-real-ip'] || '').trim()
    raw = fwd || realIp
  }
  if (!raw) {
    raw = (req.socket && req.socket.remoteAddress) || 'unknown'
  }
  return raw.replace(/^::ffff:/, '') || 'unknown'
}

function isSecureRequest (req) {
  if (COOKIE_SECURE_ENV === 'true' || COOKIE_SECURE_ENV === '1') return true
  if (COOKIE_SECURE_ENV === 'false' || COOKIE_SECURE_ENV === '0') return false
  if (IS_PROD) return true
  if (req && req.socket && req.socket.encrypted) return true
  if (TRUST_PROXY && req) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
    if (proto === 'https') return true
  }
  return false
}

function buildCspHeader () {
  const connectSources = ["'self'", ...ALLOWED_ORIGINS].join(' ')
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSources}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ')
}

function applySecurityHeaders (req, res) {
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('x-frame-options', 'DENY')
  res.setHeader('x-robots-tag', 'noindex, nofollow')
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin')
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()')
  res.setHeader('x-xss-protection', '0')
  res.setHeader('content-security-policy', buildCspHeader())
  if (isSecureRequest(req)) {
    res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains')
  }
}

function evaluateCors (req) {
  const origin = String(req.headers.origin || '').trim().replace(/\/+$/, '')
  if (!origin) return { allowed: true, headers: {} }
  const host = String(req.headers.host || '').trim()
  const selfHttp = host ? `http://${host}` : ''
  const selfHttps = host ? `https://${host}` : ''
  const isSelf = (selfHttp && origin === selfHttp) || (selfHttps && origin === selfHttps)
  const isExplicitlyAllowed = ALLOWED_ORIGINS.has(origin)

  if (isExplicitlyAllowed || isSelf) {
    return {
      allowed: true,
      headers: {
        'access-control-allow-origin': origin,
        'access-control-allow-credentials': 'true',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Content-Type, Accept',
        vary: 'Origin',
      },
    }
  }
  return {
    allowed: false,
    headers: { vary: 'Origin' },
  }
}

function getAccountConfig (store) {
  const saved = store && typeof store.getAccount === 'function' ? store.getAccount() : null
  const dbAcc = saved && typeof saved === 'object' ? saved : {}
  return {
    ...dbAcc,
    email: String(dbAcc.email || MAIL_EMAIL || '').trim(),
    authCode: String(dbAcc.authCode || MAIL_AUTH_CODE || '').trim(),
    imapHost: String(dbAcc.imapHost || MAIL_IMAP_HOST || 'imap.qiye.163.com').trim(),
    imapPort: Number(dbAcc.imapPort || MAIL_IMAP_PORT || 993),
    syncDays: Math.max(1, Math.min(365, Number(dbAcc.syncDays) || SYNC_LOOKBACK_DAYS || 14)),
    internalDomains: String(dbAcc.internalDomains || INTERNAL_DOMAINS || '').trim(),
  }
}

function sendJson (res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(payload))
}

function sendDownload (res, filename, contentType, body) {
  res.writeHead(200, {
    'content-type': contentType + '; charset=utf-8',
    'content-disposition': "attachment; filename=\"export\"; filename*=UTF-8''" + encodeURIComponent(filename),
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readJson (req, maxBytes = 2 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) {
      const err = new Error('请求体过大')
      err.statusCode = 413
      throw err
    }
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const err = new Error('无效的 JSON 请求体')
    err.statusCode = 400
    throw err
  }
}

function getLanUrls (port) {
  const urls = []
  const nets = os.networkInterfaces()
  for (const name of Object.keys(nets)) {
    for (const info of nets[name] || []) {
      if (info && info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${port}`)
      }
    }
  }
  return urls
}

// ---------- LLM 配置 ----------

function getLlmConfig (store) {
  const saved = store && typeof store.getLlmConfig === 'function' ? store.getLlmConfig() : null
  const dbCfg = saved && typeof saved === 'object' ? saved : {}
  const baseUrl = String(dbCfg.baseUrl || LLM_BASE_URL || '').trim()
  const apiKey = String(dbCfg.apiKey || LLM_API_KEY || '').trim()
  const model = String(dbCfg.model || LLM_MODEL || '').trim()
  const reasoningEffort = normalizeReasoningEffort(dbCfg.reasoningEffort || '')
  return { baseUrl, apiKey, model, reasoningEffort }
}

function isLlmConfigured (cfg) {
  return !!(cfg && cfg.baseUrl && cfg.apiKey && cfg.model)
}

// ---------- 同步窗口与 AI 分析 ----------

async function analyzeOne (messageId, options = {}) {
  const store = state.store
  const mail = store.messageForAnalysis(messageId)
  if (!mail) return { ok: false, error: '邮件不存在' }

  const llmConfig = getLlmConfig(store)
  if (!isLlmConfigured(llmConfig)) {
    store.setAnalysisState(messageId, 'failed', '未配置 AI 模型 API（请在设置中填写或配置环境变量）')
    return { ok: false, error: '未配置 AI 模型 API' }
  }

  try {
    const result = await analyzeMail(llmConfig, mail, { priorSummary: options.priorSummary || '' })
    store.updateMessageAnalysis(messageId, { ...result, state: 'done' })
    if (mail.caseId) {
      const messages = store.messagesOfCase(mail.caseId)
      const named = messages.find((item) => item.subjectZh)
      const base = result.title || (named ? named.subjectZh : '')
      if (base && options.setTitle !== false) {
        const stamp = new Date((named && named.receivedAt) || mail.receivedAt || Date.now())
        store.setCaseTitle(mail.caseId, shortDate(stamp) + ' ' + summarizeSubject(base, 26))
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

// ---------- IMAP 抓取与整理 ----------

async function runOnce (mode = 'manual', options = {}) {
  if (state.running) return { ok: false, error: '正在整理中，请稍等' }
  const store = state.store
  if (!store) return { ok: false, error: '数据库不可用：' + (state.openError ? state.openError.message : '未知原因') }

  const account = getAccountConfig(store)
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
  const lookbackDays = forceDays > 0 ? forceDays : Math.max(1, Number(account.syncDays) || SYNC_LOOKBACK_DAYS || 14)
  const sinceDate = new Date(now.getTime() - lookbackDays * 86400000)
  run.window = { from: sinceDate.toISOString(), to: now.toISOString(), lookbackDays }
  run.mode = forceDays > 0 ? 'catchup' : mode

  const internalDomains = parseDomains(account.internalDomains)
  const ignoredSets = store.getIgnoredSets()
  const knownIds = store.knownMessageIds()
  let analyzedThisRun = 0
  run.sentMerged = 0

  let conn = null
  try {
    run.phase = '连接邮箱'
    conn = new ImapConnection({ host: account.imapHost, port: Number(account.imapPort) || 993 })
    await conn.connect()

    run.phase = '登录'
    await conn.identify()
    await conn.login(account.email, account.authCode)

    const reopenBox = async (mailbox) => {
      try {
        if (conn) conn.close()
      } catch {
        // 忽略关闭异常
      }
      conn = new ImapConnection({ host: account.imapHost, port: Number(account.imapPort) || 993 })
      await conn.connect()
      await conn.identify()
      await conn.login(account.email, account.authCode)
      return await conn.select(mailbox)
    }

    const fetchBodySafe = async (mailbox, uid) => {
      try {
        await conn.command('NOOP')
        return await conn.fetchBody(uid)
      } catch {
        run.phase = '重新连接邮箱'
        await reopenBox(mailbox)
        return await conn.fetchBody(uid)
      }
    }

    const computeSafeLastUid = (prevLastUid, incrementalUids, unprocessedIncrementalUids) => {
      let next = prevLastUid
      if (!incrementalUids.length) return next
      if (!unprocessedIncrementalUids.length) {
        return Math.max(next, incrementalUids[incrementalUids.length - 1])
      }
      const minUnprocessed = Math.min(...unprocessedIncrementalUids)
      for (const u of incrementalUids) {
        if (u < minUnprocessed && u > next) next = u
      }
      return next
    }

    // ---------- 阶段 A：扫描 INBOX ----------
    run.phase = '打开收件箱'
    const inbox = await conn.select('INBOX')
    const inboxState = store.getSyncState('INBOX')
    const sameInboxValidity = String(inboxState.uidValidity || account.uidValidity || '') === String(inbox.uidValidity || '')
    const prevInboxLastUid = sameInboxValidity ? inboxState.lastUid : 0
    const isInboxFullLookback = !sameInboxValidity || prevInboxLastUid <= 0 || forceDays > 0
    const knownInboxUids = sameInboxValidity ? store.knownUids('INBOX', inbox.uidValidity) : new Set()

    run.phase = '搜索收件箱'
    let inboxIncrementalUids = []
    let inboxFlaggedUids = []
    if (isInboxFullLookback) {
      inboxIncrementalUids = await conn.searchSince(sinceDate)
    } else {
      inboxIncrementalUids = await conn.searchUidGreaterThan(prevInboxLastUid)
      try {
        inboxFlaggedUids = await conn.searchFlagged()
      } catch (err) {
        log('搜索标星邮件失败（忽略）：', err && err.message)
      }
    }
    const inboxIncrementalSet = new Set(inboxIncrementalUids)
    const inboxUidUnion = Array.from(new Set([...inboxIncrementalUids, ...inboxFlaggedUids])).sort((a, b) => a - b)

    run.phase = '读取收件箱邮件头'
    const inboxHeaders = inboxUidUnion.length ? await conn.fetchHeaders(inboxUidUnion) : []
    const inboxCandidates = []
    for (const header of inboxHeaders) {
      if (knownInboxUids.has(header.uid)) {
        run.skipped++
        continue
      }
      const head = parseHeaders(header.rawHeaders ? header.rawHeaders.toString('utf8') : '')
      const messageId = String(head['message-id'] || '').trim().replace(/^<|>$/g, '')
      if (messageId && knownIds.has(messageId.toLowerCase())) {
        run.skipped++
        continue
      }
      const subject = decodeWords(String(head.subject || ''))
      const fromAddr = decodeWords(String(head.from || ''))
      const toAddrs = decodeWords(String(head.to || ''))
      const ccAddrs = decodeWords(String(head.cc || ''))
      const decision = evaluateMessage({
        isSent: false,
        flags: header.flags || [],
        fromAddr,
        toAddrs,
        ccAddrs,
        messageId,
        inReplyTo: head['in-reply-to'] || '',
        references: head.references || '',
        subject,
        myEmail: account.email,
        internalDomains,
        store,
        ignoredSets,
      })
      if (decision.action === 'skip') {
        run.skipped++
        continue
      }
      inboxCandidates.push({ ...header, messageId, head, decision })
    }

    inboxCandidates.sort((a, b) => a.receivedAt - b.receivedAt)
    const limitedInbox = inboxCandidates.slice(0, MAX_PER_RUN)
    const overflowInboxUids = inboxCandidates
      .slice(MAX_PER_RUN)
      .filter((c) => inboxIncrementalSet.has(c.uid))
      .map((c) => c.uid)

    run.total = inboxCandidates.length
    run.steps = limitedInbox.length

    for (const candidate of limitedInbox) {
      run.done = run.created + run.merged
      run.phase = '读取第 ' + (run.done + 1) + '/' + limitedInbox.length + ' 封'
      const raw = await fetchBodySafe('INBOX', candidate.uid)
      const parsed = parseMessage(raw)
      const receivedAt = candidate.receivedAt
      const subject = parsed.subject || decodeWords(String((candidate.head && candidate.head.subject) || '')).trim()
      const finalMsgId = parsed.messageId || candidate.messageId
      if (finalMsgId && knownIds.has(finalMsgId.toLowerCase())) {
        run.skipped++
        continue
      }

      const finalDecision = evaluateMessage({
        isSent: false,
        flags: candidate.flags || [],
        fromAddr: parsed.fromAddr || String((candidate.head && candidate.head.from) || ''),
        toAddrs: parsed.toAddrs || String((candidate.head && candidate.head.to) || ''),
        ccAddrs: parsed.ccAddrs || String((candidate.head && candidate.head.cc) || ''),
        messageId: finalMsgId,
        inReplyTo: parsed.inReplyTo || String((candidate.head && candidate.head['in-reply-to']) || ''),
        references: parsed.references && parsed.references.length ? parsed.references : String((candidate.head && candidate.head.references) || ''),
        subject,
        myEmail: account.email,
        internalDomains,
        store,
        ignoredSets,
      })

      if (finalDecision.action === 'skip') {
        run.skipped++
        continue
      }

      const threadKey = finalDecision.threadKey || normalizeSubject(subject)
      const baseMessage = {
        mailbox: 'INBOX',
        uid: candidate.uid,
        uidValidity: inbox.uidValidity,
        messageId: finalMsgId,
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

      let targetCaseId = finalDecision.caseRow ? finalDecision.caseRow.id : 0
      let insertedMessageId = 0

      if (finalDecision.action === 'merge' && finalDecision.caseRow) {
        const caseRow = finalDecision.caseRow
        insertedMessageId = store.insertMessage({ ...baseMessage, caseId: caseRow.id })
        if (!insertedMessageId) {
          run.skipped++
          continue
        }
        store.touchCase(caseRow.id, { activityAt: receivedAt.toISOString(), addMessages: 1 })
        const manualAt = store.latestManualAt(caseRow.id)
        const late = forceDays > 0 || (!!manualAt && receivedAt.toISOString() < manualAt)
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
            detail: '客户回了新邮件，原来是「等待客户」',
          })
          run.reopened = (run.reopened || 0) + 1
        }
        run.merged++
      } else if (finalDecision.action === 'create') {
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
          action: '收到标星邮件：' + summarizeSubject(subject, 60),
          detail: parsed.fromAddr ? '来自 ' + parsed.fromAddr : '',
        })
        run.created++
      }

      if (finalMsgId) knownIds.add(finalMsgId.toLowerCase())
      run.current = summarizeSubject(subject, 30)
      run.caseId = targetCaseId
      if (insertedMessageId && analyzedThisRun < ANALYZE_PER_RUN && isLlmConfigured(getLlmConfig(store))) {
        analyzedThisRun++
        run.phase = '翻译第 ' + (run.done + 1) + '/' + limitedInbox.length + ' 封'
        const result = await analyzeOne(insertedMessageId)
        if (result.ok) run.analyzed++
        else run.analyzeFailed++
      }
      run.done = run.created + run.merged
    }

    const nextInboxLastUid = computeSafeLastUid(prevInboxLastUid, inboxIncrementalUids, overflowInboxUids)
    store.saveSyncState('INBOX', { uidValidity: String(inbox.uidValidity || ''), lastUid: nextInboxLastUid })
    store.saveAccount({ uidValidity: String(inbox.uidValidity || '') })

    // ---------- 阶段 B：增量扫描 Sent（已发送，铁律：只合并到活跃 Case，绝不新建）----------
    const remainingBudget = Math.max(0, MAX_PER_RUN - limitedInbox.length)
    let sentOverflowCount = 0
    if (remainingBudget > 0) {
      try {
        run.phase = '查找已发送文件夹'
        const sentMailbox = await conn.findSentMailbox(MAIL_SENT_MAILBOX)
        if (sentMailbox) {
          run.phase = '打开已发送'
          const sentBox = await conn.select(sentMailbox)
          const sentState = store.getSyncState(sentMailbox)
          const sameSentValidity = String(sentState.uidValidity || '') === String(sentBox.uidValidity || '')
          const prevSentLastUid = sameSentValidity ? sentState.lastUid : 0
          const isSentFullLookback = !sameSentValidity || prevSentLastUid <= 0 || forceDays > 0
          const knownSentUids = sameSentValidity ? store.knownUids(sentMailbox, sentBox.uidValidity) : new Set()

          run.phase = '搜索已发送'
          const sentUids = isSentFullLookback
            ? await conn.searchSince(sinceDate)
            : await conn.searchUidGreaterThan(prevSentLastUid)

          const sentHeaders = sentUids.length ? await conn.fetchHeaders(sentUids) : []
          const sentCandidates = []
          for (const header of sentHeaders) {
            if (knownSentUids.has(header.uid)) {
              run.skipped++
              continue
            }
            const head = parseHeaders(header.rawHeaders ? header.rawHeaders.toString('utf8') : '')
            const messageId = String(head['message-id'] || '').trim().replace(/^<|>$/g, '')
            if (messageId && knownIds.has(messageId.toLowerCase())) {
              run.skipped++
              continue
            }
            const subject = decodeWords(String(head.subject || ''))
            const fromAddr = decodeWords(String(head.from || ''))
            const toAddrs = decodeWords(String(head.to || ''))
            const ccAddrs = decodeWords(String(head.cc || ''))
            const decision = evaluateMessage({
              isSent: true,
              flags: header.flags || [],
              fromAddr,
              toAddrs,
              ccAddrs,
              messageId,
              inReplyTo: head['in-reply-to'] || '',
              references: head.references || '',
              subject,
              myEmail: account.email,
              internalDomains,
              store,
              ignoredSets,
            })
            if (decision.action !== 'merge' || !decision.caseRow) {
              run.skipped++
              continue
            }
            sentCandidates.push({ ...header, messageId, head, decision })
          }

          sentCandidates.sort((a, b) => a.receivedAt - b.receivedAt)
          const limitedSent = sentCandidates.slice(0, remainingBudget)
          const overflowSentUids = sentCandidates.slice(remainingBudget).map((c) => c.uid)
          sentOverflowCount = overflowSentUids.length
          run.total += sentCandidates.length
          run.steps += limitedSent.length

          for (const candidate of limitedSent) {
            run.phase = '同步已发送：' + summarizeSubject(decodeWords(String((candidate.head && candidate.head.subject) || '')), 20)
            const raw = await fetchBodySafe(sentMailbox, candidate.uid)
            const parsed = parseMessage(raw)
            const receivedAt = candidate.receivedAt
            const subject = parsed.subject || decodeWords(String((candidate.head && candidate.head.subject) || '')).trim()
            const finalMsgId = parsed.messageId || candidate.messageId
            if (finalMsgId && knownIds.has(finalMsgId.toLowerCase())) {
              run.skipped++
              continue
            }

            const finalDecision = evaluateMessage({
              isSent: true,
              flags: candidate.flags || [],
              fromAddr: parsed.fromAddr || account.email,
              toAddrs: parsed.toAddrs || String((candidate.head && candidate.head.to) || ''),
              ccAddrs: parsed.ccAddrs || String((candidate.head && candidate.head.cc) || ''),
              messageId: finalMsgId,
              inReplyTo: parsed.inReplyTo || String((candidate.head && candidate.head['in-reply-to']) || ''),
              references: parsed.references && parsed.references.length ? parsed.references : String((candidate.head && candidate.head.references) || ''),
              subject,
              myEmail: account.email,
              internalDomains,
              store,
              ignoredSets,
            })
            if (finalDecision.action !== 'merge' || !finalDecision.caseRow) {
              run.skipped++
              continue
            }

            const caseRow = finalDecision.caseRow
            const insertedMessageId = store.insertMessage({
              mailbox: sentMailbox,
              uid: candidate.uid,
              uidValidity: sentBox.uidValidity,
              messageId: finalMsgId,
              subject,
              fromName: parsed.fromName || '我',
              fromAddr: parsed.fromAddr || account.email,
              toAddrs: parsed.toAddrs,
              ccAddrs: parsed.ccAddrs,
              receivedAt: receivedAt.toISOString(),
              size: candidate.size,
              bodyText: parsed.bodyText,
              hasAttachments: parsed.hasAttachments,
              attachNames: parsed.attachments.map((a) => a.name),
              caseId: caseRow.id,
            })
            if (!insertedMessageId) {
              run.skipped++
              continue
            }
            // 我方发出回复无需 AI 翻译
            store.setAnalysisState(insertedMessageId, 'done', '')
            store.touchCase(caseRow.id, { activityAt: receivedAt.toISOString(), addMessages: 1 })
            store.addRecord(caseRow.id, {
              kind: 'email',
              at: receivedAt.toISOString(),
              status: caseRow.status,
              action: '发出回复：' + summarizeSubject(subject, 60),
              detail: parsed.toAddrs ? '发送至 ' + parsed.toAddrs : '',
            })
            if (finalMsgId) knownIds.add(finalMsgId.toLowerCase())
            run.merged++
            run.sentMerged++
            run.caseId = caseRow.id
            run.done = run.created + run.merged
          }

          const nextSentLastUid = computeSafeLastUid(prevSentLastUid, sentUids, overflowSentUids)
          store.saveSyncState(sentMailbox, { uidValidity: String(sentBox.uidValidity || ''), lastUid: nextSentLastUid })
        }
      } catch (err) {
        log('扫描已发送文件夹失败（已跳过，不影响收件箱）：', err && err.message)
      }
    }

    const totalOverflow = overflowInboxUids.length + sentOverflowCount
    if (totalOverflow > 0) {
      run.phase = '本轮已到上限，剩余 ' + totalOverflow + ' 封下次继续'
    }

    await conn.logout()
    conn = null

    if (isLlmConfigured(getLlmConfig(store))) {
      const leftovers = store.pendingMessages(5)
      for (let i = 0; i < leftovers.length; i++) {
        run.phase = '补整理 ' + (i + 1) + '/' + leftovers.length
        const result = await analyzeOne(leftovers[i].id)
        if (result.ok) run.analyzed++
        else run.analyzeFailed++
      }
    }
    run.done = run.created + run.merged

    run.finishedAt = nowIso()
    run.phase = '完成'
    const summaryText =
      '新 ' +
      run.created +
      ' · 合并 ' +
      run.merged +
      (run.sentMerged ? '（含已发 ' + run.sentMerged + '）' : '') +
      ' · 跳过 ' +
      run.skipped +
      (run.reopened ? ' · 重开 ' + run.reopened : '') +
      (run.analyzed ? ' · 已译 ' + run.analyzed : '') +
      (run.analyzeFailed ? ' · 翻译失败 ' + run.analyzeFailed : '') +
      (totalOverflow > 0 ? ' · 余 ' + totalOverflow : '')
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

// ---------- 定时任务 ----------

function tick () {
  const store = state.store
  if (!store || state.running) return
  const account = getAccountConfig(store)
  if (!account || !account.email || !account.authCode) return

  const now = new Date()
  const anchor = atTime(now, account.scheduleTime)
  if (now < anchor) return

  const last = account.lastRunAt ? new Date(account.lastRunAt) : null
  if (last && last >= anchor) return
  runOnce(last ? 'scheduled' : 'initial').catch((err) => log('定时任务异常：', err && err.message))
}

function pruneExpiredSessions () {
  const store = state.store
  if (!store) return
  try {
    if (typeof store.pruneSessions === 'function') store.pruneSessions()
    else if (typeof store.pruneExpiredSessions === 'function') store.pruneExpiredSessions()
  } catch (err) {
    log('清理过期会话失败：', err && err.message)
  }
}

// ---------- 附件与导出 ----------

function saveUpload (caseId, file) {
  const raw = String((file && file.data) || '')
  const buffer = Buffer.from(raw, 'base64')
  if (!buffer.length) throw new Error('空文件：' + ((file && file.name) || ''))
  if (buffer.length > MAX_UPLOAD) throw new Error('单个文件不能超过 12MB：' + ((file && file.name) || ''))

  const dir = path.join(FILES_DIR, String(caseId))
  fs.mkdirSync(dir, { recursive: true })
  const safeName =
    String((file && file.name) || 'file')
      .replace(/[\\/:*?"<>|\r\n]/g, '_')
      .slice(-80) || 'file'
  const rawExt = path.extname(safeName).toLowerCase()
  const safeExt = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : ''
  const stored = `${crypto.randomUUID()}${safeExt}`
  fs.writeFileSync(path.join(dir, stored), buffer)
  return {
    file: path.join(String(caseId), stored),
    name: safeName,
    mime: String((file && file.mime) || 'application/octet-stream'),
    size: buffer.length,
  }
}

function caseMarkdown (store, caseRow) {
  const messages = store.messagesOfCase(caseRow.id)
  const records = store.recordsOfCase(caseRow.id)
  const lines = []
  lines.push('# ' + caseRow.title)
  lines.push('')
  lines.push('- 来源：' + sourceLabel(caseRow.source))
  lines.push('- 客户：' + (caseRow.customer || '—'))
  lines.push('- 日期：' + caseRow.primaryDate)
  lines.push('- 状态：' + statusLabel(caseRow.status))
  lines.push('')

  if (caseRow.summary) {
    lines.push('## 摘要')
    lines.push('')
    lines.push(caseRow.summary)
    lines.push('')
  }

  lines.push('## 内容')
  messages.forEach((mail, index) => {
    lines.push('')
    lines.push('### ' + (index + 1) + '. ' + (mail.subjectZh || mail.subject || '（无主题）'))
    lines.push('')
    lines.push('> ' + [mail.fromName, mail.fromAddr].filter(Boolean).join(' ') + ' · ' + mail.receivedAt)
    lines.push('')
    lines.push(mail.bodyText || '（空）')
    if (mail.bodyZh) {
      lines.push('')
      lines.push('**中文**')
      lines.push('')
      lines.push(mail.bodyZh)
    }
    if ((mail.attachments || []).length) {
      lines.push('')
      lines.push('附件：' + mail.attachments.map((item) => item.name).join('、'))
    }
  })

  if ((caseRow.asks || []).length) {
    lines.push('')
    lines.push('## 客户需要我们做什么')
    lines.push('')
    caseRow.asks.forEach((ask, index) => {
      lines.push(index + 1 + '. ' + ask.text + (ask.deadline ? '（截止 ' + ask.deadline + '）' : ''))
    })
  }

  if ((caseRow.suggestions || []).length) {
    lines.push('')
    lines.push('## 处理建议')
    lines.push('')
    caseRow.suggestions.forEach((item, index) => {
      lines.push(index + 1 + '. ' + item.text + (item.why ? '——' + item.why : ''))
    })
  }

  if (records.length) {
    lines.push('')
    lines.push('## 处理记录')
    lines.push('')
    records.forEach((record) => {
      lines.push('- ' + record.at + '　' + record.action + (record.detail ? '：' + record.detail : ''))
      if (record.nextStep) lines.push('  - 下一步：' + record.nextStep)
    })
  }

  lines.push('')
  return lines.join('\n')
}

function storageInfo () {
  let ok = false
  let error = ''
  if (state.store) ok = true
  else if (state.openError) error = IS_PROD ? '数据库不可用' : redactText(state.openError.message)
  return { file: path.basename(DB_FILE), ok, mode: 'sqlite-wal', error }
}

function summaryPayload () {
  const store = state.store
  const account = store ? getAccountConfig(store) : null
  const llmCfg = getLlmConfig(store)
  return {
    ok: true,
    configured: !!(account && account.email && account.authCode),
    llmConfigured: isLlmConfigured(llmCfg),
    llmModel: llmCfg.model || '',
    llmReasoningEffort: llmCfg.reasoningEffort || '',
    email: account ? account.email : '',
    accountEmail: account ? account.email : '',
    scheduleTime: account ? account.scheduleTime : '08:30',
    syncDays: account ? account.syncDays || SYNC_LOOKBACK_DAYS : SYNC_LOOKBACK_DAYS,
    internalDomains: account ? account.internalDomains || '' : '',
    unreadOnly: account ? Number(account.unreadOnly) === 1 : true,
    lastRunAt: account ? account.lastRunAt || '' : '',
    lastResult: account ? account.lastResult || '' : '',
    lastError: account ? account.lastError || '' : '',
    running: state.running,
    run: state.run,
    counts: store ? store.counts() : { open: 0, active: 0, waiting: 0, done: 0, doneRecent: 0, deleted: 0, today: 0 },
    storage: storageInfo(),
    version: VERSION,
  }
}

// ---------- 会话与鉴权 ----------

function getSessionFromReq (req) {
  const store = state.store
  if (!store) return null
  const cookies = parseCookies(req.headers.cookie || '')
  const token = cookies[SESSION_COOKIE_NAME]
  if (!token) return null
  const session = store.getSession(token)
  if (!session) return null
  if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) {
    try {
      store.deleteSession(token)
    } catch {
      // 忽略
    }
    return null
  }
  const user = session.user || (session.userId ? store.getUserById(session.userId) : null)
  if (!user) return null
  return { token, session, user }
}

function sanitizeUser (user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    role: user.role || 'admin',
  }
}

// ---------- 静态资源 ----------

function serveStatic (res, pathname) {
  const entry = STATIC_ASSETS.get(pathname)
  if (!entry) return false
  const root = path.resolve(PUBLIC_DIR)
  const full = path.resolve(PUBLIC_DIR, entry.file)
  if (!full.startsWith(root + path.sep)) {
    sendJson(res, 403, { ok: false, error: '非法路径' })
    return true
  }
  if (!fs.existsSync(full)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Not Found')
    return true
  }
  const data = fs.readFileSync(full)
  res.writeHead(200, {
    'content-type': entry.mime,
    'content-length': data.length,
    'cache-control': 'no-cache',
  })
  res.end(data)
  return true
}

// ---------- 认证路由 ----------

async function handleAuth (req, res, pathname, method) {
  const store = state.store

  if (pathname === '/api/auth/login' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const username = String(body.username || '').trim()
    const password = String(body.password || '')
    const remember = !!body.remember

    if (!username || !password) {
      return sendJson(res, 400, { ok: false, error: '请输入用户名和密码' })
    }

    const ip = clientIp(req)
    const limit = loginLimiter.check(ip)
    if (limit && limit.allowed === false) {
      const waitMin = Math.max(1, Math.ceil((limit.retryAfterSec || 60) / 60))
      return sendJson(
        res,
        429,
        {
          ok: false,
          error: `登录失败次数过多，请 ${waitMin} 分钟后再试`,
          retryAfterSec: limit.retryAfterSec,
        },
        { 'retry-after': String(limit.retryAfterSec || 60) },
      )
    }

    const user = store.findUserByUsername(username)
    if (!user || !verifyPassword(password, user.passwordHash)) {
      const failState = loginLimiter.fail(ip)
      if (failState && failState.retryAfterSec > 0) {
        const waitMin = Math.max(1, Math.ceil(failState.retryAfterSec / 60))
        return sendJson(
          res,
          429,
          {
            ok: false,
            error: `登录失败次数过多，请 ${waitMin} 分钟后再试`,
            retryAfterSec: failState.retryAfterSec,
          },
          { 'retry-after': String(failState.retryAfterSec) },
        )
      }
      return sendJson(res, 401, { ok: false, error: '用户名或密码错误' })
    }

    loginLimiter.reset(ip)
    const token = generateToken()
    const ttlSec = remember ? SESSION_TTL_REMEMBER_SEC : SESSION_TTL_NORMAL_SEC
    const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString()
    store.createSession({ token, userId: user.id, rememberMe: remember, expiresAt })

    const cookie = buildSessionCookie(token, {
      remember,
      maxAgeDays: 30,
      secure: isSecureRequest(req),
    })
    return sendJson(
      res,
      200,
      { ok: true, user: sanitizeUser(user), remember },
      { 'set-cookie': cookie },
    )
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    const cookies = parseCookies(req.headers.cookie || '')
    const token = cookies[SESSION_COOKIE_NAME]
    if (token && store) {
      try {
        store.deleteSession(token)
      } catch {
        // 忽略
      }
    }
    return sendJson(
      res,
      200,
      { ok: true },
      { 'set-cookie': buildClearSessionCookie({ secure: isSecureRequest(req) }) },
    )
  }

  if (pathname === '/api/auth/me' && method === 'GET') {
    const auth = getSessionFromReq(req)
    if (!auth) return sendJson(res, 401, { ok: false, error: '未登录' })
    return sendJson(res, 200, { ok: true, user: sanitizeUser(auth.user) })
  }

  if (pathname === '/api/auth/change-password' && method === 'POST') {
    const auth = getSessionFromReq(req)
    if (!auth) return sendJson(res, 401, { ok: false, error: '未登录' })
    const body = await readJson(req)
    const oldPassword = String(body.oldPassword || '')
    const newPassword = String(body.newPassword || '')

    if (!oldPassword || !newPassword) {
      return sendJson(res, 400, { ok: false, error: '请填写旧密码和新密码' })
    }
    if (newPassword.length < 6) {
      return sendJson(res, 400, { ok: false, error: '新密码长度至少 6 位' })
    }

    const fullUser = store.findUserByUsername(auth.user.username)
    if (!fullUser || !verifyPassword(oldPassword, fullUser.passwordHash)) {
      return sendJson(res, 400, { ok: false, error: '原密码不正确' })
    }

    const newHash = hashPassword(newPassword)
    store.updateUserPassword(auth.user.id, newHash)
    if (typeof store.deleteOtherSessions === 'function') {
      store.deleteOtherSessions(auth.user.id, auth.token)
    }
    return sendJson(res, 200, { ok: true })
  }

  return sendJson(res, 404, { ok: false, error: '未知认证路由：' + pathname })
}

// ---------- 业务路由 (/mail/*) ----------

async function handleMail (req, res, url, method) {
  const route = url.pathname.replace(/^\/mail/, '') || '/'
  const store = state.store

  if (route === '/summary' && method === 'GET') return sendJson(res, 200, summaryPayload())

  if (route === '/settings' && method === 'GET') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const account = getAccountConfig(store)
    const llmCfg = getLlmConfig(store)
    return sendJson(res, 200, {
      ok: true,
      email: account.email || '',
      hasAuthCode: !!account.authCode,
      authCodeMasked: maskSecret(account.authCode),
      imapHost: account.imapHost || 'imap.qiye.163.com',
      imapPort: account.imapPort || 993,
      syncDays: account.syncDays || SYNC_LOOKBACK_DAYS,
      scheduleTime: account.scheduleTime || '08:30',
      internalDomains: account.internalDomains || '',
      unreadOnly: Number(account.unreadOnly) === 1,
      llm: {
        baseUrl: llmCfg.baseUrl || '',
        hasApiKey: !!llmCfg.apiKey,
        apiKeyMasked: maskSecret(llmCfg.apiKey),
        model: llmCfg.model || '',
        reasoningEffort: llmCfg.reasoningEffort || '',
      },
    })
  }

  if (route === '/settings' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const patch = {}
    if (typeof body.email === 'string') patch.email = body.email.trim()
    if (typeof body.authCode === 'string' && body.authCode.trim()) patch.authCode = body.authCode.trim()
    if (typeof body.imapHost === 'string' && body.imapHost.trim()) patch.imapHost = body.imapHost.trim()
    if (body.imapPort) patch.imapPort = Math.max(1, Math.min(65535, Number(body.imapPort) || 993))
    if (body.syncDays) patch.syncDays = Math.max(1, Math.min(365, Number(body.syncDays) || SYNC_LOOKBACK_DAYS))
    if (typeof body.internalDomains === 'string') patch.internalDomains = body.internalDomains.trim()
    if (typeof body.scheduleTime === 'string' && /^\d{1,2}:\d{2}$/.test(body.scheduleTime)) {
      patch.scheduleTime = body.scheduleTime
    }
    if (typeof body.unreadOnly === 'boolean') patch.unreadOnly = body.unreadOnly ? 1 : 0
    store.saveAccount(patch)

    if (body.llm && typeof body.llm === 'object' && typeof store.saveLlmConfig === 'function') {
      const llmPatch = {}
      if (typeof body.llm.baseUrl === 'string') llmPatch.baseUrl = body.llm.baseUrl.trim()
      if (typeof body.llm.apiKey === 'string' && body.llm.apiKey.trim()) llmPatch.apiKey = body.llm.apiKey.trim()
      if (typeof body.llm.model === 'string') llmPatch.model = body.llm.model.trim()
      if (typeof body.llm.reasoningEffort === 'string') {
        llmPatch.reasoningEffort = normalizeReasoningEffort(body.llm.reasoningEffort)
      }
      store.saveLlmConfig(llmPatch)
    }

    return sendJson(res, 200, { ok: true })
  }

  if (route === '/account/test' && method === 'POST') {
    if (!enforceRateLimit(mailSyncLimiter, req, res, '邮箱同步/测试请求')) return
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const account = getAccountConfig(store)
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
      return sendJson(res, 200, { ok: false, error: IS_PROD ? '邮箱连接测试失败，请检查地址与授权码' : redactText(err && err.message ? err.message : String(err)) })
    }
  }

  if (route === '/llm/models' && method === 'POST') {
    if (!enforceRateLimit(aiAnalyzeLimiter, req, res, 'AI 模型列表请求')) return
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error, models: [] })
    const body = await readJson(req).catch(() => ({}))
    const saved = getLlmConfig(store)
    const cfg = {
      baseUrl: String((body && body.baseUrl) || saved.baseUrl || '').trim(),
      apiKey: String((body && body.apiKey) || saved.apiKey || '').trim(),
    }
    if (!cfg.baseUrl) {
      return sendJson(res, 200, { ok: false, error: '请先填写 Base URL', models: [] })
    }
    try {
      const result = await listLlmModels(cfg)
      if (!result.ok && IS_PROD) {
        return sendJson(res, 200, { ok: false, error: '获取模型列表失败，请检查 Base URL 与 API Key', models: [] })
      }
      return sendJson(res, 200, result)
    } catch (err) {
      return sendJson(res, 200, {
        ok: false,
        error: IS_PROD ? '获取模型列表失败，请检查 Base URL 与 API Key' : redactText(err && err.message ? err.message : String(err)),
        models: [],
      })
    }
  }

  if (route === '/llm/test' && method === 'POST') {
    if (!enforceRateLimit(aiAnalyzeLimiter, req, res, 'AI 摘要/分析请求')) return
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req).catch(() => ({}))
    const saved = getLlmConfig(store)
    const cfg = {
      baseUrl: String((body && body.baseUrl) || saved.baseUrl || '').trim(),
      apiKey: String((body && body.apiKey) || saved.apiKey || '').trim(),
      model: String((body && body.model) || saved.model || '').trim(),
    }
    if (!isLlmConfigured(cfg)) {
      return sendJson(res, 200, { ok: false, error: '请先填写完整的 Base URL、API Key 与 Model' })
    }
    try {
      const result = await testLlmConnection(cfg)
      return sendJson(res, 200, result && typeof result === 'object' ? { ok: true, ...result } : { ok: true })
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: IS_PROD ? 'AI 模型连接测试失败，请检查配置' : redactText(err && err.message ? err.message : String(err)) })
    }
  }

  if (route === '/run' && method === 'POST') {
    if (!enforceRateLimit(mailSyncLimiter, req, res, '邮箱同步请求')) return
    if (state.running) return sendJson(res, 409, { ok: false, error: '正在整理中' })
    const body = await readJson(req).catch(() => ({}))
    const days = Math.max(0, Math.min(365, Number(body && body.days) || 0))
    const result = await runOnce(days > 0 ? 'catchup' : 'manual', days > 0 ? { days } : {})
    return sendJson(res, result.ok ? 200 : 500, result)
  }

  if (route === '/analyze' && method === 'POST') {
    if (!enforceRateLimit(aiAnalyzeLimiter, req, res, 'AI 摘要/分析请求')) return
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const caseId = Number(body.caseId)
    if (!caseId) return sendJson(res, 400, { ok: false, error: '缺少 caseId' })

    const account = getAccountConfig(store)
    const myEmail = String((account && account.email) || '').trim().toLowerCase()
    const isOutgoing = (m) => {
      const mb = String((m && m.mailbox) || '').trim()
      if (mb && mb !== 'INBOX' && mb !== 'manual') return true
      const fromAddr = String((m && m.fromAddr) || '').trim().toLowerCase()
      return !!(myEmail && fromAddr && fromAddr === myEmail)
    }

    const messages = store.messagesOfCase(caseId)
    const targets = []
    for (const m of messages) {
      if (m.analysisState === 'done') continue
      if (isOutgoing(m)) {
        // 我方发出回复不做 AI 翻译，直接标为 done
        store.setAnalysisState(m.id, 'done', '')
        continue
      }
      targets.push(m)
    }
    if (!targets.length) return sendJson(res, 200, { ok: true, analyzed: 0, failed: 0 })

    let analyzed = 0
    let failed = 0
    for (const message of targets) {
      const result = await analyzeOne(message.id)
      if (result.ok) analyzed++
      else failed++
    }
    return sendJson(res, 200, { ok: true, analyzed, failed })
  }

  if (route === '/messages/reclean' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const result = store.recleanAllEmailBodies((html, text) => cleanEmailBody(html, text), filterAttachNames)
    return sendJson(res, 200, { ok: true, ...result })
  }

  if (route === '/clear' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    store.clearAll()
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/demo/seed' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    if (typeof store.seedDemoIfEmpty === 'function') {
      const result = store.seedDemoIfEmpty()
      return sendJson(res, 200, { ok: true, seeded: !!result })
    }
    return sendJson(res, 501, { ok: false, error: '当前存储层不支持演示数据填充' })
  }

  if (route === '/cases' && method === 'GET') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const params = url.searchParams
    const cases = store.listCases({
      status: params.get('status') || 'all',
      q: params.get('q') || '',
      from: params.get('from') || '',
      to: params.get('to') || '',
      sort: params.get('sort') || 'activity',
    })
    return sendJson(res, 200, { ok: true, cases, total: cases.length })
  }

  if (route === '/case' && method === 'GET') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const id = Number(url.searchParams.get('id'))
    if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
    const caseRow = store.getCase(id, true)
    if (!caseRow) return sendJson(res, 404, { ok: false, error: 'Case 不存在' })
    const account = getAccountConfig(store)
    const myEmail = String((account && account.email) || '').trim().toLowerCase()
    const messages = store.messagesOfCase(id).map((m) => {
      const mb = String(m.mailbox || '').trim()
      const isSentMb = !!(mb && mb !== 'INBOX' && mb !== 'manual')
      const fromAddr = String(m.fromAddr || '').trim().toLowerCase()
      const direction = (isSentMb || (myEmail && fromAddr && fromAddr === myEmail)) ? 'out' : 'in'
      const bodyText = m.kind === 'email' ? (cleanEmailBody('', m.bodyText) || m.bodyText) : m.bodyText
      const attachNames = m.kind === 'email' ? filterAttachNames(m.attachNames) : (m.attachNames || [])
      const hasAttachments = attachNames.length > 0 || (Array.isArray(m.attachments) && m.attachments.length > 0)
      return { ...m, direction, bodyText, attachNames, hasAttachments }
    })
    return sendJson(res, 200, {
      ok: true,
      case: caseRow,
      messages,
      records: store.recordsOfCase(id),
    })
  }

  if (route === '/file' && method === 'GET') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const id = Number(url.searchParams.get('id'))
    const row = store.getAttachment(id)
    if (!row) return sendJson(res, 404, { ok: false, error: '附件不存在' })
    const root = path.resolve(FILES_DIR)
    const full = path.resolve(FILES_DIR, row.file)
    if (!full.startsWith(root + path.sep)) return sendJson(res, 400, { ok: false, error: '非法路径' })
    if (!fs.existsSync(full)) return sendJson(res, 404, { ok: false, error: '文件已丢失' })
    const data = fs.readFileSync(full)
    const rawMime = String(row.mime || '').toLowerCase().split(';')[0].trim()
    const forceDownload = url.searchParams.get('download') === '1'
    const isSafeInlineImage = !forceDownload && SAFE_INLINE_IMAGE_MIMES.has(rawMime)
    const safeName = String(row.name || (isSafeInlineImage ? 'image' : 'attachment')).replace(/[\r\n"]/g, '_')
    res.writeHead(200, {
      'content-type': isSafeInlineImage ? rawMime : 'application/octet-stream',
      'content-disposition': isSafeInlineImage
        ? `inline; filename*=UTF-8''${encodeURIComponent(safeName)}`
        : `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
      'content-security-policy': "default-src 'none'; sandbox",
      'content-length': data.length,
      'cache-control': 'private, max-age=86400',
    })
    res.end(data)
    return
  }

  if (route === '/case/manual' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req, 25 * 1024 * 1024)
    const text = String(body.text || '').trim()
    const files = Array.isArray(body.files) ? body.files : []
    if (!text && !files.length) return sendJson(res, 400, { ok: false, error: '写点内容，或者加一张图片/附件' })

    const source = ['wechat', 'qq', 'other'].includes(body.source) ? body.source : 'other'
    const customer = String(body.customer || '').trim()
    const now = new Date()
    const fallback = files.length ? String(files[0].name || '图片') : '手动记录'
    const autoTitle = summarizeSubject(String(body.title || '').trim() || text || fallback, 22)
    const title = shortDate(now) + ' ' + autoTitle

    const caseId = store.createCase({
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

    const messageId = store.insertMessage({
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

    const saved = []
    for (const file of files) {
      try {
        const stored = saveUpload(caseId, file)
        store.addAttachment({ caseId, messageId, ...stored })
        saved.push(stored.name)
      } catch (err) {
        log('附件保存失败：', err && err.message)
      }
    }

    store.addRecord(caseId, {
      kind: 'manual',
      action: '手动创建（来源：' + sourceLabel(source) + '）',
      detail: [customer ? '联系人：' + customer : '', saved.length ? '附件 ' + saved.length + ' 个' : '']
        .filter(Boolean)
        .join(' · '),
    })

    if (text && isLlmConfigured(getLlmConfig(store))) {
      analyzeOne(messageId).catch((err) => log('手动事项整理失败：', err && err.message))
    }

    return sendJson(res, 200, { ok: true, caseId })
  }

  if (route === '/case/append' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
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
    const fallback = files.length ? String(files[0].name || '图片') : '追加消息'
    const subject = summarizeSubject(text || fallback, 24)

    const messageId = store.insertMessage({
      mailbox: 'manual',
      kind: 'text',
      source,
      uid: store.nextManualUid(),
      uidValidity: '',
      messageId: '',
      subject,
      fromName: String(body.customer || existing.customer || '').trim(),
      fromAddr: '',
      receivedAt: now.toISOString(),
      size: Buffer.byteLength(text, 'utf8'),
      bodyText: text,
      hasAttachments: files.length > 0,
      attachNames: files.map((item) => String(item.name || '')),
      caseId,
    })

    const saved = []
    for (const file of files) {
      try {
        const stored = saveUpload(caseId, file)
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
      detail: [summarizeSubject(text, 40), saved.length ? '附件 ' + saved.length + ' 个' : '']
        .filter(Boolean)
        .join(' · '),
    })

    if (text && isLlmConfigured(getLlmConfig(store))) {
      analyzeOne(messageId, { setTitle: false, priorSummary: existing.summary || '' }).catch((err) =>
        log('追加消息整理失败：', err && err.message),
      )
    }

    return sendJson(res, 200, { ok: true, messageId })
  }

  if (route === '/case/split' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const messageId = Number(body.messageId)
    if (!messageId) return sendJson(res, 400, { ok: false, error: '缺少 messageId' })
    const newCaseId = store.splitMessage(messageId)
    if (!newCaseId) return sendJson(res, 400, { ok: false, error: '只有包含多封邮件的事项才能拆' })
    return sendJson(res, 200, { ok: true, caseId: newCaseId })
  }

  if (route === '/case/restore' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const id = Number(body.id)
    if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
    store.restoreCase(id)
    store.addRecord(id, { kind: 'status', action: '从回收站恢复' })
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/case/analysis' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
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

  if (route === '/case/state' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const id = Number(body.id)
    if (!id || !STATUSES.includes(body.status)) return sendJson(res, 400, { ok: false, error: '参数不完整' })
    store.setState(id, body.status)
    store.addRecord(id, {
      kind: 'status',
      status: body.status,
      action:
        body.status === 'done'
          ? '标记完成，移入「已完成」'
          : body.status === 'muted'
            ? '停止追踪 / 已转交同事'
            : '状态改为「' + statusLabel(body.status) + '」',
    })
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/case/status' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const id = Number(body.id)
    if (!id || !STATUSES.includes(body.status)) return sendJson(res, 400, { ok: false, error: '参数不完整' })
    store.setStatus(id, body.status)
    store.addRecord(id, { kind: 'status', status: body.status, action: '状态改为「' + statusLabel(body.status) + '」' })
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/case/pin' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const id = Number(body.id)
    if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
    store.setPinned(id, body.pinned !== false)
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/case/record' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const id = Number(body.id)
    const action = String(body.action || '').trim()
    if (!id || !action) return sendJson(res, 400, { ok: false, error: '请填写「做了什么」' })
    store.addRecord(id, {
      kind: 'manual',
      at: body.at ? new Date(body.at).toISOString() : nowIso(),
      status: body.status || '',
      action,
      detail: String(body.detail || '').trim(),
      nextStep: String(body.nextStep || '').trim(),
    })
    if (body.status && STATUSES.includes(body.status)) store.setState(id, body.status)
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/case/complete' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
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
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const id = Number(body.id)
    if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
    if (body.hard) {
      for (const file of store.attachmentFilesOfCase(id)) {
        try {
          const full = path.resolve(FILES_DIR, file)
          if (full.startsWith(path.resolve(FILES_DIR) + path.sep) && fs.existsSync(full)) fs.unlinkSync(full)
        } catch {
          // 文件删不掉不影响记录删除
        }
      }
      store.deleteCase(id)
    } else store.softDeleteCase(id)
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/message/delete' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const messageId = Number(body.messageId)
    if (!messageId) return sendJson(res, 400, { ok: false, error: '缺少 messageId' })
    const removed = store.deleteMessage(messageId)
    if (!removed) return sendJson(res, 404, { ok: false, error: '消息不存在' })
    for (const file of removed.files || []) {
      try {
        const full = path.resolve(FILES_DIR, file)
        if (full.startsWith(path.resolve(FILES_DIR) + path.sep) && fs.existsSync(full)) fs.unlinkSync(full)
      } catch {
        // 文件删不掉不影响记录删除
      }
    }
    if (removed.caseId) {
      store.addRecord(removed.caseId, {
        kind: 'status',
        action: '删除了一条消息',
        detail: summarizeSubject(removed.subject, 40),
      })
    }
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/record/update' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const id = Number(body.id)
    const action = String(body.action || '').trim()
    if (!id || !action) return sendJson(res, 400, { ok: false, error: '请填写「做了什么」' })
    const nextStatus = body.status && STATUSES.includes(body.status) ? body.status : ''
    const updated = store.updateRecord(id, {
      action,
      detail: String(body.detail || '').trim(),
      nextStep: String(body.nextStep || '').trim(),
      status: nextStatus,
    })
    if (!updated) return sendJson(res, 404, { ok: false, error: '记录不存在' })
    const caseId = Number(body.caseId)
    if (caseId && nextStatus) store.setState(caseId, nextStatus)
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/record/delete' && method === 'POST') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const id = Number(body.id)
    if (!id) return sendJson(res, 400, { ok: false, error: '缺少 id' })
    store.deleteRecord(id)
    return sendJson(res, 200, { ok: true })
  }

  if (route === '/chat' && method === 'POST') {
    if (!enforceRateLimit(aiChatLimiter, req, res, 'AI 对话请求')) return
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const body = await readJson(req)
    const caseId = Number(body.caseId)
    const messages = Array.isArray(body.messages) ? body.messages : []
    if (!caseId) return sendJson(res, 400, { ok: false, error: '缺少 caseId' })
    if (!messages.length) return sendJson(res, 400, { ok: false, error: '请输入提问内容' })
    const caseRow = store.getCase(caseId, true)
    if (!caseRow) return sendJson(res, 404, { ok: false, error: 'Case 不存在' })
    const llmCfg = getLlmConfig(store)
    const overrideModel = typeof body.model === 'string' ? body.model.trim() : ''
    const overrideEffort = typeof body.reasoningEffort === 'string'
      ? normalizeReasoningEffort(body.reasoningEffort)
      : llmCfg.reasoningEffort
    const effectiveCfg = {
      ...llmCfg,
      model: overrideModel || llmCfg.model,
      reasoningEffort: overrideEffort,
    }
    if (!isLlmConfigured(effectiveCfg)) {
      return sendJson(res, 400, { ok: false, error: '请先在「系统设置 → AI 模型」中配置 API Key 与模型' })
    }
    try {
      const reply = await chatWithCase(
        effectiveCfg,
        {
          caseRow,
          messages: store.messagesOfCase(caseId),
          records: store.recordsOfCase(caseId),
        },
        messages,
      )
      return sendJson(res, 200, {
        ok: true,
        reply,
        model: effectiveCfg.model,
        reasoningEffort: effectiveCfg.reasoningEffort || '',
      })
    } catch (err) {
      log('AI 对话失败：', err)
      return sendJson(res, 500, { ok: false, error: publicErrorMessage(err, 'AI 对话服务暂时不可用，请稍后再试') })
    }
  }

  if (route === '/export' && method === 'GET') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const id = Number(url.searchParams.get('id'))
    const caseRow = store.getCase(id, true)
    if (!caseRow) return sendJson(res, 404, { ok: false, error: 'Case 不存在' })
    const markdown = caseMarkdown(store, caseRow)
    return sendDownload(res, (caseRow.title || 'case').replace(/[\\/:*?"<>|]/g, '_') + '.md', 'text/markdown', markdown)
  }

  if (route === '/export/all' && method === 'GET') {
    if (!store) return sendJson(res, 500, { ok: false, error: storageInfo().error })
    const cases = store.listCases({ status: 'all' }).concat(store.listCases({ status: 'deleted' }))
    const dump = {
      exportedAt: nowIso(),
      version: VERSION,
      cases: cases.map((caseRow) => ({
        ...caseRow,
        messages: store.messagesOfCase(caseRow.id),
        records: store.recordsOfCase(caseRow.id),
      })),
    }
    return sendDownload(
      res,
      'mail-cases-' + todayString() + '.json',
      'application/json',
      JSON.stringify(dump, null, 2),
    )
  }

  return sendJson(res, 404, { ok: false, error: '未知路由：' + route })
}

// ---------- 请求分发 ----------

async function handleRequest (req, res) {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`)
  const pathname = url.pathname
  const method = (req.method || 'GET').toUpperCase()

  try {
    // 0. 全局基础安全响应头与严格 CORS 校验
    applySecurityHeaders(req, res)
    const cors = evaluateCors(req)
    for (const [k, v] of Object.entries(cors.headers)) {
      res.setHeader(k, v)
    }
    const isApiRoute = pathname.startsWith('/api/') || pathname === '/mail' || pathname.startsWith('/mail/')
    if (!cors.allowed) {
      if (method === 'OPTIONS' || isApiRoute) {
        return sendJson(res, 403, { ok: false, error: '不允许的跨域请求来源' })
      }
    }
    if (method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    // 1. 静态资源（公开）
    if (method === 'GET' || method === 'HEAD') {
      if (serveStatic(res, pathname)) return
    }

    // 2. 公开认证路由（仅登录与登出）
    if ((pathname === '/api/auth/login' || pathname === '/api/auth/logout') && method === 'POST') {
      await handleAuth(req, res, pathname, method)
      return
    }

    // 3. 全局鉴权守卫：所有其余 /api/* 与 /mail/* 业务接口均需登录
    if (isApiRoute) {
      const auth = getSessionFromReq(req)
      if (!auth) {
        return sendJson(res, 401, { ok: false, error: '未登录，请先登录' })
      }
      if (pathname.startsWith('/api/auth/')) {
        await handleAuth(req, res, pathname, method)
        return
      }
      if (pathname === '/mail' || pathname.startsWith('/mail/')) {
        await handleMail(req, res, url, method)
        return
      }
      return sendJson(res, 404, { ok: false, error: 'Not Found: ' + pathname })
    }

    // 4. 其它未知路径
    sendJson(res, 404, { ok: false, error: 'Not Found' })
  } catch (err) {
    if (err && (err.statusCode === 400 || err.statusCode === 413)) {
      return sendJson(res, err.statusCode, { ok: false, error: err.message || '请求无效' })
    }
    log('路由异常：', err)
    sendJson(res, 500, { ok: false, error: publicErrorMessage(err, '服务器内部错误') })
  }
}

// ---------- 启动与优雅退出 ----------

function main () {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.mkdirSync(FILES_DIR, { recursive: true })

  if (IS_PROD && AUTH_SECRET.length < 32) {
    log('安全检查失败：NODE_ENV=production 时必须在 .env 中配置至少 32 位的 AUTH_SECRET')
    process.exit(1)
  }

  let effectiveAuthSecret = AUTH_SECRET
  if (!effectiveAuthSecret) {
    effectiveAuthSecret = loadOrCreateSecretKey(DATA_DIR).toString('hex')
    log('[警告] 未配置 AUTH_SECRET，当前仅在开发模式下使用本机密钥文件；上线前请务必在 .env 中设置 AUTH_SECRET')
  }

  let adminCreated = false
  let adminSynced = false
  let generatedDevPassword = ''
  try {
    state.store = new WebStore(DB_FILE, DATA_DIR, {
      authSecret: effectiveAuthSecret,
      encryptionKey: ENCRYPTION_KEY || effectiveAuthSecret,
    })

    if (state.store.userCount() === 0) {
      let initPass = ADMIN_PASSWORD
      if (!initPass) {
        if (IS_PROD) {
          log('安全检查失败：生产环境首次启动必须在 .env 中配置 ADMIN_PASSWORD')
          state.store.close()
          process.exit(1)
        }
        initPass = crypto.randomBytes(12).toString('base64url')
        generatedDevPassword = initPass
      }
      const adminResult = state.store.ensureDefaultAdmin(ADMIN_USERNAME, initPass)
      adminCreated = !!(adminResult && adminResult.created)
    } else if (ADMIN_PASSWORD_SYNC && ADMIN_PASSWORD) {
      const syncResult = state.store.ensureDefaultAdmin(ADMIN_USERNAME, ADMIN_PASSWORD, { syncExisting: true })
      adminSynced = !!(syncResult && syncResult.synced)
    }

    state.store.seedDemoIfEmpty()
    pruneExpiredSessions()
  } catch (err) {
    state.openError = err instanceof Error ? err : new Error(String(err))
    log('初始化数据库失败：', state.openError.message)
    process.exit(1)
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      log('未捕获异常：', err)
      sendJson(res, 500, { ok: false, error: publicErrorMessage(err, '服务器内部错误') })
    })
  })

  const tickTimer = setInterval(tick, TICK_INTERVAL_MS)
  const pruneTimer = setInterval(pruneExpiredSessions, PRUNE_INTERVAL_MS)

  server.listen(PORT, HOST, () => {
    const lanUrls = getLanUrls(PORT)
    console.log('')
    console.log('╔══════════════════════════════════════════════════════╗')
    console.log('║       dsh-mail-cases 独立 Web 服务已启动             ║')
    console.log('╠══════════════════════════════════════════════════════╣')
    console.log(`║ 监听地址 : http://${HOST}:${PORT} (${IS_PROD ? 'production' : 'development'})`)
    if (!IS_PROD) {
      for (const u of lanUrls) {
        console.log(`║ 局域网   : ${u}`)
      }
    }
    console.log(`║ CORS 白名单: ${ALLOWED_ORIGINS.size ? Array.from(ALLOWED_ORIGINS).join(', ') : '仅同源'}`)
    console.log(`║ 登录限流 : ${LOGIN_MAX_ATTEMPTS} 次 / ${LOGIN_WINDOW_MINUTES} 分钟（按 IP）`)
    console.log(`║ 版本号   : ${VERSION}`)
    if (adminCreated) {
      console.log('╠══════════════════════════════════════════════════════╣')
      console.log(`║ [首次启动] 已创建管理员账号：${ADMIN_USERNAME}`)
      if (generatedDevPassword) {
        console.log(`║ [开发模式] 未设置 ADMIN_PASSWORD，已生成一次性密码：`)
        console.log(`║ 密码     : ${generatedDevPassword}`)
      } else {
        console.log(`║ 密码     : （来自环境变量 ADMIN_PASSWORD，已隐藏）`)
      }
    } else if (adminSynced) {
      console.log('╠══════════════════════════════════════════════════════╣')
      console.log(`║ [已同步] 管理员账号密码已从 .env 更新：${ADMIN_USERNAME}`)
    }
    console.log('╚══════════════════════════════════════════════════════╝')
    console.log('')

    Promise.resolve()
      .then(() => tick())
      .catch((err) => log('启动检查失败：', err && err.message))
  })

  let shuttingDown = false
  const shutdown = (signal) => {
    if (shuttingDown) return
    shuttingDown = true
    log(`收到 ${signal}，正在关闭服务...`)
    clearInterval(tickTimer)
    clearInterval(pruneTimer)
    server.close(() => {
      if (state.store) state.store.close()
      log('服务已安全退出。')
      process.exit(0)
    })
    setTimeout(() => {
      if (state.store) state.store.close()
      process.exit(0)
    }, 5000).unref()
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

main()
