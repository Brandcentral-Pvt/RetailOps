import React, {lazy,Suspense,useState} from 'react';
import {useRuleOptionLabels} from './useRuleDetailRead';
const TaskDetailModal=lazy(()=>import('../../tasks/components/TaskDetailModal'));

function assignmentProblem(seller) {
  if (seller.reason === 'MERCHANT_MAPPING_MISSING') {
    return 'Add this seller’s merchant IDs to the Buy Box task template.';
  }
  if (seller.reason === 'TASK_OWNER_UNAVAILABLE') {
    return 'The selected primary task owner or supervisor no longer qualifies. Open Sellers and update the designated task owner and reviewer.';
  }
  if (seller.reason === 'CANDIDATE_LIMIT') {
    return 'Too many possible assignments for this seller to check. Set the intended employee and supervisor in the published task template.';
  }
  if (seller.status === 'AMBIGUOUS') {
    return 'Several employees or supervisors have access. In Sellers, edit this account and select one Primary task owner and reviewer.';
  }
  return 'No eligible pair. Check the seller’s assigned employee, supervisor, task permissions and availability.';
}

export function TaskAssignmentPreview({routing}) {
  return <section aria-label="Task assignments">
    <h4>Task assignments</h4>
    {Array.isArray(routing?.sellers) ? <>
      <p>{routing.ready ? 'Every selected seller has one eligible employee and supervisor.' : 'Some sellers need an assignment change.'}{' '}
        If a new match needs a task, RetailOps checks the assignment again when the rule runs.</p>
      <div className="rs7-table-wrap" tabIndex={0} role="region" aria-label="Assignments by seller">
        <table className="rs7-table"><caption className="rs7-sr-only">Assignments by seller</caption>
          <thead><tr><th scope="col">Seller</th><th scope="col">Assigned employee</th><th scope="col">Reviewing supervisor</th></tr></thead>
          <tbody>{routing.sellers.map(seller => <tr key={seller.sellerId}>
            <th scope="row">{seller.sellerName}</th>
            {seller.status === 'READY'
              ? <><td>{seller.assignee.name}</td><td>{seller.reviewer.name}</td></>
              : <td colSpan={2}>{assignmentProblem(seller)}</td>}
          </tr>)}</tbody>
        </table>
      </div>
    </> : <p>Assignment details are unavailable for this preview.</p>}
  </section>;
}


function coverageLabel(routing) {
  return routing.selectedSellerCount
    ? `Evaluated ${routing.evaluatedSellerCount} of ${routing.selectedSellerCount} sellers in scope.`
    : 'No sellers were in scope.';
}

function SkippedSellers({sellers}) {
  if (!sellers?.length) return null;
  return <div>
    <h5>Skipped sellers ({sellers.length})</h5>
    <ul>{sellers.map(seller => <li key={seller.sellerId}><strong>{seller.sellerName || seller.sellerId}</strong>{' · '}{assignmentProblem(seller)}</li>)}</ul>
  </div>;
}

function ChangedAssignments({changes, api, onDenied}) {
  const [page,setPage] = useState(1);
  const [taskId,setTaskId]=useState(null);
  const pageSize = 25, pages = Math.ceil(changes.length / pageSize);
  const rows = changes.slice((page-1)*pageSize, page*pageSize);
  const sellers = useRuleOptionLabels(api, 'sellers', rows.map(row => row.sellerId), onDenied);
  return <details className="rs7-assignment-group">
    <summary>Seller assignments to review ({changes.length})</summary>
    <p>These sellers now have a different employee or supervisor. Their matching items are already attached to the tasks listed below.</p>
    <ul>{rows.map(row => <li key={JSON.stringify([row.taskId,row.sellerId])}>
      <strong>{sellers.data?.[row.sellerId] || row.sellerId}</strong> · <button type="button" className="rs7-link" aria-label={'Open task '+row.taskId} onClick={()=>setTaskId(row.taskId)}>Task {row.taskId}</button> · {row.matched} {row.matched===1?'match needs':'matches need'} review
    </li>)}</ul>
    {pages > 1 && <nav className="rs7-pagination" aria-label="Assignment review pages">
      <button type="button" disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" disabled={page===pages} onClick={()=>setPage(page+1)}>Next</button>
    </nav>}
    {taskId&&<Suspense fallback={<p role="status">Opening task…</p>}><TaskDetailModal taskId={taskId} mode="management" onClose={()=>setTaskId(null)}/></Suspense>}
  </details>;
}

export function RunSellerCoverage({routing, canReview, api, onDenied}) {
  if (!routing) return null;
  return <section aria-label="Seller coverage"><h4>Seller coverage</h4><p>{coverageLabel(routing)}</p>
    <SkippedSellers sellers={routing.skippedSellers}/>
    {canReview && routing.assignmentChanges?.length > 0 &&
      <ChangedAssignments changes={routing.assignmentChanges} api={api} onDenied={onDenied}/>}
  </section>;
}

export function GroupedAssignments({routing,sample,renderProducts}) {
  return <section aria-label="Task assignments">
    <h4>Task assignments by employee</h4>
    {!Array.isArray(routing?.groups) ? <p>Assignment details are unavailable for this preview.</p> : <>
      <p>{coverageLabel(routing)} Each matching ASIN and SKU row counts once. When the rule runs, current ownership and existing work determine which new matches go to each employee.</p>
      {routing.groups.map(group => {
        const ids = new Set(group.sellers.map(seller => seller.sellerId));
        const rows = sample.filter(row => ids.has(row.sellerId));
        return <details className="rs7-assignment-group" key={JSON.stringify([group.assignee.id,group.reviewer.id])}>
          <summary><strong>{group.assignee.name}</strong> · Supervisor {group.reviewer.name} · {ids.size} {ids.size===1?'seller':'sellers'} · {group.matched} matching {group.matched===1?'row':'rows'}</summary>
          <ul>{group.sellers.map(seller => <li key={seller.sellerId}>{seller.sellerName} · {seller.matched} matching {seller.matched===1?'row':'rows'}</li>)}</ul>
          {group.matched > 0 && <><p>Showing {rows.length} of {group.matched} matching rows in the preview sample.</p>
            {rows.length > 0 && renderProducts(rows)}</>}
        </details>;
      })}
      {routing.selectedSellerCount > 0 && routing.evaluatedSellerCount === 0 && <p>No sellers qualified for evaluation.</p>}
      <SkippedSellers sellers={routing.skippedSellers}/>
    </>}
  </section>;
}
