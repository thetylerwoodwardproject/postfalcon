import { useState } from 'react';
import { RotateCwIcon } from 'lucide-react';
import { platformName, readablePostError, type Post } from '@/lib/posts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

// What clicking a failed post on the calendar opens: why it failed and a real Retry, with Edit,
// Duplicate and Delete beside it. Retry puts the post back to 'scheduled' (its time has passed, so
// the scheduler sends it on its next run); the callbacks do the work and report errors themselves.
export function FailedPostDialog({
  post,
  canEdit,
  onClose,
  onRetry,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  post: Post;
  canEdit: boolean;
  onClose: () => void;
  onRetry: (post: Post) => Promise<void>;
  onEdit: (post: Post) => void;
  onDuplicate: (post: Post) => void;
  onDelete: (post: Post) => Promise<void>;
}) {
  const [busy, setBusy] = useState<'retry' | 'delete' | null>(null);
  const run = (kind: 'retry' | 'delete', action: (p: Post) => Promise<void>) => async () => {
    setBusy(kind);
    try {
      await action(post);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <div className="grid gap-2 pr-6">
          <DialogTitle>Failed post</DialogTitle>
          <DialogDescription className="line-clamp-4 break-words whitespace-pre-wrap">
            {post.account_display_name || platformName(post.platform)} · {new Date(post.scheduled_for!).toLocaleString()}
            {'\n'}
            {post.content}
          </DialogDescription>
          <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm break-words text-destructive">
            {readablePostError(post.error_message)}
          </p>
        </div>
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={run('delete', onDelete)} disabled={!!busy}>
              {busy === 'delete' ? 'Deleting…' : 'Delete'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => onDuplicate(post)} disabled={!!busy}>
              Duplicate
            </Button>
            <Button type="button" variant="ghost" onClick={() => onEdit(post)} disabled={!!busy}>
              Edit post
            </Button>
            <Button type="button" className="ml-auto" onClick={run('retry', onRetry)} disabled={!!busy}>
              <RotateCwIcon /> {busy === 'retry' ? 'Retrying…' : 'Retry'}
            </Button>
          </div>
        ) : (
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
