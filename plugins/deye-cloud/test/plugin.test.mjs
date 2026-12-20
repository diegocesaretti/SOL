import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

test('plugin registers private read-only tools and responds via SOL callback',async()=>{
  let registeredResolve;
  const registered=new Promise(resolve=>{registeredResolve=resolve;});
  const server=createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;assert.equal(req.url,'/v1/plugin-api/mcp/tools/register');assert.equal(req.headers.authorization,'Bearer fixture-runtime-token');const data=JSON.parse(body);res.setHeader('content-type','application/json');res.end(JSON.stringify({tools:data.tools}));registeredResolve(data);});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const p=spawn(process.execPath,[fileURLToPath(new URL('../index.mjs',import.meta.url))],{env:{...process.env,SOL_PLUGIN_API_URL:`http://127.0.0.1:${server.address().port}`,SOL_PLUGIN_TOKEN:'fixture-runtime-token',SOL_PLUGIN_ID:'deye-cloud',DEYE_APP_ID:'',DEYE_APP_SECRET:'',DEYE_EMAIL:'',DEYE_PASSWORD:''},stdio:'ignore'});
  try{const data=await Promise.race([registered,new Promise((_,reject)=>{const t=setTimeout(()=>reject(new Error('registration timeout')),5000);t.unref();})]);assert.equal(data.tools.length,8);assert.equal(data.tools.every(t=>t.requiredScope==='read'&&t.visibility==='private'),true);assert.match(data.callbackUrl,/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[A-Za-z0-9_-]+$/);const res=await fetch(data.callbackUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'sol.plugin.mcp.invoke',pluginId:'deye-cloud',tool:'deye_cloud_status',arguments:{}})});assert.equal(res.status,200);const value=await res.json();assert.equal(value.configured,false);assert.equal(value.readOnly,true);const bad=await fetch(data.callbackUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'sol.plugin.mcp.invoke',pluginId:'deye-cloud',tool:'order_sys_work_mode_update',arguments:{}})});assert.equal(bad.status,400);}finally{p.kill();await once(p,'exit');server.close();}
});
