// Test copy (staging) safety: the app only switches to the test project on
// a staging address, never on the real address, and refuses the real
// project's settings as a "test" project; the seed tool refuses any
// project that isn't clearly a test copy. Pure checks — nothing connects
// to any project.
const fs = require('fs'), path = require('path');
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8');
const block = src.match(/var STAGING = \(function\(\)\{[\s\S]*?\}\)\(\);/)[0];
function staging(host, fb, hosts){
  const FIREBASE_CONFIG = { projectId: 'kenokip-farm' };
  const window = { FARM_CONFIG: { staging: { hosts: hosts || [], firebase: fb } } };
  const location = { hostname: host };
  return eval(block + '; STAGING');
}
const test = { apiKey: 'k', projectId: 'kenokip-farm-staging' };
check('the real address never switches', !staging('kenokipfarm.netlify.app', test).active && !staging('kenokipfarm.netlify.app', test).host);
check('a branch address switches to the test project', staging('staging--kenokipfarm.netlify.app', test).active);
check('a pull-request preview switches to the test project', staging('deploy-preview-4--kenokipfarm.netlify.app', test).active);
check('a listed custom test address switches', staging('test.example.org', test, ['test.example.org']).active);
check('a preview with no test project set up stays on the real farm and is flagged', (s => s.host && !s.active)(staging('deploy-preview-4--kenokipfarm.netlify.app', null)));
check('the real project\'s settings are refused as a test project', !staging('staging--kenokipfarm.netlify.app', { apiKey: 'k', projectId: 'kenokip-farm' }).active);
check('an international domain (xn--) is not mistaken for a preview', !staging('xn--bcher-kva.example', test).host);
check('App Check uses the test project\'s own key on staging', /STAGING\.active \? \(cfgStaging\.appCheckSiteKey \|\| null\)/.test(src));
const seed = require(path.join(__dirname, '..', '..', 'tools', 'seed-staging.js'));
check('seed tool refuses the real farm', !seed.isTestProject('kenokip-farm'));
check('seed tool refuses a project without a test-like name', !seed.isTestProject('my-farm') && !seed.isTestProject(''));
check('seed tool accepts the staging project', seed.isTestProject('kenokip-farm-staging'));
const s = seed.sampleFarm();
check('seed data is the made-up test farm, money kept out of the farm record', s.farm.eggs.length > 10 && s.incomes.length > 5 && !s.farm.incomes);
console.log(failed ? failed + ' FAILED' : 'All staging checks passed');
process.exit(failed ? 1 : 0);
