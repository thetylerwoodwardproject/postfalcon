import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AiAssist } from '@/components/composer/ai-assist';

const state = { aiEnabled: true, canWrite: true };
vi.mock('@/lib/bootstrap', () => ({
  useBootstrap: () => ({ data: { aiEnabled: state.aiEnabled } }),
  useCan: () => state.canWrite,
}));
const requestAssist = vi.fn();
vi.mock('@/lib/ai-assist', async (orig) => ({ ...(await orig<typeof import('@/lib/ai-assist')>()), requestAssist: (r: unknown) => requestAssist(r) }));

function setup(content = 'we are thrilled to announce our new bike light') {
  const setContent = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
      <AiAssist content={content} setContent={setContent} accountIds={[3]} limit={300} />
    </QueryClientProvider>
  );
  return setContent;
}

beforeEach(() => {
  state.aiEnabled = true;
  state.canWrite = true;
  requestAssist.mockReset();
});

describe('AiAssist', () => {
  it('is hidden when the server has no key or the person cannot write', () => {
    state.aiEnabled = false;
    setup();
    expect(screen.queryByRole('button', { name: /Assist/ })).toBeNull();
  });

  it('is hidden for viewers', () => {
    state.canWrite = false;
    setup();
    expect(screen.queryByRole('button', { name: /Assist/ })).toBeNull();
  });

  it('asks for a polish by default, with the humanizer and the channel limit, and only replaces on Use it', async () => {
    requestAssist.mockResolvedValue({ text: 'New bike light, out now.' });
    const setContent = setup();
    await userEvent.click(screen.getByRole('button', { name: /Assist/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
    expect(requestAssist).toHaveBeenCalledWith(expect.objectContaining({ mode: 'polish', humanize: true, accountIds: [3], limit: 300 }));
    await waitFor(() => expect(screen.getByTestId('ai-suggestion').textContent).toBe('New bike light, out now.'));
    expect(setContent).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Use it' }));
    expect(setContent).toHaveBeenCalledWith('New bike light, out now.');
  });

  it('discards a suggestion without touching the caption, and can skip humanizing and fitting', async () => {
    requestAssist.mockResolvedValue({ text: 'x' });
    const setContent = setup();
    await userEvent.click(screen.getByRole('button', { name: /Assist/ }));
    await userEvent.click(screen.getByLabelText(/sound human/));
    await userEvent.click(screen.getByLabelText(/Fit the picked channels/));
    await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
    expect(requestAssist).toHaveBeenCalledWith(expect.objectContaining({ humanize: false, accountIds: [], limit: null }));
    await waitFor(() => screen.getByTestId('ai-suggestion'));
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByTestId('ai-suggestion')).toBeNull();
    expect(setContent).not.toHaveBeenCalled();
  });

  it('writes from an idea when the caption is empty', async () => {
    requestAssist.mockResolvedValue({ text: 'x' });
    setup('');
    await userEvent.click(screen.getByRole('button', { name: /Assist/ }));
    expect((screen.getByRole('button', { name: 'Suggest' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Instruction'), 'announce the sale');
    await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
    expect(requestAssist).toHaveBeenCalledWith(expect.objectContaining({ mode: 'write', instruction: 'announce the sale' }));
  });
});
