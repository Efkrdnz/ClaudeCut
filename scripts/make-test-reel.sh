#!/usr/bin/env bash
# Generates a synthetic 9:16 test reel with hard cuts at known times (for analyzer tests).
# Usage: scripts/make-test-reel.sh out.mp4
set -euo pipefail
OUT=${1:-test-reel.mp4}
DURS=(0.8 1.2 2.0 0.6 3.2 1.5 1.8 2.4 1.1 2.6 1.9 0.9 2.2 1.7 2.1)
COLS=(0xd9822b 0x2b6cb0 0x38a169 0x805ad5 0x1a202c 0xc53030 0x2c7a7b 0xb7791f 0x4a5568 0x276749 0x9b2c2c 0x2a4365 0x744210 0x22543d 0x553c9a)
ARGS=(); FILT=""; N=${#DURS[@]}
for i in $(seq 0 $((N-1))); do
  ARGS+=(-f lavfi -i "color=c=${COLS[$i]}:s=540x960:r=30:d=${DURS[$i]}")
  FILT+="[$i:v]drawbox=x=40+$((i*25)):y=$((200+i*40)):w=220:h=220:color=white@0.6:t=fill[v$i];"
done
for i in $(seq 0 $((N-1))); do FILT+="[v$i]"; done
FILT+="concat=n=$N:v=1:a=0[v]"
TOTAL=$(printf "%s\n" "${DURS[@]}" | awk "{s+=\$1} END {print s}")
ffmpeg -hide_banner -loglevel error -y "${ARGS[@]}" -f lavfi -i "sine=f=220:d=$TOTAL" \
  -filter_complex "$FILT" -map "[v]" -map $N:a -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest "$OUT"
echo "wrote $OUT ($TOTAL s, $N shots)"
