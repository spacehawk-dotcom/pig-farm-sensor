import {permissions,checkSelection,isOwner,clearCamera} from './farm-policy.mjs';
import {createHash,createPublicKey,randomBytes,verify} from 'node:crypto';

export const origin='https://sungamfarm.netlify.app';
export const lifetime=10*60*1000;
const renewalMargin=210000;
const validUid=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const random=()=>randomBytes(32).toString('base64url');
const hash=value=>createHash('sha256').update(value).digest('hex');
function requireThat(value,status=403){
  if(!value) throw Object.assign(Error('Device authorization failed'),{status});
}
export function enabled(){
  const mode=process.env.SUNGAM_DEVICE_MODE;
  requireThat(!mode||['off','enroll','enforce'].includes(mode),503);
  return mode==='enforce';
}
export function session(request){
  const m=/(?:^|;\s*)__Host-sungam=([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{43})(?:;|$)/.exec(request.headers.get('cookie')||'');
  return m?{uid:m[1],digest:hash(m[2])}:null;
}
export function validSession(record,cookie,now=Date.now()){
  return Boolean(cookie && record?.status==='active' && record.until>now &&
    record.sessions?.some(s=>s.digest===cookie.digest && s.expires>now));
}
export async function authorized(db,req,uid){
  const cookie=session(req);
  if(!cookie || (uid!==undefined && cookie.uid!==uid))return false;
  return validSession((await db.doc('sungam_devices/'+cookie.uid).get()).data(),cookie);
}
// Web pages are gated separately from the optional HA and database migration.
export async function pageAccess(db,request,name,uid){
  const grant=await pageGrant(db,request,name,uid);
  return grant?grant.apps:grant;
}
export async function pageGrant(db,request,name,uid){
  const ticket=session(request);
  if(!ticket||(uid!==undefined&&uid!==ticket.uid))return null;
  const record=(await db.doc('sungam_devices/'+ticket.uid).get()).data();
  if(!validSession(record,ticket))return null;
  const pin=record.apps==null&&record.fingerprint?
    (await db.doc('sungam_security/owner').get()).data():null;
  const apps=permissions(record,isOwner(ticket.uid,record,pin));
  const now=Date.now();
  if(!validSession(record,ticket,now))return null;
  if(name!=='admin'&&!apps.includes(name))return false;
  // Only defer a redundant menu check for this exact, freshly verified cookie.
  // Strict database leases still take the signed renewal path on entry.
  return {apps,fresh:!enabled()&&validSession(record,ticket,now+renewalMargin)};
}
function proof(uid,body){
  const {action,nonce,key,signature,label='',target='',fingerprint=''}=body;
  requireThat(['request','login','manage','restore','list','approve','revoke','permissions'].includes(action),400);
  requireThat(typeof nonce==='string' && /^[\w-]{43}$/.test(nonce) &&
    typeof key==='string' && /^[\w-]{122}$/.test(key) &&
    typeof signature==='string' && /^[\w-]{86}$/.test(signature),400);
  requireThat(typeof label==='string' && label.length<=40 && !/[\p{C}]/u.test(label) &&
    (action!=='request'||label.trim().length>0),400);
  if(action==='permissions')requireThat(checkSelection(body.apps),400);
  if(action==='approve'||action==='revoke'||action==='permissions'){
    requireThat(validUid(target)&&target!==uid&&typeof fingerprint==='string'&&/^[a-f0-9]{64}$/.test(fingerprint),400);
  }else requireThat(target==='' && fingerprint==='',400);
  const der=Buffer.from(key,'base64url');
  const data=JSON.stringify(['sungam-v1',origin,uid,nonce,action,key,label,target,fingerprint,...(action==='permissions'?[body.apps]:[])]);
  let ok=false;
  try{
    const pub=createPublicKey({key:der,type:'spki',format:'der'});
    ok=pub.asymmetricKeyDetails?.namedCurve==='prime256v1' &&
       verify('sha256',Buffer.from(data),{key:pub,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url'));
  }catch{}
  requireThat(ok);
  return hash(der);
}
export function mergeLease(previous,next){
  return (previous?.version||0)>=next.version ? previous : next;
}
function deviceSummary(uid,record){
  const {label,status,fingerprint,requested,lastSeen,decided,restored}=record;
  return {uid,label,status,fingerprint,requested,lastSeen,decided,restored,apps:permissions(record)};
}

// Only a fresh proof made by the original browser key can reconnect an
// anonymous Firebase identity. Neither the display name nor a short code
// participates. The owner pin is never transferred. This action cannot
// issue a session: a separate signed login rechecks the destination.
async function restoreDevice({db,tx,ref,uid,current,pin,fingerprint,now}){
  if(current?.status==='active')return {status:'active'};
  requireThat(!current||current.status==='pending');
  requireThat(uid!==pin?.uid&&fingerprint!==pin?.fingerprint);
  const matches=await tx.get(db.collection('sungam_devices').where('fingerprint','==',fingerprint).limit(10));
  const others=matches.docs.filter(d=>d.id!==uid);
  if(!others.length)return {status:current?'pending':'missing'};
  requireThat(matches.docs.length<10&&others.every(d=>d.id!==pin?.uid&&
    d.data().fingerprint===fingerprint&&['active','pending'].includes(d.data().status)));
  const active=others.filter(d=>d.data().status==='active');
  // Conflicting approvals require manual review. A pending request alone
  // remains pending even when its underlying anonymous account changes.
  requireThat(active.length<=1);
  if(!active.length&&current)return {status:'pending'};
  const source=(active[0]||others[0]).data();
  const next={
    fingerprint,label:source.label,requested:source.requested,status:source.status,
    version:Math.max(current?.version||0,source.version||0)+1,
    sessions:[],until:0,restored:now
  };
  for(const field of ['apps','permissionsChanged','decided','lastSeen']){
    if(source[field]!==undefined)next[field]=source[field];
  }
  for(const doc of others){
    const old=doc.data();
    tx.update(doc.ref,{status:'replaced',previousFingerprint:fingerprint,fingerprint:null,
      replaced:now,version:(old.version||0)+1,until:0,sessions:[],...clearCamera});
    if(old.status==='active'&&old.until>now){
      next.retiredLease={uid:doc.id,version:(old.version||0)+1,until:old.until};
    }
  }
  tx.set(ref,next);
  return {status:next.status,retiredLease:next.retiredLease};
}
// Registry, challenges and the pinned owner are inaccessible to client SDKs.
// Every state transition checks current state and consumes its challenge atomically.
export async function access({db,uid,body,mirror,clock=Date.now,cookie}){
  requireThat(validUid(uid) && body && typeof body==='object',400);
  const {action,target}=body, challenge=db.doc('sungam_challenges/'+uid);
  const ref=db.doc('sungam_devices/'+uid);
  // Old clients must not obtain a camera ticket, even with a valid device session.
  requireThat(action!=='watch',410);
  // A menu refresh can reuse the signed session without extending its expiry.
  // This path never issues a session or performs an owner action.
  if(action==='menu'){
    if(enabled()||cookie?.uid!==uid)return {status:'login'};
    return db.runTransaction(async tx=>{
      const record=(await tx.get(ref)).data();
      if(!validSession(record,cookie,clock()+renewalMargin))return {status:'login'};
      const pin=record.apps==null?(await tx.get(db.doc('sungam_security/owner'))).data():null;
      return {status:'active',apps:permissions(record,isOwner(uid,record,pin))};
    });
  }
  if(action==='challenge'){
    const nonce=random();
    await db.runTransaction(async tx=>{
      const existing=(await tx.get(challenge)).data()?.entries||[];
      const now=clock(), entries=existing.filter(item=>item.expires>now).slice(-7);
      entries.push({nonce,expires:now+90000});
      tx.set(challenge,{entries});
    });
    return {nonce,uid};
  }
  const fingerprint=proof(uid,body);
  const result=await db.runTransaction(async tx=>{
    const targetRef=target?db.doc('sungam_devices/'+target):null;
    const refs=[challenge,ref,db.doc('sungam_security/owner')];
    if(targetRef)refs.push(targetRef);
    const snapshots=tx.getAll?await tx.getAll(...refs):await Promise.all(refs.map(r=>tx.get(r)));
    const [challenges,current,pin,other]=snapshots.map(s=>s.data());
    const entries=challenges?.entries||[];
    const now=clock();
    requireThat(entries.some(e=>e.nonce===body.nonce && e.expires>now),409);
    requireThat(!current||current.fingerprint===fingerprint);
    const restored=action==='restore'?
      await restoreDevice({db,tx,ref,uid,current,pin,fingerprint,now}):null;
    tx.set(challenge,{entries:entries.filter(e=>e.nonce!==body.nonce&&e.expires>now)});
    if(restored)return restored;
    if(!current){
      requireThat(action==='request',404);
      tx.set(ref,{label:body.label.trim(),fingerprint,status:'pending',requested:now,version:0,until:0,sessions:[]});
      return {status:'pending',fingerprint,uid,requested:now};
    }
    const owner=isOwner(uid,current,pin);
    const self={status:current.status,label:current.label,uid,fingerprint,owner,apps:permissions(current,owner)};
    if(action==='request' && current.status==='pending' && now-current.requested>=86400000){
      tx.update(ref,{requested:now,label:body.label.trim()});
      return {...self,requested:now};
    }
    if(action==='request')return {...self,requested:current.requested};
    if(action==='login'||action==='manage'){
      if(current.status!=='active' && !(owner&&current.status==='pending'))return {...self,requested:current.requested};
      const token=random(), until=now+lifetime, version=current.version+1;
      const sessions=current.sessions.filter(s=>s.expires>now && s.digest!==cookie?.digest).slice(-7);
      sessions.push({digest:hash(token),expires:until});
      tx.update(ref,{status:'active',sessions,until,version,lastSeen:now});
      return {...self,status:'active',until,token,lease:{uid,until,version},retiredLease:current.retiredLease};
    }
    requireThat(current.status==='active'&&cookie?.uid===uid&&validSession(current,cookie,now));
    requireThat(owner);
    if(action==='list')return self;
    requireThat(other&&other.fingerprint===body.fingerprint&&target!==pin.uid);
    const version=other.version+1;
    if(action==='permissions'){
      requireThat(other.status==='active',409);
      tx.update(targetRef,{apps:body.apps.join(','),permissionsChanged:now,...(!body.apps.includes('cctv')?clearCamera:{})});
      return {status:'saved'};
    }
    if(action==='approve'){
      requireThat(other.status==='pending' && now-other.requested<86400000,409);
      tx.update(targetRef,{status:'active',decided:now,version});
      return {status:'approved',device:deviceSummary(target,{...other,status:'active',decided:now})};
    }
    tx.update(targetRef,{status:'revoked',decided:now,version,sessions:[],until:0,...clearCamera});
    return {status:'revoked',lease:{uid:target,until:0,version}};
  });
  const {lease,token,retiredLease,...data}=result;
  if(mirror&&retiredLease?.until>clock()){
    const cleared=await mirror(retiredLease.uid,{version:retiredLease.version,until:0});
    requireThat(cleared?.version>=retiredLease.version&&cleared.until===0,503);
  }
  if(lease && mirror){
    const actual=await mirror(lease.uid,{until:lease.until,version:lease.version});
    requireThat(actual?.version===lease.version||actual?.version>lease.version&&actual.until>0&&lease.until>0,409);
  }
  // Only the pinned owner's successful signed management login can include
  // a roster. Ordinary logins and embedded session checks never request it.
  if(action==='list'||(action==='manage'&&token&&data.owner&&data.status==='active')){
    const list=await db.collection('sungam_devices').orderBy('requested','desc').get();
    data.devices=list.docs.filter(d=>d.id!==uid&&d.data().status!=='replaced').map(d=>deviceSummary(d.id,d.data()));
  }
  return {...data,...(token?{setCookie:'__Host-sungam='+uid+'.'+token+'; Path=/; Max-Age='+lifetime/1000+'; Secure; HttpOnly; SameSite=Strict'}:{})};
}
