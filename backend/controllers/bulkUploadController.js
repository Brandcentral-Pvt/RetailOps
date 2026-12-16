const { sql, getPool, generateId } = require('../database/db');
const XLSX = require('xlsx');
const fs = require('fs');
const path = require('path');
const AutoTagService = require('../services/autoTagService');
const SystemLogService = require('../services/SystemLogService');
const { normalizeAsin, isUsableAsinCode } = require('../utils/asinUtils');
const sellerSecurity = require('../services/sellerSecurity');
const identity = require('../services/catalogIdentity');
const importSecurity = require('../services/catalogImportSecurity');
const { readCatalogRows, getCatalogDateValue } = require('../services/catalogFileReader');
const sourceRow = (row, index) => Number.isInteger(row?.__rowNum__) ? row.__rowNum__ + 1 : index + 2;

const removeUpload = req => {
    if (req.file?.path) { try { fs.unlinkSync(req.file.path); } catch { /* Already removed or rejected. */ } }
};
const logImport = async record => {
    try { await SystemLogService.log(record); }
    catch (error) { console.warn('[catalog import audit unavailable]', error.code || error.name); }
};

// Keep price history in the same transaction as the catalog mutation. The
// schema requires its own identity and both catalog and seller identities.
const writePriceHistory = async (transaction, asinId, asinCode, sellerId, price) => {
    await transaction.request()
        .input('historyId', sql.VarChar(50), generateId())
        .input('asinId', sql.VarChar(50), asinId)
        .input('asinCode', sql.NVarChar(30), asinCode)
        .input('sellerId', sql.VarChar(50), sellerId)
        .input('price', sql.Decimal(18, 2), price)
        .query(`
            DECLARE @date date = CONVERT(date, dbo.GetEnvDate());
            IF EXISTS (SELECT 1 FROM dbo.AsinHistory WITH (UPDLOCK,HOLDLOCK) WHERE AsinId = @asinId AND Date = @date)
                UPDATE dbo.AsinHistory SET Price = @price WHERE AsinId = @asinId AND Date = @date
            ELSE
                INSERT INTO dbo.AsinHistory (Id, AsinId, AsinCode, SellerId, Date, Price)
                VALUES (@historyId, @asinId, @asinCode, @sellerId, @date, @price);
        `);
};

const clearCaches = () => {
    try {
        const sellerController = require('./sellerController');
        sellerController.clearSellerCache();
    } catch (e) {}
    try {
        const asinController = require('./asinController');
        asinController.clearAsinStatsCache();
    } catch (e) {}
};

/**
 * Helper to get value from row with multiple possible keys (case-insensitive and space-insensitive)
 */
const getValue = (row, possibleKeys) => {
    if (!row) return '';
    const keys = Object.keys(row);
    // Remove all non-alphanumeric characters for comparison
    const normalize = (str) => str.toLowerCase().trim().replace(/[^a-z0-9]/g, '');
    
    const lowerKeys = keys.map(k => normalize(k));
    const targetLower = possibleKeys.map(k => normalize(k));

    for (let i = 0; i < targetLower.length; i++) {
        const index = lowerKeys.indexOf(targetLower[i]);
        if (index !== -1) {
            const val = row[keys[index]];
            // Skip empty values and continue searching if possible
            if (val !== undefined && val !== null && val.toString().trim() !== '') {
                return val.toString().trim();
            }
        }
    }
    return '';
};

/**
 * Bulk Catalog Sync with Release Date support
 */
exports.catalogSync = async (req, res) => {
    try {
        res.set?.('Cache-Control', 'private, no-store');
        importSecurity.requireImport(req.user);
        if (!req.file) {
            return res.status(400).json({ success: false, error: 'No file uploaded' });
        }

        const sellerId = req.body.sellerId;
        if (!sellerId) {
            try { fs.unlinkSync(req.file.path); } catch (e) { }
            return res.status(400).json({ success: false, error: 'Seller ID is required' });
        }

        const filePath = req.file.path;
        const pool = await getPool();
        const selectedSeller = await importSecurity.selectedSeller({ pool, sql, user: req.user, sellerId });
        const data = readCatalogRows(XLSX, filePath, { discoverHeaders: true });

        if (data.length === 0) {
            try { fs.unlinkSync(filePath); } catch (e) { }
            return res.status(400).json({ success: false, error: 'No data found in file' });
        }

        importSecurity.checkRows(data);
        data.forEach((row, index) => importSecurity.checkRowTarget(row, selectedSeller, getValue, sourceRow(row, index)));
        const results = {
            total: data.length,
            updated: 0,
            created: 0,
            skipped: 0,
            autoTagged: 0,
            errors: []
        };

        console.log(`📦 [BulkUpload] Processing Catalog Sync: ${req.file.originalname} (${data.length} rows)`);

        const transaction = new sql.Transaction(pool);
        await transaction.begin();

        try {
            const lockedSeller = await importSecurity.selectedSeller({ pool: transaction, sql, user: req.user, sellerId, lock: true });
            data.forEach((row, index) => importSecurity.checkRowTarget(row, lockedSeller, getValue, sourceRow(row, index)));
            const seen = new Set();
            for (const [index, row] of data.entries()) {
                let childAsin = getValue(row, ['ASIN', 'Jio Code', 'JioCode', 'Jio_Code', 'Article Code Number', 'Article Code', 'ArticleCode', 'Product ID', 'Article_Code_Number', 'Article_Code', 'Product_ID', 'asin', 'Asin', 'Item Code', 'Style Code', 'Model No', 'Ref No', 'Article No', 'Product No', 'Article', 'Model', 'Ref', 'Product Code', 'Part Number', 'ItemCode', 'ProductCode', 'Style', 'Code', 'SKU', 'Seller SKU', 'SKU Number', 'SkuNumber', 'sku']).toString().trim().toUpperCase();
                // Best-effort ASIN tidy-up only. These columns are retailer codes
                // (Jio/Article/Model), not Amazon ASINs, so a rejected code falls
                // back to the raw value below rather than being dropped.
                // Note: this no longer expands Excel scientific notation, by design
                // See utils/asinUtils.js for identifier normalization rules.
                childAsin = normalizeAsin(childAsin) || childAsin;
                const parentAsin = getValue(row, ['Parent ASIN', 'ParentAsin', 'parent_asin', 'Group ID', 'GroupID', 'Parent_Code', 'ParentCode']).toString().trim().toUpperCase();
                const sku = getValue(row, ['SKU', 'Sku', 'sku', 'SKU Number', 'SKU_Number', 'Seller SKU', 'Seller_SKU', 'SkuNumber', 'Jio Code', 'Article Code Number', 'Article Code', 'Item Code', 'Code']).toString().trim();
                
                // Explicit fallback for identifier
                childAsin = childAsin || sku;

                const brandName = getValue(row, ['Brand', 'Seller', 'Brand Name', 'brand', 'seller_name', 'brand_name', 'Brand_Name']).toString().trim();
                const rawPrice = getValue(row, ['Price', 'PPrice', 'price', 'ASP (GROSS)', 'ASP(GROSS)', 'ASP GROSS', 'ASP_GROSS', 'asp_gross', 'asp (gross)', 'MRP', 'Selling Price', 'Uploaded Price', 'selling_price']);
                
                const rowNumber = sourceRow(row, index);
                let uploadedPrice;
                try {
                    importSecurity.checkFields({ code: childAsin, sku, parent: parentAsin, brand: brandName });
                    uploadedPrice = importSecurity.price(rawPrice);
                }
                catch (error) { results.skipped++; results.errors.push({ row: rowNumber, asin: childAsin, reason: error.message }); continue; }

                // A product brand must never override the explicit seller scope.
                const rowSellerId = lockedSeller.Id;
                const rowMarketplace = lockedSeller.Marketplace;

                if (!childAsin || !rowSellerId || rowSellerId === 'all') {
                    results.skipped++;
                    const rowLabel = childAsin || sku || ('Row ' + rowNumber);
                    results.errors.push({ 
                        row: rowNumber,
                        asin: rowLabel, 
                        reason: !childAsin ? 'Missing Identifier (Article Code/ASIN/Item Code).' : 'No target seller found for brand.' 
                    });
                    continue;
                }

                // Amazon sellers require real ASINs. Reject titles/EANs so they
                // never reach the Creators API live sync. Ajio codes are allowed.
                if (/^amazon/i.test(rowMarketplace || '') && !isUsableAsinCode(childAsin)) {
                    results.skipped++;
                    results.errors.push({ row: rowNumber, asin: childAsin, reason: 'Invalid ASIN format for Amazon seller.' });
                    continue;
                }
                try { childAsin=identity.normalizeCode(childAsin,rowMarketplace); } catch(error) { results.skipped++; results.errors.push({row:rowNumber,asin:childAsin,reason:error.message}); continue; }
                if (seen.has(childAsin)) {
                    results.skipped++;
                    results.errors.push({ row: rowNumber, asin: childAsin, reason: 'Duplicate identifier in this file. The first valid row is retained.' });
                    continue;
                }
                const dateStr = getCatalogDateValue(row, ['Release Date', 'release_date', 'ReleaseDate', 'Released Date', 'Realeased date', 'released_date', 'Launch Date', 'launch_date', 'Created Date', 'created_date']);
                let releaseDate;
                try { releaseDate = importSecurity.parseCatalogDate(dateStr); }
                catch (error) { results.skipped++; results.errors.push({ row: rowNumber, asin: childAsin, reason: error.message }); continue; }
                seen.add(childAsin);

                const autoTags = AutoTagService.calculateAgeTags(releaseDate);

                // 3. Update or Insert
                const existingResult = await transaction.request()
                    .input('asin', sql.VarChar, childAsin)
                    .input('sellerId', sql.VarChar, rowSellerId)
                    .query('SELECT Id, Tags FROM Asins WITH (UPDLOCK,HOLDLOCK) WHERE UPPER(LTRIM(RTRIM(AsinCode))) = @asin AND SellerId = @sellerId');

                if (existingResult.recordset.length>1) { results.skipped++; results.errors.push({row:rowNumber,asin:childAsin,reason:'Multiple records match this identifier. Review duplicates before importing.'}); continue; }
                const existing = existingResult.recordset[0];

                if (existing) {
                    let existingTags = [];
                    try { existingTags = JSON.parse(existing.Tags || '[]'); } catch (e) { }
                    
                    let mergedTags = existingTags;
                    if (releaseDate) {
                        mergedTags = AutoTagService.mergeTags(existingTags, autoTags, true);
                    }

                    const request = transaction.request();
                    await request
                        .input('id', sql.VarChar, existing.Id)
                        .input('parentAsin', sql.VarChar, parentAsin)
                        .input('sku', sql.VarChar, sku)
                        .input('releaseDate', sql.DateTime2, releaseDate)
                        .input('uploadedPrice', sql.Decimal(18, 2), uploadedPrice)
                        .input('tags', sql.NVarChar, JSON.stringify(mergedTags))
                        .input('brand', sql.NVarChar, brandName)
                        .input('marketplace', sql.NVarChar, rowMarketplace || 'amazon.in')
                        .query(`
                            UPDATE Asins SET 
                                ParentAsin = CASE WHEN @parentAsin != '' AND @parentAsin IS NOT NULL THEN @parentAsin ELSE ParentAsin END,
                                Sku = CASE WHEN @sku != '' AND @sku IS NOT NULL THEN @sku ELSE Sku END,
                                ReleaseDate = CASE WHEN @releaseDate IS NOT NULL THEN @releaseDate ELSE ReleaseDate END,
                                UploadedPrice = CASE WHEN @uploadedPrice IS NOT NULL THEN @uploadedPrice ELSE UploadedPrice END,
                                Tags = @tags,
                                Brand = CASE WHEN Brand IS NULL OR Brand = '' THEN @brand ELSE Brand END,
                                Marketplace = @marketplace,
                                UpdatedAt = dbo.GetEnvDate()
                            WHERE Id = @id
                        `);

                    if (uploadedPrice !== null) {
                        await writePriceHistory(transaction, existing.Id, childAsin, rowSellerId, uploadedPrice);
                    }

                    results.updated++;
                } else {
                    const newId = generateId();
                    const insertRequest = transaction.request();
                    await insertRequest
                        .input('id', sql.VarChar, newId)
                        .input('asinCode', sql.VarChar, childAsin)
                        .input('sellerId', sql.VarChar, rowSellerId)
                        .input('parentAsin', sql.NVarChar, parentAsin || null)
                        .input('sku', sql.NVarChar, sku || null)
                        .input('releaseDate', sql.DateTime2, releaseDate)
                        .input('tags', sql.NVarChar, JSON.stringify(autoTags))
                        .input('uploadedPrice', sql.Decimal(10, 2), uploadedPrice)
                        .input('brand', sql.NVarChar, brandName || null)
                        .input('marketplace', sql.NVarChar, rowMarketplace || 'amazon.in')
                        .query(`
                            INSERT INTO Asins (Id, AsinCode, SellerId, ParentAsin, Sku, ReleaseDate, UploadedPrice, Tags, Status, ScrapeStatus, Brand, Marketplace, CreatedAt, UpdatedAt)
                            VALUES (@id, @asinCode, @sellerId, @parentAsin, @sku, @releaseDate, @uploadedPrice, @tags, 'Active', 'PENDING', @brand, @marketplace, dbo.GetEnvDate(), dbo.GetEnvDate())
                        `);

                    if (uploadedPrice !== null) {
                        await writePriceHistory(transaction, newId, childAsin, rowSellerId, uploadedPrice);
                    }

                    results.created++;
                }
                if (autoTags.length > 0) results.autoTagged++;
            }

            await transaction.commit();
        } catch (err) {
            await transaction.rollback();
            try { fs.unlinkSync(filePath); } catch (e) { }
            throw err;
        }

        console.log(`✅ [BulkUpload] Catalog Sync Complete: ${results.updated} updated, ${results.created} created, ${results.skipped} skipped.`);

        // Log the activity
        await logImport({
            type: 'IMPORT',
            entityType: 'ASIN',
            entityId: sellerId === 'all' ? 'GLOBAL' : sellerId,
            entityTitle: `Catalog Sync: ${req.file.originalname}`,
            user: req.userId || req.user?.Id || req.user?._id,
            description: `Processed ${data.length} rows: ${results.updated} updated, ${results.created} created.`,
            metadata: { 
                filename: req.file.originalname,
                sellerId,
                total: data.length,
                updated: results.updated,
                created: results.created,
                skipped: results.skipped,
                autoTagged: results.autoTagged
            }
        });

        clearCaches();

        res.json({
            success: true,
            message: `Processed ${data.length} rows: ${results.updated} updated, ${results.created} created, ${results.skipped} skipped.`,
            ...results
        });

    } catch (error) {
        sellerSecurity.sendError(res, error);
    } finally {
        removeUpload(req);
    }
};

/**
 * Specialized Ajio Bulk Import Model
 * Parses: Article Code Number, SKU Number, ASP (GROSS)
 * Ignores all other headers.
 */
exports.ajioBulkImport = async (req, res) => {
    try {
        res.set?.('Cache-Control', 'private, no-store');
        importSecurity.requireImport(req.user);
        if (!req.file) {
            return res.status(400).json({ success: false, error: 'No file uploaded' });
        }

        const sellerId = req.body.sellerId;
        if (!sellerId) {
            try { fs.unlinkSync(req.file.path); } catch (e) { }
            return res.status(400).json({ success: false, error: 'Seller ID is required for Ajio import' });
        }

        const filePath = req.file.path;
        const pool = await getPool();
        const selectedSeller = await importSecurity.selectedSeller({ pool, sql, user: req.user, sellerId, marketplace: 'ajio' });
        const data = readCatalogRows(XLSX, filePath, { discoverHeaders: true });

        if (data.length === 0) {
            try { fs.unlinkSync(filePath); } catch (e) { }
            return res.status(400).json({ success: false, error: 'No data found in file' });
        }

        importSecurity.checkRows(data);
        data.forEach((row, index) => importSecurity.checkRowTarget(row, selectedSeller, getValue, sourceRow(row, index)));
        const results = {
            total: data.length,
            updated: 0,
            created: 0,
            skipped: 0,
            errors: []
        };

        const transaction = new sql.Transaction(pool);
        await transaction.begin();

        try {
            const lockedSeller = await importSecurity.selectedSeller({ pool: transaction, sql, user: req.user, sellerId, lock: true, marketplace: 'ajio' });
            data.forEach((row, index) => importSecurity.checkRowTarget(row, lockedSeller, getValue, sourceRow(row, index)));
            const seen = new Set();
            for (const [index, row] of data.entries()) {
                // Robust extraction using expanded aliases
                let articleCode = getValue(row, ['ASIN', 'Jio Code', 'JioCode', 'Jio_Code', 'Article Code Number', 'Article Code', 'ArticleCode', 'Product ID', 'Article_Code_Number', 'Article_Code', 'Product_ID', 'asin', 'Asin', 'Item Code', 'Style Code', 'Model No', 'Ref No', 'Article No', 'Product No', 'Article', 'Model', 'Ref', 'Product Code', 'Part Number', 'ItemCode', 'ProductCode', 'Style', 'Code', 'SKU', 'Seller SKU', 'SKU Number', 'SkuNumber', 'sku']).toString().trim().toUpperCase();
                const skuNumber = getValue(row, ['SKU', 'Sku', 'sku', 'SKU Number', 'SKU_Number', 'Seller SKU', 'Seller_SKU', 'SkuNumber']).toString().trim();
                const aspGross = getValue(row, ['Price', 'PPrice', 'price', 'ASP (GROSS)', 'ASP(GROSS)', 'ASP GROSS', 'ASP_GROSS', 'asp_gross', 'asp (gross)', 'MRP', 'Selling Price', 'Uploaded Price', 'selling_price']);
                
                const brandName = getValue(row, ['Brand', 'Seller', 'Brand Name', 'brand', 'seller_name', 'brand_name', 'Brand_Name']).toString().trim();
                
                const rowNumber = sourceRow(row, index);
                let uploadedPrice;
                try {
                    importSecurity.checkFields({ code: articleCode, sku: skuNumber, brand: brandName });
                    uploadedPrice = importSecurity.price(aspGross);
                }
                catch (error) { results.skipped++; results.errors.push({ row: rowNumber, asin: articleCode, reason: error.message }); continue; }

                if (!articleCode) {
                    results.skipped++;
                    results.errors.push({ 
                        row: rowNumber, asin: 'Row ' + rowNumber,
                        reason: 'Could not find "Article Code Number" or "Jio Code" column.' 
                    });
                    continue;
                }
                try { articleCode=identity.normalizeCode(articleCode,'ajio'); } catch(error) { results.skipped++; results.errors.push({row:rowNumber,asin:articleCode,reason:error.message}); continue; }
                if (seen.has(articleCode)) {
                    results.skipped++;
                    results.errors.push({ row: rowNumber, asin: articleCode, reason: 'Duplicate identifier in this file. The first valid row is retained.' });
                    continue;
                }
                seen.add(articleCode);

                // Check for existing
                const existingResult = await transaction.request()
                    .input('asin', sql.VarChar, articleCode)
                    .input('sellerId', sql.VarChar, sellerId)
                    .query('SELECT Id FROM Asins WITH (UPDLOCK,HOLDLOCK) WHERE UPPER(LTRIM(RTRIM(AsinCode))) = @asin AND SellerId = @sellerId');

                if (existingResult.recordset.length>1) { results.skipped++; results.errors.push({row:rowNumber,asin:articleCode,reason:'Multiple records match this identifier. Review duplicates before importing.'}); continue; }
                const existing = existingResult.recordset[0];

                if (existing) {
                    const updateReq = transaction.request();
                    await updateReq
                        .input('id', sql.VarChar, existing.Id)
                        .input('sku', sql.NVarChar, skuNumber || null)
                        .input('uploadedPrice', sql.Decimal(18, 2), uploadedPrice)
                        .input('brand', sql.NVarChar, brandName || null)
                        .query(`
                            UPDATE Asins SET 
                                Sku = CASE WHEN @sku != '' AND @sku IS NOT NULL THEN @sku ELSE Sku END,
                                UploadedPrice = CASE WHEN @uploadedPrice IS NOT NULL THEN @uploadedPrice ELSE UploadedPrice END,
                                Brand = CASE WHEN Brand IS NULL OR Brand = '' THEN @brand ELSE Brand END,
                                Marketplace = 'ajio',
                                UpdatedAt = dbo.GetEnvDate()
                            WHERE Id = @id
                        `);
                        
                    if (uploadedPrice !== null) {
                        await writePriceHistory(transaction, existing.Id, articleCode, sellerId, uploadedPrice);
                    }
                    
                    results.updated++;
                } else {
                    const newId = generateId();
                    const insertReq = transaction.request();
                    await insertReq
                        .input('id', sql.VarChar, newId)
                        .input('asinCode', sql.VarChar, articleCode)
                        .input('sellerId', sql.VarChar, sellerId)
                        .input('sku', sql.NVarChar, skuNumber || null)
                        .input('uploadedPrice', sql.Decimal(18, 2), uploadedPrice)
                        .input('brand', sql.NVarChar, brandName || null)
                        .query(`
                            INSERT INTO Asins (Id, AsinCode, SellerId, Sku, UploadedPrice, Brand, Status, ScrapeStatus, Marketplace, CreatedAt, UpdatedAt)
                            VALUES (@id, @asinCode, @sellerId, @sku, @uploadedPrice, @brand, 'Active', 'PENDING', 'ajio', dbo.GetEnvDate(), dbo.GetEnvDate())
                        `);
                        
                    if (uploadedPrice !== null) {
                        await writePriceHistory(transaction, newId, articleCode, sellerId, uploadedPrice);
                    }
                        
                    results.created++;
                }
            }

            await transaction.commit();
        } catch (err) {
            await transaction.rollback();
            throw err;
        } finally {
            if (fs.existsSync(filePath)) {
                try { fs.unlinkSync(filePath); } catch (e) { }
            }
        }

        // Log the activity
        await logImport({
            type: 'IMPORT',
            entityType: 'ASIN',
            entityId: sellerId,
            entityTitle: `Ajio Catalog Import: ${req.file.originalname}`,
            user: req.userId || req.user?.Id || req.user?._id,
            description: `Processed ${data.length} rows using specialized Ajio model: ${results.updated} updated, ${results.created} created.`,
            metadata: { 
                filename: req.file.originalname,
                sellerId,
                total: data.length,
                updated: results.updated,
                created: results.created,
                skipped: results.skipped
            }
        });

        clearCaches();

        res.json({
            success: true,
            message: `Processed ${data.length} rows: ${results.updated} updated, ${results.created} created.`,
            ...results
        });

    } catch (error) {
        sellerSecurity.sendError(res, error);
    } finally {
        removeUpload(req);
    }
};



/**
 * Bulk Tags Import - Maps tags to ASINs by exact ASIN code match
 * POST /api/bulk/tags-import
 * 
 * Expected CSV columns:
 * - Child ASIN (or ASIN, asin) - REQUIRED - this is how we match
 * - Tags (comma separated tag names)
 * - Seller ID (optional, for scoping)
 */
exports.tagsImport = async (req, res) => {
    try {
        res.set?.('Cache-Control', 'private, no-store');
        importSecurity.requireImport(req.user);
        if (!req.file) throw sellerSecurity.invalid('No file uploaded.');
        const sellerId = req.body.sellerId;
        const pool = await getPool();
        const seller = await importSecurity.selectedSeller({ pool, sql, user: req.user, sellerId });
        const workbook = XLSX.readFile(req.file.path);
        let data = [];
        for (const name of workbook.SheetNames) {
            const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { defval: '', raw: false });
            if (rows.length) { data = rows; break; }
        }
        importSecurity.checkRows(data);
        data.forEach((row, index) => importSecurity.checkRowTarget(row, seller, getValue, sourceRow(row, index)));
        const results = { total: data.length, updated: 0, skipped: 0, notFound: 0, errors: [] };
        const codes = [...new Set(data.map(row => getValue(row, ['Child ASIN', 'ASIN', 'asinCode']).toUpperCase()).filter(Boolean))];
        const transaction = new sql.Transaction(pool);
        await transaction.begin();
        try {
            await importSecurity.selectedSeller({ pool: transaction, sql, user: req.user, sellerId, lock: true });
            const found = await transaction.request().input('sellerId', sql.VarChar, sellerId)
                .input('codes', sql.NVarChar(sql.MAX), JSON.stringify(codes))
                .query('SELECT Id, AsinCode FROM Asins WITH (UPDLOCK,HOLDLOCK) WHERE SellerId=@sellerId AND UPPER(LTRIM(RTRIM(AsinCode))) IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@codes))');
            const byCode = new Map();
            for (const row of found.recordset) { const code=row.AsinCode.trim().toUpperCase(); byCode.set(code,byCode.has(code)?null:row.Id); }
            const seen = new Set();
            for (let index = 0; index < data.length; index++) {
                const source = data[index];
                const code = getValue(source, ['Child ASIN', 'ASIN', 'asinCode']).toUpperCase();
                const issue = reason => results.errors.push({ row: sourceRow(source, index), asin: code, reason });
                if (!code) { results.skipped++; issue('Missing ASIN code.'); continue; }
                if (seen.has(code)) { results.skipped++; issue('Duplicate identifier in this file. The first valid row is retained.'); continue; }
                const id = byCode.get(code);
                if (byCode.has(code) && !id) { results.skipped++; issue('Multiple records match this identifier. Review duplicates before importing.'); continue; }
                if (!id) { results.notFound++; results.skipped++; issue('ASIN was not found in the selected seller catalog.'); continue; }
                const tags = getValue(source, ['Tags', 'Tag']).split(/[,|;\n]+/).map(tag => tag.trim()).filter(Boolean);
                if (tags.some(tag => tag.length > 100) || tags.length > 100) {
                    results.skipped++; issue('Use at most 100 tags, with at most 100 characters per tag.'); continue;
                }
                seen.add(code);
                await transaction.request().input('id', sql.VarChar, id).input('sellerId', sql.VarChar, sellerId)
                    .input('tags', sql.NVarChar(sql.MAX), JSON.stringify([...new Set(tags)]))
                    .query('UPDATE Asins SET Tags=@tags, UpdatedAt=dbo.GetEnvDate() WHERE Id=@id AND SellerId=@sellerId');
                results.updated++;
            }
            await transaction.commit();
        } catch (error) { await transaction.rollback(); throw error; }
        await logImport({ type: 'IMPORT', entityType: 'ASIN', entityId: sellerId,
            entityTitle: 'Tags Import: ' + req.file.originalname, user: req.user?.Id || req.user?._id,
            description: 'Updated tags for ' + results.updated + ' catalog records.',
            metadata: { updated: results.updated, skipped: results.skipped, sellerId } });
        clearCaches();
        return res.json({ success: true, message: 'Updated tags for ' + results.updated + ' catalog records.', ...results });
    } catch (error) {
        return sellerSecurity.sendError(res, error);
    } finally { removeUpload(req); }
};

/**
 * Download Catalog Template
 * GET /api/bulk/catalog-template
 */
exports.downloadCatalogTemplate = async (req, res) => {
    try {
        importSecurity.requireImport(req.user);
        if (req.query.marketplace && !['amazon', 'amazon.in', 'ajio'].includes(req.query.marketplace)) throw sellerSecurity.invalid('Unsupported import template marketplace.');
        let headers = ['PARENT ASIN', 'ASIN', 'SKU', 'Release Date', 'PPrice'];
        let sampleRow = ['B09XYZ1234', 'B0XXX11111', 'SKU-001', '2025-01-15', '499.00'];
        let sheetName = 'Catalog Template';
        let filename = 'catalog_template.xlsx';

        if (req.query.marketplace === 'ajio') {
            headers = ['Article Code Number', 'SKU Number', 'ASP (GROSS)'];
            sampleRow = ['703391049004', 'SKU-AJIO-001', '1999.00'];
            sheetName = 'Ajio Catalog Template';
            filename = 'ajio_catalog_template.xlsx';
        }

        const ws = XLSX.utils.aoa_to_sheet([headers, sampleRow]);
        ws['!cols'] = [
            { wch: 15 },
            { wch: 15 },
            { wch: 30 },
            { wch: 15 },
            { wch: 12 },
            { wch: 15 }
        ];

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, sheetName);

        const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' });

        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.send(buffer);
    } catch (error) {
        sellerSecurity.sendError(res, error);
    }
};

/**
 * Handle direct ingestion of archived scraper JSON results file.
 * POST /api/bulk/octoparse-json
 */
exports.octoparseJsonUpload = async (req, res) => {
    try {
        res.set?.('Cache-Control', 'private, no-store');
        importSecurity.requireImport(req.user);
        if (!req.file) {
            console.error('❌ [BulkUpload] octoparseJsonUpload failed: No file uploaded');
            return res.status(400).json({ success: false, error: 'No file uploaded' });
        }

        const sellerId = req.body.sellerId;
        if (!sellerId) {
            try { fs.unlinkSync(req.file.path); } catch (e) { }
            console.error('❌ [BulkUpload] octoparseJsonUpload failed: Seller ID missing');
            return res.status(400).json({ success: false, error: 'Seller ID is required for JSON ingestion' });
        }

        const allowCreation = req.body.allowCreation === 'true' || req.body.allowCreation === true;
        await importSecurity.selectedSeller({ pool: await getPool(), sql, user: req.user, sellerId });

        // 1. Read and parse JSON
        const filePath = req.file.path;
        let rawData;
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            rawData = JSON.parse(content);
        } catch (parseErr) {
            try { fs.unlinkSync(filePath); } catch (e) { }
            console.error(`❌ [BulkUpload] octoparseJsonUpload failed: Invalid JSON format - ${parseErr.message}`);
            return res.status(400).json({ success: false, error: 'Invalid JSON file format: ' + parseErr.message });
        }

        if (!Array.isArray(rawData)) {
            try { fs.unlinkSync(filePath); } catch (e) { }
            console.error('❌ [BulkUpload] octoparseJsonUpload failed: Not an array of product objects');
            return res.status(400).json({ success: false, error: 'Expected an array of product objects in the JSON file' });
        }
        importSecurity.checkRows(rawData);

        console.log(`🗳️ [BulkUpload] Processing archived scraper JSON: ${req.file.originalname} (${rawData.length} items) for Seller ${sellerId}`);

        // 2. Delegate to marketDataSyncService for robust mapping and chunked processing
        const service = require('../services/marketDataSyncService');
        
        const result = await service.processBatchResults(sellerId, rawData, { allowCreation });


        // Cleanup
        try { fs.unlinkSync(filePath); } catch (e) { }

        clearCaches();

        res.json({
            success: true,
            message: `Successfully processed archived scraper data.`,
            updated: result.updatedCount,
            created: result.createdCount,
            skipped: result.skippedNoCode + result.skippedNoMatch,
            total: result.total
        });

    } catch (error) {
        sellerSecurity.sendError(res, error);
    } finally {
        removeUpload(req);
    }
};

