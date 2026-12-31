'use strict';
const {Journal,errorTag} = require('./log');

async function start(options) {
  const o = options || {};
  const log = o.journal || new Journal();
  if (!o.launched) log.add('launch','start');
  log.add('usb',log.usbStatus || 'unknown');
  const runtime = o.runtime || process;
  const arch = runtime.arch === 'x64' ? 'x86-64' : runtime.arch;
  log.add('runtime',runtime.platform + ' ' + arch + ' ' + runtime.version);
  log.add('runtime',typeof Promise.prototype.finally==='function' ? 'promise-finally-present' : 'promise-finally-missing');
  let stage = 'sdk', closed = false, ready = false, pending = false, opening = null;
  let app, wizard, menu, rhmi, entry, home, timer, page = -1;
  let hidden=false, focused=false, lastOpen=0;
  const argv=o.argv || runtime.argv || [];
  const flag=argv.indexOf('--startReason');
  const argument=flag>=0 ? argv[flag+1] : '';
  const foreground=['ENTRY_POINT','BOOKMARK','LUM','TRIGGER_HMI','START_WIDGET','SPEECH_COMMAND'];
  function reason() {
    const data=app.getVisibilityData && app.getVisibilityData();
    return [data && data.reason,app.startReason,argument].find(r=>foreground.includes(r)) ||
      (app.startReason==='CONFIG_STATE' || argument==='CONFIG_STATE' ? 'CONFIG_STATE' : 'other');
  }
  function bounded(work,ms) {
    let timeout;
    const limit=new Promise((resolve,reject)=>{
      timeout=setTimeout(()=>reject(Object.assign(Error('TIMEOUT'),{code:'ETIMEDOUT'})),ms);
    });
    const clear=()=>clearTimeout(timeout);
    const race=Promise.race([Promise.resolve().then(work),limit]);
    race.then(clear,clear);
    return race;
  }
  const buttons = {}, elements = {};
  let painting = Promise.resolve();
  const retries=[];
  let lastUSB=log.usbStatus;
  if (!log.usb && log.flush) {
    for (const ms of o.retryDelays || [2000,6000]) {
      const retry=setTimeout(()=>{
        if (closed) return;
        if (!log.usb) log.flush();
        if (lastUSB===log.usbStatus) return;
        lastUSB=log.usbStatus;
        log.add('usb',lastUSB);
        if (ready) paint().catch(fail);
      },ms);
      if (retry.unref) retry.unref();
      retries.push(retry);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    retries.forEach(clearTimeout);
    clearTimeout(timer);
    Object.keys(buttons).forEach(name => elements[name].removeListener('action',buttons[name]));
    if (wizard) wizard.stop('closed');
    log.add('app','shutdown');
    if (log.flush) log.flush();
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
      const logState = log.usb ? 'USB log' : (log.local ? 'Local' : 'Screen') + ' · USB ' + (log.usbStatus || 'unavailable');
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
  function fail(error) {
    if (closed) return;
    log.add('menu',errorTag(error));
    close();
  }
  async function open() {
    if (closed || hidden) return;
    if (!ready) { pending = true; return; }
    if (opening) return opening;
    if (lastOpen && Date.now()-lastOpen<750) return;
    pending=false;
    lastOpen=Date.now();
    opening=(async()=>{
      log.add('open','start');
      try {
        await bounded(()=>rhmi.openEntryState(entry),o.openTimeout||1800);
        if (!closed) log.add('open','accepted');
      } catch(error) {
        if (closed || hidden) return;
        const code=errorTag(error);
        log.add('open',code==='ETIMEDOUT' ? 'timeout' : code);
        if (focused) return;
        if (typeof rhmi.openState!=='function') throw error;
        log.add('fallback','start');
        await bounded(()=>rhmi.openState('HOME'),o.openTimeout||1800);
        if (!closed) log.add('fallback','accepted');
      }
    })();
    try { await opening; } finally { opening=null; }
  }
  function requestOpen() {
    hidden=false;
    open().catch(fail);
  }

  try {
    log.add('step','sdk');
    app = o.app || (o.create ? o.create() : new (require('oap-sdk').OnlineApp)());
    const {Wizard} = require('./checks');
    wizard = new Wizard(log, o.checks);
    wizard.repaint = () => paint().catch(fail);
    menu = require('./menu.json');
    entry = o.entry || require('../rhmiData/application.json').application.entryPoints[0].uuid;
    log.add('sdk','loaded');
    stage = 'start';
    app.on('shutdown',close);
    app.on('error',e => { if (!closed) log.add('sdk',errorTag(e)); });
    app.on('entryPointExecute',id => {
      if (closed) return;
      if (!ready || !id || id === entry) {
        log.add('entry','tap');
        requestOpen();
      }
    });
    app.on('changeVisibility',data => {
      if (closed || !data) return;
      if (data.visible === true) {
        log.add('visibility','shown');
        requestOpen();
      }
      if (data.visible === false) {
        hidden=true;
        focused=false;
        lastOpen=0;
        pending=false;
        log.add('visibility','hidden');
      }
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
      timer = setTimeout(() => reject(Error('TIMEOUT')), o.startTimeout || 8000);
    });
    const wait = task => Promise.race([deadline,task]);
    log.add('step','start');
    app.once('initialized',initialize);
    app.once('shutdown',() => rejectStart(Error('Closed during startup')));
    // Some SDKs wait for the app's acknowledgment before start() resolves.
    Promise.resolve().then(() => app.start()).then(() => {
      if (app.rhmiApplication || app.startReason==='CONFIG_STATE') initialize();
    }, error => { if (ready) fail(); else rejectStart(error); });
    await wait(boot);
    if (closed) return {close};
    stage = 'screen';
    const launchReason=reason();
    log.add('start-reason',launchReason);
    rhmi = app.rhmiApplication;
    if (!rhmi) {
      log.add('screen',launchReason==='CONFIG_STATE' ? 'configuration-only' : 'unavailable');
      if (app.registerInactive) await wait(app.registerInactive());
      if (app.initialized) await wait(app.initialized());
      clearTimeout(timer);
      log.add('menu',launchReason==='CONFIG_STATE' ? 'configuration-only' : 'no-screen');
      return {close};
    }
    log.add('step','screen');
    home=rhmi.getByName('HOME');
    if (!home) throw Error('Missing state');
    if (home.on) home.on('focus',event=>{
      if (closed) return;
      focused=!!(event && (event.focus===true || event.focus===1 || event.focus==='true'));
      log.add('screen',focused ? 'focused' : 'unfocused');
    });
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
    log.add('step','entry');
    const points=app.getEntryPoints ? app.getEntryPoints() : [];
    let point=points.find(p=>p.getDescription().uuid===entry);
    if (!point && app.entryPoints && app.entryPoints.get) point=app.entryPoints.get(entry);
    if (!point && points.length===1 && points[0].getDescription().uuid) {
      point=points[0];
      entry=point.getDescription().uuid;
      log.add('entry','manager-id');
    }
    if (!point) throw Error('Missing entry point');
    if (point.init) await wait(point.init());
    stage='map';
    log.add('step','map');
    await wait(rhmi.mapEntryState(entry,home));
    stage='enable';
    log.add('step','enable');
    if (point.setAvailability) await wait(point.setAvailability('ENABLED'));
    log.add('entry',point.setAvailability ? 'enabled' : 'mapped');
    stage='acknowledge';
    log.add('step','acknowledge');
    if (app.registerActive && (pending || foreground.includes(launchReason)))
      Promise.resolve(app.registerActive()).catch(e=>log.add('status',errorTag(e)));
    if (app.initialized) await wait(app.initialized());
    if (closed) return {close};
    log.add('sdk','acknowledged');
    stage='open';
    ready=true;
    const last=app.getLastExecutedEntryPointUuid && app.getLastExecutedEntryPointUuid();
    if (pending || foreground.includes(launchReason) || last===entry) await wait(open());
    if (closed) return {close};
    // The initial state is static. No dynamic setters are prerequisites for opening.
    stage='paint';
    log.add('step','paint');
    if (home.updateResources) {
      try { await wait(bounded(()=>home.updateResources(),900)); }
      catch (e) { if (!closed) log.add('paint',errorTag(e)); }
    }
    await wait(paint());
    clearTimeout(timer);
    log.add('menu','ready');
    return {close};
  } catch (error) {
    if (!closed) {
      log.add('step',errorTag(error));
      log.add('startup',stage + '-failed');
    }
    close();
    throw error;
  }
}
module.exports = {start};
