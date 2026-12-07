'use strict';
const invalid=message=>Object.assign(new Error(message),{status:400,code:'RULES_INVALID'});
const fields=Object.freeze({
 asin:{type:'text',label:'ASIN'},brand:{type:'text',label:'Brand'},category:{type:'text',label:'Category'},title:{type:'text',label:'Product title'},sellerName:{type:'text',label:'Seller'},
 currentPrice:{type:'number',label:'Current price'},channelPrice:{type:'number',label:'Channel price'},stock:{type:'number',label:'Recorded stock'},rating:{type:'number',label:'Rating'},reviews:{type:'number',label:'Review count'},lqs:{type:'number',label:'Listing quality score'},bsr:{type:'number',label:'Best seller rank'},buyBox:{type:'enum',label:'Buy Box ownership',values:['WON','LOST','UNKNOWN']},availability:{type:'text',label:'Availability'},status:{type:'text',label:'Catalog status'}
});
const operators=Object.freeze({text:['eq','ne','contains','startsWith','missing','present'],number:['eq','ne','gt','gte','lt','lte','between','missing','present'],enum:['eq','ne']});
const actions=Object.freeze(['REPORT']);
function exact(o,keys){if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!keys.includes(k)))throw invalid('Unsupported rule fields.');}
function id(v){if(typeof v!=='string'||!/^[A-Za-z0-9_-]{1,50}$/.test(v)||/^all$/i.test(v))throw invalid('Select an explicit identity.');return v;}
function text(v,max){if(typeof v!=='string'||!v.trim()||v.length>max||/[\u0000-\u001f]/.test(v))throw invalid('Invalid text value.');return v.trim();}
function condition(node,depth,state){
 if(++state.count>100||depth>5)throw invalid('Rule exceeds condition limits.');
 if(node&&Object.hasOwn(node,'children')){
  exact(node,['mode','children']);
  if(!['ALL','ANY'].includes(node.mode)||!Array.isArray(node.children)||!node.children.length||node.children.length>20)throw invalid('Select a valid condition group.');
  return {mode:node.mode,children:node.children.map(n=>condition(n,depth+1,state))};
 }
 exact(node,['field','operator','value','value2']);
 if(!Object.hasOwn(fields,node.field))throw invalid('Unsupported data field.');
 const f=fields[node.field];
 if(!operators[f.type].includes(node.operator))throw invalid('Unsupported condition operator.');
 const out={field:node.field,operator:node.operator};
 if(['missing','present'].includes(node.operator)){if(Object.hasOwn(node,'value')||Object.hasOwn(node,'value2'))throw invalid('Presence conditions take no values.');return out;}
 const val=v=>{if(f.type==='number'){if(typeof v!=='number'||!Number.isFinite(v)||Math.abs(v)>1e12)throw invalid('Enter a valid number.');return v;}if(f.type==='enum'){if(!f.values.includes(v))throw invalid('Choose a supported value.');return v;}return text(v,200);};
 out.value=val(node.value);
 if(node.operator==='between'){out.value2=val(node.value2);if(out.value>out.value2)throw invalid('Invalid range.');}else if(Object.hasOwn(node,'value2'))throw invalid('Unexpected second value.');
 return out;
}
function normalize(raw){
 exact(raw,['name','source','sellerIds','condition','action']);
 if(raw.source!=='AMAZON_CATALOG'||!actions.includes(raw.action))throw invalid('Unsupported source or action.');
 if(!Array.isArray(raw.sellerIds)||!raw.sellerIds.length||raw.sellerIds.length>100||new Set(raw.sellerIds).size!==raw.sellerIds.length)throw invalid('Choose 1 to 100 distinct sellers.');
 return {name:text(raw.name,120),source:raw.source,sellerIds:raw.sellerIds.map(id).sort(),condition:condition(raw.condition,0,{count:0}),action:raw.action};
}
// Three-valued logic: unknown data cannot make a negative comparison match.
function evaluate(n,row){
 if(n.children){const vals=n.children.map(c=>evaluate(c,row));return n.mode==='ALL'?(vals.includes(false)?false:vals.includes(null)?null:true):(vals.includes(true)?true:vals.includes(null)?null:false);}
 const v=row[n.field],missing=v==null||v==='';
 if(n.operator==='missing')return missing;
 if(n.operator==='present')return !missing;
 if(missing)return null;
 const f=fields[n.field];if(n.field==='buyBox'&&v==='UNKNOWN'&&n.value!=='UNKNOWN')return null;
 if(f.type==='number'&&(typeof v!=='number'||!Number.isFinite(v)))return null;
 const a=f.type==='text'?String(v).toLowerCase():v,b=f.type==='text'?n.value.toLowerCase():n.value;
 switch(n.operator){case 'eq':return a===b;case 'ne':return a!==b;case 'contains':return a.includes(b);case 'startsWith':return a.startsWith(b);case 'gt':return a>b;case 'gte':return a>=b;case 'lt':return a<b;case 'lte':return a<=b;case 'between':return a>=b&&a<=n.value2;default:return null;}
}
module.exports={fields,operators,actions,normalize,evaluate,id,invalid};
