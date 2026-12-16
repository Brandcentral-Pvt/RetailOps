const { sql, getPool, generateId } = require('../database/db');
const XLSX = require('xlsx');
const ExcelJS = require('exceljs');
const fs = require('fs');
const path = require('path');
const SocketService = require('../services/socketService');
const { buildInClause } = require('../utils/sqlHelpers');
const { resolveAccessProfile } = require('../services/accessProfileService');
const { exportWindow } = require('../utils/gmsPhase1');
const sellerSecurity = require('../services/sellerSecurity');
const { filterSpec, queryFacts, historyWindow } = require('../services/gmsAnalyticsService');
const { buildCompleteExport,buildDailyExport } = require('../services/gmsCompleteExport');
const { writeGmsExport,ensureActive } = require('../services/gmsExportWriter');
const { XLSX_MIME,safeExportName,checkFileEnvelope,verifyXlsx } = require('../services/exportFileIntegrity');

const EXPORTS_DIR = path.join(__dirname, '../uploads/exports');

// Ensure exports directory exists
if (!fs.existsSync(EXPORTS_DIR)) {
    fs.mkdirSync(EXPORTS_DIR, { recursive: true });
}

// Available ASIN fields for export
const ALL_ASIN_FIELDS = [
    // Basic
    { key: 'asinCode', label: 'ASIN Code', category: 'Basic' },
    { key: 'parentAsin', label: 'Parent ASIN', category: 'Basic' },
    { key: 'sku', label: 'SKU', category: 'Basic' },
    { key: 'title', label: 'Product Title', category: 'Basic' },
    { key: 'brand', label: 'Brand', category: 'Basic' },
    { key: 'manufacturer', label: 'Manufacturer', category: 'Basic' },
    { key: 'category', label: 'Category', category: 'Basic' },
    { key: 'categoryPath', label: 'Category Path', category: 'Basic' },
    { key: 'subBsrCategories', label: 'Sub BSR Categories', category: 'Basic' },
    { key: 'status', label: 'Status', category: 'Basic' },
    { key: 'scrapeStatus', label: 'Scrape Status', category: 'Basic' },
    { key: 'marketplace', label: 'Marketplace', category: 'Basic' },
    { key: 'stapleLevel', label: 'Staple Level', category: 'Basic' },
    { key: 'weight', label: 'Weight', category: 'Basic' },
    { key: 'dimensions', label: 'Dimensions', category: 'Basic' },
    { key: 'scrapedAsin', label: 'Scraped ASIN', category: 'Basic' },
    { key: 'sellerId', label: 'Seller ID', category: 'Basic' },
    { key: 'sellerExternalId', label: 'Seller External ID', category: 'Basic' },
    { key: 'tags', label: 'Tags', category: 'Basic' },
    { key: 'releaseDate', label: 'Release Date', category: 'Basic' },
    // Pricing
    { key: 'uploadedPrice', label: 'Master Price (₹)', category: 'Pricing' },
    { key: 'currentPrice', label: 'Current Price (₹)', category: 'Pricing' },
    { key: 'mrp', label: 'MRP (₹)', category: 'Pricing' },
    { key: 'dealBadge', label: 'Deal Badge', category: 'Pricing' },
    { key: 'dealStartTime', label: 'Deal Start Date', category: 'Pricing' },
    { key: 'dealEndTime', label: 'Deal End Date', category: 'Pricing' },
    { key: 'dealAccessType', label: 'Deal Access Type', category: 'Pricing' },
    { key: 'hasDeal', label: 'Has Deal', category: 'Pricing' },
    { key: 'dealType', label: 'Deal Type', category: 'Pricing' },
    { key: 'dealPercentClaimed', label: 'Deal % Claimed', category: 'Pricing' },
    { key: 'dealPrice', label: 'Deal Price (₹)', category: 'Pricing' },
    { key: 'savingsAmount', label: 'Savings Amount (₹)', category: 'Pricing' },
    { key: 'priceType', label: 'Price Type', category: 'Pricing' },
    { key: 'discountPercentage', label: 'Discount %', category: 'Pricing' },
    { key: 'secondAsp', label: 'Second ASP (₹)', category: 'Pricing' },
    { key: 'aspDifference', label: 'ASP Difference (₹)', category: 'Pricing' },
    { key: 'priceDispute', label: 'Price Dispute', category: 'Pricing' },
    // Performance
    { key: 'bsr', label: 'Best Seller Rank', category: 'Performance' },
    { key: 'subBsr', label: 'Sub BSR', category: 'Performance' },
    { key: 'subBSRs', label: 'Sub BSRs (All)', category: 'Performance' },
    { key: 'bsrTrend', label: 'BSR Trend', category: 'Performance' },
    { key: 'rating', label: 'Rating', category: 'Performance' },
    { key: 'ratingTrend', label: 'Rating Trend', category: 'Performance' },
    { key: 'reviewCount', label: 'Review Count', category: 'Performance' },
    { key: 'ratingBreakdown', label: 'Rating Breakdown', category: 'Performance' },
    { key: 'totalOrders', label: 'Total Orders', category: 'Performance' },
    { key: 'orderedRevenue', label: 'Ordered Revenue (₹)', category: 'Performance' },
    { key: 'orderedUnits', label: 'Ordered Units', category: 'Performance' },
    { key: 'shippedRevenue', label: 'Shipped Revenue (₹)', category: 'Performance' },
    { key: 'shippedCogs', label: 'Shipped COGS (₹)', category: 'Performance' },
    { key: 'shippedUnits', label: 'Shipped Units', category: 'Performance' },
    { key: 'customerReturns', label: 'Customer Returns', category: 'Performance' },
    { key: 'ads', label: 'Has Ads', category: 'Performance' },
    // LQS
    { key: 'lqs', label: 'LQS Score', category: 'LQS' },
    { key: 'lqsGrade', label: 'LQS Grade', category: 'LQS' },
    { key: 'lqsScore', label: 'LQS Score (Raw)', category: 'LQS' },
    { key: 'cdq', label: 'CDQ Score', category: 'LQS' },
    { key: 'cdqGrade', label: 'CDQ Grade', category: 'LQS' },
    { key: 'titleScore', label: 'Title Score', category: 'LQS' },
    { key: 'titleGrade', label: 'Title Grade', category: 'LQS' },
    { key: 'bulletScore', label: 'Bullet Score', category: 'LQS' },
    { key: 'bulletGrade', label: 'Bullet Grade', category: 'LQS' },
    { key: 'imageScore', label: 'Image Score', category: 'LQS' },
    { key: 'imageGrade', label: 'Image Grade', category: 'LQS' },
    { key: 'descriptionScore', label: 'Description Score', category: 'LQS' },
    { key: 'descriptionGrade', label: 'Description Grade', category: 'LQS' },
    { key: 'titleIssues', label: 'Title Issues', category: 'LQS' },
    { key: 'bulletIssues', label: 'Bullet Issues', category: 'LQS' },
    { key: 'imageIssues', label: 'Image Issues', category: 'LQS' },
    { key: 'descriptionIssues', label: 'Description Issues', category: 'LQS' },
    { key: 'titleRecommendations', label: 'Title Recommendations', category: 'LQS' },
    { key: 'bulletRecommendations', label: 'Bullet Recommendations', category: 'LQS' },
    { key: 'imageRecommendations', label: 'Image Recommendations', category: 'LQS' },
    { key: 'descriptionRecommendations', label: 'Description Recommendations', category: 'LQS' },
    { key: 'titleDetails', label: 'Title Details', category: 'LQS' },
    { key: 'bulletDetails', label: 'Bullet Details', category: 'LQS' },
    { key: 'imageDetails', label: 'Image Details', category: 'LQS' },
    { key: 'descriptionDetails', label: 'Description Details', category: 'LQS' },
    // BuyBox
    { key: 'buyBoxWin', label: 'BuyBox Winner', category: 'BuyBox' },
    { key: 'buyBoxStatus', label: 'BuyBox Status', category: 'BuyBox' },
    { key: 'buyBoxSellerId', label: 'BuyBox Seller ID', category: 'BuyBox' },
    { key: 'soldBy', label: 'Sold By (Current)', category: 'BuyBox' },
    { key: 'soldBySec', label: 'Sold By (Other)', category: 'BuyBox' },
    { key: 'buyBoxes', label: 'BuyBox Details', category: 'BuyBox' },
    { key: 'allOffers', label: 'All Offers', category: 'BuyBox' },
    // Content
    { key: 'hasAplus', label: 'Has A+ Content', category: 'Content' },
    { key: 'aplusContent', label: 'A+ Content Text', category: 'Content' },
    { key: 'aplusModuleCount', label: 'A+ Module Count', category: 'Content' },
    { key: 'aplusAbsentSince', label: 'A+ Days Absent', category: 'Content' },
    { key: 'aplusPresentSince', label: 'A+ Present Since', category: 'Content' },
    { key: 'imagesCount', label: 'Image Count', category: 'Content' },
    { key: 'videoCount', label: 'Video Count', category: 'Content' },
    { key: 'bulletPoints', label: 'Bullet Points Count', category: 'Content' },
    { key: 'bulletPointsText', label: 'Bullet Points Text', category: 'Content' },
    { key: 'productDescription', label: 'Product Description', category: 'Content' },
    { key: 'variantImages', label: 'Variant Images', category: 'Content' },
    { key: 'images', label: 'Images (JSON)', category: 'Content' },
    { key: 'descLength', label: 'Description Length', category: 'Content' },
    // Inventory
    { key: 'availabilityStatus', label: 'Availability Status', category: 'Inventory' },
    { key: 'availability', label: 'Availability', category: 'Inventory' },
    { key: 'stockLevel', label: 'Stock Level', category: 'Inventory' },
    { key: 'lossPerReturn', label: 'Loss Per Return (₹)', category: 'Inventory' },
    // Sync
    { key: 'lastSyncSource', label: 'Last Sync Source', category: 'Sync' },
    { key: 'lastLiveSyncAt', label: 'Last Live Sync', category: 'Sync' },
    { key: 'lastScraperSyncAt', label: 'Last Playwright Sync', category: 'Sync' },
    { key: 'lastScrapeStatus', label: 'Last Scrape Status', category: 'Sync' },
    { key: 'lastScrapeError', label: 'Last Scrape Error', category: 'Sync' },
];

const FIELD_CATEGORIES = [...new Set(ALL_ASIN_FIELDS.map(f => f.category))];

/**
 * Start an export job (background processing)
 * POST /api/export/start
 */
// Store an immutable admission scope with each new catalog export. Recheck
// the snapshot before background reads and downloads so revoked access cannot
// be recovered from a previously generated file.
const catalogAccess = require('../services/asinCatalogAccess');
async function catalogExportScope(pool, user, params) {
    const { strictScope } = require('../services/adsCanonicalScope');
    if (!sellerSecurity.has(user, 'asinmanager_export')) throw sellerSecurity.deny('Catalog export permission required.');
    const sellerIds = params.sellerIds ?? [];
    if (!Array.isArray(sellerIds) || (params.allSellers && sellerIds.length)) throw sellerSecurity.invalid('Invalid seller export selection.');
    const scope = strictScope(user, sellerIds.length ? sellerIds : undefined);
    const marketplace = params.marketplace;
    if (marketplace && (typeof marketplace !== 'string' || !Object.hasOwn(sellerSecurity.MARKETPLACES,sellerSecurity.market(marketplace)))) throw sellerSecurity.invalid('Unsupported marketplace.');
    const request = pool.request();
    let where = sellerSecurity.bindScope(request, sql, user, { marketplace: marketplace ? sellerSecurity.market(marketplace) : null }, 's');
    if (scope.requested.length) {
        request.input('requested', sql.NVarChar(sql.MAX), JSON.stringify(scope.requested));
        where += ' AND s.Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@requested))';
    }
    const rows = (await request.query(`SELECT s.Id, s.Marketplace FROM dbo.Sellers s ${where} ORDER BY s.Id`)).recordset;
    if (scope.requested.some(id => !rows.some(r => r.Id === id))) throw sellerSecurity.deny('A requested seller is outside the export scope.');
    if (params.asinIds !== undefined) {
        const ids = catalogAccess.idsOf(params.asinIds);
        const selected = (await pool.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(ids))
            .query('SELECT Id,SellerId FROM dbo.Asins WHERE Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids))')).recordset;
        if (selected.length !== ids.length || selected.some(row => !rows.some(s => s.Id === row.SellerId))) throw sellerSecurity.deny('A requested ASIN is outside the export scope.');
    }
    return JSON.stringify(rows.map(r => [r.Id, sellerSecurity.market(r.Marketplace)]));
}
exports.startExport = async (req, res) => {
    try {
        const {
            sellerIds = [],
            allSellers = false,
            fields = [],
            dateRange = 'all',
            managerFilter = 'all',
            format = 'csv',
            parentAsin,
            subBsrCategory,
            tags
        } = req.body;

        const userId = (req.user?._id || req.user?.id || '').toString();
        const pool = await getPool();

        if (!["csv","xlsx"].includes(format)) throw sellerSecurity.invalid("Unsupported export format.");
        const params = { ...req.body, catalogScope: await catalogExportScope(pool, req.user, req.body) };
        // Create download record
        const downloadId = generateId();
        const now = new Date();
        const istTime = new Date(now.getTime() + (5.5 * 60 * 60 * 1000));
        const dateStr = istTime.toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const fileName = `asin_export_${dateStr}.${format}`;
        const filePath = path.join(EXPORTS_DIR, `${downloadId}_${fileName}`);

        await pool.request()
            .input('id', sql.VarChar, downloadId)
            .input('userId', sql.VarChar, userId)
            .input('fileName', sql.NVarChar, fileName)
            .input('filePath', sql.NVarChar, filePath)
            .input('format', sql.NVarChar, format)
            .input('status', sql.NVarChar, 'processing')
            .input('params', sql.NVarChar, JSON.stringify(params))
            .query(`
                INSERT INTO Downloads (Id, UserId, FileName, FilePath, Format, Status, Params, CreatedAt)
                VALUES (@id, @userId, @fileName, @filePath, @format, @status, @params, dbo.GetEnvDate())
            `);

        // Return immediately with download ID
        res.json({
            success: true,
            message: 'Export started',
            downloadId,
            fileName
        });

        // Process export in background
        processExportJob(downloadId, params, userId).catch(err => {
            console.error(`Export job ${downloadId} failed:`, err.message);
        });

    } catch (error) {
        console.error('Start Export Error:', error);
        sellerSecurity.sendError(res, error);
    }
};

/**
 * Background export processing function
 */
// Single source of truth for BuyBox own-seller names
const { featuredOfferWinSql } = require('../utils/buyBoxUtils');
const { formatBuyBoxes } = require('../utils/catalogOfferExport');

async function processExportJob(downloadId, params, userId) {
    const pool = await getPool();
    let filePath = null; // tracked here so catch block can clean up partial files
    try {
        const userResult = await pool.request()
            .input('userId', sql.VarChar, userId)
            .query(`SELECT U.Id, U.RoleId, U.ExtraPermissions, U.ExcludedPermissions, R.Name AS RoleName, R.DisplayName AS RoleDisplayName
                FROM Users U JOIN Roles R ON R.Id=U.RoleId AND R.IsActive=1
                WHERE U.Id=@userId AND U.IsActive=1`);
        if (!userResult.recordset[0]) throw new Error('Export access is no longer available.');
        const user = await resolveAccessProfile(userResult.recordset[0], pool);
        if (params.catalogScope !== await catalogExportScope(pool, user, params)) throw sellerSecurity.deny('Catalog export scope changed. Generate a new export.');

        console.log(`📦 [Export] Starting job ${downloadId} for user ${userId}`);

        // Update progress
        await updateDownloadStatus(pool, downloadId, 'processing', 5, null, userId);

        const {
            sellerIds = [],
            allSellers = false,
            fields = [],
            dateRange = 'all',
            managerFilter = 'all',
            format = 'csv',
            // Advanced filters from AsinManagerPage
            search,
            status,
            category,
            brand,
            minPrice,
            maxPrice,
            minBSR,
            maxBSR,
            minLQS,
            maxLQS,
            scrapeStatus,
            buyBoxWin,
            hasAplus,
            parentAsin,
            subBsrCategory,
            tags,
            sku,
            minRating,
            maxRating,
            minReviewCount,
            maxReviewCount,
            minTitleScore,
            maxTitleScore,
            minBulletScore,
            maxBulletScore,
            minImageScore,
            maxImageScore,
            minDescriptionScore,
            maxDescriptionScore,
            priceDispute,
            asinIds = []
        } = params;

        const request = pool.request();
        let whereClause = 'WHERE 1=1' + catalogAccess.predicate(request, sql, user, {
            seller: sellerIds.length ? sellerIds : undefined, marketplace: params.marketplace
        });

        if (asinIds.length > 0) {
            const inClause = buildInClause(request, 'asinId', asinIds);
            whereClause += ` AND a.Id IN (${inClause})`;
        }

        console.log(`🔍 [Export] Generated Where Clause: ${whereClause}`);
        if (asinIds.length > 0) console.log(`🔍 [Export] Specific ASINs requested: ${asinIds.length}`);

        // Apply advanced filters (Always apply these even if specific sellers are selected)
        if (asinIds.length === 0) {
            if (search) {
                request.input('search', sql.NVarChar, `%${search}%`);
                whereClause += ' AND (a.AsinCode LIKE @search OR a.Title LIKE @search OR a.Sku LIKE @search)';
            }
            if (status) {
                request.input('status', sql.NVarChar, status);
                whereClause += ' AND a.Status = @status';
            }
            if (category) {
                request.input('category', sql.NVarChar, category);
                whereClause += ' AND a.Category = @category';
            }
            if (brand) {
                request.input('brand', sql.NVarChar, brand);
                whereClause += ' AND a.Brand = @brand';
            }
            if (scrapeStatus) {
                request.input('scrapeStatus', sql.NVarChar, scrapeStatus);
                whereClause += ' AND a.ScrapeStatus = @scrapeStatus';
            }
            if (hasAplus !== undefined && hasAplus !== '' && hasAplus !== null) {
                request.input('hasAplus', sql.Bit, (hasAplus === true || hasAplus === 'true') ? 1 : 0);
                whereClause += ' AND a.HasAplus = @hasAplus';
            }
            if (buyBoxWin !== undefined && buyBoxWin !== '' && buyBoxWin !== null) {
                request.input('ownBuyBox', sql.Bit, buyBoxWin === true || buyBoxWin === 'true');
                whereClause += ` AND ${featuredOfferWinSql('a', {hasMerchantId: true})} = @ownBuyBox`;
            }
            if (priceDispute !== undefined && priceDispute !== '' && priceDispute !== null) {
                if (priceDispute === 'true' || priceDispute === true) {
                    whereClause += ' AND a.PriceDispute = 1';
                } else {
                    whereClause += ' AND (a.PriceDispute = 0 OR a.PriceDispute IS NULL)';
                }
            }
            if (minPrice) {
                request.input('minPrice', sql.Decimal(18, 2), parseFloat(minPrice));
                whereClause += ' AND a.CurrentPrice >= @minPrice';
            }
            if (maxPrice) {
                request.input('maxPrice', sql.Decimal(18, 2), parseFloat(maxPrice));
                whereClause += ' AND a.CurrentPrice <= @maxPrice';
            }
            if (minBSR) {
                request.input('minBSR', sql.Int, parseInt(minBSR));
                whereClause += ' AND a.BSR >= @minBSR';
            }
            if (maxBSR) {
                request.input('maxBSR', sql.Int, parseInt(maxBSR));
                whereClause += ' AND a.BSR <= @maxBSR';
            }
            if (minLQS) {
                request.input('minLQS', sql.Decimal(5, 2), parseFloat(minLQS));
                whereClause += ' AND a.LQS >= @minLQS';
            }
            if (maxLQS) {
                request.input('maxLQS', sql.Decimal(5, 2), parseFloat(maxLQS));
                whereClause += ' AND a.LQS <= @maxLQS';
            }
            if (parentAsin) {
                request.input('parentAsin', sql.NVarChar, parentAsin);
                whereClause += ' AND a.ParentAsin = @parentAsin';
            }
            if (sku) {
                request.input('skuFilter', sql.NVarChar, `%${sku}%`);
                whereClause += ' AND a.Sku LIKE @skuFilter';
            }
            if (subBsrCategory) {
                request.input('subBsrCategory', sql.NVarChar, `%${subBsrCategory}%`);
                whereClause += ' AND a.SubBSRs LIKE @subBsrCategory';
            }
            if (minRating) {
                request.input('minRating', sql.Decimal(3, 2), parseFloat(minRating));
                whereClause += ' AND a.Rating >= @minRating';
            }
            if (maxRating) {
                request.input('maxRating', sql.Decimal(3, 2), parseFloat(maxRating));
                whereClause += ' AND a.Rating <= @maxRating';
            }
            if (minReviewCount) {
                request.input('minReviewCount', sql.Int, parseInt(minReviewCount));
                whereClause += ' AND a.ReviewCount >= @minReviewCount';
            }
            if (maxReviewCount) {
                request.input('maxReviewCount', sql.Int, parseInt(maxReviewCount));
                whereClause += ' AND a.ReviewCount <= @maxReviewCount';
            }

            // LQS Breakdown Filters
            if (minTitleScore) { request.input('minTitleScore', sql.Float, parseFloat(minTitleScore)); whereClause += ' AND a.TitleScore >= @minTitleScore'; }
            if (maxTitleScore) { request.input('maxTitleScore', sql.Float, parseFloat(maxTitleScore)); whereClause += ' AND a.TitleScore <= @maxTitleScore'; }
            if (minBulletScore) { request.input('minBulletScore', sql.Float, parseFloat(minBulletScore)); whereClause += ' AND a.BulletScore >= @minBulletScore'; }
            if (maxBulletScore) { request.input('maxBulletScore', sql.Float, parseFloat(maxBulletScore)); whereClause += ' AND a.BulletScore <= @maxBulletScore'; }
            if (minImageScore) { request.input('minImageScore', sql.Float, parseFloat(minImageScore)); whereClause += ' AND a.ImageScore >= @minImageScore'; }
            if (maxImageScore) { request.input('maxImageScore', sql.Float, parseFloat(maxImageScore)); whereClause += ' AND a.ImageScore <= @maxImageScore'; }
            if (minDescriptionScore) { request.input('minDescScore', sql.Float, parseFloat(minDescriptionScore)); whereClause += ' AND a.DescriptionScore >= @minDescScore'; }
            if (maxDescriptionScore) { request.input('maxDescScore', sql.Float, parseFloat(maxDescriptionScore)); whereClause += ' AND a.DescriptionScore <= @maxDescScore'; }

            // Tags filter
            if (tags && (Array.isArray(tags) ? tags.length > 0 : tags)) {
                const tagList = Array.isArray(tags) ? tags : [tags];
                tagList.forEach((t, i) => {
                    const paramName = `tag_${i}`;
                    request.input(paramName, sql.NVarChar, `%${t.trim()}%`);
                    whereClause += ` AND a.Tags LIKE @${paramName}`;
                });
            }

            // Date Range — COALESCE for compatibility with NULL LastScrapedAt
            // 'today' and 'yesterday' skip date filter for ASIN export (show current data)
            if (dateRange === 'yesterday' || dateRange === 'today') {
                // No date filter — export current ASIN data for selected sellers
            } else if (dateRange === '7days') whereClause += ' AND COALESCE(a.LastScrapedAt, a.CreatedAt) >= DATEADD(DAY, -7, dbo.GetEnvDate())';
            else if (dateRange === '30days') whereClause += ' AND COALESCE(a.LastScrapedAt, a.CreatedAt) >= DATEADD(DAY, -30, dbo.GetEnvDate())';
            else if (dateRange === '90days') whereClause += ' AND COALESCE(a.LastScrapedAt, a.CreatedAt) >= DATEADD(DAY, -90, dbo.GetEnvDate())';
            else if (dateRange && typeof dateRange === 'object' && dateRange.start) {
                request.input('dateStart', sql.DateTime2, new Date(dateRange.start));
                whereClause += ' AND COALESCE(a.LastScrapedAt, a.CreatedAt) >= @dateStart';
                if (dateRange.end) {
                    const dEnd = new Date(dateRange.end);
                    dEnd.setHours(23, 59, 59, 999);
                    request.input('dateEnd', sql.DateTime2, dEnd);
                    whereClause += ' AND COALESCE(a.LastScrapedAt, a.CreatedAt) <= @dateEnd';
                }
            }
        }

        await updateDownloadStatus(pool, downloadId, 'processing', 20, null, userId);

        // BUILD FIELD LIST - Map frontend field keys to actual SQL columns
        const gmsSum = column => `(SELECT SUM(ISNULL(g.[${column}], 0)) FROM GmsDailyPerformance g
            WHERE ${catalogAccess.ownedFact()})`;
        const sqlFieldMapping = {
            'asinCode': 'a.AsinCode',
            'parentAsin': 'a.ParentAsin',
            'sku': 'a.Sku',
            'title': 'a.Title',
            'brand': 'a.Brand',
            'category': 'a.Category',
            'categoryPath': 'a.CategoryPath',
            'status': 'a.Status',
            'scrapeStatus': 'a.ScrapeStatus',
            'marketplace': 'a.Marketplace',
            'stapleLevel': 'a.StapleLevel',
            'weight': 'a.Weight',
            'dimensions': 'a.Dimensions',
            'scrapedAsin': 'a.ScrapedAsin',
            'uploadedPrice': 'a.UploadedPrice',
            'currentPrice': 'a.CurrentPrice',
            'mrp': 'a.Mrp',
            'dealBadge': 'a.DealBadge',
            'dealStartTime': 'a.DealStartTime',
            'dealEndTime': 'a.DealEndTime',
            'dealAccessType': 'a.DealAccessType',
            'hasDeal': 'a.HasDeal',
            'dealType': 'a.DealType',
            'dealPercentClaimed': 'a.DealPercentClaimed',
            'manufacturer': 'a.Manufacturer',
            'priceDispute': 'a.PriceDispute',
            'priceType': 'a.PriceType',
            'discountPercentage': 'a.DiscountPercentage',
            'secondAsp': 'a.SecondAsp',
            'aspDifference': 'a.AspDifference',
            'bsr': 'a.BSR',
            'totalOrders': 'ISNULL(op.totalOrders, 0)',
            'orderedRevenue': gmsSum('OrderedRevenue'),
            'orderedUnits': gmsSum('OrderedUnits'),
            'shippedRevenue': gmsSum('ShippedRevenue'),
            'shippedCogs': gmsSum('ShippedCOGS'),
            'shippedUnits': gmsSum('ShippedUnits'),
            'customerReturns': gmsSum('CustomerReturns'),
            'ads': 'a.Ads',
            'subBsr': 'a.SubBsr',
            'subBSRs': 'a.SubBSRs',
            'subBsrCategories': 'a.SubBSRCategory',
            'bsrTrend': 'a.BsrTrend',
            'rating': 'a.Rating',
            'ratingTrend': 'a.RatingTrend',
            'reviewCount': 'a.ReviewCount',
            'ratingBreakdown': 'a.RatingBreakdown',
            'lqs': 'a.LQS',
            'lqsGrade': 'a.LQSGrade',
            'lqsScore': 'a.LqsScore',
            'titleScore': 'a.TitleScore',
            'titleGrade': 'a.TitleGrade',
            'bulletScore': 'a.BulletScore',
            'bulletGrade': 'a.BulletGrade',
            'imageScore': 'a.ImageScore',
            'imageGrade': 'a.ImageGrade',
            'descriptionScore': 'a.DescriptionScore',
            'descriptionGrade': 'a.DescriptionGrade',
            'cdq': 'a.Cdq',
            'cdqGrade': 'a.CdqGrade',
            'buyBoxWin': featuredOfferWinSql('a', {hasMerchantId: true}),
            'buyBoxStatus': featuredOfferWinSql('a', {hasMerchantId: true}),
            'buyBoxSellerId': 'a.FeaturedOfferMerchantId',
            'soldBy': 'a.SoldBy',
            'soldBySec': 'a.SoldBySec',
            'allOffers': 'a.AllOffers',
            'buyBoxes': 'a.BuyBoxes',
            'hasAplus': 'a.HasAplus',
            'aplusContent': 'a.AplusContent',
            'aplusModuleCount': 'a.AplusModuleCount',
            'aplusAbsentSince': 'a.AplusAbsentSince',
            'imagesCount': 'a.ImagesCount',
            'videoCount': 'a.VideoCount',
            'bulletPoints': 'a.BulletPoints',
            'bulletPointsText': 'a.BulletPointsText',
            'productDescription': 'a.ProductDescription',
            'variantImages': 'a.VariantImages',
            'images': 'a.Images',
            'availabilityStatus': 'a.AvailabilityStatus',
            'stockLevel': 'a.StockLevel',
            'lossPerReturn': 'a.LossPerReturn',
            'sellerId': 'a.SellerId',
            'sellerExternalId': 'a.SellerExternalId',
            'lastSyncSource': 'a.LastSyncSource',
            'lastLiveSyncAt': 'a.LastScrapedAt',
            'lastScraperSyncAt': "CASE WHEN a.LastSyncSource='SCRAPER' THEN a.LastScrapedAt END",
            'lastCatalogSyncAt': 'a.LastScrapedAt',
            'lastOctoparseSyncAt': 'a.LastScrapedAt',
            // Date fields removed per request — users don't need them in export
            'lastScraped': null,
            'createdAt': null,
            'updatedAt': null,
            'releaseDate': 'a.ReleaseDate',
            'tags': 'a.Tags',
            'aplusPresentSince': 'a.AplusPresentSince',
            'hasAplus': 'a.HasAplus',
            'aplusModuleCount': 'a.AplusModuleCount',
            'aplusContent': 'a.AplusContent',
            'imagesCount': 'a.ImagesCount',
            'videoCount': 'a.VideoCount',
            'bulletPoints': 'a.BulletPoints',
            'bulletPointsText': 'a.BulletPointsText',
            'productDescription': 'a.ProductDescription',
            'variantImages': 'a.VariantImages',
            'images': 'a.Images',
            'availabilityStatus': 'a.AvailabilityStatus',
            'availability': 'a.Availability',
            'stockLevel': 'a.StockLevel',
            'lossPerReturn': 'a.LossPerReturn',
            'lastSyncSource': 'a.LastSyncSource',
            'lastLiveSyncAt': 'a.LastScrapedAt',
            'lastScraperSyncAt': "CASE WHEN a.LastSyncSource='SCRAPER' THEN a.LastScrapedAt END",
            'lastCatalogSyncAt': 'a.LastScrapedAt',
            'lastOctoparseSyncAt': 'a.LastScrapedAt',
            'lastScrapeStatus': 'a.LastScrapeStatus',
            'lastScrapeError': 'a.LastScrapeError',
            'dealBadge': 'a.DealBadge',
            'dealStartTime': 'a.DealStartTime',
            'dealEndTime': 'a.DealEndTime',
            'dealAccessType': 'a.DealAccessType',
            'dealPercentClaimed': 'a.DealPercentClaimed',
            'hasDeal': 'a.HasDeal',
            'dealType': 'a.DealType',
            'dealPrice': 'a.DealPrice',
            'savingsAmount': 'a.SavingsAmount',
            'priceType': 'a.PriceType',
            'discountPercentage': 'a.DiscountPercentage',
            'secondAsp': 'a.SecondAsp',
            'aspDifference': 'a.AspDifference',
            'priceDispute': 'a.PriceDispute',
            'subBsr': 'a.SubBsr',
            'subBSRs': 'a.SubBSRs',
            'subBsrCategories': 'a.SubBSRCategory',
            'bsrTrend': 'a.BsrTrend',
            'rating': 'a.Rating',
            'ratingTrend': 'a.RatingTrend',
            'reviewCount': 'a.ReviewCount',
            'ratingBreakdown': 'a.RatingBreakdown',
            'totalOrders': 'ISNULL(op.totalOrders, 0)',
            'orderedRevenue': gmsSum('OrderedRevenue'),
            'orderedUnits': gmsSum('OrderedUnits'),
            'shippedRevenue': gmsSum('ShippedRevenue'),
            'shippedCogs': gmsSum('ShippedCOGS'),
            'shippedUnits': gmsSum('ShippedUnits'),
            'customerReturns': gmsSum('CustomerReturns'),
            'ads': 'a.Ads',
            'lqs': 'a.LQS',
            'lqsGrade': 'a.LQSGrade',
            'lqsScore': 'a.LqsScore',
            'titleScore': 'a.TitleScore',
            'titleGrade': 'a.TitleGrade',
            'bulletScore': 'a.BulletScore',
            'bulletGrade': 'a.BulletGrade',
            'imageScore': 'a.ImageScore',
            'imageGrade': 'a.ImageGrade',
            'descriptionScore': 'a.DescriptionScore',
            'descriptionGrade': 'a.DescriptionGrade',
            'cdq': 'a.Cdq',
            'cdqGrade': 'a.CdqGrade',
            'buyBoxWin': featuredOfferWinSql('a', {hasMerchantId: true}),
            'buyBoxStatus': featuredOfferWinSql('a', {hasMerchantId: true}),
            'buyBoxSellerId': 'a.FeaturedOfferMerchantId',
            'soldBy': 'a.SoldBy',
            'soldBySec': 'a.SoldBySec',
            'allOffers': 'a.AllOffers',
            'buyBoxes': 'a.BuyBoxes',
            'hasAplus': 'a.HasAplus',
            'aplusContent': 'a.AplusContent',
            'aplusModuleCount': 'a.AplusModuleCount',
            'aplusAbsentSince': 'a.AplusAbsentSince',
            'aplusPresentSince': 'a.AplusPresentSince',
            'imagesCount': 'a.ImagesCount',
            'videoCount': 'a.VideoCount',
            'bulletPoints': 'a.BulletPoints',
            'bulletPointsText': 'a.BulletPointsText',
            'productDescription': 'a.ProductDescription',
            'variantImages': 'a.VariantImages',
            'images': 'a.Images',
            'descLength': 'a.DescLength',
            'availabilityStatus': 'a.AvailabilityStatus',
            'availability': 'a.Availability',
            'stockLevel': 'a.StockLevel',
            'lossPerReturn': 'a.LossPerReturn',
            'sellerId': 'a.SellerId',
            'sellerExternalId': 'a.SellerExternalId',
            'lastSyncSource': 'a.LastSyncSource',
            'lastLiveSyncAt': 'a.LastScrapedAt',
            'lastScraperSyncAt': "CASE WHEN a.LastSyncSource='SCRAPER' THEN a.LastScrapedAt END",
            'lastCatalogSyncAt': 'a.LastScrapedAt',
            'lastOctoparseSyncAt': 'a.LastScrapedAt',
            'lastScrapeStatus': 'a.LastScrapeStatus',
            'lastScrapeError': 'a.LastScrapeError',
            // Date fields removed per request — users don't need them in export
            'lastScraped': null,
            'createdAt': null,
            'updatedAt': null,
            'releaseDate': 'a.ReleaseDate',
            'tags': 'a.Tags',
            'categoryPath': 'a.CategoryPath',
            'subBsrCategories': 'a.SubBSRCategory',
            'scrapedAsin': 'a.ScrapedAsin',
            'weight': 'a.Weight',
            'stapleLevel': 'a.StapleLevel',
            'manufacturer': 'a.Manufacturer',
            'cdq': 'a.Cdq',
            'cdqGrade': 'a.CdqGrade',
            'lqsScore': 'a.LqsScore',
            'titleIssues': 'a.TitleIssues',
            'bulletIssues': 'a.BulletIssues',
            'imageIssues': 'a.ImageIssues',
            'descriptionIssues': 'a.DescriptionIssues',
            'titleRecommendations': 'a.TitleRecommendations',
            'bulletRecommendations': 'a.BulletRecommendations',
            'imageRecommendations': 'a.ImageRecommendations',
            'descriptionRecommendations': 'a.DescriptionRecommendations',
            'titleDetails': 'a.TitleDetails',
            'bulletDetails': 'a.BulletDetails',
            'imageDetails': 'a.ImageDetails',
            'descriptionDetails': 'a.DescriptionDetails',
            'buyBoxSellerId': 'a.FeaturedOfferMerchantId',
            'allOffers': 'a.AllOffers',
            'buyBoxes': 'a.BuyBoxes',
        };

        // Build SELECT columns with aliases to match frontend camelCase keys
        const selectColumns = fields.map(f => {
            const sqlField = sqlFieldMapping[f];
            if (!sqlField) return null;
            return `${sqlField} AS [${f.replace(/[\]]/g, '')}]`;
        }).filter(Boolean).join(', ');

        let selectQuery = '';
        let sortedDates = [];
        let historyMetrics = [];
        const headers = [];

        // Build label mapping for standard live export
        const labelMapping = {};
        ALL_ASIN_FIELDS.forEach(f => { labelMapping[f.key] = f.label; });
        labelMapping['sellerName'] = 'Seller Name';

        if (params.isHistorical) {
            // Replace a.LastScrapedAt with ah.Date in whereClause
            const dateWhereClause = whereClause.replace(/a\.LastScrapedAt/g, 'ah.Date');

            // Fetch unique dates first
            const datesRequest = pool.request();
            Object.keys(request.parameters).forEach(key => {
                const param = request.parameters[key];
                datesRequest.input(key, param.type, param.value);
            });
            const datesQuery = `
                SELECT DISTINCT CONVERT(varchar, ah.Date, 23) as [Date]
                FROM AsinHistory ah
                JOIN Asins a ON ah.AsinId = a.Id
                LEFT JOIN Sellers s ON a.SellerId = s.Id
                ${dateWhereClause}
                ORDER BY [Date] ASC
            `;
            const datesResult = await datesRequest.query(datesQuery);
            sortedDates = datesResult.recordset.map(r => r.Date);

            // Map user-selected fields to AsinHistory columns
            const fieldToHistoryCol = {
                currentPrice: 'Price', mrp: 'MRP', discountPercentage: 'Discount',
                bsr: 'BSR', subBSR: 'SubBSR', subBsrCategory: 'SubBSRCategory',
                rating: 'Rating', reviewCount: 'ReviewCount',
                buyBoxWin: 'BuyBoxStatus', hasAplus: 'HasAplus',
                stockLevel: 'StockLevel', availabilityStatus: 'AvailabilityStatus',
                lqs: 'LQS', manufacturer: 'Manufacturer',
                mainImage: 'ImageUrl', images: 'Images', bulletPointCount: 'BulletPoints'
            };

            // Determine which metrics to include in historical export
            if (fields && fields.length > 0) {
                // Use user-selected fields, mapped to AsinHistory columns
                historyMetrics = fields
                    .filter(f => fieldToHistoryCol[f])
                    .map(f => ({
                        key: f,
                        name: labelMapping[f] || f,
                        metricKey: fieldToHistoryCol[f]
                    }));
            }
            // Always include core metrics if user didn't select any history-compatible fields
            if (historyMetrics.length === 0) {
                historyMetrics = [
                    { key: 'currentPrice', name: 'Price (₹)', metricKey: 'Price' },
                    { key: 'bsr', name: 'BSR', metricKey: 'BSR' },
                    { key: 'subBSR', name: 'SubBSR', metricKey: 'SubBSR' },
                    { key: 'rating', name: 'Rating', metricKey: 'Rating' },
                    { key: 'reviewCount', name: 'Reviews', metricKey: 'ReviewCount' },
                    { key: 'buyBoxWin', name: 'BuyBox Win', metricKey: 'BuyBoxStatus' },
                    { key: 'stockLevel', name: 'Stock', metricKey: 'StockLevel' },
                    { key: 'lqs', name: 'LQS', metricKey: 'LQS' }
                ];
            }

            // Construct headers
            headers.push('ASIN Code', 'Product Title', 'Brand');
            historyMetrics.forEach(m => {
                sortedDates.forEach(d => {
                    headers.push(`${m.name}(${d})`);
                });
            });

            // Build SELECT columns for history query
            const historySelectCols = historyMetrics.map(m => {
                if (m.metricKey === 'BuyBoxStatus') {
                    return `CASE ah.BuyBoxStatus WHEN 1 THEN 'Yes' WHEN 0 THEN 'No' ELSE 'Unknown' END as [${m.name}]`;
                }
                return `ah.[${m.metricKey}] as [${m.name}]`;
            }).join(',\n                  ');

            selectQuery = `
                SELECT 
                  CONVERT(varchar, ah.Date, 23) as [Date],
                  a.AsinCode as [ASIN Code],
                  a.Title as [Product Title],
                  s.Name as [Brand],
                  ${historySelectCols}
                FROM AsinHistory ah
                JOIN Asins a ON ah.AsinId = a.Id
                LEFT JOIN Sellers s ON a.SellerId = s.Id
                ${dateWhereClause}
                ORDER BY a.AsinCode ASC, ah.Date ASC
            `;
        } else {
            // Join totalOrders subquery if requested to optimize performance
            let fromClause = 'FROM Asins a LEFT JOIN Sellers s ON a.SellerId = s.Id';
            if (fields.includes('totalOrders')) {
                fromClause += ` LEFT JOIN (
                    SELECT SellerId, Asin, SUM(ISNULL(Orders, 0) + ISNULL(OrganicOrders, 0)) as totalOrders
                    FROM AdsPerformance
                    GROUP BY SellerId, Asin
                ) op ON a.AsinCode = op.Asin AND a.SellerId = op.SellerId`;
            }

            // Map headers
            fields.forEach(f => {
                headers.push(labelMapping[f] || f);
            });

            const offerIdentity = fields.includes('buyBoxes')
                ? ', a.FeaturedOfferMerchantId AS exportMerchantId, a.SoldBy AS exportSoldBy, s.Marketplace AS exportMarketplace' : '';
            selectQuery = `
                SELECT ${selectColumns}, s.Name as sellerName${offerIdentity}
                ${fromClause}
                ${whereClause}
                ORDER BY a.AsinCode ASC
            `;
        }

        console.log(`📊 [Export] Running query: ${selectQuery.substring(0, 500)}${selectQuery.length > 500 ? '...' : ''}`);
        await updateDownloadStatus(pool, downloadId, 'processing', 30, null, userId);

        const resultDownloads = await pool.request()
            .input('id', sql.VarChar, downloadId)
            .query('SELECT FileName FROM Downloads WHERE Id = @id');
        const fileName = resultDownloads.recordset[0]?.FileName || `asin_export_${downloadId}.${format}`;
        filePath = path.join(EXPORTS_DIR, `${downloadId}_${fileName}`);

        // Define stream writer helpers
        const formatCSVRow = (fieldsArray) => {
            return fieldsArray.map(val => {
                if (val === null || val === undefined) return '""';
                const str = String(val).replace(/"/g, '""');
                return `"${str}"`;
            }).join(',') + '\r\n';
        };

        const cleanStringValue = (value) => {
            if (typeof value === 'string') {
                return value
                    .replace(/&amp;/g, '&')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/&lt;/g, '<')
                    .replace(/&gt;/g, '>')
                    .replace(/&quot;/g, '"')
                    .replace(/&#39;/g, "'")
                    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
                    .trim();
            }
            return value;
        };

        const mapAsinRow = (row, fieldsList) => {
            const item = {};
            fieldsList.forEach(field => {
                const label = labelMapping[field] || field;
                let value = row[field];
                if (value === undefined) {
                    const colName = sqlFieldMapping[field];
                    if (colName) {
                        const simpleCol = colName.includes('.') ? colName.split('.')[1] : colName;
                        value = row[simpleCol];
                    }
                }

                if (field === 'brand' || field === 'Brand') {
                    value = row.sellerName || row.SellerName || row.brand || row.Brand || '';
                } else if ((field === 'buyBoxWin' || field === 'buyBoxStatus') && value == null) {
                    value = 'Unknown';
                } else if (field === 'buyBoxWin' || field === 'buyBoxStatus' || field === 'hasAplus' || field === 'priceDispute') {
                    value = (value === 1 || value === true || value === 'true' || value === 'Yes') ? 'Yes' : 'No';
                } else if (field === 'availabilityStatus') {
                    value = value || 'Available';
                } else if (field === 'tags' || field === 'Tags') {
                    try {
                        const parsed = typeof value === 'string' ? JSON.parse(value || '[]') : (value || []);
                        value = Array.isArray(parsed) ? parsed.join(', ') : parsed;
                    } catch { value = value || ''; }
                } else if (field === 'subBSRs' || field === 'SubBSRs') {
                    try {
                        const parsed = typeof value === 'string' ? JSON.parse(value || '[]') : (value || []);
                        value = Array.isArray(parsed) ? parsed.map(b => `${b.category}: ${b.rank}`).join(' | ') : value;
                    } catch { value = value || ''; }
                } else if (field === 'buyBoxes' || field === 'BuyBoxes') {
                    try {
                        const parsed = typeof value === 'string' ? JSON.parse(value || '[]') : (value || []);
                        value = formatBuyBoxes(parsed, {merchantId: row.exportMerchantId, soldBy: row.exportSoldBy, marketplace: row.exportMarketplace});
                    } catch { value = ''; }
                } else if (field === 'allOffers' || field === 'AllOffers') {
                    try {
                        const parsed = typeof value === 'string' ? JSON.parse(value || '[]') : (value || []);
                        value = Array.isArray(parsed) ? parsed.map(o => `${o.seller || 'N/A'}: ₹${o.price || 0}`).join(' | ') : '';
                    } catch { value = ''; }
                } else if (field === 'ratingBreakdown' || field === 'RatingBreakdown') {
                    try {
                        const parsed = typeof value === 'string' ? JSON.parse(value || '{}') : (value || {});
                        value = Object.entries(parsed).map(([star, pct]) => `${star}: ${pct}`).join(', ');
                    } catch { value = ''; }
                } else if (['createdAt', 'updatedAt', 'lastScraped', 'releaseDate', 'CreatedAt', 'UpdatedAt', 'LastScrapedAt'].includes(field)) {
                    if (value) value = new Date(value).toLocaleString('en-IN');
                } else if (field === 'sellerName' || field === 'SellerName') {
                    value = row.sellerName || row.SellerName || '';
                } else if (field === 'bulletPointsText' || field === 'BulletPointsText') {
                    try {
                        const parsed = typeof value === 'string' ? JSON.parse(value || '[]') : (value || []);
                        value = Array.isArray(parsed) ? parsed.join(' | ') : value;
                    } catch { value = value || ''; }
                }

                item[label] = (value === null || value === undefined) ? '' : cleanStringValue(value);
            });
            return item;
        };

        let writer;
        let csvStream;
        let workbook;
        let worksheet;
        let rowCount = 0;

        const borderStyle = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };

        if (format === 'csv') {
            csvStream = fs.createWriteStream(filePath, { encoding: 'utf8' });
            csvStream.write('\uFEFF');
            writer = {
                writeHeader: (headersArray) => {
                    csvStream.write(formatCSVRow(headersArray));
                },
                addRow: (rowObj) => {
                    rowCount++;
                    const values = headers.map(h => rowObj[h]);
                    csvStream.write(formatCSVRow(values));
                },
                commit: async () => {
                    return new Promise((resolve, reject) => {
                        csvStream.end(err => {
                            if (err) reject(err);
                            else resolve();
                        });
                    });
                }
            };
        } else {
            // Non-streaming Excel writer — guaranteed file integrity
            workbook = new ExcelJS.Workbook();
            worksheet = workbook.addWorksheet('ASINs');
            writer = {
                writeHeader: (headersArray) => {
                    worksheet.columns = headersArray.map(h => ({
                        header: h,
                        key: h,
                        width: h.includes('Title') ? 40 : 18
                    }));
                    
                    const headerRow = worksheet.getRow(1);
                    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                    headerRow.fill = {
                        type: 'pattern',
                        pattern: 'solid',
                        fgColor: { argb: 'FF1E293B' }
                    };
                    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
                    headerRow.height = 24;
                },
                addRow: (rowObj) => {
                    rowCount++;
                    const row = worksheet.addRow(rowObj);
                    row.eachCell(cell => {
                        cell.border = borderStyle;
                    });
                },
                commit: async () => {
                    // Write workbook to buffer then to file for guaranteed integrity
                    const buffer = await workbook.xlsx.writeBuffer();
                    fs.writeFileSync(filePath, buffer);
                }
            };
        }

        // Execute query in stream mode
        await new Promise((resolve, reject) => {
            const selectRequest = pool.request();
            console.log(`📊 [Export] Copying ${Object.keys(request.parameters).length} parameters`);
            Object.keys(request.parameters).forEach(key => {
                const param = request.parameters[key];
                selectRequest.input(key, param.type, param.value);
            });

            selectRequest.stream = true;

            let currentAsin = null;
            let currentAsinData = null;
            let headersWritten = false;

            selectRequest.on('row', row => {
                try {
                    if (params.isHistorical) {
                        if (!headersWritten) {
                            writer.writeHeader(headers);
                            headersWritten = true;
                        }

                        const asin = row['ASIN Code'];
                        if (asin !== currentAsin) {
                            if (currentAsinData) {
                                const finalObj = {
                                    'ASIN Code': currentAsinData['ASIN Code'],
                                    'Product Title': currentAsinData['Product Title'],
                                    'Brand': currentAsinData['Brand']
                                };
                                historyMetrics.forEach(m => {
                                    sortedDates.forEach(d => {
                                        const dateData = currentAsinData._dates.get(d);
                                        const val = dateData ? dateData[m.metricKey] : undefined;
                                        finalObj[`${m.name}(${d})`] = (val !== undefined && val !== null) ? val : '';
                                    });
                                });
                                writer.addRow(finalObj);
                            }

                            currentAsin = asin;
                            currentAsinData = {
                                'ASIN Code': asin,
                                'Product Title': row['Product Title'] || '',
                                'Brand': row['Brand'] || '',
                                _dates: new Map()
                            };
                        }

                        const dateKey = row['Date'];
                        if (!currentAsinData._dates.has(dateKey)) {
                            currentAsinData._dates.set(dateKey, {});
                        }
                        historyMetrics.forEach(m => {
                            const val = row[m.name];
                            if (val !== undefined && val !== null) {
                                currentAsinData._dates.get(dateKey)[m.metricKey] = val;
                            }
                        });
                    } else {
                        if (!headersWritten) {
                            writer.writeHeader(headers);
                            headersWritten = true;
                        }
                        const mappedRow = mapAsinRow(row, fields);
                        writer.addRow(mappedRow);
                    }
                } catch (e) {
                    selectRequest.emit('error', e);
                }
            });

            selectRequest.on('error', err => {
                reject(err);
            });

            selectRequest.on('done', async result => {
                try {
                    if (params.isHistorical && currentAsinData) {
                        const finalObj = {
                            'ASIN Code': currentAsinData['ASIN Code'],
                            'Product Title': currentAsinData['Product Title'],
                            'Brand': currentAsinData['Brand']
                        };
                        historyMetrics.forEach(m => {
                            sortedDates.forEach(d => {
                                const dateData = currentAsinData._dates.get(d);
                                const val = dateData ? dateData[m.metricKey] : undefined;
                                finalObj[`${m.name}(${d})`] = (val !== undefined && val !== null) ? val : '';
                            });
                        });
                        writer.addRow(finalObj);
                    }

                    if (!headersWritten) {
                        writer.writeHeader(headers);
                    }

                    await writer.commit();
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });

            selectRequest.query(selectQuery);
        });

        console.log(`📊 [Export] Streaming complete: ${rowCount} rows written`);
        await updateDownloadStatus(pool, downloadId, 'processing', 90, null, userId);
        const stats = fs.statSync(filePath);

        // Update download record as completed
        await pool.request()
            .input('id', sql.VarChar, downloadId)
            .input('fileSize', sql.BigInt, stats.size)
            .input('rowCount', sql.Int, rowCount)
            .input('relPath', sql.NVarChar, `/exports/${downloadId}_${fileName}`)
            .query(`
                UPDATE Downloads SET
                    Status = 'completed',
                    Progress = 100,
                    FileSize = @fileSize,
                    [RowCount] = @rowCount,
                    FilePath = @relPath,
                    CompletedAt = dbo.GetEnvDate(),
                    ExpiresAt = DATEADD(HOUR, 24, dbo.GetEnvDate())
                WHERE Id = @id
            `);

        // Notify user via socket
        const io = SocketService.getIo();
        if (io) {
            io.to(`user_${userId}`).emit('export_completed', {
                downloadId,
                fileName: fileName,
                rowCount: rowCount,
                fileSize: stats.size
            });
        }

        console.log(`✅ Export completed: ${downloadId} (${rowCount} rows)`);

    } catch (error) {
        console.error(`❌ Export job ${downloadId} failed:`, error);

        // Clean up any partial file written before failure
        if (filePath && fs.existsSync(filePath)) {
            try { fs.unlinkSync(filePath); } catch (e) { /* ignore cleanup errors */ }
        }

        await updateDownloadStatus(pool, downloadId, 'failed', 0, error.message, userId);

        const io = SocketService.getIo();
        if (io) {
            io.to(`user_${userId}`).emit('export_failed', {
                downloadId,
                error: error.message
            });
        }
    }
}

async function updateDownloadStatus(pool, id, status, progress, errorMessage = null, userId = null) {
    try {
        const request = pool.request()
            .input('id', sql.VarChar, id)
            .input('status', sql.NVarChar, status)
            .input('progress', sql.Int, progress);

        let query = 'UPDATE Downloads SET Status = @status, Progress = @progress';
        if (errorMessage) {
            query += ', ErrorMessage = @error';
            request.input('error', sql.NVarChar, errorMessage);
        }
        query += ' WHERE Id = @id';

        await request.query(query);

        // Broadcast progress in real-time via Socket.io
        SocketService.emitExportUpdate(id, { status, progress, errorMessage, userId });
    } catch (e) {
        console.error('Update download status error:', e.message);
    }
}

/**
 * Get user's downloads
 * GET /api/export/downloads
 */
exports.getDownloads = async (req, res) => {
    try {
        const userId = (req.user?._id || req.user?.id || '').toString();
        const pool = await getPool();

        const result = await pool.request()
            .input('userId', sql.VarChar, userId)
            .query(`
                SELECT * FROM Downloads 
                WHERE UserId = @userId 
                ORDER BY CreatedAt DESC
            `);

        res.json({
            success: true,
            data: result.recordset.map(d => ({
                ...d,
                _id: d.Id,
                isExpired: d.ExpiresAt ? new Date(d.ExpiresAt) < new Date() : false
            }))
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Get status of a specific download
 * GET /api/export/status/:id
 */
exports.getExportStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = (req.user?._id || req.user?.id || '').toString();
        const pool = await getPool();

        const result = await pool.request()
            .input('id', sql.VarChar, id)
            .input('userId', sql.VarChar, userId)
            .query('SELECT Status, Progress, FileName, ErrorMessage FROM Downloads WHERE Id = @id AND UserId = @userId');

        if (result.recordset.length === 0) {
            return res.status(404).json({ success: false, error: 'Download not found' });
        }

        res.json({ success: true, data: result.recordset[0] });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Download a completed export file
 * GET /api/export/download/:id
 */
exports.downloadFile = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = (req.user?._id || req.user?.id || '').toString();
        const pool = await getPool();

        const result = await pool.request()
            .input('id', sql.VarChar, id)
            .input('userId', sql.VarChar, userId)
            .query('SELECT * FROM Downloads WHERE Id = @id AND UserId = @userId');

        if (result.recordset.length === 0) {
            return res.status(404).json({ success: false, error: 'Download not found' });
        }

        const download = result.recordset[0];

        if (download.Status !== 'completed') {
            return res.status(400).json({ success: false, error: 'File not ready yet. Status: ' + download.Status });
        }

        if (download.ExpiresAt && new Date(download.ExpiresAt) < new Date()) {
            return res.status(410).json({ success: false, error: 'File has expired' });
        }

        if (String(download.FileName).startsWith('asin_export_')) {
            const params = typeof download.Params === 'string' ? JSON.parse(download.Params) : download.Params;
            if (!params?.catalogScope || params.catalogScope !== await catalogExportScope(pool, req.user, params)) {
                return res.status(403).json({ success: false, error: 'Catalog access changed. Generate a new export.' });
            }
        }
        // Never pick a partial/stale file with a substring-matching name.
        let filePath,selected,stat;
        const controller=new AbortController();
        const onClose=()=>{if(!res.writableEnded)controller.abort();};
        res.once('close',onClose);
        try {
            selected=safeExportName(download);
            filePath=path.join(EXPORTS_DIR,selected.diskName);
            stat=await checkFileEnvelope(filePath,selected.format,download.FileSize);
            // Earlier GMS exports did not perform workbook validation before
            // publication. Validate those (and new GMS files) before delivery.
            if(selected.format==='xlsx'&&selected.name.startsWith('gms_export_')){
                await verifyXlsx(filePath,{signal:controller.signal});
            }
        } catch(err) {
            if(controller.signal.aborted||res.destroyed)return;
            if(err.code==='ENOENT')return res.status(404).json({success:false,error:'Export file is no longer available. Generate a new export.'});
            console.error('Export file integrity check failed:',err.message);
            return res.status(422).json({success:false,code:'EXPORT_INVALID_FILE',error:'The saved spreadsheet is incomplete or invalid. Generate a new export and try again.'});
        } finally {res.removeListener('close',onClose);}
        if(controller.signal.aborted||res.destroyed)return;
        await pool.request()
            .input('id', sql.VarChar, download.Id)
            .input('userId',sql.VarChar,userId)
            .query('UPDATE Downloads SET DownloadCount = DownloadCount + 1, DownloadedAt = dbo.GetEnvDate() WHERE Id = @id AND UserId = @userId');

        res.set('Cache-Control','private, no-store');
        res.set('X-Content-Type-Options','nosniff');
        res.set('X-Export-File-Size',String(stat.size));
        res.type(selected.format==='xlsx'?XLSX_MIME:'text/csv; charset=utf-8');
        return res.download(filePath,selected.name,{acceptRanges:false},err=>{
            if(!err)return;
            console.error('Export transmission failed:',err.message);
            if(!res.headersSent&&!res.destroyed)res.status(500).json({success:false,error:'The export could not be transferred. Please retry.'});
            else if(!res.destroyed)res.destroy(err);
        });

    } catch (error) {
        console.error('Download File Error:', error);
        if(!res.headersSent&&!res.destroyed)sellerSecurity.sendError(res, error);
    }
};

/**
 * Get available export fields
 * GET /api/export/fields
 */
exports.getExportFields = async (req, res) => {
    res.json({
        success: true,
        data: {
            fields: ALL_ASIN_FIELDS,
            categories: FIELD_CATEGORIES
        }
    });
};

/**
 * Clean expired downloads
 * Can be called by cron job
 */
exports.cleanExpiredDownloads = async () => {
    try {
        const pool = await getPool();
        const result = await pool.request()
            .query("SELECT Id, FilePath FROM Downloads WHERE Status = 'completed' AND ExpiresAt < dbo.GetEnvDate()");

        for (const download of result.recordset) {
            // Delete file
            const exportDir = path.join(__dirname, '../uploads/exports');
            const files = fs.readdirSync(exportDir).filter(f => f.includes(download.Id));
            files.forEach(f => {
                try { fs.unlinkSync(path.join(exportDir, f)); } catch (e) { }
            });

            // Update status
            await pool.request()
                .input('id', sql.VarChar, download.Id)
                .query("UPDATE Downloads SET Status = 'expired' WHERE Id = @id");
        }

        console.log(`🧹 Cleaned ${result.recordset.length} expired downloads`);
    } catch (error) {
        console.error('Clean expired downloads error:', error);
    }
};

/**
 * Start a GMS performance matrix export job
 * POST /api/export/start-gms
 */
let activeGmsExports=0;
exports.startGmsExport = async (req, res) => {
    let reserved=false;
    try {
        const {
            exportLevel = 'asin',
            exportDateType = 'all',
            exportCustomDates = null,
            exportBrandType = 'all',
            exportCustomBrands = [],
            startDate = null,
            endDate = null,
            selectedBrands = []
        } = req.body;

        try {
            exportWindow(req.body || {});
            filterSpec(req.body || {});
            for (const [key, allowed] of Object.entries({
                exportLevel: ['asin', 'seller'],
                exportBrandType: ['all', 'current', 'custom'],
                exportDataType: ['daily', 'weekly', 'monthly'],
                exportFileType: ['csv', 'xlsx']
            })) {
                if (req.body[key] != null && !allowed.includes(req.body[key])) throw new Error('Invalid ' + key);
            }
            for (const key of ['selectedBrands', 'exportCustomBrands']) {
                if (req.body[key] != null && (!Array.isArray(req.body[key]) || req.body[key].some(v => typeof v !== 'string'))) {
                    throw new Error('Invalid ' + key);
                }
            }
            if (exportBrandType === 'custom' && (req.body.sellerIds == null ? exportCustomBrands.length === 0 : req.body.sellerIds.length === 0)) throw new Error('Select at least one seller');
        } catch (error) {
            return res.status(400).json({ success: false, message: error.message });
        }

        if(activeGmsExports>=2)return res.status(429).json({success:false,message:'Two GMS exports are already running on this worker. Try again shortly.'});
        activeGmsExports++;reserved=true;
        const userId = (req.user?._id || req.user?.id || '').toString();
        const pool = await getPool();

        // Create download record
        const downloadId = generateId();
        const now = new Date();
        const istTime = new Date(now.getTime() + (5.5 * 60 * 60 * 1000));
        const dateStr = istTime.toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const format=req.body.exportFileType==='csv'?'csv':'xlsx';
        const fileName = `gms_export_${exportLevel}_${dateStr}.${format}`;
        const filePath = path.join(EXPORTS_DIR, `${downloadId}_${fileName}`);

        await pool.request()
            .input('id', sql.VarChar, downloadId)
            .input('userId', sql.VarChar, userId)
            .input('fileName', sql.NVarChar, fileName)
            .input('filePath', sql.NVarChar, filePath)
            .input('format', sql.NVarChar, format)
            .input('status', sql.NVarChar, 'pending')
            .input('params', sql.NVarChar, JSON.stringify(req.body))
            .query(`
                INSERT INTO Downloads (Id, UserId, FileName, FilePath, Format, Status, Params, CreatedAt)
                VALUES (@id, @userId, @fileName, @filePath, @format, @status, @params, dbo.GetEnvDate())
            `);

        // Return immediately with download ID
        res.json({
            success: true,
            message: 'GMS export started',
            downloadId,
            fileName
        });

        // One terminal status writer: a timeout aborts work, rather than racing
        // with a later success update.
        const controller=new AbortController();
        const exportTimeout=setTimeout(()=>controller.abort(),10*60*1000);
        reserved=false; // background job now owns the reservation
        processGmsExportJob(downloadId,req.body,userId,controller.signal)
            .catch(async err=>{
                console.error('GMS export failed:',err.message);
                await updateDownloadStatus(pool,downloadId,'failed',0,controller.signal.aborted?'GMS export timed out. Try a shorter range.':'Could not generate GMS report. Try again or narrow the range.',userId).catch(console.error);
            })
            .finally(()=>{clearTimeout(exportTimeout);activeGmsExports--;});

    } catch (error) {
        if(reserved)activeGmsExports--;
        console.error('Start GMS Export Error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
};

async function processGmsExportJob(downloadId, params, userId, signal) {
    ensureActive(signal);
    const pool = await getPool();
    await updateDownloadStatus(pool, downloadId, 'processing', 10, null, userId);

    const {
        exportLevel = 'asin',
        exportDateType = 'all',
        exportCustomDates = null,
        exportBrandType = 'all',
        exportCustomBrands = [],
        exportDataType = 'daily',
        exportFileType = 'xlsx',
        startDate = null,
        endDate = null,
        selectedBrands = []
    } = params;

    // Re-resolve the current canonical access profile before background work.
    // Role overrides and inherited seller assignments must match live requests.
    const userResult = await pool.request()
        .input('userId', sql.VarChar, userId)
        .query('SELECT U.*, R.Name as RoleName FROM Users U LEFT JOIN Roles R ON U.RoleId = R.Id WHERE U.Id = @userId AND U.IsActive = 1');
    const user = userResult.recordset[0];
    if (!user) throw new Error('Export access is no longer available');
    const access = await resolveAccessProfile(user, pool);
    if (!access.permissions.includes('*') && !access.permissions.includes('gms_tracker_export')) {
        throw new Error('Export permission is no longer available');
    }
    await updateDownloadStatus(pool, downloadId, 'processing', 20, null, userId);

    const window = exportWindow(params);
    // Current clients send the exact ID/search selection used on screen.
    // Keep legacy name filters for older clients, but never widen RBAC.
    const modern = Object.prototype.hasOwnProperty.call(params,'sellerIds');
    const filters = filterSpec({sellerIds:modern?params.sellerIds:null,search:params.search});
    // Load current and required comparison history once. Never call the
    // interactive paginated API for an export. All sheets use these same facts.
    let facts = await queryFacts(pool,access,exportFileType==='csv'?window:historyWindow(window),filters,{signal});
    if (!modern) {
        const names = exportBrandType==='current'?selectedBrands:exportBrandType==='custom'?exportCustomBrands:[];
        if (names.length) facts = facts.filter(d=>names.includes(d.dbBrand)||names.includes(d.brand));
    }
    ensureActive(signal);
    const {report,complete}=exportFileType==='csv'?buildDailyExport(facts,{window}):buildCompleteExport(facts,{window,level:exportLevel});
    ensureActive(signal);
    const {monthGroups}=report;
    await updateDownloadStatus(pool, downloadId, 'processing', 60, null, userId);

    // Build column definitions
    const columnDef = [];
    if (exportLevel === 'seller') {
        columnDef.push({ label: 'Seller (DB)', getValue: r => r.dbBrand });
        columnDef.push({ label: 'ASIN', getValue: () => '-' });
        columnDef.push({ label: 'Brand (Sheet)', getValue: r => r.brandsList?.length > 0 ? r.brandsList.join(', ') : '-' });
        columnDef.push({ label: 'Store Code', getValue: r => r.storeCodesList?.length > 0 ? r.storeCodesList.join(', ') : '-' });
    } else {
        columnDef.push({ label: 'Seller (DB)', getValue: r => r.dbBrand });
        columnDef.push({ label: 'ASIN', getValue: r => r.asin });
        columnDef.push({ label: 'Product Title', getValue: r => r.productTitle });
        columnDef.push({ label: 'Brand (Sheet)', getValue: r => r.brand });
        columnDef.push({ label: 'Store Code', getValue: r => r.storeCode });
    }

    columnDef.push({ label: 'Ordered Units', getValue:r=>r.orderedUnits ?? '-' });
    columnDef.push({ label: 'Period Revenue', getValue:r=>r.orderedRevenue ?? '-' });
    Object.values(monthGroups).forEach(month => {
        if (exportDataType === 'daily' || exportDataType === 'weekly') {
            Object.values(month.weeks).forEach(week => {
                if (exportDataType === 'daily') {
                    const sortedDays = [...week.days].sort();
                    sortedDays.forEach((dayStr) => {
                        const label = new Date(dayStr+'T00:00:00Z').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone:'UTC' });
                        columnDef.push({ label, getValue: r => r.dailyRev[dayStr] ?? '-' });
                        columnDef.push({ label: label+' DoD (%)',getValue:r=>r._dodTrends[dayStr]==null?'-':Number(r._dodTrends[dayStr].toFixed(1)) });
                    });
                }
                columnDef.push({ label: `${week.label} Total`, getValue: r => r.weeklyRev[week.key] ?? '-' });
                if (exportDataType !== 'monthly') {
                    columnDef.push({ label: `${week.label} WoW (%)`, getValue: r => { const t = r._wowTrends[week.key]; return t == null ? '-' : Number(t.toFixed(1)); } });
                }
            });
        }
        columnDef.push({ label: `${month.label} Total`, getValue: r => r.monthlyRev[month.key] ?? '-' });
        {
            columnDef.push({ label: `${month.label} MoM (%)`, getValue: r => { const t = r._momTrends[month.key]; return t == null ? '-' : Number(t.toFixed(1)); } });
        }
    });

    await updateDownloadStatus(pool, downloadId, 'processing', 70, null, userId);

    // Write output incrementally; no sheetRows array or XLSX ZIP buffer.
    const fileExt=exportFileType==='csv'?'csv':'xlsx';
    const gmsFileResult=await pool.request().input('id',sql.VarChar,downloadId)
        .query('SELECT FileName FROM Downloads WHERE Id=@id');
    const fileName=gmsFileResult.recordset[0]?.FileName || `gms_export_${exportLevel}_${downloadId}.${fileExt}`;
    const filePath=path.join(EXPORTS_DIR,`${downloadId}_${fileName}`);
    let published=false;
    try {
    const stats=await writeGmsExport({filePath,format:fileExt,report,complete,columns:columnDef,matrixFixedCount:exportLevel==='seller'?6:7,signal,onProgress:async(done,total)=>{
        await updateDownloadStatus(pool,downloadId,'processing',Math.min(95,70+Math.round(done/Math.max(total,1)*25)),null,userId);
    }});
    published=true;
    ensureActive(signal);

    await pool.request()
        .input('id', sql.VarChar, downloadId)
        .input('fileSize', sql.BigInt, stats.fileSize)
        .input('rowCount', sql.Int, stats.rowCount)
        .input('filePath', sql.VarChar, `/exports/${downloadId}_${fileName}`)
        .input('actualName',sql.NVarChar,fileName)
        .input('actualFormat',sql.NVarChar,fileExt)
        .query(`UPDATE Downloads SET Status = 'completed', Progress = 100, FileName=@actualName, Format=@actualFormat, FileSize = @fileSize, [RowCount] = @rowCount, FilePath = @filePath, CompletedAt = dbo.GetEnvDate(), ExpiresAt = DATEADD(HOUR, 24, dbo.GetEnvDate()) WHERE Id = @id`);

    } catch(err){
      if(published)await fs.promises.unlink(filePath).catch(()=>{});
      throw err;
    }
    try { SocketService.emitExportUpdate(downloadId, { status: 'completed', progress: 100, userId }); }
    catch(err){console.error('GMS export completion notification failed:',err.message);}
}

