import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pageAccess,session,origin} from './lib/device-access.mjs';

// Keep literal paths for Netlify's build-time route parser. In protected
// mode the publication directory contains only the enrollment page and assets.
export const config={path:["/","/admin","/admin.html","/admin/","/breeding","/breeding.html","/breeding/","/env","/env.html","/env/","/feed","/feed.html","/feed/","/feeders","/feeders.html","/feeders/","/index","/index.html","/index/","/memo","/memo.html","/memo/","/onepass","/onepass.html","/onepass/","/pigmom","/pigmom.html","/pigmom/","/report","/report.html","/report/","/temp","/temp.html","/temp/","/trace","/trace.html","/trace/"]};
export default function page(request){
  return servePage(request,async()=> (await import('./lib/device-admin.mjs')).admin().db);
}
export async function servePage(request,loadDB){
  const headers={
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store',
    'Netlify-CDN-Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"base-uri 'self'; object-src 'none'; frame-ancestors 'self'"
  };
  try{
    const url=new URL(request.url);
    if(url.origin!==origin||!config.path.includes(url.pathname)||!['GET','HEAD'].includes(request.method))
      return new Response(null,{status:403,headers});
    const name=url.pathname.slice(1).replace(/(\.html|\/)$/,'')||'index';
    const allowed=session(request)?await pageAccess(await loadDB(),request,name):null;
    if(allowed===false)return new Response(null,{status:303,headers:{...headers,Location:'/devices.html?denied=1'}});
    let html=await readFile(resolve((allowed?name:'devices')+'.html'),'utf8');
    if(allowed){
      html=html.replace(/<head\b[^>]*>/i,'$&<base href="/"><script defer src="/device-watch.js?v=20261230-g1" data-page="'+name+'" data-apps="'+allowed.join(',')+'"></script>')
        .replace('<script defer src="/farm-app-menu.js?v=1"></script>','<script defer src="/farm-app-menu.js?v=20261231-ha"></script>')
        .replace(/db\.enablePersistence\(\{ synchronizeTabs: true \}\)\.catch\([^\n]+/,'')
        .replace('<h1>성암농장 사육 현황</h1>','<h1>성암농장 사육 현황</h1><a href="/devices.html">기기 관리</a>');
    }
    return new Response(request.method==='HEAD'?null:html,{headers});
  }catch{
    return new Response('인증 서버에 연결할 수 없습니다. 잠시 후 다시 열어 주세요.',{status:503,headers});
  }
}
