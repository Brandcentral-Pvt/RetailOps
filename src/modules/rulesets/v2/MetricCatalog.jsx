import React,{useState} from 'react';

// The current user's schema is the only metric registry.
export default function MetricCatalog({sources,currentSource,onChoose}) {
  const [search,setSearch]=useState('');
  const [sourceFilter,setSourceFilter]=useState('ALL');
  const count=sources.reduce((total,source)=>total+Object.keys(source.fields).length,0);
  const term=search.trim().toLowerCase();
  const groups=sources.filter(source=>sourceFilter==='ALL'||source.key===sourceFilter).map(source=>({source,fields:Object.entries(source.fields).filter(([key,field])=>
    (source.label+' '+key+' '+field.label).toLowerCase().includes(term))})).filter(group=>group.fields.length);
  return <details className="rs15-metric-catalog">
    <summary>Browse metrics ({count})</summary>
    <div className="rs16-metric-tools">
      <label>Search metrics<input type="search" placeholder="Stock, ROAS, sales, returns…" value={search}
        maxLength={100} onChange={event=>setSearch(event.target.value)}/></label>
      <label>Metric source<select aria-label="Metric source" value={sourceFilter} onChange={event=>setSourceFilter(event.target.value)}>
        <option value="ALL">All authorized sources</option>
        {sources.map(source=><option key={source.key} value={source.key}>{source.label}</option>)}
      </select></label>
    </div>
    <div className="rs16-metric-caption"><span>{groups.reduce((total,group)=>total+group.fields.length,0)} matching metrics</span>
      {(search||sourceFilter!=='ALL')&&<button type="button" className="rs7-link" onClick={()=>{setSearch('');setSourceFilter('ALL');}}>Clear metric filters</button>}</div>
    <p>Select a single or combined data source. Changing source retains the previous source draft while this editor is open.</p>
    <div className="rs15-metric-list" role="region" aria-label="Available rule metrics" tabIndex={0}>
      {groups.length?groups.map(({source,fields})=><section key={source.key}>
        <h4>{source.label}{currentSource===source.key?' (selected)':''}<span>{fields.length}</span></h4>
        {fields.map(([key,field])=><button type="button" key={key} onClick={()=>onChoose(source.key,key)}
          aria-label={'Use '+field.label+' from '+source.label}>
          <span>{field.label}</span><small>{field.type==='number'?'Number':field.type==='enum'?'Choice':'Text'}</small>
        </button>)}
      </section>):<p>No authorized metrics match this search.</p>}
    </div>
  </details>;
}
