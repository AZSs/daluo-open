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
    // 各厂商 token 前缀（2026-10-31，上游复盘 Tianshu `fe1bab5b`）——这些形状不带 `=`/`:`，
    // 上面那条「显式赋值」正则看不见它们；漏掉就会跟着工具结果落进长期记忆。
    String.raw`\bgh[pousr]_[A-Za-z0-9]{36,}`, // GitHub（ghp_/gho_/ghu_/ghs_/ghr_）
    String.raw`\bglpat-[A-Za-z0-9_\-]{20,}`, // GitLab PAT
    String.raw`\bhf_[A-Za-z0-9]{30,}`, // HuggingFace
    String.raw`\bxox[baprs]-[A-Za-z0-9\-]{10,}`, // Slack（bot/user/app/refresh/socket）
    String.raw`\b(?:sk|rk)_live_[A-Za-z0-9]{16,}`, // Stripe 活密钥（机密/受限）
    String.raw`\b[0-9]{8,10}:[A-Za-z0-9_\-]{30,}`, // Telegram bot token（长度约束避免误杀 "14:30"）
    String.raw`\bnpm_[A-Za-z0-9]{30,}`, // npm access token
    String.raw`\bpypi-[A-Za-z0-9_\-]{20,}`, // PyPI API token
    // JWT（三段 base64url）
    String.raw`eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}`,
    // 显式赋值的凭据
    String.raw`(api[_-]?key|secret|password|passwd|token|access[_-]?token|auth)\s*[:=]\s*[^\s,;'"<>]{4,}`,
    // 私钥块（2026-10-31 修正：旧正则 `BEGIN (RSA|…) KEY` 对真实 PEM 头**全部不命中**——
    // `BEGIN RSA PRIVATE KEY` 要求 `RSA` 后立刻接 ` KEY`，而实际是 `RSA PRIVATE KEY`；
    // 且即便命中裸 PKCS#8 也只替头行，base64 主体原样落进 memory.jsonl。现在**整块**吞：
    // 从头行到同型 END 尾；没有 END 尾（日志被截断）时退化为只替头行，不吞后文。
    String.raw`-{5}BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-{5}(?:[\s\S]*?-{5}END (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-{5})?`,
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
