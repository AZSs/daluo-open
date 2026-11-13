import { describe, expect, it } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import { describeUnexpectedBody } from '../../src/llm/error-classify.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'

/**
 * **HTTP 200 但 body 是业务错误**（`spec/llm-transport.md` 演进4 的实测副产物，2026-11-12）。
 *
 * 被测网关（企业网关常见形态）把「`feature-phase-name` 写错」放在 **200 的 `{code,msg}`** 里；
 * 改前 client 只报「missing choices[0].message」，上游原话整段丢掉 ⇒ 接入方没法自己看出问题出在头上。
 */

const validEnv = {
  DALUO_LLM_BASE_URL: 'https://api.example.com/v1',
  DALUO_LLM_API_KEY: 'sk-test',
  DALUO_LLM_MODEL: 'm1',
}

describe('describeUnexpectedBody（纯函数）', () => {
  it('★ 认三种上游原话形态：msg / message / error.message（只认一种会漏掉一整类网关）', () => {
    expect(describeUnexpectedBody({ code: 400, msg: '验证失败 featurePhaseName 未找到对应配置: probe', result: null }))
      .toBe('（上游原话：验证失败 featurePhaseName 未找到对应配置: probe）')
    expect(describeUnexpectedBody({ message: 'bad header name' })).toBe('（上游原话：bad header name）')
    expect(describeUnexpectedBody({ error: { type: 'invalid_request_error', message: 'messages: expected a sequence' } }))
      .toBe('（上游原话：messages: expected a sequence）')
    // 有的网关的 `code` 本身就是字符串错误码（此时它才是唯一原话）
    expect(describeUnexpectedBody({ code: 'InvalidParameter' })).toBe('（上游原话：InvalidParameter）')
  })

  it('取不到就返回空串——错误消息与改动前逐字一致（不给「无信息也要加括号」的噪声）', () => {
    for (const 空 of [null, undefined, 42, 'oops', [], {}, { code: 400 }, { msg: '   ' }, { error: { message: '' } }]) {
      expect(describeUnexpectedBody(空), JSON.stringify(空)).toBe('')
    }
  })

  it('折行压成一行、超长截到 300（body 可能很大，也可能 echo 回提示词）', () => {
    expect(describeUnexpectedBody({ msg: 'a\n  b' })).toBe('（上游原话：a b）')
    const 长 = describeUnexpectedBody({ msg: 'x'.repeat(1000) })
    expect(长.length).toBe('（上游原话：'.length + 300 + '）'.length)
  })
})

describe('接线：缺 choices 的报错真的带上游原话', () => {
  it('★ 网关回 200 + {code,msg} ⇒ 抛出的消息里能看到网关自己那句话', async () => {
    const 网关错误体 = { code: 400, msg: '验证失败 featurePhaseName 未找到对应配置: probe', result: null }
    const client = new LlmClient(
      loadLlmConfig(validEnv),
      (async () =>
        new Response(JSON.stringify(网关错误体), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    )
    const 错误 = await client.complete([{ role: 'user', content: 'hi' }]).then(
      () => '没抛',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
    expect(错误).toContain('missing choices[0].message')
    // 变异「忘了拼上去」会把这一句变回光秃秃的 missing choices —— 这条必须红
    expect(错误, '上游原话必须出现在消息里').toContain('featurePhaseName 未找到对应配置: probe')
  })

  it('body 完全取不到原话时，消息与改动前逐字一致（不新增噪声）', async () => {
    const client = new LlmClient(
      loadLlmConfig(validEnv),
      (async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    )
    const 错误 = await client.complete([{ role: 'user', content: 'hi' }]).then(
      () => '没抛',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
    expect(错误).toBe('LLM response missing choices[0].message')
  })
})
