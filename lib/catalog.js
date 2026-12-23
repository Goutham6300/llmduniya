const tiktoken = require('tiktoken');
const db = require('../database');

const USD_TO_INR = 96.00;
const OUTPUT_RESERVE_TOKENS = 4096;

function normalizeModel(row) {
  return {
    slug: row.slug,
    label: row.label,
    provider: row.provider,
    upstream_model: row.upstream_model,
    input_usd: Number(row.input_usd),
    output_usd: Number(row.output_usd),
    context_limit: Number(row.context_limit) || 128000,
    base_url: row.base_url || null,
    enabled: row.enabled === true || row.enabled === 't',
    created_at: row.created_at || null
  };
}

const FALLBACK_MODELS = [
  ['gpt-6-astra', 'GPT-6 Astra', 'openai', 'gpt-6-astra', 10, 50, 128000],
  ['gpt-6.1-sol', 'GPT-6.1 Sol', 'openai', 'gpt-6.1-sol', 2, 10, 128000],
  ['gpt-6-luna', 'GPT-6 Luna', 'openai', 'gpt-6-luna', 0.10, 0.50, 128000],
  ['gpt-4o', 'GPT-4o', 'openai', 'gpt-4o', 2.50, 10, 128000],
  ['gpt-4o-mini', 'GPT-4o Mini', 'openai', 'gpt-4o-mini', 0.15, 0.60, 128000],
  ['claude-sonnet-5.5', 'Claude Sonnet 5.5', 'anthropic', 'claude-sonnet-5-5', 2, 10, 200000],
  ['claude-haiku-5.5', 'Claude Haiku 5.5', 'anthropic', 'claude-haiku-5-5', 0.10, 0.50, 100000],
  ['claude-opus-5.5', 'Claude Opus 5.5', 'anthropic', 'claude-opus-5-5', 4, 20, 200000],
  ['deepseek-v4-pro', 'DeepSeek V4 Pro', 'deepseek', 'deepseek-v4-pro', 1.32, 3.96, 64000],
  ['deepseek-flash', 'DeepSeek Flash', 'deepseek', 'deepseek-flash', 0.30, 1.20, 64000],
  ['grok-4.7', 'Grok 4.7', 'grok', 'grok-4.7', 2, 6, 200000],
  ['grok-4.3', 'Grok 4.3', 'grok', 'grok-4.3', 1.25, 2.50, 200000],
  ['grok-build', 'Grok Build', 'grok', 'grok-build-0.1', 1, 2, 200000],
  ['gemini-3.8-flash', 'Gemini 3.8 Flash', 'gemini', 'gemini-3.8-flash', 0.75, 3.75, 128000],
  ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', 'gemini', 'gemini-3.5-flash-lite', 0.30, 2.50, 128000],
  ['gemini-3.1-pro', 'Gemini 3.1 Pro', 'gemini', 'gemini-3.1-pro-preview', 2, 12, 128000],
  ['local-qwen', 'Local Qwen 2.5 (Free)', 'local', 'qwen2.5-coder:7b', 0, 0, 32768]
].map(([slug, label, provider, upstream_model, input_usd, output_usd, context_limit]) => ({
  slug, label, provider, upstream_model, input_usd, output_usd, context_limit, enabled: true
}));

let modelCatalog = FALLBACK_MODELS;

async function refreshModelCatalog() {
  const result = await db.query('SELECT * FROM platform_models ORDER BY provider, label');
  modelCatalog = result.rows.map(normalizeModel);
}

function getEnabledModel(slug) {
  return modelCatalog.find(model => model.slug === slug && model.enabled);
}

function priceFor(slug) {
  const model = modelCatalog.find(entry => entry.slug === slug);
  if (model) return { input: model.input_usd, output: model.output_usd };
  return MODEL_PRICING[slug] || MODEL_PRICING.default;
}

const ALLOWED_MODELS = [
  'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-4o', 'gpt-4o-mini',
  'claude-sonnet-5.5', 'claude-haiku-5.5', 'claude-opus-5.5',
  'deepseek-v4-pro', 'deepseek-flash',
  'grok-4.7', 'grok-4.3', 'grok-build',
  'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-pro',
  'local-qwen'
];
const MODEL_PRICING = {
  'gpt-6-astra': { input: 10.00, output: 50.00 },
  'gpt-6.1-sol': { input: 2.00, output: 10.00 },
  'gpt-6-luna': { input: 0.10, output: 0.50 },
  'gpt-4o': { input: 2.50, output: 10.00 },
  'gpt-4o-mini': { input: 0.15, output: 0.60 },
  'claude-sonnet-5.5': { input: 2.00, output: 10.00 },
  'claude-haiku-5.5': { input: 0.10, output: 0.50 },
  'claude-opus-5.5': { input: 4.00, output: 20.00 },
  'deepseek-v4-pro': { input: 1.32, output: 3.96 },
  'deepseek-flash': { input: 0.30, output: 1.20 },
  'grok-4.7': { input: 2.00, output: 6.00 },
  'grok-4.3': { input: 1.25, output: 2.50 },
  'grok-build': { input: 1.00, output: 2.00 },
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
  'gemini-3.5-flash-lite': { input: 0.30, output: 2.50 },
  'gemini-3.1-pro': { input: 2.00, output: 12.00 },
  'local-qwen': { input: 0.00, output: 0.00 },
  'default': { input: 0.15, output: 0.60 }
};

const CONTEXT_LIMITS = {
  'gpt-6-astra': 128000, 'gpt-6.1-sol': 128000, 'gpt-6-luna': 128000,
  'gpt-4o': 128000, 'gpt-4o-mini': 128000,
  'claude-sonnet-5.5': 200000, 'claude-haiku-5.5': 100000, 'claude-opus-5.5': 200000,
  'deepseek-v4-pro': 64000, 'deepseek-flash': 64000,
  'grok-4.7': 200000, 'grok-4.3': 200000, 'grok-build': 200000,
  'gemini-3.8-flash': 128000, 'gemini-3.5-flash-lite': 128000, 'gemini-3.1-pro': 128000,
  'local-qwen': 32768
};
// Hard caps keep billed USD at the short-context list (Grok/Gemini long-context rates start ~200k).
const CONTEXT_POLICIES = {
  'claude-haiku-5.5': { hardCap: 100000, switchTo: 'Claude Sonnet 5.5' },
  'deepseek-v4-pro': { hardCap: 64000, switchTo: 'a shorter prompt' },
  'deepseek-flash': { hardCap: 64000, switchTo: 'a shorter prompt' },
  'grok-4.7': { hardCap: 200000, switchTo: 'a shorter prompt' },
  'grok-4.3': { hardCap: 200000, switchTo: 'a shorter prompt' },
  'grok-build': { hardCap: 200000, switchTo: 'a shorter prompt' },
  'gemini-3.8-flash': { hardCap: 128000, switchTo: 'a shorter prompt' },
  'gemini-3.5-flash-lite': { hardCap: 128000, switchTo: 'a shorter prompt' },
  'gemini-3.1-pro': { hardCap: 128000, switchTo: 'a shorter prompt' },
  'local-qwen': { hardCap: 32768, switchTo: 'a shorter prompt' }
};
function contextPolicyFor(slug, catalogModel) {
  const extra = CONTEXT_POLICIES[slug] || {};
  const contextLimit = (catalogModel && catalogModel.context_limit) || CONTEXT_LIMITS[slug] || 128000;
  const hardCap = extra.hardCap || contextLimit;
  return {
    contextLimit,
    hardCap,
    safeFactor: extra.safeFactor || 0.65,
    switchTo: extra.switchTo || 'a shorter prompt or another model'
  };
}

let _encoder;
function getEncoder() {
  if (_encoder === undefined) {
    try { _encoder = tiktoken.get_encoding('o200k_base'); } catch (e) { _encoder = null; }
  }
  return _encoder;
}
function countTokens(text, model) {
  text = String(text || '');
  if (String(model).startsWith('gpt')) {
    const enc = getEncoder();
    if (enc) { try { return enc.encode(text).length; } catch (e) { /* fall through */ } }
  }
  return Math.ceil(text.length / 3.5);
}

function inrFor(slug, inputTokens, outputTokens) {
  const p = priceFor(slug);
  return ((inputTokens / 1000000) * p.input + (outputTokens / 1000000) * p.output) * USD_TO_INR * 1.30;
}

function getModelCatalog() {
  return modelCatalog;
}

module.exports = {
  USD_TO_INR,
  OUTPUT_RESERVE_TOKENS,
  FALLBACK_MODELS,
  ALLOWED_MODELS,
  MODEL_PRICING,
  CONTEXT_LIMITS,
  CONTEXT_POLICIES,
  normalizeModel,
  refreshModelCatalog,
  getEnabledModel,
  getModelCatalog,
  priceFor,
  contextPolicyFor,
  countTokens,
  inrFor
};

