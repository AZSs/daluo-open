/**
 * **遥测的用户级配置**（`D-26`，`spec/observability.md`）：`<configHome>/telemetry.json`。
 * 放在 core：**CLI/TUI 与 server 共用同一份读取/映射**（两处各写一遍必然漂）。
 *
 * 为什么需要它：桌面端双击启动**拿不到 shell 环境变量**。只支持 env 的话，`LANGFUSE_*` 只有
 * 从终端起的 CLI/开发实例能配，用户正在用的 `/Applications/大罗.app` 永远上报不了。
 *
 * 形状（全部字段可选；**环境变量优先**）：
 * ```json
 * { "publicKey": "pk-lf-…", "secretKey": "sk-lf-…", "host": "https://cloud.langfuse.com",
 *   "endpoint": "http://collector:4318/v1/traces", "headers": { "x-api-key": "…" },
 *   "sampleRatio": 0.2, "captureContent": false, "serviceName": "daluo" }
 * ```
 * - `publicKey`+`secretKey` ⇒ Langfuse（host 缺省 cloud）；`endpoint` ⇒ 标准 OTLP；
 * - 读不到/JSON 坏/字段类型不对 ⇒ 返回 `{}`（**fail-soft**：遥测配置坏了不该让应用起不来）；
 * - 文件里有密钥 ⇒ 建议 `chmod 600`（与 `remotes.json` 同一条提醒）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 读 `<configHome>/telemetry.json`，映射成与 `createTelemetryFromEnv` 同一套环境变量。 */
export function telemetryEnvFromFile(configDir: string): Record<string, string | undefined> {
  const file = join(configDir, 'telemetry.json')
  if (!existsSync(file)) return {}
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return {}
  }
  if (typeof raw !== 'object' || raw === null) return {}
  const 记 = raw as Record<string, unknown>
  const 出: Record<string, string | undefined> = {}
  const 串 = (k: string): string | undefined => (typeof 记[k] === 'string' && (记[k] as string).trim() !== '' ? (记[k] as string).trim() : undefined)
  const pk = 串('publicKey')
  const sk = 串('secretKey')
  if (pk !== undefined && sk !== undefined) {
    出.LANGFUSE_PUBLIC_KEY = pk
    出.LANGFUSE_SECRET_KEY = sk
    const host = 串('host')
    if (host !== undefined) 出.LANGFUSE_HOST = host
  }
  const endpoint = 串('endpoint')
  if (endpoint !== undefined) 出.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = endpoint
  const headers = 记.headers
  if (typeof headers === 'object' && headers !== null) {
    const 对: string[] = []
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
      if (typeof v === 'string' && v !== '' && k !== '' && !k.includes(',') && !k.includes('=')) 对.push(`${k}=${v}`)
    }
    if (对.length > 0) 出.OTEL_EXPORTER_OTLP_HEADERS = 对.join(',')
  }
  if (typeof 记.sampleRatio === 'number' && Number.isFinite(记.sampleRatio)) 出.DALUO_OTEL_SAMPLE_RATIO = String(记.sampleRatio)
  if (typeof 记.captureContent === 'boolean') 出.DALUO_OTEL_CAPTURE_CONTENT = 记.captureContent ? '1' : '0'
  const serviceName = 串('serviceName')
  if (serviceName !== undefined) 出.DALUO_OTEL_SERVICE_NAME = serviceName
  return 出
}
