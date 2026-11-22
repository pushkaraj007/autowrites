import type {
  LabCell,
  LabPinnedMetric,
  LabReproMetadata,
} from '../types.ts';
import {
  inferPipPackagesFromCells,
  slugifyLabName,
} from '../utils/labSafetyAndBundle.ts';

export const COLAB_BLANK_NOTEBOOK_URL = 'https://colab.research.google.com/#create=true';

function joinNbText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return val.map((x) => String(x)).join('');
  return '';
}

function stripAnsi(s: string): string {
  return s.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

function parseJsonMarker(text: string, marker: string): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  const lines = (text || '').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const idx = line.indexOf(marker);
    if (idx === -1) continue;
    const jsonPart = line.slice(idx + marker.length).trim();
    try {
      const parsed = JSON.parse(jsonPart);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        results.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore malformed marker lines
    }
  }
  return results;
}

export interface PulledColabSummary {
  updatedCells: LabCell[];
  importedMetrics: LabPinnedMetric[];
  envPatch: Partial<LabReproMetadata>;
  newCellsAdded: number;
  metricsFoundCount: number;
}

export function buildColabFileName(title: string): string {
  return `${slugifyLabName(title)}.ipynb`;
}

export function buildGitHubColabUrl(
  owner: string,
  repo: string,
  branch: string,
  notebookPath: string,
): string {
  const cleanPath = notebookPath.replace(/^\/+/, '');
  return `https://colab.research.google.com/github/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(branch)}/${cleanPath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
}

/**
 * Parses an executed .ipynb (downloaded from Google Colab) and extracts ONLY:
 * - Updated code cells (no raw stdout/stderr/base64 PNG blobs persisted)
 * - Structured [LAB_RESULT_JSON] KPI metrics
 * - Structured [LAB_ENV_JSON] hardware/runtime/python metadata & detected pip packages
 */
export function parseColabSummaryFromIpynb(
  ipynbJson: string,
  existingCells: LabCell[],
): PulledColabSummary {
  const parsed = JSON.parse(ipynbJson) as {
    cells?: Array<{
      cell_type?: string;
      id?: string;
      metadata?: Record<string, unknown>;
      source?: string | string[];
      outputs?: Array<Record<string, unknown>>;
    }>;
  };

  const nowIso = new Date().toISOString();
  const importedMetrics: LabPinnedMetric[] = [];
  const envPatch: Partial<LabReproMetadata> = {};
  const byId = new Map<string, { title: string; code: string }>();
  const unmatched: Array<{ title: string; code: string }> = [];

  for (const nbCell of parsed.cells || []) {
    if (nbCell.cell_type !== 'code') continue;
    const meta = nbCell.metadata || {};
    const rawSource = joinNbText(nbCell.source).trim();
    const isHelper =
      nbCell.id === 'lab_repro_helper' ||
      rawSource.includes('def log_lab_environment(');

    // Inspect stream / execute_result outputs in RAM ONLY for structured JSON markers
    let combinedText = '';
    const outputs = Array.isArray(nbCell.outputs) ? nbCell.outputs : [];
    for (const out of outputs) {
      const outType = String(out.output_type || '');
      if (outType === 'stream' && out.name !== 'stderr') {
        combinedText += `${stripAnsi(joinNbText(out.text))}\n`;
      } else if (outType === 'execute_result' || outType === 'display_data') {
        const data = (out.data || {}) as Record<string, unknown>;
        if (data['text/plain']) {
          combinedText += `${stripAnsi(joinNbText(data['text/plain']))}\n`;
        }
      }
    }

    // Extract [LAB_ENV_JSON]
    for (const envObj of parseJsonMarker(combinedText, '[LAB_ENV_JSON]')) {
      if (typeof envObj.hardware === 'string' && envObj.hardware.trim()) {
        envPatch.hardware = envObj.hardware.trim().slice(0, 200);
      }
      if (typeof envObj.runtime === 'string' && envObj.runtime.trim()) {
        envPatch.runtime = envObj.runtime.trim().slice(0, 200);
      }
      if (typeof envObj.pythonVersion === 'string' && envObj.pythonVersion.trim()) {
        envPatch.pythonVersion = envObj.pythonVersion.trim().slice(0, 32);
      }
    }

    // Extract [LAB_RESULT_JSON] metrics
    for (const metricObj of parseJsonMarker(combinedText, '[LAB_RESULT_JSON]')) {
      for (const [k, v] of Object.entries(metricObj)) {
        if (typeof v !== 'string' && typeof v !== 'number') continue;
        const cleanVal =
          typeof v === 'number'
            ? Number.isFinite(v)
              ? Number(v.toFixed(6))
              : 0
            : v.slice(0, 120);
        importedMetrics.push({
          id: `colab_m_${Date.now().toString(36)}_${importedMetrics.length}`,
          key: k.slice(0, 64),
          value: cleanVal,
          source: 'colab',
          capturedAt: nowIso,
        });
      }
    }

    if (isHelper || !rawSource) continue;

    const idFromMeta = typeof meta.lab_cell_id === 'string' ? meta.lab_cell_id : undefined;
    const idFromComment = rawSource.match(/\[LAB_CELL_ID:([a-zA-Z0-9_-]+)\]/)?.[1];
    const matchedCellId = idFromMeta || idFromComment;

    const cleanCode = rawSource.replace(/^#\s*\[LAB_CELL_ID:[a-zA-Z0-9_-]+\][^\n]*\n?/, '').trim();
    const firstComment = cleanCode
      .split('\n')[0]
      ?.replace(/^#\s*/, '')
      .trim();
    const title =
      (typeof meta.lab_cell_title === 'string' && meta.lab_cell_title) ||
      (firstComment && firstComment.length <= 72 ? firstComment : `Colab Cell ${unmatched.length + 1}`);

    if (matchedCellId) {
      byId.set(matchedCellId, { title, code: cleanCode });
    } else {
      unmatched.push({ title, code: cleanCode });
    }
  }

  // Merge updated Python code back into existing cells (strictly without persisting raw outputs)
  const updatedCells: LabCell[] = existingCells.map((cell) => {
    const { lastRun: _ignoredRun, ...cleanCell } = cell;
    const match = byId.get(cell.id);
    if (!match) return cleanCell;
    return {
      ...cleanCell,
      code: cell.language === 'python' && match.code ? match.code : cell.code,
    };
  });

  let newCellsAdded = 0;
  for (const extra of unmatched) {
    if (updatedCells.length >= 25) break;
    updatedCells.push({
      id: `cell_colab_${Date.now().toString(36)}_${newCellsAdded}`,
      title: extra.title,
      language: 'python',
      runtimeTarget: 'colab',
      code: extra.code,
      pinnedAsEvidence: false,
    });
    newCellsAdded += 1;
  }

  const inferredPackages = inferPipPackagesFromCells(updatedCells);
  if (inferredPackages.length > 0) {
    envPatch.packages = inferredPackages;
  }

  // Deduplicate imported metrics by key (keeping latest printed value per key)
  const dedupMetricsMap = new Map<string, LabPinnedMetric>();
  for (const m of importedMetrics) {
    dedupMetricsMap.set(m.key.toLowerCase(), m);
  }
  const dedupedMetrics = Array.from(dedupMetricsMap.values()).slice(0, 20);

  return {
    updatedCells,
    importedMetrics: dedupedMetrics,
    envPatch,
    newCellsAdded,
    metricsFoundCount: dedupedMetrics.length,
  };
}
