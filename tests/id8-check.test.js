'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {EventEmitter} = require('node:events');
const {execFileSync: exec} = require('node:child_process');

function temporary(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bv-check-')));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return dir;
}
const trial = require('../trial.json');
const id = 'bv-id8-' + String(trial.issue).padStart(3,'0');
const title = 'BV-iD8-' + id.slice(7) + '-' + trial.testVersion;
const tick = () => new Promise(resolve => setImmediate(resolve));
const read = file => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));

test('a launch survives a restart and USB can attach late without losing the earlier steps', t => {
  const {Journal} = require('../check/log');
  const data = temporary(t), media = temporary(t);
  const options = {data, show(){}, media:()=>null};
  const first = new Journal(options);
  first.add('launch','start');
  first.add('menu','ready');
  const second = new Journal(options);
  second.add('launch','start');
  assert.deepEqual(second.rows.map(r=>r.event), ['launch','menu','launch']);
  assert.notEqual(second.rows[0].run, second.rows[2].run);
  assert.equal(second.usb, false);
  second.media = () => media;
  second.add('vehicle','start');
  const file = path.join(media, fs.readdirSync(media)[0]);
  assert.deepEqual(read(file).map(r=>r.event), ['launch','vehicle']);
  second.add('vehicle','park');
  assert.deepEqual(read(file).map(r=>r.result), ['start','start','park']);
  assert.equal(second.usb,true);
  assert.ok(read(file).every(row=>row.build===title));
  const outside = path.join(data,'outside');
  fs.writeFileSync(outside,'leave this alone');
  fs.unlinkSync(file);
  fs.symlinkSync(outside,file);
  second.add('camera','unknown');
  assert.equal(second.usb,false);
  assert.equal(fs.readFileSync(outside,'utf8'),'leave this alone');
  assert.equal(new Journal(options).rows.at(-1).event,'camera');
});

test('an unavailable journal or USB does not prevent viewing the bounded log', t => {
  const {Journal} = require('../check/log');
  const consoleRows = [];
  const journal = new Journal({data:path.join(temporary(t),'absent'),media(){throw Error('denied')},show:s=>consoleRows.push(s)});
  for(let n=0;n<200;n++) journal.add('menu','ready');
  assert.equal(consoleRows.length,200);
  assert.ok(journal.rows.length < 200);
  assert.equal(journal.usb,false);
  assert.equal(journal.local,false);
});

test('only one real writable USB mount qualifies for automatic logging', () => {
  const {select} = require('../check/log');
  const row = '/dev/sda1 /media/My\\040USB exfat rw,nodev 0 0\n';
  assert.equal(select(row,()=>true),'/media/My USB');
  assert.equal(select(row,()=>false),null);
  assert.equal(select(row+row.replace('sda1','sdb1').replace('My','Other'),()=>true),null);
  assert.equal(select(row.replace('rw','ro'),()=>true),null);
  assert.equal(select('/dev/sda1 /media/../etc vfat rw 0 0',()=>true),null);
});

function source(options={}) {
  const seen = [];
  const profile = {serviceId:5430,methods:{change:{}},fields:{extra:{},DataPowerTrain2:{
    schema:{e:[{n:'statusGearSelectionDrive',e:{P:3}}]},notifier:{id:23}}}};
  const proxy = {
    async init(){seen.push('init')},
    async subscribe({name,onReceive}){seen.push(name); if(!options.silent) onReceive({statusGearSelectionDrive:options.gear||'P'});},
    async shutdown(){seen.push('shutdown'); if(options.hang) await new Promise(()=>{})}
  };
  const config = {
    timeout:options.timeout||200, cleanup:30, profile:()=>profile,
    transport:()=>({async buildProxy(p,instance){
      assert.equal(instance,'1');
      assert.deepEqual(Object.keys(p.fields),['DataPowerTrain2']);
      assert.deepEqual(p.methods,{});
      seen.push('build');
      return options.late ? options.late.then(()=>proxy) : proxy;
    }}),
    exists:p=>{seen.push('camera-file');return p.endsWith('libias-media_transport-avb_ufipc_bridge.so.1')}
  };
  return {seen,profile,config};
}
test('one vehicle tap reads once, shuts down, and never starts a camera', async () => {
  const {sampleGear} = require('../check/checks');
  const s=source();
  assert.equal(await sampleGear(s.config).result,'park');
  assert.deepEqual(s.seen,['build','init','DataPowerTrain2','shutdown']);
  s.profile.serviceId=0;
  assert.equal(await sampleGear(s.config).result,'unknown-profile');
  assert.equal(s.seen.length,4);
  assert.equal(await sampleGear(source({gear:'R'}).config).result,'not-park');
});

test('timeout, cancellation and late proxy creation release resources without a second read', async () => {
  const {sampleGear} = require('../check/checks');
  const silent=source({silent:true,timeout:25});
  assert.equal(await sampleGear(silent.config).result,'timeout');
  assert.equal(silent.seen.at(-1),'shutdown');
  const stuck=source({hang:true});
  assert.equal(await sampleGear(stuck.config).result,'release-failed');
  let resolve;
  const late=source({late:new Promise(r=>{resolve=r})});
  const op=sampleGear(late.config);
  await tick();
  op.cancel();
  assert.equal(await op.result,'cancelled');
  resolve();
  await tick();await tick();
  assert.deepEqual(late.seen,['build','shutdown']);
});

function logFor(t) {
  const {Journal} = require('../check/log');
  const root=temporary(t), usb=temporary(t);
  const journal=new Journal({data:root,media:()=>usb,show(){}});
  return {journal,usb,events:()=>journal.rows.map(r=>r.event+' '+r.result)};
}

test('every operation needs a separate tap and a recorded start, with a separate BMW view observation', async t => {
  const {Wizard} = require('../check/checks');
  const {journal,usb,events} = logFor(t), s=source();
  const wiz=new Wizard(journal,s.config);
  assert.deepEqual(wiz.actions(),['VEHICLE']);
  await wiz.press('CAMERA');
  assert.deepEqual(s.seen,[]);
  const reading=wiz.press('VEHICLE');
  await wiz.press('VEHICLE');
  await wiz.press('CAMERA');
  assert.ok(events().includes('vehicle start'));
  await reading;
  assert.equal(s.seen.filter(x=>x==='build').length,1);
  assert.equal(s.seen.at(-1),'shutdown');
  assert.deepEqual(wiz.actions(),['CAMERA']);
  assert.ok(events().includes('vehicle park'));
  await wiz.press('CAMERA');
  assert.ok(s.seen.includes('camera-file'));
  assert.ok(events().includes('camera bridge-visible'));
  assert.ok(!events().includes('bmw-view shown'));
  await wiz.press('VIEW');
  assert.deepEqual(wiz.actions(),['YES','NO']);
  await wiz.press('YES');
  assert.deepEqual(wiz.actions(),['WRITE','FINISH']);
  await wiz.press('FINISH');
  assert.deepEqual(wiz.actions(),[]);
  assert.deepEqual(read(path.join(usb,fs.readdirSync(usb)[0])).map(r=>r.event+' '+r.result),
    ['vehicle start','vehicle park','camera start','camera bridge-visible','bmw-view start','bmw-view shown','other-apps working','test finished']);
  await wiz.press('EXPORT');
  const report=fs.readdirSync(usb).find(f=>f.startsWith(title+'-report-'));
  assert.ok(read(path.join(usb,report)).some(r=>r.event==='test' && r.result==='finished'));
});

test('reported loss of ECU data marks the last step and stops a pending sample permanently', async t => {
  const {Wizard} = require('../check/checks');
  const {journal,events}=logFor(t), s=source({silent:true});
  const wiz=new Wizard(journal,s.config);
  const read=wiz.press('VEHICLE');
  await tick();await tick();
  await wiz.press('ISSUE');
  await read;
  await wiz.press('CAMERA');
  await wiz.press('VEHICLE');
  assert.equal(s.seen.at(-1),'shutdown');
  assert.ok(events().includes('other-apps lost-after-vehicle'));
  assert.ok(events().includes('vehicle cancelled'));
  assert.deepEqual(wiz.actions(),[]);
});

test('no park or unconfirmed release stops further tests, missing data still allows passive checks', async t => {
  const {Wizard} = require('../check/checks');
  for (const [opts,actions] of [[{gear:'R'},[]],[{hang:true},[]],[{silent:true,timeout:25},['CAMERA']]]) {
    const wiz=new Wizard(logFor(t).journal,source(opts).config);
    await wiz.press('VEHICLE');
    assert.deepEqual(wiz.actions(),actions);
  }
});

test('a failed manual view is recorded as an observation and cannot be turned into a pass', async t => {
  const {Wizard} = require('../check/checks');
  const {journal,events}=logFor(t);
  const wiz=new Wizard(journal,{...source().config,exists:()=>false});
  for(const id of ['VEHICLE','CAMERA','VIEW','NO','YES','FINISH']) await wiz.press(id);
  assert.ok(events().includes('camera bridge-not-visible'));
  assert.ok(events().includes('bmw-view failed'));
  assert.ok(!events().includes('test finished'));
  assert.deepEqual(wiz.actions(),[]);
});

function headUnit(entry='test-id') {
  const app = new EventEmitter(), trace=[], rows={};
  const point={getDescription:()=>({uuid:entry}),init:async()=>trace.push('init'),
    setAvailability:async value=>trace.push(value)};
  app.getEntryPoints=()=>[point];
  app.rhmiApplication={
    getByName(name) {
      if(!rows[name])rows[name]=Object.assign(new EventEmitter(),{
        setVisible:async v=>{rows[name].visible=v},
        setValue:async (idx,k,val)=>{rows[name].text=val}
      });
      return rows[name];
    },
    async mapEntryState(id,home){assert.equal(id,entry);assert.equal(home,rows.HOME);trace.push('map')},
    async openEntryState(id){assert.equal(id,entry);trace.push('open')},
    async openState(name){assert.equal(name,'HOME');trace.push('home')}
  };
  app.start=async()=>{app.emit('entryPointExecute',entry);app.emit('initialized')};
  app.initialized=async()=>trace.push('ready');
  return {app,trace,rows,entry};
}

test('launch is recorded before the SDK loads, even if the SDK is missing', async t => {
  const {start}=require('../check/app');
  const {journal,events}=logFor(t);
  let before;
  await assert.rejects(start({journal,create(){before=events();throw Error('private details')}}));
  assert.equal(before[0],'launch start');
  assert.ok(events().includes('startup sdk-failed'));
  assert.doesNotMatch(JSON.stringify(journal.rows),/private details/);
});

test('the native tile is enabled before acknowledgment, launch stays passive, buttons and history work', async t => {
  const {start}=require('../check/app');
  const {app,entry,trace,rows}=headUnit(), {journal,events}=logFor(t), s=source();
  const control=await start({journal,app,entry,checks:s.config});
  t.after(()=>control.close());
  assert.deepEqual(trace.slice(0,5),['init','map','ENABLED','ready','open']);
  assert.ok(events().includes('menu ready'));
  assert.equal(rows.VEHICLE.visible,true);
  assert.equal(rows.CAMERA.visible,false);
  assert.deepEqual(s.seen,[]);
  rows.VEHICLE.emit('action');
  await tick();await tick();await tick();
  assert.equal(rows.CAMERA.visible,true);
  assert.match(rows.STATUS.text,/Park/);
  rows.HISTORY.emit('action');await tick();
  assert.match(rows.LINE1.text,/vehicle.*park/);
  assert.equal(rows.CAMERA.visible,false);
  rows.BACK.emit('action');await tick();
  assert.equal(rows.CAMERA.visible,true);
  app.emit('shutdown');
  await tick();
  assert.equal(rows.CAMERA.listenerCount('action'),0);
  assert.ok(events().includes('app shutdown'));
});

test('a hidden screen cancels a live sample and a failed tile setup leaves an explicit log', async t => {
  const {start}=require('../check/app');
  const hu=headUnit(), log=logFor(t), s=source({silent:true});
  const control=await start({...hu,journal:log.journal,checks:s.config});
  hu.rows.VEHICLE.emit('action');await tick();await tick();
  hu.app.emit('changeVisibility',{visible:false});await tick();
  assert.equal(s.seen.at(-1),'shutdown');
  assert.ok(log.events().includes('vehicle cancelled'));
  control.close();
  const bad=headUnit(), failed=logFor(t);
  bad.app.getEntryPoints=()=>[];
  await assert.rejects(start({...bad,journal:failed.journal}));
  assert.ok(failed.events().includes('startup entry-failed'));
  assert.ok(!bad.trace.includes('ready'));
});

test('USB install contains one standalone ID8 app with the same menu and no tool or native payload', async t => {
  const out=temporary(t);
  exec('python3',[path.join(__dirname,'../check/build.py'),out]);
  const zip=path.join(out,fs.readdirSync(out).find(f=>f.endsWith('.zip')));
  const bytes=name=>exec('unzip',['-p',zip,'mgu-repo/'+id+'/'+name]);
  const cat=JSON.parse(bytes('catalog.json'));
  assert.equal(cat.components.length,1);
  const c=cat.components[0];
  assert.deepEqual(c.requires,{});
  assert.deepEqual(c.mguHmi,['ID8']);
  assert.equal(c.kind,'app');
  assert.equal(c.id,id);
  assert.equal(c.title,title);
  assert.equal(c.version,'0.'+trial.issue+'.'+trial.testVersion);
  assert.equal(path.basename(zip),title+'-USB.zip');
  const sum=b=>require('crypto').createHash('sha256').update(b).digest('hex');
  const tgz=bytes(c.artifact.url);
  assert.equal(tgz.length,c.artifact.size);
  assert.equal(sum(tgz),c.artifact.sha256);
  assert.equal(sum(bytes(c.icon)),c.iconSha256);
  exec('tar',['-xzf','-','-C',out],{input:tgz});
  const folder=path.join(out,'package'),pkg=require(folder+'/package.json');
  assert.equal(pkg.name,c.id);
  assert.equal(pkg.version,c.version);
  assert.equal(pkg.displayName,title);
  assert.equal(pkg.oapAppSettings.startUpGroups,undefined);
  const manifest=require(folder+'/manifest.json');
  for(const suffix of ['EntryPoint2','EntryPointManager2','RemoteHmi2','RemoteHmiApplication2','ResourceManager2','PrivateEntryPoint2'])
    assert.ok(Object.keys(manifest.proxies).some(p=>p.endsWith('.'+suffix)),suffix);
  assert.deepEqual(manifest.proxies['de.bmw.infrastructure.VehicleInformation'].attributes,{DataPowerTrain2:'s'});
  for(const name of fs.readdirSync(folder,{recursive:true})) {
    const full=path.join(folder,name);
    if (fs.statSync(full).isFile()) assert.notEqual(fs.readFileSync(full).subarray(0,4).toString(),'\x7fELF');
  }
  const rhmi=require(folder+'/rhmiData/application.json').application;
  const layout=require(folder+'/rhmiData/uiDescriptions/ID8/uiDescription.json');
  const strings=require(folder+'/rhmiData/variantGroups/Common/texts/en_GB.json');
  assert.notEqual(rhmi.uuid,'0e7373a9-0ef7-593b-8185-1e89f064d2bc');
  assert.equal(strings[rhmi.entryPoints[0].textId],title);
  assert.equal(require(folder+'/src/identity').title,title);
  assert.deepEqual(require(folder+'/config/base.json'),{
    rhmiLoadingEnabled:true,entryPointLoadingEnabled:true,settings:{[id]:{}}
  });
  assert.ok(!fs.existsSync(folder+'/recorder'));
  assert.equal(require(folder+'/src/menu.json').RECORD,undefined);
  const xml=fs.readFileSync(folder+'/rhmiData/uiDescriptions/ID8/application.xml','utf8');
  const declared=new Set(['HOME']);
  for (const [id,row] of Object.entries(layout.containers['1'].components)){
    assert.ok(xml.includes('id="'+id+'" type="'+row.type+'"'));
    const cell = row.type === 'button' ? 'PrimaryText' : 'Text';
    assert.ok(strings[row.rows[0][cell].value]);
    declared.add(row.name);
  }
  const {app,rows}=headUnit(rhmi.entryPoints[0].uuid);
  const control=await require(folder+'/src/app').start({app,journal:logFor(t).journal,checks:source().config});
  for(const id of Object.keys(rows))assert.ok(declared.has(id),id);
  assert.equal(rows.VEHICLE.visible,true);
  control.close();
});

test('ID8 menu works with native property visibility and times out when a tile never initializes', async t=>{
  const {start}=require('../check/app');
  const hu=headUnit(),get=hu.app.rhmiApplication.getByName;
  hu.app.rhmiApplication.getByName=name=>{
    const el=get(name);
    delete el.setVisible;
    el.setProperty=(k,v,type)=>{assert.equal(k,'Visible');assert.equal(type,'UInt');el.visible=v};
    return el;
  };
  const control=await start({...hu,journal:logFor(t).journal});
  assert.equal(hu.rows.VEHICLE.visible,1);
  control.close();
  const h=headUnit(), l=logFor(t);
  h.app.rhmiApplication.mapEntryState=()=>new Promise(()=>{});
  const result=await Promise.race([
    start({...h,journal:l.journal,startTimeout:60}).then(()=> 'unexpected',()=> 'rejected'),
    new Promise(resolve=>setTimeout(()=>resolve('stalled'),300))
  ]);
  assert.equal(result,'rejected');
  assert.ok(l.events().includes('startup map-failed'));
});

test('a configuration-only start acknowledges BMW without opening a menu or touching vehicle data',async t=>{
  const {app,entry,trace}=headUnit(),s=source(),log=logFor(t);
  app.startReason='CONFIG_STATE';
  app.rhmiApplication=null;
  app.registerInactive=async()=>trace.push('inactive');
  app.start=async()=>{app.emit('initialized')};
  const control=await require('../check/app').start({app,entry,journal:log.journal,checks:s.config});
  assert.deepEqual(trace,['inactive','ready']);
  assert.ok(log.events().includes('menu configuration-only'));
  assert.deepEqual(s.seen,[]);
  control.close();
});

test('a new build keeps earlier logs but does not resume an older test',t=>{
  const {Wizard} = require('../check/checks');
  const {journal}=logFor(t);
  journal.rows.push({run:'older',build:title+'-old',event:'vehicle',result:'park',utc:new Date().toISOString()});
  assert.deepEqual(new Wizard(journal,{}).actions(),['VEHICLE']);
  assert.equal(journal.rows[0].build,title+'-old');
});

test('a menu write waiting for screen visibility cannot hold the tile on Loading',async t=>{
  const h=headUnit(), l=logFor(t);
  const status=h.app.rhmiApplication.getByName('STATUS');
  const set=status.setValue;
  status.setValue=(...args)=>h.trace.includes('open') ? set(...args) : new Promise(()=>{});
  const control=await require('../check/app').start({...h,journal:l.journal,startTimeout:120});
  t.after(()=>control.close());
  assert.ok(h.trace.includes('open'));
  assert.match(status.text,/Launch OK/);
  assert.ok(l.events().includes('open start'));
  assert.ok(l.events().includes('open accepted'));
});

test('foreground visibility without an entry event opens the single tile, logs actual focus',async t=>{
  const h=headUnit(),l=logFor(t);
  h.app.start=async()=>{h.app.emit('initialized')};
  const control=await require('../check/app').start({...h,journal:l.journal});
  t.after(()=>control.close());
  assert.ok(!h.trace.includes('open'));
  h.app.emit('changeVisibility',{visible:true,reason:'ENTRY_POINT'});
  await tick();
  assert.ok(h.trace.includes('open'));
  assert.ok(!l.events().includes('screen focused'));
  h.rows.HOME.emit('focus',{focus:true});
  assert.ok(l.events().includes('screen focused'));
});

test('a cold tap passed only on the command line opens even if the entry request hangs',async t=>{
  const h=headUnit(),l=logFor(t);
  h.app.start=async()=>h.app.emit('initialized');
  h.app.rhmiApplication.openEntryState=()=>new Promise(()=>{});
  const c=await require('../check/app').start({...h,journal:l.journal,argv:['--startReason','ENTRY_POINT'],openTimeout:20,startTimeout:350});
  t.after(()=>c.close());
  assert.ok(h.trace.includes('home'));
  assert.ok(l.events().includes('open timeout'));
  assert.ok(l.events().includes('fallback accepted'));
});

test('an SDK without an RHMI screen is acknowledged and leaves a useful diagnostic',async t=>{
  const h=headUnit(),l=logFor(t);
  h.app.rhmiApplication=null;
  h.app.startReason='ENTRY_POINT';
  const c=await require('../check/app').start({...h,journal:l.journal,startTimeout:180});
  t.after(()=>c.close());
  assert.deepEqual(h.trace,['ready']);
  assert.ok(l.events().includes('screen unavailable'));
  assert.ok(!l.events().includes('menu ready'));
});

test('a late manager-assigned entry UUID is used for the only tile',async t=>{
  const h=headUnit('live-uuid'),l=logFor(t);
  const c=await require('../check/app').start({...h,entry:'packaged-uuid',journal:l.journal});
  t.after(()=>c.close());
  assert.ok(h.trace.includes('open'));
  assert.ok(l.events().includes('entry manager-id'));
});

test('first log is written even if the app is loaded by a wrapper and parsing the UI fails',t=>{
  const root=temporary(t);
  exec('python3',[path.join(__dirname,'../check/build.py'),root]);
  const tgz=fs.readdirSync(root).find(name=>name.startsWith(id+'@'));
  exec('tar',['-xzf',path.join(root,tgz),'-C',root]);
  const folder=path.join(root,'package'),pkg=require(folder+'/package.json');
  fs.mkdirSync(path.join(root,'data'));
  fs.writeFileSync(path.join(folder,'src/app.js'),'this is an invalid script with private_data');
  const result=require('node:child_process').spawnSync(process.execPath,['-e','require("./package")'],{cwd:root,encoding:'utf8'});
  const rows=read(path.join(root,'data/id8-check.jsonl'));
  assert.equal(rows[0].event,'launch');
  assert.ok(rows.some(r=>r.event==='boot'&&r.result==='syntax-error'));
  assert.doesNotMatch(JSON.stringify(rows),/private_data/);
  assert.match(result.stdout,/BV_ID8_CHECK/);
});

test('a late RHMI object still gets the tap when SDK start returns before initialized',async t=>{
  const h=headUnit(), l=logFor(t), rhmi=h.app.rhmiApplication;
  h.app.rhmiApplication=null;
  h.app.start=()=>{
    h.app.emit('entryPointExecute',h.entry);
    setTimeout(()=>{h.app.rhmiApplication=rhmi; h.app.emit('initialized');},15);
  };
  const control=await require('../check/app').start({...h,journal:l.journal,startTimeout:200});
  t.after(()=>control.close());
  assert.ok(h.trace.includes('open'));
});

test('a read-only mount is distinguished from missing media and never selected for writing',()=>{
  const {inspect}=require('../check/log');
  const row='/dev/sda1 /media/Test texfat ro,nosuid 0 0\n';
  assert.deepEqual(inspect(row,()=>true),{status:'read-only',mount:null});
  assert.deepEqual(inspect('',()=>true),{status:'no-drive',mount:null});
  assert.deepEqual(inspect(row,()=>false),{status:'unverified',mount:null});
  assert.deepEqual(inspect(row.replace(' ro,',' rw,'),()=>true),{status:'writable',mount:'/media/Test'});
});

test('automatic USB retry backfills launch events after a late mount even without a button press',async t=>{
  const {Journal}=require('../check/log');
  const media=temporary(t), h=headUnit();
  let mounted=false;
  const journal=new Journal({data:temporary(t),media:()=>mounted ? media : null,show(){},batch:true});
  const control=await require('../check/app').start({...h,journal,retryDelays:[35]});
  t.after(()=>control.close());
  await tick();
  mounted=true;
  await new Promise(r=>setTimeout(r,90));
  const files=fs.readdirSync(media);
  assert.equal(files.length,1);
  const rows=read(path.join(media,files[0]));
  assert.equal(rows[0].event,'launch');
  assert.ok(rows.some(row=>row.event==='menu'&&row.result==='ready'));
  assert.ok(rows.some(row=>row.event==='usb'&&row.result==='saved'));
});
