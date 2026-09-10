/**
 * 记忆写入前的敏感信息过滤（对齐 Tianshu memory-scrub，spec/a4-memory.md Phase 5）。
 * auto-capture / consolidation 会把操作信息截取成摘要写入长期记忆，摘要可能顺着工具结果把
 * API key、token、密码、私钥带进来——一旦落进 memory.jsonl 就跨会话长期存在，是泄露风险。
 * 写入前做保守 scrub：命中敏感模式 → 替换为 `***`；若一段文本 scrub 后几乎全是占位符（只剩
 * 密码意义）则判定为「纯敏感」，调用方应丢弃该条（fail-closed）。
 */

const SENSITIVE_PATTERN = new RegExp(
  [
    // OpenAI/Anthropic/Mistral 常见 API key
    String.raw`sk-[A-Za-z0-9_-]{16,}`,
    String.raw`sk-[A-Za-z0-9_-]{12,}`,
    // AWS access key
    String.raw`AKIA[0-9A-Z]{16}`,
    // Bearer token（含 JWT）
    String.raw`Bearer\s+[A-Za-z0-9._~+/=\-]{16,}`,
    // JWT（三段 base64url）
    String.raw`eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}`,
    // 显式赋值的凭据
    String.raw`(api[_-]?key|secret|password|passwd|token|access[_-]?token|auth)\s*[:=]\s*[^\s,;'"<>]{4,}`,
    // 私钥块
    String.raw`-{5}BEGIN (RSA|EC|OPENSSH|PGP|DSA|PRIVATE) KEY-{5}`,
    // 常见环境变量式
    String.raw`(DEEPSEEK|OPENAI|ANTHROPIC|GITHUB|AWS|GITLAB|HUGGINGFACE|HF|AZURE|GOOGLE)[_ ]?(API)?[_ ]?(KEY|SECRET|TOKEN)\s*=\s*\S+`,
  ].join('|'),
  'g',
)

const PLACEHOLDER = '***'

/** 敏感命中判定（是否含任何敏感模式）。 */
export function containsSensitive(text: string): boolean {
  SENSITIVE_PATTERN.lastIndex = 0
  return SENSITIVE_PATTERN.test(text)
}

/**
 * 保守 scrub：把命中的敏感片段替换为 `***`，保留其余文本。
 * 判定「几乎全是敏感」（占位符占比过高且剩余无实质）时返回 null，让调用方丢弃该条（fail-closed）。
 */
export function scrubMemoryText(text: string): string | null {
  const scrubbed = text.replace(SENSITIVE_PATTERN, PLACEHOLDER)
  const placeholderCount = (scrubbed.match(/\*\*\*/g) ?? []).length
  const nonPlaceholder = scrubbed.replace(/\s*\*\*\*\s*/g, '').trim()
  if (placeholderCount >= 2 && nonPlaceholder.length < 12) return null
  return scrubbed
}
