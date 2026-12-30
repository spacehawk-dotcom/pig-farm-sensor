// Reuse the Firebase browser identity already used by the farm. An anonymous
// account alone is not an authorization. Access is decided by server-side rules.
(() => {
  'use strict';
  const sdk = window.firebase;
  const app = sdk.apps.length ? sdk.app() : sdk.initializeApp({
        apiKey:'AIzaSyBlptGu2gTAQKVy_yDomKkNEd_el6c1PL0',
        authDomain:'sungamfarm.firebaseapp.com',projectId:'sungamfarm',
        appId:'1:811107235779:web:ea65a74d09c37ba2136f76'
      });
  if (app.options.projectId !== 'sungamfarm') throw Error('농장 연결 설정을 확인하세요.');
  const auth = app.auth();
  let signingIn;
  async function user() {
    await new Promise((resolve, reject) => {
      const stop = auth.onAuthStateChanged(() => { stop(); resolve(); }, reject);
    });
    if (auth.currentUser) return auth.currentUser;
    if (!signingIn) signingIn = auth.signInAnonymously()
      .then(result => result.user).finally(() => { signingIn = undefined; });
    return signingIn;
  }
  async function request(url, init = {}) {
    const target = new URL(url, location.origin);
    const feeder = target.origin === location.origin && target.pathname === '/.netlify/functions/feeders';
    const farm = 'https://firestore.googleapis.com/v1/projects/sungamfarm/databases/(default)/documents/farms/sungamfarm';
    if (!feeder && !target.href.startsWith(farm+'/') && !target.href.startsWith(farm+':runQuery'))
      throw Error('등록되지 않은 농장 주소입니다.');
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer '+await (await user()).getIdToken());
    return fetch(target, {...init,headers,redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
  }
  window.FarmSession = Object.freeze({app,user,request});
})();
