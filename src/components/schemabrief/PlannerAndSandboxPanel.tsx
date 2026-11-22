import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  KeyRound,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Table2,
} from 'lucide-react';
import { buildChartPayloadFromResult } from '../../engine/autoDashboard.ts';
import { generateSqlViaByok } from '../../engine/byokClient.ts';
import { DEMO_PRESET_QUESTIONS } from '../../engine/demoFundSchema.ts';
import { ensureDemoDatabaseLoaded, executeDuckDbSql } from '../../engine/duckdbSandbox.ts';
import {
  generateLocalTextToSql,
  suggestQuestionsForSchema,
} from '../../engine/localTextToSql.ts';
import { validateSqlAgainstSchema } from '../../engine/sqlValidator.ts';
import type {
  AnalyzedSchema,
  ByokConfig,
  CompiledBrief,
  DuckDbQueryResult,
  QueryPlan,
  SqlDialect,
} from '../../engine/types.ts';
import { ChartCard, exportRowsToCsv } from './ChartCard.tsx';
import { TabExplainerBanner } from './TabExplainerBanner.tsx';

const DIALECTS: SqlDialect[] = [
  'DuckDB',
  'PostgreSQL',
  'MySQL',
  'SQL Server',
  'Oracle',
  'Snowflake',
];

interface PlannerAndSandboxPanelProps {
  schema: AnalyzedSchema;
  question: string;
  dialect: SqlDialect;
  plan: QueryPlan;
  brief: CompiledBrief;
  canRunInDuckDb: boolean;
  byok: ByokConfig;
  bannerDismissed: boolean;
  onDismissBanner: () => void;
  injectedSql?: { sql: string; nonce: number } | null;
  onQuestionChange: (q: string) => void;
  onDialectChange: (d: SqlDialect) => void;
  onOpenSettings: () => void;
  onInspectOnGraph: () => void;
}

export function PlannerAndSandboxPanel({
  schema,
  question,
  dialect,
  plan,
  brief,
  canRunInDuckDb,
  byok,
  bannerDismissed,
  onDismissBanner,
  injectedSql,
  onQuestionChange,
  onDialectChange,
  onOpenSettings,
  onInspectOnGraph,
}: PlannerAndSandboxPanelProps) {
  const [copiedBrief, setCopiedBrief] = useState(false);
  const [showBriefDrawer, setShowBriefDrawer] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<'builder' | 'sandbox'>('builder');

  // Interactive Table Selection (empty array = Auto-select via Fuse.js)
  const [pinnedTables, setPinnedTables] = useState<string[]>([]);

  // Reset pinned tables if the schema changes completely
  useEffect(() => {
    setPinnedTables((prev) =>
      prev.filter((name) => schema.tables.some((t) => t.name === name)),
    );
  }, [schema.tables]);

  // 100% Browser-Local Deterministic Text-to-SQL (Zero LLM: Fuse.js + sql-formatter + node-sql-parser)
  const localSqlResult = useMemo(
    () =>
      generateLocalTextToSql(
        schema,
        question,
        dialect,
        pinnedTables.length > 0 ? pinnedTables : undefined,
      ),
    [schema, question, dialect, pinnedTables],
  );

  // Dynamic example questions tailored to the user's ACTUAL loaded tables & columns
  const exampleQuestions = useMemo(() => {
    if (schema.sourceKind === 'demo') return DEMO_PRESET_QUESTIONS;
    return suggestQuestionsForSchema(schema);
  }, [schema]);

  // BYOK generation state (optional fallback)
  const [generatingByok, setGeneratingByok] = useState(false);
  const [byokError, setByokError] = useState('');

  // SQL Sandbox + AST Validator state
  const [sqlText, setSqlText] = useState(localSqlResult.sql);
  const [userEditedSql, setUserEditedSql] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [runningDuckDb, setRunningDuckDb] = useState(false);
  const [duckError, setDuckError] = useState('');
  const [queryResult, setQueryResult] = useState<DuckDbQueryResult | null>(null);
  const [resultView, setResultView] = useState<'table' | 'chart'>('table');

  useEffect(() => {
    if (!userEditedSql) {
      setSqlText(localSqlResult.sql);
      setQueryResult(null);
      setDuckError('');
    }
  }, [localSqlResult.sql, userEditedSql]);

  useEffect(() => {
    if (injectedSql?.sql) {
      setSqlText(injectedSql.sql);
      setUserEditedSql(true);
      setQueryResult(null);
      setDuckError('');
      setMobilePanel('sandbox');
    }
  }, [injectedSql]);

  const validation = useMemo(
    () => validateSqlAgainstSchema(sqlText, schema, dialect),
    [sqlText, schema, dialect],
  );

  const resultChartPayload = useMemo(() => {
    if (!queryResult || queryResult.rows.length === 0 || queryResult.columns.length < 2) {
      return null;
    }
    return buildChartPayloadFromResult(
      question.trim() || 'Query Result',
      sqlText,
      queryResult,
    );
  }, [queryResult, question, sqlText]);

  const byokConfigured = byok.provider === 'ollama' || Boolean(byok.apiKey.trim());

  const togglePinnedTable = (tableName: string) => {
    setUserEditedSql(false);
    setPinnedTables((prev) =>
      prev.includes(tableName)
        ? prev.filter((t) => t !== tableName)
        : [...prev, tableName],
    );
  };

  const handleCopyBrief = async () => {
    try {
      await navigator.clipboard.writeText(brief.promptText);
      setCopiedBrief(true);
      window.setTimeout(() => setCopiedBrief(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(sqlText);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleByokGenerate = async () => {
    if (!byokConfigured) {
      onOpenSettings();
      return;
    }
    setGeneratingByok(true);
    setByokError('');
    try {
      const { sql } = await generateSqlViaByok(byok, brief.promptText);
      if (sql) {
        setSqlText(sql);
        setUserEditedSql(true);
        setQueryResult(null);
      }
    } catch (err) {
      setByokError(err instanceof Error ? err.message : 'BYOK generation failed.');
    } finally {
      setGeneratingByok(false);
    }
  };

  const handleRunDuckDb = async (overrideSql?: string) => {
    const candidateSql = (overrideSql ?? sqlText).trim();
    const check = overrideSql
      ? validateSqlAgainstSchema(candidateSql, schema, dialect)
      : validation;
    if (!check.readOnlySafe) {
      setDuckError('Blocked by AST safety check: Only read-only SELECT / WITH queries can run.');
      return;
    }
    setRunningDuckDb(true);
    setDuckError('');
    try {
      if (schema.sourceKind === 'demo') {
        await ensureDemoDatabaseLoaded(false);
      }
      let runnableSql = candidateSql;
      if (/^SELECT\s+TOP\s+(\d+)\s+/i.test(runnableSql)) {
        const m = runnableSql.match(/^SELECT\s+TOP\s+(\d+)\s+/i);
        if (m) {
          runnableSql = `${runnableSql.replace(/^SELECT\s+TOP\s+\d+\s+/i, 'SELECT ').replace(/;\s*$/, '')} LIMIT ${m[1]};`;
        }
      }
      runnableSql = runnableSql.replace(/\bFETCH\s+FIRST\s+(\d+)\s+ROWS\s+ONLY\b/gi, 'LIMIT $1');

      const result = await executeDuckDbSql(runnableSql);
      setQueryResult(result);
      setResultView('table');
    } catch (err) {
      setDuckError(err instanceof Error ? err.message : 'DuckDB-Wasm query execution failed.');
    } finally {
      setRunningDuckDb(false);
    }
  };

  const { breakdown } = localSqlResult;

  return (
    <div>
      <TabExplainerBanner
        message="100% In-Browser Text-to-SQL (Zero LLM). Pick your tables or let the fuzzy matcher auto-select them, type a plain-English question, and run formatted, AST-verified SQL locally."
        dismissed={bannerDismissed}
        onDismiss={onDismissBanner}
      />

      {/* Mobile-only clean panel switcher */}
      <div className="xl:hidden mb-4 grid grid-cols-2 p-1 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)]/70">
        <button
          type="button"
          onClick={() => setMobilePanel('builder')}
          className={`cursor-pointer min-h-[40px] rounded-md text-[13px] font-medium transition-colors ${
            mobilePanel === 'builder'
              ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
              : 'text-[var(--muted)]'
          }`}
        >
          1. Text-to-SQL
        </button>
        <button
          type="button"
          onClick={() => setMobilePanel('sandbox')}
          className={`cursor-pointer min-h-[40px] rounded-md text-[13px] font-medium transition-colors ${
            mobilePanel === 'sandbox'
              ? 'bg-[var(--surface)] text-[var(--fg)] shadow-2xs'
              : 'text-[var(--muted)]'
          }`}
        >
          2. SQL &amp; Results
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: 100% Local Text-to-SQL Compiler + Interactive Table Selector */}
        <section
          className={`${
            mobilePanel === 'builder' ? 'block' : 'hidden xl:block'
          } xl:col-span-6 border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden`}
        >
          <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-serif text-[18px] font-medium text-[var(--fg)] leading-tight">
                Local Text-to-SQL Engine
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                Zero LLM · fuzzy schema matching + safe joins + AST check in-browser
              </p>
            </div>

            <select
              aria-label="Target SQL dialect"
              value={dialect}
              onChange={(e) => {
                onDialectChange(e.target.value as SqlDialect);
                setUserEditedSql(false);
              }}
              className="h-8 px-2.5 border border-[var(--border)] bg-[var(--bg)] rounded-md font-mono text-[12px] text-[var(--fg)] cursor-pointer"
            >
              {DIALECTS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div className="p-4 space-y-4">
            {/* Step 1: Plain-English Question Input */}
            <div className="space-y-2">
              <label htmlFor="sb-question" className="block text-[12.5px] font-medium text-[var(--fg)]">
                Ask in plain English
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="sb-question"
                  type="text"
                  value={question}
                  onChange={(e) => {
                    onQuestionChange(e.target.value);
                    setUserEditedSql(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canRunInDuckDb) {
                      e.preventDefault();
                      setUserEditedSql(false);
                      setSqlText(localSqlResult.sql);
                      void handleRunDuckDb(localSqlResult.sql);
                    }
                  }}
                  placeholder='e.g., "Top 5 funds by total AUM for UCITS with AUM over 2B"'
                  className="flex-1 min-h-[42px] px-3.5 border border-[var(--border-strong)] bg-[var(--bg)] rounded-lg text-[13.5px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                {canRunInDuckDb && (
                  <button
                    type="button"
                    disabled={runningDuckDb || !localSqlResult.validation.readOnlySafe}
                    onClick={() => {
                      setUserEditedSql(false);
                      setSqlText(localSqlResult.sql);
                      setMobilePanel('sandbox');
                      void handleRunDuckDb(localSqlResult.sql);
                    }}
                    className="cursor-pointer min-h-[42px] px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-medium hover:brightness-105 disabled:opacity-45 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Run</span>
                  </button>
                )}
              </div>

              {exampleQuestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--muted)]">
                  <span>Try:</span>
                  {exampleQuestions.map((preset, idx) => (
                    <span key={preset.question} className="inline-flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          onQuestionChange(preset.question);
                          setUserEditedSql(false);
                        }}
                        className={`cursor-pointer underline underline-offset-4 transition-colors ${
                          question === preset.question
                            ? 'text-[var(--accent-text)] decoration-[var(--accent)] font-medium'
                            : 'text-[var(--muted)] decoration-[var(--border-strong)] hover:text-[var(--fg)]'
                        }`}
                      >
                        {preset.label}
                      </button>
                      {idx < exampleQuestions.length - 1 && (
                        <span aria-hidden="true" className="text-[var(--border-strong)]">
                          ·
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Step 2: Interactive Table Selection Scope */}
            <div className="p-3.5 rounded-lg border border-[var(--border)] bg-[var(--bg)]/55 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12.5px] font-medium text-[var(--fg)]">
                  Table Selection{' '}
                  <span className="font-normal text-[var(--muted)]">
                    ({pinnedTables.length > 0 ? `${pinnedTables.length} pinned` : 'Auto-detect'})
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[12px]">
                  {pinnedTables.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPinnedTables([]);
                        setUserEditedSql(false);
                      }}
                      className="cursor-pointer text-[var(--accent-text)] hover:underline"
                    >
                      Switch to Auto-select
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onInspectOnGraph}
                    className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)] underline underline-offset-4"
                  >
                    View map
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-0.5">
                {schema.tables.map((t) => {
                  const isPinned = pinnedTables.includes(t.name);
                  const isUsedByEngine = localSqlResult.selectedTables.includes(t.name);
                  return (
                    <label
                      key={t.name}
                      className={`cursor-pointer flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border text-[12px] transition-colors ${
                        isPinned
                          ? 'border-[var(--accent)] bg-[var(--accent)]/8 text-[var(--fg)]'
                          : isUsedByEngine
                            ? 'border-emerald-600/35 bg-emerald-500/6 text-[var(--fg)]'
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={isPinned}
                          onChange={() => togglePinnedTable(t.name)}
                          className="accent-[var(--accent)] rounded shrink-0"
                        />
                        <span className="font-mono text-[11.5px] truncate">{t.name}</span>
                      </span>
                      <span className="font-mono text-[10.5px] shrink-0 text-[var(--muted)]">
                        {isPinned
                          ? 'pinned'
                          : isUsedByEngine
                            ? 'active'
                            : t.role === 'shadow'
                              ? 'shadow'
                              : t.rowCountHint !== undefined
                                ? `${t.rowCountHint}r`
                                : `${t.columns.length}c`}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Step 3: Transparent Local Compiler Breakdown */}
            <div className="py-3 border-y border-[var(--border)] space-y-2 text-[12.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--fg)]">Parsed Query Plan</span>
                <span className="font-mono text-[11.5px] text-[var(--muted)]">
                  intent: <span className="text-[var(--fg)]">{breakdown.intent}</span> · confidence:{' '}
                  <span
                    className={
                      localSqlResult.confidence === 'high'
                        ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                        : 'text-amber-600 dark:text-amber-400 font-medium'
                    }
                  >
                    {localSqlResult.confidence}
                  </span>
                </span>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-[12px]">
                <div className="flex gap-1.5">
                  <dt className="text-[var(--muted)] shrink-0">Tables:</dt>
                  <dd className="font-mono text-[var(--accent-text)] truncate">
                    {breakdown.tables.join(', ') || '—'}
                  </dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-[var(--muted)] shrink-0">Metrics:</dt>
                  <dd className="font-mono text-[var(--fg)] truncate">
                    {breakdown.metrics.join(', ') || '—'}
                  </dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-[var(--muted)] shrink-0">Grouped by:</dt>
                  <dd className="font-mono text-[var(--fg)] truncate">
                    {breakdown.dimensions.join(', ') || 'None (overall)'}
                  </dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-[var(--muted)] shrink-0">Filters:</dt>
                  <dd className="font-mono text-[var(--fg)] truncate">
                    {breakdown.filters.join(' AND ') || 'None'}
                  </dd>
                </div>
                {breakdown.joins.length > 0 && (
                  <div className="sm:col-span-2 flex gap-1.5">
                    <dt className="text-[var(--muted)] shrink-0">Joins:</dt>
                    <dd className="font-mono text-emerald-700 dark:text-emerald-400 truncate">
                      {breakdown.joins.join(' · ')}
                    </dd>
                  </div>
                )}
              </dl>

              {localSqlResult.notes.length > 0 && (
                <div className="pt-1 space-y-0.5 text-[12px] text-[var(--muted)]">
                  {localSqlResult.notes.map((n, i) => (
                    <p key={i}>• {n}</p>
                  ))}
                </div>
              )}
            </div>

            {/* Optional: Pruned AI Brief Compiler Drawer (for ChatGPT / Claude / Cursor / BYOK) */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowBriefDrawer((v) => !v)}
                  className="cursor-pointer inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--muted)] hover:text-[var(--fg)]"
                >
                  {showBriefDrawer ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  <span>
                    Optional: Copy Pruned Prompt Brief ({brief.tokenEstimate.toLocaleString()} tokens ·{' '}
                    {brief.savingsPct}% smaller)
                  </span>
                </button>
              </div>

              {showBriefDrawer && (
                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyBrief()}
                      className="cursor-pointer flex-1 min-w-[200px] h-9 px-3.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)] text-[12.5px] font-medium hover:border-[var(--accent)] inline-flex items-center justify-center gap-1.5"
                    >
                      {copiedBrief ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                          <span>Copied brief to clipboard</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy Brief for ChatGPT / Claude / Cursor</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleByokGenerate()}
                      disabled={generatingByok}
                      className="cursor-pointer h-9 px-3.5 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      {generatingByok ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Generating…</span>
                        </>
                      ) : (
                        <>
                          <KeyRound className="w-3.5 h-3.5" />
                          <span>{byokConfigured ? `Run BYOK (${byok.provider})` : 'Setup BYOK'}</span>
                        </>
                      )}
                    </button>
                  </div>

                  {byokError && <p className="text-[12px] text-rose-500">{byokError}</p>}

                  {plan.avoidShadowTables.length > 0 && (
                    <p className="text-[12px] text-rose-600 dark:text-rose-400 font-mono">
                      Brief guards against shadow table(s):{' '}
                      {plan.avoidShadowTables.map((s) => s.shadow).join(', ')}
                    </p>
                  )}

                  <pre className="p-3 border border-[var(--border)] bg-[var(--code-bg)] rounded-md font-mono text-[11.5px] leading-relaxed text-[var(--fg)] overflow-x-auto max-h-60 whitespace-pre-wrap">
                    {brief.promptText}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: Formatted SQL Editor, AST Validator, DuckDB Sandbox & Instant Chart */}
        <section
          className={`${
            mobilePanel === 'sandbox' ? 'block' : 'hidden xl:block'
          } xl:col-span-6 border border-[var(--border)] bg-[var(--surface)] rounded-xl overflow-hidden`}
        >
          <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-serif text-[18px] font-medium text-[var(--fg)] leading-tight">
                Generated SQL &amp; Local Sandbox
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                Formatted via <span className="font-mono">sql-formatter</span> · AST-checked via{' '}
                <span className="font-mono">node-sql-parser</span>
              </p>
            </div>

            <div className="flex items-center gap-2">
              {schema.sourceKind === 'demo' && (
                <button
                  type="button"
                  onClick={() => {
                    setSqlText(
                      `-- Fan-out trap test: joining on non-unique REGION multiplies SUM() totals\nSELECT i.INV_NM, SUM(t.AMT_GRS) AS inflated_total\nFROM INV_MST i\nJOIN TXN_HIST t ON i.REGION = t.REGION\nGROUP BY i.INV_NM;`,
                    );
                    setUserEditedSql(true);
                  }}
                  className="cursor-pointer h-7 px-2.5 rounded-md border border-rose-500/35 text-[12px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/8 whitespace-nowrap"
                >
                  Test trap
                </button>
              )}
              {userEditedSql && (
                <button
                  type="button"
                  onClick={() => {
                    setUserEditedSql(false);
                    setSqlText(localSqlResult.sql);
                  }}
                  className="cursor-pointer h-7 px-2 rounded-md text-[12px] text-[var(--muted)] hover:text-[var(--fg)] inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Sync</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleCopySql()}
                className="cursor-pointer h-7 px-2.5 rounded-md border border-[var(--border)] text-[12px] text-[var(--fg)] hover:border-[var(--border-strong)] inline-flex items-center gap-1"
              >
                {copiedSql ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[var(--muted)]" />
                )}
                <span>{copiedSql ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          {/* SQL Code Editor */}
          <div className="p-4 bg-[var(--code-bg)] border-b border-[var(--border)]">
            <textarea
              aria-label="SQL query to validate and run"
              rows={9}
              value={sqlText}
              onChange={(e) => {
                setSqlText(e.target.value);
                setUserEditedSql(true);
              }}
              spellCheck={false}
              className="w-full bg-transparent font-mono text-[12.5px] leading-relaxed text-[var(--fg)] focus:outline-none resize-y overflow-x-auto"
            />
          </div>

          {/* AST Verification Bar + Run Action */}
          <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
              {validation.readOnlySafe ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Read-only safe</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-medium">
                  <ShieldAlert className="w-4 h-4" />
                  <span>Write blocked</span>
                </span>
              )}

              {validation.valid ? (
                <span className="inline-flex items-center gap-1.5 text-[var(--muted)]">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                  <span>
                    AST verified ({validation.referencedTables.length} table
                    {validation.referencedTables.length === 1 ? '' : 's'})
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>
                    {validation.issues.filter((i) => i.severity === 'error').length} error(s)
                  </span>
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleRunDuckDb()}
              disabled={runningDuckDb || !canRunInDuckDb || !validation.readOnlySafe}
              title={
                canRunInDuckDb
                  ? 'Execute read-only SQL locally in DuckDB-Wasm'
                  : 'Upload a CSV/Excel/DuckDB file or load the sample database to execute SQL locally'
              }
              className="cursor-pointer h-9 px-4 rounded-md bg-[var(--fg)] text-[var(--bg)] text-[13px] font-medium hover:opacity-90 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {runningDuckDb ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Running…</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Run in DuckDB</span>
                </>
              )}
            </button>
          </div>

          {/* Validation Issues */}
          {validation.issues.length > 0 && (
            <div className="px-4 py-3 bg-[var(--bg)]/60 border-b border-[var(--border)] space-y-2">
              {validation.issues.map((issue, idx) => (
                <div
                  key={idx}
                  className={`flex items-start gap-2 text-[12.5px] ${
                    issue.severity === 'error'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-mono text-[11px] mr-1.5">[{issue.code}]</span>
                    <span>{issue.message}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Execution Error */}
          {duckError && (
            <div className="px-4 py-3 bg-rose-500/8 border-b border-rose-500/25 font-mono text-[12px] text-rose-600 dark:text-rose-400">
              {duckError}
            </div>
          )}

          {/* Results Panel: Table View OR Instant Chart View */}
          {queryResult && (
            <div className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--muted)] font-mono tabular-nums">
                <span>
                  {queryResult.rowCount.toLocaleString()} row
                  {queryResult.rowCount === 1 ? '' : 's'} · {queryResult.elapsedMs}ms local
                </span>

                <div className="flex items-center gap-2">
                  {resultChartPayload && (
                    <div className="inline-flex border border-[var(--border)] rounded-md p-0.5 bg-[var(--bg)] font-sans">
                      <button
                        type="button"
                        onClick={() => setResultView('table')}
                        className={`cursor-pointer px-2 py-0.5 rounded-[4px] text-[11.5px] inline-flex items-center gap-1 ${
                          resultView === 'table'
                            ? 'bg-[var(--surface)] text-[var(--fg)] font-medium shadow-2xs'
                            : 'text-[var(--muted)] hover:text-[var(--fg)]'
                        }`}
                      >
                        <Table2 className="w-3 h-3" />
                        <span>Table</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setResultView('chart')}
                        className={`cursor-pointer px-2 py-0.5 rounded-[4px] text-[11.5px] inline-flex items-center gap-1 ${
                          resultView === 'chart'
                            ? 'bg-[var(--surface)] text-[var(--fg)] font-medium shadow-2xs'
                            : 'text-[var(--muted)] hover:text-[var(--fg)]'
                        }`}
                      >
                        <BarChart3 className="w-3 h-3" />
                        <span>Chart</span>
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      exportRowsToCsv(queryResult.columns, queryResult.rows, 'schemabrief_query')
                    }
                    className="cursor-pointer inline-flex items-center gap-1 font-sans text-[12px] text-[var(--muted)] hover:text-[var(--fg)]"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>CSV</span>
                  </button>
                </div>
              </div>

              {resultView === 'chart' && resultChartPayload ? (
                <ChartCard chart={resultChartPayload} allowKindSwitch height={240} />
              ) : (
                <div className="overflow-x-auto border border-[var(--border)] rounded-md max-h-80">
                  <table className="w-full text-left border-collapse font-mono text-[11.5px] tabular-nums">
                    <thead>
                      <tr className="bg-[var(--bg)] border-b border-[var(--border)]">
                        {queryResult.columns.map((col) => (
                          <th
                            key={col}
                            className="px-3 py-2 font-medium text-[var(--muted)] whitespace-nowrap"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]/60">
                      {queryResult.rows.map((row, rIdx) => (
                        <tr key={rIdx} className="hover:bg-[var(--surface-alt)]/50">
                          {queryResult.columns.map((col) => {
                            const val = row[col];
                            const isNum = typeof val === 'number';
                            return (
                              <td
                                key={col}
                                className={`px-3 py-1.5 text-[var(--fg)] whitespace-nowrap ${
                                  isNum ? 'text-right' : 'text-left'
                                }`}
                              >
                                {isNum
                                  ? val.toLocaleString(undefined, { maximumFractionDigits: 4 })
                                  : val === null || val === undefined
                                    ? '—'
                                    : String(val)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
