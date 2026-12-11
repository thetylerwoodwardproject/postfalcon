import { useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVerticalIcon, ImagePlusIcon, LibraryIcon, LinkIcon, TriangleAlertIcon, Undo2Icon, XIcon } from 'lucide-react';
import type { PostMedia } from '@/lib/posts';
import type { LibraryMedia } from '@/lib/media-library';
import { MediaPicker } from '@/components/media-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { Hint } from '@/components/composer/fields';

// The composer's media: saved items (already on the post), picked files and links for the server
// to fetch, in one list the user can reorder. Nothing reaches the server until the post is saved,
// removals included, so a removal can be undone (the newest first).

export const MAX_MEDIA = 10;

export type SavedItem = { key: string; kind: 'saved'; media: PostMedia; altText: string };
export type FileItem = { key: string; kind: 'file'; file: File; previewUrl: string; altText: string; duration: number | null };
export type LinkItem = { key: string; kind: 'link'; url: string; altText: string; video: boolean };
/** A photo or video picked from the media library; the server copies it onto the post when saved. */
export type LibraryItem = { key: string; kind: 'library'; media: LibraryMedia; altText: string };
export type MediaItem = SavedItem | FileItem | LinkItem | LibraryItem;
export type NewItem = FileItem | LinkItem | LibraryItem;

/** Upload progress per item key: 0 to 1 for a file, 'fetch' while the server downloads a link. */
export type UploadProgress = Record<string, number | 'fetch'>;

export const savedItem = (media: PostMedia, altText = media.alt_text ?? ''): SavedItem => ({ key: `s${media.id}`, kind: 'saved', media, altText });

export const libraryItem = (media: LibraryMedia): LibraryItem => ({ key: `l${media.id}-${crypto.randomUUID()}`, kind: 'library', media, altText: media.alt_text ?? '' });

export function isVideo(item: MediaItem) {
  if (item.kind === 'saved' || item.kind === 'library') return item.media.media_type === 'video';
  if (item.kind === 'file') return item.file.type.startsWith('video/');
  return item.video;
}

export function itemUrl(item: MediaItem) {
  return item.kind === 'file' ? item.previewUrl : item.kind === 'link' ? item.url : item.media.url;
}

/** The server stores a request's files first, then its links, then library items: the order new ids come back in. */
export function newItemsInUploadOrder(items: MediaItem[]): NewItem[] {
  return [
    ...items.filter((m): m is FileItem => m.kind === 'file'),
    ...items.filter((m): m is LinkItem => m.kind === 'link'),
    ...items.filter((m): m is LibraryItem => m.kind === 'library'),
  ];
}

/** Photos without alt text. Videos are left out: most platforms don't take a description for them. */
export function missingAltCount(items: MediaItem[]) {
  return items.filter((m) => !isVideo(m) && !m.altText.trim()).length;
}

export function linkProblem(value: string): string | null {
  const text = value.trim();
  if (!text) return 'Paste a link to a photo or video.';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "That doesn't look like a link.";
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Use an http or https link.';
  if (text.length > 2000) return 'That link is too long.';
  return null;
}

export const linkLooksLikeVideo = (url: string) => /\.(mp4|m4v|mov|webm)([?#]|$)/i.test(url);

/**
 * Each file's share of a multipart upload, from the fraction of the request sent so far. The form
 * sends files in order, so a file fills once the bytes before it and its own have gone.
 */
export function fileProgress(sizes: number[], fraction: number) {
  const total = sizes.reduce((a, b) => a + b, 0);
  const sent = Math.max(0, Math.min(1, fraction)) * total;
  let before = 0;
  return sizes.map((size) => {
    const done = size === 0 ? (sent >= before ? 1 : 0) : Math.max(0, Math.min(1, (sent - before) / size));
    before += size;
    return done;
  });
}

/**
 * The ids to send to PUT /media/order so the post matches the list as the user arranged it, or
 * null when the server's order already does. `ids` maps item keys to media ids; `server` is the
 * post's media as the server returned it.
 */
export function orderToSave(items: MediaItem[], ids: Map<string, number | string>, server: PostMedia[]) {
  const wanted = items.map((m) => ids.get(m.key));
  if (wanted.some((id) => id === undefined)) return null;
  const same = wanted.length === server.length && wanted.every((id, i) => String(id) === String(server[i].id));
  return same ? null : (wanted as (number | string)[]);
}

const label = (item: MediaItem, i: number, count: number) => `${isVideo(item) ? 'Video' : 'Photo'} ${i + 1} of ${count}`;

function Tile({
  item,
  index,
  count,
  progress,
  disabled,
  onAlt,
  onRemove,
}: {
  item: MediaItem;
  index: number;
  count: number;
  progress: number | 'fetch' | undefined;
  disabled: boolean;
  onAlt: (value: string) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.key, disabled });
  const [broken, setBroken] = useState(false);
  const url = itemUrl(item);
  const video = isVideo(item);
  const name = label(item, index, count);
  const noAlt = !video && !item.altText.trim();

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('grid content-start gap-1.5', isDragging && 'relative z-10 opacity-80')}
      data-testid="media-tile"
    >
      <div className="relative">
        <div
          {...attributes}
          {...listeners}
          aria-label={`${name}. Drag to reorder.`}
          aria-roledescription="sortable"
          className="relative aspect-square cursor-grab touch-manipulation overflow-hidden rounded-md border bg-muted outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50 active:cursor-grabbing"
        >
          {broken ? (
            <div className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-xs text-muted-foreground">
              <LinkIcon className="size-5" />
              <span className="w-full truncate">{item.kind === 'link' ? new URL(item.url).hostname : 'No preview'}</span>
            </div>
          ) : video ? (
            <video src={`${url}#t=0.1`} muted playsInline preload="metadata" className="pointer-events-none size-full object-cover" onError={() => setBroken(true)} />
          ) : (
            <img src={url} alt="" draggable={false} className="pointer-events-none size-full object-cover" onError={() => setBroken(true)} />
          )}
          <span className="pointer-events-none absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-full bg-background/80 text-muted-foreground shadow-sm">
            <GripVerticalIcon className="size-3.5" />
          </span>
          {item.kind === 'link' && (
            <span className="pointer-events-none absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground shadow-sm">
              <LinkIcon className="size-3" /> Link
            </span>
          )}
          {item.kind === 'library' && (
            <span className="pointer-events-none absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground shadow-sm">
              <LibraryIcon className="size-3" /> Library
            </span>
          )}
          {progress !== undefined && (
            <div className="absolute inset-x-0 bottom-0 bg-background/80 px-2 py-1.5" role="status" aria-label={`${name}: ${progress === 'fetch' ? 'fetching' : `${Math.round(progress * 100)}% uploaded`}`}>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                {progress === 'fetch' ? (
                  <div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
                ) : (
                  <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
                )}
              </div>
            </div>
          )}
        </div>
        <Button
          type="button"
          size="icon"
          variant="secondary"
          className="absolute top-1.5 right-1.5 size-8 rounded-full shadow"
          aria-label={`Remove ${name.toLowerCase()}`}
          onClick={onRemove}
          disabled={disabled}
        >
          <XIcon />
        </Button>
      </div>
      <Input aria-label={`Alt text for ${name.toLowerCase()}`} placeholder={video ? 'Description' : 'Alt text'} value={item.altText} onChange={(e) => onAlt(e.target.value)} />
      {noAlt && (
        <p className="flex items-center gap-1 text-xs text-warning">
          <TriangleAlertIcon className="size-3.5 shrink-0" /> No alt text
        </p>
      )}
    </li>
  );
}

export function MediaEditor({
  items,
  progress,
  disabled,
  onChange,
  onAddFiles,
  onAddLink,
  onAddLibrary,
  onRemove,
  removed,
  removedCount,
  onUndo,
}: {
  items: MediaItem[];
  progress: UploadProgress;
  disabled: boolean;
  onChange: (items: MediaItem[]) => void;
  onAddFiles: (files: FileList | null) => void;
  onAddLink: (url: string) => void;
  onAddLibrary: (items: LibraryMedia[]) => void;
  onRemove: (key: string) => void;
  /** The newest removal, which Undo brings back; removals only reach the server on Save. */
  removed: MediaItem | null;
  removedCount: number;
  onUndo: () => void;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const missing = missingAltCount(items);
  const room = items.length < MAX_MEDIA;

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = items.findIndex((m) => m.key === active.id);
    const to = items.findIndex((m) => m.key === over.id);
    if (from >= 0 && to >= 0) onChange(arrayMove(items, from, to));
  };

  const addLink = () => {
    const problem = linkProblem(link);
    if (problem) return setLinkError(problem);
    onAddLink(link.trim());
    setLink('');
    setLinkError(null);
    setLinkOpen(false);
  };

  return (
    <div className="grid gap-3">
      {items.length > 1 && <Hint>Drag to reorder. The first one leads the post.</Hint>}
      {items.length > 0 && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={items.map((m) => m.key)} strategy={rectSortingStrategy}>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label="Media">
              {items.map((item, i) => (
                <Tile
                  key={item.key}
                  item={item}
                  index={i}
                  count={items.length}
                  progress={progress[item.key]}
                  disabled={disabled}
                  onAlt={(value) => onChange(items.map((m) => (m.key === item.key ? { ...m, altText: value } : m)))}
                  onRemove={() => onRemove(item.key)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
      {removed && (
        <div className="flex items-center gap-3 rounded-md border bg-muted/50 py-1.5 pr-1.5 pl-3 text-sm" role="status">
          <span className="flex-1">
            {isVideo(removed) ? 'Video' : 'Photo'} removed{removedCount > 1 ? ` (${removedCount} in all)` : ''}.{' '}
            <span className="text-muted-foreground">Nothing changes on the post until you save.</span>
          </span>
          <Button type="button" variant="outline" size="sm" onClick={onUndo} disabled={disabled || items.length >= MAX_MEDIA}>
            <Undo2Icon /> Undo
          </Button>
        </div>
      )}
      {missing > 0 && (
        <p className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="note">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>
            {missing === 1 ? 'A photo has no alt text.' : `${missing} photos have no alt text.`} Alt text describes the image for people using screen
            readers. You can still post without it.
          </span>
        </p>
      )}
      {room && (
        <div className="flex flex-wrap gap-2">
          <label className={cn('w-fit', disabled && 'pointer-events-none opacity-50')}>
            <input
              type="file"
              accept="image/*,video/*"
              multiple
              className="sr-only"
              disabled={disabled}
              onChange={(e) => {
                onAddFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <span className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-md border bg-background px-4 text-sm font-medium shadow-xs hover:bg-accent has-[:focus-visible]:ring-[3px] md:h-9 [&_svg]:size-4">
              <ImagePlusIcon /> Add photo or video
            </span>
          </label>
          <Button type="button" variant="outline" onClick={() => setLibraryOpen(true)} disabled={disabled}>
            <LibraryIcon /> Choose from library
          </Button>
          {!linkOpen && (
            <Button type="button" variant="outline" onClick={() => setLinkOpen(true)} disabled={disabled}>
              <LinkIcon /> Add from a link
            </Button>
          )}
          <span className="self-center text-sm text-muted-foreground">
            {items.length} of {MAX_MEDIA}
          </span>
        </div>
      )}
      {libraryOpen && <MediaPicker room={MAX_MEDIA - items.length} onPick={onAddLibrary} onClose={() => setLibraryOpen(false)} />}
      {room && linkOpen && (
        <div className="grid gap-2">
          <div className="flex gap-2">
            <Input
              type="url"
              inputMode="url"
              autoFocus
              aria-label="Link to a photo or video"
              data-local-escape
              placeholder="https://example.com/photo.jpg"
              value={link}
              aria-invalid={!!linkError}
              onChange={(e) => {
                setLink(e.target.value);
                setLinkError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addLink();
                } else if (e.key === 'Escape') {
                  // The dialog leaves Escape alone here (see onEscapeKeyDown in composer.tsx).
                  setLinkOpen(false);
                }
              }}
            />
            <Button type="button" onClick={addLink}>
              Add
            </Button>
            <Button type="button" variant="ghost" onClick={() => setLinkOpen(false)}>
              Cancel
            </Button>
          </div>
          {linkError ? <p className="text-sm text-destructive">{linkError}</p> : <Hint>The file is fetched when you save. It has to be publicly reachable.</Hint>}
        </div>
      )}
    </div>
  );
}
