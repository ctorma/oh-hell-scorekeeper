"""Cuts the full render into the two in-app videos and makes their thumbnails.

Run after render.js and voice/mix.py:
    python3 tools/video/split.py

Inputs (in tools/video): oh-hell-how-to.mp4 (picture), soundtrack.wav (voice + music), durs.json (scene lengths).
Outputs (in media/): how-to-play-rules.mp4, how-to-use-the-app.mp4, poster-rules.jpg, poster-app.jpg
"""
import json, os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
MEDIA = os.path.join(HERE, '..', '..', 'media')
RULES_SCENES = 6  # title, the game, 17 hands, scoring, the hook, jokers. Everything after is the app.

durs = json.load(open(os.path.join(HERE, 'durs.json')))
cut = round(sum(durs[:RULES_SCENES]), 3)
total = round(sum(durs), 3)
video, audio = os.path.join(HERE, 'oh-hell-how-to.mp4'), os.path.join(HERE, 'soundtrack.wav')

def part(out, start, end, afilter):
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y',
                    '-ss', str(start), '-to', str(end), '-i', video,
                    '-ss', str(start), '-to', str(end), '-i', audio,
                    '-map', '0:v', '-map', '1:a',
                    '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-pix_fmt', 'yuv420p', '-tune', 'animation',
                    '-af', afilter + ',loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '44100', '-c:a', 'aac', '-b:a', '128k',
                    '-movflags', '+faststart', os.path.join(MEDIA, out)], check=True)

def poster(out, src, at):
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-ss', str(at), '-i', os.path.join(MEDIA, src),
                    '-frames:v', '1', '-vf', 'scale=480:-1', '-q:v', '4', os.path.join(MEDIA, out)], check=True)

rules_len = cut
part('how-to-play-rules.mp4', 0, cut, f'afade=t=out:st={rules_len - 1.5:.3f}:d=1.5')
part('how-to-use-the-app.mp4', cut, total, 'afade=t=in:d=0.6')
poster('poster-rules.jpg', 'how-to-play-rules.mp4', 1.8)
poster('poster-app.jpg', 'how-to-use-the-app.mp4', 3.0)

fmt = lambda s: f'{int(s // 60)}:{int(round(s % 60)):02d}'
print(f'rules {fmt(cut)}  app {fmt(total - cut)}')
