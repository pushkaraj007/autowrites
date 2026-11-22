import type { LabCellRun } from '../types.ts';

export type MiniRagBridgeHandler = (req: {
  action: 'embed' | 'complete';
  texts?: string[];
  prompt?: string;
}) => Promise<{ embeddings?: number[][]; text?: string }>;

function extractMetricsFromStdout(stdout: string): Record<string, string | number> | undefined {
  const lines = (stdout || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    const idx = line.indexOf('[LAB_RESULT_JSON]');
    if (idx !== -1) {
      const jsonStr = line.slice(idx + '[LAB_RESULT_JSON]'.length).trim();
      try {
        const parsed = JSON.parse(jsonStr);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const clean: Record<string, string | number> = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' || typeof v === 'number') {
              clean[k.slice(0, 48)] = typeof v === 'string' ? v.slice(0, 120) : v;
            }
          }
          if (Object.keys(clean).length > 0) return clean;
        }
      } catch {
        // Ignore malformed JSON line
      }
    }
  }
  return undefined;
}

// =========================================================================
// Tier 1A: Isolated JavaScript / TypeScript Web Worker Runner ($0)
// =========================================================================
export function runJsLabCell(
  code: string,
  ragBridge: MiniRagBridgeHandler,
  abortSignal?: AbortSignal,
): Promise<LabCellRun> {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    const workerSource = `
      const pending = new Map();
      let rpcSeq = 1;
      function callBridge(action, payload) {
        return new Promise((resolve, reject) => {
          const id = rpcSeq++;
          pending.set(id, { resolve, reject });
          self.postMessage({ type: 'rpc', id, action, payload });
        });
      }
      self.lab_embed = async (texts) => {
        const res = await callBridge('embed', { texts });
        return res.embeddings || [];
      };
      self.lab_llm = async (prompt) => {
        const res = await callBridge('complete', { prompt: String(prompt || '') });
        return res.text || '';
      };

      const stdout = [];
      const stderr = [];
      const formatArg = (a) => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch { return String(a); }
      };
      console.log = (...args) => stdout.push(args.map(formatArg).join(' '));
      console.info = (...args) => stdout.push(args.map(formatArg).join(' '));
      console.warn = (...args) => stderr.push(args.map(formatArg).join(' '));
      console.error = (...args) => stderr.push(args.map(formatArg).join(' '));

      self.onmessage = async (ev) => {
        const msg = ev.data || {};
        if (msg.type === 'rpc-result') {
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            if (msg.error) entry.reject(new Error(msg.error));
            else entry.resolve(msg.result);
          }
          return;
        }
        if (msg.type === 'run') {
          try {
            const AsyncFn = Object.getPrototypeOf(async function(){}).constructor;
            const fn = new AsyncFn('lab_embed', 'lab_llm', msg.code);
            const ret = await fn(self.lab_embed, self.lab_llm);
            if (ret !== undefined) {
              stdout.push(formatArg(ret));
            }
            self.postMessage({ type: 'done', status: 'ok', stdout: stdout.join('\\n'), stderr: stderr.join('\\n') });
          } catch (err) {
            stderr.push(err && err.stack ? String(err.stack) : String(err));
            self.postMessage({ type: 'done', status: 'error', stdout: stdout.join('\\n'), stderr: stderr.join('\\n') });
          }
        }
      };
    `;

    const blob = new Blob([workerSource], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const worker = new Worker(blobUrl);
    let settled = false;

    const finish = (run: LabCellRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      resolve(run);
    };

    const timeoutId = setTimeout(() => {
      finish({
        executedAt: new Date().toISOString(),
        runtime: 'js-worker',
        status: 'timeout',
        durationMs: Math.round(performance.now() - startedAt),
        stdout: '',
        stderr: 'Execution timed out after 20 seconds and was terminated safely.',
      });
    }, 20_000);

    if (abortSignal) {
      abortSignal.addEventListener(
        'abort',
        () => {
          finish({
            executedAt: new Date().toISOString(),
            runtime: 'js-worker',
            status: 'timeout',
            durationMs: Math.round(performance.now() - startedAt),
            stdout: '',
            stderr: 'Execution stopped by user.',
          });
        },
        { once: true },
      );
    }

    worker.onmessage = async (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'rpc') {
        try {
          const result = await ragBridge({
            action: msg.action,
            texts: msg.payload?.texts,
            prompt: msg.payload?.prompt,
          });
          worker.postMessage({ type: 'rpc-result', id: msg.id, result });
        } catch (err) {
          worker.postMessage({
            type: 'rpc-result',
            id: msg.id,
            error: err instanceof Error ? err.message : 'Mini-RAG bridge call failed',
          });
        }
        return;
      }
      if (msg.type === 'done') {
        const stdout = String(msg.stdout || '').slice(0, 12000);
        const stderr = String(msg.stderr || '').slice(0, 6000);
        finish({
          executedAt: new Date().toISOString(),
          runtime: 'js-worker',
          status: msg.status === 'ok' ? 'ok' : 'error',
          durationMs: Math.round(performance.now() - startedAt),
          stdout,
          stderr,
          parsedMetrics: extractMetricsFromStdout(stdout),
        });
      }
    };

    worker.onerror = (err) => {
      finish({
        executedAt: new Date().toISOString(),
        runtime: 'js-worker',
        status: 'error',
        durationMs: Math.round(performance.now() - startedAt),
        stdout: '',
        stderr: err.message || 'Worker runtime error',
      });
    };

    worker.postMessage({ type: 'run', code });
  });
}

// =========================================================================
// Tier 1B: Lazy Pyodide Python Web Worker ($0, numpy/pandas/scipy/sklearn/sqlite3)
// =========================================================================
let pyodideWorker: Worker | null = null;
let pyodideBlobUrl: string | null = null;
let pyodidePendingRun: {
  resolve: (run: LabCellRun) => void;
  startedAt: number;
  ragBridge: MiniRagBridgeHandler;
  timeoutId: ReturnType<typeof setTimeout>;
  onStatus?: (s: string) => void;
} | null = null;

function destroyPyodideWorker() {
  if (pyodideWorker) {
    pyodideWorker.terminate();
    pyodideWorker = null;
  }
  if (pyodideBlobUrl) {
    URL.revokeObjectURL(pyodideBlobUrl);
    pyodideBlobUrl = null;
  }
}

function getOrCreatePyodideWorker(): Worker {
  if (pyodideWorker) return pyodideWorker;

  const workerCode = `
    let pyodide = null;
    const pendingRpc = new Map();
    let rpcSeq = 1;

    function bridgeCall(action, payload) {
      return new Promise((resolve, reject) => {
        const id = rpcSeq++;
        pendingRpc.set(id, { resolve, reject });
        self.postMessage({ type: 'rpc', id, action, payload });
      });
    }

    self.lab_embed = async (texts) => {
      const arr = typeof texts?.toJs === 'function' ? texts.toJs() : Array.from(texts || []);
      const res = await bridgeCall('embed', { texts: arr });
      return res.embeddings || [];
    };

    self.lab_llm = async (prompt) => {
      const res = await bridgeCall('complete', { prompt: String(prompt || '') });
      return res.text || '';
    };

    async function ensurePyodide() {
      if (pyodide) return pyodide;
      self.postMessage({ type: 'status', message: 'Loading Python (Pyodide WebAssembly) runtime…' });
      importScripts('https://cdn.jsdelivr.net/pyodide/v0.27.5/full/pyodide.js');
      pyodide = await loadPyodide({
        indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/',
      });
      pyodide.globals.set('lab_embed', self.lab_embed);
      pyodide.globals.set('lab_llm', self.lab_llm);
      return pyodide;
    }

    self.onmessage = async (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'rpc-result') {
        const entry = pendingRpc.get(msg.id);
        if (entry) {
          pendingRpc.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error));
          else entry.resolve(msg.result);
        }
        return;
      }
      if (msg.type === 'run') {
        const stdoutLines = [];
        const stderrLines = [];
        try {
          const py = await ensurePyodide();
          self.postMessage({ type: 'status', message: 'Checking Python imports & executing cell…' });
          await py.loadPackagesFromImports(msg.code);
          py.setStdout({ batched: (line) => stdoutLines.push(line) });
          py.setStderr({ batched: (line) => stderrLines.push(line) });

          await py.runPythonAsync(msg.code);

          // Capture matplotlib figure if user plotted one
          let chartDataUrl = undefined;
          try {
            const b64 = await py.runPythonAsync(\`
import sys, io, base64
__lab_chart = ""
if "matplotlib.pyplot" in sys.modules:
    import matplotlib.pyplot as _plt
    if _plt.get_fignums():
        _buf = io.BytesIO()
        _plt.savefig(_buf, format="png", bbox_inches="tight", dpi=110)
        _plt.close("all")
        __lab_chart = base64.b64encode(_buf.getvalue()).decode("ascii")
__lab_chart
\`);
            if (b64 && typeof b64 === 'string' && b64.length > 20 && b64.length <= 140000) {
              chartDataUrl = 'data:image/png;base64,' + b64;
            }
          } catch {}

          self.postMessage({
            type: 'done',
            status: 'ok',
            stdout: stdoutLines.join('\\n'),
            stderr: stderrLines.join('\\n'),
            chartDataUrl,
          });
        } catch (err) {
          stderrLines.push(err && err.message ? String(err.message) : String(err));
          self.postMessage({
            type: 'done',
            status: 'error',
            stdout: stdoutLines.join('\\n'),
            stderr: stderrLines.join('\\n'),
          });
        }
      }
    };
  `;

  const blob = new Blob([workerCode], { type: 'application/javascript' });
  pyodideBlobUrl = URL.createObjectURL(blob);
  pyodideWorker = new Worker(pyodideBlobUrl);

  pyodideWorker.onmessage = async (ev) => {
    const msg = ev.data || {};
    const active = pyodidePendingRun;
    if (!active) return;

    if (msg.type === 'status') {
      active.onStatus?.(String(msg.message || ''));
      return;
    }

    if (msg.type === 'rpc') {
      try {
        const result = await active.ragBridge({
          action: msg.action,
          texts: msg.payload?.texts,
          prompt: msg.payload?.prompt,
        });
        pyodideWorker?.postMessage({ type: 'rpc-result', id: msg.id, result });
      } catch (err) {
        pyodideWorker?.postMessage({
          type: 'rpc-result',
          id: msg.id,
          error: err instanceof Error ? err.message : 'Mini-RAG bridge error',
        });
      }
      return;
    }

    if (msg.type === 'done') {
      clearTimeout(active.timeoutId);
      pyodidePendingRun = null;
      const stdout = String(msg.stdout || '').slice(0, 12000);
      const stderr = String(msg.stderr || '').slice(0, 6000);
      active.resolve({
        executedAt: new Date().toISOString(),
        runtime: 'pyodide',
        status: msg.status === 'ok' ? 'ok' : 'error',
        durationMs: Math.round(performance.now() - active.startedAt),
        stdout,
        stderr,
        chartDataUrl: typeof msg.chartDataUrl === 'string' ? msg.chartDataUrl : undefined,
        parsedMetrics: extractMetricsFromStdout(stdout),
      });
    }
  };

  pyodideWorker.onerror = (err) => {
    const active = pyodidePendingRun;
    if (active) {
      clearTimeout(active.timeoutId);
      pyodidePendingRun = null;
      active.resolve({
        executedAt: new Date().toISOString(),
        runtime: 'pyodide',
        status: 'error',
        durationMs: Math.round(performance.now() - active.startedAt),
        stdout: '',
        stderr: err.message || 'Pyodide worker crashed and was reset.',
      });
    }
    destroyPyodideWorker();
  };

  return pyodideWorker;
}

export function runPythonLabCell(
  code: string,
  ragBridge: MiniRagBridgeHandler,
  abortSignal?: AbortSignal,
  onStatus?: (status: string) => void,
): Promise<LabCellRun> {
  return new Promise((resolve) => {
    if (pyodidePendingRun) {
      destroyPyodideWorker();
      clearTimeout(pyodidePendingRun.timeoutId);
      pyodidePendingRun.resolve({
        executedAt: new Date().toISOString(),
        runtime: 'pyodide',
        status: 'timeout',
        durationMs: 0,
        stdout: '',
        stderr: 'Previous Python execution was superseded.',
      });
      pyodidePendingRun = null;
    }

    const startedAt = performance.now();
    const worker = getOrCreatePyodideWorker();

    const timeoutId = setTimeout(() => {
      if (!pyodidePendingRun) return;
      pyodidePendingRun = null;
      destroyPyodideWorker();
      resolve({
        executedAt: new Date().toISOString(),
        runtime: 'pyodide',
        status: 'timeout',
        durationMs: Math.round(performance.now() - startedAt),
        stdout: '',
        stderr:
          'Python execution timed out after 45s (or package download stalled). For heavy packages or long jobs, sync to Google Colab.',
      });
    }, 45_000);

    pyodidePendingRun = { resolve, startedAt, ragBridge, timeoutId, onStatus };

    if (abortSignal) {
      abortSignal.addEventListener(
        'abort',
        () => {
          if (!pyodidePendingRun) return;
          clearTimeout(pyodidePendingRun.timeoutId);
          pyodidePendingRun = null;
          destroyPyodideWorker();
          resolve({
            executedAt: new Date().toISOString(),
            runtime: 'pyodide',
            status: 'timeout',
            durationMs: Math.round(performance.now() - startedAt),
            stdout: '',
            stderr: 'Execution stopped by user.',
          });
        },
        { once: true },
      );
    }

    worker.postMessage({ type: 'run', code });
  });
}

// =========================================================================
// Tier 1C: Isolated Autopilot-Only DuckDB-Wasm SQL Runner ($0)
// Completely decoupled from SchemaBrief (/src/engine/ is never imported).
// =========================================================================
let labDuckDbPromise: Promise<{
  conn: import('@duckdb/duckdb-wasm').AsyncDuckDBConnection;
}> | null = null;

async function getIsolatedLabDuckDb() {
  if (!labDuckDbPromise) {
    labDuckDbPromise = (async () => {
      const duckdb = await import('@duckdb/duckdb-wasm');
      const bundles = duckdb.getJsDelivrBundles();
      const bundle = await duckdb.selectBundle(bundles);
      const workerUrl = URL.createObjectURL(
        new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' }),
      );
      const worker = new Worker(workerUrl);
      const logger = new duckdb.VoidLogger();
      const db = new duckdb.AsyncDuckDB(logger, worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      URL.revokeObjectURL(workerUrl);
      const conn = await db.connect();
      return { conn };
    })();
  }
  return labDuckDbPromise;
}

export async function runSqlLabCell(sqlCode: string): Promise<LabCellRun> {
  const startedAt = performance.now();
  try {
    const { conn } = await getIsolatedLabDuckDb();
    const trimmed = sqlCode.trim();
    if (!trimmed) {
      return {
        executedAt: new Date().toISOString(),
        runtime: 'duckdb',
        status: 'error',
        durationMs: 0,
        stdout: '',
        stderr: 'Enter a SQL statement to run.',
      };
    }

    const result = await conn.query(trimmed);
    const rows = result.toArray().map((row) => row.toJSON() as Record<string, unknown>);
    const cols = result.schema.fields.map((f) => f.name);
    const durationMs = Math.round(performance.now() - startedAt);

    let tablePreview = '';
    if (cols.length > 0 && rows.length > 0) {
      const displayRows = rows.slice(0, 25);
      const header = `| ${cols.join(' | ')} |`;
      const sep = `| ${cols.map(() => '---').join(' | ')} |`;
      const body = displayRows
        .map(
          (r) =>
            `| ${cols
              .map((c) => {
                const v = r[c];
                if (v === null || v === undefined) return 'NULL';
                return String(v).replace(/\|/g, '\\|').slice(0, 64);
              })
              .join(' | ')} |`,
        )
        .join('\n');
      tablePreview = `${header}\n${sep}\n${body}${
        rows.length > 25 ? `\n\n_Showing first 25 of ${rows.length} rows._` : ''
      }`;
    }

    return {
      executedAt: new Date().toISOString(),
      runtime: 'duckdb',
      status: 'ok',
      durationMs,
      stdout: `Query succeeded: ${rows.length} row(s), ${cols.length} column(s) in ${durationMs} ms.`,
      stderr: '',
      tablePreview,
      parsedMetrics: { rows: rows.length, columns: cols.length, duration_ms: durationMs },
    };
  } catch (err) {
    return {
      executedAt: new Date().toISOString(),
      runtime: 'duckdb',
      status: 'error',
      durationMs: Math.round(performance.now() - startedAt),
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}
