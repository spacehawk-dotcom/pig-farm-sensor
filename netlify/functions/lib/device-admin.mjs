import {getApps,initializeApp,cert} from 'firebase-admin/app';
import {initializeFirestore} from 'firebase-admin/firestore';
import errors from './winch-errors.cjs';
import {mergeLease,enabled} from './device-access.mjs';

let services;
export function admin(){
  if(services)return services;
  // During pre-registration use the existing server-only Firestore identity.
  // A separate service account is required for strict access and RTDB.
  const account=process.env.DEVICE_FIREBASE_SERVICE_ACCOUNT||(!enabled()&&
    (process.env.FEEDER_FIREBASE_SERVICE_ACCOUNT||process.env.WINCH_FIREBASE_SERVICE_ACCOUNT));
  const credentials=errors.serviceAccountConfig(account);
  if(credentials.project_id!=='sungamfarm')throw Error('Invalid project');
  const app=getApps().find(a=>a.name==='farm-devices')||initializeApp({
    projectId:'sungamfarm',credential:cert(credentials),
    databaseURL:'https://sungamfarm-default-rtdb.firebaseio.com'
  },'farm-devices');
  // Page checks need only Firestore. Keep the Auth and RTDB modules off
  // that startup path and reuse connections, never authorization results.
  services={
    db:initializeFirestore(app,{preferRest:true}),
    async verify(token){
      const {getAuth}=await import('firebase-admin/auth');
      return getAuth(app).verifyIdToken(token);
    },
    async mirror(uid,lease){
      const {getDatabase}=await import('firebase-admin/database');
      const ref=getDatabase(app).ref('sungam_device_leases/'+uid);
      const result=await ref.transaction(current=>mergeLease(current,lease));
      return result.snapshot.val();
    }
  };
  return services;
}
