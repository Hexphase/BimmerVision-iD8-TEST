'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os=require('node:os'), path=require('node:path');
const {Wizard}=require('../check/checks');
const {writeTest}=require('../check/storage');

function setup(t) {
  const mount=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'id8-write-')));
  t.after(()=>fs.rmSync(mount,{recursive:true,force:true}));
  const rows=[];
  const journal={rows,run:'first',add(event,result){rows.push({event,result,run:this.run,utc:new Date().toISOString()})}};
  let reads=0;
  const guard={mount,check(){}};
  const options={
    drive:()=>guard,space:async()=>({free:1e9}),exists:()=>true,
    profile:()=>({serviceId:5430,fields:{DataPowerTrain2:{schema:{e:[{n:'statusGearSelectionDrive',e:{P:3}}]}}}}),
    transport:()=>({buildProxy:async()=>({async init(){},async subscribe({onReceive}){reads++;onReceive({statusGearSelectionDrive:'P'})},async shutdown(){}})})
  };
  return {mount,options,journal,guard,reads:()=>reads};
}
test('write test verifies 8 MiB, cleans up and leaves existing files untouched',async t=>{
  const s=setup(t);
  fs.writeFileSync(path.join(s.mount,'existing'),'keep');
  const result=await writeTest(s.options).result;
  assert.equal(result.code,'verified');
  assert.equal(result.bytes,8388608);
  assert.deepEqual(fs.readdirSync(s.mount),['existing']);
  s.options.space=async()=>({free:10});
  assert.equal((await writeTest(s.options).result).code,'low-space');
});
test('30 second write test needs another tap, a verified drive, and never opens the camera or another vehicle session',async t=>{
  const s=setup(t);
  let time=0;
  s.options.clock=()=>time;
  s.options.sleep=async ms=>{time+=ms};
  const w=new Wizard(s.journal,s.options);
  for(const action of ['VEHICLE','CAMERA','VIEW','YES','SUSTAIN'])await w.press(action);
  assert.equal(time,0);
  await w.press('WRITE');
  assert.deepEqual(w.actions(),['SUSTAIN','FINISH']);
  assert.equal(time,0);
  await w.press('SUSTAIN');
  assert.equal(time,30000);
  assert.equal(s.reads(),1);
  assert.equal(w.stage,'sustain');
  assert.deepEqual(w.actions(),['FINISH']);
  assert.ok(s.journal.rows.some(r=>r.event==='sustain' && r.result==='verified'));
  assert.deepEqual(fs.readdirSync(s.mount),[]);
});
test('a replaced drive stops the sustained write before creating a file',async t=>{
  const s=setup(t), second=setup(t);
  const first=await writeTest(s.options).result;
  s.options.drive=()=>second.guard;
  assert.equal((await writeTest(s.options,first.guard).result).code,'usb-changed');
  assert.deepEqual(fs.readdirSync(second.mount),[]);
});
test('cancellation removes the temporary file and does not log success',async t=>{
  const s=setup(t);
  const first=await writeTest(s.options).result;
  s.options.progress=()=>op.cancel();
  const op=writeTest(s.options,first.guard);
  assert.equal((await op.result).code,'cancelled');
  assert.deepEqual(fs.readdirSync(s.mount),[]);
});
test('after a process restart the manual camera result can resume without reading the car again',async t=>{
  const s=setup(t);
  const w=new Wizard(s.journal,s.options);
  for(const action of ['VEHICLE','CAMERA','VIEW'])await w.press(action);
  w.stop('closed');
  s.journal.run='second';
  s.journal.add('launch','start');
  const restarted=new Wizard(s.journal,s.options);
  assert.ok(restarted.actions().includes('RESUME'));
  await restarted.press('RESUME');
  assert.deepEqual(restarted.actions(),['YES','NO']);
  assert.equal(s.reads(),1);
  await restarted.press('ISSUE');
  s.journal.run='third';
  const afterIssue=new Wizard(s.journal,s.options);
  assert.ok(!afterIssue.actions().includes('RESUME'));
});
