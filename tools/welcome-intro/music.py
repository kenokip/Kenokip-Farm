# Original instrumental for the Kenokip Farm welcome intro: soft piano over a
# warm pad, gentle morning birds and a faint breeze. Everything is synthesised
# here from scratch (no samples, no third-party music), so it is fully ours.
import numpy as np
from scipy.signal import fftconvolve, butter, sosfilt
from scipy.io import wavfile
SR=44100; DUR=15.8; N=int(SR*DUR)
rng=np.random.default_rng(7)
L=np.zeros(N); R=np.zeros(N)
def midi(m): return 440*2**((m-69)/12)
def add(sig, start, pan=0.0, gain=1.0):
    i=int(start*SR); j=min(N, i+len(sig))
    if i>=N: return
    s=sig[:j-i]*gain
    L[i:j]+=s*np.cos((pan+1)*np.pi/4); R[i:j]+=s*np.sin((pan+1)*np.pi/4)
def piano(m, vel=0.5, length=4.0):
    f=midi(m); t=np.arange(int(SR*length))/SR; B=0.0004; out=np.zeros_like(t)
    for n in range(1,10):
        fn=n*f*np.sqrt(1+B*n*n)
        if fn>SR/2.2: break
        amp=(1/n**1.35)*(1 if n<4 else 0.7)
        dec=0.9+0.45*n+ (f/900)
        out+=amp*np.sin(2*np.pi*fn*t+rng.uniform(0,6.28))*np.exp(-t*dec)
    out+=0.25*np.sin(2*np.pi*f*1.002*t)*np.exp(-t*0.7)   # slight chorus/sustain
    att=np.minimum(1,t/0.006); out*=att
    soft=vel**1.4
    return out*soft*0.22
def pad(ms, start, length):
    t=np.arange(int(SR*length))/SR; out=np.zeros_like(t)
    for m in ms:
        f=midi(m)
        for d in (-0.12,0.0,0.11):
            out+=np.sin(2*np.pi*f*2**(d/12)*t+rng.uniform(0,6.28))*0.33
            out+=0.18*np.sin(2*np.pi*2*f*2**(d/12)*t)*0.33
    env=np.minimum(1,t/1.6)*np.minimum(1,(length-t)/1.4)
    out*=env*0.018
    add(out,start,-0.3,1); add(out,start,0.3,1)
BEAT=60/66
# D major: Dmaj9, Bm7(add11), Gmaj7, A6sus -> resolves on Dmaj9
chords=[ (38,[62,66,69,73,76]), (35,[59,62,66,69,74]), (31,[55,59,62,66,71]), (33,[57,62,64,66,69]), (38,[62,66,69,73,78]) ]
t0=0.6
for ci,(bass,tones) in enumerate(chords):
    st=t0+ci*4*BEAT
    last = ci==len(chords)-1
    add(piano(bass+12,0.42,6.0), st, -0.15)
    pad([bass+12]+tones[:3], st, 4*BEAT+ (2.5 if last else 0.9))
    if last:
        # final gentle rolled chord
        for k,m in enumerate(tones): add(piano(m,0.42-0.03*k,6.0), st+0.08*k, -0.2+0.1*k)
        break
    pattern=[0,2,1,3,4,3,2,1]
    for k,p in enumerate(pattern):
        m=tones[p]; vel=0.42 if k%2==0 else 0.34
        vel*=rng.uniform(0.92,1.05)
        add(piano(m,vel,3.5), st+k*BEAT/2+rng.uniform(-0.008,0.008), -0.25+0.12*p)
# morning birds
def chirp(f0,f1,dur):
    t=np.arange(int(SR*dur))/SR; f=np.linspace(f0,f1,len(t))
    ph=2*np.pi*np.cumsum(f)/SR + 0.8*np.sin(2*np.pi*38*t)
    env=np.sin(np.pi*t/dur)**2
    return np.sin(ph)*env
for k in range(9):
    st=rng.uniform(1.0, 13.0); pan=rng.uniform(-0.8,0.8); base=rng.uniform(2600,4200)
    for j in range(rng.integers(2,5)):
        d=rng.uniform(0.05,0.11); up=rng.random()<0.6
        add(chirp(base*(0.9 if up else 1.25), base*(1.3 if up else 0.85), d), st+j*rng.uniform(0.09,0.16), pan, 0.012)
# faint breeze
noise=rng.standard_normal(N); sos=butter(2,[90,700],btype='band',fs=SR,output='sos')
wind=sosfilt(sos,noise); swell=0.5+0.5*np.sin(2*np.pi*np.arange(N)/SR/7.0)
L+=wind*swell*0.004; R+=np.roll(wind,900)*swell*0.004
# reverb
ir_t=np.arange(int(SR*2.4))/SR
irL=rng.standard_normal(len(ir_t))*np.exp(-ir_t*2.6); irR=rng.standard_normal(len(ir_t))*np.exp(-ir_t*2.6)
sos2=butter(1,5000,fs=SR,output='sos'); irL=sosfilt(sos2,irL); irR=sosfilt(sos2,irR)
irL/=np.sqrt((irL**2).sum()); irR/=np.sqrt((irR**2).sum())
wl=fftconvolve(L,irL)[:N]; wr=fftconvolve(R,irR)[:N]
L=L*0.78+wl*0.30; R=R*0.78+wr*0.30
# gentle tone shaping + fades (no sub-bass rumble, softened top)
sos3=butter(1,9000,fs=SR,output='sos'); L=sosfilt(sos3,L); R=sosfilt(sos3,R)
hp=butter(2,80,btype='high',fs=SR,output='sos'); L=sosfilt(hp,L); R=sosfilt(hp,R)
t=np.arange(N)/SR
fade=np.minimum(1,t/1.2)*np.clip((DUR-t)/2.6,0,1)**1.5
L*=fade; R*=fade
peak=max(abs(L).max(),abs(R).max()); g=0.5/peak  # about -6 dBFS peak: soft by design
st=np.stack([L*g,R*g],1)
wavfile.write('music.wav',SR,(st*32767).astype(np.int16))
print('rms dBFS', 20*np.log10(np.sqrt((st**2).mean())))
