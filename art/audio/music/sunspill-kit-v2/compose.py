"""Sunspill's second editable sketch set. Requires NumPy and FFmpeg."""
from pathlib import Path
import base64
import json
import sys
import tempfile

import numpy as np

HERE = Path(__file__).resolve().parent
ORIGINAL = HERE.parent / 'sunspill-kit'
sys.dont_write_bytecode = True
sys.path.insert(0, str(ORIGINAL))
from compose import BEAT, CHORDS, PHRASE, RATE, TAU, drum, ellipse, hz, mp3, note, opening, put, samples, wav

GROOVES = {
    'soft-drive': {
        'kick': [(0,1),(1,.48),(2,.76),(3,.47)],
        'snare': [(1,.7),(3,.78)], 'hat': [1.5,3.5],
        'bass': [(0,1.68,0),(2,1.78,0)],
    },
    'slow-lane': {
        'kick': [(0,1),(2.72,.54)],
        'snare': [(2,.65)], 'hat': [1.5],
        'bass': [(0,2.47,0),(2.76,1.06,0)],
    },
    'undercurrent': {
        'kick': [(0,1),(1.76,.58),(2.60,.67)],
        'snare': [(3,.58)], 'hat': [1.20,3.5],
        'bass': [(0,1.12,0),(1.45,1.0,0),(2.7,1.07,7)],
    },
}

# Motifs leave space between the statements. The second half answers each
# opening idea over the same harmony, with one lift or withheld note.
MELODIES = {
    'last-light': [
        (.55,1.65,69),(2.42,1.08,66),(4.57,1.94,64),(7.18,.67,66),
        (8.38,2.24,69),(11.02,.7,71),(12.25,2.78,68),(15.3,.43,66),
    ],
    'blue-distance': [
        (.67,2.23,61),(3.22,.75,66),(4.46,2.93,64),
        (8.45,1.52,64),(10.08,1.73,69),(12.75,2.81,68),
    ],
    'fading-coordinates': [
        (.32,1.60,73),(2.40,.90,69),(4.63,1.40,66),
        (8.3,1.60,73),(10.4,1.07,76),(12.34,2.14,71),(14.70,.90,68),
    ],
}

def lowpass(x, cutoff, order=3):
    freq = np.fft.rfftfreq(len(x), 1/RATE)
    response = 1 / np.sqrt(1 + (freq/cutoff)**(2*order))
    return np.fft.irfft(np.fft.rfft(x)*response, len(x))

def voice(key, length, shape):
    t = np.arange(samples(length))/RATE
    f = hz(key)
    phase = TAU*f*t - .14*np.exp(-t/.12)
    if shape == 'last-light':
        phase += .18*np.sin(TAU*4.1*t)*np.minimum(1,(t/.7)**1.6)
        signal = (np.sin(phase + (.19+.22*np.exp(-t/.28))*np.sin(phase))
                  + .13*np.sin(TAU*f*1.003*t+.9) + .07*np.sin(phase*3))
        env = ellipse(t,.094,.31,length)*(.90+.10*np.exp(-t))
    elif shape == 'blue-distance':
        signal = .76*np.sin(phase) + .25*np.sin(2*phase+.86)*np.exp(-t*.4)
        signal += .22*np.sin(TAU*f*.997*t+.5)
        env = ellipse(t,.18,.34,length)
    else:
        signal = np.sin(phase + .81*np.exp(-t*.84)*np.sin(phase*2)) + .14*np.sin(phase*2)
        env = ellipse(t,.033,.26,length)*np.exp(-t*.51)
    return lowpass(signal*env,2800)

def compose_groove(name):
    pattern = GROOVES[name]
    out = np.zeros((PHRASE,2))
    for bar,(root,_) in enumerate(CHORDS):
        at=4*bar
        for when,weight in pattern['kick']:
            put(out,lowpass(drum('kick'),740),at+when,.22*weight)
        for when,weight in pattern['snare']:
            hit=lowpass(drum('snare'),2350)
            put(out,hit,at+when,.127*weight,.08)
            put(out,hit,at+when+.119,.013,-.37)
        for idx,when in enumerate(pattern['hat']):
            put(out,lowpass(drum('hat'),4600),at+when,.023,(-1)**idx*.42)
        for when,length,interval in pattern['bass']:
            key=root-12+interval
            # Bring E1 and D1 into a useful range with a soft parallel octave.
            low=note(key,length*BEAT,'bass')
            body=note(key+12,length*BEAT,'bass',.18)
            put(out,.80*low+.20*body,at+when,.17 if interval==0 else .09)
    return out

def compose_melody(name):
    out=np.zeros((PHRASE,2))
    for at,duration,key in MELODIES[name]:
        original=voice(key,duration*BEAT,name)
        put(out,original,at,.123,.04)
        if name=='fading-coordinates':
            echo=lowpass(original,1400)
            put(out,echo,at+.74,.038,-.65)
            put(out,echo,at+1.48,.016,.62)
        else:
            echo=lowpass(original,1100)
            put(out,echo,at+.81,.025,-.42)
            put(out,echo,at+1.64,.010,.60)
    return out

def draft_phrases(harmony, grooves, melodies):
    return [
        harmony+.68*grooves['slow-lane'],
        harmony+.82*grooves['soft-drive']+.96*melodies['last-light'],
        harmony+.88*grooves['soft-drive']+.94*melodies['blue-distance'],
        harmony+.75*grooves['slow-lane']+.80*melodies['last-light'],
    ]

def join_phrases(phrases):
    out=np.concatenate(phrases)
    cross=samples(.045)
    tr=np.linspace(0,1,cross)[:,None]
    for i in range(1,len(phrases)):
        start=i*PHRASE
        out[start:start+cross]=(1-tr)*phrases[i-1][:cross]+tr*phrases[i][:cross]
    out[:cross]*=tr
    tail=samples(.7)
    out[-tail:]*=np.linspace(1,0,tail)[:,None]
    return out*min(1.78,.62/np.max(np.abs(out)))

def build_arrangement(harmony, grooves, melodies):
    return join_phrases(draft_phrases(harmony,grooves,melodies))

def voiced_phrase(notes, shape, gain):
    out=np.zeros((PHRASE,2))
    for when,duration,key in notes:
        lead=voice(key,duration*BEAT,shape)
        put(out,lead,when,gain,.04)
        put(out,lowpass(lead,1200),when+.83,gain*.24,-.45)
        put(out,lowpass(lead,850),when+1.56,gain*.11,.5)
    return out

def bridge(building):
    # Dmaj7, E(add9), C#m7, F#m(add9). Change the bass movement
    # behind a spare melody while retaining the Afterglow palette.
    chords=[
        (38,(54,57,61,64)),
        (40,(52,56,59,66)),
        (37,(52,56,59,61)),
        (42,(54,57,61,68)),
    ]
    out=np.zeros((PHRASE,2))
    for bar,(root,keys) in enumerate(chords):
        at=4*bar
        for i,(key,pan) in enumerate(zip(keys,(-.62,.54,-.33,.46))):
            put(out,note(key,4.77*BEAT,'pad',i*.66),at-.25,.068,pan)
        put(out,note(root+12,3.8*BEAT,'keys'),at+.25,.04,-.16)
        put(out,note(root-12,3.61*BEAT,'bass'),at,.112 if building else .072)
        if building:
            for beat,weight in ((0,1),(2.62,.62)):
                put(out,lowpass(drum('kick'),690),at+beat,.17*weight)
            put(out,lowpass(drum('snare'),2100),at+2,.065,.12)
    if building:
        notes=[(.38,1.82,73),(3.10,.59,69),(4.57,1.68,71),(8.31,1.74,68),(10.51,1.02,71),(12.24,2.31,73),(14.91,.66,69)]
    else:
        notes=[(.67,2.15,69),(4.44,2.74,68),(8.40,1.94,64),(11.14,.50,68),(12.43,2.90,66)]
    return out+voiced_phrase(notes,'blue-distance',.106 if building else .092)

def build_extended_arrangement(harmony, grooves, melodies):
    slow=grooves['slow-lane']
    drive=grooves['soft-drive']
    echo=voiced_phrase([(3.08,.81,73),(6.92,.74,69),(10.64,1.27,76),(14.0,1.06,71)],'fading-coordinates',.044)
    turn=voiced_phrase([(.52,2,61),(4.41,2.11,64),(8.72,1.59,69),(10.65,1.04,71),(12.43,2.19,68),(15.04,.68,64)],'blue-distance',.105)
    outro=voiced_phrase([(.62,1.64,69),(4.40,2.09,66),(8.48,1.34,64),(12.41,2.20,59),(15.04,.61,68)],'last-light',.065)
    return join_phrases(draft_phrases(harmony,grooves,melodies)+[
        bridge(False),
        bridge(True),
        harmony+.97*drive+melodies['last-light']+echo,
        harmony+.82*grooves['undercurrent']+turn,
        harmony+.74*slow+.64*melodies['blue-distance'],
        harmony+.57*slow+outro,
    ])

def render_extended():
    grooves={key:compose_groove(key) for key in GROOVES}
    melodies={key:compose_melody(key) for key in MELODIES}
    extended=build_extended_arrangement(opening('afterglow'),grooves,melodies)
    with tempfile.TemporaryDirectory() as scratch:
        path=Path(scratch)/'extended.wav'
        wav(path,extended)
        mp3(path,HERE/'sunspill-extended.mp3','224k')
    print(f'Rendered {len(extended)//PHRASE*4} bars, {len(extended)/RATE:.3f}s.')

def main():
    grooves={key:compose_groove(key) for key in GROOVES}
    melodies={key:compose_melody(key) for key in MELODIES}
    old=(ORIGINAL/'layers.js').read_text().split(' = ',1)[1].strip().rstrip(';')
    # Keep exactly the Afterglow audio the user heard in the first kit.
    encoded={'afterglow':json.loads(old)['afterglow']}
    with tempfile.TemporaryDirectory() as scratch:
        scratch=Path(scratch)
        for key, y in (grooves|melodies).items():
            wav(scratch/'part.wav',y)
            mp3(scratch/'part.wav',scratch/'part.mp3','128k')
            encoded[key]=base64.b64encode((scratch/'part.mp3').read_bytes()).decode('ascii')
        (HERE/'layers.js').write_text('window.sunspillLayers = '+json.dumps(encoded,separators=(',',':'))+';\n')
        wav(scratch/'arrangement.wav',build_arrangement(opening('afterglow'),grooves,melodies))
        mp3(scratch/'arrangement.wav',HERE/'arrangement.mp3','224k')
    print('Rendered original Afterglow, six new parts, and a revised 16-bar draft.')

if __name__=='__main__':
    if sys.argv[1:] == ['--extended']:
        render_extended()
    else:
        main()
