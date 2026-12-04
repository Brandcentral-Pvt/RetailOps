'use strict';
// Reviewed public process references, checked 2026-12-04. These are draft guidance,
// not account-specific authorization, Amazon certification or an executable policy.
const SOURCES = {
  "onboarding": {
    "label": "Amazon SP-API onboarding and account roles",
    "url": "https://developer-docs.amazon.com/sp-api/docs/onboarding-overview"
  },
  "listings": {
    "label": "Amazon product listings guide",
    "url": "https://developer-docs.amazon.com/sp-api/lang-en_EN/docs/manage-product-listings-guide"
  },
  "offers": {
    "label": "Amazon SP-API notification types",
    "url": "https://developer-docs.amazon.com/sp-api/docs/notification-type-values"
  },
  "featured": {
    "label": "Amazon Featured Offer guidance",
    "url": "https://sell.amazon.com/blog/buy-box-featured-offer"
  },
  "inventory": {
    "label": "Amazon FBA Inventory API",
    "url": "https://developer-docs.amazon.com/sp-api/lang-en_EN/docs/fba-inventory-api"
  },
  "dfOrders": {
    "label": "Vendor Direct Fulfillment Orders API",
    "url": "https://developer-docs.amazon.com/sp-api/docs/vendor-direct-fulfillment-orders-api"
  },
  "dfShipping": {
    "label": "Vendor Direct Fulfillment Shipping API",
    "url": "https://developer-docs.amazon.com/sp-api/docs/vendor-direct-fulfillment-shipping-api"
  },
  "support": {
    "label": "Amazon India support case guidelines",
    "url": "https://sellercentral.amazon.in/help/hub/reference/external/GK3V2JYCN2P28BFX?locale=en-US"
  },
  "communication": {
    "label": "Amazon India communication guidelines",
    "url": "https://sellercentral.amazon.in/gp/help/external/G1701"
  },
  "analytics": {
    "label": "Amazon analytics report types",
    "url": "https://developer-docs.amazon.com/sp-api/docs/report-type-values-analytics"
  },
  "ads": {
    "label": "Amazon Ads reporting basics",
    "url": "https://advertising.amazon.com/library/guides/basics-of-success-understanding-amazon-advertising"
  },
  "adsReporting": {
    "label": "Amazon Ads unified reporting",
    "url": "https://advertising.amazon.com/resources/whats-new/streamline-campaign-analysis-with-unified-reporting"
  },
  "adsAttribution": {
    "label": "Amazon Ads attribution guidance",
    "url": "https://advertising.amazon.com/help/G78DVL9PAZZ83KQX"
  }
};
const GUIDES = {
  "TOP_ASIN_MONITORING": {
    "title": "Top ASIN performance and exceptions",
    "boundary": "Seller and vendor reports have different definitions and access roles. Top-ASIN selection, comparison windows and thresholds are internal policy.",
    "sources": [
      "analytics",
      "listings",
      "offers"
    ],
    "steps": [
      [
        "Select assigned ASINs",
        "CATALOG_ITEM",
        "Identify seller, marketplace, ASIN and reporting period. Use the approved ranking metric, not an assumed top-ASIN count."
      ],
      [
        "Validate report coverage",
        "EVIDENCE",
        "Record report identity, dates, timezone, source freshness and missing data. Do not treat missing rows as zero."
      ],
      [
        "Diagnose material exceptions",
        "REPORT_SECTION",
        "Compare performance and listing, price, offer and inventory signals. Link existing incidents rather than duplicate tasks."
      ],
      [
        "Record corrective disposition",
        "TEXT",
        "Record a reasoned no-action decision or an assigned corrective action, owner and follow-up. Verify the observation before closure."
      ]
    ]
  },
  "BUY_BOX_RECOVERY": {
    "title": "Featured Offer recovery",
    "boundary": "Eligibility, winning the Featured Offer and availability are different signals. No Amazon-wide verification deadline or guaranteed recovery is implied.",
    "sources": [
      "featured",
      "offers",
      "onboarding"
    ],
    "steps": [
      [
        "Identify intended offer",
        "CATALOG_ITEM",
        "Record marketplace, ASIN, authorized seller account and intended merchant identity."
      ],
      [
        "Capture offer and availability",
        "EVIDENCE",
        "Capture dated evidence of current Featured Offer ownership, eligibility if available, price, delivery promise and inventory. Unknown merchant identity is not proof of loss."
      ],
      [
        "Investigate cause",
        "TEXT",
        "Distinguish out of stock, price competitiveness, listing suppression, eligibility, shipping or unknown cause. Use account evidence; do not infer a cause from absence alone."
      ],
      [
        "Record authorized correction",
        "TEXT",
        "Record inventory, price, listing or account corrective action, or link the relevant support case. Never perform an unapproved price change."
      ],
      [
        "Recheck recovery",
        "EVIDENCE",
        "Use a fresh observation for the same marketplace, ASIN and intended merchant. Only verified recovered items close; unresolved items go to authorized review after the configured deadline."
      ]
    ]
  },
  "ASP_RECONCILIATION": {
    "title": "ASP reconciliation and dispute",
    "boundary": "The approved ASP, INR tolerance and accounting workflow are company-specific, not Amazon policy. Vendor terms and account access must be verified.",
    "sources": [
      "onboarding",
      "analytics"
    ],
    "steps": [
      [
        "Load comparable prices",
        "PRICE_ROW",
        "Record approved baseline, marketplace, ASIN, currency, tax treatment, period, source and observed price."
      ],
      [
        "Identify discrepancy",
        "REPORT_SECTION",
        "Apply only the approved configured tolerance. Missing or incomparable values require clarification, not zero."
      ],
      [
        "Prepare dispute evidence",
        "EVIDENCE",
        "Record affected rows, source evidence and the relevant authorized vendor or accounting process."
      ],
      [
        "Review and revalidate",
        "PRICE_ROW",
        "Obtain manager approval for the correction and recheck the current authorized source. Do not mark the dispute resolved merely because it was submitted."
      ]
    ]
  },
  "OOS_REPLENISHMENT": {
    "title": "Availability and replenishment",
    "boundary": "FBA inventory categories apply to eligible seller accounts; Vendor Central stock and direct fulfillment follow account-specific processes.",
    "sources": [
      "inventory",
      "onboarding"
    ],
    "steps": [
      [
        "Capture availability by ASIN",
        "CATALOG_ITEM",
        "Record marketplace, account, ASIN, stock source and timestamp. Separate offer availability from physical stock."
      ],
      [
        "Classify inventory cause",
        "EVIDENCE",
        "Record applicable fulfillable, inbound, reserved or vendor inventory evidence. Do not assume identical stock fields across seller and vendor accounts."
      ],
      [
        "Agree replenishment action",
        "TEXT",
        "Record authorized replenishment or seller follow-up, ETA when known and linked incident."
      ],
      [
        "Verify restoration",
        "EVIDENCE",
        "Recheck fresh stock and offer availability against the intended account. Escalate unresolved items using the approved policy."
      ]
    ]
  },
  "DF_ORDER_OPERATIONS": {
    "title": "Vendor direct fulfillment orders",
    "boundary": "Vendor Direct Fulfillment APIs require eligible vendor roles. Shipping, labels and invoice availability depend on account and marketplace; no universal 13:30 cutoff is asserted.",
    "sources": [
      "dfOrders",
      "dfShipping",
      "onboarding"
    ],
    "steps": [
      [
        "Review eligible orders",
        "ORDER_SHIPMENT",
        "Record authorized vendor account, order references, due dates and line quantities. Limit customer information to the necessary permitted fields."
      ],
      [
        "Acknowledge or resolve exceptions",
        "ORDER_SHIPMENT",
        "Record order acknowledgment and any authorized quantity or rejection exception using the applicable account process."
      ],
      [
        "Prepare shipment",
        "EVIDENCE",
        "Verify the required label, packing details, carrier and permitted invoice documents. Use only supported account-specific shipping operations."
      ],
      [
        "Confirm shipment",
        "ORDER_SHIPMENT",
        "Record actual dispatch, shipment confirmation result and tracking if required. A request acknowledgment alone is not evidence of delivery."
      ],
      [
        "Reconcile open orders",
        "REPORT_SECTION",
        "Record remaining or failed confirmations, owner and follow-up; use the approved escalation deadline."
      ]
    ]
  },
  "PO_LIFECYCLE": {
    "title": "Vendor purchase order lifecycle",
    "boundary": "Retail vendor purchase-order obligations are contractual and account-specific. This is an internal control workflow, not certification of a particular Vendor Central transaction or deadline.",
    "sources": [
      "onboarding"
    ],
    "steps": [
      [
        "Review purchase order",
        "PO_LINE",
        "Record the authorized vendor account, PO identifier, lines, quantities, costs, currency and applicable due dates."
      ],
      [
        "Reconcile acceptance",
        "PO_LINE",
        "Record confirmed quantities, discrepancies and the actual approved account acknowledgment or exception."
      ],
      [
        "Track shipment and receipt",
        "EVIDENCE",
        "Match shipment, receipt and quantity evidence to the PO; record partial shipments and open quantities."
      ],
      [
        "Reconcile invoice and close",
        "REPORT_SECTION",
        "Match invoice and payment evidence as applicable, record outstanding disputes and obtain independent review before closure."
      ]
    ]
  },
  "SUPPORT_CASES": {
    "title": "Support case lifecycle",
    "boundary": "Use the correct Seller Central or Vendor Central support channel. Case reopening and response windows depend on the applicable account rules.",
    "sources": [
      "support",
      "onboarding"
    ],
    "steps": [
      [
        "Find existing case",
        "CASE",
        "Search the correct account for an existing case on the same issue. Reuse or reopen where permitted; do not submit duplicates."
      ],
      [
        "Prepare case evidence",
        "EVIDENCE",
        "Record issue, relevant ASIN or order references, diagnostics and necessary redacted evidence."
      ],
      [
        "Record case and response",
        "CASE",
        "Record the real case ID, channel, status, response and next requested action. A local draft is not an opened Amazon case."
      ],
      [
        "Verify disposition",
        "TEXT",
        "Record resolution evidence, allowed follow-up or escalation and accountable owner."
      ]
    ]
  },
  "SELLER_COMMUNICATION": {
    "title": "Seller coordination and resolution",
    "boundary": "Seller/vendor coordination is internal business communication. Amazon buyer messaging is a separate regulated channel; do not use this workflow to send unsolicited buyer messages.",
    "sources": [
      "communication",
      "onboarding"
    ],
    "steps": [
      [
        "Record issue and recipient",
        "COMMUNICATION",
        "Identify the assigned seller and authorized business contact; link the operational incident."
      ],
      [
        "Record authorized communication",
        "EVIDENCE",
        "Capture necessary business communication, purpose, response and commitments; avoid unnecessary personal information."
      ],
      [
        "Track resolution",
        "TEXT",
        "Record owner, agreed due time and status. Verify promised actions against evidence or escalate under internal policy."
      ]
    ]
  },
  "MANAGEMENT_REQUEST": {
    "title": "Priority management request",
    "boundary": "Internal management workflow; no Amazon rule mandates company priorities, owner assignments or approval intervals.",
    "sources": [
      "onboarding"
    ],
    "steps": [
      [
        "Define request",
        "TEXT",
        "Record business objective, requester, authorized account scope, deliverables and approved due date."
      ],
      [
        "Complete assigned work",
        "EVIDENCE",
        "Record evidence and exceptions. Apply the relevant specialist Amazon workflow when needed."
      ],
      [
        "Review deliverables",
        "TEXT",
        "Record independent manager disposition, rework, owner or follow-up; do not self-approve restricted work."
      ]
    ]
  },
  "LISTING_MANUAL": {
    "title": "Individual listing optimization",
    "boundary": "Seller listing requirements vary by product type, marketplace, condition and attributes. Vendor catalog contribution paths may differ.",
    "sources": [
      "listings",
      "onboarding"
    ],
    "steps": [
      [
        "Identify listing and requirements",
        "CATALOG_ITEM",
        "Record authorized account, marketplace, SKU, ASIN, product type and applicable category requirements."
      ],
      [
        "Prepare compliant changes",
        "CONTENT_CHANGE",
        "Review product facts, title, attributes, images and applicable Product Type Definitions; record before and proposed values."
      ],
      [
        "Record approved submission",
        "EVIDENCE",
        "Record approved submission or portal result, including issues and reference. Accepted submission does not establish a live change."
      ],
      [
        "Verify listing outcome",
        "EVIDENCE",
        "Re-read listing status, issues and actual content for the intended account; correct rejected or suppressed items."
      ]
    ]
  },
  "LISTING_BULK": {
    "title": "Bulk listing changes",
    "boundary": "Use the account-supported listing upload path and current schema. JSON_LISTINGS_FEED is a seller SP-API path; vendor account workflows may differ.",
    "sources": [
      "listings",
      "onboarding"
    ],
    "steps": [
      [
        "Prepare scoped batch",
        "CATALOG_ITEM",
        "Identify authorized marketplace, SKU/ASIN rows, product types and change intent; preserve row identities."
      ],
      [
        "Validate changes",
        "EVIDENCE",
        "Validate applicable schema and category requirements; reconcile duplicate rows, required fields and approved changes."
      ],
      [
        "Record batch submission",
        "EVIDENCE",
        "Record actual supported upload or feed reference, time and processing result; avoid duplicate submissions."
      ],
      [
        "Reconcile row outcomes",
        "REPORT_SECTION",
        "Read processing report and listing issues. Reconcile each success, rejection or pending row, then verify published changes."
      ]
    ]
  },
  "GMS_ANALYSIS": {
    "title": "GMS analysis and improvement",
    "boundary": "GMS definitions and ordered/shipped/net metrics must come from the account's reporting basis; targets and attribution of causes are internal.",
    "sources": [
      "analytics",
      "onboarding"
    ],
    "steps": [
      [
        "Confirm report basis",
        "EVIDENCE",
        "Record seller/vendor account, report type, reporting period, currency, metric definitions and coverage."
      ],
      [
        "Compare comparable periods",
        "REPORT_SECTION",
        "Use consistent metric definitions and scope; distinguish returns, cancellations and missing data if applicable."
      ],
      [
        "Investigate variance",
        "TEXT",
        "Link evidence-backed price, stock, listing or advertising observations without treating correlation as proof."
      ],
      [
        "Assign corrective actions",
        "TEXT",
        "Record prioritized actions, owners and follow-up. Keep observed results distinct from targets."
      ]
    ]
  },
  "ADS_WALLET_REPORT": {
    "title": "Advertising and wallet report",
    "boundary": "Amazon Ads attribution and billing sources differ. Wallet or payment status must come from the authorized account source; internal budgets and target ROAS are not Amazon mandates.",
    "sources": [
      "ads",
      "adsReporting",
      "adsAttribution"
    ],
    "steps": [
      [
        "Capture report scope",
        "EVIDENCE",
        "Record account, campaign types, date range, currency, attribution settings, report source and freshness."
      ],
      [
        "Reconcile metrics",
        "REPORT_SECTION",
        "Use spend, attributed sales, impressions and clicks as available; compute ACOS and ROAS only on valid denominators and mark missing data."
      ],
      [
        "Reconcile billing or wallet",
        "EVIDENCE",
        "Record applicable authorized billing, balance or wallet evidence separately from campaign performance. Do not infer balance from spend."
      ],
      [
        "Review budget and actions",
        "TEXT",
        "Record internal target variance, recommended actions, reviewer and next reporting date."
      ]
    ]
  },
  "GMS_DAILY_REPORT": {
    "title": "Daily GMS reporting",
    "boundary": "Daily cutoffs, reporting recipients and internal target values require company approval. Source latency may mean the current day is incomplete.",
    "sources": [
      "analytics",
      "onboarding"
    ],
    "steps": [
      [
        "Capture daily source reports",
        "EVIDENCE",
        "Record account, source type, date, timezone, currency, coverage and report generation time."
      ],
      [
        "Reconcile seller totals",
        "REPORT_SECTION",
        "Keep ordered and shipped metrics distinct; reconcile rows to source totals and expose missing or delayed data."
      ],
      [
        "Summarize changes and exceptions",
        "REPORT_SECTION",
        "Compare approved comparable periods, note known data limitations and link corrective tasks."
      ],
      [
        "Review and publish internally",
        "TEXT",
        "Record independent approval and the authorized internal delivery or report reference; never claim sent without evidence."
      ]
    ]
  }
};
function processGuide(profileKey) {
  const guide=GUIDES[profileKey];
  if(!Object.hasOwn(GUIDES,profileKey)) throw new Error('Missing Amazon process guide for '+profileKey);
  return {revision:'2026-12-04',title:guide.title,boundary:guide.boundary,
    sources:guide.sources.map(key=>({...SOURCES[key]})),
    activities:guide.steps.map(([title,outputKind,instructions],index)=>({
      key:'step_'+String(index+1).padStart(2,'0'),title,outputKind,instructions,required:true,
      dependsOn:index?['step_'+String(index).padStart(2,'0')]:[],alternativeGroup:null
    }))};
}
module.exports={processGuide};
