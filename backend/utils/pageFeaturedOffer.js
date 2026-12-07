'use strict';

// This function runs in the product page. Only inspect the primary offer's merchant field.
function readPageFeaturedOffer(expectedAsin) {
  const strict=typeof expectedAsin==='object'&&expectedAsin.strict===true;
  if(strict)expectedAsin=expectedAsin.asin;
  const url = new URL(window.location.href);
  const dp = url.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:\/|$)/i);
  const selected = document.querySelector('#ASIN')?.value?.trim();
  if (!/^(?:www\.)?amazon\.in$/i.test(url.hostname) || !dp || dp[1].toUpperCase() !== expectedAsin.toUpperCase()
      || (selected && selected.toUpperCase() !== expectedAsin.toUpperCase())) {
    throw new Error('Product page identity differs from the requested ASIN.');
  }
  const selectors = ['#merchantInfoFeature_feature_div', '#tabular-buybox [tabular-attribute-name="Sold by"]',
    '#merchant-info #sellerProfileTriggerId', '#buybox #sellerProfileTriggerId',
    '#desktop_buybox #sellerProfileTriggerId', '#mobile_buybox #sellerProfileTriggerId',
    '#tabular-buybox-widget_feature_div #sellerProfileTriggerId'];
  const candidates=[];
  for (const selector of selectors) {
    const field = document.querySelector(selector);
    if (!field || (strict&&(!field.getClientRects().length||getComputedStyle(field).visibility==='hidden'))) continue;
    const link = field.matches('a') ? field : field.querySelector('a[href*="seller="],a[href*="me="],a#sellerProfileTriggerId');
    const label = link || field.querySelector('.offer-display-feature-text-message');
    const soldBy = label?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 255) || null;
    let merchantId = null;
    if (link?.href) {
      const profile = new URL(link.href, url.href);
      if (profile.hostname === url.hostname || /^(www\.)?amazon\.in$/i.test(profile.hostname)) {
        const id = (profile.searchParams.get('seller') || profile.searchParams.get('me') || '').toUpperCase();
        if (/^[A-Z0-9]{1,50}$/.test(id)) merchantId = id;
      }
    }
    if (soldBy || merchantId) {
      if(!strict)return {soldBy,merchantId};
      if(merchantId)candidates.push({soldBy,merchantId});
    }
  }
  if(strict&&new Set(candidates.map(x=>x.merchantId)).size===1)return candidates[0];
  return {soldBy: null, merchantId: null};
}
module.exports = {readPageFeaturedOffer};
