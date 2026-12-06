import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  NO_TIKTOK_CHOICES,
  TIKTOK_BRANDED_URL,
  TIKTOK_MUSIC_URL,
  TikTokPanel,
  choicesFromSaved,
  discloseLabel,
  tiktokPayload,
  tiktokPublishProblem,
  type TikTokChoices,
  type TikTokCreator,
  type TikTokState,
} from '@/components/composer/tiktok';

// TikTok's Content Sharing Guidelines, which its app review checks against the composer.
// These pin that behaviour down; change it only on purpose.

const creator: TikTokCreator = {
  nickname: 'Falcon',
  username: 'falcon',
  privacy_level_options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
  comment_disabled: false,
  duet_disabled: true,
  stitch_disabled: false,
  max_video_post_duration_sec: 60,
};

const state = (patch: Partial<TikTokState> = {}): TikTokState => ({
  accountCount: 1,
  creator,
  choices: { ...NO_TIKTOK_CHOICES, privacy: 'PUBLIC_TO_EVERYONE' },
  durations: [],
  hasVideo: true,
  ...patch,
});

function Harness({ initial = NO_TIKTOK_CHOICES, info = creator, accountCount = 1 }: { initial?: TikTokChoices; info?: TikTokCreator | null; accountCount?: number }) {
  const [choices, setChoices] = useState(initial);
  return (
    <TikTokPanel
      tiktok={{ accountCount, creator: info, choices, setChoices, loading: false, error: null }}
      displayName="Falcon account"
      durations={[]}
    />
  );
}

describe('TikTok panel', () => {
  it('shows who is posting, has no default privacy level, and starts with every interaction off', () => {
    render(<Harness />);
    expect(screen.getByText(/Posting as/)).toHaveTextContent('Posting as Falcon (@falcon)');
    expect(screen.getByLabelText('Who can view this video')).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Select privacy level' })).toBeInTheDocument();
    for (const name of ['Comment', 'Duet', 'Stitch']) expect(screen.getByRole('checkbox', { name })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Disclose video content' })).not.toBeChecked();
  });

  it("greys out interactions the creator turned off in TikTok", () => {
    render(<Harness />);
    expect(screen.getByRole('checkbox', { name: 'Duet' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Comment' })).toBeEnabled();
    expect(screen.getByText('Greyed-out options are turned off in your TikTok app settings.')).toBeInTheDocument();
  });

  it('shows the music usage consent, and the branded content policy once branded content is ticked', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const consent = screen.getByTestId('tiktok-consent');
    expect(consent).toHaveTextContent("By posting, you agree to TikTok's Music Usage Confirmation.");
    expect(screen.getByRole('link', { name: 'Music Usage Confirmation' })).toHaveAttribute('href', TIKTOK_MUSIC_URL);

    await user.click(screen.getByRole('checkbox', { name: 'Disclose video content' }));
    expect(screen.getByRole('alert')).toHaveTextContent('You need to indicate if your content promotes yourself, a third party, or both.');

    await user.click(screen.getByRole('checkbox', { name: /Branded content/ }));
    expect(screen.getByTestId('tiktok-consent')).toHaveTextContent(
      "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."
    );
    expect(screen.getByRole('link', { name: 'Branded Content Policy' })).toHaveAttribute('href', TIKTOK_BRANDED_URL);
    expect(screen.getByText("Your video will be labeled as 'Paid partnership'.")).toBeInTheDocument();
  });

  it('makes "Only me" unavailable for branded content, and drops it if it was chosen', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...NO_TIKTOK_CHOICES, privacy: 'SELF_ONLY' }} />);
    expect(screen.getByLabelText('Who can view this video')).toHaveValue('SELF_ONLY');
    await user.click(screen.getByRole('checkbox', { name: 'Disclose video content' }));
    await user.click(screen.getByRole('checkbox', { name: /Branded content/ }));
    expect(screen.getByLabelText('Who can view this video')).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Only me (not available for branded content)' })).toBeDisabled();
  });

  it('labels your-brand disclosure as promotional content', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('checkbox', { name: 'Disclose video content' }));
    await user.click(screen.getByRole('checkbox', { name: /Your brand/ }));
    expect(screen.getByText("Your video will be labeled as 'Promotional content'.")).toBeInTheDocument();
  });

  it('asks for one TikTok account per post', () => {
    render(<Harness accountCount={2} info={null} />);
    expect(screen.getByText(/Pick one TikTok account per post/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Who can view this video')).not.toBeInTheDocument();
  });
});

describe('TikTok publish rules', () => {
  it('lets drafts through whatever is chosen', () => {
    expect(tiktokPublishProblem(state({ choices: NO_TIKTOK_CHOICES, hasVideo: false }), false)).toBeNull();
  });

  it('needs a privacy level, a finished disclosure, a short enough video and a video at all', () => {
    expect(tiktokPublishProblem(state({ choices: NO_TIKTOK_CHOICES }), true)).toBe('Choose who can view this video on TikTok.');
    expect(tiktokPublishProblem(state({ choices: { ...NO_TIKTOK_CHOICES, privacy: 'PUBLIC_TO_EVERYONE', disclose: true } }), true)).toBe(
      'You need to indicate if your content promotes yourself, a third party, or both.'
    );
    expect(tiktokPublishProblem(state({ durations: [90] }), true)).toBe('This video is 90s long — this TikTok account can post videos up to 60s.');
    expect(tiktokPublishProblem(state({ hasVideo: false }), true)).toBe('TikTok posts need a video attached.');
    expect(tiktokPublishProblem(state({ accountCount: 2 }), true)).toBe('Pick one TikTok account per post.');
    expect(tiktokPublishProblem(state({ creator: null }), true)).toMatch(/haven't loaded/);
    expect(tiktokPublishProblem(state(), true)).toBeNull();
  });

  it('sends interactions as chosen and disclosure only while disclosing', () => {
    expect(tiktokPayload(state())).toEqual({
      privacy_level: 'PUBLIC_TO_EVERYONE',
      allow_comment: false,
      allow_duet: false,
      allow_stitch: false,
      brand_organic: false,
      brand_content: false,
    });
    const choices = { ...NO_TIKTOK_CHOICES, comment: true, brandContent: true, disclose: false };
    expect(tiktokPayload(state({ choices }))).toEqual({
      allow_comment: true,
      allow_duet: false,
      allow_stitch: false,
      brand_organic: false,
      brand_content: false,
    });
  });

  it("restores a saved post's choices, minus what the creator no longer allows", () => {
    const restored = choicesFromSaved({ privacy_level: 'FOLLOWER_OF_CREATOR', allow_comment: true, allow_duet: true, brand_organic: true }, creator);
    expect(restored).toEqual({ privacy: '', comment: true, duet: false, stitch: false, disclose: true, brandOrganic: true, brandContent: false });
    expect(discloseLabel(restored).text).toBe("Your video will be labeled as 'Promotional content'.");
  });
});
