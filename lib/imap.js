// 极简高性能 IMAP 客户端：零第三方依赖，O(N) 分块零冗余流式缓冲 + 逐命令超时守卫。

import tls from 'node:tls'

const CRLF = '\r\n'
const LF_BYTE = 0x0a
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export class ImapError extends Error {
  constructor (message, code) {
    super(message)
    this.name = 'ImapError'
    this.code = code || 'IMAP_ERROR'
  }
}

function sanitizeAtom (value) {
  return String(value ?? '').replace(/[\r\n\x00]/g, '')
}

export function quote (value) {
  return '"' + sanitizeAtom(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

export function formatImapDate (date) {
  const d = date instanceof Date ? date : new Date(date)
  return String(d.getDate()).padStart(2, '0') + '-' + MONTHS[d.getMonth()] + '-' + d.getFullYear()
}

function parseInternalDate (text) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(String(text).trim())
  if (!m) {
    const fallback = new Date(text)
    return Number.isNaN(fallback.getTime()) ? new Date() : fallback
  }
  const month = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase())
  if (month < 0) return new Date()
  const utc = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]))
  const offset = (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) * 60000
  return new Date(utc - offset)
}

function mapLoginError (detail, email) {
  const text = String(detail || '')
  const upper = text.toUpperCase()
  if (/REQCODE|NEED.*AUTH.*CODE|授权码/.test(upper) || /授权码/.test(text)) {
    return new ImapError(
      '需要「客户端授权码」而不是登录密码。请到邮箱网页端：设置 → 账户与安全 → 客户端设置 → 生成授权码，再填到这里。',
      'EAUTHCODE',
    )
  }
  if (/PERMDENY|PERMISSION|DISABLED|NOT ENABLE/.test(upper)) {
    return new ImapError(
      'IMAP 协议没有开启。请在邮箱后台（管理员与成员两侧）开启 IMAP/SMTP 服务后重试。',
      'EPERMDENY',
    )
  }
  if (/PASSERR|PASSWORD|AUTHENTICATIONFAILED|INVALID CREDENTIALS|LOGIN FAILED/.test(upper)) {
    return new ImapError('账号或授权码不正确（' + email + '）。', 'EPASSERR')
  }
  if (/DOMAINNOTEXIST|DOMAINNOTFOUND|NO SUCH DOMAIN/.test(upper)) {
    return new ImapError(
      '这个域名没有对应的邮箱账号：请确认邮箱地址写全（含 @ 域名），且该域名已开通网易企业邮箱。',
      'EDOMAIN',
    )
  }
  return new ImapError('登录被拒绝：' + (text || '未知原因'), 'ELOGIN')
}

export class ImapConnection {
  constructor ({ host, port = 993, timeout = 20000, commandTimeout = 45000 }) {
    this.host = sanitizeAtom(host).trim()
    this.port = Number(port) || 993
    this.timeout = timeout
    this.commandTimeout = Math.max(timeout, commandTimeout)
    this.seq = 0
    this.socket = null
    this.closed = false
    this.buffer = Buffer.alloc(0)
    this._chunks = []
    this._chunkBytes = 0
    this._cmdTimer = null
    this.units = []
    this.pending = null
    this.readingLiteral = false
    this.literalNeed = 0
  }

  _refreshCommandTimer () {
    if (!this._cmdTimer) return
    clearTimeout(this._cmdTimer)
    this._armCommandTimer()
  }

  _armCommandTimer () {
    clearTimeout(this._cmdTimer)
    this._cmdTimer = setTimeout(() => {
      this._cmdTimer = null
      const err = new ImapError('邮箱命令响应超时（' + this.host + '）', 'ETIMEOUT')
      this._failPending(err)
      this.close()
    }, this.commandTimeout)
    if (this._cmdTimer.unref) this._cmdTimer.unref()
  }

  _clearCommandTimer () {
    if (this._cmdTimer) {
      clearTimeout(this._cmdTimer)
      this._cmdTimer = null
    }
  }

  connect () {
    return new Promise((resolve, reject) => {
      let settled = false
      let connectTimer = setTimeout(() => {
        connectTimer = null
        const err = new ImapError('连接邮箱超时（' + this.host + '）', 'ETIMEOUT')
        finish(reject, err)
        socket.destroy()
      }, this.timeout)
      if (connectTimer.unref) connectTimer.unref()

      const finish = (fn, arg) => {
        if (settled) return
        settled = true
        if (connectTimer) {
          clearTimeout(connectTimer)
          connectTimer = null
        }
        fn(arg)
      }

      const socket = tls.connect({ host: this.host, port: this.port, servername: this.host })
      this.socket = socket

      socket.once('secureConnect', () => finish(resolve))
      socket.on('error', (err) => {
        this.closed = true
        this._clearCommandTimer()
        finish(reject, new ImapError('无法连接邮箱 ' + this.host + '：' + (err.code || err.message), 'ENETWORK'))
        this._failPending(err)
      })
      socket.on('close', () => {
        this.closed = true
        this._clearCommandTimer()
        this._failPending(new ImapError('邮箱连接已断开', 'ECLOSED'))
      })
      socket.on('data', (chunk) => this._onData(chunk))
    }).then(async () => {
      this._armCommandTimer()
      try {
        const greeting = await this._next()
        if (!greeting || greeting.type !== 'line' || !/^\*\s+(OK|PREAUTH)/i.test(greeting.text)) {
          throw new ImapError('邮箱没有正常响应：' + (greeting && greeting.text ? greeting.text : '空响应'), 'EGREETING')
        }
        return greeting.text
      } finally {
        this._clearCommandTimer()
      }
    })
  }

  // O(N) 零冗余缓冲：在未凑齐完整 Literal 字节或未遇到 LF 前只入队引用，绝不重复分配拷贝大 Buffer
  _onData (chunk) {
    if (!chunk || !chunk.length) return
    this._refreshCommandTimer()
    this._chunks.push(chunk)
    this._chunkBytes += chunk.length

    const totalAvail = this.buffer.length + this._chunkBytes
    if (this.readingLiteral) {
      if (totalAvail < this.literalNeed) return
    } else if (!chunk.includes(LF_BYTE) && this.buffer.indexOf(LF_BYTE) < 0) {
      return
    }

    this._flushChunks()
    this._feed()
  }

  _flushChunks () {
    if (!this._chunks.length) return
    if (!this.buffer.length && this._chunks.length === 1) {
      this.buffer = this._chunks[0]
    } else {
      const total = this.buffer.length + this._chunkBytes
      const list = this.buffer.length ? [this.buffer, ...this._chunks] : this._chunks
      this.buffer = Buffer.concat(list, total)
    }
    this._chunks = []
    this._chunkBytes = 0
  }

  _failPending (err) {
    if (this.pending) {
      const pending = this.pending
      this.pending = null
      pending.reject(err instanceof Error ? err : new ImapError(String(err), 'ECLOSED'))
    }
  }

  _feed () {
    for (;;) {
      if (!this.readingLiteral) {
        const index = this.buffer.indexOf(CRLF)
        if (index < 0) break
        const line = this.buffer.subarray(0, index).toString('utf8')
        this.buffer = this.buffer.subarray(index + 2)
        this.units.push({ type: 'line', text: line })
        const literal = /\{(\d+)\}$/.exec(line)
        if (literal) {
          this.readingLiteral = true
          this.literalNeed = Number(literal[1])
        }
      } else {
        if (this.buffer.length < this.literalNeed) break
        // 切出独立拷贝或视图并在剩余为空时释放底层大 Slab 引用
        const data = Buffer.from(this.buffer.subarray(0, this.literalNeed))
        const rem = this.buffer.length - this.literalNeed
        this.buffer = rem > 0 ? this.buffer.subarray(this.literalNeed) : Buffer.alloc(0)
        this.units.push({ type: 'literal', data })
        this.readingLiteral = false
        this.literalNeed = 0
      }
    }
    if (!this.buffer.length) this.buffer = Buffer.alloc(0)
    if (this.pending && this.units.length) {
      const pending = this.pending
      this.pending = null
      pending.resolve(this.units.shift())
    }
  }

  _next () {
    if (this.units.length) return Promise.resolve(this.units.shift())
    if (this.closed) return Promise.reject(new ImapError('邮箱连接已断开', 'ECLOSED'))
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject }
    })
  }

  async command (text) {
    if (!this.socket || this.closed) throw new ImapError('邮箱连接已断开', 'ECLOSED')
    const cleanCmd = sanitizeAtom(text)
    const tag = 'a' + ++this.seq
    this._armCommandTimer()
    try {
      this.socket.write(tag + ' ' + cleanCmd + CRLF)
      const entries = []
      const lines = []
      for (;;) {
        const unit = await this._next()
        entries.push(unit)
        if (unit.type === 'literal') continue
        const line = unit.text
        if (line.startsWith(tag + ' ')) {
          const rest = line.slice(tag.length + 1)
          const sp = rest.indexOf(' ')
          const status = (sp > 0 ? rest.slice(0, sp) : rest).toUpperCase()
          const detail = sp > 0 ? rest.slice(sp + 1).trim() : ''
          return { status, detail, lines, entries }
        }
        lines.push(line)
      }
    } finally {
      this._clearCommandTimer()
    }
  }

  async identify () {
    try {
      await this.command(
        'ID ("name" "dsh-mail-cases" "version" "0.1.0" "vendor" "DeepSeek Harness" "support-email" "none")',
      )
    } catch {
      // 个别服务器不支持 ID，忽略
    }
  }

  async login (email, authCode) {
    const res = await this.command('LOGIN ' + quote(email) + ' ' + quote(authCode))
    if (res.status !== 'OK') throw mapLoginError(res.detail, email)
  }

  async select (mailbox = 'INBOX') {
    const res = await this.command('SELECT ' + quote(mailbox))
    if (res.status !== 'OK') throw new ImapError('打开「' + mailbox + '」失败：' + res.detail, 'ESELECT')
    const joined = res.lines.join('\n')
    const exists = /\*\s+(\d+)\s+EXISTS/.exec(joined)
    const uidValidity = /UIDVALIDITY\s+(\d+)/.exec(joined)
    return {
      exists: exists ? Number(exists[1]) : 0,
      uidValidity: uidValidity ? uidValidity[1] : '',
    }
  }

  async search (criteria = ['ALL']) {
    const query = (Array.isArray(criteria) ? criteria : [criteria]).filter(Boolean).map(sanitizeAtom).join(' ') || 'ALL'
    const res = await this.command('UID SEARCH ' + query)
    if (res.status !== 'OK') throw new ImapError('搜索邮件失败：' + res.detail, 'ESEARCH')
    const seen = new Set()
    for (const line of res.lines) {
      if (!/^\*\s+SEARCH\b/i.test(line)) continue
      const tail = line.replace(/^\*\s+SEARCH\s*/i, '').trim()
      if (!tail) continue
      for (const tok of tail.split(/\s+/)) {
        const n = Number(tok)
        if (Number.isFinite(n) && n > 0) seen.add(n)
      }
    }
    return Array.from(seen).sort((a, b) => a - b)
  }

  async searchSince (date, options = {}) {
    const criteria = ['SINCE ' + formatImapDate(date)]
    if (options.unseen) criteria.push('UNSEEN')
    return this.search(criteria)
  }

  async searchUidGreaterThan (lastUid) {
    const after = Math.max(0, Number(lastUid) || 0)
    if (after <= 0) return this.search(['ALL'])
    const uids = await this.search(['UID ' + (after + 1) + ':*'])
    return uids.filter((uid) => uid > after)
  }

  async searchFlagged () {
    return this.search(['FLAGGED'])
  }

  async searchFlaggedSince (date) {
    return this.search(['FLAGGED', 'SINCE ' + formatImapDate(date)])
  }

  async listMailboxes () {
    const res = await this.command('LIST "" "*"')
    if (res.status !== 'OK') return []
    const boxes = []
    for (const line of res.lines) {
      const m = /^\*\s+LIST\s+\(([^)]*)\)\s+(?:"([^"]*)"|NIL)\s+(.+)$/i.exec(line.trim())
      if (!m) continue
      const attrs = m[1].trim().split(/\s+/).filter(Boolean).map((a) => a.toLowerCase())
      let name = m[3].trim()
      if (name.startsWith('"') && name.endsWith('"')) {
        name = name.slice(1, -1).replace(/\\(["\\])/g, '$1')
      }
      if (name) boxes.push({ name, attrs })
    }
    return boxes
  }

  async findSentMailbox (preferredName = '') {
    const pref = sanitizeAtom(preferredName).trim()
    if (pref) return pref
    const boxes = await this.listMailboxes()
    if (!boxes.length) return ''
    const byAttr = boxes.find((b) => b.attrs.includes('\\sent'))
    if (byAttr) return byAttr.name
    const candidates = ['sent messages', 'sent', 'sent items', '已发送', '&xfjt0zab-']
    for (const cand of candidates) {
      const hit = boxes.find((b) => b.name.toLowerCase() === cand)
      if (hit) return hit.name
    }
    return ''
  }

  async fetchHeaders (uids) {
    const out = []
    for (let i = 0; i < uids.length; i += 50) {
      const chunk = uids.slice(i, i + 50)
      const res = await this.command(
        'UID FETCH ' +
          chunk.join(',') +
          ' (UID INTERNALDATE RFC822.SIZE FLAGS BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES)])',
      )
      out.push(...parseFetch(res.entries))
    }
    return out
  }

  async fetchBody (uid) {
    const res = await this.command('UID FETCH ' + Number(uid) + ' (BODY.PEEK[])')
    const literal = res.entries.find((entry) => entry.type === 'literal')
    if (!literal) throw new ImapError('取邮件正文失败：' + (res.detail || '无内容'), 'EBODY')
    return literal.data
  }

  async logout () {
    try {
      if (this.socket && !this.closed) await this.command('LOGOUT')
    } catch {
      // 忽略退出异常
    }
    this.close()
  }

  close () {
    this.closed = true
    this._clearCommandTimer()
    this._chunks = []
    this._chunkBytes = 0
    this.buffer = Buffer.alloc(0)
    if (this.socket) {
      try {
        this.socket.destroy()
      } catch {
        // 忽略
      }
      this.socket = null
    }
    this._failPending(new ImapError('邮箱连接已关闭', 'ECLOSED'))
  }
}

function parseFetch (entries) {
  const items = []
  let current = null
  for (const entry of entries) {
    if (entry.type === 'line') {
      if (/^\*\s+\d+\s+FETCH\s+\(/i.test(entry.text)) {
        current = { text: entry.text, raw: null }
        items.push(current)
      } else if (current && entry.text !== ')') {
        current.text += ' ' + entry.text
      }
    } else if (current) {
      current.raw = entry.data
    }
  }

  return items.map((item) => {
    const uid = /\bUID\s+(\d+)/.exec(item.text)
    const internal = /INTERNALDATE\s+"([^"]+)"/.exec(item.text)
    const size = /RFC822\.SIZE\s+(\d+)/.exec(item.text)
    const flags = /FLAGS\s+\(([^)]*)\)/.exec(item.text)
    return {
      uid: uid ? Number(uid[1]) : 0,
      receivedAt: internal ? parseInternalDate(internal[1]) : new Date(),
      size: size ? Number(size[1]) : 0,
      flags: flags ? flags[1].trim().split(/\s+/).filter(Boolean) : [],
      rawHeaders: item.raw,
    }
  })
}
