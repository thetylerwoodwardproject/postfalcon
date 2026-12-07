import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FailedPostDialog } from '@/components/failed-post-dialog';
import type { Post } from '@/lib/posts';

const post: Post = {
  id: 7,
  social_account_id: 1,
  platform: 'mastodon',
  account_display_name: '@me@mastodon.social',
  content: 'hello world',
  status: 'failed',
  scheduled_for: '2026-12-07T10:00:00.000Z',
  posted_at: null,
  created_at: '2026-12-07T09:00:00.000Z',
  updated_at: '2026-12-07T10:01:00.000Z',
  error_message: 'Mastodon post failed (422): {"error":"Cannot attach files that have not finished processing."}',
  repeat_interval: null,
  repeat_until: null,
};

function setup(canEdit = true) {
  const fns = { onClose: vi.fn(), onRetry: vi.fn(async () => {}), onEdit: vi.fn(), onDuplicate: vi.fn(), onDelete: vi.fn(async () => {}) };
  render(<FailedPostDialog post={post} canEdit={canEdit} {...fns} />);
  return fns;
}

describe('FailedPostDialog', () => {
  it('shows why it failed and retries with one click', async () => {
    const fns = setup();
    expect(screen.getByText(/have not finished processing/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(fns.onRetry).toHaveBeenCalledWith(post);
  });

  it('hands Edit, Duplicate and Delete to the caller', async () => {
    const fns = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Edit post' }));
    await userEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(fns.onEdit).toHaveBeenCalledWith(post);
    expect(fns.onDuplicate).toHaveBeenCalledWith(post);
    expect(fns.onDelete).toHaveBeenCalledWith(post);
  });

  it('offers only Close to someone who cannot edit', () => {
    setup(false);
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
  });
});
