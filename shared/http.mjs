export const assetTypes={
  '/':'text/html; charset=utf-8',
  '/index.html':'text/html; charset=utf-8',
  '/styles.css':'text/css; charset=utf-8',
  '/app.js':'text/javascript; charset=utf-8',
  '/data-client.mjs':'text/javascript; charset=utf-8',
  '/favicon.svg':'image/svg+xml',
};
export function secureResponse(response){
  const headers=new Headers(response.headers);
  headers.set('X-Content-Type-Options','nosniff');
  headers.set('Referrer-Policy','no-referrer');
  headers.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
  if(!headers.has('Cache-Control'))headers.set('Cache-Control','no-cache');
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
