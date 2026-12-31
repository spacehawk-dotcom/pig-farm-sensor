import { timingSafeEqual } from 'node:crypto';

export default async function (request) {
  // This endpoint performs writes. It must only be called by the configured collector.
  const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if(request.method!=='POST') return new Response(null,{status:405,headers:{...headers,Allow:'POST'}});
  const key = process.env.SENSOR_COLLECTOR_KEY;
  if (!key || key.length<32) return new Response(null,{status:503,headers});
  const expected = Buffer.from('Bearer '+key);
  const received = Buffer.from(request.headers.get('authorization') || '');
  if(received.length!==expected.length || !timingSafeEqual(received,expected))
    return new Response(null,{status:401,headers});
  const {default:sensor} = await import('./lib/sensor-handler.cjs');
  const result = await sensor.handler();
  return new Response(result.body, { status:result.statusCode, headers:{...headers,'Content-Type':'application/json'} });
}
