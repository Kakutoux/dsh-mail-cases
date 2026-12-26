import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const SCRYPT_KEY_LEN = 64
const ENC_PREFIX = 'enc:v1:'
const SESSION_COOKIE_NAME = 'mc_session'

/**
 * 使用 scrypt 生成带随机盐的密码哈希：`${saltHex}:${derivedHex}`
 */
export function hashPassword (password) {
  const pwd = String(password ?? '')
  const salt = crypto.randomBytes(16)
  const derived = crypto.scryptSync(pwd, salt, SCRYPT_KEY_LEN)
  return `${salt.toString('hex')}:${derived.toString('hex')}`
}

/**
 * 常量时间密码校验
 */
export function verifyPassword (password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) return false
  const parts = storedHash.split(':')
  if (parts.length !== 2) return false
  const [saltHex, expectedHex] = parts
  if (!saltHex || !expectedHex) return false

  try {
    const salt = Buffer.from(saltHex, 'hex')
    const expected = Buffer.from(expectedHex, 'hex')
    if (salt.length === 0 || expected.length !== SCRYPT_KEY_LEN) return false
    const actual = crypto.scryptSync(String(password ?? ''), salt, SCRYPT_KEY_LEN)
    if (actual.length !== expected.length) return false
    return crypto.timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

/**
 * 生成 32 字节随机会话令牌（hex）
 */
export function generateToken () {
  return crypto.randomBytes(32).toString('hex')
}

/**
 * 基于 AUTH_SECRET 对会话令牌做 HMAC-SHA256 哈希，数据库仅存哈希值
 */
export function hashSessionToken (token, authSecret) {
  const secret = String(authSecret || '')
  if (!secret) throw new Error('AUTH_SECRET 不能为空')
  return crypto.createHmac('sha256', secret).update(String(token || '')).digest('hex')
}

/**
 * 从环境变量密钥派生 32 字节 AES-256-GCM 对称加密密钥
 */
export function deriveEncryptionKey (secret) {
  if (Buffer.isBuffer(secret) && secret.length === 32) return secret
  const text = Buffer.isBuffer(secret) ? secret.toString('utf8') : String(secret ?? '')
  if (!text) throw new Error('加密主密钥不能为空')
  return crypto.createHash('sha256').update('mail-cases:aes-256-gcm:v1:').update(text).digest()
}

/**
 * 对敏感凭据做脱敏展示（如 sk-****1234），绝对禁止向前端返回明文
 */
export function maskSecret (value) {
  const v = String(value ?? '').trim()
  if (!v) return ''
  if (v.length <= 4) return '****'
  if (v.length <= 8) return v[0] + '****' + v.slice(-2)
  const prefixMatch = /^([a-zA-Z]{2,4}[-_])/.exec(v)
  if (prefixMatch) {
    return prefixMatch[1] + '****' + v.slice(-4)
  }
  return v.slice(0, 2) + '****' + v.slice(-4)
}

/**
 * 解析 HTTP Cookie 请求头为键值对象
 */
export function parseCookies (cookieHeader) {
  const cookies = Object.create(null)
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    if (!key) continue
    const rawVal = part.slice(idx + 1).trim()
    try {
      cookies[key] = decodeURIComponent(rawVal)
    } catch {
      cookies[key] = rawVal
    }
  }
  return cookies
}

/**
 * 构建登录会话 Set-Cookie 响应头
 */
export function buildSessionCookie (token, { remember = false, maxAgeDays = 30, secure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(String(token || ''))}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (remember) {
    const maxAgeSec = Math.max(0, Math.floor(Number(maxAgeDays || 30) * 86400))
    parts.push(`Max-Age=${maxAgeSec}`)
  }
  if (secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

/**
 * 构建清除会话 Cookie 的响应头
 */
export function buildClearSessionCookie ({ secure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ]
  if (secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

/**
 * 内存滑动窗口限流器（用于登录防爆破，默认同一 IP 15 分钟内最多允许失败 5 次）
 */
export function createRateLimiter ({ maxAttempts = 5, windowMs = 15 * 60 * 1000, maxKeys = 10000 } = {}) {
  const records = new Map()

  function pruneExpired (now) {
    for (const [k, entry] of records.entries()) {
      if (now >= entry.resetAt) records.delete(k)
    }
    while (records.size >= maxKeys) {
      const oldestKey = records.keys().next().value
      if (oldestKey === undefined) break
      records.delete(oldestKey)
    }
  }

  function getEntry (key, now) {
    const k = String(key || 'global')
    const entry = records.get(k)
    if (!entry) return null
    if (now >= entry.resetAt) {
      records.delete(k)
      return null
    }
    return entry
  }

  return {
    check (key) {
      const now = Date.now()
      const entry = getEntry(key, now)
      if (!entry || entry.count < maxAttempts) {
        return {
          allowed: true,
          retryAfterSec: 0,
          remaining: Math.max(0, maxAttempts - (entry ? entry.count : 0)),
        }
      }
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      return { allowed: false, retryAfterSec, remaining: 0 }
    },
    fail (key) {
      const now = Date.now()
      const k = String(key || 'global')
      if (!records.has(k) && records.size >= maxKeys) {
        pruneExpired(now)
      }
      let entry = getEntry(k, now)
      if (!entry) {
        entry = { count: 1, resetAt: now + windowMs }
        records.set(k, entry)
      } else {
        entry.count += 1
      }
      const retryAfterSec = entry.count >= maxAttempts
        ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
        : 0
      return {
        count: entry.count,
        remaining: Math.max(0, maxAttempts - entry.count),
        retryAfterSec,
      }
    },
    reset (key) {
      records.delete(String(key || 'global'))
    },
    consume (key) {
      const now = Date.now()
      const k = String(key || 'global')
      if (!records.has(k) && records.size >= maxKeys) {
        pruneExpired(now)
      }
      let entry = getEntry(k, now)
      if (entry && entry.count >= maxAttempts) {
        const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
        return { allowed: false, retryAfterSec, remaining: 0 }
      }
      if (!entry) {
        entry = { count: 1, resetAt: now + windowMs }
        records.set(k, entry)
      } else {
        entry.count += 1
      }
      return {
        allowed: true,
        retryAfterSec: 0,
        remaining: Math.max(0, maxAttempts - entry.count),
      }
    },
  }
}

/**
 * 使用 AES-256-GCM 加密敏感字段，格式：enc:v1:iv:tag:data（均为 base64）
 */
export function encryptSecret (plain, keyBuffer) {
  const text = String(plain ?? '')
  if (!text) return ''
  if (text.startsWith(ENC_PREFIX)) return text
  const key = normalizeKey(keyBuffer)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`
}

/**
 * 解密 AES-256-GCM 密文；不以 enc:v1: 开头则原样返回以兼容旧版明文 cases.db
 */
export function decryptSecret (cipher, keyBuffer) {
  const text = String(cipher ?? '')
  if (!text) return ''
  if (!text.startsWith(ENC_PREFIX)) return text
  const body = text.slice(ENC_PREFIX.length)
  const parts = body.split(':')
  if (parts.length !== 3) return ''
  const [ivB64, tagB64, dataB64] = parts
  try {
    const key = normalizeKey(keyBuffer)
    const iv = Buffer.from(ivB64, 'base64')
    const tag = Buffer.from(tagB64, 'base64')
    const data = Buffer.from(dataB64, 'base64')
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()])
    return decrypted.toString('utf8')
  } catch {
    return ''
  }
}

/**
 * 使用主密钥（及可选旧密钥回退）解密密文，并提示是否需要重加密升级
 */
export function decryptSecretWithFallback (cipher, primaryKey, fallbackKey = null) {
  const text = String(cipher ?? '')
  if (!text) return { plain: '', needsReencrypt: false }
  if (!text.startsWith(ENC_PREFIX)) {
    return { plain: text, needsReencrypt: true }
  }
  const primaryPlain = decryptSecret(text, primaryKey)
  if (primaryPlain) {
    return { plain: primaryPlain, needsReencrypt: false }
  }
  if (fallbackKey) {
    const fallbackPlain = decryptSecret(text, fallbackKey)
    if (fallbackPlain) {
      return { plain: fallbackPlain, needsReencrypt: true }
    }
  }
  return { plain: '', needsReencrypt: false }
}

/**
 * 只读加载 <dataDir>/.secret.key（不存在时返回 null，不创建新文件）
 */
export function readExistingSecretKey (dataDir) {
  const keyFile = path.join(dataDir, '.secret.key')
  if (!fs.existsSync(keyFile)) return null
  try {
    const raw = fs.readFileSync(keyFile)
    if (raw.length === 32) return raw
    const text = raw.toString('utf8').trim()
    if (/^[0-9a-fA-F]{64}$/.test(text)) {
      return Buffer.from(text, 'hex')
    }
    const decoded = Buffer.from(text, 'base64')
    if (decoded.length === 32) return decoded
  } catch {
    return null
  }
  return null
}

/**
 * 从 <dataDir>/.secret.key 读取或创建 32 字节主密钥
 */
export function loadOrCreateSecretKey (dataDir) {
  fs.mkdirSync(dataDir, { recursive: true })
  const existing = readExistingSecretKey(dataDir)
  if (existing) return existing
  const keyFile = path.join(dataDir, '.secret.key')
  const key = crypto.randomBytes(32)
  fs.writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 })
  try {
    fs.chmodSync(keyFile, 0o600)
  } catch {
    // Windows 或不支持 chmod 的文件系统忽略
  }
  return key
}

function normalizeKey (keyBuffer) {
  if (Buffer.isBuffer(keyBuffer) && keyBuffer.length === 32) return keyBuffer
  if (keyBuffer instanceof Uint8Array && keyBuffer.byteLength === 32) return Buffer.from(keyBuffer)
  throw new Error('密钥必须是 32 字节 Buffer')
}
