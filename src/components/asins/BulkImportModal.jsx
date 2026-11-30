import React, { useState, useEffect, useRef } from 'react';
import { Modal } from 'antd';
import { X, Upload, FileDown, Store, Check, AlertCircle, FileType } from 'lucide-react';
import { sellerApi, bulkApi, asinApi } from '../../services/api';
import styles from './BulkImportModal.module.css';

const BulkImportModal = ({ isOpen, onClose, onComplete, initialSellerId = '', initialTab = 'catalog' }) => {
    const [activeTab, setActiveTab] = useState(initialTab || 'catalog'); // 'catalog' | 'tags' | 'global' | 'ajio_catalog'
    const [sellers, setSellers] = useState([]);
    const [selectedSellerId, setSelectedSellerId] = useState(initialSellerId || '');
    const [file, setFile] = useState(null);
    const [uploading, setUploading] = useState(false);
    const [closing, setClosing] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState(null);
    const [marketplace, setMarketplace] = useState('amazon'); // 'amazon' | 'ajio'
    const [allowCreation, setAllowCreation] = useState(true);
    const uploadInFlight = useRef(false);
    const fileInput = useRef(null);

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

    useEffect(() => {
        let cancelled = false;
        if (isOpen) {
            (async () => {
                try {
                    const response = await sellerApi.getAll({ limit: 500 });
                    if (!cancelled && response.success) setSellers(response.data?.sellers || []);
                } catch (err) {
                    console.error('Failed to fetch sellers:', err);
                }
            })();
        }
        return () => { cancelled = true; };
    }, [isOpen]);

    const handleFileChange = (e) => {
        if (uploadInFlight.current) return;
        const selectedFile = e.target.files?.[0];
        if (selectedFile) {
            setFile(selectedFile);
            setResult(null);
            setError(null);
        }
    };

    const handleUpload = async () => {
        if (uploadInFlight.current) return;
        if (!file) {
            setError('Please select a file');
            return;
        }

        if ((activeTab === 'catalog' || activeTab === 'tags' || activeTab === 'octoparse') && !selectedSellerId) {
            setError('Please select a target seller');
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

            if (response.success) {
                setResult(response);
                setFile(null);
                onComplete?.();
            } else {
                setError(response.error || 'Upload failed');
            }
        } catch (err) {
            setError(err.response?.data?.error || err.message || 'Upload failed');
        } finally {
            uploadInFlight.current = false;
            setUploading(false);
        }
    };

    const handleDownloadTemplate = async () => {
        try {
            if (activeTab === 'catalog' || activeTab === 'ajio_catalog') {
                await bulkApi.downloadCatalogTemplate(activeTab === 'ajio_catalog' ? 'ajio' : marketplace);
            } else if (activeTab === 'octoparse') {
                // Octoparse JSON doesn't have a template, it's the raw task output
                alert('Octoparse ingestion uses the raw JSON output from your Octoparse tasks.');
            } else {
                await asinApi.downloadTagsTemplate(selectedSellerId || undefined);
            }
        } catch (err) {
            console.error('Template download failed:', err);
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
                ajio: ['Brand Name', 'Jio Code', 'SKU', 'Released Date', 'Price'],
                amazon: ['Seller Name', 'ASIN', 'SKU', 'Parent ASIN', 'Released Date', 'Price']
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
                    {activeTab === 'octoparse' ? 'Expected JSON Structure (Task Output):' : `Required Schema (${marketplace === 'ajio' ? 'Ajio' : 'Amazon Marketplace'}):`}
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
            </div>
        );
    };

    return (
        <Modal open={isOpen && !closing} centered width={550} destroyOnHidden className={styles.modal}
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
                        onClick={() => { setActiveTab('catalog'); setMarketplace('amazon'); setFile(null); setResult(null); setError(null); }}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Catalog Sync
                    </button>
                    <button
                        type="button" disabled={controlsDisabled} aria-pressed={activeTab === 'ajio_catalog'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'ajio_catalog' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => { setActiveTab('ajio_catalog'); setMarketplace('ajio'); setFile(null); setResult(null); setError(null); }}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Ajio Catalog
                    </button>
                    <button
                        type="button" disabled={controlsDisabled} aria-pressed={activeTab === 'tags'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'tags' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => { setActiveTab('tags'); setFile(null); setResult(null); setError(null); }}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Tags Import
                    </button>
                    <button
                        type="button" disabled={controlsDisabled} aria-pressed={activeTab === 'global'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'global' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => { setActiveTab('global'); setFile(null); setResult(null); setError(null); }}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Global Upload
                    </button>
                    <button
                        type="button" disabled={controlsDisabled} aria-pressed={activeTab === 'octoparse'}
                        className={`flex-grow-1 py-2 border-0 rounded-2 fw-bold transition-all ${activeTab === 'octoparse' ? 'bg-zinc-100 text-zinc-900' : 'bg-transparent text-zinc-400 hover-bg-zinc-50'}`}
                        onClick={() => { setActiveTab('octoparse'); setFile(null); setResult(null); setError(null); }}
                        style={{ fontSize: 'var(--font-size-sm)' }}
                    >
                        Octoparse JSON
                    </button>
                </div>

                <div className={styles.body} data-testid="bulk-import-body">
                    {/* Marketplace Switch */}
                    <div className="mb-3 bg-zinc-100 p-1 rounded-3 d-flex" style={{ gap: '2px' }}>
                        <button
                            type="button"
                            disabled={controlsDisabled}
                            onClick={() => setMarketplace('amazon')}
                            className={`flex-grow-1 py-2 border-0 rounded-2 d-flex align-items-center justify-content-center gap-2 transition-all ${marketplace === 'amazon' ? 'bg-white shadow-sm text-zinc-900 fw-bold' : 'bg-transparent text-zinc-500'}`}
                            style={{ fontSize: 'var(--font-size-sm)' }}
                        >
                            <img src="https://upload.wikimedia.org/wikipedia/commons/a/a9/Amazon_logo.svg" style={{ height: '12px', width: 'auto', objectFit: 'contain', filter: marketplace === 'amazon' ? 'none' : 'grayscale(100%) brightness(50%)' }} alt="Amazon" />
                        </button>
                        <button
                            type="button"
                            disabled={controlsDisabled}
                            onClick={() => setMarketplace('ajio')}
                            className={`flex-grow-1 py-2 border-0 rounded-2 d-flex align-items-center justify-content-center gap-2 transition-all ${marketplace === 'ajio' ? 'bg-white shadow-sm text-zinc-900 fw-bold' : 'bg-transparent text-zinc-500'}`}
                            style={{ fontSize: 'var(--font-size-sm)' }}
                        >
                            <img src="https://cdn.brandfetch.io/id78Xj7CCR/w/820/h/238/theme/dark/logo.png?c=1bxid64Mup7aczewSAYMX&t=1776791426160" style={{ height: '14px', width: 'auto', objectFit: 'contain', filter: marketplace === 'ajio' ? 'none' : 'grayscale(100%) brightness(50%)' }} alt="Ajio" />
                        </button>
                    </div>

                    {/* Contextual Schema Guidance */}
                    {renderSchemaGuidance()}

                    {/* Seller Selector */}
                    {activeTab !== 'global' && (
                        <div className="mb-3">
                            <label htmlFor="bulk-import-seller" className="fw-bold mb-1 text-zinc-700 d-flex align-items-center gap-1" style={{ fontSize: 'var(--font-size-sm)' }}>
                                <Store size={14} className="text-zinc-400" /> 
                                {activeTab === 'catalog' ? 'Target Seller (Fallback)' : 'Target Seller'}
                            </label>
                            <select
                                id="bulk-import-seller"
                                disabled={controlsDisabled}
                                className="form-select"
                                value={selectedSellerId}
                                onChange={(e) => setSelectedSellerId(e.target.value)}
                                style={{ fontSize: 'var(--font-size-sm)', borderRadius: 'var(--radius-md)' }}
                            >
                                <option value="">Select a {marketplace === 'ajio' ? 'Ajio' : 'Amazon'} seller...</option>
                                {sellers
                                    .filter(s => {
                                        const m = s.marketplace?.toLowerCase();
                                        if (marketplace === 'ajio') return m === 'ajio';
                                        // Default to amazon.in or amazon or no marketplace for amazon mode
                                        return m === 'amazon.in' || m === 'amazon' || !m;
                                    })
                                    .map(s => (
                                        <option key={s.Id || s._id} value={s.Id || s._id}>{s.name} ({s.sellerId || 'No ID'})</option>
                                    ))
                                }
                            </select>
                            {sellers.filter(s => {
                                const m = s.marketplace?.toLowerCase();
                                if (marketplace === 'ajio') return m === 'ajio';
                                return m === 'amazon.in' || m === 'amazon' || !m;
                            }).length === 0 && (
                                <div className="mt-1 text-danger" style={{ fontSize: 'var(--font-size-xs)' }}>
                                    No {marketplace === 'ajio' ? 'Ajio' : 'Amazon'} sellers found. Please check your account.
                                </div>
                            )}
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
                                if (droppedFile) { setFile(droppedFile); setError(null); }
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
                                    <p className="text-zinc-400 mb-0" style={{ fontSize: 'var(--font-size-xs)' }}>Click or drag file here</p>
                                </button>
                            )}
                        </div>
                    </div>


                    {/* PROPER SOLID COLOUR BADGES AND ALERTS */}
                    {result && (
                        <div className="rounded-3 p-3 mb-3 text-white shadow-sm" style={{ fontSize: 'var(--font-size-sm)', background: '#2E7D32', border: '1px solid #047857' }}>
                            <div className="d-flex align-items-center gap-2 fw-bold mb-3">
                                <div className="bg-white rounded-circle p-0.5 d-flex"><Check size={14} className="text-emerald-700" /></div>
                                <span>{result.message || 'Import Operation Successful'}</span>
                            </div>
                            
                            <div className="d-flex flex-wrap gap-2">
                                {result.updated >= 0 && (
                                    <div style={{ background: '#fff', color: '#065f46', padding: '4px 10px', borderRadius: '6px', fontWeight: 800, fontSize: 'var(--font-size-xs)', border: '1px solid #a7f3d0' }}>
                                        UPDATED: {result.updated}
                                    </div>
                                )}
                                {result.created >= 0 && (
                                    <div style={{ background: '#fff', color: '#065f46', padding: '4px 10px', borderRadius: '6px', fontWeight: 800, fontSize: 'var(--font-size-xs)', border: '1px solid #a7f3d0' }}>
                                        CREATED: {result.created}
                                    </div>
                                )}
                                {result.skipped >= 0 && (
                                    <div style={{ background: '#fff', color: '#854d0e', padding: '4px 10px', borderRadius: '6px', fontWeight: 800, fontSize: 'var(--font-size-xs)', border: '1px solid #fef08a' }}>
                                        SKIPPED: {result.skipped}
                                    </div>
                                )}
                            </div>
                            
                            {result.errors && result.errors.length > 0 && (
                                <div className="mt-3 pt-2 border-top border-white border-opacity-20">
                                    <div className="fw-bold text-white mb-1" style={{ fontSize: 'var(--font-size-xs)' }}>ISSUE LOG (First 5):</div>
                                    <ul className="ps-3 mb-0" style={{ color: '#ecfdf5', fontSize: 'var(--font-size-xs)' }}>
                                        {result.errors.slice(0, 5).map((err, idx) => (
                                            <li key={idx} className="mb-0.5">{err.asin || 'Row'}: {err.reason || err}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                    )}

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
                            disabled={!file || controlsDisabled}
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

export default BulkImportModal;
