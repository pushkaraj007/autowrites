import type { Post, Project } from '../types.ts';

export function comparePostsByPriority(a: Post, b: Post): number {
  const orderA =
    typeof a.order === 'number' && Number.isFinite(a.order) && a.order >= 0
      ? a.order
      : Number.MAX_SAFE_INTEGER;
  const orderB =
    typeof b.order === 'number' && Number.isFinite(b.order) && b.order >= 0
      ? b.order
      : Number.MAX_SAFE_INTEGER;

  if (orderA !== orderB) {
    return orderA - orderB;
  }
  return (b.publishedAt || '').localeCompare(a.publishedAt || '');
}

export function compareProjectsByPriority(a: Project, b: Project): number {
  const orderA = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : 99;
  const orderB = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : 99;
  if (orderA !== orderB) {
    return orderA - orderB;
  }
  return a.title.localeCompare(b.title);
}

export function normalizeSeriesKey(name?: string): string {
  return (name || '').trim().toLowerCase();
}

export function getSeriesPosts(posts: Post[], seriesName?: string): Post[] {
  const target = normalizeSeriesKey(seriesName);
  if (!target) return [];
  return posts
    .filter((p) => normalizeSeriesKey(p.series) === target)
    .sort((a, b) => {
      const partA =
        typeof a.seriesOrder === 'number' && Number.isFinite(a.seriesOrder) && a.seriesOrder > 0
          ? a.seriesOrder
          : Number.MAX_SAFE_INTEGER;
      const partB =
        typeof b.seriesOrder === 'number' && Number.isFinite(b.seriesOrder) && b.seriesOrder > 0
          ? b.seriesOrder
          : Number.MAX_SAFE_INTEGER;
      if (partA !== partB) {
        return partA - partB;
      }
      return (a.publishedAt || '').localeCompare(b.publishedAt || '');
    });
}

export function buildChronologicalPostNumberMap(posts: Post[]): Map<string, number> {
  const sorted = [...posts].sort((a, b) =>
    (a.publishedAt || '').localeCompare(b.publishedAt || ''),
  );
  const map = new Map<string, number>();
  sorted.forEach((p, idx) => {
    map.set(p.id, idx + 1);
  });
  return map;
}
