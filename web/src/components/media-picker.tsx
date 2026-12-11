import { useState } from 'react';
import { type LibraryFilters, type LibraryMedia, useMediaLibrary } from '@/lib/media-library';
import { LibraryFiltersBar, LibraryPager, LibraryTile } from '@/components/library-grid';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

// The composer's "Choose from library": tick photos and videos from the team's media library and
// add them to the post. Each becomes the post's own copy when the post is saved.

export function MediaPicker({ room, onPick, onClose }: { room: number; onPick: (items: LibraryMedia[]) => void; onClose: () => void }) {
  const [filters, setFilters] = useState<LibraryFilters>({ type: '', q: '', page: 0 });
  const [chosen, setChosen] = useState<LibraryMedia[]>([]);
  const query = useMediaLibrary(filters);
  const items = query.data?.items ?? [];

  const toggle = (item: LibraryMedia) =>
    setChosen((list) => (list.some((c) => c.id === item.id) ? list.filter((c) => c.id !== item.id) : list.length < room ? [...list, item] : list));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-local-escape className="flex max-h-[min(44rem,calc(100dvh-2rem))] max-w-3xl flex-col gap-3">
        <div className="grid gap-1">
          <DialogTitle>Media library</DialogTitle>
          <DialogDescription>
            Pick photos or videos you've used before. {room > 0 ? `You can add ${room} more to this post.` : 'This post is full.'}
          </DialogDescription>
        </div>
        <LibraryFiltersBar filters={filters} onChange={setFilters} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {query.isPending ? (
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="aspect-square" />
              ))}
            </div>
          ) : query.isError ? (
            <p className="py-8 text-center text-sm text-destructive">Couldn't load the library.</p>
          ) : items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {filters.q || filters.type ? 'Nothing matches.' : 'Nothing here yet. Photos and videos you add to a post are kept here for next time.'}
            </p>
          ) : (
            <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4" aria-label="Media library">
              {items.map((item) => (
                <LibraryTile key={item.id} item={item} selected={chosen.some((c) => c.id === item.id)} onClick={() => toggle(item)} />
              ))}
            </ul>
          )}
        </div>
        <LibraryPager filters={filters} total={query.data?.total ?? 0} onChange={setFilters} />
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={chosen.length === 0}
            onClick={() => {
              onPick(chosen);
              onClose();
            }}
          >
            {chosen.length ? `Add ${chosen.length}` : 'Add'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
