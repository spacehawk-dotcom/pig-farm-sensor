export default async function () {
  return Response.json({error:'윈치 제어가 HA로 이동했습니다. HA 윈치 제어 화면을 이용하세요.',
    url:'http://homeassistant.tail27954d.ts.net/local/sungam-winch.html'},
    {status:410,headers:{'cache-control':'no-store'}});
}
