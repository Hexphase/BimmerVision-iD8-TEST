'use strict';
const {Journal} = require('./log');

async function start(options) {
  const o = options || {};
  const log = o.journal || new Journal();
  log.add('launch','start');
  const runtime = o.runtime || process;
  const arch = runtime.arch === 'x64' ? 'x86-64' : runtime.arch;
  log.add('runtime',runtime.platform + ' ' + arch + ' ' + runtime.version);
  let stage = 'sdk', closed = false, ready = false, pending = false, opening = null;
  let app, wizard, menu, rhmi, entry, timer, page = -1;
  const buttons = {}, elements = {};
  let painting = Promise.resolve();

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    Object.keys(buttons).forEach(name => elements[name].removeListener('action',buttons[name]));
    if (wizard) wizard.stop('closed');
    log.add('app','shutdown');
  }
  function visibleActions() {
    if (page >= 0) {
      const result = ['BACK'];
      if ((page+1)*4 < log.rows.length) result.push('OLDER');
      if (page) result.push('NEWER');
      return result;
    }
    const actions = wizard.actions().slice();
    if (!wizard.done) actions.push('ISSUE','STOP');
    if (!wizard.reading) actions.push('EXPORT','HISTORY');
    return actions;
  }
  function show(element, visible) {
    if (element.setProperty) return element.setProperty('Visible',visible ? 1 : 0,'UInt');
    return element.setVisible(visible);
  }
  function paint() {
    painting = painting.then(async () => {
      if (closed) return;
      const actions = visibleActions();
      const logState = log.usb ? 'USB log' : log.local ? 'Local log' : 'Screen log only';
      const fields = {
        STATUS:page < 0 ? wizard.message : 'Log · ' + (page+1) + ' / ' + Math.ceil(log.rows.length/4),
        INFO:arch + ' · ' + logState + ' · ' + log.run.slice(-4),
        HINT:page < 0 ? wizard.hint : 'Newest first · run / event / result'
      };
      for (let i=0;i<4;i++) {
        const row = page >= 0 && log.rows[log.rows.length-1-page*4-i];
        fields['LINE'+(i+1)] = row ? String(row.run).slice(-4) + '.' + row.seq + '  ' + row.event + '  ' + row.result : '';
      }
      for (const name of Object.keys(fields)) {
        if (closed) return;
        if (fields[name]) await elements[name].setValue(0,'Text',fields[name],'Text');
        if (name.indexOf('LINE') === 0) await show(elements[name],!!fields[name]);
      }
      for (const name of Object.keys(menu)) {
        if (closed) return;
        await show(elements[name],actions.indexOf(name) >= 0);
      }
    });
    return painting;
  }
  async function press(name) {
    if (!ready || closed || visibleActions().indexOf(name) < 0) return;
    if (name === 'HISTORY') page = 0;
    else if (name === 'BACK') page = -1;
    else if (name === 'OLDER') page++;
    else if (name === 'NEWER') page--;
    else {
      const work = wizard.press(name);
      if (wizard.reading) paint().catch(() => {});
      await work;
    }
    await paint();
  }
  function fail() {
    if (closed) return;
    log.add('menu','error');
    close();
  }
  async function open() {
    if (closed) return;
    if (!ready) { pending = true; return; }
    if (opening) return opening;
    pending = false;
    opening = (async () => {
      try { await rhmi.openEntryState(entry); }
      catch (e) {
        if (!/INVALID_UUID/.test(String(e.message))) throw e;
        await rhmi.openState('HOME');
      }
    })();
    try { await opening; } finally { opening = null; }
  }

  try {
    app = o.app || (o.create ? o.create() : new (require('oap-sdk').OnlineApp)());
    const {Wizard} = require('./checks');
    wizard = new Wizard(log, o.checks);
    wizard.repaint = () => paint().catch(fail);
    menu = require('./menu.json');
    entry = o.entry || require('../rhmiData/application.json').application.entryPoints[0].uuid;
    log.add('sdk','loaded');
    stage = 'start';
    app.on('shutdown',close);
    app.on('error',() => { if (!closed) log.add('sdk','error'); });
    app.on('entryPointExecute',id => {
      if (!id || id === entry) open().catch(fail);
    });
    app.on('changeVisibility',data => {
      if (closed || !data) return;
      if (data.visible === false && wizard.reading) {
        wizard.stop('hidden');
        wizard.message = 'Test interrupted';
        paint().catch(fail);
      }
    });
    let initialize, rejectStart;
    const boot = new Promise(resolve => { initialize = resolve; });
    const deadline = new Promise((resolve,reject) => {
      rejectStart = reject;
      timer = setTimeout(() => reject(Error('Startup timeout')), o.startTimeout || 8000);
    });
    const wait = task => Promise.race([deadline,task]);
    app.once('initialized',initialize);
    app.once('shutdown',() => rejectStart(Error('Closed during startup')));
    // Some SDKs wait for the app's acknowledgment before start() resolves.
    Promise.resolve().then(() => app.start()).then(() => {
      if (app.rhmiApplication || app.startReason === 'CONFIG_STATE') initialize();
    }, error => { if (ready) fail(); else rejectStart(error); });
    await wait(boot);
    if (closed) return {close};
    stage = 'screen';
    rhmi = app.rhmiApplication;
    if (!rhmi && app.startReason === 'CONFIG_STATE') {
      if (app.registerInactive) await wait(app.registerInactive());
      await wait(app.initialized());
      clearTimeout(timer);
      log.add('menu','configuration-only');
      return {close};
    }
    if (!rhmi) throw Error('Screen unavailable');
    const home = rhmi.getByName('HOME');
    const names = ['STATUS','INFO','HINT','LINE1','LINE2','LINE3','LINE4'].concat(Object.keys(menu));
    for (const name of names) {
      elements[name] = rhmi.getByName(name);
      if (!elements[name]) throw Error('Missing screen element');
    }
    for (const name of Object.keys(menu)) {
      buttons[name] = () => press(name).catch(fail);
      elements[name].on('action',buttons[name]);
    }
    stage = 'entry';
    const point = app.getEntryPoints ?
      app.getEntryPoints().find(p => p.getDescription().uuid === entry) :
      app.entryPoints && app.entryPoints.get(entry);
    if (!point) throw Error('Missing entry point');
    await wait(point.init());
    if (home.updateResources) await wait(home.updateResources());
    stage = 'map';
    await wait(rhmi.mapEntryState(entry,home));
    stage = 'enable';
    await wait(point.setAvailability('ENABLED'));
    log.add('entry','enabled');
    stage = 'acknowledge';
    if (app.registerActive) Promise.resolve(app.registerActive()).catch(() => log.add('sdk','active-failed'));
    if (app.initialized) await wait(app.initialized());
    if (closed) return {close};
    stage = 'paint';
    await wait(paint());
    ready = true;
    stage = 'open';
    const visibility = app.getVisibilityData && app.getVisibilityData();
    const reason = (visibility && visibility.reason) || app.startReason;
    if (pending || ['ENTRY_POINT','BOOKMARK','LUM','TRIGGER_HMI'].indexOf(reason) >= 0 ||
        (app.getLastExecutedEntryPointUuid && app.getLastExecutedEntryPointUuid() === entry)) await wait(open());
    clearTimeout(timer);
    log.add('menu','ready');
    return {close};
  } catch (error) {
    if (!closed) log.add('startup',stage + '-failed');
    close();
    throw error;
  }
}
module.exports = {start};
if (require.main === module) {
  start().then(control => {
    process.once('SIGTERM',control.close);
    process.once('SIGINT',control.close);
  }, () => { process.exitCode = 1; });
}
