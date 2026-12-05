'use strict';
// The source map is closed over the canonical registry. No request value can
// become a table or column identifier. Use actual sealed UTC receipts rather
// than legacy GetEnvDate timestamps or arbitrary task status updates.
const RECEIPTS=Object.freeze([
 ['MANAGEMENT_REQUEST','PemsR4ManagementSubmissions','PemsR4ManagementReviews','ReviewedAtUtc'],
 ['BUY_BOX_RECOVERY','PemsR5BuyBoxSubmissions','PemsR5WorkReviews','CreatedAtUtc'],
 ['OOS_REPLENISHMENT','PemsR6OosSubmissions','PemsR6OosReviews','CreatedAtUtc'],
 ['ASP_RECONCILIATION','PemsR7Submissions',null,null],
 ['SUPPORT_CASES|SELLER_COMMUNICATION','PemsR8Submissions','PemsR8Reviews','CreatedAtUtc'],
 ['DF_ORDER_OPERATIONS','PemsR9Submissions','PemsR9Reviews','ReviewedAtUtc'],
 ['PO_LIFECYCLE','PemsR10Submissions','PemsR10Reviews','ReviewedAtUtc'],
 ['LISTING_MANUAL|LISTING_BULK','PemsR11Submissions','PemsR11Reviews','ReviewedAtUtc'],
 ['TOP_ASIN_MONITORING|GMS_ANALYSIS','PemsR12Submissions','PemsR12Reviews','ReviewedAtUtc'],
 ['ADS_WALLET_REPORT|GMS_DAILY_REPORT','PemsR13Submissions','PemsR13Reviews','ReviewedAtUtc']
].map(Object.freeze));
const where=profiles=>"t.ProfileKey IN("+profiles.split('|').map(p=>"'"+p+"'").join(',')+")";
const submissions=RECEIPTS.map(([profiles,table])=>
 'SELECT s.Id,s.TaskRevision,s.SubmittedBy,s.SubmittedAtUtc FROM dbo.'+table+' s WHERE s.TaskInstanceId=t.Id AND '+where(profiles)).join(' UNION ALL ');
const reviews=RECEIPTS.filter(r=>r[2]).map(([profiles,,table,time])=>
 'SELECT r.Id,r.ReviewerId,r.Decision,r.'+time+' ReviewedAtUtc FROM dbo.'+table+' r WHERE r.TaskInstanceId=t.Id AND r.SubmissionId=sub.Id AND '+where(profiles)).concat([
 // R7 can approve a submission with no exception rows, so use the immutable
 // task-level review transition rather than counting item decisions as reviews.
 "SELECT a.Id,a.ActorId ReviewerId,CASE a.Action WHEN 'R7_DISPUTE_APPROVED' THEN 'APPROVE_WORK' ELSE 'RETURN_REWORK' END Decision,a.CreatedAtUtc ReviewedAtUtc FROM dbo.PemsTaskCoreAudit a WHERE t.ProfileKey='ASP_RECONCILIATION' AND a.ResourceKind='TASK' AND a.ResourceId=t.Id AND a.TaskInstanceId=t.Id AND a.Action IN('R7_DISPUTE_APPROVED','R7_DISPUTE_REWORK') AND JSON_VALUE(a.DetailsJson,'$.submissionId')=sub.Id"
]).join(' UNION ALL ');
function query(internalReady){
 const team=internalReady?" UNION ALL SELECT t.Id taskId,'team' kind,i.TeamId groupId,i.TeamName label FROM #R14Selected t JOIN dbo.PemsTaskInternalScopes i ON i.TaskId=t.Id WHERE @r27Group='team'":"";
 return "SELECT COUNT_BIG(*) total FROM #R14Selected; "+
 "IF (SELECT COUNT_BIG(*) FROM #R14Selected)<=5000 BEGIN "+
 "SELECT t.Id id,t.ProfileKey profileKey,t.Status status,t.AssignedTo assignedTo,t.ReviewerId reviewerId,t.AssigneeName assigneeName,t.ReplacementOccurrenceUtc occurrenceAtUtc,t.DueDate dueAtUtc, "+
 "sub.Id submissionId,sub.SubmittedBy submittedBy,sub.SubmittedAtUtc submittedAtUtc,sub.SubmissionCount submissionCount,r.ReviewerId reviewedBy,r.Decision decision,r.ReviewedAtUtc reviewedAtUtc,r.ReviewCount reviewCount "+
 "FROM #R14Selected t OUTER APPLY(SELECT TOP(1) x.*,COUNT_BIG(*) OVER() SubmissionCount FROM ("+submissions+") x ORDER BY x.TaskRevision DESC,x.Id DESC) sub "+
 "OUTER APPLY(SELECT TOP(1) x.*,COUNT_BIG(*) OVER() ReviewCount FROM ("+reviews+") x ORDER BY x.ReviewedAtUtc DESC,x.Id DESC) r; "+
 "SELECT t.Id taskId,'seller' kind,b.SellerId groupId,s.Name label FROM #R14Selected t JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id JOIN #R14Allowed a ON a.Id=b.SellerId JOIN dbo.Sellers s ON s.Id=b.SellerId WHERE @r27Group='seller'"+team+"; END; "+
 "DROP TABLE #R14Selected;DROP TABLE #R14Scope;DROP TABLE #R14Allowed;";
}
module.exports={RECEIPTS,query};
