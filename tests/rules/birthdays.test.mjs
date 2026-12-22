// Birthdays and calendar reminders (functions/privacyGuard.js), in the
// Firestore emulator with made-up people. Dates are built around "today"
// in the farm's time zone, so the test works on any day of the year.
import { createRequire } from 'module';
const require = createRequire(new URL('../../functions/package.json', import.meta.url));
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8181'; process.env.GCLOUD_PROJECT = 'demo-kenokip';
const admin = require('firebase-admin'); admin.initializeApp({ projectId:'demo-kenokip' });
const db = admin.firestore();
const Cal = require('./calendarCore.js');
const today = Cal.todayIn('Africa/Nairobi');
const md = (iso) => iso.slice(5);
const dob = (iso, year) => year + '-' + md(iso);
const in3 = Cal.addDays(today, 3), tomorrow = Cal.addDays(today, 1), in7 = Cal.addDays(today, 7);
let fails = 0; const ok = (c,m)=>{ console.log((c?'PASS ':'FAIL ')+m); if(!c) fails++; };
async function expectErr(p, code, m){ try{ await p; ok(false, m+' (no error)'); }catch(e){ ok(e.code===code, m+(e.code===code?'':' (got '+e.code+': '+e.message+')')); } }

const people = {
  owner:{role:'administrator', name:'Owner Test'}, ann:{role:'employee', jobTitle:'farmhand', name:'Ann Test', photoURL:'https://example.test/ann.jpg'},
  ben:{role:'employee', jobTitle:'farmhand', name:'Ben Test', photoURL:'https://example.test/ben.jpg'}, cy:{role:'employee', jobTitle:'vet', name:'Cy Test'},
  dee:{role:'employee', jobTitle:'supervisor', name:'Dee Test'}, eve:{role:'employee', jobTitle:'farmhand', name:'Eve Test'},
};
for (const [uid, u] of Object.entries(people)) await db.collection('users').doc(uid).set(u);
await db.collection('staffProfiles').doc('ann').set({department:'Poultry'});
// ann & ben share today's birthday; ben hides his photo. cy celebrates privately today.
// dee shares with the team, birthday tomorrow. eve: birthday in 7 days, default visibility.
await db.collection('privateProfiles').doc('ann').set({dob: dob(today, 1990), bdayVisibility:'team'});
await db.collection('privateProfiles').doc('ben').set({dob: dob(today, 1985), bdayShowPhoto:false});
await db.collection('privateProfiles').doc('cy').set({dob: dob(today, 1992), bdayVisibility:'private', bdayGreeting:'quiet'});
await db.collection('privateProfiles').doc('dee').set({dob: dob(tomorrow, 1988), bdayVisibility:'team'});
await db.collection('privateProfiles').doc('eve').set({dob: dob(in7, 1995)});
await db.collection('farms').doc('kenokip').set({settings:{calendar:{birthdayMessage:'Happy birthday {name}, from the farm!'}}, farmEvents:[{id:'e1', title:'Vaccination day', date:in3, remindDays:3}]});

const { triggers, _runBirthdayCheck, _runCalendarReminders } = require('./privacyGuard.js')(admin, db);
const as = (uid) => ({ uid, token: Object.assign({ email: uid+'@example.test' }, people[uid] ? {role:people[uid].role, jobTitle:people[uid].jobTitle} : {}) });
const call = (fn, uid, data) => fn.run({ data: data||{}, auth: as(uid) });

// The team list.
const r = await call(triggers.getTeamCelebrations, 'eve');
const todayNames = r.todayBirthdays.map(p=>p.name).sort().join(',');
ok(r.today === today, 'today is worked out in the farm\'s time zone');
ok(todayNames === 'Ann Test,Ben Test', 'two colleagues with the same birthday are both listed today');
ok(!r.todayBirthdays.some(p=>p.uid==='cy'), 'someone celebrating privately is not listed');
ok(r.todayBirthdays.find(p=>p.uid==='ann').photoURL && !r.todayBirthdays.find(p=>p.uid==='ben').photoURL, 'a photo is shown only if the person allows it');
ok(r.todayBirthdays.find(p=>p.uid==='ann').department==='Poultry', 'department comes from the employee record');
ok(r.teamBirthdays.map(p=>p.uid).sort().join(',')==='ann,dee', 'only people who chose to share appear in upcoming birthdays');
ok(JSON.stringify(r).indexOf('1990')===-1 && JSON.stringify(r).indexOf('1988')===-1 && !/\d{4}-\d{2}-\d{2}"/.test(JSON.stringify(r.teamBirthdays)), 'no birth year or full date of birth is ever sent');
ok(r.me && r.me.md === md(in7) && r.me.prefs.visibility==='day', 'each person gets their own day and month and preferences');
await expectErr(triggers.getTeamCelebrations.run({data:{}, auth:{uid:'x', token:{}}}), 'permission-denied', 'an account outside the team is refused');

// Preferences.
const p1 = await call(triggers.setBirthdayPrefs, 'eve', {visibility:'team', greeting:'quiet', showPhoto:false});
ok(p1.prefs.visibility==='team' && p1.prefs.greeting==='quiet' && p1.prefs.showPhoto===false, 'an employee changes their own birthday preferences');
await expectErr(call(triggers.setBirthdayPrefs, 'eve', {uid:'ann', visibility:'private'}), 'permission-denied', 'an employee cannot change a colleague\'s preferences');
await expectErr(call(triggers.setBirthdayPrefs, 'eve', {visibility:'everyone'}), 'invalid-argument', 'an unknown choice is refused');
const p2 = await call(triggers.setBirthdayPrefs, 'owner', {uid:'eve', greeting:'celebrate'});
ok(p2.prefs.greeting==='celebrate' && p2.prefs.visibility==='team', 'the administrator can set them for someone, leaving the rest unchanged');
ok((await call(triggers.getMyDob, 'eve')).prefs.greeting==='celebrate', 'your own preferences come back with your birthday');
await call(triggers.setBirthdayPrefs, 'eve', {visibility:'day', greeting:'celebrate', showPhoto:true});

// Wishes.
await call(triggers.sendBirthdayWish, 'eve', {to:'ann', message:'Happy birthday Ann!'});
const wishes = (await db.collection('messages').where('kind','==','birthday-greeting').get()).docs.map(d=>d.data());
ok(wishes.length===1 && wishes[0].toUid==='ann' && wishes[0].fromUid==='eve' && wishes[0].day===today, 'a colleague sends a birthday wish on the day');
await expectErr(call(triggers.sendBirthdayWish, 'eve', {to:'ann', message:'Again!'}), 'already-exists', 'the same person cannot send two wishes the same day');
await expectErr(call(triggers.sendBirthdayWish, 'eve', {to:'dee', message:'Early!'}), 'failed-precondition', 'wishes can only be sent on the day itself');
await expectErr(call(triggers.sendBirthdayWish, 'eve', {to:'cy', message:'Hi'}), 'failed-precondition', 'no wishes to someone celebrating privately');
await expectErr(call(triggers.sendBirthdayWish, 'ann', {to:'ann', message:'Me!'}), 'invalid-argument', 'you cannot wish yourself');

// The daily run.
await db.collection('messages').get().then(s => Promise.all(s.docs.map(d=>d.ref.delete())));
await _runBirthdayCheck();
const msgs = (await db.collection('messages').get()).docs.map(d=>d.data());
const personal = msgs.filter(m=>m.kind==='birthday-wish');
ok(personal.map(m=>m.toUid).sort().join(',')==='ann,ben,cy', 'each birthday person gets the farm\'s greeting (a quiet celebration still gets the message)');
ok(personal.every(m=>/^Happy birthday .+, from the farm!$/.test(m.body)), 'the owner\'s own birthday message is used, with the name filled in');
const ann = msgs.find(m=>m.kind==='birthday-announcement');
ok(ann && /Ann Test/.test(ann.body) && /Ben Test/.test(ann.body) && !/Cy Test/.test(ann.body), 'the team announcement names everyone except the private celebration');
const heads = msgs.filter(m=>m.kind==='birthday-upcoming');
ok(heads.some(m=>m.toUid==='owner' && /Eve Test/.test(m.body) && /in 7 days/.test(m.body)), 'the administrator gets the 7-day heads-up');
ok(heads.some(m=>m.toUid==='eve' && /Tomorrow is Dee Test/.test(m.body)) && !heads.some(m=>m.toUid==='dee' && /Dee Test/.test(m.body)), 'colleagues hear the day before about someone who shared their birthday (but not that person)');
ok(!msgs.some(m=>/199\d|198\d/.test(m.body)), 'no message mentions a birth year or age');

// Greeting off; lead time change.
await db.collection('privateProfiles').doc('ben').set({bdayGreeting:'off'}, {merge:true});
await db.collection('farms').doc('kenokip').set({settings:{calendar:{birthdayLeadDays:3}}}, {merge:true});
await db.collection('privateProfiles').doc('eve').set({dob: dob(in3, 1995)}, {merge:true});
await db.collection('messages').get().then(s => Promise.all(s.docs.map(d=>d.ref.delete())));
await _runBirthdayCheck();
const msgs2 = (await db.collection('messages').get()).docs.map(d=>d.data());
ok(!msgs2.some(m=>m.kind==='birthday-wish' && m.toUid==='ben'), 'someone who turned birthday greetings off gets no greeting');
ok(msgs2.some(m=>m.kind==='birthday-upcoming' && m.toUid==='owner' && /in 3 days/.test(m.body)), 'the administrator\'s heads-up follows the lead time set in Settings');

// Calendar reminders run without errors (no phones registered in the emulator).
let threw = null; try { await _runCalendarReminders(); } catch (e) { threw = e; }
ok(!threw, 'holiday and farm-event reminders run' + (threw?' — '+threw.message:''));
console.log(fails ? fails+' FAILED' : 'all birthday tests passed'); process.exit(fails?1:0);
