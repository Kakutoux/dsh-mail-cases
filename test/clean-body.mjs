// 邮件正文深度清洗单元测试 + SQLite 批量重洗测试
// 运行：node test/clean-body.mjs
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { cleanEmailBody, stripHtmlQuotes, filterAttachNames } from '../lib/clean-body.js'
import { parseMessage } from '../lib/mime.js'
import { WebStore, todayString } from '../web/db.js'

let failures = 0
function check (name, ok, extra) {
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : ''))
  if (!ok) failures++
}

// 1. HTML: blockquote / Gmail / Yahoo / Outlook / Netease quote removal
const htmlGmail = `
  <div>Hi team,<br><br>Confirmed price is $12.5/unit.</div>
  <div class="gmail_quote">
    <div>On Mon, Dec 20, 2026 at 10:00 AM Buyer &lt;buyer@acme.com&gt; wrote:</div>
    <blockquote class="gmail_quote">
      <div>Please confirm unit price.</div>
      <div>Nested quote <span>text</span></div>
    </blockquote>
  </div>
`
const r1 = cleanEmailBody(htmlGmail, 'Hi team,\n\nConfirmed price is $12.5/unit.\n\nOn Mon, Dec 20, 2026 Buyer wrote:\n> Please confirm unit price.')
check('1. HTML Gmail 引用块移除', r1 === 'Hi team,\n\nConfirmed price is $12.5/unit.', r1)

const htmlOutlook = `
  <div><p>We will ship on Friday.</p></div>
  <div id="appendonsend"></div>
  <div id="divRplyFwdMsg">
    <p><b>From:</b> buyer@acme.com<br><b>Sent:</b> Monday, Dec 21, 2026</p>
    <div>When can you ship?</div>
  </div>
`
const r2 = cleanEmailBody(htmlOutlook, '')
check('2. HTML Outlook divRplyFwdMsg/appendonsend 移除', r2 === 'We will ship on Friday.', r2)

const htmlYahoo = `
  <div>Got it, thanks!</div>
  <div class="yahoo_quoted"><div>Old yahoo message</div></div>
`
check('3. HTML Yahoo 引用块移除', cleanEmailBody(htmlYahoo, '') === 'Got it, thanks!', cleanEmailBody(htmlYahoo, ''))

const htmlNetease = `
  <div>收到，明天安排发样。</div>
  <div class="netease_mail_quote"><div>------------------ 原始邮件 ------------------</div><div>旧内容</div></div>
`
check('4. HTML 网易引用块移除', cleanEmailBody(htmlNetease, '') === '收到，明天安排发样。', cleanEmailBody(htmlNetease, ''))

const strippedRes = stripHtmlQuotes('<div>New</div><div class="custom-quote-box"><div>Old</div></div>')
check('5. stripHtmlQuotes div[class*="quote"] 嵌套裁剪', strippedRes.stripped && !strippedRes.html.includes('Old'), strippedRes.html)

// 2. Plain text separators
const ptZhSep = `好的，报价已确认。\n\n------------------ 原始邮件 ------------------\n发件人: buyer@acme.com\n发送时间: 2026-12-20 10:00\n\n老正文`
check('6. 纯文本「原始邮件」分隔线截断', cleanEmailBody('', ptZhSep) === '好的，报价已确认。', cleanEmailBody('', ptZhSep))

const ptEnSep = `Please send PI today.\r\n\r\n----- Original Message -----\r\nFrom: me@corp.com\r\nDate: 2026-12-20\r\n\r\nOld body`
check('7. 纯文本「Original Message」截断', cleanEmailBody('', ptEnSep) === 'Please send PI today.', cleanEmailBody('', ptEnSep))

const ptHeaderBlock = `我们周五前出货。\n\n发件人: Alice <alice@acme.com>\n发送时间: 2026年12月20日 09:00\n收件人: me@corp.com\n\n历史邮件`
check('8. 纯文本「发件人:+发送时间:」头部块截断', cleanEmailBody('', ptHeaderBlock) === '我们周五前出货。', cleanEmailBody('', ptHeaderBlock))

const ptEnHeaderBlock = `Noted with thanks.\n\nFrom: Alice <alice@acme.com>\nSent: Monday, Dec 21, 2026\nTo: me@corp.com\n\nOld text`
check('9. 纯文本「From:+Sent:」头部块截断', cleanEmailBody('', ptEnHeaderBlock) === 'Noted with thanks.', cleanEmailBody('', ptEnHeaderBlock))

const ptAttrZh = `已收到图纸，正在核价。\n\n在 2026年12月20日 14:30，Alice <a@b.com> 写道：\n旧引用内容`
check('10. 纯文本「在 20xx年...写道：」截断', cleanEmailBody('', ptAttrZh) === '已收到图纸，正在核价。', cleanEmailBody('', ptAttrZh))

const ptAttrEn = `Confirmed!\n\nOn Mon, Dec 21, 2026 at 09:00 AM Alice <a@b.com> wrote:\nOld text`
check('11. 纯文本「On ..., ... wrote:」截断', cleanEmailBody('', ptAttrEn) === 'Confirmed!', cleanEmailBody('', ptAttrEn))

const ptGtQuotes = `Looks good to me.\n\n> Previous line 1\n> Previous line 2\n> Previous line 3`
check('12. 纯文本连续 > 引用块截断', cleanEmailBody('', ptGtQuotes) === 'Looks good to me.', cleanEmailBody('', ptGtQuotes))

// 3. Signature & mobile tails & whitespace
const ptSig = `   Thanks for the update.\u00a0  \r\n\r\n\r\n\r\n  Line two.&nbsp;\r\n-- \r\nJohn Doe\r\nSales Director\r\nTel: +86-123`
check('13. 签名档（-- ）与 NBSP/多余空行清洗', cleanEmailBody('', ptSig) === 'Thanks for the update.\n\nLine two.', cleanEmailBody('', ptSig))

const ptMobile = `OK, will do.\n\nSent from my iPhone\n`
check('14. 移动端尾巴（Sent from my iPhone）去除', cleanEmailBody('', ptMobile) === 'OK, will do.', cleanEmailBody('', ptMobile))

const ptNeteaseTail = `好的，收到。\n\n发自我的网易企业邮箱`
check('15. 网易企业邮箱尾巴去除', cleanEmailBody('', ptNeteaseTail) === '好的，收到。', cleanEmailBody('', ptNeteaseTail))

// 3b. SOTI screenshot regression: corporate disclaimer + Original Message
const sotiSample = [
  'Hi Team,',
  '',
  'Yes, I can see the device on the console with one profile as of now, please let me know what other profiles are required to push on these devices, I will push them one by one to check and test the scenario.',
  '',
  'Warm regards,',
  '',
  'Antra Rawat, Technical Support, SOTI | Call Us | SOTI.net | Discussion Forum | Log a Case Online',
  '',
  'IMPORTANT NOTICE: This email is bound by SOTI\'s email disclaimer, is confidential and intended only for the addressee(s).',
  '',
  '--------------- Original Message ---------------',
  'From: 郭涛 [sirius@chainway.net]',
  'Sent: 25/12/2026, 1:51 pm',
  'To: support.eu@soti.net',
].join('\n')
const sotiCleaned = cleanEmailBody('', sotiSample)
check(
  '15b. SOTI 免责声明与 Original Message 均被截断',
  sotiCleaned.includes('Warm regards,') && !sotiCleaned.includes('IMPORTANT NOTICE') && !sotiCleaned.includes('Original Message') && !sotiCleaned.includes('sirius@chainway.net'),
  sotiCleaned,
)

// 4. Fallback when cleaned result becomes empty
const onlyQuote = `> Line 1\n> Line 2`
const fb = cleanEmailBody('', onlyQuote)
check('16. 清洗为空时兜底保留原始纯文本前段', fb.includes('Line 1'), fb)

// 5. parseMessage integration
const rawMime = [
  'From: Buyer <buyer@acme.com>',
  'To: me@corp.com',
  'Subject: Re: Quote',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Please send updated PI.',
  '',
  '------------------ 原始邮件 ------------------',
  '发件人: me@corp.com',
  '发送时间: 2026-12-20',
  'Old quoted content here.',
].join('\r\n')
const parsed = parseMessage(Buffer.from(rawMime, 'utf8'))
check('17. parseMessage 自动调用深度清洗', parsed.bodyText === 'Please send updated PI.', parsed.bodyText)

// 6. WebStore recleanAllEmailBodies
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-clean-db-'))
const store = new WebStore(path.join(tmpDir, 'cases.db'), tmpDir)
try {
  const cid = store.createCase({
    title: '26/12/26 Quote',
    threadKey: 'quote',
    customer: 'Buyer',
    fromAddrs: 'buyer@acme.com',
    status: 'todo',
    primaryDate: todayString(),
    lastActivityAt: new Date().toISOString(),
    messageCount: 1,
    searchText: 'quote',
  })
  const mid = store.insertMessage({
    mailbox: 'INBOX',
    kind: 'email',
    uid: 1,
    uidValidity: '1',
    messageId: 'clean-1@acme.com',
    subject: 'Re: Quote',
    fromAddr: 'buyer@acme.com',
    receivedAt: new Date().toISOString(),
    bodyText: 'New message.\n\n-----Original Message-----\nFrom: old@acme.com\nDate: 2026-01-01\nVery old quote',
    caseId: cid,
  })
  const res = store.recleanAllEmailBodies(cleanEmailBody, filterAttachNames)
  const after = store.messagesOfCase(cid).find((m) => m.id === mid)
  check(
    '18. recleanAllEmailBodies 批量重洗历史邮件',
    res.scanned === 1 && res.updated === 1 && res.casesUpdated === 1 && after.bodyText === 'New message.' && after.mailbox === 'INBOX',
    JSON.stringify({ res, bodyText: after.bodyText, mailbox: after.mailbox }),
  )

  // 7. Attachment noise filter (exact SOTI screenshot list + real attachments preserved)
  const sotiAtts = [
    '015B91B6-A87E-4A29-B356-8FEC1B21A0C4.png',
    'orian_logo_long_line_0daa5cdb-ea15-4382-a7f1-69c1aa23d020.png',
    '058_line_9bae9502-1e3a-48a3-ba5e-34ed9cd44185.png',
    'facebook_33b6c76f-e248-4c55-9f09-9ea880f95f7c.png',
    'linkedin_3ca2ac0f-dba6-49ea-b3b2-271a37ca4c92.png',
    'x_4efdb966-2bf5-4b8b-a074-c5940e0e3af2.png',
    'instegram_a028bd2c-1ac5-49f2-9644-0a2555f938c5.png',
    '~WRD0001.jpg',
    'image001.png', 'image002.png', 'image003.png', 'image004.png', 'image005.png',
    'image006.png', 'image007.png', 'image008.png', 'image009.png', 'image010.png',
    'oledata.mso',
  ]
  const realAtts = ['Quotation_SD420.pdf', 'CE_Report.pdf', 'Packing_List.xlsx', 'wiring_photo.jpg']
  const filteredMix = filterAttachNames([...sotiAtts, ...realAtts])
  check(
    '19. filterAttachNames 清除全部 19 个截图垃圾附件并保留真实业务附件',
    filterAttachNames(sotiAtts).length === 0 && JSON.stringify(filteredMix) === JSON.stringify(realAtts),
    filteredMix,
  )

  // 8. MIME multipart/related inline cid image in quoted HTML dropped while real PDF kept
  const rawMixed = [
    'From: Buyer <buyer@acme.com>',
    'To: me@corp.com',
    'Subject: Re: Quote',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="MIX"',
    '',
    '--MIX',
    'Content-Type: multipart/related; boundary="REL"',
    '',
    '--REL',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<div>Please check attached PDF.</div><blockquote><img src="cid:oldlogo1"></blockquote>',
    '--REL',
    'Content-Type: image/png; name="sig_pic.png"',
    'Content-Disposition: inline; filename="sig_pic.png"',
    'Content-ID: <oldlogo1>',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.alloc(30000, 1).toString('base64'),
    '--REL--',
    '--MIX',
    'Content-Type: application/pdf; name="Quotation_SD420.pdf"',
    'Content-Disposition: attachment; filename="Quotation_SD420.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('%PDF-1.4 fake').toString('base64'),
    '--MIX--',
    '',
  ].join('\r\n')
  const parsedMixed = parseMessage(Buffer.from(rawMixed, 'utf8'))
  check(
    '20. MIME 过滤引用块内的内联 cid 图片并保留真实 PDF 附件',
    parsedMixed.hasAttachments === true && parsedMixed.attachments.length === 1 && parsedMixed.attachments[0].name === 'Quotation_SD420.pdf',
    parsedMixed.attachments.map((a) => a.name),
  )

  // 9. recleanAllEmailBodies cleans attachNames in SQLite
  const mid2 = store.insertMessage({
    mailbox: 'INBOX',
    kind: 'email',
    uid: 2,
    uidValidity: '1',
    messageId: 'clean-2@acme.com',
    subject: 'Re: Clean Atts',
    fromAddr: 'buyer@acme.com',
    receivedAt: new Date().toISOString(),
    bodyText: 'Hi team, ok.',
    hasAttachments: true,
    attachNames: ['image001.png', '~WRD0001.jpg', 'facebook_33b6c76f-e248-4c55-9f09-9ea880f95f7c.png'],
    caseId: cid,
  })
  const res2 = store.recleanAllEmailBodies(cleanEmailBody, filterAttachNames)
  const after2 = store.messagesOfCase(cid).find((m) => m.id === mid2)
  check(
    '21. recleanAllEmailBodies 同步清理历史 attachNames 与 hasAttachments',
    res2.attachUpdated === 1 && after2.attachNames.length === 0 && after2.hasAttachments === false,
    { res2, attachNames: after2.attachNames, hasAttachments: after2.hasAttachments },
  )
} finally {
  store.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

console.log(failures === 0 ? '\n全部通过' : '\n失败 ' + failures + ' 项')
process.exit(failures === 0 ? 0 : 1)
