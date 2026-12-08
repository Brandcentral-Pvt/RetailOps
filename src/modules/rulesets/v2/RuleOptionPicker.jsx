import React, {useEffect, useId, useState} from 'react';

const PAGE_SIZE = 12;
const optionText = row => row.version != null ? row.name + ' (version ' + row.version + ')' : row.name;

export default function RuleOptionPicker({label, choose, noun, collection, load, selected, onChange, onDenied, max = 1}) {
  const panelId = useId();
  const [open,setOpen] = useState(false);
  const [search,setSearch] = useState('');
  const [page,setPage] = useState(1);
  const [retry,setRetry] = useState(0);
  const [result,setResult] = useState(null);
  const [known,setKnown] = useState({});
  const [lookupError,setLookupError] = useState('');
  const [hydrating,setHydrating] = useState(false);
  const selectionKey = JSON.stringify(selected);
  const listKey = JSON.stringify([search,page,retry]);
  const pageResult = open && result?.key === listKey ? result : null;
  const onDeniedRef = React.useRef(onDenied);
  useEffect(() => { onDeniedRef.current = onDenied; }, [onDenied]);

  useEffect(() => {
    const ids = JSON.parse(selectionKey);
    const controller = new AbortController();
    setLookupError('');
    setHydrating(ids.length > 0);
    if (!ids.length) { setKnown({}); return undefined; }
    load({ ids, limit: 100, signal:controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setKnown(Object.fromEntries(data[collection].map(row => [row.id, optionText(row)])));
    }).catch(error => {
      if (controller.signal.aborted) return;
      setKnown({});
      setLookupError(error.message || 'Could not load the current selection.');
      if ([401,403].includes(error.status)) onDeniedRef.current?.(error);
    }).finally(() => { if (!controller.signal.aborted) setHydrating(false); });
    return () => controller.abort();
  }, [selectionKey,load,collection,retry]);

  useEffect(() => {
    if (!open) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      load({ page, limit: PAGE_SIZE, search:search.trim(), signal:controller.signal }).then(data => {
        if (!controller.signal.aborted) setResult({ key:listKey, rows:data[collection], total:data.pagination.total });
      }).catch(error => {
        if (controller.signal.aborted) return;
        setResult({ key:listKey, error:error.message || 'Could not load options.' });
        if ([401,403].includes(error.status)) { setKnown({}); onDeniedRef.current?.(error); }
      });
    },search ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [page,search,open,load,collection,listKey]);

  function toggle(row) {
    if (max === 1) {
      onChange([row.id]); setOpen(false);
    } else {
      onChange(selected.includes(row.id) ? selected.filter(id => id !== row.id) : [...selected,row.id]);
    }
    setKnown(current => ({ ...current, [row.id]:optionText(row) }));
  }
  const selectedName = id => Object.hasOwn(known,id) ? known[id] : (hydrating ? 'Loading selection' : 'Unavailable ' + noun + ' (' + id + ')');
  return <fieldset className="rs7-picker">
    <legend>{label}</legend>
    {selected.length > 0 && <ul className="rs7-selection" aria-label={'Selected ' + label.toLowerCase()}>
      {selected.map(id => <li key={id}><span>{selectedName(id)}</span>
        <button type="button" aria-label={'Remove ' + selectedName(id)} onClick={() => onChange(selected.filter(x => x !== id))}>×</button>
      </li>)}
    </ul>}
    {lookupError && <p className="rs7-error" role="alert">{lookupError} <button type="button" onClick={() => setRetry(v=>v+1)}>Retry</button></p>}
    <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => {
      setResult(null); setOpen(v => !v); setPage(1); setSearch('');
    }}>{open ? 'Close choices' : choose}</button>
    {open && <div id={panelId} className="rs7-picker-panel">
      <label>Search {label.toLowerCase()}<input type="search" value={search} maxLength={100}
        onChange={e => { setSearch(e.target.value); setPage(1); }}/></label>
      {!pageResult ? <p role="status">Loading choices…</p> : pageResult.error ?
        <p className="rs7-error" role="alert">{pageResult.error} <button type="button" onClick={() => setRetry(v=>v+1)}>Retry</button></p> :
        <>
          <div className="rs7-option-list">
            {pageResult.rows.map(row => <label className="rs7-option" key={row.id}>
              <input type={max === 1 ? 'radio' : 'checkbox'} name={max === 1 ? panelId : undefined}
                checked={selected.includes(row.id)} disabled={!selected.includes(row.id) && max > 1 && selected.length >= max}
                onChange={() => toggle(row)}/><span>{optionText(row)}</span>
            </label>)}
            {!pageResult.rows.length && <p role="status">{search ? 'No matching choices.' : 'No available choices.'}</p>}
          </div>
          {(page > 1 || pageResult.total > PAGE_SIZE) && <div className="rs7-pager">
            <button type="button" onClick={() => setPage(n => n-1)} disabled={page===1}>Previous choices</button>
            <span>Page {page} of {Math.max(1,Math.ceil(pageResult.total / PAGE_SIZE))}</span>
            <button type="button" onClick={() => setPage(n => n+1)} disabled={page * PAGE_SIZE >= pageResult.total}>Next choices</button>
          </div>}
        </>}
    </div>}
  </fieldset>;
}
