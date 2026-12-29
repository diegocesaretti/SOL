import https from 'node:https';
const BASE={test:'https://apitest.correoargentino.com.ar/micorreo/v1',prod:'https://api.correoargentino.com.ar/micorreo/v1'};
export class ProviderError extends Error {constructor(status){super('Correo Argentino: HTTP '+status);this.status=status}}
export function request(url,method,headers,body){
  return new Promise((resolve,reject)=>{
    const payload=body===undefined?undefined:Buffer.from(JSON.stringify(body));
    const req=https.request(url,{method,headers:{Accept:'application/json',...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{}),...headers}},res=>{
      let chunks=[],len=0;
      res.on('data',c=>{len+=c.length;if(len>4_000_000){req.destroy(new Error('Respuesta demasiado grande'));return}chunks.push(c)});
      res.on('error',reject);res.on('end',()=>{
        if(res.statusCode<200||res.statusCode>=300){
          const error=new ProviderError(res.statusCode);
          const endpoint=new URL(url).pathname.split('/').slice(3).join('/');
          let message='';
          try{
            const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const value=data?.message||data?.erroMessage||data?.errorMessage||data?.error;
            if(typeof value==='string'){
              message=value.replace(/[\r\n\t]/g,' ');
              for(const secret of [process.env.BWA_LOGISTICS_API_USER,process.env.BWA_LOGISTICS_API_PASSWORD,process.env.BWA_LOGISTICS_EMAIL,process.env.BWA_LOGISTICS_PASSWORD,process.env.BWA_LOGISTICS_CUSTOMER_ID,headers.Authorization,headers.Authorization?.split(' ')[1]].filter(Boolean))message=message.split(secret).join('[redactado]');
              message=message.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,'[email]').replace(/[A-Za-z0-9_-]{30,}/g,'[redactado]').slice(0,110);
            }
          }catch{}
          error.message+=' ('+endpoint+')'+(message?': '+message:'');
          return reject(error);
        }
        try{const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(data?.erroMessage)throw new Error('Correo rechazó la operación');resolve(data)}catch{reject(new Error('Respuesta inválida de Correo Argentino'))}
      });
    });
    req.setTimeout(20000,()=>req.destroy(new Error('Tiempo de espera agotado')));
    req.on('error',reject);req.end(payload);
  });
}
export class Client {
  constructor(config,transport=request){this.c=config;this.request=transport;this.token=null;this.exp=0;this.customer=config.customer||null}
  get configured(){return Boolean(this.c.user&&this.c.apiPassword)}
  get linked(){return Boolean(this.customer||this.c.email&&this.c.password)}
  async login(){
    if(!this.configured)throw new Error('Configurá usuario y clave API en SOL');
    if(this.token&&Date.now()<this.exp)return this.token;
    if(!this.pending){
      this.pending=(async()=>{const d=await this.request(BASE[this.c.env]+'/token','POST',{Authorization:'Basic '+Buffer.from(this.c.user+':'+this.c.apiPassword).toString('base64')});
      if(typeof d.token!=='string'||!d.token)throw new Error('Correo no devolvió token');
      this.token=d.token;let exp;try{exp=JSON.parse(Buffer.from(d.token.split('.')[1],'base64url').toString()).exp*1000}catch{}
      this.exp=Number.isFinite(exp)?exp-30000:Date.now()+5*60000;return this.token})().finally(()=>{this.pending=null});
    }
    return this.pending;
  }
  async call(path,method,body,{retry=true}={}){
    const perform=async()=>this.request(BASE[this.c.env]+path,method,{Authorization:'Bearer '+await this.login()},body);
    try{return await perform()}catch(e){if(e.status!==401||!retry)throw e;this.token=null;return perform()}
  }
  async customerId(){
    if(this.customer)return this.customer;
    if(!this.c.email||!this.c.password)throw new Error('Vinculá tu cuenta MiCorreo en Ajustes de SOL');
    if(!this.customerPending)this.customerPending=this.call('/users/validate','POST',{email:this.c.email,password:this.c.password}).then(d=>{if(typeof d.customerId!=='string'||!d.customerId)throw new Error('MiCorreo no devolvió customerId');return this.customer=d.customerId}).finally(()=>this.customerPending=null);
    return this.customerPending;
  }
  async probe(){await this.login();await this.customerId();return {connected:true,linked:true}}
  async rates(p,multi=false){return this.call(multi?'/rates/packages':'/rates','POST',{customerId:await this.customerId(),...p})}
  async agencies(p){return this.call('/agencies?'+new URLSearchParams({customerId:await this.customerId(),...p}),'GET')}
  async track(shippingId){return this.call('/shipping/tracking','GET',{shippingId})}
  async calculate(dimensions){return this.call('/rates/calculate','POST',{orders:[{id:1,dimensions}]})}
  async importOrder(p){return this.call('/shipping/import','POST',{customerId:await this.customerId(),...p},{retry:false})}
}