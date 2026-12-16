#!/bin/bash
# The upload copy: 1080p30 from the 4K master, two-pass to fit the 10 MB upload limit.
set -e
cd "$(dirname "$0")"
SRC=out/sealkit-demo-4k.mp4; DST=out/sealkit-demo-1080p.mp4
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$SRC")
# 8.8 MiB budget (lands ~9.4 MB, under 10 MB): 96 kbps audio, the rest video
VB=$(python3 -c "print(int(8.8*8*1024*1024/$DUR/1000 - 96))")
cd out
ffmpeg -y -loglevel error -i "../$SRC" -vf "scale=1920:1080:flags=lanczos,fps=30" -c:v libx264 -preset slow -b:v ${VB}k -pass 1 -passlogfile ff2pass -an -f mp4 /dev/null
ffmpeg -y -loglevel error -i "../$SRC" -vf "scale=1920:1080:flags=lanczos,fps=30" -c:v libx264 -preset slow -b:v ${VB}k -pass 2 -passlogfile ff2pass -pix_fmt yuv420p -profile:v high -c:a aac -b:a 96k -movflags +faststart "../$DST"
rm -f ff2pass*
cd ..
ls -l "$DST"
