import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImagePlusIcon, Trash2Icon } from 'lucide-react';
import { api, apiUpload, errorMessage } from '@/lib/api';
import { useCan } from '@/lib/bootstrap';
import { formatBytes, LIBRARY_KEY, useMediaLibrary, type LibraryFilters, type LibraryMedia } from '@/lib/media-library';
import { AppShell } from '@/components/app-shell';
import { useConfirm } from '@/components/confirm';
import { LibraryFiltersBar, LibraryPager, LibraryTile } from '@/components/library-grid';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

// The media library (routes/mediaLibrary.js): every photo and video used in a post is kept here,
// plus anything uploaded to it directly. Posts pick from it in the composer ("Choose from library").

function ItemDialog({ item, canEdit, onClose }: { item: LibraryMedia; canEdit: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [name, setName] = useState(item.name);
  const [alt, setAlt] = useState(item.alt_text ?? '');

  const save = useMutation({
    mutationFn: () => api<LibraryMedia>(`/api/v1/media-library/${item.id}`, { method: 'PATCH', json: { name: name.trim() || item.name, alt_text: alt.trim() || null } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: LIBRARY_KEY });
      toast.success('Saved.');
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/v1/media-library/${item.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: LIBRARY_KEY });
      toast.success('Removed from the library.');
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const busy = save.isPending || remove.isPending;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <div className="grid gap-1">
          <DialogTitle>Library item</DialogTitle>
          <DialogDescription>
            {item.media_type === 'video' ? 'Video' : 'Photo'}
            {item.size_bytes !== null ? ` · ${formatBytes(item.size_bytes)}` : ''} · added {new Date(item.created_at).toLocaleDateString()}
          </DialogDescription>
        </div>
        <div className="max-h-72 overflow-hidden rounded-md border bg-muted">
          {item.media_type === 'video' ? <video src={item.url} controls preload="metadata" className="max-h-72 w-full" /> : <img src={item.url} alt={alt} className="mx-auto max-h-72 object-contain" />}
        </div>
        <div className="grid gap-2">
          <Label htmlFor="library-name">Name</Label>
          <Input id="library-name" value={name} maxLength={200} disabled={!canEdit} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="library-alt">Alt text</Label>
          <Input id="library-alt" value={alt} maxLength={1000} disabled={!canEdit} placeholder="Used as the starting description when you add it to a post" onChange={(e) => setAlt(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={async () => {
                if (await confirm('Remove this from the library? Posts that already use it keep their own copy.', { confirmText: 'Remove', destructive: true })) remove.mutate();
              }}
            >
              <Trash2Icon /> Remove
            </Button>
          )}
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {canEdit ? 'Cancel' : 'Close'}
            </Button>
            {canEdit && (
              <Button type="button" onClick={() => save.mutate()} disabled={busy}>
                Save
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function MediaPage() {
  const qc = useQueryClient();
  const canEdit = useCan('editor');
  const [filters, setFilters] = useState<LibraryFilters>({ type: '', q: '', page: 0 });
  const [open, setOpen] = useState<LibraryMedia | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const query = useMediaLibrary(filters);
  const items = query.data?.items ?? [];

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const body = new FormData();
    Array.from(files).forEach((f) => body.append('media', f));
    setProgress(0);
    try {
      const { items: added } = await apiUpload<{ items: LibraryMedia[] }>('/api/v1/media-library', body, setProgress);
      qc.invalidateQueries({ queryKey: LIBRARY_KEY });
      toast.success(added.length === 1 ? 'Added to the library.' : `${added.length} files added to the library.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setProgress(null);
    }
  };

  return (
    <AppShell
      title="Media library"
      wide
      actions={
        canEdit && (
          <>
            <input ref={fileInput} type="file" accept="image/*,video/*" multiple className="sr-only" aria-label="Upload photos or videos" onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
            <Button size="sm" disabled={progress !== null} onClick={() => fileInput.current?.click()}>
              <ImagePlusIcon /> {progress === null ? 'Upload' : `Uploading… ${progress}%`}
            </Button>
          </>
        )
      }
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <p className="text-sm text-muted-foreground">
          Photos and videos you add to posts are kept here, so you can use them again from the composer. Posts keep their own copy, so removing one here never changes a post.
        </p>
        <LibraryFiltersBar filters={filters} onChange={setFilters} />
        {query.isPending ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {Array.from({ length: 12 }, (_, i) => (
              <Skeleton key={i} className="aspect-square" />
            ))}
          </div>
        ) : query.isError ? (
          <p className="py-8 text-center text-sm text-destructive">Couldn't load the library. {errorMessage(query.error)}</p>
        ) : items.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            {filters.q || filters.type ? 'Nothing matches.' : 'Nothing here yet. Upload a photo or video, or add one to a post and it will show up here.'}
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6" aria-label="Media library">
            {items.map((item) => (
              <LibraryTile key={item.id} item={item} onClick={() => setOpen(item)} />
            ))}
          </ul>
        )}
        <LibraryPager filters={filters} total={query.data?.total ?? 0} onChange={setFilters} />
      </div>
      {open && <ItemDialog item={open} canEdit={canEdit} onClose={() => setOpen(null)} />}
    </AppShell>
  );
}
