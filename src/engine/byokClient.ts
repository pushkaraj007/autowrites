import type { ByokConfig } from './types.ts';

function extractSqlFromLlmResponse(raw: string): string {
  const fenced = raw.match(/```(?:sql)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  return raw.trim();
}

export async function generateSqlViaByok(
  config: ByokConfig,
  compiledBrief: string,
): Promise<{ sql: string; model: string }> {
  const systemInstruction =
    'You are a Staff Data Engineer. Follow the SCHEMA PLAN strictly. Output ONLY one read-only SELECT (or WITH CTE) SQL query inside a ```sql``` block. Zero prose.';

  if (config.provider === 'ollama') {
    const base = (config.ollamaBaseUrl || 'http://localhost:11434').replace(/\/+$/, '');
    const model = config.model.trim() || 'qwen2.5-coder:7b';
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: compiledBrief },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`Ollama error (${res.status}). Ensure Ollama is running with OLLAMA_ORIGINS="*" enabled.`);
    }
    const data = (await res.json()) as { message?: { content?: string } };
    const text = data.message?.content || '';
    return { sql: extractSqlFromLlmResponse(text), model };
  }

  const key = config.apiKey.trim();
  if (!key) {
    throw new Error(`Enter your ${config.provider.toUpperCase()} API key first (stored locally in your browser only).`);
  }

  if (config.provider === 'openai') {
    const model = config.model.trim() || 'gpt-4o-mini';
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: compiledBrief },
        ],
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `OpenAI API returned HTTP ${res.status}.`);
    }
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return { sql: extractSqlFromLlmResponse(data.choices?.[0]?.message?.content || ''), model };
  }

  if (config.provider === 'anthropic') {
    const model = config.model.trim() || 'claude-3-5-sonnet-latest';
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        system: systemInstruction,
        messages: [{ role: 'user', content: compiledBrief }],
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `Anthropic API returned HTTP ${res.status}.`);
    }
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    return { sql: extractSqlFromLlmResponse(data.content?.[0]?.text || ''), model };
  }

  // Google Gemini direct browser call (BYOK only — never touches our server)
  const model = config.model.trim() || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: 'user', parts: [{ text: compiledBrief }] }],
      generationConfig: { temperature: 0.1 },
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Gemini API returned HTTP ${res.status}.`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return {
    sql: extractSqlFromLlmResponse(data.candidates?.[0]?.content?.parts?.[0]?.text || ''),
    model,
  };
}
