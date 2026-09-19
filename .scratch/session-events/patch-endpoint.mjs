// 把 /sessions/labels 端点插到 `/sessions/archive` 那条**之后**。
// 为什么要脚本：那个多路径处理器在文件里有**三份**（各自内部按 pathname 分流），
// 直接拿 body 当锚点会匹配到三处；这里先定位 `path: '/sessions/archive',`，再找它那条的结尾。
import { readFileSync, writeFileSync } from 'node:fs'

const p = 'packages/server/src/server.ts'
const s = readFileSync(p, 'utf8')
if (s.includes("path: '/sessions/labels',")) {
  console.log('已经插过了，跳过')
  process.exit(0)
}
const 起 = s.indexOf("      path: '/sessions/archive',")
if (起 < 0) throw new Error('找不到 /sessions/archive 那条')
// 那条的结尾：从起往后的第一个「条目收尾」（` },\n`）——这个仓是 CRLF，必须容忍 `\r`
const 匹配 = /\r?\n {4}\},\r?\n/.exec(s.slice(起))
if (匹配 === null) throw new Error('找不到该条目结尾')
const 插入点 = 起 + 匹配.index + 匹配[0].length

const 条目 = `    /**
     * **会话标签**（R25 决策；spec/session-events.md）：给"这次 run 关联哪个业务实体"这类**关联标识**
     * 一个去处，而**不给事件词表开注册口子**。写进日志（\`session/labels\` 事件，走唯一真相那条路），
     * 但 \`fold\` 对它显式 no-op ⇒ **不进决策链**；读它走 \`/sessions\` 返回里的 \`labels\`（独立投影）。
     *
     * 三道闸与 \`/sessions/archive\` 同款（凡写日志的端点都该有）：400 形状不对 / 404 没这个会话 /
     * 409 正在跑（日志归那一轮写）。
     */
    {
      method: 'POST',
      path: '/sessions/labels',
      auth: 'any',
      run: async (request) => {
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; labels?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        if (typeof req.labels !== 'object' || req.labels === null || Array.isArray(req.labels)) {
          return json(400, { error: 'labels 要是对象（字符串字典；{} 表示清空）', code: 'bad-request' })
        }
        const labels: Record<string, string> = {}
        for (const [k, v] of Object.entries(req.labels as Record<string, unknown>)) {
          if (typeof v !== 'string') return json(400, { error: \`标签值必须是字符串：\${k}\`, code: 'bad-request' })
          labels[k] = v
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(activeRoot), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: \`会话文件不存在：\${req.session}\`, code: 'not-found' })
        const 外部队列写者 = runningOf(file) || runningLogs.has(file) || channels.has(file) ? undefined : liveWriterPid(file)
        if (runningOf(file) || runningLogs.has(file) || channels.has(file) || 外部队列写者 !== undefined) {
          const why = 外部队列写者 === undefined ? '该会话正在跑' : writerBusyMessage(外部队列写者)
          return json(409, { error: \`\${why}：等这一轮结束再改它（日志归它写）\`, code: 'busy' })
        }
        try {
          const log = await EventLog.restore(file, { onTruncated: () => undefined })
          await setLabels(log, labels)
          return json(200, { session: req.session, labels }, NOSNIFF)
        } catch (error) {
          if (error instanceof SessionLabelError) return json(400, { error: error.message, code: 'bad-request' })
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
`
writeFileSync(p, s.slice(0, 插入点) + 条目 + s.slice(插入点))
console.log('已插入 /sessions/labels（插在 /sessions/archive 之后）')
