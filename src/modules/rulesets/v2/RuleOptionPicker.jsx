import React, {useEffect, useId, useRef, useState} from 'react';

const PAGE_SIZE = 12;
const optionText = row => row.version != null ? row.name + ' (version ' + row.version + ')' : row.name;

export default function RuleOptionPicker({label, choose, noun, collection, load, selected, onChange, onDenied, max = 1}) {
  const panelId = useId();
  const chooseButton = useRef(null);
  const [open,setOpen] = useState(false);
  const [search,setSearch] = useState('');
  const [page,setPage] = useState(1);
  const [retry,setRetry] = useState(0);
  const [result,setResult] = useState(null);
  const [lookup,setLookup] = useState(null);
  const [permissionError,setPermissionError] = useState('');
  const selectionKey = JSON.stringify(selected);
  const lookupKey = JSON.stringify([collection,selectionKey,retry]);
  const selectedResult = lookup?.key === lookupKey ? lookup : null;
  const listKey = JSON.stringify([search,page,retry]);
  const pageResult = open && result?.key === listKey ? result : null;
  const onDeniedRef = useRef(onDenied);
  useEffect(() => { onDeniedRef.current = onDenied; }, [onDenied]);

  useEffect(() => {
    const ids = JSON.parse(selectionKey);
    if (!ids.length || permissionError) return undefined;
    const controller = new AbortController();
    load({ ids, limit: 100, signal:controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      const names = Object.fromEntries(data[collection].map(row => [row.id, optionText(row)]));
      setLookup({ key:lookupKey, names });
    }).catch(error => {
      if (controller.signal.aborted) return;
      setLookup({ key:lookupKey, error:error.message || 'Could not load the current selection.' });
      if ([401,403].includes(error.status)) {
        setPermissionError(error.message || 'Access to these choices has changed.');
        onDeniedRef.current?.(error);
      }
    });
    return () => controller.abort();
  }, [selectionKey,lookupKey,load,collection,permissionError]);

  useEffect(() => {
    if (!open || permissionError) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      load({ page, limit: PAGE_SIZE, search:search.trim(), signal:controller.signal }).then(data => {
        if (!controller.signal.aborted) setResult({ key:listKey, rows:data[collection], total:data.pagination.total });
      }).catch(error => {
        if (controller.signal.aborted) return;
        setResult({ key:listKey, error:error.message || 'Could not load options.' });
        if ([401,403].includes(error.status)) {
          setPermissionError(error.message || 'Access to these choices has changed.');
          onDeniedRef.current?.(error);
        }
      });
    },search ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [page,search,open,load,collection,listKey,permissionError]);

  function toggle(row) {
    if (max === 1) {
      onChange([row.id]); setOpen(false); chooseButton.current?.focus();
    } else {
      onChange(selected.includes(row.id) ? selected.filter(id => id !== row.id) : [...selected,row.id]);
    }
  }
  function selectedName(id) {
    if (!permissionError && !selectedResult) return 'Loading selection';
    const names = !permissionError && selectedResult?.names;
    return names && Object.hasOwn(names,id) ? names[id] : 'Unavailable ' + noun + ' (' + id + ')';
  }
  function retryLoad() { setPermissionError(''); setRetry(n => n + 1); }
  const lookupError = permissionError || selectedResult?.error;
  return <fieldset className="rs7-picker">
    <legend>{label}</legend>
    {selected.length > 0 && <ul className="rs7-selection" aria-label={'Selected ' + label.toLowerCase()}>
      {selected.map(id => <li key={id}><span>{selectedName(id)}</span>
        <button type="button" aria-label={'Remove ' + selectedName(id)} onClick={() => onChange(selected.filter(x => x !== id))}>×</button>
      </li>)}
    </ul>}
    {lookupError && <p className="rs7-error" role="alert">{lookupError} <button type="button" onClick={retryLoad}>Retry</button></p>}
    {!permissionError && <button type="button" ref={chooseButton} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => {
      setResult(null); setOpen(v => !v); setPage(1); setSearch('');
    }}>{open ? 'Close choices' : choose}</button>}
    {open && !permissionError && <div id={panelId} className="rs7-picker-panel">
      <label>Search {label.toLowerCase()}<input type="search" value={search} maxLength={100}
        onChange={e => { setSearch(e.target.value); setPage(1); }}/></label>
      {!pageResult ? <p role="status">Loading choices…</p> : pageResult.error ?
        <p className="rs7-error" role="alert">{pageResult.error} <button type="button" onClick={retryLoad}>Retry</button></p> :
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
