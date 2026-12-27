// 独立 Web 版数据层：与桌面插件 cases.db 完全兼容，并扩展多用户会话与 LLM 配置。

import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  decryptSecretWithFallback,
  deriveEncryptionKey,
  encryptSecret,
  hashPassword,
  hashSessionToken,
  loadOrCreateSecretKey,
  readExistingSecretKey,
} from './auth.js'

const SCHEMA = `
create table if not exists account (
  id integer primary key check (id = 1),
  provider text not null default 'netease',
  email text not null default '',
  authCode text not null default '',
  imapHost text not null default 'imap.qiye.163.com',
  imapPort integer not null default 993,
  syncDays integer not null default 14,
  scheduleTime text not null default '08:30',
  unreadOnly integer not null default 1,
  internalDomains text not null default '',
  lastRunAt text,
  lastAttemptAt text default '',
  lastResult text default '',
  lastError text default '',
  uidValidity text default ''
);

create table if not exists cases (
  id integer primary key autoincrement,
  title text not null default '',
  threadKey text not null default '',
  customer text default '',
  source text not null default 'email',
  fromAddrs text default '',
  status text not null default 'todo',
  primaryDate text not null default '',
  lastActivityAt text not null default '',
  messageCount integer not null default 0,
  summary text default '',
  asks text default '[]',
  suggestions text default '[]',
  archivedAt text,
  deletedAt text,
  pinnedAt text not null default '',
  createdAt text not null,
  updatedAt text not null,
  searchText text default ''
);
create index if not exists cases_list on cases(deletedAt, archivedAt, lastActivityAt);

create table if not exists messages (
  id integer primary key autoincrement,
  mailbox text not null default 'INBOX',
  kind text not null default 'email',
  source text not null default 'email',
  uid integer not null,
  uidValidity text not null default '',
  messageId text default '',
  subject text default '',
  fromName text default '',
  fromAddr text default '',
  toAddrs text default '',
  ccAddrs text default '',
  receivedAt text not null,
  size integer default 0,
  bodyText text default '',
  hasAttachments integer default 0,
  attachNames text default '[]',
  subjectZh text default '',
  bodyZh text default '',
  summary text default '',
  asks text default '[]',
  suggestions text default '[]',
  analysisState text default 'pending',
  analysisError text default '',
  caseId integer,
  createdAt text not null
);
create unique index if not exists messages_uid on messages(mailbox, uidValidity, uid);
create index if not exists messages_mid on messages(messageId);
create index if not exists messages_case on messages(caseId, receivedAt);

create table if not exists records (
  id integer primary key autoincrement,
  caseId integer not null,
  at text not null,
  kind text not null default 'manual',
  status text default '',
  action text default '',
  detail text default '',
  nextStep text default '',
  createdAt text not null
);
create index if not exists records_case on records(caseId, at);

create table if not exists attachments (
  id integer primary key autoincrement,
  caseId integer not null,
  messageId integer not null,
  name text default '',
  mime text default '',
  size integer default 0,
  file text default '',
  createdAt text not null
);
create index if not exists attachments_message on attachments(messageId);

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

create table if not exists sync_state (
  mailbox text primary key,
  uidValidity text not null default '',
  lastUid integer not null default 0,
  updatedAt text not null default ''
);

create table if not exists ignored_items (
  id integer primary key autoincrement,
  kind text not null,
  value text not null,
  caseId integer,
  reason text not null default 'deleted',
  createdAt text not null
);
create unique index if not exists ignored_items_kv on ignored_items(kind, value);
`

export const STATUSES = ['todo', 'doing', 'waiting', 'done', 'muted']

// 老库升级：SQLite 不支持 add column if not exists，逐项检查。
const MIGRATIONS = [
  ['account', 'unreadOnly', 'integer not null default 1'],
  ['account', 'internalDomains', "text not null default ''"],
  ['cases', 'source', "text not null default 'email'"],
  ['messages', 'kind', "text not null default 'email'"],
  ['messages', 'source', "text not null default 'email'"],
  ['messages', 'subjectZh', "text default ''"],
  ['messages', 'bodyZh', "text default ''"],
  ['messages', 'summary', "text default ''"],
  ['messages', 'asks', "text default '[]'"],
  ['messages', 'suggestions', "text default '[]'"],
  ['messages', 'analysisState', "text default 'pending'"],
  ['messages', 'analysisError', "text default ''"],
  ['cases', 'pinnedAt', "text not null default ''"],
  ['llm_config', 'reasoningEffort', "text not null default ''"],
]

const ACCOUNT_FIELDS = [
  'provider',
  'email',
  'authCode',
  'imapHost',
  'imapPort',
  'syncDays',
  'scheduleTime',
  'unreadOnly',
  'internalDomains',
]

const LLM_FIELDS = ['baseUrl', 'apiKey', 'model', 'reasoningEffort']

function normalizeReasoningEffort (value) {
  const v = String(value ?? '').trim().toLowerCase()
  return (v === 'low' || v === 'medium' || v === 'high') ? v : ''
}

function nowIso () {
  return new Date().toISOString()
}

export class WebStore {
  constructor (file, dataDir, options = {}) {
    this.file = file
    this.dataDir = dataDir || path.dirname(file)

    const envEncKey = options && options.encryptionKey
    const envAuthSecret = options && options.authSecret
    if (envEncKey) {
      this.secretKey = Buffer.isBuffer(envEncKey) && envEncKey.length === 32
        ? envEncKey
        : deriveEncryptionKey(envEncKey)
    } else if (envAuthSecret) {
      this.secretKey = deriveEncryptionKey(envAuthSecret)
    } else {
      this.secretKey = loadOrCreateSecretKey(this.dataDir)
    }

    const diskKey = readExistingSecretKey(this.dataDir)
    this.legacySecretKey = diskKey && !diskKey.equals(this.secretKey) ? diskKey : null
    this.sessionSecret = String(envAuthSecret || '') || this.secretKey.toString('hex')

    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 4000')
    this.db.exec(SCHEMA)
    for (const [table, column, ddl] of MIGRATIONS) {
      const exists = this.db
        .prepare('pragma table_info(' + table + ')')
        .all()
        .some((row) => row.name === column)
      if (!exists) this.db.exec('alter table ' + table + ' add column ' + column + ' ' + ddl)
    }
    const accountRow = this.db.prepare('select id from account where id = 1').get()
    if (!accountRow) this.db.prepare('insert into account (id) values (1)').run()
    const llmRow = this.db.prepare('select id from llm_config where id = 1').get()
    if (!llmRow) this.db.prepare('insert into llm_config (id, updatedAt) values (1, ?)').run(nowIso())

    this.migrateSecretsToEncrypted()
  }

  migrateSecretsToEncrypted () {
    const accountRow = this.db.prepare('select authCode from account where id = 1').get()
    if (accountRow && accountRow.authCode) {
      const res = decryptSecretWithFallback(accountRow.authCode, this.secretKey, this.legacySecretKey)
      if (res.plain && res.needsReencrypt) {
        this.db.prepare('update account set authCode = ? where id = 1').run(encryptSecret(res.plain, this.secretKey))
      }
    }
    const llmRow = this.db.prepare('select apiKey from llm_config where id = 1').get()
    if (llmRow && llmRow.apiKey) {
      const res = decryptSecretWithFallback(llmRow.apiKey, this.secretKey, this.legacySecretKey)
      if (res.plain && res.needsReencrypt) {
        this.db.prepare('update llm_config set apiKey = ?, updatedAt = ? where id = 1').run(encryptSecret(res.plain, this.secretKey), nowIso())
      }
    }
  }

  hashToken (rawToken) {
    return hashSessionToken(rawToken, this.sessionSecret)
  }

  close () {
    try {
      this.db.close()
    } catch {
      // 关闭失败不影响退出
    }
  }

  // ---------- 账户 ----------

  getAccount () {
    const row = this.db.prepare('select * from account where id = 1').get()
    if (!row) return null
    return {
      ...row,
      authCode: decryptSecretWithFallback(row.authCode || '', this.secretKey, this.legacySecretKey).plain,
    }
  }

  saveAccount (patch) {
    const sets = []
    const values = []
    for (const key of ACCOUNT_FIELDS) {
      if (!(key in patch) || patch[key] === undefined) continue
      sets.push(key + ' = ?')
      if (key === 'authCode') {
        const plain = String(patch.authCode ?? '')
        values.push(plain ? encryptSecret(plain, this.secretKey) : '')
      } else {
        values.push(patch[key])
      }
    }
    if (!sets.length) return this.getAccount()
    this.db.prepare('update account set ' + sets.join(', ') + ' where id = 1').run(...values)
    return this.getAccount()
  }

  markRun ({ at, result }) {
    const stamp = at || nowIso()
    this.db
      .prepare("update account set lastRunAt = ?, lastAttemptAt = ?, lastResult = ?, lastError = '' where id = 1")
      .run(stamp, stamp, String(result || ''))
  }

  // 失败只记尝试时间，不动 lastRunAt：这样补跑逻辑还会继续尝试
  markFailure ({ at, error }) {
    this.db
      .prepare("update account set lastAttemptAt = ?, lastError = ?, lastResult = '失败' where id = 1")
      .run(at || nowIso(), String(error || ''))
  }

  // ---------- 同步水位线 & 屏蔽表 ----------

  getSyncState (mailbox) {
    const row = this.db.prepare('select mailbox, uidValidity, lastUid, updatedAt from sync_state where mailbox = ?').get(String(mailbox || ''))
    if (!row) return { mailbox: String(mailbox || ''), uidValidity: '', lastUid: 0, updatedAt: '' }
    return {
      mailbox: row.mailbox,
      uidValidity: String(row.uidValidity || ''),
      lastUid: Number(row.lastUid) || 0,
      updatedAt: row.updatedAt || '',
    }
  }

  saveSyncState (mailbox, { uidValidity = '', lastUid = 0 } = {}) {
    const mb = String(mailbox || '')
    if (!mb) return
    const val = String(uidValidity || '')
    const uid = Math.max(0, Number(lastUid) || 0)
    this.db
      .prepare(
        `insert into sync_state (mailbox, uidValidity, lastUid, updatedAt)
         values (?, ?, ?, ?)
         on conflict(mailbox) do update set
           uidValidity = excluded.uidValidity,
           lastUid = excluded.lastUid,
           updatedAt = excluded.updatedAt`,
      )
      .run(mb, val, uid, nowIso())
  }

  addIgnored ({ kind, value, caseId = null, reason = 'deleted' }) {
    const k = String(kind || '').trim().toLowerCase()
    const v = String(value || '').trim().replace(/^<|>$/g, '').toLowerCase()
    if (!k || !v) return
    this.db
      .prepare(
        `insert into ignored_items (kind, value, caseId, reason, createdAt)
         values (?, ?, ?, ?, ?)
         on conflict(kind, value) do update set
           caseId = coalesce(excluded.caseId, ignored_items.caseId),
           reason = excluded.reason`,
      )
      .run(k, v, caseId === null ? null : Number(caseId), String(reason || 'deleted'), nowIso())
  }

  blockCase (caseId, reason = 'deleted') {
    const id = Number(caseId)
    if (!id) return
    const c = this.db.prepare('select id, threadKey from cases where id = ?').get(id)
    if (c && c.threadKey) {
      this.addIgnored({ kind: 'thread_key', value: c.threadKey, caseId: id, reason })
    }
    const msgs = this.db.prepare("select messageId from messages where caseId = ? and messageId <> ''").all(id)
    for (const m of msgs) {
      this.addIgnored({ kind: 'message_id', value: m.messageId, caseId: id, reason })
    }
  }

  unblockCase (caseId) {
    const id = Number(caseId)
    if (!id) return
    this.db.prepare('delete from ignored_items where caseId = ?').run(id)
  }

  getIgnoredSets () {
    const rows = this.db.prepare('select kind, value from ignored_items').all()
    const messageIds = new Set()
    const threadKeys = new Set()
    for (const row of rows) {
      const val = String(row.value || '').toLowerCase()
      if (!val) continue
      if (row.kind === 'message_id') messageIds.add(val)
      else if (row.kind === 'thread_key') threadKeys.add(val)
    }
    return { messageIds, threadKeys }
  }

  // ---------- 去重 ----------

  knownMessageIds () {
    const rows = this.db.prepare("select messageId from messages where messageId <> ''").all()
    return new Set(rows.map((r) => String(r.messageId).toLowerCase()))
  }

  knownUids (mailbox, uidValidity) {
    const rows = this.db
      .prepare('select uid from messages where mailbox = ? and uidValidity = ?')
      .all(mailbox, String(uidValidity))
    return new Set(rows.map((r) => Number(r.uid)))
  }

  knownDomains () {
    const rows = this.db.prepare("select distinct fromAddr from messages where fromAddr like '%@%'").all()
    const set = new Set()
    for (const row of rows) {
      const domain = String(row.fromAddr || '').split('@')[1]
      if (domain) set.add(domain.toLowerCase().trim().replace(/[>)\s].*$/, ''))
    }
    return set
  }

  findByMessageId (messageId) {
    if (!messageId) return null
    return this.db
      .prepare('select * from messages where messageId = ? collate nocase limit 1')
      .get(String(messageId))
  }

  // ---------- 邮件 ----------

  insertMessage (msg) {
    const info = this.db
      .prepare(
        `insert or ignore into messages
          (mailbox, kind, source, uid, uidValidity, messageId, subject, fromName, fromAddr, toAddrs, ccAddrs,
           receivedAt, size, bodyText, hasAttachments, attachNames, caseId, createdAt)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        msg.mailbox || 'INBOX',
        msg.kind || 'email',
        msg.source || 'email',
        Number(msg.uid) || 0,
        String(msg.uidValidity || ''),
        String(msg.messageId || ''),
        String(msg.subject || ''),
        String(msg.fromName || ''),
        String(msg.fromAddr || ''),
        String(msg.toAddrs || ''),
        String(msg.ccAddrs || ''),
        String(msg.receivedAt || nowIso()),
        Number(msg.size) || 0,
        String(msg.bodyText || ''),
        msg.hasAttachments ? 1 : 0,
        JSON.stringify(msg.attachNames || []),
        msg.caseId ?? null,
        nowIso(),
      )
    if (!info || !info.changes) return 0
    return Number(info.lastInsertRowid) || 0
  }

  messagesOfCase (caseId) {
    const rows = this.db
      .prepare('select * from messages where caseId = ? order by receivedAt asc, id asc')
      .all(caseId)
    return rows.map((r) => ({
      id: r.id,
      mailbox: r.mailbox || 'INBOX',
      kind: r.kind || 'email',
      source: r.source || 'email',
      subject: r.subject || '',
      subjectZh: r.subjectZh || '',
      fromName: r.fromName || '',
      fromAddr: r.fromAddr || '',
      toAddrs: r.toAddrs || '',
      ccAddrs: r.ccAddrs || '',
      receivedAt: r.receivedAt,
      size: r.size,
      bodyText: r.bodyText || '',
      bodyZh: r.bodyZh || '',
      summary: r.summary || '',
      asks: safeJson(r.asks, []),
      suggestions: safeJson(r.suggestions, []),
      analysisState: r.analysisState || 'pending',
      analysisError: r.analysisError || '',
      hasAttachments: !!r.hasAttachments,
      attachNames: safeJson(r.attachNames, []),
      attachments: this.attachmentsOfMessage(r.id),
    }))
  }

  recleanAllEmailBodies (cleanFn, cleanAttachFn = null) {
    const rows = this.db
      .prepare("select id, caseId, bodyText, attachNames, hasAttachments from messages where kind = 'email'")
      .all()
    const updateBodyStmt = this.db.prepare('update messages set bodyText = ? where id = ?')
    const updateAttachStmt = this.db.prepare('update messages set attachNames = ?, hasAttachments = ? where id = ?')
    const touchedCases = new Set()
    let updated = 0
    let attachUpdated = 0
    for (const row of rows) {
      const original = String(row.bodyText || '')
      if (original) {
        const cleaned = String(cleanFn('', original) || '')
        if (cleaned && cleaned !== original) {
          updateBodyStmt.run(cleaned, row.id)
          updated++
          if (row.caseId) touchedCases.add(Number(row.caseId))
        }
      }
      if (typeof cleanAttachFn === 'function') {
        const origNames = safeJson(row.attachNames, [])
        const nextNames = cleanAttachFn(origNames)
        const nextHas = nextNames.length > 0 ? 1 : 0
        if (JSON.stringify(nextNames) !== JSON.stringify(origNames) || nextHas !== Number(row.hasAttachments || 0)) {
          updateAttachStmt.run(JSON.stringify(nextNames), nextHas, row.id)
          attachUpdated++
          if (row.caseId) touchedCases.add(Number(row.caseId))
        }
      }
    }
    for (const cid of touchedCases) {
      this.recomputeCase(cid)
    }
    return { scanned: rows.length, updated, attachUpdated, casesUpdated: touchedCases.size }
  }

  // ---------- 附件 ----------

  deleteMessage (messageId) {
    const row = this.db.prepare('select * from messages where id = ?').get(messageId)
    if (!row) return null
    const files = this.db
      .prepare('select file from attachments where messageId = ?')
      .all(messageId)
      .map((item) => item.file)
    this.db.prepare('delete from attachments where messageId = ?').run(messageId)
    this.db.prepare('delete from messages where id = ?').run(messageId)
    if (row.caseId) {
      this.syncCaseCount(row.caseId)
      this.recomputeCase(row.caseId)
    }
    return { caseId: row.caseId, subject: row.subject || '', files }
  }

  attachmentsOfMessage (messageId) {
    return this.db
      .prepare('select id, name, mime, size from attachments where messageId = ? order by id asc')
      .all(messageId)
  }

  addAttachment ({ caseId, messageId, name, mime, size, file }) {
    const info = this.db
      .prepare('insert into attachments (caseId, messageId, name, mime, size, file, createdAt) values (?,?,?,?,?,?,?)')
      .run(caseId, messageId, String(name || ''), String(mime || ''), Number(size) || 0, String(file || ''), nowIso())
    return Number(info.lastInsertRowid) || 0
  }

  getAttachment (id) {
    return this.db.prepare('select * from attachments where id = ?').get(id) || null
  }

  attachmentFilesOfCase (caseId) {
    return this.db.prepare('select file from attachments where caseId = ?').all(caseId).map((r) => r.file)
  }

  nextManualUid () {
    const row = this.db.prepare("select coalesce(max(uid), 0) as n from messages where mailbox = 'manual'").get()
    return Number(row.n || 0) + 1
  }

  // ---------- Case ----------

  createCase (fields) {
    const at = nowIso()
    const info = this.db
      .prepare(
        `insert into cases
          (title, threadKey, customer, source, fromAddrs, status, primaryDate, lastActivityAt,
           messageCount, summary, asks, suggestions, createdAt, updatedAt, searchText)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        String(fields.title || ''),
        String(fields.threadKey || ''),
        String(fields.customer || ''),
        String(fields.source || 'email'),
        String(fields.fromAddrs || ''),
        STATUSES.includes(fields.status) ? fields.status : 'todo',
        String(fields.primaryDate || ''),
        String(fields.lastActivityAt || at),
        Number(fields.messageCount) || 0,
        String(fields.summary || ''),
        JSON.stringify(fields.asks || []),
        JSON.stringify(fields.suggestions || []),
        at,
        at,
        String(fields.searchText || '').toLowerCase(),
      )
    return Number(info.lastInsertRowid) || 0
  }

  touchCase (caseId, { activityAt, addMessages = 0, searchText }) {
    const sets = ['updatedAt = ?', 'messageCount = messageCount + ?', 'lastActivityAt = max(lastActivityAt, ?)']
    const values = [nowIso(), addMessages, String(activityAt || nowIso())]
    if (searchText) {
      sets.push('searchText = ?')
      values.push(String(searchText).toLowerCase())
    }
    values.push(caseId)
    this.db.prepare('update cases set ' + sets.join(', ') + ' where id = ?').run(...values)
  }

  findOpenCaseByThread (threadKey, fromAddr) {
    const match = this.findCaseByThread(threadKey, fromAddr)
    return match && match.active ? match.caseRow : null
  }

  findCaseByThread (threadKey, participantAddrs) {
    const key = String(threadKey || '').trim().toLowerCase()
    if (!key) return null
    const addrs = (Array.isArray(participantAddrs) ? participantAddrs : [participantAddrs])
      .flatMap((v) => String(v || '').split(','))
      .map((s) => {
        const angled = /<([^>]+)>/.exec(s)
        return (angled ? angled[1] : s).trim().toLowerCase()
      })
      .filter(Boolean)
    const domains = new Set(addrs.map((a) => a.split('@')[1] || '').filter(Boolean))

    const rows = this.db
      .prepare('select * from cases where threadKey = ? order by lastActivityAt desc, id desc')
      .all(key)
    if (!rows.length) return null

    const matchesParticipant = (row) => {
      if (!addrs.length) return true
      const rowAddrs = String(row.fromAddrs || '')
        .split(',')
        .map((s) => {
          const angled = /<([^>]+)>/.exec(s)
          return (angled ? angled[1] : s).trim().toLowerCase()
        })
        .filter(Boolean)
      if (!rowAddrs.length) return false
      for (const ra of rowAddrs) {
        if (addrs.includes(ra)) return true
        const rd = ra.split('@')[1] || ''
        if (rd && domains.has(rd)) return true
      }
      return false
    }

    const isActiveRow = (row) => !row.deletedAt && !row.archivedAt && ['todo', 'doing', 'waiting'].includes(row.status)
    const matched = rows.filter(matchesParticipant)
    if (!matched.length) return null

    const activeRow = matched.find(isActiveRow)
    if (activeRow) return { caseRow: decorateCase(activeRow), active: true }
    return { caseRow: decorateCase(matched[0]), active: false }
  }

  setCaseTitle (caseId, title) {
    if (!title) return
    this.db.prepare('update cases set title = ?, updatedAt = ? where id = ?').run(String(title), nowIso(), caseId)
  }

  setStatus (caseId, status) {
    if (!STATUSES.includes(status)) throw new Error('未知状态：' + status)
    this.db.prepare('update cases set status = ?, updatedAt = ? where id = ?').run(status, nowIso(), caseId)
  }

  setArchived (caseId, archived) {
    const at = nowIso()
    if (archived) {
      this.db.prepare("update cases set archivedAt = ?, status = 'done', updatedAt = ? where id = ?").run(at, at, caseId)
    } else {
      this.db.prepare("update cases set archivedAt = null, status = 'doing', updatedAt = ? where id = ?").run(at, caseId)
    }
  }

  setState (caseId, status) {
    if (!STATUSES.includes(status)) throw new Error('未知状态：' + status)
    const at = nowIso()
    if (status === 'done' || status === 'muted') {
      this.db
        .prepare('update cases set status = ?, archivedAt = ?, updatedAt = ? where id = ?')
        .run(status, at, at, caseId)
    } else {
      this.db
        .prepare('update cases set status = ?, archivedAt = null, updatedAt = ? where id = ?')
        .run(status, at, caseId)
    }
  }

  latestManualAt (caseId) {
    const row = this.db
      .prepare("select max(at) as at from records where caseId = ? and kind = 'manual'")
      .get(Number(caseId))
    return row && row.at ? row.at : ''
  }

  reopenOnReply (caseId) {
    const row = this.db.prepare('select id, status, archivedAt, deletedAt from cases where id = ?').get(Number(caseId))
    if (!row || row.deletedAt || row.archivedAt) return null
    if (row.status !== 'waiting') return null
    this.db.prepare("update cases set status = 'todo', archivedAt = null, updatedAt = ? where id = ?").run(nowIso(), row.id)
    return { id: row.id, from: 'waiting' }
  }

  setAnalysis (caseId, { summary, asks, suggestions, title }) {
    const sets = ['updatedAt = ?', 'summary = ?', 'asks = ?', 'suggestions = ?']
    const values = [nowIso(), String(summary || ''), JSON.stringify(asks || []), JSON.stringify(suggestions || [])]
    if (title) {
      sets.push('title = ?')
      values.push(String(title))
    }
    values.push(caseId)
    this.db.prepare('update cases set ' + sets.join(', ') + ' where id = ?').run(...values)
  }

  softDeleteCase (caseId) {
    const at = nowIso()
    this.db.prepare('update cases set deletedAt = ?, updatedAt = ? where id = ?').run(at, at, caseId)
    this.blockCase(caseId, 'deleted')
  }

  deleteCase (caseId) {
    this.blockCase(caseId, 'deleted')
    this.db.prepare('delete from records where caseId = ?').run(caseId)
    this.db.prepare('delete from attachments where caseId = ?').run(caseId)
    this.db.prepare('delete from messages where caseId = ?').run(caseId)
    this.db.prepare('delete from cases where id = ?').run(caseId)
  }

  restoreCase (caseId) {
    this.db.prepare('update cases set deletedAt = null, updatedAt = ? where id = ?').run(nowIso(), caseId)
    this.unblockCase(caseId)
  }

  getCase (caseId, includeDeleted = false) {
    const row = includeDeleted
      ? this.db.prepare('select * from cases where id = ?').get(caseId)
      : this.db.prepare('select * from cases where id = ? and deletedAt is null').get(caseId)
    if (!row) return null
    return decorateCase(row)
  }

  splitMessage (messageId) {
    const row = this.db.prepare('select * from messages where id = ?').get(messageId)
    if (!row || !row.caseId) return null
    const oldCase = this.db.prepare('select * from cases where id = ?').get(row.caseId)
    const siblingCount = this.db
      .prepare('select count(*) as n from messages where caseId = ?')
      .get(row.caseId)
    if (!oldCase || Number(siblingCount.n) < 2) return null

    const when = new Date(row.receivedAt || nowIso())
    const label = row.subjectZh || row.subject || '（无主题）'
    const title = shortDateText(when) + ' ' + trimText(label, 42)
    const newCaseId = this.createCase({
      title,
      threadKey: '',
      customer: row.fromName || String(row.fromAddr || '').split('@')[1] || '',
      source: oldCase.source || 'email',
      fromAddrs: row.fromAddr || '',
      status: 'todo',
      primaryDate: dateKeyOf(when),
      lastActivityAt: row.receivedAt || nowIso(),
      messageCount: 1,
      searchText: [title, row.fromAddr || '', row.bodyText || ''].join(' ').slice(0, 6000),
    })

    this.db.prepare('update messages set caseId = ? where id = ?').run(newCaseId, messageId)
    this.db.prepare('update attachments set caseId = ? where messageId = ?').run(newCaseId, messageId)
    this.syncCaseCount(newCaseId)
    this.syncCaseCount(row.caseId)
    this.addRecord(newCaseId, {
      kind: 'status',
      action: '从原 Case 拆出',
      detail: '原 Case：' + (oldCase.title || ''),
    })
    this.addRecord(row.caseId, {
      kind: 'status',
      action: '拆出一封邮件到新 Case',
      detail: trimText(String(row.subject || ''), 60),
    })
    this.recomputeCase(newCaseId)
    this.recomputeCase(row.caseId)
    return newCaseId
  }

  syncCaseCount (caseId) {
    this.db
      .prepare(
        'update cases set messageCount = (select count(*) from messages where caseId = ?), updatedAt = ? where id = ?',
      )
      .run(caseId, nowIso(), caseId)
  }

  listCases ({ status, q, from, to, sort } = {}) {
    const where = []
    const params = []

    if (status === 'deleted') where.push('c.deletedAt is not null')
    else where.push('c.deletedAt is null')

    if (status === 'active') {
      where.push("c.archivedAt is null and c.status in ('todo','doing')")
    } else if (status === 'waiting') {
      where.push("c.archivedAt is null and c.status = 'waiting'")
    } else if (status === 'open') {
      where.push("c.archivedAt is null and c.status in ('todo','doing','waiting')")
    } else if (status === 'done') {
      where.push("(c.archivedAt is not null or c.status in ('done','muted'))")
    } else if (status && STATUSES.includes(status)) {
      where.push('c.status = ?')
      params.push(status)
    }

    if (q) {
      const like = '%' + String(q).toLowerCase() + '%'
      where.push('(c.searchText like ? or exists (select 1 from messages m where m.caseId = c.id and lower(m.bodyText) like ?))')
      params.push(like, like)
    }
    if (from) {
      where.push('c.primaryDate >= ?')
      params.push(String(from))
    }
    if (to) {
      where.push('c.primaryDate <= ?')
      params.push(String(to))
    }

    let order = "case when c.pinnedAt <> '' then 0 else 1 end asc, c.lastActivityAt desc, c.id desc"
    if (sort === 'received') order = "case when c.pinnedAt <> '' then 0 else 1 end asc, c.primaryDate desc, c.lastActivityAt desc, c.id desc"
    else if (sort === 'status') {
      order =
        "case when c.pinnedAt <> '' then 0 else 1 end asc, case c.status when 'doing' then 0 when 'todo' then 1 when 'waiting' then 2 else 3 end asc, c.lastActivityAt desc, c.id desc"
    }
    if (status === 'done') order = "case when c.pinnedAt <> '' then 0 else 1 end asc, coalesce(c.archivedAt, c.updatedAt) desc, c.id desc"

    const rows = this.db
      .prepare(
        `select c.*,
                (select count(*) from records r where r.caseId = c.id) as recordCount,
                (select count(*) from messages m where m.caseId = c.id) as msgCount,
                (select count(*) from messages m where m.caseId = c.id and m.analysisState <> 'done') as pendingCount
         from cases c
         where ${where.join(' and ')}
         order by ${order}
         limit 500`,
      )
      .all(...params)

    return rows.map(decorateCase)
  }

  counts (doneDays = 30) {
    const cutoff = new Date(Date.now() - doneDays * 86400000).toISOString()
    const row = this.db
      .prepare(
        `select
           sum(case when deletedAt is null and archivedAt is null and status in ('todo','doing','waiting') then 1 else 0 end) as open,
           sum(case when deletedAt is null and archivedAt is null and status in ('todo','doing') then 1 else 0 end) as active,
           sum(case when deletedAt is null and archivedAt is null and status = 'waiting' then 1 else 0 end) as waiting,
           sum(case when deletedAt is null and (archivedAt is not null or status in ('done','muted')) then 1 else 0 end) as done,
           sum(case when deletedAt is null and (archivedAt is not null or status in ('done','muted')) and coalesce(archivedAt, updatedAt) >= ? then 1 else 0 end) as doneRecent,
           sum(case when deletedAt is not null then 1 else 0 end) as deleted,
           sum(case when deletedAt is null and primaryDate = ? then 1 else 0 end) as today
         from cases`,
      )
      .get(cutoff, todayString())
    return {
      open: Number(row.open || 0),
      active: Number(row.active || 0),
      waiting: Number(row.waiting || 0),
      done: Number(row.done || 0),
      doneRecent: Number(row.doneRecent || 0),
      deleted: Number(row.deleted || 0),
      today: Number(row.today || 0),
    }
  }

  setPinned (caseId, pinned) {
    this.db.prepare('update cases set pinnedAt = ?, updatedAt = ? where id = ?').run(pinned ? nowIso() : '', nowIso(), caseId)
  }

  // ---------- 分析结果 ----------

  updateMessageAnalysis (messageId, result) {
    this.db
      .prepare(
        `update messages set
           subjectZh = ?, bodyZh = ?, summary = ?, asks = ?, suggestions = ?,
           analysisState = ?, analysisError = ?
         where id = ?`,
      )
      .run(
        String(result.subjectZh || ''),
        String(result.bodyZh || ''),
        String(result.summary || ''),
        JSON.stringify(result.asks || []),
        JSON.stringify(result.suggestions || []),
        String(result.state || 'done'),
        String(result.error || ''),
        messageId,
      )
  }

  setAnalysisState (messageId, state, error) {
    this.db
      .prepare('update messages set analysisState = ?, analysisError = ? where id = ?')
      .run(String(state || 'pending'), String(error || ''), messageId)
  }

  pendingMessages (limit = 20) {
    return this.db
      .prepare("select id, caseId from messages where analysisState = 'pending' order by receivedAt asc limit ?")
      .all(limit)
  }

  messageForAnalysis (messageId) {
    const row = this.db.prepare('select * from messages where id = ?').get(messageId)
    if (!row) return null
    return {
      id: row.id,
      caseId: row.caseId,
      subject: row.subject || '',
      fromName: row.fromName || '',
      fromAddr: row.fromAddr || '',
      receivedAt: row.receivedAt,
      bodyText: row.bodyText || '',
      hasAttachments: !!row.hasAttachments,
      attachNames: safeJson(row.attachNames, []),
    }
  }

  recomputeCase (caseId) {
    const rows = this.db
      .prepare(
        `select id, subject, bodyText, subjectZh, bodyZh, summary, asks, suggestions
         from messages where caseId = ? order by receivedAt asc, id asc`,
      )
      .all(caseId)
    if (!rows.length) return

    const asks = []
    const suggestions = []
    const seenAsk = new Set()
    const seenSuggestion = new Set()
    let summary = ''

    for (const row of rows) {
      if (row.summary) summary = row.summary
      for (const item of safeJson(row.asks, [])) {
        const key = dedupeKey(item && item.text)
        if (!key || seenAsk.has(key)) continue
        seenAsk.add(key)
        asks.push({ text: String(item.text || ''), owner: item.owner || 'us', deadline: item.deadline || '' })
      }
      for (const item of safeJson(row.suggestions, [])) {
        const key = dedupeKey(item && item.text)
        if (!key || seenSuggestion.has(key)) continue
        seenSuggestion.add(key)
        suggestions.push({ text: String(item.text || ''), why: item.why || '' })
      }
    }

    const caseRow = this.db.prepare('select title, customer, fromAddrs from cases where id = ?').get(caseId)
    const trimmedAsks = asks.length > 10 ? asks.slice(-10) : asks
    const trimmedSuggestions = suggestions.length > 6 ? suggestions.slice(-6) : suggestions
    const searchText = [
      caseRow ? caseRow.title : '',
      caseRow ? caseRow.customer : '',
      caseRow ? caseRow.fromAddrs : '',
      ...rows.map((row) => [row.subject, row.subjectZh, (row.bodyText || '').slice(0, 2000), row.bodyZh].join(' ')),
    ]
      .join(' ')
      .toLowerCase()

    this.db
      .prepare(
        'update cases set summary = ?, asks = ?, suggestions = ?, searchText = ?, messageCount = ?, updatedAt = ? where id = ?',
      )
      .run(
        summary,
        JSON.stringify(trimmedAsks),
        JSON.stringify(trimmedSuggestions),
        searchText,
        rows.length,
        nowIso(),
        caseId,
      )
  }

  clearAll () {
    this.db.exec('delete from records; delete from messages; delete from cases; delete from sync_state; delete from ignored_items;')
    this.db
      .prepare(
        "update account set lastRunAt = null, lastAttemptAt = '', lastResult = '', lastError = '', uidValidity = '' where id = 1",
      )
      .run()
  }

  // ---------- 记录 ----------

  addRecord (caseId, fields) {
    const at = fields.at || nowIso()
    const info = this.db
      .prepare(
        'insert into records (caseId, at, kind, status, action, detail, nextStep, createdAt) values (?,?,?,?,?,?,?,?)',
      )
      .run(
        caseId,
        at,
        String(fields.kind || 'manual'),
        String(fields.status || ''),
        String(fields.action || ''),
        String(fields.detail || ''),
        String(fields.nextStep || ''),
        nowIso(),
      )
    this.db.prepare('update cases set lastActivityAt = max(lastActivityAt, ?), updatedAt = ? where id = ?').run(at, nowIso(), caseId)
    return Number(info.lastInsertRowid) || 0
  }

  recordsOfCase (caseId) {
    return this.db
      .prepare('select * from records where caseId = ? order by at desc, id desc')
      .all(caseId)
      .map((r) => ({
        id: r.id,
        at: r.at,
        kind: r.kind,
        status: r.status || '',
        action: r.action || '',
        detail: r.detail || '',
        nextStep: r.nextStep || '',
      }))
  }

  updateRecord (recordId, fields) {
    const id = Number(recordId)
    if (!id) return false
    const existing = this.db.prepare('select * from records where id = ?').get(id)
    if (!existing) return false
    const action = fields.action !== undefined ? String(fields.action).trim() : existing.action
    const detail = fields.detail !== undefined ? String(fields.detail).trim() : existing.detail
    const nextStep = fields.nextStep !== undefined ? String(fields.nextStep).trim() : existing.nextStep
    const status = fields.status !== undefined ? String(fields.status) : existing.status
    this.db
      .prepare('update records set action = ?, detail = ?, nextStep = ?, status = ? where id = ?')
      .run(action, detail, nextStep, status, id)
    if (existing.caseId) {
      this.db.prepare('update cases set updatedAt = ? where id = ?').run(nowIso(), existing.caseId)
    }
    return true
  }

  deleteRecord (recordId) {
    this.db.prepare('delete from records where id = ?').run(recordId)
  }

  // ---------- 用户与会话 ----------

  userCount () {
    const row = this.db.prepare('select count(*) as n from users').get()
    return Number(row ? row.n : 0)
  }

  findUserByUsername (username) {
    if (!username) return null
    return this.db.prepare('select * from users where username = ? collate nocase limit 1').get(String(username).trim()) || null
  }

  getUserById (id) {
    const row = this.db.prepare('select id, username, displayName, role, createdAt, updatedAt from users where id = ?').get(Number(id))
    return row || null
  }

  createUser ({ username, passwordHash, displayName = '', role = 'admin' }) {
    const at = nowIso()
    const info = this.db
      .prepare('insert into users (username, passwordHash, displayName, role, createdAt, updatedAt) values (?,?,?,?,?,?)')
      .run(String(username).trim(), String(passwordHash), String(displayName || ''), String(role || 'admin'), at, at)
    return Number(info.lastInsertRowid) || 0
  }

  updateUserPassword (userId, passwordHash) {
    this.db
      .prepare('update users set passwordHash = ?, updatedAt = ? where id = ?')
      .run(String(passwordHash), nowIso(), Number(userId))
  }

  ensureDefaultAdmin (username, password, { syncExisting = false } = {}) {
    const cleanName = String(username || 'admin').trim() || 'admin'
    if (this.userCount() > 0) {
      if (syncExisting && password) {
        return this.syncAdminCredentials(cleanName, password)
      }
      return { created: false, synced: false, username: '' }
    }
    const passwordHash = hashPassword(password)
    this.createUser({
      username: cleanName,
      passwordHash,
      displayName: '管理员',
      role: 'admin',
    })
    return { created: true, synced: false, username: cleanName }
  }

  syncAdminCredentials (username, password) {
    const cleanName = String(username || 'admin').trim() || 'admin'
    const admin = this.db.prepare("select * from users where role = 'admin' order by id asc limit 1").get()
    if (!admin) return { created: false, synced: false, username: '' }
    const passwordHash = hashPassword(password)
    this.db
      .prepare('update users set username = ?, passwordHash = ?, updatedAt = ? where id = ?')
      .run(cleanName, passwordHash, nowIso(), admin.id)
    this.deleteUserSessions(admin.id)
    return { created: false, synced: true, username: cleanName }
  }

  createSession ({ token, userId, rememberMe = false, expiresAt }) {
    const at = nowIso()
    const tokenHash = this.hashToken(token)
    this.db
      .prepare('insert into sessions (token, userId, rememberMe, expiresAt, createdAt) values (?,?,?,?,?)')
      .run(tokenHash, Number(userId), rememberMe ? 1 : 0, String(expiresAt), at)
  }

  getSession (token) {
    if (!token) return null
    const tokenHash = this.hashToken(token)
    const row = this.db
      .prepare(
        `select s.token, s.userId, s.rememberMe, s.expiresAt, s.createdAt,
                u.username, u.displayName, u.role
         from sessions s
         join users u on u.id = s.userId
         where s.token = ?`,
      )
      .get(tokenHash)
    if (!row) return null
    if (new Date(row.expiresAt).getTime() <= Date.now()) {
      this.db.prepare('delete from sessions where token = ?').run(row.token)
      return null
    }
    return {
      token: row.token,
      userId: row.userId,
      rememberMe: !!row.rememberMe,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      user: {
        id: row.userId,
        username: row.username,
        displayName: row.displayName || '',
        role: row.role || 'admin',
      },
    }
  }

  deleteSession (token) {
    if (!token) return
    const tokenHash = this.hashToken(token)
    this.db.prepare('delete from sessions where token = ?').run(tokenHash)
  }

  deleteUserSessions (userId) {
    this.db.prepare('delete from sessions where userId = ?').run(Number(userId))
  }

  deleteOtherSessions (userId, keepToken) {
    const keepHash = keepToken ? this.hashToken(keepToken) : ''
    this.db.prepare('delete from sessions where userId = ? and token <> ?').run(Number(userId), keepHash)
  }

  pruneExpiredSessions () {
    this.db.prepare('delete from sessions where expiresAt <= ?').run(nowIso())
  }

  // ---------- LLM 配置 ----------

  getLlmConfig () {
    const row = this.db.prepare('select * from llm_config where id = 1').get()
    if (!row) {
      return {
        id: 1,
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: '',
        model: 'deepseek-chat',
        reasoningEffort: '',
        updatedAt: '',
      }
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
    this.db.prepare('update llm_config set ' + sets.join(', ') + ' where id = 1').run(...values)
    return this.getLlmConfig()
  }

  // ---------- 演示数据 ----------

  seedDemoIfEmpty () {
    const total = this.db.prepare('select count(*) as n from cases').get()
    if (Number(total ? total.n : 0) > 0) {
      return { seeded: false, count: 0 }
    }

    const now = Date.now()
    const hoursAgo = (h) => new Date(now - h * 3600000).toISOString()
    const daysAgo = (d) => new Date(now - d * 86400000)
    const dStr = (d) => dateKeyOf(daysAgo(d))
    const dFuture = (d) => dateKeyOf(new Date(now + d * 86400000))

    const demos = [
      {
        caseFields: {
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
            uidValidity: 'demo',
            messageId: '<demo-1@mueller-auto.de>',
            kind: 'email',
            source: 'email',
            subject: 'Updated CE Declaration & Lead Time for 200x Servo Drive SD-420',
            subjectZh: 'SD-420 伺服驱动器新版 CE 声明及 200 台交期询问',
            fromName: 'Lukas Weber',
            fromAddr: 'l.weber@mueller-auto.de',
            toAddrs: 'sales@company.com',
            receivedAt: hoursAgo(2),
            bodyText: `Hi Team,\n\nWe are finalizing our Q2 procurement plan for the SD-420 servo drives (total 200 units, with 2m shielded cable harness).\n\nBefore our purchasing department releases the formal PO, could you please share:\n1. The updated CE Declaration of Conformity referencing EN 61800-5-1.\n2. Confirmed lead time on FOB Shanghai basis and packing list estimates.\n\nWe would appreciate a reply by Friday so we can lock the vessel space in time.\n\nBest regards,\nLukas Weber\nSupply Chain Manager, Mueller Automation GmbH`,
            bodyZh: `团队你好，\n\n我们正在敲定第二季度 SD-420 伺服驱动器的采购计划（共 200 台，配 2 米屏蔽线束）。\n\n在采购部正式下发 PO 之前，麻烦提供以下资料：\n1. 引用 EN 61800-5-1 标准的新版 CE 符合性声明。\n2. 基于 FOB 上海港的确认交期及预估装箱单。\n\n请尽量在本周五前回复，以便我们及时锁定船期舱位。\n\n此致，\nLukas Weber\n供应链经理，Mueller Automation GmbH`,
            attachNames: ['SD-420_Cable_Spec_RevB.pdf'],
          },
        ],
        records: [
          { at: hoursAgo(2), kind: 'customer', action: '收到客户新邮件', detail: '询问新版 CE 声明及 200 台 FOB 交期' },
        ],
      },
      {
        caseFields: {
          title: '越南代理反馈产线网关固件升级后掉线排查',
          threadKey: 'demo-vn-gateway-02',
          customer: 'Minh Nguyen · VinaTech Industrial',
          source: 'email',
          fromAddrs: 'minh.n@vinatech.vn',
          status: 'doing',
          primaryDate: dStr(1),
          lastActivityAt: hoursAgo(5),
          pinnedAt: '',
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
            uidValidity: 'demo',
            messageId: '<demo-2@vinatech.vn>',
            kind: 'email',
            source: 'email',
            subject: 'MQTT disconnect issue after upgrading GW-200 to v3.4.2',
            subjectZh: 'GW-200 升级至 v3.4.2 后出现 MQTT 断线问题',
            fromName: 'Minh Nguyen',
            fromAddr: 'minh.n@vinatech.vn',
            toAddrs: 'support@company.com',
            receivedAt: hoursAgo(18),
            bodyText: `Dear Support,\n\nAfter upgrading 6 units of GW-200 on Line 3 to firmware v3.4.2 yesterday, the gateways disconnect from our local MQTT broker roughly every 4 hours and reconnect after 20 seconds.\n\nCould your engineering team help check this? We have not changed any PLC settings.\n\nThanks,\nMinh`,
            bodyZh: `技术支持你好，\n\n昨天我们将 3 号产线的 6 台 GW-200 升级到 v3.4.2 固件后，网关大约每 4 小时就会与本地 MQTT 服务器断开一次，并在 20 秒后重连。\n\n能否请你们研发团队协助排查？我们这边没有改动过任何 PLC 设置。\n\n谢谢，\nMinh`,
            attachNames: [],
          },
          {
            uid: 3,
            uidValidity: 'demo',
            messageId: '<demo-3@vinatech.vn>',
            kind: 'email',
            source: 'email',
            subject: 'Re: MQTT disconnect issue after upgrading GW-200 to v3.4.2',
            subjectZh: '回复：GW-200 升级至 v3.4.2 后出现 MQTT 断线问题（附日志）',
            fromName: 'Minh Nguyen',
            fromAddr: 'minh.n@vinatech.vn',
            toAddrs: 'support@company.com',
            receivedAt: hoursAgo(5),
            bodyText: `Hi,\n\nAs requested, please find the debug logs from unit #02 attached. The disconnection happened at 02:14 and 06:18 local time.\n\nLet us know if we should roll back to v3.3.9.\n\nRegards,\nMinh`,
            bodyZh: `你好，\n\n按要求附上 02 号网关的调试日志。断线分别发生在当地时间 02:14 和 06:18。\n\n请告知我们是否需要回退到 v3.3.9。\n\n祝好，\nMinh`,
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
        caseFields: {
          title: '深圳华兴设备微信确认定制面板丝印与样品寄送',
          threadKey: 'demo-hx-wechat-03',
          customer: '周经理 · 华兴智能设备',
          source: 'wechat',
          fromAddrs: '',
          status: 'waiting',
          primaryDate: dStr(2),
          lastActivityAt: hoursAgo(9),
          pinnedAt: '',
          summary: '国内客户华兴智能通过微信确认了两款铝面板的丝印修改稿，我方已将最新打样图纸发回并安排顺丰寄送前批色样，等待客户签收并确认量产放行。',
          asks: [
            { text: '客户签收色样并确认丝印字号与 Pantone 色号', owner: 'customer', deadline: dFuture(3) },
            { text: '确认后安排模具排产与首付款水单核对', owner: 'us', deadline: '' },
          ],
          suggestions: [
            { text: '明天上午顺丰签收后在微信群提醒周经理拍照核对', why: '避免样品放前台无人确认耽误排产' },
          ],
        },
        messages: [
          {
            uid: 4,
            uidValidity: 'demo',
            messageId: '',
            kind: 'wechat',
            source: 'wechat',
            subject: '微信跟进：定制面板丝印修改与色样寄送',
            subjectZh: '微信跟进：定制面板丝印修改与色样寄送',
            fromName: '周经理（华兴智能）',
            fromAddr: '',
            toAddrs: '',
            receivedAt: hoursAgo(26),
            bodyText: `周经理：你们上次发的黑色拉丝面板样块我看过了，质感没问题，就是右上角型号丝印稍微偏小了一点，能不能放大 15%？另外指示灯孔边缘想加一圈细白框。下周三前我们内部要定版。`,
            bodyZh: `周经理：你们上次发的黑色拉丝面板样块我看过了，质感没问题，就是右上角型号丝印稍微偏小了一点，能不能放大 15%？另外指示灯孔边缘想加一圈细白框。下周三前我们内部要定版。`,
            attachNames: ['面板修改示意图.png'],
          },
        ],
        records: [
          { at: hoursAgo(26), kind: 'customer', action: '录入微信聊天记录', detail: '客户提出型号丝印放大 15% 并加细白框' },
          { at: hoursAgo(9), kind: 'manual', status: 'waiting', action: '已回发修改稿并寄出对比色样', detail: '顺丰单号 SF14289012345，预计明日送达', nextStep: '等待客户签收并确认量产放行' },
        ],
      },
      {
        caseFields: {
          title: '美国分销商续签年度返点协议与信用证条款确认',
          threadKey: 'demo-apex-rebate-04',
          customer: 'Sarah Jenkins · Apex Controls Inc.',
          source: 'email',
          fromAddrs: 's.jenkins@apexcontrols.com',
          status: 'done',
          primaryDate: dStr(6),
          lastActivityAt: daysAgo(3).toISOString(),
          pinnedAt: '',
          archivedAt: daysAgo(3).toISOString(),
          summary: '美国分销商 Apex Controls 已确认 2026 年度阶梯返点协议条款（年采购额满 50 万美元返 3%），双方已完成电子签章并归档。',
          asks: [
            { text: '归档双方签章版年度返点协议至 CRM 与财务文件夹', owner: 'us', deadline: '' },
          ],
          suggestions: [
            { text: '下季度初同步核对 Q1 发货额并给客户发进度简报', why: '有助于激励客户冲刺更高返点档位' },
          ],
        },
        messages: [
          {
            uid: 5,
            uidValidity: 'demo',
            messageId: '<demo-5@apexcontrols.com>',
            kind: 'email',
            source: 'email',
            subject: 'Signed 2026 Distributor Rebate Addendum - Apex Controls',
            subjectZh: '已签署：Apex Controls 2026 年度分销商返点补充协议',
            fromName: 'Sarah Jenkins',
            fromAddr: 's.jenkins@apexcontrols.com',
            toAddrs: 'sales@company.com',
            receivedAt: daysAgo(3).toISOString(),
            bodyText: `Hi,\n\nAttached is the countersigned 2026 Distributor Rebate Addendum confirming the 3% tier above $500K annual volume and net-45 payment terms on approved L/C orders.\n\nThank you for the smooth renewal!\n\nBest,\nSarah Jenkins\nVP Procurement, Apex Controls Inc.`,
            bodyZh: `你好，\n\n附件为双方会签的 2026 年度分销商返点补充协议，确认年采购额满 50 万美元适用 3% 返点档位，且核准信用证订单享 45 天账期。\n\n感谢本次顺利续签！\n\n祝好，\nSarah Jenkins\n采购副总裁，Apex Controls Inc.`,
            attachNames: ['Apex_2026_Rebate_Addendum_Signed.pdf'],
          },
        ],
        records: [
          { at: daysAgo(5).toISOString(), kind: 'manual', status: 'waiting', action: '已发送终版合同 PDF', detail: '法务与财务均已复核无误', nextStep: '等待对方回传签章版' },
          { at: daysAgo(3).toISOString(), kind: 'manual', status: 'done', action: '收到会签件并归档', detail: '协议生效，已同步至财务账套与 CRM', nextStep: '' },
        ],
      },
    ]

    let count = 0
    for (const demo of demos) {
      const cf = demo.caseFields
      const caseId = this.createCase({
        title: cf.title,
        threadKey: cf.threadKey,
        customer: cf.customer,
        source: cf.source,
        fromAddrs: cf.fromAddrs,
        status: cf.status,
        primaryDate: cf.primaryDate,
        lastActivityAt: cf.lastActivityAt,
        messageCount: demo.messages.length,
        summary: cf.summary,
        asks: cf.asks,
        suggestions: cf.suggestions,
        searchText: [cf.title, cf.customer, cf.fromAddrs, cf.summary].join(' '),
      })

      if (cf.pinnedAt) {
        this.db.prepare('update cases set pinnedAt = ? where id = ?').run(cf.pinnedAt, caseId)
      }
      if (cf.archivedAt) {
        this.db.prepare('update cases set archivedAt = ? where id = ?').run(cf.archivedAt, caseId)
      }

      for (const m of demo.messages) {
        const msgId = this.insertMessage({
          mailbox: 'demo',
          kind: m.kind,
          source: m.source,
          uid: m.uid,
          uidValidity: m.uidValidity,
          messageId: m.messageId,
          subject: m.subject,
          fromName: m.fromName,
          fromAddr: m.fromAddr,
          toAddrs: m.toAddrs,
          ccAddrs: '',
          receivedAt: m.receivedAt,
          size: Buffer.byteLength(m.bodyText || '', 'utf8'),
          bodyText: m.bodyText,
          hasAttachments: m.attachNames.length > 0,
          attachNames: m.attachNames,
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

      for (const rec of demo.records) {
        this.addRecord(caseId, rec)
      }

      this.recomputeCase(caseId)
      count += 1
    }

    return { seeded: true, count }
  }
}

function decorateCase (row) {
  return {
    id: row.id,
    title: row.title || '',
    threadKey: row.threadKey || '',
    customer: row.customer || '',
    source: row.source || 'email',
    fromAddrs: row.fromAddrs || '',
    status: row.status || 'todo',
    primaryDate: row.primaryDate || '',
    lastActivityAt: row.lastActivityAt || '',
    messageCount: Number(row.messageCount || 0),
    msgCount: Number(row.msgCount ?? row.messageCount ?? 0),
    pendingCount: Number(row.pendingCount || 0),
    recordCount: Number(row.recordCount || 0),
    summary: row.summary || '',
    asks: safeJson(row.asks, []),
    suggestions: safeJson(row.suggestions, []),
    archivedAt: row.archivedAt || null,
    deletedAt: row.deletedAt || null,
    pinnedAt: row.pinnedAt || '',
    pinned: !!row.pinnedAt,
    createdAt: row.createdAt || '',
    updatedAt: row.updatedAt || '',
  }
}

export function dateKeyOf (date) {
  const d = date instanceof Date ? date : new Date(date)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

export function shortDateText (date) {
  const d = date instanceof Date ? date : new Date(date)
  return String(d.getFullYear()).slice(2) + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0')
}

export function trimText (text, max = 42) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > max ? clean.slice(0, max) + '…' : clean
}

function safeJson (text, fallback) {
  if (!text) return fallback
  try {
    const value = JSON.parse(text)
    return value ?? fallback
  } catch {
    return fallback
  }
}

function dedupeKey (text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s，。、；：,.;:!?！？"'“”‘’()（）\-—_]/g, '')
    .slice(0, 120)
}

export function todayString (date = new Date()) {
  const d = date
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  )
}
