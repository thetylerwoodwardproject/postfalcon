import { useEffect, useRef, type ReactNode } from 'react';
import { CheckCircle2Icon, CircleAlertIcon, CopyIcon, TriangleAlertIcon } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// Pieces shared by the admin pages (web/src/pages/admin-*.tsx), which replace views/admin-*.ejs.

export function when(value: string | null | undefined) {
  return value ? new Date(value).toLocaleString() : '—';
}

export function day(value: string | null | undefined) {
  return value ? new Date(value).toLocaleDateString() : '—';
}

export function ago(value: string | null | undefined) {
  if (!value) return 'never';
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

export function bytes(n: number | null | undefined) {
  if (n == null) return '—';
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export type CheckLevel = 'error' | 'warn' | 'ok';

const CHECK_STYLE: Record<CheckLevel, { label: string; icon: typeof CheckCircle2Icon; className: string }> = {
  error: { label: 'Fix', icon: CircleAlertIcon, className: 'text-destructive' },
  warn: { label: 'Check', icon: TriangleAlertIcon, className: 'text-warning' },
  ok: { label: 'OK', icon: CheckCircle2Icon, className: 'text-success' },
};

// One line of a status list (setup checks, scheduler, alerts, version): an icon and a word for
// the level, so it never rests on colour alone.
export function Check({ level, title, detail }: { level: CheckLevel; title: ReactNode; detail?: ReactNode }) {
  const style = CHECK_STYLE[level];
  const Icon = style.icon;
  return (
    <li className="flex gap-3 py-2.5">
      <Icon className={cn('mt-0.5 size-4 shrink-0', style.className)} aria-hidden="true" />
      <div className="min-w-0 text-sm">
        <span className="sr-only">{style.label}: </span>
        <strong className="font-medium break-words">{title}</strong>
        {detail && <p className="mt-0.5 break-words text-muted-foreground">{detail}</p>}
      </div>
    </li>
  );
}

export function CheckList({ children }: { children: ReactNode }) {
  return <ul className="divide-y">{children}</ul>;
}

export function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card className="gap-1 px-4 py-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
    </Card>
  );
}

export function Tiles({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>;
}

// A wide table that scrolls sideways inside its card on a phone, never the page.
export function DataTable({ head, minWidth = '40rem', children }: { head: ReactNode[]; minWidth?: string; children: ReactNode }) {
  return (
    <div className="-mx-4 overflow-x-auto sm:-mx-6">
      <table className="w-full text-sm" style={{ minWidth }}>
        <thead className="border-b">
          <tr>
            {head.map((h, i) => (
              <th key={i} className={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
    </div>
  );
}

export const th = 'px-3 py-2 text-left text-xs font-medium whitespace-nowrap text-muted-foreground first:pl-4 last:pr-4 sm:first:pl-6 sm:last:pr-6';
export const td = 'px-3 py-2 align-top first:pl-4 last:pr-4 sm:first:pl-6 sm:last:pr-6';
export const tdNowrap = cn(td, 'whitespace-nowrap');

export function EmptyRow({ columns, children }: { columns: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={columns} className="px-4 py-6 text-center text-muted-foreground">
        {children}
      </td>
    </tr>
  );
}

// A row of filter fields and buttons: stacked on a phone, side by side from sm up.
export function FilterBar({ children, onSubmit, className }: { children: ReactNode; onSubmit?: () => void; className?: string }) {
  const cls = cn('flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end', className);
  if (!onSubmit) return <div className={cls}>{children}</div>;
  return (
    <form
      className={cls}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}

export function Field({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <div className={cn('grid gap-1.5', wide ? 'sm:min-w-80 sm:flex-1' : 'sm:w-52')}>{children}</div>;
}

export function Bad({ children }: { children: ReactNode }) {
  return <span className="font-medium text-destructive">{children}</span>;
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] break-all">{children}</code>;
}

// A link made for someone to pass on (invite, password reset), shown once with a Copy button.
export function LinkField({ id, label, value }: { id: string; label: string; value: string }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), [value]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success('Link copied.');
    } catch {
      input.current?.select();
      toast.warning('Select the link and copy it with Ctrl+C.');
    }
  };
  return (
    <div className="grid gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input ref={input} id={id} value={value} readOnly className="font-mono" onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" variant="outline" onClick={copy}>
          <CopyIcon /> Copy
        </Button>
      </div>
    </div>
  );
}
