// 独立 Web 版数据层：直接继承 lib/db.js 的核心 Store，零重复实现，仅扩展多用户会话、密文凭据、LLM 配置与演示数据。

import path from 'node:path'
import { Store, ACCOUNT_FIELDS, STATUSES, dateKeyOf, shortDateText, trimText, todayString } from '../lib/db.js'
import {
  decryptSecretWithFallback,
  deriveEncryptionKey,
  encryptSecret,
  hashPassword,
  hashSessionToken,
  loadOrCreateSecretKey,
  readExistingSecretKey,
} from './auth.js'

export { STATUSES, dateKeyOf, shortDateText, trimText, todayString }

const WEB_EXTRA_SCHEMA = `
create table if not exists users (
  id integer primary key autoincrement,
  username text unique not null,
  passwordHash text not null,
  displayName text default '',
  role text default 'admin',
  createdAt text not null,
  updatedAt text not null
);

create table if not exists sessions (
  token text primary key,
  userId integer not null,
  rememberMe integer not null default 0,
  expiresAt text not null,
  createdAt text not null
);
create index if not exists sessions_user on sessions(userId);
create index if not exists sessions_expires on sessions(expiresAt);

create table if not exists llm_config (
  id integer primary key check (id = 1),
  baseUrl text not null default 'https://api.deepseek.com/v1',
  apiKey text not null default '',
  model text not null default 'deepseek-chat',
  reasoningEffort text not null default '',
  updatedAt text not null default ''
);
`

const WEB_EXTRA_MIGRATIONS = [
  ['llm_config', 'reasoningEffort', "text not null default ''"],
]

const LLM_FIELDS = ['baseUrl', 'apiKey', 'model', 'reasoningEffort']

function normalizeReasoningEffort (value) {
  const v = String(value ?? '').trim().toLowerCase()
  return (v === 'low' || v === 'medium' || v === 'high') ? v : ''
}

function nowIso () {
  return new Date().toISOString()
}

export class WebStore extends Store {
  constructor (file, dataDir, options = {}) {
    const dir = dataDir || path.dirname(file)
    const envEncKey = options && options.encryptionKey
    const envAuthSecret = options && options.authSecret
    let secretKey
    if (envEncKey) {
      secretKey = Buffer.isBuffer(envEncKey) && envEncKey.length === 32 ? envEncKey : deriveEncryptionKey(envEncKey)
    } else if (envAuthSecret) {
      secretKey = deriveEncryptionKey(envAuthSecret)
    } else {
      secretKey = loadOrCreateSecretKey(dir)
    }
    const diskKey = readExistingSecretKey(dir)

    super(file, { extraSchema: WEB_EXTRA_SCHEMA, extraMigrations: WEB_EXTRA_MIGRATIONS })

    this.dataDir = dir
    this.secretKey = secretKey
    this.legacySecretKey = diskKey && !diskKey.equals(secretKey) ? diskKey : null
    this.sessionSecret = String(envAuthSecret || '') || secretKey.toString('hex')

    if (!this._stmt('select id from llm_config where id = 1').get()) {
      this._stmt('insert into llm_config (id, updatedAt) values (1, ?)').run(nowIso())
    }
    this.migrateSecretsToEncrypted()
  }

  migrateSecretsToEncrypted () {
    const accountRow = this._stmt('select authCode from account where id = 1').get()
    if (accountRow && accountRow.authCode) {
      const res = decryptSecretWithFallback(accountRow.authCode, this.secretKey, this.legacySecretKey)
      if (res.plain && res.needsReencrypt) {
        this._stmt('update account set authCode = ? where id = 1').run(encryptSecret(res.plain, this.secretKey))
      }
    }
    const llmRow = this._stmt('select apiKey from llm_config where id = 1').get()
    if (llmRow && llmRow.apiKey) {
      const res = decryptSecretWithFallback(llmRow.apiKey, this.secretKey, this.legacySecretKey)
      if (res.plain && res.needsReencrypt) {
        this._stmt('update llm_config set apiKey = ?, updatedAt = ? where id = 1').run(encryptSecret(res.plain, this.secretKey), nowIso())
      }
    }
  }

  hashToken (rawToken) {
    return hashSessionToken(rawToken, this.sessionSecret)
  }

  // ---------- 加密账户覆盖 ----------

  getAccount () {
    const row = super.getAccount()
    if (!row) return null
    return {
      ...row,
      authCode: decryptSecretWithFallback(row.authCode || '', this.secretKey, this.legacySecretKey).plain,
    }
  }

  saveAccount (patch) {
    const nextPatch = { ...patch }
    if ('authCode' in nextPatch && nextPatch.authCode !== undefined) {
      const plain = String(nextPatch.authCode ?? '')
      nextPatch.authCode = plain ? encryptSecret(plain, this.secretKey) : ''
    }
    const sets = []
    const values = []
    for (const key of ACCOUNT_FIELDS) {
      if (!(key in nextPatch) || nextPatch[key] === undefined) continue
      sets.push(key + ' = ?')
      values.push(nextPatch[key])
    }
    if (!sets.length) return this.getAccount()
    this._stmt('update account set ' + sets.join(', ') + ' where id = 1').run(...values)
    return this.getAccount()
  }

  // ---------- 用户与会话 ----------

  userCount () {
    const row = this._stmt('select count(*) as n from users').get()
    return Number(row ? row.n : 0)
  }

  findUserByUsername (username) {
    if (!username) return null
    return this._stmt('select * from users where username = ? collate nocase limit 1').get(String(username).trim()) || null
  }

  getUserById (id) {
    return this._stmt('select id, username, displayName, role, createdAt, updatedAt from users where id = ?').get(Number(id)) || null
  }

  createUser ({ username, passwordHash, displayName = '', role = 'admin' }) {
    const at = nowIso()
    const info = this._stmt(
      'insert into users (username, passwordHash, displayName, role, createdAt, updatedAt) values (?,?,?,?,?,?)',
    ).run(String(username).trim(), String(passwordHash), String(displayName || ''), String(role || 'admin'), at, at)
    return Number(info.lastInsertRowid) || 0
  }

  updateUserPassword (userId, passwordHash) {
    this._stmt('update users set passwordHash = ?, updatedAt = ? where id = ?').run(String(passwordHash), nowIso(), Number(userId))
  }

  ensureDefaultAdmin (username, password, { syncExisting = false } = {}) {
    const cleanName = String(username || 'admin').trim() || 'admin'
    if (this.userCount() > 0) {
      return syncExisting && password ? this.syncAdminCredentials(cleanName, password) : { created: false, synced: false, username: '' }
    }
    this.createUser({ username: cleanName, passwordHash: hashPassword(password), displayName: '管理员', role: 'admin' })
    return { created: true, synced: false, username: cleanName }
  }

  syncAdminCredentials (username, password) {
    const cleanName = String(username || 'admin').trim() || 'admin'
    const admin = this._stmt("select * from users where role = 'admin' order by id asc limit 1").get()
    if (!admin) return { created: false, synced: false, username: '' }
    this.tx(() => {
      this._stmt('update users set username = ?, passwordHash = ?, updatedAt = ? where id = ?')
        .run(cleanName, hashPassword(password), nowIso(), admin.id)
      this.deleteUserSessions(admin.id)
    })
    return { created: false, synced: true, username: cleanName }
  }

  createSession ({ token, userId, rememberMe = false, expiresAt }) {
    this._stmt('insert into sessions (token, userId, rememberMe, expiresAt, createdAt) values (?,?,?,?,?)')
      .run(this.hashToken(token), Number(userId), rememberMe ? 1 : 0, String(expiresAt), nowIso())
  }

  getSession (token) {
    if (!token) return null
    const row = this._stmt(
      `select s.token, s.userId, s.rememberMe, s.expiresAt, s.createdAt, u.username, u.displayName, u.role
       from sessions s join users u on u.id = s.userId where s.token = ?`,
    ).get(this.hashToken(token))
    if (!row) return null
    if (new Date(row.expiresAt).getTime() <= Date.now()) {
      this._stmt('delete from sessions where token = ?').run(row.token)
      return null
    }
    return {
      token: row.token,
      userId: row.userId,
      rememberMe: !!row.rememberMe,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      user: { id: row.userId, username: row.username, displayName: row.displayName || '', role: row.role || 'admin' },
    }
  }

  deleteSession (token) {
    if (!token) return
    this._stmt('delete from sessions where token = ?').run(this.hashToken(token))
  }

  deleteUserSessions (userId) {
    this._stmt('delete from sessions where userId = ?').run(Number(userId))
  }

  deleteOtherSessions (userId, keepToken) {
    this._stmt('delete from sessions where userId = ? and token <> ?').run(Number(userId), keepToken ? this.hashToken(keepToken) : '')
  }

  pruneExpiredSessions () {
    this._stmt('delete from sessions where expiresAt <= ?').run(nowIso())
  }

  // ---------- LLM 配置 ----------

  getLlmConfig () {
    const row = this._stmt('select * from llm_config where id = 1').get()
    if (!row) {
      return { id: 1, baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', reasoningEffort: '', updatedAt: '' }
    }
    return {
      id: row.id,
      baseUrl: row.baseUrl || 'https://api.deepseek.com/v1',
      apiKey: decryptSecretWithFallback(row.apiKey || '', this.secretKey, this.legacySecretKey).plain,
      model: row.model || 'deepseek-chat',
      reasoningEffort: normalizeReasoningEffort(row.reasoningEffort),
      updatedAt: row.updatedAt || '',
    }
  }

  saveLlmConfig (patch) {
    const sets = ['updatedAt = ?']
    const values = [nowIso()]
    for (const key of LLM_FIELDS) {
      if (!(key in patch) || patch[key] === undefined) continue
      sets.push(key + ' = ?')
      if (key === 'apiKey') {
        const plain = String(patch.apiKey ?? '')
        values.push(plain ? encryptSecret(plain, this.secretKey) : '')
      } else if (key === 'reasoningEffort') {
        values.push(normalizeReasoningEffort(patch.reasoningEffort))
      } else {
        values.push(String(patch[key] ?? '').trim())
      }
    }
    this._stmt('update llm_config set ' + sets.join(', ') + ' where id = 1').run(...values)
    return this.getLlmConfig()
  }

  // ---------- 演示数据（单事务批量写入）----------

  seedDemoIfEmpty () {
    const total = this._stmt('select count(*) as n from cases').get()
    if (Number(total ? total.n : 0) > 0) return { seeded: false, count: 0 }

    const now = Date.now()
    const hoursAgo = (h) => new Date(now - h * 3600000).toISOString()
    const daysAgo = (d) => new Date(now - d * 86400000)
    const dStr = (d) => dateKeyOf(daysAgo(d))
    const dFuture = (d) => dateKeyOf(new Date(now + d * 86400000))

    const demos = [
      {
        cf: {
          title: '德国客户要求更新 CE 认证及首批 200 台交期',
          threadKey: 'demo-nordic-ce-2026',
          customer: 'Lukas Weber · Mueller Automation GmbH',
          source: 'email',
          fromAddrs: 'l.weber@mueller-auto.de',
          status: 'todo',
          primaryDate: dStr(0),
          lastActivityAt: hoursAgo(2),
          pinnedAt: hoursAgo(1),
          summary: '德国客户 Mueller Automation 计划下单 200 台伺服驱动器，要求本周五前提供新版 CE 符合性声明、更新后的装箱单及 FOB 上海港交期确认。',
          asks: [
            { text: '发送最新版 CE 认证（EN 61800-5-1）PDF 文件', owner: 'us', deadline: dFuture(2) },
            { text: '确认 200 台标准款及定制线束的最短交期（FOB 上海）', owner: 'us', deadline: dFuture(2) },
            { text: '客户收到文件后确认最终采购订单 PO 编号', owner: 'customer', deadline: dFuture(5) },
          ],
          suggestions: [
            { text: '先向品质部调取 2026 年新版 CE 报告并附带测试编号', why: '欧洲清关近期对标准版本号核验较严' },
            { text: '同步向生产计划部确认库存半成品，报价时给出分批交货方案', why: '200 台全量直发可能超客户预期窗口' },
          ],
        },
        messages: [
          {
            uid: 1,
            messageId: '<demo-1@mueller-auto.de>',
            kind: 'email',
            source: 'email',
            subject: 'Updated CE Declaration & Lead Time for 200x Servo Drive SD-420',
            subjectZh: 'SD-420 伺服驱动器新版 CE 声明及 200 台交期询问',
            fromName: 'Lukas Weber',
            fromAddr: 'l.weber@mueller-auto.de',
            toAddrs: 'sales@company.com',
            receivedAt: hoursAgo(2),
            bodyText: 'Hi Team,\n\nWe are finalizing our Q2 procurement plan for the SD-420 servo drives (total 200 units, with 2m shielded cable harness).\n\nBefore our purchasing department releases the formal PO, could you please share:\n1. The updated CE Declaration of Conformity referencing EN 61800-5-1.\n2. Confirmed lead time on FOB Shanghai basis and packing list estimates.\n\nWe would appreciate a reply by Friday so we can lock the vessel space in time.\n\nBest regards,\nLukas Weber\nSupply Chain Manager, Mueller Automation GmbH',
            bodyZh: '团队你好，\n\n我们正在敲定第二季度 SD-420 伺服驱动器的采购计划（共 200 台，配 2 米屏蔽线束）。\n\n在采购部正式下发 PO 之前，麻烦提供以下资料：\n1. 引用 EN 61800-5-1 标准的新版 CE 符合性声明。\n2. 基于 FOB 上海港的确认交期及预估装箱单。\n\n请尽量在本周五前回复，以便我们及时锁定船期舱位。\n\n此致，\nLukas Weber\n供应链经理，Mueller Automation GmbH',
            attachNames: ['SD-420_Cable_Spec_RevB.pdf'],
          },
        ],
        records: [{ at: hoursAgo(2), kind: 'customer', action: '收到客户新邮件', detail: '询问新版 CE 声明及 200 台 FOB 交期' }],
      },
      {
        cf: {
          title: '越南代理反馈产线网关固件升级后掉线排查',
          threadKey: 'demo-vn-gateway-02',
          customer: 'Minh Nguyen · VinaTech Industrial',
          source: 'email',
          fromAddrs: 'minh.n@vinatech.vn',
          status: 'doing',
          primaryDate: dStr(1),
          lastActivityAt: hoursAgo(5),
          summary: '越南代理 VinaTech 在 3 号产线升级网关固件至 v3.4.2 后，出现约每 4 小时 MQTT 重连一次的情况。客户已回传日志包，研发正在比对心跳超时参数。',
          asks: [
            { text: '分析客户提供的 gateway_debug.log，定位 MQTT 断开原因', owner: 'us', deadline: dFuture(1) },
            { text: '必要时提供回退固件 v3.3.9 或热修复补丁', owner: 'us', deadline: dFuture(2) },
            { text: '客户确认现场路由器 NAT 超时设置', owner: 'customer', deadline: '' },
          ],
          suggestions: [
            { text: '先检查 v3.4.2 中 Keep-Alive 默认值是否从 60s 缩短到 15s', why: '跨网段 NAT 超时常在短心跳下触发断链' },
            { text: '在给出正式补丁前先发一份临时参数调整指南', why: '降低客户产线停机焦虑' },
          ],
        },
        messages: [
          {
            uid: 2,
            messageId: '<demo-2@vinatech.vn>',
            kind: 'email',
            source: 'email',
            subject: 'MQTT disconnect issue after upgrading GW-200 to v3.4.2',
            subjectZh: 'GW-200 升级至 v3.4.2 后出现 MQTT 断线问题',
            fromName: 'Minh Nguyen',
            fromAddr: 'minh.n@vinatech.vn',
            toAddrs: 'support@company.com',
            receivedAt: hoursAgo(18),
            bodyText: 'Dear Support,\n\nAfter upgrading 6 units of GW-200 on Line 3 to firmware v3.4.2 yesterday, the gateways disconnect from our local MQTT broker roughly every 4 hours and reconnect after 20 seconds.\n\nCould your engineering team help check this? We have not changed any PLC settings.\n\nThanks,\nMinh',
            bodyZh: '技术支持你好，\n\n昨天我们将 3 号产线的 6 台 GW-200 升级到 v3.4.2 固件后，网关大约每 4 小时就会与本地 MQTT 服务器断开一次，并在 20 秒后重连。\n\n能否请你们研发团队协助排查？我们这边没有改动过任何 PLC 设置。\n\n谢谢，\nMinh',
            attachNames: [],
          },
          {
            uid: 3,
            messageId: '<demo-3@vinatech.vn>',
            kind: 'email',
            source: 'email',
            subject: 'Re: MQTT disconnect issue after upgrading GW-200 to v3.4.2',
            subjectZh: '回复：GW-200 升级至 v3.4.2 后出现 MQTT 断线问题（附日志）',
            fromName: 'Minh Nguyen',
            fromAddr: 'minh.n@vinatech.vn',
            toAddrs: 'support@company.com',
            receivedAt: hoursAgo(5),
            bodyText: 'Hi,\n\nAs requested, please find the debug logs from unit #02 attached. The disconnection happened at 02:14 and 06:18 local time.\n\nLet us know if we should roll back to v3.3.9.\n\nRegards,\nMinh',
            bodyZh: '你好，\n\n按要求附上 02 号网关的调试日志。断线分别发生在当地时间 02:14 和 06:18。\n\n请告知我们是否需要回退到 v3.3.9。\n\n祝好，\nMinh',
            attachNames: ['gateway_debug_02.log'],
          },
        ],
        records: [
          { at: hoursAgo(18), kind: 'customer', action: '收到客户新邮件', detail: '反馈 v3.4.2 固件 MQTT 间歇性断线' },
          { at: hoursAgo(12), kind: 'manual', status: 'doing', action: '已索取现场日志并转交研发', detail: '让客户导出现场 02 号设备最近 24 小时 debug 日志', nextStep: '收到日志后比对 TLS 握手与心跳包' },
          { at: hoursAgo(5), kind: 'customer', action: '客户回复附件', detail: '已回传 gateway_debug_02.log' },
        ],
      },
      {
        cf: {
          title: '深圳华兴设备微信确认定制面板丝印与样品寄送',
          threadKey: 'demo-hx-wechat-03',
          customer: '周经理 · 华兴智能设备',
          source: 'wechat',
          fromAddrs: '',
          status: 'waiting',
          primaryDate: dStr(2),
          lastActivityAt: hoursAgo(9),
          summary: '国内客户华兴智能通过微信确认了两款铝面板的丝印修改稿，我方已将最新打样图纸发回并安排顺丰寄送前批色样，等待客户签收并确认量产放行。',
          asks: [
            { text: '客户签收色样并确认丝印字号与 Pantone 色号', owner: 'customer', deadline: dFuture(3) },
            { text: '确认后安排模具排产与首付款水单核对', owner: 'us', deadline: '' },
          ],
          suggestions: [{ text: '明天上午顺丰签收后在微信群提醒周经理拍照核对', why: '避免样品放前台无人确认耽误排产' }],
        },
        messages: [
          {
            uid: 4,
            messageId: '',
            kind: 'wechat',
            source: 'wechat',
            subject: '微信跟进：定制面板丝印修改与色样寄送',
            subjectZh: '微信跟进：定制面板丝印修改与色样寄送',
            fromName: '周经理（华兴智能）',
            fromAddr: '',
            toAddrs: '',
            receivedAt: hoursAgo(26),
            bodyText: '周经理：你们上次发的黑色拉丝面板样块我看过了，质感没问题，就是右上角型号丝印稍微偏小了一点，能不能放大 15%？另外指示灯孔边缘想加一圈细白框。下周三前我们内部要定版。',
            bodyZh: '周经理：你们上次发的黑色拉丝面板样块我看过了，质感没问题，就是右上角型号丝印稍微偏小了一点，能不能放大 15%？另外指示灯孔边缘想加一圈细白框。下周三前我们内部要定版。',
            attachNames: ['面板修改示意图.png'],
          },
        ],
        records: [
          { at: hoursAgo(26), kind: 'customer', action: '录入微信聊天记录', detail: '客户提出型号丝印放大 15% 并加细白框' },
          { at: hoursAgo(9), kind: 'manual', status: 'waiting', action: '已回发修改稿并寄出对比色样', detail: '顺丰单号 SF14289012345，预计明日送达', nextStep: '等待客户签收并确认量产放行' },
        ],
      },
      {
        cf: {
          title: '美国分销商续签年度返点协议与信用证条款确认',
          threadKey: 'demo-apex-rebate-04',
          customer: 'Sarah Jenkins · Apex Controls Inc.',
          source: 'email',
          fromAddrs: 's.jenkins@apexcontrols.com',
          status: 'done',
          primaryDate: dStr(6),
          lastActivityAt: daysAgo(3).toISOString(),
          archivedAt: daysAgo(3).toISOString(),
          summary: '美国分销商 Apex Controls 已确认 2026 年度阶梯返点协议条款（年采购额满 50 万美元返 3%），双方已完成电子签章并归档。',
          asks: [{ text: '归档双方签章版年度返点协议至 CRM 与财务文件夹', owner: 'us', deadline: '' }],
          suggestions: [{ text: '下季度初同步核对 Q1 发货额并给客户发进度简报', why: '有助于激励客户冲刺更高返点档位' }],
        },
        messages: [
          {
            uid: 5,
            messageId: '<demo-5@apexcontrols.com>',
            kind: 'email',
            source: 'email',
            subject: 'Signed 2026 Distributor Rebate Addendum - Apex Controls',
            subjectZh: '已签署：Apex Controls 2026 年度分销商返点补充协议',
            fromName: 'Sarah Jenkins',
            fromAddr: 's.jenkins@apexcontrols.com',
            toAddrs: 'sales@company.com',
            receivedAt: daysAgo(3).toISOString(),
            bodyText: 'Hi,\n\nAttached is the countersigned 2026 Distributor Rebate Addendum confirming the 3% tier above $500K annual volume and net-45 payment terms on approved L/C orders.\n\nThank you for the smooth renewal!\n\nBest,\nSarah Jenkins\nVP Procurement, Apex Controls Inc.',
            bodyZh: '你好，\n\n附件为双方会签的 2026 年度分销商返点补充协议，确认年采购额满 50 万美元适用 3% 返点档位，且核准信用证订单享 45 天账期。\n\n感谢本次顺利续签！\n\n祝好，\nSarah Jenkins\n采购副总裁，Apex Controls Inc.',
            attachNames: ['Apex_2026_Rebate_Addendum_Signed.pdf'],
          },
        ],
        records: [
          { at: daysAgo(5).toISOString(), kind: 'manual', status: 'waiting', action: '已发送终版合同 PDF', detail: '法务与财务均已复核无误', nextStep: '等待对方回传签章版' },
          { at: daysAgo(3).toISOString(), kind: 'manual', status: 'done', action: '收到会签件并归档', detail: '协议生效，已同步至财务账套与 CRM', nextStep: '' },
        ],
      },
    ]

    return this.tx(() => {
      let count = 0
      for (const demo of demos) {
        const { cf } = demo
        const caseId = this.createCase({
          ...cf,
          messageCount: demo.messages.length,
          searchText: [cf.title, cf.customer, cf.fromAddrs, cf.summary].join(' '),
        })
        if (cf.pinnedAt) this._stmt('update cases set pinnedAt = ? where id = ?').run(cf.pinnedAt, caseId)
        if (cf.archivedAt) this._stmt('update cases set archivedAt = ? where id = ?').run(cf.archivedAt, caseId)

        for (const m of demo.messages) {
          const msgId = this.insertMessage({
            mailbox: 'demo',
            uidValidity: 'demo',
            ccAddrs: '',
            ...m,
            size: Buffer.byteLength(m.bodyText || '', 'utf8'),
            hasAttachments: m.attachNames.length > 0,
            caseId,
          })
          if (msgId) {
            this.updateMessageAnalysis(msgId, {
              subjectZh: m.subjectZh,
              bodyZh: m.bodyZh,
              summary: cf.summary,
              asks: cf.asks,
              suggestions: cf.suggestions,
              state: 'done',
              error: '',
            })
          }
        }
        for (const rec of demo.records) this.addRecord(caseId, rec)
        this.recomputeCase(caseId)
        count += 1
      }
      return { seeded: true, count }
    })
  }
}
