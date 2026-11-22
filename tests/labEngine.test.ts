import { describe, expect, it, vi } from 'vitest';
import type express from 'express';
import type { GoogleGenAI } from '@google/genai';
import type { LabSession, ProblemCandidate, ProblemRubric, VerifiedProblemSource } from '../src/types.ts';
import {
  annotateRankAndPercentile,
  anonymizeText,
  buildReproducibilityBundle,
  classifyLabExecutionTier,
  COLAB_FILE_UPLOAD_HELPER_CELL,
  COLAB_REPRO_HELPER_CELL,
  computeDeterministicMetricsDimensions,
  computeDeterministicPreScore,
  computeGuidedLabStep,
  computeWeightedRubricScore,
  DEFAULT_REPRO_METADATA,
  doesSourceMatchProblem,
  filterOutBugReportNoise,
  filterProblemsByMinScore,
  inferPipPackagesFromCells,
  isSafePublicHttpsUrl,
  resolveEffectiveExecutionTier,
  sanitizeLabForFirestore,
  scanBundleForSafety,
  scorePriorArtFromLinks,
  stripNotebookOutputs,
  verifyLinksMatchProblem,
} from '../src/utils/labSafetyAndBundle.ts';
import { parseColabSummaryFromIpynb } from '../src/services/colabDriveService.ts';
import {
  buildCompactLabContext,
  isAllowlistedChatUrl,
  isConversationalOrMetaMessage,
  runLabChatTurn,
} from '../server/editorial/labEngine.ts';
import { createRequireAdminAuth } from '../server/autopilotEngine.ts';
import {
  billingGuard,
  createDefaultBillingGuardConfig,
  resolveEffectiveGeminiCaps,
} from '../server/billingGuard.ts';
import { generateWithBackoffAndFallback } from '../server/editorial/modelConfig.ts';
import { prepareSanitizedPushFiles } from '../server/editorial/githubOAuthService.ts';

function makeSampleSession(overrides?: Partial<LabSession>): LabSession {
  const now = '2026-05-01T12:00:00.000Z';
  return {
    id: 'lab_test_01',
    title: 'Hybrid BM25 vs Dense Retrieval on SQL Logs',
    field: 'AI Engineering, RAG, and Agents',
    status: 'experimenting',
    currentStep: 3,
    businessProblem:
      'Dense embeddings alone miss exact error codes and table names in production SQL error logs, hurting retrieval recall@5.',
    successMetric: 'Recall@5 >= 0.90 at p95 retrieval latency < 120ms',
    currentPlan: '1. Generate 5k synthetic logs  2. Compare BM25 vs RRF hybrid.',
    problemRef: {
      problemId: 'prob_abc123',
      title: 'Hybrid retrieval misses exact identifiers in technical logs',
      anonymizedSummary: 'Teams report poor recall on exact codes with dense-only vector search.',
      genericDirection: 'Benchmark Reciprocal Rank Fusion combining BM25 + dense embeddings.',
      stackTags: ['rag', 'databases'],
      rubricTotal: 84,
      sources: [
        {
          platform: 'stackoverflow',
          url: 'https://stackoverflow.com/questions/78901234/hybrid-search-recall',
          title: 'Hybrid BM25 + vector search recall on exact error codes',
          apiExcerpt: 'Exact error codes like ERR_4092 fail dense cosine search.',
          views: 2400,
          answerCount: 0,
          verifiedHttpStatus: 200,
          verifiedAt: now,
        },
      ],
    },
    signalIds: [],
    signals: [],
    referenceUrls: ['https://github.com/duckdb/duckdb/issues/12345'],
    cells: [
      {
        id: 'cell_1',
        title: 'Hybrid Retrieval Benchmark',
        language: 'python',
        runtimeTarget: 'colab',
        code: `!pip install -q rank-bm25 duckdb\nimport duckdb\nimport numpy as np\nfrom rank_bm25 import BM25Okapi\nprint("[LAB_RESULT_JSON]", '{"recall_at_5": 0.91, "p95_ms": 84.2}')\n`,
        pinnedAsEvidence: true,
        lastRun: {
          executedAt: now,
          runtime: 'pyodide',
          status: 'ok',
          durationMs: 420,
          stdout: 'HUGE RAW STDOUT LOG '.repeat(200),
          stderr: 'minor warning',
          tablePreview: '| col |\n| --- |\n| val |',
          chartDataUrl: `data:image/png;base64,${'A'.repeat(50_000)}`,
          parsedMetrics: { recall_at_5: 0.91, p95_ms: 84.2 },
        },
      },
    ],
    pinnedMetrics: [
      {
        id: 'm_1',
        key: 'recall_at_5',
        value: 0.91,
        baseline: 0.68,
        delta: '+0.23',
        source: 'colab',
        capturedAt: now,
      },
    ],
    pinnedTakeaways: [
      {
        id: 't_1',
        text: 'RRF with k=60 lifts exact-token recall from 0.68 to 0.91 with only +14ms p95 overhead.',
        source: 'colab',
        capturedAt: now,
      },
    ],
    reproMetadata: {
      ...DEFAULT_REPRO_METADATA,
      hardware: 'Google Colab Tesla T4 (15GB)',
      pythonVersion: '3.11.8',
      packages: ['numpy', 'duckdb'],
      datasetSource: 'Synthetic 5,000 SQL error logs (MIT, generated with seed=42)',
      databaseSource: 'DuckDB 1.1 in-memory',
      randomSeed: '42',
    },
    observations: {
      whatWorked: 'Combining BM25 with cosine similarity via Reciprocal Rank Fusion.',
      whatBroke: 'Unweighted linear score summation was brittle across query lengths.',
      tradeoffsAndVerdict: 'Use RRF hybrid retrieval whenever queries contain identifiers or codes.',
      businessTakeaway: 'Eliminates missed incident root-cause lookups without paid reranker APIs.',
    },
    chatHistory: [],
    draft: {
      title: 'Benchmarking Hybrid BM25 + Vector Retrieval on SQL Logs',
      slug: 'hybrid-bm25-vector-sql-logs',
      excerpt: 'RRF lifts exact-code recall@5 from 0.68 to 0.91 at 84ms p95.',
      summary: 'Hands-on benchmark of hybrid retrieval on technical logs.',
      tags: ['rag', 'duckdb'],
      body: '## Problem\n\nDense embeddings miss exact identifiers.',
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Golden Screenshot Regression Tests (Amendment #9)', () => {
  it('blocks an unrelated duckdb/duckdb link on a FAISS Stack Overflow problem card', () => {
    const faissTitle = 'Scaling FAISS IVF-PQ vector index updates without full rebuilds';
    const faissSummary =
      'Practitioners using FAISS for millions of embeddings hit memory spikes during incremental upserts.';

    const faissSoSource: VerifiedProblemSource = {
      platform: 'stackoverflow',
      url: 'https://stackoverflow.com/questions/79001122/faiss-incremental-index-rebuild',
      title: 'How to update FAISS IVF-PQ index incrementally without rebuilding from scratch',
      views: 1850,
      answerCount: 0,
      verifiedHttpStatus: 200,
      verifiedAt: '2026-05-01T00:00:00Z',
    };

    const unrelatedDuckDbSource: VerifiedProblemSource = {
      platform: 'github',
      repo: 'duckdb/duckdb',
      url: 'https://github.com/duckdb/duckdb/issues/14200',
      title: 'DuckDB Parquet export fails on nested struct column types',
      reactions: 12,
      verifiedHttpStatus: 200,
      verifiedAt: '2026-05-01T00:00:00Z',
    };

    expect(doesSourceMatchProblem(faissTitle, faissSummary, faissSoSource)).toBe(true);
    expect(doesSourceMatchProblem(faissTitle, faissSummary, unrelatedDuckDbSource)).toBe(false);

    const verified = verifyLinksMatchProblem(faissTitle, faissSummary, [
      faissSoSource,
      unrelatedDuckDbSource,
    ]);
    expect(verified).toHaveLength(1);
    expect(verified[0].url).toContain('stackoverflow.com');
    expect(verified.some((s) => s.url.includes('duckdb/duckdb'))).toBe(false);
  });

  it('detects greetings/meta questions ("Hey", "What llm is this") and NEVER triggers web search', async () => {
    expect(isConversationalOrMetaMessage('Hey')).toBe(true);
    expect(isConversationalOrMetaMessage('hi there!')).toBe(true);
    expect(isConversationalOrMetaMessage('What llm is this?')).toBe(true);
    expect(isConversationalOrMetaMessage('Which model are you running?')).toBe(true);
    expect(
      isConversationalOrMetaMessage('How should we benchmark Presidio vs regex on company logs?'),
    ).toBe(false);

    // Ensure runLabChatTurn makes ZERO outbound fetch calls on "Hey" even with docs_research enabled
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const mockAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: 'Hey! Ready to brainstorm your PII log redaction lab.',
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 25 },
        }),
      },
    } as unknown as GoogleGenAI;

    billingGuard.syncConfig({
      ...createDefaultBillingGuardConfig(),
      zeroBillMode: true,
      monthlyBudgetCapUsd: 0,
    });

    const result = await runLabChatTurn({
      ai: mockAi,
      mode: 'brainstorm',
      message: 'Hey',
      history: [],
      webSearchMode: 'docs_research',
      modelPreference: 'auto',
      labContext: {
        title: 'PII Log Redaction Before LLM',
        businessProblem: 'Scrub sensitive company logs without losing stack trace structure.',
      },
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.reply.citations || []).toHaveLength(0);
    expect(result.reply.groundedUsed).toBe(false);
    fetchSpy.mockRestore();
  });

  it('enforces strict domain allowlist for chat external lookup (zero generic web fallback)', () => {
    expect(isAllowlistedChatUrl('https://github.com/microsoft/presidio')).toBe(true);
    expect(isAllowlistedChatUrl('https://arxiv.org/abs/2401.12345')).toBe(true);
    expect(isAllowlistedChatUrl('https://stackoverflow.com/questions/123456')).toBe(true);
    expect(isAllowlistedChatUrl('https://docs.python.org/3/library/re.html')).toBe(true);
    expect(isAllowlistedChatUrl('https://random-seo-blog.example.com/ai-news')).toBe(false);
    expect(isAllowlistedChatUrl('https://news.ycombinator.com/item?id=12345')).toBe(false);
  });
});

describe('Admin Auth Middleware Tests (401 / 403 / 200)', () => {
  function makeRes() {
    const res = {
      statusCode: 200,
      body: null as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.body = payload;
        return this;
      },
    };
    return res;
  }

  it('returns 401 when Authorization Bearer header is missing', async () => {
    const mw = createRequireAdminAuth(vi.fn());
    const req = { headers: {} } as unknown as express.Request;
    const res = makeRes();
    const next = vi.fn();
    await mw(req, res as unknown as express.Response, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 403 when verified user is not the admin email', async () => {
    const mw = createRequireAdminAuth(
      vi.fn().mockRejectedValue(new Error('Forbidden: not an admin account.')),
    );
    const req = {
      headers: { authorization: 'Bearer valid-non-admin-token' },
    } as unknown as express.Request;
    const res = makeRes();
    const next = vi.fn();
    await mw(req, res as unknown as express.Response, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 401 when Firebase token is expired or invalid', async () => {
    const mw = createRequireAdminAuth(vi.fn().mockRejectedValue(new Error('Invalid token')));
    const req = {
      headers: { authorization: 'Bearer bad-token' },
    } as unknown as express.Request;
    const res = makeRes();
    const next = vi.fn();
    await mw(req, res as unknown as express.Response, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next() after verifying a valid admin Bearer token', async () => {
    const verifier = vi
      .fn()
      .mockResolvedValue({ uid: 'uid_admin', email: 'pushkarajchaudhary@gmail.com' });
    const mw = createRequireAdminAuth(verifier);
    const req = {
      headers: { authorization: 'Bearer valid-admin-token' },
    } as unknown as express.Request;
    const res = makeRes();
    const next = vi.fn();
    await mw(req, res as unknown as express.Response, next);
    expect(verifier).toHaveBeenCalledWith('valid-admin-token');
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
  });
});

describe('Execution Tier Classifier & Manual Override', () => {
  it('routes CPU-native PDF & PII Python tasks to github_actions_cpu by default', () => {
    const pdf = classifyLabExecutionTier({
      title: 'Extracting complex multi-column tables from financial PDFs',
      problemText: 'Compare pdfplumber vs pymupdf table extraction fidelity.',
    });
    expect(pdf.tier).toBe('github_actions_cpu');
    expect(pdf.suggestedLibraries).toContain('pdfplumber');

    const pii = classifyLabExecutionTier({
      title: 'Redact PII from company logs before sending to LLM',
      problemText: 'Benchmark presidio-analyzer + regex redaction speed and recall.',
    });
    expect(pii.tier).toBe('github_actions_cpu');
    expect(pii.suggestedLibraries).toContain('presidio-analyzer');
  });

  it('routes GPU / PyTorch / interactive file upload workloads to colab_heavy', () => {
    const gpu = classifyLabExecutionTier({
      title: 'Quantizing 8B LLM with bitsandbytes and PyTorch CUDA',
      problemText: 'Measure VRAM usage on T4 GPU.',
    });
    expect(gpu.tier).toBe('colab_heavy');

    const interactive = classifyLabExecutionTier({
      title: 'Simple CSV cleaner',
      interactiveFileWork: true,
    });
    expect(interactive.tier).toBe('colab_heavy');
  });

  it('routes pure numpy/SQL checks to browser_quick and respects manual overrides', () => {
    const quick = classifyLabExecutionTier({
      title: 'Monte Carlo A/B test simulation in pure Python numpy',
      problemText: 'Lightweight statistical power calculation.',
    });
    expect(quick.tier).toBe('browser_quick');

    const overridden = resolveEffectiveExecutionTier({
      title: 'PDF table extraction',
      businessProblem: 'Extract tables with pdfplumber',
      executionTier: 'github_actions_cpu',
      executionTierOverride: 'colab_heavy',
    });
    expect(overridden.tier).toBe('colab_heavy');
    expect(overridden.isOverridden).toBe(true);
  });
});

describe('7-Dimension Code-Computed Rubric, Prior Art & Layer-1 Bug Noise Filter', () => {
  it('computes 7-dimension absolute total score without forced spread and annotates rank/percentile separately', () => {
    const perfect7: Omit<ProblemRubric, 'totalScore'> = {
      frequencyRecency: { score: 5, rationale: 'Code' },
      unansweredGap: { score: 5, rationale: 'Code' },
      priorArt: { score: 5, rationale: 'Greenfield' },
      measurability: { score: 5, rationale: 'Clear KPI' },
      generalizability: { score: 5, rationale: 'Broadly useful' },
      stackFit: { score: 5, rationale: 'Fits' },
      freeCompute: { score: 5, rationale: 'CPU' },
    };
    expect(computeWeightedRubricScore(perfect7)).toBe(100);

    const lowPriorArt = scorePriorArtFromLinks([
      {
        platform: 'github_repo',
        title: 'established/tool',
        url: 'https://github.com/established/tool',
        stars: 18000,
      },
      {
        platform: 'stackoverflow_accepted',
        title: 'Accepted canonical answer',
        url: 'https://stackoverflow.com/questions/1',
        score: 42,
      },
    ]);
    const greenfieldPriorArt = scorePriorArtFromLinks([]);
    expect(greenfieldPriorArt.score).toBeGreaterThan(lowPriorArt.score + 3);

    // Code-computed engagement/recency/unanswered metrics
    const now = Date.parse('2026-05-01T00:00:00Z');
    const hot = computeDeterministicMetricsDimensions(
      [
        {
          platform: 'stackoverflow',
          url: 'https://stackoverflow.com/questions/999',
          title: 'Unanswered PII redaction question',
          createdAt: '2026-04-28T00:00:00Z',
          views: 4200,
          answerCount: 0,
          hasAcceptedAnswer: false,
          verifiedHttpStatus: 200,
          verifiedAt: '2026-05-01T00:00:00Z',
        },
      ],
      now,
    );
    const stale = computeDeterministicMetricsDimensions(
      [
        {
          platform: 'stackoverflow',
          url: 'https://stackoverflow.com/questions/111',
          title: 'Old answered question',
          createdAt: '2022-01-01T00:00:00Z',
          views: 30,
          answerCount: 4,
          hasAcceptedAnswer: true,
          verifiedHttpStatus: 200,
          verifiedAt: '2026-05-01T00:00:00Z',
        },
      ],
      now,
    );
    expect(hot.frequencyRecency.score).toBeGreaterThan(stale.frequencyRecency.score + 2);
    expect(hot.unansweredGap.score).toBeGreaterThan(stale.unansweredGap.score + 2);
    expect(hot.computedInCode.views).toBe(4200);

    // Annotate rank & percentile without distorting absolute totalScore
    const makeCand = (id: string, score: number): ProblemCandidate => ({
      id,
      title: id,
      anonymizedSummary: id,
      stackTags: [],
      genericDirection: '',
      sources: [],
      rubric: { ...perfect7, totalScore: score },
      status: 'new',
      discoveredAt: '2026-05-01T00:00:00Z',
      updatedAt: '2026-05-01T00:00:00Z',
    });
    const annotated = annotateRankAndPercentile([makeCand('a', 42), makeCand('b', 78)]);
    expect(annotated[0].id).toBe('b');
    expect(annotated[0].rank).toBe(1);
    expect(annotated[0].rubric.totalScore).toBe(78); // Unchanged absolute score!
    expect(annotated[1].rank).toBe(2);
    expect(annotated[1].rubric.totalScore).toBe(42);

    const { visible, hiddenBelowThreshold } = filterProblemsByMinScore(annotated, 50);
    expect(visible.map((p) => p.id)).toEqual(['b']);
    expect(hiddenBelowThreshold.map((p) => p.id)).toEqual(['a']);
  });

  it('filters bug/install/version noise deterministically in Layer-1 before LLM', () => {
    const { kept, filteredOut } = filterOutBugReportNoise([
      {
        id: '1',
        platform: 'github',
        title: 'ModuleNotFoundError: No module named langchain_core after pip install',
        url: 'https://github.com/x/y/issues/1',
        labels: ['bug'],
      },
      {
        id: '2',
        platform: 'github',
        title: 'AttributeError in v0.3 release on Windows 11',
        url: 'https://github.com/x/y/issues/2',
        labels: [],
      },
      {
        id: '3',
        platform: 'stackoverflow',
        title: 'How to scrub sensitive PII from structured JSON company logs before LLM calls',
        url: 'https://stackoverflow.com/questions/7777',
        labels: [],
      },
    ]);
    expect(kept.map((k) => k.id)).toEqual(['3']);
    expect(filteredOut).toHaveLength(2);
    expect(filteredOut[0].layer).toBe('rule');
    expect(filteredOut[0].rule).toContain('label:bug');
  });

  it('scores recent unanswered high-view Stack Overflow problems higher than stale answered ones', () => {
    const now = Date.parse('2026-05-01T00:00:00Z');
    const hotUnanswered = computeDeterministicPreScore(
      {
        platform: 'stackoverflow',
        title: 'How to fix text-to-sql hallucination and slow DuckDB schema indexing',
        createdAt: '2026-04-28T00:00:00Z',
        views: 3500,
        answerCount: 0,
        hasAcceptedAnswer: false,
        tags: ['text-to-sql', 'duckdb'],
      },
      now,
    );
    const oldAnswered = computeDeterministicPreScore(
      {
        platform: 'stackoverflow',
        title: 'Simple syntax question',
        createdAt: '2023-01-01T00:00:00Z',
        views: 40,
        answerCount: 5,
        hasAcceptedAnswer: true,
        tags: [],
      },
      now,
    );
    expect(hotUnanswered).toBeGreaterThan(oldAnswered + 35);
  });
});

describe('Billing-Aware Personal Caps & 429 Backoff + Model Fallback', () => {
  it('elevates personal caps ONLY when zeroBillMode=true AND monthlyBudgetCapUsd=0', () => {
    const freeOnly = resolveEffectiveGeminiCaps({
      ...createDefaultBillingGuardConfig(),
      zeroBillMode: true,
      monthlyBudgetCapUsd: 0,
    });
    expect(freeOnly.capsElevatedForNoBilling).toBe(true);
    expect(freeOnly.flashLiteDailyCap).toBeGreaterThanOrEqual(100);

    const billingAttached = resolveEffectiveGeminiCaps({
      ...createDefaultBillingGuardConfig(),
      zeroBillMode: true,
      monthlyBudgetCapUsd: 5,
    });
    expect(billingAttached.capsElevatedForNoBilling).toBe(false);
    expect(billingAttached.flashLiteDailyCap).toBeLessThanOrEqual(40);
    expect(billingAttached.hydrogenDailyCap).toBeLessThanOrEqual(15);
  });

  it('retries on 429 and falls back from Hydrogen to Flash-Lite cleanly', async () => {
    billingGuard.syncConfig({
      ...createDefaultBillingGuardConfig(),
      zeroBillMode: true,
      monthlyBudgetCapUsd: 0,
    });

    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 }))
      .mockRejectedValueOnce(Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 }))
      .mockResolvedValueOnce({
        text: 'Recovered on Flash-Lite!',
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 15 },
      });

    const mockAi = { models: { generateContent } } as unknown as GoogleGenAI;

    const res = await generateWithBackoffAndFallback({
      ai: mockAi,
      endpoint: '/api/test/fallback',
      preferredModel: 'gemini-3-flash-preview',
      fallbackModel: 'gemini-2.5-flash-lite',
      contents: 'Generate Python test',
      maxRetries: 1,
      baseDelayMs: 50,
    });

    expect(res.modelUsed).toBe('gemini-2.5-flash-lite');
    expect(res.fallbackNotice).toContain('rate limit');
    expect(res.response.text).toBe('Recovered on Flash-Lite!');
  });
});

describe('6-Part Context Pack, Anonymizer, Safety Scanner & Mandatory Output Stripping', () => {
  it('includes problem, metric, active excerpts, plan, cells, and errors while omitting excluded URLs', () => {
    const ctxText = buildCompactLabContext({
      title: 'PII Log Scrubber',
      businessProblem: 'Scrub PII from logs.',
      successMetric: 'Recall >= 0.98',
      currentPlan: 'Step 1 synthetic logs',
      excludedSourceUrls: ['https://excluded.example.com/bad'],
      problemRef: {
        problemId: 'p1',
        title: 'PII Log Scrubber',
        anonymizedSummary: 'Scrubbing logs',
        genericDirection: 'Regex + Presidio',
        stackTags: ['pii'],
        rubricTotal: 80,
        sources: [
          {
            platform: 'stackoverflow',
            url: 'https://stackoverflow.com/questions/123',
            title: 'Keep me',
            apiExcerpt: 'API excerpt text',
            verifiedHttpStatus: 200,
            verifiedAt: '2026-05-01T00:00:00Z',
          },
          {
            platform: 'github',
            url: 'https://excluded.example.com/bad',
            title: 'Drop me',
            verifiedHttpStatus: 200,
            verifiedAt: '2026-05-01T00:00:00Z',
          },
        ],
      },
      cells: makeSampleSession().cells,
      pinnedMetrics: makeSampleSession().pinnedMetrics,
    });

    expect(ctxText).toContain('Scrub PII from logs.');
    expect(ctxText).toContain('Recall >= 0.98');
    expect(ctxText).toContain('Step 1 synthetic logs');
    expect(ctxText).toContain('API excerpt text');
    expect(ctxText).not.toContain('excluded.example.com');
  });

  it('redacts emails, reddit handles, @mentions, and blocks private/internal/non-HTTPS URLs', () => {
    const raw =
      'Posted by johndoe_99 and u/alice_dev (@bob_eng): contact team@company.io for details.';
    const clean = anonymizeText(raw);
    expect(clean).not.toContain('johndoe_99');
    expect(clean).not.toContain('u/alice_dev');
    expect(clean).not.toContain('@bob_eng');
    expect(clean).not.toContain('team@company.io');

    expect(isSafePublicHttpsUrl('https://github.com/duckdb/duckdb/issues/1')).toBe(true);
    expect(isSafePublicHttpsUrl('http://github.com/duckdb/duckdb')).toBe(false);
    expect(isSafePublicHttpsUrl('https://localhost:3000/api/health')).toBe(false);
    expect(isSafePublicHttpsUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
  });

  it('hard-blocks leaked API keys and strips notebook outputs unconditionally before push', () => {
    const leakyFiles = [
      {
        path: 'notebook.ipynb',
        description: 'test',
        content: [
          'GEMINI_KEY = "AIzaSyD1234567890abcdefGHIJKLMNOPQRSTUV123"',
          'GH = "ghp_1234567890abcdefghijklmnopqrstuvwx12"',
          'AWS = "AKIAIOSFODNN7EXAMPLE"',
        ].join('\n'),
      },
    ];
    const report = scanBundleForSafety(leakyFiles);
    expect(report.passed).toBe(false);
    expect(report.criticalCount).toBeGreaterThanOrEqual(3);

    // Strip outputs even if caller passes a notebook containing raw stdout/base64 outputs
    const dirtyNb = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      cells: [
        {
          cell_type: 'code',
          execution_count: 7,
          source: ['print("ok")'],
          outputs: [{ output_type: 'stream', name: 'stdout', text: ['SECRET_STDOUT_LEAK'] }],
        },
      ],
    });
    const stripped = stripNotebookOutputs(dirtyNb);
    expect(stripped).not.toContain('SECRET_STDOUT_LEAK');
    const parsedStripped = JSON.parse(stripped);
    expect(parsedStripped.cells[0].outputs).toEqual([]);
    expect(parsedStripped.cells[0].execution_count).toBeNull();

    const sanitizedPush = prepareSanitizedPushFiles([
      { path: 'notebook.ipynb', content: dirtyNb, description: 'nb' },
    ]);
    expect(sanitizedPush[0].content).not.toContain('SECRET_STDOUT_LEAK');
  });

  it('labels Colab file upload helper strictly as synthetic or public files only', () => {
    expect(COLAB_FILE_UPLOAD_HELPER_CELL.toLowerCase()).toContain('synthetic or public files only');
    const session = makeSampleSession({ includeFileUploadHelper: true });
    const bundle = buildReproducibilityBundle(session, {
      stripOutputs: true,
      includeFileUploadHelper: true,
      githubOwner: 'pushkaraj',
      githubRepo: 'ai-labs',
      githubBranch: 'main',
    });
    const nbRaw = bundle.files.find((f) => f.path === 'notebook.ipynb')!.content;
    expect(nbRaw.toLowerCase()).toContain('synthetic or public files only');
    expect(nbRaw).not.toContain('cloudflared');
    expect(nbRaw).not.toContain('FastAPI');

    const reqs = bundle.files.find((f) => f.path === 'requirements.txt')!.content;
    expect(reqs).toContain('duckdb');
    expect(inferPipPackagesFromCells(session.cells, [])).toContain('rank-bm25');
  });

  it('persists compact bounded cell run results while stripping base64 charts and parent chatHistory before Firestore save', () => {
    const session = makeSampleSession({
      chatHistory: [
        {
          id: 'm1',
          role: 'user',
          mode: 'brainstorm',
          text: 'Test message',
          createdAt: '2026-05-01T12:00:00Z',
        },
      ],
    });
    const sanitized = sanitizeLabForFirestore(session);
    expect(sanitized.cells[0].lastRun).toBeDefined();
    expect(sanitized.cells[0].lastRun?.parsedMetrics).toEqual({ recall_at_5: 0.91, p95_ms: 84.2 });
    expect(sanitized.cells[0].lastRun?.stdout.length).toBeLessThanOrEqual(1800);
    expect(sanitized.cells[0].lastRun?.chartDataUrl).toBeUndefined();
    expect(sanitized.chatHistory).toEqual([]);
    expect(JSON.stringify(sanitized)).not.toContain('data:image/png;base64');
  });

  it('computes guided progression and parses Colab .ipynb summaries cleanly', () => {
    expect(computeGuidedLabStep(makeSampleSession({ businessProblem: '' })).step).toBe(1);
    expect(
      computeGuidedLabStep(makeSampleSession({ pinnedMetrics: [], pinnedTakeaways: [] })).step,
    ).toBe(3);

    const fakeColabIpynb = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      cells: [
        {
          cell_type: 'code',
          id: 'lab_repro_helper',
          source: [COLAB_REPRO_HELPER_CELL],
          outputs: [
            {
              output_type: 'stream',
              name: 'stdout',
              text: [
                '[LAB_ENV_JSON] {"pythonVersion":"3.11.10","hardware":"Tesla T4","runtime":"Google Colab"}\n',
              ],
            },
          ],
        },
        {
          cell_type: 'code',
          metadata: { lab_cell_id: 'cell_1', lab_cell_title: 'Hybrid Retrieval Benchmark' },
          source: ['print("hi")\n'],
          outputs: [
            {
              output_type: 'stream',
              name: 'stdout',
              text: [
                'RAW_COLAB_STDOUT_TABLE_DUMP_99999\n',
                '[LAB_RESULT_JSON] {"recall_at_5": 0.94, "latency_ms": 72.1}\n',
              ],
            },
          ],
        },
      ],
    });

    const summary = parseColabSummaryFromIpynb(fakeColabIpynb, makeSampleSession().cells);
    expect(summary.envPatch.hardware).toContain('Tesla T4');
    expect(summary.importedMetrics.map((m) => m.key)).toEqual(['recall_at_5', 'latency_ms']);
    expect(JSON.stringify(summary)).not.toContain('RAW_COLAB_STDOUT_TABLE_DUMP_99999');
  });

  it('guarantees sanitizeLabForFirestore satisfies every firestore.rules constraint and includes run_experiment.py for Actions', () => {
    const longColabGithubUrl =
      'https://colab.research.google.com/github/pushkaraj/lab-' +
      'a'.repeat(110) +
      '/blob/main/labs/' +
      'b'.repeat(120) +
      '/notebook.ipynb';

    const dirtySession = makeSampleSession({
      title: '   ',
      field: '   ',
      status: 'unknown_status' as LabSession['status'],
      preferredModelTier: 'invalid' as LabSession['preferredModelTier'],
      executionTierOverride: 'bad_override' as LabSession['executionTierOverride'],
      chatMessageCount: Number.NaN,
      signalIds: ['sig_1', 123 as unknown as string, ''],
      colabSync: {
        driveFileId: 'github-public',
        driveFileName: 'test.ipynb',
        colabUrl: longColabGithubUrl.slice(0, 340),
        lastSyncedAt: '2026-05-01T12:00:00Z',
      },
      githubSync: {
        owner: 'pushkaraj',
        repo: 'lab-demo',
        branch: 'main',
        folderPath: 'labs/demo',
        repoFolderUrl: 'https://github.com/pushkaraj/lab-demo/tree/main/labs/demo',
        colabGithubUrl: longColabGithubUrl.slice(0, 340),
        lastPushedAt: 'bad',
      },
      actionsRun: {
        owner: 'pushkaraj',
        repo: 'lab-demo',
        branch: 'main',
        workflowFile: '.github/workflows/run-lab.yml',
        status: 'queued',
        runId: Number.NaN,
        runUrl: 'https://github.com/pushkaraj/lab-demo/actions/runs/123',
      },
    });

    const clean = sanitizeLabForFirestore(dirtySession);
    expect(clean.title.length).toBeGreaterThanOrEqual(1);
    expect(clean.field.length).toBeGreaterThanOrEqual(1);
    expect(clean.status).toBe('researching');
    expect(clean.preferredModelTier).toBe('auto');
    expect(clean.executionTierOverride).toBeUndefined();
    expect(Number.isFinite(clean.chatMessageCount)).toBe(true);
    expect(clean.signalIds).toEqual(['sig_1', '123']);
    expect(clean.colabSync?.colabUrl.length).toBeLessThanOrEqual(340);
    expect(clean.githubSync?.lastPushedAt).toBeUndefined();
    expect(clean.actionsRun?.runId).toBeUndefined();

    // Also omit partial/invalid colabSync cleanly rather than violating rules
    const brokenSyncClean = sanitizeLabForFirestore(
      makeSampleSession({
        colabSync: {
          driveFileId: '',
          driveFileName: 'x.ipynb',
          colabUrl: 'https://evil.example.com/not-colab',
        },
      }),
    );
    expect(brokenSyncClean.colabSync).toBeUndefined();

    // Ensure Actions bundle always includes run_experiment.py when includeActionsRunner: true
    const actionsBundle = buildReproducibilityBundle(makeSampleSession(), {
      stripOutputs: true,
      includeActionsRunner: true,
      githubOwner: 'pushkaraj',
      githubRepo: 'lab-demo',
      githubBranch: 'main',
    });
    const runner = actionsBundle.files.find((f) => f.path === 'run_experiment.py');
    expect(runner).toBeDefined();
    expect(runner?.content).toContain('def main()');
  });
});
