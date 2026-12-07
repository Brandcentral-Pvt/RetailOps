import { test, expect } from '@playwright/test';
import pageOffer from '../backend/utils/pageFeaturedOffer.js';
import standalone from '../scraper-package/pageFeaturedOffer.js';

const asin = 'B000000001';
const url = 'https://www.amazon.in/dp/' + asin;
test('only the primary merchant of the requested product supplies ownership', async ({page}) => {
    const render = async html => {
        await page.route(url, route => route.fulfill({contentType: 'text/html', body: html}));
        await page.goto(url);
    };
    await render('<a href="/sp?seller=FOREIGN">Other offers</a><div id="merchantInfoFeature_feature_div"><a href="/sp?seller=A1WYWER0W24N8S">Cocoblu Retail</a></div>');
    for (const reader of [pageOffer.readPageFeaturedOffer, standalone.readPageFeaturedOffer]) {
        expect(await page.evaluate(reader, asin)).toEqual({soldBy: 'Cocoblu Retail', merchantId: 'A1WYWER0W24N8S'});
        await expect(page.evaluate(reader, 'B000000002')).rejects.toThrow(/identity/);
    }
    await render('<div id="merchantInfoFeature_feature_div"><span class="offer-display-feature-text-message">RetailEZ Pvt. Ltd.</span></div>');
    expect(await page.evaluate(pageOffer.readPageFeaturedOffer, asin)).toEqual({soldBy: 'RetailEZ Pvt. Ltd.', merchantId: null});
    await render('<div id="other-sellers"><a id="sellerProfileTriggerId" href="/sp?seller=A2AL6IVND0I91F">ETrade Online</a></div>');
    expect(await page.evaluate(pageOffer.readPageFeaturedOffer, asin)).toEqual({soldBy: null, merchantId: null});
});
