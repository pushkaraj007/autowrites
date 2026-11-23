import type { GoogleGenAI } from '@google/genai';
import type { ModelAvailabilityStatus } from '../../src/types.ts';
import { billingGuard, BillingGuardBlockedError } from '../billingGuard.ts';

export interface ConfiguredGeminiModels {
  flashLite: string;
  hydrogen: string;
  embed: string;
}

export function getConfiguredGeminiModels(): ConfiguredGeminiModels {
  return {
    flashLite: (process.env.GEMINI_FLASH_LITE_MODEL || 'gemini-3.1-flash-lite').trim(),
    hydrogen: (process.env.GEMINI_HYDROGEN_MODEL || 'gemini-4-hydrogen').trim(),
    embed: (process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-2').trim(),
  };
}

let cachedAvailability: ModelAvailabilityStatus | null = null;

export function getCachedModelAvailability(): ModelAvailabilityStatus {
  if (cachedAvailability) return cachedAvailability;
  const configured = getConfiguredGeminiModels();
  return {
    checkedAt: null,
    configured,
    availability: {
      flashLite: null,
      hydrogen: null,
      embed: null,
    },
    warnings: [],
  };
}

function normalizeModelName(name: string): string {
  return name.replace(/^models\//i, '').trim().toLowerCase();
}

/**
 * Called at server startup (non-blocking) to verify configured model IDs exist
 * in the active Gemini project via ai.models.list(). Surfaces warnings in the UI
 * if a configured model is unavailable instead of failing silently.
 */
export async function checkConfiguredModelsAvailability(
  ai: GoogleGenAI | null,
): Promise<ModelAvailabilityStatus> {
  const configured = getConfiguredGeminiModels();
  const checkedAt = new Date().toISOString();

  if (!ai) {
    cachedAvailability = {
      checkedAt,
      configured,
      availability: { flashLite: null, hydrogen: null, embed: null },
      warnings: ['GEMINI_API_KEY is not configured — model availability check skipped.'],
    };
    return cachedAvailability;
  }

  try {
    const pager = await ai.models.list({ config: { pageSize: 100 } });
    const availableNames = new Set<string>();
    let count = 0;
    for await (const model of pager) {
      if (model?.name) {
        availableNames.add(normalizeModelName(model.name));
      }
      count += 1;
      if (count >= 250) break;
    }

    const hasMatch = (target: string): boolean => {
      const norm = normalizeModelName(target);
      if (availableNames.has(norm)) return true;
      for (const candidate of availableNames) {
        if (candidate === norm || candidate.startsWith(`${norm}-`) || norm.startsWith(`${candidate}-`)) {
          return true;
        }
      }
      return false;
    };

    const flashLiteOk = hasMatch(configured.flashLite);
    const hydrogenOk = hasMatch(configured.hydrogen);
    const embedOk = hasMatch(configured.embed);

    const warnings: string[] = [];
    if (!flashLiteOk) {
      warnings.push(
        `Configured Flash-Lite model "${configured.flashLite}" was not listed by models.list(). Verify GEMINI_FLASH_LITE_MODEL.`,
      );
    }
    if (!hydrogenOk) {
      warnings.push(
        `Configured Hydrogen model "${configured.hydrogen}" was not listed by models.list(). Fallback to "${configured.flashLite}" will be used on errors.`,
      );
    }
    if (!embedOk) {
      warnings.push(
        `Configured Embedding model "${configured.embed}" was not listed by models.list(). Verify GEMINI_EMBED_MODEL.`,
      );
    }

    cachedAvailability = {
      checkedAt,
      configured,
      availability: {
        flashLite: flashLiteOk,
        hydrogen: hydrogenOk,
        embed: embedOk,
      },
      warnings,
    };
    return cachedAvailability;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || 'unknown error');
    cachedAvailability = {
      checkedAt,
      configured,
      availability: { flashLite: null, hydrogen: null, embed: null },
      warnings: [`Startup models.list() check failed: ${msg.slice(0, 160)}`],
    };
    return cachedAvailability;
  }
}

export function isGeminiRateLimitError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  const status = (err as { status?: number })?.status;
  return (
    status === 429 ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a Gemini generateContent call with:
 * - BillingGuard per-model & RPM checks
 * - Exponential backoff + jitter on 429 RESOURCE_EXHAUSTED
 * - Automatic Hydrogen -> Flash-Lite fallback on 429 or model-unavailable error
 */
export async function generateWithBackoffAndFallback(params: {
  ai: GoogleGenAI;
  endpoint: string;
  preferredModel: string;
  fallbackModel?: string;
  contents: string;
  config?: Record<string, unknown>;
  wantsGrounding?: boolean;
  maxRetries?: number;
  baseDelayMs?: number;
}): Promise<{
  response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>;
  modelUsed: string;
  fallbackNotice?: string;
}> {
  const models = getConfiguredGeminiModels();
  const primary = params.preferredModel || models.flashLite;
  const fallback =
    params.fallbackModel && params.fallbackModel !== primary
      ? params.fallbackModel
      : primary === models.flashLite
        ? models.hydrogen
        : models.flashLite;
  const maxRetries = Math.max(0, Math.min(3, params.maxRetries ?? 2));
  const baseDelayMs = Math.max(50, params.baseDelayMs ?? 350);

  const attemptCall = async (model: string, config?: Record<string, unknown>) => {
    const hasTools = Boolean(config && 'tools' in config && config.tools);
    billingGuard.assertGeminiAllowed({
      endpoint: params.endpoint,
      model,
      wantsGrounding: Boolean(params.wantsGrounding && hasTools),
    });
    const res = await params.ai.models.generateContent({
      model,
      contents: params.contents,
      config: config as never,
    });
    billingGuard.recordGeminiUsage({
      endpoint: params.endpoint,
      model,
      grounded: Boolean(params.wantsGrounding && hasTools),
      usageMetadata: res.usageMetadata,
      fallbackPromptChars: params.contents.length,
      fallbackOutputChars: (res.text || '').length,
    });
    return res;
  };

  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await attemptCall(primary, params.config);
      return { response, modelUsed: primary };
    } catch (err) {
      if (err instanceof BillingGuardBlockedError) {
        // If one model's daily cap is hit but the alternate free-tier model is available, fall back seamlessly
        if (primary !== fallback && err.code === 'MODEL_CAP_REACHED') {
          const response = await attemptCall(fallback, params.config);
          return {
            response,
            modelUsed: fallback,
            fallbackNotice: `${primary} daily cap reached — automatically fell back to ${fallback}.`,
          };
        }
        throw err;
      }

      lastErr = err;
      const errText = String(err instanceof Error ? err.message : err).toLowerCase();
      const status = (err as { status?: number })?.status;
      const is429 = isGeminiRateLimitError(err);
      const isNotFound =
        status === 404 ||
        errText.includes('not found') ||
        errText.includes('is not supported for generatecontent');
      const isConfigReject =
        status === 400 &&
        (errText.includes('thinking') ||
          errText.includes('google_search') ||
          errText.includes('search') ||
          errText.includes('tool') ||
          errText.includes('invalid argument'));

      // If thinkingConfig or tools caused a 400 rejection on this model, retry cleanly without them
      if (isConfigReject && params.config) {
        const strippedConfig = { ...params.config };
        if (errText.includes('thinking') && 'thinkingConfig' in strippedConfig) {
          delete strippedConfig.thinkingConfig;
        } else if ('tools' in strippedConfig) {
          delete strippedConfig.tools;
        } else if ('thinkingConfig' in strippedConfig) {
          delete strippedConfig.thinkingConfig;
        }
        try {
          const response = await attemptCall(primary, strippedConfig);
          return {
            response,
            modelUsed: primary,
            fallbackNotice:
              'tools' in params.config && !('tools' in strippedConfig)
                ? 'Answered without external tool grounding due to model constraint.'
                : undefined,
          };
        } catch (retryErr) {
          lastErr = retryErr;
        }
      }

      if (isNotFound && primary !== fallback) {
        const fallbackConfig = params.config ? { ...params.config } : undefined;
        if (fallbackConfig && 'tools' in fallbackConfig && 'thinkingConfig' in fallbackConfig) {
          delete fallbackConfig.thinkingConfig;
        }
        try {
          const response = await attemptCall(fallback, fallbackConfig);
          return {
            response,
            modelUsed: fallback,
            fallbackNotice: `${primary} unavailable — fell back to ${fallback}.`,
          };
        } catch (fallbackErr) {
          const fbErrText = String(fallbackErr instanceof Error ? fallbackErr.message : fallbackErr).toLowerCase();
          if (
            fallbackConfig &&
            (fbErrText.includes('tool') ||
              fbErrText.includes('thinking') ||
              fbErrText.includes('invalid argument') ||
              fbErrText.includes('not supported'))
          ) {
            delete fallbackConfig.tools;
            delete fallbackConfig.thinkingConfig;
            try {
              const retryRes = await attemptCall(fallback, fallbackConfig);
              return {
                response: retryRes,
                modelUsed: fallback,
                fallbackNotice: `${primary} unavailable — fell back to ${fallback} (un-grounded).`,
              };
            } catch {
              // keep original fallbackErr
            }
          }
          lastErr = fallbackErr;
        }
      }

      const isTransient = is429 || status === 503 || status === 500;
      if (isTransient && attempt < maxRetries) {
        const jitter = Math.round(Math.random() * 250) + 200;
        await sleep(baseDelayMs * Math.pow(2, attempt) + jitter);
        continue;
      }

      // If search tool caused high-demand 503 or 429 on primary, retry ungrounded before failing
      if (isTransient && params.config && 'tools' in params.config) {
        const ungroundedConfig = { ...params.config };
        delete ungroundedConfig.tools;
        try {
          const response = await attemptCall(primary, ungroundedConfig);
          return {
            response,
            modelUsed: primary,
            fallbackNotice: 'Answered without external search grounding due to temporary search tool capacity.',
          };
        } catch {
          // continue to fallback
        }
      }

      if (isTransient && primary !== fallback) {
        const fallbackConfig = params.config ? { ...params.config } : undefined;
        if (fallbackConfig && 'tools' in fallbackConfig) {
          delete fallbackConfig.tools;
        }
        if (fallbackConfig && 'thinkingConfig' in fallbackConfig) {
          delete fallbackConfig.thinkingConfig;
        }
        try {
          const response = await attemptCall(fallback, fallbackConfig);
          return {
            response,
            modelUsed: fallback,
            fallbackNotice: is429
              ? `${primary} hit rate limit — automatically fell back to ${fallback}.`
              : `${primary} temporarily unavailable — automatically fell back to ${fallback}.`,
          };
        } catch (fallbackErr) {
          lastErr = fallbackErr;
        }
      }

      throw lastErr;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Gemini generation failed.');
}
