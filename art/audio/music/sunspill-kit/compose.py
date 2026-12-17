"""Render the original Sunspill composition sketches and 16-bar arrangement.

Dependencies: NumPy and FFmpeg. Run this file from any directory.
The individual audition layers share an exact four-bar grid.
"""
from pathlib import Path
import base64
import json
import subprocess
import tempfile
import wave

import numpy as np

OUT = Path(__file__).resolve().parent
RATE, BPM = 44100, 108
BEAT = 60 / BPM
PHRASE = round(16 * BEAT * RATE)
TAU = 2 * np.pi
rng = np.random.default_rng(14729)

# F#m(add9), Dmaj7, A(add9), E(sus2) resolving toward F#.
CHORDS = [
    (42, (54, 57, 61, 68)),
    (38, (54, 57, 61, 64)),
    (45, (52, 57, 59, 61)),
    (40, (52, 56, 59, 66)),
]

def samples(seconds):
    return round(seconds * RATE)

def hz(note):
    return 440 * 2 ** ((note - 69) / 12)

def ellipse(t, attack, release, length):
    return np.minimum(1, t / attack)**1.5 * np.minimum(1, (length - t) / release)**1.7

def put(bus, sig, at, gain, pan=0):
    idx = (round(at * BEAT * RATE) + np.arange(len(sig))) % len(bus)
    angle = (1 + pan) * np.pi / 4
    bus[idx] += sig[:, None] * gain * np.array([np.cos(angle), np.sin(angle)])

def note(pitch, length, tone, phase_offset=0):
    t = np.arange(samples(length)) / RATE
    f = hz(pitch)
    phase = TAU * f * t + phase_offset
    if tone == 'pad':
        phase += .20*np.sin(TAU*.29*t)
        out = (.62*np.sin(phase)+.24*np.sin(TAU*f*1.004*t+.6)
               +.10*np.sin(phase*2+.45)+.042*np.sin(phase*3))
        env = ellipse(t, .49, .76, length) * (.90+.10*np.sin(TAU*.32*t+.4))
    elif tone == 'keys':
        out = np.sin(phase+.39*np.exp(-3*t)*np.sin(2*phase))+.19*np.sin(2*phase+.2)
        env = ellipse(t,.026,.27,length)*np.exp(-1.35*t)
    elif tone == 'bass':
        out = .78*np.sin(phase)+.17*np.sin(2*phase)+.095*np.exp(-5*t)*np.sin(3*phase)
        env = ellipse(t,.016,.10,length)*np.exp(-.53*t)
    else:
        phase -= f*.0035*TAU*np.exp(-t/.045)
        phase += .13*np.sin(TAU*4.4*t)*np.minimum(t/.28,1)
        out = (np.sin(phase+.38*np.sin(phase))+.21*np.sin(TAU*f*.998*t+.5)
               +.11*np.exp(-2.6*t)*np.sin(phase*2))
        env = ellipse(t,.055,.19,length)*np.exp(-.26*t)
    return out*env

def opening(kind):
    mix=np.zeros((PHRASE,2))
    offsets = [0, 0, 0, 0]
    for bar, (root,pitches) in enumerate(CHORDS):
        at=4*bar+offsets[bar]
        if kind == 'afterglow':
            for i,(pitch,pan) in enumerate(zip(pitches,(-.62,.54,-.33,.46))):
                put(mix,note(pitch,4.85*BEAT,'pad',i*.66),at-.34,.070,pan)
            put(mix,note(root+12,3.6*BEAT,'keys'),at+.22,.048,-.16)
        elif kind == 'empty-station':
            for j,i in enumerate((0,2,1,3)):
                p = pitches[i]
                where=at+(0,1.23,2.15,3.32)[j]
                put(mix,note(p,1.85*BEAT,'keys'),where,.105-.010*j,(-.28,.34,-.10,.46)[j])
                put(mix,note(p,1.9*BEAT,'keys'),where+.74,.020,.5)
            for p,pan in zip((pitches[0]-12,pitches[2]),(-.63,.62)):
                put(mix,note(p,4.2*BEAT,'pad'),at-.12,.045,pan)
        else:
            for i,pitch in enumerate((pitches[0]-12,pitches[1],pitches[2],pitches[3])):
                for shift,duration,volume in ((0,1.73,.075),(2.04,1.44,.062)):
                    put(mix,note(pitch,duration*BEAT,'keys',i*.21),at+shift,.72*volume,(-.46,.46,-.27,.30)[i])
            put(mix,note(pitches[2],4.45*BEAT,'pad'),at-.24,.038,.65)
    return mix

def drum(kind):
    length={'kick':.31,'snare':.24,'hat':.12,'open':.27}[kind]
    t=np.arange(samples(length))/RATE
    noise=rng.standard_normal(len(t))
    if kind=='kick':
        ph=TAU*(48*t+80*.022*(1-np.exp(-t/.022)))
        return ellipse(t,.003,.08,length)*np.exp(-t/.080)*(.85*np.sin(ph)+.017*noise*np.exp(-t/.007))
    if kind=='snare':
        bright=np.diff(noise,prepend=noise[0])
        mid=np.convolve(noise,np.ones(5)/5,mode='same')
        return (.41*mid+.15*bright+.34*np.sin(TAU*174*t)*np.exp(-t/.032))*ellipse(t,.004,.06,length)*np.exp(-t/.068)
    bright=np.diff(noise,prepend=noise[0])
    bright=np.convolve(bright,np.ones(3)/3,mode='same')
    return bright*np.exp(-t/(.022 if kind=='hat' else .069))*ellipse(t,.002,.026,length)

def beat(kind):
    mix=np.zeros((PHRASE,2))
    nudge=.035 if kind=='headlights' else 0
    for bar,(root, _) in enumerate(CHORDS):
        at=4*bar
        if kind=='headlights':
            kicks=(0,1,2,3)
            hats=(.5,1.5,2.5,3.5)
            bass=((0,.63,0),(1.02,.49,12),(1.77,.68,0),(2.81,.45,7),(3.42,.45,12))
            snares=(1,3)
        elif kind=='half-light':
            kicks=(0,1.50,3.22) if bar%2==0 else (0,2.72)
            hats=(.5,1.5,2.75,3.5)
            bass=((0,1.34,0),(1.55,.68,0),(2.48,.59,12),(3.32,.58,0))
            snares=(2,)
        else:
            kicks=(0,1.8,2.54) if bar%2==0 else (0,1.5,3.15)
            hats=(.45,1.2,1.85,2.63,3.47)
            bass=((0,.83,0),(1.28,.47,7),(2.04,.71,0),(3.15,.74,12))
            snares=(1.04,3.04)
        for i,t in enumerate(kicks):
            put(mix,drum('kick'),at+t,.22*(1 if i==0 else .78))
        for t in snares:
            put(mix,drum('snare'),at+t+nudge,.127,-.07)
            put(mix,drum('snare'),at+t+.075,.022,.45)
        for i,t in enumerate(hats):
            put(mix,drum('open' if i==len(hats)-1 else 'hat'),at+t,.061 if i%2 else .043,(-1)**i*.33)
        for t,d,offset in bass:
            put(mix,note(root+offset-12,d*BEAT,'bass'),at+t,.142 if offset==0 else .100)
    return mix

# Each melody is a 4-bar phrase, with rests and a recognizable contour.
MELODIES={
 'far-signal': [(0.46,1.08,73),(1.86,1.51,69),(3.52,.44,68),
                (4.27,1.32,66),(6.14,1.45,64),(8.44,.96,69),
                (9.78,1.12,71),(11.0,.84,73),(12.52,1.06,71),
                (14.0,1.37,68),(15.53,.44,66)],
 'passing-lights': [(0.0,.63,66),(.83,.61,68),(1.49,1.56,69),(3.39,.48,73),
                    (4.14,.76,76),(5.15,.96,73),(6.4,1.25,69),
                    (8.02,.67,66),(8.89,.58,68),(9.59,1.38,69),(11.22,.69,71),
                    (12.15,.88,68),(13.23,1.42,66),(15.20,.65,64)],
 'one-more-mile': [(0.94,1.87,61),(3.06,.78,66),(4.55,1.16,64),(6.04,1.63,61),
                   (8.19,.94,64),(9.5,.75,69),(10.58,1.22,71),
                   (12.43,1.09,68),(13.78,.75,66),(14.92,1.11,64)],
}

def melody(kind, high=False):
    mix=np.zeros((PHRASE,2))
    for i,(at,dur,key) in enumerate(MELODIES[kind]):
        sig=note(key+12*int(high),dur*BEAT,'lead',i*.13)
        for delay,gain,pan in ((0,.117,.04),(.72,.027,-.48),(1.43,.013,.62)):
            put(mix,sig,at+delay,gain,pan)
    return mix

def arrangement(openings,beats,melodies):
    # Four phrases. Establish the track, state the melody, open up the
    # register with a response, then withdraw to the opening texture.
    i1 = openings['afterglow'] + .74*beats['half-light']
    i2 = .88*openings['afterglow'] + .95*beats['headlights'] + melodies['far-signal']
    i3 = openings['empty-station'] + beats['headlights'] + .94*melodies['passing-lights'] + .28*melody('one-more-mile',True)
    i4 = openings['afterglow'] + .73*beats['half-light'] + .79*melodies['one-more-mile']
    # Brief joins keep timbre changes smooth, preserving the grid.
    result=np.concatenate([i1,i2,i3,i4])
    n=samples(.040)
    t=np.linspace(0,1,n)[:,None]
    for idx in range(1,4):
        at=idx*PHRASE
        old=(i1,i2,i3)[idx-1]
        result[at:at+n]=(1-t)*old[:n]+t*result[at:at+n]
    result[:n]*=t
    result[-samples(.8):]*=np.linspace(1,0,samples(.8))[:,None]**1.4
    return result

def wav(filename, audio):
    assert np.max(np.abs(audio))<.99
    with wave.open(str(filename),'wb') as f:
        f.setparams((2,2,RATE,0,'NONE',''))
        f.writeframes(np.rint(audio*32767).astype('<i2').tobytes())

def mp3(wave_path, destination, bitrate, gain=1):
    opts=['ffmpeg','-v','error','-y','-i',str(wave_path)]
    if gain!=1:
        opts.extend(['-af',f'volume={gain}'])
    subprocess.run(opts+['-c:a','libmp3lame','-b:a',bitrate,str(destination)],check=True)

def main():
    openings={k:opening(k) for k in ('afterglow','empty-station','low-cloud')}
    beats={k:beat(k) for k in ('headlights','half-light','undertow')}
    melodies={k:melody(k) for k in MELODIES}
    with tempfile.TemporaryDirectory() as tmp:
        tmp=Path(tmp)
        encoded={}
        for name,layer in (openings|beats|melodies).items():
            one=tmp/(name+'.wav')
            target=tmp/(name+'.mp3')
            wav(one,layer)
            mp3(one,target,'128k')
            encoded[name]=base64.b64encode(target.read_bytes()).decode('ascii')
        # A classic local script supports loading these buffers from a file URL.
        (OUT/'layers.js').write_text('window.sunspillLayers = '+json.dumps(encoded,separators=(',',':'))+';\n')
        demo=arrangement(openings,beats,melodies)
        peak=np.max(np.abs(demo))
        demo*=min(1.85,.61/peak)
        wav(tmp/'demo.wav',demo)
        mp3(tmp/'demo.wav',OUT/'arrangement.mp3','224k')
    print(f'{len(encoded)} layers, {PHRASE/RATE:.3f}s each; draft arrangement {len(demo)/RATE:.3f}s')
if __name__ == '__main__':
    main()
