// Test-only stand-in for the Firebase compat SDK. Loaded instead of the real
// gstatic scripts by the Playwright harness. Never shipped with the app.
(function(){
  if(window.firebase && window.firebase.__fake) return;
  var SEED = window.__SEED_STATE || {};
  var docs = { 'farms/kenokip': SEED };
  var listeners = {};
  function notify(path){ setTimeout(function(){ (listeners[path]||[]).forEach(function(cb){ try{ cb(snap(path)); }catch(e){ console.error(e); } }); }, 5); }
  window.__externalEdit = function(path, fn, silent){ var d = JSON.parse(JSON.stringify(docs[path])); fn(d); docs[path] = d; if(!silent) notify(path); };
  function snap(path){
    var d = docs[path];
    return { id: path.split('/').pop(), exists: d!==undefined, data: function(){ return d ? JSON.parse(JSON.stringify(d)) : undefined; }, metadata:{fromCache:false, hasPendingWrites:false} };
  }
  var qlisteners = [];
  function clone(x){ return x===undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function colDocs(path, filters){
    var depth = path.split('/').length + 1;
    return Object.keys(docs).filter(function(k){ return k.indexOf(path+'/')===0 && k.split('/').length===depth && docs[k]!==undefined; })
      .map(function(k){ var d = clone(docs[k]); return {id:k.split('/').pop(), exists:true, data:function(){ return clone(d); }, ref:docRef(k)}; })
      .filter(function(d){ var v = d.data(); return (filters||[]).every(function(f){ return f[1]==='==' ? v[f[0]]===f[2] : (f[1]==='!=' ? v[f[0]]!==f[2] : (f[1]==='array-contains' ? (Array.isArray(v[f[0]]) && v[f[0]].indexOf(f[2])>=0) : true)); }); });
  }
  function qsnapOf(path, filters){ var ds = colDocs(path, filters); return { docs:ds, empty:!ds.length, size:ds.length, forEach:function(fn){ ds.forEach(fn); }, docChanges:function(){return [];}, metadata:{fromCache:false, hasPendingWrites:false} }; }
  function notifyCol(docPath){
    var parent = docPath.split('/').slice(0,-1).join('/');
    setTimeout(function(){ qlisteners.forEach(function(l){ if(l.path===parent && !l.off){ try{ l.cb(qsnapOf(l.path, l.filters)); }catch(e){ console.error(e); } } }); }, 5);
  }
  window.__notifyCol = notifyCol;
  window.__notifyDoc = function(p){ notify(p); };
  function docRef(path){
    return {
      id: path.split('/').pop(), path:path,
      collection: function(c){ return colRef(path+'/'+c); },
      onSnapshot: function(a,b,c){ var cb = typeof a==='function'?a:b; setTimeout(function(){ try{ cb(snap(path)); }catch(e){ console.error(e); } }, 0); (listeners[path]=listeners[path]||[]).push(cb); return function(){}; },
      get: function(){ return Promise.resolve(snap(path)); },
      set: function(v, opt){ docs[path] = opt&&opt.merge ? Object.assign({}, docs[path]||{}, clone(v)) : clone(v); window.__lastWrite = {path:path, at:Date.now()}; if(path==='farms/kenokip') window.__writes = (window.__writes||0)+1; notify(path); notifyCol(path); return Promise.resolve(); },
      update: function(v){ docs[path] = Object.assign({}, docs[path]||{}, clone(v)); notify(path); notifyCol(path); return Promise.resolve(); },
      delete: function(){ delete docs[path]; notify(path); notifyCol(path); return Promise.resolve(); }
    };
  }
  function colRef(path, filters){
    filters = filters || [];
    var q = {
      doc: function(id){ return docRef(path+'/'+(id||('auto'+Math.random().toString(36).slice(2)))); },
      where: function(f,op,v){ return colRef(path, filters.concat([[f,op,v]])); }, orderBy: function(){ return q; }, limit: function(){ return q; }, startAfter: function(){ return q; },
      onSnapshot: function(a,b){ var cb = typeof a==='function'?a:b; var l = {path:path, filters:filters, cb:cb}; qlisteners.push(l); window.__queries = (window.__queries||[]).concat([{path:path, filters:filters}]); setTimeout(function(){ try{ cb(qsnapOf(path, filters)); }catch(e){ console.error(e); } },0); return function(){ l.off = true; }; },
      get: function(){ return Promise.resolve(qsnapOf(path, filters)); },
      add: function(v){ var r = q.doc(); return r.set(v).then(function(){ return r; }); }
    };
    return q;
  }
  var fs = { collection: function(p){ return colRef(p); }, doc: docRef, enablePersistence: function(){ return Promise.resolve(); }, batch: function(){ var ops=[]; return {set:function(r,v){ ops.push(function(){ r.set(v); }); },update:function(r,v){ ops.push(function(){ r.update(v); }); },delete:function(r){ ops.push(function(){ r.delete(); }); },commit:function(){ ops.forEach(function(f){ f(); }); window.__batches=(window.__batches||0)+1; return Promise.resolve();}}; }, runTransaction:function(fn){ if(window.__txFail) return Promise.reject(window.__txFail); var pend=[]; return Promise.resolve(fn({get:function(r){return r.get();}, set:function(r,v){ pend.push([r,v]); }, update:function(r,v){ pend.push([r,v,1]); }})).then(function(res){ pend.forEach(function(p){ p[2] ? p[0].update(p[1]) : p[0].set(p[1]); }); return res; }); } };
  var user = { uid:(window.__UID||'testadmin'), email:'admin@test.local', displayName:'Test Admin',
    getIdTokenResult: function(){ return Promise.resolve({claims: window.__CLAIMS || {role:'administrator', jobTitle:null, name:'Enock'}}); },
    getIdToken: function(){ return Promise.resolve('tok'); },
    // Password re-entry for confirming sensitive actions: right password is
    // window.__PASSWORD (default "right-password").
    reauthenticateWithCredential: function(c){ window.__reauths = (window.__reauths||0)+1; return (c && c.password===(window.__PASSWORD||'right-password')) ? Promise.resolve({user:user}) : Promise.reject({code:'auth/invalid-credential', message:'INVALID_LOGIN_CREDENTIALS'}); } };
  var authListeners = [];
  var auth = { currentUser: user,
    setPersistence: function(){ return Promise.resolve(); },
    onAuthStateChanged: function(cb){ authListeners.push(cb); setTimeout(function(){ cb(window.__SIGNED_OUT ? null : user); }, 0); return function(){}; },
    signOut: function(){ auth.currentUser=null; authListeners.forEach(function(cb){cb(null);}); return Promise.resolve(); },
    signInWithEmailAndPassword: function(){ return window.__signInError ? Promise.reject({code:window.__signInError, message:'raw firebase text for '+window.__signInError}) : Promise.resolve({user:user}); },
    sendPasswordResetEmail: function(){ return Promise.resolve(); } };
  function callable(name){ return function(arg){
    window.__calls = (window.__calls||[]).concat([name]);
    window.__callArgs = (window.__callArgs||[]).concat([{name:name, data:arg===undefined?null:clone(arg)}]);
    var fr = window.__fnResults && window.__fnResults[name];
    if(fr!==undefined){ try{ var out = typeof fr==='function' ? fr(arg) : fr; return (out && out.__error) ? Promise.reject(out.__error) : Promise.resolve({data:out}); }catch(e){ return Promise.reject(e); } }
    if(name==='migrateMoneyRecords'){
      var f = clone(docs['farms/kenokip']); if(f.moneySplit) return Promise.resolve({data:{ok:true, already:true}});
      var counts = {};
      ['incomes','expenses'].forEach(function(l){ (f[l]||[]).forEach(function(r){ docs[l+'/'+r.id] = Object.assign({}, r, {recordedByUid: r.recordedByUid||null}); }); counts[l] = (f[l]||[]).length; delete f[l]; });
      f.moneySplit = {atMs:Date.now(), counts:counts};
      docs['farms/kenokip'] = f; notify('farms/kenokip'); notifyCol('incomes/x'); notifyCol('expenses/x');
      return Promise.resolve({data:{ok:true, counts:counts}});
    }
    return Promise.resolve({data:{}}); }; }
  var app = { name:'[DEFAULT]', functions: function(){ return { httpsCallable: callable }; } };
  window.firebase = {
    __fake:true,
    apps: [],
    initializeApp: function(cfg, name){ var a = Object.assign({}, app, {name:name||'[DEFAULT]'}); window.firebase.apps.push(a); return a; },
    firestore: Object.assign(function(){ return fs; }, { FieldValue:{ serverTimestamp:function(){ return new Date(); }, delete:function(){ return null; }, arrayUnion:function(){ return []; }, increment:function(n){ return n; } }, Timestamp:{ now:function(){ return {toMillis:function(){return Date.now();}, toDate:function(){return new Date();}}; }, fromDate:function(d){ return {toDate:function(){return d;}, toMillis:function(){return d.getTime();}}; } } }),
    auth: Object.assign(function(){ return auth; }, { Auth:{ Persistence:{ LOCAL:'local', SESSION:'session', NONE:'none' } }, EmailAuthProvider:{ credential:function(email, password){ return {email:email, password:password}; } } }),
    functions: function(){ return { httpsCallable: callable }; },
    storage: function(){ return { ref: function(){ return { child:function(){ return this; }, put:function(){ return Promise.resolve({ref:{getDownloadURL:function(){return Promise.resolve('');}}}); }, getDownloadURL:function(){ return Promise.resolve(''); }, delete:function(){ return Promise.resolve(); } }; } }; },
    messaging: Object.assign(function(){ return { getToken:function(){ return Promise.resolve(null); }, onMessage:function(){} }; }, { isSupported:function(){ return false; } })
  };
  window.__fakeDocs = docs;
})();
