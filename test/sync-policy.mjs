// 同步策略单元测试：覆盖标星建单、主送/抄送、内部域名、活跃追踪、Sent 铁律、软/硬删除屏蔽、muted/done 防污染与水位线。
// 运行：node test/sync-policy.mjs
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { evaluateMessage, parseDomains, normalizeSubject } from '../lib/sync-policy.js'
import { WebStore, todayString } from '../web/db.js'

let failures = 0
function check (name, ok, extra) {
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (extra ? '  ' + extra : ''))
  if (!ok) failures++
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-sync-policy-'))
const dbFile = path.join(tmpDir, 'cases.db')
const store = new WebStore(dbFile, tmpDir)
const MY_EMAIL = 'me@mycorp.com'
const INTERNAL = parseDomains('mycorp.com, corp-local.net')

try {
  // 1. Flagged + To me + External => create
  let ignoredSets = store.getIgnoredSets()
  let d = evaluateMessage({
    isSent: false,
    flags: ['\\Seen', '\\Flagged'],
    fromAddr: 'Buyer <buyer@acme.com>',
    toAddrs: 'me@mycorp.com, team@mycorp.com',
    ccAddrs: '',
    messageId: 'm-create-1@acme.com',
    subject: 'RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check('1. Flagged + 主送 + 外部邮件 => create（不限已读）', d.action === 'create', JSON.stringify(d))

  // Unflagged => skip
  d = evaluateMessage({
    isSent: false,
    flags: [],
    fromAddr: 'buyer@acme.com',
    toAddrs: 'me@mycorp.com',
    messageId: 'm-unflagged@acme.com',
    subject: 'Newsletter',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check('1b. 未标星外部新邮件 => skip', d.action === 'skip' && d.reason === 'not_flagged', d.reason)

  // 2. CC-only => skip
  d = evaluateMessage({
    isSent: false,
    flags: ['\\Flagged'],
    fromAddr: 'buyer@acme.com',
    toAddrs: 'sales@mycorp.com',
    ccAddrs: 'me@mycorp.com',
    messageId: 'm-cc-only@acme.com',
    subject: 'FYI pricing',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check('2. 仅 CC 抄送我的标星邮件 => skip', d.action === 'skip' && d.reason === 'not_in_to', d.reason)

  // 3. Internal domain (exact & subdomain) => skip
  d = evaluateMessage({
    isSent: false,
    flags: ['\\Flagged'],
    fromAddr: 'colleague@sub.mycorp.com',
    toAddrs: 'me@mycorp.com',
    messageId: 'm-internal@mycorp.com',
    subject: 'Weekly report',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check('3. 内部域名子域来信（即使标星+主送）=> skip', d.action === 'skip' && d.reason === 'internal_sender', d.reason)

  // Create an active Case in 'waiting' status
  const threadKey = normalizeSubject('RFQ for SD-420 servo drives')
  const caseId = store.createCase({
    title: '26/12/26 RFQ for SD-420',
    threadKey,
    customer: 'Buyer',
    fromAddrs: 'buyer@acme.com',
    status: 'waiting',
    primaryDate: todayString(),
    lastActivityAt: new Date().toISOString(),
    messageCount: 1,
    searchText: 'rfq sd-420 buyer@acme.com',
  })
  store.insertMessage({
    mailbox: 'INBOX',
    uid: 10,
    uidValidity: '100',
    messageId: 'm-create-1@acme.com',
    subject: 'RFQ for SD-420 servo drives',
    fromAddr: 'buyer@acme.com',
    toAddrs: MY_EMAIL,
    receivedAt: new Date().toISOString(),
    bodyText: 'Please send quote',
    caseId,
  })

  // 4. Unflagged + Seen reply matches active Case via inReplyTo & reopens waiting -> todo
  d = evaluateMessage({
    isSent: false,
    flags: ['\\Seen'],
    fromAddr: 'buyer@acme.com',
    toAddrs: 'sales@mycorp.com',
    ccAddrs: MY_EMAIL,
    messageId: 'm-reply-1@acme.com',
    inReplyTo: '<m-create-1@acme.com>',
    subject: 'Re: RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  const reopened = store.reopenOnReply(caseId)
  check(
    '4. 未标星已读回复自动命中活跃 Case 并重开 waiting',
    d.action === 'merge' && d.caseRow.id === caseId && reopened && reopened.from === 'waiting' && store.getCase(caseId).status === 'todo',
    JSON.stringify({ action: d.action, reopened }),
  )

  // 5. Sent matching active Case => merge (and reopenOnReply does NOT reopen done/muted)
  d = evaluateMessage({
    isSent: true,
    flags: ['\\Seen'],
    fromAddr: MY_EMAIL,
    toAddrs: 'buyer@acme.com',
    messageId: 'm-sent-1@mycorp.com',
    subject: 'Re: RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check('5. Sent 匹配活跃 Case => merge', d.action === 'merge' && d.caseRow.id === caseId, JSON.stringify({ action: d.action, reason: d.reason }))

  // 6. Sent unmatched => skip (iron rule: never create)
  d = evaluateMessage({
    isSent: true,
    flags: ['\\Flagged', '\\Seen'],
    fromAddr: MY_EMAIL,
    toAddrs: 'newlead@other.com',
    messageId: 'm-sent-nomatch@mycorp.com',
    subject: 'Cold outreach',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check('6. Sent 未匹配任何 Case（即使标星）=> skip', d.action === 'skip' && d.reason === 'sent_no_match', d.reason)

  // 7. Soft delete adds blocklist preventing re-import even when Flagged + To + External
  store.softDeleteCase(caseId)
  ignoredSets = store.getIgnoredSets()
  d = evaluateMessage({
    isSent: false,
    flags: ['\\Flagged'],
    fromAddr: 'buyer@acme.com',
    toAddrs: MY_EMAIL,
    messageId: 'm-create-1@acme.com',
    subject: 'RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  const dNewReplyToDeleted = evaluateMessage({
    isSent: false,
    flags: ['\\Flagged'],
    fromAddr: 'buyer@acme.com',
    toAddrs: MY_EMAIL,
    messageId: 'm-after-delete@acme.com',
    inReplyTo: 'm-create-1@acme.com',
    subject: 'Re: RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check(
    '7. 软删除屏蔽 message_id 与 thread_key，永不重建',
    d.action === 'skip' && dNewReplyToDeleted.action === 'skip' && ignoredSets.threadKeys.has(threadKey),
    d.reason + ' / ' + dNewReplyToDeleted.reason,
  )

  // 8. Restore unblocks case so active tracking resumes
  store.restoreCase(caseId)
  ignoredSets = store.getIgnoredSets()
  d = evaluateMessage({
    isSent: false,
    flags: ['\\Seen'],
    fromAddr: 'buyer@acme.com',
    toAddrs: MY_EMAIL,
    messageId: 'm-after-restore@acme.com',
    inReplyTo: 'm-create-1@acme.com',
    subject: 'Re: RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check('8. 恢复回收站事项解除屏蔽，恢复追踪', d.action === 'merge' && d.caseRow.id === caseId, d.reason)

  // 9. muted / done ignores colleague CC replies and does NOT reopen
  store.setState(caseId, 'muted')
  const mutedRow = store.getCase(caseId)
  const dMutedRef = evaluateMessage({
    isSent: false,
    flags: ['\\Flagged'],
    fromAddr: 'buyer@acme.com',
    toAddrs: 'colleague@mycorp.com',
    ccAddrs: MY_EMAIL,
    messageId: 'm-colleague-cc@acme.com',
    inReplyTo: 'm-create-1@acme.com',
    subject: 'Re: RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  const dMutedThread = evaluateMessage({
    isSent: false,
    flags: ['\\Flagged'],
    fromAddr: 'buyer@acme.com',
    toAddrs: MY_EMAIL,
    messageId: 'm-colleague-thread@acme.com',
    subject: 'Re: RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  const reopenMuted = store.reopenOnReply(caseId)
  store.setState(caseId, 'done')
  const reopenDone = store.reopenOnReply(caseId)
  check(
    '9. muted / done 阻止后续邮件拉入且不自动重开',
    mutedRow.status === 'muted' && !!mutedRow.archivedAt && dMutedRef.action === 'skip' && dMutedThread.action === 'skip' && reopenMuted === null && reopenDone === null,
    dMutedRef.reason + ' / ' + dMutedThread.reason,
  )

  // 7b. Hard delete preserves blocklist permanently
  store.deleteCase(caseId)
  ignoredSets = store.getIgnoredSets()
  const dHardDel = evaluateMessage({
    isSent: false,
    flags: ['\\Flagged'],
    fromAddr: 'buyer@acme.com',
    toAddrs: MY_EMAIL,
    messageId: 'm-create-1@acme.com',
    subject: 'RFQ for SD-420 servo drives',
    myEmail: MY_EMAIL,
    internalDomains: INTERNAL,
    store,
    ignoredSets,
  })
  check('9b. 彻底删除后仍永久屏蔽原对话', dHardDel.action === 'skip' && ignoredSets.messageIds.has('m-create-1@acme.com'), dHardDel.reason)

  // 10. sync_state watermark persistence per mailbox + account internalDomains
  store.saveSyncState('INBOX', { uidValidity: '12345', lastUid: 987 })
  store.saveSyncState('Sent Messages', { uidValidity: '67890', lastUid: 321 })
  const sIn = store.getSyncState('INBOX')
  const sSent = store.getSyncState('Sent Messages')
  store.saveAccount({ internalDomains: 'mycorp.com, sister.cn', syncDays: 14 })
  const acc = store.getAccount()
  check(
    '10. INBOX / Sent 独立水位线与内部域名持久化',
    sIn.uidValidity === '12345' && sIn.lastUid === 987 && sSent.uidValidity === '67890' && sSent.lastUid === 321 && acc.internalDomains === 'mycorp.com, sister.cn' && acc.syncDays === 14,
    JSON.stringify({ sIn, sSent, internalDomains: acc.internalDomains }),
  )
} finally {
  store.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

console.log(failures === 0 ? '\n全部通过' : '\n失败 ' + failures + ' 项')
process.exit(failures === 0 ? 0 : 1)
