/* Kenokip Farm — global visual effects layer (first-party).
 *
 * One fixed, click-through canvas on <body>, outside the part of the page the
 * app redraws, so the effect keeps running smoothly while people move between
 * pages. The app tells it what to show (KFFx.set) whenever the occasion,
 * season or the person's settings change; nothing restarts on navigation.
 *
 * Modes: birthday, christmas, newyear, national, easter, eid, company,
 * labour, rain, dry, cool, off.
 * Intensity: 'subtle' | 'normal' | 'lively'.
 *
 * Cost: one requestAnimationFrame loop capped at ~30 frames a second, a
 * few dozen particles (scaled to the screen), device-pixel ratio capped at
 * 1.5, and the loop stops completely when the tab is hidden, the mode is
 * 'off', or the device asks for reduced motion.
 */
(function(root){
  'use strict';
  var doc = root.document;
  var canvas = null, ctx = null, raf = 0, last = 0, W = 0, H = 0, dpr = 1;
  var parts = [], burstParts = [], burstUntil = 0;
  var state = { mode:'off', intensity:'normal' };
  var TAU = Math.PI * 2;

  function reduced(){ try{ return root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches; }catch(e){ return false; } }
  function rnd(a, b){ return a + Math.random() * (b - a); }
  function pick(a){ return a[(Math.random() * a.length) | 0]; }

  var PAL = {
    gold:['#F6CF5F','#E8B04A','#FFF1B8','#D4A537'],
    birthday:['#F6CF5F','#D4A537','#2BB673','#0E7A5A','#FFFFFF','#F2A7A0','#7FD8BD'],
    national:['#111111','#BB0000','#006600','#FFFFFF'],
    easter:['#F7C6D9','#C9E4C5','#FFF1B8','#CDB8F2','#BEE3F8'],
    green:['#7FE0B8','#3FBF94','#F6CF5F','#C9F2DE']
  };
  // How many of each particle a mode uses at 'normal' on a laptop screen.
  var MODES = {
    birthday:  [['confetti', 34], ['balloon', 4], ['sparkle', 14]],
    christmas: [['snow', 42], ['sparkle', 10]],
    newyear:   [['sparkle', 34], ['glitter', 22]],
    national:  [['flag', 30], ['sparkle', 6]],
    easter:    [['petal', 26], ['sparkle', 6]],
    eid:       [['star', 22], ['sparkle', 10]],
    company:   [['sparkle', 26], ['glitter', 16]],
    labour:    [['sparkle', 22], ['mote', 14]],
    green:     [['leaf', 18], ['mote', 12]],
    rain:      [['rain', 46], ['mote', 4]],
    dry:       [['mote', 34], ['sparkle', 6]],
    cool:      [['orb', 14], ['mote', 14]]
  };
  var SCALE = { subtle:0.5, normal:1, lively:1.7 };

  function make(kind, scatter){
    var p = { kind:kind, x:rnd(0, W), y: scatter ? rnd(0, H) : rnd(-H * 0.15, -10), a:rnd(0, TAU), t:rnd(0, TAU) };
    switch(kind){
      case 'confetti': p.vx = rnd(-0.4, 0.4); p.vy = rnd(0.5, 1.2); p.w = rnd(5, 10); p.h = rnd(3, 6); p.c = pick(PAL.birthday); p.vr = rnd(-0.08, 0.08); p.al = rnd(0.55, 0.9); break;
      case 'balloon': p.x = Math.random() < 0.5 ? rnd(0.01, 0.12) * W : rnd(0.88, 0.99) * W; p.y = scatter ? rnd(H * 0.2, H) : H + rnd(20, 200); p.vy = -rnd(0.35, 0.6); p.r = rnd(14, 22); p.c = pick(['#E8B04A','#2BB673','#F4E3B5','#E9A08F','#0E7A5A']); p.al = 0.85; break;
      case 'snow': p.vx = rnd(-0.2, 0.2); p.vy = rnd(0.35, 0.9); p.r = rnd(1.4, 3.6); p.c = '#FFFFFF'; p.al = rnd(0.55, 0.95); break;
      case 'sparkle': p.y = rnd(0, H); p.vx = rnd(-0.08, 0.08); p.vy = rnd(-0.12, 0.05); p.r = rnd(2.5, 6); p.c = pick(PAL.gold); p.al = 0; p.sp = rnd(0.02, 0.05); break;
      case 'glitter': p.vx = rnd(-0.15, 0.15); p.vy = rnd(0.25, 0.6); p.r = rnd(1, 2.2); p.c = pick(PAL.gold); p.al = rnd(0.5, 0.9); break;
      case 'flag': p.vx = rnd(-0.3, 0.3); p.vy = rnd(0.45, 1); p.w = rnd(6, 11); p.h = rnd(2.5, 4); p.c = pick(PAL.national); p.vr = rnd(-0.06, 0.06); p.al = rnd(0.5, 0.8); break;
      case 'petal': p.vx = rnd(-0.3, 0.3); p.vy = rnd(0.3, 0.7); p.r = rnd(4, 7); p.c = pick(PAL.easter); p.vr = rnd(-0.03, 0.03); p.al = rnd(0.55, 0.85); break;
      case 'star': p.y = rnd(0, H * 0.6); p.vx = 0; p.vy = 0; p.r = rnd(2, 4.5); p.c = pick(PAL.gold); p.al = 0; p.sp = rnd(0.015, 0.035); break;
      case 'leaf': p.vx = rnd(-0.35, 0.35); p.vy = rnd(0.3, 0.6); p.r = rnd(4, 7); p.c = pick(PAL.green); p.vr = rnd(-0.03, 0.03); p.al = rnd(0.45, 0.75); break;
      case 'rain': p.vx = -0.9; p.vy = rnd(6, 9); p.len = rnd(10, 18); p.c = '#9FD3F2'; p.al = rnd(0.25, 0.5); break;
      case 'mote': p.y = scatter ? rnd(0, H) : H + 10; p.vx = rnd(-0.12, 0.12); p.vy = -rnd(0.15, 0.4); p.r = rnd(1.2, 3); p.c = pick(['#F6CF5F','#FFE9A8','#F2C14E']); p.al = rnd(0.25, 0.6); break;
      case 'orb': p.y = rnd(0, H); p.vx = rnd(-0.15, 0.15); p.vy = rnd(-0.1, 0.1); p.r = rnd(18, 42); p.c = pick(['rgba(127,216,189,','rgba(190,227,248,','rgba(246,207,95,']); p.al = rnd(0.08, 0.16); break;
    }
    return p;
  }
  function populate(){
    parts = [];
    var recipe = MODES[state.mode]; if(!recipe) return;
    var area = Math.min(1.2, Math.max(0.35, (W * H) / (1440 * 900)));
    var k = (SCALE[state.intensity] || 1) * area;
    recipe.forEach(function(r){
      var n = Math.max(r[0]==='balloon' ? 2 : 3, Math.round(r[1] * (r[0]==='balloon' ? Math.min(1, SCALE[state.intensity] || 1) : k)));
      for(var i = 0; i < n; i++) parts.push(make(r[0], true));
    });
  }

  function drawStar(x, y, r){
    ctx.beginPath();
    for(var i = 0; i < 8; i++){
      var rr = i % 2 ? r * 0.32 : r, ang = i * Math.PI / 4;
      ctx.lineTo(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr);
    }
    ctx.closePath(); ctx.fill();
  }
  function drawBalloon(p){
    var r = p.r, x = p.x + Math.sin(p.t) * 6, y = p.y;
    ctx.strokeStyle = 'rgba(255,255,255,.45)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, y + r * 1.15); ctx.quadraticCurveTo(x - 5, y + r * 1.8, x + 2, y + r * 2.6); ctx.stroke();
    var g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r * 1.2);
    g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(0.25, p.c); g.addColorStop(1, p.c);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(x, y, r * 0.86, r, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 3, y + r); ctx.lineTo(x + 3, y + r); ctx.lineTo(x, y + r + 5); ctx.closePath(); ctx.fill();
  }
  function step(p, dt){
    p.t += 0.03 * dt;
    switch(p.kind){
      case 'sparkle': case 'star':
        p.al += p.sp * dt; if(p.al > 1 || p.al < 0){ p.sp = -p.sp; p.al = Math.max(0, Math.min(1, p.al)); }
        if(p.al === 0 && p.sp > 0 && Math.random() < 0.02){ p.x = rnd(0, W); p.y = rnd(0, p.kind === 'star' ? H * 0.6 : H); }
        p.x += (p.vx || 0) * dt; p.y += (p.vy || 0) * dt; return;
      case 'balloon':
        p.y += p.vy * dt; if(p.y < -p.r * 3) { var b = make('balloon'); b.y = H + rnd(20, 120); Object.assign(p, b); } return;
      case 'mote':
        p.x += (p.vx + Math.sin(p.t) * 0.15) * dt; p.y += p.vy * dt; if(p.y < -10){ p.y = H + 10; p.x = rnd(0, W); } return;
      case 'orb':
        p.x += p.vx * dt; p.y += p.vy * dt; if(p.x < -60 || p.x > W + 60 || p.y < -60 || p.y > H + 60){ p.x = rnd(0, W); p.y = rnd(0, H); } return;
      default:
        p.x += (p.vx + Math.sin(p.t) * (p.kind === 'rain' ? 0 : 0.35)) * dt; p.y += p.vy * dt; if(p.vr) p.a += p.vr * dt;
        if(p.y > H + 20 || p.x < -30 || p.x > W + 30){ var n = make(p.kind); n.x = rnd(0, W); Object.assign(p, n); }
    }
  }
  function draw(p){
    ctx.globalAlpha = p.al;
    ctx.fillStyle = p.c;
    switch(p.kind){
      case 'confetti': case 'flag':
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.t * 2)) + 1); ctx.restore(); break;
      case 'balloon': drawBalloon(p); break;
      case 'snow':
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
        if(p.r > 3){ ctx.globalAlpha = p.al * 0.25; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 2.2, 0, TAU); ctx.fill(); }
        break;
      case 'sparkle': case 'star': drawStar(p.x, p.y, p.r); break;
      case 'glitter': case 'mote': ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill(); break;
      case 'petal': case 'leaf':
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a + Math.sin(p.t) * 0.6);
        ctx.beginPath(); ctx.ellipse(0, 0, p.r * 0.55, p.r, 0, 0, TAU); ctx.fill(); ctx.restore(); break;
      case 'rain':
        ctx.strokeStyle = p.c; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + p.vx * 2.2, p.y + p.len); ctx.stroke(); break;
      case 'orb':
        var g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
        g.addColorStop(0, p.c + (p.al * 2) + ')'); g.addColorStop(1, p.c + '0)');
        ctx.globalAlpha = 1; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill(); break;
    }
  }
  function frame(t){
    raf = 0;
    if(!canvas || doc.hidden) return;
    if(t - last < 31){ raf = root.requestAnimationFrame(frame); return; } // ~30 fps
    var dt = Math.min(3, (t - last) / 16.7); last = t;
    ctx.clearRect(0, 0, W, H);
    for(var i = 0; i < parts.length; i++){ step(parts[i], dt); draw(parts[i]); }
    if(burstParts.length){
      var fade = Math.max(0, Math.min(1, (burstUntil - t) / 1200));
      for(var j = 0; j < burstParts.length; j++){ var b = burstParts[j]; step(b, dt * 1.6); var al = b.al; b.al = al * fade; draw(b); b.al = al; }
      if(t > burstUntil){ burstParts = []; if(!running()){ stop(); return; } }
    }
    ctx.globalAlpha = 1;
    raf = root.requestAnimationFrame(frame);
  }
  function size(){
    if(!canvas) return;
    dpr = Math.min(root.devicePixelRatio || 1, 1.5);
    W = root.innerWidth; H = root.innerHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function running(){ return state.mode !== 'off' && !reduced(); }
  function ensureCanvas(){
    if(!canvas){
      canvas = doc.createElement('canvas');
      canvas.id = 'fx-canvas'; canvas.className = 'fx-canvas'; canvas.setAttribute('aria-hidden', 'true');
      doc.body.appendChild(canvas);
      ctx = canvas.getContext('2d');
      if(!ctx){ canvas.remove(); canvas = null; return; }
      size();
    }
    return !!canvas;
  }
  function start(){
    if(!running()){ stop(); return; }
    if(!ensureCanvas()) return;
    canvas.setAttribute('data-mode', state.mode);
    populate();
    if(!raf && !doc.hidden){ last = 0; raf = root.requestAnimationFrame(frame); }
  }
  function stop(){
    if(raf) root.cancelAnimationFrame(raf); raf = 0;
    parts = []; burstParts = [];
    if(canvas){ canvas.remove(); canvas = null; ctx = null; }
  }

  var resizeT = 0;
  root.addEventListener('resize', function(){ clearTimeout(resizeT); resizeT = setTimeout(function(){ if(canvas){ size(); populate(); } }, 200); });
  doc.addEventListener('visibilitychange', function(){ if(!doc.hidden && canvas && !raf){ last = 0; raf = root.requestAnimationFrame(frame); } });
  try{ root.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', function(){ running() ? start() : stop(); }); }catch(e){}

  root.KFFx = {
    // Change what is shown. Only does work when something actually changed,
    // so the app can call it on every redraw.
    set: function(mode, intensity){
      mode = MODES[mode] ? mode : 'off';
      intensity = SCALE[intensity] ? intensity : 'normal';
      if(mode === state.mode && intensity === state.intensity && (canvas || !running())) return;
      state.mode = mode; state.intensity = intensity;
      if(doc.body) start(); else doc.addEventListener('DOMContentLoaded', start);
    },
    // A short shower of confetti over whatever mode is running (Replay).
    burst: function(){
      if(reduced() || !ensureCanvas()) return;
      for(var i = 0; i < (W < 600 ? 90 : 150); i++){ var p = make('confetti'); p.y = rnd(-H * 0.8, -10); p.vy = rnd(1.2, 2.4); p.al = 0.95; burstParts.push(p); }
      burstUntil = (root.performance ? root.performance.now() : 0) + 5500;
      if(!raf && canvas){ last = 0; raf = root.requestAnimationFrame(frame); }
    },
    state: function(){ return { mode: state.mode, intensity: state.intensity, running: !!canvas, animating: !!raf, particles: parts.length }; },
    modes: Object.keys(MODES)
  };
})(typeof window !== 'undefined' ? window : this);
