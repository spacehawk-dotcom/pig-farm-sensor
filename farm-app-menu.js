// During enrollment this controls which launch shortcuts are shown.
// The camera bridge makes its own server-side decision on every grant.
(()=>{
  'use strict';
  if(window.parent!==window)return;
  const frame=document.createElement('iframe');
  frame.hidden=true;
  frame.title='등록 기기 확인';
  const previous=new Map();
  function linkKey(url){
    if(url.origin===location.origin){
      const k=url.pathname.replace(/^\//,'').replace(/(\.html|\/)$/,'')||'index';
      return ['index','feed','report','memo','onepass','pigmom','breeding','feeders','trace','env','temp'].includes(k)?k:null;
    }
    return url.origin==='http://homeassistant.tail27954d.ts.net'?
      /^\/local\/sungam-(cctv|kunok|winch|facilities|files)\.html$/.exec(url.pathname)?.[1]:null;
  }
  function apply(apps){
    const visible=new Set(apps);
    for(const link of document.querySelectorAll('a[href]')){
      let url;try{url=new URL(link.href,location.origin)}catch{continue}
      if(url.hash&&url.pathname===location.pathname&&url.origin===location.origin)continue;
      const key=previous.get(link)?.key||linkKey(url);
      if(!key)continue;
      if(!previous.has(link))previous.set(link,{key,display:link.style.display});
      link.style.display=visible.has(key)?previous.get(link).display:'none';
      if(key==='cctv'&&visible.has(key))link.href='/devices.html?view=cctv';
    }
  }
  const gate=document.querySelector('script[data-apps][data-page]');
  if(gate){
    apply(gate.dataset.apps.split(','));
    addEventListener('farm-permissions',event=>apply(event.detail));
    return;
  }
  let at=0;
  function refresh(){
    if(document.hidden||Date.now()-at<15000)return;
    at=Date.now();frame.src='/devices.html?renew=1';
  }
  addEventListener('message',event=>{
    if(event.origin!==location.origin||event.source!==frame.contentWindow||event.data?.type!=='farm-device')return;
    if(event.data.state==='active'&&Array.isArray(event.data.apps))apply(event.data.apps);
  });
  document.body.append(frame);
  refresh();
  addEventListener('pageshow',refresh);
  document.addEventListener('visibilitychange',refresh);
  setInterval(refresh,240000);
})();
