const fail=m=>{throw new Error(m)};
const string=(v,l,max=150)=>typeof v==='string'&&v.trim()&&v.length<=max?v.trim():fail('Campo inválido: '+l);
const int=(v,min,max,l)=>Number.isInteger(v)&&v>=min&&v<=max?v:fail('Valor inválido: '+l);
export const provinces={A:'Salta',B:'Buenos Aires',C:'CABA',D:'San Luis',E:'Entre Ríos',F:'La Rioja',G:'Santiago del Estero',H:'Chaco',J:'San Juan',K:'Catamarca',L:'La Pampa',M:'Mendoza',N:'Misiones',P:'Formosa',Q:'Neuquén',R:'Río Negro',S:'Santa Fe',T:'Tucumán',U:'Chubut',V:'Tierra del Fuego',W:'Corrientes',X:'Córdoba',Y:'Jujuy',Z:'Santa Cruz'};
const province=v=>Object.hasOwn(provinces,v)?v:fail('Provincia inválida');
const cp=v=>/^(\d{4}|[A-Z]\d{4}[A-Z]{3})$/i.test(v||'')?v.toUpperCase():fail('Código postal inválido');
const delivery=v=>['D','S'].includes(v)?v:fail('Modalidad inválida');
export function dims(d){if(!d||typeof d!=='object')fail('Dimensiones requeridas');const p={weight:int(d.weight,1,50000,'peso'),height:int(d.height,1,200,'alto'),length:int(d.length,1,200,'largo'),width:int(d.width,1,200,'ancho')};if(p.height+p.length+p.width>300)fail('La suma de lados supera 300 cm');return p}
export function items(a){if(!Array.isArray(a)||a.length<1||a.length>50)fail('Ingresá entre 1 y 50 productos');return a.map(x=>({quantity:int(x.quantity,1,1000,'cantidad'),...dims(x)}))}
export function quote(p,origin,multi=false){return {postalCodeOrigin:cp(p.postalCodeOrigin||origin),postalCodeDestination:cp(p.postalCodeDestination),...(p.deliveredType?{deliveredType:delivery(p.deliveredType)}:{}),dimensions:multi?items(p.dimensions):dims(p.dimensions)}}
export function order(p){
  const s=p.shipping||{}, r=p.recipient||{}, type=delivery(s.deliveryType), a=s.address||{};
  const email=string(r.email,'email');if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail('Email inválido');
  if(!Number.isFinite(s.declaredValue)||s.declaredValue<0)fail('Valor declarado inválido');
  const productType=s.productType||'CP';if(!['CP','EP'].includes(productType))fail('Servicio inválido');
  const address=type==='D'?{streetName:string(a.streetName,'calle'),streetNumber:string(a.streetNumber,'altura',20),city:string(a.city,'localidad'),provinceCode:province(a.provinceCode),postalCode:cp(a.postalCode),floor:String(a.floor||'').slice(0,3),apartment:String(a.apartment||'').slice(0,3)}:null;
  return {extOrderId:string(p.extOrderId,'ID orden'),...(p.orderNumber?{orderNumber:string(p.orderNumber,'número pedido')}:{}),recipient:{name:string(r.name,'destinatario'),email,cellPhone:String(r.cellPhone||'').slice(0,30)},shipping:{deliveryType:type,productType,agency:type==='S'?string(s.agency,'sucursal',30):null,address,declaredValue:s.declaredValue,...dims(s)}};
}
const str={type:'string',minLength:1,maxLength:150};
const dimensionProperties={weight:{type:'integer',minimum:1,maximum:50000},length:{type:'integer',minimum:1,maximum:200},width:{type:'integer',minimum:1,maximum:200},height:{type:'integer',minimum:1,maximum:200}};
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const dimKeys=Object.keys(dimensionProperties),dimension=obj(dimensionProperties,dimKeys);
const multi={type:'array',minItems:1,maxItems:50,items:obj({...dimensionProperties,quantity:{type:'integer',minimum:1,maximum:1000}},[...dimKeys,'quantity'])};
const q={postalCodeOrigin:str,postalCodeDestination:str,deliveredType:{type:'string',enum:['D','S']}};
const tool=(name,description,properties={},required=[],scope='read')=>({name,description,inputSchema:obj(properties,required),requiredScope:scope,visibility:'private'});
export const tools=[
 tool('bwa_logistics_status','Estado de BWA Logistics y prueba opcional de autenticación MiCorreo, sin exponer credenciales.',{probe:{type:'boolean'}}),
 tool('bwa_logistics_quote','Cotizar envío de BWA 3D por Correo Argentino. Peso en gramos y medidas en cm; omitir modalidad para comparar.',{...q,dimensions:dimension},['postalCodeDestination','dimensions']),
 tool('bwa_logistics_quote_packages','Cotizar varios productos con apilamiento.',{...q,dimensions:multi},['postalCodeDestination','dimensions']),
 tool('bwa_logistics_calculate','Calcular dimensiones del paquete combinado.',{dimensions:multi},['dimensions']),
 tool('bwa_logistics_agencies','Buscar sucursales por provincia, con búsqueda opcional por nombre, localidad, código o CP y paginación (25 por defecto).',{provinceCode:{type:'string',enum:Object.keys(provinces)},query:str,limit:{type:'integer',minimum:1,maximum:100},offset:{type:'integer',minimum:0,maximum:10000}},['provinceCode']),
 tool('bwa_logistics_tracking','Consultar seguimiento por identificador de envío de MiCorreo.',{shippingId:str},['shippingId']),
 tool('bwa_logistics_import','Importar un envío a MiCorreo. Solo si el usuario confirma explícitamente el envío y habilitó importaciones en configuración; no paga ni genera etiqueta.',{confirmedByUser:{type:'boolean',const:true},extOrderId:str,orderNumber:str,recipient:obj({name:str,email:str,cellPhone:str},['name','email']),shipping:obj({...dimensionProperties,deliveryType:{type:'string',enum:['D','S']},productType:{type:'string',enum:['CP','EP']},agency:str,declaredValue:{type:'number',minimum:0},address:obj({streetName:str,streetNumber:str,city:str,provinceCode:str,postalCode:str,floor:str,apartment:str},['streetName','streetNumber','city','provinceCode','postalCode'])},[...dimKeys,'deliveryType','declaredValue'])},['confirmedByUser','extOrderId','recipient','shipping'],'actions')
];
export function createDispatch(client,config,onSuccess=()=>{}){
 return async(name,args={},context={})=>{
  if(!args||typeof args!=='object'||Array.isArray(args))fail('Argumentos inválidos');
  const def=tools.find(t=>t.name===name);if(!def)fail('Operación no disponible');
  if(Object.keys(args).some(k=>!Object.hasOwn(def.inputSchema.properties,k)))fail('Argumento no permitido');
  let data;
  if(name==='bwa_logistics_status'){
   const state={ok:true,environment:config.env,configured:client.configured,accountConfigured:client.linked,allowImport:config.allowImport,origin:config.origin,panel:'http://127.0.0.1:'+config.port};
   if(args.probe===true)Object.assign(state,await client.probe());return state;
  }
  if(name==='bwa_logistics_quote'||name==='bwa_logistics_quote_packages'){const multi=name.endsWith('packages');data=await client.rates(quote(args,config.origin,multi),multi)}
  else if(name==='bwa_logistics_calculate')data=await client.calculate(items(args.dimensions));
  else if(name==='bwa_logistics_agencies'){
    data=await client.agencies({provinceCode:province(args.provinceCode)});
    if(!context.ui&&Array.isArray(data)){
      const limit=int(args.limit??25,1,100,'límite'),offset=int(args.offset??0,0,10000,'desplazamiento');
      const normalize=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
      const q=args.query===undefined?'':normalize(string(args.query,'búsqueda'));
      const rows=data.map(a=>{const l=a.location?.address||{};return {code:a.code,name:a.name,locality:l.locality||l.city,postalCode:l.postalCode,address:[l.streetName,l.streetNumber].filter(Boolean).join(' '),status:a.status,services:a.services}});
      const filtered=q?rows.filter(a=>normalize([a.code,a.name,a.locality,a.postalCode,a.address].join(' ')).includes(q)):rows;
      data={total:filtered.length,offset,limit,nextOffset:offset+limit<filtered.length?offset+limit:null,agencies:filtered.slice(offset,offset+limit)};
    }
  }
  else if(name==='bwa_logistics_tracking')data=await client.track(string(args.shippingId,'seguimiento'));
  else if(name==='bwa_logistics_import'){if(!config.allowImport)fail('Importación deshabilitada en SOL');if(args.confirmedByUser!==true)fail('Confirmación explícita requerida');const payload=order(args);data=await client.importOrder(payload);onSuccess(name,{extOrderId:payload.extOrderId});return data}
  onSuccess(name);return data;
 };
}