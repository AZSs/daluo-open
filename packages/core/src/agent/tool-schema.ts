/**
 * tool.parameters（OpenAI JSON schema）→ zod 校验器（spec/tools.md 校验收敛）。
 * parameters 是唯一来源（喂 LLM + dispatch 校验同源，无双写）。
 * 支持 JSON schema 子集：object + properties（string/number/boolean）+ required。
 * 宽松语义：非 required 多余 key 放行（LLM 可能多传）、未知 type 容错为 unknown。
 */
import { z } from 'zod'

/** 把单个 JSON schema property 转 zod（不支持的类型 → unknown，宽松）。
 *  支持数值约束 minimum/maximum（自审补：原只校验 type，bash timeoutMs minimum:100 不 enforce）。 */
function propertyToZod(prop: Record<string, unknown>): z.ZodType {
  switch (prop.type) {
    case 'string':
      return z.string()
    case 'number': {
      let schema = z.number()
      if (typeof prop.minimum === 'number') schema = schema.min(prop.minimum)
      if (typeof prop.maximum === 'number') schema = schema.max(prop.maximum)
      return schema
    }
    case 'boolean':
      return z.boolean()
    default:
      return z.unknown()
  }
}

/** 从 OpenAI tool.parameters（object schema）生成 zod 对象校验器。 */
export function parametersToZod(parameters: Record<string, unknown>): z.ZodObject<Record<string, z.ZodType>> {
  const properties = (parameters.properties ?? {}) as Record<string, Record<string, unknown>>
  const required = (parameters.required ?? []) as string[]

  const shape: Record<string, z.ZodType> = {}
  for (const [key, prop] of Object.entries(properties)) {
    shape[key] = required.includes(key)
      ? propertyToZod(prop)
      : propertyToZod(prop).optional()
  }
  // 宽松：passthrough 保留非 schema 键（装配注入字段如 sandbox，spec/sandbox.md）——原 strip 会丢
  return z.object(shape).passthrough()
}
