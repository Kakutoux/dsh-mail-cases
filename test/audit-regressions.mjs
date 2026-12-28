// 深度审计回归与性能验证测试：覆盖索引命中、WebStore 继承、批量导出、IMAP O(N) 缓冲、安全校验、平衡 JSON 解析等。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { Store, todayString } from '../lib/db.js'
import { WebStore } from '../web/db.js'
import { ImapConnection, quote } from '../lib/imap.js'
import { parseMessage, parseDateHeader } from '../lib/mime.js'
import { parseAnalysisResult } from '../lib/analyze.js'
import { encryptSecret, decryptSecret, createRateLimiter, verifyPasswordTimingSafeAsync, hashPasswordAsync } from '../web/auth.js'
import { stripDataUrlPrefix } from '../lib/shared.js'

let passed = 0
function test (name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++
      console.log('PASS  ' + name)
    })
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-audit-'))
const dbFile = path.join(tmpDir, 'audit.db')

try {
  const store = new WebStore(dbFile, tmpDir, { authSecret: 'a'.repeat(48) })

  await test('1. WebStore 继承核心 Store 且 FTS5/事务/ping 可用', () => {
    assert.ok(store instanceof Store)
    assert.equal(store.ping(), true)
    assert.equal(store._hasFts, true)
  })

  await test('2. EXPLAIN QUERY PLAN 验证 messages_mid_nocase 与 cases_thread 零全表扫描', () => {
    const planMid = store.db.prepare('EXPLAIN QUERY PLAN select id, caseId from messages where messageId = ? collate nocase limit 1').all('abc@x.com')
    const midDetail = planMid.map((r) => r.detail).join(' | ')
    assert.match(midDetail, /messages_mid_nocase/i)
    assert.doesNotMatch(midDetail, /\bSCAN messages\b/i)

    const planThread = store.db.prepare('EXPLAIN QUERY PLAN select * from cases where threadKey = ? order by lastActivityAt desc, id desc').all('rfq')
    const threadDetail = planThread.map((r) => r.detail).join(' | ')
    assert.match(threadDetail, /cases_thread/i)
    assert.doesNotMatch(threadDetail, /TEMP B-TREE/i)
  })

  await test('3. 人工修订摘要保护（analysisManual = 1）与并发认领锁（claimAnalysis）', () => {
    const cid = store.createCase({ title: 'Manual Test', threadKey: 'mt', customer: 'C', status: 'todo', primaryDate: todayString(), lastActivityAt: new Date().toISOString(), messageCount: 1 })
    const mid = store.insertMessage({ mailbox: 'INBOX', uid: 1, uidValidity: 'v1', messageId: 'mt1@x', subject: 'Hello', receivedAt: new Date().toISOString(), bodyText: 'Hi', caseId: cid })
    store.setAnalysis(cid, { summary: '人工精修摘要', asks: [{ text: '人工待办', owner: 'us', deadline: '' }], suggestions: [] })
    store.updateMessageAnalysis(mid, { summary: '短回复覆盖尝试', asks: [], suggestions: [], state: 'done' })
    store.recomputeCase(cid)
    assert.equal(store.getCase(cid).summary, '人工精修摘要')
    assert.equal(store.getCase(cid).asks[0].text, '人工待办')

    const mid2 = store.insertMessage({ mailbox: 'INBOX', uid: 2, uidValidity: 'v1', messageId: 'mt2@x', subject: 'Hi 2', receivedAt: new Date().toISOString(), bodyText: 'Follow up', caseId: cid })
    assert.equal(store.claimAnalysis(mid2), true)
    assert.equal(store.claimAnalysis(mid2), false) // 并发重复认领被原子拦截
    store.resetStaleAnalyzing()
    assert.equal(store.claimAnalysis(mid2), true) // 重启恢复
  })

  await test('4. exportAllCases 批量导出结构完整且 clearAll 清理附件表', () => {
    const res = store.exportAllCases(100)
    assert.ok(res.length >= 1)
    assert.ok(Array.isArray(res[0].messages))
    assert.ok(Array.isArray(res[0].records))
    store.addAttachment({ caseId: res[0].id, messageId: res[0].messages[0].id, name: 'x.pdf', mime: 'application/pdf', size: 10, file: '1/x.pdf' })
    store.clearAll()
    assert.equal(store.db.prepare('select count(*) as n from attachments').get().n, 0)
  })

  await test('5. ImapConnection 分块队列 O(N) 高速接收大 Literal 并合并多行 * SEARCH', async () => {
    const conn = new ImapConnection({ host: 'localhost', port: 993 })
    const bigSize = 2 * 1024 * 1024
    const payload = Buffer.alloc(bigSize, 0x41)
    const t0 = performance.now()
    conn._onData(Buffer.from(`* 1 FETCH (BODY[] {${bigSize}}\r\n`))
    for (let i = 0; i < bigSize; i += 16384) {
      conn._onData(payload.subarray(i, Math.min(bigSize, i + 16384)))
    }
    conn._onData(Buffer.from(')\r\na1 OK FETCH completed\r\n'))
    const ms = performance.now() - t0
    assert.ok(ms < 500, `2MB literal took too long: ${ms}ms`)
    assert.equal(conn.units.find((u) => u.type === 'literal').data.length, bigSize)

    // 模拟多行 * SEARCH
    conn.command = async () => ({ status: 'OK', detail: '', lines: ['* SEARCH 10 2 5', '* SEARCH 22 10 8'], entries: [] })
    const uids = await conn.search(['ALL'])
    assert.deepEqual(uids, [2, 5, 8, 10, 22])
  })

  await test('6. IMAP quote() 剥离 CRLF 防命令注入', () => {
    assert.equal(quote('a@b.com\r\nLOGOUT\r\n'), '"a@b.comLOGOUT"')
  })

  await test('7. parseDateHeader 正确应用时区偏移 & 平衡括号 JSON 提取器忽略尾部花括号', () => {
    const dt = parseDateHeader('BadFormat 05 Nov 2026 10:00:00 +0800')
    assert.equal(dt.toISOString(), '2026-11-05T02:00:00.000Z')

    const parsed = parseAnalysisResult('<think>考虑格式 {"ignored": true}</think>\n{"title":"报价","subjectZh":"询价","bodyZh":"请报价","summary":"客户询价","asks":[],"suggestions":[]}\n备注：参考 {PO#123}')
    assert.equal(parsed.title, '报价')
    assert.equal(parsed.summary, '客户询价')
  })

  await test('8. MIME 零解码估算 Base64 附件体积且不抛错', () => {
    const raw = Buffer.from([
      'From: buyer@acme.com',
      'Subject: Big Attachment',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Please check spec.',
      '--B',
      'Content-Type: application/pdf; name="spec.pdf"',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="spec.pdf"',
      '',
      Buffer.from('Hello PDF World!').toString('base64'),
      '--B--',
      '',
    ].join('\r\n'))
    const msg = parseMessage(raw)
    assert.equal(msg.attachments.length, 1)
    assert.equal(msg.attachments[0].size, 16)
    assert.equal(stripDataUrlPrefix('data:image/png;base64,iVBORw0KGgo='), 'iVBORw0KGgo=')
  })

  await test('9. AES-256-GCM 严格校验 IV/Tag 长度、限流器防洪泛驱逐 & 异步 scrypt 校验', async () => {
    const key = Buffer.alloc(32, 7)
    const enc = encryptSecret('sk-secret-value-123456', key)
    assert.equal(decryptSecret(enc, key), 'sk-secret-value-123456')
    const shortTag = enc.split(':')
    shortTag[3] = Buffer.alloc(4).toString('base64')
    assert.equal(decryptSecret(shortTag.join(':'), key), '')

    const limiter = createRateLimiter({ maxAttempts: 2, windowMs: 60000, maxKeys: 5 })
    limiter.fail('bad-ip')
    limiter.fail('bad-ip') // 锁定
    for (let i = 0; i < 10; i++) limiter.fail('flood-' + i)
    assert.equal(limiter.check('bad-ip').allowed, false) // 锁定状态未被洪泛挤出

    const h = await hashPasswordAsync('TopSecret99')
    assert.equal(await verifyPasswordTimingSafeAsync('TopSecret99', h), true)
    assert.equal(await verifyPasswordTimingSafeAsync('Wrong', h), false)
    assert.equal(await verifyPasswordTimingSafeAsync('TopSecret99', null), false)
  })

  store.close()
  console.log(`\n全部 ${passed} 项审计回归测试通过`)
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
