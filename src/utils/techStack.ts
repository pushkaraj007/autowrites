import type { TechStackGroup } from '../types.ts';

const SEPARATOR = '::';

export function parseTechStackRow(raw: string): TechStackGroup | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const idx = trimmed.indexOf(SEPARATOR);
  if (idx === -1) {
    const items = trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return items.length > 0 ? { category: 'Core Stack', items } : null;
  }

  const category = trimmed.slice(0, idx).trim();
  const rest = trimmed.slice(idx + SEPARATOR.length);
  const items = Array.from(
    new Set(
      rest
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );

  if (!category && items.length === 0) return null;
  return {
    category: category || 'Other',
    items,
  };
}

export function parseTechStackGroups(rows: string[]): TechStackGroup[] {
  return rows
    .map(parseTechStackRow)
    .filter((g): g is TechStackGroup => g !== null && g.items.length > 0);
}

export function serializeTechStackGroup(group: TechStackGroup): string {
  const cleanCategory = group.category.replace(/::/g, '-').trim();
  const cleanItems = Array.from(
    new Set(group.items.map((item) => item.trim()).filter(Boolean)),
  );
  if (!cleanCategory && cleanItems.length === 0) return '';
  return `${cleanCategory || 'Stack'} ${SEPARATOR} ${cleanItems.join(', ')}`;
}
