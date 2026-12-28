// 核心数据层：单文件 SQLite（WAL + 预编译语句缓存 + 原子事务 + 覆盖索引 + FTS5 trigram）。
// 供 DSH 桌面插件（Store）与独立 Web 版（WebStore extends Store）共同复用。

import { DatabaseSync } from 'node:sqlite'

const BASE_SCHEMA = `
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
  analysisManual integer not null default 0,
  archivedAt text,
  deletedAt text,
  pinnedAt text not null default '',
  createdAt text not null,
  updatedAt text not null,
  searchText text default ''
);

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
`

const INDEXES_SQL = `
create index if not exists cases_list on cases(deletedAt, archivedAt, lastActivityAt);
create index if not exists cases_thread on cases(threadKey, lastActivityAt desc, id desc);
create unique index if not exists messages_uid on messages(mailbox, uidValidity, uid);
drop index if exists messages_mid;
create index if not exists messages_mid_nocase on messages(messageId collate nocase, caseId);
create index if not exists messages_case on messages(caseId, receivedAt);
create index if not exists messages_case_state on messages(caseId, analysisState);
create index if not exists messages_pending on messages(receivedAt asc) where analysisState in ('pending', 'analyzing');
create index if not exists records_case on records(caseId, at);
create index if not exists attachments_message on attachments(messageId);
create index if not exists attachments_case on attachments(caseId, messageId);
create unique index if not exists ignored_items_kv on ignored_items(kind, value);
create index if not exists ignored_case on ignored_items(caseId);
`

export const STATUSES = ['todo', 'doing', 'waiting', 'done', 'muted']

const BASE_MIGRATIONS = [
  ['account', 'unreadOnly', 'integer not null default 1'],
  ['account', 'internalDomains', "text not null default ''"],
  ['cases', 'source', "text not null default 'email'"],
  ['cases', 'pinnedAt', "text not null default ''"],
  ['cases', 'analysisManual', 'integer not null default 0'],
  ['messages', 'kind', "text not null default 'email'"],
  ['messages', 'source', "text not null default 'email'"],
  ['messages', 'subjectZh', "text default ''"],
  ['messages', 'bodyZh', "text default ''"],
  ['messages', 'summary', "text default ''"],
  ['messages', 'asks', "text default '[]'"],
  ['messages', 'suggestions', "text default '[]'"],
  ['messages', 'analysisState', "text default 'pending'"],
  ['messages', 'analysisError', "text default ''"],
]

export const ACCOUNT_FIELDS = [
  'provider',
  'email',
  'authCode',
  'imapHost',
  'imapPort',
  'syncDays',
  'scheduleTime',
  'unreadOnly',
  'internalDomains',
  'uidValidity',
]

function nowIso () {
  return new Date().toISOString()
}

export class Store {
  constructor (file, { extraSchema = '', extraMigrations = [] } = {}) {
    this.file = file
    this._stmts = new Map()
    this._txDepth = 0
    this._hasFts = false

    this.db = new DatabaseSync(file)
    this.db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA busy_timeout = 5000;',
    )
    this.db.exec(BASE_SCHEMA)
    if (extraSchema) this.db.exec(extraSchema)

    const colCache = new Map()
    const migrations = [...BASE_MIGRATIONS, ...extraMigrations]
    for (const [table, column, ddl] of migrations) {
      let cols = colCache.get(table)
      if (!cols) {
        cols = new Set(this.db.prepare('pragma table_info(' + table + ')').all().map((r) => r.name))
        colCache.set(table, cols)
      }
      if (!cols.has(column)) {
        this.db.exec('alter table ' + table + ' add column ' + column + ' ' + ddl)
        cols.add(column)
      }
    }

    this.db.exec(INDEXES_SQL)
    this._initFts()

    if (!this._stmt('select id from account where id = 1').get()) {
      this._stmt('insert into account (id) values (1)').run()
    }
    this.resetStaleAnalyzing()
  }

  _stmt (sql) {
    let stmt = this._stmts.get(sql)
    if (!stmt) {
      stmt = this.db.prepare(sql)
      this._stmts.set(sql, stmt)
    }
    return stmt
  }

  tx (fn) {
    if (this._txDepth > 0) return fn()
    this._txDepth = 1
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 忽略回滚二次错误
      }
      throw err
    } finally {
      this._txDepth = 0
    }
  }

  ping () {
    const row = this._stmt('select 1 as ok').get()
    return !!(row && row.ok === 1)
  }

  close () {
    this._stmts.clear()
    try {
      this.db.close()
    } catch {
      // 关闭失败不影响退出
    }
  }

  // ---------- FTS5 trigram 全文索引（自动探测降级）----------

  _initFts () {
    try {
      this.db.exec("create virtual table if not exists cases_fts using fts5(content, tokenize = 'trigram')")
      this._hasFts = true
      const ftsCount = Number(this._stmt('select count(*) as n from cases_fts').get()?.n || 0)
      const caseCount = Number(this._stmt('select count(*) as n from cases').get()?.n || 0)
      if (caseCount > 0 && ftsCount === 0) {
        this.tx(() => {
          const ids = this._stmt('select id from cases').all()
          for (const row of ids) this._syncCaseFts(row.id)
        })
      }
    } catch {
      this._hasFts = false
    }
  }

  _syncCaseFts (caseId) {
    if (!this._hasFts || !caseId) return
    const id = Number(caseId)
    const c = this._stmt('select searchText, title, customer, fromAddrs, summary from cases where id = ?').get(id)
    if (!c) {
      this._stmt('delete from cases_fts where rowid = ?').run(id)
      return
    }
    const msgs = this._stmt('select subject, subjectZh, bodyText, bodyZh from messages where caseId = ?').all(id)
    const content = [
      c.searchText || '',
      c.title || '',
      c.customer || '',
      c.fromAddrs || '',
      c.summary || '',
      ...msgs.map((m) => [m.subject, m.subjectZh, m.bodyText, m.bodyZh].join(' ')),
    ]
      .join(' ')
      .toLowerCase()
    this._stmt('delete from cases_fts where rowid = ?').run(id)
    this._stmt('insert into cases_fts(rowid, content) values (?, ?)').run(id, content)
  }

  // ---------- 账户 ----------

  getAccount () {
    return this._stmt('select * from account where id = 1').get() || null
  }

  saveAccount (patch) {
    const sets = []
    const values = []
    for (const key of ACCOUNT_FIELDS) {
      if (!(key in patch) || patch[key] === undefined) continue
      sets.push(key + ' = ?')
      values.push(patch[key])
    }
    if (!sets.length) return this.getAccount()
    this._stmt('update account set ' + sets.join(', ') + ' where id = 1').run(...values)
    return this.getAccount()
  }

  markRun ({ at, result }) {
    const stamp = at || nowIso()
    this._stmt("update account set lastRunAt = ?, lastAttemptAt = ?, lastResult = ?, lastError = '' where id = 1")
      .run(stamp, stamp, String(result || ''))
  }

  markFailure ({ at, error }) {
    this._stmt("update account set lastAttemptAt = ?, lastError = ?, lastResult = '失败' where id = 1")
      .run(at || nowIso(), String(error || ''))
  }

  // ---------- 同步水位线 & 屏蔽表 ----------

  getSyncState (mailbox) {
    const mb = String(mailbox || '')
    const row = this._stmt('select mailbox, uidValidity, lastUid, updatedAt from sync_state where mailbox = ?').get(mb)
    if (!row) return { mailbox: mb, uidValidity: '', lastUid: 0, updatedAt: '' }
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
    this._stmt(
      `insert into sync_state (mailbox, uidValidity, lastUid, updatedAt)
       values (?, ?, ?, ?)
       on conflict(mailbox) do update set
         uidValidity = excluded.uidValidity,
         lastUid = excluded.lastUid,
         updatedAt = excluded.updatedAt`,
    ).run(mb, String(uidValidity || ''), Math.max(0, Number(lastUid) || 0), nowIso())
  }

  addIgnored ({ kind, value, caseId = null, reason = 'deleted' }) {
    const k = String(kind || '').trim().toLowerCase()
    const v = String(value || '').trim().replace(/^<|>$/g, '').toLowerCase()
    if (!k || !v) return
    this._stmt(
      `insert into ignored_items (kind, value, caseId, reason, createdAt)
       values (?, ?, ?, ?, ?)
       on conflict(kind, value) do update set
         caseId = coalesce(excluded.caseId, ignored_items.caseId),
         reason = excluded.reason`,
    ).run(k, v, caseId === null ? null : Number(caseId), String(reason || 'deleted'), nowIso())
  }

  blockCase (caseId, reason = 'deleted') {
    const id = Number(caseId)
    if (!id) return
    this.tx(() => {
      const c = this._stmt('select id, threadKey from cases where id = ?').get(id)
      if (c && c.threadKey) {
        this.addIgnored({ kind: 'thread_key', value: c.threadKey, caseId: id, reason })
      }
      const msgs = this._stmt("select messageId from messages where caseId = ? and messageId <> ''").all(id)
      for (const m of msgs) {
        this.addIgnored({ kind: 'message_id', value: m.messageId, caseId: id, reason })
      }
    })
  }

  unblockCase (caseId) {
    const id = Number(caseId)
    if (!id) return
    this._stmt('delete from ignored_items where caseId = ?').run(id)
  }

  getIgnoredSets () {
    const rows = this._stmt('select kind, value from ignored_items').all()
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

  // ---------- 去重与查询 ----------

  knownMessageIds () {
    const rows = this._stmt("select messageId from messages where messageId <> ''").all()
    return new Set(rows.map((r) => String(r.messageId).toLowerCase()))
  }

  knownUids (mailbox, uidValidity) {
    const rows = this._stmt('select uid from messages where mailbox = ? and uidValidity = ?').all(mailbox, String(uidValidity))
    return new Set(rows.map((r) => Number(r.uid)))
  }

  // 命中 messages_mid_nocase 覆盖索引（0 全表扫描）
  findByMessageId (messageId) {
    if (!messageId) return null
    return this._stmt('select id, caseId, messageId from messages where messageId = ? collate nocase limit 1').get(String(messageId)) || null
  }

  // ---------- 邮件 ----------

  insertMessage (msg) {
    const info = this._stmt(
      `insert or ignore into messages
        (mailbox, kind, source, uid, uidValidity, messageId, subject, fromName, fromAddr, toAddrs, ccAddrs,
         receivedAt, size, bodyText, hasAttachments, attachNames, caseId, createdAt)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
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
    if (msg.caseId) this._syncCaseFts(msg.caseId)
    return Number(info.lastInsertRowid) || 0
  }

  // 消除 1+M N+1 查询：单次批量查 attachments 按 messageId 内存分组
  messagesOfCase (caseId) {
    const rows = this._stmt('select * from messages where caseId = ? order by receivedAt asc, id asc').all(caseId)
    if (!rows.length) return []
    const attRows = this._stmt('select id, messageId, name, mime, size from attachments where caseId = ? order by id asc').all(caseId)
    const attMap = new Map()
    for (const a of attRows) {
      let bucket = attMap.get(a.messageId)
      if (!bucket) {
        bucket = []
        attMap.set(a.messageId, bucket)
      }
      bucket.push({ id: a.id, name: a.name, mime: a.mime, size: a.size })
    }
    return rows.map((r) => formatMessageRow(r, attMap.get(r.id) || []))
  }

  recleanAllEmailBodies (cleanFn, cleanAttachFn = null) {
    return this.tx(() => {
      const rows = this._stmt("select id, caseId, bodyText, attachNames, hasAttachments from messages where kind = 'email'").all()
      const updateBodyStmt = this._stmt('update messages set bodyText = ? where id = ?')
      const updateAttachStmt = this._stmt('update messages set attachNames = ?, hasAttachments = ? where id = ?')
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
    })
  }

  // ---------- 附件 ----------

  deleteMessage (messageId) {
    return this.tx(() => {
      const row = this._stmt('select * from messages where id = ?').get(messageId)
      if (!row) return null
      const files = this._stmt('select file from attachments where messageId = ?').all(messageId).map((item) => item.file)
      this._stmt('delete from attachments where messageId = ?').run(messageId)
      this._stmt('delete from messages where id = ?').run(messageId)
      if (row.caseId) {
        this.syncCaseCount(row.caseId)
        this.recomputeCase(row.caseId)
      }
      return { caseId: row.caseId, subject: row.subject || '', files }
    })
  }

  attachmentsOfMessage (messageId) {
    return this._stmt('select id, name, mime, size from attachments where messageId = ? order by id asc').all(messageId)
  }

  addAttachment ({ caseId, messageId, name, mime, size, file }) {
    const info = this._stmt(
      'insert into attachments (caseId, messageId, name, mime, size, file, createdAt) values (?,?,?,?,?,?,?)',
    ).run(caseId, messageId, String(name || ''), String(mime || ''), Number(size) || 0, String(file || ''), nowIso())
    return Number(info.lastInsertRowid) || 0
  }

  getAttachment (id) {
    return this._stmt('select * from attachments where id = ?').get(id) || null
  }

  attachmentFilesOfCase (caseId) {
    return this._stmt('select file from attachments where caseId = ?').all(caseId).map((r) => r.file)
  }

  nextManualUid () {
    const row = this._stmt("select coalesce(max(uid), 0) as n from messages where mailbox = 'manual'").get()
    return Number(row.n || 0) + 1
  }

  // ---------- Case ----------

  createCase (fields) {
    const at = nowIso()
    const info = this._stmt(
      `insert into cases
        (title, threadKey, customer, source, fromAddrs, status, primaryDate, lastActivityAt,
         messageCount, summary, asks, suggestions, createdAt, updatedAt, searchText)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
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
    const id = Number(info.lastInsertRowid) || 0
    if (id) this._syncCaseFts(id)
    return id
  }

  touchCase (caseId, { activityAt, addMessages = 0, searchText }) {
    const sets = ['updatedAt = ?', 'messageCount = messageCount + ?', 'lastActivityAt = max(lastActivityAt, ?)']
    const values = [nowIso(), addMessages, String(activityAt || nowIso())]
    if (searchText) {
      sets.push('searchText = ?')
      values.push(String(searchText).toLowerCase())
    }
    values.push(caseId)
    this._stmt('update cases set ' + sets.join(', ') + ' where id = ?').run(...values)
    if (searchText) this._syncCaseFts(caseId)
  }

  findOpenCaseByThread (threadKey, fromAddr) {
    const match = this.findCaseByThread(threadKey, fromAddr)
    return match && match.active ? match.caseRow : null
  }

  // 命中 cases_thread(threadKey, lastActivityAt desc, id desc) 复合索引（0 全表扫描与临时排序）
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

    const rows = this._stmt('select * from cases where threadKey = ? order by lastActivityAt desc, id desc').all(key)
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

    const matched = rows.filter(matchesParticipant)
    if (!matched.length) return null

    const activeRow = matched.find((row) => !row.deletedAt && !row.archivedAt && ['todo', 'doing', 'waiting'].includes(row.status))
    return activeRow
      ? { caseRow: decorateCase(activeRow), active: true }
      : { caseRow: decorateCase(matched[0]), active: false }
  }

  setCaseTitle (caseId, title) {
    if (!title) return
    this._stmt('update cases set title = ?, updatedAt = ? where id = ?').run(String(title), nowIso(), caseId)
    this._syncCaseFts(caseId)
  }

  setStatus (caseId, status) {
    if (!STATUSES.includes(status)) throw new Error('未知状态：' + status)
    this._stmt('update cases set status = ?, updatedAt = ? where id = ?').run(status, nowIso(), caseId)
  }

  setArchived (caseId, archived) {
    const at = nowIso()
    if (archived) {
      this._stmt("update cases set archivedAt = ?, status = 'done', updatedAt = ? where id = ?").run(at, at, caseId)
    } else {
      this._stmt("update cases set archivedAt = null, status = 'doing', updatedAt = ? where id = ?").run(at, caseId)
    }
  }

  setState (caseId, status) {
    if (!STATUSES.includes(status)) throw new Error('未知状态：' + status)
    const at = nowIso()
    if (status === 'done' || status === 'muted') {
      this._stmt('update cases set status = ?, archivedAt = ?, updatedAt = ? where id = ?').run(status, at, at, caseId)
    } else {
      this._stmt('update cases set status = ?, archivedAt = null, updatedAt = ? where id = ?').run(status, at, caseId)
    }
  }

  latestManualAt (caseId) {
    const row = this._stmt("select max(at) as at from records where caseId = ? and kind = 'manual'").get(Number(caseId))
    return row && row.at ? row.at : ''
  }

  reopenOnReply (caseId) {
    const row = this._stmt('select id, status, archivedAt, deletedAt from cases where id = ?').get(Number(caseId))
    if (!row || row.deletedAt || row.archivedAt || row.status !== 'waiting') return null
    this._stmt("update cases set status = 'todo', archivedAt = null, updatedAt = ? where id = ?").run(nowIso(), row.id)
    return { id: row.id, from: 'waiting' }
  }

  setAnalysis (caseId, { summary, asks, suggestions, title }) {
    const sets = ['updatedAt = ?', 'summary = ?', 'asks = ?', 'suggestions = ?', 'analysisManual = 1']
    const values = [nowIso(), String(summary || ''), JSON.stringify(asks || []), JSON.stringify(suggestions || [])]
    if (title) {
      sets.push('title = ?')
      values.push(String(title))
    }
    values.push(caseId)
    this._stmt('update cases set ' + sets.join(', ') + ' where id = ?').run(...values)
    this._syncCaseFts(caseId)
  }

  softDeleteCase (caseId) {
    this.tx(() => {
      const at = nowIso()
      this._stmt('update cases set deletedAt = ?, updatedAt = ? where id = ?').run(at, at, caseId)
      this.blockCase(caseId, 'deleted')
    })
  }

  deleteCase (caseId) {
    this.tx(() => {
      this.blockCase(caseId, 'deleted')
      this._stmt('delete from records where caseId = ?').run(caseId)
      this._stmt('delete from attachments where caseId = ?').run(caseId)
      this._stmt('delete from messages where caseId = ?').run(caseId)
      this._stmt('delete from cases where id = ?').run(caseId)
      if (this._hasFts) this._stmt('delete from cases_fts where rowid = ?').run(Number(caseId))
    })
  }

  restoreCase (caseId) {
    this.tx(() => {
      this._stmt('update cases set deletedAt = null, updatedAt = ? where id = ?').run(nowIso(), caseId)
      this.unblockCase(caseId)
    })
  }

  getCase (caseId, includeDeleted = false) {
    const row = includeDeleted
      ? this._stmt('select * from cases where id = ?').get(caseId)
      : this._stmt('select * from cases where id = ? and deletedAt is null').get(caseId)
    return row ? decorateCase(row) : null
  }

  splitMessage (messageId) {
    return this.tx(() => {
      const row = this._stmt('select * from messages where id = ?').get(messageId)
      if (!row || !row.caseId) return null
      const oldCase = this._stmt('select * from cases where id = ?').get(row.caseId)
      const siblingCount = this._stmt('select count(*) as n from messages where caseId = ?').get(row.caseId)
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

      this._stmt('update messages set caseId = ? where id = ?').run(newCaseId, messageId)
      this._stmt('update attachments set caseId = ? where messageId = ?').run(newCaseId, messageId)
      this.syncCaseCount(newCaseId)
      this.syncCaseCount(row.caseId)
      this.addRecord(newCaseId, { kind: 'status', action: '从原 Case 拆出', detail: '原 Case：' + (oldCase.title || '') })
      this.addRecord(row.caseId, { kind: 'status', action: '拆出一封邮件到新 Case', detail: trimText(String(row.subject || ''), 60) })
      this.recomputeCase(newCaseId)
      this.recomputeCase(row.caseId)
      return newCaseId
    })
  }

  syncCaseCount (caseId) {
    this._stmt('update cases set messageCount = (select count(*) from messages where caseId = ?), updatedAt = ? where id = ?')
      .run(caseId, nowIso(), caseId)
  }

  listCases ({ status, q, from, to, sort } = {}) {
    const where = [status === 'deleted' ? 'c.deletedAt is not null' : 'c.deletedAt is null']
    const params = []

    if (status === 'active') where.push("c.archivedAt is null and c.status in ('todo','doing')")
    else if (status === 'waiting') where.push("c.archivedAt is null and c.status = 'waiting'")
    else if (status === 'open') where.push("c.archivedAt is null and c.status in ('todo','doing','waiting')")
    else if (status === 'done') where.push("(c.archivedAt is not null or c.status in ('done','muted'))")
    else if (status && STATUSES.includes(status)) {
      where.push('c.status = ?')
      params.push(status)
    }

    if (q) {
      const needle = String(q).toLowerCase()
      const like = '%' + needle + '%'
      if (this._hasFts) {
        where.push('c.id in (select rowid from cases_fts where content like ?)')
        params.push(like)
      } else {
        where.push('(c.searchText like ? or exists (select 1 from messages m where m.caseId = c.id and lower(m.bodyText) like ?))')
        params.push(like, like)
      }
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
    if (sort === 'received') {
      order = "case when c.pinnedAt <> '' then 0 else 1 end asc, c.primaryDate desc, c.lastActivityAt desc, c.id desc"
    } else if (sort === 'status') {
      order = "case when c.pinnedAt <> '' then 0 else 1 end asc, case c.status when 'doing' then 0 when 'todo' then 1 when 'waiting' then 2 else 3 end asc, c.lastActivityAt desc, c.id desc"
    }
    if (status === 'done') {
      order = "case when c.pinnedAt <> '' then 0 else 1 end asc, coalesce(c.archivedAt, c.updatedAt) desc, c.id desc"
    }

    const sql = `select c.*,
      c.messageCount as msgCount,
      (select count(*) from records r where r.caseId = c.id) as recordCount,
      (select count(*) from messages m where m.caseId = c.id and m.analysisState <> 'done') as pendingCount
      from cases c
      where ${where.join(' and ')}
      order by ${order}
      limit 500`

    return this._stmt(sql).all(...params).map(decorateCase)
  }

  // 全量导出仅执行 4 次批量 SQL 查询（替代 6,000+ 次 N×M 级联查询）
  exportAllCases (limit = 1000) {
    const cases = this._stmt('select * from cases order by lastActivityAt desc, id desc limit ?').all(limit).map(decorateCase)
    if (!cases.length) return []
    const caseIds = new Set(cases.map((c) => c.id))
    const attByMsg = new Map()
    for (const a of this._stmt('select id, caseId, messageId, name, mime, size from attachments order by id asc').all()) {
      if (!caseIds.has(a.caseId)) continue
      let list = attByMsg.get(a.messageId)
      if (!list) {
        list = []
        attByMsg.set(a.messageId, list)
      }
      list.push({ id: a.id, name: a.name, mime: a.mime, size: a.size })
    }
    const msgsByCase = new Map()
    for (const m of this._stmt('select * from messages order by receivedAt asc, id asc').all()) {
      if (!caseIds.has(m.caseId)) continue
      let list = msgsByCase.get(m.caseId)
      if (!list) {
        list = []
        msgsByCase.set(m.caseId, list)
      }
      list.push(formatMessageRow(m, attByMsg.get(m.id) || []))
    }
    const recsByCase = new Map()
    for (const r of this._stmt('select * from records order by at desc, id desc').all()) {
      if (!caseIds.has(r.caseId)) continue
      let list = recsByCase.get(r.caseId)
      if (!list) {
        list = []
        recsByCase.set(r.caseId, list)
      }
      list.push(formatRecordRow(r))
    }
    return cases.map((c) => ({
      ...c,
      messages: msgsByCase.get(c.id) || [],
      records: recsByCase.get(c.id) || [],
    }))
  }

  counts (doneDays = 30) {
    const cutoff = new Date(Date.now() - doneDays * 86400000).toISOString()
    const row = this._stmt(
      `select
         sum(case when deletedAt is null and archivedAt is null and status in ('todo','doing','waiting') then 1 else 0 end) as open,
         sum(case when deletedAt is null and archivedAt is null and status in ('todo','doing') then 1 else 0 end) as active,
         sum(case when deletedAt is null and archivedAt is null and status = 'waiting' then 1 else 0 end) as waiting,
         sum(case when deletedAt is null and (archivedAt is not null or status in ('done','muted')) then 1 else 0 end) as done,
         sum(case when deletedAt is null and (archivedAt is not null or status in ('done','muted')) and coalesce(archivedAt, updatedAt) >= ? then 1 else 0 end) as doneRecent,
         sum(case when deletedAt is not null then 1 else 0 end) as deleted,
         sum(case when deletedAt is null and primaryDate = ? then 1 else 0 end) as today
       from cases`,
    ).get(cutoff, todayString())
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
    this._stmt('update cases set pinnedAt = ?, updatedAt = ? where id = ?').run(pinned ? nowIso() : '', nowIso(), caseId)
  }

  // ---------- 分析结果与并发认领锁 ----------

  claimAnalysis (messageId, { force = false } = {}) {
    const sql = force
      ? "update messages set analysisState = 'analyzing', analysisError = '' where id = ? and analysisState <> 'analyzing'"
      : "update messages set analysisState = 'analyzing', analysisError = '' where id = ? and analysisState in ('pending', 'failed')"
    const info = this._stmt(sql).run(Number(messageId))
    return !!(info && info.changes > 0)
  }

  resetStaleAnalyzing () {
    this._stmt("update messages set analysisState = 'pending' where analysisState = 'analyzing'").run()
  }

  updateMessageAnalysis (messageId, result) {
    this._stmt(
      `update messages set
         subjectZh = ?, bodyZh = ?, summary = ?, asks = ?, suggestions = ?,
         analysisState = ?, analysisError = ?
       where id = ?`,
    ).run(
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
    this._stmt('update messages set analysisState = ?, analysisError = ? where id = ?')
      .run(String(state || 'pending'), String(error || ''), messageId)
  }

  pendingMessages (limit = 20) {
    return this._stmt("select id, caseId from messages where analysisState = 'pending' order by receivedAt asc limit ?").all(limit)
  }

  messageForAnalysis (messageId) {
    const row = this._stmt('select * from messages where id = ?').get(messageId)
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

  // 尊重人工修订（analysisManual = 1 时保留人工摘要与待办，除非显式 force）
  recomputeCase (caseId, { force = false } = {}) {
    const rows = this._stmt(
      'select id, subject, bodyText, subjectZh, bodyZh, summary, asks, suggestions from messages where caseId = ? order by receivedAt asc, id asc',
    ).all(caseId)
    if (!rows.length) return

    const caseRow = this._stmt('select title, customer, fromAddrs, summary, asks, suggestions, analysisManual from cases where id = ?').get(caseId)
    if (!caseRow) return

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

    const keepManual = !!caseRow.analysisManual && !force
    const finalSummary = keepManual ? (caseRow.summary || summary) : (summary || caseRow.summary || '')
    const finalAsksJson = keepManual ? caseRow.asks : JSON.stringify(asks.length > 10 ? asks.slice(-10) : asks)
    const finalSugsJson = keepManual ? caseRow.suggestions : JSON.stringify(suggestions.length > 6 ? suggestions.slice(-6) : suggestions)
    const finalManual = force ? 0 : (caseRow.analysisManual ? 1 : 0)

    const searchText = [
      caseRow.title || '',
      caseRow.customer || '',
      caseRow.fromAddrs || '',
      ...rows.map((row) => [row.subject, row.subjectZh, (row.bodyText || '').slice(0, 2000), row.bodyZh].join(' ')),
    ]
      .join(' ')
      .toLowerCase()

    this._stmt(
      'update cases set summary = ?, asks = ?, suggestions = ?, analysisManual = ?, searchText = ?, messageCount = ?, updatedAt = ? where id = ?',
    ).run(finalSummary, finalAsksJson, finalSugsJson, finalManual, searchText, rows.length, nowIso(), caseId)
    this._syncCaseFts(caseId)
  }

  clearAll () {
    this.tx(() => {
      this.db.exec('delete from attachments; delete from records; delete from messages; delete from cases; delete from sync_state; delete from ignored_items;')
      if (this._hasFts) this.db.exec('delete from cases_fts;')
      this._stmt("update account set lastRunAt = null, lastAttemptAt = '', lastResult = '', lastError = '', uidValidity = '' where id = 1").run()
    })
  }

  // ---------- 跟进记录 ----------

  addRecord (caseId, fields) {
    const at = fields.at || nowIso()
    const info = this._stmt(
      'insert into records (caseId, at, kind, status, action, detail, nextStep, createdAt) values (?,?,?,?,?,?,?,?)',
    ).run(
      caseId,
      at,
      String(fields.kind || 'manual'),
      String(fields.status || ''),
      String(fields.action || ''),
      String(fields.detail || ''),
      String(fields.nextStep || ''),
      nowIso(),
    )
    this._stmt('update cases set lastActivityAt = max(lastActivityAt, ?), updatedAt = ? where id = ?').run(at, nowIso(), caseId)
    return Number(info.lastInsertRowid) || 0
  }

  recordsOfCase (caseId) {
    return this._stmt('select * from records where caseId = ? order by at desc, id desc').all(caseId).map(formatRecordRow)
  }

  updateRecord (recordId, fields) {
    const id = Number(recordId)
    if (!id) return false
    const existing = this._stmt('select * from records where id = ?').get(id)
    if (!existing) return false
    const action = fields.action !== undefined ? String(fields.action).trim() : existing.action
    const detail = fields.detail !== undefined ? String(fields.detail).trim() : existing.detail
    const nextStep = fields.nextStep !== undefined ? String(fields.nextStep).trim() : existing.nextStep
    const status = fields.status !== undefined ? String(fields.status) : existing.status
    this._stmt('update records set action = ?, detail = ?, nextStep = ?, status = ? where id = ?').run(action, detail, nextStep, status, id)
    if (existing.caseId) {
      this._stmt('update cases set updatedAt = ? where id = ?').run(nowIso(), existing.caseId)
    }
    return true
  }

  deleteRecord (recordId) {
    this._stmt('delete from records where id = ?').run(recordId)
  }
}

function formatMessageRow (r, attachments) {
  return {
    id: r.id,
    mailbox: r.mailbox || '',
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
    attachments,
  }
}

function formatRecordRow (r) {
  return {
    id: r.id,
    at: r.at,
    kind: r.kind,
    status: r.status || '',
    action: r.action || '',
    detail: r.detail || '',
    nextStep: r.nextStep || '',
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

export function dateKeyOf (date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

export function todayString (date = new Date()) {
  return dateKeyOf(date)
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
