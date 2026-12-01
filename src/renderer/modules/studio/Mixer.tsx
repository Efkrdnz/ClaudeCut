import { Headphones, MicOff } from 'lucide-react';
import { buildAudioChain, type EqPreset, type NoiseLevel } from '@shared/audio';
import { setListen, updateMixer, useLevels, useStudio } from '../../lib/studio';
import { cx } from '../../ui';

const SCALE = [0, -6, -18, -38, -60];
const pos = (db: number) => Math.max(0, Math.min(1, (db + 60) / 60)); // -60..0 dB → 0..1

/** Mixer strip (ref 04): MIC 1 meter, mute, low cut, noise, EQ, limiter + ceiling, studio sound. */
export function Mixer() {
  const mixer = useStudio((s) => s.setup.mixer);
  const devices = useStudio((s) => s.audioDevices);
  const mic = useStudio((s) => s.mic);
  const listen = useStudio((s) => s.listen);
  const chain = buildAudioChain(mixer);

  return (
    <div className="flex w-[176px] shrink-0 flex-col gap-2 rounded-[10px] border border-line bg-panel-2 p-2.5">
      <div className="text-[14px] font-semibold">Mixer</div>
      <div className="text-[11px] font-bold tracking-wider text-ink-2">MIC 1</div>
      <select
        value={mixer.micDeviceId ?? ''}
        onChange={(e) => updateMixer({ micDeviceId: e.target.value || null })}
        className="field h-7 w-full truncate px-1.5 text-[11px]"
        aria-label="Microphone"
        title={mic.label}
      >
        <option value="">Default microphone</option>
        {devices.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || 'Microphone'}
          </option>
        ))}
      </select>
      {mic.error && <div className="text-[11px] text-rec">{mic.error}</div>}

      <Meter muted={mixer.muted} />

      <div className="grid grid-cols-2 gap-1.5">
        <button
          onClick={() => updateMixer({ muted: !mixer.muted })}
          className={cx('flex h-8 items-center justify-center gap-1 rounded-[7px] text-[12px] font-semibold', mixer.muted ? 'bg-rec text-white' : 'btn-dark')}
        >
          {mixer.muted && <MicOff size={12} />} Mute
        </button>
        <button
          onClick={() => setListen(!listen)}
          title="Listen through headphones (processed approximately like the take)"
          className={cx('flex h-8 items-center justify-center gap-1 rounded-[7px] text-[12px] font-semibold', listen ? 'btn-gold' : 'btn-dark')}
        >
          <Headphones size={12} /> Listen
        </button>
      </div>

      <button onClick={() => updateMixer({ lowCut: !mixer.lowCut })} className={cx('h-8 rounded-[7px] text-[12px] font-semibold', mixer.lowCut ? 'btn-gold' : 'btn-dark')}>
        Low cut {mixer.lowCut ? '80 Hz' : 'off'}
      </button>

      <Field label="Noise">
        <select value={mixer.noise} onChange={(e) => updateMixer({ noise: e.target.value as NoiseLevel })} className="field h-8 w-full px-1.5 text-[12px]">
          <option value="off">Off</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </select>
      </Field>
      <Field label="EQ">
        <select value={mixer.eq} onChange={(e) => updateMixer({ eq: e.target.value as EqPreset })} className="field h-8 w-full px-1.5 text-[12px]">
          <option value="flat">Flat</option>
          <option value="presence">Voice presence</option>
          <option value="warm">Warm</option>
          <option value="bright">Bright</option>
        </select>
      </Field>
      <div className="grid grid-cols-[1fr_64px] items-end gap-1.5">
        <button onClick={() => updateMixer({ limiter: !mixer.limiter })} className={cx('h-8 rounded-[7px] text-[12px] font-semibold', mixer.limiter ? 'btn-gold' : 'btn-dark')}>
          Limiter
        </button>
        <Field label="Ceiling">
          <div className="field flex h-8 items-center pr-1.5">
            <input
              type="number"
              step={0.5}
              min={-12}
              max={0}
              value={mixer.ceilingDb}
              onChange={(e) => updateMixer({ ceilingDb: Math.max(-12, Math.min(0, Number(e.target.value))) })}
              className="w-full min-w-0 bg-transparent pl-1.5 text-[12px] outline-none"
            />
            <span className="text-[10px] text-ink-3">dB</span>
          </div>
        </Field>
      </div>

      <label className="mt-1 flex items-start gap-1.5 text-[12px] leading-tight">
        <input type="checkbox" checked={mixer.enhance} onChange={(e) => updateMixer({ enhance: e.target.checked })} className="mt-0.5 accent-[var(--color-gold)]" />
        Enhance new takes (studio sound)
      </label>
      <Field label={`Strength ${mixer.strength}`}>
        <input
          type="range"
          min={0}
          max={100}
          value={mixer.strength}
          disabled={!mixer.enhance}
          onChange={(e) => updateMixer({ strength: Number(e.target.value) })}
          className="w-full accent-[var(--color-gold)]"
        />
      </Field>
      <div className="mt-auto break-all font-mono text-[9.5px] leading-snug text-ink-3" title="ffmpeg audio chain applied to new takes (the raw file is kept)">
        {chain || 'no processing'}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-0.5">
      <span className="text-[11px] text-ink-3">{label}</span>
      {children}
    </label>
  );
}

function Meter({ muted }: { muted: boolean }) {
  const { peakDb, rmsDb, holdDb, lastClipAt } = useLevels();
  const clipping = Date.now() - lastClipAt < 1500;
  return (
    <div className="flex items-stretch gap-1.5">
      <div className="relative h-[180px] w-[26px] text-right font-mono text-[9px] text-ink-3">
        {SCALE.map((d) => (
          <span key={d} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - pos(d)) * 100}%` }}>
            {d}
          </span>
        ))}
      </div>
      <div className={cx('relative h-[180px] w-[18px] overflow-hidden rounded-[3px] bg-black/50', muted && 'opacity-40')} role="meter" aria-valuenow={Math.round(peakDb)} aria-valuemin={-60} aria-valuemax={0} aria-label="Mic level">
        <div
          className="absolute inset-x-0 bottom-0"
          style={{
            height: `${pos(peakDb) * 100}%`,
            background: 'linear-gradient(to top, #3ddc57 0%, #3ddc57 70%, #f5a623 70%, #f5a623 90%, #e5484d 90%)',
            backgroundSize: '100% 180px',
            backgroundPosition: 'bottom',
          }}
        />
        <div className="absolute inset-x-0 h-0.5 bg-white" style={{ bottom: `${pos(holdDb) * 100}%` }} />
      </div>
      <div className="flex flex-1 flex-col justify-between py-0.5 text-[10px]">
        <span className={cx('rounded px-1 py-0.5 text-center font-bold', clipping ? 'bg-rec text-white' : 'text-ink-3')}>{clipping ? 'CLIP' : 'peak'}</span>
        <span className="text-center font-mono text-ink-2">{peakDb <= -89 ? '−∞' : peakDb.toFixed(1)}</span>
        <span className="text-center font-mono text-ink-3">rms {rmsDb <= -89 ? '−∞' : rmsDb.toFixed(0)}</span>
      </div>
    </div>
  );
}
