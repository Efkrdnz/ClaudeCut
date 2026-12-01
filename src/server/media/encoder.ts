import { ffmpegPath, run } from './ffmpeg';

let cached: Promise<string> | null = null;

/**
 * Pick the H.264 encoder: NVENC when the GPU and driver actually work (tested by encoding a few
 * frames, since an ffmpeg build can list h264_nvenc without a usable GPU), else libx264.
 */
export function videoEncoder(): Promise<string> {
  cached ??= (async () => {
    for (const enc of ['h264_nvenc', 'h264_qsv', 'h264_amf']) {
      try {
        const r = await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=320x240:d=0.2', '-c:v', enc, '-f', 'null', '-'], {
          timeoutMs: 15000,
        });
        if (r.code === 0) return enc;
      } catch {
        /* try next */
      }
    }
    return 'libx264';
  })();
  return cached;
}

export function encoderArgs(enc: string): string[] {
  switch (enc) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '21', '-b:v', '0'];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-global_quality', '22'];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22'];
    default:
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19'];
  }
}
