const ENDPOINT = 'https://developer.deyecloud.com/openmcp/mcp';
const VERSION = '2025-03-26';
const AUTH = 'get_access_token';
export const READ_TOOLS = Object.freeze(['get_server_info','list_stations','get_station_snapshot','get_station_latest','list_station_devices','get_device_latest','get_station_energy_summary','diagnose_station']);
const PRIVATE_KEYS = /^(access.?token|refresh.?token|app.?secret|password|authorization|email|contact.?phone|location.?address|location.?lat|location.?lng|owner.?name|app.?id|session.?id)$/i;
export function redact(value, secrets = []) {
  const sensitive = secrets.filter(x => typeof x === 'string' && x.length > 3);
  if (typeof value === 'string') return sensitive.reduce((s, token) => s.split(token).join('[redacted]'), value);
  if (Array.isArray(value)) return value.map(v => redact(v, sensitive));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => !PRIVATE_KEYS.test(k)).map(([k,v]) => [k,redact(v,sensitive)]));
  return value;
}
export function payloadFromResult(result) {
  if (!result || result.isError) throw new Error('deye_mcp_tool_error');
  if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  for (const item of result.content || []) {
    if (item.type === 'text') {
      try { return JSON.parse(item.text); } catch {}
    }
  }
  throw new Error('deye_mcp_invalid_result');
}
function findKey(v, key) {
  if (!v || typeof v !== 'object') return undefined;
  for (const [k,val] of Object.entries(v)) if (k.toLowerCase().replaceAll('_','') === key.toLowerCase().replaceAll('_','')) return val;
  for (const val of Object.values(v)) { const result = findKey(val,key); if (result!==undefined) return result; }
}
function checkData(v) {
  if (findKey(v,'success') === false) throw new Error('deye_cloud_api_rejected');
  return v;
}
async function responseMessage(response,id) {
  if (!(response.headers.get('content-type') || '').includes('text/event-stream')) return await response.json();
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let buffer='', data=[], bytes=0;
  try {
    while(true) {
      const {done,value}=await reader.read();
      if(done) break;
      bytes += value.length; if(bytes>2*1024*1024) throw new Error('deye_mcp_response_too_large');
      buffer+=decoder.decode(value,{stream:true});
      let i;
      while((i=buffer.indexOf('\n'))>=0) {
        const line=buffer.slice(0,i).replace(/\r$/,''); buffer=buffer.slice(i+1);
        if(line.startsWith('data:')) data.push(line.slice(5).trimStart());
        if(line==='') {
          if(data.length) {
            const msg=JSON.parse(data.join('\n')); data=[];
            if(msg.id===id) return msg;
          }
        }
      }
    }
    if(data.length) { const msg=JSON.parse(data.join('\n')); if(msg.id===id) return msg; }
    throw new Error('deye_mcp_no_response');
  } finally { await reader.cancel().catch(()=>{}); }
}
export class DeyeMcpClient {
  constructor(config,fetcher=fetch) { this.config=config; this.fetch=fetcher; this.session=null; this.version=VERSION; this.id=0; this.ready=null; this.token=null; this.authPending=null; }
  get configured(){ return Boolean(this.config.appId && this.config.appSecret && this.config.email && this.config.password); }
  async rpc(method, params, notify=false) {
    const id=++this.id;
    const response=await this.fetch(ENDPOINT,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...(this.session?{'mcp-session-id':this.session,'mcp-protocol-version':this.version}:{})},body:JSON.stringify({jsonrpc:'2.0',...(!notify?{id}:{}),method,params}),signal:AbortSignal.timeout(8000),redirect:'error'});
    if (!response.ok) { if(response.status===404) {this.session=null;this.ready=null;} throw new Error(`deye_mcp_http_${response.status}`); }
    const session=response.headers.get('mcp-session-id');if(session)this.session=session;
    if(notify) {await response.body?.cancel();return;}
    const msg=await responseMessage(response,id); if(msg?.id!==id||msg.error||!msg.result) throw new Error('deye_mcp_rpc_error');
    return msg.result;
  }
  async ensureReady() {
    if (!this.ready) this.ready=(async()=>{const initialized=await this.rpc('initialize',{protocolVersion:VERSION,capabilities:{},clientInfo:{name:'sol-deye-cloud',version:'0.1.0'}});this.version=initialized.protocolVersion||VERSION;await this.rpc('notifications/initialized',{},true);return initialized;})();
    try{return await this.ready;}catch(e){this.ready=null;this.session=null;throw e;}
  }
  async call(name,args={}) {
    await this.ensureReady();
    return checkData(payloadFromResult(await this.rpc('tools/call',{name,arguments:args})));
  }
  async authenticate() {
    if (!this.configured) throw new Error('deye_credentials_required');
    if (this.token && this.token.expires>Date.now()) return this.token.value;
    if (!this.authPending) this.authPending=(async()=>{
      const c=this.config;
      const payload=await this.call(AUTH,{app_id:c.appId,app_secret:c.appSecret,email:c.email,password:c.password,data_center:c.dataCenter});
      const value=findKey(payload,'accessToken'); if(typeof value!=='string'||!value) throw new Error('deye_token_unavailable');
      const ttl=Number(findKey(payload,'expiresIn'));const seconds=Number.isFinite(ttl)&&ttl>120&&ttl<864000?Math.max(30,ttl-60):900;
      this.token={value,expires:Date.now()+seconds*1000};return value;
    })();
    try{return await this.authPending;}finally{this.authPending=null;}
  }
  async read(name,args={}) {
    if(!READ_TOOLS.includes(name))throw new Error('deye_read_tool_not_allowed');
    const token=name==='get_server_info'?undefined:await this.authenticate();
    const safeArgs={...args}; for(const key of ['access_token','app_id','app_secret','email','password','data_center'])delete safeArgs[key];
    try {const data=await this.call(name,{...safeArgs,...(token?{access_token:token,data_center:this.config.dataCenter}:{})});return redact(data,[this.config.appSecret,this.config.appId,this.config.email,this.config.password,token]);}
    catch(e){if(token)this.token=null;throw e;}
  }
}

export function stationIds(data) {
  const list=findKey(data,'stationListItems') || findKey(data,'stationList') || findKey(data,'stations') || [];
  return Array.isArray(list)?list.map(s=>({id:s.id??s.stationId,name:s.name??s.stationName})).filter(s=>s.id!==undefined):[];
}
