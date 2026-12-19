// The scheduler is installed without DSH. Keep the public subset of the pinned
// pi-ai profile explicit here. Contract tests also register it with DSH itself.
import { HttpError } from '../../platform/src/store.mjs'

function check(ok, message) {
  if (!ok) throw new HttpError(400, message)
}
const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const flag = value => typeof value === 'boolean'
const oneOf = (...values) => value => values.includes(value)
const range = (min, max) => value => Number.isFinite(value) && value >= min && value <= max
const nonnegative = value => Number.isSafeInteger(value) && value >= 0
const positive = value => nonnegative(value) && value > 0
const delay = value => positive(value) && value <= 2147483647
// The idle worker protects pending requests for 11 minutes.
export const maxRequestMs = 600000
const requestTimeout = value => positive(value) && value <= maxRequestMs
const label = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 128 && !/[\x00-\x1f\x7f]/.test(value) && value.isWellFormed()
const eachUnique = test => value => Array.isArray(value) && value.length > 0 &&
  value.every(test) && new Set(value).size === value.length
const modalities = eachUnique(oneOf('text', 'image'))
const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const effort = oneOf(...levels)
const fields = (keys, test) => Object.fromEntries(keys.map(key => [key, test]))

function validate(value, schema, scope) {
  check(record(value), scope + '应为对象。')
  for (const [name, item] of Object.entries(value)) {
    check(Object.hasOwn(schema, name), scope + '不支持该参数，请检查字段名称和接口协议。')
    check(schema[name](item), scope + '中的 ' + name + ' 取值无效。')
  }
  return true
}

function template(value) {
  return record(value) && Object.entries(value).every(([key, item]) =>
    label(key) && !['__proto__', 'constructor', 'prototype'].includes(key) &&
    (item === null || typeof item === 'string' || flag(item) || Number.isFinite(item) ||
      (record(item) && Object.hasOwn(item, '$var') && validate(item, {
        $var: oneOf('thinking.enabled', 'thinking.effort', 'thinking.budget'), omitWhenOff: flag,
      }, '思考模板变量'))))
}

// Only fields marked "offer" by the corresponding COMPAT_GATES may be sent.
const compatFields = {
  'openai-completions': {
    ...fields(['supportsStore', 'supportsDeveloperRole', 'supportsReasoningEffort',
      'supportsUsageInStreaming', 'supportsFinishReason', 'requiresToolResultName',
      'requiresAssistantAfterToolResult', 'requiresNonNullAssistantContent',
      'requiresToolsWithToolHistory', 'requiresThinkingAsText', 'requiresReasoningContentOnAssistantMessages',
      'supportsThinkingTokenBudget', 'supportsStrictMode', 'supportsLongCacheRetention'], flag),
    maxTokensField: oneOf('max_tokens', 'max_completion_tokens'),
    thinkingFormat: oneOf('openai', 'deepseek', 'openrouter', 'together', 'baseten', 'zai', 'qwen',
      'chat-template', 'qwen-chat-template', 'string-thinking', 'ant-ling'),
    chatTemplateKwargs: template, chatTemplateArgs: template,
    thinkingTokenBudgetField: oneOf('thinking_token_budget', 'thinking_budget', 'thinking_budget_tokens'),
    vllmPriority: Number.isSafeInteger,
    cacheControlFormat: oneOf('anthropic'),
    promptCacheKeyMode: oneOf('auto', 'enabled', 'disabled'),
  },
  'anthropic-messages': fields(['supportsEagerToolInputStreaming', 'supportsLongCacheRetention',
    'supportsCacheControlOnTools', 'supportsTemperature', 'forceAdaptiveThinking', 'allowEmptySignature',
    'supportsStrictTools', 'supportsMessageThreads', 'supportsMidConvoSystemMessages',
    'supportsMidConvoToolChanges'], flag),
}

function retryPolicy(policy) {
  validate(policy, {
    mode: oneOf('normal', 'always'), maxRetries: nonnegative, retryableCodes: eachUnique(label),
    backoff: value => validate(value, {
      initialDelayMs: delay, maxDelayMs: delay, jitterRatio: range(0, 1),
    }, '重试间隔'),
  }, '重试策略')
  const { initialDelayMs = 500, maxDelayMs = 10000 } = policy.backoff ?? {}
  check(initialDelayMs <= maxDelayMs, '首次重试间隔不能大于最大间隔。')
  check(policy.mode !== 'always' || (policy.maxRetries === undefined && policy.retryableCodes === undefined),
    '持续重试模式不接受次数上限和错误代码列表。')
  return true
}

function reasoningEfforts(values) {
  if (values === false) return true
  validate(values, { off: value => value === null || label(value), ...fields(levels, label) }, '思考档位')
  return Object.keys(values).some(effort)
}

function sampling(value, protocol, compat) {
  const anthropic = protocol === 'anthropic-messages'
  validate(value, {
    temperature: range(0, anthropic ? 1 : 2), top_p: range(0, 1),
    ...anthropic ? {} : {
      frequency_penalty: range(-2, 2), presence_penalty: range(-2, 2),
      repetition_penalty: number => Number.isFinite(number) && number > 0,
    },
  }, '高级生成参数')
  if (anthropic && value.temperature !== undefined) {
    check(compat.supportsTemperature !== false, '当前模型已禁用温度，请清空温度设置。')
    check(value.top_p === undefined, 'Anthropic Messages 的温度和 Top P 请只填写一项。')
  }
}

// Identity, upstream endpoint, headers and credential references are owned by
// the platform. Never accept them through a client-supplied profile fragment.
export function validateCapabilities(protocol, config = {}, models) {
  const compat = value => validate(value, compatFields[protocol], '协议兼容设置')
  validate(config, {
    defaultInput: modalities, defaultContextWindow: positive, defaultMaxTokens: positive,
    reasoning: effort, thinkingBudgets: value => validate(value,
      fields(['minimal', 'low', 'medium', 'high'], nonnegative), '思考预算'),
    cacheRetention: oneOf('none', 'short', 'long'), compat, retryPolicy,
    transport: value => {
      check(value === 'sse', '目前只支持 SSE 传输，不能启用 WebSocket 或自动切换。')
      return true
    },
    timeoutMs: requestTimeout, streamIdleTimeoutMs: requestTimeout,
    ...fields(['requestImagePixelBudget', 'requestImageMaxDimension', 'requestImageMaxBytes',
      'requestImageBudgetCount', 'maxRequestImageBytes', 'maxRequestImages', 'imageOffloadCountQuantum'], positive),
  }, '供应商配置')
  check((config.requestImageBudgetCount ?? 20) <= Math.floor((config.maxRequestImageBytes ?? 20 * 1024 * 1024) / 4),
    '图片总预算不足，每份至少需要 4 字节。')
  check((config.imageOffloadCountQuantum ?? 1) <= (config.maxRequestImages ?? 50),
    '单次移除图片数量不能大于最大图片数。')
  const route = structuredClone(config)
  if (route.retryPolicy) route.retryPolicy.mode ??= 'normal'
  const specs = models.map(({ id, name, contextWindow, maxTokens, prices, ...options }) => {
    check(contextWindow > maxTokens, '上下文长度必须大于最大输出，需为输入和压缩保留空间。')
    validate(options, {
      input: modalities, reasoningEfforts, reasoning: effort, compat, sampling: record,
    }, '模型配置')
    if (options.reasoning !== undefined) {
      check(Object.hasOwn(options.reasoningEfforts || {}, options.reasoning),
        '默认思考强度必须是该模型已开启的档位。')
    }
    if (options.sampling) {
      sampling(options.sampling, protocol, { ...route.compat, ...options.compat })
      if (!Object.keys(options.sampling).length) delete options.sampling
    }
    return { id, name, contextWindow, maxTokens, ...structuredClone(options) }
  })
  return { config: route, models: specs }
}
