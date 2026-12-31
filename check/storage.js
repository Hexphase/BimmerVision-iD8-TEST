'use strict';
// User-triggered, bounded test of one writable USB drive. No video or vehicle access.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const promisify = require('util').promisify;
const {media} = require('./log');
const io = {};
for (const key of ['open','close','write','read','fstat','fsync','lstat','unlink']) io[key]=promisify(fs[key]);
const MiB=1024*1024;
const fail=reason=>{throw Object.assign(Error(reason),{reason});};
const clock=()=>{const t=process.hrtime();return t[0]*1000+Math.floor(t[1]/1e6);};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function drive() {
  const mount=media();
  if (!mount) fail('no-usb');
  const root=fs.statSync(mount);
  return {mount,check:async fd=>{
    if (media()!==mount) fail('usb-changed');
    const current=fs.statSync(mount);
    if (current.dev!==root.dev || current.ino!==root.ino ||
        (fd!=null && (await io.fstat(fd)).dev!==root.dev)) fail('usb-changed');
  }};
}
async function space(mount) {
  const df=promisify(require('child_process').execFile);
  const r=await df('/bin/df',['-Pk',mount],{timeout:2000,maxBuffer:16384});
  const fields=r.stdout.trim().split('\n').pop().trim().split(/\s+/);
  return {free:Number(fields[3])*1024};
}
async function transfer(fd,buf,pos,write) {
  let offset=0;
  while(offset<buf.length) {
    const result=await (write ? io.write : io.read)(fd,buf,offset,buf.length-offset,pos+offset);
    const n=typeof result==='number' ? result : (write ? result.bytesWritten : result.bytesRead);
    if (!n) fail(write ? 'short-write' : 'short-read');
    offset+=n;
  }
}
function writeTest(options, previous) {
  const o=options||{}, now=o.clock||clock;
  let cancelled=false;
  function alive(){if(cancelled)fail('cancelled');}
  async function run() {
    const current=(o.drive||drive)();
    if (previous && current.mount!==previous.mount) fail('usb-changed');
    const guard=previous||current;
    async function check(fd) {
      try {await guard.check(fd);} catch (_) {fail('usb-changed');}
    }
    await check();
    let info;
    try {info=await (o.space||space)(guard.mount);} catch (_) {fail('space-unknown');}
    const limit=previous ? 60 : 8;
    if (!info || !Number.isFinite(info.free)) fail('space-unknown');
    if (info.free<(limit+64)*MiB) fail('low-space');
    await check();
    alive();
    const file=path.join(guard.mount,'.bv-id8-'+crypto.randomBytes(12).toString('hex')+'.tmp');
    const flags=fs.constants;
    const fd=await io.open(file,flags.O_RDWR|flags.O_NOFOLLOW|flags.O_CREAT|flags.O_EXCL,0o600);
    let identity;
    try {
      identity=await io.fstat(fd);
      if (!identity.isFile() || identity.nlink!==1) fail('invalid-file');
      const expected=crypto.createHash('sha256'),actual=crypto.createHash('sha256');
      const start=now();
      let bytes=0;
      // At most two MiB per second, for at most 30 seconds. Never catch up in a burst.
      while (bytes<limit*MiB) {
        alive();
        await check(fd);
        const before=now();
        if (previous && before-start>=30000) break;
        const block=crypto.randomBytes(MiB);
        expected.update(block);
        await transfer(fd,block,bytes,true);
        bytes+=block.length;
        if (previous) {
          if (bytes%(2*MiB)===0 && o.progress) o.progress(Math.max(1,Math.ceil((30000-now()+start)/1000)),bytes);
          alive();
          const delay=Math.min(before+500,start+30000)-now();
          if(delay>0) await (o.sleep||sleep)(delay);
        }
      }
      alive();
      await check(fd);
      await io.fsync(fd);
      const ms=now()-start;
      if (previous && o.progress) o.progress(0,bytes);
      if (!bytes || (await io.fstat(fd)).size!==bytes) fail('size-mismatch');
      const read=Buffer.alloc(MiB);
      for(let pos=0;pos<bytes;pos+=MiB){
        alive();
        await check(fd);
        await transfer(fd,read,pos,false);
        actual.update(read);
      }
      alive();
      if (actual.digest('hex')!==expected.digest('hex')) fail('readback-failed');
      return {code:'verified',bytes,ms,guard};
    } finally {
      await io.close(fd);
      await check();
      const st=await io.lstat(file);
      if (!identity || !st.isFile() || st.dev!==identity.dev || st.ino!==identity.ino) fail('usb-changed');
      await io.unlink(file);
    }
  }
  const result=run().catch(e=>({code:e.reason || (['EACCES','EPERM','ENOSPC','EROFS'].includes(e.code) ? e.code : 'io-error')}));
  return {result,cancel(){cancelled=true;}};
}
module.exports={writeTest};
