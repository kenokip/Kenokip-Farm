# Builds master.mp4 for the welcome intro. Run inside a folder holding s1.jpg, s2.jpg,
# s4.jpg, s5.jpg (2560x1440 stills) and leak.png (1280x720 warm light) — see README.md.
set -e
CLIP=${CLIP:-../../video-assets/from-enock/layer-house-clip-1.mp4}   # your own chickens clip (kept out of GitHub)
F=30
zp(){ # file dur zexpr xexpr yexpr
  echo "[$1]zoompan=z='$3':x='$4':y='$5':d=$(( $2 )):s=1280x720:fps=$F,setsar=1,format=yuv420p"
}
D1=108; D2=102; D3=84; D4=96; D5=114   # frames: 3.6s 3.4s 2.8s 3.2s 3.8s
G='colorbalance=rs=0.05:gs=0.01:bs=-0.05:rm=0.04:bm=-0.03,eq=saturation=1.06:contrast=1.03'
FC="[5:v]split[lk1][lk2];$(zp 0:v $D1 "1+0.13*on/$D1" "(iw-iw/zoom)*0.62" "(ih-ih/zoom)*0.42"),$G[a0];\
[lk1]loop=-1:1:0,trim=duration=3.6,format=gbrp[l1];[a0]format=gbrp[a0g];[a0g][l1]blend=all_mode=screen:all_opacity=0.85,format=yuv420p,colorbalance=rh=0.08:gh=0.03:bh=-0.08:rm=0.03,vignette=PI/5,settb=1/30,fps=30[v1];\
$(zp 1:v $D2 "1.07" "(iw-iw/zoom)*on/$D2" "(ih-ih/zoom)*0.15"),$G,vignette=PI/6,settb=1/30,fps=30[v2];\
[2:v]trim=start=6.0:duration=1.42,setpts=(PTS-STARTPTS)*2,minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:vsbmc=1,trim=duration=2.8,scale=1408:794,crop=1280:720:(in_w-1280)/2:in_h-720,fps=$F,setsar=1,format=yuv420p,$G,curves=all='0/0 0.22/0.06 0.55/0.5 1/1',eq=saturation=1.18,unsharp=5:5:0.6,vignette=PI/5,settb=1/30,fps=30[v3];\
$(zp 3:v $D4 "1.10-0.10*on/$D4" "(iw-iw/zoom)*0.5" "(ih-ih/zoom)*0.2"),$G,vignette=PI/6,settb=1/30,fps=30[v4];\
$(zp 4:v $D5 "1+0.1*on/$D5" "(iw-iw/zoom)*0.5" "(ih-ih/zoom)*0.35"),$G[a5];\
[lk2]loop=-1:1:0,trim=duration=3.8,format=gbrp[l5];[a5]format=gbrp[a5g];[a5g][l5]blend=all_mode=screen:all_opacity=0.35,format=yuv420p,vignette=PI/5,settb=1/30,fps=30[v5];\
[v1][v2]xfade=transition=fade:duration=0.8:offset=2.8[x1];\
[x1][v3]xfade=transition=fade:duration=0.8:offset=5.4[x2];\
[x2][v4]xfade=transition=fade:duration=0.8:offset=7.4[x3];\
[x3][v5]xfade=transition=fade:duration=0.8:offset=9.8,fade=t=in:st=0:d=0.9,format=yuv420p[out]"
ffmpeg -v error -y -i s1.jpg -i s2.jpg -i $CLIP -i s4.jpg -i s5.jpg -i leak.png \
  -filter_complex "$FC" -map "[out]" -an -c:v libx264 -preset slow -crf 17 -pix_fmt yuv420p master.tmp.mp4
mv master.tmp.mp4 master.mp4
ffprobe -v error -show_entries format=duration -of csv=p=0 master.mp4
