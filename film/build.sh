#!/bin/bash
# Sealkit film build: real run -> data -> timeline -> picture -> synth score + effects -> mix. Captions only, no voice.
#   ./build.sh draft [workers]   1080p30 -> out/sealkit-draft-1080p.mp4
#   ./build.sh 4k [workers]      2160p60 master -> out/sealkit-demo-4k.mp4, then the <=10 MB 1080p upload copy
# Footage: capture/run.jsonl (node capture/run-sealkit.mjs run ~/agents/blind-booker; spends Terminal 3 TESTNET credits
# only) and capture/web/ (node capture/capture-web.mjs <pageUrl>). No paid API anywhere.
# Needs: node + Playwright (node_modules -> ~/Developer/demo-video-skill/engine/node_modules), Chrome, ffmpeg,
# numpy (~/.demo-video-tts/.venv). Fonts in assets/fonts: Hedvig Letters Serif and Inter, both SIL OFL 1.1.
# The renderer skips chunks that exist: after any scene edit, delete out/chunks*.
set -e
cd "$(dirname "$0")"
PY=~/.demo-video-tts/.venv/bin/python
MODE=${1:-draft}; WK=${2:-4}
[ -e node_modules ] || ln -s ~/Developer/demo-video-skill/engine/node_modules node_modules
python3 prep.py
mkdir -p out vo stills
node -e "
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
(async () => { const b = await chromium.launch({ channel: 'chrome', headless: true }); const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await p.goto('file://' + path.resolve('film.html')); await p.evaluate(() => window.READY);
for (const [k, f] of [['TIMELINE','timeline'],['EVENTS','events'],['DIEGETIC','diegetic']]) fs.writeFileSync('out/'+f+'.json', JSON.stringify(await p.evaluate((k) => window[k], k), null, 1));
await b.close(); })();"
$PY audio.py
if [ "$MODE" = 4k ]; then
  node render4k.mjs $WK 2
  python3 mix.py out/video-4k.mp4 out/sealkit-demo-4k.mp4
  ./upload.sh
else
  node render4k.mjs $WK 1
  python3 mix.py out/video-1080p.mp4 out/sealkit-draft-1080p.mp4
fi
echo BUILD-DONE
