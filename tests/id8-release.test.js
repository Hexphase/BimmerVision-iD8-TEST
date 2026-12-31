'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync: exec} = require('node:child_process');
const sha = data => require('node:crypto').createHash('sha256').update(data).digest('hex');

function project(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-release-')));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  for (const folder of ['check','idrive']) {
    fs.cpSync(path.join(__dirname,'..',folder),path.join(tmp,folder),{recursive:true});
  }
  return tmp;
}
function build(tmp,issue,testVersion) {
  fs.writeFileSync(path.join(tmp,'trial.json'),JSON.stringify({issue,testVersion}));
  const out = path.join(tmp,issue+'-'+testVersion);
  exec('python3',['check/build.py',out],{cwd:tmp,stdio:'pipe'});
  return out;
}

test('issue 17 tests 1 and 2 update one tile, another issue gets a different tile',t=>{
  const dir=project(t);
  function verify(issue,version,label,id) {
    const out=build(dir,issue,version);
    const file=name=>fs.readFileSync(path.join(out,name));
    const local=JSON.parse(file('catalog.json'));
    assert.equal(local.schema,2);
    assert.deepEqual(local.components.map(c=>c.id),[id]);
    assert.equal(local.components[0].title,label);
    assert.deepEqual(local.components[0].requires,{});
    const zip=path.join(out,label+'-USB.zip');
    const contents=exec('unzip',['-Z1',zip]).toString().trim().split('\n');
    assert.equal(contents.filter(f=>f.endsWith('.tgz')).length,1);
    assert.ok(contents.every(f=>f==='READ-ME-FIRST.txt'||f.startsWith('mgu-repo/'+id+'/')));
    const guide=exec('unzip',['-p',zip,'READ-ME-FIRST.txt']).toString();
    assert.ok(guide.includes(label) && guide.includes('mgu-repo/'+id+'/catalog.json'));
    assert.equal(guide,file('READ-ME-FIRST.txt').toString());
    for(const c of local.components) {
      assert.equal(c.version,'0.'+issue+'.'+version);
      const a=c.artifact, data=file(a.name);
      assert.equal(a.url,a.name);
      assert.equal(data.length,a.size);
      assert.equal(sha(data),a.sha256);
      const usb=name=>exec('unzip',['-p',zip,'mgu-repo/'+c.id+'/'+name]);
      assert.deepEqual(usb(a.name),data);
      assert.deepEqual(JSON.parse(usb('catalog.json')).components,[c]);
      if (c.icon) {
        assert.equal(sha(file(c.icon)),c.iconSha256);
        assert.deepEqual(usb(c.icon),file(c.icon));
      }
    }
    const app=local.components[0];
    const extract=name=>exec('tar',['-xOzf',path.join(out,app.artifact.name),'package/'+name]);
    const rhmi=JSON.parse(extract('rhmiData/application.json')).application;
    for(const lang of ['en_US','en_GB']) {
      assert.equal(JSON.parse(extract('rhmiData/variantGroups/Common/texts/'+lang+'.json')).SID_TITLE,label);
    }
    assert.equal(rhmi.version,app.version);
    assert.equal(rhmi.name,id);
    return [rhmi.uuid,rhmi.entryPoints[0].uuid];
  }
  const tile=verify(17,1,'BV-iD8-017-1','bv-id8-017');
  assert.deepEqual(verify(17,2,'BV-iD8-017-2','bv-id8-017'),tile);
  assert.notDeepEqual(verify(8,1,'BV-iD8-008-1','bv-id8-008'),tile);
});

test('reject invalid issue numbers and test revisions before writing a package',t=>{
  const dir=project(t);
  for(const [id,rev] of [[0,1],[17,0],['017',1],[17,1.2],[true,1],[17,-1]]) {
    assert.throws(()=>build(dir,id,rev),/positive integer/);
  }
});

test('GitHub branch, USB and HTTPS offer exactly one self-contained app',t=>{
  const dir=project(t);
  fs.writeFileSync(path.join(dir,'trial.json'),JSON.stringify({issue:17,testVersion:2}));
  exec('python3',['check/build.py'],{cwd:dir});
  const json=rel=>JSON.parse(fs.readFileSync(path.join(dir,rel)));
  const list=json('mgu-repo.json').components;
  assert.equal(list.length,1);
  const [app]=list;
  const [published]=json('install/catalog.json').components;
  assert.equal(app.title,'BV-iD8-017-2');
  assert.equal(app.kind,'app');
  assert.deepEqual(app.requires,{});
  const own=json(app.path+'/'+app.manifest);
  assert.equal(own.id,published.id);
  assert.equal(own.version,published.version);
  assert.equal(own.title,published.title);
  exec(process.execPath,[app.build.node],{cwd:dir});
  const original=path.join(dir,'install',published.artifact.name);
  assert.deepEqual(fs.readFileSync(path.join(dir,app.build.output)),fs.readFileSync(original));
  fs.appendFileSync(original,'damage');
  assert.throws(()=>exec(process.execPath,[app.build.node],{cwd:dir,stdio:'pipe'}),/checksum mismatch/);
});

test('the packaged entry reaches focus and keeps the launch marker on an older Node runtime',t=>{
  const dir=project(t), out=build(dir,17,2);
  const run=process.env.ID8_NODE || process.execPath;
  exec('tar',['-xzf',path.join(out,'bv-id8-017@0.17.2.tgz'),'-C',dir]);
  for(const folder of ['usb','data','package/node_modules/oap-sdk'])
    fs.mkdirSync(path.join(dir,folder),{recursive:true});
  // Synthetic manager only. No SDK, vehicle services, camera or removable media.
  fs.writeFileSync(path.join(dir,'package/node_modules/oap-sdk/index.js'),`
    const Emitter=require('events'),assert=require('assert');
    const uuid=require('../../rhmiData/application.json').application.entryPoints[0].uuid;
    const settings=require('../../config/base.json'),rows={};
    let shown=false,enabled=false,ready=false;
    class OnlineApp extends Emitter {
      constructor(){
        super();
        this.startReason='ENTRY_POINT';
        if(!settings.rhmiLoadingEnabled)return;
        this.rhmiApplication={
          getByName(name){
            if(!rows[name])rows[name]=Object.assign(new Emitter(),{
              setValue(i,k,v){assert(shown);this.text=v;},
              setProperty(k,v){assert(shown);this.visible=v;}
            });
            return rows[name];
          },
          mapEntryState(id,home){assert.equal(id,uuid);assert.equal(home,rows.HOME);},
          openEntryState(id){assert(enabled&&ready);assert.equal(id,uuid);shown=true;rows.HOME.emit('focus',{focus:true});}
        };
      }
      getEntryPoints(){return settings.entryPointLoadingEnabled ?
        [{getDescription(){return {uuid};},init(){},setAvailability(state){enabled=state==='ENABLED';}}] : [];}
      initialized(){ready=true;}
      start(){this.emit('initialized');}
    }
    module.exports={OnlineApp};
  `);
  exec(run,['-e',`
    Promise.prototype.finally=undefined;
    const log=require('./package/src/log'),Base=log.Journal;
    log.Journal=class extends Base {
      constructor(options){super(Object.assign(options,{media:()=>require('path').resolve('usb')}));}
    };
    require('./package');
  `],{cwd:dir,timeout:10000});
  const files=fs.readdirSync(path.join(dir,'usb'));
  assert.equal(files.length,1);
  const read=file=>fs.readFileSync(path.join(dir,file),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  const rows=read('usb/'+files[0]);
  assert.deepEqual(rows,read('data/id8-check.jsonl'));
  assert.equal(rows[0].event,'launch');
  for(const [event,result] of [['runtime','promise-finally-missing'],['screen','focused'],['open','accepted'],['menu','ready']])
    assert.ok(rows.some(r=>r.event===event && r.result===result),event+' '+result);
  assert.ok(!rows.some(r=>['vehicle','camera','write','sustain'].includes(r.event)));
});

test('a second tester gets a separate MGU listing, tile, USB kit and log namespace',t=>{
  const root=project(t);
  const read=name=>fs.readFileSync(path.join(root,name));
  const json=name=>JSON.parse(read(name));
  const config=(name,issue,testVersion)=>{
    fs.writeFileSync(path.join(root,name),JSON.stringify({issue,testVersion},null,2)+'\n');
  };
  const build=(...args)=>exec('python3',['check/build.py',...args],{cwd:root,stdio:'pipe'});
  config('trial.json',17,2);
  build();
  const first=json('mgu-repo.json').components[0];
  const kit=read('install/BV-iD8-017-2-USB.zip');
  const original=read('install/bv-id8-017@0.17.2.tgz');
  const firstManifest=read('idrive/mgu-app.json');
  fs.mkdirSync(path.join(root,'idrive-018'));
  config('idrive-018/trial.json',18,1);
  build('--issue','18');
  const listings=json('mgu-repo.json').components;
  const apps=json('install/catalog.json').components;
  assert.equal(apps.length,2);
  assert.equal(listings.length,2);
  assert.deepEqual(listings[0],first);
  assert.deepEqual(read('idrive/mgu-app.json'),firstManifest);
  assert.deepEqual(read('install/BV-iD8-017-2-USB.zip'),kit);
  assert.deepEqual(read('install/bv-id8-017@0.17.2.tgz'),original);
  const uuids=new Set(),logging=new Set();
  for(const [index,issue,revision] of [[0,17,2],[1,18,1]]){
    const app=apps[index],listing=listings[index],id='bv-id8-0'+issue,title='BV-iD8-0'+issue+'-'+revision;
    assert.equal(app.kind,'app');
    assert.deepEqual(app.requires,{});
    assert.equal(app.id,id);
    assert.equal(app.title,title);
    assert.equal(app.version,'0.'+issue+'.'+revision);
    assert.equal(listing.id,id);
    assert.equal(listing.title,title);
    assert.ok(!listings.some(other=>other!==listing && other.path===listing.path));
    assert.equal(json(listing.path+'/'+listing.manifest).sha256,app.artifact.sha256);
    exec(process.env.ID8_NODE||process.execPath,[listing.build.node],{cwd:root});
    assert.deepEqual(read(listing.build.output),read('install/'+app.artifact.name));
    const zip='install/'+title+'-USB.zip';
    const usb=name=>exec('unzip',['-p',zip,name],{cwd:root});
    assert.deepEqual(JSON.parse(usb('mgu-repo/'+id+'/catalog.json')).components,[app]);
    assert.deepEqual(usb('mgu-repo/'+id+'/'+app.artifact.name),read('install/'+app.artifact.name));
    assert.ok(usb('READ-ME-FIRST.txt').toString().includes(title));
    const dir=path.join(root,id);
    fs.mkdirSync(dir);
    exec('tar',['-xzf',path.join(root,listing.build.output),'-C',dir]);
    const pkg=path.join(dir,'package');
    const info=require(pkg+'/package.json');
    assert.equal(info.name,id);
    assert.equal(info.displayName,title);
    assert.ok(!logging.has(info.oapAppSettings.loggingId));
    logging.add(info.oapAppSettings.loggingId);
    const rhmi=require(pkg+'/rhmiData/application.json').application;
    for(const uuid of [rhmi.uuid,rhmi.entryPoints[0].uuid,...rhmi.bookmarkUuidPool]){
      assert.ok(!uuids.has(uuid));uuids.add(uuid);
    }
    assert.equal(require(pkg+'/rhmiData/variantGroups/Common/texts/en_GB.json').SID_TITLE,title);
    assert.equal(require(pkg+'/src/identity').title,title);
    const journal=new (require(pkg+'/src/log').Journal)({data:dir,media:()=>dir,show(){}});
    journal.add('launch','start');
    assert.equal(journal.rows[0].build,title);
    assert.equal(journal.export(),true);
    assert.ok(fs.readdirSync(dir).some(s=>s.startsWith(title+'-report-')));
  }
  for(const name of fs.readdirSync(path.join(root,'bv-id8-017/package/src')))
    assert.deepEqual(read('bv-id8-017/package/src/'+name),read('bv-id8-018/package/src/'+name));
  const previous=json('mgu-repo.json');
  build();
  assert.deepEqual(json('mgu-repo.json'),previous);
  assert.deepEqual(json('install/catalog.json').components,apps);
  config('idrive-018/trial.json',18,2);
  build('--issue','18');
  const after=json('install/catalog.json').components;
  assert.equal(after.length,2);
  assert.deepEqual(after[0],apps[0]);
  assert.equal(after[1].id,apps[1].id);
  assert.equal(after[1].title,'BV-iD8-018-2');
  config('idrive-018/trial.json',17,3);
  assert.throws(()=>build('--issue','18'));
  assert.deepEqual(json('install/catalog.json').components,after);
});
