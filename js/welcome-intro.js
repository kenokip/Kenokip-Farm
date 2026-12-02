/* Kenokip Farm — cinematic welcome introduction.
 *
 * Loaded on demand by app.js (only when the intro is about to play), so it
 * costs nothing for returning visitors who have it set to "first visit
 * only" or "off". Plays a short muted farm video with the brand fading in
 * over it; sound (an original instrumental composed for the farm) is only
 * ever started by the viewer. "ENTER YOUR FARM" / "Skip" close it and leave
 * the normal sign-in screen (or the app, for someone already signed in)
 * exactly as it was — this never touches authentication.
 *
 * Media lives in videos/intro/ (the service worker leaves /videos/ alone, so
 * the browser streams it normally instead of caching 2 MB per device).
 */
(function(){
  if(window.KenokipIntro) return;

  var MEDIA = 'videos/intro/';
  var LOGO_WEBP = 'brand/kenokip-farm-logo-420.webp', LOGO_PNG = 'brand/kenokip-farm-logo-420.png';
  var K_SEEN = 'kf-intro-seen', K_SOUND = 'kf-intro-sound', K_VOL = 'kf-intro-volume';

  function lsGet(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }
  function lsSet(k, v){ try{ localStorage.setItem(k, v); }catch(e){} }
  function reducedMotion(){ try{ return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }catch(e){ return false; } }
  function saveData(){ try{ return !!(navigator.connection && navigator.connection.saveData); }catch(e){ return false; } }
  function small(){ return Math.min(window.innerWidth, window.innerHeight) < 600 || window.innerWidth < 760; }

  var ICON = {
    soundOff:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>',
    soundOn:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>',
    replay:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><polyline points="3 4 3 10 9 10"/></svg>',
    play:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
    next:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 5 16 12 9 19"/></svg>',
    arrow:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="13 6 19 12 13 18"/></svg>'
  };

  var CSS = '' +
  '.kf-intro{position:fixed;inset:0;z-index:250;background:#0B1712;color:#fff;overflow:hidden;font-family:"Plus Jakarta Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;opacity:0;transition:opacity .6s ease}' +
  '.kf-intro.in{opacity:1}.kf-intro.out{opacity:0;pointer-events:none}' +
  '.kf-intro-video,.kf-intro-poster{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center}' +
  '.kf-intro-poster{display:none}.kf-intro.no-video .kf-intro-video{display:none}.kf-intro.no-video .kf-intro-poster{display:block}' +
  '.kf-intro.no-video.animate .kf-intro-poster{animation:kfKen 16s ease-out forwards}' +
  '@keyframes kfKen{from{transform:scale(1)}to{transform:scale(1.08)}}' +
  '.kf-intro-scrim{position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,rgba(11,23,18,.86) 0%,rgba(11,23,18,.55) 38%,rgba(11,23,18,.08) 70%,rgba(11,23,18,0) 100%),linear-gradient(0deg,rgba(11,23,18,.75) 0%,rgba(11,23,18,0) 45%),linear-gradient(180deg,rgba(11,23,18,.55) 0%,rgba(11,23,18,0) 22%)}' +
  '.kf-intro-top{position:absolute;top:0;left:0;right:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:max(18px,env(safe-area-inset-top)) 22px 0;z-index:3}' +
  '.kf-intro-sound{display:flex;align-items:center;gap:10px}' +
  '.kf-ibtn{display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 15px;border-radius:999px;border:1px solid rgba(255,255,255,.28);background:rgba(11,23,18,.42);color:#fff;font:inherit;font-size:14px;font-weight:600;cursor:pointer;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);transition:background .2s ease,border-color .2s ease,transform .2s ease}' +
  '.kf-ibtn:hover{background:rgba(255,255,255,.16);border-color:rgba(255,255,255,.5)}' +
  '.kf-ibtn:focus-visible,.kf-enter:focus-visible,.kf-intro-vol:focus-visible{outline:2px solid #E9B949;outline-offset:3px}' +
  '.kf-ibtn svg{width:18px;height:18px;flex:0 0 18px}' +
  '.kf-ibtn.hint{border-color:rgba(233,185,73,.8);box-shadow:0 0 0 0 rgba(233,185,73,.55);animation:kfPulse 2.4s ease-out 2.5s 3}' +
  '@keyframes kfPulse{0%{box-shadow:0 0 0 0 rgba(233,185,73,.55)}70%{box-shadow:0 0 0 12px rgba(233,185,73,0)}100%{box-shadow:0 0 0 0 rgba(233,185,73,0)}}' +
  '.kf-intro-vol{width:110px;accent-color:#E9B949;cursor:pointer}.kf-intro-vol[hidden]{display:none}' +
  '.kf-intro-content{position:absolute;left:0;bottom:0;z-index:2;max-width:820px;color:#fff;padding:0 clamp(22px,6vw,84px) max(56px,calc(env(safe-area-inset-bottom) + 40px))}' +
  '.kf-intro-logo{width:clamp(104px,12vw,150px);height:auto;margin-bottom:18px;filter:drop-shadow(0 10px 28px rgba(0,0,0,.45))}' +
  '.kf-intro-kicker{margin:0 0 8px;font-size:clamp(12px,1.2vw,14px);font-weight:700;letter-spacing:.32em;color:#E9B949}' +
  '.kf-intro-title{margin:0;color:#fff;font-size:clamp(40px,6.2vw,84px);line-height:1;font-weight:800;letter-spacing:.02em;white-space:nowrap;text-shadow:0 6px 30px rgba(0,0,0,.35)}' +
  '.kf-intro-tag{margin:16px 0 4px;font-size:clamp(17px,1.9vw,22px);font-weight:600;color:rgba(255,255,255,.95)}' +
  '.kf-intro-gold{margin:0 0 28px;font-size:clamp(14px,1.4vw,16px);font-weight:600;color:#E9B949;letter-spacing:.01em}' +
  '.kf-intro-actions{display:flex;align-items:center;gap:14px;flex-wrap:wrap}' +
  '.kf-enter{display:inline-flex;align-items:center;gap:12px;height:56px;padding:0 26px 0 30px;border:0;border-radius:14px;cursor:pointer;font:inherit;font-size:15px;font-weight:800;letter-spacing:.14em;color:#fff;background:linear-gradient(135deg,#2D6A4F 0%,#1B4332 100%);box-shadow:0 14px 34px rgba(0,0,0,.35),inset 0 0 0 1px rgba(233,185,73,.55);transition:transform .2s ease,box-shadow .2s ease}' +
  '.kf-enter svg{width:20px;height:20px;color:#E9B949;transition:transform .2s ease}' +
  '.kf-enter:hover{transform:translateY(-2px);box-shadow:0 18px 40px rgba(0,0,0,.42),inset 0 0 0 1px rgba(233,185,73,.9)}.kf-enter:hover svg{transform:translateX(3px)}' +
  '.kf-intro .reveal{opacity:0;transform:translateY(14px)}' +
  '.kf-intro.animate .reveal{animation:kfRise .9s cubic-bezier(.2,.7,.2,1) forwards}' +
  '.kf-intro.animate .r1{animation-delay:.9s}.kf-intro.animate .r2{animation-delay:1.7s}.kf-intro.animate .r3{animation-delay:2.1s}.kf-intro.animate .r4{animation-delay:2.9s}.kf-intro.animate .r5{animation-delay:3.4s}.kf-intro.animate .r6{animation-delay:4.0s}' +
  '.kf-intro.animate .kf-intro-logo.reveal{transform:scale(.94);animation-name:kfLogo;animation-duration:1.4s}' +
  '@keyframes kfRise{to{opacity:1;transform:none}}@keyframes kfLogo{to{opacity:1;transform:none}}' +
  '.kf-intro.static .reveal{opacity:1;transform:none;animation:none}' +
  '@media (max-width:760px){' +
    '.kf-intro-scrim{background:linear-gradient(0deg,rgba(11,23,18,.94) 0%,rgba(11,23,18,.72) 42%,rgba(11,23,18,.1) 72%,rgba(11,23,18,.45) 100%)}' +
    '.kf-intro-content{right:0;max-width:none;text-align:center;padding:0 20px max(34px,calc(env(safe-area-inset-bottom) + 24px))}' +
    '.kf-intro-title{white-space:normal;font-size:clamp(34px,11vw,56px)}' +
    '.kf-intro-logo{margin:0 auto 14px;display:block}.kf-intro-actions{justify-content:center}.kf-enter{width:100%;justify-content:center;height:54px}' +
    '.kf-intro-top{padding:max(14px,env(safe-area-inset-top)) 14px 0}.kf-ibtn{height:38px;padding:0 12px;font-size:13px}.kf-intro-vol{width:84px}' +
  '}' +
  '@media (max-height:520px) and (orientation:landscape){.kf-intro-logo{display:none}.kf-intro-title{font-size:40px}.kf-intro-tag{margin-top:8px}.kf-intro-gold{margin-bottom:14px}.kf-enter{height:46px}}' +
  '@media (prefers-reduced-motion:reduce){.kf-intro,.kf-ibtn,.kf-enter{transition:none}.kf-intro .reveal{opacity:1;transform:none;animation:none!important}}';

  var el = null, video = null, audio = null, state = {}, keyHandler = null;

  function injectCss(){
    if(document.getElementById('kf-intro-css')) return;
    var s = document.createElement('style'); s.id = 'kf-intro-css'; s.textContent = CSS; document.head.appendChild(s);
  }

  function soundPref(){ return lsGet(K_SOUND) === 'on'; }
  function volumePref(){ var v = parseFloat(lsGet(K_VOL)); return isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5; }

  function build(){
    var res = (small() || saveData()) ? '-480' : '';
    var root = document.createElement('div');
    root.className = 'kf-intro';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Welcome to Kenokip Farm');
    root.innerHTML =
      '<video class="kf-intro-video" muted playsinline preload="auto" aria-hidden="true" tabindex="-1" poster="'+MEDIA+'kenokip-welcome-poster.jpg">'+
        '<source src="'+MEDIA+'kenokip-welcome'+res+'.webm" type="video/webm">'+
        '<source src="'+MEDIA+'kenokip-welcome'+res+'.mp4" type="video/mp4">'+
      '</video>'+
      '<picture><source srcset="'+MEDIA+'kenokip-welcome-poster.webp" type="image/webp"><img class="kf-intro-poster" src="'+MEDIA+'kenokip-welcome-poster.jpg" alt=""></picture>'+
      '<div class="kf-intro-scrim"></div>'+
      '<div class="kf-intro-top">'+
        '<div class="kf-intro-sound">'+
          '<button type="button" class="kf-ibtn kf-sound-btn" aria-pressed="false"></button>'+
          '<input class="kf-intro-vol" type="range" min="0" max="100" step="1" aria-label="Music volume" hidden>'+
        '</div>'+
        '<button type="button" class="kf-ibtn kf-skip">Skip introduction'+ICON.next+'</button>'+
      '</div>'+
      '<div class="kf-intro-content">'+
        '<picture><source srcset="'+LOGO_WEBP+'" type="image/webp"><img class="kf-intro-logo reveal r1" src="'+LOGO_PNG+'" alt="Kenokip Farm logo" width="150" height="193"></picture>'+
        '<p class="kf-intro-kicker reveal r2">WELCOME TO</p>'+
        '<h1 class="kf-intro-title reveal r3">KENOKIP FARM</h1>'+
        '<p class="kf-intro-tag reveal r4">Your Farm. Your Livestock. Your Future.</p>'+
        '<p class="kf-intro-gold reveal r5">Empowering Innovation with Golden Ideas.</p>'+
        '<div class="kf-intro-actions reveal r6">'+
          '<button type="button" class="kf-enter">ENTER YOUR FARM'+ICON.arrow+'</button>'+
          '<button type="button" class="kf-ibtn kf-replay">'+ICON.replay+'<span>Replay</span></button>'+
        '</div>'+
      '</div>'+
      '<audio class="kf-intro-audio" preload="none">'+
        '<source src="'+MEDIA+'kenokip-welcome-music.m4a" type="audio/mp4">'+
        '<source src="'+MEDIA+'kenokip-welcome-music.webm" type="audio/webm">'+
      '</audio>';
    return root;
  }

  function setSoundUi(){
    if(!el) return;
    var on = !!state.soundOn, btn = el.querySelector('.kf-sound-btn'), vol = el.querySelector('.kf-intro-vol');
    btn.innerHTML = (on ? ICON.soundOn : ICON.soundOff)+'<span>'+(on ? 'Sound on' : 'Tap for sound')+'</span>';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? 'Turn music off' : 'Turn music on');
    btn.classList.toggle('hint', !on && !state.soundTouched);
    vol.hidden = !on;
    vol.value = Math.round(volumePref()*100);
  }

  function startAudio(){
    if(!audio) return;
    audio.volume = volumePref();
    try{
      var t = video && !el.classList.contains('no-video') ? video.currentTime : 0;
      if(t > 0.3 && audio.readyState >= 1 && isFinite(audio.duration)) audio.currentTime = Math.min(t, Math.max(0, audio.duration - 0.5));
    }catch(e){}
    var p = audio.play(); if(p && p.catch) p.catch(function(){ state.soundOn = false; setSoundUi(); });
  }

  function setSound(on, remember){
    state.soundOn = !!on;
    if(remember){ state.soundTouched = true; lsSet(K_SOUND, on ? 'on' : 'off'); }
    if(on) startAudio(); else if(audio) audio.pause();
    setSoundUi();
  }

  function restartAnimations(){
    if(!el) return;
    el.classList.remove('animate');
    void el.offsetWidth; // restart the CSS reveal sequence
    if(!state.reduced) el.classList.add('animate');
  }

  function useFallback(){
    if(!el) return;
    state.videoFailed = true;
    el.classList.add('no-video');
  }

  function playVideo(){
    if(!video || el.classList.contains('no-video')) return;
    try{ video.currentTime = 0; }catch(e){}
    var p = video.play();
    if(p && p.catch) p.catch(function(){ useFallback(); });
  }

  function replay(){
    if(!el) return;
    state.reduced = false; el.classList.remove('static');
    restartAnimations();
    // Started on the still photo (reduced motion / data saver)? A Replay tap
    // is a clear request for the video, so load and play it now.
    if(!state.videoFailed && el.classList.contains('no-video')){
      video.preload = 'auto'; el.classList.remove('no-video'); try{ video.load(); }catch(e){}
    }
    playVideo();
    if(audio){ try{ audio.pause(); audio.currentTime = 0; }catch(e){} }
    if(state.soundOn) startAudio();
  }

  function close(){
    if(!el || state.closing) return;
    state.closing = true;
    lsSet(K_SEEN, '1');
    var root = el, a = audio, v = video;
    // Let the music fade out with the picture rather than cut off.
    if(a && !a.paused){
      var start = a.volume, steps = 12, i = 0;
      var iv = setInterval(function(){ i++; a.volume = Math.max(0, start*(1 - i/steps)); if(i>=steps){ clearInterval(iv); a.pause(); } }, 50);
    }
    root.classList.add('out');
    if(keyHandler) document.removeEventListener('keydown', keyHandler);
    setTimeout(function(){
      try{ if(v) v.pause(); }catch(e){}
      if(root.parentNode) root.parentNode.removeChild(root);
      document.documentElement.style.overflow = state.prevOverflow || '';
      var cb = state.onClose; el = video = audio = null; state = {};
      if(typeof cb === 'function') cb();
    }, 650);
  }

  function play(opts){
    opts = opts || {};
    if(el) return;
    injectCss();
    state = { manual: !!opts.manual, onClose: opts.onClose, reduced: reducedMotion() && !opts.manual, soundOn:false, soundTouched:false };
    el = build();
    video = el.querySelector('.kf-intro-video');
    audio = el.querySelector('.kf-intro-audio');
    state.prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.appendChild(el);

    // Video problems of any kind fall back to the still photo, never a blank screen.
    var sources = video.querySelectorAll('source');
    if(sources.length) sources[sources.length-1].addEventListener('error', useFallback);
    video.addEventListener('error', useFallback);
    video.addEventListener('stalled', function(){ if(video.readyState < 2) setTimeout(function(){ if(video && video.readyState < 2) useFallback(); }, 6000); });

    // Reduced motion, or a data-saver connection: show the still photo and
    // the full welcome straight away; Replay plays the video on request.
    if(state.reduced || saveData()){
      video.preload = 'none';
      el.classList.add('no-video', 'static');
      state.reduced = true;
    } else {
      el.classList.add('animate');
      playVideo();
    }

    el.querySelector('.kf-sound-btn').addEventListener('click', function(){ setSound(!state.soundOn, true); });
    el.querySelector('.kf-intro-vol').addEventListener('input', function(e){
      var v = Math.max(0, Math.min(1, e.target.value/100)); lsSet(K_VOL, String(v)); if(audio) audio.volume = v;
    });
    el.querySelector('.kf-skip').addEventListener('click', close);
    el.querySelector('.kf-enter').addEventListener('click', close);
    el.querySelector('.kf-replay').addEventListener('click', replay);
    keyHandler = function(e){ if(e.key === 'Escape') close(); };
    document.addEventListener('keydown', keyHandler);

    // Sound is never started by itself on an automatic play. When the
    // viewer opened the intro themselves (a tap — which browsers allow to
    // start audio) and had sound on last time, it comes back on.
    setSoundUi();
    if(opts.manual && soundPref()) setSound(true, false);

    requestAnimationFrame(function(){ if(el) el.classList.add('in'); });
    setTimeout(function(){ var b = el && el.querySelector('.kf-skip'); if(b) try{ b.focus({preventScroll:true}); }catch(e){} }, 400);
  }

  /* ---- Sector videos ---------------------------------------------------
   * A ~5-second film shown when someone picks the Poultry or Dairy Cattle
   * sector on the Dashboard, before that sector opens. Always muted, tap
   * anywhere (or Skip / Esc) to go straight on, and `done` is called
   * exactly once whatever happens — so the sector always opens, even if
   * the video can't load or play. */
  var SECTOR_CSS = '' +
  '.kf-sector{position:fixed;inset:0;z-index:240;background:#0B1712;color:#fff;overflow:hidden;cursor:pointer;opacity:0;transition:opacity .45s ease;font-family:"Plus Jakarta Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
  '.kf-sector.in{opacity:1}.kf-sector.out{opacity:0;pointer-events:none}' +
  '.kf-sector video,.kf-sector img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}' +
  '.kf-sector-scrim{position:absolute;inset:0;pointer-events:none;background:linear-gradient(0deg,rgba(11,23,18,.82) 0%,rgba(11,23,18,0) 48%),linear-gradient(180deg,rgba(11,23,18,.5) 0%,rgba(11,23,18,0) 20%)}' +
  '.kf-sector-text{position:absolute;left:0;right:0;bottom:0;padding:0 clamp(22px,6vw,84px) max(44px,calc(env(safe-area-inset-bottom) + 30px));pointer-events:none}' +
  '.kf-sector-kicker{margin:0 0 6px;font-size:13px;font-weight:700;letter-spacing:.3em;color:#E9B949;opacity:0;transform:translateY(10px);animation:kfRise .8s cubic-bezier(.2,.7,.2,1) .35s forwards}' +
  '.kf-sector-title{margin:0;color:#fff;font-size:clamp(36px,6vw,72px);font-weight:800;line-height:1;opacity:0;transform:translateY(12px);animation:kfRise .9s cubic-bezier(.2,.7,.2,1) .6s forwards;text-shadow:0 6px 28px rgba(0,0,0,.35)}' +
  '.kf-sector-sub{margin:10px 0 0;font-size:clamp(15px,1.6vw,18px);color:rgba(255,255,255,.9);opacity:0;transform:translateY(10px);animation:kfRise .9s cubic-bezier(.2,.7,.2,1) 1s forwards}' +
  '.kf-sector-bar{position:absolute;left:0;bottom:0;height:3px;width:0;background:#E9B949}' +
  '.kf-sector-skip{position:absolute;top:max(18px,env(safe-area-inset-top));right:22px;z-index:2}' +
  '@keyframes kfRise{to{opacity:1;transform:none}}' +
  '@media (max-width:760px){.kf-sector-text{text-align:center;padding:0 20px max(36px,calc(env(safe-area-inset-bottom) + 24px))}.kf-sector-skip{right:14px}}';

  var sectorEl = null;
  function playSector(opts){
    opts = opts || {};
    var finished = false;
    function done(){ if(finished) return; finished = true; if(typeof opts.done === 'function') opts.done(); }
    if(sectorEl || el || !opts.key){ done(); return; }
    injectCss();
    if(!document.getElementById('kf-sector-css')){ var st = document.createElement('style'); st.id = 'kf-sector-css'; st.textContent = SECTOR_CSS; document.head.appendChild(st); }
    var res = (small() || saveData()) ? '-480' : '', base = MEDIA+'sector-'+opts.key;
    var root = document.createElement('div');
    root.className = 'kf-sector';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Opening '+(opts.label||'sector'));
    root.innerHTML =
      '<video muted playsinline autoplay preload="auto" aria-hidden="true" tabindex="-1" poster="'+base+'-poster.jpg">'+
        '<source src="'+base+res+'.webm" type="video/webm"><source src="'+base+res+'.mp4" type="video/mp4"></video>'+
      '<div class="kf-sector-scrim"></div>'+
      '<button type="button" class="kf-ibtn kf-sector-skip">Skip'+ICON.next+'</button>'+
      '<div class="kf-sector-text"><p class="kf-sector-kicker">OPENING</p><h2 class="kf-sector-title"></h2><p class="kf-sector-sub"></p></div>'+
      '<div class="kf-sector-bar"></div>';
    root.querySelector('.kf-sector-title').textContent = opts.label || '';
    root.querySelector('.kf-sector-sub').textContent = opts.sub || '';
    var v = root.querySelector('video'), bar = root.querySelector('.kf-sector-bar'), closing = false, guard = null, keyH = null;
    function close(){
      if(closing) return; closing = true;
      clearTimeout(guard); document.removeEventListener('keydown', keyH);
      root.classList.add('out');
      done(); // open the sector underneath while the film fades away
      setTimeout(function(){ try{ v.pause(); }catch(e){} if(root.parentNode) root.parentNode.removeChild(root); sectorEl = null; }, 480);
    }
    keyH = function(e){ if(e.key==='Escape' || e.key==='Enter' || e.key===' ') { e.preventDefault(); close(); } };
    document.addEventListener('keydown', keyH);
    root.addEventListener('click', close);
    v.addEventListener('ended', close);
    v.addEventListener('error', close);
    var srcs = v.querySelectorAll('source'); if(srcs.length) srcs[srcs.length-1].addEventListener('error', close);
    v.addEventListener('timeupdate', function(){ if(v.duration) bar.style.width = (100*v.currentTime/v.duration)+'%'; });
    // Never leave someone waiting: if playback hasn't begun quickly, carry on.
    guard = setTimeout(function(){ if(v.currentTime < 0.05) close(); }, 2500);
    v.addEventListener('playing', function(){ clearTimeout(guard); guard = setTimeout(close, ((v.duration||6)+1)*1000); });
    sectorEl = root;
    document.body.appendChild(root);
    var p = v.play(); if(p && p.catch) p.catch(close);
    requestAnimationFrame(function(){ root.classList.add('in'); });
    setTimeout(function(){ var b = root.querySelector('.kf-sector-skip'); if(b && !closing) try{ b.focus({preventScroll:true}); }catch(e){} }, 300);
  }

  window.KenokipIntro = { play: play, close: close, playSector: playSector, isOpen: function(){ return !!el || !!sectorEl; } };
})();
