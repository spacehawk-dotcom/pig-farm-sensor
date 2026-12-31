import {access,session,authorized,origin,mergeLease} from '../netlify/functions/lib/device-access.mjs';
import {webcrypto} from 'node:crypto';
import assert from 'node:assert/strict';

const encode=buf=>Buffer.from(buf).toString('base64url');
export async function checkFlow(db,mirror,observe=async()=>{}){
  let now=Date.now();
  async function client(uid){
    const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    assert.equal(pair.privateKey.extractable,false);
    const key=encode(await webcrypto.subtle.exportKey('spki',pair.publicKey));
    let cookie='';
    const request=()=>new Request(origin,{headers:{cookie}});
    async function send(body){
      const data=await access({body,uid,db,mirror,clock:()=>now,cookie:session(request())});
      if(data.setCookie){
        assert.match(data.setCookie,/; Secure; HttpOnly; SameSite=Strict$/);
        cookie=data.setCookie.split(';')[0];
      }
      return data;
    }
    async function sign(action,{label='',target='',fingerprint='',apps}={}){
      const {nonce}=await send({action:'challenge'});
      const msg=JSON.stringify(['sungam-v1',origin,uid,nonce,action,key,label,target,fingerprint,...(action==='permissions'?[apps]:[])]);
      const signature=encode(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(msg)));
      return {nonce,action,key,label,target,fingerprint,signature,apps};
    }
    return {sign,send,call:async(...args)=>send(await sign(...args)),request};
  }
  const phone=await client('flow-phone'),pc=await client('flow-pc'),different=await client('flow-pc');
  const reg=await phone.sign('request',{label:'관리 스마트폰'});
  const {uid,fingerprint}=await phone.send(reg);
  await assert.rejects(phone.send(reg),{status:409});
  assert.equal((await phone.call('login')).status,'pending');
  await assert.rejects(phone.call('list'),{status:403});
  await db.doc('sungam_security/owner').set({uid,fingerprint:'wrong'});
  assert.equal((await phone.call('login')).status,'pending');
  await db.doc('sungam_security/owner').set({uid,fingerprint});
  const login=await phone.call('login');
  assert.ok(login.owner&&login.status==='active');
  assert.ok(await authorized(db,phone.request(),uid));
  assert.ok(!await authorized(db,phone.request(),'flow-pc'));
  const pending=await pc.call('request',{label:'농장 PC'});
  const target={target:pending.uid,fingerprint:pending.fingerprint};
  await observe('pending');
  const proof=await phone.sign('approve',target);
  await assert.rejects(phone.send({...proof,action:'revoke'}),{status:403});
  await assert.rejects(phone.call('approve',{...target,fingerprint:'0'.repeat(64)}),{status:403});
  assert.equal((await phone.call('list')).devices.find(d=>d.uid===pending.uid).status,'pending');
  await phone.send(proof);
  await observe('approved');
  assert.equal((await pc.call('login')).status,'active');
  await observe('active');
  assert.ok(login.apps.includes('cctv'));
  await assert.rejects(pc.call('watch'),{status:410});
  await assert.rejects(pc.call('permissions',{target:uid,fingerprint,apps:['cctv']}),{status:403});
  await assert.rejects(phone.call('permissions',{...target,apps:['admin']}),{status:400});
  const selection=await phone.sign('permissions',{...target,apps:['index','cctv']});
  await assert.rejects(phone.send({...selection,apps:['winch']}),{status:403});
  await phone.send(selection);
  assert.deepEqual((await pc.call('login')).apps,['index','cctv']);
  await assert.rejects(pc.call('watch'),{status:410});
  await assert.rejects(phone.call('watch'),{status:410});
  await phone.call('permissions',{...target,apps:['index']});
  await assert.rejects(pc.call('watch'),{status:410});
  assert.equal((await db.doc('sungam_devices/flow-pc').get()).data().ticketDigest,null);
  await assert.rejects(different.call('login'),{status:403});
  await assert.rejects(pc.call('list'),{status:403});
  await assert.rejects(pc.call('revoke',{target:uid,fingerprint}),{status:403});
  assert.ok(await authorized(db,pc.request(),pending.uid));
  await phone.call('revoke',target);
  await observe('revoked');
  assert.ok(!await authorized(db,pc.request(),pending.uid));
  assert.equal((await pc.call('login')).status,'revoked');
  await assert.rejects(phone.call('approve',target),{status:409});
  assert.equal(mergeLease({version:3,until:0},{version:2,until:now+1e5}).until,0);
  const old=await phone.sign('login');
  now+=100000;
  await assert.rejects(phone.send(old),{status:409});
  now+=600000;
  await assert.rejects(phone.call('list'),{status:403});
}
