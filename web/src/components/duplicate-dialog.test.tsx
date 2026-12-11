import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DuplicateDialog } from '@/components/duplicate-dialog';
import type { Post } from '@/lib/posts';
import type { SocialAccount } from '@/lib/platforms';

const account = (id: number, platform: string, name: string): SocialAccount => ({ id, platform, display_name: name, avatar_url: null, needs_reconnect_at: null });
const accounts = [account(1, 'mastodon', 'Fedi'), account(2, 'bluesky', 'Sky'), account(3, 'threads', 'Loops')];
const post = { id: 9, social_account_id: 1, content: 'hello', platform: 'mastodon' } as unknown as Post;

afterEach(() => vi.unstubAllGlobals());

describe('DuplicateDialog', () => {
  it('starts on the original channel and can add others', async () => {
    const user = userEvent.setup();
    const requests: { url: string; body: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/csrf-token') return new Response(JSON.stringify({ csrfToken: 't' }));
        requests.push({ url, body: String(init?.body) });
        return new Response(JSON.stringify({ crosspost_group_id: 'g', posts: [{ id: 10 }, { id: 11 }] }), { status: 201 });
      })
    );
    const onDone = vi.fn();
    render(<DuplicateDialog post={post} accounts={accounts} onClose={() => {}} onDone={onDone} />);
    expect(screen.getByRole('button', { name: /Fedi/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Sky/ })).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: /Sky/ }));
    await user.click(screen.getByRole('button', { name: 'Make 2 drafts' }));

    expect(requests).toEqual([{ url: '/api/v1/posts/9/duplicate', body: JSON.stringify({ social_account_ids: [1, 2] }) }]);
    expect(onDone).toHaveBeenCalledWith([{ id: 10 }, { id: 11 }]);
  });

  it("can't submit with no channel picked", async () => {
    const user = userEvent.setup();
    render(<DuplicateDialog post={post} accounts={accounts} onClose={() => {}} onDone={() => {}} />);
    await user.click(screen.getByRole('button', { name: /Fedi/ }));
    expect(screen.getByRole('button', { name: 'Make draft' })).toBeDisabled();
  });
});
