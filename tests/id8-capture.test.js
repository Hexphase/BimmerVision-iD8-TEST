'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os=require('node:os'), path=require('node:path');
const EventEmitter=require('node:events'), {PassThrough}=require('node:stream');
const {scan}=require('../recorder/files/archive');
const {Wizard}=require('../check/checks');

function fixture(t){
  const mount=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'id8-write-')));
  t.after(()=>fs.rmSync(mount,{recursive:true,force:true}));
  const events=[], guard={mount,check(){}};
  const journal={add:(k,v)=>events.push([k,v])};
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),kill(){child.stopped=true;setImmediate(()=>child.emit('close'));}});
  let gear,spawned=0,released=0;
  const opts={
    drive:()=>guard,space:async()=>({free:1e9}),receiver:()=>'/test/receiver',
    spawn(){spawned++;return child},
    profile:()=>({serviceId:5430,fields:{DataPowerTrain2:{schema:{e:[{n:'statusGearSelectionDrive',e:{P:3}}]}}}}),
    transport:()=>({buildProxy:async()=>({async init(){},async subscribe({onReceive}){gear=onReceive;gear({statusGearSelectionDrive:'P'})},async shutdown(){released++}})}),
    duration:100,timeout:200, exists:()=>true
  };
  return {opts,child,mount,events,guard,journal,spawned:()=>spawned,released:()=>released,gear:value=>gear({statusGearSelectionDrive:value})};
}
async function until(fn) {
  for(let n=0;n<300;n++){if(fn())return;await new Promise(r=>setTimeout(r,5))}
  assert.fail('Step did not start');
}
function packets(seq) {
  return Buffer.concat([[0x67,0x42],[0x68,0x01],[0x65,0x88]].map((nal,i)=>{
    const b=Buffer.alloc(22);b.write('CAMP');b.writeUInt32LE(14,4);b[8]=128;b[9]=i===2?224:96;
    b.writeUInt16BE(seq+i,10);b.writeUInt32BE(seq*3000,12);b.writeUInt32BE(1234,16);
    Buffer.from(nal).copy(b,20);return b;
  }));
}
test('write test verifies 8 MiB, cleans up and leaves existing files untouched',async t=>{
  const {writeTest}=require('../check/capture'),s=fixture(t);
  fs.writeFileSync(path.join(s.mount,'existing'),'keep');
  const result=await writeTest(s.opts).result;
  assert.equal(result.code,'verified');
  assert.equal(result.bytes,8388608);
  assert.deepEqual(fs.readdirSync(s.mount),['existing']);
  assert.equal(s.spawned(),0);
  s.opts.space=async()=>({free:10});
  assert.equal((await writeTest(s.opts).result).code,'low-space');
});

test('a bounded live test writes a real BVR, verifies it, and stops both sources', async t=>{
  const {recordTest}=require('../check/capture'),s=fixture(t);
  const op=recordTest(s.opts,s.guard,s.journal);
  await until(s.spawned);
  s.child.stdout.write(packets(0));
  await new Promise(r=>setTimeout(r,65));
  s.child.stdout.write(packets(3));
  const result=await op.result;
  assert.equal(result.code,'verified');
  assert.equal(result.frames,2);
  assert.equal(result.sources,1);
  assert.equal(s.child.stopped,true);
  assert.equal(s.released(),1);
  const folder=path.join(s.mount,fs.readdirSync(s.mount)[0]);
  const capture=fs.readFileSync(path.join(folder,'capture.bvr'));
  assert.equal(capture.length,result.bytes);
  assert.equal(scan(capture).records.filter(r=>r.type===1).length,6);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder,'manifest.json'))).complete,true);
});

test('an empty, interrupted or corrupt stream never reports successful video',async t=>{
  const {recordTest}=require('../check/capture');
  for(const cause of ['no-video','not-park','cancelled','receiver-exited','usb-changed','no-frames']){
    const s=fixture(t),op=recordTest(s.opts,s.guard,s.journal);
    await until(s.spawned);
    if(cause==='not-park')s.gear('R');
    if(cause==='cancelled')op.cancel();
    if(cause==='receiver-exited')s.child.emit('close',1);
    if(cause==='usb-changed'){s.guard.check=()=>{throw Error('removed')};s.child.stdout.write(packets(0));}
    if(cause==='no-frames')s.child.stdout.write(packets(0).subarray(0,22));
    const result=await op.result;
    assert.equal(result.code,cause);
    assert.equal(s.released(),1);
    assert.ok(!fs.readdirSync(s.mount).some(f=>!f.endsWith('.partial')));
  }
});

test('wrong architecture, stale drive or a missing Park sample cannot start capture',async t=>{
  const {recordTest,receiver}=require('../check/capture');
  assert.throws(()=>receiver({platform:'linux',arch:'arm64'}),/x86-64/);
  const s=fixture(t);
  assert.equal((await recordTest(s.opts,{mount:'other'},s.journal).result).code,'usb-changed');
  s.opts.profile=()=>({});
  assert.equal((await recordTest(s.opts,s.guard,s.journal).result).code,'unknown-profile');
  assert.equal(s.spawned(),0);
});

test('the menu requires a verified write and another tap before a recording, and Stop logs the interruption',async t=>{
  const s=fixture(t),w=new Wizard(s.journal,s.opts);
  for(const action of ['VEHICLE','CAMERA','VIEW','YES','RECORD'])await w.press(action);
  assert.equal(s.spawned(),0);
  assert.ok(w.actions().includes('WRITE'));
  await w.press('WRITE');
  assert.equal(s.spawned(),0);
  assert.ok(w.actions().includes('RECORD'));
  const pending=w.press('RECORD');
  await until(s.spawned);
  await w.press('ISSUE');
  await pending;
  assert.ok(s.child.stopped);
  assert.ok(s.events.some(([k,v])=>k==='record' && v==='cancelled'));
  assert.ok(s.events.some(([k,v])=>k==='other-apps' && v==='lost-after-record'));
});

test('a gear change while the destination is being prepared prevents any launch',async t=>{
  const {recordTest}=require('../check/capture'),s=fixture(t);
  s.guard.check=()=>{ if(s.events.some(([k])=>k==='record-gear'))s.gear('R') };
  const r=await recordTest(s.opts,s.guard,s.journal).result;
  assert.equal(r.code,'not-park');
  assert.equal(s.spawned(),0);
});

test('a different USB or absent x86 tool prevents the menu from offering capture',async t=>{
  const s=fixture(t);
  s.opts.receiver=()=>{throw Object.assign(Error(),{reason:'requires-x86-64'})};
  const w=new Wizard(s.journal,s.opts);
  for(const action of ['VEHICLE','CAMERA','VIEW','YES','WRITE'])await w.press(action);
  assert.ok(!w.actions().includes('RECORD'));
  assert.ok(s.events.some(([k,v])=>k==='receiver' && v==='requires-x86-64'));
});

test('a separate files-only USB package delivers the pinned executable, without starting any services',t=>{
  const s=fixture(t),exec=require('child_process').execFileSync;
  exec('python3',[path.join(__dirname,'../check/build.py'),s.mount]);
  const zip=path.join(s.mount,fs.readdirSync(s.mount).find(name=>name.endsWith('.zip')));
  const trial=require('../trial.json');
  const n=String(trial.issue).padStart(3,'0');
  const key='bv-id8-'+n+'-sample';
  const prefix='mgu-repo/'+key+'/';
  const bytes=name=>exec('unzip',['-p',zip,prefix+name]);
  const tool=JSON.parse(bytes('catalog.json')).components[0];
  assert.equal(tool.id,key);
  assert.equal(tool.title,'BV-iD8-'+n+'-'+trial.testVersion+' Sample (x86-64)');
  assert.equal(tool.optional,true);
  const tgz=bytes(tool.artifact.url);
  const extract=name=>exec('tar',['-xOzf','-',name],{input:tgz});
  const component=JSON.parse(extract('component.json'));
  assert.deepEqual(component.units,[]);
  assert.deepEqual(component.restart,[]);
  assert.equal(component.activate,undefined);
  const raw=extract('files/receiver');
  assert.equal(raw.readUInt16LE(18),62);
  assert.equal(require('crypto').createHash('sha256').update(raw).digest('hex'),'ac8bdc18c40a5864294193f92e817b4c1e5429c75a8ec335b9a5d9266ac10b80');
});

test('loss of Park kills the receiver before a slow vehicle subscription finishes closing',async t=>{
  const {recordTest}=require('../check/capture'),s=fixture(t);
  const native=s.opts.transport();
  let release;
  s.opts.transport=()=>({async buildProxy(){
    const proxy=await native.buildProxy();
    proxy.shutdown=()=>new Promise(resolve=>{release=resolve});
    return proxy;
  }});
  const op=recordTest(s.opts,s.guard,s.journal);
  await until(s.spawned);
  s.gear('R');
  await new Promise(resolve=>setImmediate(resolve));
  const stopped=s.child.stopped;
  release();
  await op.result;
  assert.equal(stopped,true);
});

test('camera check resumes at the manual result after iDrive closes and restarts the app, without a new read',async t=>{
  const s=fixture(t),rows=[];
  const journal={rows,run:'first',add(event,result){rows.push({event,result,run:this.run,utc:new Date().toISOString()})}};
  const w=new Wizard(journal,s.opts);
  for(const action of ['VEHICLE','CAMERA','VIEW'])await w.press(action);
  w.stop('closed');
  journal.run='second';
  journal.add('launch','start');
  const restarted=new Wizard(journal,s.opts);
  assert.ok(restarted.actions().includes('RESUME'));
  await restarted.press('RESUME');
  assert.deepEqual(restarted.actions(),['YES','NO']);
  assert.equal(s.released(),1);
  await restarted.press('ISSUE');
  journal.run='third';
  const afterIssue=new Wizard(journal,s.opts);
  assert.ok(!afterIssue.actions().includes('RESUME'));
});
