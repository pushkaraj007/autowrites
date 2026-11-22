import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Calculator,
  Calendar,
  CheckCircle2,
  Hash,
  Loader2,
  Plus,
  Type,
  X,
} from 'lucide-react';
import type { ParsedTable } from '../../engine/types.ts';
import {
  addCalculatedColumnToTable,
  formatCellValue,
  previewCalculatedColumn,
  type ExactColumnProfile,
  type ExactTableProfile,
  type FormulaPreviewResult,
} from '../../engine/workbenchEngine.ts';

interface FormulaColumnSheetProps {
  open: boolean;
  profile: ExactTableProfile;
  onClose: () => void;
  onCreated: (updatedTable: ParsedTable, ddl: string, colName: string) => void;
}

type BuilderMode = 'quick' | 'fx';
type QuickRecipe = 'math' | 'discount' | 'ratio' | 'condition' | 'concat';

const EXCEL_FUNCTIONS: ReadonlyArray<{
  name: string;
  snippet: string;
  hint: string;
}> = [
  { name: 'IF', snippet: 'IF(col > 0, "Yes", "No")', hint: 'Conditional branch' },
  { name: 'ROUND', snippet: 'ROUND(col, 2)', hint: 'Round decimals' },
  { name: 'IFERROR', snippet: 'IFERROR(col, 0)', hint: 'Fallback if empty/error' },
  { name: 'CONCAT', snippet: 'CONCAT(col1, " - ", col2)', hint: 'Join text values' },
  { name: 'YEAR', snippet: 'YEAR(date_col)', hint: 'Extract year' },
  { name: 'MONTH', snippet: 'MONTH(date_col)', hint: 'Extract month' },
  { name: 'UPPER', snippet: 'UPPER(text_col)', hint: 'Uppercase text' },
  { name: 'LEFT', snippet: 'LEFT(text_col, 4)', hint: 'First N characters' },
];

const OPERATORS = ['+', '-', '*', '/', '(', ')'] as const;

function ColIcon({ col }: { col: ExactColumnProfile }) {
  if (col.isDate) return <Calendar className="w-3 h-3 text-sky-600 dark:text-sky-400 shrink-0" />;
  if (col.isNumeric) return <Hash className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  return <Type className="w-3 h-3 text-[var(--muted)] shrink-0" />;
}

export function FormulaColumnSheet({
  open,
  profile,
  onClose,
  onCreated,
}: FormulaColumnSheetProps) {
  const numCols = useMemo(() => profile.columns.filter((c) => c.isNumeric), [profile.columns]);
  const textCols = useMemo(
    () => profile.columns.filter((c) => !c.isNumeric && !c.isDate),
    [profile.columns],
  );
  const allColNames = useMemo(() => profile.columns.map((c) => c.name), [profile.columns]);

  const [builderMode, setBuilderMode] = useState<BuilderMode>('quick');
  const [colName, setColName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);

  // Quick No-Code Formula State
  const [recipe, setRecipe] = useState<QuickRecipe>('math');
  const [colA, setColA] = useState('');
  const [mathOp, setMathOp] = useState<'+' | '-' | '*' | '/'>('*');
  const [rightKind, setRightKind] = useState<'column' | 'number'>('column');
  const [colB, setColB] = useState('');
  const [constNum, setConstNum] = useState('10');
  const [discountDir, setDiscountDir] = useState<'discount' | 'markup'>('discount');
  const [condOp, setCondOp] = useState<'>' | '>=' | '<' | '<=' | '='>('>');
  const [condVal, setCondVal] = useState('25000');
  const [condThen, setCondThen] = useState('High');
  const [condElse, setCondElse] = useState('Standard');
  const [concatSep, setConcatSep] = useState(' - ');

  // Freeform Excel/SQL Formula Bar State
  const [fxText, setFxText] = useState('');
  const fxInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Live DuckDB 5-Row Preview State
  const [preview, setPreview] = useState<FormulaPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [saving, setSaving] = useState(false);

  // Seed sensible defaults when modal opens
  useEffect(() => {
    if (!open) return;
    const firstNum = numCols[0]?.name || profile.columns[0]?.name || '';
    const secondNum = numCols[1]?.name || numCols[0]?.name || '';
    const pctCol = numCols.find((c) => c.isPercent);
    const revCol = numCols.find((c) => c.isCurrency) || numCols[0];

    setBuilderMode('quick');
    setNameTouched(false);
    setPreviewError('');

    if (revCol && pctCol) {
      setRecipe('discount');
      setColA(revCol.name);
      setColB(pctCol.name);
      setRightKind('column');
      setDiscountDir('discount');
      setColName('net_amount');
    } else if (numCols.length >= 2) {
      setRecipe('math');
      setColA(firstNum);
      setColB(secondNum);
      setMathOp('*');
      setRightKind('column');
      setColName(`${firstNum}_calc`);
    } else {
      setRecipe('concat');
      setColA(textCols[0]?.name || profile.columns[0]?.name || '');
      setColB(textCols[1]?.name || profile.columns[1]?.name || profile.columns[0]?.name || '');
      setColName('combined_label');
    }
  }, [open, numCols, textCols, profile.columns]);

  // Compile Quick Recipe into an Excel-readable formula
  const quickCompiledFormula = useMemo(() => {
    if (!colA) return '';
    if (recipe === 'math') {
      const rhs = rightKind === 'column' ? colB || '1' : constNum || '0';
      if (mathOp === '/') {
        return `=ROUND(${colA} / NULLIF(${rhs}, 0), 2)`;
      }
      return `=ROUND(${colA} ${mathOp} ${rhs}, 2)`;
    }
    if (recipe === 'discount') {
      const pctExpr = rightKind === 'column' ? colB || '0' : constNum || '0';
      const factor = discountDir === 'discount' ? `1 - (${pctExpr} / 100.0)` : `1 + (${pctExpr} / 100.0)`;
      return `=ROUND(${colA} * (${factor}), 2)`;
    }
    if (recipe === 'ratio') {
      const denom = rightKind === 'column' ? colB || '1' : constNum || '1';
      return `=ROUND((${colA} / NULLIF(${denom}, 0)) * 100.0, 2)`;
    }
    if (recipe === 'condition') {
      const colMeta = profile.columns.find((c) => c.name === colA);
      const isNum = colMeta?.isNumeric;
      const rhs = isNum && /^-?\d+(?:\.\d+)?$/.test(condVal.trim())
        ? condVal.trim()
        : `"${condVal.replace(/"/g, '')}"`;
      return `=IF(${colA} ${condOp} ${rhs}, "${condThen.replace(/"/g, '')}", "${condElse.replace(/"/g, '')}")`;
    }
    // concat
    const second = colB || colA;
    return `=CONCAT(${colA}, "${concatSep.replace(/"/g, '')}", ${second})`;
  }, [
    recipe,
    colA,
    colB,
    mathOp,
    rightKind,
    constNum,
    discountDir,
    condOp,
    condVal,
    condThen,
    condElse,
    concatSep,
    profile.columns,
  ]);

  // Auto-suggest clean column name in Quick mode unless user edited it manually
  useEffect(() => {
    if (builderMode !== 'quick' || nameTouched) return;
    if (recipe === 'discount') {
      setColName(discountDir === 'discount' ? `net_${colA || 'amount'}` : `marked_up_${colA || 'amount'}`);
    } else if (recipe === 'ratio') {
      setColName(`${colA || 'value'}_pct`);
    } else if (recipe === 'condition') {
      setColName(`${colA || 'row'}_tier`);
    } else if (recipe === 'concat') {
      setColName('combined_label');
    } else {
      const opWord =
        mathOp === '+' ? 'plus' : mathOp === '-' ? 'diff' : mathOp === '/' ? 'per' : 'total';
      setColName(`${colA || 'calc'}_${opWord}`);
    }
  }, [builderMode, nameTouched, recipe, colA, mathOp, discountDir]);

  const activeFormula = builderMode === 'quick' ? quickCompiledFormula : fxText;

  // Debounced live 5-row DuckDB preview whenever formula changes
  useEffect(() => {
    if (!open) return;
    const trimmed = activeFormula.trim();
    if (!trimmed) {
      setPreview(null);
      setPreviewError('');
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setPreviewLoading(true);
      setPreviewError('');
      try {
        const res = await previewCalculatedColumn(
          profile.tableName,
          colName || 'new_column',
          trimmed,
          allColNames,
        );
        if (!cancelled) {
          setPreview(res);
          setPreviewError('');
        }
      } catch (err) {
        if (!cancelled) {
          setPreview(null);
          const msg = err instanceof Error ? err.message : 'Check formula syntax.';
          setPreviewError(msg.replace(/^Binder Error:\s*/i, '').replace(/^Parser Error:\s*/i, ''));
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, activeFormula, colName, profile.tableName, allColNames]);

  const insertAtCursor = (token: string) => {
    const el = fxInputRef.current;
    if (!el) {
      setFxText((prev) => (prev ? `${prev} ${token}` : `=${token}`));
      return;
    }
    const start = el.selectionStart ?? fxText.length;
    const end = el.selectionEnd ?? fxText.length;
    const prefix = fxText.slice(0, start);
    const suffix = fxText.slice(end);
    const needsSpace = prefix.length > 0 && !/[\s(,=+\-*/]$/.test(prefix);
    const next = `${prefix}${needsSpace ? ' ' : ''}${token}${suffix}`;
    setFxText(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const pos = start + (needsSpace ? 1 : 0) + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleSwitchToFx = () => {
    if (!fxText.trim() && quickCompiledFormula) {
      setFxText(quickCompiledFormula);
    }
    setBuilderMode('fx');
  };

  const handleAddColumn = async () => {
    if (!colName.trim() || !activeFormula.trim() || previewError) return;
    setSaving(true);
    try {
      const { parsedTable, ddl } = await addCalculatedColumnToTable(
        profile.tableName,
        colName,
        activeFormula,
        allColNames,
      );
      onCreated(parsedTable, ddl, colName.trim());
      onClose();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Unable to add formula column.');
    } finally {
      setSaving(false);
    }
  };

  // Lock background page scroll while sheet is open on mobile & desktop
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Add calculated formula column"
    >
      <div
        className="fixed inset-0 bg-black/55 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 w-full h-[100dvh] sm:h-auto sm:max-w-2xl sm:max-h-[90dvh] flex flex-col rounded-none sm:rounded-2xl border-0 sm:border border-[var(--border-strong)] bg-[var(--surface)] shadow-xl sheet-up overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="h-8 w-8 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] inline-flex items-center justify-center shrink-0">
              <Calculator className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-[15.5px] font-semibold text-[var(--fg)] leading-tight">
                Formula Column
              </h3>
              <p className="text-[12px] text-[var(--muted)] truncate">
                Adding to <span className="font-mono text-[var(--fg)]">{profile.tableName}</span> ·
                Live preview updates automatically
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close formula studio"
            className="cursor-pointer min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-alt)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto overscroll-contain flex-1 min-h-0">
          {/* Top Row: New Column Name + Mode Toggle */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-7 space-y-1">
              <label className="text-[12px] font-medium text-[var(--muted)]">
                New Column Name
              </label>
              <input
                type="text"
                value={colName}
                onChange={(e) => {
                  setNameTouched(true);
                  setColName(e.target.value);
                }}
                placeholder="e.g. net_revenue"
                className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[13px] font-medium text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="sm:col-span-5">
              <div className="grid grid-cols-2 p-1 rounded-lg bg-[var(--surface-alt)] border border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => setBuilderMode('quick')}
                  className={`cursor-pointer h-8 rounded-md text-[12.5px] font-medium transition-colors ${
                    builderMode === 'quick'
                      ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  Quick Builder
                </button>
                <button
                  type="button"
                  onClick={handleSwitchToFx}
                  className={`cursor-pointer h-8 rounded-md text-[12.5px] font-medium transition-colors ${
                    builderMode === 'fx'
                      ? 'bg-[var(--surface)] text-[var(--fg)] shadow-xs'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  Formula Bar (fx)
                </button>
              </div>
            </div>
          </div>

          {/* MODE 1: NO-CODE QUICK FORMULA BUILDER */}
          {builderMode === 'quick' && (
            <div className="space-y-3.5">
              {/* Recipe Selector */}
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {(
                  [
                    { id: 'math', label: 'Math (A op B)' },
                    { id: 'discount', label: '% Discount / Markup' },
                    { id: 'ratio', label: '% Share / Ratio' },
                    { id: 'condition', label: 'IF Condition' },
                    { id: 'concat', label: 'Combine Text' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setRecipe(item.id);
                      setNameTouched(false);
                    }}
                    className={`cursor-pointer h-9 px-3 rounded-lg border text-[12.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                      recipe === item.id
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* Recipe Controls */}
              <div className="p-4 rounded-xl border border-[var(--border)] bg-[var(--bg)] space-y-3">
                {(recipe === 'math' || recipe === 'discount' || recipe === 'ratio') && (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                    <div className="sm:col-span-4 space-y-1">
                      <label className="text-[11.5px] text-[var(--muted)]">
                        {recipe === 'discount' ? 'Base Amount' : 'First Column'}
                      </label>
                      <select
                        value={colA}
                        onChange={(e) => setColA(e.target.value)}
                        className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[12.5px] text-[var(--fg)]"
                      >
                        {(numCols.length > 0 ? numCols : profile.columns).map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sm:col-span-3 space-y-1">
                      <label className="text-[11.5px] text-[var(--muted)]">Operation</label>
                      {recipe === 'math' ? (
                        <select
                          value={mathOp}
                          onChange={(e) => setMathOp(e.target.value as '+' | '-' | '*' | '/')}
                          className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[13px] font-medium text-[var(--fg)]"
                        >
                          <option value="*">× Multiply</option>
                          <option value="/">÷ Divide</option>
                          <option value="+">+ Add</option>
                          <option value="-">− Subtract</option>
                        </select>
                      ) : recipe === 'discount' ? (
                        <select
                          value={discountDir}
                          onChange={(e) =>
                            setDiscountDir(e.target.value as 'discount' | 'markup')
                          }
                          className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[12.5px] font-medium text-[var(--fg)]"
                        >
                          <option value="discount">− Discount %</option>
                          <option value="markup">+ Markup %</option>
                        </select>
                      ) : (
                        <div className="h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] flex items-center text-[12.5px] font-mono text-[var(--muted)]">
                          ÷ B × 100%
                        </div>
                      )}
                    </div>

                    <div className="sm:col-span-5 space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-[var(--muted)]">
                          {recipe === 'discount' ? 'Percent Value' : 'Second Value'}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setRightKind((k) => (k === 'column' ? 'number' : 'column'))
                          }
                          className="cursor-pointer text-[var(--accent-text)] hover:underline"
                        >
                          Use {rightKind === 'column' ? 'fixed number' : 'column'}
                        </button>
                      </div>
                      {rightKind === 'column' ? (
                        <select
                          value={colB}
                          onChange={(e) => setColB(e.target.value)}
                          className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[12.5px] text-[var(--fg)]"
                        >
                          {(numCols.length > 0 ? numCols : profile.columns).map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="number"
                          step="any"
                          value={constNum}
                          onChange={(e) => setConstNum(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[13px] text-[var(--fg)]"
                        />
                      )}
                    </div>
                  </div>
                )}

                {recipe === 'condition' && (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11.5px] text-[var(--muted)]">When column</label>
                        <select
                          value={colA}
                          onChange={(e) => setColA(e.target.value)}
                          className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[12.5px] text-[var(--fg)]"
                        >
                          {profile.columns.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11.5px] text-[var(--muted)]">Condition</label>
                        <select
                          value={condOp}
                          onChange={(e) =>
                            setCondOp(e.target.value as '>' | '>=' | '<' | '<=' | '=')
                          }
                          className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[12.5px] text-[var(--fg)]"
                        >
                          <option value=">">&gt; Greater than</option>
                          <option value=">=">&ge; At least</option>
                          <option value="<">&lt; Less than</option>
                          <option value="<=">&le; At most</option>
                          <option value="=">= Equals</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11.5px] text-[var(--muted)]">Compare to</label>
                        <input
                          type="text"
                          value={condVal}
                          onChange={(e) => setCondVal(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[12.5px] text-[var(--fg)]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11.5px] text-[var(--muted)]">
                          Then output
                        </label>
                        <input
                          type="text"
                          value={condThen}
                          onChange={(e) => setCondThen(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[13px] text-[var(--fg)]"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11.5px] text-[var(--muted)]">
                          Otherwise output
                        </label>
                        <input
                          type="text"
                          value={condElse}
                          onChange={(e) => setCondElse(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[13px] text-[var(--fg)]"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {recipe === 'concat' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-[11.5px] text-[var(--muted)]">First Column</label>
                      <select
                        value={colA}
                        onChange={(e) => setColA(e.target.value)}
                        className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[12.5px] text-[var(--fg)]"
                      >
                        {profile.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11.5px] text-[var(--muted)]">Separator</label>
                      <input
                        type="text"
                        value={concatSep}
                        onChange={(e) => setConcatSep(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[12.5px] text-[var(--fg)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11.5px] text-[var(--muted)]">Second Column</label>
                      <select
                        value={colB}
                        onChange={(e) => setColB(e.target.value)}
                        className="w-full h-10 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[12.5px] text-[var(--fg)]"
                      >
                        {profile.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {/* Generated Formula Preview Strip with 1-click Edit in fx bar */}
                <div className="pt-2.5 border-t border-[var(--border)] flex items-center justify-between gap-2 text-[12px]">
                  <div className="font-mono text-[var(--fg)] truncate">
                    <span className="text-[var(--accent-text)] font-semibold mr-1.5">fx</span>
                    {quickCompiledFormula}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setFxText(quickCompiledFormula);
                      setBuilderMode('fx');
                    }}
                    className="cursor-pointer text-[var(--accent-text)] hover:underline whitespace-nowrap shrink-0 font-medium"
                  >
                    Customize in fx
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* MODE 2: EXCEL-STYLE FORMULA BAR (fx) */}
          {builderMode === 'fx' && (
            <div className="space-y-3">
              {/* Excel fx input bar */}
              <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--code-bg)] overflow-hidden focus-within:border-[var(--accent)]">
                <div className="px-3 py-2 border-b border-[var(--border)] bg-[var(--surface-alt)]/60 flex items-center justify-between gap-2">
                  <span className="text-[12px] font-mono font-semibold text-[var(--accent-text)]">
                    fx Formula Bar (Excel &amp; SQL supported)
                  </span>
                  <div className="flex items-center gap-1">
                    {OPERATORS.map((op) => (
                      <button
                        key={op}
                        type="button"
                        onClick={() => insertAtCursor(op)}
                        className="cursor-pointer w-7 h-7 rounded border border-[var(--border)] bg-[var(--surface)] font-mono text-[12.5px] font-semibold text-[var(--fg)] hover:border-[var(--accent)]"
                      >
                        {op}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  ref={fxInputRef}
                  rows={3}
                  value={fxText}
                  onChange={(e) => setFxText(e.target.value)}
                  placeholder='=IF(gross_revenue > 30000, "Enterprise", "Standard")'
                  spellCheck={false}
                  className="w-full p-3 bg-transparent font-mono text-[13px] leading-relaxed text-[var(--fg)] focus:outline-none resize-none"
                />
              </div>

              {/* Clean 2-Column Picker: Columns + Excel Functions */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="text-[11.5px] font-medium text-[var(--muted)]">
                    Insert Column
                  </div>
                  <div className="max-h-32 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg)] divide-y divide-[var(--border)]">
                    {profile.columns.map((c) => (
                      <button
                        key={c.name}
                        type="button"
                        onClick={() => insertAtCursor(c.name)}
                        className="cursor-pointer w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--surface-alt)] transition-colors"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <ColIcon col={c} />
                          <span className="font-mono text-[12px] text-[var(--fg)] truncate">
                            {c.name}
                          </span>
                        </span>
                        <span className="text-[10.5px] font-mono text-[var(--muted)] shrink-0">
                          {c.rawType}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11.5px] font-medium text-[var(--muted)]">
                    Excel Functions
                  </div>
                  <div className="max-h-32 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg)] divide-y divide-[var(--border)]">
                    {EXCEL_FUNCTIONS.map((fn) => (
                      <button
                        key={fn.name}
                        type="button"
                        onClick={() => insertAtCursor(fn.snippet)}
                        className="cursor-pointer w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--surface-alt)] transition-colors"
                      >
                        <span className="font-mono text-[12px] font-semibold text-[var(--accent-text)]">
                          {fn.name}()
                        </span>
                        <span className="text-[11px] text-[var(--muted)] truncate">
                          {fn.hint}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* LIVE 5-ROW VERIFICATION PREVIEW */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-[var(--border)] flex items-center justify-between gap-2 text-[12px]">
              <span className="font-semibold text-[var(--fg)]">Live Preview (first 5 rows)</span>
              {previewLoading ? (
                <span className="inline-flex items-center gap-1.5 text-[var(--muted)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                  <span>Calculating…</span>
                </span>
              ) : previewError ? (
                <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-medium">
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>Check syntax</span>
                </span>
              ) : preview ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium font-mono">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Valid · {preview.elapsedMs}ms</span>
                </span>
              ) : null}
            </div>

            {previewError ? (
              <div className="p-3.5 text-[12.5px] text-rose-700 dark:text-rose-300 bg-rose-50/70 dark:bg-rose-950/25">
                {previewError}
              </div>
            ) : preview && preview.rows.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[12px]">
                  <thead>
                    <tr className="bg-[var(--surface-alt)]/70 border-b border-[var(--border)]">
                      {preview.columns.map((c, idx) => {
                        const isNewCol = idx === preview.columns.length - 1;
                        return (
                          <th
                            key={c}
                            className={`px-3 py-2 font-mono whitespace-nowrap ${
                              isNewCol
                                ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                                : 'text-[var(--muted)] font-medium'
                            }`}
                          >
                            {c}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {preview.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {preview.columns.map((c, idx) => {
                          const isNewCol = idx === preview.columns.length - 1;
                          const val = row[c];
                          return (
                            <td
                              key={c}
                              className={`px-3 py-1.5 whitespace-nowrap ${
                                typeof val === 'number' ? 'font-mono tabular-nums' : ''
                              } ${
                                isNewCol
                                  ? 'bg-[var(--accent-soft)]/50 font-semibold text-[var(--fg)]'
                                  : 'text-[var(--muted)]'
                              }`}
                            >
                              {formatCellValue(val)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-4 text-[12.5px] text-[var(--muted)] text-center">
                Build or type a formula above to see live calculated values here.
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--surface-alt)]/50 flex items-center justify-end gap-2 shrink-0 pb-safe">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer min-h-[42px] px-4 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-[13px] font-medium text-[var(--fg)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || !colName.trim() || !activeFormula.trim() || Boolean(previewError)}
            onClick={() => void handleAddColumn()}
            className="cursor-pointer min-h-[42px] px-5 rounded-lg bg-[var(--accent)] text-white text-[13px] font-semibold hover:brightness-105 disabled:opacity-45 inline-flex items-center gap-1.5"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            <span>Add Column</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
