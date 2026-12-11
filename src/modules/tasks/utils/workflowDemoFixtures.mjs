// All figures, identifiers, sellers, evidence and dates are invented training
// examples. None of these objects is consumed by tasksApi or persisted.
// Each section mirrors the terminology of its specialist task work area.
const row=(cells,status,action,evidence)=>({cells,status,action,evidence});
const area=(title,instructions,columns,rows)=>({title,instructions,columns,rows:rows.map((r,i)=>({...r,id:'demo-row-'+(i+1)}))});
const sample=(brief,areas,review)=>({brief,areas,review});
const apparel='Demo Apparel',home='Demo Home',footwear='Demo Footwear';
export const workflowDemos=Object.freeze({
 TOP_ASIN_MONITORING:sample('Identify priority ASINs, investigate material performance changes, and record attributable next actions.',[
  area('Full monitoring population','Rank products by contribution to ordered revenue. Keep low coverage and unknown observations visible.',['Seller','ASIN','Current GMS','Previous GMS','Change','Rating','Stock'],[
   row([apparel,'DEMO-ASIN-01','₹48,000','₹60,000','−20%','3.8','32'],'Needs action','Review rating complaints and price / Buy Box observations before assigning a cause.','Sample seven-day sales comparison and rating snapshot.'),
   row([apparel,'DEMO-ASIN-02','₹35,000','₹30,000','+16.7%','4.4','80'],'Checked','Continue monitoring the high-contribution product.','Sample seven-day GMS report.'),
   row([home,'DEMO-ASIN-03','Unavailable','₹12,000','Unknown','4.1','Unknown'],'Waiting','Confirm reporting coverage and obtain stock observation.','Sample missing-source exception.')
  ]),
  area('Source checks and findings','Record evidence for the issue and a named next action. A decline alone is not a root cause.',['ASIN','Check','Observation','Owner'],[
   row(['DEMO-ASIN-01','Rating','3.8 / 5','Demo Brand Manager'],'Needs action','Review recent product feedback.','Illustrative review summary.'),
   row(['DEMO-ASIN-01','Buy Box','Competing offer recorded','Demo Brand Manager'],'Waiting','Check the recorded merchant; request current evidence.','Illustrative catalog snapshot.')
  ])
 ],'Review the captured reporting period, source coverage, and accountable corrective actions.'),
 BUY_BOX_RECOVERY:sample('Inspect recorded Featured Offer losses, identify suspected causes, and submit corrective actions for independent verification.',[
  area('Affected ASINs','Filter affected products and inspect stock, recorded competing merchant, and price. Owned offers are excluded from new recovery work.',['Seller','ASIN','SKU','Sold by','Current price','Channel price','Stock'],[
   row([apparel,'DEMO-ASIN-01','DEMO-SKU-01','Demo Competitor A','₹799','₹749','45'],'Needs action','Investigate price mismatch; record diagnosis and intended correction.','Illustrative recorded merchant and price observation.'),
   row([home,'DEMO-ASIN-02','DEMO-SKU-02','Demo Competitor B','₹1,099','₹1,099','0'],'Waiting','Confirm stock with the seller and request replenishment.','Sample stock report and seller follow-up.'),
   row([apparel,'DEMO-ASIN-03','DEMO-SKU-03','Demo Competitor A','₹599','₹599','62'],'Escalated','Review eligibility and record a support-case reference if available.','Example support-case reference DEMO-CASE-03.')
  ]),
  area('Corrective actions and verification','Recorded actions and trusted verification are different. A missing or stale observation cannot mark recovery.',['ASIN','Suspected cause','Action disposition','Proof status'],[
   row(['DEMO-ASIN-01','Price','Action recorded','Awaiting recheck'],'Waiting','Submit price correction for verification.','Illustrative price correction receipt.'),
   row(['DEMO-ASIN-02','Inventory','Waiting for seller','Not verified'],'Waiting','Follow up on available stock.','Illustrative seller update.'),
   row(['DEMO-ASIN-03','Eligibility','Manager escalation','Unavailable'],'Escalated','Escalate unresolved marketplace verification.','Sample unavailable-provider outcome.')
  ])
 ],'Review the action history and unresolved products. Only fresh, correctly attributed merchant evidence can establish Buy Box recovery.'),
 ASP_RECONCILIATION:sample('Compare recorded selling prices with the approved price source and follow up on mismatches.',[
  area('Price comparisons and corrections','Compare like-for-like price basis and confirm the source before documenting a mismatch.',['Seller','ASIN','Approved ASP','Recorded ASP','Difference','Case'],[
   row([apparel,'DEMO-ASIN-01','₹699','₹749','+₹50','DEMO-ASP-01'],'Needs action','Confirm price basis and request vendor correction.','Illustrative Accounting Central price comparison.'),
   row([home,'DEMO-ASIN-02','₹899','₹899','₹0','DEMO-ASP-02'],'Checked','Record that the two values agree.','Illustrative matching price observation.'),
   row([footwear,'DEMO-ASIN-03','₹1,199','₹1,149','−₹50','DEMO-ASP-03'],'Waiting','Request confirmation of the revised approved price.','Example vendor-manager handoff.')
  ]),
  area('Vendor follow-ups and rechecks','Track the correction request and independent post-correction evidence.',['Case','Requested correction','Vendor reply','Recheck'],[
   row(['DEMO-ASP-01','₹699','Acknowledged','Pending'],'Waiting','Recheck the price after the requested update.','Sample acknowledgement, not verification.'),
   row(['DEMO-ASP-03','Confirm approved ASP','Awaiting reply','Not started'],'Needs action','Follow up with the assigned vendor manager.','Sample open handoff.')
  ])
 ],'Check the original mismatch, source agreement, and subsequent corrected-price evidence.'),
 OOS_REPLENISHMENT:sample('Compare reported stock and sellability, prioritize out-of-stock products, and record replenishment follow-ups.',[
  area('Stock issues and seller follow-ups','Compare Brand Central and Vendor Central inventory with the current stored observation.',['Seller','ASIN','Brand Central units','VC units','Availability','Next supply'],[
   row([apparel,'DEMO-ASIN-01','0','0','Out of stock','3 sample days'],'Needs action','Request a replenishment date and available quantity.','Sample daily inventory comparison.'),
   row([home,'DEMO-ASIN-02','120','0','Out of stock','Not confirmed'],'Waiting','Investigate stock mismatch and inbound status.','Illustrative inventory mismatch.'),
   row([footwear,'DEMO-ASIN-03','40','40','In stock','Not needed'],'Checked','Record observed stock agreement; do not infer live sellability.','Sample matching inventory report.')
  ]),
  area('Replenishment actions and verification','Record seller response, action owner and source recheck separately.',['ASIN','Action','Expected quantity','Verification'],[
   row(['DEMO-ASIN-01','Replenishment requested','100','Pending'],'Waiting','Obtain replenishment receipt and recheck sellability.','Illustrative supply request.'),
   row(['DEMO-ASIN-02','Inventory reconciliation','120','Unknown'],'Needs action','Escalate mismatch if the next report still differs.','Sample missing stock proof.')
  ])
 ],'Review seller communication and inventory evidence. Human approval does not establish marketplace recovery.'),
 DF_ORDER_OPERATIONS:sample('Process Direct Fulfilment orders, track label batches and manifests, and resolve recorded shipment exceptions.',[
  area('Orders and processing actions','Check order deadlines and processing status before recording a source action.',['Seller','Order reference','SKU','Units','Ship by','Order status'],[
   row([apparel,'DEMO-DF-001','DEMO-SKU-01','2','Today 14:00','Ready to process'],'Needs action','Confirm packing and request shipping label.','Illustrative order snapshot.'),
   row([home,'DEMO-DF-002','DEMO-SKU-02','1','Today 16:00','Label ready'],'Waiting','Include in the next manifest batch.','Sample label receipt.'),
   row([apparel,'DEMO-DF-003','DEMO-SKU-03','3','Today 12:00','Exception'],'Escalated','Record carrier or order exception and follow up.','Illustrative shipment exception.')
  ]),
  area('Label batches and manifests','Keep label download attempts separate from shipment confirmation.',['Batch reference','Orders','Labels','Manifest','Pickup'],[
   row(['DEMO-LABEL-01','2','2 ready','DEMO-MAN-01','Awaiting carrier'],'Waiting','Record pickup confirmation when available.','Illustrative label and manifest records.'),
   row(['DEMO-LABEL-02','1','1 failed','Not created','Not confirmed'],'Needs action','Investigate failed label attempt.','Sample partial failure.')
  ])
 ],'Review order identities, source processing evidence, label exceptions and manifest or pickup confirmation.'),
 PO_LIFECYCLE:sample('Review purchase order lines, quantities, confirmation, invoices and accountable follow-up requests.',[
  area('PO lines and processing','Inspect the approved purchase order source and record line-level discrepancies.',['Seller','PO reference','SKU','Ordered','Confirmed','Invoiced','Due'],[
   row([apparel,'DEMO-PO-001','DEMO-SKU-01','100','80','0','Sample day 2'],'Needs action','Confirm remaining 20 units with the seller.','Illustrative PO line.'),
   row([home,'DEMO-PO-002','DEMO-SKU-02','60','60','60','Sample day 3'],'Checked','Review invoice and quantity evidence.','Sample matching invoice line.'),
   row([footwear,'DEMO-PO-003','DEMO-SKU-03','150','150','100','Sample day 1'],'Waiting','Ask Accounts to confirm remaining 50 units.','Illustrative invoice mismatch.')
  ]),
  area('Invoice and follow-up requests','Keep open requests visible until the corresponding line is confirmed.',['PO reference','Request','Owner','Reference'],[
   row(['DEMO-PO-001','Quantity confirmation','Demo Brand Manager','DEMO-FU-01'],'Waiting','Follow up on partial confirmation.','Sample supplier acknowledgement.'),
   row(['DEMO-PO-003','Invoice reconciliation','Demo Accounts','DEMO-FU-02'],'Needs action','Check invoice quantity and corrected source record.','Illustrative Accounts request.')
  ])
 ],'Review PO quantities, confirmed lines, invoice evidence and outstanding requests.'),
 SUPPORT_CASES:sample('Record Amazon support cases and accountable follow-ups without treating a ticket as confirmed resolution.',[
  area('Support cases and follow-ups','Track issue, case reference, status, response and next follow-up.',['Seller','Case reference','Issue','Last response','Next follow-up'],[
   row([apparel,'DEMO-CASE-001','Listing suppression','Awaiting Amazon','Today 15:00'],'Waiting','Follow up with support using the recorded case reference.','Illustrative case correspondence.'),
   row([home,'DEMO-CASE-002','Buy Box eligibility','More evidence requested','Today 16:00'],'Needs action','Prepare the requested relevant evidence.','Sample support response.'),
   row([footwear,'DEMO-CASE-003','Catalog detail correction','Correction acknowledged','Tomorrow'],'Checked','Check the current source before confirming closure.','Sample case acknowledgement.')
  ]),
  area('Recorded support actions','An internal reference does not open an actual marketplace ticket.',['Case reference','Action','Owner','Next action'],[
   row(['DEMO-CASE-001','Reminder recorded','Demo Brand Manager','Check reply'],'Waiting','Record a dated external follow-up.','Illustrative support note.')
  ])
 ],'Review exact correspondence and any independently observed final outcome.'),
 SELLER_COMMUNICATION:sample('Track seller questions, replies, unresolved dependencies and follow-up deadlines.',[
  area('Seller conversations','Inspect the conversation context and record the requested action or response.',['Seller','Conversation','Topic','Last reply','Next follow-up'],[
   row([apparel,'DEMO-CONV-001','Inventory report','Report pending','Today 14:30'],'Waiting','Ask for the revised stock report.','Illustrative seller message.'),
   row([home,'DEMO-CONV-002','Price approval','Approval received','Today 16:00'],'Needs action','Record the approved price and route the correction.','Sample seller approval.'),
   row([footwear,'DEMO-CONV-003','Catalog information','Details provided','Not needed'],'Checked','Record the completed response and closure reason.','Illustrative reply summary.')
  ]),
  area('Replies and next actions','Document externally performed actions; the preview never sends messages.',['Conversation','Requested action','Responsible person'],[
   row(['DEMO-CONV-001','Send latest inventory file','Demo Seller Contact'],'Waiting','Record a follow-up deadline.','Sample request note.'),
   row(['DEMO-CONV-002','Validate approved price','Demo Brand Manager'],'Needs action','Confirm the matching catalog record.','Sample approval reference.')
  ])
 ],'Review the conversation evidence, response accuracy and any remaining seller dependencies.'),
 MANAGEMENT_REQUEST:sample('Complete a priority assignment against its stated objective, acceptance criteria and deliverables.',[
  area('Assignment brief and deliverables','Review the objective and required output before performing work.',['Deliverable','Acceptance criteria','Owner','Example output'],[
   row(['Catalog audit','Check ten sample product records','Demo Brand Manager','Audit checklist'],'Checked','Record the completed checks and findings.','Illustrative audit summary.'),
   row(['Correction plan','List affected items and responsible owner','Demo Brand Manager','Correction register'],'Needs action','Prepare specific corrective actions.','Sample correction table.'),
   row(['Final proof','Include relevant before/after evidence','Demo Brand Manager','Evidence pending'],'Waiting','Attach approved proof in the real workflow.','Example evidence requirement, no file attached.')
  ]),
  area('Work notes and evidence','A required deliverable must be supported by the task evidence in the real workspace.',['Output','Example note','Evidence type'],[
   row(['Audit summary','Ten sample rows reviewed','Checklist'],'Checked','Review findings against the acceptance criteria.','Synthetic checklist example.'),
   row(['Correction register','Three example rows require action','Work note'],'Needs action','Complete the requested correction plan.','Synthetic work note.')
  ])
 ],'Review the deliverable, acceptance criteria and actual submitted files before approval or rework.'),
 LISTING_MANUAL:sample('Prepare exact manual listing content changes and record processing and subsequent verification.',[
  area('Listing changes and checks','Compare the existing and proposed content field before approving any change.',['Seller','ASIN','Field','Current value','Proposed value'],[
   row([apparel,'DEMO-ASIN-01','Title','Cotton Shirt','Men Cotton Regular Fit Shirt'],'Needs action','Review title accuracy and category style requirements.','Illustrative before/after field diff.'),
   row([home,'DEMO-ASIN-02','Bullet point','Premium product','Machine washable fabric'],'Waiting','Confirm the product-specific fabric claim.','Sample product specification check.'),
   row([footwear,'DEMO-ASIN-03','Colour','Blue','Navy Blue'],'Checked','Record the exact approved correction.','Illustrative approved content diff.')
  ]),
  area('Processing and verification','Record processing separately from independently observed live content.',['ASIN','Change','Processing','Verification'],[
   row(['DEMO-ASIN-01','Title','Not submitted','Pending'],'Needs action','Prepare the approved field change.','Sample draft.'),
   row(['DEMO-ASIN-03','Colour','Processed','Awaiting observation'],'Waiting','Check the live listing in the real workflow.','Illustrative processing receipt.')
  ])
 ],'Review exact field differences and proof. A processing receipt alone is not a verified listing change.'),
 LISTING_BULK:sample('Review category flat-file changes, upload processing results and verify affected listing fields.',[
  area('Bulk update batches','Check the approved category and field list before reviewing row-level changes.',['Batch','Seller','SKU','Field','Proposed value','Processing'],[
   row(['DEMO-BATCH-01',apparel,'DEMO-SKU-01','Size','Medium','Accepted'],'Waiting','Verify the observed listing value.','Sample accepted processing row.'),
   row(['DEMO-BATCH-01',apparel,'DEMO-SKU-02','Colour','Black','Rejected'],'Needs action','Review the illustrative invalid-value error.','Example rejected processing row.'),
   row(['DEMO-BATCH-01',apparel,'DEMO-SKU-03','Material','Cotton','Pending'],'Waiting','Check upload processing status.','Illustrative pending row.')
  ]),
  area('Upload results and listing checks','Reconcile all input rows with their processing result; do not fabricate upload success.',['Batch','Rows','Accepted','Rejected','Pending'],[
   row(['DEMO-BATCH-01','3','1','1','1'],'Needs action','Correct rejected rows and recheck accepted changes.','Illustrative processing report summary.')
  ])
 ],'Review the exact file/row evidence, rejected changes and later listing observations.'),
 GMS_ANALYSIS:sample('Compare seller-level ordered revenue with previous periods and approved targets, then record actions.',[
  area('Sales and targets','Use equivalent periods and show target gaps rather than inventing a cause.',['Seller','Current GMS','Previous GMS','Target','Attainment','Gap'],[
   row([apparel,'₹1,20,000','₹1,50,000','₹1,60,000','75%','−₹40,000'],'Needs action','Investigate the largest product contribution decline.','Illustrative equivalent-period report.'),
   row([home,'₹90,000','₹80,000','₹90,000','100%','₹0'],'Checked','Record target attainment and monitor risks.','Sample approved target comparison.'),
   row([footwear,'₹45,000','Unavailable','₹60,000','75%','−₹15,000'],'Waiting','Confirm the missing comparison period.','Illustrative coverage gap.')
  ]),
  area('Performance findings and actions','Record evidence, a hypothesis and an accountable next action.',['Seller','Finding','Owner','Action'],[
   row([apparel,'20% period revenue decline','Demo Brand Manager','Review top ASINs'],'Needs action','Check stock, Buy Box and price signals.','Sample performance finding.'),
   row([footwear,'Missing prior-period source','Demo Brand Manager','Request report'],'Waiting','Resolve source coverage before comparing growth.','Sample coverage issue.')
  ])
 ],'Review comparable reporting periods, approved targets, data coverage and proposed actions.'),
 ADS_WALLET_REPORT:sample('Prepare the daily advertising performance and wallet report with attributable observations and seller delivery.',[
  area('Advertising performance by seller','Compare spend, ad sales and observed efficiency. Figures below are synthetic.',['Seller','Spend','Ad sales','Orders','ACoS','ROAS'],[
   row([apparel,'₹2,000','₹10,000','20','20%','5.00'],'Checked','Record the sample performance summary.','Illustrative advertising facts.'),
   row([home,'₹1,500','₹4,500','9','33.3%','3.00'],'Needs action','Review high-spend campaigns and conversion.','Illustrative efficiency finding.'),
   row([footwear,'₹500','₹2,000','5','25%','4.00'],'Checked','Continue monitoring spend.','Illustrative advertising report.')
  ]),
  area('Wallet observations','Keep wallet balance and funding evidence separate from performance.',['Seller','Observed balance','Sample daily spend','Funding status'],[
   row([apparel,'₹8,000','₹2,000','Available'],'Checked','Record observation time and source.','Sample wallet observation.'),
   row([home,'₹300','₹1,500','Funding follow-up'],'Needs action','Request balance confirmation and approved funding.','Illustrative low-balance warning.'),
   row([footwear,'Unavailable','₹500','Unknown'],'Waiting','Obtain attributed wallet observation.','Sample missing-wallet evidence.')
  ]),
  area('Report delivery and review','The preview cannot send a seller report or make a payment.',['Seller','Report package','Delivery evidence'],[
   row([apparel,'DEMO-ADS-REPORT','Not delivered'],'Waiting','Review the approved share package.','Synthetic package reference.')
  ])
 ],'Review financial source coverage, wallet evidence, attributed exceptions and the approved seller-facing package.'),
 GMS_DAILY_REPORT:sample('Prepare the daily seller sales report, compare equivalent periods and approved targets, and document exceptions.',[
  area('Sales performance by period','Use closed reporting periods and approved targets; do not interpret missing data as zero.',['Seller','Yesterday GMS','MTD GMS','Month target','Attainment','Previous month equivalent'],[
   row([apparel,'₹12,000','₹1,20,000','₹3,00,000','40%','₹1,05,000'],'Checked','Record equivalent-period growth and target progress.','Illustrative daily sales report.'),
   row([home,'₹6,000','₹72,000','₹2,00,000','36%','₹90,000'],'Needs action','Investigate lower sales contribution.','Sample comparison exception.'),
   row([footwear,'Unavailable','₹50,000','₹1,50,000','33.3%','₹48,000'],'Waiting','Obtain missing yesterday sales evidence.','Illustrative incomplete source.')
  ]),
  area('ASIN investigation and exceptions','Identify accountable next steps for observed sales gaps.',['ASIN','Seller','Issue','Owner'],[
   row(['DEMO-ASIN-02',home,'Lower ordered revenue','Demo Brand Manager'],'Needs action','Review stock and competing offer observations.','Illustrative ASIN sales finding.')
  ]),
  area('Report delivery and review','Inspect the approved report package and recorded delivery status.',['Seller','Report reference','Delivery status'],[
   row([apparel,'DEMO-GMS-REPORT','Awaiting review'],'Waiting','Review and approve in the real workflow before delivery.','Synthetic report package.')
  ])
 ],'Review equivalent periods, target comparison, ASIN findings, exception owners and delivery evidence.')
});
export const workflowDemo=key=>Object.hasOwn(workflowDemos,key)?workflowDemos[key]:null;
