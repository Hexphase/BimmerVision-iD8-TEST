'use strict';
// MGU Store's offline branch build uses the exact package distributed on USB.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const app = require('./mgu-app.json');
const file = path.join(__dirname, '../install', app.id + '@' + app.version + '.tgz');
const data = fs.readFileSync(file);
if (crypto.createHash('sha256').update(data).digest('hex') !== app.sha256)
  throw Error('Test app checksum mismatch');
fs.writeFileSync(path.join(__dirname,'store-output.tgz'), data);
