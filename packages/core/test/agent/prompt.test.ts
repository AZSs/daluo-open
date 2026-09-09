import { describe, expect, it } from 'vitest'

import { AGENT_SYSTEM_PROMPT, MEMORY_PROMPT } from '../../src/agent/request-step.ts'
import { readFileTool, writeFileTool, editTool, grepTool, globTool, bashTool } from '../../src/agent/tools/index.ts'

/** 提示词审计（演进块）：系统指引/工具 description 是否包含引导模型的关键约束——防 shell 裸干、预算续读、文件门、绝对路径。 */

describe('AGENT_SYSTEM_PROMPT（工具偏好 + 新机制行为引导）', () => {
  it('工具选择偏好：明确 read/edit/write/glob/grep 专用，禁 sed/cat 裸干', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('定位文件用 glob')
    expect(AGENT_SYSTEM_PROMPT).toContain('搜代码内容用 grep')
    expect(AGENT_SYSTEM_PROMPT).toContain('读文件用 read_file')
    expect(AGENT_SYSTEM_PROMPT).toContain('不要 cat/head/tail/sed 代替')
    expect(AGENT_SYSTEM_PROMPT).toContain('不要 sed -i/awk 代替')
    expect(AGENT_SYSTEM_PROMPT).toContain('bash 用于执行命令/运行测试/验证')
  })

  it('结果预算与文件门引导：stub 续读、内容未变、文件已变化重读、绝对路径', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('<persisted-output>')
    expect(AGENT_SYSTEM_PROMPT).toContain('用 read_file 读该路径获取完整输出')
    expect(AGENT_SYSTEM_PROMPT).toContain('「内容未变」')
    expect(AGENT_SYSTEM_PROMPT).toContain('先重新 read_file 再操作')
    expect(AGENT_SYSTEM_PROMPT).toContain('path 一律用绝对路径')
    expect(AGENT_SYSTEM_PROMPT).toContain('offset/limit 分段读')
    expect(AGENT_SYSTEM_PROMPT).toContain('小改动优先 edit')
  })

  it('保留执行纪律（真实测试验证）', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('真实测试')
    expect(AGENT_SYSTEM_PROMPT).toContain('不反复盲目重试')
  })
})

describe('MEMORY_PROMPT', () => {
  it('引导 recall 先查 / remember 持久化', () => {
    expect(MEMORY_PROMPT).toContain('recall')
    expect(MEMORY_PROMPT).toContain('remember')
  })
})

describe('工具 description 引导', () => {
  it('文件工具带绝对路径/先读/offset 分段语义', () => {
    expect(readFileTool.description).toContain('绝对路径')
    expect(readFileTool.description).toContain('offset/limit')
    expect(readFileTool.description).toContain('内容未变')
    expect(editTool.description).toContain('绝对路径')
    expect(editTool.description).toContain('先 read_file')
    expect(writeFileTool.description).toContain('绝对路径')
    expect(writeFileTool.description).toContain('须先用 read_file')
  })

  it('搜索/执行工具带截断/上限引导', () => {
    expect(grepTool.description).toContain('head_limit')
    expect(globTool.description).toContain('截断')
    expect(bashTool.description).toContain('在本地 shell 执行命令')
  })
})
