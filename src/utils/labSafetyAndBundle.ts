import type {
  FilteredOutItem,
  LabCell,
  LabCellRun,
  LabContextReadiness,
  LabExecutionTier,
  LabExecutionTierOverride,
  LabReproMetadata,
  LabRunRecord,
  LabSession,
  LabStageStep,
  PriorArtLink,
  ProblemCandidate,
  ProblemRubric,
  ProblemSourcePlatform,
  ProblemStackTag,
  ReproBundle,
  ReproBundleFile,
  SafetyScanFinding,
  SafetyScanReport,
  VerifiedProblemSource,
} from '../types.ts';

// =========================================================================
// 1. EDITABLE DOMAIN PRESETS (OPEN CUSTOM TOPICS SUPPORTED)
// =========================================================================
export const DEFAULT_TRACKED_GITHUB_REPOS: string[] = [
  'langchain-ai/langchain',
  'langchain-ai/langgraph',
  'run-llama/llama_index',
  'duckdb/duckdb',
  'pgvector/pgvector',
  'chroma-core/chroma',
  'qdrant/qdrant',
];

export const DEFAULT_STACKOVERFLOW_TAGS: string[] = [
  'rag',
  'text-to-sql',
  'pdf-extraction',
  'pii',
  'duckdb',
  'llm',
];

export interface DomainPreset {
  id: string;
  label: string;
  queryHint: string;
  defaultLibraries: string[];
}

export const DOMAIN_PRESETS: DomainPreset[] = [
  {
    id: 'pdf-documents',
    label: 'PDF & Document Parsing',
    queryHint: 'PDF table extraction OCR layout parsing chunking',
    defaultLibraries: ['pymupdf', 'pdfplumber', 'pypdf'],
  },
  {
    id: 'pii-log-redaction',
    label: 'PII & Log Sanitization',
    queryHint: 'redact PII sensitive company logs before LLM masking',
    defaultLibraries: ['presidio-analyzer', 'spacy', 'regex'],
  },
  {
    id: 'rag-hybrid-search',
    label: 'RAG & Hybrid Search',
    queryHint: 'hybrid BM25 vector retrieval recall reranking chunking',
    defaultLibraries: ['rank-bm25', 'faiss-cpu', 'numpy'],
  },
  {
    id: 'text-to-sql',
    label: 'Text-to-SQL & Analytics',
    queryHint: 'text to SQL schema linking DuckDB Postgres hallucination evaluation',
    defaultLibraries: ['duckdb', 'sqlglot', 'pandas'],
  },
  {
    id: 'structured-agents',
    label: 'Structured Output & Agents',
    queryHint: 'reliable JSON tool calling agent state recovery evaluation',
    defaultLibraries: ['pydantic', 'jsonschema'],
  },
  {
    id: 'evals-benchmarks',
    label: 'Evals & Hallucination Testing',
    queryHint: 'LLM evaluation faithfulness grounding regression benchmark',
    defaultLibraries: ['scikit-learn', 'numpy', 'pandas'],
  },
  {
    id: 'multimodal-ocr',
    label: 'Audio / OCR / Multimodal',
    queryHint: 'multimodal document OCR transcription layout extraction',
    defaultLibraries: ['pytesseract', 'Pillow', 'pdf2image'],
  },
  {
    id: 'inference-quantization',
    label: 'Inference & Quantization',
    queryHint: 'vLLM quantization KV cache latency throughput GPU benchmark',
    defaultLibraries: ['torch', 'transformers'],
  },
];

export const ALL_STACK_TAGS: Array<{ id: ProblemStackTag; label: string }> = DOMAIN_PRESETS.map(
  (p) => ({ id: p.id, label: p.label }),
);

export const DEFAULT_REPRO_METADATA: LabReproMetadata = {
  hardware: 'GitHub Actions Ubuntu CPU (2-core) / Google Colab T4 GPU',
  runtime: 'Python 3.11',
  pythonVersion: '3.11',
  packages: [],
  datasetSource: 'Synthetic reproducible benchmark (fixed seed = 42)',
  databaseSource: 'None (in-memory / DuckDB)',
  randomSeed: '42',
};

// =========================================================================
// 2. ANONYMIZATION & SSRF-SAFE PUBLIC URL VALIDATION
// =========================================================================
export function anonymizeText(input: string): string {
  if (!input) return '';
  return input
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[redacted-email]')
    .replace(/(^|[\s([{"'])u\/[A-Za-z0-9_-]{2,32}\b/gi, '$1a developer')
    .replace(/(^|[\s([{"'])@[A-Za-z0-9_-]{2,32}\b/g, '$1[user]')
    .replace(
      /\b(?:posted by|authored by|asked by|reported by)\s+[A-Za-z0-9_.-]{2,40}\b/gi,
      'reported in a public thread',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSafePublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes('.')) return false;
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost') ||
      host === 'metadata.google.internal'
    ) {
      return false;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      return false;
    }
    if (host.startsWith('[') || host.includes(':')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// =========================================================================
// 3. LAYER-1 DETERMINISTIC BUG / INSTALL NOISE FILTER (WITH RULE REASONS)
// =========================================================================
const BUG_NOISE_LABELS = new Set([
  'bug',
  'regression',
  'dependencies',
  'dependency',
  'chore',
  'typo',
  'duplicate',
  'wontfix',
  'stale',
  'invalid',
  'build',
  'ci',
  'packaging',
  'installation',
  'install',
]);

const BUG_NOISE_KEYWORD_RULES: Array<{ rule: string; pattern: RegExp }> = [
  { rule: 'keyword:ModuleNotFoundError/ImportError', pattern: /\b(ModuleNotFoundError|ImportError|No module named)\b/i },
  { rule: 'keyword:pip/conda-install-failure', pattern: /\b(pip install|conda install|poetry add|wheel build|failed building wheel|docker build fails?)\b/i },
  { rule: 'keyword:runtime-exception-trace', pattern: /\b(AttributeError|TypeError|KeyError|NameError|SyntaxError|Segmentation fault|NullPointerException)\b/i },
  { rule: 'keyword:version-or-provider-compat', pattern: /\b(version mismatch|deprecated in|breaking change in v?\d|compatibility across providers|langchain[_-]?core|pydantic v[12] conflict)\b/i },
  { rule: 'keyword:auth-http-401-403', pattern: /\b(HTTP\s*401|HTTP\s*403|401 Unauthorized|403 Forbidden|invalid api key|CORS error)\b/i },
  { rule: 'keyword:os-specific-setup-bug', pattern: /\b(on Windows 1[01]|M1 Mac install|Apple Silicon wheel|WSL2 install|CUDA driver version)\b/i },
  { rule: 'keyword:release-or-changelog', pattern: /^\s*(Release v?\d|Bump |chore\(|fix\(|docs\(|ci\()|\b(release notes|changelog|what'?s new in v?\d)\b/i },
  { rule: 'keyword:public-announcement-or-launch', pattern: /^\s*(Show HN:|Launch HN:|Introducing\b|Announcing\b|We'?re excited to\b|Meet\s+[A-Z])|\b(now generally available|press release|general availability|officially launches|announces new)\b/i },
  { rule: 'keyword:funding-or-pr-news', pattern: /\b(raises \$\d|series [a-d]\b|seed round|acquired by|acquisition of|is hiring|who is hiring|weekly digest|monthly newsletter|podcast episode)\b/i },
];

export interface FilterableRawSignal {
  id: string;
  platform: ProblemSourcePlatform;
  title: string;
  url: string;
  labels?: string[];
  tags?: string[];
}

export function checkBugNoiseRule(item: FilterableRawSignal): string | null {
  const labels = (item.labels || []).map((l) => l.toLowerCase().trim());
  for (const label of labels) {
    if (BUG_NOISE_LABELS.has(label)) {
      return `label:${label}`;
    }
    if (/^(bug|type:bug|kind\/bug|regression|area:packaging|dependencies)/i.test(label)) {
      return `label:${label}`;
    }
  }
  const title = item.title || '';
  for (const r of BUG_NOISE_KEYWORD_RULES) {
    if (r.pattern.test(title)) {
      return r.rule;
    }
  }
  return null;
}

export function filterOutBugReportNoise<T extends FilterableRawSignal>(items: T[]): {
  kept: T[];
  filteredOut: FilteredOutItem[];
} {
  const kept: T[] = [];
  const filteredOut: FilteredOutItem[] = [];

  for (const item of items) {
    const rule = checkBugNoiseRule(item);
    if (rule) {
      filteredOut.push({
        id: item.id,
        platform: item.platform,
        title: anonymizeText(item.title).slice(0, 180),
        url: item.url,
        rule,
        layer: 'rule',
      });
    } else {
      kept.push(item);
    }
  }
  return { kept, filteredOut };
}

// =========================================================================
// 4. DETERMINISTIC LINK-MATCHES-PROBLEM GUARD (BLOCKS FAISS -> DUCKDB!)
// =========================================================================
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'using', 'how', 'why',
  'what', 'when', 'where', 'best', 'way', 'without', 'over', 'under', 'than', 'more',
  'less', 'high', 'low', 'fast', 'slow', 'data', 'model', 'models', 'system', 'systems',
  'production', 'issue', 'problem', 'solution', 'benchmark', 'evaluate', 'evaluation',
  'improve', 'improving', 'reduce', 'reducing', 'handling', 'handle', 'large', 'scale',
  'real', 'time', 'query', 'queries', 'text', 'file', 'files', 'python', 'code', 'api',
  'open', 'source', 'tool', 'tools', 'library', 'framework', 'performance', 'latency',
  'accuracy', 'error', 'errors', 'failed', 'failure', 'pipeline', 'workflow', 'custom',
]);

// High-specificity tech entities: if a source explicitly names a conflicting flagship tool
// that does NOT appear in the problem card, require strong non-conflicting overlap.
const DISTINCT_TECH_ENTITIES = [
  'faiss', 'duckdb', 'pgvector', 'qdrant', 'chroma', 'chromadb', 'milvus', 'weaviate',
  'pinecone', 'lancedb', 'sqlite', 'postgres', 'postgresql', 'clickhouse', 'snowflake',
  'langchain', 'langgraph', 'llamaindex', 'vllm', 'ollama', 'triton', 'pytorch', 'torch',
  'tensorflow', 'whisper', 'presidio', 'spacy', 'pymupdf', 'pdfplumber', 'docling',
  'unstructured', 'tesseract', 'ragas', 'deepeval', 'dspy', 'bm25', 'elasticsearch',
  'opensearch', 'redis', 'kafka', 'spark', 'polars', 'pandas', 'fastapi', 'kubernetes',
];

function tokenizeMeaningful(text: string): Set<string> {
  const raw = (text || '')
    .toLowerCase()
    .replace(/https?:\/\/[^/\s]+/g, ' ')
    .replace(/[^a-z0-9+#-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  return new Set(raw);
}

function extractDistinctEntities(text: string): Set<string> {
  const lower = (text || '').toLowerCase();
  const found = new Set<string>();
  for (const ent of DISTINCT_TECH_ENTITIES) {
    const re = new RegExp(`(^|[^a-z0-9])${ent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
    if (re.test(lower)) found.add(ent);
  }
  return found;
}

export function doesSourceMatchProblem(
  problemTitle: string,
  problemSummary: string,
  source: Pick<VerifiedProblemSource, 'title' | 'url' | 'repo' | 'apiExcerpt'>,
): boolean {
  const problemText = `${problemTitle} ${problemSummary}`;
  const sourceText = `${source.title} ${source.repo || ''} ${source.url} ${source.apiExcerpt || ''}`;

  const problemEntities = extractDistinctEntities(problemText);
  const sourceEntities = extractDistinctEntities(sourceText);

  // If the source belongs to a specific GitHub repo whose flagship entity is NOT mentioned in the problem,
  // and the problem mentions a DIFFERENT flagship entity, reject the mismatch (e.g. FAISS card + duckdb/duckdb).
  if (problemEntities.size > 0 && sourceEntities.size > 0) {
    const sharedEntities = Array.from(problemEntities).filter((e) => sourceEntities.has(e));
    if (sharedEntities.length > 0) return true;

    // Distinct conflicting tool ecosystems (e.g. problem is FAISS, source repo is duckdb/duckdb)
    const repoEntities = extractDistinctEntities(source.repo || source.url);
    if (repoEntities.size > 0) {
      const repoMatchesProblem = Array.from(repoEntities).some((e) => problemEntities.has(e));
      if (!repoMatchesProblem) return false;
    }
  }

  const pTokens = tokenizeMeaningful(problemText);
  const sTokens = tokenizeMeaningful(`${source.title} ${source.repo || ''} ${source.apiExcerpt || ''}`);

  let overlap = 0;
  for (const tok of sTokens) {
    if (pTokens.has(tok)) overlap += 1;
  }

  // Require at least 2 overlapping meaningful tokens, OR 1 exact domain token if source title is short
  if (overlap >= 2) return true;
  if (overlap === 1 && sTokens.size <= 5 && problemEntities.size === 0) return true;

  // Also check simple prefix stem overlap (e.g. redact/redaction, extract/extraction, chunk/chunking)
  let stemOverlap = 0;
  for (const pt of pTokens) {
    if (pt.length < 5) continue;
    const stem = pt.slice(0, 5);
    for (const st of sTokens) {
      if (st.length >= 5 && st.startsWith(stem)) {
        stemOverlap += 1;
        break;
      }
    }
  }
  return stemOverlap >= 2;
}

export function verifyLinksMatchProblem(
  problemTitle: string,
  problemSummary: string,
  sources: VerifiedProblemSource[],
): VerifiedProblemSource[] {
  return sources.filter((src) => doesSourceMatchProblem(problemTitle, problemSummary, src));
}

// =========================================================================
// 5. EXECUTION TIER CLASSIFIER (CPU -> GITHUB ACTIONS, GPU/INTERACTIVE -> COLAB)
// =========================================================================
const GPU_OR_HEAVY_PATTERNS = [
  /\b(torch|pytorch|cuda|gpu|t4|a100|h100|vram|bitsandbytes|bnb|unsloth|peft|lora|qlora|fine[- ]?tun|finetun)\b/i,
  /\b(transformers|huggingface|vllm|tensorrt|sglang|triton|flash[- ]?attn|sentence[- ]?transformers)\b/i,
  /\b(faiss[- ]?gpu|whisper|faster[- ]?whisper|easyocr|paddleocr|docling|surya|marker[- ]?pdf|llama\.cpp|gguf|ollama)\b/i,
  /\b(diffusion|stable[- ]?diffusion|clip|vision[- ]?language|vlm|multimodal model|local llm|7b|8b|13b|70b)\b/i,
];

const CPU_ACTIONS_PATTERNS = [
  /\b(pdf|pymupdf|fitz|pdfplumber|pypdf|pdfminer|camelot|tabula|ocr|pytesseract|docx|markdown parsing|table extraction)\b/i,
  /\b(pii|redact|redaction|anonymiz|sanitiz|masking|presidio|spacy|ner|company logs|log scrubbing|audit log|gdpr|hipaa)\b/i,
  /\b(text[- ]?to[- ]?sql|nl2sql|sqlglot|schema linking|sql eval|spider|bird[- ]?sql|postgres|pgvector|sqlite|duckdb eval)\b/i,
  /\b(bm25|rank[- ]?bm25|faiss[- ]?cpu|chunking|hybrid search|rerank|eval harness|benchmark suite|pytest|cli|regex|json schema|pydantic)\b/i,
  /\b(langchain|langgraph|llamaindex|mcp|tool calling|structured output|rate limit|caching|deduplication|etl|parquet)\b/i,
];

const BROWSER_QUICK_PATTERNS = [
  /\b(pyodide|duckdb[- ]?wasm|sql query|in[- ]?memory sql|pure python|numpy|pandas|scipy|statistics|algorithm|math|formula|ab test|a\/b test|simulation)\b/i,
];

export interface ExecutionClassification {
  tier: LabExecutionTier;
  reason: string;
  suggestedLibraries: string[];
}

export function classifyLabExecutionTier(input: {
  title?: string;
  problemText?: string;
  libraries?: string[];
  code?: string;
  interactiveFileWork?: boolean;
}): ExecutionClassification {
  const combined = [
    input.title || '',
    input.problemText || '',
    (input.libraries || []).join(' '),
    input.code || '',
  ].join(' ');

  const suggested = new Set<string>(
    (input.libraries || []).map((l) => l.trim()).filter(Boolean),
  );

  // Infer domain-specific libraries when not explicitly supplied
  if (/\bpdf|table extraction|layout\b/i.test(combined)) {
    suggested.add('pymupdf');
    suggested.add('pdfplumber');
  }
  if (/\bpii|redact|sanitiz|log\b/i.test(combined)) {
    suggested.add('presidio-analyzer');
    suggested.add('spacy');
  }
  if (/\btext[- ]?to[- ]?sql|nl2sql|duckdb|sql\b/i.test(combined)) {
    suggested.add('duckdb');
    suggested.add('sqlglot');
  }
  if (/\bbm25|hybrid|retrieval|rag\b/i.test(combined)) {
    suggested.add('rank-bm25');
    suggested.add('numpy');
  }
  if (/\btorch|transformers|vllm|lora|quantiz\b/i.test(combined)) {
    suggested.add('torch');
    suggested.add('transformers');
  }

  // Interactive file uploads always go to Colab
  if (input.interactiveFileWork) {
    return {
      tier: 'colab_heavy',
      reason: 'Interactive file upload/inspection selected — use Google Colab (synthetic or public files only).',
      suggestedLibraries: Array.from(suggested).slice(0, 8),
    };
  }

  // Check GPU / large model workload -> Google Colab
  for (const pat of GPU_OR_HEAVY_PATTERNS) {
    const m = combined.match(pat);
    if (m) {
      return {
        tier: 'colab_heavy',
        reason: `Requires GPU/large-model runtime (${m[0]}) — best run on Google Colab T4/GPU.`,
        suggestedLibraries: Array.from(suggested).slice(0, 8),
      };
    }
  }

  // Default CPU-only native Python work (PDF extraction, PII/log redaction, text-to-SQL evals, regex/NER on CPU) -> GitHub Actions CPU
  for (const pat of CPU_ACTIONS_PATTERNS) {
    const m = combined.match(pat);
    if (m) {
      return {
        tier: 'github_actions_cpu',
        reason: `CPU-only Python workload (${m[0]}) — defaults to automated GitHub Actions CPU runner (no GPU needed).`,
        suggestedLibraries: Array.from(suggested).slice(0, 8),
      };
    }
  }

  // Pure lightweight Python / DuckDB-Wasm sanity checks -> Browser Quick
  for (const pat of BROWSER_QUICK_PATTERNS) {
    const m = combined.match(pat);
    if (m) {
      return {
        tier: 'browser_quick',
        reason: `Lightweight pure-Python / DuckDB-Wasm sanity check (${m[0]}) — runs instantly in browser.`,
        suggestedLibraries: Array.from(suggested).slice(0, 8),
      };
    }
  }

  // Safe default for general Python experiments with external packages: GitHub Actions CPU
  if ((input.libraries && input.libraries.length > 0) || /!pip\s+install/i.test(combined)) {
    return {
      tier: 'github_actions_cpu',
      reason: 'External Python packages detected on CPU — defaults to GitHub Actions CPU runner.',
      suggestedLibraries: Array.from(suggested).slice(0, 8),
    };
  }

  return {
    tier: 'browser_quick',
    reason: 'Lightweight self-contained experiment — runs directly in Browser Quick sandbox.',
    suggestedLibraries: Array.from(suggested).slice(0, 8),
  };
}

export function resolveEffectiveExecutionTier(session: {
  executionTier?: LabExecutionTier;
  executionTierOverride?: LabExecutionTierOverride;
  title?: string;
  businessProblem?: string;
  suggestedLibraries?: string[];
  includeFileUploadHelper?: boolean;
  cells?: LabCell[];
}): ExecutionClassification & { isOverridden: boolean } {
  const auto = classifyLabExecutionTier({
    title: session.title,
    problemText: session.businessProblem,
    libraries: session.suggestedLibraries,
    code: (session.cells || []).map((c) => c.code).join('\n'),
    interactiveFileWork: Boolean(session.includeFileUploadHelper),
  });

  const override = session.executionTierOverride;
  if (
    override === 'github_actions_cpu' ||
    override === 'colab_heavy' ||
    override === 'browser_quick'
  ) {
    const labelMap: Record<LabExecutionTier, string> = {
      github_actions_cpu: 'Manually overridden to GitHub Actions CPU runner.',
      colab_heavy: 'Manually overridden to Google Colab (GPU / interactive files).',
      browser_quick: 'Manually overridden to Browser Quick sandbox.',
    };
    return {
      tier: override,
      reason: labelMap[override],
      suggestedLibraries: auto.suggestedLibraries,
      isOverridden: true,
    };
  }

  return {
    tier: session.executionTier || auto.tier,
    reason: auto.reason,
    suggestedLibraries: auto.suggestedLibraries,
    isOverridden: false,
  };
}

// =========================================================================
// 6. ABSOLUTE 7-DIMENSION RUBRIC SCORING + CODE-COMPUTED METRICS + PRIOR ART
//    (NO FORCED SPREAD — SCORES STAY ABSOLUTE; RANK/PERCENTILE SEPARATE)
// =========================================================================
export const RUBRIC_WEIGHTS_6 = {
  frequencyRecency: 0.2,
  unansweredGap: 0.2,
  measurability: 0.15,
  generalizability: 0.15,
  stackFit: 0.15,
  freeCompute: 0.15,
} as const;

export const RUBRIC_WEIGHTS_7 = {
  frequencyRecency: 0.18,
  unansweredGap: 0.16,
  priorArt: 0.16,
  measurability: 0.14,
  generalizability: 0.14,
  stackFit: 0.12,
  freeCompute: 0.1,
} as const;

// Keep RUBRIC_WEIGHTS export for backward compatibility
export const RUBRIC_WEIGHTS = RUBRIC_WEIGHTS_6;

export function clampDimensionScore(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(5, Math.round(n * 10) / 10));
}

/**
 * Computes absolute 0-100 rubric total (NO forced spread!).
 * Uses 7-dimension weights when `priorArt` is present, or 6-dimension weights for legacy callers.
 */
export function computeWeightedRubricScore(
  rubric: Omit<ProblemRubric, 'totalScore'>,
): number {
  if (rubric.priorArt) {
    const weighted =
      (clampDimensionScore(rubric.frequencyRecency.score) / 5) * 100 * RUBRIC_WEIGHTS_7.frequencyRecency +
      (clampDimensionScore(rubric.unansweredGap.score) / 5) * 100 * RUBRIC_WEIGHTS_7.unansweredGap +
      (clampDimensionScore(rubric.priorArt.score) / 5) * 100 * RUBRIC_WEIGHTS_7.priorArt +
      (clampDimensionScore(rubric.measurability.score) / 5) * 100 * RUBRIC_WEIGHTS_7.measurability +
      (clampDimensionScore(rubric.generalizability.score) / 5) * 100 * RUBRIC_WEIGHTS_7.generalizability +
      (clampDimensionScore(rubric.stackFit.score) / 5) * 100 * RUBRIC_WEIGHTS_7.stackFit +
      (clampDimensionScore(rubric.freeCompute.score) / 5) * 100 * RUBRIC_WEIGHTS_7.freeCompute;
    return Math.max(0, Math.min(100, Math.round(weighted)));
  }

  const weighted =
    (clampDimensionScore(rubric.frequencyRecency.score) / 5) * 100 * RUBRIC_WEIGHTS_6.frequencyRecency +
    (clampDimensionScore(rubric.unansweredGap.score) / 5) * 100 * RUBRIC_WEIGHTS_6.unansweredGap +
    (clampDimensionScore(rubric.measurability.score) / 5) * 100 * RUBRIC_WEIGHTS_6.measurability +
    (clampDimensionScore(rubric.generalizability.score) / 5) * 100 * RUBRIC_WEIGHTS_6.generalizability +
    (clampDimensionScore(rubric.stackFit.score) / 5) * 100 * RUBRIC_WEIGHTS_6.stackFit +
    (clampDimensionScore(rubric.freeCompute.score) / 5) * 100 * RUBRIC_WEIGHTS_6.freeCompute;

  return Math.max(0, Math.min(100, Math.round(weighted)));
}

/**
 * Computes views, reactions, comments, age, and unanswered metrics STRICTLY IN CODE
 * (never delegated to the LLM). Produces wide, honest 0.5–5.0 dynamic range.
 */
export function computeDeterministicMetricsDimensions(
  sources: VerifiedProblemSource[],
  nowMs = Date.now(),
): {
  frequencyRecency: { score: number; rationale: string };
  unansweredGap: { score: number; rationale: string };
  computedInCode: {
    views: number;
    reactions: number;
    comments: number;
    ageDays: number;
    unansweredRatio: number;
  };
} {
  if (sources.length === 0) {
    return {
      frequencyRecency: { score: 1.0, rationale: 'No verified source metrics available.' },
      unansweredGap: { score: 1.0, rationale: 'No verifiable unanswered signal.' },
      computedInCode: { views: 0, reactions: 0, comments: 0, ageDays: 365, unansweredRatio: 0 },
    };
  }

  let totalViews = 0;
  let totalReactions = 0;
  let totalComments = 0;
  let minAgeDays = 9999;
  let unansweredCount = 0;

  for (const s of sources) {
    totalViews += Math.max(0, s.views || 0);
    totalReactions += Math.max(0, s.reactions || 0);
    totalComments += Math.max(0, s.comments || 0);
    const createdMs = s.createdAt ? Date.parse(s.createdAt) : NaN;
    const age = Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 86_400_000) : 180;
    if (age < minAgeDays) minAgeDays = age;

    if (s.platform === 'stackoverflow' || s.platform === 'stackexchange') {
      if (!s.hasAcceptedAnswer && (s.answerCount ?? 0) <= 1) unansweredCount += 1;
    } else if (s.platform === 'github') {
      unansweredCount += 1; // Open GitHub issue/discussion
    } else if (s.platform === 'hackernews' || s.platform === 'arxiv') {
      unansweredCount += 0.65;
    }
  }

  const ageDays = Math.round(minAgeDays === 9999 ? 180 : minAgeDays);
  const unansweredRatio = Number((unansweredCount / sources.length).toFixed(2));

  // Frequency & Recency (0.5 - 5.0): log-scaled engagement + recency + multi-source corroboration
  const recencyPts =
    ageDays <= 14 ? 2.0 : ageDays <= 45 ? 1.6 : ageDays <= 120 ? 1.1 : ageDays <= 365 ? 0.6 : 0.2;
  const engagementMag = Math.log10(1 + totalViews / 40 + totalReactions * 4 + totalComments * 2);
  const engagementPts = Math.min(2.3, engagementMag * 0.95);
  const multiSourcePts = sources.length >= 3 ? 0.7 : sources.length === 2 ? 0.4 : 0;
  const freqScore = clampDimensionScore(Math.max(0.5, recencyPts + engagementPts + multiSourcePts));

  // Unanswered Gap (0.5 - 5.0): penalizes answered questions, rewards unanswered high-demand threads
  const demandBoost =
    totalViews >= 2000 || totalReactions >= 25 || totalComments >= 25
      ? 1.4
      : totalViews >= 400 || totalReactions >= 8 || totalComments >= 8
        ? 0.9
        : totalViews >= 100 || totalReactions >= 2
          ? 0.4
          : 0.1;
  const rawGap = 0.6 + unansweredRatio * 3.0 + demandBoost;
  const gapScore = clampDimensionScore(Math.max(0.5, rawGap));

  const isArxivOnly = sources.every((s) => s.platform === 'arxiv');
  return {
    frequencyRecency: {
      score: freqScore,
      rationale: isArxivOnly
        ? `Research signal (${ageDays}d old, ${sources.length} arXiv paper${sources.length > 1 ? 's' : ''}).`
        : `Computed in code: ${totalViews.toLocaleString()} views, ${totalReactions} reactions, ${totalComments} comments, newest ${ageDays}d ago.`,
    },
    unansweredGap: {
      score: gapScore,
      rationale: isArxivOnly
        ? 'Recent research signal — production tooling gap still unverified.'
        : `Computed in code: ${Math.round(unansweredRatio * 100)}% open/unanswered across ${sources.length} source(s).`,
    },
    computedInCode: {
      views: totalViews,
      reactions: totalReactions,
      comments: totalComments,
      ageDays,
      unansweredRatio,
    },
  };
}

/**
 * Scores Prior Art STRICTLY from retrieved GitHub repos and Stack Overflow accepted answers.
 * High score (4.0–5.0) = weak/absent prior art (real unsolved gap!).
 * Low score (0.5–2.0) = strong established repo (>2k stars) or well-voted accepted answer already solves it.
 */
export function scorePriorArtFromLinks(links: PriorArtLink[]): {
  score: number;
  rationale: string;
} {
  if (!links || links.length === 0) {
    return {
      score: 4.7,
      rationale: 'No established GitHub repo or accepted Stack Overflow solution retrieved — strong greenfield gap.',
    };
  }

  const maxStars = Math.max(
    0,
    ...links.filter((l) => l.platform === 'github_repo').map((l) => l.stars || 0),
  );
  const maxAcceptedScore = Math.max(
    0,
    ...links.filter((l) => l.platform === 'stackoverflow_accepted').map((l) => l.score || 0),
  );
  const acceptedCount = links.filter((l) => l.platform === 'stackoverflow_accepted').length;
  const repoCount = links.filter((l) => l.platform === 'github_repo').length;

  let score = 4.5;
  if (maxStars >= 10_000) score -= 2.8;
  else if (maxStars >= 2_500) score -= 2.1;
  else if (maxStars >= 500) score -= 1.3;
  else if (maxStars >= 100) score -= 0.7;

  if (maxAcceptedScore >= 25 || acceptedCount >= 2) score -= 1.5;
  else if (maxAcceptedScore >= 5 || acceptedCount >= 1) score -= 0.9;
  else if (repoCount >= 3) score -= 0.5;

  const finalScore = clampDimensionScore(Math.max(0.5, score));
  const summaryBits: string[] = [];
  if (repoCount > 0) summaryBits.push(`${repoCount} GitHub repo(s) (top ★${maxStars.toLocaleString()})`);
  if (acceptedCount > 0) summaryBits.push(`${acceptedCount} accepted SO answer(s) (top vote ${maxAcceptedScore})`);

  return {
    score: finalScore,
    rationale: `Evaluated from ${summaryBits.join(' & ')}: ${
      finalScore >= 3.5
        ? 'fragmented or nascent prior art leaves room for a clean reference benchmark.'
        : finalScore >= 2.2
          ? 'partial prior art exists — differentiate via head-to-head benchmarking.'
          : 'mature established solutions already exist — high bar to add novel value.'
    }`,
  };
}

/**
 * Annotates separate rank (#1..#N) and percentile (100 = top) without altering absolute totalScore.
 */
export function annotateRankAndPercentile(problems: ProblemCandidate[]): ProblemCandidate[] {
  const sorted = [...problems].sort((a, b) => b.rubric.totalScore - a.rubric.totalScore);
  const n = sorted.length;
  return sorted.map((p, idx) => {
    const rank = idx + 1;
    const percentile = n <= 1 ? 100 : Math.max(1, Math.round(((n - idx) / n) * 100));
    return {
      ...p,
      rank,
      percentile,
    };
  });
}

export function filterProblemsByMinScore(
  problems: ProblemCandidate[],
  minScore = 50,
): { visible: ProblemCandidate[]; hiddenBelowThreshold: ProblemCandidate[] } {
  const threshold = Math.max(0, Math.min(100, Number(minScore) || 0));
  const visible: ProblemCandidate[] = [];
  const hiddenBelowThreshold: ProblemCandidate[] = [];
  for (const p of problems) {
    if (p.rubric.totalScore >= threshold) visible.push(p);
    else hiddenBelowThreshold.push(p);
  }
  return { visible, hiddenBelowThreshold };
}

export interface RawProblemSignalInput {
  platform: ProblemSourcePlatform;
  title: string;
  createdAt?: string;
  views?: number;
  answerCount?: number;
  hasAcceptedAnswer?: boolean;
  reactions?: number;
  comments?: number;
  tags?: string[];
}

const STACK_KEYWORDS: Record<string, string[]> = {
  'pdf-documents': ['pdf', 'pymupdf', 'pdfplumber', 'table extraction', 'layout', 'ocr', 'document parsing'],
  'pii-log-redaction': ['pii', 'redact', 'sanitiz', 'anonymiz', 'presidio', 'spacy', 'logs', 'sensitive', 'gdpr'],
  'rag-hybrid-search': ['rag', 'retrieval', 'chunk', 'embedding', 'hybrid', 'bm25', 'rerank', 'vector', 'pgvector', 'chroma', 'qdrant', 'faiss'],
  'text-to-sql': ['sql', 'text-to-sql', 'nl2sql', 'nlp to sql', 'schema', 'query generation', 'duckdb', 'postgres', 'sqlite'],
  'structured-agents': ['agent', 'langgraph', 'langchain', 'tool calling', 'function calling', 'mcp', 'workflow', 'structured output', 'json'],
  'evals-benchmarks': ['eval', 'benchmark', 'hallucination', 'grounded', 'ragas', 'recall', 'latency', 'accuracy', 'precision'],
  'inference-quantization': ['vllm', 'quantiz', 'token', 'context window', 'rate limit', 'cache', 'cuda', 'lora'],
};

export function inferStackTagsFromText(text: string, extraTags: string[] = []): ProblemStackTag[] {
  const haystack = `${text} ${extraTags.join(' ')}`.toLowerCase();
  const matched: ProblemStackTag[] = [];
  for (const [tag, keywords] of Object.entries(STACK_KEYWORDS)) {
    if (keywords.some((kw) => haystack.includes(kw))) {
      matched.push(tag);
    }
  }
  if (matched.length > 0) return matched.slice(0, 4);
  const cleanedExtras = extraTags
    .map((t) => t.toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter((t) => t.length >= 2 && t.length <= 28);
  return cleanedExtras.length > 0 ? cleanedExtras.slice(0, 3) : ['ai-engineering'];
}

export function computeDeterministicPreScore(
  item: RawProblemSignalInput,
  nowMs = Date.now(),
): number {
  let score = 0;

  // 1. Recency (0-25 pts)
  const createdMs = item.createdAt ? Date.parse(item.createdAt) : NaN;
  const ageDays = Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 86_400_000) : 60;
  if (ageDays <= 14) score += 25;
  else if (ageDays <= 45) score += 20;
  else if (ageDays <= 120) score += 14;
  else if (ageDays <= 365) score += 8;
  else score += 3;

  // 2. Unanswered / Open Pain Signal (0-35 pts)
  if (item.platform === 'stackoverflow' || item.platform === 'stackexchange') {
    const answers = item.answerCount ?? 0;
    const views = item.views ?? 0;
    if (!item.hasAcceptedAnswer && answers === 0) score += 22;
    else if (!item.hasAcceptedAnswer && answers <= 2) score += 14;
    else score += 3;
    if (views >= 2000) score += 13;
    else if (views >= 500) score += 8;
    else if (views >= 150) score += 4;
  } else if (item.platform === 'github') {
    const reactions = item.reactions ?? 0;
    const comments = item.comments ?? 0;
    score += Math.min(22, 4 + reactions * 1.3);
    score += Math.min(13, comments * 0.9);
  } else if (item.platform === 'hackernews') {
    const comments = item.comments ?? 0;
    const points = item.reactions ?? 0;
    score += Math.min(20, comments * 0.45);
    score += Math.min(15, points * 0.22);
  } else if (item.platform === 'arxiv') {
    score += 14;
  } else {
    score += 10;
  }

  // 3. Domain signal richness (0-20 pts)
  const tags = inferStackTagsFromText(item.title, item.tags || []);
  score += Math.min(20, tags.length * 8);

  // 4. Problem phrasing indicator (0-20 pts)
  const lower = item.title.toLowerCase();
  const painSignals = [
    'how to', 'fail', 'slow', 'timeout', 'inaccurate', 'hallucinat',
    'wrong', 'struggl', 'benchmark', 'memory', 'production',
    'mismatch', 'missing', 'without', 'redact', 'extract', 'evaluate', 'reliable',
  ];
  const painHits = painSignals.filter((s) => lower.includes(s)).length;
  score += Math.min(20, painHits * 7);

  return Math.max(0, Math.min(100, Math.round(score)));
}

// =========================================================================
// 7. PRE-PUSH SAFETY SCANNER (SECRETS, PII, HANDLES, PATHS, BLOBS)
// =========================================================================
interface SafetyRule {
  category: SafetyScanFinding['category'];
  severity: SafetyScanFinding['severity'];
  pattern: RegExp;
  message: string;
}

const SAFETY_RULES: SafetyRule[] = [
  {
    category: 'secret',
    severity: 'critical',
    pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    message: 'Google / Gemini API key detected (AIza...). Remove before pushing.',
  },
  {
    category: 'secret',
    severity: 'critical',
    pattern: /\bsk-(?:proj-|live-|test-)?[0-9A-Za-z_-]{20,}\b/g,
    message: 'Secret API key detected (sk-...). Remove before pushing.',
  },
  {
    category: 'secret',
    severity: 'critical',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{25,}\b|\bgithub_pat_[0-9A-Za-z_]{30,}\b/g,
    message: 'GitHub access token detected. Remove before pushing.',
  },
  {
    category: 'secret',
    severity: 'critical',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    message: 'AWS Access Key ID detected (AKIA...). Remove before pushing.',
  },
  {
    category: 'secret',
    severity: 'critical',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
    message: 'Slack token detected. Remove before pushing.',
  },
  {
    category: 'secret',
    severity: 'critical',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
    message: 'Private cryptographic key block detected. Remove before pushing.',
  },
  {
    category: 'secret',
    severity: 'critical',
    pattern:
      /(?:GEMINI_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_CLIENT_SECRET|GITHUB_TOKEN|API_KEY|SECRET_KEY)\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{14,}["']?/gi,
    message: 'Hardcoded secret assignment detected. Use environment variables instead.',
  },
  {
    category: 'secret',
    severity: 'critical',
    pattern: /\bBearer\s+[A-Za-z0-9._-]{24,}\b/g,
    message: 'Bearer authorization token detected. Remove before pushing.',
  },
  {
    category: 'pii',
    severity: 'warning',
    pattern: /\b[A-Za-z0-9._%+-]+@(?!example\.com\b|users\.noreply\.github\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    message: 'Email address found. Confirm it is intentional or redact before publishing.',
  },
  {
    category: 'local-path',
    severity: 'warning',
    pattern: /(?:\/Users\/[A-Za-z0-9._-]+\/|C:\\Users\\[A-Za-z0-9._-]+\\|\/home\/[A-Za-z0-9._-]+\/)/g,
    message: 'Local machine filesystem path detected. Replace with relative paths for reproducibility.',
  },
  {
    category: 'individual-handle',
    severity: 'warning',
    pattern: /(?:^|\s)(?:u\/[A-Za-z0-9_-]{3,28}|@[A-Za-z0-9_-]{3,28})\b/gm,
    message: 'Possible individual username/handle detected. Link to discussions without naming individuals.',
  },
];

function redactSnippet(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= 16) return '***';
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

export function scanBundleForSafety(files: ReproBundleFile[]): SafetyScanReport {
  const findings: SafetyScanFinding[] = [];
  let idx = 0;

  for (const file of files) {
    const dataUriMatches = file.content.match(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]{120000,}/g);
    if (dataUriMatches && dataUriMatches.length > 0) {
      findings.push({
        id: `find_${++idx}`,
        severity: 'warning',
        category: 'oversized-blob',
        filePath: file.path,
        line: 1,
        message: `Large embedded base64 payload detected (${Math.round(dataUriMatches[0].length / 1024)}KB). Strip notebook outputs for a clean public repo.`,
        snippet: 'data:image/...base64,...',
      });
    }

    const lines = file.content.split('\n');
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const lineText = lines[lineIdx];
      for (const rule of SAFETY_RULES) {
        if (rule.category === 'individual-handle') {
          if (/^\s*@[a-zA-Z_][a-zA-Z0-9_.]*/.test(lineText) && file.path.endsWith('.py')) continue;
          if (/colab\.research\.google\.com|github\.com|shields\.io|@google\/|@types\/|actions\/checkout@|actions\/setup-python@/.test(lineText)) continue;
        }
        rule.pattern.lastIndex = 0;
        const match = rule.pattern.exec(lineText);
        if (match) {
          const matchedVal = match[0];
          const isExplicitPlaceholder =
            /(?:MY_|YOUR_|PLACEHOLDER|REDACTED|REPLACE_ME|XXXX)/i.test(matchedVal) &&
            !/^(?:AIza|sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|-----BEGIN|Bearer\s)/i.test(matchedVal);
          if (isExplicitPlaceholder) continue;

          findings.push({
            id: `find_${++idx}`,
            severity: rule.severity,
            category: rule.category,
            filePath: file.path,
            line: lineIdx + 1,
            message: rule.message,
            snippet: rule.severity === 'critical' ? redactSnippet(matchedVal) : matchedVal.slice(0, 48),
          });
        }
      }
    }
  }

  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;

  return {
    passed: criticalCount === 0,
    criticalCount,
    warningCount,
    findings: findings.slice(0, 50),
    scannedFiles: files.length,
    scannedAt: new Date().toISOString(),
  };
}

// =========================================================================
// 8. MANDATORY NOTEBOOK OUTPUT STRIPPER, COLAB HELPERS & GITHUB ACTIONS YAML
// =========================================================================
export const COLAB_REPRO_HELPER_CELL = `# Reproducibility & Structured Metrics Helper (100% Interactive Colab — No Tunnels/Servers)
import json, platform, sys, subprocess

def log_lab_environment(extra=None):
    gpu = "CPU only"
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        if out:
            gpu = out.splitlines()[0]
    except Exception:
        pass
    env_info = {
        "pythonVersion": platform.python_version(),
        "hardware": f"{gpu} ({platform.machine()})",
        "runtime": "Google Colab" if "google.colab" in sys.modules else platform.platform(),
    }
    if isinstance(extra, dict):
        env_info.update(extra)
    print("[LAB_ENV_JSON]", json.dumps(env_info))
    return env_info

def log_lab_result(metrics: dict):
    """Print structured metrics so the Lab workbench can import only compact numbers."""
    print("[LAB_RESULT_JSON]", json.dumps(metrics))

log_lab_environment()
`;

export const COLAB_FILE_UPLOAD_HELPER_CELL = `# OPTIONAL FILE UPLOAD HELPER — SYNTHETIC OR PUBLIC FILES ONLY
# WARNING: Never upload confidential company data, customer PII, or credentials.
# Uploaded files stay inside this Colab runtime and are NEVER synced back to the workbench or GitHub.
try:
    from google.colab import files
    print("Synthetic or public files only: select sample PDF/CSV/log files to test in Colab...")
    uploaded = files.upload()
    SAMPLE_FILES = list(uploaded.keys())
    print("Loaded synthetic/public sample files:", SAMPLE_FILES)
except ImportError:
    SAMPLE_FILES = []
    print("Not running inside Google Colab; provide local synthetic sample file paths instead.")
`;

/**
 * Mandatory pre-push output stripper for .ipynb JSON strings.
 * Strips every cell's outputs[] and execution_count so raw stdout/images/PII NEVER leak into GitHub.
 */
export function stripNotebookOutputs(ipynbJson: string): string {
  try {
    const parsed = JSON.parse(ipynbJson) as {
      cells?: Array<Record<string, unknown>>;
      [k: string]: unknown;
    };
    if (!parsed || !Array.isArray(parsed.cells)) return ipynbJson;
    parsed.cells = parsed.cells.map((cell) => {
      if (cell.cell_type === 'code') {
        return {
          ...cell,
          outputs: [],
          execution_count: null,
        };
      }
      return cell;
    });
    return JSON.stringify(parsed, null, 2);
  } catch {
    return ipynbJson;
  }
}

/**
 * Generates a locked-down GitHub Actions CPU Runner workflow:
 * - workflow_dispatch ONLY (no PR/push auto-execution)
 * - timeout-minutes: 10
 * - Pinned action versions (actions/checkout@v4.2.2, actions/setup-python@v5.4.0)
 * - Zero secrets committed in repo
 */
export function buildLabActionsWorkflowYaml(): string {
  return `name: Run Lab CPU Experiment

on:
  workflow_dispatch:
    inputs:
      lab_slug:
        description: "Lab folder slug inside labs/<slug>"
        required: true
        type: string

permissions:
  contents: write

jobs:
  run-cpu-experiment:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - name: Checkout dedicated public lab repo
        uses: actions/checkout@v4.2.2

      - name: Set up Python 3.11
        uses: actions/setup-python@v5.4.0
        with:
          python-version: "3.11"

      - name: Validate lab slug
        run: |
          if ! [[ "\${{ inputs.lab_slug }}" =~ ^[a-z0-9-]+$ ]]; then
            echo "Invalid lab_slug"
            exit 1
          fi

      - name: Install lab dependencies
        run: |
          python -m pip install --upgrade pip
          if [ -f "labs/\${{ inputs.lab_slug }}/requirements.txt" ]; then
            pip install -r "labs/\${{ inputs.lab_slug }}/requirements.txt"
          fi
          pip install pytest

      - name: Run CPU experiment and capture metrics.json + environment.json
        run: |
          cd "labs/\${{ inputs.lab_slug }}"
          python run_experiment.py
          pytest tests/test_solution.py

      - name: Commit updated metrics.json and environment.json
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add "labs/\${{ inputs.lab_slug }}/metrics.json" "labs/\${{ inputs.lab_slug }}/environment.json"
          if ! git diff --cached --quiet; then
            git commit -m "chore(lab): record CPU Actions metrics for \${{ inputs.lab_slug }}"
            git push
          fi
`;
}

function toNotebookLines(source: string): string[] {
  const normalized = (source || '').replace(/\r\n/g, '\n');
  if (!normalized) return [''];
  const lines = normalized.split('\n');
  return lines.map((l, i) => (i < lines.length - 1 ? `${l}\n` : l));
}

export function inferPipPackagesFromCells(cells: LabCell[], explicitPackages: string[] = []): string[] {
  const detected = new Set<string>(explicitPackages.map((p) => p.trim()).filter(Boolean));
  const stdlib = new Set([
    'os', 'sys', 're', 'io', 'json', 'math', 'time', 'random', 'typing', 'pathlib',
    'collections', 'itertools', 'functools', 'statistics', 'sqlite3', 'csv', 'datetime',
    'platform', 'subprocess', 'hashlib', 'urllib', 'dataclasses', 'contextlib', 'unittest',
    'asyncio', 'logging', 'copy', 'heapq', 'bisect', 'decimal', 'fractions', 'tempfile',
    'string', 'textwrap', 'shutil', 'glob', 'uuid', 'base64', 'gzip', 'zipfile',
  ]);
  const importMap: Record<string, string> = {
    sklearn: 'scikit-learn',
    cv2: 'opencv-python',
    PIL: 'Pillow',
    yaml: 'PyYAML',
    bs4: 'beautifulsoup4',
    faiss: 'faiss-cpu',
    rank_bm25: 'rank-bm25',
    sentence_transformers: 'sentence-transformers',
    fitz: 'pymupdf',
    presidio_analyzer: 'presidio-analyzer',
    presidio_anonymizer: 'presidio-anonymizer',
  };

  for (const cell of cells) {
    if (cell.language !== 'python') continue;
    const pipMatches = cell.code.matchAll(/!pip\s+install\s+([^\n]+)/g);
    for (const m of pipMatches) {
      const tokens = m[1].split(/\s+/).filter((t) => t && !t.startsWith('-'));
      for (const t of tokens) detected.add(t.replace(/["']/g, ''));
    }
    const importMatches = cell.code.matchAll(/^\s*(?:from|import)\s+([A-Za-z0-9_]+)/gm);
    for (const m of importMatches) {
      const mod = m[1];
      if (stdlib.has(mod) || mod === 'lab_embed' || mod === 'lab_llm' || mod === 'google') continue;
      detected.add(importMap[mod] || mod);
    }
  }

  return Array.from(detected).sort();
}

export function slugifyLabName(text: string, maxLength = 48): string {
  const cleaned = (text || 'lab-experiment')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return 'lab-experiment';
  if (cleaned.length <= maxLength) return cleaned;

  const slice = cleaned.slice(0, maxLength);
  if (cleaned[maxLength] === '-') {
    return slice.replace(/-+$/g, '') || 'lab-experiment';
  }
  const lastDash = slice.lastIndexOf('-');
  if (lastDash >= Math.min(12, Math.floor(maxLength * 0.4))) {
    return slice.slice(0, lastDash).replace(/-+$/g, '') || 'lab-experiment';
  }
  return slice.replace(/-+$/g, '') || 'lab-experiment';
}

export function buildCleanRepoName(title: string): string {
  const cleanSlug = slugifyLabName(title, 44);
  const full = `lab-${cleanSlug}`;
  return full.slice(0, 52).replace(/-+$/g, '') || 'lab-experiment';
}

export function buildConventionalCommitMessage(session: LabSession): string {
  const slug = slugifyLabName(session.draft?.slug || session.title || 'experiment', 36);
  const isUpdate = Boolean(session.githubSync?.lastPushedAt || session.githubSync?.lastPushedHash);
  const pyCount = (session.cells || []).filter((c) => c.language === 'python').length;
  const sqlCount = (session.cells || []).filter((c) => c.language === 'sql').length;
  const hasBenchmark = (session.cells || []).some((c) => c.code.includes('[LAB_RESULT_JSON]'));
  const hasFailedActions = session.actionsRun?.status === 'failed';

  const prefix = hasFailedActions ? 'fix' : isUpdate ? 'refactor' : 'feat';
  const scope = slug.split('-').slice(0, 3).join('-');
  const detailParts: string[] = [];
  if (hasFailedActions) {
    detailParts.push('repair runner pipeline');
  } else if (isUpdate) {
    detailParts.push('update reproducible notebook & runner');
  } else {
    detailParts.push('add reproducible notebook & CI runner');
  }
  if (pyCount + sqlCount > 0) {
    detailParts.push(`${pyCount + sqlCount} cells`);
  }
  if (hasBenchmark) {
    detailParts.push('benchmark metrics');
  }

  const msg = `${prefix}(${scope}): ${detailParts.join(', ')}`;
  return msg.slice(0, 140);
}

/**
 * Deterministic canonical bundle digest (zero external deps, browser & Node compatible).
 * Ignores volatile timestamps so Push-vs-Run sync stays exact until code/brief/deps change.
 */
export function computeLabBundleHash(
  session: LabSession,
  bundleFiles?: ReproBundleFile[],
): string {
  const packages = inferPipPackagesFromCells(session.cells || [], [
    ...(session.reproMetadata?.packages || []),
    ...(session.suggestedLibraries || []),
  ]);
  const stableFileContent = Array.isArray(bundleFiles)
    ? bundleFiles
        .filter((f) => f.path !== 'metrics.json' && f.path !== 'environment.json')
        .map((f) => `${f.path}:${f.content}`)
    : [];

  const canonical = JSON.stringify({
    slug: slugifyLabName(session.draft?.slug || session.title),
    title: (session.title || '').trim(),
    businessProblem: (session.businessProblem || '').trim(),
    successMetric: (session.successMetric || '').trim(),
    includeFileUploadHelper: Boolean(session.includeFileUploadHelper),
    packages,
    repro: {
      hardware: session.reproMetadata?.hardware || '',
      runtime: session.reproMetadata?.runtime || '',
      pythonVersion: session.reproMetadata?.pythonVersion || '',
      datasetSource: session.reproMetadata?.datasetSource || '',
      databaseSource: session.reproMetadata?.databaseSource || '',
      randomSeed: session.reproMetadata?.randomSeed || '',
    },
    cells: (session.cells || []).map((c) => ({
      id: c.id,
      title: c.title,
      language: c.language,
      runtimeTarget: c.runtimeTarget,
      code: c.code,
    })),
    ...(stableFileContent.length > 0 ? { files: stableFileContent } : {}),
  });

  // Two independent 32-bit FNV-1a-style passes -> 16-char deterministic hex fingerprint
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (ch + i) & 0xffff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function computeContextReadiness(session: LabSession): LabContextReadiness {
  const hasProblem = (session.businessProblem || '').trim().length >= 25;
  const hasMetric = (session.successMetric || '').trim().length >= 8;
  const userOrAssistantTurns = Math.max(
    session.chatHistory?.length || 0,
    session.chatMessageCount || 0,
  );
  const hasScopingDepth =
    userOrAssistantTurns >= 2 ||
    (session.currentPlan || '').trim().length >= 25 ||
    Boolean(session.dossier?.executiveSummary);
  const hasStack =
    (session.suggestedLibraries || []).length > 0 ||
    (session.reproMetadata?.packages || []).length > 0 ||
    (session.problemRef?.stackTags || []).length > 0;

  const checks = [
    { key: 'problem', label: 'Problem framed', met: hasProblem },
    { key: 'metric', label: 'Measurable metric', met: hasMetric },
    { key: 'scope', label: 'Scoping context / chat', met: hasScopingDepth },
    { key: 'stack', label: 'Libraries / stack chosen', met: hasStack },
  ];

  const metCount = checks.filter((c) => c.met).length;
  const score = Math.round((metCount / checks.length) * 100);
  const readyToBuild = hasProblem && (hasMetric || hasScopingDepth);

  let summary = 'Start by framing the problem and chatting 1–2 turns so Hydrogen has exact context.';
  if (metCount === 4) {
    summary = 'Full context locked — Hydrogen has problem, metric, scoping, and stack ready for notebook generation.';
  } else if (readyToBuild) {
    summary = 'Enough context gathered to generate a runnable multi-cell benchmark notebook.';
  } else if (hasProblem) {
    summary = 'Add a target metric or chat briefly to clarify baseline vs. candidate pipeline.';
  }

  return {
    score,
    readyToBuild,
    summary,
    checks,
  };
}

export function buildCleanNotebookJson(
  session: LabSession,
  options: {
    stripOutputs?: boolean;
    includeReproHelper?: boolean;
    includeFileUploadHelper?: boolean;
  } = {},
): string {
  const {
    stripOutputs = true,
    includeReproHelper = true,
    includeFileUploadHelper = Boolean(session.includeFileUploadHelper),
  } = options;
  const nbCells: Array<Record<string, unknown>> = [];

  const verifiedLinks = (session.problemRef?.sources || [])
    .filter((s) => isSafePublicHttpsUrl(s.url))
    .map((s) => `- [${s.platform}] ${anonymizeText(s.title)} (${s.url})`)
    .join('\n');

  nbCells.push({
    cell_type: 'markdown',
    id: 'lab_header',
    metadata: {},
    source: toNotebookLines(
      `# ${anonymizeText(session.title || 'Engineering Experiment')}\n\n` +
        `**Problem Statement:** ${anonymizeText(session.businessProblem || 'Reproducible engineering experiment.')}\n\n` +
        (session.successMetric ? `**Success Metric:** ${anonymizeText(session.successMetric)}\n\n` : '') +
        (verifiedLinks ? `**Referenced Discussions:**\n${verifiedLinks}\n` : ''),
    ),
  });

  if (includeReproHelper) {
    nbCells.push({
      cell_type: 'code',
      id: 'lab_repro_helper',
      execution_count: null,
      metadata: {},
      outputs: [],
      source: toNotebookLines(COLAB_REPRO_HELPER_CELL),
    });
  }

  if (includeFileUploadHelper) {
    nbCells.push({
      cell_type: 'code',
      id: 'lab_file_upload_helper',
      execution_count: null,
      metadata: {},
      outputs: [],
      source: toNotebookLines(COLAB_FILE_UPLOAD_HELPER_CELL),
    });
  }

  for (const cell of session.cells) {
    if (cell.language === 'markdown') {
      nbCells.push({
        cell_type: 'markdown',
        id: cell.id.slice(0, 64),
        metadata: { lab_cell_id: cell.id },
        source: toNotebookLines(cell.code),
      });
    } else {
      const wrappedSource =
        cell.language === 'python'
          ? `# ${cell.title}\n${cell.code}`
          : cell.language === 'sql'
            ? `# ${cell.title} (SQL via DuckDB)\nimport duckdb\nprint(duckdb.sql("""\n${cell.code}\n""").df())`
            : `# ${cell.title} (Original JS prototype preserved as reference)\n"""\n${cell.code}\n"""`;

      const outputs =
        !stripOutputs && cell.lastRun?.stdout
          ? [
              {
                output_type: 'stream',
                name: 'stdout',
                text: toNotebookLines(cell.lastRun.stdout.slice(0, 4000)),
              },
            ]
          : [];

      nbCells.push({
        cell_type: 'code',
        id: cell.id.slice(0, 64),
        execution_count: null,
        metadata: { lab_cell_id: cell.id, lab_language: cell.language },
        outputs,
        source: toNotebookLines(wrappedSource),
      });
    }
  }

  const notebook = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: 'Python 3',
        language: 'python',
        name: 'python3',
      },
      language_info: {
        name: 'python',
        version: session.reproMetadata?.pythonVersion || '3.11',
      },
      colab: {
        provenance: [],
        name: `${slugifyLabName(session.title)}.ipynb`,
      },
    },
    cells: nbCells,
  };

  const jsonStr = JSON.stringify(notebook, null, 2);
  return stripOutputs ? stripNotebookOutputs(jsonStr) : jsonStr;
}

/**
 * Generates a headless CPU Python runner script (`run_experiment.py`) for GitHub Actions
 * that runs all Python/SQL cells, captures `[LAB_RESULT_JSON]` & `[LAB_ENV_JSON]`, and writes
 * clean `metrics.json` & `environment.json` with zero secrets.
 */
export function buildHeadlessRunnerPy(session: LabSession): string {
  const pythonBlocks = session.cells
    .filter((c) => c.language === 'python' || c.language === 'sql')
    .map((c, idx) => {
      const body =
        c.language === 'python'
          ? c.code
              .split('\n')
              .filter((line) => !/^\s*!pip\s+install/i.test(line))
              .join('\n')
          : `import duckdb\nprint(duckdb.sql("""\n${c.code}\n""").df())`;
      return `# --- Cell ${idx + 1}: ${c.title.replace(/[\r\n]/g, ' ')} ---\n${body}`;
    })
    .join('\n\n');

  return `"""Headless CPU runner executed by GitHub Actions (workflow_dispatch, timeout 10m).
No secrets are stored in this repository. Writes structured metrics.json & environment.json.
"""
import io
import json
import platform
import sys
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CAPTURED_METRICS = []
CAPTURED_ENV = {
    "hardware": f"CPU ({platform.machine()})",
    "runtime": f"GitHub Actions ({platform.system()} {platform.release()})",
    "pythonVersion": platform.python_version(),
    "datasetSource": ${JSON.stringify(session.reproMetadata?.datasetSource || DEFAULT_REPRO_METADATA.datasetSource)},
    "databaseSource": ${JSON.stringify(session.reproMetadata?.databaseSource || DEFAULT_REPRO_METADATA.databaseSource)},
    "randomSeed": ${JSON.stringify(session.reproMetadata?.randomSeed || '42')},
}

def log_lab_environment(extra=None):
    if isinstance(extra, dict):
        CAPTURED_ENV.update(extra)
    print("[LAB_ENV_JSON]", json.dumps(CAPTURED_ENV))
    return CAPTURED_ENV

def log_lab_result(metrics):
    if isinstance(metrics, dict):
        print("[LAB_RESULT_JSON]", json.dumps(metrics))

def main():
    buf = io.StringIO()
    script_source = ${JSON.stringify(pythonBlocks || 'log_lab_result({"status": 1})')}
    ns = {
        "__name__": "__main__",
        "log_lab_environment": log_lab_environment,
        "log_lab_result": log_lab_result,
    }
    with redirect_stdout(buf):
        exec(compile(script_source, "lab_cells.py", "exec"), ns)

    now_iso = datetime.now(timezone.utc).isoformat()
    for line in buf.getvalue().splitlines():
        if "[LAB_RESULT_JSON]" in line:
            raw = line.split("[LAB_RESULT_JSON]", 1)[1].strip()
            try:
                obj = json.loads(raw)
                if isinstance(obj, dict):
                    for k, v in obj.items():
                        CAPTURED_METRICS.append({
                            "key": str(k)[:64],
                            "value": v if isinstance(v, (int, float)) else str(v)[:120],
                            "unit": "",
                            "baseline": None,
                            "delta": "",
                            "source": "actions",
                            "capturedAt": now_iso,
                        })
            except Exception:
                pass
        elif "[LAB_ENV_JSON]" in line:
            raw = line.split("[LAB_ENV_JSON]", 1)[1].strip()
            try:
                obj = json.loads(raw)
                if isinstance(obj, dict):
                    CAPTURED_ENV.update(obj)
            except Exception:
                pass

    metrics_path = ROOT / "metrics.json"
    existing = {}
    if metrics_path.exists():
        try:
            existing = json.loads(metrics_path.read_text(encoding="utf-8"))
        except Exception:
            existing = {}

    if CAPTURED_METRICS:
        existing["metrics"] = CAPTURED_METRICS
    elif "metrics" not in existing:
        existing["metrics"] = []
    existing["labId"] = ${JSON.stringify(session.id)}
    existing["title"] = ${JSON.stringify(anonymizeText(session.title))}
    existing["generatedAt"] = now_iso
    metrics_path.write_text(json.dumps(existing, indent=2) + "\\n", encoding="utf-8")

    env_path = ROOT / "environment.json"
    env_path.write_text(json.dumps(CAPTURED_ENV, indent=2) + "\\n", encoding="utf-8")
    print(f"Wrote {len(CAPTURED_METRICS)} metric(s) to metrics.json")

if __name__ == "__main__":
    main()
`;
}

export function buildReproducibilityBundle(
  session: LabSession,
  options: {
    stripOutputs?: boolean;
    githubOwner?: string;
    githubRepo?: string;
    githubBranch?: string;
    includeActionsRunner?: boolean;
    includeFileUploadHelper?: boolean;
  } = {},
): ReproBundle {
  const slug = slugifyLabName(session.draft.slug || session.title);
  const folderPath = `labs/${slug}`;
  const branch = options.githubBranch || session.githubSync?.branch || 'main';
  const owner = options.githubOwner || session.githubSync?.owner;
  const repo = options.githubRepo || session.githubSync?.repo;
  const colabBadgeUrl =
    owner && repo
      ? `https://colab.research.google.com/github/${owner}/${repo}/blob/${branch}/${folderPath}/notebook.ipynb`
      : session.colabSync?.colabUrl || '';

  const packages = inferPipPackagesFromCells(session.cells, [
    ...(session.reproMetadata?.packages || []),
    ...(session.suggestedLibraries || []),
  ]);
  const repro: LabReproMetadata = {
    ...DEFAULT_REPRO_METADATA,
    ...session.reproMetadata,
    packages,
  };

  // MANDATORY: always strip outputs before bundle creation / GitHub push
  const notebookJson = stripNotebookOutputs(
    buildCleanNotebookJson(session, {
      stripOutputs: true,
      includeReproHelper: true,
      includeFileUploadHelper: Boolean(
        options.includeFileUploadHelper ?? session.includeFileUploadHelper,
      ),
    }),
  );

  const requirementsTxt =
    packages.length > 0
      ? `# Auto-collected Python dependencies for ${slug}\n${packages.join('\n')}\n`
      : `# Standard library only (no third-party pip packages required)\n`;

  const metricsPayload = {
    labId: session.id,
    title: anonymizeText(session.title),
    successMetric: anonymizeText(session.successMetric || ''),
    generatedAt: new Date().toISOString(),
    metrics: (session.pinnedMetrics || []).map((m) => ({
      key: m.key,
      value: m.value,
      unit: m.unit || '',
      baseline: m.baseline ?? null,
      delta: m.delta || '',
      source: m.source,
      capturedAt: m.capturedAt,
    })),
    takeaways: (session.pinnedTakeaways || []).map((t) => ({
      text: anonymizeText(t.text),
      source: t.source,
      capturedAt: t.capturedAt,
    })),
  };

  const environmentPayload = {
    hardware: repro.hardware,
    runtime: repro.runtime,
    pythonVersion: repro.pythonVersion,
    datasetSource: repro.datasetSource,
    databaseSource: repro.databaseSource,
    randomSeed: repro.randomSeed,
    packages,
    colabNotebookRef: colabBadgeUrl || null,
  };

  const testSolutionPy = `"""Reproducibility verification tests for ${slug}."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_metrics_manifest_valid():
    data = json.loads((ROOT / "metrics.json").read_text(encoding="utf-8"))
    assert "metrics" in data and isinstance(data["metrics"], list)
    assert "title" in data and len(data["title"]) > 0


def test_environment_manifest_valid():
    env = json.loads((ROOT / "environment.json").read_text(encoding="utf-8"))
    for field in ("hardware", "runtime", "pythonVersion", "datasetSource", "databaseSource"):
        assert field in env and isinstance(env[field], str) and len(env[field]) > 0


def test_notebook_valid_nbformat():
    nb = json.loads((ROOT / "notebook.ipynb").read_text(encoding="utf-8"))
    assert nb.get("nbformat") == 4
    assert isinstance(nb.get("cells"), list) and len(nb["cells"]) >= 1
`;

  const sourceLines = (session.problemRef?.sources || [])
    .filter((s) => isSafePublicHttpsUrl(s.url))
    .map((s) => `- **${s.platform}**: [${anonymizeText(s.title)}](${s.url})`)
    .concat(
      (session.referenceUrls || [])
        .filter((u) => isSafePublicHttpsUrl(u))
        .map((u) => `- [Primary reference](${u})`),
    );

  const metricsTable =
    session.pinnedMetrics.length > 0
      ? `| Metric | Value | Baseline | Delta | Source |\n| --- | --- | --- | --- | --- |\n` +
        session.pinnedMetrics
          .map(
            (m) =>
              `| ${m.key} | ${m.value}${m.unit ? ` ${m.unit}` : ''} | ${m.baseline ?? '—'} | ${m.delta || '—'} | ${m.source} |`,
          )
          .join('\n')
      : `_Run the notebook in GitHub Actions CPU or Google Colab and log metrics via \`log_lab_result({...})\` to populate this table._`;

  const readmeMd = [
    `# ${anonymizeText(session.title || 'Reproducible Engineering Lab')}`,
    '',
    colabBadgeUrl
      ? `[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](${colabBadgeUrl})`
      : '',
    '',
    '## Problem Statement',
    anonymizeText(session.businessProblem || 'Generic engineering benchmark and solution pattern.'),
    '',
    session.successMetric ? `**Target Success Metric:** ${anonymizeText(session.successMetric)}\n` : '',
    '## Reproducibility & Environment',
    `- **Hardware:** ${repro.hardware}`,
    `- **Runtime / Python:** ${repro.runtime} (Python ${repro.pythonVersion})`,
    `- **Dataset Source:** ${repro.datasetSource}`,
    `- **Database Source:** ${repro.databaseSource}`,
    `- **Random Seed:** \`${repro.randomSeed}\``,
    '',
    '### Quick Start',
    '```bash',
    'pip install -r requirements.txt',
    'pytest tests/test_solution.py',
    '```',
    '',
    '## Measured Results',
    metricsTable,
    '',
    session.observations.whatWorked
      ? `## What Worked\n${anonymizeText(session.observations.whatWorked)}\n`
      : '',
    session.observations.whatBroke
      ? `## Failure Modes & Edge Cases\n${anonymizeText(session.observations.whatBroke)}\n`
      : '',
    session.observations.tradeoffsAndVerdict
      ? `## Trade-Offs & Generic Pattern\n${anonymizeText(session.observations.tradeoffsAndVerdict)}\n`
      : '',
    sourceLines.length > 0
      ? `## Referenced Public Discussions (Links Only)\n${sourceLines.join('\n')}\n`
      : '',
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');

  const files: ReproBundleFile[] = [
    {
      path: 'README.md',
      content: readmeMd,
      description: 'Problem framing, setup, hardware/dataset metadata, results, and Colab badge',
    },
    {
      path: 'notebook.ipynb',
      content: notebookJson,
      description: 'Clean Jupyter/Colab notebook (nbformat 4.5, outputs stripped)',
    },
    {
      path: 'requirements.txt',
      content: requirementsTxt,
      description: 'Detected and pinned Python pip dependencies',
    },
    {
      path: 'metrics.json',
      content: JSON.stringify(metricsPayload, null, 2),
      description: 'Structured benchmark KPIs and pinned takeaways',
    },
    {
      path: 'environment.json',
      content: JSON.stringify(environmentPayload, null, 2),
      description: 'Hardware, runtime, dataset source, and database provenance',
    },
    {
      path: 'tests/test_solution.py',
      content: testSolutionPy,
      description: 'Automated pytest verification checks for the exported bundle',
    },
  ];

  if (options.includeActionsRunner) {
    files.push({
      path: 'run_experiment.py',
      content: buildHeadlessRunnerPy(session),
      description: 'Headless Python runner for GitHub Actions CPU execution',
    });
  }

  return {
    slug,
    folderPath,
    files,
    generatedAt: new Date().toISOString(),
  };
}

// =========================================================================
// 9. GUIDED STAGE PROGRESSION & ZERO-BLOAT FIRESTORE SANITIZER
// =========================================================================
export function computeGuidedLabStep(session: LabSession): {
  step: LabStageStep;
  nextAction: string;
} {
  if (!session.businessProblem.trim() || session.businessProblem.trim().length < 20) {
    return {
      step: 1,
      nextAction: 'Frame the generic business problem and target success metric in Step 1 (Brief).',
    };
  }
  if (
    session.cells.length === 0 &&
    !session.dossier &&
    session.chatHistory.length === 0 &&
    (session.chatMessageCount || 0) === 0
  ) {
    return {
      step: 2,
      nextAction: 'Open Step 2 (Chat) to brainstorm approaches and generate runnable code cells.',
    };
  }
  const hasMeasuredEvidence =
    session.pinnedMetrics.length > 0 ||
    session.pinnedTakeaways.length > 0 ||
    Boolean(session.runHistory?.some((r) => r.status === 'ok' || r.status === 'completed'));
  if (!hasMeasuredEvidence) {
    return {
      step: 3,
      nextAction: 'Run your code in Step 3 (Run) via GitHub Actions CPU, Colab, or Browser Quick and capture metrics.',
    };
  }
  if (!session.githubSync?.lastPushedAt && !session.draft?.body?.trim()) {
    return {
      step: 4,
      nextAction: 'Open Step 4 (Export) to run the Safety Scan, push to your public lab repo, and write your blog draft.',
    };
  }
  return {
    step: 5,
    nextAction: 'Finalize your blog draft in Step 4 (Export) and publish live to Writing.',
  };
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function sanitizeTextLog(raw: string | undefined, maxChars: number): string {
  if (!raw) return '';
  const cleaned = String(raw)
    .replace(/data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+/g, '[base64-image-omitted]')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  const suffix = '\n...[truncated]';
  const headLen = Math.max(0, maxChars - suffix.length);
  return `${cleaned.slice(0, headLen)}${suffix}`.slice(0, maxChars);
}

function sanitizeParsedMetrics(
  metrics: Record<string, string | number> | undefined,
): Record<string, string | number> | undefined {
  if (!metrics || typeof metrics !== 'object') return undefined;
  const out: Record<string, string | number> = {};
  let count = 0;
  for (const [k, v] of Object.entries(metrics)) {
    if (count >= 20) break;
    const key = String(k).trim().slice(0, 64);
    if (!key) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = v;
      count += 1;
    } else if (typeof v === 'string' || typeof v === 'boolean') {
      out[key] = String(v).slice(0, 120);
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function sanitizeCellLastRun(lastRun: LabCellRun | undefined): LabCellRun | undefined {
  if (!lastRun || typeof lastRun !== 'object') return undefined;
  const allowedRuntimes: LabCellRun['runtime'][] = ['pyodide', 'duckdb', 'js-worker', 'colab-sync'];
  const allowedStatuses: LabCellRun['status'][] = ['ok', 'error', 'timeout'];
  const runtime = allowedRuntimes.includes(lastRun.runtime) ? lastRun.runtime : 'pyodide';
  const status = allowedStatuses.includes(lastRun.status) ? lastRun.status : 'ok';
  const parsedMetrics = sanitizeParsedMetrics(lastRun.parsedMetrics);
  const tablePreview = sanitizeTextLog(lastRun.tablePreview, 1000);
  // Intentionally drop chartDataUrl (base64 images stay in memory only) and cap logs cleanly
  return {
    executedAt: String(lastRun.executedAt || new Date().toISOString()).slice(0, 64),
    runtime,
    status,
    durationMs: Math.max(0, Math.min(3_600_000, Math.round(Number(lastRun.durationMs) || 0))),
    stdout: sanitizeTextLog(lastRun.stdout, 1800),
    stderr: sanitizeTextLog(lastRun.stderr, 1000),
    ...(tablePreview ? { tablePreview } : {}),
    ...(parsedMetrics ? { parsedMetrics } : {}),
  };
}

function isValidIsoDateString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length >= 4 && val.trim().length <= 64;
}

/**
 * Compact Firestore Sanitizer:
 * - Preserves compact, bounded cell `lastRun` logs + `runHistory` (strips base64 images & raw dumps > 1.8KB).
 * - Keeps parent `chatHistory` empty (chat messages are stored in capped `chatMessages` subcollection).
 * - Guarantees 100% conformance with `isValidAutopilotLab` in `firestore.rules`.
 */
export function sanitizeLabForFirestore(session: LabSession): Omit<LabSession, 'id'> {
  const now = new Date().toISOString();
  const guided = computeGuidedLabStep(session);
  const resolvedExec = resolveEffectiveExecutionTier(session);

  const allowedStatuses: LabSession['status'][] = ['researching', 'experimenting', 'drafting', 'exported'];
  const cleanStatus: LabSession['status'] = allowedStatuses.includes(session.status)
    ? session.status
    : 'researching';

  const allowedOverrides: Array<NonNullable<LabSession['executionTierOverride']>> = [
    'auto',
    'github_actions_cpu',
    'colab_heavy',
    'browser_quick',
  ];
  const cleanOverride =
    session.executionTierOverride && allowedOverrides.includes(session.executionTierOverride)
      ? session.executionTierOverride
      : undefined;

  const allowedModelTiers: Array<NonNullable<LabSession['preferredModelTier']>> = ['auto', 'lite', 'hydrogen'];
  const cleanModelTier: NonNullable<LabSession['preferredModelTier']> =
    session.preferredModelTier && allowedModelTiers.includes(session.preferredModelTier)
      ? session.preferredModelTier
      : 'auto';

  const cleanCells: LabCell[] = (session.cells || []).slice(0, 25).map((cell) => {
    const compactRun = sanitizeCellLastRun(cell.lastRun);
    return {
      id: String(cell.id || `cell_${Date.now()}`).trim().slice(0, 64) || `cell_${Date.now()}`,
      title: String(cell.title || 'Cell').slice(0, 120),
      language: cell.language,
      runtimeTarget: cell.runtimeTarget,
      code: String(cell.code || '').slice(0, 25000),
      pinnedAsEvidence: Boolean(cell.pinnedAsEvidence),
      ...(compactRun ? { lastRun: compactRun } : {}),
    };
  });

  const cleanRunHistory: LabRunRecord[] = (session.runHistory || []).slice(0, 15).map((run, idx) => {
    const parsedMetrics = sanitizeParsedMetrics(run.parsedMetrics);
    const stdoutSnippet = sanitizeTextLog(run.stdoutSnippet, 1800);
    const stderrSnippet = sanitizeTextLog(run.stderrSnippet, 1000);
    const diagnosis = run.diagnosis ? anonymizeText(String(run.diagnosis)).slice(0, 800) : undefined;
    const allowedTargets: LabRunRecord['target'][] = ['browser', 'colab', 'actions'];
    const allowedRunStatuses: LabRunRecord['status'][] = ['ok', 'error', 'timeout', 'completed', 'failed'];
    return {
      id: String(run.id || `run_${Date.now()}_${idx}`).trim().slice(0, 80) || `run_${Date.now()}_${idx}`,
      executedAt: isValidIsoDateString(run.executedAt) ? run.executedAt.trim().slice(0, 64) : now,
      target: allowedTargets.includes(run.target) ? run.target : 'browser',
      ...(run.cellId ? { cellId: String(run.cellId).slice(0, 64) } : {}),
      ...(run.cellTitle ? { cellTitle: String(run.cellTitle).slice(0, 120) } : {}),
      runtime: String(run.runtime || 'pyodide').slice(0, 40),
      status: allowedRunStatuses.includes(run.status) ? run.status : 'ok',
      ...(typeof run.durationMs === 'number' && Number.isFinite(run.durationMs)
        ? { durationMs: Math.max(0, Math.min(3_600_000, Math.round(run.durationMs))) }
        : {}),
      ...(stdoutSnippet ? { stdoutSnippet } : {}),
      ...(stderrSnippet ? { stderrSnippet } : {}),
      ...(parsedMetrics ? { parsedMetrics } : {}),
      ...(typeof run.metricsCount === 'number' && Number.isFinite(run.metricsCount)
        ? { metricsCount: Math.max(0, Math.min(50, Math.round(run.metricsCount))) }
        : {}),
      ...(run.runUrl && isSafePublicHttpsUrl(run.runUrl) ? { runUrl: String(run.runUrl).slice(0, 300) } : {}),
      ...(diagnosis ? { diagnosis } : {}),
    };
  });

  const cleanPinnedMetrics = (session.pinnedMetrics || []).slice(0, 24).map((m) => ({
    id: String(m.id || `m_${Date.now()}`).slice(0, 64),
    key: String(m.key || 'metric').slice(0, 64),
    value:
      typeof m.value === 'number'
        ? Number.isFinite(m.value)
          ? m.value
          : 0
        : String(m.value ?? '').slice(0, 120),
    ...(m.unit ? { unit: String(m.unit).slice(0, 32) } : {}),
    ...(m.baseline !== undefined && m.baseline !== ''
      ? {
          baseline:
            typeof m.baseline === 'number'
              ? Number.isFinite(m.baseline)
                ? m.baseline
                : 0
              : String(m.baseline).slice(0, 120),
        }
      : {}),
    ...(m.delta ? { delta: String(m.delta).slice(0, 64) } : {}),
    source: m.source,
    capturedAt: isValidIsoDateString(m.capturedAt) ? m.capturedAt.trim().slice(0, 64) : now,
  }));

  const cleanPinnedTakeaways = (session.pinnedTakeaways || []).slice(0, 12).map((t) => ({
    id: String(t.id || `t_${Date.now()}`).slice(0, 64),
    text: anonymizeText(String(t.text || '')).slice(0, 320),
    source: t.source,
    capturedAt: isValidIsoDateString(t.capturedAt) ? t.capturedAt.trim().slice(0, 64) : now,
  }));

  const cleanRepro: LabReproMetadata = {
    hardware: String(session.reproMetadata?.hardware || DEFAULT_REPRO_METADATA.hardware).slice(0, 200),
    runtime: String(session.reproMetadata?.runtime || DEFAULT_REPRO_METADATA.runtime).slice(0, 200),
    pythonVersion: String(session.reproMetadata?.pythonVersion || DEFAULT_REPRO_METADATA.pythonVersion).slice(0, 32),
    packages: (session.reproMetadata?.packages || [])
      .map((p) => String(p).trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 40),
    datasetSource: String(session.reproMetadata?.datasetSource || DEFAULT_REPRO_METADATA.datasetSource).slice(0, 300),
    databaseSource: String(session.reproMetadata?.databaseSource || DEFAULT_REPRO_METADATA.databaseSource).slice(0, 300),
    randomSeed: String(session.reproMetadata?.randomSeed || DEFAULT_REPRO_METADATA.randomSeed).slice(0, 32),
  };

  let cleanColabSync: LabSession['colabSync'] | undefined;
  if (session.colabSync && typeof session.colabSync === 'object') {
    const driveFileId = String(session.colabSync.driveFileId || '').trim().slice(0, 200);
    const driveFileName = String(session.colabSync.driveFileName || '').trim().slice(0, 200);
    const colabUrl = String(session.colabSync.colabUrl || '').trim().slice(0, 340);
    if (
      driveFileId.length >= 1 &&
      driveFileName.length >= 1 &&
      /^https:\/\/colab\.research\.google\.com\/.+/.test(colabUrl)
    ) {
      cleanColabSync = {
        driveFileId,
        driveFileName,
        colabUrl,
        ...(isValidIsoDateString(session.colabSync.lastSyncedAt)
          ? { lastSyncedAt: session.colabSync.lastSyncedAt.trim().slice(0, 64) }
          : {}),
        ...(isValidIsoDateString(session.colabSync.lastMetricsSyncedAt)
          ? { lastMetricsSyncedAt: session.colabSync.lastMetricsSyncedAt.trim().slice(0, 64) }
          : {}),
      };
    }
  }

  let cleanGitHubSync: LabSession['githubSync'] | undefined;
  if (session.githubSync && typeof session.githubSync === 'object') {
    const owner = String(session.githubSync.owner || '').trim().slice(0, 100);
    const repo = String(session.githubSync.repo || '').trim().slice(0, 120);
    const branch = String(session.githubSync.branch || '').trim().slice(0, 80);
    const folderPath = String(session.githubSync.folderPath || '').trim().slice(0, 200);
    const repoFolderUrl = String(session.githubSync.repoFolderUrl || '').trim().slice(0, 300);
    const colabGithubUrl = String(session.githubSync.colabGithubUrl || '').trim().slice(0, 340);
    if (
      owner.length >= 1 &&
      repo.length >= 1 &&
      branch.length >= 1 &&
      folderPath.length >= 1 &&
      /^https:\/\/github\.com\/.+/.test(repoFolderUrl) &&
      /^https:\/\/colab\.research\.google\.com\/github\/.+/.test(colabGithubUrl)
    ) {
      cleanGitHubSync = {
        owner,
        repo,
        branch,
        folderPath,
        repoFolderUrl,
        colabGithubUrl,
        ...(session.githubSync.lastCommitSha
          ? { lastCommitSha: String(session.githubSync.lastCommitSha).trim().slice(0, 64) }
          : {}),
        ...(isValidIsoDateString(session.githubSync.lastPushedAt)
          ? { lastPushedAt: session.githubSync.lastPushedAt.trim().slice(0, 64) }
          : {}),
        ...(session.githubSync.lastPushedHash
          ? { lastPushedHash: String(session.githubSync.lastPushedHash).trim().slice(0, 80) }
          : {}),
        ...(session.githubSync.lastCommitMessage
          ? { lastCommitMessage: String(session.githubSync.lastCommitMessage).trim().slice(0, 200) }
          : {}),
        ...(isValidIsoDateString(session.githubSync.safetyScanPassedAt)
          ? { safetyScanPassedAt: session.githubSync.safetyScanPassedAt.trim().slice(0, 64) }
          : {}),
      };
    }
  }

  let cleanActionsRun: LabSession['actionsRun'] | undefined;
  if (session.actionsRun && typeof session.actionsRun === 'object') {
    const owner = String(session.actionsRun.owner || '').trim().slice(0, 100);
    const repo = String(session.actionsRun.repo || '').trim().slice(0, 120);
    const branch = String(session.actionsRun.branch || '').trim().slice(0, 80);
    const workflowFile = String(session.actionsRun.workflowFile || '').trim().slice(0, 120);
    const allowedActionStatuses: Array<NonNullable<LabSession['actionsRun']>['status']> = [
      'idle',
      'queued',
      'in_progress',
      'completed',
      'failed',
    ];
    const actionStatus: NonNullable<LabSession['actionsRun']>['status'] =
      allowedActionStatuses.includes(session.actionsRun.status)
        ? session.actionsRun.status
        : 'queued';
    const rawRunUrl = String(session.actionsRun.runUrl || '').trim().slice(0, 300);
    if (owner.length >= 1 && repo.length >= 1 && branch.length >= 1 && workflowFile.length >= 1) {
      cleanActionsRun = {
        owner,
        repo,
        branch,
        workflowFile,
        status: actionStatus,
        ...(typeof session.actionsRun.runId === 'number' &&
        Number.isFinite(session.actionsRun.runId) &&
        session.actionsRun.runId >= 0
          ? { runId: Math.round(session.actionsRun.runId) }
          : {}),
        ...(/^https:\/\/github\.com\/.+/.test(rawRunUrl) ? { runUrl: rawRunUrl } : {}),
        ...(session.actionsRun.conclusion
          ? { conclusion: String(session.actionsRun.conclusion).slice(0, 40) }
          : {}),
        ...(isValidIsoDateString(session.actionsRun.triggeredAt)
          ? { triggeredAt: session.actionsRun.triggeredAt.trim().slice(0, 64) }
          : {}),
        ...(isValidIsoDateString(session.actionsRun.completedAt)
          ? { completedAt: session.actionsRun.completedAt.trim().slice(0, 64) }
          : {}),
        ...(isValidIsoDateString(session.actionsRun.metricsPulledAt)
          ? { metricsPulledAt: session.actionsRun.metricsPulledAt.trim().slice(0, 64) }
          : {}),
        ...(session.actionsRun.failedStepName
          ? { failedStepName: String(session.actionsRun.failedStepName).trim().slice(0, 160) }
          : {}),
        ...(session.actionsRun.errorLogExcerpt
          ? { errorLogExcerpt: sanitizeTextLog(session.actionsRun.errorLogExcerpt, 2500) }
          : {}),
        ...(session.actionsRun.lastError
          ? { lastError: String(session.actionsRun.lastError).slice(0, 500) }
          : {}),
      };
    }
  }

  const rawChatCount = Number(session.chatMessageCount ?? session.chatHistory?.length ?? 0);
  const cleanChatCount = Number.isFinite(rawChatCount)
    ? Math.max(0, Math.min(200, Math.round(rawChatCount)))
    : 0;

  const cleanTitle = (String(session.title || '').trim() || 'Untitled Lab').slice(0, 200);
  const cleanField = (String(session.field || '').trim() || 'AI Engineering, RAG, and Agents').slice(0, 120);

  const payload: Omit<LabSession, 'id'> = {
    title: cleanTitle,
    field: cleanField,
    status: cleanStatus,
    currentStep: guided.step,
    businessProblem: String(session.businessProblem || '').slice(0, 4000),
    successMetric: String(session.successMetric || '').slice(0, 600),
    ...(session.currentPlan ? { currentPlan: String(session.currentPlan).slice(0, 3000) } : {}),
    executionTier: resolvedExec.tier,
    ...(cleanOverride ? { executionTierOverride: cleanOverride } : {}),
    executionReason: String(resolvedExec.reason || '').slice(0, 300),
    suggestedLibraries: (session.suggestedLibraries || resolvedExec.suggestedLibraries || [])
      .map((lib) => String(lib).trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 12),
    excludedSourceUrls: (session.excludedSourceUrls || []).filter(isSafePublicHttpsUrl).slice(0, 30),
    includeFileUploadHelper: Boolean(session.includeFileUploadHelper),
    preferredModelTier: cleanModelTier,
    chatMessageCount: cleanChatCount,
    ...(session.problemRef && typeof session.problemRef === 'object' && !Array.isArray(session.problemRef)
      ? {
          problemRef: {
            problemId: String(session.problemRef.problemId || '').slice(0, 120),
            title: anonymizeText(session.problemRef.title || '').slice(0, 200),
            anonymizedSummary: anonymizeText(session.problemRef.anonymizedSummary || '').slice(0, 1200),
            genericDirection: anonymizeText(session.problemRef.genericDirection || '').slice(0, 600),
            stackTags: (session.problemRef.stackTags || [])
              .map((t) => String(t).trim().slice(0, 40))
              .filter(Boolean)
              .slice(0, 6),
            rubricTotal: Number.isFinite(Number(session.problemRef.rubricTotal))
              ? Math.max(0, Math.min(100, Math.round(Number(session.problemRef.rubricTotal))))
              : 0,
            sources: (session.problemRef.sources || []).slice(0, 8),
            ...(session.problemRef.resumeBullet
              ? { resumeBullet: String(session.problemRef.resumeBullet).slice(0, 600) }
              : {}),
            ...(session.problemRef.interviewDefense &&
            typeof session.problemRef.interviewDefense === 'object'
              ? {
                  interviewDefense: {
                    hook: String(session.problemRef.interviewDefense.hook || '').slice(0, 800),
                    tradeoff: String(session.problemRef.interviewDefense.tradeoff || '').slice(0, 800),
                    benchmarkMetric: String(
                      session.problemRef.interviewDefense.benchmarkMetric || '',
                    ).slice(0, 400),
                  },
                }
              : {}),
            ...(Array.isArray(session.problemRef.targetCompanies)
              ? {
                  targetCompanies: session.problemRef.targetCompanies
                    .map((c) => String(c).trim().slice(0, 60))
                    .filter(Boolean)
                    .slice(0, 10),
                }
              : {}),
            ...(session.problemRef.baselineVsSolution &&
            typeof session.problemRef.baselineVsSolution === 'object'
              ? {
                  baselineVsSolution: {
                    baseline: String(session.problemRef.baselineVsSolution.baseline || '').slice(
                      0,
                      800,
                    ),
                    candidate: String(session.problemRef.baselineVsSolution.candidate || '').slice(
                      0,
                      800,
                    ),
                  },
                }
              : {}),
          },
        }
      : {}),
    signalIds: (session.signalIds || [])
      .map((id) => String(id).trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 10),
    signals: (session.signals || []).slice(0, 8),
    referenceUrls: (session.referenceUrls || []).filter(isSafePublicHttpsUrl).slice(0, 10),
    ...(session.dossier && typeof session.dossier === 'object' && !Array.isArray(session.dossier)
      ? { dossier: session.dossier }
      : {}),
    cells: cleanCells,
    runHistory: cleanRunHistory,
    pinnedMetrics: cleanPinnedMetrics,
    pinnedTakeaways: cleanPinnedTakeaways,
    reproMetadata: cleanRepro,
    ...(cleanColabSync ? { colabSync: cleanColabSync } : {}),
    ...(cleanGitHubSync ? { githubSync: cleanGitHubSync } : {}),
    ...(cleanActionsRun ? { actionsRun: cleanActionsRun } : {}),
    observations: {
      whatWorked: String(session.observations?.whatWorked || '').slice(0, 8000),
      whatBroke: String(session.observations?.whatBroke || '').slice(0, 8000),
      tradeoffsAndVerdict: String(session.observations?.tradeoffsAndVerdict || '').slice(0, 8000),
      businessTakeaway: String(session.observations?.businessTakeaway || '').slice(0, 8000),
    },
    // Chat history lives in the capped `autopilotLabs/{labId}/chatMessages` subcollection to prevent parent doc bloat
    chatHistory: [],
    draft: {
      title: String(session.draft?.title || '').slice(0, 200),
      slug: String(session.draft?.slug || '').slice(0, 160),
      excerpt: String(session.draft?.excerpt || '').slice(0, 240),
      summary: String(session.draft?.summary || '').slice(0, 600),
      tags: (session.draft?.tags || [])
        .map((t) => String(t).trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 10),
      body: String(session.draft?.body || '').slice(0, 250000),
      ...(session.draft?.publishedPostId
        ? { publishedPostId: String(session.draft.publishedPostId).slice(0, 160) }
        : {}),
    },
    createdAt: isValidIsoDateString(session.createdAt) ? session.createdAt.trim().slice(0, 64) : now,
    updatedAt: now,
  };

  return stripUndefinedDeep(payload);
}
