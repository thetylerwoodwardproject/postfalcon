import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  MediaEditor,
  fileProgress,
  libraryItem,
  linkLooksLikeVideo,
  linkProblem,
  missingAltCount,
  newItemsInUploadOrder,
  orderToSave,
  savedItem,
  type MediaItem,
} from '@/components/composer/media';
import type { PostMedia } from '@/lib/posts';

const photo = (id: number, alt: string | null = null): PostMedia => ({ id, url: `/uploads/${id}.jpg`, media_type: 'image', alt_text: alt });
const file = (key: string, type = 'image/jpeg'): MediaItem => ({ key, kind: 'file', file: new File(['x'], `${key}.jpg`, { type }), previewUrl: `blob:${key}`, altText: '', duration: null });
const link = (key: string, url = 'https://example.com/a.jpg'): MediaItem => ({ key, kind: 'link', url, altText: '', video: linkLooksLikeVideo(url) });

describe('media rules', () => {
  it('sends new files before links, as the server stores them', () => {
    const items = [link('l1'), savedItem(photo(1)), file('f1'), link('l2'), file('f2')];
    expect(newItemsInUploadOrder(items).map((m) => m.key)).toEqual(['f1', 'f2', 'l1', 'l2']);
  });

  it('sends library items last, after files and links', () => {
    const fromLibrary = libraryItem({ id: 7, url: '/uploads/7.jpg', media_type: 'image', name: 'a.jpg', alt_text: 'a cat', size_bytes: 10, created_at: '2026-01-01' });
    const items = [fromLibrary, link('l1'), savedItem(photo(1)), file('f1')];
    expect(newItemsInUploadOrder(items).map((m) => m.kind)).toEqual(['file', 'link', 'library']);
    expect(fromLibrary.altText).toBe('a cat');
  });

  it('counts photos without alt text, not videos', () => {
    const video = { ...photo(3), media_type: 'video' as const };
    expect(missingAltCount([savedItem(photo(1), 'a dog'), savedItem(photo(2)), savedItem(video), { ...file('f'), altText: '  ' }])).toBe(2);
  });

  it('checks links and guesses videos from the extension', () => {
    expect(linkProblem('')).toBe('Paste a link to a photo or video.');
    expect(linkProblem('not a link')).toBe("That doesn't look like a link.");
    expect(linkProblem('ftp://example.com/a.jpg')).toBe('Use an http or https link.');
    expect(linkProblem(' https://example.com/a.jpg ')).toBeNull();
    expect(linkLooksLikeVideo('https://x.test/clip.MP4?dl=1')).toBe(true);
    expect(linkLooksLikeVideo('https://x.test/photo.jpg')).toBe(false);
  });

  it("splits a request's progress across its files in order", () => {
    expect(fileProgress([100, 300], 0)).toEqual([0, 0]);
    expect(fileProgress([100, 300], 0.125)).toEqual([0.5, 0]);
    expect(fileProgress([100, 300], 0.5)).toEqual([1, 1 / 3]);
    expect(fileProgress([100, 300], 1)).toEqual([1, 1]);
  });

  it('asks for a reorder only when the list differs from the server', () => {
    const server = [photo(1), photo(2), photo(3)];
    const items = server.map((m) => savedItem(m));
    const ids = new Map(items.map((m) => [m.key, (m as { media: PostMedia }).media.id]));
    expect(orderToSave(items, ids, server)).toBeNull();
    expect(orderToSave([items[2], items[0], items[1]], ids, server)).toEqual([3, 1, 2]);
    // ids come back from Postgres as strings
    expect(orderToSave(items, ids, server.map((m) => ({ ...m, id: String(m.id) as unknown as number })))).toBeNull();
  });
});

function Harness({ initial }: { initial: MediaItem[] }) {
  const [items, setItems] = useState(initial);
  return (
    <MediaEditor
      items={items}
      progress={{}}
      disabled={false}
      onChange={setItems}
      onAddFiles={() => {}}
      onAddLink={(url) => setItems((l) => [...l, link(`l${l.length}`, url)])}
      onAddLibrary={() => {}}
      onRemove={(key) => setItems((l) => l.filter((m) => m.key !== key))}
      removed={null}
      removedCount={0}
      onUndo={() => {}}
    />
  );
}

describe('media editor', () => {
  it('warns about photos without alt text until they have it', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[savedItem(photo(1)), savedItem(photo(2), 'a cat')]} />);
    expect(screen.getByRole('note')).toHaveTextContent('A photo has no alt text.');
    expect(screen.getAllByText('No alt text')).toHaveLength(1);
    await user.type(screen.getByLabelText('Alt text for photo 1 of 2'), 'a dog');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('adds a link once it is a real one', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.click(screen.getByRole('button', { name: 'Add from a link' }));
    await user.type(screen.getByLabelText('Link to a photo or video'), 'nope{Enter}');
    expect(screen.getByText("That doesn't look like a link.")).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Link to a photo or video'));
    await user.type(screen.getByLabelText('Link to a photo or video'), 'https://example.com/a.jpg{Enter}');
    expect(screen.getAllByTestId('media-tile')).toHaveLength(1);
    expect(screen.getByText('Link')).toBeInTheDocument();
    expect(screen.queryByLabelText('Link to a photo or video')).not.toBeInTheDocument();
  });

  it('removes a tile and stops offering more at 10', async () => {
    const user = userEvent.setup();
    const ten = Array.from({ length: 10 }, (_, i) => savedItem(photo(i + 1), 'x'));
    render(<Harness initial={ten} />);
    expect(screen.queryByRole('button', { name: 'Add from a link' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove photo 3 of 10' }));
    expect(screen.getAllByTestId('media-tile')).toHaveLength(9);
    expect(screen.getByRole('button', { name: 'Add from a link' })).toBeInTheDocument();
  });


  it('offers Undo for the newest removal, which waits for Save', async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn();
    render(
      <MediaEditor
        items={[savedItem(photo(1), 'x')]}
        progress={{}}
        disabled={false}
        onChange={() => {}}
        onAddFiles={() => {}}
        onAddLink={() => {}}
        onAddLibrary={() => {}}
        onRemove={() => {}}
        removed={savedItem(photo(2))}
        removedCount={2}
        onUndo={onUndo}
      />
    );
    expect(screen.getByText(/Photo removed \(2 in all\)/)).toHaveTextContent('Photo removed (2 in all). Nothing changes on the post until you save.');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledOnce();
  });
});
