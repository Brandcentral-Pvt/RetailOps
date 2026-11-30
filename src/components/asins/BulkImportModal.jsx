import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { Alert, Button, Modal, Select } from 'antd';
import { X, Upload, FileDown, Store, Check, AlertCircle, FileType } from 'lucide-react';
import { sellerApi, bulkApi, asinApi } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { useSocket } from '../../contexts/SocketContext';
import { canDashboardPermission, dashboardPrincipal, isDashboardGlobal } from '../../utils/dashboardScope.mjs';
import styles from './BulkImportModal.module.css';

const sellerIdFor = seller => seller?._id || seller?.Id;
const marketFor = value => ['amazon', 'amazon.in', 'amazon india', 'amazon_in', 'amazon-in'].includes(String(value || '').trim().toLowerCase()) ? 'amazon' : String(value || '').trim().toLowerCase();
const csvCell = value => {
    let text = String(value ?? '');
    // eslint-disable-next-line no-control-regex -- Spreadsheet formula prefixes can follow ASCII control characters.
    if (/^[\s\u0000-\u001f\u007f]*[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
};
const saveCsv = (rows, name) => {
    const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = name; document.body.appendChild(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const BulkImportWorkspace = ({ isOpen, onClose, onComplete, isCurrentScope, initialSellerId = '', initialTab = 'catalog' }) => {
    const { user } = useAuth();
    const grants = user?.permissions || [];
    const marketRestricted = ['marketplace_amazon', 'marketplace_ajio', 'marketplace_myntra'].some(permission => grants.includes(permission));
    const canGlobalImport = isDashboardGlobal(user) && (!marketRestricted || grants.includes('*'));
    const canAmazon = !marketRestricted || grants.includes('*') || grants.includes('marketplace_amazon');
    const canAjio = !marketRestricted || grants.includes('*') || grants.includes('marketplace_ajio');
    const [selectedTab, setActiveTab] = useState(initialTab || 'catalog');
    const activeTab = selectedTab === 'global' && !canGlobalImport ? 'catalog' : selectedTab;
    const [sellerLookup, setSellerLookup] = useState({ key: '', items: [], page: 0, total: 0, loading: false, error: null });
    const [sellerSearch, setSellerSearch] = useState('');
    const [sellerPage, setSellerPage] = useState(1);
    const [lookupAttempt, setLookupAttempt] = useState(0);
    const [initialLookup, setInitialLookup] = useState({ loading: Boolean(initialSellerId), error: null });
    const [selectedSeller, setSelectedSeller] = useState(null);
    const [selectedSellerId, setSelectedSellerId] = useState(initialSellerId || '');
    const [file, setFile] = useState(null);
    const [uploading, setUploading] = useState(false);
    const [closing, setClosing] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState(null);
    const [marketplace, setMarketplace] = useState(initialTab === 'ajio_catalog' || !canAmazon && canAjio ? 'ajio' : 'amazon');
    const [allowCreation, setAllowCreation] = useState(true);
    const uploadInFlight = useRef(false);
    const fileInput = useRef(null);
    const alive = useRef(true);
    useLayoutEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
    }, []);

    const requestClose = () => {
        if (!uploadInFlight.current) setClosing(true);
    };

    // Let the dialog release its focus trap and restore the opener before a
    // parent such as SellersPage unmounts the entire import component.
    const finishClose = () => {
        if (closing) {
            setClosing(false);
            onClose();
        }
    };
    const controlsDisabled = uploading || closing;

    const lookupKey = JSON.stringify([marketplace, sellerSearch.trim()]);
    const needsSeller = activeTab !== 'global';
    const lookupLoading = needsSeller && (sellerLookup.key !== lookupKey || sellerLookup.page !== sellerPage || sellerLookup.loading);
    const visibleSellers = sellerLookup.key === lookupKey ? sellerLookup.items : [];
    const sellerOptions = [...new Map([
        ...(selectedSeller && marketFor(selectedSeller.marketplace) === marketplace ? [selectedSeller] : []), ...visibleSellers,
    ].map(seller => [sellerIdFor(seller), seller])).values()].filter(seller => sellerIdFor(seller) && seller.status === 'Active').map(seller => ({
        value: sellerIdFor(seller), label: `${seller.name} (${seller.sellerId || sellerIdFor(seller)})`, seller,
    }));
    const selectedSellerReady = selectedSeller && sellerIdFor(selectedSeller) === selectedSellerId && selectedSeller.status === 'Active' && marketFor(selectedSeller.marketplace) === marketplace;

    useEffect(() => {
        if (!isOpen || !needsSeller) return;
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setSellerLookup(previous => ({ ...previous, key: lookupKey, items: previous.key === lookupKey && sellerPage > 1 ? previous.items : [], loading: true, error: null }));
            try {
                const response = await sellerApi.getAll({ search: sellerSearch.trim(), status: 'Active', marketplace: marketplace === 'amazon' ? 'amazon.in' : 'ajio', page: sellerPage, limit: 50, sortBy: 'name', sortOrder: 'asc' }, { signal: controller.signal });
                if (controller.signal.aborted || !isCurrentScope()) return;
                if (!response.success || !Array.isArray(response.data?.sellers)) throw new Error('Seller lookup returned an invalid response.');
                setSellerLookup(previous => ({ key: lookupKey, items: sellerPage > 1 && previous.key === lookupKey ? [...new Map([...previous.items, ...response.data.sellers].map(seller => [sellerIdFor(seller), seller])).values()] : response.data.sellers,
                    page: sellerPage, total: response.data.pagination.total, loading: false, error: null }));
            } catch (failure) {
                if (!controller.signal.aborted && isCurrentScope()) setSellerLookup(previous => ({ ...previous, key: lookupKey, page: sellerPage, loading: false, error: failure.message || 'Sellers could not be loaded.' }));
            }
        }, sellerSearch ? 250 : 0);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [isOpen, needsSeller, marketplace, sellerSearch, sellerPage, lookupAttempt, lookupKey, isCurrentScope]);

    useEffect(() => {
        if (!isOpen || !initialSellerId || selectedSellerId !== initialSellerId) return;
        const controller = new AbortController();
        sellerApi.getById(initialSellerId, { limit: 1 }, { signal: controller.signal }).then(response => {
            if (controller.signal.aborted || !isCurrentScope()) return;
            const seller = response.seller || response.data?.seller;
            if (!seller || sellerIdFor(seller) !== initialSellerId) throw new Error('The selected seller could not be loaded.');
            if (!['amazon', 'ajio'].includes(marketFor(seller.marketplace))) throw new Error('File imports support Amazon.in and Ajio sellers.');
            if (seller.status !== 'Active') throw new Error('Resume this seller before importing its catalog.');
            setSelectedSeller(seller); setInitialLookup({ loading: false, error: null });
        }).catch(failure => { if (!controller.signal.aborted && isCurrentScope()) setInitialLookup({ loading: false, error: failure.message || 'The selected seller could not be loaded.' }); });
        return () => controller.abort();
    }, [isOpen, initialSellerId, selectedSellerId, lookupAttempt, isCurrentScope]);

    function changeMarketplace(next) {
        if (uploadInFlight.current || next === marketplace) return;
        setMarketplace(next); setSelectedSellerId(''); setSelectedSeller(null); setSellerSearch(''); setSellerPage(1);
        setFile(null); setResult(null); setError(null); setInitialLookup({ loading: false, error: null });
    }
    function changeTab(next, nextMarketplace) {
        if (uploadInFlight.current) return;
        setActiveTab(next); setFile(null); setResult(null); setError(null);
        if (nextMarketplace) changeMarketplace(nextMarketplace);
    }
    function chooseFile(selectedFile) {
        if (uploadInFlight.current || !selectedFile) return;
        const supported = activeTab === 'octoparse' ? /\.json$/i.test(selectedFile.name) : /\.(csv|xlsx|xls)$/i.test(selectedFile.name);
        if (!supported || !selectedFile.size || selectedFile.size > 10 * 1024 * 1024) {
            setFile(null); setError(`Choose a non-empty ${activeTab === 'octoparse' ? 'JSON' : 'CSV or Excel'} file up to 10 MiB.`); return;
        }
        setFile(selectedFile); setResult(null); setError(null);
    }

    const handleFileChange = (e) => {
        chooseFile(e.target.files?.[0]);
        e.target.value = '';
    };

    const handleUpload = async () => {
        if (uploadInFlight.current || !isCurrentScope()) return;
        if (!file) {
            setError('Please select a file');
            return;
        }

        if (needsSeller && !selectedSellerReady) {
            setError('Select an active seller from the current marketplace before importing.');
            return;
        }
        if (activeTab === 'global' && !canGlobalImport) {
            setError('Global upload requires unrestricted global seller access.');
            return;
        }

        uploadInFlight.current = true;
        setUploading(true);
        setError(null);
        setResult(null);

        try {
            let response;
            if (activeTab === 'catalog') {
                response = await bulkApi.catalogSync(file, selectedSellerId);
            } else if (activeTab === 'ajio_catalog') {
                response = await bulkApi.ajioCatalogImport(file, selectedSellerId);
            } else if (activeTab === 'tags') {
                response = await bulkApi.tagsImport(file, selectedSellerId);
            } else if (activeTab === 'global') {
                response = await asinApi.bulkUploadAllSellers(file);
            } else if (activeTab === 'octoparse') {
                response = await bulkApi.octoparseJsonUpload(file, selectedSellerId, allowCreation);
            }

            if (!alive.current || !isCurrentScope()) return;
            if (response.success) {
                setResult(response);
                setFile(null);
                onComplete?.();
            } else {
                setError(response.error || 'Upload failed');
            }
        } catch (err) {
            if (alive.current && isCurrentScope()) setError(err.response?.data?.error || err.message || 'Upload failed');
        } finally {
            uploadInFlight.current = false;
            if (alive.current && isCurrentScope()) setUploading(false);
        }
    };

    const handleDownloadTemplate = async () => {
        try {
            if (activeTab === 'catalog' || activeTab === 'ajio_catalog') {
                await bulkApi.downloadCatalogTemplate(activeTab === 'ajio_catalog' ? 'ajio' : marketplace);
            } else if (activeTab === 'octoparse') {
                // Octoparse JSON doesn't have a template, it's the raw task output
                alert('Octoparse ingestion uses the raw JSON output from your Octoparse tasks.');
            } else if (activeTab === 'global') {
                saveCsv([['Seller ID', 'Seller Name', 'Marketplace', 'ASIN', 'SKU', 'Parent ASIN', 'Release Date', 'Price']], 'global-catalog-import-template.csv');
            } else {
                await asinApi.downloadTagsTemplate(selectedSellerId || undefined);
            }
        } catch (err) {
            if (alive.current && isCurrentScope()) setError(err.message || 'The template could not be downloaded. Please retry.');
        }
    };

    const renderSchemaGuidance = () => {
        const schemas = {
            catalog: {
                ajio: ['Article Code Number', 'SKU Number', 'ASP (GROSS)', 'Jio Code', 'Brand Name'],
                amazon: ['ASIN', 'SKU', 'Price', 'Parent ASIN', 'Release Date']
            },
            ajio_catalog: {
                ajio: ['Article Code Number', 'SKU Number', 'ASP (GROSS)'],
                amazon: ['Article Code Number', 'SKU Number', 'ASP (GROSS)']
            },
            tags: {
                ajio: ['Jio Code', 'Tags'],
                amazon: ['ASIN', 'Tags']
            },
            global: {
                ajio: ['Seller ID or exact Seller Name', 'Marketplace', 'ASIN', 'SKU', 'Parent ASIN', 'Release Date', 'Price'],
                amazon: ['Seller ID or exact Seller Name', 'Marketplace', 'ASIN', 'SKU', 'Parent ASIN', 'Release Date', 'Price']
            },
            octoparse: {
                ajio: ['Original_URL', 'Product_ID', 'Price', 'Image_URLs', 'Product_Name'],
                amazon: ['ASIN', 'Original_URL', 'Sale_Price', 'Main_Image', 'Product_Name']
            }
        };

        const activeSchema = schemas[activeTab][marketplace];

        return (
            <div className="bg-blue-50 border border-blue-100 rounded-3 p-3 mb-3" style={{ fontSize: 'var(--font-size-sm)' }}>
                <span className="fw-bold text-blue-900 d-block mb-2">
                    {activeTab === 'octoparse' ? 'Expected JSON Structure (Task Output):' : activeTab === 'global' ? 'Global catalog file columns:' : `Supported columns (${marketplace === 'ajio' ? 'Ajio' : 'Amazon Marketplace'}):`}
                </span>
                <div className="d-flex flex-wrap gap-2">
                    {activeSchema.map(col => (
                        <div key={col} style={{ background: '#fff', border: '1px solid #bfdbfe', color: '#1d4ed8', padding: '2px 8px', borderRadius: 'var(--radius-sm)', fontSize: 'var(--font-size-xs)', fontWeight: 600 }}>{col}</div>
                    ))}
                </div>
                {activeTab === 'catalog' && marketplace === 'ajio' && (
                    <div className="mt-2 text-zinc-500 italic" style={{ fontSize: '10px' }}>
                        * Supports both standard headers and "Article Code Number" sheets.
                    </div>
                )}
                {activeTab === 'octoparse' && (
                    <div className="mt-2 text-zinc-500 italic" style={{ fontSize: '10px' }}>
                        * Platform detection is automatic based on URLs in the JSON.
                    </div>
                )}
                {activeTab === 'global' && <p className={styles.lookupHint}>Use an exact external Seller ID or a unique exact Seller Name for each row. If both are supplied, they must identify the same seller. Marketplace must agree with that seller.</p>}
            </div>
        );
    };

    return (
        <Modal open={isOpen && !closing} centered width={550} destroyOnHidden className={styles.modal} rootClassName={styles.root}
            title={<div className={styles.title}><FileType size={18} aria-hidden="true" /><span>Inventory Bulk Import</span></div>}
            onCancel={requestClose} keyboard={!uploading} mask={{ closable: !uploading }}
            closable={{ disabled: uploading }} afterClose={finishClose} footer={null}
        >
            <div className={styles.workspace} data-testid="bulk-import-workspace" aria-busy={uploading}>
                {/* Modern Minimal Tabs */}
                <div className={`${styles.tabs} d-flex border-bottom bg-white p-1`} role="group" aria-label="Import type">
                    <button
                        type="button" disabled={controlsDisabled} aria-pressed={activeTab === 'catalog'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'catalog' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => changeTab('catalog', canAmazon ? 'amazon' : 'ajio')}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Catalog Sync
                    </button>
                    <button
                        type="button" disabled={controlsDisabled || !canAjio} aria-pressed={activeTab === 'ajio_catalog'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'ajio_catalog' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => changeTab('ajio_catalog', 'ajio')}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Ajio Catalog
                    </button>
                    <button
                        type="button" disabled={controlsDisabled} aria-pressed={activeTab === 'tags'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'tags' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => changeTab('tags')}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Tags Import
                    </button>
                    {canGlobalImport && <button
                        type="button" disabled={controlsDisabled} aria-pressed={activeTab === 'global'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'global' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => changeTab('global')}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Global Upload
                    </button>}
                    <button
                        type="button" disabled={controlsDisabled} aria-pressed={activeTab === 'octoparse'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'octoparse' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => changeTab('octoparse')}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Octoparse JSON
                    </button>
                </div>

                <div className={styles.body} data-testid="bulk-import-body">
                    {/* Marketplace Switch */}
                    {activeTab !== 'global' && <div className="mb-3 bg-zinc-100 p-1 rounded-3 d-flex" style={{ gap: '2px' }}>
                        <button
                            type="button"
                            aria-label="Amazon marketplace" disabled={controlsDisabled || activeTab === 'ajio_catalog' || !canAmazon}
                            onClick={() => changeMarketplace('amazon')}
                            className={`flex-grow-1 py-2 border-0 rounded-2 d-flex align-items-center justify-content-center gap-2 transition-all ${marketplace === 'amazon' ? 'bg-white shadow-sm text-zinc-900 fw-bold' : 'bg-transparent text-zinc-500'}`}
                            style={{ fontSize: 'var(--font-size-sm)' }}
                        >
                            <img src="https://upload.wikimedia.org/wikipedia/commons/a/a9/Amazon_logo.svg" style={{ height: '12px', width: 'auto', objectFit: 'contain', filter: marketplace === 'amazon' ? 'none' : 'grayscale(100%) brightness(50%)' }} alt="Amazon" />
                        </button>
                        <button
                            type="button"
                            aria-label="Ajio marketplace" disabled={controlsDisabled || !canAjio}
                            onClick={() => changeMarketplace('ajio')}
                            className={`flex-grow-1 py-2 border-0 rounded-2 d-flex align-items-center justify-content-center gap-2 transition-all ${marketplace === 'ajio' ? 'bg-white shadow-sm text-zinc-900 fw-bold' : 'bg-transparent text-zinc-500'}`}
                            style={{ fontSize: 'var(--font-size-sm)' }}
                        >
                            <img src="https://cdn.brandfetch.io/id78Xj7CCR/w/820/h/238/theme/dark/logo.png?c=1bxid64Mup7aczewSAYMX&t=1776791426160" style={{ height: '14px', width: 'auto', objectFit: 'contain', filter: marketplace === 'ajio' ? 'none' : 'grayscale(100%) brightness(50%)' }} alt="Ajio" />
                        </button>
                    </div>}

                    {/* Contextual Schema Guidance */}
                    {renderSchemaGuidance()}

                    {/* Seller Selector */}
                    {activeTab !== 'global' && (
                        <div className="mb-3">
                            <label htmlFor="bulk-import-seller" className="fw-bold mb-1 text-zinc-700 d-flex align-items-center gap-1" style={{ fontSize: 'var(--font-size-sm)' }}>
                                <Store size={14} className="text-zinc-400" /> 
                                Target seller
                            </label>
                            <Select id="bulk-import-seller" aria-label="Target seller" className={styles.sellerSelect}
                                value={selectedSellerId || undefined} options={sellerOptions} disabled={controlsDisabled}
                                showSearch filterOption={false} allowClear loading={lookupLoading || initialLookup.loading}
                                placeholder={`Search active ${marketplace === 'ajio' ? 'Ajio' : 'Amazon'} sellers`}
                                onSearch={value => { setSellerSearch(value); setSellerPage(1); }}
                                onChange={(value, option) => { setSelectedSellerId(value || ''); setSelectedSeller(option?.seller || null); setInitialLookup({ loading: false, error: null }); }}
                                notFoundContent={lookupLoading ? 'Loading sellers...' : sellerLookup.error ? 'Seller lookup unavailable' : 'No matching active sellers'} />
                            {(sellerLookup.key === lookupKey && sellerLookup.error || initialLookup.error) && <Alert className={styles.lookupMessage} role="alert" type="error" showIcon title="Seller lookup unavailable"
                                description={initialLookup.error || sellerLookup.error} action={<Button size="small" disabled={controlsDisabled || lookupLoading} onClick={() => setLookupAttempt(value => value + 1)}>Retry seller lookup</Button>} />}
                            {lookupLoading && <p className={styles.lookupHint} role="status">Loading sellers...</p>}
                            {!lookupLoading && !sellerLookup.error && <div className={styles.lookupFooter}><span>{visibleSellers.length} of {sellerLookup.total} matching active sellers</span>
                                {visibleSellers.length < sellerLookup.total && <Button size="small" disabled={controlsDisabled} onClick={() => setSellerPage(value => value + 1)}>Load more sellers</Button>}</div>}
                            <p className={styles.lookupHint}>All rows will be imported into this seller. Brand names do not change seller ownership.</p>
                        </div>
                    )}

                    {/* Discovery Toggle for Octoparse */}
                    {activeTab === 'octoparse' && (
                        <div className="mb-3 p-3 rounded-3 border bg-zinc-50 d-flex align-items-center justify-content-between">
                            <div>
                                <div className="fw-bold text-zinc-900" style={{ fontSize: 'var(--font-size-sm)' }}>Auto-Discovery</div>
                                <div className="text-zinc-500" style={{ fontSize: 'var(--font-size-xs)' }}>Create new ASINs if not found in database</div>
                            </div>
                            <div className="form-check form-switch m-0">
                                <input 
                                    className="form-check-input cursor-pointer" 
                                    type="checkbox" 
                                    disabled={controlsDisabled}
                                    aria-label="Auto-discovery"
                                    checked={allowCreation}
                                    onChange={(e) => setAllowCreation(e.target.checked)}
                                    style={{ width: '36px', height: '18px' }}
                                />
                            </div>
                        </div>
                    )}

                    {/* Optimized Drag Drop Container */}
                    <div className="mb-4">
                        <div className="border border-dashed rounded-3 p-4 text-center bg-zinc-50 hover-bg-zinc-100 transition-all cursor-pointer"
                            style={{ borderColor: file ? '#2E7D32' : '#e4e4e7' }}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => {
                                e.preventDefault();
                                if (uploadInFlight.current) return;
                                const droppedFile = e.dataTransfer.files?.[0];
                                chooseFile(droppedFile);
                            }}>
                            <input
                                ref={fileInput}
                                type="file"
                                disabled={controlsDisabled}
                                aria-label="Catalog import file"
                                accept={activeTab === 'octoparse' ? ".json" : ".csv,.xlsx,.xls"}
                                onChange={handleFileChange}
                                style={{ display: 'none' }}
                                id="bulk-file-input"
                            />
                            {file ? (
                                <div className="d-flex align-items-center justify-content-center gap-2 py-2">
                                    <div className="p-2 bg-emerald-100 text-emerald-600 rounded-circle"><Check size={18} /></div>
                                    <div className="text-start">
                                        <div className="fw-bold text-zinc-800" style={{ fontSize: 'var(--font-size-sm)' }}>{file.name}</div>
                                        <div className="text-zinc-400" style={{ fontSize: 'var(--font-size-xs)' }}>{(file.size/1024).toFixed(1)} KB</div>
                                    </div>
                                    <button type="button" disabled={controlsDisabled} aria-label="Remove selected file" className="btn btn-ghost ms-2 p-1 text-zinc-400" onClick={() => setFile(null)}>
                                        <X size={14} />
                                    </button>
                                </div>
                            ) : (
                                <button type="button" disabled={controlsDisabled} className={`${styles.fileChooser} w-100 cursor-pointer m-0 py-2 border-0 bg-transparent`} onClick={() => fileInput.current?.click()}>
                                    <Upload size={28} className="text-zinc-400 mb-2" />
                                    <p className="text-zinc-600 mb-0 fw-semibold" style={{ fontSize: 'var(--font-size-sm)' }}>Choose {activeTab === 'octoparse' ? 'JSON' : 'Excel/CSV'} file</p>
                                    <p className="text-zinc-400 mb-0" style={{ fontSize: 'var(--font-size-xs)' }}>{activeTab === 'octoparse' ? 'Click or drag a file up to 10 MiB here' : 'Click or drag a file up to 10 MiB and 10,000 rows here'}</p>
                                </button>
                            )}
                        </div>
                    </div>


                    {result && <div className={styles.result} role="status">
                        <Alert type={result.errors?.length ? 'warning' : 'success'} showIcon title={result.message || 'Catalog import completed'} />
                        <div className={styles.resultCounts}>{[['Updated', result.updated], ['Created', result.created], ['Skipped', result.skipped]].filter(([, value]) => value >= 0).map(([label, value]) => <span key={label}>{label}: <strong>{Number(value).toLocaleString('en-IN')}</strong></span>)}</div>
                        {result.errors?.length > 0 && <>
                            <strong>{result.errors.length.toLocaleString('en-IN')} row issues</strong>
                            <ul>{result.errors.slice(0, 5).map((issue, index) => <li key={index}>Row {issue.row || 'unknown'}{issue.asin ? ` (${issue.asin})` : ''}: {issue.reason || String(issue)}</li>)}</ul>
                            <Button disabled={controlsDisabled} icon={<FileDown size={15} />} onClick={() => saveCsv([['Row', 'Identifier', 'Remarks'], ...result.errors.map(issue => [issue.row, issue.asin, issue.reason || String(issue)])], 'catalog-import-errors.csv')}>Download complete error CSV</Button>
                        </>}
                    </div>}

                    {error && (
                        <div className="rounded-3 p-3 mb-3 text-white shadow-sm" style={{ fontSize: 'var(--font-size-sm)', background: '#C62828', border: '1px solid #D32F2F' }}>
                            <div className="d-flex align-items-center gap-2 fw-bold">
                                <AlertCircle size={16} />
                                <span>{error}</span>
                            </div>
                        </div>
                    )}

                    {/* Actions */}
                    <div className="d-flex gap-3">
                        <button
                            type="button"
                            disabled={controlsDisabled}
                            className="btn btn-light border flex-grow-1 d-flex align-items-center justify-content-center gap-2"
                            onClick={handleDownloadTemplate}
                            style={{ borderRadius: 'var(--radius-md)', fontSize: 'var(--font-size-sm)', fontWeight: 500 }}
                        >
                            <FileDown size={15} />
                            Download Template
                        </button>
                        <button
                            type="button"
                            className={`${styles.importAction} btn btn-dark flex-grow-1 d-flex align-items-center justify-content-center gap-2`}
                            onClick={handleUpload}
                            disabled={!file || controlsDisabled || needsSeller && !selectedSellerReady}
                            style={{ borderRadius: 'var(--radius-md)', fontSize: 'var(--font-size-sm)', fontWeight: 600 }}
                        >
                            {uploading ? (
                                <><span className="icon-[svg-spinners--eclipse]" style={{ fontSize: 15 }} aria-hidden="true" /> Processing...</>
                            ) : (
                                <><Upload size={15} /> Start Import</>
                            )}
                        </button>
                    </div>
                </div>
            </div>
        </Modal>
    );
};

// This dialog is also hosted by ASIN Manager, which does not remount on access
// changes. Keep the scope boundary here so every host discards stale work.
export default function BulkImportModal(props) {
    const { user, refreshUser } = useAuth();
    const socket = useSocket();
    const principal = dashboardPrincipal(user);
    const canImport = canDashboardPermission(user, 'asinmanager_import');
    const userId = String(user?.Id ?? user?.id ?? user?._id ?? '');
    const [access, setAccess] = useState({ principal, status: 'ready', error: '' });
    const [revision, setRevision] = useState(0);
    const currentPrincipal = useRef(principal), currentRevision = useRef(0);
    const blocked = useRef(false), mounted = useRef(true), request = useRef(null);
    const callbacks = useRef({ onClose: props.onClose, refreshUser });

    useLayoutEffect(() => { callbacks.current = { onClose: props.onClose, refreshUser }; });
    useLayoutEffect(() => {
        if (currentPrincipal.current !== principal) {
            currentPrincipal.current = principal;
            request.current?.abort();
            request.current = null;
            blocked.current = false;
            callbacks.current.onClose();
        } else if (props.isOpen && !canImport) callbacks.current.onClose();
    }, [principal, canImport, props.isOpen]);
    useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; request.current?.abort(); };
    }, []);

    const isCurrentScope = useCallback(() => mounted.current && !blocked.current && canImport && currentPrincipal.current === principal && currentRevision.current === revision, [canImport, principal, revision]);
    const revalidate = useCallback(async (close = false) => {
        blocked.current = true;
        currentRevision.current += 1;
        setRevision(currentRevision.current);
        setAccess({ principal, status: 'checking', error: '' });
        if (close) callbacks.current.onClose();
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        try {
            const response = await fetch(`${import.meta.env.VITE_API_URL || '/api'}/auth/me`, { credentials: 'include', cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error('Your current catalog import access could not be checked.');
            const next = (await response.json())?.data;
            if (!mounted.current || controller.signal.aborted || request.current !== controller) return;
            if (!next || String(next.Id ?? next.id ?? next._id ?? '') !== userId) throw new Error('Your session changed. Reload the workspace before importing.');
            request.current = null;
            callbacks.current.refreshUser(next);
            blocked.current = false;
            setAccess({ principal: dashboardPrincipal(next), status: 'ready', error: '' });
        } catch (failure) {
            if (mounted.current && !controller.signal.aborted && request.current === controller) setAccess({ principal, status: 'error', error: failure.message || 'Your current access could not be checked. Please retry.' });
        }
    }, [principal, userId]);

    useEffect(() => {
        if (!socket) return;
        const changed = () => { void revalidate(true); };
        socket.on('access_profile_changed', changed);
        return () => socket.off('access_profile_changed', changed);
    }, [socket, revalidate]);

    if (!props.isOpen || !canImport || !principal) return null;
    const currentAccess = access.principal === principal ? access : { status: 'ready' };
    if (currentAccess.status !== 'ready') return <Modal open centered width={550} className={styles.modal} rootClassName={styles.root} title="Inventory Bulk Import" onCancel={props.onClose} footer={<Button onClick={props.onClose}>Close</Button>}>
        <Alert type={currentAccess.status === 'error' ? 'error' : 'info'} showIcon
            title={currentAccess.status === 'error' ? 'Catalog import access needs checking' : 'Checking catalog import access'}
            description={currentAccess.error || 'Checking your current permissions before opening a new import.'}
            action={<Button loading={currentAccess.status === 'checking'} onClick={() => revalidate()}>Retry access check</Button>} />
    </Modal>;
    return <BulkImportWorkspace key={`${principal}:${revision}`} {...props} isCurrentScope={isCurrentScope} />;
}
