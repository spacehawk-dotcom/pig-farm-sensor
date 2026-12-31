import {enabled,authorized,pageAccess,origin} from './lib/device-access.mjs';
import {deviceApprovalPaused} from './lib/farm-policy.mjs';
import {getApps,initializeApp,cert} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {getAuth} from 'firebase-admin/auth';
import store from './lib/feeder-store.cjs';
import errors from './lib/winch-errors.cjs';
import local from './lib/winch-local.cjs';
function monitorApp(){
  const account=process.env.FEEDER_FIREBASE_SERVICE_ACCOUNT||process.env.WINCH_FIREBASE_SERVICE_ACCOUNT;
  if(!account)throw Object.assign(new Error('Storage not configured'),{status:503});
  const credentials=errors.serviceAccountConfig(account);
  if(credentials.project_id!=='sungamfarm')throw Object.assign(new Error('Project mismatch'),{status:503});
  return getApps().find(a=>a.name==='feeder-monitor')||initializeApp({projectId:'sungamfarm',credential:cert(credentials)},'feeder-monitor');
}
const database=()=>getFirestore(monitorApp());
export default async function(request){
  const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  try{
    if(request.method==='GET'){
      if(new URL(request.url).origin!==origin||(!deviceApprovalPaused&&!await pageAccess(database(),request,'feeders')))return json({error:'승인된 기기만 조회할 수 있습니다.'},403);
      const bearer=/^Bearer ([^\s]+)$/.exec(request.headers.get('authorization')||'');
      if(!bearer)return json({error:'농장 로그인이 필요합니다.'},401);
      const auth=getAuth(monitorApp());
      const identity=await auth.verifyIdToken(bearer[1]).catch(()=>null);
      if(!identity)return json({error:'로그인을 다시 확인하세요.'},401);
      if(!deviceApprovalPaused&&enabled()?!(await authorized(database(),request,identity.uid)):
         process.env.SUNGAM_REQUIRE_ROLES==='true'&&!['operator','viewer'].includes(identity.sungamRole))
        return json({error:'승인된 기기만 조회할 수 있습니다.'},403);
      const params=new URL(request.url).searchParams,action=params.get('action');
      if(action==='history')return json(await store.readHistory(database(),{
        deviceId:params.get('deviceId'),sowId:params.get('sowId'),sessionId:params.get('sessionId'),cursor:params.get('cursor')
      }));
      if(action)return json({error:'Invalid action'},400);
      return json(await store.readReport(database()));
    }
    if(request.method!=='POST')return json({error:'Method not allowed'},405);
    if(!local.authenticated(request.headers.get('x-ha-bridge')))return json({error:'Unauthorized'},401);
    const text=await request.text();if(text.length>65536)return json({error:'Report too large'},413);
    return json(await store.acceptReport(database(),JSON.parse(text)));
  }catch(error){const status=error instanceof SyntaxError?400:error.status||503;return json({error:status===409?'입실 모돈이 변경되었습니다. 카드를 다시 열어 주세요.':status===400?'Invalid report':'급이기 전달 서버 연결을 확인하세요.'},status);}
}
