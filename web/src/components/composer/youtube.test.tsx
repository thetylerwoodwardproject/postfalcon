import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  NO_YOUTUBE_CHOICES,
  YouTubePanel,
  youtubeChoicesFromSaved,
  youtubePayload,
  youtubePublishProblem,
} from '@/components/composer/youtube';

// What YouTube's audit checks in the composer: no default visibility, the made-for-kids
// question on every video, and the Terms of Service line.

function Harness() {
  const [choices, setChoices] = useState(NO_YOUTUBE_CHOICES);
  return <YouTubePanel choices={choices} onChange={setChoices} />;
}

const ready = { title: 'My video', privacy: 'unlisted', kids: 'no' as const };

describe('YouTube panel', () => {
  it('has no default visibility or audience, and links the Terms of Service', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByLabelText('Visibility')).toHaveValue('');
    expect(screen.getByRole('radio', { name: "No, it's not made for kids" })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: "Yes, it's made for kids" })).not.toBeChecked();
    expect(screen.getByRole('link', { name: 'YouTube Terms of Service' })).toHaveAttribute('href', 'https://www.youtube.com/t/terms');

    await user.type(screen.getByLabelText('Title'), 'Hello');
    await user.selectOptions(screen.getByLabelText('Visibility'), 'public');
    await user.click(screen.getByRole('radio', { name: "Yes, it's made for kids" }));
    expect(screen.getByLabelText('Title')).toHaveValue('Hello');
    expect(screen.getByLabelText('Visibility')).toHaveValue('public');
    expect(screen.getByRole('radio', { name: "Yes, it's made for kids" })).toBeChecked();
  });
});

describe('YouTube publish rules', () => {
  const ctx = { shown: true, publishing: true, hasVideo: true };

  it('lets drafts and posts without YouTube through', () => {
    expect(youtubePublishProblem(NO_YOUTUBE_CHOICES, { ...ctx, publishing: false })).toBeNull();
    expect(youtubePublishProblem(NO_YOUTUBE_CHOICES, { ...ctx, shown: false })).toBeNull();
  });

  it('needs a clean title, a visibility, the kids answer and a video', () => {
    expect(youtubePublishProblem({ ...ready, title: '  ' }, ctx)).toBe('Add a title for the YouTube video.');
    expect(youtubePublishProblem({ ...ready, title: 'a <b>' }, ctx)).toBe("YouTube titles can't contain < or >.");
    expect(youtubePublishProblem({ ...ready, privacy: '' }, ctx)).toBe('Choose who can see the video on YouTube.');
    expect(youtubePublishProblem({ ...ready, kids: '' }, ctx)).toBe('Tell YouTube whether this video is made for kids.');
    expect(youtubePublishProblem(ready, { ...ctx, hasVideo: false })).toBe('YouTube posts need a video attached.');
    expect(youtubePublishProblem(ready, ctx)).toBeNull();
  });

  it('sends what was chosen and restores it when editing', () => {
    expect(youtubePayload({ ...ready, title: ' My video ' }, true)).toEqual({ title: 'My video', privacy_status: 'unlisted', made_for_kids: false });
    expect(youtubePayload(ready, false)).toBeNull();
    expect(youtubeChoicesFromSaved({ title: 'T', privacy_status: 'public', made_for_kids: true })).toEqual({ title: 'T', privacy: 'public', kids: 'yes' });
    expect(youtubeChoicesFromSaved(null)).toEqual(NO_YOUTUBE_CHOICES);
  });
});
