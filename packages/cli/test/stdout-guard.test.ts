import { describe, expect, it } from 'vitest'

import { STDOUT_GUARD_MARK, installStdoutGuard, installStdoutQuarantine, isJsonObjectLine } from '../src/stdout-guard.ts'

/**
 * **stdout 卫生守卫的判据**（spec/cli-stdout-guard.md）。
 *
 * 这一层测的是**守卫自己**（真实现），流用极简替身：守卫只依赖 `write` 这一个方法，
 * 替身把它记下来即可 —— 被测对象没有被替身顶掉（真进程那一层在 `stdout-guard-e2e.test.ts`）。
 *
 * ⚠️ 为什么不只测「合法行透传」：本仓自家的两条行**本来就是** JSON，只测那一半的话，
 * 「守卫根本没装」与「守卫装了一切正常」会**同样绿** —— 判据必须能区分这两者
 * （所以下面每一条几乎都同时断言 stdout **和** stderr）。
 */

/** 只实现守卫真正用到的那一个方法。 */
function fakeStream(): {
  stream: { write(chunk: string, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean }
  text: () => string
} {
  const chunks: string[] = []
  return {
    stream: {
      write(chunk: string, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean {
        chunks.push(String(chunk))
        const cb = typeof encoding === 'function' ? encoding : callback
        if (cb) process.nextTick(() => cb())
        return true
      },
    },
    text: () => chunks.join(''),
  }
}

/** 装一个守卫并把三件套（out/err/guard）一起交出来。 */
function mounted() {
  const out = fakeStream()
  const err = fakeStream()
  const guard = installStdoutGuard({ stdout: out.stream, stderr: err.stream })
  return { out, err, guard }
}

describe('isJsonObjectLine：只有 JSON **对象**算合法行', () => {
  it('对象 ⇒ true（两侧空白宽容）；标量 / 数组 / 空 / 非 JSON ⇒ false', () => {
    expect(isJsonObjectLine('{"a":1}')).toBe(true)
    expect(isJsonObjectLine('  {"a":1}\t')).toBe(true)
    // 比上游更严的一格（spec §2）：能 JSON.parse 的标量与数组**不算**合法 NDJSON 行
    expect(isJsonObjectLine('42')).toBe(false)
    expect(isJsonObjectLine('"hi"')).toBe(false)
    expect(isJsonObjectLine('[1,2]')).toBe(false)
    expect(isJsonObjectLine('null')).toBe(false)
    // 空行 parse 不了 ⇒ 非 JSON
    expect(isJsonObjectLine('')).toBe(false)
    expect(isJsonObjectLine('   ')).toBe(false)
    // 半截 JSON 也是非 JSON
    expect(isJsonObjectLine('{"a":')).toBe(false)
    expect(isJsonObjectLine('依赖库日志')).toBe(false)
  })
})

describe('installStdoutQuarantine：整段文档隔离', () => {
  it('★ write 的 callback 必须异步兑现（不能把 SDK 写挂住）', async () => {
    const out = fakeStream()
    const err = fakeStream()
    const guard = installStdoutQuarantine({ stdout: out.stream, stderr: err.stream })
    let 回调 = false
    await new Promise<void>((resolve) => {
      out.stream.write('hello\n', () => {
        回调 = true
        resolve()
      })
    })
    expect(回调).toBe(true)
    expect(out.text(), '隔离期间 stdout 一个字节都不收').toBe('')
    expect(err.text()).toBe(`${STDOUT_GUARD_MARK} hello\n`)
    guard.uninstall()
  })
})

describe('installStdoutGuard：合法行逐字进 stdout，其余改道 stderr 并打标记', () => {
  it('★ 合法 JSON 行**逐字**透传（连换行、标点一个都不动）', () => {
    const { out, err, guard } = mounted()
    out.stream.write('{"a":1,"b":"x"}\n')
    expect(out.text()).toBe('{"a":1,"b":"x"}\n')
    expect(err.text()).toBe('')
    guard.uninstall()
  })

  it('★ 非 JSON 行改道 stderr + `[stdout-guard]` 标记（原文保留、不丢）', () => {
    const { out, err, guard } = mounted()
    out.stream.write('依赖库日志：connected to broker\n')
    expect(out.text(), 'stdout 一个字节都不该收到').toBe('')
    expect(err.text()).toBe(`${STDOUT_GUARD_MARK} 依赖库日志：connected to broker\n`)
    guard.uninstall()
  })

  it('★ 分片缓冲：半行 + 半行仍按**一行**判定（不把合法行误伤成噪声）', () => {
    const { out, err, guard } = mounted()
    out.stream.write('{"a":')
    expect(out.text(), '未成行 ⇒ 先不透传').toBe('')
    expect(err.text(), '未成行 ⇒ 也不算噪声').toBe('')
    out.stream.write('1}\n')
    expect(out.text()).toBe('{"a":1}\n')
    expect(err.text()).toBe('')
    guard.uninstall()
  })

  it('★ 一次 write 含多行：逐行判定、顺序保持（混杂也正确）', () => {
    const { out, err, guard } = mounted()
    out.stream.write('{"a":1}\n噪声一\n{"b":2}\n噪声二\n')
    expect(out.text()).toBe('{"a":1}\n{"b":2}\n')
    expect(err.text()).toBe(`${STDOUT_GUARD_MARK} 噪声一\n${STDOUT_GUARD_MARK} 噪声二\n`)
    guard.uninstall()
  })

  it('★ 尾巴 `flush()`：没换行的残留**不静默吞**（转 stderr 带标记），且幂等', () => {
    const { out, err, guard } = mounted()
    out.stream.write('{"a":1}\n半行残留')
    expect(out.text()).toBe('{"a":1}\n')
    expect(err.text(), 'flush 之前不该动它').toBe('')
    guard.flush()
    expect(err.text()).toBe(`${STDOUT_GUARD_MARK} 半行残留\n`)
    guard.flush() // 幂等：再调不重复输出
    expect(err.text()).toBe(`${STDOUT_GUARD_MARK} 半行残留\n`)
    guard.uninstall()
  })

  it('★ `uninstall()` 把 write 还原成**原来那个函数**，还原后不再判定', () => {
    const out = fakeStream()
    const err = fakeStream()
    const before = out.stream.write
    const guard = installStdoutGuard({ stdout: out.stream, stderr: err.stream })
    expect(out.stream.write, '装上后必须是新函数').not.toBe(before)
    guard.uninstall()
    expect(out.stream.write, '卸载后必须是原来那个').toBe(before)
    out.stream.write('噪声\n') // 已还原 ⇒ 直通 stdout，不再被改道
    expect(out.text()).toBe('噪声\n')
    expect(err.text()).toBe('')
    guard.uninstall() // 幂等：再卸载不抛
    expect(out.stream.write).toBe(before)
  })

  it('空行 / 标量行判非 JSON；CRLF 的合法行不误伤', () => {
    const { out, err, guard } = mounted()
    out.stream.write('\n')
    out.stream.write('42\n')
    out.stream.write('{"a":1}\r\n') // 行尾 \r 由判定处的 trim 吃掉，透传时**原样**带回
    expect(out.text()).toBe('{"a":1}\r\n')
    expect(err.text()).toBe(`${STDOUT_GUARD_MARK} \n${STDOUT_GUARD_MARK} 42\n`)
    guard.uninstall()
  })
})
