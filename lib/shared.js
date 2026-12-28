// 跨宿主共享纯工具与附件/导出逻辑（供 DSH 桌面插件 lib/index.js 与独立 Web 服务 web/server.js 共用）。

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const SAFE_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
])

const STATUS_LABELS = {
  todo: '未开始',
  doing: '处理中',
  waiting: '等待客户',
  done: '已完成',
  muted: '已转交 / 停止追踪',
}

const SOURCE_LABELS = {
  email: '邮箱',
  wechat: '微信',
  qq: 'QQ',
  other: '其他',
}

export function nowIso () {
  return new Date().toISOString()
}

export function safeIsoDate (value, fallback = '') {
  if (!value) return fallback || nowIso()
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? (fallback || nowIso()) : d.toISOString()
}

export function shortDate (date) {
  const d = date instanceof Date ? date : new Date(date)
  return (
    String(d.getFullYear()).slice(2) +
    '/' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '/' +
    String(d.getDate()).padStart(2, '0')
  )
}

export function summarizeSubject (subject, max = 42) {
  const clean = String(subject || '')
    .replace(/^\s*((re|fw|fwd|aw|sv)\s*[:：]\s*)+/gi, '')
    .replace(/^\s*(答复|回复|转发)\s*[:：]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return '（无主题）'
  return clean.length > max ? clean.slice(0, max) + '…' : clean
}

export function customerOf (fromName, fromAddr) {
  const name = String(fromName || '').trim()
  if (name) return name
  const domain = String(fromAddr || '').split('@')[1] || ''
  return domain || String(fromAddr || '')
}

export function addressOf (value) {
  const text = String(value || '')
  const angled = /<([^>]+)>/.exec(text)
  return (angled ? angled[1] : text).trim().toLowerCase()
}

export function atTime (base, hhmm) {
  const [hour, minute] = String(hhmm || '08:30')
    .split(':')
    .map((x) => Number(x))
  const d = new Date(base)
  d.setHours(Number.isFinite(hour) ? hour : 8, Number.isFinite(minute) ? minute : 30, 0, 0)
  return d
}

export function statusLabel (status) {
  return STATUS_LABELS[status] || String(status || '')
}

export function sourceLabel (source) {
  return SOURCE_LABELS[source] || '其他'
}

export function stripDataUrlPrefix (raw) {
  return String(raw || '').replace(/^data:[^;,]*;base64,/i, '').trim()
}

export function saveUploadFile (filesDir, caseId, file, { maxBytes = 12 * 1024 * 1024 } = {}) {
  const raw = stripDataUrlPrefix(file && file.data)
  const buffer = Buffer.from(raw, 'base64')
  if (!buffer.length) throw new Error('空文件：' + ((file && file.name) || ''))
  if (buffer.length > maxBytes) throw new Error('单个文件不能超过 12MB：' + ((file && file.name) || ''))

  const dir = path.join(filesDir, String(caseId))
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

export function removeStoredFiles (filesDir, relFiles = [], caseId = 0) {
  const root = path.resolve(filesDir)
  for (const file of relFiles) {
    if (!file) continue
    try {
      const full = path.resolve(filesDir, file)
      if (full.startsWith(root + path.sep) && fs.existsSync(full)) fs.unlinkSync(full)
    } catch {
      // 文件删除失败不阻断数据库清理
    }
  }
  if (caseId) {
    try {
      const caseDir = path.resolve(filesDir, String(caseId))
      if (caseDir.startsWith(root + path.sep) && fs.existsSync(caseDir)) {
        fs.rmSync(caseDir, { recursive: true, force: true })
      }
    } catch {
      // 忽略空目录清理错误
    }
  }
}

export function clearFilesDirectory (filesDir) {
  const root = path.resolve(filesDir)
  if (!fs.existsSync(root)) return
  for (const entry of fs.readdirSync(root)) {
    try {
      const full = path.resolve(root, entry)
      if (full.startsWith(root + path.sep)) fs.rmSync(full, { recursive: true, force: true })
    } catch {
      // 忽略单个占用错误
    }
  }
}

export function streamAttachmentFile (req, res, filesDir, row, { forceDownload = false, sandboxCsp = false } = {}) {
  const root = path.resolve(filesDir)
  const full = path.resolve(filesDir, String(row.file || ''))
  if (!full.startsWith(root + path.sep)) return { status: 400, error: '非法路径' }

  let stat
  try {
    stat = fs.statSync(full)
  } catch {
    return { status: 404, error: '文件已丢失' }
  }
  if (!stat.isFile()) return { status: 404, error: '文件已丢失' }

  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`
  const rawMime = String(row.mime || '').toLowerCase().split(';')[0].trim()
  const isSafeInlineImage = !forceDownload && SAFE_INLINE_IMAGE_MIMES.has(rawMime)
  const safeName = String(row.name || (isSafeInlineImage ? 'image' : 'attachment')).replace(/[\r\n"]/g, '_')

  const headers = {
    'content-type': isSafeInlineImage ? rawMime : (sandboxCsp ? 'application/octet-stream' : (row.mime || 'application/octet-stream')),
    'content-disposition': isSafeInlineImage
      ? `inline; filename*=UTF-8''${encodeURIComponent(safeName)}`
      : `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    'cache-control': 'private, max-age=86400',
    etag,
  }
  if (sandboxCsp) headers['content-security-policy'] = "default-src 'none'; sandbox"

  if (req && req.headers && req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers)
    res.end()
    return { status: 304 }
  }

  headers['content-length'] = stat.size
  res.writeHead(200, headers)
  if (req && (req.method || '').toUpperCase() === 'HEAD') {
    res.end()
    return { status: 200 }
  }

  const stream = fs.createReadStream(full)
  stream.on('error', () => {
    if (!res.writableEnded) res.destroy()
  })
  stream.pipe(res)
  return { status: 200 }
}

export function caseMarkdown (store, caseRow) {
  const messages = store.messagesOfCase(caseRow.id)
  const records = store.recordsOfCase(caseRow.id)
  const lines = [
    '# ' + caseRow.title,
    '',
    '- 来源：' + sourceLabel(caseRow.source),
    '- 客户：' + (caseRow.customer || '—'),
    '- 日期：' + caseRow.primaryDate,
    '- 状态：' + statusLabel(caseRow.status),
    '',
  ]

  if (caseRow.summary) {
    lines.push('## 摘要', '', caseRow.summary, '')
  }

  lines.push('## 内容')
  messages.forEach((mail, index) => {
    lines.push(
      '',
      '### ' + (index + 1) + '. ' + (mail.subjectZh || mail.subject || '（无主题）'),
      '',
      '> ' + [mail.fromName, mail.fromAddr].filter(Boolean).join(' ') + ' · ' + mail.receivedAt,
      '',
      mail.bodyText || '（空）',
    )
    if (mail.bodyZh) {
      lines.push('', '**中文**', '', mail.bodyZh)
    }
    const attList = (mail.attachments || []).length
      ? mail.attachments.map((item) => item.name)
      : (mail.attachNames || [])
    if (attList.length) {
      lines.push('', '附件：' + attList.join('、'))
    }
  })

  if ((caseRow.asks || []).length) {
    lines.push('', '## 客户需要我们做什么', '')
    caseRow.asks.forEach((ask, index) => {
      lines.push(index + 1 + '. ' + ask.text + (ask.deadline ? '（截止 ' + ask.deadline + '）' : ''))
    })
  }

  if ((caseRow.suggestions || []).length) {
    lines.push('', '## 处理建议', '')
    caseRow.suggestions.forEach((item, index) => {
      lines.push(index + 1 + '. ' + item.text + (item.why ? '——' + item.why : ''))
    })
  }

  if (records.length) {
    lines.push('', '## 处理记录', '')
    records.forEach((record) => {
      lines.push('- ' + record.at + '　' + record.action + (record.detail ? '：' + record.detail : ''))
      if (record.nextStep) lines.push('  - 下一步：' + record.nextStep)
    })
  }

  lines.push('')
  return lines.join('\n')
}

export function sendJson (res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(payload))
}

export function sendDownload (res, filename, contentType, body) {
  res.writeHead(200, {
    'content-type': contentType + '; charset=utf-8',
    'content-disposition': "attachment; filename=\"export\"; filename*=UTF-8''" + encodeURIComponent(filename),
    'cache-control': 'no-store',
  })
  res.end(body)
}

export async function readJson (req, maxBytes = 2 * 1024 * 1024) {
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
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    const err = new Error('无效的 JSON 请求体')
    err.statusCode = 400
    throw err
  }
}
