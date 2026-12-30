import {admin} from './lib/device-admin.mjs';
import {origin} from './lib/device-access.mjs';
import {inspectCamera} from './lib/farm-policy.mjs';

export const config={rateLimit:{action:'rate_limit',aggregateBy:['ip'],windowSize:60,windowLimit:90}};
export default async function check(request){
  const result=(data,status)=>Response.json(data,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
  try{
    if(process.env.SUNGAM_DEVICE_MODE==='off'||new URL(request.url).origin!==origin||
       request.method!=='POST'||request.headers.has('origin')||request.headers.get('content-type')!=='application/json')
      return result({},403);
    const payload=await request.text();
    if(payload.length>256)return result({},400);
    const {action,code}=JSON.parse(payload);
    const grant=await inspectCamera(admin().db,action,code);
    return grant?result(grant,200):result({},403);
  }catch{return result({},503)}
}
