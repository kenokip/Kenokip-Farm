// Emergency reset (tools/reset-mfa.js) against the Auth and Firestore
// emulators: turns 2-step sign-in off, keeps roles and other settings,
// clears only the named person's authenticator, and logs it.
const path=require('path'); const root=path.join(__dirname,'..','..'); process.env.FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099'; process.env.FIRESTORE_EMULATOR_HOST='127.0.0.1:8181';
const admin=require(path.join(root,'functions','node_modules','firebase-admin'));
const { execFileSync } = require('child_process');
(async()=>{
  admin.initializeApp({projectId:'demo-kenokip'}); const db=admin.firestore();
  const u=await admin.auth().createUser({email:'owner@test.local', password:'secret123'});
  const f=await admin.auth().createUser({email:'fin@test.local', password:'secret123'});
  await admin.auth().setCustomUserClaims(u.uid,{role:'administrator',jobTitle:null,mfaReq:true,mfa:[1]});
  await admin.auth().setCustomUserClaims(f.uid,{role:'employee',jobTitle:'financial',mfaReq:true});
  await db.doc('meta/securitySettings').set({mfaFor:'finance', deleteWho:'owner'});
  await db.doc('security/'+u.uid).set({totpSecret:'S', mfaRecovery:['h']});
  const out=execFileSync(process.execPath,[path.join(root,'tools','reset-mfa.js'),'--project','demo-kenokip','--email','owner@test.local'],{env:process.env}).toString();
  console.log(out.trim());
  const c1=(await admin.auth().getUser(u.uid)).customClaims, c2=(await admin.auth().getUser(f.uid)).customClaims;
  const s=(await db.doc('meta/securitySettings').get()).data(), sec=(await db.doc('security/'+u.uid).get()).data();
  let fails=0; const ok=(c,m)=>{ console.log((c?'PASS ':'FAIL ')+m); if(!c) fails++; };
  ok(s.mfaFor==='off' && s.deleteWho==='owner','policy off, other security settings kept');
  ok(c1.role==='administrator' && !c1.mfaReq && !c1.mfa && c2.jobTitle==='financial' && !c2.mfaReq,'flags removed, roles kept');
  ok(!sec.totpSecret && !sec.mfaRecovery,'owner authenticator and recovery codes cleared');
  ok((await db.collection('auditLog').where('action','==','mfa-emergency-reset').get()).size===1,'logged');
  process.exit(fails?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
