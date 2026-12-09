export default async function(){
  return Response.json({error:'HA direct control enabled; cloud bridge retired'},
    {status:410,headers:{'cache-control':'no-store'}});
}
