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
  for (const folder of ['check','idrive','recorder']) {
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
    assert.deepEqual(local.components.map(c=>c.id),[id,id+'-sample']);
    assert.equal(local.components[0].title,label);
    assert.equal(local.components[1].optional,true);
    const zip=path.join(out,label+'-USB.zip');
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

test('GitHub branch delivers the same app as USB and HTTPS and leaves the receiver optional',t=>{
  const dir=project(t);
  fs.writeFileSync(path.join(dir,'trial.json'),JSON.stringify({issue:17,testVersion:2}));
  exec('python3',['check/build.py'],{cwd:dir});
  const json=rel=>JSON.parse(fs.readFileSync(path.join(dir,rel)));
  const [app,tool]=json('mgu-repo.json').components;
  const [published,optional]=json('install/catalog.json').components;
  assert.equal(app.title,'BV-iD8-017-2');
  assert.equal(tool.title,optional.title);
  assert.equal(tool.optional,true);
  assert.deepEqual(app.requires,{});
  const own=json(app.path+'/'+app.manifest);
  assert.equal(own.id,published.id);
  assert.equal(own.version,published.version);
  assert.equal(own.title,published.title);
  const manifest=json(tool.path+'/component.json');
  assert.equal(manifest.id,optional.id);
  assert.equal(manifest.version,optional.version);
  assert.deepEqual(manifest.units,[]);
  for(const file of manifest.files) {
    assert.equal(sha(fs.readFileSync(path.join(dir,tool.path,file.from))),file.sha256);
  }
  exec(process.execPath,[app.build.node],{cwd:dir});
  const original=path.join(dir,'install',published.artifact.name);
  assert.deepEqual(fs.readFileSync(path.join(dir,app.build.output)),fs.readFileSync(original));
  fs.appendFileSync(original,'damage');
  assert.throws(()=>exec(process.execPath,[app.build.node],{cwd:dir,stdio:'pipe'}),/checksum mismatch/);
});
