/**
 * LivingChess — Unified JSON LLM Provider Layer
 *
 * Supports:
 *   1. Google Gemini API (gemini-3-flash-preview, gemini-4-helium, gemini-2.5-flash, gemini-3.1-flash-lite, etc.)
 *   2. Local OpenAI-compatible endpoints (Ollama http://localhost:11434/v1, LM Studio http://localhost:1234/v1, llama-server)
 *      — select modelId "local" (or "local:<modelName>") to run fine-tuned Gemma / Qwen / Llama locally at 0 API tokens!
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_KEY_FILE =
  process.env.GEMINI_KEY_FILE ||
  path.join(os.homedir(), 'Documents', 'Gemini_Conversations', 'gemini_key_free.txt');

const DEFAULT_LOCAL_BASE_URL = process.env.LOCAL_LLM_BASE_URL || 'http://localhost:11434/v1';
const DEFAULT_LOCAL_MODEL = process.env.LOCAL_LLM_MODEL || 'gemma3:4b';

const AVAILABLE_MODELS = [
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (~1с, умный дефолт)', thinkingMode: 'level_minimal', provider: 'gemini' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (весёлый и быстрый · платный ключ)', thinkingMode: 'level_minimal', provider: 'gemini' },
  { id: 'gemini-4-helium', label: 'Gemini 4 Helium (#1 Chess Elo ~1862 · работает на бесплатном)', thinkingMode: 'level_low', provider: 'gemini' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (~0.5с, новый 3.5)', thinkingMode: 'none', provider: 'gemini' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (~0.9с, стабильный резерв)', thinkingMode: 'budget_off', provider: 'gemini' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', thinkingMode: 'none', provider: 'gemini' },
  { id: 'local', label: 'Локальная модель (Ollama / LM Studio, 0 токенов)', thinkingMode: 'none', provider: 'local' }
];

function loadDefaultApiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  try {
    if (fs.existsSync(DEFAULT_KEY_FILE)) {
      return fs.readFileSync(DEFAULT_KEY_FILE, 'utf8').trim();
    }
  } catch {
    // Ignore read error
  }
  return '';
}

function buildGeminiGenerationConfig(modelId, maxOutputTokens = 2048, temperature = 0.78) {
  const cfg = {
    responseMimeType: 'application/json',
    temperature,
    maxOutputTokens
  };
  const info = AVAILABLE_MODELS.find((m) => m.id === modelId);
  if (info?.thinkingMode === 'budget_off') {
    cfg.thinkingConfig = { thinkingBudget: 0 };
  } else if (info?.thinkingMode === 'level_low') {
    cfg.thinkingConfig = { thinkingLevel: 'low' };
  } else if (info?.thinkingMode === 'level_minimal') {
    cfg.thinkingConfig = { thinkingLevel: 'minimal' };
  }
  return cfg;
}

function extractJsonObject(rawText) {
  const trimmed = String(rawText || '').trim();
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    // Fallback: locate outermost {...} block for local models that emit chatter around JSON
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(unfenced.slice(start, end + 1));
    }
    throw new Error(`INVALID_JSON_OUTPUT: ${unfenced.slice(0, 140)}`);
  }
}

async function callGeminiJson({
  apiKey,
  model,
  systemInstruction,
  userPrompt,
  timeoutMs = 20000,
  maxOutputTokens = 2048,
  temperature = 0.78
}) {
  const key = (apiKey || '').trim() || loadDefaultApiKey();
  if (!key) {
    throw new Error('NO_API_KEY');
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const payload = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: buildGeminiGenerationConfig(model, maxOutputTokens, temperature)
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const t0 = Date.now();
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP_${res.status}: ${text.slice(0, 220)}`);
    }
    const data = JSON.parse(text);
    const raw = data?.candidates?.[0]?.content?.parts?.find((p) => typeof p.text === 'string')?.text || '';
    const parsed = extractJsonObject(raw);
    return {
      parsed,
      latencyMs: Date.now() - t0,
      modelUsed: model,
      usage: data.usageMetadata || {}
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callLocalOpenAiJson({
  localBaseUrl = DEFAULT_LOCAL_BASE_URL,
  localModel = DEFAULT_LOCAL_MODEL,
  systemInstruction,
  userPrompt,
  timeoutMs = 30000,
  maxOutputTokens = 1024,
  temperature = 0.75
}) {
  const base = String(localBaseUrl || DEFAULT_LOCAL_BASE_URL).replace(/\/+$/, '');
  const endpoint = `${base}/chat/completions`;
  const modelName = String(localModel || DEFAULT_LOCAL_MODEL).trim();

  const payload = {
    model: modelName,
    temperature,
    max_tokens: maxOutputTokens,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: userPrompt }
    ]
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const t0 = Date.now();
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`LOCAL_HTTP_${res.status}: ${text.slice(0, 220)}`);
    }
    const data = JSON.parse(text);
    const raw = data?.choices?.[0]?.message?.content || '';
    const parsed = extractJsonObject(raw);
    return {
      parsed,
      latencyMs: Date.now() - t0,
      modelUsed: `local:${modelName}`,
      usage: { totalTokenCount: data?.usage?.total_tokens || 0 }
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Call either a Local OpenAI-compatible model ("local" / "local:<name>") OR Gemini with fallback chain.
 */
async function callModelJson({
  apiKey,
  model,
  localBaseUrl = DEFAULT_LOCAL_BASE_URL,
  localModel = DEFAULT_LOCAL_MODEL,
  systemInstruction,
  userPrompt,
  maxOutputTokens = 2048,
  temperature = 0.78
}) {
  const chosen = model || 'gemini-3-flash-preview';

  if (chosen === 'local' || chosen.startsWith('local:')) {
    const explicitName = chosen.startsWith('local:') ? chosen.slice(6) : localModel;
    return callLocalOpenAiJson({
      localBaseUrl,
      localModel: explicitName || localModel,
      systemInstruction,
      userPrompt,
      maxOutputTokens,
      temperature
    });
  }

  const chain = [chosen];
  if (chosen !== 'gemini-3-flash-preview') chain.push('gemini-3-flash-preview');
  if (chosen !== 'gemini-2.5-flash') chain.push('gemini-2.5-flash');
  if (chosen !== 'gemini-3.5-flash-lite') chain.push('gemini-3.5-flash-lite');

  let lastErr = null;
  for (const m of chain) {
    try {
      const timeoutMs = m.includes('helium') ? 45000 : 18000;
      return await callGeminiJson({
        apiKey,
        model: m,
        systemInstruction,
        userPrompt,
        timeoutMs,
        maxOutputTokens,
        temperature
      });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('LLM_PROVIDER_FAILED');
}

module.exports = {
  AVAILABLE_MODELS,
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_LOCAL_MODEL,
  loadDefaultApiKey,
  extractJsonObject,
  callGeminiJson,
  callLocalOpenAiJson,
  callModelJson
};
