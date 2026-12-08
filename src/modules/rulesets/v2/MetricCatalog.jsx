import React,{useState} from 'react';

// The current user's schema is the only metric registry.
export default function MetricCatalog({sources,currentSource,onChoose}) {
  const [search,setSearch]=useState('');
  const count=sources.reduce((total,source)=>total+Object.keys(source.fields).length,0);
  const term=search.trim().toLowerCase();
  const groups=sources.map(source=>({source,fields:Object.entries(source.fields).filter(([key,field])=>
    (source.label+' '+key+' '+field.label).toLowerCase().includes(term))})).filter(group=>group.fields.length);
  return <details className="rs15-metric-catalog">
    <summary>Browse metrics ({count})</summary>
    <label>Search metrics<input type="search" placeholder="Stock, ROAS, sales, returns…" value={search}
      maxLength={100} onChange={event=>setSearch(event.target.value)}/></label>
    <p>One data source per rule. Choosing a different source switches its conditions. Your previous source draft is retained while this form is open.</p>
    <div className="rs15-metric-list" role="region" aria-label="Available rule metrics" tabIndex={0}>
      {groups.length?groups.map(({source,fields})=><section key={source.key}>
        <h4>{source.label}{currentSource===source.key?' (selected)':''}</h4>
        {fields.map(([key,field])=><button type="button" key={key} onClick={()=>onChoose(source.key,key)}
          aria-label={'Use '+field.label+' from '+source.label}>
          <span>{field.label}</span><small>{field.type==='number'?'Number':field.type==='enum'?'Choice':'Text'}</small>
        </button>)}
      </section>):<p>No authorized metrics match this search.</p>}
    </div>
  </details>;
}
