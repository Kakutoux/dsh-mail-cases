import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const scryptAsync = promisify(crypto.scrypt)

const SCRYPT_KEY_LEN = 64
const AES_IV_LEN = 12
const AES_TAG_LEN = 16
const ENC_PREFIX_V1 = 'enc:v1:'
const SESSION_COOKIE_NAME = 'mc_session'

// 预生成虚拟哈希：当登录用户名不存在时同样执行一次异步 scrypt，消除 50ms 用户名枚举时序侧信道
const DUMMY_SALT = crypto.randomBytes(16)
const DUMMY_DERIVED = crypto.scryptSync('__mail_cases_dummy_pwd__', DUMMY_SALT, SCRYPT_KEY_LEN)

export function hashPassword (password) {
  const pwd = String(password ?? '')
  const salt = crypto.randomBytes(16)
  const derived = crypto.scryptSync(pwd, salt, SCRYPT_KEY_LEN)
  return `${salt.toString('hex')}:${derived.toString('hex')}`
}

export async function hashPasswordAsync (password) {
  const pwd = String(password ?? '')
  const salt = crypto.randomBytes(16)
  const derived = await scryptAsync(pwd, salt, SCRYPT_KEY_LEN)
  return `${salt.toString('hex')}:${Buffer.from(derived).toString('hex')}`
}

function parseStoredHash (storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) return null
  const parts = storedHash.split(':')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  try {
    const salt = Buffer.from(parts[0], 'hex')
    const expected = Buffer.from(parts[1], 'hex')
    if (salt.length === 0 || expected.length !== SCRYPT_KEY_LEN) return null
    return { salt, expected }
  } catch {
    return null
  }
}

export function verifyPassword (password, storedHash) {
  const parsed = parseStoredHash(storedHash)
  if (!parsed) return false
  try {
    const actual = crypto.scryptSync(String(password ?? ''), parsed.salt, SCRYPT_KEY_LEN)
    return actual.length === parsed.expected.length && crypto.timingSafeEqual(actual, parsed.expected)
  } catch {
    return false
  }
}

export async function verifyPasswordTimingSafeAsync (password, storedHash) {
  const parsed = parseStoredHash(storedHash)
  const salt = parsed ? parsed.salt : DUMMY_SALT
  const expected = parsed ? parsed.expected : DUMMY_DERIVED
  try {
    const raw = await scryptAsync(String(password ?? ''), salt, SCRYPT_KEY_LEN)
    const actual = Buffer.from(raw)
    const equal = actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
    return !!(parsed && equal)
  } catch {
    return false
  }
}

export function generateToken () {
  return crypto.randomBytes(32).toString('hex')
}

export function hashSessionToken (token, authSecret) {
  const secret = String(authSecret || '')
  if (!secret) throw new Error('AUTH_SECRET 不能为空')
  return crypto.createHmac('sha256', secret).update(String(token || '')).digest('hex')
}

export function deriveEncryptionKey (secret) {
  if (Buffer.isBuffer(secret) && secret.length === 32) return secret
  const text = Buffer.isBuffer(secret) ? secret.toString('utf8') : String(secret ?? '')
  if (!text) throw new Error('加密主密钥不能为空')
  return crypto.createHash('sha256').update('mail-cases:aes-256-gcm:v1:').update(text).digest()
}

export function maskSecret (value) {
  const v = String(value ?? '').trim()
  if (!v) return ''
  if (v.length <= 4) return '****'
  if (v.length <= 8) return v[0] + '****' + v.slice(-2)
  const prefixMatch = /^([a-zA-Z]{2,4}[-_])/.exec(v)
  if (prefixMatch) return prefixMatch[1] + '****' + v.slice(-4)
  return v.slice(0, 2) + '****' + v.slice(-4)
}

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
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function buildClearSessionCookie ({ secure = false } = {}) {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

/**
 * 抗洪泛驱逐的内存限流器：优先清理过期键与未触发封禁的低频探测键，防止伪造海量键挤掉已封禁攻击源。
 */
export function createRateLimiter ({ maxAttempts = 5, windowMs = 15 * 60 * 1000, maxKeys = 10000 } = {}) {
  const records = new Map()

  function makeRoom (now) {
    for (const [k, entry] of records.entries()) {
      if (now >= entry.resetAt) records.delete(k)
    }
    if (records.size < maxKeys) return
    // 优先驱逐未达到封禁阈值的单次探测键，保护已锁定条目
    for (const [k, entry] of records.entries()) {
      if (entry.count < maxAttempts) {
        records.delete(k)
        if (records.size < maxKeys) return
      }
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
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
        remaining: 0,
      }
    },
    fail (key) {
      const now = Date.now()
      const k = String(key || 'global')
      if (!records.has(k) && records.size >= maxKeys) makeRoom(now)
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
      if (!records.has(k) && records.size >= maxKeys) makeRoom(now)
      let entry = getEntry(k, now)
      if (entry && entry.count >= maxAttempts) {
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
          remaining: 0,
        }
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

export function encryptSecret (plain, keyBuffer) {
  const text = String(plain ?? '')
  if (!text) return ''
  if (text.startsWith(ENC_PREFIX_V1)) return text
  const key = normalizeKey(keyBuffer)
  const iv = crypto.randomBytes(AES_IV_LEN)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: AES_TAG_LEN })
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENC_PREFIX_V1}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`
}

export function decryptSecret (cipher, keyBuffer) {
  const text = String(cipher ?? '')
  if (!text) return ''
  if (!text.startsWith(ENC_PREFIX_V1)) return text
  const parts = text.slice(ENC_PREFIX_V1.length).split(':')
  if (parts.length !== 3) return ''
  const [ivB64, tagB64, dataB64] = parts
  try {
    const key = normalizeKey(keyBuffer)
    const iv = Buffer.from(ivB64, 'base64')
    const tag = Buffer.from(tagB64, 'base64')
    if (iv.length !== AES_IV_LEN || tag.length !== AES_TAG_LEN) return ''
    const data = Buffer.from(dataB64, 'base64')
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AES_TAG_LEN })
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

export function decryptSecretWithFallback (cipher, primaryKey, fallbackKey = null) {
  const text = String(cipher ?? '')
  if (!text) return { plain: '', needsReencrypt: false }
  if (!text.startsWith(ENC_PREFIX_V1)) return { plain: text, needsReencrypt: true }
  const primaryPlain = decryptSecret(text, primaryKey)
  if (primaryPlain) return { plain: primaryPlain, needsReencrypt: false }
  if (fallbackKey) {
    const fallbackPlain = decryptSecret(text, fallbackKey)
    if (fallbackPlain) return { plain: fallbackPlain, needsReencrypt: true }
  }
  return { plain: '', needsReencrypt: false }
}

export function readExistingSecretKey (dataDir) {
  const keyFile = path.join(dataDir, '.secret.key')
  if (!fs.existsSync(keyFile)) return null
  try {
    const raw = fs.readFileSync(keyFile)
    if (raw.length === 32) return raw
    const text = raw.toString('utf8').trim()
    if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, 'hex')
    const decoded = Buffer.from(text, 'base64')
    if (decoded.length === 32) return decoded
  } catch {
    return null
  }
  return null
}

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
    // Windows 忽略
  }
  return key
}

function normalizeKey (keyBuffer) {
  if (Buffer.isBuffer(keyBuffer) && keyBuffer.length === 32) return keyBuffer
  if (keyBuffer instanceof Uint8Array && keyBuffer.byteLength === 32) return Buffer.from(keyBuffer)
  throw new Error('密钥必须是 32 字节 Buffer')
}
