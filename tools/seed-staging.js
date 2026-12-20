#!/usr/bin/env node
// Fills the TEST copy (staging Firebase project) with made-up sample data,
// so it can be tried without any real employee, customer or money records.
// It refuses to touch the real farm.
//
//   gcloud auth application-default login      (the owner's Google account)
//   cd functions && npm install && cd ..
//   node tools/seed-staging.js --project kenokip-farm-staging
//
// Writes: farms/kenokip (animals, eggs, feed, health… from the test suite's
// sample farm), made-up income and expense records, and the public farm
// profile. Existing records with the same ids are overwritten; nothing
// else is touched. Sign-in accounts are not created: sign up on the test
// address and use "Become administrator", as on a new farm.
'use strict';
const path = require('path'), fs = require('fs'), vm = require('vm');

const REAL_PROJECTS = ['kenokip-farm'];
// Only project ids that are clearly a test copy, and never the real farm.
function isTestProject(project) {
  return !!project && REAL_PROJECTS.indexOf(project) < 0 && /(staging|test|demo|dev)/.test(project);
}
function sampleFarm() {
  const sandbox = { window: {}, Date, Math };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'tests', 'e2e', 'seed.js'), 'utf8'), sandbox);
  const farm = JSON.parse(JSON.stringify(sandbox.window.__SEED_STATE));
  const incomes = farm.incomes || [], expenses = farm.expenses || [];
  delete farm.incomes; delete farm.expenses;
  farm.moneySplit = { atMs: Date.now(), counts: { incomes: incomes.length, expenses: expenses.length }, note: 'staging seed' };
  return { farm, incomes, expenses };
}

async function main() {
  const args = {}; process.argv.slice(2).forEach(function (a, i, all) { if (a.indexOf('--') === 0) args[a.slice(2)] = all[i + 1]; });
  const project = args.project || '';
  if (!isTestProject(project)) {
    console.error('Refusing: "' + project + '" is not a test project. Give --project with an id that contains staging, test, demo or dev (never the real farm).');
    process.exit(1);
  }
  const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));
  const s = sampleFarm();
  admin.initializeApp({ projectId: project });
  const db = admin.firestore();
  await db.collection('farms').doc('kenokip').set(s.farm);
  const bw = db.bulkWriter();
  s.incomes.forEach(function (r) { bw.set(db.collection('incomes').doc(r.id), Object.assign({ recordedByUid: null }, r)); });
  s.expenses.forEach(function (r) { bw.set(db.collection('expenses').doc(r.id), Object.assign({ recordedByUid: null }, r)); });
  await bw.close();
  await db.collection('meta').doc('farmProfile').set({ name: 'Kenokip Farm (TEST COPY)', tagline: 'Made-up data for testing' }, { merge: true });
  console.log('Seeded ' + project + ': farm record, ' + s.incomes.length + ' incomes, ' + s.expenses.length + ' expenses (all made-up).');
}

module.exports = { isTestProject, sampleFarm };
if (require.main === module) main().then(function () { process.exit(0); }).catch(function (e) { console.error('Failed: ' + (e && e.message || e)); process.exit(1); });
