# 0024 — 飞书单个超大 grapheme 绕过消息字节上限

> 冻结于 2026-12-08。GitHub #154 用生产 `切片()` 稳定复现：一个组合音标 grapheme 序列化后约 160KB，
> 仍作为单段返回，违反 `单条上限字节=149000`。体例见 `spec/postmortem.md`；本条属提交前清单第 5 条。

## Executive summary

`切片()` 按 grapheme 分片，但只在「当前段 + 下一簇」超限且当前段非空时 flush。一个 grapheme 自身超过上限时，
当前段为空，守卫不触发，超大簇被直接累加并最终作为一段返回。修复是在累加前检查单簇自身的序列化字节，
超限即抛具名错误；同时在 flush 前按完整段复算一次，保证最终发出的每一段都不超过上限。

## Impact

- 影响面：飞书发送所有超长文本路径；组合音标、某些 ZWJ 序列可构造出单簇超限。
- 严重度：中。发送器自己的文档上限被绕过，最终依赖飞书返回 content-too-large；长文本可能先发出部分段后才失败。
- 未波及：普通多字节文本分片、token 缓存、消息端点协议；这些路径判据保持绿。

## Timeline

- 2026-12-07：GitHub #154 报告 `切片()` 对 `'a' + '\u0301'.repeat(80_000)` 返回 1 段约 160KB。 [证据: file packages/plugin-feishu-channel/test/sender.test.ts:95]
- 同日：定位到 `切片()` 只有段间 flush，没有单簇上限守卫。 [证据: file packages/plugin-feishu-channel/src/sender.ts:18]
- 2026-12-08：新增红测；修复为逐簇字节检查 + flush 前整段复算。 [证据: file packages/plugin-feishu-channel/src/sender.ts:24]
- 同日：`send()` 在取 token 前调用切片，单簇超限时零网络请求；plugin-feishu 全套 59/59 通过。 [证据: file spec/im-channels.md:169]
- 同日：对抗复审发现只算内层 `content`，外层 JSON 二次转义会让 74000 个反斜杠的请求体约 296KB；改为按最终 HTTP body 计费并补密集转义判据。 [证据: file packages/plugin-feishu-channel/src/sender.ts:21]

## Root cause

**共因：把「不切坏 grapheme」当成了「单簇一定可发送」。** 分片算法只保证段边界不落在 grapheme 内部，
但没有保证 grapheme 自身能满足传输层的大小约束。当前段为空时，`当前字节 + 字节 > 上限` 的 flush 条件
永远不会成立，于是超大簇被无条件收下。正确形态是双层不变量：单簇先过上限；每个 flush 段再按最终序列化
字节复核。失败必须发生在任何网络请求之前，避免半截消息。

为什么此前没抓到：既有测试用 `'ü'.repeat(80_000)`，每个 grapheme 都是小簇，只证明了「多簇之间会分片」，
没有覆盖「单簇本身超限」。

## Guardrails added

- `切片()` 按**最终 HTTP 请求体**计费：`JSON.stringify({receive_id, msg_type:'text', content: JSON.stringify({text})})`，把外层二次转义算进去。
- 单簇请求体 `> 单条上限字节` ⇒ 抛 `飞书发送错误`；flush 前对完整段再算一次最终 body 字节。
- `send()` 先切片再取 token；不可安全切分时零请求、无半截消息。
- 判据：巨型组合簇 `切片` 抛错；`send()` 不调 fetch；普通超长文本仍分片且 `join` 无损。
- `spec/im-channels.md` 验收第 9 条同步；TODO `U-47` 与本文留档。

## Lessons

1. **分片正确性有两个维度**：边界不能切坏字符，且每段必须满足传输上限；只做前者不够。
2. **空当前段是守卫最容易失效的状态**：所有「当前非空才 flush」的条件都要单独处理“单元素超大”。
3. **显式失败优于发出已知超限请求**：依赖平台 230025 返回既慢又可能造成半截发送。
4. **测试要覆盖单元素极端值**，不能只测大量小元素；后者只证明循环，不证明边界。
5. **“内容大小”不等于“请求体大小”**：外层 JSON 转义、包裹字段都可能让最终请求翻倍，限额必须按真正发出去的字节算。
