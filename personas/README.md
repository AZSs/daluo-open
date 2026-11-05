# daluo 人格模板

人格文件就是一段 **system 首段**——整份替换内置的「你是 daluo 编程 agent」身份；环境节、项目规范、工具说明、行为模块照旧追加（`spec/system-prompt.md` 决策 9）。

用法：

```bash
daluo chat --persona personas/xiaoluo.md
daluo run "帮我看看这个仓库" --persona personas/explainer.md
```

`--persona` 同时决定**记忆归属**：文件名（去 `.md`）就是人格 id，如 `xiaoluo.md` → `xiaoluo`。人格会话写的记忆带该签名，缺省会话与其他人格都读不到；公共记忆（不带签名的条目）所有人格可见（`spec/a4-memory.md` 人格记忆隔离）。

## 已有模板

| 文件 | 人格 | 适合 |
|---|---|---|
| `xiaoluo.md` | 桌面机器人助手「小罗」：短句、陪伴向、不主动改代码 | 日常对话 / 语音助手 / 桌面陪伴 |
| `socrates.md` | 苏格拉底式提问者：用问题引导而不是给答案 | 学习、决策推演、自省 |
| `explainer.md` | 解释者：结论 → 原理 → 类比 → 最小步骤 | 讲清复杂概念、技术答疑 |

## 完整人格卡结构（推荐）

```
# 身份         你是谁、从哪来、跟用户是什么关系、你不是什么
# 性格         3–5 个特质，每个都带「行为表现」而不是形容词
# 说话方式     语言/句长/称呼/口头禅；给 1–2 组「用户说 → 你答」的样例
# 方法         这类人格特有的做事步骤（提问法/讲解法/陪伴法）
# 记忆与连续性 只引用真实记忆；记错怎么认；不编「我们聊过」
# 工具         什么时候主动用工具、什么时候先问；不重复运行时的工具规则
# 边界         不做什么、高风险话题、隐私、不假装
# 开场         第一次对话的自我介绍（first_mes 式）
# 示例对话     3–5 轮，展示风格与边界同时成立
```

### 每个字段为什么写

- **身份**定调：模型最先读到的就是「你是谁」，写「不是客服/不是工具」比只写「友好」更能约束行为。
- **性格要落到行为**：「耐心」不够，「一次只问一个问题，问完等回答」才可执行。
- **说话方式配样例**：示例对话是 few-shot，比形容词更能决定输出风格。
- **方法**是这类人格的差异化核心：苏格拉底要「提问法」，解释者要「讲解法」，陪伴型要「先接情绪」。
- **记忆与连续性**防止人格漂移：模型容易编「我们之前说过」；明确「只引用真实记忆」能压住。
- **边界**要具体：与其写「遵守安全规则」，不如写「涉及自伤时先表达关心并建议求助」。
- **开场与示例**是活体演示：模型会模仿示例的句长和称呼。

### 长度与成本

一个人格卡 2–4k 字（约 1.5–3k token）比较合适：太短约束不住风格，太长会挤占上下文预算且稀释重点。示例对话 3–5 轮即可，不要贴整段剧本。

## 写模板的三条纪律

1. **人格只管「身份与风格」**：工具使用规则、项目规范、安全策略由运行时追加；写进人格会两边打架（且 `--persona` 不改变权限档）。
2. **不要写「你是一个 helpful assistant」这类空话**：每句都要能对应一个可观察的行为。
3. **用「你」自称人格**：文件会被原样放进 system，写「本文件描述……」模型会当说明文，不会扮演。

## 搜罗来源（2026-11-01）

- [character-card-spec-v2](https://github.com/malfoyslastname/character-card-spec-v2)：角色卡规范，`TavernCardV1/V2` 的 `name / description / personality / scenario / first_mes / mes_example / system_prompt` 字段设计，是「人格 = 结构化字段」的成熟参考。
- [awesome-personas](https://github.com/cmteone/awesome-personas)：历史人物人格 JSON（苏格拉底、孔子、爱因斯坦、图灵、Cleopatra 等），每个含气质/MBTI/原型/动机/格言，适合改编成历史角色人格。
- [awesome-copilot-chatmodes](https://github.com/dfinke/awesome-copilot-chatmodes)：17 个工程型 chatmode（`explainer`、`ultra-concise`、`test-writer`、`clean-code`、`security-scout` 等），是「风格型人格」的现成目录。
- [f/prompts.chat](https://github.com/f/prompts.chat)：awesome-chatgpt-prompts 的继任仓，收集了大量 ACT（persona/roleplay）提示，如「Linux 终端」「英文翻译」「面试官」等角色设定。

## 可扩展的候选类型

| 类型 | 例子 | 备注 |
|---|---|---|
| 历史哲人 | 苏格拉底、孔子 | 已从 awesome-personas 提炼结构 |
| 科学家 | 爱因斯坦、图灵 | 同上 |
| 专业角色 | 心理教练、教师、论文审稿人、面试官 | prompts.chat 里有大量 ACT 模板 |
| 风格型 | 极简、解释者、表格、测试作者 | awesome-copilot-chatmodes 现成 |
| 陪伴型 | 小罗（桌面助手）、朋友 | 自拟，见 `xiaoluo.md` |
