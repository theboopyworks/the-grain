// `json` and `summary` formats through any OpenAI-compatible chat endpoint
// (OpenAI, Ollama, vLLM, LM Studio, OpenRouter, ...).
import { config, llmConfigured } from '../config.js';
import { ApiError } from '../errors.js';

async function chat(messages, responseFormat) {
  const body = { model: config.llm.model, messages, temperature: 0 };
  if (responseFormat) body.response_format = responseFormat;
  const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llm.apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const error = new Error(json?.error?.message ?? `LLM endpoint returned HTTP ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return json?.choices?.[0]?.message?.content ?? '';
}

function parseJsonLoose(text) {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  const start = fenced.search(/[[{]/);
  return JSON.parse(start > 0 ? fenced.slice(start) : fenced);
}

export function assertLlmConfigured(formats) {
  if ((formats.has('json') || formats.has('summary')) && !llmConfigured()) {
    throw new ApiError(
      400,
      'LLM_NOT_CONFIGURED',
      'The json and summary formats need an LLM: set OPENAI_API_KEY (optionally OPENAI_BASE_URL / MODEL_NAME) or OLLAMA_BASE_URL.',
    );
  }
}

/** Structured extraction against an optional JSON schema and/or prompt. */
export async function extractJson(markdown, { schema, prompt } = {}) {
  const content = markdown.slice(0, config.llm.maxInputChars);
  const messages = [
    {
      role: 'system',
      content:
        'You extract structured data from web pages. Reply with JSON only. Use null for values not present on the page; never invent data.',
    },
    {
      role: 'user',
      content: `${prompt ? `Instructions: ${prompt}\n\n` : ''}${schema ? `JSON schema:\n${JSON.stringify(schema)}\n\n` : ''}Page (markdown):\n${content}`,
    },
  ];
  const format = schema
    ? { type: 'json_schema', json_schema: { name: 'extraction', schema, strict: false } }
    : { type: 'json_object' };
  let text;
  try {
    text = await chat(messages, format);
  } catch (err) {
    // Older/compatible servers may not support json_schema; retry with plain JSON mode.
    if (err.status !== 400 && err.status !== 422) throw err;
    text = await chat(messages, { type: 'json_object' });
  }
  return parseJsonLoose(text);
}

export async function summarize(markdown) {
  return (
    await chat([
      { role: 'system', content: 'Summarize the web page in 3-6 sentences. Plain prose, no preamble.' },
      { role: 'user', content: markdown.slice(0, config.llm.maxInputChars) },
    ])
  ).trim();
}
