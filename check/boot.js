'use strict';
// This is the package entry. A manager may require it from its own launcher.
const {title}=require('./identity');
console.log('BV_ID8_CHECK '+title+' boot');
const {Journal, errorTag}=require('./log');
const journal=new Journal({batch:true});
journal.add('launch','start');
function failed(error) {
  journal.add('boot',errorTag(error));
  journal.flush();
  process.exitCode=1;
}
try {
  const {start}=require('./app');
  start({journal,launched:true}).then(control=>{
    process.once('SIGTERM',control.close);
    process.once('SIGINT',control.close);
  },failed);
} catch (error) {failed(error);}
