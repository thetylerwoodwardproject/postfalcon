import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  NO_LEMMY_CHOICES,
  LemmyPanel,
  lemmyChoicesFromSaved,
  lemmyPayload,
  lemmyPublishProblem,
} from '@/components/composer/lemmy';

function Harness() {
  const [choices, setChoices] = useState(NO_LEMMY_CHOICES);
  return <LemmyPanel choices={choices} onChange={setChoices} />;
}

describe('Lemmy panel', () => {
  it('lets the user type a title and tick NSFW', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByLabelText('Title'), 'Hello');
    await user.click(screen.getByRole('checkbox', { name: 'Mark as NSFW' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Hello');
    expect(screen.getByRole('checkbox', { name: 'Mark as NSFW' })).toBeChecked();
  });
});

describe('Lemmy rules', () => {
  it('asks for a title only when publishing with no text to borrow one from', () => {
    const publish = { shown: true, publishing: true, content: '' };
    expect(lemmyPublishProblem(NO_LEMMY_CHOICES, publish)).toBe('Add a title for the Lemmy post.');
    expect(lemmyPublishProblem(NO_LEMMY_CHOICES, { ...publish, content: 'First line\nmore' })).toBeNull();
    expect(lemmyPublishProblem({ ...NO_LEMMY_CHOICES, title: 'T' }, publish)).toBeNull();
    expect(lemmyPublishProblem(NO_LEMMY_CHOICES, { ...publish, publishing: false })).toBeNull();
  });

  it('rejects a link that is not http(s), even on a draft', () => {
    const c = { ...NO_LEMMY_CHOICES, url: 'ftp://nope' };
    expect(lemmyPublishProblem(c, { shown: true, publishing: false, content: 'x' })).toMatch(/http/);
  });

  it('sends only what was filled in, and nothing when the panel is hidden', () => {
    expect(lemmyPayload(NO_LEMMY_CHOICES, false)).toBeNull();
    expect(lemmyPayload({ title: ' Hi ', url: '', nsfw: true }, true)).toEqual({ title: 'Hi', nsfw: true });
  });

  it('reads saved options back into the panel', () => {
    expect(lemmyChoicesFromSaved({ title: 'T', url: 'https://a.example', nsfw: true })).toEqual({
      title: 'T',
      url: 'https://a.example',
      nsfw: true,
    });
    expect(lemmyChoicesFromSaved(null)).toEqual(NO_LEMMY_CHOICES);
  });
});
