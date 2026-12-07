import { api } from '@/lib/api';

// POST /api/ai/assist (routes/ai.js, lib/ai.js).
export type AssistMode = 'write' | 'rewrite' | 'polish' | 'shorten' | 'expand';

export const ASSIST_MODES: { value: AssistMode; label: string; needsText: boolean }[] = [
  { value: 'write', label: 'Write', needsText: false },
  { value: 'rewrite', label: 'Rewrite', needsText: true },
  { value: 'polish', label: 'Polish', needsText: true },
  { value: 'shorten', label: 'Shorten', needsText: true },
  { value: 'expand', label: 'Expand', needsText: true },
];

/** The mode to start on: polish what's typed, or write from an idea when the box is empty. */
export function defaultMode(text: string): AssistMode {
  return text.trim() ? 'polish' : 'write';
}

/** Why the request can't be sent yet, or null. Write needs an idea or some text; the rest need text. */
export function assistProblem(mode: AssistMode, text: string, instruction: string): string | null {
  if (mode === 'write') return text.trim() || instruction.trim() ? null : 'Type an idea in the caption or the box below.';
  return text.trim() ? null : 'Type some text in the caption first.';
}

export type AssistRequest = {
  mode: AssistMode;
  text: string;
  instruction: string;
  humanize: boolean;
  accountIds: number[];
  /** Tightest channel limit, sent only when "fit to channels" is on. */
  limit: number | null;
};

export function requestAssist(r: AssistRequest) {
  return api<{ text: string }>('/api/ai/assist', {
    method: 'POST',
    json: { mode: r.mode, text: r.text, instruction: r.instruction, humanize: r.humanize, account_ids: r.accountIds, limit: r.limit },
  });
}

export type Voice = { brand: string; tone: string; style: string; avoid: string; examples: string };
export type VoiceResponse = { voice: Voice; notes: Record<string, string>; enabled: boolean };
