import { DEFAULT_DEMO_NICKNAMES } from './demoFundSchema.ts';
import type { ByokConfig, UserNicknames } from './types.ts';

const NICKNAMES_KEY = 'schemabrief-nicknames-v1';
const BYOK_KEY = 'schemabrief-byok-v1';

export function loadUserNicknames(): UserNicknames {
  try {
    const raw = localStorage.getItem(NICKNAMES_KEY);
    if (!raw) return DEFAULT_DEMO_NICKNAMES;
    const parsed = JSON.parse(raw) as Partial<UserNicknames>;
    return {
      tables: parsed.tables && typeof parsed.tables === 'object' ? parsed.tables : {},
      columns: parsed.columns && typeof parsed.columns === 'object' ? parsed.columns : {},
    };
  } catch {
    return DEFAULT_DEMO_NICKNAMES;
  }
}

export function saveUserNicknames(nicknames: UserNicknames): void {
  try {
    localStorage.setItem(NICKNAMES_KEY, JSON.stringify(nicknames));
  } catch {
    // Ignore storage quota issues
  }
}

export const DEFAULT_BYOK_CONFIG: ByokConfig = {
  provider: 'ollama',
  apiKey: '',
  model: 'qwen2.5-coder:7b',
  ollamaBaseUrl: 'http://localhost:11434',
};

export function loadByokConfig(): ByokConfig {
  try {
    const raw = localStorage.getItem(BYOK_KEY);
    if (!raw) return DEFAULT_BYOK_CONFIG;
    const parsed = JSON.parse(raw) as Partial<ByokConfig>;
    return {
      provider:
        parsed.provider === 'openai' ||
        parsed.provider === 'anthropic' ||
        parsed.provider === 'gemini' ||
        parsed.provider === 'ollama'
          ? parsed.provider
          : 'ollama',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: typeof parsed.model === 'string' ? parsed.model : DEFAULT_BYOK_CONFIG.model,
      ollamaBaseUrl:
        typeof parsed.ollamaBaseUrl === 'string' && parsed.ollamaBaseUrl.trim()
          ? parsed.ollamaBaseUrl
          : 'http://localhost:11434',
    };
  } catch {
    return DEFAULT_BYOK_CONFIG;
  }
}

export function saveByokConfig(cfg: ByokConfig): void {
  try {
    localStorage.setItem(BYOK_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota issues
  }
}
