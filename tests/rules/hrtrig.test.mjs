import { createRequire } from 'module';
const require = createRequire(new URL('../../functions/package.json', import.meta.url)); // firebase-admin from functions/, the version the backend uses
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8181'; process.env.GCLOUD_PROJECT = 'demo-kenokip';
const admin = require('firebase-admin'); admin.initializeApp({ projectId:'demo-kenokip' });
const db = admin.firestore();
await db.collection('users').doc('owner').set({role:'administrator', name:'Enock'});
await db.collection('users').doc('co').set({role:'coadmin', name:'Co'});
await db.collection('users').doc('fh1').set({role:'employee', jobTitle:'farmhand', name:'Kip'});
await db.collection('users').doc('sup1').set({role:'employee', jobTitle:'supervisor', name:'Sue'});
const { triggers } = require('./hr.js')(admin, db);
function ev(before, after){ const mk = d => ({ exists: !!d, data: () => d }); return { data: { before: mk(before), after: mk(after) }, params:{} }; }
async function notes(uid){ return (await db.collection('notifications').where('uid','==',uid).get()).docs.map(d=>d.data()); }
let fails = 0; const ok = (c,m)=>{ console.log((c?'PASS ':'FAIL ')+m); if(!c) fails++; };
const req = {uid:'fh1', type:'annual', start:'2026-12-20', end:'2026-12-24', days:5, status:'pending'};
await triggers.onLeaveRequest.run(ev(null, req));
ok((await notes('owner')).some(n=>/Leave request: Kip/.test(n.title)) && (await notes('co')).length===1, 'new leave request notifies administrator and co-administrator');
ok((await notes('sup1')).length===0, 'supervisor is not told about leave');
await triggers.onLeaveRequest.run(ev(req, Object.assign({}, req, {status:'approved', decisionNote:'Enjoy'})));
ok((await notes('fh1')).some(n=>n.title==='✅ Leave approved' && /Enjoy/.test(n.body) && n.link==='leave'), 'employee told when leave is approved');
const duty = {title:'Clean brooder', assigneeUid:'fh1', status:'open', createdBy:'sup1', dueDate:'2026-12-03'};
await triggers.onDutyWrite.run(ev(null, duty));
ok((await notes('fh1')).some(n=>/New duty: Clean brooder/.test(n.title)), 'assignee told about a new duty');
await triggers.onDutyWrite.run(ev(duty, Object.assign({}, duty, {status:'done', doneBy:'fh1', doneNote:'All clean'})));
ok((await notes('sup1')).some(n=>/Duty done/.test(n.title) && /Kip/.test(n.body)), 'supervisor told when it is done');
// The same event delivered twice (Eventarc redelivery, or an old and a new
// region copy both running during a move): one notification, not two.
const dupDuty = {title:'Feed calves', assigneeUid:'fh1', status:'open', createdBy:'sup1'};
const dupEv = Object.assign(ev(null, dupDuty), { id: 'evt-dup-1' });
await triggers.onDutyWrite.run(dupEv);
await triggers.onDutyWrite.run(dupEv);
ok((await notes('fh1')).filter(n=>/Feed calves/.test(n.title)).length === 1, 'same event twice → one notification (claim in the real Firestore emulator)');
ok((await db.collection('eventClaims').doc('ev_evt-dup-1').get()).exists, 'the claim is recorded in eventClaims');
console.log(fails ? fails+' FAILED' : 'all HR trigger tests passed'); process.exit(fails?1:0);
