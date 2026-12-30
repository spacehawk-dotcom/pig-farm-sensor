// Keep the farm's existing SDK and control logic isolated from the login SDK.
(() => {
  'use strict';
  try{sessionStorage.removeItem('farm-return');}catch{}
  const {page}=document.currentScript.dataset;
  let last=0, frame, timeout, timer, locked=false;
  function lock(){
    if(locked)return;
    locked=true;
    document.documentElement.style.visibility='hidden';
    location.replace('/devices.html');
  }
  function finish(state,grants){
    clearTimeout(timeout);
    frame?.remove(); frame=null;
    if(state==='active'){
      if(!Array.isArray(grants)||(page!=='admin'&&!grants.includes(page)))return lock();
      dispatchEvent(new CustomEvent('farm-permissions',{detail:grants}));
      last=Date.now();
      document.documentElement.style.visibility='';
    }else if(state!=='offline'||Date.now()-last>8*60000)return lock();
    clearTimeout(timer);
    timer=setTimeout(check,state==='offline'?30000:180000);
  }
  function check(){
    if(locked||frame||document.hidden)return;
    if(Date.now()-last>=8*60000)document.documentElement.style.visibility='hidden';
    frame=document.createElement('iframe');
    frame.hidden=true;
    frame.src='/devices.html?renew=1';
    timeout=setTimeout(()=>finish('offline'),45000);
    document.body.append(frame);
  }
  addEventListener('message',e=>{
    if(e.origin===location.origin&&frame&&e.source===frame.contentWindow&&e.data?.type==='farm-device')finish(e.data.state,e.data.apps);
  });
  addEventListener('pagehide',()=>{
    clearTimeout(timeout);clearTimeout(timer);
    frame?.remove();frame=null;last=0;
    document.documentElement.style.visibility='hidden';
  });
  addEventListener('pageshow',e=>{if(e.persisted)check();});
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&Date.now()-last>60000)check();
  });
  last=Date.now();
  check();
})();
