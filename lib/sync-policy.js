// 邮件同步判定策略（纯函数，无 IO / 无第三方依赖）。
// 同时供 web/server.js 和 test/sync-policy.mjs 使用。

export const ACTIVE_STATUSES = new Set(['todo', 'doing', 'waiting'])

/**
 * 解析逗号/分号/空白分隔的内部域名列表，返回规范化小写 Set。
 */
export function parseDomains (raw) {
  const set = new Set()
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[,;，；\s]+/)
  for (const item of list) {
    const clean = String(item || '')
      .trim()
      .toLowerCase()
      .replace(/^@+/, '')
      .replace(/^\*?\./, '')
    if (clean) set.add(clean)
  }
  return set
}

/**
 * 从邮件头地址字符串（如 `Alice <a@x.com>, b@y.com`）中提取全部小写邮箱地址。
 */
export function extractEmails (addrHeader) {
  const out = []
  const seen = new Set()
  const raw = Array.isArray(addrHeader) ? addrHeader.join(', ') : String(addrHeader || '')
  if (!raw.trim()) return out

  // 优先匹配 <addr@domain> 或裸邮箱 token，避免显示名里包含逗号时出错
  const emailRegex = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g
  let m
  while ((m = emailRegex.exec(raw)) !== null) {
    const addr = m[0].toLowerCase()
    if (!seen.has(addr)) {
      seen.add(addr)
      out.push(addr)
    }
  }
  return out
}

export function extractDomain (addr) {
  const emails = extractEmails(addr)
  if (!emails.length) return ''
  return emails[0].split('@')[1] || ''
}

export function isAddressInList (targetEmail, addrHeader) {
  const target = String(targetEmail || '').trim().toLowerCase()
  if (!target) return false
  return extractEmails(addrHeader).includes(target)
}

export function isInternalSender (fromAddr, internalDomains) {
  const domain = extractDomain(fromAddr)
  if (!domain) return false
  const set = internalDomains instanceof Set ? internalDomains : parseDomains(internalDomains)
  if (!set.size) return false
  for (const rule of set) {
    if (domain === rule || domain.endsWith('.' + rule)) return true
  }
  return false
}

export function normalizeSubject (subject) {
  return String(subject || '')
    .replace(/^\s*((re|fw|fwd|aw|sv)\s*[:：]\s*)+/gi, '')
    .replace(/^\s*(答复|回复|转发)\s*[:：]\s*/g, '')
    .replace(/\[[^\]]{0,30}\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function isCaseActive (caseRow) {
  if (!caseRow) return false
  if (caseRow.deletedAt) return false
  if (caseRow.archivedAt) return false
  return ACTIVE_STATUSES.has(String(caseRow.status || 'todo'))
}

function cleanMsgId (raw) {
  return String(raw || '').trim().replace(/^<|>$/g, '').toLowerCase()
}

function normalizeRefs (inReplyTo, references) {
  const out = []
  const seen = new Set()
  const parts = []
  if (inReplyTo) parts.push(...String(inReplyTo).split(/\s+/))
  if (Array.isArray(references)) parts.push(...references)
  else if (references) parts.push(...String(references).split(/\s+/))

  for (const part of parts) {
    const clean = cleanMsgId(part)
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

/**
 * 评估一封邮件在同步中的处理动作。
 * 返回：{ action: 'skip' | 'merge' | 'create', reason: string, caseRow?: object, threadKey: string }
 */
export function evaluateMessage ({
  isSent = false,
  flags = [],
  fromAddr = '',
  toAddrs = '',
  ccAddrs = '',
  messageId = '',
  inReplyTo = '',
  references = [],
  subject = '',
  myEmail = '',
  internalDomains = new Set(),
  store,
  ignoredSets,
}) {
  const mid = cleanMsgId(messageId)
  const threadKey = normalizeSubject(subject)
  const blockedMids = (ignoredSets && ignoredSets.messageIds) || new Set()
  const blockedThreads = (ignoredSets && ignoredSets.threadKeys) || new Set()

  // 1. 屏蔽名单中的 message_id 直接跳过
  if (mid && blockedMids.has(mid)) {
    return { action: 'skip', reason: 'blocked_message_id', threadKey }
  }

  // 2. 优先按 in_reply_to / references 精确匹配已有 Case
  const refs = normalizeRefs(inReplyTo, references)
  if (store && typeof store.findByMessageId === 'function' && refs.length) {
    for (const ref of refs) {
      if (blockedMids.has(ref)) {
        return { action: 'skip', reason: 'blocked_ref_message_id', threadKey }
      }
      const hit = store.findByMessageId(ref)
      if (hit && hit.caseId) {
        const caseRow = store.getCase(hit.caseId, true)
        if (!caseRow) continue
        if (isCaseActive(caseRow)) {
          return { action: 'merge', reason: 'matched_ref_active', caseRow, threadKey }
        }
        return { action: 'skip', reason: 'inactive_case', caseRow, threadKey }
      }
    }
  }

  // 3. 按 (标准化主题 + 参与者邮箱/域名) 匹配已有 Case
  const participants = isSent
    ? extractEmails(toAddrs).concat(extractEmails(ccAddrs))
    : extractEmails(fromAddr)

  if (store && threadKey && typeof store.findCaseByThread === 'function') {
    const match = store.findCaseByThread(threadKey, participants)
    if (match && match.caseRow) {
      if (match.active && isCaseActive(match.caseRow)) {
        return { action: 'merge', reason: 'matched_thread_active', caseRow: match.caseRow, threadKey }
      }
      return { action: 'skip', reason: 'inactive_thread', caseRow: match.caseRow, threadKey }
    }
  }

  // 4. 铁律：Sent（已发送）文件夹绝对不创建新 Case
  if (isSent) {
    return { action: 'skip', reason: 'sent_no_match', threadKey }
  }

  // 5. INBOX 新建 Case 必须同时满足全部 4 个条件
  const isFlagged = (Array.isArray(flags) ? flags : []).some(
    (f) => String(f || '').trim().toLowerCase() === '\\flagged',
  )
  if (!isFlagged) {
    return { action: 'skip', reason: 'not_flagged', threadKey }
  }

  const me = String(myEmail || '').trim().toLowerCase()
  if (!isAddressInList(me, toAddrs)) {
    return { action: 'skip', reason: 'not_in_to', threadKey }
  }

  const senderEmail = extractEmails(fromAddr)[0] || ''
  if (me && senderEmail === me) {
    return { action: 'skip', reason: 'self_sender', threadKey }
  }
  if (isInternalSender(senderEmail || fromAddr, internalDomains)) {
    return { action: 'skip', reason: 'internal_sender', threadKey }
  }

  if (threadKey && blockedThreads.has(threadKey)) {
    return { action: 'skip', reason: 'blocked_thread_key', threadKey }
  }

  return { action: 'create', reason: 'flagged_to_external', threadKey }
}
