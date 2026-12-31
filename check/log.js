'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const flags = fs.constants;
const {title} = require('./identity');
const limit = 96;
const token = () => crypto.randomBytes(6).toString('hex');

function physical(device) {
  try {
    return fs.statSync(device).isBlockDevice() &&
      /\/usb\d+\//.test(fs.realpathSync('/sys/class/block/' + path.basename(device)));
  } catch (_) { return false; }
}
function select(table, isUSB) {
  const found = [];
  for (const row of table.split('\n')) {
    const cols = row.split(/\s+/);
    if (!/^\/dev\/sd[a-z]+\d*$/.test(cols[0]) || !cols[3] || !cols[3].split(',').includes('rw')) continue;
    const mount = cols[1].replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
    if (mount.indexOf('/media/') === 0 && path.resolve(mount) === mount && isUSB(cols[0])) found.push(mount);
  }
  return found.length === 1 ? found[0] : null;
}
function media() {
  const root = select(fs.readFileSync('/proc/mounts', 'utf8'), physical);
  if (!root || fs.realpathSync(root) !== root || fs.statSync(root).dev === fs.statSync('/media').dev) return null;
  return root;
}
function lines(rows) { return rows.map(row => JSON.stringify(row)).join('\n') + '\n'; }
function synced(file, mode, content, prior, device) {
  const fd = fs.openSync(file, flags.O_WRONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK | mode, 0o600);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || (device != null && st.dev !== device) ||
        (prior && (st.dev !== prior.dev || st.ino !== prior.ino || st.size !== prior.size)))
      throw Error('Log replaced');
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    return fs.fstatSync(fd);
  } finally { fs.closeSync(fd); }
}

class Journal {
  constructor(options) {
    const o = options || {};
    this.file = path.join(o.data || path.resolve(__dirname, '../../data'), 'id8-check.jsonl');
    this.show = o.show || (line => console.log('BV_ID8_CHECK ' + line));
    this.media = o.media || media;
    this.run = token();
    this.seq = 0;
    this.rows = [];
    this.local = this.usb = false;
    this.start = process.hrtime();
    try {
      const st = fs.lstatSync(this.file);
      if (st.isFile() && st.size <= 65536) {
        for (const line of fs.readFileSync(this.file,'utf8').trim().split('\n').slice(-limit)) {
          try {
            const row = JSON.parse(line);
            if (row && typeof row.event === 'string' && typeof row.result === 'string') this.rows.push(row);
          } catch (_) {}
        }
      }
    } catch (_) {}
  }
  add(event, result) {
    const dt = process.hrtime(this.start);
    const row = {build:title, run:this.run, seq:++this.seq, utc:new Date().toISOString(),
      ms:dt[0]*1000 + Math.floor(dt[1]/1e6), event, result};
    this.rows.push(row);
    if (this.rows.length > limit) this.rows.shift();
    try { this.show(JSON.stringify(row)); } catch (_) {}
    this.local = this.usb = false;
    const tmp = this.file + '.' + this.run + '.tmp';
    try {
      synced(tmp, flags.O_CREAT | flags.O_EXCL, lines(this.rows));
      fs.renameSync(tmp, this.file);
      this.local = true;
    } catch (_) { try { fs.unlinkSync(tmp); } catch (_) {} }
    try {
      const root = this.media();
      if (!root || fs.realpathSync(root) !== root) return;
      const dev = fs.statSync(root).dev;
      // Never overwrite a previous run, or append to a replaced file.
      if (!this.target || this.target.dev !== dev || this.target.root !== root) {
        const name = title + '-' + this.run + '-' + token() + '.jsonl';
        this.target = {root, dev, file:path.join(root,name), last:0};
      }
      const t = this.target;
      const delta = this.rows.filter(r => r.run === this.run && r.seq > t.last);
      t.identity = synced(t.file, t.identity ? flags.O_APPEND : flags.O_CREAT | flags.O_EXCL,
        lines(delta), t.identity, dev);
      t.last = this.seq;
      this.usb = true;
    } catch (_) { this.target = null; }
  }
  // A manual export also includes earlier runs, useful after an app crash.
  export() {
    this.add('export','start');
    let ok = false;
    try {
      const root = this.media();
      if (root && fs.realpathSync(root) === root) {
        synced(path.join(root,title + '-report-' + token() + '.jsonl'),flags.O_CREAT | flags.O_EXCL,
          lines(this.rows),null,fs.statSync(root).dev);
        ok = true;
      }
    } catch (_) {}
    this.add('export',ok ? 'saved' : 'unavailable');
    return ok;
  }
}
module.exports = {Journal, select, media};
