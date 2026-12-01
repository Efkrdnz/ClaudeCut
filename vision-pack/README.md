# ARK vision pack

A local helper that ARK runs to follow objects frame by frame and cut out their outlines (masks).
Gemini (phase B) says *what* and *roughly where*. This pack follows it precisely.

| Tier | Backend | Needs | Size | Quality |
|---|---|---|---|---|
| Lite | OpenCV tracker + GrabCut colour segmentation | any CPU | ~60 MB | Good on flat/blocky graphics (Minecraft); weaker on busy scenes |
| Full | SAM 2.1 (Meta) video predictor | NVIDIA GPU, CUDA | ~5 GB | Best: clean outlines through motion and occlusion |

ARK installs it into `%APPDATA%\ark-video\vision-pack` with `uv` (Add Connection → Vision pack). You can also run it by hand:

```bash
python ark_vision.py info
```

```bash
python ark_vision.py track --video clip.mp4 --start 4.9 --end 5.9 --fps 15 --box 0.15,0.23,0.06,0.56 --out out_dir --masks
```

`--box` is `x,y,w,h` as fractions of the source frame, at `--start`; repeat it for several objects. The output is `out_dir/track.json`, plus `out_dir/m_00000.png …` (white RGBA, with alpha = the objects' mask) when `--masks` is given.
