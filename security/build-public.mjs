// Publish only client resources. Never publish the repository, local exports or server files.
import {mkdir,copyFile,readdir,lstat,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {deviceApprovalPaused} from '../netlify/functions/lib/farm-policy.mjs';
const out=resolve('farm-public');
await mkdir(out,{recursive:true});
if(!(await lstat(out)).isDirectory())throw Error('Invalid publication directory');
const scripts=('batch-history batch-live-temperature batch-temperature-chart batch-transfers env-ha-history '+
  'env-ha-temperature env-public-temperature farm-memo-edit farm-app-menu farm-session feed-weights feeder-core feeder-history '+
  'farm-reads feeder-sows feeders gestation-week ha-shared-auth pump-status report-overview simulation-core sow-overview sow-productivity stocking-cohorts '+
  'thermal-core thermal-ui trace-app trace-month trace-source ventilation-cycle-archive ventilation-history-charts '+
  'ventilation-journal ventilation-learning ventilation-save-history ventilation-setting-record ventilation winch-chart winch-panel').split(' ');
const mode=process.env.SUNGAM_DEVICE_MODE||'off';
if(!['off','enroll','enforce'].includes(mode))throw Error('Invalid device mode');
const files=['devices.html','farm-device.js','device-watch.js',...scripts.map(f=>f+'.js'),'farm-pop.css','feeders.css','temp-pop.css','farm-scene.svg'];
for (const entry of await readdir(out,{withFileTypes:true})) {
  if(!entry.isFile() || !files.includes(entry.name) || (await lstat(resolve(out,entry.name))).nlink!==1)
    throw Error('Unexpected file in publication directory');
}
for(const file of files){
  if(!(await lstat(file)).isFile())throw Error('Invalid static file '+file);
  if(file==='devices.html'&&deviceApprovalPaused){
    const html=await readFile(file,'utf8');
    await writeFile(resolve(out,file),html.replace('<html lang="ko">','<html lang="ko" data-approval-paused="true">'));
  }else await copyFile(file,resolve(out,file));
}
console.log('Published client files:',files.length,'Device mode:',mode,'Approval paused:',deviceApprovalPaused);
