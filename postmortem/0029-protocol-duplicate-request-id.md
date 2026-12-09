# 0029 — protocol 重复请求 ID 覆盖在途 carrier 工作

> 冻结于 2026-12-08。GitHub #149 用真实 `attachFramedCarrier()` + 永不 resolve 的 fetch 稳定复现：
> 同 ID 两帧请求 ⇒ 两次 fetch，但 close 只 abort 第二个，首个永久悬挂。体例见 `spec/postmortem.md`。

## Executive summary

`跑一次()` 对每个 request 都直接 `在飞.set(id, 项)`。同 ID 第二帧覆盖第一帧的 map 条目，使首个 fetch
失去唯一取消路径；`close()` 只遍历到第二项。两个请求都完成时还会发出同 ID 的两套响应帧，客户端无法
把它们对应到具体请求。修复是拒绝在途重复 ID：先 abort 首请求、再回一次 `fail(duplicate-id)`，不启动第二个 fetch；所有清理点按条目身份守卫，只删除自己那一项；所有出站帧先校验「未取消且 map 仍是自己」；请求完成后允许复用 ID。

## Impact

- 影响面：所有走 framed carrier 的协议客户端；错误重发/并发复用 id 时会泄漏请求并制造歧义响应。
- 严重度：高。泄漏的 fetch 及其资源不会随 close 释放；重复响应帧会让客户端状态机错配。
- 未波及：正常唯一 id 的请求/流式/cancel/close 路径；判据全部保持绿。

## Timeline

- 2026-12-07：GitHub #149 报告同 ID 两请求 ⇒ calls=2、close 后 aborted=[2]、openFetches=1。 [证据: file packages/protocol/test/client.test.ts:217]
- 同日：定位到 `跑一次()` 无条件 `在飞.set(id, 项)`，且清理无条件 delete。 [证据: file packages/protocol/src/carrier.ts:105]
- 2026-12-08：新增红测；入口拒绝在途重复 ID，清理加身份守卫。 [证据: file packages/protocol/src/carrier.ts:79]
- 同日：补「完成后允许复用同 ID」判据；protocol 全套 35/35，spec 契约同步。 [证据: file spec/framed-transport.md:113]

## Root cause

**共因：用 map 键唯一性假设了请求 ID 永不重复，却没有在执行层强制这个不变量。** 协议只把 id 当关联键，
没有要求客户端永不重用；载体必须自己拒绝在途重复，否则后写覆盖先写，取消与响应归属全部失真。
正确形态是：在途 id 唯一；重复明确 fail；完成后释放 id 供复用；清理必须比较条目身份。

为什么此前没抓到：既有判据都是客户端自动生成唯一 id 的正常路径，没有直接注入重复 id 帧。

## Guardrails added

- `跑一次()` 入口检测在途同 ID：先 `abort` 首请求并 cancel 其 reader，再回一次 `fail(duplicate-id)`，不启动第二个 fetch。
- 所有完成/失败清理改 `摘除(id, 项)`，仅当 map 中仍是自己这条才删除。
- 所有出站帧（start/chunk/end/fail 除重复 fail）先校验 `!aborted && 在飞.get(id) === 项`；close 同时 cancel 响应体。
- 判据：同 ID 在途重发 ⇒ 1 次 fetch、首请求立即 abort、只回一次 `fail(duplicate-id)`；完成后同 ID 可复用；cancel→复用后旧迟到帧不污染新请求、close 仍 abort 新请求；流式旧请求遇重复后不再漏 chunk/end。
- `spec/framed-transport.md` 载体契约补 `duplicate-id`；TODO `U-52` 与本文留档。

## Lessons

1. **关联键的唯一性必须显式强制**：协议允许 id 不代表在途可以重复。
2. **覆盖 map 前先问旧值怎么办**：没有取消/拒绝策略的覆盖等于资源泄漏。
3. **清理和出站都要带身份守卫**：只按 id 删除/发送，会在复用/替换时删掉或污染别人的在途项。
4. **测试要直接注入协议帧**，不能只依赖客户端自动生成的唯一 id。
