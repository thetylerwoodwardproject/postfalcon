import { CheckIcon, MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { ACCENTS, setAccent, setTheme, useAppearance, type ThemeChoice } from '@/lib/appearance';
import { cn } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

// Settings -> Appearance: light/dark/system and the accent colour for buttons, links and focus
// rings. Saved in this browser (lib/appearance.ts), so it applies to every page here at once.
export function AppearanceCard() {
  const { theme, accent } = useAppearance();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Appearance</CardTitle>
        <CardDescription>How the app looks in this browser.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <div className="grid gap-2">
          <Label id="theme-label">Theme</Label>
          <ToggleGroup
            type="single"
            value={theme}
            onValueChange={(v) => v && setTheme(v as ThemeChoice)}
            aria-labelledby="theme-label"
            className="w-full sm:w-fit"
          >
            <ToggleGroupItem value="light">
              <SunIcon className="size-4" /> Light
            </ToggleGroupItem>
            <ToggleGroupItem value="dark">
              <MoonIcon className="size-4" /> Dark
            </ToggleGroupItem>
            <ToggleGroupItem value="system">
              <MonitorIcon className="size-4" /> System
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div className="grid gap-2">
          <Label id="accent-label">Accent colour</Label>
          <p className="text-sm text-muted-foreground">Used for buttons, links and highlights.</p>
          <div role="radiogroup" aria-labelledby="accent-label" className="flex flex-wrap gap-2">
            {ACCENTS.map((a) => {
              const selected = accent === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setAccent(a.id)}
                  className={cn(
                    'flex h-10 items-center gap-2 rounded-md border px-3 text-sm font-medium shadow-xs transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9',
                    selected && 'border-primary ring-1 ring-primary'
                  )}
                >
                  <span className="flex size-4 items-center justify-center rounded-full ring-1 ring-black/10 ring-inset dark:ring-white/40" style={{ background: a.swatch }}>
                    {selected && <CheckIcon className="size-3 text-white" strokeWidth={3} />}
                  </span>
                  {a.label}
                </button>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
