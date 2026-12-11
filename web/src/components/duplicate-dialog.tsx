import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { platformName, type Post } from '@/lib/posts';
import type { SocialAccount } from '@/lib/platforms';
import { AccountAvatar } from '@/components/account-avatar';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

// Duplicate a post as a draft on any channels, not only the original's. One channel opens the new
// draft in the composer; several make a draft on each (the caller decides what happens next).
export function DuplicateDialog({
  post,
  accounts,
  onClose,
  onDone,
}: {
  post: Post;
  accounts: SocialAccount[];
  onClose: () => void;
  onDone: (posts: Post[]) => void;
}) {
  const [selected, setSelected] = useState<number[]>(accounts.some((a) => a.id === post.social_account_id) ? [post.social_account_id] : []);
  const [busy, setBusy] = useState(false);

  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const submit = async () => {
    if (selected.length === 0 || busy) return;
    setBusy(true);
    try {
      const res = await api<Post | { posts: Post[] }>(`/api/v1/posts/${post.id}/duplicate`, { method: 'POST', json: { social_account_ids: selected } });
      onDone('posts' in res ? res.posts : [res]);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <div className="grid gap-1">
          <DialogTitle>Duplicate post</DialogTitle>
          <DialogDescription className="line-clamp-3 break-words whitespace-pre-wrap">{post.content}</DialogDescription>
        </div>
        <div className="grid gap-2">
          <p className="text-sm font-medium">Make a draft on</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Channels">
            {accounts.map((a) => {
              const on = selected.includes(a.id);
              return (
                <button
                  key={a.id}
                  type="button"
                  aria-pressed={on}
                  title={`${a.display_name} (${platformName(a.platform)})`}
                  onClick={() => toggle(a.id)}
                  className={cn(
                    'flex h-10 max-w-56 items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-sm transition-colors hover:bg-accent',
                    on ? 'border-primary bg-accent font-medium' : 'text-muted-foreground'
                  )}
                >
                  <AccountAvatar account={a} className="size-7 [&>span:last-child]:ring-background" />
                  <span className="truncate">{a.display_name}</span>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            Text and media are copied to each draft. Settings that belong to one platform (TikTok, YouTube, Lemmy) only carry over to that platform.
          </p>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={submit} disabled={busy || selected.length === 0}>
            {busy ? 'Duplicating…' : selected.length > 1 ? `Make ${selected.length} drafts` : 'Make draft'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
