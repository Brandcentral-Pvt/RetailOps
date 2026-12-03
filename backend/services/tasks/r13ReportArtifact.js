'use strict';
const report=require('./r13ReportPolicy');
const esc=v=>String(v??'Unknown').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const text=v=>esc(v);
const num=v=>v==null?'Unknown':String(v);
const money=v=>v==null?'Unknown':'INR '+num(v);
const pct=v=>v==null?'Not comparable':num(v)+'%';
const period=x=>x?.period?x.period.from+' to '+x.period.to:'Not applicable';
function table(headers,rows){return '<table><thead><tr>'+headers.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';}
function metricRow(name,r){return [name,period(r),money(r?.metrics?.orderedRevenue),num(r?.metrics?.orderedUnits),money(r?.metrics?.shippedRevenue),num(r?.metrics?.shippedUnits),money(r?.metrics?.asp),r?.status||'UNKNOWN',r?.expectedDays?r.observedDays+'/'+r.expectedDays:'N/A'];}
function build({source,wallet,narrative,readiness,profileKey,reportDate,captureHash,revision}){
 const title=profileKey==='ADS_WALLET_REPORT'?'Advertising & Wallet Daily Report':'GMS Daily Business Report';
 const main=profileKey==='ADS_WALLET_REPORT'?
 '<h2>Advertising performance</h2>'+table(['Period','Ad spend','Ad sales','Ads report total sales','ACoS','TACoS','ROAS','Coverage'],[[source.performancePeriod.from,money(source.ads?.totals?.spend),money(source.ads?.totals?.sales),money(source.ads?.totals?.totalSales),pct(source.ads?.ratios?.acos?.value),pct(source.ads?.ratios?.tacos?.value),num(source.ads?.ratios?.roas?.value),source.ads?.status]])+
 '<p>Ads source: '+esc(source.ads?.source||'Unavailable')+'. TACoS uses the Ads report total-sales denominator.</p><h2>Ads wallet observation</h2>'+
 table(['Balance','Observed at (UTC)','Status','Threshold','Recharge status'],[[wallet?.balanceMinor==null?'Unknown':money((wallet.balanceMinor/100).toFixed(2)),wallet?.balanceObservedAtUtc,wallet?.status,wallet?.thresholdMinor==null?'Not configured':money((wallet.thresholdMinor/100).toFixed(2)),wallet?.recharge?.state||'No claim recorded']])+
 '<h2>Canonical sales for reporting day</h2>'+table(['Period','Dates','Ordered revenue','Ordered units','Shipped revenue','Shipped units','ASP','Coverage','Observed days'],[metricRow('Performance',source.sales)]):
 '<h2>Sales by reporting period</h2>'+table(['Period','Dates','Ordered revenue','Ordered units','Shipped revenue','Shipped units','ASP','Coverage','Observed days'],Object.entries(source.periods).map(([name,r])=>metricRow(name,r)))+
 '<h2>Equivalent-period comparisons</h2>'+table(['Comparison','Growth','Revenue variance','Status'],Object.entries(source.comparisons).map(([k,v])=>[k,pct(v.growthPct),money(v.variance),v.status]))+
 '<h2>Monthly target achievement</h2>'+table(['Closed MTD ordered revenue','Full-month target','Achievement','Status'],[[money(source.target?.actual),money(source.target?.target),pct(source.target?.achievementPct),source.target?.status]])+
 '<p>Achievement is not pacing. Today is explicitly partial when present. ASP is ordered revenue divided by ordered units.</p>'+
 '<h2>ASIN investigation</h2><p>'+esc(source.asins?.knownItems)+' of '+esc(source.asins?.eligibleItems)+' eligible catalog items have comparable current observed coverage. Unknown items: '+esc(source.asins?.unknownItems)+'. Newly positive does not prove a newly launched listing.</p>'+
 ['top','lowest','declining','newlyPositive','unknownExamples'].map(k=>'<h3>'+esc(k)+'</h3>'+table(['ASIN','Title','Current ordered revenue','Prior ordered revenue','Growth','Coverage'],(source.asins?.[k]||[]).map(r=>[r.asin,r.title,money(r.currentRevenue),money(r.previousRevenue),pct(r.growthPct),r.coverage]))).join('');
 // Share only the exact seller's metrics and explicitly entered seller-facing
 // summary. Internal findings, actors, provider account IDs, raw receipts and
 // other sellers' data are excluded by construction.
 const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; base-uri &apos;none&apos;; form-action &apos;none&apos;"><title>'+esc(title)+'</title><style>body{font:14px/1.5 system-ui,sans-serif;color:#172b45;max-width:1120px;margin:32px auto;padding:0 20px}h1{font-size:26px;margin:8px 0}h2{font-size:18px;margin-top:26px;border-bottom:1px solid #b6c4d6;padding-bottom:6px}h3{font-size:15px}table{border-collapse:collapse;width:100%;margin:12px 0;table-layout:auto}th,td{border:1px solid #d2dbe5;padding:8px;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#edf2f8}p{white-space:pre-wrap;overflow-wrap:anywhere}.meta{color:#4a607a;font-size:12px}@media print{body{margin:0;max-width:none;padding:0;font-size:10pt}table{break-inside:auto}tr{break-inside:avoid}th{background:#eee!important}}</style></head><body><p class="meta">RETAILOPS | DAILY BUSINESS REPORT</p><h1>'+esc(title)+'</h1><p><strong>'+esc(source.sellerName)+'</strong> | Report date '+esc(reportDate)+' | INR / Asia/Kolkata</p><p class="meta">Source capture '+esc(source.capturedAtUtc)+' UTC | Revision '+esc(revision)+' | Source digest '+esc(captureHash)+'</p>'+main+
 '<h2>Seller-facing summary and actions</h2><p>'+esc(narrative.shareSummary)+'</p><h2>Coverage and exceptions</h2><p>'+esc(readiness.exceptions.length?readiness.exceptions.join(', '):'No exceptions flagged by the selected source contract.')+'</p><p class="meta">Prepared from recorded source observations. Missing values remain unknown; manual wallet or report observations are not independent external verification. This artifact is not proof of delivery or business recovery.</p></body></html>';
 const fileName='retailops-'+(profileKey==='ADS_WALLET_REPORT'?'ads-wallet':'gms')+'-'+reportDate+'-'+source.sellerId.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,50)+'-r'+revision+'.html';
 return {html,fileName,hash:report.bytesHash(html)};
}
module.exports={build};
