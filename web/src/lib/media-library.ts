import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

// The team's media library (routes/mediaLibrary.js): files already used in posts, or uploaded
// straight to the library, to attach to later posts.

export type LibraryMedia = {
  id: number;
  url: string;
  media_type: 'image' | 'video';
  name: string;
  alt_text: string | null;
  size_bytes: number | null;
  created_at: string;
};

export type LibraryFilters = { type: '' | 'image' | 'video'; q: string; page: number };

export const LIBRARY_PAGE = 24;
export const LIBRARY_KEY = ['media-library'] as const;

export function libraryPath({ type, q, page }: LibraryFilters) {
  const params = new URLSearchParams({ limit: String(LIBRARY_PAGE), offset: String(page * LIBRARY_PAGE) });
  if (type) params.set('type', type);
  if (q.trim()) params.set('q', q.trim());
  return `/api/v1/media-library?${params}`;
}

export function useMediaLibrary(filters: LibraryFilters, enabled = true) {
  return useQuery({
    queryKey: [...LIBRARY_KEY, filters],
    queryFn: () => api<{ items: LibraryMedia[]; total: number }>(libraryPath(filters)),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function formatBytes(bytes: number | null) {
  if (bytes === null || bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
