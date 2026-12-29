import assert from 'node:assert/strict';
import {Client} from './client.mjs';
import {createDispatch,dims,order,tools} from './logic.mjs';
const calls=[];let logins=0,validations=0;
const mock=async(url,method,headers,body)=>{
 calls.push({url,method,headers,body});
 if(url.endsWith('/token')){logins++;assert.equal(headers.Authorization,'Basic '+Buffer.from('user:secret').toString('base64'));return{token:'mock-token'}}
 if(url.endsWith('/users/validate')){validations++;return{customerId:'00001234'}}
 if(url.endsWith('/rates'))return{rates:[{price:123,deliveredType:'D'}]};
 if(url.includes('/agencies?'))return[{code:'X123',name:'Oliva'}];
 if(url.endsWith('/shipping/tracking'))return[{events:[]}];
 if(url.endsWith('/shipping/import'))return{createdAt:'test'};
 if(url.endsWith('/rates/packages'))return{rates:[]};
 if(url.endsWith('/rates/calculate'))return[{dimensions:{}}];
 throw Error('unexpected URL');
};
const c={env:'test',user:'user',apiPassword:'secret',email:'email@example.com',password:'pw',origin:'5980',port:8787,allowImport:false};
const client=new Client(c,mock),dispatch=createDispatch(client,c);
const d={weight:500,height:10,width:15,length:20};
assert.throws(()=>dims({...d,width:201}));
assert.throws(()=>dims({...d,weight:0}));
assert.throws(()=>dims({...d,height:120,width:120,length:120}));
assert.equal((await dispatch('bwa_logistics_status',{probe:true})).linked,true);
assert.equal((await dispatch('bwa_logistics_quote',{postalCodeDestination:'1425',dimensions:d})).rates[0].price,123);
assert.equal(calls.at(-1).body.customerId,'00001234');
assert.equal(calls.at(-1).body.postalCodeOrigin,'5980');
assert.equal(logins,1);assert.equal(validations,1);assert.equal(calls.at(-1).headers.Authorization,'Bearer mock-token');
await dispatch('bwa_logistics_quote_packages',{postalCodeDestination:'1425',dimensions:[{quantity:2,...d}]});
assert.equal(calls.at(-1).body.dimensions[0].quantity,2);
await dispatch('bwa_logistics_calculate',{dimensions:[{quantity:2,...d}]});assert.equal(calls.at(-1).body.orders[0].id,1);
const agencies=await dispatch('bwa_logistics_agencies',{provinceCode:'X',query:'oliva'});assert.equal(agencies.total,1);assert.equal(agencies.agencies[0].code,'X123');assert.equal((await dispatch('bwa_logistics_agencies',{provinceCode:'X',query:'otra'})).total,0);assert.ok(Array.isArray(await dispatch('bwa_logistics_agencies',{provinceCode:'X'}, {ui:true})));assert.ok(calls.at(-1).url.includes('customerId=00001234&provinceCode=X'));assert.equal(calls.at(-1).body,undefined);
await dispatch('bwa_logistics_tracking',{shippingId:'TRACK'});assert.equal(calls.at(-1).method,'GET');assert.deepEqual(calls.at(-1).body,{shippingId:'TRACK'});
const o={confirmedByUser:true,extOrderId:'test-1',recipient:{name:'Test',email:'test@example.com'},shipping:{deliveryType:'S',agency:'X123',declaredValue:100,...d}};
await assert.rejects(dispatch('bwa_logistics_import',o),/deshabilitada/);
c.allowImport=true;await assert.rejects(dispatch('bwa_logistics_import',{...o,confirmedByUser:false}),/Confirmación/);assert.equal((await dispatch('bwa_logistics_import',o)).createdAt,'test');
assert.equal(calls.at(-1).body.shipping.address,null);assert.ok(!('confirmedByUser' in calls.at(-1).body));
assert.equal(tools.find(t=>t.name==='bwa_logistics_import').requiredScope,'actions');
assert.throws(()=>order({...o,shipping:{...o.shipping,deliveryType:'D'}}));
console.log('OK: autenticación, caché, 7 herramientas, cotizaciones, apilamiento, sucursales, tracking GET, validación y doble bloqueo de importaciones.');