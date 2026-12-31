'use strict';
const trial = require('../trial.json');
for (const key of ['issue','testVersion']) {
  if (!Number.isSafeInteger(trial[key]) || trial[key] < 1) throw Error(key+' must be a positive integer');
}
const number = String(trial.issue).padStart(3,'0');
const id = 'bv-id8-' + number;
const title = 'BV-iD8-' + number + '-' + trial.testVersion;
const version = '0.' + trial.issue + '.' + trial.testVersion;
module.exports = {id, toolId:id+'-sample', title, version};
if (require.main === module) console.log(JSON.stringify(module.exports));
