// Temporary public access to the farm web apps. Set false and redeploy
// to resume the saved device policy. HA and bridge credentials are separate.
export const deviceApprovalPaused=true;
export const publicApps=['index','onepass','report','temp','feed','feeders','memo','pigmom','breeding','env','trace'];
export const haApps=['kunok','winch','facilities','files'];
export const apps=[...publicApps,...haApps,'cctv'];
export function permissions(record,owner=false){
  if(owner)return [...apps];
  if(typeof record?.apps==='string')return apps.filter(k=>record.apps.split(',').includes(k));
  if(record?.apps!=null)return [];
  return [...publicApps];
}
export function checkSelection(value){
  return Array.isArray(value)&&value.length<=apps.length&&value.every(k=>apps.includes(k))&&new Set(value).size===value.length;
}
export function isOwner(uid,record,pin){
  return Boolean(record?.fingerprint&&pin?.uid===uid&&pin.fingerprint===record.fingerprint);
}
// Clear obsolete viewer fields on removal of the shortcut or device.
export const clearCamera={ticketDigest:null,ticketEnds:0,watchDigest:null,watchEnds:0};
