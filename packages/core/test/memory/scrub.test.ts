import { describe, expect, it } from 'vitest'

import { containsSensitive, scrubMemoryText } from '../../src/memory/scrub.ts'

/**
 * 记忆写入前的 secret 脱敏（spec/a4-memory.md Phase 5）。
 *
 * 2026-10-31 补强（上游复盘 Tianshu `1b6d7967`/`fe1bab5b`）：**私钥必须整块替换**。
 * 旧正则 `BEGIN (RSA|EC|OPENSSH|PGP|DSA|PRIVATE) KEY` 对真实 PEM 头**全部不命中**
 * （`BEGIN RSA PRIVATE KEY` 需要 `RSA` 后立刻接 ` KEY`，而实际是 `RSA PRIVATE KEY`），
 * 且即便命中裸 PKCS#8 也只替头行、base64 主体原样落盘。这组判据钉住两半：
 * ①五种真实头都命中 ②命中时主体一并被替掉。
 */

const RSA_KEY = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEowIBAAKCAQEA7V0mXv3Zq1Q2w3e4r5t6y7u8i9o0p',
  'AsDfGhJkLzXcVbNm1234567890qwertyuiopasdfghjklzxcvbn',
  '-----END RSA PRIVATE KEY-----',
].join('\n')

function stripAll(text: string): string {
  return text.replace(/\*\*\*/g, '')
}

describe('scrubMemoryText：PEM 私钥整块替换', () => {
  it.each([
    ['RSA', '-----BEGIN RSA PRIVATE KEY-----', '-----END RSA PRIVATE KEY-----'],
    ['EC', '-----BEGIN EC PRIVATE KEY-----', '-----END EC PRIVATE KEY-----'],
    ['OPENSSH', '-----BEGIN OPENSSH PRIVATE KEY-----', '-----END OPENSSH PRIVATE KEY-----'],
    ['DSA', '-----BEGIN DSA PRIVATE KEY-----', '-----END DSA PRIVATE KEY-----'],
    ['PGP', '-----BEGIN PGP PRIVATE KEY BLOCK-----', '-----END PGP PRIVATE KEY BLOCK-----'],
    ['PKCS#8', '-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----'],
  ])('%s 头：头行与主体 base64 一起被替换（不能只替头行）', (_名, begin, end) => {
    const text = `用户让我看这个文件：\n${begin}\nMIIEowIBAAKCAQEA${'A'.repeat(80)}\n${end}\n就这些。`
    const scrubbed = scrubMemoryText(text)
    expect(scrubbed).not.toBeNull()
    const body = scrubbed!
    // 头行没了
    expect(body).not.toContain(begin)
    // 主体 base64 也没了（旧实现只替头行，这条会红）
    expect(stripAll(body)).not.toContain('MIIEowIBAAKCAQEA')
    // 上下文正文保留（不是整条丢弃）
    expect(body).toContain('用户让我看这个文件')
    expect(body).toContain('就这些')
  })

  it('只有 BEGIN 头、没有 END 尾（被截断的日志）⇒ 退化为只替头行，不吞掉后文', () => {
    const text = `粘贴了一段：\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA${'B'.repeat(40)}\n后面的正文还在。`
    const scrubbed = scrubMemoryText(text)
    expect(scrubbed).not.toBeNull()
    const body = scrubbed!
    expect(body).not.toContain('-----BEGIN RSA PRIVATE KEY-----')
    // 头被替掉后，正文必须还在（不能因为没 END 就把后面全吞掉）
    expect(body).toContain('后面的正文还在。')
  })

  it('普通文本不误杀（不含头/不含 token 形状）', () => {
    const text = '会议记录：决定「先做计划模式，再做技能，最后做多根 workspace」。'
    expect(scrubMemoryText(text)).toBe(text)
    expect(containsSensitive(text)).toBe(false)
  })
})

describe('scrubMemoryText：8 类 token 前缀（Tianshu fe1bab5b）', () => {
  it.each([
    ['GitHub', `ghp_${'a'.repeat(36)}`],
    ['GitLab', `glpat-${'b'.repeat(20)}`],
    ['HuggingFace', `hf_${'c'.repeat(30)}`],
    ['Slack', `xoxb-${'d'.repeat(12)}`],
    ['Stripe', `sk_live_${'e'.repeat(20)}`],
    ['Telegram', `123456789:${'f'.repeat(35)}`],
    ['npm', `npm_${'g'.repeat(30)}`],
    ['PyPI', `pypi-${'h'.repeat(24)}`],
  ])('%s token 被打码', (_名, token) => {
    const scrubbed = scrubMemoryText(`导出了 key：${token}，后面是正文。`)
    expect(scrubbed).not.toBeNull()
    expect(scrubbed!).not.toContain(token)
    expect(scrubbed!).toContain('***')
    expect(scrubbed!).toContain('后面是正文')
  })
})

describe('scrubMemoryText：纯敏感 fail-closed（既有判据不许回退）', () => {
  it('两条 secret + 几乎没有正文 ⇒ 返回 null（调用方丢弃该条）', () => {
    // 两条互不粘连的赋值（ASCII `;` 分隔），剩余正文 < 12 字符 ⇒ 整条无信息量，丢弃
    const text = `token=abcd1234; password=hunter2`
    expect(scrubMemoryText(text)).toBeNull()
  })

  it('一条 secret + 足够正文 ⇒ 不丢弃，只打码', () => {
    const text = `部署手册：先 export GITHUB_TOKEN=${'i'.repeat(40)}，然后 npm run build 验证构建通过。`
    const scrubbed = scrubMemoryText(text)
    expect(scrubbed).not.toBeNull()
    expect(scrubbed!).toContain('部署手册')
    expect(scrubbed!).not.toContain('i'.repeat(40))
  })
})
