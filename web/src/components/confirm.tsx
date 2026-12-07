import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

// The React stand-in for public/common.js's confirmDialog(): `await confirm(message, opts)`
// resolves true or false. Never a native confirm() (a product rule, see CLAUDE.md).

// cancelText: null shows only the confirm button, for a message that just needs closing.
// extra adds a third button: it closes the dialog (the promise resolves false) and then runs onSelect.
type ConfirmOptions = {
  title?: string;
  confirmText?: string;
  cancelText?: string | null;
  destructive?: boolean;
  extra?: { label: string; onSelect: () => void };
};
type ConfirmFn = (message: string, options?: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ message: string; options: ConfirmOptions } | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback<ConfirmFn>((message, options = {}) => {
    resolver.current?.(false);
    setState({ message, options });
    return new Promise((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const settle = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setState(null);
  };

  const { message, options } = state ?? { message: '', options: {} };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog open={state !== null} onOpenChange={(open) => !open && settle(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{options.title ?? 'Are you sure?'}</AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-line break-words">{message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {options.cancelText !== null && <AlertDialogCancel>{options.cancelText ?? 'Cancel'}</AlertDialogCancel>}
            {options.extra && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const run = options.extra!.onSelect;
                  settle(false);
                  run();
                }}
              >
                {options.extra.label}
              </Button>
            )}
            <AlertDialogAction variant={options.destructive ? 'destructive' : 'default'} onClick={() => settle(true)}>
              {options.confirmText ?? 'Confirm'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const fn = useContext(ConfirmContext);
  if (!fn) throw new Error('useConfirm needs a ConfirmProvider');
  return fn;
}
