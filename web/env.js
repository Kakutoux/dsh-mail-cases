// 零依赖 .env 加载器（Node.js 原生 ESM）
// 自动读取仓库根目录 .env 与 web/.env，且不会覆盖已存在的系统环境变量。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/**
 * 解析并加载指定 .env 文件到 targetEnv（默认 process.env）
 */
export function loadEnvFile (filePath, targetEnv = process.env) {
  if (!filePath || !fs.existsSync(filePath)) return { loaded: false, count: 0 }
  let content = ''
  try {
    content = fs.readFileSync(filePath, 'utf8')
  } catch {
    return { loaded: false, count: 0 }
  }

  // 去除 UTF-8 BOM
  if (content.charCodeAt(0) === 0xfeff) {
    content = content.slice(1)
  }

  let count = 0
  const lines = content.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    const normalized = line.startsWith('export ') ? line.slice(7).trim() : line
    const eqIdx = normalized.indexOf('=')
    if (eqIdx <= 0) continue

    const key = normalized.slice(0, eqIdx).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    if (Object.prototype.hasOwnProperty.call(targetEnv, key) && targetEnv[key] !== undefined) {
      continue
    }

    let val = normalized.slice(eqIdx + 1).trim()
    if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      val = val.slice(1, -1)
    } else if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val
        .slice(1, -1)
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
    } else {
      // 仅去除空白后紧跟 # 的行内注释
      const commentMatch = /\s+#/.exec(val)
      if (commentMatch) {
        val = val.slice(0, commentMatch.index).trim()
      }
    }

    targetEnv[key] = val
    count += 1
  }

  return { loaded: true, count }
}

/**
 * 按优先级加载默认 .env 文件：
 * 1. 仓库根目录 <repoRoot>/.env
 * 2. Web 目录 <repoRoot>/web/.env
 * 先加载的文件优先（已存在的键不会被后续文件或系统环境变量覆盖）。
 */
export function loadDefaultEnv (targetEnv = process.env) {
  const repoRoot = path.resolve(__dirname, '..')
  const candidates = [
    path.join(repoRoot, '.env'),
    path.join(__dirname, '.env'),
  ]
  const loadedFiles = []
  for (const file of candidates) {
    const res = loadEnvFile(file, targetEnv)
    if (res.loaded) loadedFiles.push(file)
  }
  return loadedFiles
}

// 模块导入时自动加载（测试可通过 MAIL_SKIP_DOTENV=1 跳过）
if (process.env.MAIL_SKIP_DOTENV !== '1') {
  loadDefaultEnv()
}
