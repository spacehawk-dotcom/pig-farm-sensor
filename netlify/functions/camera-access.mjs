// Retired viewer endpoint. Reject both outstanding tickets and stream renewals.
export default function retiredCameraAccess(){
  return new Response(null,{status:410,headers:{'Cache-Control':'no-store'}});
}
