import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFileSync,mkdirSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {Client} from './client.mjs';
import {createDispatch,tools} from './logic.mjs';
const e=process.env,pluginId=e.SOL_PLUGIN_ID||'bwa-logistics';
const config={env:e.BWA_LOGISTICS_ENV==='prod'?'prod':'test',user:e.BWA_LOGISTICS_API_USER,apiPassword:e.BWA_LOGISTICS_API_PASSWORD,email:e.BWA_LOGISTICS_EMAIL,password:e.BWA_LOGISTICS_PASSWORD,customer:e.BWA_LOGISTICS_CUSTOMER_ID,origin:e.BWA_LOGISTICS_ORIGIN||'5980',allowImport:e.BWA_LOGISTICS_ALLOW_IMPORT==='true',port:Number(e.BWA_LOGISTICS_PORT||8787)};
if(!Number.isInteger(config.port)||config.port<1024||config.port>65535)throw Error('Puerto inválido');
const client=new Client(config),csrf=randomBytes(32).toString('hex'),callbackPath='/mcp/'+randomBytes(32).toString('hex');
const dataDir=e.SOL_PLUGIN_DATA_DIR;let history=[];
if(dataDir){mkdirSync(dataDir,{recursive:true});try{history=JSON.parse(readFileSync(join(dataDir,'history.json'),'utf8'));if(!Array.isArray(history))history=[]}catch{}}
function record(operation,details={}){history.unshift({operation,date:new Date().toISOString(),environment:config.env,...details});history=history.slice(0,150);if(dataDir)try{const path=join(dataDir,'history.json');writeFileSync(path+'.tmp',JSON.stringify(history,null,2));renameSync(path+'.tmp',path)}catch{console.error('No se pudo guardar el historial local')}}
const dispatch=createDispatch(client,config,record);
const html=readFileSync(new URL('./index.html',import.meta.url),'utf8').replace('__CSRF__',csrf);
const core=(e.SOL_PLUGIN_API_URL||e.SOL_CORE_URL||'').replace(/\/$/,'');
let registered=false,registrationError=null,registering=false;
async function register(){
 if(!core||!e.SOL_PLUGIN_TOKEN||registering)return;
 registering=true;
 try{const r=await fetch(core+'/v1/plugin-api/mcp/tools/register',{method:'POST',headers:{authorization:'Bearer '+e.SOL_PLUGIN_TOKEN,'content-type':'application/json'},body:JSON.stringify({callbackUrl:'http://127.0.0.1:'+config.port+callbackPath,tools}),signal:AbortSignal.timeout(7000)});
 if(!r.ok)throw Error('registration_http_'+r.status);const d=await r.json();registered=d.tools?.length===tools.length;registrationError=registered?null:'incomplete_registration';
 }catch(err){registered=false;registrationError=err.message}finally{registering=false}
}
const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY','content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"};
function send(res,status,data,type='application/json'){res.writeHead(status,{...headers,'content-type':type+'; charset=utf-8'});res.end(type==='application/json'?JSON.stringify(data):data)}
async function body(req){if(!req.headers['content-type']?.startsWith('application/json'))throw Error('Formato inválido');let chunks=[],size=0;for await(const c of req){size+=c.length;if(size>65536)throw Error('Solicitud demasiado grande');chunks.push(c)}return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
const host='127.0.0.1:'+config.port,origin='http://'+host;
const server=createServer(async(req,res)=>{
 try{
  if(req.headers.host!==host&&req.headers.host!=='localhost:'+config.port)return send(res,403,{error:'Host no permitido'});
  if(req.method==='POST'&&req.url===callbackPath){
   const b=await body(req);if(b.pluginId!==pluginId)return send(res,403,{error:'Plugin incorrecto'});
   if(b.type==='sol.plugin.mcp.probe')return send(res,200,{ok:true,pluginId});
   if(b.type!=='sol.plugin.mcp.invoke')return send(res,403,{error:'Solicitud incorrecta'});
   return send(res,200,await dispatch(b.tool,b.arguments||{}));
  }
  if(req.method==='GET'&&req.url==='/health')return send(res,200,{ok:true,plugin:pluginId,registered,registrationError,configured:client.configured});
  if(req.method==='GET'&&req.url==='/')return send(res,200,html,'text/html');
  if(req.method==='POST'&&req.url==='/api'){
   if(req.headers['x-logistics-key']!==csrf||![origin,'http://localhost:'+config.port].includes(req.headers.origin))return send(res,403,{error:'Solicitud no autorizada'});
   const {action,args={}}=await body(req);
   if(action==='history')return send(res,200,{history});
   if(action==='bwa_logistics_status')return send(res,200,{...await dispatch(action,args),registered});
   return send(res,200,await dispatch(action,args,{ui:true}));
  }
  return send(res,404,{error:'No encontrado'});
 }catch(err){const safe=err instanceof SyntaxError?'JSON inválido':err.message?.startsWith('Correo Argentino: HTTP')?err.message:err.message?.length<180?err.message:'Error de operación';send(res,400,{error:safe||'Error de operación'})}
});
server.on('error',err=>{console.error('No se pudo iniciar el panel:',err.code);process.exit(1)});
server.listen(config.port,'127.0.0.1',async()=>{console.log(JSON.stringify({type:'sol.plugin.ready',health:'healthy',details:{panel:origin,environment:config.env,configured:client.configured}}));await register()});
const heartbeat=setInterval(()=>{if(!registered)void register();console.log(JSON.stringify({type:'sol.plugin.health',status:'healthy',details:{panel:origin,registered,configured:client.configured,environment:config.env}}))},15000);heartbeat.unref();
const stop=()=>{clearInterval(heartbeat);server.close(()=>process.exit(0))};process.on('SIGINT',stop);process.on('SIGTERM',stop);