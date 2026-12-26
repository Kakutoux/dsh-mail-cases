// 邮件正文深度清洗（零依赖，纯 ESM）：移除 HTML 引用区块、截断纯文本历史引用链、去除签名与移动尾巴、规整空白。
// 供 lib/mime.js、web/server.js 与 test/clean-body.mjs 共用。

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const BLOCK_QUOTE_ID_RE = /^(divrplyfwdmsg|appendonsend|isforwardcontent|divneteasebigattach|mail-editor-reference-message-container|olk_src_body_section|ntes-pcmail-signature)$/i
const QUOTE_CLASS_RE = /(?:^|\s)(gmail_quote|yahoo_quoted|netease_mail_quote|ntes-quote|foxmail_quote|outlook-quote|js-quote|quoted-text|quote)(?:\s|$)|quote/i

const RAW_SIG_SEP_RE = /^--\s+$/
const PLAIN_SIG_SEP_RE = /^--$/
const SEPARATOR_BANNER_RE = /^[-_=]{2,}\s*(原始邮件|原邮件|转发邮件|original message|forwarded message)\s*[-_=]{2,}$/i
const UNDERSCORE_DIVIDER_RE = /^_{4,}$/
const FROM_HEADER_RE = /^(发件人|寄件人|from)\s*[:：]/i
const SENT_DATE_HEADER_RE = /^(发送时间|发件时间|日期|时间|sent|date)\s*[:：]/i
const ATTRIBUTION_SINGLE_RE = /^(在\s*20\d{2}\s*年.*(写道|写到)\s*[:：]?|on\s+.+\bwrote\s*:)\s*$/i
const ATTRIBUTION_START_RE = /^(在\s*20\d{2}\s*年|on\s+(mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d{1,4}))/i
const ATTRIBUTION_END_RE = /(wrote\s*:|(写道|写到)\s*[:：])\s*$/i

const MOBILE_TAIL_RE = /^(sent from my (iphone|ipad|ipod|android|galaxy|mobile|blackberry|phone)|sent from (mail for windows|outlook|yandex|qqmail|netease|foxmail|spark|airmail)|get outlook for (ios|android|mac|windows)|发自我的?(网易企业邮箱|网易邮箱大师|企业邮箱|qq邮箱|foxmail|iphone|ipad|华为手机|小米手机|荣耀手机|oppo手机|vivo手机|安卓手机|手机|电脑)|从我的\s*(iphone|ipad|mac|android)\s*发送|sent with .+)/i
const DISCLAIMER_RE = /^(important notice|confidentiality notice|legal notice|disclaimer|免责声明|保密声明)\s*[:：]/i

function getAttrValue (attrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`]+))', 'i')
  const m = re.exec(attrs || '')
  if (!m) return ''
  return m[1] ?? m[2] ?? m[3] ?? ''
}

function isQuoteElement (tagName, attrs) {
  if (tagName === 'blockquote') return true
  const id = getAttrValue(attrs, 'id').trim()
  if (id && BLOCK_QUOTE_ID_RE.test(id)) return true
  const cls = getAttrValue(attrs, 'class').trim()
  if (cls && QUOTE_CLASS_RE.test(cls)) return true
  return false
}

/**
 * 基于标签栈移除 HTML 邮件中的历史引用区块（blockquote / Gmail / Yahoo / Outlook / 网易邮箱引用块）。
 * 返回 { html: string, stripped: boolean }
 */
export function stripHtmlQuotes (rawHtml) {
  if (!rawHtml) return { html: '', stripped: false }

  // 预处理：去除注释、script、style、head
  const cleaned = String(rawHtml)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')

  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g
  let out = ''
  let lastIndex = 0
  let stripped = false
  const skipStack = [] // 正在跳过的引用元素标签名栈
  let match

  while ((match = tagRe.exec(cleaned)) !== null) {
    const full = match[0]
    const isClose = full.startsWith('</')
    const tag = match[1].toLowerCase()
    const attrs = match[2] || ''
    const isSelfClose = VOID_TAGS.has(tag) || /\/\s*>$/.test(full)

    if (skipStack.length === 0) {
      out += cleaned.slice(lastIndex, match.index)
      if (!isClose && !isSelfClose && isQuoteElement(tag, attrs)) {
        skipStack.push(tag)
        stripped = true
      } else if (!isClose && isSelfClose && isQuoteElement(tag, attrs)) {
        stripped = true
      } else {
        out += full
      }
    } else {
      if (isClose) {
        const idx = skipStack.lastIndexOf(tag)
        if (idx >= 0) {
          skipStack.splice(idx)
        }
      } else if (!isSelfClose && skipStack[skipStack.length - 1] === tag) {
        skipStack.push(tag)
      }
    }
    lastIndex = tagRe.lastIndex
  }

  if (skipStack.length === 0) {
    out += cleaned.slice(lastIndex)
  }

  return { html: out, stripped }
}

function htmlFragmentToText (html) {
  if (!html) return ''
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote|table|section|article|header|footer)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const code = parseInt(h, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const code = Number(d)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
}

function normalizeWhitespace (raw) {
  const lines = String(raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^[ \t]+|[ \t]+$/g, ''))
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function isNextNonEmptyMatching (lines, startIdx, maxLookahead, predicate) {
  let seen = 0
  for (let j = startIdx; j < lines.length && seen < maxLookahead; j++) {
    const t = lines[j].trim()
    if (!t) continue
    seen++
    if (predicate(t)) return true
  }
  return false
}

function cleanPlainText (raw) {
  if (!raw) return ''
  // 先统一换行与 NBSP，但保留行尾空格以识别 RFC "-- " 签名分隔符
  const rawLines = String(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')

  let cutAt = rawLines.length

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    const trimmed = line.trim()

    // 1. 常见历史邮件分隔线（原始邮件 / Original Message / Forwarded message）
    if (SEPARATOR_BANNER_RE.test(trimmed)) {
      cutAt = i
      break
    }

    // 2. Outlook 下划线分隔符（仅当后 3 行出现 From:/发件人:）
    if (UNDERSCORE_DIVIDER_RE.test(trimmed) && isNextNonEmptyMatching(rawLines, i + 1, 3, (t) => FROM_HEADER_RE.test(t))) {
      cutAt = i
      break
    }

    // 3. 连续的 发件人:+发送时间:/日期: 或 From:+Sent:/Date: 头部块
    if (FROM_HEADER_RE.test(trimmed) && isNextNonEmptyMatching(rawLines, i + 1, 3, (t) => SENT_DATE_HEADER_RE.test(t))) {
      cutAt = i
      break
    }

    // 4. 在 20xx年...写道： / On ..., ... wrote:（含两行折行写法）
    if (ATTRIBUTION_SINGLE_RE.test(trimmed)) {
      cutAt = i
      break
    }
    if (
      ATTRIBUTION_START_RE.test(trimmed) &&
      i + 1 < rawLines.length &&
      ATTRIBUTION_END_RE.test(rawLines[i + 1].trim())
    ) {
      cutAt = i
      break
    }

    // 5. 连续以 > 开头的引用行区块
    if (trimmed.startsWith('>')) {
      const nextIsQuote = isNextNonEmptyMatching(rawLines, i + 1, 2, (t) => t.startsWith('>'))
      const prevIsBlank = i > 0 && rawLines[i - 1].trim() === ''
      if (nextIsQuote || (prevIsBlank && i + 1 >= rawLines.length)) {
        cutAt = i
        break
      }
    }

    // 6. 签名分隔符（"-- " 或正文非首行独立的 "--"）
    if (i > 0 && (RAW_SIG_SEP_RE.test(line) || (PLAIN_SIG_SEP_RE.test(trimmed) && rawLines.slice(i + 1).some((l) => l.trim() !== '')))) {
      cutAt = i
      break
    }

    // 7. 企业邮箱法律/保密免责声明
    if (i > 0 && DISCLAIMER_RE.test(trimmed)) {
      cutAt = i
      break
    }
  }

  let kept = rawLines.slice(0, cutAt).map((l) => l.replace(/^[ \t]+|[ \t]+$/g, ''))

  // 去掉末尾空白行与常见移动端/客户端尾巴
  while (kept.length > 0) {
    const last = kept[kept.length - 1]
    if (!last || MOBILE_TAIL_RE.test(last)) {
      kept.pop()
      continue
    }
    break
  }

  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * 邮件正文深度清洗入口：
 * - 若有 HTML，先移除引用节点再转纯文本；
 * - 再对纯文本执行分隔标记/头部块/归因行/>引用/签名档/尾巴截断与空白规整；
 * - 若清洗结果为空，回退保留原始纯文本（或 HTML 纯文本）前 1200 字。
 */
export function cleanEmailBody (html, text) {
  const hasHtml = !!(html && String(html).trim())
  const hasText = !!(text && String(text).trim())
  if (!hasHtml && !hasText) return ''

  let htmlCleaned = ''
  let htmlStripped = false
  if (hasHtml) {
    const res = stripHtmlQuotes(html)
    htmlStripped = res.stripped
    htmlCleaned = cleanPlainText(htmlFragmentToText(res.html))
  }

  const textCleaned = hasText ? cleanPlainText(text) : ''

  let chosen = ''
  if (htmlStripped && htmlCleaned && (!textCleaned || htmlCleaned.length < textCleaned.length)) {
    chosen = htmlCleaned
  } else {
    chosen = textCleaned || htmlCleaned
  }

  if (chosen) return chosen

  // 兜底：若清洗后为空，保留规整后的原始纯文本前段
  const fallbackRaw = hasText ? normalizeWhitespace(text) : normalizeWhitespace(htmlFragmentToText(html))
  return fallbackRaw.slice(0, 1200).trim()
}

const SYSTEM_JUNK_ATTACH_RE = /^(oledata\.mso|winmail\.dat|smime\.p7s|smime\.p7m)$/i
const OUTLOOK_INLINE_IMG_RE = /^(image\d{3,4}|~wrd\d+)\.(png|jpe?g|gif|bmp|webp)$/i
const UUID_IMG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpe?g|gif|webp)$/i
const UUID_SUFFIX_IMG_RE = /[_\-][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpe?g|gif|webp)$/i
const SOCIAL_LOGO_ICON_RE = /^(facebook|linkedin|twitter|instagram|instegram|youtube|wechat|whatsapp|tiktok|x|logo|banner|icon|spacer|divider|line|signature|sig)[_\-\s0-9a-f]*\.(png|jpe?g|gif|webp|ico)$/i

export function isSystemJunkAttachment (name) {
  const n = String(name || '').trim()
  return !!(n && SYSTEM_JUNK_ATTACH_RE.test(n))
}

/**
 * 判断附件名是否属于签名档/引用链内联图片垃圾（如 image001.png、~WRD0001.jpg、UUID 社交图标、oledata.mso 等）。
 */
export function isJunkAttachmentName (name) {
  const n = String(name || '').trim()
  if (!n) return true
  if (SYSTEM_JUNK_ATTACH_RE.test(n)) return true
  if (OUTLOOK_INLINE_IMG_RE.test(n)) return true
  if (UUID_IMG_RE.test(n)) return true
  if (UUID_SUFFIX_IMG_RE.test(n)) return true
  if (SOCIAL_LOGO_ICON_RE.test(n)) return true
  return false
}

/**
 * 过滤并去重附件文件名数组，仅保留真实业务附件。
 */
export function filterAttachNames (names) {
  const list = Array.isArray(names) ? names : []
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const n = String(raw || '').trim()
    if (!n || isJunkAttachmentName(n)) continue
    const key = n.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(n)
  }
  return out
}
