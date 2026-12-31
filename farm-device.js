(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  // An already open tab may still have the previous registration markup.
  const title=text=>{
    const heading=el('deviceTitle')||document.querySelector('#registration h1');
    if(heading)heading.textContent=text;
  };
  const embedded=window.parent!==window;
  const paused=document.documentElement?.dataset?.approvalPaused==='true';
  if(paused){
    // Old bookmarks and tabs must not create new enrollment requests.
    if(embedded)return;
    if(new URLSearchParams(location.search).get('manage')!=='1'){
      location.replace('/index');return;
    }
  }
  if(embedded && !new URLSearchParams(location.search).has('renew')){document.body.hidden=true;return;}
  // Registration belongs to the browser that stores the signing key.
  // Preserve existing Google app registrations, but do not enroll new webviews.
  const ua=navigator.userAgent||'';
  const kakao=/kakaotalk|kakao[\s_-]?talk\b|카카오톡/i.test(ua);
  const ios=/iPhone|iPad|iPod/i.test(ua);
  const inApp=!navigator.standalone && (
    /\b(?:GSA|FBAN|FBAV|Instagram|Line)\//i.test(ua) ||
    (ios && /AppleWebKit.*Mobile\//i.test(ua) && !/Safari\/|CriOS\/|FxiOS\/|EdgiOS\//i.test(ua)) ||
    /Android.*;\s*wv\)/i.test(ua)
  );
  function externalBrowser(){
    if(embedded){
      parent.postMessage({type:'farm-device',state:'denied'},location.origin);
      return;
    }
    el('registration').hidden=true;
    el('external').hidden=false;
    const address=kakao?'https://sungamfarm.netlify.app/devices.html':'https://sungamfarm.netlify.app/index';
    el('registrationUrl').value=address;
    const target='kakaotalk://web/openExternal?url='+encodeURIComponent(address+'?from=kakao');
    if(!kakao){
      const browser=ios?'Safari':'Chrome';
      (el('externalReason')||document.querySelector('#external p')).textContent='앱 안에서 열면 다시 등록해야 할 수 있습니다. 이미 승인받았다면 등록했던 브라우저에서 열어 주세요.';
      el('openExternal').hidden=true;
      el('handoff').hidden=true;
      (el('externalHelp')||document.querySelector('#external h2')).textContent=browser+'에서 열기';
      el('menuHelp').textContent='아래 주소를 복사해 '+browser+' 일반 탭의 주소창에 붙여 넣으세요. 검색창에 입력하지 마세요.';
      el('copyHelp').textContent='처음 한 번만 승인받고 같은 브라우저에서 즐겨찾기에 추가하세요.';
      el('copyAddress').textContent='농장 앱 주소 복사';
    }else if(/android/i.test(ua)){
      el('menuHelp').textContent='카카오톡의 더보기(⋮) 메뉴에서 ‘다른 브라우저로 열기’를 선택하세요.';
    }else if(/iPhone|iPad|iPod|Macintosh/i.test(ua)){
      el('menuHelp').textContent='카카오톡의 공유 버튼이나 상단 주소 메뉴에서 평소 사용하는 브라우저로 여세요.';
    }
    el('copyAddress').onclick=async()=>{
      try{
        await navigator.clipboard.writeText(address);
        el('copyStatus').textContent='주소를 복사했습니다. 평소 쓰는 브라우저의 주소창에 붙여 넣으세요.';
      }catch{
        const field=el('registrationUrl');
        field.focus();field.select();
        el('copyStatus').textContent='주소를 길게 누르고 복사를 선택하세요.';
      }
    };
    if(!kakao)return;
    el('openExternal').href=target;
    // Use a fixed HTTPS destination. Never forward input, tokens, or a return URL.
    // A returned link or a reload in the same webview must not loop.
    if(new URLSearchParams(location.search).get('from')==='kakao')return;
    try{
      const flag='sungam-kakao-open';
      if(sessionStorage.getItem(flag))return;
      sessionStorage.setItem(flag,'1');
    }catch{ /* The URL marker still protects the return path. */ }
    try{location.assign(target);}catch{ /* The button and copy option stay visible. */ }
    return;
  }
  if(kakao)return externalBrowser();
  const manage=/^\/devices(?:\.html|\/)?$/.test(location.pathname);
  const format=s=>s.slice(0,12).toUpperCase().match(/.{4}/g).join(' ');
  const encode=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  function idb(req){
    return new Promise((ok,fail)=>{
      req.onsuccess=()=>ok(req.result);
      req.onerror=()=>fail(req.error);
    });
  }
  async function browserKey(create){
    const req=indexedDB.open('sungam-device-v1',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('keys');
    const db=await idb(req);
    try{
      const existing=await idb(db.transaction('keys').objectStore('keys').get('pair'));
      if(existing||!create)return existing;
      const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
      await new Promise((ok,fail)=>{
        const tx=db.transaction('keys','readwrite',{durability:'strict'});
        tx.oncomplete=ok; tx.onabort=()=>fail(tx.error);
        tx.objectStore('keys').add(pair,'pair');
      });
      // Only enroll a key that survived a committed write and can be read back.
      const saved=await idb(db.transaction('keys').objectStore('keys').get('pair'));
      if(!saved?.privateKey||!saved?.publicKey)throw Error('device-storage');
      return saved;
    }finally{db.close();}
  }
  function previouslyRegistered(){
    try{return localStorage.getItem('farm-registered')==='1';}catch{return false;}
  }
  async function call(action,extra={},allowRestore=true){
    const registering=action==='request';
    if(registering){
      if(inApp)throw Error('device-storage');
      // Persistent storage is best effort. A negative answer is normal in Safari.
      try{navigator.storage?.persist?.().catch(()=>{});}catch{}
      try{
        // Select durable Firebase storage before enrollment, never during renewal.
        await window.FarmSession.app.auth().setPersistence(window.firebase.auth.Auth.Persistence.LOCAL);
      }catch{throw Error('device-storage');}
    }
    let pair;
    try{
      pair=await browserKey(registering);
      if(!pair && previouslyRegistered()){
        // A suspended mobile tab can resume before its storage is ready.
        // A hint may trigger another read, never a login or a new key by itself.
        for(const ms of [500,1500]){
          await new Promise(resolve=>setTimeout(resolve,ms));
          pair=await browserKey(false);
          if(pair)break;
        }
      }
    }catch{throw Error('device-storage');}
    if(!pair)return {status:'new'};
    const user=await window.FarmSession.user();
    const token=await user.getIdToken();
    async function post(body){
      const response=await fetch('/.netlify/functions/devices',{
        method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
        body:JSON.stringify(body),signal:globalThis.AbortSignal?.timeout?.(18000)
      });
      if(!response.ok)throw Object.assign(Error(),{status:response.status,step:body.action});
      return response.json();
    }
    if(embedded&&action==='login'&&!new URLSearchParams(location.search).has('sign')){
      const menu=await post({action:'menu'}).catch(err=>{
        if(err.status===400||err.status===403)return {status:'login'};
        throw err;
      });
      if(menu.status==='active'&&Array.isArray(menu.apps))return menu;
    }
    const {nonce,uid}=await post({action:'challenge'});
    if(!nonce||uid!==user.uid)throw Error();
    const key=encode(await crypto.subtle.exportKey('spki',pair.publicKey));
    const {label='',target='',fingerprint=''}=extra;
    const data=JSON.stringify(['sungam-v1',location.origin,uid,nonce,action,key,label,target,fingerprint,...(action==='permissions'?[extra.apps]:[])]);
    const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(data));
    const mayRestore=allowRestore&&!paused&&!embedded&&!watching&&(action==='login'||action==='manage');
    let result;
    try{
      result=await post({action,nonce,key,label,target,fingerprint,...(action==='permissions'?{apps:extra.apps}:{}),signature:encode(sig)});
    }catch(e){
      if(!mayRestore||e.status!==404||e.step!==action)throw e;
    }
    // A lost Firebase login may leave our original signing key intact.
    // Also check old duplicate requests created before recovery was available.
    if(mayRestore&&(!result||result.status==='pending'&&!result.owner)){
      const restored=await call('restore',{},false);
      if(restored.status==='missing')return {status:'unregistered'};
      if(result&&restored.status==='pending')return result;
      if(!['active','pending'].includes(restored.status))throw Error();
      return call(action,extra,false);
    }
    return result;
  }
  const catalog={index:'사육현황',onepass:'출하',report:'성적',temp:'온도점검',feed:'사료',feeders:'급이현황',memo:'농장 일지',pigmom:'모돈 관리',breeding:'사양 지침',env:'환경',trace:'이력제 신고',kunok:'근옥 제어',winch:'윈치 제어',facilities:'시설 관리',files:'농장 자료',cctv:'CCTV 버튼 (HA 인증)'};
  const params=new URLSearchParams(location.search);
  const watching=manage&&params.get('view')==='cctv';
  function grants(add,d,target){
    const details=add('details','','appset');
    const summary=document.createElement('summary');
    summary.textContent='앱 사용 권한 · '+d.apps.length+'개 선택';
    const grid=document.createElement('div');grid.className='grants';
    const boxes=[];
    for(const [key,name] of Object.entries(catalog)){
      const label=document.createElement('label'),box=document.createElement('input');
      box.type='checkbox';box.value=key;box.checked=d.apps.includes(key);
      label.append(box,document.createTextNode(name));grid.append(label);boxes.push(box);
    }
    const help=document.createElement('small');
    help.textContent='일반 앱은 선택한 화면만 열 수 있습니다. CCTV는 버튼 표시만 설정합니다. 실제 시청 권한은 HA 계정에서 관리합니다. 근옥·윈치·시설도 HA 인증이 필요합니다.';
    const save=document.createElement('button');save.textContent='권한 저장';
    save.onclick=()=>{
      const apps=boxes.filter(b=>b.checked).map(b=>b.value);
      if(apps.includes('cctv')&&!d.apps.includes('cctv')&&!confirm(d.label+' 기기에 농장 CCTV 버튼을 표시할까요? 시청하려면 HA 인증이 필요합니다.'))return;
      run('permissions',{...target,apps});
    };
    details.append(summary,grid,help,save);
  }
  const waiting=d=>d.status==='pending'&&Date.now()-d.requested<86400000;
  function updateCount(){
    const count=el('pending').childElementCount;
    el('waiting').textContent=count?'승인 대기 '+count+'건':'대기 중인 요청이 없습니다.';
  }
  function deviceCard(d){
      const card=document.createElement('article');
      function add(tag,text,css=''){
        const control=document.createElement(tag);
        control.textContent=text;control.className=css;card.append(control);
        return control;
      }
      const pending=d.status==='pending', revoked=d.status==='revoked';
      const expired=pending&&!waiting(d);
      add('h2',d.label);
      const stamp=value=>new Date(value).toLocaleString('ko-KR');
      add('small',(pending?(expired?'요청 만료':'승인 대기'):revoked?'해제됨':'승인됨')+' · 등록 요청 '+stamp(d.requested));
      if(!pending&&d.decided)add('small',(revoked?'해제 시각 ':'승인 시각 ')+stamp(d.decided));
      if(d.restored)add('small','인증 정보 복구 '+stamp(d.restored));
      if(!pending)add('small',d.lastSeen?'최근 인증 '+stamp(d.lastSeen):'최근 인증 기록 없음');
      const target={target:d.uid,fingerprint:d.fingerprint};
      if(pending&&!expired){
        add('small','승인하면 일반 농장 앱 사용이 허용됩니다. CCTV는 별도 설정입니다.');
        add('button','확인 코드로 승인').onclick=()=>{
          if(busy)return;
          const entered=prompt(d.label+' 기기의 화면에서 직접 확인한 12자리 코드를 입력하세요.');
          if(entered===null)return;
          if(entered.toUpperCase().replace(/\s/g,'')!==d.fingerprint.slice(0,12).toUpperCase()){
            alert('코드가 일치하지 않아 승인하지 않았습니다.');return;
          }
          return approve(d,card,target);
        };
      }else if(!pending)add('small','코드 '+format(d.fingerprint));
      if(d.status==='active'&&Array.isArray(d.apps))grants(add,d,target);
      add('button',revoked?'해제 상태 다시 동기화':pending?'요청 거절':'승인 해제','danger').onclick=()=>{
        if(confirm(d.label+' 기기의 접근을 차단하시겠습니까?'))run('revoke',target);
      };
      return card;
  }
  function renderDevices(devices){
    el('list').replaceChildren();
    el('pending').replaceChildren();
    for(const d of devices){
      el(waiting(d)?'pending':'list').append(deviceCard(d));
    }
    updateCount();
    el('decision').textContent='';
    el('requests').hidden=false;
    el('manage').hidden=false;
  }
  let busy=false,loginTime=0;
  async function approve(d,card,target){
    if(busy)return;
    busy=true;
    const message=el('decision');
    message.textContent=d.label+' 승인 중…';
    el('reloadRequests').disabled=true;
    el('pending').inert=true;
    el('manage').inert=true;
    try{
      // Renew only when the 10-minute session is near expiry. Never retry a
      // decision on an ambiguous response or report success before commit.
      if(Date.now()-loginTime>=9*60000){
        const login=await call('login');
        if(!login.owner||login.status!=='active')throw Object.assign(Error(),{status:403});
        loginTime=Date.now();
      }
      const result=await call('approve',target);
      const updated=result.device;
      if(result.status!=='approved'||updated?.status!=='active'||updated.uid!==d.uid||
         updated.fingerprint!==d.fingerprint)throw Error();
      el('list').prepend(deviceCard(updated));
      card.remove();
      updateCount();
      message.textContent=d.label+' 승인 완료. 해당 기기에서 ‘승인 상태 다시 확인’을 누르세요.';
    }catch(e){
      message.textContent=e.status===409?'요청이 만료되었거나 상태가 바뀌었습니다. 목록을 새로고침하세요.':
        '승인 결과를 확인하지 못했습니다. 목록을 새로고침해 상태를 확인하세요.';
      if([401,403].includes(e.status)){
        el('manage').hidden=true;
        el('requests').hidden=true;
        el('state').textContent='관리 기기 인증을 다시 확인해 주세요.';
        el('refresh').hidden=false;
      }
    }finally{
      el('reloadRequests').disabled=false;
      el('pending').inert=false;
      el('manage').inert=false;
      busy=false;
    }
  }
  const loginAction=manage&&!embedded&&!watching?'manage':'login';
  function registrationPrompt(missing){
    if(paused){
      title('기기 승인 일시 중지');
      el('state').textContent='현재 사육현황은 기기 승인 없이 열 수 있습니다. 기기 관리는 기존 관리자 기기에서만 가능합니다.';
      el('home').hidden=false;
      return;
    }
    if(inApp)return externalBrowser();
    title('기기 등록');
    if(el('rememberHelp'))el('rememberHelp').hidden=false;
    el('state').textContent=missing==='key'
      ?'이 브라우저에 등록 흔적은 있지만 기기 키를 찾지 못했습니다. 승인받은 일반 탭에서 다시 확인하세요. 사이트 데이터를 삭제했다면 새 승인이 필요합니다.'
      :missing==='record'
      ?'기기 키는 있지만 일치하는 등록 기록이 없습니다. 이전에 승인받은 브라우저인지 먼저 확인하세요.'
      :'처음 사용하는 브라우저라면 기기 이름을 입력해 승인을 요청하세요. 이미 승인받았다면 등록한 브라우저에서 열어 주세요.';
    el('enroll').hidden=false;
    el('refresh').hidden=!missing;
  }
  async function run(action='login',extra){
    if(busy)return;
    busy=true;
    for(const id of ['refresh','enroll','manage','requests','home','details','camera','launcher','allowed','phase'])el(id).hidden=true;
    if(el('rememberHelp'))el('rememberHelp').hidden=true;
    const message=text=>{el('state').textContent=text;};
    message(manage?'기기 상태 확인 중…':'기기 확인 후 앱이 자동으로 열립니다.');
    try{
      if(action==='permissions')await call('login');
      let data=await call(action==='login'?loginAction:action,extra);
      if(['revoke','permissions'].includes(action)||action==='request'&&data.status==='active')data=await call(loginAction);
      if(embedded){
        parent.postMessage({type:'farm-device',state:data.status,apps:data.apps},location.origin);return;
      }
      if(data.status==='active'||data.status==='pending'){
        try{localStorage.setItem('farm-registered','1');}catch{}
      }
      // Restore the requested app without first painting device identifiers,
      // permissions and links. The new GET still checks the live session.
      const denied=params.has('denied');
      if(data.status==='active'&&manage&&!data.owner&&!watching&&!denied&&!params.has('manage')){
        const hasIndex=data.apps?.includes('index');
        message(hasIndex?'승인되었습니다. 사육현황을 엽니다.':'승인되었습니다. 농장 앱 목록을 엽니다.');
        location.replace(hasIndex?'/index':'/admin');return;
      }
      if(!manage&&data.status==='active'){
        const page=location.pathname.slice(1).replace(/(\.html|\/)$/,'')||'index';
        if(page!=='admin'&&!data.apps?.includes(page)){location.replace('/devices.html?denied=1');return;}
        const last=Number(sessionStorage.getItem('farm-return'));
        if(Date.now()-last<10000)throw Error();
        sessionStorage.setItem('farm-return',String(Date.now()));
        message('확인되었습니다. 앱을 여는 중입니다.');
        location.reload();return;
      }
      if(paused&&!data.owner)return registrationPrompt(false);
      if(data.status==='new')return registrationPrompt(previouslyRegistered()?'key':false);
      if(data.status==='unregistered')return registrationPrompt('record');
      title('기기 승인');
      el('refresh').hidden=false;
      el('details').hidden=false;
      el('uid').textContent=data.uid;
      el('fingerprint').textContent=data.fingerprint;
      el('code').textContent=format(data.fingerprint);
      if(data.status==='pending'){
        if(inApp)return externalBrowser();
        if(el('rememberHelp'))el('rememberHelp').hidden=false;
        message('승인 대기 중입니다. 관리 스마트폰에서 코드를 확인한 뒤 아래 버튼을 누르세요. 요청은 24시간 동안 유효합니다.');
        if(Date.now()-data.requested>=86400000){
          message('요청이 만료되었습니다. 기기 이름을 입력해 다시 요청하세요.');
          el('enroll').hidden=false;
        }
        return;
      }
      if(data.status!=='active'){message('승인이 해제된 기기입니다. 농장주에게 문의하세요.');return;}
      const apps=data.apps||[];
      title('기기 관리');
      el('launcher').hidden=false;
      el('home').hidden=!apps.includes('index');
      // Cached registration HTML used a separate HA link.
      const legacy=el('legacy');
      if(legacy)el('camera').href=legacy.href;
      if(watching){
        if(!apps.includes('cctv')){
          message('이 기기에는 CCTV 버튼이 허용되지 않았습니다. 농장주에게 권한을 요청하세요.');return;
        }
        // Older bookmarks still point to devices.html?view=cctv.
        message('HA 인증 화면으로 이동합니다. Tailscale 연결을 확인하세요.');
        location.replace(el('camera').href);return;
      }
      message(data.owner?'관리 스마트폰입니다. 기기 이름과 확인 코드를 대조해 승인하세요.':'승인된 기기입니다.');
      el('allowed').hidden=false;
      el('allowed').textContent='선택된 앱 · '+(apps.map(k=>catalog[k]).join(', ')||'없음');
      el('camera').hidden=!apps.includes('cctv');
      if(denied)message('이 기기에 허용되지 않은 화면입니다. 농장 앱 목록에서 허용된 앱을 선택하세요.');
      if(data.owner){
        if(paused)message('기기 승인을 일시 중지했습니다. 저장된 앱 권한은 차단을 다시 켜면 적용됩니다.');
        loginTime=Date.now();
        el('saving').textContent=action==='permissions'?'앱 사용 권한을 저장했습니다.':'';
        renderDevices(data.devices||(await call('list')).devices);
        el('refresh').hidden=true;
      }
    }catch(e){
      if(embedded){
        parent.postMessage({type:'farm-device',state:[401,403,404].includes(e.status)?'denied':'offline'},location.origin);return;
      }
      title('접속 확인');
      el('refresh').hidden=false;
      if(paused&&e.status===404&&e.step==='manage')return registrationPrompt(false);
      if(e.message==='device-storage'){
        if(inApp)return externalBrowser();
        message('이 브라우저에 등록 정보를 저장하거나 불러올 수 없습니다. 일반 탭에서 사이트 데이터 저장을 허용한 뒤 다시 확인하세요.');
      }
      else if(e.step==='restore'&&e.status===403)
        message('기존 기기 승인 상태를 자동으로 확인할 수 없습니다. 추가 요청 없이 관리자에게 문의하세요.');
      else if(e.status===403)message('인증 정보가 일치하지 않습니다. 원래 등록한 브라우저에서 확인해 주세요.');
      else if(e.status===409)message('요청이 만료되었거나 상태가 바뀌었습니다. 다시 확인해 주세요.');
      else message('확인을 마치지 못했습니다. 인터넷과 쿠키 설정을 확인하고 다시 시도하세요. 승인 해제 중이었다면 목록에서 해제 상태를 다시 동기화해 주세요.');
    }finally{busy=false;}
  }
  if(!inApp&&!paused)el('enroll').onsubmit=e=>{
    e.preventDefault();
    const label=el('label').value.trim();
    if(label)run('request',{label});
  };
  el('refresh').onclick=()=>run();
  el('reloadRequests').onclick=()=>run();
  // Safari can bring back a registration screen cached before approval.
  window.addEventListener?.('pageshow',event=>{if(event.persisted&&!embedded)run();});
  run();
})();
