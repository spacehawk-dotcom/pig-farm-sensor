import {admin} from './lib/device-admin.mjs';
import {access,enabled,origin,session} from './lib/device-access.mjs';
import {deviceApprovalPaused} from './lib/farm-policy.mjs';

export const config={rateLimit:{action:'rate_limit',aggregateBy:['ip'],windowSize:60,windowLimit:90}};
export default async function handler(request){
  const headers=new Headers({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
  const reply=(body,status=200)=>Response.json(body,{status,headers});
  try{
    if(process.env.SUNGAM_DEVICE_MODE==='off')return reply({},503);
    const enforce=enabled();
    if(request.method!=='POST'||new URL(request.url).origin!==origin||request.headers.get('origin')!==origin||
       request.headers.get('content-type')!=='application/json')return reply({},403);
    const bearer=/^Bearer ([^\s]+)$/.exec(request.headers.get('authorization')||'');
    if(!bearer)return reply({},401);
    const text=await request.text();
    if(text.length>2048)return reply({},413);
    const body=JSON.parse(text);
    if(deviceApprovalPaused&&['request','restore'].includes(body?.action))return reply({},409);
    const {verify,db,mirror}=admin();
    const identity=await verify(bearer[1]).catch(()=>null);
    if(identity?.firebase?.sign_in_provider!=='anonymous')return reply({},401);
    const result=await access({uid:identity.uid,body,db,cookie:session(request),
      mirror:enforce?mirror:null});
    const {setCookie,...data}=result;
    if(setCookie)headers.set('Set-Cookie',setCookie);
    return reply({...data,enforce});
  }catch(e){
    return reply({},[400,403,404,409].includes(e.status)?e.status:e instanceof SyntaxError?400:503);
  }
}
