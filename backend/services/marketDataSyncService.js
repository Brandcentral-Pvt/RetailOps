const { sql, getPool, generateId, executeWithRetry } = require('../database/db');
const { JSDOM } = require('jsdom');
const SocketService = require('./socketService');
const { isUsableAsinCode } = require('../utils/asinUtils');
const listingQualityService = require('./listingQualityService');
const {
    getFromRaw,
    parseRatingValue,
    parseReviewCount,
    parseRatingBreakdown,
    computeRatingFromBreakdown,
    safeParseRatingBreakdown,
    detectAplusContent,
    hasAplusSignal
} = require('../utils/marketDataParser');

// Amazon India Top-Level Categories for BSR classification
const AMAZON_TOP_LEVEL_CATEGORIES = [
    'Clothing & Accessories',
    'Electronics',
    'Home & Kitchen',
    'Beauty',
    'Health & Personal Care',
    'Grocery & Gourmet Foods',
    'Toys & Games',
    'Baby Products',
    'Watches',
    'Shoes & Handbags',
    'Jewellery',
    'Sports, Fitness & Outdoors',
    'Books',
    'Kindle Store',
    'Video Games',
    'Software',
    'Office Products',
    'Pet Supplies',
    'Car & Motorbike',
    'Industrial & Scientific',
    'Home Improvement',
    'Garden & Outdoors',
    'Musical Instruments',
    'Bags, Wallets and Luggage',
    'Computers & Accessories',
    'All Electronics',
    'Clothing, Shoes & Jewelry',
    'Health, Household & Personal Care'
];


// Offline mapping for uploaded catalog exports. Live synchronization uses the native provider.
class MarketDataSyncService {
    async updateAsinMetrics(asinId, rawData, preLoadedAsin = null, sellerInfo = null) {
        try {
            const pool = await getPool();
            let asin;
            if (preLoadedAsin) {
                asin = { ...preLoadedAsin };
                if (sellerInfo) {
                    asin.sellerName = sellerInfo.sellerName;
                    asin.sellerMarketplace = sellerInfo.sellerMarketplace;
                }
            } else {
                const asinResult = await pool.request()
                    .input('asinId', sql.VarChar, asinId)
                    .query(`
                        SELECT a.*, s.Name as sellerName, s.Marketplace as sellerMarketplace 
                        FROM Asins a 
                        JOIN Sellers s ON a.SellerId = s.Id 
                        WHERE a.Id = @asinId
                    `);

                asin = asinResult.recordset[0];
            }
            if (!asin) throw new Error('ASIN not found');

            // --- Robust Advanced Mapping (uploaded catalog) ---

            // --- Shared Variable Declarations ---
            let price = 0;
            let mrp = 0;
            let dealBadge = 'No deal found';
            let priceType = 'Standard Price';
            let title = '';
            let category = '';
            let bsr = 0;
            let sub = 0;
            let subBsr = null;
            let subBSRs = [];
            let imagesCount = 0;
            let videoCount = 0;
            let images = [];
            let mainImageUrl = '';
            let rating = 0;
            let reviewCount = 0;
            let finalRatingBreakdown = { fiveStar: 0, fourStar: 0, threeStar: 0, twoStar: 0, oneStar: 0 };
            let bulletPointsText = [];
            let bulletPointsCount = 0;
            let stockLevel = 0;
            let hasAplus = false;
            let aplusAbsentSince = asin.AplusAbsentSince;
            let aplusPresentSince = asin.AplusPresentSince;
            const now = new Date();
            let availabilityStatus = 'Available';
            let brand = '';
            let scrapedAsin = '';

            const isAjio = asin.sellerMarketplace && asin.sellerMarketplace.toLowerCase() === 'ajio';

            // Whether the scrape captured ANY A+ column value (incl. explicit
            // "absent"). When false, the scrape carried no A+ data at all and we
            // must preserve existing A+ state instead of wiping it.
            const aplusSignalPresent = hasAplusSignal(rawData);

            if (isAjio) {
                // --- Ajio Specific Parsing Logic (Robust Mode) ---
                price = this._cleanPrice(this._getFromRaw(rawData, ['ASP (Gross)', 'ASP', 'asp', 'price', 'currentPrice'], 0));
                mrp = this._cleanPrice(this._getFromRaw(rawData, ['MRP', 'mrp', 'listPrice'], 0));

                // Discount & Deal Details
                dealBadge = this._getFromRaw(rawData, ['off_percent', 'offPercent', 'discountPercentage', 'deal_badge', 'deal'], 'No deal found');
                if (dealBadge !== 'No deal found' && dealBadge.toString().match(/\d+/)) {
                    priceType = 'Discounted Price';
                } else {
                    priceType = 'Standard Price';
                }

                title = (this._getFromRaw(rawData, ['Article Name', 'title', 'Title'], asin.Title || '')).trim();
                brand = (this._getFromRaw(rawData, ['Brand Name', 'brand_name', 'brand', 'Brand', 'brandName'], asin.Brand || '')).trim();

                // Category hierarchy
                const rawCat = this._getFromRaw(rawData, ['category_node', 'Category', 'category'], '');
                if (rawCat) {
                    category = rawCat.split(/[\n\r\/\\>]+/).map(s => s.trim()).filter(Boolean).join(' > ');
                } else {
                    category = asin.Category || '';
                }

                // Advanced Rank Detection (if available in scraper)
                const bsrData = this._parseBSR(rawData);
                bsr = bsrData.main;
                sub = bsrData.sub;
                subBsr = bsrData.subBsrString || bsrData.sub;
                subBSRs = bsrData.allRanks;

                // Images extraction
                const rawImgField = this._getFromRaw(rawData, ['Image_count', 'image_count', 'img_count', 'imgCount'], '');
                if (rawImgField && typeof rawImgField === 'string') {
                    const matches = rawImgField.match(/src=["']([^"']+)["']/g);
                    if (matches) {
                        images = matches.map(m => m.replace(/src=["']|["']/g, '')).filter(src => src.includes('ajio.com') || src.includes('jiocdn.ajio.com') || src.includes('assets-jiocdn.ajio.com'));
                    }
                }
                imagesCount = images.length;
                mainImageUrl = images[0] || this._getFromRaw(rawData, ['Main_Image', 'mainImage', 'imageUrl'], asin.ImageUrl || '');

                // Product attributes / Bullet points
                const bulletHtml = this._getFromRaw(rawData, ['bp_all', 'bullet_points', 'Product_Details', 'details'], '');
                if (bulletHtml && typeof bulletHtml === 'string' && bulletHtml.trim().length > 5) {
                    bulletPointsText = this._parseBulletPoints(bulletHtml);
                    if (bulletPointsText.length === 0) {
                        bulletPointsText = bulletHtml.split(/[\n\r•]+/).map(s => s.trim()).filter(s => s.length > 3);
                    }
                    bulletPointsCount = bulletPointsText.length;
                }

                // Availability & Stock Level
                let buttonText = (this._getFromRaw(rawData, ['Button_text', 'button_text', 'availability'], '')).trim();
                if (!buttonText) {
                    if (price === 0) {
                        buttonText = 'OUT OF STOCK';
                    } else {
                        buttonText = 'ADD TO BAG';
                    }
                }
                availabilityStatus = buttonText;

                // Stock level extraction
                const lowerAvail = availabilityStatus.toLowerCase();
                if (lowerAvail.includes('left') || lowerAvail.includes('only')) {
                    stockLevel = this._cleanStock(availabilityStatus);
                } else if (lowerAvail.includes('out of stock') || lowerAvail.includes('unavailable')) {
                    stockLevel = 0;
                } else if (price > 0) {
                    stockLevel = 10; // Default baseline for in-stock items
                }


                // A+ content (if rich description present)
                hasAplus = this._detectAplusContent(rawData);
                if (hasAplus) {
                    aplusPresentSince = aplusPresentSince || now;
                    aplusAbsentSince = null;
                } else if (aplusSignalPresent) {
                    aplusAbsentSince = aplusAbsentSince || now;
                    aplusPresentSince = null;
                }
                // else: scrape carried no A+ signal — keep existing A+ state
                if (!aplusSignalPresent) {
                    hasAplus = asin.HasAplus === 1 || asin.HasAplus === true;
                }

                // Rating & Reviews
                const rawRating = this._getFromRaw(rawData, ['Rating', 'rating', 'avg_rating', 'Average Rating'], 0);
                rating = parseRatingValue(rawRating);

                const rawReviews = this._getFromRaw(rawData, ['reviewCount', 'Review_count', 'review_count', 'ReviewCount', 'review count', 'Review Count', 'Reviews', 'Total Reviews', 'rating_count'], 0);
                reviewCount = this._cleanReviewCount(rawReviews) || 0;

                // Ajio rating breakdown: parse if the workflow captured it, otherwise
                // preserve any existing breakdown instead of overwriting it with zeros
                const ajioBreakdown = this._parseRatingBreakdown(this._getFromRaw(rawData, ['Rating_breakdown', 'rating_breakdown', 'Rating'], ''));
                finalRatingBreakdown = Object.values(ajioBreakdown).some(v => v > 0)
                    ? ajioBreakdown
                    : (safeParseRatingBreakdown(asin.RatingBreakdown) || ajioBreakdown);

            } else {
                // --- Original Amazon Parsing Logic ---
                price = this._cleanPrice(this._getFromRaw(rawData, ['asp', 'price', 'currentPrice', 'Field2']));
                mrp = this._cleanPrice(this._getFromRaw(rawData, ['mrp', 'listPrice', 'Field3']));
                dealBadge = this._cleanDealBadge(this._getFromRaw(rawData, ['deal_badge', 'dealBadge', 'deal', 'Field14'], 'No deal found'));
                priceType = dealBadge !== 'No deal found' ? 'Deal Price' : 'Standard Price';

                title = (rawData.Title || rawData.title || rawData.Field1 || asin.Title || '').trim();

                category = this._parseCategory(rawData) || asin.Category || '';

                const bsrData = this._parseBSR(rawData);
                bsr = bsrData.main;
                sub = bsrData.sub;
                subBsr = bsrData.subBsrString || bsrData.sub;
                subBSRs = bsrData.allRanks;

                const mediaData = this._countImagesAndVideos(rawData);
                imagesCount = mediaData.imagesCount;
                videoCount = mediaData.videoCount;
                images = mediaData.images || [];
                mainImageUrl = this._getFromRaw(rawData, ['Main_Image', 'mainImage', 'imageUrl', 'Field5'], asin.ImageUrl);

                rating = parseRatingValue(this._getFromRaw(rawData, ['avg_rating', 'Rating', 'rating', 'Average Rating', 'AverageRating', 'avg rating'], 0));

                reviewCount = this._cleanReviewCount(this._getFromRaw(rawData, ['reviewCount', 'review_count', 'Review_Count', 'review count', 'Review Count', 'Reviews', 'Total Reviews', 'Rating_Count', 'rating', 'RT'], '')) || asin.ReviewCount;

                const ratingBreakdown = this._parseRatingBreakdown(rawData.Rating || rawData.Field7 || rawData.Rating_breakdown || '');
                const hasBreakdown = Object.values(ratingBreakdown).some(v => v > 0);
                // If only a breakdown was captured, derive the average rating from it
                if ((!rating || rating <= 0) && hasBreakdown) {
                    rating = computeRatingFromBreakdown(ratingBreakdown);
                }
                finalRatingBreakdown = hasBreakdown ? ratingBreakdown : (safeParseRatingBreakdown(asin.RatingBreakdown) || ratingBreakdown);

                const bulletHtmlField = this._getFromRaw(rawData, ['bullet_points', 'bullet_points_count', 'Field8'], '');
                if (bulletHtmlField && typeof bulletHtmlField === 'string' && bulletHtmlField.length > 50) {
                    bulletPointsText = this._parseBulletPoints(bulletHtmlField);
                    bulletPointsCount = bulletPointsText.length;
                }

                if (bulletPointsCount === 0) {
                    for (let i = 1; i <= 10; i++) {
                        const bpField = `bp_${i}`;
                        if (rawData[bpField] && typeof rawData[bpField] === 'string' && rawData[bpField].trim().length > 3) {
                            let text = rawData[bpField].trim()
                                .replace(/<[^>]+>/g, '')
                                .replace(/&amp;/g, '&')
                                .replace(/&nbsp;/g, ' ')
                                .replace(/\s+/g, ' ')
                                .trim();
                            if (text.length > 3 && !bulletPointsText.includes(text)) {
                                bulletPointsText.push(text);
                            }
                        }
                    }
                    bulletPointsCount = bulletPointsText.length;
                }

                stockLevel = this._cleanStock(this._getFromRaw(rawData, ['stock_level', 'Field10', 'stock', 'inventory'], 0));
                hasAplus = this._detectAplusContent(rawData);

                if (hasAplus) {
                    aplusPresentSince = aplusPresentSince || now;
                    aplusAbsentSince = null;
                } else if (aplusSignalPresent) {
                    aplusAbsentSince = aplusAbsentSince || now;
                    aplusPresentSince = null;
                }
                // else: scrape carried no A+ signal — keep existing A+ state
                if (!aplusSignalPresent) {
                    hasAplus = asin.HasAplus === 1 || asin.HasAplus === true;
                }

                let rawAvailability = this._getFromRaw(rawData, ['unavilable', 'unavailable', 'availability', 'availabilityStatus', 'status', 'Field16', 'Field15', 'stock', 'inventory'], '');
                const activePrice = price > 0 ? price : (asin.CurrentPrice || 0);

                if (rawAvailability && typeof rawAvailability === 'string' && rawAvailability.trim().length > 0) {
                    const lowerAvail = rawAvailability.toLowerCase().trim();
                    if (lowerAvail.includes('unavailable') || lowerAvail.includes('out of stock') || lowerAvail.includes('currently unavailable') || lowerAvail.includes('off shelf') || lowerAvail.includes('temporarily out of stock')) {
                        if (activePrice === 0) {
                            availabilityStatus = 'Currently unavailable.';
                        } else {
                            availabilityStatus = 'Available';
                        }
                    } else if (lowerAvail.includes('available') || lowerAvail.includes('in stock')) {
                        availabilityStatus = 'Available';
                    } else {
                        availabilityStatus = rawAvailability.trim();
                    }
                } else {
                    if (activePrice > 0) {
                        availabilityStatus = 'Available';
                    } else {
                        availabilityStatus = 'Currently unavailable.';
                    }
                }

                scrapedAsin = this._getFromRaw(rawData, ['ASIN', 'asin', 'Asin', 'asinCode', 'Field26'], '').trim();
                if (scrapedAsin && scrapedAsin.length > 5 && scrapedAsin.toUpperCase() !== (asin.AsinCode || '').toUpperCase()) {
                    availabilityStatus = 'Currently unavailable.';
                }

                brand = (rawData.brand || rawData.Brand || rawData.Field12 || asin.Brand || '').trim();
            }

            // 10. Listing Quality Analysis (LQS) - New Implementation
            const productDescription = this._getFromRaw(rawData, ['Product_Description', 'product_description', 'Field9'], asin.ProductDescription || '');

            const lqsAnalysis = listingQualityService.analyzeRaw({
                title,
                bulletPointsText,
                imagesCount,
                images,
                description: productDescription,
                hasAplus,
                category
            });

            const lqsScore = lqsAnalysis.totalScore;
            const lqsGrade = lqsAnalysis.totalGrade;

            // --- Price Trend History (Last 7 Days) ---
            let history = [];
            try {
                history = asin.History ? JSON.parse(asin.History) : [];
            } catch (e) {
                history = [];
            }

            // Add current point (Prioritize Sub-BSR for Trend as requested)
            history.push({
                price: price > 0 ? price : (asin.CurrentPrice || 0),
                bsr: sub > 0 ? sub : (bsr > 0 ? bsr : (asin.BSR || 0)),
                subBsr: sub > 0 ? sub : (bsr > 0 ? bsr : (asin.BSR || 0)),
                rating: rating > 0 ? rating : (asin.Rating || 0),
                reviews: reviewCount || asin.ReviewCount || 0,
                imageCount: imagesCount || asin.ImagesCount || 0,
                videoCount: videoCount || asin.VideoCount || 0,
                date: new Date(now.getTime() + (330 * 60 * 1000)).toISOString().split('T')[0]
            });

            // Keep last 7 unique days
            const uniqueHistory = [];
            const seenDates = new Set();
            for (let i = history.length - 1; i >= 0; i--) {
                const item = history[i];
                if (item && item.date) {
                    if (!seenDates.has(item.date)) {
                        uniqueHistory.unshift(item);
                        seenDates.add(item.date);
                    }
                }
                if (uniqueHistory.length >= 7) break;
            }

            // --- Price Dispute Detection & Tagging ---
            // New rules:
            // 1. If channel price == current price → NO dispute
            // 2. If current price within ±₹5 of channel price → NO dispute
            // 3. If deal badge is present → NO dispute (deals change prices frequently)
            // 4. If current price is more than ₹5 away from channel price → Price Dispute
            const currentPrice = price > 0 ? price : (asin.CurrentPrice || 0);
            const uploadedPrice = asin.UploadedPrice || 0;
            const hasDeal = dealBadge && dealBadge !== 'No deal found';
            
            let isDisputed = false;
            let disputeReason = '';
            
            if (uploadedPrice > 0 && currentPrice > 0) {
                const priceDiff = Math.abs(uploadedPrice - currentPrice);
                
                if (hasDeal) {
                    // Rule 3: Deal badge present → no dispute
                    isDisputed = false;
                    disputeReason = 'Deal active';
                } else if (priceDiff <= 0.01) {
                    // Rule 1: Prices match exactly → no dispute
                    isDisputed = false;
                    disputeReason = 'Price match';
                } else if (priceDiff <= 5) {
                    // Rule 2: Within ±₹5 tolerance → no dispute
                    isDisputed = false;
                    disputeReason = 'Within tolerance (±₹5)';
                } else {
                    // Rule 4: More than ₹5 difference → price dispute
                    isDisputed = true;
                    disputeReason = `₹${priceDiff.toFixed(0)} difference`;
                }
            }

            // Handle Tags
            let currentTags = [];
            try {
                currentTags = asin.Tags ? JSON.parse(asin.Tags) : [];
                if (!Array.isArray(currentTags)) currentTags = [];
            } catch (e) {
                currentTags = [];
            }

            const DISPUTE_TAG = 'Price Dispute';
            if (isDisputed) {
                if (!currentTags.includes(DISPUTE_TAG)) {
                    currentTags.push(DISPUTE_TAG);
                }
            } else {
                currentTags = currentTags.filter(t => t !== DISPUTE_TAG);
            }

            // --- Trend Calculations (Last 7 Days Average Comparison) ---
            const calculateTrend = (current, history, field, threshold = 0.05, isAbsolute = false, invert = false) => {
                // history here is uniqueHistory which includes current point at the end
                if (!history || !Array.isArray(history) || history.length < 2) return 'Stable';

                // Filter out zero values for average calculation to avoid skewing
                const prevPoints = history.slice(0, -1).filter(item => item && typeof item === 'object' && (item[field] || 0) > 0);
                // Use the most recent previous valid point as baseline ("last data" as requested)
                const lastPoint = prevPoints.length > 0 ? prevPoints[prevPoints.length - 1] : null;
                if (!lastPoint || typeof lastPoint !== 'object') return 'Stable';
                const baseline = lastPoint[field] || 0;

                if (baseline === 0) return 'Stable';

                if (isAbsolute) {
                    // Absolute comparison (e.g. Rating: 4.5 -> 4.4 is down 0.1)
                    if (current <= baseline - threshold + 0.001) return 'Down';
                    if (current >= baseline + threshold - 0.001) return 'Grow';
                    return 'Stable';
                } else {
                    const diffPercent = (current - baseline) / baseline;

                    if (invert) {
                        // For BSR, a DECREASE in number (-%) is GOOD (Grow)
                        if (diffPercent < -threshold) return 'Grow';
                        if (diffPercent > threshold) return 'Down';
                    } else {
                        // For Prices/Reviews, an INCREASE (+%) is usually GROW
                        if (diffPercent < -threshold) return 'Down';
                        if (diffPercent > threshold) return 'Grow';
                    }
                    return 'Stable';
                }
            };

            const currentBSR = sub > 0 ? sub : (bsr > 0 ? bsr : asin.BSR);
            const currentRating = rating > 0 ? rating : asin.Rating;
            const currentReviews = reviewCount || asin.ReviewCount || 0;

            const bsrTrend = calculateTrend(currentBSR, uniqueHistory, 'bsr', 0.05, false, true);
            const ratingTrend = calculateTrend(currentRating, uniqueHistory, 'rating', 0.1, true);

            // Extract Parent ASIN if available
            const parentAsin = this._extractParentAsinFromData(rawData);

            let aplusContent = this._getFromRaw(rawData, ['A_plus', 'aplus_content', 'aplus', 'A+', 'A Plus', 'A+ Content'], null);
            if (aplusContent && typeof aplusContent === 'object') {
                aplusContent = JSON.stringify(aplusContent);
            }
            // Keep HasAplus / AplusContent consistent: preserve existing content when
            // A+ is still present but the scrape didn't carry the raw HTML.
            if (hasAplus) {
                if (!aplusContent && asin.AplusContent) aplusContent = asin.AplusContent;
            } else if (aplusSignalPresent) {
                aplusContent = null;
            } else if (!aplusContent && asin.AplusContent) {
                // No A+ signal captured by the scrape at all: keep existing
                // AplusContent untouched rather than treating it as "absent".
                aplusContent = asin.AplusContent;
            }
            let aplusModuleCount = 0;
            if (hasAplus && aplusContent && typeof aplusContent === 'string') {
                // Count A+ modules from HTML markers
                const modulePatterns = [
                    /aplus-\d+p-fixed-width/gi,
                    /apm-module/gi,
                    /aplus-module/gi,
                    /launchpad-module/gi,
                    /aplus-content-wrapper/gi,
                    /aplus-v2/gi,
                    /apm-banner/gi
                ];
                const moduleMatches = new Set();
                for (const pattern of modulePatterns) {
                    const matches = aplusContent.match(pattern);
                    if (matches) matches.forEach(m => moduleMatches.add(m.toLowerCase()));
                }
                aplusModuleCount = moduleMatches.size || (aplusContent.length > 300 ? 1 : 0);
            } else if (!aplusSignalPresent && asin.AplusModuleCount) {
                aplusModuleCount = asin.AplusModuleCount;
            }

            const updates = {
                // A+ Content
                ...(aplusSignalPresent ? {
                    HasAplus: hasAplus ? 1 : 0, AplusContent: aplusContent, AplusModuleCount: aplusModuleCount,
                    AplusAbsentSince: aplusAbsentSince, AplusPresentSince: aplusPresentSince,
                } : {}),
                // Review Rating Breakdown
                RatingBreakdown: JSON.stringify(finalRatingBreakdown),
                // Review rating — only persist when a real value was scraped so we
                // never zero out existing data from a partial/incomplete scrape
                ...(rating > 0 ? { Rating: rating } : {}),
                ...(reviewCount > 0 ? { ReviewCount: reviewCount } : {}),
                // A file upload has no verified time of provider observation.
                UpdatedAt: now
            };

            // Build SQL UPDATE
            const setClause = Object.keys(updates).map((k, i) => k==='Status'?`Status=CASE WHEN SellerPauseOwned=1 OR Status IN ('Archived','Inactive') THEN Status ELSE @val${i} END`:`${k} = @val${i}`).join(', ');
            const request = pool.request();
            Object.keys(updates).forEach((k, i) => {
                request.input(`val${i}`, updates[k]);
            });
            request.input('asinId', sql.VarChar, asinId);

            await executeWithRetry(async () => {
                await request.query(`UPDATE Asins SET ${setClause} WHERE Id = @asinId`);
            });

            // 12. Socket Notification - Restored for live updates
            const io = SocketService.getIo();
            if (io) {
                io.emit('scrape_data_ingested', {
                    asinId: asinId,
                    sellerId: asin.SellerId,
                    asinCode: asin.AsinCode,
                    timestamp: now
                });
            }

            // console.log(`✅ SQL Metrics updated for ASIN: ${asin.AsinCode}`);
            return true;
        } catch (error) {
            console.error(`❌ SQL Metric Update Error (${asinId}):`, error.message);
            throw error;
        }
    }

    /**
     * Maps external raw data to internal ASIN model metrics using ASIN Code instead of Mongo ID.
     */
    async updateAsinMetricsByCode(asinCode, rawData) {
        try {
            const pool = await getPool();
            const asinResult = await pool.request()
                .input('asinCode', sql.VarChar, asinCode)
                .query('SELECT Id FROM Asins WHERE AsinCode = @asinCode');

            const asin = asinResult.recordset[0];
            if (!asin) {
                console.warn(`[MarketSync] ASIN ${asinCode} not found in database. Skipping.`);
                return false;
            }

            return await this.updateAsinMetrics(asin.Id, rawData);
        } catch (error) {
            console.error(`❌ ASIN Update by Code Error (${asinCode}):`, error.message);
            return false;
        }
    }

    async processBatchResults(sellerId, rawResults, options = {}) {
        if (!rawResults || rawResults.length === 0) return 0;

        const { allowCreation = false } = options;
        console.log(`🚀 Memory-safe SQL bulk processing ${rawResults.length} results for seller ${sellerId} (Creation: ${allowCreation})...`);

        let updatedCount = 0;
        let createdCount = 0;
        let skippedNoCode = 0;
        let skippedNoMatch = 0;
        const now = new Date();
        const pool = await getPool();
        const updatedAsinCodes = [];

        // Fetch seller details once for the entire batch
        let sellerInfo = { sellerName: '', sellerMarketplace: '' };
        try {
            const sellerResult = await executeWithRetry(async () => {
                return await pool.request()
                    .input('sellerId', sql.VarChar, sellerId)
                    .query('SELECT Name, Marketplace FROM Sellers WHERE Id = @sellerId');
            });
            if (sellerResult.recordset[0]) {
                sellerInfo.sellerName = sellerResult.recordset[0].Name || '';
                sellerInfo.sellerMarketplace = sellerResult.recordset[0].Marketplace || '';
            }
        } catch (err) {
            console.warn(`[MarketSync] Could not pre-fetch seller ${sellerId}:`, err.message);
        }

        const CHUNK_SIZE = 100;

        for (let chunkStart = 0; chunkStart < rawResults.length; chunkStart += CHUNK_SIZE) {
            const chunk = rawResults.slice(chunkStart, chunkStart + CHUNK_SIZE);

            const asinCodesToFind = chunk.map(r => this._extractAsinFromData(r))
                .filter(Boolean)
                .map(code => code.toUpperCase());

            if (asinCodesToFind.length === 0) {
                skippedNoCode += chunk.length;
                continue;
            }

            const asinRequest = pool.request();
            asinCodesToFind.forEach((code, i) => asinRequest.input(`code${i}`, code));
            const codeParams = asinCodesToFind.map((_, i) => `@code${i}`).join(', ');

            asinRequest.input('sellerId', sellerId.toUpperCase());
            const asinResult = await executeWithRetry(async () => {
                return await asinRequest.query(
                    `SELECT * FROM Asins WHERE UPPER(SellerId) = @sellerId AND UPPER(AsinCode) IN (${codeParams})`
                );
            });

            const asinMap = new Map(asinResult.recordset.map(a => [a.AsinCode.toUpperCase(), a]));

            // Process the chunk items in sub-chunks of 5 concurrently to prevent connection pool exhaustion and database lock starvation
            const SUB_CHUNK_SIZE = 5;
            for (let subStart = 0; subStart < chunk.length; subStart += SUB_CHUNK_SIZE) {
                const subChunk = chunk.slice(subStart, subStart + SUB_CHUNK_SIZE);
                await Promise.all(subChunk.map(async (rawData) => {
                    const code = this._extractAsinFromData(rawData);
                    if (!code) {
                        skippedNoCode++;
                        return;
                    }

                    const normalizedCode = code.toUpperCase();

                    // Amazon sellers must have real ASINs — never auto-create
                    // skeleton rows for titles/EANs pulled from raw data.
                    if (allowCreation && /^amazon/i.test(sellerInfo.sellerMarketplace || '') && !isUsableAsinCode(normalizedCode)) {
                        skippedNoCode++;
                        return;
                    }

                    let asin = asinMap.get(normalizedCode);

                    if (!asin) {
                        if (allowCreation) {
                            try {
                                const newId = generateId();
                                // Minimal insert for discovery
                                await executeWithRetry(async () => {
                                    await pool.request()
                                        .input('id', sql.VarChar, newId)
                                        .input('asinCode', sql.VarChar, normalizedCode)
                                        .input('sellerId', sql.VarChar, sellerId)
                                        .query(`
                                            INSERT INTO Asins (Id, AsinCode, SellerId, Status, ScrapeStatus, Marketplace, CreatedAt, UpdatedAt)
                                            VALUES (@id, @asinCode, @sellerId, 'Active', 'SCRAPING', (SELECT Marketplace FROM Sellers WHERE Id = @sellerId), dbo.GetEnvDate(), dbo.GetEnvDate())
                                        `);
                                });

                                // Mock basic object for mapping
                                asin = { Id: newId, AsinCode: normalizedCode };
                                createdCount++;
                            } catch (createErr) {
                                console.error(`❌ Failed to auto-create ASIN ${normalizedCode}:`, createErr.message);
                                skippedNoMatch++;
                                return;
                            }
                        } else {
                            if (skippedNoMatch < 5) {
                                console.log(`[MarketSync] Miss: ASIN ${normalizedCode} (Seller: ${sellerId}) not found in DB.`);
                            }
                            skippedNoMatch++;
                            return;
                        }
                    }

                    try {
                        await this.updateAsinMetrics(asin.Id, rawData, asin, sellerInfo);
                        updatedCount++;
                        updatedAsinCodes.push(asin.AsinCode);
                    } catch (err) {
                        console.error(`❌ Error updating ASIN ${asin.AsinCode} in batch:`, err.message);
                    }
                }));
            }
        }

        if (updatedAsinCodes.length > 0) {
            const io = SocketService.getIo();
            if (io) {
                io.emit('scrape_batch_complete', {
                    sellerId: sellerId,
                    count: updatedAsinCodes.length,
                    asinCodes: updatedAsinCodes,
                    timestamp: now
                });
            }
        }

        console.log(`✅ Bulk processing completed. Updated: ${updatedCount}, Created: ${createdCount}, Total: ${rawResults.length}`);
        return {
            success: true,
            updatedCount,
            createdCount,
            skippedNoCode,
            skippedNoMatch,
            total: rawResults.length
        };
    }

    // ==================== HELPER METHODS FOR DATA MAPPING ====================

    /**
     * Get value from raw data with fallback chain
     */
    _getFromRaw(rawData, fieldNames, defaultValue = null) {
        return getFromRaw(rawData, fieldNames, defaultValue);
    }

    /**
     * Parse Product Category from uploaded data
     * Robustly handles HTML breadcrumbs and cleans up noise
     */
    _parseCategory(rawData) {
        if (!rawData) return '';

        const catFields = ['category', 'Category', 'breadcrumbs', 'Breadcrumb', 'Field4'];
        let rawCat = '';

        for (const field of catFields) {
            if (rawData[field] && typeof rawData[field] === 'string' && rawData[field].trim().length > 0) {
                rawCat = rawData[field];
                break;
            }
        }

        if (!rawCat || typeof rawCat !== 'string' || rawCat.trim().length === 0) return '';

        // If it's HTML, parse it
        if (rawCat.includes('<')) {
            let dom;
            try {
                dom = new JSDOM(rawCat);
                const doc = dom.window.document;

                // Find all breadcrumb links
                const links = doc.querySelectorAll('a.a-link-normal');
                const parts = [];
                const seen = new Set();

                for (const link of links) {
                    const text = link.textContent.trim();
                    if (text && text !== '›' && !text.includes('dp_bc_') && !text.includes('ref=') && !seen.has(text)) {
                        seen.add(text);
                        parts.push(text);
                    }
                }

                if (parts.length > 0) {
                    return parts.join(' › ')
                        .replace(/&amp;/g, '&')
                        .replace(/&nbsp;/g, ' ')
                        .trim();
                }
            } catch (e) {
                console.warn('JSDOM category parsing failed:', e.message);
            } finally {
                if (dom) {
                    try { dom.window.close(); } catch (err) {}
                }
            }

            // Regex fallback
            const aTagRegex = /<a[^>]*>([^<]+)<\/a>/gi;
            const matches = [];
            let m;
            while ((m = aTagRegex.exec(rawCat)) !== null) {
                const text = m[1].trim();
                if (text && text !== '›' && !text.includes('dp_bc_') && !text.includes('ref=')) {
                    matches.push(text);
                }
            }
            if (matches.length > 0) {
                return matches.join(' › ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').trim();
            }

            // Remove all HTML tags
            return rawCat.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }

        return rawCat.replace(/\s+/g, ' ').trim();
    }

    /**
     * Parse BSR (Best Sellers Rank) from uploaded data
     * Handles both main and sub ranks intelligently using category classification
     */
    _parseBSR(rawData) {
        if (!rawData) return { main: 0, sub: 0, subBsrString: '', allRanks: [] };

        let main = 0;
        let sub = 0;
        let subBsrString = '';
        const allRanks = [];

        const mainFields = ['alt_bsr', 'BSR', 'bsr', 'Best_Sellers_Rank', 'rank', 'Field9'];
        const subFields = ['alt_sub_bsr', 'sub_BSR', 'sub_bsr', 'Category_Rank', 'Field10'];

        // Helper to extract rank and category from a string
        const extractRankInfo = (s) => {
            if (!s || typeof s !== 'string') return [];

            // Clean string: remove newlines and extra spaces
            const cleanStr = s.replace(/\s+/g, ' ').trim();

            // Extract all rank matches: #123,456 in Category Name
            const matches = [];
            // This regex captures the rank number and the category following "in"
            // It stops at another "#", a newline, or common Amazon "See Top 100" suffixes
            const rankRegex = /#([\d,]+)\s+in\s+([^#\n]+?)(?=\s*(?:\(|#|Best Sellers Rank|$))/gi;
            let m;

            while ((m = rankRegex.exec(cleanStr)) !== null) {
                const rankValue = parseInt(m[1].replace(/,/g, ''));
                const categoryName = m[2].trim().replace(/\s*\(See Top 100 in.*\)\s*/i, '').trim();

                matches.push({
                    rank: rankValue,
                    category: categoryName,
                    full: `#${m[1]} in ${categoryName}`
                });
            }

            // Fallback for simple "#123" without category if no complex ranks found
            if (matches.length === 0) {
                const simpleMatch = cleanStr.match(/#([\d,]+)/);
                if (simpleMatch) {
                    matches.push({
                        rank: parseInt(simpleMatch[1].replace(/,/g, '')),
                        category: '',
                        full: simpleMatch[0]
                    });
                }
            }

            return matches;
        };

        // 1. Gather all unique ranks found across all potential fields
        const allFoundRanks = [];
        [...mainFields, ...subFields].forEach(field => {
            const val = rawData[field];
            if (val) {
                const extracted = extractRankInfo(val);
                extracted.forEach(item => {
                    if (!allFoundRanks.some(r => r.rank === item.rank && r.category === item.category)) {
                        allFoundRanks.push(item);
                    }
                });
            }
        });

        // 2. Classify ranks into Main and Sub
        allFoundRanks.forEach(item => {
            if (!allRanks.includes(item.full)) allRanks.push(item.full);

            // Check if this is a top-level category rank
            const isTopLevel = AMAZON_TOP_LEVEL_CATEGORIES.some(cat =>
                item.category.toLowerCase().trim() === cat.toLowerCase().trim() ||
                item.category.toLowerCase().startsWith(cat.toLowerCase() + ' ')
            );

            if (isTopLevel) {
                // If multiple top-levels exist, the first one found (usually from mainFields) wins
                if (main === 0) main = item.rank;
            } else {
                // If it's not top-level, it's a sub-rank
                if (sub === 0) {
                    sub = item.rank;
                    subBsrString = item.full;
                }
            }
        });

        // No fallback logic here: If main is 0, it stays 0 unless a top-level category match was found.
        return { main, sub, subBsrString, allRanks };
    }

    /**
     * Count images and videos from uploaded image_count HTML
     * Properly detects videoThumbnail class and videoCount span
     */
    _countImagesAndVideos(rawData) {
        let imagesCount = 0;
        let videoCount = 0;
        let images = [];

        const imgHtml = this._getFromRaw(rawData, ['image_count', 'Field6', 'images_html'], '');

        if (imgHtml && typeof imgHtml === 'string' && imgHtml.length > 0) {
            try {
                // Count image thumbnails (li elements with imageThumbnail class)
                const imageLiMatches = imgHtml.match(/<li[^>]*class="[^"]*imageThumbnail[^"]*"[^>]*>/gi) || [];
                imagesCount = imageLiMatches.length;

                // Count video thumbnails specifically
                const videoLiMatches = imgHtml.match(/<li[^>]*class="[^"]*videoThumbnail[^"]*"[^>]*>/gi) || [];

                // Check for video count span (e.g., '<span id="videoCount"...>2 VIDEOS</span>')
                const videoCountSpan = imgHtml.match(/<span[^>]*id="videoCount"[^>]*>(\d+)\s*VIDEOS?<\/span>/i);
                if (videoCountSpan) {
                    videoCount = parseInt(videoCountSpan[1]) || 0;
                } else {
                    videoCount = videoLiMatches.length;
                }

                // Extract image URLs from img tags
                const imgSrcMatches = imgHtml.match(/src="([^"]+\.jpg[^"]*)"/gi);
                if (imgSrcMatches) {
                    images = imgSrcMatches.map(src => src.replace(/src="/g, '').replace(/"/g, ''));
                }

                // If no images found via counting, count all li elements
                if (imagesCount === 0) {
                    const allLiMatches = imgHtml.match(/<li[^>]*>/gi) || [];
                    imagesCount = allLiMatches.length - videoLiMatches.length;
                }
            } catch (e) {
                console.warn('Image count parsing failed:', e.message);
            }
        } else {
            // Fallback to numeric fields
            imagesCount = parseInt(this._getFromRaw(rawData, ['imageCount', 'imagesCount', 'Field6'], 0)) || 0;
            videoCount = parseInt(this._getFromRaw(rawData, ['videoCount', 'video_count', 'videos'], 0)) || 0;
        }

        // Ensure we have at least main image counted
        if (imagesCount === 0) {
            const mainImage = this._getFromRaw(rawData, ['Main_Image', 'mainImage', 'imageUrl', 'Field5'], '');
            if (mainImage) imagesCount = 1;
        }

        return { imagesCount, videoCount, images };
    }

    /**
     * Detect A+ Content presence from uploaded data
     */
    _parseDiscount(rawData, price, mrp) {
        const perc = this._getFromRaw(rawData, ['percentage', 'Discount', 'discount', 'Field15'], '');
        if (perc) {
            const match = perc.match(/(\d+)/);
            if (match) return parseInt(match[1]);
        }
        if (mrp > price && mrp > 0) {
            return Math.round(((mrp - price) / mrp) * 100);
        }
        return 0;
    }

    _detectAplusContent(rawData) {
        return detectAplusContent(rawData);
    }

    /**
     * Parse rating breakdown from HTML or string
     */
    _parseRatingBreakdown(ratingStr) {
        return parseRatingBreakdown(ratingStr);
    }

    /**
     * Parse bullet points from HTML
     */
    _parseBulletPoints(bulletHtml) {
        if (!bulletHtml || typeof bulletHtml !== 'string') return [];

        const bulletPoints = [];

        // Method 1: JSDOM - preserve exact text from <li> elements
        let dom;
        try {
            dom = new JSDOM(bulletHtml);
            const doc = dom.window.document;

            const liTags = doc.querySelectorAll('li');
            for (const li of liTags) {
                let text = li.textContent
                    .replace(/&amp;/g, '&')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/&lt;/g, '<')
                    .replace(/&gt;/g, '>')
                    .replace(/&quot;/g, '"')
                    .replace(/&#39;/g, "'")
                    .replace(/\s+/g, ' ')
                    .trim();

                if (text && text.length > 3 && !bulletPoints.includes(text)) {
                    bulletPoints.push(text);
                }
            }

            if (bulletPoints.length > 0) return bulletPoints;
        } catch (e) {
            console.warn('JSDOM bullet parsing failed:', e.message);
        } finally {
            if (dom) {
                try { dom.window.close(); } catch (err) {}
            }
        }

        // Method 2: Regex for <li> elements
        const liRegex = /<li[^>]*>(.*?)<\/li>/gis;
        let match;
        while ((match = liRegex.exec(bulletHtml)) !== null) {
            let text = match[1]
                .replace(/<span[^>]*>/g, '')
                .replace(/<\/span>/g, '')
                .replace(/<[^>]+>/g, '')
                .replace(/&amp;/g, '&')
                .replace(/&nbsp;/g, ' ')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&#39;/g, "'")
                .replace(/\s+/g, ' ')
                .trim();

            if (text && text.length > 3 && !bulletPoints.includes(text)) {
                bulletPoints.push(text);
            }
        }

        return bulletPoints;
    }

    /**
     * Clean price from various formats
     */
    _cleanPrice(str) {
        if (!str) return 0;
        const cleaned = str.toString().replace(/[₹$€£,]/g, '').trim();
        const match = cleaned.match(/(\d+(?:\.\d+)?)/);
        return match ? parseFloat(match[1]) : 0;
    }

    /**
     * Clean BSR number from string
     */
    _cleanBsr(str) {
        if (!str) return 0;
        const cleaned = str.toString().replace(/,/g, '').trim();
        const match = cleaned.match(/#?(\d+)/);
        return match ? parseInt(match[1]) : 0;
    }

    /**
     * Clean review count from various formats
     */
    _cleanReviewCount(str) {
        return parseReviewCount(str);
    }

    /**
     * Clean deal badge text
     */
    _cleanDealBadge(str) {
        if (!str || str === 'null' || str === '') return 'No deal found';
        const s = str.toString().toLowerCase();

        if (s.includes('limited time deal')) return 'Limited Time Deal';
        if (s.includes('deal of the day')) return 'Deal of the Day';
        if (s.includes('lightning deal')) return 'Lightning Deal';
        if (s.includes('prime deal')) return 'Prime Deal';
        if (s.includes('coupon')) return 'Coupon Available';

        const cleaned = str.trim().replace(/\s+/g, ' ').split(/NO_OF/)[0].trim();
        return cleaned.length > 30 ? cleaned.substring(0, 27) + '...' : (cleaned || 'No deal found');
    }

    /**
     * Clean stock level
     */
    _cleanStock(val) {
        if (!val) return 0;
        if (typeof val === 'number') return val;
        const cleaned = val.toString().replace(/[^0-9]/g, '').trim();
        return parseInt(cleaned) || 0;
    }

    _parseBoolean(val) {
        if (typeof val === 'boolean') return val;
        if (!val) return false;
        const str = val.toString().toLowerCase().trim();
        return ['true', 'yes', '1', 'y', 't', 'active'].includes(str);
    }

    _extractAsinFromData(rawData) {
        if (!rawData) return null;

        // Direct fields - check common ASIN field names
        const direct = this._getFromRaw(rawData, ['Article Code Number', 'Article Code', 'ASIN', 'asin', 'asinCode', 'asin_code', 'AsinCode', 'ASIN_CODE', 'jiocode', 'jiocode_code', 'JIOCODE', 'Jiocode', 'Product_ID', 'ID'], '');
        if (direct) {
            const cleaned = direct.toString().trim().toUpperCase();
            if (/^[A-Z0-9]{10,16}$/.test(cleaned) || /^\d+$/.test(cleaned)) {
                return cleaned;
            }
        }

        // URL extraction - check multiple URL field names
        const urlField = this._getFromRaw(rawData, ['Original_URL', 'Original URL', 'target_url', 'url', 'Url', 'URL', 'ProductURL', 'product_url', 'Page_URL', 'Page URL', 'Product_URL'], '');
        if (urlField && typeof urlField === 'string') {
            // Enhanced regex to match various Amazon URL formats and Ajio format
            const patterns = [
                /\/p\/(\d+)/i, // Ajio format
                /\/dp\/([A-Z0-9]{10})/i,
                /\/product\/([A-Z0-9]{10})/i,
                /\/gp\/product\/([A-Z0-9]{10})/i,
                /\/gp\/offer-listing\/([A-Z0-9]{10})/i,
                /\/([A-Z0-9]{10})(?:[?\/]|$)/i, // Fallback: ASIN at path root
                /[?&]asin=([A-Z0-9]{10})/i, // ASIN in query parameters
                /[?&]ASIN=([A-Z0-9]{10})/i
            ];

            for (const pattern of patterns) {
                const match = urlField.match(pattern);
                if (match) {
                    const asin = match[1].toUpperCase();
                    if (/^[A-Z0-9]{10}$/.test(asin) || /^\d+$/.test(asin)) {
                        return asin;
                    }
                }
            }
        }

        // Ultimate Fallback: search ALL keys for a value matching a 10-char ASIN regex or numeric jiocode
        for (const key of Object.keys(rawData)) {
            const val = rawData[key];
            if (val && typeof val === 'string' && val.length >= 10) {
                const cleaned = val.trim().toUpperCase();
                // Amazon ASIN or 10-15 digit numeric code
                if (/^B0[A-Z0-9]{8}$/.test(cleaned) || (/^\d{10,15}$/.test(cleaned))) {
                    return cleaned;
                }
            }
        }

        return null;
    }

    _extractParentAsinFromData(rawData) {
        if (!rawData) return null;

        // Try common field names for Parent ASIN
        const parent = this._getFromRaw(rawData, [
            'ParentASIN', 'parent_asin', 'parentasin', 'Parent ASIN', 'Parent_ASIN',
            'parent_code', 'Parent_Code', 'ParentCode', 'Parent_ID', 'ParentID'
        ], '');

        if (parent) {
            const cleaned = parent.toString().trim().toUpperCase();
            if (/^[A-Z0-9]{10,16}$/.test(cleaned) || /^\d+$/.test(cleaned)) {
                return cleaned;
            }
        }

        return null;
    }

    async processManualJsonSync(sellerId, jsonData) {
        if (!jsonData || !Array.isArray(jsonData)) {
            throw new Error('Invalid JSON data format. Expected an array of records.');
        }

        console.log(`📂 Manual catalog JSON Sync started for seller ${sellerId} with ${jsonData.length} records.`);

        try {
            // Re-use the robust batch processing logic
            const batchResult = await this.processBatchResults(sellerId, jsonData);
            const updatedCount = batchResult.updatedCount || 0;

            // Log completion
            console.log(`✅ Manual catalog JSON Sync completed. Updated ${updatedCount} ASINs.`);

            return {
                message: `Successfully processed ${jsonData.length} records and updated ${updatedCount} ASINs.`,
                updatedCount,
                totalProcessed: jsonData.length
            };
        } catch (error) {
            console.error('❌ Manual JSON Sync Error:', error.message);
            throw new Error('Failed to process catalog JSON data: ' + error.message);
        }
    }

}

module.exports = new MarketDataSyncService();
