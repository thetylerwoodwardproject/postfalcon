import { CopyIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// A secret shown once (API token, webhook signing secret) with a Copy button.
export function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    toast.success('Copied to clipboard.');
  };
  return (
    <div className="grid gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
      <Label htmlFor={id}>
        {label} <span className="font-normal text-muted-foreground">(copy it now, you won't see it again)</span>
      </Label>
      <div className="flex gap-2">
        <Input id={id} value={value} readOnly className="font-mono" onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" variant="outline" onClick={copy}>
          <CopyIcon /> Copy
        </Button>
      </div>
    </div>
  );
}
