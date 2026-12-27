// AI 模型列表拉取单元测试：使用本地临时 HTTP 服务模拟 OpenAI 与 Ollama 返回格式
// 运行：node test/llm-models.mjs
import http from 'node:http'
import { listLlmModels, supportsReasoningEffort, chatWithCase } from '../web/llm.js'

let failures = 0
let lastChatPayload = null
let rejectEffortOnce = false
function check (name, ok, extra) {
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : ''))
  if (!ok) failures++
}

const server = http.createServer((req, res) => {
  const auth = req.headers.authorization || ''
  if (req.url === '/openai/v1/models') {
    if (auth !== 'Bearer sk-test-123') {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Invalid API key' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      data: [
        { id: 'deepseek-flash' },
        { id: 'deepseek-v4-pro' },
        { id: 'deepseek-flash' },
      ],
    }))
    return
  }
  if (req.url === '/ollama/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      models: [
        { name: 'qwen2.5:14b' },
        { id: 'llama3.1:8b' },
      ],
    }))
    return
  }
  if (req.url === '/openai/v1/chat/completions' && req.method === 'POST') {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      const body = JSON.parse(raw || '{}')
      lastChatPayload = body
      if (rejectEffortOnce && body.reasoning_effort) {
        rejectEffortOnce = false
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
      }))
    })
    return
  }
  if (req.url === '/empty/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [] }))
    return
  }
  res.writeHead(404)
  res.end('Not Found')
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const base = `http://127.0.0.1:${port}`

try {
  // 1. OpenAI standard format + dedupe + Bearer header
  const r1 = await listLlmModels({ baseUrl: `${base}/openai/v1/`, apiKey: 'sk-test-123' })
  check(
    '1. OpenAI { data: [{ id }] } 正常提取并去重',
    r1.ok && JSON.stringify(r1.models) === JSON.stringify(['deepseek-flash', 'deepseek-v4-pro']),
    r1,
  )

  // 2. Auth failure handled gracefully
  const r2 = await listLlmModels({ baseUrl: `${base}/openai/v1`, apiKey: 'wrong-key' })
  check('2. HTTP 401 返回友好错误且不抛异常', !r2.ok && r2.models.length === 0 && /401/.test(r2.error), r2)

  // 3. Ollama/gateway format
  const r3 = await listLlmModels({ baseUrl: `${base}/ollama/v1`, apiKey: '' })
  check(
    '3. Ollama { models: [{ name | id }] } 兼容提取',
    r3.ok && JSON.stringify(r3.models) === JSON.stringify(['qwen2.5:14b', 'llama3.1:8b']),
    r3,
  )

  // 4. Empty list
  const r4 = await listLlmModels({ baseUrl: `${base}/empty/v1`, apiKey: '' })
  check('4. 空模型列表返回 ok=false 与提示', !r4.ok && r4.models.length === 0, r4)

  // 5. Invalid protocol rejected
  const r5 = await listLlmModels({ baseUrl: 'file:///etc/passwd', apiKey: '' })
  check('5. 非 http/https 协议直接拒绝', !r5.ok && /http/i.test(r5.error), r5)

  // 6. Reasoning capability detection & modelMeta
  check(
    '6. supportsReasoningEffort 准确识别思考模型与元数据',
    supportsReasoningEffort('deepseek-v4-pro') === true &&
      supportsReasoningEffort('o3-mini') === true &&
      supportsReasoningEffort('deepseek-flash') === false &&
      supportsReasoningEffort('gpt-4o-mini') === false &&
      supportsReasoningEffort('custom-model', { supported_parameters: ['reasoning_effort'] }) === true &&
      Array.isArray(r1.modelMeta) &&
      r1.modelMeta.length === 2 &&
      r1.modelMeta[0].supportsReasoning === false &&
      r1.modelMeta[1].supportsReasoning === true,
    r1.modelMeta,
  )

  // 7. reasoning_effort forwarded when set, omitted when empty
  lastChatPayload = null
  await chatWithCase(
    { baseUrl: `${base}/openai/v1`, apiKey: 'sk-test-123', model: 'deepseek-v4-pro', reasoningEffort: 'high' },
    { caseRow: { title: 'Test' }, messages: [], records: [] },
    [{ role: 'user', content: 'hi' }],
  )
  const sentHigh = lastChatPayload && lastChatPayload.reasoning_effort === 'high'
  lastChatPayload = null
  await chatWithCase(
    { baseUrl: `${base}/openai/v1`, apiKey: 'sk-test-123', model: 'deepseek-flash', reasoningEffort: '' },
    { caseRow: { title: 'Test' }, messages: [], records: [] },
    [{ role: 'user', content: 'hi' }],
  )
  const omittedDefault = lastChatPayload && !('reasoning_effort' in lastChatPayload)
  check('7. chatWithCase 正确传递/省略 reasoning_effort', !!(sentHigh && omittedDefault), { sentHigh, omittedDefault })

  // 8. Automatic HTTP 400 fallback when upstream rejects reasoning_effort
  rejectEffortOnce = true
  lastChatPayload = null
  const replyFallback = await chatWithCase(
    { baseUrl: `${base}/openai/v1`, apiKey: 'sk-test-123', model: 'deepseek-v4-pro', reasoningEffort: 'medium' },
    { caseRow: { title: 'Test' }, messages: [], records: [] },
    [{ role: 'user', content: 'hi' }],
  )
  check(
    '8. 上游不支持 reasoning_effort 返回 400 时自动去除重试',
    replyFallback === 'OK' && lastChatPayload && !('reasoning_effort' in lastChatPayload),
    { replyFallback, hasEffortOnRetry: lastChatPayload && 'reasoning_effort' in lastChatPayload },
  )
} finally {
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
}

console.log(failures === 0 ? '\n全部通过' : '\n失败 ' + failures + ' 项')
process.exitCode = failures === 0 ? 0 : 1
