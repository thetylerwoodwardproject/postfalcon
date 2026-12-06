import { describe, it, expect } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmProvider, useConfirm } from '@/components/confirm';
import { useState } from 'react';

function Harness() {
  const confirm = useConfirm();
  const [result, setResult] = useState('none');
  return (
    <>
      <button onClick={async () => setResult(String(await confirm('Really?', { confirmText: 'Yes' })))}>ask</button>
      <output>{result}</output>
    </>
  );
}

describe('confirm()', () => {
  it('resolves true when confirmed and false when cancelled', async () => {
    const user = userEvent.setup();
    render(
      <ConfirmProvider>
        <Harness />
      </ConfirmProvider>
    );

    await user.click(screen.getByText('ask'));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Really?');
    await user.click(screen.getByText('Yes'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('true'));

    await user.click(screen.getByText('ask'));
    await user.click(await screen.findByText('Cancel'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('false'));
  });
});
