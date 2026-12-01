import { Empty } from '../ui';

export function Placeholder({ label, slice, what }: { label: string; slice: number; what: string }) {
  return (
    <Empty title={label}>
      <p className="max-w-[260px] text-[12px]">{what}</p>
      <span className="mt-1 rounded-full border border-line px-2.5 py-0.5 text-[11px]">Arrives in Slice {slice}</span>
    </Empty>
  );
}
