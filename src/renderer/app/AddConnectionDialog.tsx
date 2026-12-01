import * as D from '@radix-ui/react-dialog';
import type { Brand } from '@shared/types';
import { HeyGenConnection } from '../modules/avatar/HeyGen';
import { Connections } from '../modules/deliver/Connections';
import { StorageCard, VisionPackCard } from '../modules/vision/VisionPack';
import { AiConnections } from './AiConnections';

export function AddConnectionDialog({ open, onOpenChange, brand }: { open: boolean; onOpenChange(o: boolean): void; brand: Brand | null }) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <D.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[640px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[12px] border border-line bg-panel p-5 shadow-2xl">
          <D.Title className="text-[16px] font-semibold">Connections &amp; settings</D.Title>
          <D.Description className="mt-1 text-[12px] text-ink-3">
            Credentials and account tokens are stored encrypted with your Windows account and only sent to the service they belong to.
          </D.Description>
          <div className="mb-1.5 mt-4 text-[11px] font-bold uppercase tracking-wide text-ink-3">AI connections</div>
          <AiConnections />
          <div className="mt-2 space-y-2">
            <HeyGenConnection compact />
            <VisionPackCard />
          </div>
          <div className="mb-1.5 mt-4 text-[11px] font-bold uppercase tracking-wide text-ink-3">Publishing</div>
          <Connections brandId={brand?.id ?? null} />
          <div className="mb-1.5 mt-4 text-[11px] font-bold uppercase tracking-wide text-ink-3">Storage</div>
          <StorageCard />
          <div className="mt-4 flex justify-end">
            <D.Close className="btn-dark h-9 rounded-[8px] px-4 text-[13px]">Close</D.Close>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
