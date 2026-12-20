import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { DeyeMcpClient, stationIds, READ_TOOLS } from './client.mjs';
const env=process.env;
const config={dataCenter:['am','eu','india'].includes(env.DEYE_DATA_CENTER)?env.DEYE_DATA_CENTER:'am',appId:env.DEYE_APP_ID?.trim(),appSecret:env.DEYE_APP_SECRET?.trim(),email:env.DEYE_EMAIL?.trim(),password:env.DEYE_PASSWORD,stationId:env.DEYE_STATION_ID?.trim()};
const client=new DeyeMcpClient(config);
const pluginId=env.SOL_PLUGIN_ID||'deye-cloud';
const endpoint=(env.SOL_PLUGIN_API_URL||env.SOL_CORE_URL||'').replace(/\/$/,'');
const runtimeToken=env.SOL_PLUGIN_TOKEN;
const path='/mcp/'+randomBytes(24).toString('base64url');
const st={type:'string',description:'ID de estación Deye; omitilo para usar la estación configurada o única.'};
const idProps={station_id:st};
const date={type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$'};
const page={type:'integer',minimum:1,maximum:1000,default:1};
const size={type:'integer',minimum:1,maximum:100,default:10};
function tool(name,description,properties={},required=[]) {
  return {name,description,inputSchema:{type:'object',properties,...(required.length?{required}:{}),additionalProperties:false},requiredScope:'read',visibility:'private'};
}
export const tools=[
  tool('deye_cloud_status','Estado del plugin Deye Cloud, presencia de credenciales y conexión MCP oficial; probe verifica el endpoint sin acceder a datos de la estación.',{probe:{type:'boolean'}}),
  tool('deye_cloud_stations','Lista las estaciones solares de la cuenta Deye Cloud.',{page,size}),
  tool('deye_cloud_station_snapshot','Consulta potencia fotovoltaica, consumo, red, SOC de batería, dispositivos y alarmas; los datos provienen de la nube y pueden llevar retraso.',idProps),
  tool('deye_cloud_station_latest','Potencias actuales reportadas en la nube y SOC de batería.',idProps),
  tool('deye_cloud_station_devices','Dispositivos y estado de conexión de una estación.',{...idProps,page,size}),
  tool('deye_cloud_device_latest','Últimas métricas de uno a diez dispositivos, por número de serie.',{device_list:{type:'array',items:{type:'string',minLength:1,maxLength:80},minItems:1,maxItems:10}},['device_list']),
  tool('deye_cloud_energy_summary','Energías diarias de la estación: solar, carga, batería, importación y exportación.',{...idProps,start_date:date,end_date:date,timezone_offset:{type:'integer',minimum:-12,maximum:14}}),
  tool('deye_cloud_station_diagnostics','Diagnóstico de generación, conectividad y alertas de la estación de forma read-only.',idProps)
];
const mapping={deye_cloud_stations:'list_stations',deye_cloud_station_snapshot:'get_station_snapshot',deye_cloud_station_latest:'get_station_latest',deye_cloud_station_devices:'list_station_devices',deye_cloud_device_latest:'get_device_latest',deye_cloud_energy_summary:'get_station_energy_summary',deye_cloud_station_diagnostics:'diagnose_station'};
let registered=false,registrationError=null,lastSuccess=null,lastFailure=null,callbackUrl;
function checkArgs(name,args) {
  const d=tools.find(t=>t.name===name);if(!d||!args||typeof args!=='object'||Array.isArray(args))throw new Error('invalid_tool_or_arguments');
  const schema=d.inputSchema;for(const k of Object.keys(args))if(!Object.hasOwn(schema.properties,k))throw new Error('unexpected_argument');
  for(const k of schema.required||[])if(args[k]===undefined)throw new Error('missing_argument');
  for(const [k,v] of Object.entries(args)) { const p=schema.properties[k]; if(p.type==='string'&&(typeof v!=='string'||!v.trim()||v.length>128||(p.pattern&&!new RegExp(p.pattern).test(v))))throw new Error('invalid_string_argument'); if(p.type==='integer'&&(!Number.isInteger(v)||v<p.minimum||v>p.maximum))throw new Error('invalid_integer_argument'); if(p.type==='boolean'&&typeof v!=='boolean')throw new Error('invalid_boolean_argument'); if(p.type==='array'&&(!Array.isArray(v)||v.length<p.minItems||v.length>p.maxItems||v.some(x=>typeof x!=='string'||x.length<1||x.length>80)))throw new Error('invalid_device_list'); }
  return {...args};
}
async function stationId(value) {
  if(value||config.stationId) return value||config.stationId;
  const list=stationIds(await client.read('list_stations',{page:1,size:10}));
  if(list.length!==1) throw new Error('deye_station_id_required_list_stations');
  return String(list[0].id);
}
async function dispatch(name,args) {
  args=checkArgs(name,args);
  if(name==='deye_cloud_status'){
    const status={ok:true,plugin:pluginId,version:'0.1.0',dataCenter:config.dataCenter,configured:client.configured,registered,lastSuccess,lastFailure,readOnly:true};
    if(args.probe) {try{status.provider=await client.read('get_server_info');status.endpointReachable=true;}catch{status.endpointReachable=false;}}
    return status;
  }
  const remote=mapping[name];if(!READ_TOOLS.includes(remote))throw new Error('tool_not_allowed');
  if(!['list_stations','get_device_latest'].includes(remote))args.station_id=await stationId(args.station_id);
  try { const result=await client.read(remote,args);lastSuccess=new Date().toISOString();lastFailure=null;return {source:'Deye Cloud',fetchedAt:lastSuccess,data:result}; }
  catch(error){lastFailure=error.message;throw error;}
}
function send(res,status,body){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));}
async function register(){ if(!endpoint||!runtimeToken||!callbackUrl)return; try{const r=await fetch(endpoint+'/v1/plugin-api/mcp/tools/register',{method:'POST',headers:{authorization:'Bearer '+runtimeToken,'content-type':'application/json'},body:JSON.stringify({callbackUrl,tools}),signal:AbortSignal.timeout(7000)});if(!r.ok)throw Error('registration_http_'+r.status);const p=await r.json();registered=p.tools?.length===tools.length;registrationError=registered?null:'incomplete_tool_registration';}catch(e){registered=false;registrationError=e.message;}}
const server=createServer(async(req,res)=>{
  try{if(req.method==='GET'&&req.url==='/health')return send(res,200,{ok:true,plugin:pluginId,configured:client.configured,registered,registrationError});
    if(req.method!=='POST'||req.url!==path)return send(res,404,{error:'not_found'});
    let chunk='',size=0;for await(const c of req){size+=c.length;if(size>65536)throw new Error('request_too_large');chunk+=c;}
    const b=JSON.parse(chunk||'{}');if(b.pluginId!==pluginId)return send(res,403,{error:'plugin_id_mismatch'});
    if(b.type==='sol.plugin.mcp.probe')return send(res,200,{ok:true,pluginId});
    if(b.type!=='sol.plugin.mcp.invoke')return send(res,403,{error:'invalid_envelope'});
    send(res,200,await dispatch(b.tool,b.arguments||{}));
  }catch(e){const message=String(e.message||'error');const safe=/^(deye_[a-z0-9_]+|invalid_[a-z_]+|unexpected_argument|missing_argument|request_too_large|tool_not_allowed)$/.test(message)?message:'deye_request_failed';send(res,400,{error:safe});}
});
server.listen(0,'127.0.0.1',async()=>{callbackUrl='http://127.0.0.1:'+server.address().port+path;console.log(JSON.stringify({type:'sol.plugin.ready',health:'healthy',details:{provider:'Deye Open MCP',configured:client.configured,readOnly:true}}));await register();});
const heartbeat=setInterval(()=>{if(!registered)void register();console.log(JSON.stringify({type:'sol.plugin.health',status:'healthy',details:{configured:client.configured,registered,readOnly:true}}));},15000);heartbeat.unref();
const stop=()=>{clearInterval(heartbeat);server.close(()=>process.exit(0));};process.on('SIGINT',stop);process.on('SIGTERM',stop);
