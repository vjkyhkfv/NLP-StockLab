import {copyFile,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const read=name=>readFile(path.join(root,name),'utf8');
const assetPaths=['index.html','styles.css','app.js','data-client.mjs','favicon.svg'];
const assets=Object.fromEntries(await Promise.all(assetPaths.map(async file=>['/'+file,await read('frontend/'+file)])));
assets['/']=assets['/index.html'];
// Only local ESM imports are flattened. No Node APIs or local filesystem in Worker.
const sources=await Promise.all(['backend/metrics.mjs','backend/market-calendar.mjs','backend/market-snapshot.mjs','backend/provider.mjs','backend/api.mjs','shared/http.mjs'].map(read));
const body=sources.map(s=>s.replace(/^import\s.*?from\s+['"].*?['"];?\s*$/gm,'').replace(/^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm,'').replace(/^export\s*\{[^}]*\};?\s*$/gm,'')).join('\n');
const archive=JSON.parse(await read('backend/market-snapshot.json'));
const worker=`${body}\nconst savedHistories = decodeMarketSnapshot(${JSON.stringify(archive)});\nconst workerQuote = createQuoteProvider(undefined, undefined, { savedHistories, shareInFlight: false });\nconst assets=${JSON.stringify(assets)};\nexport default {async fetch(request){const url=new URL(request.url);let response;if(url.pathname.startsWith('/api/'))response=await handleApi(request, workerQuote);else if(request.method!=='GET'&&request.method!=='HEAD')response=new Response('Method Not Allowed',{status:405,headers:{Allow:'GET, HEAD'}});else if(Object.hasOwn(assets,url.pathname))response=new Response(request.method==='HEAD'?null:assets[url.pathname],{headers:{'Content-Type':assetTypes[url.pathname]}});else response=new Response('Not Found',{status:404});return secureResponse(response);}};\n`;
await mkdir(path.join(root,'dist/server'),{recursive:true});
await writeFile(path.join(root,'dist/server/index.js'),worker);
const hostingOutput = path.join(root, 'dist/.openai/hosting.json');
try {
  await mkdir(path.dirname(hostingOutput), {recursive:true});
  await copyFile(path.join(root, '.openai/hosting.json'), hostingOutput);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  await rm(hostingOutput, {force:true});
}
console.log('Built dist/server/index.js: self-contained Worker + same frontend/backend, no runtime dependencies.');
