import { ChevronDown } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

export function Button({
  variant = 'dark',
  size = 'md',
  className,
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'gold' | 'dark' | 'ghost' | 'danger'; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <button
      {...p}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-[8px] transition select-none disabled:opacity-50 disabled:pointer-events-none',
        variant === 'gold' && 'btn-gold',
        variant === 'dark' && 'btn-dark',
        variant === 'ghost' && 'text-ink-2 hover:text-ink hover:bg-raised',
        variant === 'danger' && 'bg-rec font-semibold text-white hover:brightness-110',
        size === 'sm' && 'h-7 px-2.5 text-[12px]',
        size === 'md' && 'h-9 px-3.5 text-[13px] font-medium',
        size === 'lg' && 'h-12 px-5 text-[15px]',
        className,
      )}
    />
  );
}

export function Select({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cx('relative', className)}>
      <select {...p} className="field h-9 w-full appearance-none pl-3 pr-8 text-[13px] font-medium cursor-pointer">
        {children}
      </select>
      <ChevronDown size={15} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-2" />
    </div>
  );
}

export function Pill({ children, className, tone }: { children: ReactNode; className?: string; tone?: 'warn' }) {
  return (
    <span
      className={cx(
        'inline-flex h-7 items-center rounded-[7px] border bg-panel-2 px-2.5 text-[12px]',
        tone === 'warn' ? 'border-gold/60 text-gold' : 'border-line text-ink-2',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Chip({ children, onRemove }: { children: ReactNode; onRemove?: () => void }) {
  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-gold/80 bg-gold/10 px-2.5 text-[12px] text-gold-hi">
      {children}
      {onRemove && (
        <button onClick={onRemove} className="ml-0.5 text-gold-hi/80 hover:text-white" aria-label="Remove">
          ×
        </button>
      )}
    </span>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-[10px] border border-line bg-panel', className)}>{children}</div>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-ink-3">
      <div className="text-[14px] font-semibold text-ink-2">{title}</div>
      {children}
    </div>
  );
}
