import { useState } from 'react';
import { CheckIcon, FilmIcon, SearchIcon } from 'lucide-react';
import { formatBytes, LIBRARY_PAGE, type LibraryFilters, type LibraryMedia } from '@/lib/media-library';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

// Shared by the Media page and the composer's picker: the search box + type filter, the thumbnails
// and the paging. What a click does is the caller's (select for a post, or open the item).

export function LibraryThumb({ item, className }: { item: LibraryMedia; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <div className={cn('flex size-full items-center justify-center bg-muted text-muted-foreground', className)}>
        <FilmIcon className="size-6" />
      </div>
    );
  }
  return item.media_type === 'video' ? (
    <video src={`${item.url}#t=0.1`} muted playsInline preload="metadata" className={cn('pointer-events-none size-full object-cover', className)} onError={() => setBroken(true)} />
  ) : (
    <img src={item.url} alt="" loading="lazy" draggable={false} className={cn('pointer-events-none size-full object-cover', className)} onError={() => setBroken(true)} />
  );
}

export function LibraryFiltersBar({ filters, onChange }: { filters: LibraryFilters; onChange: (next: LibraryFilters) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      <div className="relative min-w-0 flex-1 basis-48">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          aria-label="Search the media library"
          placeholder="Search by name or description"
          className="pl-9"
          value={filters.q}
          onChange={(e) => onChange({ ...filters, q: e.target.value, page: 0 })}
        />
      </div>
      <div className="w-full sm:w-52">
        <NativeSelect aria-label="Type" value={filters.type} onChange={(e) => onChange({ ...filters, type: e.target.value as LibraryFilters['type'], page: 0 })}>
          <option value="">Photos and videos</option>
          <option value="image">Photos</option>
          <option value="video">Videos</option>
        </NativeSelect>
      </div>
    </div>
  );
}

export function LibraryPager({ filters, total, onChange }: { filters: LibraryFilters; total: number; onChange: (next: LibraryFilters) => void }) {
  const pages = Math.max(1, Math.ceil(total / LIBRARY_PAGE));
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
      <Button type="button" variant="outline" size="sm" disabled={filters.page === 0} onClick={() => onChange({ ...filters, page: filters.page - 1 })}>
        Previous
      </Button>
      <span>
        Page {filters.page + 1} of {pages}
      </span>
      <Button type="button" variant="outline" size="sm" disabled={filters.page + 1 >= pages} onClick={() => onChange({ ...filters, page: filters.page + 1 })}>
        Next
      </Button>
    </div>
  );
}

export function LibraryTile({
  item,
  selected,
  onClick,
}: {
  item: LibraryMedia;
  /** Set when tiles can be ticked (the picker); undefined on the Media page. */
  selected?: boolean;
  onClick: () => void;
}) {
  return (
    <li className="grid content-start gap-1">
      <button
        type="button"
        onClick={onClick}
        aria-pressed={selected}
        aria-label={`${selected === undefined ? 'Open' : selected ? 'Deselect' : 'Select'} ${item.name}`}
        className={cn(
          'relative aspect-square overflow-hidden rounded-md border bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
          selected && 'border-primary ring-2 ring-primary'
        )}
      >
        <LibraryThumb item={item} />
        {item.media_type === 'video' && (
          <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground shadow-sm">
            <FilmIcon className="size-3" /> Video
          </span>
        )}
        {selected && (
          <span className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow">
            <CheckIcon className="size-4" />
          </span>
        )}
      </button>
      <p className="truncate text-xs" title={item.name}>
        {item.name}
      </p>
      {item.size_bytes !== null && <p className="-mt-1 text-xs text-muted-foreground">{formatBytes(item.size_bytes)}</p>}
    </li>
  );
}
