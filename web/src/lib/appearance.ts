import { useEffect, useState } from 'react';

// Theme and accent colour: kept in localStorage (same keys as the EJS pages) and stamped on <html>
// as data-theme / data-accent, which public/theme-init.js also does before paint on every page.
// The accent colours themselves are in web/src/accent.css.

export const ACCENTS = [
  { id: 'neutral', label: 'Neutral', swatch: '#171717' },
  { id: 'blue', label: 'Blue', swatch: '#3558ea' },
  { id: 'violet', label: 'Violet', swatch: '#7c3aed' },
  { id: 'rose', label: 'Rose', swatch: '#e11d48' },
  { id: 'orange', label: 'Orange', swatch: '#c2410c' },
  { id: 'green', label: 'Green', swatch: '#15803d' },
  { id: 'teal', label: 'Teal', swatch: '#0f766e' },
] as const;

export type AccentId = (typeof ACCENTS)[number]['id'];
export type ThemeChoice = 'light' | 'dark' | 'system';

const THEME_KEY = 'postfalcon-theme';
const ACCENT_KEY = 'postfalcon-accent';
const root = () => document.documentElement;

function systemTheme() {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function setTheme(choice: ThemeChoice) {
  if (choice === 'system') localStorage.removeItem(THEME_KEY);
  else localStorage.setItem(THEME_KEY, choice);
  root().setAttribute('data-theme', choice === 'system' ? systemTheme() : choice);
}

export function setAccent(accent: AccentId) {
  localStorage.setItem(ACCENT_KEY, accent);
  root().setAttribute('data-accent', accent);
}

function readAppearance() {
  const saved = localStorage.getItem(THEME_KEY);
  const accent = (root().getAttribute('data-accent') ?? 'neutral') as AccentId;
  return {
    theme: (saved === 'light' || saved === 'dark' ? saved : 'system') as ThemeChoice,
    resolved: (root().getAttribute('data-theme') === 'dark' ? 'dark' : 'light') as 'light' | 'dark',
    accent: ACCENTS.some((a) => a.id === accent) ? accent : 'neutral',
  };
}

// Re-renders when either attribute changes, wherever it was changed from.
export function useAppearance() {
  const [state, setState] = useState(readAppearance);
  useEffect(() => {
    const observer = new MutationObserver(() => setState(readAppearance()));
    observer.observe(root(), { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
    return () => observer.disconnect();
  }, []);
  return state;
}
