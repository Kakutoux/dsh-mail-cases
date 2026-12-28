// 邮件解析：拆头、解编码字（=?GBK?B?...?=）、走 multipart、解传输编码与字符集。
// 附件段不分配大块 Base64 解码 Buffer，直接做零拷贝体积估算。

import { cleanEmailBody, stripHtmlQuotes, isJunkAttachmentName, isSystemJunkAttachment } from './clean-body.js'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function parseMessage (raw) {
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw || ''), 'utf8')
  const { headerText, body } = splitHeaderBody(buffer)
  const headers = parseHeaders(headerText)

  const out = { text: '', html: '', attachments: [] }
  walk(headers, body, 0, out, false)

  const from = parseAddress(headers.from || '')
  const to = splitAddresses(headers.to || '')
  const cc = splitAddresses(headers.cc || '')

  const strippedHtml = out.html ? stripHtmlQuotes(out.html) : null
  const cleanedHtmlLower = strippedHtml ? strippedHtml.html.toLowerCase() : ''
  const filteredAttachments = out.attachments
    .filter((att) => {
      const name = String(att.name || '').trim()
      if (isSystemJunkAttachment(name)) return false
      const isImage = String(att.type || '').toLowerCase().startsWith('image/')
      if (!isImage) return true
      const isInlineLike = !att.isExplicitAttachment && (att.isInline || att.inRelated || !!att.contentId)
      if (isJunkAttachmentName(name) && (isInlineLike || att.size < 150 * 1024)) {
        return false
      }
      if (isInlineLike) {
        const cid = String(att.contentId || '').trim().toLowerCase()
        const referencedInCleaned = !!(cid && cleanedHtmlLower && cleanedHtmlLower.includes('cid:' + cid))
        if (!referencedInCleaned || att.size < 25 * 1024 || isJunkAttachmentName(name)) {
          return false
        }
      }
      return true
    })
    .map(({ name, type, size }) => ({ name, type, size }))

  return {
    subject: decodeWords(headers.subject || '').replace(/\s+/g, ' ').trim(),
    fromName: from.name,
    fromAddr: from.addr,
    toAddrs: to.join(', '),
    ccAddrs: cc.join(', '),
    date: parseDateHeader(headers.date),
    messageId: stripBrackets(headers['message-id'] || ''),
    inReplyTo: stripBrackets(headers['in-reply-to'] || ''),
    references: String(headers.references || '')
      .split(/\s+/)
      .map(stripBrackets)
      .filter(Boolean),
    bodyText: cleanEmailBody(out.html, out.text, strippedHtml),
    hasAttachments: filteredAttachments.length > 0,
    attachments: filteredAttachments,
  }
}

export function splitHeaderBody (buffer) {
  const crlf = buffer.indexOf('\r\n\r\n')
  if (crlf >= 0) return { headerText: buffer.subarray(0, crlf).toString('utf8'), body: buffer.subarray(crlf + 4) }
  const lf = buffer.indexOf('\n\n')
  if (lf >= 0) return { headerText: buffer.subarray(0, lf).toString('utf8'), body: buffer.subarray(lf + 2) }
  return { headerText: buffer.toString('utf8'), body: Buffer.alloc(0) }
}

export function parseHeaders (text) {
  const headers = {}
  const lines = String(text || '').split(/\r?\n/)
  let current = ''
  for (const line of lines) {
    if (/^[ \t]/.test(line) && current) {
      headers[current] += ' ' + line.trim()
      continue
    }
    const match = /^([^:]+):\s*([\s\S]*)$/.exec(line)
    if (!match) continue
    current = match[1].trim().toLowerCase()
    const value = match[2].trim()
    headers[current] = headers[current] ? headers[current] + ', ' + value : value
  }
  return headers
}

export function decodeWords (value) {
  if (!value) return ''
  return String(value).replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (whole, charset, enc, payload) => {
    try {
      const bytes =
        enc.toUpperCase() === 'B'
          ? Buffer.from(payload, 'base64')
          : qpToBuffer(Buffer.from(payload.replace(/_/g, ' '), 'latin1'))
      return decodeCharset(bytes, charset) || whole
    } catch {
      return whole
    }
  })
}

function parseAddress (value) {
  const text = decodeWords(value || '').trim()
  if (!text) return { name: '', addr: '' }
  const angled = /^(.*?)<([^>]+)>/.exec(text)
  if (angled) {
    return { name: angled[1].replace(/^["']|["']$/g, '').trim(), addr: angled[2].trim() }
  }
  return { name: '', addr: text }
}

function splitAddresses (value) {
  return decodeWords(value || '')
    .split(',')
    .map((part) => {
      const angled = /<([^>]+)>/.exec(part)
      return (angled ? angled[1] : part).trim()
    })
    .filter(Boolean)
}

export function parseDateHeader (value) {
  if (!value) return new Date()
  const direct = new Date(value)
  if (!Number.isNaN(direct.getTime())) return direct
  const m = /(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?\s*(?:([+-])(\d{2})(\d{2}))?/.exec(value)
  if (m) {
    const month = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase())
    if (month < 0) return new Date()
    const utc = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] || 0))
    const offset = m[7] ? (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) * 60000 : 0
    return new Date(utc - offset)
  }
  return new Date()
}

function stripBrackets (value) {
  return String(value || '').trim().replace(/^<|>$/g, '')
}

function parseContentType (value) {
  const text = String(value || '').trim()
  if (!text) return { type: 'text/plain', params: {} }
  const parts = text.split(';')
  const params = {}
  for (let i = 1; i < parts.length; i++) {
    const m = /^\s*([^=]+)=(.*)$/.exec(parts[i])
    if (!m) continue
    params[m[1].trim().toLowerCase()] = m[2].trim().replace(/^"|"$/g, '')
  }
  return { type: (parts[0] || 'text/plain').trim().toLowerCase(), params }
}

// 零分配估算解码体积：避免为 20MB 附件分配完整 Base64 字符串和解码 Buffer 后再丢弃
function estimateDecodedSize (body, encoding) {
  const kind = String(encoding || '').trim().toLowerCase()
  if (kind === 'base64') {
    let validChars = 0
    let pad = 0
    for (let i = 0; i < body.length; i++) {
      const c = body[i]
      if (
        (c >= 0x41 && c <= 0x5a) || // A-Z
        (c >= 0x61 && c <= 0x7a) || // a-z
        (c >= 0x30 && c <= 0x39) || // 0-9
        c === 0x2b || c === 0x2f // + /
      ) {
        validChars++
      } else if (c === 0x3d) { // =
        validChars++
        if (pad < 2) pad++
      }
    }
    return Math.max(0, Math.floor((validChars * 3) / 4) - pad)
  }
  return body.length
}

function walk (headers, body, depth, out, inRelated = false) {
  if (depth > 8) return
  const contentType = parseContentType(headers['content-type'])
  if (contentType.type.startsWith('multipart/')) {
    const boundary = contentType.params.boundary
    if (!boundary) return
    const nextInRelated = inRelated || contentType.type === 'multipart/related'
    for (const part of splitMultipart(body, boundary)) {
      const { headerText, body: partBody } = splitHeaderBody(part)
      walk(parseHeaders(headerText), partBody, depth + 1, out, nextInRelated)
    }
    return
  }

  const disposition = String(headers['content-disposition'] || '')
  const contentId = stripBrackets(headers['content-id'] || '')
  const fileName = decodeWords(
    parseParam(disposition, 'filename') || parseParam(headers['content-type'] || '', 'name') || '',
  )
  const isExplicitAttachment = /^attachment/i.test(disposition)
  const isInline = /^inline/i.test(disposition)
  const isAttachment = isExplicitAttachment || !!fileName || !contentType.type.startsWith('text/')

  if (isAttachment) {
    out.attachments.push({
      name: fileName || contentType.params.name || '未命名附件',
      type: contentType.type,
      size: estimateDecodedSize(body, headers['content-transfer-encoding']),
      contentId,
      isExplicitAttachment,
      isInline,
      inRelated,
    })
    return
  }

  if ((contentType.type === 'text/plain' && !out.text) || (contentType.type === 'text/html' && !out.html)) {
    const data = decodeTransfer(body, headers['content-transfer-encoding'])
    if (contentType.type === 'text/plain') out.text = decodeCharset(data, contentType.params.charset).trim()
    else out.html = decodeCharset(data, contentType.params.charset)
  }
}

function parseParam (text, name) {
  const m = new RegExp(name + '\\*?\\s*=\\s*("([^"]*)"|[^;]+)', 'i').exec(String(text || ''))
  if (!m) return ''
  return (m[2] !== undefined ? m[2] : m[1]).trim()
}

// 基于 Buffer.indexOf 的零字符串转换 Multipart 切片：杜绝 25MB 邮件整体转 latin1 字符串与二次 Buffer 拷贝
function splitMultipart (body, boundary) {
  const marker = Buffer.from('--' + boundary, 'latin1')
  const parts = []
  let pos = body.indexOf(marker)
  if (pos < 0) return parts

  while (pos >= 0) {
    const afterMarker = pos + marker.length
    if (body[afterMarker] === 0x2d && body[afterMarker + 1] === 0x2d) break // '--' 结束边界
    let start = afterMarker
    if (body[start] === 0x0d && body[start + 1] === 0x0a) start += 2
    else if (body[start] === 0x0a) start += 1

    const nextPos = body.indexOf(marker, start)
    if (nextPos < 0) break

    let end = nextPos
    if (end >= start + 2 && body[end - 2] === 0x0d && body[end - 1] === 0x0a) end -= 2
    else if (end >= start + 1 && body[end - 1] === 0x0a) end -= 1

    parts.push(body.subarray(start, end))
    pos = nextPos
  }
  return parts
}

function decodeTransfer (body, encoding) {
  const kind = String(encoding || '').trim().toLowerCase()
  if (kind === 'base64') {
    return Buffer.from(body.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64')
  }
  if (kind === 'quoted-printable') return qpToBuffer(body)
  return body
}

function qpToBuffer (buffer) {
  const out = []
  for (let i = 0; i < buffer.length; i++) {
    const byte = buffer[i]
    if (byte === 0x3d) {
      const next = buffer[i + 1]
      if (next === 0x0d && buffer[i + 2] === 0x0a) {
        i += 2
        continue
      }
      if (next === 0x0a) {
        i += 1
        continue
      }
      const hex = buffer.subarray(i + 1, i + 3).toString('latin1')
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out.push(parseInt(hex, 16))
        i += 2
        continue
      }
    }
    out.push(byte)
  }
  return Buffer.from(out)
}

function normalizeCharset (charset) {
  const label = String(charset || 'utf-8')
    .trim()
    .replace(/^"|"$/g, '')
    .toLowerCase()
  if (/^(gb2312|gbk|gb18030|cp936|euc-cn|x-gbk|gb_2312-80)$/.test(label)) return 'gbk'
  if (/^utf-?8$/.test(label)) return 'utf-8'
  if (/^(big5|big-5|cp950)$/.test(label)) return 'big5'
  if (/^(us-ascii|ascii|iso-8859-1|latin1|windows-1252)$/.test(label)) return 'windows-1252'
  return label || 'utf-8'
}

export function decodeCharset (buffer, charset) {
  const label = normalizeCharset(charset)
  try {
    return new TextDecoder(label, { fatal: false }).decode(buffer)
  } catch {
    return Buffer.from(buffer).toString('utf8')
  }
}
