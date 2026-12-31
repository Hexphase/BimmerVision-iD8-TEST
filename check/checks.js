'use strict';
const fs = require('fs'), path = require('path');

// Only the app's own installed, read-only field. No ECU diagnostic session.
function profile() {
  const file = path.resolve(__dirname, '../../someipInterfaces/de_bmw_infrastructure_VehicleInformation.json');
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.size > 2097152) throw Error('Invalid profile');
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function transport() {
  try { return require('someip'); } catch (_) { return require('/usr/lib/someip.node'); }
}
function sampleGear(options, watch) {
  const o = options || {};
  let done = false, proxy, settle, timer, lastPark;
  const result = new Promise(resolve => { settle = resolve; });
  let signal;
  const ended = new Promise(resolve => { signal = resolve; });
  function release(p, finish) {
    const deadline = setTimeout(() => finish(false), o.cleanup || 1500);
    Promise.resolve().then(() => p.shutdown()).then(() => {
      clearTimeout(deadline); finish(true);
    }, () => { clearTimeout(deadline); finish(false); });
  }
  function end(reason) {
    if (done) return;
    done = true;
    signal(reason);
    clearTimeout(timer);
    if (proxy) release(proxy, ok => settle(ok ? reason : 'release-failed'));
    else settle(reason);
  }
  function receive(v) {
    const raw = v && v.statusGearSelectionDrive;
    const value = raw && typeof raw === 'object' ? raw.value : raw;
    if (done) return;
    if (value === 'P' || value === 3) {
      if (!watch) return end('park');
      clearTimeout(timer);
      timer = setTimeout(() => end('park-stale'), 2500);
      lastPark = process.hrtime();
      watch();
    }
    else if (['N','R','D',1,2].indexOf(value) !== -1 || /^_[1-9]$/.test(value)) end('not-park');
    else end('unknown-sample');
  }
  async function start() {
    if (done) return;
    let stage = 'profile-unavailable';
    try {
      const cfg = (o.profile || profile)();
      const field = cfg.fields && cfg.fields.DataPowerTrain2;
      const members = field && field.schema && field.schema.e;
      if (cfg.serviceId !== 5430 || !Array.isArray(members) ||
          !members.some(m => m.n === 'statusGearSelectionDrive' && m.e && m.e.P === 3))
        return end('unknown-profile');
      stage = 'transport-unavailable';
      const native = (o.transport || transport)();
      const onlyGear = Object.assign({}, cfg, {methods:{}, events:{}, fields:{DataPowerTrain2:field}});
      stage = 'build-failed';
      proxy = await native.buildProxy(onlyGear, '1');
      if (done) return release(proxy, () => {});
      stage = 'init-failed';
      await proxy.init();
      if (done) return;
      stage = 'subscribe-failed';
      await proxy.subscribe({name:'DataPowerTrain2', onReceive:receive});
    } catch (_) { end(stage); }
  }
  timer = setTimeout(() => end('timeout'), o.timeout || 5000);
  setImmediate(start);
  function parked() {
    if (done || !lastPark) return false;
    const dt = process.hrtime(lastPark);
    return dt[0]*1000 + dt[1]/1e6 < 2500;
  }
  return {result, ended, parked, cancel:() => end('cancelled'), finish:() => end('complete')};
}
module.exports = {sampleGear};

const {title} = require('./identity');
const stepActions = {
  launch:['VEHICLE'], vehicle:['CAMERA'], camera:['VIEW'],
  'bmw-view':['YES','NO'], review:['WRITE','FINISH'], write:['FINISH'], armed:['RECORD','FINISH'], record:['FINISH']
};
const gearMessages = {
  park:'Park signal received', 'not-park':'Park not confirmed. Test stopped.',
  timeout:'No gear sample in 5 seconds', 'unknown-sample':'Unrecognized gear sample',
  'profile-unavailable':'Gear profile unavailable', 'unknown-profile':'Unknown gear profile',
  'transport-unavailable':'Vehicle service unavailable', 'build-failed':'Vehicle connection failed',
  'init-failed':'Vehicle setup failed', 'subscribe-failed':'Gear signal unavailable',
  'release-failed':'Could not confirm disconnect. Stop.', cancelled:'Read cancelled'
};

// BMW may terminate the process while the tester checks a second app.
// Only resume a human decision, never a USB operation or a live subscription.
function resumePoint(journal) {
  const rows = journal.rows || [];
  for (let i=rows.length-1; i>=0; i--) {
    const row = rows[i];
    if (row.run === journal.run) continue;
    if (row.build && row.build !== title) return null;
    const age = Date.now() - Date.parse(row.utc);
    if (!Number.isFinite(age) || age<0 || age>15*60*1000) return null;
    if (row.event === 'test' && row.result === 'closed') continue;
    if (['app','sdk','menu','entry','export','runtime','launch'].includes(row.event)) continue;
    if (row.event === 'bmw-view' && row.result === 'start') return 'bmw-view';
    if (row.event === 'bmw-view' && row.result === 'shown') return 'review';
    if (row.event === 'camera' && /^bridge-/.test(row.result)) return 'camera';
    if (row.event === 'vehicle' && row.result === 'park') return 'vehicle';
    return null;
  }
  return null;
}

class Wizard {
  constructor(journal, options) {
    this.log = journal;
    this.options = options || {};
    this.stage = 'launch';
    this.previous = resumePoint(journal);
    this.message = '1  Launch OK';
    this.hint = 'Stay parked. Check another app before each step.';
    this.done = false;
  }
  actions() {
    if (this.done || this.reading) return [];
    if (this.stage === 'launch' && this.previous) return ['RESUME','VEHICLE'];
    return stepActions[this.stage];
  }
  stop(reason) {
    if (this.done) return;
    this.done = true;
    if (this.reading) this.reading.cancel();
    this.log.add('test',reason);
    this.hint = 'Test stopped. Save or photograph the log.';
  }
  async press(action) {
    if (action === 'EXPORT' && !this.reading) {
      this.hint = this.log.export() ? 'Report saved to USB.' : 'USB unavailable. Open the log for a photo.';
      return;
    }
    if (this.done) return;
    if (action === 'STOP' || action === 'ISSUE') {
      if (action === 'ISSUE') {
        this.log.add('other-apps','lost-after-' + this.stage);
        this.message = 'Other app lost data after ' + this.stage;
      } else this.message = 'Stopped after ' + this.stage;
      this.stop(action === 'STOP' ? 'stopped' : 'issue');
      return;
    }
    if (this.actions().indexOf(action) < 0) return;
    if (action === 'RESUME') {
      this.stage = this.previous;
      this.log.add('resume', this.stage);
      this.message = this.stage === 'bmw-view' ? '4  Did BMW show the camera image?' : 'Resumed after ' + this.stage;
      this.hint = 'Stay parked. No active vehicle read.';
    } else if (action === 'VEHICLE') {
      this.stage = 'vehicle';
      this.log.add('vehicle','start');
      this.message = '2  Waiting for gear signal...';
      this.hint = 'One sample only. Stop cancels the read.';
      this.reading = sampleGear(this.options);
      const result = await this.reading.result;
      this.reading = null;
      this.log.add('vehicle',result);
      if (this.done) return;
      this.message = '2  ' + gearMessages[result];
      if (result === 'not-park' || result === 'release-failed' || result === 'cancelled') {
        this.stop(result);
        return;
      }
      this.hint = 'Check another app. Stop if it lost data.';
    } else if (action === 'CAMERA') {
      this.stage = 'camera';
      this.log.add('camera','start');
      const exists = this.options.exists || fs.existsSync;
      const dirs = ['/usr/lib','/usr/lib/aarch64-linux-gnu','/usr/lib/x86_64-linux-gnu','/opt/ext/rootfs/usr/lib'];
      let visible = false;
      try { visible = dirs.some(dir => exists(dir + '/libias-media_transport-avb_ufipc_bridge.so.1')); }
      catch (_) {}
      this.log.add('camera',visible ? 'bridge-visible' : 'bridge-not-visible');
      this.message = visible ? '3  Camera bridge file found' : '3  Camera bridge file not visible';
      this.hint = 'Software check only. Video is untested.';
    } else if (action === 'VIEW') {
      this.stage = 'bmw-view';
      this.log.add('bmw-view','start');
      this.message = '4  Open BMW parking view in Park';
      this.hint = 'Close the view, return and choose the result.';
    } else if (action === 'NO' || action === 'YES') {
      const ok = action === 'YES';
      this.log.add('bmw-view',ok ? 'shown' : 'failed');
      this.message = ok ? '4  BMW image confirmed by you' : '4  BMW view issue reported';
      if (!ok) return this.stop('view-issue');
      this.stage = 'review';
      this.hint = 'Recheck data in another app, then return.';
    } else if (action === 'WRITE' || action === 'RECORD') {
      const video = action === 'RECORD';
      const capture = require('./capture');
      const step = this.stage = video ? 'record' : 'write';
      this.log.add(step,'start');
      this.message = video ? '6  Checking Park...' : '5  Writing and verifying 8 MiB...';
      this.hint = 'Keep this app open. Stay parked.';
      const settings = Object.assign({},this.options,{progress:(seconds,frames) => {
        if (this.done) return;
        this.message = '6  ' + seconds + 's left · ' + frames + ' frames';
        if (this.repaint) this.repaint();
      }});
      this.reading = video ? capture.recordTest(settings,this.drive,this.log) : capture.writeTest(settings);
      const result = await this.reading.result;
      this.reading = null;
      this.log.add(step,result.code);
      if (this.done) return;
      if (result.code !== 'verified') {
        this.message = (video ? '6  Recording' : '5  USB') + ' · ' + result.code;
        this.hint = 'Check incomplete. Save the log.';
        if (result.code === 'not-park' || result.code === 'park-stale' || result.code === 'release-failed') this.stop(result.code);
        return;
      }
      if (!video) {
        this.drive = result.guard;
        this.log.add('write-time',result.bytes + ' bytes / ' + result.ms + ' ms');
        this.message = '5  Verified 8 MiB · ' + result.ms + ' ms write';
        try {
          (settings.receiver || capture.receiver)();
          this.stage = 'armed';
          this.hint = 'Stay in Park. Video stays on this USB.';
          this.log.add('receiver','available');
        } catch (e) {
          this.log.add('receiver',e.reason || 'unavailable');
          this.hint = e.reason === 'requires-x86-64' ? 'Video requires Linux x86-64.' : 'Video needs the optional Sample tool.';
        }
      } else {
        this.message = '6  Verified ' + (result.spanMs/1000).toFixed(1) + ' s · ' + (result.bytes/1048576).toFixed(1) + ' MiB';
        this.hint = 'Recheck the other app before finishing.';
      }
    } else if (action === 'FINISH') {
      this.log.add('other-apps','working');
      this.stop('finished');
      this.message = 'Test complete';
      this.hint = 'Save or photograph the log.';
    }
  }
}
module.exports.Wizard = Wizard;
