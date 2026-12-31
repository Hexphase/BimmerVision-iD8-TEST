'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const io = require('../recorder/files/io'), usb = require('../recorder/files/usb');
const rtp = require('../recorder/files/rtp'), archive = require('../recorder/files/archive');
const {media} = require('./log');
const {title,toolId} = require('./identity');
const {sampleGear} = require('./checks');
const MiB = 1024*1024;
const MAX = 256*MiB;
const DURATION = 30000;
const flags = fs.constants;
const now = () => { const t=process.hrtime(); return t[0]*1000000 + Math.floor(t[1]/1000); };
const hash = () => crypto.createHash('sha256');
const fail = code => { throw Object.assign(Error(code), {reason:code}); };
const unique = () => crypto.randomBytes(12).toString('hex');

function drive() {
  const mount=media();
  if (!mount) fail('no-usb');
  return usb.verify(mount,{remount:false});
}
function receiver(runtime) {
  runtime = runtime || process;
  if (runtime.arch !== 'x64' || runtime.platform !== 'linux') fail('requires-x86-64');
  const file = '/var/opt/'+toolId+'/current/receiver';
  try {
    const s = fs.lstatSync(file);
    if (!s.isFile() || s.size !== 7536 || s.uid !== 0 || (s.mode & 0o022) || !(s.mode & 0o001)) fail('invalid-tool');
    if (hash().update(fs.readFileSync(file)).digest('hex') !==
        'ac8bdc18c40a5864294193f92e817b4c1e5429c75a8ec335b9a5d9266ac10b80') fail('invalid-tool');
  } catch (e) { if (e.reason) throw e; fail('tool-unavailable'); }
  return file;
}
async function check(guard, fd) {
  try { await guard.check(fd); } catch (_) { fail('usb-changed'); }
}
async function ensureSpace(o,guard,bytes) {
  const info = await (o.space || usb.space)(guard.mount);
  if (!info || !Number.isFinite(info.free)) fail('space-unknown');
  if (info.free < bytes + 64*MiB) fail('low-space');
  await check(guard);
}
async function create(guard,file) {
  await check(guard);
  const fd = await io.open(file,flags.O_RDWR|flags.O_CREAT|flags.O_EXCL|flags.O_NOFOLLOW,0o600);
  try { await check(guard,fd); return fd; }
  catch (e) { await io.close(fd); throw e; }
}
async function verify(guard,fd,size,expected,alive) {
  await check(guard,fd);
  await io.fsync(fd);
  const actual = hash();
  for(let offset=0; offset<size; offset+=MiB) {
    if (alive) alive();
    await check(guard,fd);
    const data = await io.readAt(fd,Math.min(size-offset,MiB),offset);
    actual.update(data);
  }
  await check(guard,fd);
  if ((await io.fstat(fd)).size !== size || actual.digest('hex') !== expected.digest('hex')) fail('readback-failed');
}
function operation(fn) {
  let cancel = false;
  const state = {abort:null, alive(){if(cancel) fail('cancelled');}};
  const result = fn(state).catch(e => ({code:e.reason || 'io-error'}));
  return {result,cancel(){cancel=true;if(state.abort)state.abort();}};
}
function writeTest(o) {
  return operation(async state => {
    const guard = (o.drive || drive)();
    const file = path.join(guard.mount,'.bv-id8-' + unique() + '.tmp');
    const bytes = 8*MiB;
    await ensureSpace(o,guard,bytes);
    state.alive();
    const fd = await create(guard,file);
    let identity;
    try {
      identity = await io.fstat(fd);
      const digest=hash(), start=now();
      for(let i=0;i<8;i++) {
        state.alive();
        const buf = crypto.randomBytes(MiB);
        digest.update(buf);
        await check(guard,fd);
        await io.writeAll(fd,buf);
      }
      await io.fsync(fd);
      const ms = Math.ceil((now()-start)/1000);
      await verify(guard,fd,bytes,digest,state.alive);
      state.alive();
      return {code:'verified',bytes,ms,guard};
    } finally {
      await io.close(fd);
      await check(guard);
      const s = await io.lstat(file);
      if (!identity || !s.isFile() || s.ino !== identity.ino || s.dev !== identity.dev) fail('usb-changed');
      await io.unlink(file);
    }
  });
}

// Only receives existing AVB traffic. No camera request, mode switch or retry.
function receive(o,guard,fd,file,monitor,state,log) {
  const duration=Math.min(DURATION,o.duration || DURATION);
  const started=now(), deadline=started+duration*1000;
  const stats={bytes:16,frames:0,packets:0,sources:0,spanMs:0,startUs:started,endUs:started};
  const sources=new Set(), digest=hash(), header=archive.header();
  let first=null, batch, last=null;
  const units=new rtp.AccessUnits(unit=>{
    if (first === null) first=unit.atUs;
    last=unit.atUs;
    stats.frames++;
    if(sources.size<8) sources.add(unit.ssrc);
  },null,{metadataOnly:true});
  const camp=new rtp.Camp((packet,at)=>{
    const p=rtp.parsePacket(packet);
    units.push(p,at);
    const rec=archive.record(1,at,packet);
    if (stats.bytes+rec.length>MAX) fail('size-limit');
    batch.push(rec);
    stats.bytes+=rec.length;
    stats.packets++;
    stats.endUs=at;
  });
  let headerPending=true;
  return new Promise(resolve=>{
    let child, stopped=false, closed=false, timeout, interval, kill, killDeadline;
    let writing=Promise.resolve(), writeError;
    let confirmExit;
    const exited=new Promise(r=>{confirmExit=r;});
    async function finish(reason) {
      if(stopped) return;
      stopped=true;
      clearTimeout(timeout);clearInterval(interval);
      monitor.finish();
      if(child && !closed) {
        child.stdout.pause();
        try { child.kill('SIGTERM'); } catch (_) {}
        kill=setTimeout(()=>{ if(!closed)try{child.kill('SIGKILL');}catch(_){} },600);
        killDeadline=setTimeout(()=>confirmExit(false),2000);
      } else confirmExit(true);
      const gone=await exited;
      clearTimeout(kill);clearTimeout(killDeadline);
      await writing;
      const gear=await monitor.result;
      stats.sources=sources.size;
      stats.spanMs=first===null ? 0 : Math.floor((last-first)/1000);
      let code=!gone ? 'receiver-stop-failed' : gear!=='complete' ? gear : writeError || reason;
      if(code==='elapsed') {
        code=!stats.packets ? 'no-video' : !stats.frames ? 'no-frames' :
          stats.frames<2 || stats.spanMs < duration*0.5 ? 'short-stream' : 'captured';
      }
      resolve({code,stats,digest});
    }
    state.abort=()=>finish('cancelled');
    monitor.ended.then(code=>finish(code));
    try {
      child=(o.spawn || cp.spawn)(file,[],{stdio:['ignore','pipe','ignore']});
      child.on('error',()=>{ if(!child.pid){closed=true;confirmExit(true);} finish('receiver-error'); });
      child.once('close',()=>{closed=true;confirmExit(true);finish('receiver-exited');});
      child.stdout.on('error',()=>finish('receiver-error'));
      child.stdout.on('data',chunk=>{
        if(stopped)return;
        const at=now();
        if(!monitor.parked())return finish('park-stale');
        if(at>=deadline)return finish('elapsed');
        child.stdout.pause();
        try {
          batch=[];
          if(headerPending){batch.push(header);headerPending=false;}
          camp.push(chunk,at);
          const buffer=Buffer.concat(batch);
          writing=writing.then(async()=>{
            await check(guard,fd);
            await io.writeAll(fd,buffer);
            digest.update(buffer);
            if(!stopped)child.stdout.resume();
          }).catch(e=>{writeError=e.reason || 'write-failed';finish(writeError);});
        } catch(e) { finish(e.reason || 'invalid-stream'); }
      });
      timeout=setTimeout(()=>finish('elapsed'),duration);
      interval=setInterval(()=>{
        if(!stats.frames && now()-started>6000000) return finish(stats.packets?'no-frames':'no-video');
        if(last!==null && now()-last>3500000)return finish('stream-lost');
        check(guard).catch(()=>finish('usb-changed'));
        if(o.progress) o.progress(Math.ceil(Math.max(0,deadline-now())/1000),stats.frames);
      },1000);
      log.add('receiver','started');
    } catch (_) {finish('receiver-error');}
  });
}
function recordTest(o,previous,log) {
  return operation(async state=>{
    const guard=(o.drive || drive)();
    if (!previous || guard.mount !== previous.mount || previous.identity!==guard.identity) fail('usb-changed');
    await check(previous);
    const file=(o.receiver || receiver)();
    await ensureSpace(o,guard,MAX);
    state.alive();
    let ready;
    const park=new Promise(r=>{ready=r;});
    const monitor=sampleGear(o,()=>ready('park'));
    state.abort=monitor.cancel;
    let fd,folder;
    try {
      const status=await Promise.race([park,monitor.result]);
      if(status!=='park')fail(status);
      log.add('record-gear','park');
      const name=title+'-clip-'+unique();
      folder=path.join(guard.mount,name+'.partial');
      await check(guard);
      state.alive();
      await io.mkdir(folder,0o700);
      await io.safePath(folder,'directory');
      fd=await create(guard,path.join(folder,'capture.bvr'));
      state.alive();
      if (!monitor.parked()) fail(await monitor.ended);
      const iso=new Date().toISOString();
      const result=await receive(o,guard,fd,file,monitor,state,log);

      const stats=result.stats;
      log.add('video',stats.frames+' frames / '+stats.sources+' streams / '+stats.spanMs+' ms');
      if(result.code!=='captured')fail(result.code);
      state.alive();
      log.add('readback','start');
      await verify(guard,fd,stats.bytes,result.digest,state.alive);
      const identity=await io.fstat(fd);
      await io.close(fd);fd=null;
      const saved=await io.safePath(path.join(folder,'capture.bvr'),'file');
      if(saved.dev!==identity.dev || saved.ino!==identity.ino)fail('usb-changed');
      await check(guard);
      state.alive();
      const manifest={schemaVersion:1,format:'bvr1',id:name,startedAt:iso,complete:true,
        startMonotonicUs:stats.startUs,endMonotonicUs:stats.endUs,durationSeconds:(stats.endUs-stats.startUs)/1e6,
        packets:stats.packets,bytes:stats.bytes,frames:stats.frames,sources:stats.sources,cameraMapping:'unverified'};
      await io.atomicJSON(path.join(folder,'manifest.json'),manifest);
      await check(guard);
      state.alive();
      await io.rename(folder,path.join(guard.mount,name));
      await io.syncDir(guard.mount);
      log.add('readback',stats.bytes+' bytes verified');
      return Object.assign({code:'verified'},stats);
    } finally {
      monitor.cancel();
      await monitor.result;
      if(fd!=null)await io.close(fd);
    }
  });
}
module.exports={receiver,writeTest,recordTest};
