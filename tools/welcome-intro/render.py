# Builds the welcome video and the two sector videos from still photos:
# each shot gets a slow camera move (zoompan on a 2x-size still), a light
# warm grade, and soft 0.8 s crossfades between shots.
import subprocess, sys, os
from PIL import Image, ImageOps, ImageFilter
IMG='/tmp/repo_work/images/'
def prep(src, out, centering=(0.5,0.5)):
    im=Image.open(src).convert('RGB')
    im=ImageOps.fit(im,(2560,1440),Image.LANCZOS,centering=centering)
    im=im.filter(ImageFilter.UnsharpMask(radius=2.2,percent=55,threshold=2))
    im.save(out,quality=94)
P={}
def still(key, src, c=(0.5,0.5)): prep(src, key+'.jpg', c); P[key]=key+'.jpg'
still('tea','tea-sunrise.png',(0.5,0.6))
still('mist','aerial-mist.png',(0.5,0.55))
still('horses',IMG+'lightbox-horses.jpg',(0.6,0.55))
still('cows','cows-sunrise.png',(0.5,0.62))
still('hens_sunset','hens-sunset.png',(0.5,0.6))
still('hens_field','hens-field.png',(0.5,0.62))
still('farmhouse',IMG+'farmhouse.jpg',(0.5,0.55))
still('poultryhouse',IMG+'poultry-farm.jpg',(0.5,0.40))
still('calves',IMG+'lightbox-calves.jpg',(0.5,0.12))
still('foals',IMG+'lightbox-foals.jpg',(0.5,0.5))
MOVES={ # z, x, y as functions of on/d (p)
 'in':      ("1+0.12*on/{d}", "(iw-iw/zoom)*0.5", "(ih-ih/zoom)*0.5"),
 'in_up':   ("1+0.12*on/{d}", "(iw-iw/zoom)*0.5", "(ih-ih/zoom)*0.3"),
 'in_right':("1+0.13*on/{d}", "(iw-iw/zoom)*0.62", "(ih-ih/zoom)*0.42"),
 'out':     ("1.12-0.11*on/{d}", "(iw-iw/zoom)*0.5", "(ih-ih/zoom)*0.45"),
 'pan_r':   ("1.08", "(iw-iw/zoom)*on/{d}", "(ih-ih/zoom)*0.5"),
 'pan_l':   ("1.08", "(iw-iw/zoom)*(1-on/{d})", "(ih-ih/zoom)*0.5"),
 'pan_r_top':("1.07", "(iw-iw/zoom)*on/{d}", "(ih-ih/zoom)*0.15"),
}
G='colorbalance=rs=0.04:gs=0.01:bs=-0.04:rm=0.03:bm=-0.02,eq=saturation=1.05:contrast=1.03'
def render(shots, out, fade_in=True):
    # shots: (key, seconds, move, leak_opacity)
    args=['ffmpeg','-v','error','-y']
    for k,_,_,_ in shots: args+=['-i',P[k]]
    args+=['-i','leak.png']; L=len(shots)
    fc=[]; leaks=[i for i,s in enumerate(shots) if s[3]>0]
    if leaks: fc.append('[%d:v]split=%d%s'%(L,len(leaks),''.join('[lk%d]'%i for i in leaks)))
    for i,(k,sec,mv,lo) in enumerate(shots):
        d=int(round(sec*30)); z,x,y=[e.format(d=d) for e in MOVES[mv]]
        chain="[%d:v]zoompan=z='%s':x='%s':y='%s':d=%d:s=1280x720:fps=30,setsar=1,format=yuv420p,%s"%(i,z,x,y,d,G)
        if lo>0:
            fc.append(chain+'[b%d]'%i)
            fc.append("[lk%d]loop=-1:1:0,trim=duration=%.3f,format=gbrp[lf%d];[b%d]format=gbrp[bg%d];[bg%d][lf%d]blend=all_mode=screen:all_opacity=%.2f,format=yuv420p,vignette=PI/5,settb=1/30,fps=30[v%d]"%(i,sec,i,i,i,i,i,lo,i))
        else:
            fc.append(chain+',vignette=PI/6,settb=1/30,fps=30[v%d]'%i)
    prev='v0'; off=0.0
    for i in range(1,L):
        off+=shots[i-1][1]-0.8
        lab='x%d'%i
        fc.append('[%s][v%d]xfade=transition=fade:duration=0.8:offset=%.3f[%s]'%(prev,i,off,lab)); prev=lab
    fc.append('[%s]%sformat=yuv420p[out]'%(prev,'fade=t=in:st=0:d=0.8,' if fade_in else ''))
    args+=['-filter_complex',';'.join(fc),'-map','[out]','-an','-c:v','libx264','-preset','slow','-crf','17','-pix_fmt','yuv420p',out+'.tmp.mp4']
    subprocess.run(args,check=True); os.replace(out+'.tmp.mp4',out)
    print(out, subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',out],capture_output=True,text=True).stdout.strip())
which=sys.argv[1:] or ['welcome','poultry','cattle','horses']
if 'welcome' in which:
    render([('tea',3.4,'in_up',0.45),('mist',3.0,'pan_r',0.25),('horses',2.8,'in_right',0.55),('cows',2.8,'out',0.3),('hens_sunset',2.8,'in',0.2),('farmhouse',3.4,'in_up',0.35)],'welcome-master.mp4')
if 'poultry' in which:
    render([('hens_field',2.6,'in',0.25),('hens_sunset',2.4,'pan_l',0.15),('poultryhouse',2.2,'out',0.2)],'poultry-master.mp4')
if 'cattle' in which:
    render([('cows',3.2,'pan_r',0.3),('calves',3.0,'pan_r_top',0.15)],'cattle-master.mp4')
if 'horses' in which:
    render([('mist',2.4,'pan_r',0.3),('horses',2.8,'in_right',0.5),('foals',2.6,'out',0.25)],'horses-master.mp4')
