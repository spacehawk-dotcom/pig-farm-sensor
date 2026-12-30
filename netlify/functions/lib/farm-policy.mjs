import {createHash,randomBytes} from 'node:crypto';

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
export const digest=secret=>createHash('sha256').update(secret).digest('hex');
export const secret=()=>randomBytes(32).toString('base64url');
export const clearCamera={ticketDigest:null,ticketEnds:0,watchDigest:null,watchEnds:0};
export function issueCamera(now){
  const ticket=secret();
  return {ticket,fields:{ticketDigest:digest(ticket),ticketEnds:now+45000}};
}
// The browser exchanges a single-use code with the private viewer. The viewer
// keeps the resulting grant in memory. No HA token or picture reaches Netlify.
export async function inspectCamera(db,mode,code,clock=Date.now){
  if(!['exchange','check'].includes(mode)||typeof code!=='string'||!/^[\w-]{43}$/.test(code))return null;
  const exchange=mode==='exchange';
  const field=exchange?'ticketDigest':'watchDigest';
  const hash=digest(code);
  const query=db.collection('sungam_devices').where(field,'==',hash).limit(1);
  return db.runTransaction(async tx=>{
    // The query itself participates in the transaction. No duplicate get by ID.
    const [hit]=(await tx.get(query)).docs;
    if(!hit)return null;
    const ref=hit.ref,device=hit.data();
    if(!device||device.status!=='active'||device[field]!==hash)return null;
    // An explicit grant is sufficient. Implicit owner access always checks the pin.
    if(!permissions(device).includes('cctv')){
      const pin=(await tx.get(db.doc('sungam_security/owner'))).data();
      if(!isOwner(ref.id,device,pin))return null;
    }
    const now=clock();
    if(!exchange)return device.watchEnds>now?{active:true}:null;
    if(!(device.ticketEnds>now&&device.until>now))return null;
    const grant=secret();
    tx.update(ref,{ticketDigest:null,ticketEnds:0,watchDigest:digest(grant),watchEnds:now+3600000});
    return {grant};
  });
}
