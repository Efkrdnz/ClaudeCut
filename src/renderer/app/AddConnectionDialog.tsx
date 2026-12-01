import * as D from '@radix-ui/react-dialog';
import type { Brand } from '@shared/types';
import { HeyGenConnection } from '../modules/avatar/HeyGen';

const PLATFORMS = [
  { id: 'youtube', name: 'YouTube Shorts', note: 'YouTube Data API v3 (OAuth)' },
  { id: 'instagram', name: 'Instagram Reels', note: 'Meta app with instagram_content_publish' },
  { id: 'tiktok', name: 'TikTok', note: 'Content Posting API (private until audited)' },
  { id: 'facebook', name: 'Facebook Reels', note: 'Meta app, Page publishing' },
];

export function AddConnectionDialog({ open, onOpenChange, brand }: { open: boolean; onOpenChange(o: boolean): void; brand: Brand | null }) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <D.Content className="fixed left-1/2 top-1/2 z-50 w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-[12px] border border-line bg-panel p-5 shadow-2xl">
          <D.Title className="text-[16px] font-semibold">Add Connection</D.Title>
          <D.Description className="mt-1 text-[12px] text-ink-3">
            {brand ? `Publishing accounts for ${brand.name}.` : 'Pick a brand first; connections belong to a brand.'} OAuth sign-in arrives in Slice 7.
          </D.Description>
          <div className="mt-4">
            <HeyGenConnection compact />
          </div>
          <div className="mt-3 text-[11px] font-bold uppercase tracking-wide text-ink-3">Publishing</div>
          <div className="mt-1.5 space-y-2">
            {PLATFORMS.map((p) => (
              <div key={p.id} className="flex items-center justify-between rounded-[8px] border border-line bg-panel-2 px-3 py-2.5">
                <div>
                  <div className="font-semibold">{p.name}</div>
                  <div className="text-[11px] text-ink-3">{p.note}</div>
                </div>
                <button disabled className="btn-dark h-8 rounded-[7px] px-3 text-[12px] opacity-50">
                  Connect
                </button>
              </div>
            ))}
          </div>
          <div className="mt-4 flex justify-end">
            <D.Close className="btn-dark h-9 rounded-[8px] px-4 text-[13px]">Close</D.Close>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
