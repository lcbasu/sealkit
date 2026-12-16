"""Final mix for the captions-only film: the synthesised score and effects onto the rendered picture. No voice.
    python3 mix.py out/video-4k.mp4 out/sealkit-demo-4k.mp4
"""
import subprocess, sys

video, dest = sys.argv[1], sys.argv[2]
f = ("[1:a]volume=-8dB,equalizer=f=2500:t=q:w=1.5:g=-2[sc];[2:a]volume=-7dB[fx];"
     "[sc][fx]amix=inputs=2:normalize=0,loudnorm=I=-15:TP=-1.0:LRA=9,aresample=48000[a]")
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", video, "-i", "vo/score.wav", "-i", "vo/sfx.wav", "-filter_complex", f,
                "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-shortest", "-movflags", "+faststart", dest], check=True)
print("mixed", dest)
