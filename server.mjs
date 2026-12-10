import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {handleApi} from './backend/api.mjs';
import {createQuoteProvider} from './backend/provider.mjs';
import {secureResponse, assetTypes} from './shared/http.mjs';

const archive = JSON.parse(await readFile(new URL('./backend/market-snapshot.json', import.meta.url), 'utf8'));
const savedHistories = Object.fromEntries(Object.entries(archive.symbols).map(([symbol, { rows, ...source }]) => [symbol, {
  ...source, retrievedAt: archive.capturedAt,
  rows: rows.map(([date, open, high, low, close, volume]) => ({ date, open, high, low, close, volume })),
}]));
const loadQuote = createQuoteProvider(undefined, undefined, { savedHistories });

const port=Number(process.env.PORT||8787);
if(!Number.isInteger(port)||port<1||port>65535) {console.error('PORT 必须为 1–65535 的整数。');process.exit(1);}
const server=http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost');
    const request=new Request(url,{method:req.method});
    let response;
    if(url.pathname.startsWith('/api/'))response=await handleApi(request, loadQuote);
    else if(req.method!=='GET'&&req.method!=='HEAD')response=new Response('Method Not Allowed',{status:405,headers:{Allow:'GET, HEAD'}});
    else if(Object.hasOwn(assetTypes,url.pathname)){
      const relative=url.pathname==='/'?'index.html':url.pathname.slice(1);
      const content=await readFile(fileURLToPath(new URL(`./frontend/${relative}`,import.meta.url)));
      response=new Response(req.method==='HEAD'?null:content,{headers:{'Content-Type':assetTypes[url.pathname]}});
    } else response=new Response('Not Found',{status:404});
    response=secureResponse(response);
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch{res.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'});res.end('Internal Server Error');}
});
server.headersTimeout=10000;server.requestTimeout=15000;
server.on('error',error=>{console.error(error.code==='EADDRINUSE'?`端口 ${port} 已被占用。请设置 PORT 后重新启动。`:error.message);process.exit(1);});
server.listen(port,'127.0.0.1',()=>console.log(`观澜 StockLab · 真实日线\nLocal: http://127.0.0.1:${port}\n按 Ctrl+C 停止。`));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)));
