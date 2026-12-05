/**
 * WebNotes – Autarke GoodNotes-Alternative (app.js – Teil 1: Meilenstein 3)
 * Fokus:
 *  - Wacom Cintiq 22 (Wacom Pro Pen 2) & iPad (Apple Pencil) Ultra-Low-Latency Zeichen-Engine
 *  - Kugelsichere Palm Rejection (Pen-Lock, 2-Finger-Touch-Gate, 500ms Toolbar-Palm-Shield)
 *  - 240Hz Coalesced Sub-Pixel Events + quadratische Bézier-Glättung ohne Nachzieh-Effekt
 *  - 450ms Hold-to-Snap für gerade Linien mit Gummiband & Winkel-Snapping (0°, 45°, 90° ±3°)
 *  - Multiply-Marker (Highlighter) ohne Selbst-Abdunkeln innerhalb eines Zuges
 *  - Strich- & Teil-Radierer, Lasso-Auswahl, Formen, Textfelder/Sprechblasen, Lineal & Dashboard-UI
 */

(function () {
    'use strict';

    // =========================================================================
    // 1. KONSTANTEN & GLOBALER APP-STATE
    // =========================================================================
    const PAGE_WIDTH = 1120;
    const PAGE_HEIGHT = 1584; // Exaktes DIN-A4 Seitenverhältnis (21,0 cm × 29,7 cm)
    const PAGE_GAP = 40;      // Vertikaler Abstand zwischen Seiten im durchgängigen Scroll-Modus
    const PAGE_STRIDE = PAGE_HEIGHT + PAGE_GAP;
    const PREVIEW_SCALE = 0.75; // RAM-schonende Vorschau-Auflösung für inaktive Seiten im Stack
    const PX_PER_CM = PAGE_WIDTH / 21; // Exakt 53,3333... px = 1,0 cm auf DIN A4 (2 Karos)
    const GRID_STEP_5MM = PX_PER_CM / 2; // Exakt 26,6666... px = 0,5 cm (1 Karo / Punktabstand)
    const HOLD_TO_SNAP_MS = 450;
    const HOLD_RADIUS_PX = 5.0;
    const PALM_SHIELD_COOLDOWN_MS = 500;
    const SUBTLE_DRAW_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'%3E%3Ccircle cx='5' cy='5' r='3.2' fill='rgba(15,23,42,0.16)' stroke='rgba(255,255,255,0.85)' stroke-width='1.4'/%3E%3Ccircle cx='5' cy='5' r='2.4' fill='none' stroke='rgba(15,23,42,0.5)' stroke-width='1'/%3E%3C/svg%3E") 5 5, crosshair`;

    function getToolCanvasCursor(toolName) {
        return toolName === 'select' ? 'default' : SUBTLE_DRAW_CURSOR;
    }

    function setCanvasCursor(cursorValue) {
        if (DOM.uiCanvas) DOM.uiCanvas.style.cursor = cursorValue;
        if (DOM.canvasViewport) DOM.canvasViewport.style.cursor = cursorValue;
    }

    const AppState = {
        authenticated: false,
        folders: [],
        notebooks: [],
        selectedFolderId: 'all',
        searchQuery: '',
        sortOrder: 'modified_desc',

        // Aktuell geöffnetes Heft
        currentNotebook: null,   // meta.json Inhalt
        currentPageIndex: 0,
        pagesCache: {},          // pageId -> { strokes, shapes, texts, images, stickers, backgroundAsset, lastModified }
        assetImageCache: {},     // url -> HTMLImageElement

        // Undo / Redo Stacks pro Seite (pageId -> { undo: [], redo: [] })
        historyByPage: {},

        // Werkzeug-Status
        activeTool: 'pen',          // 'lasso' | 'pen' | 'eraser' | 'text' | 'sticker' | 'image' | 'shapes' | 'laser'
        penSubMode: 'ballpoint',    // 'ballpoint' | 'highlighter' | 'shape_draw'
        eraserMode: 'stroke',       // 'stroke' | 'partial'
        shapeType: 'line',          // 'line' | 'arrow' | 'rect' | 'ellipse' | 'callout' | 'axes' | 'info_box'
        boxLabel: 'Merke',
        boxRadius: 14,
        boxLabelSize: 20,
        shapeFillColor: 'none',     // 'none' | '#rrggbb'
        shapeFillOpacity: 0.2,
        activeColor: '#111827',

        // 3 frei belegbare Strichstärken-Slots (separat für Kugelschreiber & Marker)
        widthSlots: {
            ballpoint: [2.2, 4.0, 8.5],
            highlighter: [14.0, 24.0, 36.0],
            shape_draw: [2.5, 4.0, 6.5]
        },
        activeWidthSlot: 1,

        // Viewport-Transformation (Pan & Zoom)
        viewZoom: 0.75,
        viewPanX: 0,
        viewPanY: 0,
        isZoomLocked: false,

        // Wacom Cintiq 22 & iPad Pointer-Tracking & Palm Rejection
        activePenPointerId: null,
        isPenDrawing: false,
        lastPenActivityTime: 0,
        palmShieldTimer: null,
        tempHardwareEraser: false,

        // 2-Finger-Touch-Geste (Einzelner Touch wird komplett ignoriert!)
        touchPointers: new Map(),   // pointerId -> { x, y }
        pinchState: null,           // { startDist, startMidX, startMidY, startZoom, startPanX, startPanY }

        // Maus-Panning (Rechte/Mittlere Maustaste oder Leertaste + Ziehen)
        mousePanState: null,
        isSpacePressed: false,

        // Aktueller Strich & 450ms Hold-to-Snap
        currentStroke: null,        // { id, mode, color, width, points: [{x,y,t}], isSnappedLine: false }
        holdSnapTimer: null,
        lastMovePoint: null,

        // Aktuelle Form beim Aufziehen
        activeShapeDraft: null,

        // Lasso-Auswahl
        lassoPolygon: [],
        lassoSelection: null,       // { strokeIds:[], shapeIds:[], textIds:[], imageIds:[], stickerIds:[], bounds:{x,y,w,h}, dragMode:null, startPt:null }

        // Interaktive Bild-Bearbeitung (Antippen, Verschieben, Skalieren, Drehen – PC & Touch)
        selectedImageId: null,
        imageDragState: null,       // { pointerId, mode: 'move'|'scale'|'rotate', imgId, startPt, origImg, corner }

        // Interaktive Objekt-Auswahl (Hand-Werkzeug: Formen, Merkkästen & Texte)
        selectedObject: null,       // { kind: 'shape'|'text', id: string }
        objectDragState: null,      // { pointerId, kind, id, mode, startPt, orig, moved }

        // Interaktive Labor-Geräte (Chemix-Stil)
        selectedLabId: null,
        labDragState: null,         // { pointerId, mode: 'move'|'scale'|'rotate', labId, startPt, origLab, corner }

        // Laserpointer-Spuren
        laserTrails: [],
        laserAnimFrame: null,

        // Interaktives Lineal
        ruler: {
            visible: false,
            x: 220,
            y: 420,
            angleDeg: 0,
            dragging: false,
            rotating: false,
            dragStartX: 0,
            dragStartY: 0,
            startRulerX: 0,
            startRulerY: 0,
            startAngle: 0
        },

        // Interaktives Geodreieck (x, y = exakte Seitenkoordinaten des Nullpunkts auf der Hypotenuse)
        geodreieck: {
            visible: false,
            x: 560,
            y: 660,
            angleDeg: 0,
            dragging: false,
            rotating: false,
            dragStartX: 0,
            dragStartY: 0,
            startX: 0,
            startY: 0
        },

        // Interaktiver Zirkel (cx, cy = Nadel-Mittelpunkt, radius in px, 1 cm = PX_PER_CM = 2 Karos)
        compass: {
            visible: false,
            cx: 560,
            cy: 560,
            radius: PX_PER_CM * 3.0, // Exakt 3,0 cm = 6 Karos
            angleRad: 0,
            mode: null, // null | 'move' | 'radius' | 'draw'
            pointerId: null,
            dragOffsetX: 0,
            dragOffsetY: 0,
            drawStroke: null,
            lastDrawAngle: 0,
            totalSweepRad: 0
        },

        //Inline-Text-Editor
        editingTextObj: null,
        editingExistingTextId: null,

        // Auto-Save Debounce
        saveTimers: {}
    };

    // Globale Referenz für Teil 2 (Meilenstein 4: PDF-Pipeline & Offline-Sync)
    window.WebNotesApp = {
        state: AppState
    };

    // =========================================================================
    // 2. DOM-REFERENZEN & CANVAS-KONTEXTE (DESYNCHRONIZED ULTRA-LOW-LATENCY)
    // =========================================================================
    const DOM = {};
    let bgCtx = null;
    let mainCtx = null;
    let hiCtx = null;
    let uiCtx = null;

    function initDOMReferences() {
        DOM.loginOverlay = document.getElementById('login-overlay');
        DOM.loginForm = document.getElementById('login-form');
        DOM.loginPassword = document.getElementById('login-password');
        DOM.loginError = document.getElementById('login-error');

        DOM.dashboardView = document.getElementById('dashboard-view');
        DOM.editorView = document.getElementById('editor-view');

        DOM.folderList = document.getElementById('folder-list');
        DOM.notebooksGrid = document.getElementById('notebooks-grid');
        DOM.currentFolderTitle = document.getElementById('current-folder-title');
        DOM.currentFolderCount = document.getElementById('current-folder-count');
        DOM.dashSearchInput = document.getElementById('dash-search-input');
        DOM.sortNotebooksSelect = document.getElementById('sort-notebooks-select');

        DOM.editorHeader = document.getElementById('editor-header');
        DOM.pagesSidebar = document.getElementById('pages-sidebar');
        DOM.thumbnailsGrid = document.getElementById('thumbnails-grid');
        DOM.notebookTitleInput = document.getElementById('editor-notebook-title');
        DOM.pageIndicatorText = document.getElementById('page-indicator-text');

        DOM.canvasViewport = document.getElementById('canvas-viewport');
        DOM.transformStage = document.getElementById('canvas-transform-stage');
        DOM.pagesStack = document.getElementById('pages-stack');
        DOM.pagesPreviewLayer = document.getElementById('pages-preview-layer');
        DOM.sheetContainer = document.getElementById('page-sheet-container');
        DOM.canvasScrollbar = document.getElementById('canvas-scrollbar');
        DOM.canvasScrollbarTrack = document.getElementById('canvas-scrollbar-track');
        DOM.canvasScrollbarThumb = document.getElementById('canvas-scrollbar-thumb');
        DOM.canvasScrollbarTooltip = document.getElementById('canvas-scrollbar-tooltip');

        DOM.bgCanvas = document.getElementById('bg-canvas');
        DOM.mainCanvas = document.getElementById('main-canvas');
        DOM.hiCanvas = document.getElementById('highlighter-stroke-canvas');
        DOM.uiCanvas = document.getElementById('ui-canvas');

        DOM.rulerEl = document.getElementById('interactive-ruler');
        DOM.rulerAngleBadge = document.getElementById('ruler-angle-badge');
        DOM.geoEl = document.getElementById('interactive-geodreieck');
        DOM.geoSvg = document.getElementById('geodreieck-svg');
        DOM.geoAngleBadge = document.getElementById('geodreieck-angle-badge');
        DOM.compassEl = document.getElementById('interactive-compass');
        DOM.compassSvg = document.getElementById('compass-svg');
        DOM.compassCenterHandle = document.getElementById('compass-center-handle');
        DOM.compassRadiusHandle = document.getElementById('compass-radius-handle');
        DOM.compassDrawHandle = document.getElementById('compass-draw-handle');
        DOM.compassHud = document.getElementById('compass-hud');
        DOM.compassRadiusBadge = document.getElementById('compass-radius-badge');
        DOM.lassoBar = document.getElementById('lasso-floating-bar');
        DOM.imageBar = document.getElementById('image-floating-bar');
        DOM.canvasToast = document.getElementById('canvas-toast');

        DOM.inlineTextWrap = document.getElementById('inline-text-editor-wrap');
        DOM.richTextToolbar = document.getElementById('rich-text-floating-toolbar');
        DOM.inlineTextArea = document.getElementById('inline-text-area');
        DOM.textFontFamily = document.getElementById('text-font-family');
        DOM.textFontSize = document.getElementById('text-font-size');
        DOM.textForeColor = document.getElementById('text-fore-color');
        DOM.textBgColor = document.getElementById('text-bg-color');
        DOM.textHasBox = document.getElementById('text-has-box');
        DOM.textHasBubble = document.getElementById('text-has-Bubble');
        DOM.textHasPostit = document.getElementById('text-has-postit');
        DOM.rtePostitHeader = document.getElementById('rte-postit-header');
        DOM.textPostitTitle = document.getElementById('text-postit-title');

        // Initialisiere alle 4 Canvas-Layer in nativer A4-Auflösung (mit DPR-Skalierung)
        setupCanvasLayers();
    }

    function setupCanvasLayers() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        // WICHTIG FÜR PC & IPAD PERFORMANCE:
        // Auf Windows/Chrome führt { desynchronized: true } auf einem Canvas innerhalb eines
        // CSS-transformierten Containers (scale/translate) zu extremem Compositor-Lag.
        // Ohne desynchronized-Konflikt + mit inkrementellem Segment-Drawing läuft es mit 0ms Lag!
        const layers = [
            { canvas: DOM.bgCanvas },
            { canvas: DOM.mainCanvas },
            { canvas: DOM.hiCanvas },
            { canvas: DOM.uiCanvas }
        ];

        layers.forEach(({ canvas }) => {
            canvas.width = PAGE_WIDTH * dpr;
            canvas.height = PAGE_HEIGHT * dpr;
            canvas.style.width = PAGE_WIDTH + 'px';
            canvas.style.height = PAGE_HEIGHT + 'px';

            const ctx = canvas.getContext('2d');
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            if (canvas === DOM.bgCanvas) bgCtx = ctx;
            if (canvas === DOM.mainCanvas) mainCtx = ctx;
            if (canvas === DOM.hiCanvas) hiCtx = ctx;
            if (canvas === DOM.uiCanvas) uiCtx = ctx;
        });
    }

    // =========================================================================
    // 3. API-KOMMUNIKATION & AUTHENTIFIZIERUNG (+ STATISCHER DEMO-MODUS FÜR GITHUB PAGES)
    // =========================================================================
    const STATIC_DEMO_STORAGE_KEY = 'webnotes_static_demo_store_v1';
    let isStaticDemoMode = (
        window.location.hostname.endsWith('.github.io') ||
        window.location.protocol === 'file:' ||
        new URLSearchParams(window.location.search).get('demo') === '1'
    );
    let staticDemoMemStore = null;

    function createEmptyDemoPage(pageId, now) {
        return {
            pageId,
            lastModified: now,
            strokes: [],
            shapes: [],
            texts: [],
            images: [],
            stickers: [],
            labItems: [],
            backgroundAsset: null
        };
    }

    function createDefaultDemoStore() {
        const now = Date.now();
        const nbId = 'nb_demo_5ntb';
        const coverId = 'page_cover_1';
        const page1Id = 'page_sheet_1';
        return {
            folders: [
                { id: 'fld_mint', name: '5 NTB – Natur & Technik', color: '#6ea864', createdAt: now, order: 1 },
                { id: 'fld_chemie', name: 'Chemie & Übungen', color: '#2b579a', createdAt: now, order: 2 },
                { id: 'fld_allgemein', name: 'Tafelanschriebe', color: '#d97706', createdAt: now, order: 3 }
            ],
            notebooks: {
                [nbId]: {
                    meta: {
                        id: nbId,
                        title: '5 NTB – Natur und Technik (Demo)',
                        folderId: 'fld_mint',
                        createdAt: now,
                        lastModified: now,
                        coverStyle: {
                            preset: 'sage',
                            bgColor: '#88b378',
                            spineColor: '#a3c995',
                            pattern: 'school_label',
                            labelTitle: '5 NTB',
                            labelSub: 'Demo-Heft (Lokal)'
                        },
                        pages: [
                            {
                                id: coverId,
                                isCover: true,
                                paperColor: '#88b378',
                                paperTemplate: 'cover_sage',
                                backgroundAsset: null,
                                lastModified: now
                            },
                            {
                                id: page1Id,
                                isCover: false,
                                paperColor: '#fbf8ee',
                                paperTemplate: 'grid_5mm',
                                backgroundAsset: null,
                                lastModified: now
                            }
                        ]
                    },
                    pages: {
                        [coverId]: createEmptyDemoPage(coverId, now),
                        [page1Id]: createEmptyDemoPage(page1Id, now)
                    }
                }
            }
        };
    }

    function loadStaticDemoStore() {
        if (staticDemoMemStore) return staticDemoMemStore;
        try {
            const raw = localStorage.getItem(STATIC_DEMO_STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && Array.isArray(parsed.folders) && parsed.notebooks && typeof parsed.notebooks === 'object') {
                    staticDemoMemStore = parsed;
                    return staticDemoMemStore;
                }
            }
        } catch (_) {}
        staticDemoMemStore = createDefaultDemoStore();
        saveStaticDemoStore(staticDemoMemStore);
        return staticDemoMemStore;
    }

    function saveStaticDemoStore(store) {
        staticDemoMemStore = store;
        try {
            localStorage.setItem(STATIC_DEMO_STORAGE_KEY, JSON.stringify(store));
        } catch (err) {
            console.warn('Demo-Speicher (localStorage Quota erreicht – bleibt im Arbeitsspeicher aktiv):', err);
        }
    }

    function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden'));
            reader.readAsDataURL(blob);
        });
    }

    async function handleStaticDemoApiCall(action, payload = null) {
        const store = loadStaticDemoStore();
        const body = (payload && !(payload instanceof FormData)) ? payload : {};
        const now = Date.now();
        const clone = (obj) => JSON.parse(JSON.stringify(obj));

        if (action === 'auth_status' || action === 'ping') {
            return { ok: true, authenticated: true, serverTime: now, _httpStatus: 200 };
        }

        if (action === 'dashboard') {
            const notebooks = Object.values(store.notebooks).map(entry => {
                const m = entry.meta;
                return {
                    id: m.id,
                    title: m.title || 'Unbenanntes Heft',
                    folderId: m.folderId || 'fld_mint',
                    createdAt: m.createdAt || 0,
                    lastModified: m.lastModified || 0,
                    coverStyle: m.coverStyle || {},
                    pageCount: Array.isArray(m.pages) ? m.pages.length : 0,
                    firstPageId: (m.pages && m.pages[0]) ? m.pages[0].id : null
                };
            }).sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));

            return { ok: true, folders: clone(store.folders), notebooks: clone(notebooks), serverTime: now, _httpStatus: 200 };
        }

        if (action === 'save_folders') {
            store.folders = Array.isArray(body.folders) ? clone(body.folders) : [];
            saveStaticDemoStore(store);
            return { ok: true, folders: clone(store.folders), lastModified: now, _httpStatus: 200 };
        }

        if (action === 'create_notebook') {
            const nbId = body.id || ('nb_' + now + '_' + Math.random().toString(36).slice(2, 8));
            const title = (body.title || 'Neues Heft').trim();
            const folderId = body.folderId || 'fld_mint';
            const paperColor = body.paperColor || '#fbf8ee';
            const paperTemplate = body.paperTemplate || 'grid_5mm';
            const coverStyle = body.coverStyle || {
                preset: 'sage', bgColor: '#88b378', spineColor: '#a3c995',
                pattern: 'school_label', labelTitle: title, labelSub: 'Demo'
            };
            const hasCover = body.hasCover !== undefined ? !!body.hasCover : true;
            const pages = [];
            const pagesMap = {};

            if (hasCover) {
                const coverId = 'page_cov_' + Math.random().toString(36).slice(2, 10);
                pages.push({
                    id: coverId,
                    isCover: true,
                    paperColor: coverStyle.bgColor || '#88b378',
                    paperTemplate: 'cover_' + (coverStyle.preset || 'sage'),
                    backgroundAsset: null,
                    lastModified: now
                });
                pagesMap[coverId] = createEmptyDemoPage(coverId, now);
            }

            const page1Id = 'page_' + Math.random().toString(36).slice(2, 10);
            pages.push({
                id: page1Id,
                isCover: false,
                paperColor,
                paperTemplate,
                backgroundAsset: null,
                lastModified: now
            });
            pagesMap[page1Id] = createEmptyDemoPage(page1Id, now);

            const meta = { id: nbId, title, folderId, createdAt: now, lastModified: now, coverStyle, pages };
            store.notebooks[nbId] = { meta, pages: pagesMap };
            saveStaticDemoStore(store);
            return { ok: true, notebook: clone(meta), _httpStatus: 200 };
        }

        if (action === 'duplicate_notebook') {
            const src = store.notebooks[body.notebookId];
            if (!src) return { ok: false, error: 'Quell-Heft nicht gefunden.', _httpStatus: 404 };
            const newId = 'nb_' + now + '_' + Math.random().toString(36).slice(2, 8);
            const copy = clone(src);
            copy.meta.id = newId;
            copy.meta.title = (copy.meta.title || 'Heft') + ' (Kopie)';
            copy.meta.createdAt = now;
            copy.meta.lastModified = now;
            store.notebooks[newId] = copy;
            saveStaticDemoStore(store);
            return { ok: true, notebook: clone(copy.meta), _httpStatus: 200 };
        }

        if (action === 'delete_notebook') {
            const nbId = body.notebookId;
            if (!store.notebooks[nbId]) return { ok: false, error: 'Heft nicht gefunden.', _httpStatus: 404 };
            delete store.notebooks[nbId];
            saveStaticDemoStore(store);
            return { ok: true, deletedId: nbId, _httpStatus: 200 };
        }

        if (action === 'get_notebook' || action === 'poll_meta') {
            const entry = store.notebooks[body.notebookId];
            if (!entry) return { ok: false, error: 'Heft nicht gefunden.', _httpStatus: 404 };
            return { ok: true, meta: clone(entry.meta), serverTime: now, _httpStatus: 200 };
        }

        if (action === 'get_all_pages') {
            const entry = store.notebooks[body.notebookId];
            if (!entry) return { ok: false, error: 'Heft nicht gefunden.', _httpStatus: 404 };
            return { ok: true, meta: clone(entry.meta), pages: clone(entry.pages), _httpStatus: 200 };
        }

        if (action === 'get_page') {
            const entry = store.notebooks[body.notebookId];
            if (!entry) return { ok: false, error: 'Heft nicht gefunden.', _httpStatus: 404 };
            if (!entry.pages[body.pageId]) {
                entry.pages[body.pageId] = createEmptyDemoPage(body.pageId, now);
                saveStaticDemoStore(store);
            }
            return { ok: true, page: clone(entry.pages[body.pageId]), _httpStatus: 200 };
        }

        if (action === 'save_meta') {
            const entry = store.notebooks[body.notebookId];
            if (!entry) return { ok: false, error: 'Heft nicht gefunden.', _httpStatus: 404 };
            if (body.title !== undefined) entry.meta.title = String(body.title).trim();
            if (body.folderId !== undefined) entry.meta.folderId = String(body.folderId);
            if (body.coverStyle && typeof body.coverStyle === 'object') entry.meta.coverStyle = clone(body.coverStyle);
            if (Array.isArray(body.pages)) {
                const keepIds = new Set();
                entry.meta.pages = body.pages.map(p => {
                    keepIds.add(p.id);
                    if (!entry.pages[p.id]) {
                        if (p.duplicateFrom && entry.pages[p.duplicateFrom]) {
                            const dup = clone(entry.pages[p.duplicateFrom]);
                            dup.pageId = p.id;
                            dup.lastModified = now;
                            entry.pages[p.id] = dup;
                        } else {
                            entry.pages[p.id] = createEmptyDemoPage(p.id, now);
                        }
                    }
                    const { duplicateFrom, ...cleanMeta } = p;
                    return { ...cleanMeta, lastModified: cleanMeta.lastModified || now };
                });
                Object.keys(entry.pages).forEach(pid => {
                    if (!keepIds.has(pid)) delete entry.pages[pid];
                });
            }
            entry.meta.lastModified = now;
            saveStaticDemoStore(store);
            return { ok: true, meta: clone(entry.meta), lastModified: now, _httpStatus: 200 };
        }

        if (action === 'save_page') {
            const entry = store.notebooks[body.notebookId];
            if (!entry || !body.pageId) return { ok: false, error: 'Heft oder Seite ungültig.', _httpStatus: 404 };
            const incoming = (body.pageData && typeof body.pageData === 'object') ? body.pageData : body;
            const prev = entry.pages[body.pageId] || {};
            entry.pages[body.pageId] = {
                pageId: body.pageId,
                lastModified: now,
                strokes: Array.isArray(incoming.strokes) ? clone(incoming.strokes) : [],
                shapes: Array.isArray(incoming.shapes) ? clone(incoming.shapes) : [],
                texts: Array.isArray(incoming.texts) ? clone(incoming.texts) : [],
                images: Array.isArray(incoming.images) ? clone(incoming.images) : [],
                stickers: Array.isArray(incoming.stickers) ? clone(incoming.stickers) : [],
                labItems: Array.isArray(incoming.labItems) ? clone(incoming.labItems) : [],
                backgroundAsset: incoming.backgroundAsset !== undefined ? incoming.backgroundAsset : (prev.backgroundAsset || null)
            };
            const pMeta = (entry.meta.pages || []).find(p => p.id === body.pageId);
            if (pMeta) {
                pMeta.lastModified = now;
                if (incoming.paperColor !== undefined) pMeta.paperColor = incoming.paperColor;
                if (incoming.paperTemplate !== undefined) pMeta.paperTemplate = incoming.paperTemplate;
                if (incoming.backgroundAsset !== undefined) pMeta.backgroundAsset = incoming.backgroundAsset;
            }
            entry.meta.lastModified = now;
            saveStaticDemoStore(store);
            return { ok: true, pageId: body.pageId, lastModified: now, notebookTs: now, _httpStatus: 200 };
        }

        if (action === 'upload_asset' && payload instanceof FormData) {
            const file = payload.get('file');
            if (!file) return { ok: false, error: 'Keine Datei übergeben.', _httpStatus: 400 };
            const dataUrl = await blobToDataUrl(file);
            return {
                ok: true,
                url: dataUrl,
                fileName: file.name || ('demo_' + now + '.png'),
                _httpStatus: 200
            };
        }

        return { ok: false, error: 'Unbekannte Demo-Aktion: ' + action, _httpStatus: 400 };
    }

    async function apiCall(action, payload = null, method = 'POST') {
        if (isStaticDemoMode) {
            return await handleStaticDemoApiCall(action, payload);
        }

        let url = 'api.php?action=' + encodeURIComponent(action);
        const options = {
            method,
            credentials: 'same-origin',
            headers: {}
        };
        if (method === 'GET' && payload && typeof payload === 'object') {
            for (const [k, v] of Object.entries(payload)) {
                if (v !== undefined && v !== null) {
                    url += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(String(v));
                }
            }
        } else if (method === 'POST' && payload !== null && !(payload instanceof FormData)) {
            options.headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify({ action, ...payload });
        } else if (payload instanceof FormData) {
            options.body = payload;
        }
        const response = await fetch(url, options);
        const rawText = await response.text();
        let data = null;
        try {
            data = JSON.parse(rawText);
        } catch (_) {
            // Statischer Host ohne PHP (z. B. GitHub Pages / statischer Preview-Server):
            // api.php wird als Quelltext ausgeliefert oder mit 405 abgewiesen -> Demo-Modus aktivieren
            if (response.status === 405 || rawText.trim().startsWith('<?php')) {
                isStaticDemoMode = true;
                console.info('WebNotes: Kein PHP-Backend erkannt – wechsle in lokalen Demo-Modus (Browser-Speicher).');
                return await handleStaticDemoApiCall(action, payload);
            }
            data = { ok: false, error: 'Ungültige Server-Antwort' };
        }
        data._httpStatus = response.status;
        return data;
    }

    // =========================================================================
    // 3b. INDEXEDDB OFFLINE-CACHE (OHNE 5-MB-LOCALSTORAGE-LIMIT)
    // =========================================================================
    const NotebookCacheDB = (() => {
        const DB_NAME = 'webnotes_offline_cache_v1';
        const STORE_NAME = 'notebooks';
        let _dbPromise = null;

        function openDB() {
            if (_dbPromise) return _dbPromise;
            if (typeof indexedDB === 'undefined') {
                return Promise.resolve(null);
            }
            _dbPromise = new Promise((resolve) => {
                try {
                    const req = indexedDB.open(DB_NAME, 1);
                    req.onupgradeneeded = () => {
                        const db = req.result;
                        if (!db.objectStoreNames.contains(STORE_NAME)) {
                            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                        }
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => {
                        _dbPromise = null;
                        resolve(null);
                    };
                } catch (_) {
                    _dbPromise = null;
                    resolve(null);
                }
            });
            return _dbPromise;
        }

        function readLegacyLocalStorage(notebookId) {
            try {
                const raw = localStorage.getItem('webnotes_nb_' + notebookId);
                return raw ? JSON.parse(raw) : null;
            } catch (_) {
                return null;
            }
        }

        async function getNotebook(notebookId) {
            if (!notebookId) return null;
            const db = await openDB();
            if (db) {
                const fromIdb = await new Promise((resolve) => {
                    try {
                        const tx = db.transaction(STORE_NAME, 'readonly');
                        const req = tx.objectStore(STORE_NAME).get(notebookId);
                        req.onsuccess = () => resolve(req.result || null);
                        req.onerror = () => resolve(null);
                    } catch (_) {
                        resolve(null);
                    }
                });
                if (fromIdb && fromIdb.meta) {
                    return { meta: fromIdb.meta, pages: fromIdb.pages || {} };
                }
            }
            return readLegacyLocalStorage(notebookId);
        }

        async function saveNotebook(notebookId, meta, pages) {
            if (!notebookId || !meta) return false;
            const db = await openDB();
            if (db) {
                const ok = await new Promise((resolve) => {
                    try {
                        const tx = db.transaction(STORE_NAME, 'readwrite');
                        tx.objectStore(STORE_NAME).put({
                            id: notebookId,
                            meta,
                            pages: pages || {},
                            updatedAt: Date.now()
                        });
                        tx.oncomplete = () => resolve(true);
                        tx.onerror = () => resolve(false);
                        tx.onabort = () => resolve(false);
                    } catch (_) {
                        resolve(false);
                    }
                });
                if (ok) {
                    try { localStorage.removeItem('webnotes_nb_' + notebookId); } catch (_) {}
                    return true;
                }
            }
            // Fallback nur falls IndexedDB nicht verfügbar ist (niemals Fehler werfen)
            try {
                localStorage.setItem('webnotes_nb_' + notebookId, JSON.stringify({
                    meta,
                    pages: pages || {}
                }));
                return true;
            } catch (_) {
                return false;
            }
        }

        async function deleteNotebook(notebookId) {
            if (!notebookId) return;
            try { localStorage.removeItem('webnotes_nb_' + notebookId); } catch (_) {}
            const db = await openDB();
            if (!db) return;
            await new Promise((resolve) => {
                try {
                    const tx = db.transaction(STORE_NAME, 'readwrite');
                    tx.objectStore(STORE_NAME).delete(notebookId);
                    tx.oncomplete = () => resolve();
                    tx.onerror = () => resolve();
                    tx.onabort = () => resolve();
                } catch (_) {
                    resolve();
                }
            });
        }

        async function migrateLegacyLocalStorage() {
            const db = await openDB();
            if (!db) return;
            try {
                const legacyKeys = [];
                for (let i = 0; i < localStorage.length; i++) {
                    const k = localStorage.key(i);
                    if (k && k.startsWith('webnotes_nb_')) {
                        legacyKeys.push(k);
                    }
                }
                for (const key of legacyKeys) {
                    const nbId = key.slice('webnotes_nb_'.length);
                    try {
                        const raw = localStorage.getItem(key);
                        if (raw) {
                            const parsed = JSON.parse(raw);
                            if (parsed && parsed.meta) {
                                await saveNotebook(nbId, parsed.meta, parsed.pages || {});
                                continue;
                            }
                        }
                        localStorage.removeItem(key);
                    } catch (_) {
                        try { localStorage.removeItem(key); } catch (__) {}
                    }
                }
            } catch (_) {}
        }

        return {
            getNotebook,
            saveNotebook,
            deleteNotebook,
            migrateLegacyLocalStorage
        };
    })();

    async function checkAuthAndBoot() {
        AppState.authenticated = true;
        NotebookCacheDB.migrateLegacyLocalStorage();
        await loadDashboard();
    }

    function loadCachedDashboardFallback() {
        const cached = localStorage.getItem('webnotes_dashboard_cache');
        if (cached) {
            try {
                const parsed = JSON.parse(cached);
                AppState.folders = parsed.folders || [];
                AppState.notebooks = parsed.notebooks || [];
                renderDashboard();
                return;
            } catch (_) {}
        }
    }

    async function loadDashboard() {
        try {
            const res = await apiCall('dashboard', null, 'GET');
            if (res.ok) {
                AppState.folders = res.folders || [];
                AppState.notebooks = res.notebooks || [];
                try {
                    localStorage.setItem('webnotes_dashboard_cache', JSON.stringify({
                        folders: AppState.folders,
                        notebooks: AppState.notebooks
                    }));
                } catch (storageErr) {
                    console.warn('Dashboard-Cache konnte nicht in localStorage gespeichert werden:', storageErr);
                }
                setSyncStatus('saved', 'Gespeichert ✓');
                renderDashboard();
            }
        } catch (e) {
            setSyncStatus('offline', 'Offline-Puffer!');
            loadCachedDashboardFallback();
        }
    }

    function setSyncStatus(state, text) {
        const badges = [
            document.getElementById('editor-sync-badge'),
            document.getElementById('dash-sync-badge')
        ];
        badges.forEach(badge => {
            if (!badge) return;
            badge.className = 'sync-badge status-' + state;
            const txt = badge.querySelector('.sync-text');
            if (txt) txt.textContent = (isStaticDemoMode && state === 'saved') ? 'Demo (Lokal) ✓' : text;
        });
    }

    // =========================================================================
    // 4. DASHBOARD: ORDNER & HEFTE ANLEGEN, SORTIEREN, ÖFFNEN
    // =========================================================================
    function renderDashboard() {
        renderFolderList();
        renderNotebooksGrid();
        populateFolderSelects();
    }

    function renderFolderList() {
        DOM.folderList.innerHTML = '';

        // "Alle Hefte" Eintrag
        const totalCount = AppState.notebooks.length;
        const allLi = document.createElement('li');
        allLi.className = 'folder-item' + (AppState.selectedFolderId === 'all' ? ' active' : '');
        allLi.innerHTML = `
            <div class="folder-item-left">
                <span class="folder-icon-dot" style="background: #2b579a;"></span>
                <span class="folder-name-text">Alle Hefte</span>
            </div>
            <div class="folder-item-actions">
                <span class="folder-count-pill">${totalCount}</span>
            </div>
        `;
        allLi.addEventListener('click', () => {
            AppState.selectedFolderId = 'all';
            renderDashboard();
        });
        DOM.folderList.appendChild(allLi);

        // Benutzerdefinierte Ordner
        AppState.folders.forEach(folder => {
            const count = AppState.notebooks.filter(n => n.folderId === folder.id).length;
            const li = document.createElement('li');
            li.className = 'folder-item' + (AppState.selectedFolderId === folder.id ? ' active' : '');
            li.innerHTML = `
                <div class="folder-item-left">
                    <span class="folder-icon-dot" style="background: ${escapeHtml(folder.color || '#6ea864')};"></span>
                    <span class="folder-name-text">${escapeHtml(folder.name)}</span>
                </div>
                <div class="folder-item-actions">
                    <button type="button" class="folder-edit-btn" title="Ordner umbenennen / Farbe ändern">✎</button>
                    <span class="folder-count-pill">${count}</span>
                </div>
            `;
            li.addEventListener('click', (e) => {
                if (e.target.closest('.folder-edit-btn')) {
                    e.stopPropagation();
                    openFolderModal(folder);
                    return;
                }
                AppState.selectedFolderId = folder.id;
                renderDashboard();
            });
            DOM.folderList.appendChild(li);
        });
    }

    function renderNotebooksGrid() {
        DOM.notebooksGrid.innerHTML = '';

        // Aktuellen Ordnertitel setzen
        if (AppState.selectedFolderId === 'all') {
            DOM.currentFolderTitle.textContent = 'Alle Hefte';
        } else {
            const fld = AppState.folders.find(f => f.id === AppState.selectedFolderId);
            DOM.currentFolderTitle.textContent = fld ? fld.name : 'Ordner';
        }

        // Filtern & Sortieren
        let list = AppState.notebooks.slice();
        if (AppState.selectedFolderId !== 'all') {
            list = list.filter(n => n.folderId === AppState.selectedFolderId);
        }
        if (AppState.searchQuery.trim() !== '') {
            const q = AppState.searchQuery.trim().toLowerCase();
            list = list.filter(n => (n.title || '').toLowerCase().includes(q));
        }

        if (AppState.sortOrder === 'title_asc') {
            list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'de'));
        } else if (AppState.sortOrder === 'created_desc') {
            list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        } else {
            list.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
        }

        DOM.currentFolderCount.textContent = `${list.length} ${list.length === 1 ? 'Heft' : 'Hefte'}`;

        // 1. "+ Neues Heft"-Starter-Karte
        const addCard = document.createElement('div');
        addCard.className = 'notebook-card new-notebook-card';
        addCard.innerHTML = `
            <div class="notebook-cover-box">
                <svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="12" y1="5" x2="12" y2="19"></line>
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                </svg>
                <span style="font-weight:700; font-size:0.92rem;">Neues Heft</span>
            </div>
            <div class="notebook-meta-below">
                <div class="notebook-meta-title">Heft erstellen...</div>
                <div class="notebook-meta-sub"><span>Vorlage &amp; Cover wählen</span></div>
            </div>
        `;
        addCard.addEventListener('click', () => openNewNotebookModal());
        DOM.notebooksGrid.appendChild(addCard);

        // 2. Vorhandene Hefte rendern
        list.forEach(nb => {
            const cov = nb.coverStyle || {};
            const bgColor = cov.bgColor || '#88b378';
            const spineColor = cov.spineColor || '#a3c995';
            const coverImage = cov.coverImage || COVER_IMAGE_PRESETS['cover_' + (cov.preset || '')] || null;
            const hasTopLabel = coverImage && (cov.pattern || 'school_label') === 'school_label';
            const dateStr = nb.lastModified ? new Date(nb.lastModified).toLocaleDateString('de-DE') : '';

            const card = document.createElement('div');
            card.className = 'notebook-card';
            const boxClass = coverImage
                ? `notebook-cover-box has-cover-image${hasTopLabel ? ' has-top-label' : ''}`
                : 'notebook-cover-box';
            const boxStyle = coverImage
                ? `background-color: ${escapeHtml(bgColor)}; background-image: url('${escapeHtml(coverImage)}');`
                : `background: ${escapeHtml(bgColor)};`;
            const spineHtml = coverImage
                ? ''
                : `<div class="notebook-cover-spine" style="background: ${escapeHtml(spineColor)};"></div>`;
            const labelSubParts = [];
            if (cov.subject) labelSubParts.push(escapeHtml(cov.subject));
            if (cov.className) labelSubParts.push('Kl. ' + escapeHtml(cov.className));
            const labelSubText = labelSubParts.length > 0
                ? labelSubParts.join(' · ')
                : `${nb.pageCount || 1} Seiten`;
            card.innerHTML = `
                <div class="${boxClass}" style="${boxStyle}">
                    ${spineHtml}
                    <div class="notebook-cover-body">
                        <div class="notebook-cover-label">
                            <div class="notebook-cover-label-title">${escapeHtml(nb.title || 'Heft')}</div>
                            <div class="notebook-cover-label-sub">${labelSubText}</div>
                        </div>
                    </div>
                    <button type="button" class="notebook-card-menu-btn" title="Heft-Aktionen (Duplizieren / Verschieben / Löschen)">⋯</button>
                </div>
                <div class="notebook-meta-below">
                    <div class="notebook-meta-title" title="${escapeHtml(nb.title)}">${escapeHtml(nb.title)}</div>
                    <div class="notebook-meta-sub">
                        <span>${nb.pageCount || 1} S.</span>
                        <span>${dateStr}</span>
                    </div>
                </div>
            `;

            card.addEventListener('click', (e) => {
                if (e.target.closest('.notebook-card-menu-btn')) {
                    e.stopPropagation();
                    handleNotebookCardMenu(nb);
                    return;
                }
                openNotebook(nb.id);
            });

            DOM.notebooksGrid.appendChild(card);
        });
    }

    function populateFolderSelects() {
        const select = document.getElementById('nb-input-folder');
        if (!select) return;
        select.innerHTML = '';
        AppState.folders.forEach(f => {
            const opt = document.createElement('option');
            opt.value = f.id;
            opt.textContent = f.name;
            if (AppState.selectedFolderId === f.id) opt.selected = true;
            select.appendChild(opt);
        });
    }

    function openFolderModal(folder = null) {
        const modal = document.getElementById('folder-modal');
        const titleEl = document.getElementById('folder-modal-title');
        const idInput = document.getElementById('folder-edit-id');
        const nameInput = document.getElementById('folder-input-name');
        const delBtn = document.getElementById('btn-delete-folder');
        const colorBtns = document.querySelectorAll('#folder-color-picker .color-swatch');

        if (folder) {
            titleEl.textContent = 'Ordner bearbeiten';
            idInput.value = folder.id;
            nameInput.value = folder.name;
            delBtn.classList.remove('hidden');
            colorBtns.forEach(b => b.classList.toggle('active', b.dataset.folderColor === folder.color));
        } else {
            titleEl.textContent = 'Neuen Ordner anlegen';
            idInput.value = '';
            nameInput.value = '';
            delBtn.classList.add('hidden');
            colorBtns.forEach((b, i) => b.classList.toggle('active', i === 0));
        }

        modal.classList.remove('hidden');
        nameInput.focus();
    }

    function openNewNotebookModal() {
        populateFolderSelects();
        const modal = document.getElementById('notebook-modal');
        const titleInput = document.getElementById('nb-input-title');
        titleInput.value = '';
        modal.classList.remove('hidden');
        titleInput.focus();
    }

    let activeMenuNotebook = null;

    function handleNotebookCardMenu(nb) {
        activeMenuNotebook = nb;
        const modal = document.getElementById('notebook-actions-modal');
        const titleEl = document.getElementById('nb-actions-title');
        const renameInput = document.getElementById('nb-actions-rename-input');
        const folderSelect = document.getElementById('nb-actions-folder-select');

        titleEl.textContent = `Heft „${nb.title}“`;
        renameInput.value = nb.title || '';

        folderSelect.innerHTML = '';
        AppState.folders.forEach(f => {
            const opt = document.createElement('option');
            opt.value = f.id;
            opt.textContent = f.name;
            if (nb.folderId === f.id) opt.selected = true;
            folderSelect.appendChild(opt);
        });

        modal.classList.remove('hidden');
    }

    // =========================================================================
    // 5. HEFT ÖFFNEN, SEITEN-NAVIGATION & PAPIER-/COVER-GENERATOR
    // =========================================================================
    async function openNotebook(notebookId, pageIndex = 0) {
        setSyncStatus('saving', 'Lädt Heft...');
        const cachedNotebook = await NotebookCacheDB.getNotebook(notebookId);
        let loadedFromServer = false;
        try {
            // Nur Metadaten laden (skaliert auch bei sehr großen Heften mit vielen Seiten);
            // einzelne Seiten werden bei Bedarf nachgeladen und in IndexedDB gecacht.
            const res = await apiCall('get_notebook', { notebookId }, 'GET');
            if (res.ok && res.meta) {
                AppState.currentNotebook = res.meta;
                const hydratedPages = {};
                const cachedPages = (cachedNotebook && cachedNotebook.pages) ? cachedNotebook.pages : {};
                (res.meta.pages || []).forEach(pMeta => {
                    const cp = cachedPages[pMeta.id];
                    if (cp && (Number(cp.lastModified) || 0) >= (Number(pMeta.lastModified) || 0)) {
                        hydratedPages[pMeta.id] = cp;
                    }
                });
                AppState.pagesCache = hydratedPages;
                loadedFromServer = true;
                NotebookCacheDB.saveNotebook(notebookId, AppState.currentNotebook, AppState.pagesCache);
                setSyncStatus('saved', 'Gespeichert ✓');
            } else {
                throw new Error(res.error || 'Heft konnte nicht geladen werden');
            }
        } catch (err) {
            // Offline-Fallback aus IndexedDB (bzw. Legacy-localStorage)
            if (cachedNotebook && cachedNotebook.meta) {
                AppState.currentNotebook = cachedNotebook.meta;
                AppState.pagesCache = cachedNotebook.pages || {};
                setSyncStatus('offline', 'Offline-Puffer!');
            } else {
                console.error('Heft konnte nicht geladen werden:', err);
                alert('Heft konnte nicht geladen werden.');
                return;
            }
        }

        DOM.dashboardView.classList.add('hidden');
        DOM.editorView.classList.remove('hidden');
        DOM.notebookTitleInput.value = AppState.currentNotebook.title || 'Heft';

        AppState.currentPageIndex = Math.max(0, Math.min(pageIndex, AppState.currentNotebook.pages.length - 1));
        clearLassoSelection();
        clearObjectSelection();
        commitInlineTextIfActive();

        rebuildPagesStack(true);
        fitPageToViewport(true);
        await selectPage(AppState.currentPageIndex, { scrollToPage: true });
        if (loadedFromServer) {
            NotebookCacheDB.saveNotebook(notebookId, AppState.currentNotebook, AppState.pagesCache);
        }
        renderSidebarThumbnails();
    }

    // =========================================================================
    // DURCHGÄNGIGER SEITEN-STACK & LAZY-PREVIEW-RENDERING
    // =========================================================================
    let _pagesStackSignature = '';
    const _previewRenderedPages = new Set();
    const _pageFetchPromises = new Map();
    let _selectPageSeq = 0;
    let _scrollSyncRaf = null;
    let _scrollbarDragState = null;

    function getPageCount() {
        return (AppState.currentNotebook && Array.isArray(AppState.currentNotebook.pages))
            ? AppState.currentNotebook.pages.length
            : 1;
    }

    function getPageTop(index) {
        return Math.max(0, index) * PAGE_STRIDE;
    }

    function getTotalDocumentHeight() {
        const count = getPageCount();
        return Math.max(PAGE_HEIGHT, count * PAGE_HEIGHT + Math.max(0, count - 1) * PAGE_GAP);
    }

    function getPagesSignature() {
        if (!AppState.currentNotebook || !Array.isArray(AppState.currentNotebook.pages)) return '';
        return AppState.currentNotebook.id + ':' + AppState.currentNotebook.pages.map(p => p.id).join(',');
    }

    function positionActiveSheetContainer(index) {
        if (!DOM.sheetContainer) return;
        DOM.sheetContainer.style.top = getPageTop(index) + 'px';
        cachedCanvasRect = null;
    }

    function rebuildPagesStack(force = false) {
        if (!DOM.pagesStack || !DOM.pagesPreviewLayer || !AppState.currentNotebook) return;
        const sig = getPagesSignature();
        if (!force && sig === _pagesStackSignature) {
            DOM.pagesStack.style.height = getTotalDocumentHeight() + 'px';
            positionActiveSheetContainer(AppState.currentPageIndex);
            updateCanvasScrollbar();
            return;
        }
        _pagesStackSignature = sig;
        _previewRenderedPages.clear();

        const pages = AppState.currentNotebook.pages || [];
        DOM.pagesStack.style.height = getTotalDocumentHeight() + 'px';
        DOM.pagesPreviewLayer.innerHTML = '';

        const frag = document.createDocumentFragment();
        const prevW = Math.round(PAGE_WIDTH * PREVIEW_SCALE);
        const prevH = Math.round(PAGE_HEIGHT * PREVIEW_SCALE);

        pages.forEach((pMeta, idx) => {
            const slot = document.createElement('div');
            slot.className = 'page-preview-slot';
            slot.dataset.pageIndex = String(idx);
            slot.dataset.pageId = pMeta.id;
            slot.style.top = getPageTop(idx) + 'px';
            slot.style.background = pMeta.paperColor || '#fbf8ee';

            const canvas = document.createElement('canvas');
            canvas.className = 'page-preview-canvas';
            canvas.width = prevW;
            canvas.height = prevH;
            slot.appendChild(canvas);

            const num = document.createElement('span');
            num.className = 'page-slot-number';
            num.textContent = String(idx + 1);
            slot.appendChild(num);

            frag.appendChild(slot);
        });

        DOM.pagesPreviewLayer.appendChild(frag);
        positionActiveSheetContainer(AppState.currentPageIndex);
        updateCanvasScrollbar();
        syncVisiblePreviewPages();
    }

    let _cacheSaveTimer = null;
    function scheduleNotebookCacheSave() {
        if (!AppState.currentNotebook) return;
        const nbId = AppState.currentNotebook.id;
        if (_cacheSaveTimer) clearTimeout(_cacheSaveTimer);
        _cacheSaveTimer = setTimeout(() => {
            _cacheSaveTimer = null;
            if (AppState.currentNotebook && AppState.currentNotebook.id === nbId) {
                NotebookCacheDB.saveNotebook(nbId, AppState.currentNotebook, AppState.pagesCache);
            }
        }, 400);
    }

    async function ensurePageDataLoaded(pageMeta) {
        if (!pageMeta || !AppState.currentNotebook) return null;
        if (AppState.pagesCache[pageMeta.id]) return AppState.pagesCache[pageMeta.id];
        if (_pageFetchPromises.has(pageMeta.id)) {
            return _pageFetchPromises.get(pageMeta.id);
        }
        const expectedNbId = AppState.currentNotebook.id;
        const p = (async () => {
            try {
                const res = await apiCall('get_page', {
                    notebookId: expectedNbId,
                    pageId: pageMeta.id
                }, 'GET');
                if (res.ok && res.page && AppState.currentNotebook && AppState.currentNotebook.id === expectedNbId) {
                    AppState.pagesCache[pageMeta.id] = res.page;
                    scheduleNotebookCacheSave();
                }
            } catch (_) {}
            return AppState.pagesCache[pageMeta.id] || null;
        })().finally(() => {
            _pageFetchPromises.delete(pageMeta.id);
        });
        _pageFetchPromises.set(pageMeta.id, p);
        return p;
    }

    function snapshotActivePageToPreview(pageIndex) {
        if (!DOM.pagesPreviewLayer || !DOM.bgCanvas || !DOM.mainCanvas || !AppState.currentNotebook) return;
        const pMeta = AppState.currentNotebook.pages[pageIndex];
        if (!pMeta) return;
        const slot = DOM.pagesPreviewLayer.querySelector(`.page-preview-slot[data-page-index="${pageIndex}"]`);
        if (!slot) return;
        const canvas = slot.querySelector('.page-preview-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(DOM.bgCanvas, 0, 0, canvas.width, canvas.height);
        ctx.drawImage(DOM.mainCanvas, 0, 0, canvas.width, canvas.height);
        _previewRenderedPages.add(pMeta.id);
    }

    async function renderPreviewSlot(pageIndex, force = false) {
        if (!DOM.pagesPreviewLayer || !AppState.currentNotebook) return;
        const pMeta = AppState.currentNotebook.pages[pageIndex];
        if (!pMeta) return;
        if (!force && _previewRenderedPages.has(pMeta.id)) return;
        const slot = DOM.pagesPreviewLayer.querySelector(`.page-preview-slot[data-page-index="${pageIndex}"]`);
        if (!slot) return;
        const canvas = slot.querySelector('.page-preview-canvas');
        if (!canvas) return;

        _previewRenderedPages.add(pMeta.id);
        const pData = await ensurePageDataLoaded(pMeta);
        // Falls das Heft inzwischen gewechselt wurde, abbrechen
        if (!AppState.currentNotebook || AppState.currentNotebook.pages[pageIndex]?.id !== pMeta.id) return;

        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        await renderPageBackgroundToContext(ctx, canvas.width, canvas.height, pMeta, AppState.currentNotebook);
        if (pData) {
            await renderPageObjectsToContext(ctx, canvas.width, canvas.height, pData);
        }
    }

    function getVisiblePageRange() {
        const count = getPageCount();
        if (!DOM.canvasViewport) return { first: 0, last: Math.min(1, count - 1), center: AppState.currentPageIndex };
        const vh = DOM.canvasViewport.clientHeight || window.innerHeight - 110;
        const zoom = Math.max(0.1, AppState.viewZoom);
        const topDocY = (-AppState.viewPanY) / zoom - 24;
        const bottomDocY = (vh - AppState.viewPanY) / zoom - 24;
        const midDocY = (topDocY + bottomDocY) * 0.5;

        const first = Math.max(0, Math.floor(topDocY / PAGE_STRIDE));
        const last = Math.min(count - 1, Math.floor(Math.max(0, bottomDocY) / PAGE_STRIDE));
        const center = Math.max(0, Math.min(count - 1, Math.floor((midDocY + PAGE_GAP * 0.5) / PAGE_STRIDE)));
        return { first, last, center };
    }

    function syncVisiblePreviewPages() {
        if (!AppState.currentNotebook || !DOM.pagesPreviewLayer) return;
        const count = getPageCount();
        const { first, last } = getVisiblePageRange();
        const from = Math.max(0, first - 1);
        const to = Math.min(count - 1, last + 1);
        for (let i = from; i <= to; i++) {
            if (i === AppState.currentPageIndex) continue;
            renderPreviewSlot(i, false);
        }
    }

    function syncActivePageFromScroll() {
        if (!AppState.currentNotebook) return;
        if (AppState.isPenDrawing || AppState.editingTextObj || AppState.lassoSelection || AppState.selectedObject) {
            return;
        }
        const { center } = getVisiblePageRange();
        if (center !== AppState.currentPageIndex) {
            selectPage(center, { scrollToPage: false });
        }
    }

    function scheduleScrollSync() {
        if (_scrollSyncRaf !== null) return;
        _scrollSyncRaf = requestAnimationFrame(() => {
            _scrollSyncRaf = null;
            syncVisiblePreviewPages();
            syncActivePageFromScroll();
        });
    }

    function getPageIndexAtClientY(clientY) {
        if (!DOM.pagesStack || !AppState.currentNotebook) return AppState.currentPageIndex;
        const rect = DOM.pagesStack.getBoundingClientRect();
        if (rect.height <= 0) return AppState.currentPageIndex;
        const docY = (clientY - rect.top) / Math.max(0.1, AppState.viewZoom);
        const idx = Math.floor((docY + PAGE_GAP * 0.5) / PAGE_STRIDE);
        return Math.max(0, Math.min(getPageCount() - 1, idx));
    }

    function ensurePageActiveAtClientY(clientY) {
        if (!AppState.currentNotebook) return;
        const hitIdx = getPageIndexAtClientY(clientY);
        if (hitIdx === AppState.currentPageIndex) return;
        // Sofort synchron umschalten, damit ein Stift- oder Maus-Ansatz direkt auf der getroffenen Seite landet
        commitInlineTextIfActive();
        clearLassoSelection();
        clearObjectSelection();
        flushPendingPageSave();
        snapshotActivePageToPreview(AppState.currentPageIndex);
        AppState.currentPageIndex = hitIdx;
        positionActiveSheetContainer(hitIdx);
        updatePageIndicator();
        highlightActiveThumbnail();
        updateUndoRedoButtons();
        const pageMeta = getCurrentPageMeta();
        if (pageMeta && AppState.pagesCache[pageMeta.id]) {
            renderCurrentPageFull();
        } else {
            selectPage(hitIdx, { scrollToPage: false });
        }
    }

    function scrollToPage(index, align = 'top') {
        const count = getPageCount();
        const clamped = Math.max(0, Math.min(index, count - 1));
        const pageTop = getPageTop(clamped);
        if (align === 'center') {
            const vh = DOM.canvasViewport.clientHeight || window.innerHeight - 110;
            AppState.viewPanY = (vh - PAGE_HEIGHT * AppState.viewZoom) / 2 - (24 + pageTop) * AppState.viewZoom;
        } else {
            AppState.viewPanY = -pageTop * AppState.viewZoom;
        }
        applyViewportTransform();
    }

    function getCurrentPageMeta() {
        if (!AppState.currentNotebook || !AppState.currentNotebook.pages) return null;
        return AppState.currentNotebook.pages[AppState.currentPageIndex] || null;
    }

    function getCurrentPageData() {
        const meta = getCurrentPageMeta();
        if (!meta) return null;
        if (!AppState.pagesCache[meta.id]) {
            AppState.pagesCache[meta.id] = {
                pageId: meta.id,
                lastModified: Date.now(),
                strokes: [],
                shapes: [],
                texts: [],
                images: [],
                stickers: [],
                backgroundAsset: meta.backgroundAsset || null
            };
        }
        return AppState.pagesCache[meta.id];
    }

    async function selectPage(index, options = {}) {
        if (!AppState.currentNotebook || index < 0 || index >= AppState.currentNotebook.pages.length) return;
        const shouldScroll = options.scrollToPage !== false;
        const prevIndex = AppState.currentPageIndex;
        const seq = ++_selectPageSeq;

        commitInlineTextIfActive();
        clearLassoSelection();
        clearObjectSelection();

        // Falls aktuelle Seite ungespeicherte Änderungen hat, vor Seitenwechsel im Hintergrund sichern
        flushPendingPageSave();

        if (prevIndex !== index) {
            snapshotActivePageToPreview(prevIndex);
        }

        AppState.currentPageIndex = index;
        positionActiveSheetContainer(index);

        if (shouldScroll) {
            scrollToPage(index, options.align || 'top');
        }

        const pageMeta = getCurrentPageMeta();
        await ensurePageDataLoaded(pageMeta);

        if (seq !== _selectPageSeq) return;

        updatePageIndicator();
        await renderCurrentPageFull();
        if (seq !== _selectPageSeq) return;
        snapshotActivePageToPreview(index);
        highlightActiveThumbnail();
        updateUndoRedoButtons();
        updateCanvasScrollbar();
        syncVisiblePreviewPages();
    }

    function updatePageIndicator() {
        const total = AppState.currentNotebook ? AppState.currentNotebook.pages.length : 1;
        const curr = AppState.currentPageIndex + 1;
        DOM.pageIndicatorText.textContent = `Seite ${curr} von ${total}`;
    }

    const COVER_IMAGE_PRESETS = {
        cover_star_geometric: 'covers/cover_minimal_geometric.jpg',
        cover_star_dark_glass: 'covers/cover_dark_glass.jpg',
        cover_star_organic: 'covers/cover_organic_editorial.jpg',
        cover_star_organic_orange: 'covers/cover_organic_orange.jpg',
        cover_star_organic_blue: 'covers/cover_organic_blue.jpg',
        cover_star_organic_red: 'covers/cover_organic_red.jpg',
        cover_star_organic_magenta: 'covers/cover_organic_magenta.jpg'
    };
    const _coverImageCache = new Map();

    function loadCoverImage(src) {
        if (!src) return Promise.resolve(null);
        if (_coverImageCache.has(src)) return _coverImageCache.get(src);
        const promise = new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = src;
        });
        _coverImageCache.set(src, promise);
        return promise;
    }

    function drawTopSubjectClassLabel(ctx, cov) {
        const lblW = 760;
        const lblH = 176;
        const lblX = (PAGE_WIDTH - lblW) / 2;
        const lblY = 64;

        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 6;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        drawRoundedRectPath(ctx, lblX, lblY, lblW, lblH, 18);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
        ctx.lineWidth = 2;
        drawRoundedRectPath(ctx, lblX, lblY, lblW, lblH, 18);
        ctx.stroke();

        // Vertikale Trennlinie zwischen Fach (links, ~68%) und Klasse (rechts, ~32%)
        const splitX = lblX + 510;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(splitX, lblY + 22);
        ctx.lineTo(splitX, lblY + lblH - 22);
        ctx.stroke();

        // Mikro-Labels "FACH" und "KLASSE"
        ctx.fillStyle = '#64748b';
        ctx.font = '700 18px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText('FACH', lblX + 28, lblY + 22);
        ctx.fillText('KLASSE', splitX + 24, lblY + 22);

        // Schreiblinien
        const lineY = lblY + 132;
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lblX + 28, lineY);
        ctx.lineTo(splitX - 24, lineY);
        ctx.moveTo(splitX + 24, lineY);
        ctx.lineTo(lblX + lblW - 28, lineY);
        ctx.stroke();

        // Optional vorausgefüllte Werte für Fach und Klasse
        ctx.fillStyle = '#0f172a';
        ctx.font = '700 40px system-ui, -apple-system, sans-serif';
        ctx.textBaseline = 'bottom';
        if (cov.subject) {
            ctx.fillText(String(cov.subject), lblX + 28, lineY - 8, splitX - lblX - 56);
        }
        if (cov.className) {
            ctx.fillText(String(cov.className), splitX + 24, lineY - 8, lblX + lblW - splitX - 52);
        }
    }

    // Prozeduraler Vektor-Generator für Papierfarbe, Lineaturen & Heft-Cover
    // (Wird sowohl auf #bg-canvas als auch im 300-DPI PDF-Export und in den Thumbnails genutzt!)
    async function renderPageBackgroundToContext(ctx, width, height, pageMeta, notebookMeta) {
        ctx.save();
        const scaleX = width / PAGE_WIDTH;
        const scaleY = height / PAGE_HEIGHT;
        ctx.scale(scaleX, scaleY);

        const tpl = pageMeta.paperTemplate || 'grid_5mm';
        const paperColor = pageMeta.paperColor || '#fbf8ee';

        // 1. Prüfe ob es ein Heft-Cover ist
        if (pageMeta.isCover || tpl.startsWith('cover_')) {
            const cov = (notebookMeta && notebookMeta.coverStyle) ? notebookMeta.coverStyle : {};
            const pattern = cov.pattern || 'school_label';
            const coverImageSrc = COVER_IMAGE_PRESETS[tpl] || (pageMeta.isCover ? cov.coverImage : null);
            if (coverImageSrc) {
                const coverImg = await loadCoverImage(coverImageSrc);
                if (coverImg && coverImg.naturalWidth > 0 && coverImg.naturalHeight > 0) {
                    const ratio = Math.max(PAGE_WIDTH / coverImg.naturalWidth, PAGE_HEIGHT / coverImg.naturalHeight);
                    const drawW = coverImg.naturalWidth * ratio;
                    const drawH = coverImg.naturalHeight * ratio;
                    const drawX = (PAGE_WIDTH - drawW) / 2;
                    const drawY = (PAGE_HEIGHT - drawH) / 2;
                    ctx.drawImage(coverImg, drawX, drawY, drawW, drawH);
                    if (pattern === 'school_label') {
                        drawTopSubjectClassLabel(ctx, cov);
                    }
                    ctx.restore();
                    return;
                }
            }
            let bg = cov.bgColor || '#88b378';
            let spine = cov.spineColor || '#a3c995';
            if (tpl === 'cover_ocean') { bg = '#2b579a'; spine = '#4a78c2'; }
            if (tpl === 'cover_terracotta') { bg = '#c25e42'; spine = '#db8269'; }
            if (tpl === 'cover_anthracite') { bg = '#334155'; spine = '#475569'; }
            if (tpl === 'cover_sage') { bg = '#88b378'; spine = '#a3c995'; }

            // Cover-Grundfläche
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

            // Heller Buchrücken-Streifen links (wie im Referenz-Screenshot "5 NTB")
            const spineWidth = 132;
            ctx.fillStyle = spine;
            ctx.fillRect(0, 0, spineWidth, PAGE_HEIGHT);

            // Dezente Falzlinie
            ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(spineWidth, 0);
            ctx.lineTo(spineWidth, PAGE_HEIGHT);
            ctx.stroke();

            // Optionales MINT-Grid oder Schulheft-Etikett
            if (pattern === 'mint_grid') {
                ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
                ctx.lineWidth = 1;
                const step = 40;
                ctx.beginPath();
                for (let x = spineWidth + step; x < PAGE_WIDTH; x += step) {
                    ctx.moveTo(x, 0);
                    ctx.lineTo(x, PAGE_HEIGHT);
                }
                for (let y = step; y < PAGE_HEIGHT; y += step) {
                    ctx.moveTo(spineWidth, y);
                    ctx.lineTo(PAGE_WIDTH, y);
                }
                ctx.stroke();
            } else if (pattern === 'school_label') {
                // Abgerundetes weißes Etikett-Schild oben mittig
                const lblW = 540;
                const lblH = 210;
                const lblX = spineWidth + (PAGE_WIDTH - spineWidth - lblW) / 2;
                const lblY = 230;
                ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
                drawRoundedRectPath(ctx, lblX, lblY, lblW, lblH, 16);
                ctx.fill();
                ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
                ctx.lineWidth = 2;
                ctx.stroke();

                // Hilfslinien im Etikett
                ctx.strokeStyle = '#cbd5e1';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(lblX + 36, lblY + 115);
                ctx.lineTo(lblX + lblW - 36, lblY + 115);
                ctx.moveTo(lblX + 36, lblY + 165);
                ctx.lineTo(lblX + lblW - 36, lblY + 165);
                ctx.stroke();
            }
            ctx.restore();
            return;
        }

        // 2. Normale Papierseite (Warm-Beige #fbf8ee oder Reinweiß #ffffff)
        ctx.fillStyle = paperColor;
        ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

        // 3. Falls PDF-Hintergrund-Asset auf dieser Seite vorhanden ist, hochauflösend zeichnen
        const bgAssetUrl = pageMeta.backgroundAsset || (AppState.pagesCache[pageMeta.id] && AppState.pagesCache[pageMeta.id].backgroundAsset);
        if (bgAssetUrl) {
            const img = await loadImageAsset(bgAssetUrl);
            if (img) {
                ctx.drawImage(img, 0, 0, PAGE_WIDTH, PAGE_HEIGHT);
            }
        } else {
            // 4. Prozedurale Vektor-Lineatur zeichnen (dezent: 50 % Transparenz für bessere Lesbarkeit)
            ctx.globalAlpha = 0.5;
            const lineColor = paperColor === '#ffffff' ? '#d4dce6' : '#dcd5c4';
            const marginColor = '#e88b84';

            if (tpl === 'grid_5mm') {
                // Exakt 5 mm auf DIN A4 (210 mm -> 42 Kästchen horizontal, 1 cm = 2 Karos)
                ctx.strokeStyle = lineColor;
                ctx.lineWidth = 1;
                ctx.beginPath();
                for (let i = 1; i * GRID_STEP_5MM < PAGE_WIDTH - 0.5; i++) {
                    const x = i * GRID_STEP_5MM;
                    ctx.moveTo(x, 0);
                    ctx.lineTo(x, PAGE_HEIGHT);
                }
                for (let j = 1; j * GRID_STEP_5MM < PAGE_HEIGHT - 0.5; j++) {
                    const y = j * GRID_STEP_5MM;
                    ctx.moveTo(0, y);
                    ctx.lineTo(PAGE_WIDTH, y);
                }
                ctx.stroke();
            } else if (tpl === 'ruled_margin') {
                const rowStep = 42;
                const topMargin = 110;
                ctx.strokeStyle = lineColor;
                ctx.lineWidth = 1.2;
                ctx.beginPath();
                for (let y = topMargin; y < PAGE_HEIGHT - 60; y += rowStep) {
                    ctx.moveTo(0, y);
                    ctx.lineTo(PAGE_WIDTH, y);
                }
                ctx.stroke();

                // Roter Korrekturrand links & rechts
                ctx.strokeStyle = marginColor;
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(118, 0);
                ctx.lineTo(118, PAGE_HEIGHT);
                ctx.stroke();
            } else if (tpl === 'dotted') {
                // Exakt 5 mm Punktraster auf DIN A4 (1 cm = 2 Punkte Abstand)
                ctx.fillStyle = '#b6b0a0';
                for (let i = 1; i * GRID_STEP_5MM < PAGE_WIDTH - 0.5; i++) {
                    const x = i * GRID_STEP_5MM;
                    for (let j = 1; j * GRID_STEP_5MM < PAGE_HEIGHT - 0.5; j++) {
                        const y = j * GRID_STEP_5MM;
                        ctx.beginPath();
                        ctx.arc(x, y, 1.35, 0, Math.PI * 2);
                        ctx.fill();
                    }
                }
            }
        }

        ctx.restore();
    }

    function loadImageAsset(url) {
        return new Promise((resolve) => {
            if (!url) return resolve(null);
            if (AppState.assetImageCache[url] && AppState.assetImageCache[url].complete) {
                return resolve(AppState.assetImageCache[url]);
            }
            const img = new Image();
            img.onload = () => {
                AppState.assetImageCache[url] = img;
                resolve(img);
            };
            img.onerror = () => resolve(null);
            img.src = url;
        });
    }

    // =========================================================================
    // 6. HAUPT-RENDERING DER VEKTOROBJEKTE (PFADE, MULTIPLY-MARKER, FORMEN, TEXTE)
    // =========================================================================
    async function renderPageObjectsToContext(ctx, width, height, pageData) {
        if (!pageData) return;
        ctx.save();
        const scaleX = width / PAGE_WIDTH;
        const scaleY = height / PAGE_HEIGHT;
        ctx.scale(scaleX, scaleY);

        // 1. Eingefügte Bilder (Server-Assets, inkl. Rotation um den Mittelpunkt)
        if (Array.isArray(pageData.images)) {
            for (const imgObj of pageData.images) {
                const cachedImg = imgObj.url ? AppState.assetImageCache[imgObj.url] : null;
                const im = (cachedImg && cachedImg.complete) ? cachedImg : await loadImageAsset(imgObj.url);
                if (im) {
                    if (imgObj.rotation) {
                        const cx = imgObj.x + imgObj.w * 0.5;
                        const cy = imgObj.y + imgObj.h * 0.5;
                        ctx.save();
                        ctx.translate(cx, cy);
                        ctx.rotate(imgObj.rotation);
                        ctx.drawImage(im, -imgObj.w * 0.5, -imgObj.h * 0.5, imgObj.w, imgObj.h);
                        ctx.restore();
                    } else {
                        ctx.drawImage(im, imgObj.x, imgObj.y, imgObj.w, imgObj.h);
                    }
                }
            }
        }

        // 1b. Chemie-Labor-Geräte (Chemix-Stil Vektorgrafiken, unterhalb von Handschrift/Notizen)
        if (Array.isArray(pageData.labItems) && window.WebNotesLab) {
            for (const labObj of pageData.labItems) {
                window.WebNotesLab.drawLabObject(ctx, labObj);
            }
        }

        // 2. Gespeicherte Vektor-Striche (Kugelschreiber & Multiply-Highlighter)
        if (Array.isArray(pageData.strokes)) {
            for (const stroke of pageData.strokes) {
                drawSmoothStrokeOnContext(ctx, stroke);
            }
        }

        // 3. Geometrische Formen
        if (Array.isArray(pageData.shapes)) {
            for (const shape of pageData.shapes) {
                drawShapeObject(ctx, shape);
            }
        }

        // 4. Textfelder & Sprechblasen
        if (Array.isArray(pageData.texts)) {
            for (const txt of pageData.texts) {
                drawTextObject(ctx, txt);
            }
        }

        // 5. Schul-Sticker / Stempel
        if (Array.isArray(pageData.stickers)) {
            for (const st of pageData.stickers) {
                drawStickerObject(ctx, st);
            }
        }

        ctx.restore();
    }

    /**
     * Zeichnet einen glatten Vektorpfad mittels quadratischer Bézierkurven über die Mittelpunkte
     * aufeinanderfolgender Sub-Pixel-Koordinaten.
     * Für den Textmarker (mode === 'highlighter') wird ein Offscreen-Zwischenpuffer verwendet,
     * damit sich ein einzelner Marker-Zug niemals selbst an Kreuzungspunkten abdunkelt,
     * aber mit globalCompositeOperation = 'multiply' und alpha = 0.35 über der Seite liegt!
     */
    let markerOffscreenCanvas = null;
    let markerOffscreenCtx = null;

    function traceSmoothBezierPath(ctx, points) {
        if (!points || points.length === 0) return;
        ctx.beginPath();
        if (points.length === 1) {
            ctx.moveTo(points[0].x, points[0].y);
            ctx.lineTo(points[0].x + 0.01, points[0].y + 0.01);
            return;
        }
        if (points.length === 2) {
            ctx.moveTo(points[0].x, points[0].y);
            ctx.lineTo(points[1].x, points[1].y);
            return;
        }

        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length - 1; i++) {
            const midX = (points[i].x + points[i + 1].x) * 0.5;
            const midY = (points[i].y + points[i + 1].y) * 0.5;
            ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
        }
        // Letztes Segment direkt bis zur aktuellen Stiftspitze (0% Nachzieh-Effekt!)
        const last = points[points.length - 1];
        ctx.lineTo(last.x, last.y);
    }

    function drawSmoothStrokeOnContext(ctx, stroke) {
        if (!stroke || !stroke.points || stroke.points.length === 0) return;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = stroke.width || 4.0;

        if (stroke.mode === 'highlighter') {
            // Um Selbst-Abdunkeln innerhalb eines einzelnen Marker-Zuges auch beim Neuzeichnen
            // zu verhindern, zeichnen wir den Pfad mit alpha 1.0 auf einen Offscreen-Puffer
            // und blenden ihn als Ganzes mit alpha 0.35 + multiply auf den Ziel-Context.
            if (!markerOffscreenCanvas) {
                markerOffscreenCanvas = document.createElement('canvas');
                markerOffscreenCanvas.width = PAGE_WIDTH;
                markerOffscreenCanvas.height = PAGE_HEIGHT;
                markerOffscreenCtx = markerOffscreenCanvas.getContext('2d');
            }
            markerOffscreenCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
            markerOffscreenCtx.save();
            markerOffscreenCtx.lineCap = 'round';
            markerOffscreenCtx.lineJoin = 'round';
            markerOffscreenCtx.lineWidth = stroke.width || 24.0;
            markerOffscreenCtx.strokeStyle = stroke.color || '#facc15';
            traceSmoothBezierPath(markerOffscreenCtx, stroke.points);
            markerOffscreenCtx.stroke();
            markerOffscreenCtx.restore();

            ctx.globalAlpha = 0.35;
            ctx.globalCompositeOperation = 'multiply';
            ctx.drawImage(markerOffscreenCanvas, 0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        } else {
            ctx.globalAlpha = 1.0;
            ctx.globalCompositeOperation = 'source-over';
            ctx.strokeStyle = stroke.color || '#111827';
            traceSmoothBezierPath(ctx, stroke.points);
            ctx.stroke();
        }
        ctx.restore();
    }

    function drawShapeObject(ctx, s) {
        if (!s) return;
        ctx.save();
        ctx.strokeStyle = s.color || '#111827';
        ctx.lineWidth = s.width || 3.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const x1 = s.x1, y1 = s.y1, x2 = s.x2, y2 = s.y2;
        const rx = Math.min(x1, x2), ry = Math.min(y1, y2);
        const rw = Math.abs(x2 - x1), rh = Math.abs(y2 - y1);

        if (s.shapeType === 'line') {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
        } else if (s.shapeType === 'arrow') {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            const angle = Math.atan2(y2 - y1, x2 - x1);
            const headLen = Math.max(14, (s.width || 3.5) * 3.8);
            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
            ctx.stroke();
        } else if (s.shapeType === 'rect') {
            if (s.fillColor && s.fillColor !== 'none') {
                const fc = s.fillColor === 'auto' ? (s.color || '#111827') : s.fillColor;
                const fo = typeof s.fillOpacity === 'number' ? s.fillOpacity : 0.2;
                ctx.fillStyle = colorToRgba(fc, fo);
                ctx.fillRect(rx, ry, rw, rh);
            }
            ctx.strokeRect(rx, ry, rw, rh);
        } else if (s.shapeType === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(rx + rw / 2, ry + rh / 2, Math.max(1, rw / 2), Math.max(1, rh / 2), 0, 0, Math.PI * 2);
            if (s.fillColor && s.fillColor !== 'none') {
                const fc = s.fillColor === 'auto' ? (s.color || '#111827') : s.fillColor;
                const fo = typeof s.fillOpacity === 'number' ? s.fillOpacity : 0.2;
                ctx.fillStyle = colorToRgba(fc, fo);
                ctx.fill();
            }
            ctx.stroke();
        } else if (s.shapeType === 'callout') {
            // Sprechblase mit Spitze unten links (wie im Referenz-Screenshot "5 NTB")
            drawCalloutBubblePath(ctx, rx, ry, Math.max(60, rw), Math.max(40, rh));
            if (s.fillColor !== 'none') {
                const fc = (!s.fillColor || s.fillColor === 'auto') ? '#ffffff' : s.fillColor;
                const fo = typeof s.fillOpacity === 'number' ? s.fillOpacity : 0.92;
                ctx.fillStyle = colorToRgba(fc, fo);
                ctx.fill();
            }
            ctx.stroke();
        } else if (s.shapeType === 'axes') {
            // Koordinatensystem mit Pfeilspitzen (richtungsunabhängig)
            const xMax = rx + rw;
            const yMax = ry + rh;
            const headLen = Math.max(10, Math.min(20, (s.width || 3.5) * 3.2));
            ctx.beginPath();
            // X-Achse
            ctx.moveTo(rx, yMax);
            ctx.lineTo(xMax, yMax);
            if (rw >= headLen * 1.5) {
                ctx.moveTo(xMax, yMax);
                ctx.lineTo(xMax - headLen, yMax - headLen * 0.55);
                ctx.moveTo(xMax, yMax);
                ctx.lineTo(xMax - headLen, yMax + headLen * 0.55);
            }
            // Y-Achse
            ctx.moveTo(rx, yMax);
            ctx.lineTo(rx, ry);
            if (rh >= headLen * 1.5) {
                ctx.moveTo(rx, ry);
                ctx.lineTo(rx - headLen * 0.55, ry + headLen);
                ctx.moveTo(rx, ry);
                ctx.lineTo(rx + headLen * 0.55, ry + headLen);
            }
            ctx.stroke();
        } else if (s.shapeType === 'info_box') {
            // Merkkasten / Hervorhebungs-Kasten mit transparenter Füllung, abgerundeten Ecken & Label-Badge
            const boxColor = s.color || '#2b579a';
            const radius = Math.max(0, Math.min(typeof s.radius === 'number' ? s.radius : 14, rw / 2, rh / 2));

            drawRoundedRectPath(ctx, rx, ry, rw, rh, radius);
            if (s.fillColor !== 'none') {
                const fc = (!s.fillColor || s.fillColor === 'auto') ? boxColor : s.fillColor;
                const fo = typeof s.fillOpacity === 'number' ? s.fillOpacity : 0.13;
                ctx.fillStyle = colorToRgba(fc, fo);
                ctx.fill();
            }
            ctx.strokeStyle = boxColor;
            ctx.stroke();

            const lbl = (s.label || '').trim();
            if (lbl && rw >= 30 && rh >= 20) {
                const fontSize = Math.max(12, Math.min(48, typeof s.labelSize === 'number' ? s.labelSize : 20));
                ctx.font = `700 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
                const textW = ctx.measureText(lbl).width;
                const padX = Math.round(fontSize * 0.65);
                const badgeH = Math.round(fontSize * 1.55);
                const badgeW = Math.min(Math.max(44, textW + padX * 2), Math.max(44, rw - 12));
                const badgeX = rx + Math.min(Math.max(14, radius + 4), Math.max(8, rw - badgeW - 8));
                const badgeY = ry - badgeH / 2;
                const badgeR = Math.min(12, badgeH / 2, radius > 0 ? Math.max(6, radius * 0.65) : 4);

                drawRoundedRectPath(ctx, badgeX, badgeY, badgeW, badgeH, badgeR);
                ctx.fillStyle = boxColor;
                ctx.fill();

                ctx.save();
                ctx.beginPath();
                ctx.rect(badgeX + 4, badgeY, badgeW - 8, badgeH);
                ctx.clip();
                ctx.fillStyle = getContrastTextColor(boxColor);
                ctx.textBaseline = 'middle';
                ctx.textAlign = 'left';
                ctx.fillText(lbl, badgeX + padX, badgeY + badgeH / 2 + 1);
                ctx.restore();
            }
        }
        ctx.restore();
    }

    function drawRoundedRectPath(ctx, x, y, w, h, r) {
        const rad = Math.max(0, Math.min(r, w / 2, h / 2));
        ctx.beginPath();
        if (rad <= 0.5) {
            ctx.rect(x, y, w, h);
        } else {
            ctx.moveTo(x + rad, y);
            ctx.lineTo(x + w - rad, y);
            ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
            ctx.lineTo(x + w, y + h - rad);
            ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
            ctx.lineTo(x + rad, y + h);
            ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
            ctx.lineTo(x, y + rad);
            ctx.quadraticCurveTo(x, y, x + rad, y);
        }
        ctx.closePath();
    }

    function colorToRgba(hex, alpha) {
        if (!hex || typeof hex !== 'string') return `rgba(43, 87, 154, ${alpha})`;
        const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
        if (!m) return `rgba(43, 87, 154, ${alpha})`;
        let h = m[1];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        const r = parseInt(h.slice(0, 2), 16);
        const g = parseInt(h.slice(2, 4), 16);
        const b = parseInt(h.slice(4, 6), 16);
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }

    function getContrastTextColor(hex) {
        const m = (hex || '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
        if (!m) return '#ffffff';
        let h = m[1];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        const r = parseInt(h.slice(0, 2), 16);
        const g = parseInt(h.slice(2, 4), 16);
        const b = parseInt(h.slice(4, 6), 16);
        const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return luminance > 0.72 ? '#111827' : '#ffffff';
    }

    function drawCalloutBubblePath(ctx, x, y, w, h) {
        const r = Math.min(16, w / 4, h / 4);
        const tailW = Math.min(28, w * 0.25);
        const tailH = 22;
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r);
        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r + tailW + 18, y + h);
        ctx.lineTo(x + r + 4, y + h + tailH);
        ctx.lineTo(x + r + 10, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
    }

    function getTextFontFamilyStack(familyKey) {
        if (familyKey === 'serif') return 'Georgia, "Times New Roman", Times, serif';
        if (familyKey === 'mono') return 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        return 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    }

    function sanitizeRichHtml(rawHtml) {
        const container = document.createElement('div');
        container.innerHTML = rawHtml || '';
        const allowedTags = new Set([
            'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL',
            'SPAN', 'FONT', 'P', 'DIV', 'BR', 'UL', 'OL', 'LI',
            'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SUB', 'SUP'
        ]);
        const allowedStyles = new Set([
            'color', 'background-color', 'font-size', 'font-weight',
            'font-style', 'text-decoration', 'text-align', 'font-family',
            'margin-left', 'padding-left'
        ]);

        function cleanNode(node) {
            if (node.nodeType === Node.TEXT_NODE) return;
            if (node.nodeType !== Node.ELEMENT_NODE) {
                node.remove();
                return;
            }
            const tag = node.tagName.toUpperCase();
            if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT') {
                node.remove();
                return;
            }
            // Kinder zuerst rekursiv säubern
            Array.from(node.childNodes).forEach(cleanNode);

            if (!allowedTags.has(tag)) {
                const parent = node.parentNode;
                if (parent) {
                    while (node.firstChild) parent.insertBefore(node.firstChild, node);
                    node.remove();
                }
                return;
            }

            // Attribute filtern
            const keepAttrs = {};
            if (tag === 'FONT') {
                if (node.getAttribute('color')) keepAttrs.color = node.getAttribute('color');
                if (node.getAttribute('size')) keepAttrs.size = node.getAttribute('size');
            }
            if (node.getAttribute('align')) {
                const al = node.getAttribute('align').toLowerCase();
                if (['left', 'center', 'right', 'justify'].includes(al)) {
                    keepAttrs.align = al;
                }
            }
            if (node.style && node.style.length > 0) {
                const safeStyleParts = [];
                for (let i = 0; i < node.style.length; i++) {
                    const prop = node.style[i];
                    if (allowedStyles.has(prop)) {
                        const val = node.style.getPropertyValue(prop);
                        if (val && !/url\s*\(|expression\s*\(/i.test(val)) {
                            safeStyleParts.push(`${prop}:${val}`);
                        }
                    }
                }
                if (safeStyleParts.length > 0) {
                    keepAttrs.style = safeStyleParts.join(';');
                }
            }
            Array.from(node.attributes).forEach(attr => node.removeAttribute(attr.name));
            Object.entries(keepAttrs).forEach(([k, v]) => node.setAttribute(k, v));
        }

        Array.from(container.childNodes).forEach(cleanNode);
        return container.innerHTML;
    }

    function parseRichHtmlToBlocks(html, baseStyle) {
        const container = document.createElement('div');
        container.innerHTML = html || '';

        const blocks = [];
        let currentBlock = null;
        const listStack = [];

        function startNewBlock(align, indent, listType, listIndex) {
            const blk = {
                align: align || baseStyle.align || 'left',
                indent: indent || 0,
                listType: listType || null,
                listIndex: listIndex || 0,
                runs: []
            };
            blocks.push(blk);
            currentBlock = blk;
            return blk;
        }

        function ensureBlock(style) {
            if (!currentBlock) {
                startNewBlock(style.align, style.indent, null, 0);
            }
            return currentBlock;
        }

        function readBlockAlign(el, fallback) {
            const stAlign = el.style && el.style.textAlign ? el.style.textAlign.toLowerCase() : '';
            const attrAlign = (el.getAttribute && el.getAttribute('align') || '').toLowerCase();
            const raw = stAlign || attrAlign;
            if (raw === 'left' || raw === 'start') return 'left';
            if (raw === 'center') return 'center';
            if (raw === 'right' || raw === 'end') return 'right';
            if (raw === 'justify') return 'justify';
            return fallback;
        }

        function deriveInlineStyle(el, parentStyle) {
            const s = { ...parentStyle };
            const tag = el.tagName.toUpperCase();
            if (tag === 'B' || tag === 'STRONG') s.bold = true;
            if (tag === 'I' || tag === 'EM') s.italic = true;
            if (tag === 'U') s.underline = true;
            if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') s.strike = true;
            if (tag === 'H1') { s.bold = true; s.fontSize = Math.round(baseStyle.fontSize * 1.6); }
            if (tag === 'H2') { s.bold = true; s.fontSize = Math.round(baseStyle.fontSize * 1.35); }
            if (tag === 'H3') { s.bold = true; s.fontSize = Math.round(baseStyle.fontSize * 1.15); }
            if (tag === 'FONT') {
                const fc = el.getAttribute('color');
                if (fc) s.color = fc;
                const fz = parseInt(el.getAttribute('size') || '', 10);
                if (!Number.isNaN(fz)) {
                    const map = { 1: 12, 2: 15, 3: 18, 4: 22, 5: 28, 6: 36, 7: 44 };
                    if (map[fz]) s.fontSize = map[fz];
                }
            }
            if (el.style) {
                if (el.style.color) s.color = el.style.color;
                if (el.style.backgroundColor && el.style.backgroundColor !== 'transparent' && el.style.backgroundColor !== 'rgba(0, 0, 0, 0)') {
                    s.bgColor = el.style.backgroundColor;
                }
                if (el.style.fontSize) {
                    const px = parseFloat(el.style.fontSize);
                    if (!Number.isNaN(px) && px >= 8 && px <= 120) s.fontSize = px;
                }
                if (el.style.fontWeight) {
                    const fw = el.style.fontWeight;
                    if (fw === 'bold' || fw === 'bolder' || parseInt(fw, 10) >= 600) s.bold = true;
                    else if (fw === 'normal' || parseInt(fw, 10) < 500) s.bold = false;
                }
                if (el.style.fontStyle) {
                    s.italic = el.style.fontStyle === 'italic' || el.style.fontStyle === 'oblique';
                }
                if (el.style.textDecoration) {
                    if (el.style.textDecoration.includes('underline')) s.underline = true;
                    if (el.style.textDecoration.includes('line-through')) s.strike = true;
                }
                if (el.style.fontFamily) {
                    if (/serif/i.test(el.style.fontFamily) && !/sans-serif/i.test(el.style.fontFamily)) s.fontFamily = 'serif';
                    else if (/mono|consolas|courier/i.test(el.style.fontFamily)) s.fontFamily = 'mono';
                }
            }
            s.align = readBlockAlign(el, s.align);
            return s;
        }

        function walk(node, style) {
            if (node.nodeType === Node.TEXT_NODE) {
                const raw = node.nodeValue || '';
                if (!raw) return;
                // Leere Whitespace-Knoten zwischen Block-Tags überspringen
                const blk = ensureBlock(style);
                const normalized = raw.replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ');
                const parts = normalized.split('\n');
                parts.forEach((part, idx) => {
                    if (idx > 0) {
                        startNewBlock(style.align, style.indent, null, 0);
                    }
                    if (part.length > 0) {
                        currentBlock.runs.push({
                            text: part,
                            bold: style.bold,
                            italic: style.italic,
                            underline: style.underline,
                            strike: style.strike,
                            color: style.color,
                            bgColor: style.bgColor,
                            fontSize: style.fontSize,
                            fontFamily: style.fontFamily
                        });
                    }
                });
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;

            const tag = node.tagName.toUpperCase();
            const nextStyle = deriveInlineStyle(node, style);

            if (tag === 'BR') {
                const blk = ensureBlock(nextStyle);
                // Wenn ein Block nur aus einem <br> besteht, leere Zeile behalten
                if (blk.runs.length === 0) {
                    blk.runs.push({
                        text: '',
                        bold: nextStyle.bold,
                        italic: nextStyle.italic,
                        underline: false,
                        strike: false,
                        color: nextStyle.color,
                        bgColor: null,
                        fontSize: nextStyle.fontSize,
                        fontFamily: nextStyle.fontFamily
                    });
                }
                currentBlock = null;
                return;
            }

            if (tag === 'UL' || tag === 'OL') {
                currentBlock = null;
                listStack.push({ type: tag === 'OL' ? 'ol' : 'ul', count: 0 });
                const listStyle = { ...nextStyle, indent: style.indent + 1 };
                Array.from(node.childNodes).forEach(child => walk(child, listStyle));
                listStack.pop();
                currentBlock = null;
                return;
            }

            if (tag === 'LI') {
                const topList = listStack[listStack.length - 1] || { type: 'ul', count: 0 };
                topList.count += 1;
                const liStyle = { ...nextStyle, indent: Math.max(1, listStack.length || style.indent) };
                startNewBlock(liStyle.align, liStyle.indent, topList.type, topList.count);
                Array.from(node.childNodes).forEach(child => walk(child, liStyle));
                currentBlock = null;
                return;
            }

            if (tag === 'BLOCKQUOTE') {
                currentBlock = null;
                const bqStyle = { ...nextStyle, indent: style.indent + 1 };
                Array.from(node.childNodes).forEach(child => walk(child, bqStyle));
                currentBlock = null;
                return;
            }

            const isBlockTag = tag === 'P' || tag === 'DIV' || /^H[1-6]$/.test(tag);
            if (isBlockTag) {
                currentBlock = null;
                const hasDirectBlockChild = Array.from(node.children).some(c =>
                    ['P', 'DIV', 'UL', 'OL', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(c.tagName.toUpperCase())
                );
                if (!hasDirectBlockChild) {
                    startNewBlock(nextStyle.align, nextStyle.indent, null, 0);
                }
                Array.from(node.childNodes).forEach(child => walk(child, nextStyle));
                currentBlock = null;
                return;
            }

            Array.from(node.childNodes).forEach(child => walk(child, nextStyle));
        }

        walk(container, baseStyle);
        return blocks;
    }

    function getPostitPalette(bgColor) {
        const key = (bgColor || '').toLowerCase();
        if (key === '#eff6ff') return { body: '#eff6ff', header: '#bfdbfe', border: '#93c5fd', fold: '#93c5fd', title: '#1e3a8a' };
        if (key === '#f0fdf4') return { body: '#f0fdf4', header: '#bbf7d0', border: '#86efac', fold: '#86efac', title: '#14532d' };
        if (key === '#fce7f3') return { body: '#fce7f3', header: '#fbcfe8', border: '#f9a8d4', fold: '#f9a8d4', title: '#831843' };
        if (key === '#ffffff') return { body: '#ffffff', header: '#e2e8f0', border: '#cbd5e1', fold: '#cbd5e1', title: '#1e293b' };
        return { body: '#fef9c3', header: '#fde047', border: '#eab308', fold: '#facc15', title: '#713f12' };
    }

    function drawPostitFrame(ctx, x, y, w, h, bgColor, title, fontFamily) {
        const pal = getPostitPalette(bgColor);
        const headerH = 46;
        const fold = 20;
        const r = 6;

        ctx.save();
        // Sanfter Post-it-Schatten
        ctx.shadowColor = 'rgba(15, 23, 42, 0.16)';
        ctx.shadowBlur = 14;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 5;

        // Körper mit umgeknickter Ecke unten rechts
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - fold);
        ctx.lineTo(x + w - fold, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
        ctx.fillStyle = pal.body;
        ctx.fill();

        // Schatten für innere Details aus
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        // Breiter oberer Rahmen / Kopfzeile
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + headerH);
        ctx.lineTo(x, y + headerH);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
        ctx.fillStyle = pal.header;
        ctx.fill();

        // Trennlinie unter Kopfzeile
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, y + headerH);
        ctx.lineTo(x + w, y + headerH);
        ctx.stroke();

        // Außenkontur
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - fold);
        ctx.lineTo(x + w - fold, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
        ctx.stroke();

        // Eselsohr unten rechts
        ctx.beginPath();
        ctx.moveTo(x + w - fold, y + h);
        ctx.lineTo(x + w - fold, y + h - fold);
        ctx.lineTo(x + w, y + h - fold);
        ctx.closePath();
        ctx.fillStyle = pal.fold;
        ctx.fill();
        ctx.stroke();

        // Kopfzeilen-Titel (z. B. "Achtung", "Notiz", "Merke")
        const titleText = String(title || '').trim();
        if (titleText) {
            ctx.fillStyle = pal.title;
            ctx.font = `700 22px ${getTextFontFamilyStack(fontFamily || 'sans')}`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.save();
            ctx.beginPath();
            ctx.rect(x + 12, y, Math.max(20, w - 24), headerH);
            ctx.clip();
            ctx.fillText(titleText, x + 16, y + headerH / 2 + 1);
            ctx.restore();
        }
        ctx.restore();
        return headerH;
    }

    function drawRichTextObject(ctx, t) {
        const baseFontSize = t.fontSize || 24;
        const baseStyle = {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            color: t.color || '#111827',
            bgColor: null,
            fontSize: baseFontSize,
            fontFamily: t.fontFamily || 'sans',
            align: t.align || 'left',
            indent: 0
        };

        const blocks = parseRichHtmlToBlocks(t.richHtml, baseStyle);
        const pad = 16;
        const boxW = Math.max(180, t.w || 520);

        function buildFontStr(run) {
            const stylePart = run.italic ? 'italic ' : '';
            const weightPart = run.bold ? '700 ' : '400 ';
            return `${stylePart}${weightPart}${run.fontSize}px ${getTextFontFamilyStack(run.fontFamily)}`;
        }

        // Layout-Phase: Alle Blöcke in visuelle Zeilen umbrechen
        const laidOutLines = [];
        let totalH = 0;

        blocks.forEach((blk) => {
            const blkMaxFs = blk.runs.reduce((m, r) => Math.max(m, r.fontSize || baseFontSize), baseFontSize);
            const indentUnit = Math.max(34, Math.round(blkMaxFs * 1.55));
            const leftOffset = blk.indent * indentUnit;
            const availW = Math.max(60, boxW - pad * 2 - leftOffset);

            // Runs in Tokens (Wörter & Leerzeichen) zerlegen
            const tokens = [];
            blk.runs.forEach((run) => {
                if (!run.text) return;
                const parts = run.text.match(/(\s+|\S+)/g) || [];
                parts.forEach(part => {
                    tokens.push({
                        text: part,
                        isSpace: /^\s+$/.test(part),
                        run
                    });
                });
            });

            if (tokens.length === 0) {
                const emptyH = baseFontSize * 1.38;
                laidOutLines.push({
                    block: blk,
                    leftOffset,
                    availW,
                    tokens: [],
                    width: 0,
                    maxFontSize: baseFontSize,
                    lineHeight: emptyH,
                    isFirstLineInBlock: true,
                    isLastLineInBlock: true
                });
                totalH += emptyH;
                return;
            }

            let curTokens = [];
            let curW = 0;
            let curMaxFs = baseFontSize;
            let isFirst = true;

            function pushLine(isLast) {
                // Führende/abschließende Leerzeichen am Zeilenende entfernen
                while (curTokens.length > 0 && curTokens[curTokens.length - 1].isSpace) {
                    const popped = curTokens.pop();
                    curW -= popped.width;
                }
                const lh = curMaxFs * 1.38;
                laidOutLines.push({
                    block: blk,
                    leftOffset,
                    availW,
                    tokens: curTokens,
                    width: Math.max(0, curW),
                    maxFontSize: curMaxFs,
                    lineHeight: lh,
                    isFirstLineInBlock: isFirst,
                    isLastLineInBlock: isLast
                });
                totalH += lh;
                curTokens = [];
                curW = 0;
                curMaxFs = baseFontSize;
                isFirst = false;
            }

            tokens.forEach((tok) => {
                ctx.font = buildFontStr(tok.run);
                const w = ctx.measureText(tok.text).width;
                tok.width = w;

                // Einzelnes überlanges Wort ggf. hart umbrechen
                if (!tok.isSpace && w > availW) {
                    if (curTokens.length > 0) pushLine(false);
                    let chunk = '';
                    for (const ch of tok.text) {
                        const test = chunk + ch;
                        if (ctx.measureText(test).width > availW && chunk.length > 0) {
                            const cw = ctx.measureText(chunk).width;
                            curTokens.push({ text: chunk, isSpace: false, run: tok.run, width: cw });
                            curW += cw;
                            curMaxFs = Math.max(curMaxFs, tok.run.fontSize);
                            pushLine(false);
                            chunk = ch;
                        } else {
                            chunk = test;
                        }
                    }
                    if (chunk.length > 0) {
                        const cw = ctx.measureText(chunk).width;
                        curTokens.push({ text: chunk, isSpace: false, run: tok.run, width: cw });
                        curW += cw;
                        curMaxFs = Math.max(curMaxFs, tok.run.fontSize);
                    }
                    return;
                }

                if (curTokens.length === 0 && tok.isSpace) {
                    return; // Kein führendes Leerzeichen nach automatischem Umbruch
                }

                if (curW + w > availW && curTokens.length > 0) {
                    pushLine(false);
                    if (tok.isSpace) return;
                }

                curTokens.push(tok);
                curW += w;
                curMaxFs = Math.max(curMaxFs, tok.run.fontSize);
            });

            if (curTokens.length > 0 || isFirst) {
                pushLine(true);
            }
        });

        const headerH = t.hasPostit ? 46 : 0;
        const boxH = Math.max(48 + headerH, totalH + pad * 2 + headerH);
        t.w = boxW;
        t.h = boxH;

        // Hintergrund / Post-it / Rahmen / Sprechblase zeichnen
        const customBg = t.bgColor && t.bgColor !== 'transparent' ? t.bgColor : null;
        if (t.hasPostit) {
            drawPostitFrame(ctx, t.x, t.y, boxW, boxH, customBg, t.postitTitle, t.fontFamily);
        } else if (t.hasBubble) {
            ctx.fillStyle = customBg || 'rgba(255, 255, 255, 0.95)';
            ctx.strokeStyle = t.color || '#111827';
            ctx.lineWidth = 2.5;
            drawCalloutBubblePath(ctx, t.x, t.y, boxW, boxH);
            ctx.fill();
            ctx.stroke();
        } else if (t.hasBox) {
            ctx.fillStyle = customBg || 'rgba(255, 255, 255, 0.92)';
            ctx.strokeStyle = t.color || '#111827';
            ctx.lineWidth = 2;
            drawRoundedRectPath(ctx, t.x, t.y, boxW, boxH, 10);
            ctx.fill();
            ctx.stroke();
        } else if (customBg) {
            ctx.fillStyle = customBg;
            drawRoundedRectPath(ctx, t.x, t.y, boxW, boxH, 8);
            ctx.fill();
        }

        // Text-Zeilen rendern
        ctx.textBaseline = 'alphabetic';
        let cursorY = t.y + headerH + pad;

        laidOutLines.forEach((line) => {
            const blk = line.block;
            const baselineY = cursorY + line.maxFontSize * 0.96;
            const startX = t.x + pad + line.leftOffset;

            // Listen-Aufzählungszeichen (• / 1.)
            if (line.isFirstLineInBlock && blk.listType) {
                const markerFs = line.maxFontSize;
                ctx.font = `600 ${markerFs}px ${getTextFontFamilyStack(baseStyle.fontFamily)}`;
                ctx.fillStyle = baseStyle.color;
                ctx.textAlign = 'right';
                const marker = blk.listType === 'ol'
                    ? `${blk.listIndex}.`
                    : (blk.indent > 1 ? '◦' : '•');
                ctx.fillText(marker, startX - 8, baselineY);
                ctx.textAlign = 'left';
            }

            // Ausrichtung (Flattersatz links/rechts, Zentriert, Blocksatz)
            let drawX = startX;
            let extraSpaceGap = 0;
            if (blk.align === 'center') {
                drawX = startX + (line.availW - line.width) * 0.5;
            } else if (blk.align === 'right') {
                drawX = startX + (line.availW - line.width);
            } else if (blk.align === 'justify' && !line.isLastLineInBlock) {
                const spaceCount = line.tokens.filter(tk => tk.isSpace).length;
                if (spaceCount > 0 && line.availW > line.width) {
                    extraSpaceGap = (line.availW - line.width) / spaceCount;
                }
            }

            ctx.textAlign = 'left';
            line.tokens.forEach((tok) => {
                const run = tok.run;
                const drawW = tok.width + (tok.isSpace ? extraSpaceGap : 0);

                if (run.bgColor) {
                    ctx.fillStyle = run.bgColor;
                    ctx.fillRect(drawX - 1, baselineY - run.fontSize * 0.88, drawW + 2, run.fontSize * 1.12);
                }

                if (!tok.isSpace) {
                    ctx.font = buildFontStr(run);
                    ctx.fillStyle = run.color || baseStyle.color;
                    ctx.fillText(tok.text, drawX, baselineY);
                }

                if (run.underline) {
                    ctx.strokeStyle = run.color || baseStyle.color;
                    ctx.lineWidth = Math.max(1, run.fontSize * 0.065);
                    ctx.beginPath();
                    ctx.moveTo(drawX, baselineY + Math.max(2, run.fontSize * 0.1));
                    ctx.lineTo(drawX + drawW, baselineY + Math.max(2, run.fontSize * 0.1));
                    ctx.stroke();
                }

                if (run.strike) {
                    ctx.strokeStyle = run.color || baseStyle.color;
                    ctx.lineWidth = Math.max(1, run.fontSize * 0.065);
                    ctx.beginPath();
                    ctx.moveTo(drawX, baselineY - run.fontSize * 0.3);
                    ctx.lineTo(drawX + drawW, baselineY - run.fontSize * 0.3);
                    ctx.stroke();
                }

                drawX += drawW;
            });

            cursorY += line.lineHeight;
        });
    }

    function drawTextObject(ctx, t) {
        if (!t) return;
        if (AppState.editingExistingTextId && t.id === AppState.editingExistingTextId) return;
        if (!t.richHtml && !t.text) return;
        ctx.save();
        if (t.richHtml) {
            drawRichTextObject(ctx, t);
            ctx.restore();
            return;
        }
        const fontSize = t.fontSize || 24;
        ctx.font = `600 ${fontSize}px ${getTextFontFamilyStack(t.fontFamily || 'sans')}`;
        const lines = String(t.text).split('\n');
        const lineHeight = fontSize * 1.32;
        let maxW = 80;
        lines.forEach(line => {
            const m = ctx.measureText(line).width;
            if (m > maxW) maxW = m;
        });
        const pad = 14;
        const headerH = t.hasPostit ? 46 : 0;
        const boxW = Math.max(t.w || 0, maxW + pad * 2);
        const boxH = Math.max(t.h || 0, lines.length * lineHeight + pad * 2 + headerH);
        t.w = boxW;
        t.h = boxH;

        const customBg = t.bgColor && t.bgColor !== 'transparent' ? t.bgColor : null;
        if (t.hasPostit) {
            drawPostitFrame(ctx, t.x, t.y, boxW, boxH, customBg, t.postitTitle, t.fontFamily);
        } else if (t.hasBubble) {
            ctx.fillStyle = customBg || 'rgba(255, 255, 255, 0.95)';
            ctx.strokeStyle = t.color || '#111827';
            ctx.lineWidth = 2.5;
            drawCalloutBubblePath(ctx, t.x, t.y, boxW, boxH);
            ctx.fill();
            ctx.stroke();
        } else if (t.hasBox) {
            ctx.fillStyle = customBg || 'rgba(255, 255, 255, 0.92)';
            ctx.strokeStyle = t.color || '#111827';
            ctx.lineWidth = 2;
            drawRoundedRectPath(ctx, t.x, t.y, boxW, boxH, 10);
            ctx.fill();
            ctx.stroke();
        } else if (customBg) {
            ctx.fillStyle = customBg;
            drawRoundedRectPath(ctx, t.x, t.y, boxW, boxH, 8);
            ctx.fill();
        }

        ctx.fillStyle = t.color || '#111827';
        ctx.textBaseline = 'top';
        lines.forEach((line, idx) => {
            ctx.fillText(line, t.x + pad, t.y + headerH + pad + idx * lineHeight);
        });
        ctx.restore();
    }

    function drawStickerObject(ctx, st) {
        if (!st) return;
        ctx.save();
        const w = st.w || 180;
        const h = st.h || 50;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = st.color || '#2b579a';
        ctx.lineWidth = 3;
        drawRoundedRectPath(ctx, st.x, st.y, w, h, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = st.color || '#2b579a';
        ctx.font = '800 21px system-ui, -apple-system, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillText(st.label || 'MERKE', st.x + w / 2, st.y + h / 2 + 1);
        ctx.restore();
    }

    function drawRoundedRectPath(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r);
        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
    }

    async function renderCurrentPageFull() {
        const pageMeta = getCurrentPageMeta();
        const pageData = getCurrentPageData();
        if (!pageMeta || !pageData) return;

        bgCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        await renderPageBackgroundToContext(bgCtx, PAGE_WIDTH, PAGE_HEIGHT, pageMeta, AppState.currentNotebook);

        redrawMainCanvas();
    }

    let eraserRedrawRafId = null;

    function renderPageObjectsSyncFast(ctx, pageData) {
        if (!pageData) return;
        ctx.save();
        if (Array.isArray(pageData.images)) {
            for (const imgObj of pageData.images) {
                const im = imgObj.url ? AppState.assetImageCache[imgObj.url] : null;
                if (im && im.complete) {
                    if (imgObj.rotation) {
                        const cx = imgObj.x + imgObj.w * 0.5;
                        const cy = imgObj.y + imgObj.h * 0.5;
                        ctx.save();
                        ctx.translate(cx, cy);
                        ctx.rotate(imgObj.rotation);
                        ctx.drawImage(im, -imgObj.w * 0.5, -imgObj.h * 0.5, imgObj.w, imgObj.h);
                        ctx.restore();
                    } else {
                        ctx.drawImage(im, imgObj.x, imgObj.y, imgObj.w, imgObj.h);
                    }
                }
            }
        }
        if (Array.isArray(pageData.labItems) && window.WebNotesLab) {
            for (const labObj of pageData.labItems) {
                window.WebNotesLab.drawLabObject(ctx, labObj);
            }
        }
        if (Array.isArray(pageData.strokes)) {
            for (const stroke of pageData.strokes) {
                drawSmoothStrokeOnContext(ctx, stroke);
            }
        }
        if (Array.isArray(pageData.shapes)) {
            for (const shape of pageData.shapes) {
                drawShapeObject(ctx, shape);
            }
        }
        if (Array.isArray(pageData.texts)) {
            for (const txt of pageData.texts) {
                drawTextObject(ctx, txt);
            }
        }
        if (Array.isArray(pageData.stickers)) {
            for (const st of pageData.stickers) {
                drawStickerObject(ctx, st);
            }
        }
        ctx.restore();
    }

    function redrawMainCanvasForEraser() {
        const pageData = getCurrentPageData();
        if (!pageData) return;
        mainCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        renderPageObjectsSyncFast(mainCtx, pageData);
    }

    function scheduleEraserRedraw() {
        if (eraserRedrawRafId !== null) return;
        eraserRedrawRafId = requestAnimationFrame(() => {
            eraserRedrawRafId = null;
            redrawMainCanvasForEraser();
        });
    }

    async function redrawMainCanvas() {
        const pageData = getCurrentPageData();
        if (!pageData) return;
        mainCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        hiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        uiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        await renderPageObjectsToContext(mainCtx, PAGE_WIDTH, PAGE_HEIGHT, pageData);
        drawUIOverlay();
        updateSingleThumbnail(AppState.currentPageIndex);
    }

    // =========================================================================
    // 7. WACOM CINTIQ 22 & IPAD ZEICHEN-ENGINE (HÖCHSTE PRIORITÄT!)
    //    - Strikter Pen/Mouse-Filter (Touch zeichnet NIEMALS)
    //    - Kein 1-Finger-Panning (Handballen-Schutz), erst ab exakt 2 Touch-Punkten
    //    - 500ms Toolbar-Palm-Shield
    //    - 240Hz Coalesced Sub-Pixel Events
    //    - Wacom Pro Pen 2 Hardware-Radierer (buttons === 32 / button === 5)
    //    - 450ms Hold-to-Snap für gerade Linien mit Gummiband & Winkel-Snapping
    // =========================================================================
    function activatePalmShield() {
        AppState.lastPenActivityTime = performance.now();
        document.body.classList.add('pen-palm-shield-active');
        if (AppState.palmShieldTimer) {
            clearTimeout(AppState.palmShieldTimer);
        }
        AppState.palmShieldTimer = setTimeout(() => {
            if (!AppState.isPenDrawing) {
                document.body.classList.remove('pen-palm-shield-active');
            }
        }, PALM_SHIELD_COOLDOWN_MS);
    }

    function isTouchBlockedByPalmShield(e) {
        if (e.pointerType !== 'touch') return false;
        const elapsed = performance.now() - AppState.lastPenActivityTime;
        return AppState.isPenDrawing || elapsed < PALM_SHIELD_COOLDOWN_MS;
    }

    let cachedCanvasRect = null;
    function refreshCanvasRectCache() {
        if (DOM.uiCanvas) {
            cachedCanvasRect = DOM.uiCanvas.getBoundingClientRect();
        }
    }

    /**
     * Sub-Pixel Koordinatenberechnung auf der A4-Seite (OHNE Math.round() und OHNE Layout-Thrashing!)
     */
    function clientToPageCoordsRaw(clientX, clientY) {
        const rect = cachedCanvasRect || DOM.uiCanvas.getBoundingClientRect();
        const scaleX = PAGE_WIDTH / rect.width;
        const scaleY = PAGE_HEIGHT / rect.height;
        return {
            x: (clientX - rect.left) * scaleX,
            y: (clientY - rect.top) * scaleY
        };
    }

    function clientToPageCoords(clientX, clientY) {
        const raw = clientToPageCoordsRaw(clientX, clientY);
        let x = raw.x;
        let y = raw.y;

        // Falls das interaktive Lineal oder Geodreieck eingeblendet ist und der Stift nahe an einer Kante zeichnet:
        if (AppState.activeTool === 'pen' && !AppState.tempHardwareEraser) {
            let snapped = null;
            if (AppState.geodreieck.visible) {
                snapped = snapPointToGeodreieckIfClose(x, y);
            }
            if (!snapped && AppState.ruler.visible) {
                snapped = snapPointToRulerIfClose(x, y);
            }
            if (snapped) {
                x = snapped.x;
                y = snapped.y;
            }
        }
        return { x, y };
    }

    function snapPointToGeodreieckIfClose(px, py) {
        const g = AppState.geodreieck;
        const HALF_W = 426;
        const rad = (g.angleDeg * Math.PI) / 180;
        const cos = Math.cos(-rad);
        const sin = Math.sin(-rad);

        // Punkt ins lokale Koordinatensystem des Geodreiecks (Ursprung = Nullpunkt auf der Hypotenuse)
        const dx = px - g.x;
        const dy = py - g.y;
        const lx = dx * cos - dy * sin;
        const ly = dx * sin + dy * cos;

        const snapThreshold = 24;
        let bestDist = snapThreshold;
        let bestLocal = null;

        // 1. Untere Kante (Hypotenuse / Linealkante): ly = 0, lx in [-426, +426]
        if (Math.abs(lx) <= HALF_W + 10) {
            const distBottom = Math.abs(ly);
            if (distBottom < bestDist) {
                bestDist = distBottom;
                bestLocal = { x: Math.max(-HALF_W, Math.min(HALF_W, lx)), y: 1.5 };
            }
        }

        // 2. Linker 45°-Schenkel: von (-426, 0) nach (0, -426) -> lx + ly + 426 = 0
        if (lx >= -HALF_W - 12 && lx <= 12 && ly >= -HALF_W - 12 && ly <= 12) {
            const dLeft = -(lx + ly + HALF_W) * Math.SQRT1_2; // positiv außerhalb
            if (Math.abs(dLeft) < bestDist) {
                const offset = 1.5 - dLeft;
                const sx = lx - offset * Math.SQRT1_2;
                const sy = ly - offset * Math.SQRT1_2;
                if (sx >= -HALF_W - 6 && sx <= 6 && sy >= -HALF_W - 6 && sy <= 6) {
                    bestDist = Math.abs(dLeft);
                    bestLocal = { x: sx, y: sy };
                }
            }
        }

        // 3. Rechter 45°-Schenkel: von (0, -426) nach (+426, 0) -> lx - ly - 426 = 0
        if (lx >= -12 && lx <= HALF_W + 12 && ly >= -HALF_W - 12 && ly <= 12) {
            const dRight = (lx - ly - HALF_W) * Math.SQRT1_2; // positiv außerhalb
            if (Math.abs(dRight) < bestDist) {
                const offset = 1.5 - dRight;
                const sx = lx + offset * Math.SQRT1_2;
                const sy = ly - offset * Math.SQRT1_2;
                if (sx >= -6 && sx <= HALF_W + 6 && sy >= -HALF_W - 6 && sy <= 6) {
                    bestDist = Math.abs(dRight);
                    bestLocal = { x: sx, y: sy };
                }
            }
        }

        if (!bestLocal) return null;
        const cosBack = Math.cos(rad);
        const sinBack = Math.sin(rad);
        return {
            x: g.x + bestLocal.x * cosBack - bestLocal.y * sinBack,
            y: g.y + bestLocal.x * sinBack + bestLocal.y * cosBack
        };
    }

    function snapPointToRulerIfClose(px, py) {
        const r = AppState.ruler;
        const cx = r.x + 340;
        const cy = r.y + 38;
        const rad = (r.angleDeg * Math.PI) / 180;
        const cos = Math.cos(-rad);
        const sin = Math.sin(-rad);

        // Punkt ins lokale Koordinatensystem des Lineals rotieren
        const dx = px - cx;
        const dy = py - cy;
        const localX = dx * cos - dy * sin;
        const localY = dx * sin + dy * cos;

        // Obere Kante bei localY = -38, untere Kante bei localY = +38
        const snapThreshold = 26;
        if (Math.abs(localX) <= 350) {
            let targetLocalY = null;
            if (Math.abs(localY - (-38)) < snapThreshold) {
                targetLocalY = -39;
            } else if (Math.abs(localY - 38) < snapThreshold) {
                targetLocalY = 39;
            }
            if (targetLocalY !== null) {
                const cosBack = Math.cos(rad);
                const sinBack = Math.sin(rad);
                return {
                    x: cx + localX * cosBack - targetLocalY * sinBack,
                    y: cy + localX * sinBack + targetLocalY * cosBack
                };
            }
        }
        return null;
    }

    function initCanvasPointerEngine() {
        const viewport = DOM.canvasViewport;
        const canvas = DOM.uiCanvas;

        // 1. Windows Ink Rechtsklick-Ring, Textauswahl & Drag-Verhalten kompromisslos blockieren
        // (Ausnahme: im aktiven Rich-Text-Editor muss Textmarkieren & Rechtsklick-Menü funktionieren!)
        ['contextmenu', 'selectstart', 'dragstart'].forEach(evtName => {
            viewport.addEventListener(evtName, (e) => {
                if (e.target && (e.target.isContentEditable || (e.target.closest && e.target.closest('.inline-text-editor-wrap')))) {
                    return;
                }
                e.preventDefault();
                return false;
            }, { passive: false });
        });

        // 2. UI-Toolbar & Sidebar Palm-Shield: Blockiere Touch-Events auf Header & Sidebar während Stifteingabe
        const shieldZones = document.querySelectorAll('.palm-shield-zone');
        shieldZones.forEach(zone => {
            ['pointerdown', 'pointermove', 'touchstart'].forEach(evtName => {
                zone.addEventListener(evtName, (e) => {
                    const isTouch = (e.pointerType === 'touch') || (e.type === 'touchstart');
                    if (isTouch && (AppState.isPenDrawing || (performance.now() - AppState.lastPenActivityTime < PALM_SHIELD_COOLDOWN_MS))) {
                        e.stopImmediatePropagation();
                        e.preventDefault();
                    }
                }, { capture: true, passive: false });
            });
        });

        // 3. Pointer-Events auf dem Viewport / Canvas (inkl. iPad Apple Pencil touchstart preventDefault!)
        // KRITISCH FÜR IPAD SAFARI (iOS 14-18):
        // Wenn bei kurzem Anheben des Apple Pencils (< 1cm) der nächste Strich beginnt,
        // schickt iOS Safari parallel ein touchstart/pointerdown. Ohne direktes touchstart->preventDefault()
        // auf dem Canvas-Element verschluckt iOS WebKit den Beginn des nächsten Pencil-Strichs!
        const blockPencilGestureDelay = (ev) => {
            if (ev.target === canvas || ev.target === viewport || viewport.contains(ev.target)) {
                if (!ev.target.closest('.inline-text-editor-wrap') &&
                    !ev.target.closest('.lasso-floating-bar') &&
                    !ev.target.closest('.floating-page-badge') &&
                    !ev.target.closest('.interactive-ruler') &&
                    !ev.target.closest('.interactive-geodreieck') &&
                    !ev.target.closest('.interactive-compass')) {
                    ev.preventDefault();
                }
            }
        };
        canvas.addEventListener('touchstart', blockPencilGestureDelay, { passive: false });
        canvas.addEventListener('touchmove', blockPencilGestureDelay, { passive: false });

        viewport.addEventListener('pointerdown', onViewportPointerDown, { passive: false });
        viewport.addEventListener('pointermove', onViewportPointerMove, { passive: false });
        window.addEventListener('pointerup', onViewportPointerUp, { passive: false });
        window.addEventListener('pointercancel', onViewportPointerCancel, { passive: false });
        window.addEventListener('resize', () => {
            cachedCanvasRect = null;
            if (AppState.currentNotebook) {
                applyViewportTransform();
            }
        });

        // Mausrad-Zoom / Durchgängiges Scrollen am PC
        viewport.addEventListener('wheel', (e) => {
            e.preventDefault();
            if (e.ctrlKey) {
                if (!AppState.isZoomLocked) {
                    const factor = e.deltaY < 0 ? 1.08 : 0.92;
                    setZoom(AppState.viewZoom * factor);
                }
            } else {
                AppState.viewPanX -= e.deltaX;
                AppState.viewPanY -= e.deltaY;
                applyViewportTransform();
            }
        }, { passive: false });

        initCanvasScrollbar();
    }

    function onViewportPointerDown(e) {
        // Ignoriere Klicks auf eingebettete HTML-Editoren (Inline-Text / Rich-Text-Toolbar / Lineal / Lasso- & Bild-Menü / Labor-Panels / Widgets / Scrollbalken)
        if (e.target.closest('.inline-text-editor-wrap') ||
            e.target.closest('.rich-text-floating-toolbar') ||
            e.target.closest('.lasso-floating-bar') ||
            e.target.closest('.floating-page-badge') ||
            e.target.closest('.canvas-scrollbar') ||
            e.target.closest('.zoom-controls') ||
            e.target.closest('.interactive-ruler') ||
            e.target.closest('.interactive-geodreieck') ||
            e.target.closest('.interactive-compass') ||
            e.target.closest('.lab-floating-panel') ||
            e.target.closest('.sticker-picker-popover') ||
            e.target.closest('.classroom-widget') ||
            e.target.closest('.widget-menu-popover')) {
            return;
        }

        // FALL A: TOUCH-KONTAKT -> NIEMALS ZEICHNEN!
        // Ausnahme: Wenn das Bild- oder Labor-Werkzeug aktiv ist oder ein Bild/Laborgerät ausgewählt ist,
        // darf 1-Finger-Touch das Element antippen, verschieben, drehen oder skalieren!
        // Beim Schreiben (Stift-Modus) bleibt 1-Finger-Touch (Handballen) komplett ignoriert.
        if (e.pointerType === 'touch') {
            e.preventDefault();
            if (AppState.isPenDrawing) {
                return;
            }
            AppState.touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (AppState.touchPointers.size === 1 && (AppState.activeTool === 'select' || AppState.selectedObject)) {
                refreshCanvasRectCache();
                const pt = clientToPageCoords(e.clientX, e.clientY);
                if (tryStartSelectToolInteraction(e.pointerId, pt, AppState.activeTool === 'select')) {
                    AppState.pinchState = null;
                    return;
                }
            }
            if (AppState.touchPointers.size === 1 && (AppState.activeTool === 'lab' || AppState.selectedLabId)) {
                refreshCanvasRectCache();
                const pt = clientToPageCoords(e.clientX, e.clientY);
                if (tryStartLabInteraction(e.pointerId, pt, AppState.activeTool === 'lab')) {
                    AppState.pinchState = null;
                    return;
                }
            }
            if (AppState.touchPointers.size === 1 && (AppState.activeTool === 'image' || AppState.selectedImageId)) {
                refreshCanvasRectCache();
                const pt = clientToPageCoords(e.clientX, e.clientY);
                if (tryStartImageInteraction(e.pointerId, pt, AppState.activeTool === 'image')) {
                    AppState.pinchState = null;
                    return;
                }
            }
            if (AppState.touchPointers.size === 2) {
                AppState.imageDragState = null;
                AppState.labDragState = null;
                AppState.objectDragState = null;
                startTwoFingerPinchPan();
            } else {
                AppState.pinchState = null;
            }
            return;
        }

        // FALL B: STIFT (e.pointerType === 'pen') ODER MAUS (e.pointerType === 'mouse')
        if (e.pointerType !== 'pen' && e.pointerType !== 'mouse') {
            return;
        }

        // MAUS-PANNING: Rechte Maustaste (button 2), Mittlere Maustaste (button 1) oder Leertaste + Klick
        if (e.pointerType === 'mouse' && (e.button === 2 || e.button === 1 || AppState.isSpacePressed)) {
            e.preventDefault();
            AppState.mousePanState = {
                pointerId: e.pointerId,
                startClientX: e.clientX,
                startClientY: e.clientY,
                startPanX: AppState.viewPanX,
                startPanY: AppState.viewPanY
            };
            try { DOM.canvasViewport.setPointerCapture(e.pointerId); } catch (_) {}
            setCanvasCursor('grabbing');
            return;
        }

        // WICHTIG FÜR SCHNELLE HANDSCHRIFT AUF WACOM CINTIQ 22:
        // Falls vom vorherigen Buchstaben/Strich noch ein unvollendeter Strich offen war
        // (z. B. weil Absetzen + Wiederaufsetzen innerhalb von < 2ms passierte),
        // schließen wir den alten Strich sofort sauber ab und starten nahtlos den neuen Strich!
        if (AppState.isPenDrawing) {
            finalizeCurrentPenAction();
        }

        e.preventDefault();
        activatePalmShield();
        // Falls der Nutzer direkt auf eine sichtbare Nachbarseite im Scroll-Stack tippt/schreibt, sofort umschalten
        ensurePageActiveAtClientY(e.clientY);
        refreshCanvasRectCache();

        // Laufende Touch-Gesten sofort abbrechen, sobald der Stift aufsetzt
        AppState.touchPointers.clear();
        AppState.pinchState = null;

        AppState.activePenPointerId = e.pointerId;
        AppState.isPenDrawing = true;
        // WICHTIG FÜR IPAD SAFARI: KEIN setPointerCapture für 'pen' aufrufen!
        // In iOS Safari blockiert setPointerCapture nach einem schnellen Absetzen die Registrierung
        // des direkt nachfolgenden Apple-Pencil-Strichs!
        if (e.pointerType === 'mouse') {
            try {
                DOM.canvasViewport.setPointerCapture(e.pointerId);
            } catch (_) {}
        }

        // Wacom Pro Pen 2 Hardware-Radierer-Erkennung (Stift-Rückseite / Seitentaste: buttons === 32 oder button === 5)
        AppState.tempHardwareEraser = (e.buttons === 32 || e.button === 5 || (e.buttons & 32) === 32);

        const pt = clientToPageCoords(e.clientX, e.clientY);
        const effectiveTool = AppState.tempHardwareEraser ? 'eraser' : AppState.activeTool;

        if (effectiveTool === 'eraser') {
            saveHistorySnapshot();
            performEraseAtPoint(pt.x, pt.y);
            AppState.lastMovePoint = pt;
            return;
        }

        if (effectiveTool === 'laser') {
            addLaserPoint(pt.x, pt.y);
            return;
        }

        if (effectiveTool === 'text') {
            // Wenn bereits ein Textfeld offen ist, schließt ein Klick außerhalb es sauber ab
            // (verhindert auch versehentliches Neu-Erstellen nach Dropdown-Klicks)
            if (AppState.editingTextObj) {
                commitInlineTextIfActive();
                AppState.isPenDrawing = false;
                AppState.activePenPointerId = null;
                return;
            }
            const pageData = getCurrentPageData();
            let hitText = null;
            if (pageData && Array.isArray(pageData.texts)) {
                for (let i = pageData.texts.length - 1; i >= 0; i--) {
                    const t = pageData.texts[i];
                    const tw = t.w || 200;
                    const th = t.h || 60;
                    if (pt.x >= t.x && pt.x <= t.x + tw && pt.y >= t.y && pt.y <= t.y + th) {
                        hitText = t;
                        break;
                    }
                }
            }
            if (hitText) {
                openInlineTextEditorAt(hitText.x, hitText.y, hitText);
            } else {
                openInlineTextEditorAt(pt.x, pt.y, null);
            }
            AppState.isPenDrawing = false;
            AppState.activePenPointerId = null;
            return;
        }

        if (effectiveTool === 'select') {
            if (AppState.editingTextObj) {
                commitInlineTextIfActive();
                AppState.isPenDrawing = false;
                AppState.activePenPointerId = null;
                return;
            }
            if (tryStartSelectToolInteraction(e.pointerId, pt, true)) {
                return;
            }
            AppState.isPenDrawing = false;
            AppState.activePenPointerId = null;
            clearAllSelectionsForHandTool();
            return;
        }

        if (AppState.selectedObject && effectiveTool !== 'eraser' && effectiveTool !== 'laser') {
            if (tryStartObjectInteraction(e.pointerId, pt, false)) {
                return;
            }
            clearObjectSelection();
        }

        if (effectiveTool === 'lab') {
            if (tryStartLabInteraction(e.pointerId, pt, true)) {
                return;
            }
            AppState.isPenDrawing = false;
            AppState.activePenPointerId = null;
            if (AppState.selectedLabId) {
                AppState.selectedLabId = null;
                if (window.WebNotesLab) window.WebNotesLab.syncLabInspectorUI();
                drawUIOverlay();
            }
            return;
        }

        if (AppState.selectedLabId && effectiveTool !== 'eraser' && effectiveTool !== 'laser') {
            if (tryStartLabInteraction(e.pointerId, pt, false)) {
                return;
            }
            AppState.selectedLabId = null;
            if (window.WebNotesLab) window.WebNotesLab.syncLabInspectorUI();
            drawUIOverlay();
        }

        if (effectiveTool === 'image') {
            if (tryStartImageInteraction(e.pointerId, pt, true)) {
                return;
            }
            AppState.isPenDrawing = false;
            AppState.activePenPointerId = null;
            // Falls kein Bild getroffen wurde und vorher keins aktiv war, Datei-Dialog öffnen
            if (!AppState.selectedImageId) {
                document.getElementById('hidden-image-input').click();
            } else {
                AppState.selectedImageId = null;
                drawUIOverlay();
            }
            return;
        }

        // Auch im Lasso-Modus oder bei aktiv ausgewähltem Bild direkt auf Griffe/Bild reagieren
        if (AppState.selectedImageId && effectiveTool !== 'eraser' && effectiveTool !== 'laser') {
            if (tryStartImageInteraction(e.pointerId, pt, false)) {
                return;
            }
            AppState.selectedImageId = null;
            drawUIOverlay();
        }

        if (effectiveTool === 'lasso') {
            handleLassoPointerDown(pt);
            return;
        }

        if (effectiveTool === 'shapes' || (effectiveTool === 'pen' && AppState.penSubMode === 'shape_draw')) {
            saveHistorySnapshot();
            const shapeKind = AppState.shapeType || 'line';
            AppState.activeShapeDraft = {
                id: 'shp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                shapeType: shapeKind,
                color: AppState.activeColor,
                width: getCurrentStrokeWidth(),
                x1: pt.x,
                y1: pt.y,
                x2: pt.x,
                y2: pt.y
            };
            if (shapeKind === 'info_box') {
                AppState.activeShapeDraft.label = AppState.boxLabel || '';
                AppState.activeShapeDraft.radius = typeof AppState.boxRadius === 'number' ? AppState.boxRadius : 14;
                AppState.activeShapeDraft.labelSize = typeof AppState.boxLabelSize === 'number' ? AppState.boxLabelSize : 20;
                if (AppState.shapeFillColor && AppState.shapeFillColor !== 'none') {
                    AppState.activeShapeDraft.fillColor = AppState.shapeFillColor;
                    AppState.activeShapeDraft.fillOpacity = AppState.shapeFillOpacity;
                }
            } else if (shapeKind === 'rect' || shapeKind === 'ellipse' || shapeKind === 'callout') {
                if (AppState.shapeFillColor && AppState.shapeFillColor !== 'none') {
                    AppState.activeShapeDraft.fillColor = AppState.shapeFillColor;
                    AppState.activeShapeDraft.fillOpacity = AppState.shapeFillOpacity;
                }
            }
            drawUIOverlay();
            return;
        }

        // Standard: Stift (Kugelschreiber oder Multiply-Textmarker)
        // Falls gerade ein Thumbnail-Timer lief, sofort abbrechen, damit 0% CPU-Last beim Schreiben entsteht
        if (thumbRefreshTimer) clearTimeout(thumbRefreshTimer);

        saveHistorySnapshot();
        const mode = AppState.penSubMode === 'highlighter' ? 'highlighter' : 'ballpoint';
        AppState.currentStroke = {
            id: 'str_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            mode,
            color: AppState.activeColor,
            width: getCurrentStrokeWidth(),
            points: [{ x: pt.x, y: pt.y, t: performance.now() }],
            isSnappedLine: false
        };
        AppState.lastMovePoint = { x: pt.x, y: pt.y };

        renderActiveStrokeLive();
        scheduleHoldToSnapTimer();
    }

    function onViewportPointerMove(e) {
        if (e.pointerType === 'pen') {
            // Auch im Hover-Zustand über dem Wacom Cintiq 22 den Palm-Shield aktiv halten!
            activatePalmShield();
        }

        // FALL A: 1-FINGER BILD-/LABOR-TRANSFORMATION ODER 2-FINGER-TOUCH PAN & PINCH-TO-ZOOM
        if (e.pointerType === 'touch') {
            if (AppState.objectDragState && e.pointerId === AppState.objectDragState.pointerId) {
            e.preventDefault();
            updateObjectInteraction(clientToPageCoords(e.clientX, e.clientY));
            return;
        }

        if (AppState.labDragState && e.pointerId === AppState.labDragState.pointerId) {
                e.preventDefault();
                updateLabInteraction(clientToPageCoords(e.clientX, e.clientY));
                return;
            }
            if (AppState.imageDragState && e.pointerId === AppState.imageDragState.pointerId) {
                e.preventDefault();
                updateImageInteraction(clientToPageCoords(e.clientX, e.clientY));
                return;
            }
            if (AppState.isPenDrawing) return;
            if (!AppState.touchPointers.has(e.pointerId)) return;
            e.preventDefault();
            AppState.touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (AppState.touchPointers.size === 2 && AppState.pinchState) {
                updateTwoFingerPinchPan();
            }
            return;
        }

        if (AppState.objectDragState && e.pointerId === AppState.objectDragState.pointerId) {
            e.preventDefault();
            updateObjectInteraction(clientToPageCoords(e.clientX, e.clientY));
            return;
        }

        if (AppState.labDragState && e.pointerId === AppState.labDragState.pointerId) {
            e.preventDefault();
            updateLabInteraction(clientToPageCoords(e.clientX, e.clientY));
            return;
        }

        if (AppState.imageDragState && e.pointerId === AppState.imageDragState.pointerId) {
            e.preventDefault();
            updateImageInteraction(clientToPageCoords(e.clientX, e.clientY));
            return;
        }

        // FALL B: AKTIVER STIFT / MAUS
        if (e.pointerType !== 'pen' && e.pointerType !== 'mouse') {
            return;
        }

        // Aktives Maus-Panning (Rechte/Mittlere Maustaste oder Leertaste+Ziehen)
        if (AppState.mousePanState && e.pointerId === AppState.mousePanState.pointerId) {
            e.preventDefault();
            AppState.viewPanX = AppState.mousePanState.startPanX + (e.clientX - AppState.mousePanState.startClientX);
            AppState.viewPanY = AppState.mousePanState.startPanY + (e.clientY - AppState.mousePanState.startClientY);
            applyViewportTransform();
            return;
        }

        // Solange der Rich-Text-Editor offen ist oder der Zeiger über Editor/Toolbar liegt,
        // niemals den Wacom-Schnellschreib-Fallback auslösen (sonst wird Textmarkieren mit der Maus blockiert!)
        if (AppState.editingTextObj ||
            (e.target && e.target.closest && (
                e.target.closest('.inline-text-editor-wrap') ||
                e.target.closest('.rich-text-floating-toolbar')
            ))) {
            return;
        }

        // WACOM SCHNELLSCHREIB-FALLBACK:
        // Falls der Stift ganz kurz (< 2mm) angehoben und wieder aufgesetzt wurde und Windows Ink
        // statt pointerdown direkt pointermove mit e.buttons > 0 oder e.pressure > 0 feuert,
        // starten wir sofort nahtlos den neuen Strich, damit kein einziger Buchstabe verschluckt wird!
        const isPenPressed = (e.buttons > 0) || (e.pointerType === 'pen' && e.pressure > 0.005);
        if (!AppState.isPenDrawing && isPenPressed) {
            onViewportPointerDown(e);
            return;
        }

        if (!AppState.isPenDrawing) {
            return;
        }
        // Falls sich die pointerId des Stifts beim schnellen Absetzen geändert hat, nahtlos übernehmen
        if (e.pointerId !== AppState.activePenPointerId && (e.pointerType === 'pen' || e.pointerType === 'mouse')) {
            AppState.activePenPointerId = e.pointerId;
        }
        e.preventDefault();

        const effectiveTool = AppState.tempHardwareEraser ? 'eraser' : AppState.activeTool;

        // 240Hz Coalesced Sub-Pixel Events auslesen
        const coalesced = (typeof e.getCoalescedEvents === 'function') ? e.getCoalescedEvents() : [e];
        const eventsToProcess = (coalesced && coalesced.length > 0) ? coalesced : [e];

        if (effectiveTool === 'eraser') {
            let anyChanged = false;
            for (const ev of eventsToProcess) {
                const p = clientToPageCoords(ev.clientX, ev.clientY);
                if (performEraseSegment(AppState.lastMovePoint || p, p, true)) {
                    anyChanged = true;
                }
                AppState.lastMovePoint = p;
            }
            if (anyChanged) {
                scheduleEraserRedraw();
            }
            return;
        }

        if (effectiveTool === 'laser') {
            for (const ev of eventsToProcess) {
                const p = clientToPageCoords(ev.clientX, ev.clientY);
                addLaserPoint(p.x, p.y);
            }
            return;
        }

        if (effectiveTool === 'lasso') {
            const p = clientToPageCoords(e.clientX, e.clientY);
            handleLassoPointerMove(p);
            return;
        }

        if (AppState.activeShapeDraft) {
            const p = clientToPageCoords(e.clientX, e.clientY);
            const useAngleSnap = (AppState.activeShapeDraft.shapeType === 'line' || AppState.activeShapeDraft.shapeType === 'arrow');
            const targetPt = useAngleSnap
                ? applyAngleSnapIfNear(AppState.activeShapeDraft.x1, AppState.activeShapeDraft.y1, p.x, p.y)
                : p;
            AppState.activeShapeDraft.x2 = targetPt.x;
            AppState.activeShapeDraft.y2 = targetPt.y;
            drawUIOverlay();
            return;
        }

        if (!AppState.currentStroke) return;

        // Falls der Strich bereits durch 450ms Hold-to-Snap in eine perfekte gerade Linie eingerastet ist:
        // "Gummiband"-Modus mit sanftem Winkel-Snapping bei 0°, 45°, 90° (±3° Toleranz)
        if (AppState.currentStroke.isSnappedLine) {
            const latestEv = eventsToProcess[eventsToProcess.length - 1];
            const rawEnd = clientToPageCoords(latestEv.clientX, latestEv.clientY);
            const startPt = AppState.currentStroke.points[0];
            const snappedEnd = applyAngleSnapIfNear(startPt.x, startPt.y, rawEnd.x, rawEnd.y);
            AppState.currentStroke.points = [
                startPt,
                { x: snappedEnd.x, y: snappedEnd.y, t: performance.now() }
            ];
            renderActiveStrokeLive();
            return;
        }

        // Reguläres Freihand-Zeichnen mit Sub-Pixel-Präzision (OHNE Math.round()!)
        let movedSignificantly = false;
        const pts = AppState.currentStroke.points;
        const prevStartIdx = pts.length;

        for (const ev of eventsToProcess) {
            const pt = clientToPageCoords(ev.clientX, ev.clientY);
            const prev = pts[pts.length - 1];
            const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);

            if (dist >= 1.5) {
                pts.push({ x: pt.x, y: pt.y, t: performance.now() });
            }
            if (AppState.lastMovePoint && Math.hypot(pt.x - AppState.lastMovePoint.x, pt.y - AppState.lastMovePoint.y) >= HOLD_RADIUS_PX) {
                movedSignificantly = true;
                AppState.lastMovePoint = { x: pt.x, y: pt.y };
            }
        }

        if (movedSignificantly) {
            scheduleHoldToSnapTimer();
        }

        // ULTRA-SCHNELLES INKREMENTELLES SEGMENT-RENDERING FÜR PC & IPAD (0ms LAG!):
        // Beim Kugelschreiber löschen wir NICHT bei jedem Move das 3,5-MP-Canvas (clearRect),
        // sondern zeichnen nur das neu hinzugekommene Bézier-Teilstück!
        if (AppState.currentStroke.mode !== 'highlighter' && pts.length > prevStartIdx) {
            renderIncrementalPenSegments(prevStartIdx);
        } else {
            renderActiveStrokeLive();
        }
    }

    function finalizeCurrentPenAction() {
        clearHoldToSnapTimer();
        const effectiveTool = AppState.tempHardwareEraser ? 'eraser' : AppState.activeTool;

        if (effectiveTool === 'lasso') {
            handleLassoPointerUp();
        } else if (AppState.activeShapeDraft) {
            const pageData = getCurrentPageData();
            if (pageData) {
                pageData.shapes.push(AppState.activeShapeDraft);
                drawShapeObject(mainCtx, AppState.activeShapeDraft);
                triggerPageAutoSave();
            }
            AppState.activeShapeDraft = null;
            uiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
            scheduleThumbnailRefresh(AppState.currentPageIndex);
        } else if (AppState.currentStroke) {
            const pageData = getCurrentPageData();
            const finishedStroke = AppState.currentStroke;
            AppState.currentStroke = null;

            if (pageData && finishedStroke.points.length > 0) {
                // GoodNotes-artige, eckenerhaltende Kurvenglättung für sauberes Schriftbild
                if (!finishedStroke.isSnappedLine && finishedStroke.points.length >= 4) {
                    finishedStroke.points = smoothStrokePointsKeepCorners(finishedStroke.points);
                }
                pageData.strokes.push(finishedStroke);
                // ZUERST den fertigen Strich auf mainCtx zeichnen, DANN erst uiCtx/hiCtx leeren!
                // Dadurch verschwindet der Strich beim Absetzen nicht für einen Frame.
                drawSmoothStrokeOnContext(mainCtx, finishedStroke);
                triggerPageAutoSave();
            }
            hiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
            uiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
            scheduleThumbnailRefresh(AppState.currentPageIndex);
        } else if (effectiveTool === 'eraser') {
            if (eraserRedrawRafId !== null) {
                cancelAnimationFrame(eraserRedrawRafId);
                eraserRedrawRafId = null;
                redrawMainCanvasForEraser();
            }
            triggerPageAutoSave();
            scheduleThumbnailRefresh(AppState.currentPageIndex);
        }

        AppState.isPenDrawing = false;
        AppState.activePenPointerId = null;
        AppState.tempHardwareEraser = false;
        activatePalmShield();
    }

    /**
     * GoodNotes-artige, eckenerhaltende 3-Punkt-Glättung:
     * Entfernt Sensor-Mikrozittern an Bögen, behält aber scharfe Buchstabenecken (z. B. t, M, 1)
     * sowie exakten Start- und Endpunkt bei.
     */
    function smoothStrokePointsKeepCorners(points) {
        if (!points || points.length < 4) return points;
        let current = points.map(p => ({ x: p.x, y: p.y, t: p.t }));

        for (let pass = 0; pass < 2; pass++) {
            const next = [current[0]];
            for (let i = 1; i < current.length - 1; i++) {
                const prev = current[i - 1];
                const curr = current[i];
                const nxt = current[i + 1];

                const v1x = curr.x - prev.x;
                const v1y = curr.y - prev.y;
                const v2x = nxt.x - curr.x;
                const v2y = nxt.y - curr.y;
                const len1 = Math.hypot(v1x, v1y);
                const len2 = Math.hypot(v2x, v2y);

                let isSharpCorner = false;
                if (len1 > 0.5 && len2 > 0.5) {
                    const cosAngle = (v1x * v2x + v1y * v2y) / (len1 * len2);
                    // Winkeländerung > ~50° -> scharfe Ecke erhalten!
                    if (cosAngle < 0.64) {
                        isSharpCorner = true;
                    }
                }

                if (isSharpCorner) {
                    next.push(curr);
                } else {
                    next.push({
                        x: prev.x * 0.22 + curr.x * 0.56 + nxt.x * 0.22,
                        y: prev.y * 0.22 + curr.y * 0.56 + nxt.y * 0.22,
                        t: curr.t
                    });
                }
            }
            next.push(current[current.length - 1]);
            current = next;
        }
        return current;
    }

    function onViewportPointerUp(e) {
        if (AppState.objectDragState && e.pointerId === AppState.objectDragState.pointerId) {
            finishObjectInteraction();
            AppState.isPenDrawing = false;
            AppState.activePenPointerId = null;
            if (e.pointerType === 'touch') {
                AppState.touchPointers.delete(e.pointerId);
            }
            return;
        }

        if (AppState.labDragState && e.pointerId === AppState.labDragState.pointerId) {
            finishLabInteraction();
            AppState.isPenDrawing = false;
            AppState.activePenPointerId = null;
            if (e.pointerType === 'touch') {
                AppState.touchPointers.delete(e.pointerId);
            }
            return;
        }

        if (AppState.imageDragState && e.pointerId === AppState.imageDragState.pointerId) {
            finishImageInteraction();
            AppState.isPenDrawing = false;
            AppState.activePenPointerId = null;
            if (e.pointerType === 'touch') {
                AppState.touchPointers.delete(e.pointerId);
            }
            return;
        }

        if (e.pointerType === 'touch') {
            AppState.touchPointers.delete(e.pointerId);
            if (AppState.touchPointers.size < 2) {
                AppState.pinchState = null;
            }
            return;
        }

        if (AppState.mousePanState && e.pointerId === AppState.mousePanState.pointerId) {
            AppState.mousePanState = null;
            setCanvasCursor(AppState.isSpacePressed ? 'grab' : getToolCanvasCursor(AppState.activeTool));
            try {
                if (DOM.canvasViewport.hasPointerCapture(e.pointerId)) {
                    DOM.canvasViewport.releasePointerCapture(e.pointerId);
                }
            } catch (_) {}
            return;
        }

        if (e.pointerType !== 'pen' && e.pointerType !== 'mouse') {
            return;
        }

        if (!AppState.isPenDrawing) {
            return;
        }

        // Letzten Endpunkt beim Absetzen noch mitnehmen (wichtig für i-Punkte und kurze Striche!)
        if (AppState.currentStroke && !AppState.currentStroke.isSnappedLine && typeof e.clientX === 'number') {
            const pt = clientToPageCoords(e.clientX, e.clientY);
            const pts = AppState.currentStroke.points;
            if (pts.length === 1 || Math.hypot(pt.x - pts[pts.length - 1].x, pt.y - pts[pts.length - 1].y) >= 0.1) {
                pts.push({ x: pt.x, y: pt.y, t: performance.now() });
            }
        }

        try {
            if (DOM.canvasViewport.hasPointerCapture(e.pointerId)) {
                DOM.canvasViewport.releasePointerCapture(e.pointerId);
            }
        } catch (_) {}

        finalizeCurrentPenAction();
    }

    function onViewportPointerCancel(e) {
        if (e.pointerType === 'touch') {
            AppState.touchPointers.delete(e.pointerId);
            if (AppState.touchPointers.size < 2) {
                AppState.pinchState = null;
            }
            return;
        }
        // WICHTIG: Wenn Windows Ink durch einen gleichzeitigen Handballen-Kontakt ein pointercancel
        // feuert, obwohl der Stift noch drückt, verwerfen wir den laufenden Strich NICHT, sondern
        // sichern die bis dahin geschriebenen Punkte sofort auf der Seite!
        if (AppState.isPenDrawing) {
            finalizeCurrentPenAction();
        }
    }

    // =========================================================================
    // 8. HOLD-TO-SNAP (450 MS) & LIVE-MARKER OHNE SELBST-ABDUNKELN
    // =========================================================================
    function scheduleHoldToSnapTimer() {
        clearHoldToSnapTimer();
        if (!AppState.currentStroke || AppState.currentStroke.isSnappedLine) return;

        AppState.holdSnapTimer = setTimeout(() => {
            if (!AppState.currentStroke || !AppState.isPenDrawing) return;
            const pts = AppState.currentStroke.points;
            if (pts.length < 3) return;

            const startPt = pts[0];
            const endPt = pts[pts.length - 1];
            const totalLen = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y);

            // Nur einrasten, wenn der Strich eine Mindestlänge hat
            if (totalLen > 18) {
                const snappedEnd = applyAngleSnapIfNear(startPt.x, startPt.y, endPt.x, endPt.y);
                AppState.currentStroke.isSnappedLine = true;
                AppState.currentStroke.points = [
                    { x: startPt.x, y: startPt.y, t: startPt.t },
                    { x: snappedEnd.x, y: snappedEnd.y, t: performance.now() }
                ];
                renderActiveStrokeLive();
                showCanvasToast('Gerade Linie eingerastet – Stift bewegen zum Ausrichten');
            }
        }, HOLD_TO_SNAP_MS);
    }

    function clearHoldToSnapTimer() {
        if (AppState.holdSnapTimer) {
            clearTimeout(AppState.holdSnapTimer);
            AppState.holdSnapTimer = null;
        }
    }

    /**
     * Sanftes Winkel-Snapping bei 0°, 45°, 90°, 135°, 180° innerhalb von ±3° Toleranz
     */
    function applyAngleSnapIfNear(x1, y1, x2, y2) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const dist = Math.hypot(dx, dy);
        if (dist < 8) return { x: x2, y: y2, snappedAngle: null };

        const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
        const snapTargets = [-180, -135, -90, -45, 0, 45, 90, 135, 180];
        const toleranceDeg = 3.0;

        for (const target of snapTargets) {
            if (Math.abs(rawDeg - target) <= toleranceDeg) {
                const rad = (target * Math.PI) / 180;
                return {
                    x: x1 + Math.cos(rad) * dist,
                    y: y1 + Math.sin(rad) * dist,
                    snappedAngle: target
                };
            }
        }
        return { x: x2, y: y2, snappedAngle: null };
    }

    /**
     * Inkrementelles O(1) Segment-Rendering während des Schreibens:
     * Zeichnet nur die neuen Punkte seit dem letzten Event ohne clearRect(1120, 1584)!
     */
    function renderIncrementalPenSegments(prevLen) {
        const stroke = AppState.currentStroke;
        if (!stroke || stroke.points.length < 2) return;
        const pts = stroke.points;

        uiCtx.save();
        uiCtx.lineCap = 'round';
        uiCtx.lineJoin = 'round';
        uiCtx.lineWidth = stroke.width;
        uiCtx.strokeStyle = stroke.color;
        uiCtx.beginPath();

        const startIdx = Math.max(1, prevLen - 1);
        for (let i = startIdx; i < pts.length; i++) {
            const p0 = pts[i - 1];
            const p1 = pts[i];
            if (i >= 2) {
                const pPrev = pts[i - 2];
                const midPrevX = (pPrev.x + p0.x) * 0.5;
                const midPrevY = (pPrev.y + p0.y) * 0.5;
                const midCurrX = (p0.x + p1.x) * 0.5;
                const midCurrY = (p0.y + p1.y) * 0.5;
                uiCtx.moveTo(midPrevX, midPrevY);
                uiCtx.quadraticCurveTo(p0.x, p0.y, midCurrX, midCurrY);
            } else {
                const midX = (p0.x + p1.x) * 0.5;
                const midY = (p0.y + p1.y) * 0.5;
                uiCtx.moveTo(p0.x, p0.y);
                uiCtx.lineTo(midX, midY);
            }
        }
        uiCtx.stroke();
        uiCtx.restore();
    }

    /**
     * Live-Rendering des laufenden Striches (für Marker, ersten Punkt oder nach Hold-to-Snap):
     */
    function renderActiveStrokeLive() {
        const stroke = AppState.currentStroke;
        if (!stroke) return;

        if (stroke.mode === 'highlighter') {
            hiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
            hiCtx.save();
            hiCtx.lineCap = 'round';
            hiCtx.lineJoin = 'round';
            hiCtx.lineWidth = stroke.width;
            hiCtx.strokeStyle = stroke.color;
            hiCtx.globalAlpha = 1.0; // Die 35% Deckkraft + multiply übernimmt der CSS-Layer #highlighter-stroke-canvas!
            traceSmoothBezierPath(hiCtx, stroke.points);
            hiCtx.stroke();
            hiCtx.restore();
        } else {
            uiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
            uiCtx.save();
            uiCtx.lineCap = 'round';
            uiCtx.lineJoin = 'round';
            uiCtx.lineWidth = stroke.width;
            uiCtx.strokeStyle = stroke.color;
            traceSmoothBezierPath(uiCtx, stroke.points);
            uiCtx.stroke();
            uiCtx.restore();
        }
    }

    // =========================================================================
    // 9. ZWEI-FINGER-TOUCH PAN & PINCH-TO-ZOOM (1-FINGER IGNORIERT!)
    // =========================================================================
    function startTwoFingerPinchPan() {
        const pts = Array.from(AppState.touchPointers.values());
        if (pts.length !== 2) return;
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;
        AppState.pinchState = {
            startDist: Math.max(20, dist),
            startMidX: midX,
            startMidY: midY,
            startZoom: AppState.viewZoom,
            startPanX: AppState.viewPanX,
            startPanY: AppState.viewPanY
        };
    }

    function updateTwoFingerPinchPan() {
        const pts = Array.from(AppState.touchPointers.values());
        if (pts.length !== 2 || !AppState.pinchState) return;

        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;

        if (!AppState.isZoomLocked) {
            const scaleRatio = dist / AppState.pinchState.startDist;
            const newZoom = Math.max(0.35, Math.min(3.0, AppState.pinchState.startZoom * scaleRatio));
            AppState.viewZoom = newZoom;
        }
        AppState.viewPanX = AppState.pinchState.startPanX + (midX - AppState.pinchState.startMidX);
        AppState.viewPanY = AppState.pinchState.startPanY + (midY - AppState.pinchState.startMidY);
        applyViewportTransform();
    }

    function setZoomLocked(locked) {
        AppState.isZoomLocked = Boolean(locked);
        const lockBtn = document.getElementById('btn-zoom-lock');
        const zoomBar = document.getElementById('zoom-controls');
        if (lockBtn) {
            lockBtn.classList.toggle('is-locked', AppState.isZoomLocked);
            lockBtn.setAttribute('aria-pressed', AppState.isZoomLocked ? 'true' : 'false');
            lockBtn.title = AppState.isZoomLocked
                ? 'Zoom entsperren (aktueller Zoomfaktor ist gesperrt)'
                : 'Zoom sperren (verhindert versehentliches Zoomen beim Touch-Scrollen)';
        }
        if (zoomBar) {
            zoomBar.classList.toggle('zoom-is-locked', AppState.isZoomLocked);
        }
        ['btn-zoom-out', 'btn-zoom-reset', 'btn-zoom-in', 'btn-zoom-fit-width'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.disabled = AppState.isZoomLocked;
        });
    }

    function getScrollBounds() {
        const vh = (DOM.canvasViewport && DOM.canvasViewport.clientHeight) || (window.innerHeight - 110);
        const zoom = Math.max(0.1, AppState.viewZoom);
        const totalScaledH = (getTotalDocumentHeight() + 24 + 80) * zoom;
        if (totalScaledH <= vh) {
            const centered = (vh - PAGE_HEIGHT * zoom) * 0.5 - 24 * zoom;
            const maxPanY = Math.max(40, centered + 80);
            const minPanY = Math.min(-40, centered - 80);
            return { minPanY, maxPanY, totalScaledH, vh, scrollableRange: Math.max(0, maxPanY - minPanY), fitsInViewport: true };
        }
        const maxPanY = 24;
        const minPanY = vh - totalScaledH;
        return { minPanY, maxPanY, totalScaledH, vh, scrollableRange: Math.max(0, maxPanY - minPanY), fitsInViewport: false };
    }

    function clampViewPanY() {
        const bounds = getScrollBounds();
        if (AppState.viewPanY > bounds.maxPanY) AppState.viewPanY = bounds.maxPanY;
        if (AppState.viewPanY < bounds.minPanY) AppState.viewPanY = bounds.minPanY;
        return bounds;
    }

    function updateCanvasScrollbar() {
        if (!DOM.canvasScrollbar || !DOM.canvasScrollbarTrack || !DOM.canvasScrollbarThumb) return;
        if (!AppState.currentNotebook) {
            DOM.canvasScrollbar.classList.add('is-hidden');
            return;
        }
        const bounds = getScrollBounds();
        const showBar = !bounds.fitsInViewport && bounds.scrollableRange > 4;
        DOM.canvasScrollbar.classList.toggle('is-hidden', !showBar);
        if (!showBar) return;

        const trackH = DOM.canvasScrollbarTrack.clientHeight || Math.max(120, bounds.vh - 76);
        const visibleRatio = Math.max(0.06, Math.min(1, bounds.vh / Math.max(1, bounds.totalScaledH)));
        const thumbH = Math.max(42, Math.round(trackH * visibleRatio));
        const maxThumbTop = Math.max(0, trackH - thumbH);

        const scrollRatio = bounds.scrollableRange > 0
            ? Math.max(0, Math.min(1, (bounds.maxPanY - AppState.viewPanY) / bounds.scrollableRange))
            : 0;
        const thumbTop = Math.round(scrollRatio * maxThumbTop);

        DOM.canvasScrollbarThumb.style.height = thumbH + 'px';
        DOM.canvasScrollbarThumb.style.transform = `translateY(${thumbTop}px)`;
        DOM.canvasScrollbar.setAttribute('aria-valuenow', String(Math.round(scrollRatio * 100)));

        if (DOM.canvasScrollbarTooltip) {
            const { center } = getVisiblePageRange();
            const total = getPageCount();
            DOM.canvasScrollbarTooltip.textContent = `Seite ${center + 1} / ${total}`;
            DOM.canvasScrollbarTooltip.style.top = Math.round(thumbTop + thumbH * 0.5) + 'px';
        }
    }

    function initCanvasScrollbar() {
        const bar = DOM.canvasScrollbar;
        const track = DOM.canvasScrollbarTrack;
        const thumb = DOM.canvasScrollbarThumb;
        const tooltip = DOM.canvasScrollbarTooltip;
        if (!bar || !track || !thumb || bar.dataset.initialized === '1') return;
        bar.dataset.initialized = '1';

        const applyScrollFromThumbTop = (desiredThumbTop, thumbH, trackH) => {
            const maxThumbTop = Math.max(1, trackH - thumbH);
            const clampedTop = Math.max(0, Math.min(maxThumbTop, desiredThumbTop));
            const ratio = clampedTop / maxThumbTop;
            const bounds = getScrollBounds();
            AppState.viewPanY = bounds.maxPanY - ratio * bounds.scrollableRange;
            applyViewportTransform();
        };

        bar.addEventListener('pointerdown', (e) => {
            if (!AppState.currentNotebook) return;
            e.preventDefault();
            e.stopPropagation();

            const trackRect = track.getBoundingClientRect();
            const thumbRect = thumb.getBoundingClientRect();
            const thumbH = thumbRect.height || 42;
            const trackH = trackRect.height || 1;
            const clickedOnThumb = (e.target === thumb);
            const grabOffset = clickedOnThumb ? (e.clientY - thumbRect.top) : (thumbH * 0.5);

            _scrollbarDragState = {
                pointerId: e.pointerId,
                grabOffset,
                thumbH,
                trackTop: trackRect.top,
                trackH
            };

            bar.classList.add('is-dragging');
            if (tooltip) tooltip.classList.remove('hidden');
            try { bar.setPointerCapture(e.pointerId); } catch (_) {}

            if (!clickedOnThumb) {
                applyScrollFromThumbTop(e.clientY - trackRect.top - grabOffset, thumbH, trackH);
            }
        }, { passive: false });

        bar.addEventListener('pointermove', (e) => {
            if (!_scrollbarDragState || e.pointerId !== _scrollbarDragState.pointerId) return;
            e.preventDefault();
            e.stopPropagation();
            const desiredTop = e.clientY - _scrollbarDragState.trackTop - _scrollbarDragState.grabOffset;
            applyScrollFromThumbTop(desiredTop, _scrollbarDragState.thumbH, _scrollbarDragState.trackH);
        }, { passive: false });

        const endScrollbarDrag = (e) => {
            if (!_scrollbarDragState || e.pointerId !== _scrollbarDragState.pointerId) return;
            _scrollbarDragState = null;
            bar.classList.remove('is-dragging');
            if (tooltip) tooltip.classList.add('hidden');
            try { bar.releasePointerCapture(e.pointerId); } catch (_) {}
            syncVisiblePreviewPages();
            syncActivePageFromScroll();
        };

        bar.addEventListener('pointerup', endScrollbarDrag);
        bar.addEventListener('pointercancel', endScrollbarDrag);
    }

    function fitPageToViewport(force = false) {
        if (AppState.isZoomLocked && !force) return;
        const vw = DOM.canvasViewport.clientWidth || window.innerWidth - 260;
        const vh = DOM.canvasViewport.clientHeight || window.innerHeight - 110;
        const scaleW = (vw - 64) / PAGE_WIDTH;
        const scaleH = (vh - 48) / PAGE_HEIGHT;
        AppState.viewZoom = Math.max(0.4, Math.min(1.35, Math.min(scaleW, scaleH)));
        AppState.viewPanX = (PAGE_WIDTH * (1 - AppState.viewZoom)) / 2;
        AppState.viewPanY = -getPageTop(AppState.currentPageIndex) * AppState.viewZoom;
        applyViewportTransform();
    }

    function fitPageToWidth() {
        if (AppState.isZoomLocked) return;
        const vw = DOM.canvasViewport.clientWidth || window.innerWidth - 260;
        const scaleW = (vw - 56) / PAGE_WIDTH;
        AppState.viewZoom = Math.max(0.35, Math.min(3.0, scaleW));
        AppState.viewPanX = (PAGE_WIDTH * (1 - AppState.viewZoom)) / 2;
        AppState.viewPanY = -getPageTop(AppState.currentPageIndex) * AppState.viewZoom;
        applyViewportTransform();
    }

    function centerPageHorizontally() {
        AppState.viewPanX = (PAGE_WIDTH * (1 - AppState.viewZoom)) / 2;
        applyViewportTransform();
    }

    function centerPageVertically() {
        const vh = DOM.canvasViewport.clientHeight || window.innerHeight - 110;
        const pageTop = getPageTop(AppState.currentPageIndex);
        AppState.viewPanY = (vh - PAGE_HEIGHT * AppState.viewZoom) / 2 - (24 + pageTop) * AppState.viewZoom;
        applyViewportTransform();
    }

    function setZoom(newZoom) {
        if (AppState.isZoomLocked) return;
        const vh = (DOM.canvasViewport && DOM.canvasViewport.clientHeight) || (window.innerHeight - 110);
        const oldZoom = Math.max(0.1, AppState.viewZoom);
        const clampedZoom = Math.max(0.35, Math.min(3.0, newZoom));
        const centerDocY = (vh * 0.5 - AppState.viewPanY) / oldZoom;
        AppState.viewZoom = clampedZoom;
        AppState.viewPanY = vh * 0.5 - centerDocY * clampedZoom;
        applyViewportTransform();
    }

    function applyViewportTransform() {
        clampViewPanY();
        DOM.transformStage.style.transform = `translate(${AppState.viewPanX}px, ${AppState.viewPanY}px) scale(${AppState.viewZoom})`;
        cachedCanvasRect = null;
        const readout = document.getElementById('btn-zoom-reset');
        if (readout) {
            readout.textContent = Math.round(AppState.viewZoom * 100) + '%';
        }
        updateCanvasScrollbar();
        scheduleScrollSync();
    }

    // =========================================================================
    // 10. RADIERER (STRICH-RADIERER & TEIL-RADIERER – AABB & rAF OPTIMIERT)
    // =========================================================================
    const strokeBBoxCache = new WeakMap();

    function getStrokeBBox(stroke) {
        let bb = strokeBBoxCache.get(stroke);
        if (bb) return bb;
        const pts = stroke.points;
        if (!pts || pts.length === 0) {
            bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
            strokeBBoxCache.set(stroke, bb);
            return bb;
        }
        let minX = pts[0].x, maxX = pts[0].x;
        let minY = pts[0].y, maxY = pts[0].y;
        for (let i = 1; i < pts.length; i++) {
            const px = pts[i].x;
            const py = pts[i].y;
            if (px < minX) minX = px;
            else if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            else if (py > maxY) maxY = py;
        }
        bb = { minX, minY, maxX, maxY };
        strokeBBoxCache.set(stroke, bb);
        return bb;
    }

    function performEraseAtPoint(x, y) {
        performEraseSegment({ x, y }, { x, y }, false);
    }

    function performEraseSegment(p1, p2, deferRedraw = false) {
        const pageData = getCurrentPageData();
        if (!pageData) return false;
        const eraseRadius = 16;
        let changed = false;

        const segMinX = p1.x < p2.x ? p1.x : p2.x;
        const segMaxX = p1.x > p2.x ? p1.x : p2.x;
        const segMinY = p1.y < p2.y ? p1.y : p2.y;
        const segMaxY = p1.y > p2.y ? p1.y : p2.y;

        if (AppState.eraserMode === 'stroke') {
            // Strich-Radierer: Löscht den gesamten Vektorpfad, sobald er berührt wird
            const beforeCount = pageData.strokes.length;
            pageData.strokes = pageData.strokes.filter(stroke => {
                const pad = eraseRadius + (stroke.width || 4) * 0.5;
                const bb = getStrokeBBox(stroke);
                if (bb.maxX < segMinX - pad || bb.minX > segMaxX + pad ||
                    bb.maxY < segMinY - pad || bb.minY > segMaxY + pad) {
                    return true;
                }
                return !doesStrokeIntersectSegment(stroke, p1, p2, eraseRadius);
            });
            if (pageData.strokes.length !== beforeCount) changed = true;

            // Auch berührte Formen prüfen
            const beforeShapes = pageData.shapes.length;
            const eraseRadiusSq = eraseRadius * eraseRadius;
            pageData.shapes = pageData.shapes.filter(sh => {
                const dSq = distToSegmentSq(p2, { x: sh.x1, y: sh.y1 }, { x: sh.x2, y: sh.y2 });
                return dSq > eraseRadiusSq;
            });
            if (pageData.shapes.length !== beforeShapes) changed = true;
        } else {
            // Teil-Radierer: Schneidet berührte Punkte aus den Vektorpfaden heraus und teilt sie ggf. in Teilpfade
            const nextStrokes = [];
            const strokes = pageData.strokes;
            const nowTs = Date.now();
            for (let s = 0; s < strokes.length; s++) {
                const stroke = strokes[s];
                const threshold = eraseRadius + (stroke.width || 4) * 0.5;
                const bb = getStrokeBBox(stroke);
                // Schneller AABB-Filter in O(1): unberührte Striche sofort übernehmen
                if (bb.maxX < segMinX - threshold || bb.minX > segMaxX + threshold ||
                    bb.maxY < segMinY - threshold || bb.minY > segMaxY + threshold) {
                    nextStrokes.push(stroke);
                    continue;
                }

                const thresholdSq = threshold * threshold;
                const pts = stroke.points;
                let currentSub = null;
                let strokeSplit = false;
                for (let i = 0; i < pts.length; i++) {
                    const pt = pts[i];
                    if (distToSegmentSq(pt, p1, p2) <= thresholdSq) {
                        if (!strokeSplit) {
                            strokeSplit = true;
                            changed = true;
                            if (i >= 2) {
                                nextStrokes.push({
                                    ...stroke,
                                    id: 'str_' + nowTs + '_' + Math.random().toString(36).slice(2, 6),
                                    points: pts.slice(0, i)
                                });
                            }
                            currentSub = [];
                        } else if (currentSub.length >= 2) {
                            nextStrokes.push({
                                ...stroke,
                                id: 'str_' + nowTs + '_' + Math.random().toString(36).slice(2, 6),
                                points: currentSub
                            });
                            currentSub = [];
                        } else {
                            currentSub.length = 0;
                        }
                    } else if (strokeSplit) {
                        currentSub.push(pt);
                    }
                }
                if (!strokeSplit) {
                    nextStrokes.push(stroke);
                } else if (currentSub && currentSub.length >= 2) {
                    nextStrokes.push({
                        ...stroke,
                        id: 'str_' + nowTs + '_' + Math.random().toString(36).slice(2, 6),
                        points: currentSub
                    });
                }
            }
            if (changed) {
                pageData.strokes = nextStrokes;
            }
        }

        if (changed && !deferRedraw) {
            scheduleEraserRedraw();
        }
        return changed;
    }

    function doesStrokeIntersectSegment(stroke, p1, p2, radius) {
        const threshold = radius + (stroke.width || 4) * 0.5;
        const thresholdSq = threshold * threshold;
        const pts = stroke.points || [];
        for (let i = 0; i < pts.length; i++) {
            if (distToSegmentSq(pts[i], p1, p2) <= thresholdSq) return true;
            if (i > 0 && distToSegmentSq(p2, pts[i - 1], pts[i]) <= thresholdSq) return true;
        }
        return false;
    }

    function distToSegmentSq(p, v, w) {
        const dx = w.x - v.x;
        const dy = w.y - v.y;
        const l2 = dx * dx + dy * dy;
        if (l2 === 0) {
            const ex = p.x - v.x;
            const ey = p.y - v.y;
            return ex * ex + ey * ey;
        }
        let t = ((p.x - v.x) * dx + (p.y - v.y) * dy) / l2;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const projX = v.x + t * dx;
        const projY = v.y + t * dy;
        const ex = p.x - projX;
        const ey = p.y - projY;
        return ex * ex + ey * ey;
    }

    function distToSegment(p, v, w) {
        return Math.sqrt(distToSegmentSq(p, v, w));
    }

    // =========================================================================
    // 11. LASSO-AUSWAHL (VERSCHIEBEN, SKALIEREN, DUPLIZIEREN, UMFÄRBEN, LÖSCHEN)
    // =========================================================================
    function handleLassoPointerDown(pt) {
        if (AppState.lassoSelection && AppState.lassoSelection.bounds) {
            const b = AppState.lassoSelection.bounds;
            const handleRadius = 18;
            // Prüfe Skalierungs-Handle unten rechts
            if (Math.hypot(pt.x - (b.x + b.w), pt.y - (b.y + b.h)) <= handleRadius) {
                saveHistorySnapshot();
                AppState.lassoSelection.dragMode = 'scale';
                AppState.lassoSelection.startPt = pt;
                AppState.lassoSelection.origBounds = { ...b };
                return;
            }
            // Prüfe Klick innerhalb der Bounding-Box zum Verschieben
            if (pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) {
                saveHistorySnapshot();
                AppState.lassoSelection.dragMode = 'move';
                AppState.lassoSelection.startPt = pt;
                return;
            }
        }

        // Neue Freihand-Lasso-Schleife starten
        clearLassoSelection();
        AppState.lassoPolygon = [pt];
        drawUIOverlay();
    }

    function handleLassoPointerMove(pt) {
        if (AppState.lassoSelection && AppState.lassoSelection.dragMode) {
            const sel = AppState.lassoSelection;
            const dx = pt.x - sel.startPt.x;
            const dy = pt.y - sel.startPt.y;

            if (sel.dragMode === 'move') {
                translateLassoSelection(dx, dy);
                sel.startPt = pt;
                redrawMainCanvas();
                updateLassoFloatingBarPosition();
            } else if (sel.dragMode === 'scale') {
                const b = sel.bounds;
                const scaleX = Math.max(0.25, (pt.x - b.x) / Math.max(20, b.w));
                const scaleY = Math.max(0.25, (pt.y - b.y) / Math.max(20, b.h));
                scaleLassoSelection(b.x, b.y, scaleX, scaleY);
                sel.startPt = pt;
                redrawMainCanvas();
                updateLassoFloatingBarPosition();
            }
            return;
        }

        if (AppState.lassoPolygon.length > 0) {
            AppState.lassoPolygon.push(pt);
            drawUIOverlay();
        }
    }

    function handleLassoPointerUp() {
        if (AppState.lassoSelection && AppState.lassoSelection.dragMode) {
            AppState.lassoSelection.dragMode = null;
            triggerPageAutoSave();
            drawUIOverlay();
            return;
        }

        if (AppState.lassoPolygon.length >= 3) {
            computeLassoSelectionFromPolygon(AppState.lassoPolygon);
        }
        AppState.lassoPolygon = [];
        drawUIOverlay();
    }

    function computeLassoSelectionFromPolygon(poly) {
        const pageData = getCurrentPageData();
        if (!pageData) return;

        const sel = {
            strokeIds: [],
            shapeIds: [],
            textIds: [],
            imageIds: [],
            stickerIds: [],
            bounds: null,
            dragMode: null
        };

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const expandBounds = (x, y) => {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
        };

        // Striche prüfen
        (pageData.strokes || []).forEach(st => {
            const inside = st.points.some(p => isPointInPolygon(p, poly));
            if (inside) {
                sel.strokeIds.push(st.id);
                st.points.forEach(p => expandBounds(p.x, p.y));
            }
        });

        // Formen prüfen
        (pageData.shapes || []).forEach(sh => {
            const mid = { x: (sh.x1 + sh.x2) * 0.5, y: (sh.y1 + sh.y2) * 0.5 };
            if (isPointInPolygon(mid, poly)) {
                sel.shapeIds.push(sh.id);
                expandBounds(sh.x1, sh.y1);
                expandBounds(sh.x2, sh.y2);
            }
        });

        // Texte prüfen
        (pageData.texts || []).forEach(t => {
            const mid = { x: t.x + (t.w || 100) * 0.5, y: t.y + (t.h || 40) * 0.5 };
            if (isPointInPolygon(mid, poly)) {
                sel.textIds.push(t.id);
                expandBounds(t.x, t.y);
                expandBounds(t.x + (t.w || 120), t.y + (t.h || 50));
            }
        });

        // Bilder prüfen
        (pageData.images || []).forEach(im => {
            const mid = { x: im.x + im.w * 0.5, y: im.y + im.h * 0.5 };
            if (isPointInPolygon(mid, poly)) {
                sel.imageIds.push(im.id);
                expandBounds(im.x, im.y);
                expandBounds(im.x + im.w, im.y + im.h);
            }
        });

        // Sticker prüfen
        (pageData.stickers || []).forEach(st => {
            const mid = { x: st.x + (st.w || 180) * 0.5, y: st.y + (st.h || 50) * 0.5 };
            if (isPointInPolygon(mid, poly)) {
                sel.stickerIds.push(st.id);
                expandBounds(st.x, st.y);
                expandBounds(st.x + (st.w || 180), st.y + (st.h || 50));
            }
        });

        const totalSelected = sel.strokeIds.length + sel.shapeIds.length + sel.textIds.length + sel.imageIds.length + sel.stickerIds.length;
        if (totalSelected > 0 && isFinite(minX)) {
            const pad = 12;
            sel.bounds = {
                x: minX - pad,
                y: minY - pad,
                w: Math.max(30, (maxX - minX) + pad * 2),
                h: Math.max(30, (maxY - minY) + pad * 2)
            };
            AppState.lassoSelection = sel;
            updateLassoFloatingBarPosition();
        } else {
            clearLassoSelection();
        }
    }

    function translateLassoSelection(dx, dy) {
        const pageData = getCurrentPageData();
        const sel = AppState.lassoSelection;
        if (!pageData || !sel) return;

        (pageData.strokes || []).forEach(st => {
            if (sel.strokeIds.includes(st.id)) {
                st.points.forEach(p => { p.x += dx; p.y += dy; });
                strokeBBoxCache.delete(st);
            }
        });
        (pageData.shapes || []).forEach(sh => {
            if (sel.shapeIds.includes(sh.id)) {
                sh.x1 += dx; sh.y1 += dy; sh.x2 += dx; sh.y2 += dy;
            }
        });
        (pageData.texts || []).forEach(t => {
            if (sel.textIds.includes(t.id)) {
                t.x += dx; t.y += dy;
            }
        });
        (pageData.images || []).forEach(im => {
            if (sel.imageIds.includes(im.id)) {
                im.x += dx; im.y += dy;
            }
        });
        (pageData.stickers || []).forEach(st => {
            if (sel.stickerIds.includes(st.id)) {
                st.x += dx; st.y += dy;
            }
        });
        sel.bounds.x += dx;
        sel.bounds.y += dy;
    }

    function scaleLassoSelection(originX, originY, sx, sy) {
        const pageData = getCurrentPageData();
        const sel = AppState.lassoSelection;
        if (!pageData || !sel) return;

        (pageData.strokes || []).forEach(st => {
            if (sel.strokeIds.includes(st.id)) {
                st.points.forEach(p => {
                    p.x = originX + (p.x - originX) * sx;
                    p.y = originY + (p.y - originY) * sy;
                });
                strokeBBoxCache.delete(st);
            }
        });
        (pageData.shapes || []).forEach(sh => {
            if (sel.shapeIds.includes(sh.id)) {
                sh.x1 = originX + (sh.x1 - originX) * sx;
                sh.y1 = originY + (sh.y1 - originY) * sy;
                sh.x2 = originX + (sh.x2 - originX) * sx;
                sh.y2 = originY + (sh.y2 - originY) * sy;
            }
        });
        (pageData.images || []).forEach(im => {
            if (sel.imageIds.includes(im.id)) {
                im.x = originX + (im.x - originX) * sx;
                im.y = originY + (im.y - originY) * sy;
                im.w *= sx;
                im.h *= sy;
            }
        });
        sel.bounds.w *= sx;
        sel.bounds.h *= sy;
    }

    function clearLassoSelection() {
        AppState.lassoSelection = null;
        AppState.lassoPolygon = [];
        if (DOM.lassoBar) DOM.lassoBar.classList.add('hidden');
        if (uiCtx) uiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    }

    function updateLassoFloatingBarPosition() {
        if (!AppState.lassoSelection || !AppState.lassoSelection.bounds) {
            DOM.lassoBar.classList.add('hidden');
            return;
        }
        const b = AppState.lassoSelection.bounds;
        DOM.lassoBar.style.left = Math.max(10, Math.min(PAGE_WIDTH - 280, b.x)) + 'px';
        DOM.lassoBar.style.top = Math.max(10, b.y - 46) + 'px';
        DOM.lassoBar.classList.remove('hidden');
    }

    function isPointInPolygon(pt, vs) {
        let inside = false;
        for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) {
            const xi = vs[i].x, yi = vs[i].y;
            const xj = vs[j].x, yj = vs[j].y;
            const intersect = ((yi > pt.y) !== (yj > pt.y)) &&
                (pt.x < (xj - xi) * (pt.y - yi) / ((yj - yi) || 1e-7) + xi);
            if (intersect) inside = !inside;
        }
        return inside;
    }

    // =========================================================================
    // 11b. INTERAKTIVE BILD-BEARBEITUNG (ANTIPPEN, VERSCHIEBEN, SKALIEREN, DREHEN)
    // =========================================================================
    function toLocalImageCoords(imgObj, px, py) {
        const cx = imgObj.x + imgObj.w * 0.5;
        const cy = imgObj.y + imgObj.h * 0.5;
        const rot = imgObj.rotation || 0;
        const cos = Math.cos(-rot);
        const sin = Math.sin(-rot);
        const dx = px - cx;
        const dy = py - cy;
        return {
            lx: dx * cos - dy * sin,
            ly: dx * sin + dy * cos,
            cx,
            cy
        };
    }

    function tryStartImageInteraction(pointerId, pt, allowSelectNew) {
        const pageData = getCurrentPageData();
        if (!pageData || !Array.isArray(pageData.images)) return false;

        // 1. Prüfe zuerst, ob Griffe des bereits ausgewählten Bildes getroffen wurden
        if (AppState.selectedImageId) {
            const selImg = pageData.images.find(im => im.id === AppState.selectedImageId);
            if (selImg) {
                const { lx, ly } = toLocalImageCoords(selImg, pt.x, pt.y);
                const hw = selImg.w * 0.5;
                const hh = selImg.h * 0.5;
                const hitR = 28; // Großer Touch- & Stift-freundlicher Treffer-Radius

                // Dreh-Griff (oben mittig bei lx=0, ly=-hh-38)
                if (Math.hypot(lx - 0, ly - (-hh - 38)) <= hitR) {
                    saveHistorySnapshot();
                    AppState.imageDragState = {
                        pointerId,
                        mode: 'rotate',
                        imgId: selImg.id,
                        startPt: pt,
                        origImg: { ...selImg }
                    };
                    return true;
                }

                // 4 Eck-Griffe zum proportionalen Skalieren
                const corners = [
                    { name: 'tl', x: -hw, y: -hh },
                    { name: 'tr', x: hw, y: -hh },
                    { name: 'bl', x: -hw, y: hh },
                    { name: 'br', x: hw, y: hh }
                ];
                for (const c of corners) {
                    if (Math.hypot(lx - c.x, ly - c.y) <= hitR) {
                        saveHistorySnapshot();
                        AppState.imageDragState = {
                            pointerId,
                            mode: 'scale',
                            corner: c.name,
                            imgId: selImg.id,
                            startPt: pt,
                            origImg: { ...selImg }
                        };
                        return true;
                    }
                }

                // Innerhalb des ausgewählten Bildes -> Verschieben
                if (Math.abs(lx) <= hw && Math.abs(ly) <= hh) {
                    saveHistorySnapshot();
                    AppState.imageDragState = {
                        pointerId,
                        mode: 'move',
                        imgId: selImg.id,
                        startPt: pt,
                        origImg: { ...selImg }
                    };
                    return true;
                }
            }
        }

        // 2. Falls kein Griff getroffen: Prüfe, ob ein anderes Bild angetippt wurde (von oben nach unten)
        if (allowSelectNew) {
            for (let i = pageData.images.length - 1; i >= 0; i--) {
                const im = pageData.images[i];
                const { lx, ly } = toLocalImageCoords(im, pt.x, pt.y);
                if (Math.abs(lx) <= im.w * 0.5 && Math.abs(ly) <= im.h * 0.5) {
                    AppState.selectedImageId = im.id;
                    saveHistorySnapshot();
                    AppState.imageDragState = {
                        pointerId,
                        mode: 'move',
                        imgId: im.id,
                        startPt: pt,
                        origImg: { ...im }
                    };
                    drawUIOverlay();
                    return true;
                }
            }
        }

        return false;
    }

    function updateImageInteraction(pt) {
        const drag = AppState.imageDragState;
        const pageData = getCurrentPageData();
        if (!drag || !pageData) return;
        const imgObj = (pageData.images || []).find(im => im.id === drag.imgId);
        if (!imgObj) return;

        const orig = drag.origImg;
        if (drag.mode === 'move') {
            imgObj.x = orig.x + (pt.x - drag.startPt.x);
            imgObj.y = orig.y + (pt.y - drag.startPt.y);
        } else if (drag.mode === 'rotate') {
            const cx = orig.x + orig.w * 0.5;
            const cy = orig.y + orig.h * 0.5;
            let angle = Math.atan2(pt.y - cy, pt.x - cx) + Math.PI * 0.5;
            // Sanftes Einrasten bei 0°, 90°, 180°, -90° (±3° Toleranz)
            const deg = (angle * 180) / Math.PI;
            const snapTargets = [-180, -90, 0, 90, 180, 270];
            for (const t of snapTargets) {
                if (Math.abs(deg - t) <= 3.0) {
                    angle = (t * Math.PI) / 180;
                    break;
                }
            }
            imgObj.rotation = angle;
        } else if (drag.mode === 'scale') {
            const cx = orig.x + orig.w * 0.5;
            const cy = orig.y + orig.h * 0.5;
            const rot = orig.rotation || 0;
            const cos = Math.cos(-rot);
            const sin = Math.sin(-rot);
            const dx = pt.x - cx;
            const dy = pt.y - cy;
            const lx = Math.abs(dx * cos - dy * sin);
            const ly = Math.abs(dx * sin + dy * cos);

            const origHalfDiag = Math.hypot(orig.w * 0.5, orig.h * 0.5);
            const currHalfDiag = Math.hypot(lx, ly);
            const scale = Math.max(0.15, Math.min(5.0, currHalfDiag / Math.max(20, origHalfDiag)));

            const newW = orig.w * scale;
            const newH = orig.h * scale;
            imgObj.w = newW;
            imgObj.h = newH;
            imgObj.x = cx - newW * 0.5;
            imgObj.y = cy - newH * 0.5;
        }

        redrawMainCanvas();
    }

    function updateImageFloatingBarPosition(imgObj) {
        if (!DOM.imageBar || !imgObj) return;
        const left = Math.max(10, Math.min(PAGE_WIDTH - 110, imgObj.x + imgObj.w - 86));
        const top = Math.min(PAGE_HEIGHT - 50, imgObj.y + imgObj.h + 16);
        DOM.imageBar.style.left = left + 'px';
        DOM.imageBar.style.top = top + 'px';
        DOM.imageBar.classList.remove('hidden');
    }

    // -------------------------------------------------------------------------
    // INTERAKTIVE LABOR-GERÄTE (VERSCHIEBEN, SKALIEREN, KIPPEN/DREHEN)
    // -------------------------------------------------------------------------
    function tryStartLabInteraction(pointerId, pt, allowSelectNew) {
        const pageData = getCurrentPageData();
        if (!pageData || !Array.isArray(pageData.labItems) || pageData.labItems.length === 0) return false;

        if (AppState.selectedLabId) {
            const selLab = pageData.labItems.find(it => it.id === AppState.selectedLabId);
            if (selLab) {
                const { lx, ly } = toLocalImageCoords(selLab, pt.x, pt.y);
                const hw = selLab.w * 0.5;
                const hh = selLab.h * 0.5;
                const hitR = 30;

                // Dreh-/Kipp-Griff oben mittig
                if (Math.hypot(lx - 0, ly - (-hh - 38)) <= hitR) {
                    saveHistorySnapshot();
                    AppState.labDragState = {
                        pointerId,
                        mode: 'rotate',
                        labId: selLab.id,
                        startPt: pt,
                        origLab: { ...selLab }
                    };
                    return true;
                }

                // 4 Eck-Griffe zum Skalieren
                const corners = [
                    { name: 'tl', x: -hw, y: -hh },
                    { name: 'tr', x: hw, y: -hh },
                    { name: 'bl', x: -hw, y: hh },
                    { name: 'br', x: hw, y: hh }
                ];
                for (const c of corners) {
                    if (Math.hypot(lx - c.x, ly - c.y) <= hitR) {
                        saveHistorySnapshot();
                        AppState.labDragState = {
                            pointerId,
                            mode: 'scale',
                            corner: c.name,
                            labId: selLab.id,
                            startPt: pt,
                            origLab: { ...selLab }
                        };
                        return true;
                    }
                }

                // Innerhalb des Geräts -> Verschieben
                if (Math.abs(lx) <= hw + 10 && Math.abs(ly) <= hh + 10) {
                    saveHistorySnapshot();
                    AppState.labDragState = {
                        pointerId,
                        mode: 'move',
                        labId: selLab.id,
                        startPt: pt,
                        origLab: { ...selLab }
                    };
                    return true;
                }
            }
        }

        if (allowSelectNew) {
            for (let i = pageData.labItems.length - 1; i >= 0; i--) {
                const it = pageData.labItems[i];
                const { lx, ly } = toLocalImageCoords(it, pt.x, pt.y);
                if (Math.abs(lx) <= it.w * 0.5 + 10 && Math.abs(ly) <= it.h * 0.5 + 10) {
                    AppState.selectedLabId = it.id;
                    saveHistorySnapshot();
                    AppState.labDragState = {
                        pointerId,
                        mode: 'move',
                        labId: it.id,
                        startPt: pt,
                        origLab: { ...it }
                    };
                    if (window.WebNotesLab) window.WebNotesLab.syncLabInspectorUI();
                    drawUIOverlay();
                    return true;
                }
            }
        }
        return false;
    }

    function updateLabInteraction(pt) {
        const drag = AppState.labDragState;
        const pageData = getCurrentPageData();
        if (!drag || !pageData) return;
        const labObj = (pageData.labItems || []).find(it => it.id === drag.labId);
        if (!labObj) return;

        const orig = drag.origLab;
        if (drag.mode === 'move') {
            labObj.x = orig.x + (pt.x - drag.startPt.x);
            labObj.y = orig.y + (pt.y - drag.startPt.y);
        } else if (drag.mode === 'rotate') {
            const cx = orig.x + orig.w * 0.5;
            const cy = orig.y + orig.h * 0.5;
            let angle = Math.atan2(pt.y - cy, pt.x - cx) + Math.PI * 0.5;
            // Sanftes Einrasten bei 0°, ±45°, ±90°, 180° (±2.5° Toleranz)
            const deg = (angle * 180) / Math.PI;
            const snapTargets = [-180, -90, -45, 0, 45, 90, 180, 270];
            for (const t of snapTargets) {
                if (Math.abs(deg - t) <= 2.5) {
                    angle = (t * Math.PI) / 180;
                    break;
                }
            }
            labObj.rotation = angle;
        } else if (drag.mode === 'scale') {
            const cx = orig.x + orig.w * 0.5;
            const cy = orig.y + orig.h * 0.5;
            const rot = orig.rotation || 0;
            const cos = Math.cos(-rot);
            const sin = Math.sin(-rot);
            const dx = pt.x - cx;
            const dy = pt.y - cy;
            const lx = Math.abs(dx * cos - dy * sin);
            const ly = Math.abs(dx * sin + dy * cos);

            const origHalfDiag = Math.hypot(orig.w * 0.5, orig.h * 0.5);
            const currHalfDiag = Math.hypot(lx, ly);
            const scale = Math.max(0.3, Math.min(3.5, currHalfDiag / Math.max(16, origHalfDiag)));

            const newW = orig.w * scale;
            const newH = orig.h * scale;
            labObj.w = newW;
            labObj.h = newH;
            labObj.x = cx - newW * 0.5;
            labObj.y = cy - newH * 0.5;
        }

        redrawMainCanvasForEraser();
        drawUIOverlay();
    }

    function finishLabInteraction() {
        AppState.labDragState = null;
        redrawMainCanvas();
        triggerPageAutoSave();
        scheduleThumbnailRefresh(AppState.currentPageIndex);
    }

    function finishImageInteraction() {
        AppState.imageDragState = null;
        triggerPageAutoSave();
        scheduleThumbnailRefresh(AppState.currentPageIndex);
        drawUIOverlay();
    }

    function drawImageTransformHandles(ctx, imgObj) {
        const cx = imgObj.x + imgObj.w * 0.5;
        const cy = imgObj.y + imgObj.h * 0.5;
        const hw = imgObj.w * 0.5;
        const hh = imgObj.h * 0.5;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(imgObj.rotation || 0);

        // Blauer Auswahlrahmen
        ctx.strokeStyle = '#0066ff';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(-hw, -hh, imgObj.w, imgObj.h);

        // Verbindungslinie zum Dreh-Griff oben
        ctx.beginPath();
        ctx.moveTo(0, -hh);
        ctx.lineTo(0, -hh - 38);
        ctx.stroke();

        // Dreh-Griff (oben mittig, grüner/blauer Kreis mit Icon)
        ctx.fillStyle = '#0066ff';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, -hh - 38, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Winkelanzeige beim Drehen
        const deg = Math.round(((imgObj.rotation || 0) * 180) / Math.PI);
        if (deg !== 0) {
            ctx.fillStyle = '#1e293b';
            ctx.font = '700 14px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`${deg}°`, 0, -hh - 58);
        }

        // 4 Eck-Skalierungsgriffe
        const corners = [
            [-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]
        ];
        for (const [x, y] of corners) {
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#0066ff';
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(x, y, 10, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }

        ctx.restore();
    }

    // =========================================================================
    // 11c. HAND-WERKZEUG: OBJEKT-AUSWAHL, VERSCHIEBEN, SKALIEREN & INSPEKTOR
    // =========================================================================
    function getSelectedObjectData() {
        const sel = AppState.selectedObject;
        if (!sel) return null;
        const pageData = getCurrentPageData();
        if (!pageData) return null;
        if (sel.kind === 'shape') {
            return (pageData.shapes || []).find(s => s.id === sel.id) || null;
        }
        if (sel.kind === 'text') {
            return (pageData.texts || []).find(t => t.id === sel.id) || null;
        }
        return null;
    }

    function clearObjectSelection() {
        AppState.selectedObject = null;
        AppState.objectDragState = null;
        syncObjectInspectorUI();
        drawUIOverlay();
    }

    function clearAllSelectionsForHandTool() {
        AppState.selectedObject = null;
        AppState.objectDragState = null;
        AppState.selectedImageId = null;
        AppState.imageDragState = null;
        AppState.selectedLabId = null;
        AppState.labDragState = null;
        if (window.WebNotesLab) window.WebNotesLab.syncLabInspectorUI();
        syncObjectInspectorUI();
        drawUIOverlay();
    }

    function hitTestShapeAt(s, pt) {
        if (!s) return false;
        const pad = Math.max(20, (s.width || 4) + 12);
        const rx = Math.min(s.x1, s.x2);
        const ry = Math.min(s.y1, s.y2);
        const rw = Math.abs(s.x2 - s.x1);
        const rh = Math.abs(s.y2 - s.y1);

        if (s.shapeType === 'line' || s.shapeType === 'arrow') {
            return distToSegment(pt, { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }) <= pad;
        }
        if (s.shapeType === 'axes') {
            const xMax = rx + rw;
            const yMax = ry + rh;
            const dX = distToSegment(pt, { x: rx, y: yMax }, { x: xMax, y: yMax });
            const dY = distToSegment(pt, { x: rx, y: yMax }, { x: rx, y: ry });
            return Math.min(dX, dY) <= pad;
        }
        if (s.shapeType === 'info_box') {
            // Inklusive oberem Label-Badge-Bereich (skaliert mit Schriftgröße)
            const topPad = Math.max(20, Math.round(((s.labelSize || 20) * 1.55) / 2) + 6);
            return pt.x >= rx - 10 && pt.x <= rx + rw + 10 && pt.y >= ry - topPad && pt.y <= ry + rh + 10;
        }
        return pt.x >= rx - 10 && pt.x <= rx + rw + 10 && pt.y >= ry - 10 && pt.y <= ry + rh + 10;
    }

    function hitTestTextAt(t, pt) {
        if (!t) return false;
        const w = t.w || 120;
        const h = t.h || 44;
        return pt.x >= t.x - 10 && pt.x <= t.x + w + 10 && pt.y >= t.y - 10 && pt.y <= t.y + h + 10;
    }

    function getShapeHandleHit(s, pt) {
        const hitR = 22;
        if (s.shapeType === 'line' || s.shapeType === 'arrow') {
            if (Math.hypot(pt.x - s.x1, pt.y - s.y1) <= hitR) return 'p1';
            if (Math.hypot(pt.x - s.x2, pt.y - s.y2) <= hitR) return 'p2';
            return null;
        }
        const rx = Math.min(s.x1, s.x2);
        const ry = Math.min(s.y1, s.y2);
        const rw = Math.abs(s.x2 - s.x1);
        const rh = Math.abs(s.y2 - s.y1);
        const corners = [
            ['nw', rx, ry],
            ['ne', rx + rw, ry],
            ['se', rx + rw, ry + rh],
            ['sw', rx, ry + rh]
        ];
        for (const [name, cx, cy] of corners) {
            if (Math.hypot(pt.x - cx, pt.y - cy) <= hitR) return name;
        }
        return null;
    }

    function tryStartObjectInteraction(pointerId, pt, allowNewSelect) {
        const pageData = getCurrentPageData();
        if (!pageData) return false;

        // 1. Zuerst Griffe / Körper des bereits ausgewählten Objekts prüfen
        if (AppState.selectedObject) {
            const curr = getSelectedObjectData();
            if (curr) {
                if (AppState.selectedObject.kind === 'shape') {
                    const handle = getShapeHandleHit(curr, pt);
                    if (handle) {
                        AppState.objectDragState = {
                            pointerId,
                            kind: 'shape',
                            id: curr.id,
                            mode: handle,
                            startPt: { x: pt.x, y: pt.y },
                            orig: {
                                x1: curr.x1, y1: curr.y1, x2: curr.x2, y2: curr.y2,
                                rx: Math.min(curr.x1, curr.x2),
                                ry: Math.min(curr.y1, curr.y2),
                                rw: Math.abs(curr.x2 - curr.x1),
                                rh: Math.abs(curr.y2 - curr.y1)
                            },
                            moved: false
                        };
                        return true;
                    }
                    if (hitTestShapeAt(curr, pt)) {
                        AppState.objectDragState = {
                            pointerId,
                            kind: 'shape',
                            id: curr.id,
                            mode: 'move',
                            startPt: { x: pt.x, y: pt.y },
                            orig: { x1: curr.x1, y1: curr.y1, x2: curr.x2, y2: curr.y2 },
                            moved: false
                        };
                        return true;
                    }
                } else if (AppState.selectedObject.kind === 'text') {
                    if (hitTestTextAt(curr, pt)) {
                        AppState.objectDragState = {
                            pointerId,
                            kind: 'text',
                            id: curr.id,
                            mode: 'move',
                            startPt: { x: pt.x, y: pt.y },
                            orig: { x: curr.x, y: curr.y },
                            moved: false
                        };
                        return true;
                    }
                }
            }
        }

        if (!allowNewSelect) return false;

        // 2. Neues Textfeld auswählen (von oben nach unten)
        const texts = pageData.texts || [];
        for (let i = texts.length - 1; i >= 0; i--) {
            if (hitTestTextAt(texts[i], pt)) {
                AppState.selectedImageId = null;
                AppState.selectedLabId = null;
                if (window.WebNotesLab) window.WebNotesLab.syncLabInspectorUI();
                AppState.selectedObject = { kind: 'text', id: texts[i].id };
                AppState.objectDragState = {
                    pointerId,
                    kind: 'text',
                    id: texts[i].id,
                    mode: 'move',
                    startPt: { x: pt.x, y: pt.y },
                    orig: { x: texts[i].x, y: texts[i].y },
                    moved: false
                };
                syncObjectInspectorUI();
                drawUIOverlay();
                return true;
            }
        }

        // 3. Neue Form / Merkkasten auswählen (von oben nach unten)
        const shapes = pageData.shapes || [];
        for (let i = shapes.length - 1; i >= 0; i--) {
            if (hitTestShapeAt(shapes[i], pt)) {
                AppState.selectedImageId = null;
                AppState.selectedLabId = null;
                if (window.WebNotesLab) window.WebNotesLab.syncLabInspectorUI();
                AppState.selectedObject = { kind: 'shape', id: shapes[i].id };
                AppState.objectDragState = {
                    pointerId,
                    kind: 'shape',
                    id: shapes[i].id,
                    mode: 'move',
                    startPt: { x: pt.x, y: pt.y },
                    orig: { x1: shapes[i].x1, y1: shapes[i].y1, x2: shapes[i].x2, y2: shapes[i].y2 },
                    moved: false
                };
                syncObjectInspectorUI();
                drawUIOverlay();
                return true;
            }
        }

        return false;
    }

    function tryStartSelectToolInteraction(pointerId, pt, allowNewSelect) {
        // 1. Formen & Texte prüfen
        if (tryStartObjectInteraction(pointerId, pt, allowNewSelect)) {
            return true;
        }
        // 2. Laborgeräte prüfen
        if (tryStartLabInteraction(pointerId, pt, allowNewSelect)) {
            AppState.selectedObject = null;
            AppState.selectedImageId = null;
            syncObjectInspectorUI();
            drawUIOverlay();
            return true;
        }
        // 3. Bilder prüfen
        if (tryStartImageInteraction(pointerId, pt, allowNewSelect)) {
            AppState.selectedObject = null;
            AppState.selectedLabId = null;
            if (window.WebNotesLab) window.WebNotesLab.syncLabInspectorUI();
            syncObjectInspectorUI();
            drawUIOverlay();
            return true;
        }
        return false;
    }

    function updateObjectInteraction(pt) {
        const drag = AppState.objectDragState;
        if (!drag) return;
        const obj = getSelectedObjectData();
        if (!obj) return;

        const dx = pt.x - drag.startPt.x;
        const dy = pt.y - drag.startPt.y;
        if (!drag.moved && Math.hypot(dx, dy) < 2) return;

        if (!drag.moved) {
            saveHistorySnapshot();
            drag.moved = true;
        }

        if (drag.kind === 'text') {
            obj.x = drag.orig.x + dx;
            obj.y = drag.orig.y + dy;
        } else if (drag.kind === 'shape') {
            if (drag.mode === 'move') {
                obj.x1 = drag.orig.x1 + dx;
                obj.y1 = drag.orig.y1 + dy;
                obj.x2 = drag.orig.x2 + dx;
                obj.y2 = drag.orig.y2 + dy;
            } else if (drag.mode === 'p1') {
                obj.x1 = pt.x;
                obj.y1 = pt.y;
            } else if (drag.mode === 'p2') {
                obj.x2 = pt.x;
                obj.y2 = pt.y;
            } else {
                // Eck-Skalierung (nw, ne, se, sw)
                let left = drag.orig.rx;
                let top = drag.orig.ry;
                let right = drag.orig.rx + drag.orig.rw;
                let bottom = drag.orig.ry + drag.orig.rh;
                const minSize = 24;
                if (drag.mode.includes('w')) left = Math.min(right - minSize, drag.orig.rx + dx);
                if (drag.mode.includes('e')) right = Math.max(left + minSize, drag.orig.rx + drag.orig.rw + dx);
                if (drag.mode.includes('n')) top = Math.min(bottom - minSize, drag.orig.ry + dy);
                if (drag.mode.includes('s')) bottom = Math.max(top + minSize, drag.orig.ry + drag.orig.rh + dy);
                obj.x1 = left;
                obj.y1 = top;
                obj.x2 = right;
                obj.y2 = bottom;
            }
        }

        redrawMainCanvas();
        drawUIOverlay();
    }

    function finishObjectInteraction() {
        const drag = AppState.objectDragState;
        AppState.objectDragState = null;
        if (drag && drag.moved) {
            triggerPageAutoSave();
            scheduleThumbnailRefresh(AppState.currentPageIndex);
        }
        drawUIOverlay();
    }

    function drawSelectedObjectHandles(ctx) {
        const sel = AppState.selectedObject;
        if (!sel) return;
        const obj = getSelectedObjectData();
        if (!obj) return;

        ctx.save();
        if (sel.kind === 'shape' && (obj.shapeType === 'line' || obj.shapeType === 'arrow')) {
            ctx.strokeStyle = '#0066ff';
            ctx.lineWidth = 2;
            ctx.setLineDash([6, 4]);
            ctx.beginPath();
            ctx.moveTo(obj.x1, obj.y1);
            ctx.lineTo(obj.x2, obj.y2);
            ctx.stroke();
            ctx.setLineDash([]);
            for (const [hx, hy] of [[obj.x1, obj.y1], [obj.x2, obj.y2]]) {
                ctx.fillStyle = '#ffffff';
                ctx.strokeStyle = '#0066ff';
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(hx, hy, 9, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            }
        } else {
            let rx, ry, rw, rh;
            if (sel.kind === 'shape') {
                rx = Math.min(obj.x1, obj.x2);
                ry = Math.min(obj.y1, obj.y2);
                rw = Math.abs(obj.x2 - obj.x1);
                rh = Math.abs(obj.y2 - obj.y1);
            } else {
                rx = obj.x;
                ry = obj.y;
                rw = obj.w || 120;
                rh = obj.h || 44;
            }
            ctx.strokeStyle = '#0066ff';
            ctx.lineWidth = 2;
            ctx.setLineDash([6, 4]);
            ctx.strokeRect(rx - 4, ry - 4, rw + 8, rh + 8);
            ctx.setLineDash([]);

            if (sel.kind === 'shape') {
                const corners = [
                    [rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]
                ];
                for (const [cx, cy] of corners) {
                    ctx.fillStyle = '#ffffff';
                    ctx.strokeStyle = '#0066ff';
                    ctx.lineWidth = 3;
                    ctx.beginPath();
                    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.stroke();
                }
            }
        }
        ctx.restore();
    }

    function syncObjectInspectorUI() {
        const panel = document.getElementById('object-inspector-panel');
        if (!panel) return;
        const sel = AppState.selectedObject;
        const obj = getSelectedObjectData();
        if (!sel || !obj) {
            panel.classList.add('hidden');
            return;
        }
        panel.classList.remove('hidden');

        const titleEl = document.getElementById('obj-insp-title');
        const shapeSec = document.getElementById('obj-insp-shape-section');
        const boxSec = document.getElementById('obj-insp-box-section');
        const textSec = document.getElementById('obj-insp-text-section');
        const fillSec = document.getElementById('obj-insp-fill-section');
        const colorCustom = document.getElementById('obj-insp-color-custom');

        if (sel.kind === 'shape') {
            if (titleEl) titleEl.textContent = obj.shapeType === 'info_box' ? '✋ Merkkasten bearbeiten' : '✋ Form bearbeiten';
            if (shapeSec) shapeSec.classList.remove('hidden');
            if (textSec) textSec.classList.add('hidden');

            const typeSel = document.getElementById('obj-insp-shape-type');
            if (typeSel) typeSel.value = obj.shapeType || 'rect';

            const wSlider = document.getElementById('obj-insp-width');
            const wVal = document.getElementById('obj-insp-width-val');
            const wNum = obj.width || 4;
            if (wSlider) wSlider.value = String(wNum);
            if (wVal) wVal.textContent = Number(wNum).toFixed(1) + ' px';

            const isBox = obj.shapeType === 'info_box';
            const isFillable = (obj.shapeType === 'rect' || obj.shapeType === 'ellipse' || obj.shapeType === 'callout' || obj.shapeType === 'info_box');
            if (boxSec) boxSec.classList.toggle('hidden', !isBox);
            if (fillSec) fillSec.classList.toggle('hidden', !isFillable);

            if (isFillable) {
                const effFill = obj.fillColor !== undefined
                    ? obj.fillColor
                    : (isBox ? (obj.color || '#2b579a') : (obj.shapeType === 'callout' ? '#ffffff' : 'none'));
                const effOp = typeof obj.fillOpacity === 'number'
                    ? obj.fillOpacity
                    : (isBox ? 0.13 : (obj.shapeType === 'callout' ? 0.92 : 0.2));
                const fillCustom = document.getElementById('obj-insp-fill-custom');
                const fillOpSlider = document.getElementById('obj-insp-fill-opacity');
                const fillOpVal = document.getElementById('obj-insp-fill-opacity-val');
                if (fillCustom && /^#[0-9a-f]{6}$/i.test(effFill)) {
                    fillCustom.value = effFill;
                }
                if (fillOpSlider) fillOpSlider.value = String(Math.round(effOp * 100));
                if (fillOpVal) fillOpVal.textContent = Math.round(effOp * 100) + ' %';
                panel.querySelectorAll('[data-obj-fill]').forEach(dot => {
                    dot.classList.toggle('active', (dot.dataset.objFill || '').toLowerCase() === String(effFill).toLowerCase());
                });
            }
            if (isBox) {
                const lblInp = document.getElementById('obj-insp-label');
                const radInp = document.getElementById('obj-insp-radius');
                const radVal = document.getElementById('obj-insp-radius-val');
                const lsInp = document.getElementById('obj-insp-labelsize');
                const lsVal = document.getElementById('obj-insp-labelsize-val');
                const lbl = obj.label || '';
                const rad = typeof obj.radius === 'number' ? obj.radius : 14;
                const lsz = typeof obj.labelSize === 'number' ? obj.labelSize : 20;
                if (lblInp) lblInp.value = lbl;
                if (radInp) radInp.value = String(rad);
                if (radVal) radVal.textContent = rad + ' px';
                if (lsInp) lsInp.value = String(lsz);
                if (lsVal) lsVal.textContent = lsz + ' px';
                panel.querySelectorAll('[data-insp-preset]').forEach(c => {
                    c.classList.toggle('active', c.dataset.inspPreset === lbl.trim());
                });
            }
        } else if (sel.kind === 'text') {
            if (titleEl) titleEl.textContent = '✋ Textfeld bearbeiten';
            if (shapeSec) shapeSec.classList.add('hidden');
            if (boxSec) boxSec.classList.add('hidden');
            if (fillSec) fillSec.classList.add('hidden');
            if (textSec) textSec.classList.remove('hidden');

            const txtArea = document.getElementById('obj-insp-text');
            const fsSel = document.getElementById('obj-insp-fontsize');
            const boxChk = document.getElementById('obj-insp-hasbox');
            const bubChk = document.getElementById('obj-insp-hasbubble');
            const postChk = document.getElementById('obj-insp-haspostit');
            const postRow = document.getElementById('obj-insp-postit-row');
            const postInp = document.getElementById('obj-insp-postit-title');
            if (txtArea) txtArea.value = obj.text || '';
            if (fsSel) fsSel.value = String(obj.fontSize || 24);
            if (boxChk) boxChk.checked = Boolean(obj.hasBox);
            if (bubChk) bubChk.checked = Boolean(obj.hasBubble);
            if (postChk) postChk.checked = Boolean(obj.hasPostit);
            if (postRow) postRow.classList.toggle('hidden', !obj.hasPostit);
            if (postInp) postInp.value = obj.postitTitle || '';
        }

        const currColor = (obj.color || '#111827').toLowerCase();
        if (colorCustom && /^#[0-9a-f]{6}$/i.test(currColor)) {
            colorCustom.value = currColor;
        }
        panel.querySelectorAll('[data-obj-color]').forEach(dot => {
            dot.classList.toggle('active', (dot.dataset.objColor || '').toLowerCase() === currColor);
        });
    }

    function initObjectInspectorEvents() {
        const panel = document.getElementById('object-inspector-panel');
        if (!panel) return;

        panel.addEventListener('pointerdown', (e) => e.stopPropagation());

        const btnClose = document.getElementById('btn-close-obj-inspector');
        if (btnClose) btnClose.addEventListener('click', () => clearObjectSelection());

        function commitObjectEdit(mutator, saveUndo = true) {
            const obj = getSelectedObjectData();
            if (!obj) return;
            if (saveUndo) saveHistorySnapshot();
            mutator(obj);
            redrawMainCanvas();
            drawUIOverlay();
            syncObjectInspectorUI();
            triggerPageAutoSave();
            scheduleThumbnailRefresh(AppState.currentPageIndex);
        }

        // Form-Typ wechseln
        const typeSel = document.getElementById('obj-insp-shape-type');
        if (typeSel) {
            typeSel.addEventListener('change', () => {
                commitObjectEdit((obj) => {
                    obj.shapeType = typeSel.value;
                    if (obj.shapeType === 'info_box') {
                        if (obj.label === undefined) obj.label = AppState.boxLabel || 'Merke';
                        if (typeof obj.radius !== 'number') obj.radius = AppState.boxRadius ?? 14;
                        if (typeof obj.labelSize !== 'number') obj.labelSize = AppState.boxLabelSize ?? 20;
                    }
                });
            });
        }

        // Linienstärke
        const wSlider = document.getElementById('obj-insp-width');
        if (wSlider) {
            wSlider.addEventListener('pointerdown', () => saveHistorySnapshot());
            wSlider.addEventListener('input', () => {
                const v = parseFloat(wSlider.value) || 4;
                commitObjectEdit((obj) => { obj.width = v; }, false);
            });
        }

        // Merkkasten-Label
        const lblInp = document.getElementById('obj-insp-label');
        if (lblInp) {
            lblInp.addEventListener('keydown', (e) => e.stopPropagation());
            lblInp.addEventListener('focus', () => saveHistorySnapshot());
            lblInp.addEventListener('input', () => {
                const obj = getSelectedObjectData();
                if (!obj) return;
                obj.label = lblInp.value;
                panel.querySelectorAll('[data-insp-preset]').forEach(c => {
                    c.classList.toggle('active', c.dataset.inspPreset === obj.label.trim());
                });
                redrawMainCanvas();
                drawUIOverlay();
                triggerPageAutoSave();
                scheduleThumbnailRefresh(AppState.currentPageIndex);
            });
        }

        panel.querySelectorAll('[data-insp-preset]').forEach(chip => {
            chip.addEventListener('click', () => {
                const val = chip.dataset.inspPreset || '';
                commitObjectEdit((obj) => { obj.label = val; });
            });
        });

        // Merkkasten-Radius
        const radInp = document.getElementById('obj-insp-radius');
        if (radInp) {
            radInp.addEventListener('pointerdown', () => saveHistorySnapshot());
            radInp.addEventListener('input', () => {
                const r = parseInt(radInp.value, 10) || 0;
                commitObjectEdit((obj) => { obj.radius = r; }, false);
            });
        }

        // Merkkasten-Label-Schriftgröße
        const lsInp = document.getElementById('obj-insp-labelsize');
        if (lsInp) {
            lsInp.addEventListener('pointerdown', () => saveHistorySnapshot());
            lsInp.addEventListener('input', () => {
                const sz = parseInt(lsInp.value, 10) || 20;
                commitObjectEdit((obj) => { obj.labelSize = sz; }, false);
            });
        }

        // Textfeld bearbeiten
        const btnOpenRichText = document.getElementById('btn-obj-open-richtext');
        if (btnOpenRichText) {
            btnOpenRichText.addEventListener('click', () => {
                const obj = getSelectedObjectData();
                if (!obj || AppState.selectedObject?.kind !== 'text') return;
                clearObjectSelection();
                openInlineTextEditorAt(obj.x, obj.y, obj);
            });
        }

        const txtArea = document.getElementById('obj-insp-text');
        if (txtArea) {
            txtArea.addEventListener('keydown', (e) => e.stopPropagation());
            txtArea.addEventListener('focus', () => saveHistorySnapshot());
            txtArea.addEventListener('input', () => {
                const obj = getSelectedObjectData();
                if (!obj) return;
                obj.text = txtArea.value;
                delete obj.richHtml; // Plain-Text-Override synchron halten
                obj.w = 0; obj.h = 0; // Neu berechnen lassen
                redrawMainCanvas();
                drawUIOverlay();
                triggerPageAutoSave();
                scheduleThumbnailRefresh(AppState.currentPageIndex);
            });
        }

        const fsSel = document.getElementById('obj-insp-fontsize');
        if (fsSel) {
            fsSel.addEventListener('change', () => {
                commitObjectEdit((obj) => {
                    obj.fontSize = parseInt(fsSel.value, 10) || 24;
                    obj.w = 0; obj.h = 0;
                });
            });
        }

        const boxChk = document.getElementById('obj-insp-hasbox');
        if (boxChk) {
            boxChk.addEventListener('change', () => {
                commitObjectEdit((obj) => { obj.hasBox = boxChk.checked; });
            });
        }

        const bubChk = document.getElementById('obj-insp-hasbubble');
        if (bubChk) {
            bubChk.addEventListener('change', () => {
                commitObjectEdit((obj) => {
                    obj.hasBubble = bubChk.checked;
                    if (bubChk.checked) obj.hasPostit = false;
                });
            });
        }

        const postChk = document.getElementById('obj-insp-haspostit');
        const postRow = document.getElementById('obj-insp-postit-row');
        const postInp = document.getElementById('obj-insp-postit-title');
        if (postChk) {
            postChk.addEventListener('change', () => {
                commitObjectEdit((obj) => {
                    obj.hasPostit = postChk.checked;
                    if (postChk.checked) {
                        obj.hasBubble = false;
                        if (!obj.postitTitle) obj.postitTitle = 'Notiz';
                        if (!obj.bgColor || obj.bgColor === 'transparent') obj.bgColor = '#fef9c3';
                    }
                    obj.h = 0;
                });
                if (postRow) postRow.classList.toggle('hidden', !postChk.checked);
                if (postInp && postChk.checked && !postInp.value) postInp.value = 'Notiz';
            });
        }
        if (postInp) {
            postInp.addEventListener('keydown', (e) => e.stopPropagation());
            postInp.addEventListener('focus', () => saveHistorySnapshot());
            postInp.addEventListener('input', () => {
                commitObjectEdit((obj) => { obj.postitTitle = postInp.value; }, false);
            });
        }

        // Farben
        panel.querySelectorAll('[data-obj-color]').forEach(dot => {
            dot.addEventListener('click', () => {
                commitObjectEdit((obj) => { obj.color = dot.dataset.objColor; });
            });
        });

        const colorCustom = document.getElementById('obj-insp-color-custom');
        if (colorCustom) {
            colorCustom.addEventListener('focus', () => saveHistorySnapshot());
            colorCustom.addEventListener('input', () => {
                commitObjectEdit((obj) => { obj.color = colorCustom.value; }, false);
            });
        }

        // Füllfarbe & Deckkraft im Inspektor
        panel.querySelectorAll('[data-obj-fill]').forEach(dot => {
            dot.addEventListener('click', () => {
                const fc = dot.dataset.objFill;
                commitObjectEdit((obj) => {
                    obj.fillColor = fc;
                    if (fc !== 'none' && typeof obj.fillOpacity !== 'number') {
                        obj.fillOpacity = obj.shapeType === 'info_box' ? 0.15 : (obj.shapeType === 'callout' ? 0.92 : 0.2);
                    }
                });
            });
        });

        const fillCustom = document.getElementById('obj-insp-fill-custom');
        if (fillCustom) {
            fillCustom.addEventListener('focus', () => saveHistorySnapshot());
            fillCustom.addEventListener('input', () => {
                commitObjectEdit((obj) => {
                    obj.fillColor = fillCustom.value;
                    if (typeof obj.fillOpacity !== 'number') {
                        obj.fillOpacity = obj.shapeType === 'info_box' ? 0.15 : 0.2;
                    }
                }, false);
            });
        }

        const fillOpSlider = document.getElementById('obj-insp-fill-opacity');
        if (fillOpSlider) {
            fillOpSlider.addEventListener('pointerdown', () => saveHistorySnapshot());
            fillOpSlider.addEventListener('input', () => {
                const pct = parseInt(fillOpSlider.value, 10) || 20;
                commitObjectEdit((obj) => {
                    obj.fillOpacity = pct / 100;
                    if (!obj.fillColor || obj.fillColor === 'none') {
                        obj.fillColor = obj.color || '#0066ff';
                    }
                }, false);
            });
        }

        // Aktionen: Nach vorn, Nach hinten, Duplizieren, Löschen
        const btnFront = document.getElementById('btn-obj-front');
        if (btnFront) {
            btnFront.addEventListener('click', () => {
                const pageData = getCurrentPageData();
                const sel = AppState.selectedObject;
                if (!pageData || !sel) return;
                const list = sel.kind === 'shape' ? pageData.shapes : pageData.texts;
                const idx = (list || []).findIndex(x => x.id === sel.id);
                if (idx >= 0 && idx < list.length - 1) {
                    saveHistorySnapshot();
                    const [item] = list.splice(idx, 1);
                    list.push(item);
                    redrawMainCanvas();
                    drawUIOverlay();
                    triggerPageAutoSave();
                }
            });
        }

        const btnBack = document.getElementById('btn-obj-back');
        if (btnBack) {
            btnBack.addEventListener('click', () => {
                const pageData = getCurrentPageData();
                const sel = AppState.selectedObject;
                if (!pageData || !sel) return;
                const list = sel.kind === 'shape' ? pageData.shapes : pageData.texts;
                const idx = (list || []).findIndex(x => x.id === sel.id);
                if (idx > 0) {
                    saveHistorySnapshot();
                    const [item] = list.splice(idx, 1);
                    list.unshift(item);
                    redrawMainCanvas();
                    drawUIOverlay();
                    triggerPageAutoSave();
                }
            });
        }

        const btnDup = document.getElementById('btn-obj-duplicate');
        if (btnDup) {
            btnDup.addEventListener('click', () => {
                const pageData = getCurrentPageData();
                const sel = AppState.selectedObject;
                const obj = getSelectedObjectData();
                if (!pageData || !sel || !obj) return;
                saveHistorySnapshot();
                const copy = JSON.parse(JSON.stringify(obj));
                copy.id = (sel.kind === 'shape' ? 'shp_' : 'txt_') + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
                if (sel.kind === 'shape') {
                    copy.x1 += 24; copy.y1 += 24; copy.x2 += 24; copy.y2 += 24;
                    pageData.shapes.push(copy);
                } else {
                    copy.x += 24; copy.y += 24;
                    pageData.texts.push(copy);
                }
                AppState.selectedObject = { kind: sel.kind, id: copy.id };
                redrawMainCanvas();
                drawUIOverlay();
                syncObjectInspectorUI();
                triggerPageAutoSave();
                scheduleThumbnailRefresh(AppState.currentPageIndex);
            });
        }

        const btnDel = document.getElementById('btn-obj-delete');
        if (btnDel) {
            btnDel.addEventListener('click', () => {
                const pageData = getCurrentPageData();
                const sel = AppState.selectedObject;
                if (!pageData || !sel) return;
                saveHistorySnapshot();
                if (sel.kind === 'shape') {
                    pageData.shapes = (pageData.shapes || []).filter(s => s.id !== sel.id);
                } else if (sel.kind === 'text') {
                    pageData.texts = (pageData.texts || []).filter(t => t.id !== sel.id);
                }
                clearObjectSelection();
                redrawMainCanvas();
                triggerPageAutoSave();
                scheduleThumbnailRefresh(AppState.currentPageIndex);
            });
        }
    }

    // =========================================================================
    // 12. UI-OVERLAY (LASSO-BOX, FORMEN-VORSCHAU, LASERPOINTER)
    // =========================================================================
    function drawUIOverlay() {
        if (!uiCtx) return;
        uiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

        // 1. Aktives Formen-Gummiband
        if (AppState.activeShapeDraft) {
            drawShapeObject(uiCtx, AppState.activeShapeDraft);
        }

        // 2. Freihand-Lasso-Schleife während des Ziehens
        if (AppState.lassoPolygon.length > 1) {
            uiCtx.save();
            uiCtx.strokeStyle = '#0066ff';
            uiCtx.lineWidth = 2;
            uiCtx.setLineDash([6, 5]);
            traceSmoothBezierPath(uiCtx, AppState.lassoPolygon);
            uiCtx.stroke();
            uiCtx.restore();
        }

        // 3. Lasso-Bounding-Box + Skalierungs-Handle
        if (AppState.lassoSelection && AppState.lassoSelection.bounds) {
            const b = AppState.lassoSelection.bounds;
            uiCtx.save();
            uiCtx.strokeStyle = '#0066ff';
            uiCtx.lineWidth = 2;
            uiCtx.setLineDash([7, 5]);
            uiCtx.strokeRect(b.x, b.y, b.w, b.h);
            uiCtx.setLineDash([]);
            uiCtx.fillStyle = '#0066ff';
            uiCtx.beginPath();
            uiCtx.arc(b.x + b.w, b.y + b.h, 8, 0, Math.PI * 2);
            uiCtx.fill();
            uiCtx.restore();
        }

        // 3b. Interaktive Transformations-Box für ausgewähltes Bild (4 Eck-Griffe + Dreh-Griff)
        if (AppState.selectedImageId) {
            const pageData = getCurrentPageData();
            const imgObj = pageData && (pageData.images || []).find(im => im.id === AppState.selectedImageId);
            if (imgObj) {
                drawImageTransformHandles(uiCtx, imgObj);
                updateImageFloatingBarPosition(imgObj);
            } else if (DOM.imageBar) {
                DOM.imageBar.classList.add('hidden');
            }
        } else if (DOM.imageBar) {
            DOM.imageBar.classList.add('hidden');
        }

        // 3c. Interaktive Transformations-Box für ausgewähltes Laborgerät
        if (AppState.selectedLabId) {
            const pageData = getCurrentPageData();
            const labObj = pageData && (pageData.labItems || []).find(it => it.id === AppState.selectedLabId);
            if (labObj) {
                drawImageTransformHandles(uiCtx, labObj);
            }
        }

        // 3d. Interaktive Auswahl- & Skaliergriffe für das Hand-Werkzeug (Formen & Texte)
        if (AppState.selectedObject) {
            drawSelectedObjectHandles(uiCtx);
        }

        // 4. Laserpointer-Nachleuchtspur
        if (AppState.laserTrails.length > 0) {
            const now = performance.now();
            uiCtx.save();
            for (let i = 1; i < AppState.laserTrails.length; i++) {
                const p0 = AppState.laserTrails[i - 1];
                const p1 = AppState.laserTrails[i];
                const age = now - p1.t;
                if (age < 900) {
                    const alpha = Math.max(0, 1 - age / 900);
                    uiCtx.strokeStyle = `rgba(255, 20, 20, ${alpha})`;
                    uiCtx.shadowColor = '#ff0000';
                    uiCtx.shadowBlur = 12;
                    uiCtx.lineWidth = 5 * alpha + 2;
                    uiCtx.beginPath();
                    uiCtx.moveTo(p0.x, p0.y);
                    uiCtx.lineTo(p1.x, p1.y);
                    uiCtx.stroke();
                }
            }
            uiCtx.restore();
        }
    }

    function addLaserPoint(x, y) {
        AppState.laserTrails.push({ x, y, t: performance.now() });
        if (!AppState.laserAnimFrame) {
            const tick = () => {
                const now = performance.now();
                AppState.laserTrails = AppState.laserTrails.filter(p => now - p.t < 900);
                drawUIOverlay();
                if (AppState.laserTrails.length > 0) {
                    AppState.laserAnimFrame = requestAnimationFrame(tick);
                } else {
                    AppState.laserAnimFrame = null;
                }
            };
            AppState.laserAnimFrame = requestAnimationFrame(tick);
        }
    }

    // =========================================================================
    // 13. UNDO / REDO, THUMBNAILS & INTERAKTIVE ELEMENTE
    // =========================================================================
    function clonePageObjectsShallow(pageData) {
        return {
            strokes: (pageData.strokes || []).slice(),
            shapes: (pageData.shapes || []).slice(),
            texts: (pageData.texts || []).slice(),
            images: (pageData.images || []).slice(),
            stickers: (pageData.stickers || []).slice(),
            labItems: (pageData.labItems || []).map(it => ({ ...it }))
        };
    }

    function saveHistorySnapshot() {
        const meta = getCurrentPageMeta();
        const pageData = getCurrentPageData();
        if (!meta || !pageData) return;

        if (!AppState.historyByPage[meta.id]) {
            AppState.historyByPage[meta.id] = { undo: [], redo: [] };
        }
        const h = AppState.historyByPage[meta.id];
        // Leichtgewichtige Struktur-Kopie ohne blockierendes JSON.stringify bei jedem Stiftansatz!
        h.undo.push(clonePageObjectsShallow(pageData));
        if (h.undo.length > 35) h.undo.shift();
        h.redo = [];
        updateUndoRedoButtons();
    }

    function performUndo() {
        const meta = getCurrentPageMeta();
        const pageData = getCurrentPageData();
        if (!meta || !pageData) return;
        const h = AppState.historyByPage[meta.id];
        if (!h || h.undo.length === 0) return;

        h.redo.push(clonePageObjectsShallow(pageData));
        const prev = h.undo.pop();
        Object.assign(pageData, prev);
        clearLassoSelection();
        clearObjectSelection();
        redrawMainCanvas();
        updateUndoRedoButtons();
        triggerPageAutoSave();
    }

    function performRedo() {
        const meta = getCurrentPageMeta();
        const pageData = getCurrentPageData();
        if (!meta || !pageData) return;
        const h = AppState.historyByPage[meta.id];
        if (!h || h.redo.length === 0) return;

        h.undo.push(clonePageObjectsShallow(pageData));
        const next = h.redo.pop();
        Object.assign(pageData, next);
        clearLassoSelection();
        clearObjectSelection();
        redrawMainCanvas();
        updateUndoRedoButtons();
        triggerPageAutoSave();
    }

    let thumbRefreshTimer = null;
    function scheduleThumbnailRefresh(pageIndex) {
        if (thumbRefreshTimer) clearTimeout(thumbRefreshTimer);
        thumbRefreshTimer = setTimeout(() => {
            if (!AppState.isPenDrawing) {
                updateSingleThumbnail(pageIndex);
            }
        }, 2500);
    }

    function updateUndoRedoButtons() {
        const meta = getCurrentPageMeta();
        const h = meta ? AppState.historyByPage[meta.id] : null;
        document.getElementById('btn-undo').disabled = !(h && h.undo.length > 0);
        document.getElementById('btn-redo').disabled = !(h && h.redo.length > 0);
    }

    // Linke Thumbnail-Seitenleiste (2-spaltiges Grid mit Live-Miniaturansichten)
    async function renderSidebarThumbnails() {
        if (!AppState.currentNotebook) return;
        rebuildPagesStack();
        DOM.thumbnailsGrid.innerHTML = '';

        for (let idx = 0; idx < AppState.currentNotebook.pages.length; idx++) {
            const pMeta = AppState.currentNotebook.pages[idx];
            const item = document.createElement('div');
            item.className = 'thumb-item' + (idx === AppState.currentPageIndex ? ' active' : '');
            item.dataset.pageIndex = String(idx);

            item.innerHTML = `
                <div class="thumb-frame">
                    <canvas class="thumb-canvas" width="160" height="226"></canvas>
                </div>
                <div class="thumb-footer">
                    <span class="thumb-page-num">${idx + 1}</span>
                    <div class="thumb-actions-bar">
                        <button type="button" class="thumb-act-btn" data-act="up" title="Nach vorne schieben">‹</button>
                        <button type="button" class="thumb-act-btn" data-act="down" title="Nach hinten schieben">›</button>
                        <button type="button" class="thumb-act-btn" data-act="dup" title="Seite duplizieren">⧉</button>
                        <button type="button" class="thumb-act-btn danger" data-act="del" title="Seite löschen">✕</button>
                    </div>
                </div>
            `;

            item.addEventListener('click', (e) => {
                const actBtn = e.target.closest('.thumb-act-btn');
                if (actBtn) {
                    e.stopPropagation();
                    handleThumbnailPageAction(idx, actBtn.dataset.act);
                    return;
                }
                selectPage(idx);
            });

            DOM.thumbnailsGrid.appendChild(item);
            await updateSingleThumbnail(idx);
        }
    }

    async function updateSingleThumbnail(pageIndex) {
        if (!AppState.currentNotebook) return;
        const expectedNbId = AppState.currentNotebook.id;
        const pMeta = AppState.currentNotebook.pages[pageIndex];
        if (!pMeta) return;
        const thumbItem = DOM.thumbnailsGrid.querySelector(`.thumb-item[data-page-index="${pageIndex}"]`);
        if (!thumbItem) return;
        const tCanvas = thumbItem.querySelector('.thumb-canvas');
        if (!tCanvas) return;

        const tCtx = tCanvas.getContext('2d');
        tCtx.clearRect(0, 0, tCanvas.width, tCanvas.height);
        await renderPageBackgroundToContext(tCtx, tCanvas.width, tCanvas.height, pMeta, AppState.currentNotebook);
        let pData = AppState.pagesCache[pMeta.id];
        if (!pData) {
            pData = await ensurePageDataLoaded(pMeta);
            if (!AppState.currentNotebook || AppState.currentNotebook.id !== expectedNbId) return;
        }
        if (pData) {
            await renderPageObjectsToContext(tCtx, tCanvas.width, tCanvas.height, pData);
        }
        if (pageIndex === AppState.currentPageIndex) {
            snapshotActivePageToPreview(pageIndex);
        } else {
            _previewRenderedPages.delete(pMeta.id);
        }
    }

    function highlightActiveThumbnail() {
        const items = DOM.thumbnailsGrid.querySelectorAll('.thumb-item');
        items.forEach((el, i) => el.classList.toggle('active', i === AppState.currentPageIndex));
    }

    async function handleThumbnailPageAction(idx, action) {
        const pages = AppState.currentNotebook.pages;
        if (action === 'up' && idx > 0) {
            const tmp = pages[idx - 1];
            pages[idx - 1] = pages[idx];
            pages[idx] = tmp;
            AppState.currentPageIndex = idx - 1;
        } else if (action === 'down' && idx < pages.length - 1) {
            const tmp = pages[idx + 1];
            pages[idx + 1] = pages[idx];
            pages[idx] = tmp;
            AppState.currentPageIndex = idx + 1;
        } else if (action === 'dup') {
            const src = pages[idx];
            const newId = 'page_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
            const srcData = AppState.pagesCache[src.id] ? JSON.parse(JSON.stringify(AppState.pagesCache[src.id])) : null;
            if (srcData) {
                srcData.pageId = newId;
                srcData.lastModified = Date.now();
                AppState.pagesCache[newId] = srcData;
            }
            pages.splice(idx + 1, 0, {
                ...src,
                id: newId,
                isCover: false,
                duplicateFrom: src.id,
                lastModified: Date.now()
            });
            AppState.currentPageIndex = idx + 1;
        } else if (action === 'del') {
            if (pages.length <= 1) {
                alert('Ein Heft muss mindestens eine Seite enthalten.');
                return;
            }
            if (!window.confirm(`Seite ${idx + 1} wirklich löschen?`)) return;
            pages.splice(idx, 1);
            AppState.currentPageIndex = Math.max(0, Math.min(AppState.currentPageIndex, pages.length - 1));
        }

        await saveNotebookMeta();
        rebuildPagesStack(true);
        await selectPage(AppState.currentPageIndex, { scrollToPage: true });
        renderSidebarThumbnails();
    }

    async function insertBlankPageAfterCurrent() {
        if (!AppState.currentNotebook) return;
        const currMeta = getCurrentPageMeta();
        const newId = 'page_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        const newPageMeta = {
            id: newId,
            isCover: false,
            paperColor: (currMeta && !currMeta.isCover) ? currMeta.paperColor : '#fbf8ee',
            paperTemplate: (currMeta && !currMeta.isCover && !String(currMeta.paperTemplate).startsWith('cover_')) ? currMeta.paperTemplate : 'grid_5mm',
            backgroundAsset: null,
            lastModified: Date.now()
        };
        AppState.pagesCache[newId] = {
            pageId: newId,
            lastModified: Date.now(),
            strokes: [],
            shapes: [],
            texts: [],
            images: [],
            stickers: [],
            backgroundAsset: null
        };
        AppState.currentNotebook.pages.splice(AppState.currentPageIndex + 1, 0, newPageMeta);
        await saveNotebookMeta();
        rebuildPagesStack(true);
        await selectPage(AppState.currentPageIndex + 1, { scrollToPage: true });
        renderSidebarThumbnails();
    }

    // Inline Rich-Text-Editor (für Tastatur-Notizen, Textboxen & Sprechblasen)
    function updateRichTextToolbarState() {
        const tb = DOM.richTextToolbar;
        if (!tb || tb.classList.contains('hidden')) return;
        const cmds = [
            'bold', 'italic', 'underline', 'strikeThrough',
            'justifyLeft', 'justifyCenter', 'justifyRight', 'justifyFull',
            'insertUnorderedList', 'insertOrderedList'
        ];
        cmds.forEach(cmd => {
            const btn = tb.querySelector(`[data-rte-cmd="${cmd}"]`);
            if (!btn) return;
            let active = false;
            try { active = document.queryCommandState(cmd); } catch (_) {}
            btn.classList.toggle('active', Boolean(active));
        });
    }

    let _savedRteRange = null;
    function saveRteSelectionIfInside() {
        const area = DOM.inlineTextArea;
        if (!area) return;
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && area.contains(sel.anchorNode) && area.contains(sel.focusNode)) {
            _savedRteRange = sel.getRangeAt(0).cloneRange();
        }
    }

    function restoreRteSelection() {
        const area = DOM.inlineTextArea;
        if (!area || !_savedRteRange) return false;
        try {
            if (!area.contains(_savedRteRange.startContainer) || !area.contains(_savedRteRange.endContainer)) {
                return false;
            }
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(_savedRteRange);
            return !sel.isCollapsed;
        } catch (_) {
            return false;
        }
    }

    function applyFontSizeToSelection(px) {
        const area = DOM.inlineTextArea;
        if (!area) return;
        area.focus();
        let sel = window.getSelection();
        let hasSelectionInArea = sel && sel.rangeCount > 0 && !sel.isCollapsed && area.contains(sel.anchorNode);
        if (!hasSelectionInArea) {
            hasSelectionInArea = restoreRteSelection();
            sel = window.getSelection();
        }

        if (hasSelectionInArea) {
            try {
                document.execCommand('fontSize', false, '7');
                const fonts = area.querySelectorAll('font[size="7"]');
                fonts.forEach(f => {
                    const span = document.createElement('span');
                    span.style.fontSize = px + 'px';
                    while (f.firstChild) span.appendChild(f.firstChild);
                    f.replaceWith(span);
                });
            } catch (_) {}
        } else {
            const isEmpty = (area.innerText || '').replace(/\u200B/g, '').trim() === '';
            if (isEmpty) {
                area.style.fontSize = px + 'px';
                if (AppState.editingTextObj) AppState.editingTextObj.fontSize = px;
            } else {
                // Nur ab Cursor-Position für neu getippten Text anwenden (bestehenden Text nicht verändern!)
                if (!sel || sel.rangeCount === 0 || !area.contains(sel.anchorNode)) {
                    restoreRteSelection();
                    sel = window.getSelection();
                }
                if (sel && sel.rangeCount > 0 && area.contains(sel.anchorNode)) {
                    const range = sel.getRangeAt(0);
                    range.collapse(false);
                    const span = document.createElement('span');
                    span.style.fontSize = px + 'px';
                    const zws = document.createTextNode('\u200B');
                    span.appendChild(zws);
                    range.insertNode(span);
                    const newRange = document.createRange();
                    newRange.setStart(zws, 1);
                    newRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                }
            }
        }
        saveRteSelectionIfInside();
        area.focus();
    }

    function openInlineTextEditorAt(x, y, existingTextObj = null) {
        commitInlineTextIfActive();

        const defaultW = existingTextObj
            ? Math.max(220, Math.min(PAGE_WIDTH - 40, existingTextObj.w || 520))
            : Math.min(540, PAGE_WIDTH - 40);
        const startX = Math.max(20, Math.min(PAGE_WIDTH - defaultW - 20, x));
        const startY = Math.max(20, Math.min(PAGE_HEIGHT - 180, y));

        if (existingTextObj) {
            AppState.editingExistingTextId = existingTextObj.id;
            AppState.editingTextObj = {
                ...existingTextObj,
                x: Math.max(10, Math.min(PAGE_WIDTH - defaultW - 10, existingTextObj.x)),
                y: existingTextObj.y,
                w: defaultW
            };
        } else {
            AppState.editingExistingTextId = null;
            AppState.editingTextObj = {
                id: 'txt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                x: startX,
                y: startY,
                w: defaultW,
                text: '',
                richHtml: '',
                color: AppState.activeColor || '#111827',
                fontSize: parseInt(DOM.textFontSize.value, 10) || 32,
                fontFamily: (DOM.textFontFamily && DOM.textFontFamily.value) || 'sans',
                align: 'left',
                bgColor: (DOM.textBgColor && DOM.textBgColor.value) || 'transparent',
                hasBox: DOM.textHasBox.checked,
                hasBubble: DOM.textHasBubble.checked,
                hasPostit: Boolean(DOM.textHasPostit && DOM.textHasPostit.checked),
                postitTitle: (DOM.textPostitTitle && DOM.textPostitTitle.value) || 'Notiz'
            };
        }

        const obj = AppState.editingTextObj;
        DOM.inlineTextWrap.style.left = obj.x + 'px';
        DOM.inlineTextWrap.style.top = obj.y + 'px';
        DOM.inlineTextWrap.style.width = Math.max(220, obj.w || 520) + 'px';
        DOM.inlineTextArea.style.minHeight = Math.max(96, (obj.h || 110) - 24) + 'px';

        if (DOM.textFontSize) DOM.textFontSize.value = String(obj.fontSize || 32);
        if (DOM.textFontFamily) DOM.textFontFamily.value = obj.fontFamily || 'sans';
        if (DOM.textForeColor) DOM.textForeColor.value = /^#[0-9a-f]{6}$/i.test(obj.color || '') ? obj.color : '#111827';
        if (DOM.textBgColor) DOM.textBgColor.value = obj.bgColor || 'transparent';
        if (DOM.textHasBox) DOM.textHasBox.checked = Boolean(obj.hasBox);
        if (DOM.textHasBubble) DOM.textHasBubble.checked = Boolean(obj.hasBubble);
        if (DOM.textHasPostit) DOM.textHasPostit.checked = Boolean(obj.hasPostit);
        if (DOM.textPostitTitle) DOM.textPostitTitle.value = obj.postitTitle || 'Notiz';

        syncInlinePostitVisuals();

        DOM.inlineTextArea.style.fontSize = (obj.fontSize || 32) + 'px';
        DOM.inlineTextArea.style.fontFamily = getTextFontFamilyStack(obj.fontFamily || 'sans');
        DOM.inlineTextArea.style.color = obj.color || '#111827';

        if (obj.richHtml) {
            DOM.inlineTextArea.innerHTML = sanitizeRichHtml(obj.richHtml);
        } else if (obj.text) {
            DOM.inlineTextArea.innerHTML = escapeHtml(obj.text).replace(/\n/g, '<br>');
        } else {
            DOM.inlineTextArea.innerHTML = '';
        }

        DOM.inlineTextWrap.classList.remove('hidden');
        if (DOM.richTextToolbar) DOM.richTextToolbar.classList.remove('hidden');
        redrawMainCanvas();

        setTimeout(() => {
            DOM.inlineTextArea.focus();
            // Caret ans Ende setzen
            try {
                const range = document.createRange();
                range.selectNodeContents(DOM.inlineTextArea);
                range.collapse(false);
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
            } catch (_) {}
            updateRichTextToolbarState();
        }, 20);
    }

    function cancelInlineTextEdit() {
        if (!AppState.editingTextObj) return;
        AppState.editingTextObj = null;
        AppState.editingExistingTextId = null;
        DOM.inlineTextWrap.classList.add('hidden');
        if (DOM.richTextToolbar) DOM.richTextToolbar.classList.add('hidden');
        redrawMainCanvas();
    }

    function commitInlineTextIfActive() {
        if (!AppState.editingTextObj) return;
        const plainText = (DOM.inlineTextArea.innerText || '').replace(/\u200B/g, '').replace(/\r\n/g, '\n').trim();
        const cleanHtml = sanitizeRichHtml(DOM.inlineTextArea.innerHTML).replace(/\u200B/g, '');
        const existingId = AppState.editingExistingTextId;
        const pageData = getCurrentPageData();

        if (plainText !== '') {
            saveHistorySnapshot();
            const obj = AppState.editingTextObj;
            obj.text = plainText;
            obj.richHtml = cleanHtml;
            obj.color = (DOM.textForeColor && DOM.textForeColor.value) || obj.color || AppState.activeColor || '#111827';
            obj.fontSize = parseInt(DOM.textFontSize.value, 10) || obj.fontSize || 24;
            obj.fontFamily = (DOM.textFontFamily && DOM.textFontFamily.value) || obj.fontFamily || 'sans';
            obj.bgColor = (DOM.textBgColor && DOM.textBgColor.value) || 'transparent';
            obj.hasBox = DOM.textHasBox.checked;
            obj.hasBubble = DOM.textHasBubble.checked;
            obj.hasPostit = Boolean(DOM.textHasPostit && DOM.textHasPostit.checked);
            obj.postitTitle = obj.hasPostit ? ((DOM.textPostitTitle && DOM.textPostitTitle.value.trim()) || 'Notiz') : '';

            const measuredW = Math.round(DOM.inlineTextWrap.offsetWidth || obj.w || 520);
            obj.w = Math.max(200, Math.min(PAGE_WIDTH - 40, measuredW));
            obj.h = 0; // Höhe beim Zeichnen exakt berechnen

            if (pageData) {
                if (existingId) {
                    const idx = (pageData.texts || []).findIndex(t => t.id === existingId);
                    if (idx >= 0) {
                        pageData.texts[idx] = obj;
                    } else {
                        pageData.texts.push(obj);
                    }
                } else {
                    pageData.texts.push(obj);
                }
                triggerPageAutoSave();
            }
        } else if (existingId && pageData) {
            // Wenn ein bestehendes Textfeld komplett geleert wurde -> entfernen
            saveHistorySnapshot();
            pageData.texts = (pageData.texts || []).filter(t => t.id !== existingId);
            triggerPageAutoSave();
        }

        AppState.editingTextObj = null;
        AppState.editingExistingTextId = null;
        DOM.inlineTextWrap.classList.add('hidden');
        if (DOM.richTextToolbar) DOM.richTextToolbar.classList.add('hidden');
        redrawMainCanvas();
        scheduleThumbnailRefresh(AppState.currentPageIndex);
    }

    function syncInlinePostitVisuals() {
        const isPostit = Boolean(DOM.textHasPostit && DOM.textHasPostit.checked);
        const bgVal = (DOM.textBgColor && DOM.textBgColor.value) || 'transparent';
        if (DOM.rtePostitHeader) {
            DOM.rtePostitHeader.classList.toggle('hidden', !isPostit);
            if (isPostit) {
                const pal = getPostitPalette(bgVal === 'transparent' ? '#fef9c3' : bgVal);
                DOM.rtePostitHeader.style.background = pal.header;
                DOM.inlineTextArea.style.backgroundColor = pal.body;
                return;
            }
        }
        if (DOM.inlineTextArea) {
            DOM.inlineTextArea.style.backgroundColor = (bgVal && bgVal !== 'transparent') ? bgVal : 'transparent';
        }
    }

    function initRichTextEditorEvents() {
        const wrap = DOM.inlineTextWrap;
        const tb = DOM.richTextToolbar;
        const area = DOM.inlineTextArea;
        if (!wrap || !tb || !area) return;

        // Klicks & Ziehen (Textmarkieren!) in Box oder Toolbar dürfen niemals an canvasViewport durchschlagen
        [wrap, tb].forEach(el => {
            el.addEventListener('pointerdown', (e) => e.stopPropagation());
            el.addEventListener('pointermove', (e) => e.stopPropagation());
            el.addEventListener('pointerup', (e) => e.stopPropagation());
            el.addEventListener('mousedown', (e) => e.stopPropagation());
        });

        // Beim Einfügen (Strg+V) fremde Mini-Web-Schriftgrößen entfernen und sauberen Text einfügen
        area.addEventListener('paste', (e) => {
            e.preventDefault();
            const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
            if (text) {
                try {
                    document.execCommand('insertText', false, text);
                } catch (_) {
                    const sel = window.getSelection();
                    if (sel && sel.rangeCount > 0) {
                        const range = sel.getRangeAt(0);
                        range.deleteContents();
                        range.insertNode(document.createTextNode(text));
                        range.collapse(false);
                    }
                }
            }
        });

        // Toolbar-Buttons (mousedown preventDefault hält die Textauswahl aktiv!)
        tb.querySelectorAll('[data-rte-cmd]').forEach(btn => {
            btn.addEventListener('mousedown', (e) => e.preventDefault());
            btn.addEventListener('click', () => {
                const cmd = btn.dataset.rteCmd;
                area.focus();
                try { document.execCommand(cmd, false, null); } catch (_) {}
                updateRichTextToolbarState();
            });
        });

        // Gelb hervorheben (Toggle)
        const hiliteBtn = document.getElementById('btn-text-hilite');
        if (hiliteBtn) {
            hiliteBtn.addEventListener('mousedown', (e) => e.preventDefault());
            hiliteBtn.addEventListener('click', () => {
                area.focus();
                let currentBg = '';
                try { currentBg = String(document.queryCommandValue('hiliteColor') || ''); } catch (_) {}
                const isYellow = /254,\s*240,\s*138|#fef08a/i.test(currentBg);
                try {
                    document.execCommand('hiliteColor', false, isYellow ? 'transparent' : '#fef08a');
                } catch (_) {
                    try { document.execCommand('backColor', false, isYellow ? 'transparent' : '#fef08a'); } catch (__) {}
                }
                updateRichTextToolbarState();
            });
        }

        // Schriftfarbe (Swatches + Color-Picker)
        function applyForeColor(hex) {
            if (DOM.textForeColor) DOM.textForeColor.value = hex;
            area.focus();
            let sel = window.getSelection();
            let hasSelection = sel && sel.rangeCount > 0 && !sel.isCollapsed && area.contains(sel.anchorNode);
            if (!hasSelection) {
                hasSelection = restoreRteSelection();
            }
            if (hasSelection) {
                try { document.execCommand('foreColor', false, hex); } catch (_) {}
            } else {
                area.style.color = hex;
                if (AppState.editingTextObj) AppState.editingTextObj.color = hex;
                try { document.execCommand('foreColor', false, hex); } catch (_) {}
            }
            saveRteSelectionIfInside();
        }

        tb.querySelectorAll('[data-rte-color]').forEach(dot => {
            dot.addEventListener('mousedown', (e) => e.preventDefault());
            dot.addEventListener('click', () => applyForeColor(dot.dataset.rteColor));
        });

        if (DOM.textForeColor) {
            DOM.textForeColor.addEventListener('input', () => applyForeColor(DOM.textForeColor.value));
        }

        // Schriftgröße & Schriftart
        if (DOM.textFontSize) {
            DOM.textFontSize.addEventListener('change', () => {
                const px = parseInt(DOM.textFontSize.value, 10) || 24;
                applyFontSizeToSelection(px);
            });
        }

        if (DOM.textFontFamily) {
            DOM.textFontFamily.addEventListener('change', () => {
                const fam = DOM.textFontFamily.value || 'sans';
                area.style.fontFamily = getTextFontFamilyStack(fam);
                if (AppState.editingTextObj) AppState.editingTextObj.fontFamily = fam;
                area.focus();
            });
        }

        if (DOM.textBgColor) {
            DOM.textBgColor.addEventListener('change', () => {
                const bg = DOM.textBgColor.value || 'transparent';
                if (AppState.editingTextObj) AppState.editingTextObj.bgColor = bg;
                syncInlinePostitVisuals();
                area.focus();
            });
        }

        if (DOM.textHasPostit) {
            DOM.textHasPostit.addEventListener('change', () => {
                const on = DOM.textHasPostit.checked;
                if (on) {
                    if (DOM.textHasBubble) DOM.textHasBubble.checked = false;
                    if (DOM.textBgColor && (DOM.textBgColor.value === 'transparent' || DOM.textBgColor.value === '#ffffff')) {
                        DOM.textBgColor.value = '#fef9c3';
                    }
                    if (AppState.editingTextObj) {
                        AppState.editingTextObj.hasPostit = true;
                        AppState.editingTextObj.hasBubble = false;
                        AppState.editingTextObj.bgColor = DOM.textBgColor ? DOM.textBgColor.value : '#fef9c3';
                    }
                } else if (AppState.editingTextObj) {
                    AppState.editingTextObj.hasPostit = false;
                }
                syncInlinePostitVisuals();
                if (on && DOM.textPostitTitle) {
                    DOM.textPostitTitle.focus();
                    DOM.textPostitTitle.select();
                } else {
                    area.focus();
                }
            });
        }

        if (DOM.textHasBubble) {
            DOM.textHasBubble.addEventListener('change', () => {
                if (DOM.textHasBubble.checked && DOM.textHasPostit) {
                    DOM.textHasPostit.checked = false;
                    if (AppState.editingTextObj) AppState.editingTextObj.hasPostit = false;
                    syncInlinePostitVisuals();
                }
            });
        }

        if (DOM.textPostitTitle) {
            DOM.textPostitTitle.addEventListener('keydown', (e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    area.focus();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelInlineTextEdit();
                }
            });
            DOM.textPostitTitle.addEventListener('input', () => {
                if (AppState.editingTextObj) AppState.editingTextObj.postitTitle = DOM.textPostitTitle.value;
            });
        }

        wrap.querySelectorAll('[data-postit-preset]').forEach(chip => {
            chip.addEventListener('mousedown', (e) => e.preventDefault());
            chip.addEventListener('click', () => {
                const val = chip.dataset.postitPreset || 'Notiz';
                if (DOM.textPostitTitle) DOM.textPostitTitle.value = val;
                if (AppState.editingTextObj) AppState.editingTextObj.postitTitle = val;
                area.focus();
            });
        });

        // Abbrechen & Übernehmen
        const btnCancel = document.getElementById('btn-text-cancel');
        if (btnCancel) btnCancel.addEventListener('click', cancelInlineTextEdit);
        const btnCommit = document.getElementById('btn-text-commit');
        if (btnCommit) btnCommit.addEventListener('click', commitInlineTextIfActive);

        // Tastatur-Shortcuts im Editor
        area.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                commitInlineTextIfActive();
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                cancelInlineTextEdit();
                return;
            }
            if (e.key === 'Tab') {
                e.preventDefault();
                try { document.execCommand(e.shiftKey ? 'outdent' : 'indent', false, null); } catch (_) {}
            }
        });

        area.addEventListener('keyup', () => { saveRteSelectionIfInside(); updateRichTextToolbarState(); });
        area.addEventListener('mouseup', () => { saveRteSelectionIfInside(); updateRichTextToolbarState(); });
        document.addEventListener('selectionchange', () => {
            if (!wrap.classList.contains('hidden') && document.activeElement === area) {
                saveRteSelectionIfInside();
                updateRichTextToolbarState();
            }
        });

        // Editor-Box über Kopfzeile 1:1 (Zoom-korrigiert) verschieben
        const dragHandle = document.getElementById('rte-drag-handle');
        if (dragHandle) {
            let dragState = null;
            dragHandle.addEventListener('pointerdown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!AppState.editingTextObj) return;
                dragState = {
                    pointerId: e.pointerId,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origX: AppState.editingTextObj.x,
                    origY: AppState.editingTextObj.y,
                    boxW: wrap.offsetWidth || AppState.editingTextObj.w || 520,
                    boxH: wrap.offsetHeight || 140
                };
                try { dragHandle.setPointerCapture(e.pointerId); } catch (_) {}
            });
            dragHandle.addEventListener('pointermove', (e) => {
                if (!dragState || e.pointerId !== dragState.pointerId || !AppState.editingTextObj) return;
                const zoom = Math.max(0.1, AppState.viewZoom || 1);
                const dx = (e.clientX - dragState.startClientX) / zoom;
                const dy = (e.clientY - dragState.startClientY) / zoom;
                const maxX = Math.max(10, PAGE_WIDTH - dragState.boxW - 10);
                const maxY = Math.max(10, PAGE_HEIGHT - Math.min(dragState.boxH, 120) - 10);
                const nx = Math.max(10, Math.min(maxX, dragState.origX + dx));
                const ny = Math.max(10, Math.min(maxY, dragState.origY + dy));
                AppState.editingTextObj.x = nx;
                AppState.editingTextObj.y = ny;
                wrap.style.left = nx + 'px';
                wrap.style.top = ny + 'px';
            });
            const endDrag = (e) => {
                if (!dragState || e.pointerId !== dragState.pointerId) return;
                try { dragHandle.releasePointerCapture(e.pointerId); } catch (_) {}
                dragState = null;
            };
            dragHandle.addEventListener('pointerup', endDrag);
            dragHandle.addEventListener('pointercancel', endDrag);
        }

        // Zoom-korrigierter Resize-Griff unten rechts (ersetzt fehlerhaftes natives CSS-resize im transform:scale)
        const resizeHandle = document.getElementById('rte-resize-handle');
        if (resizeHandle) {
            let resState = null;
            resizeHandle.addEventListener('pointerdown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!AppState.editingTextObj) return;
                resState = {
                    pointerId: e.pointerId,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origW: wrap.offsetWidth || AppState.editingTextObj.w || 520,
                    origMinH: area.offsetHeight || 96
                };
                try { resizeHandle.setPointerCapture(e.pointerId); } catch (_) {}
            });
            resizeHandle.addEventListener('pointermove', (e) => {
                if (!resState || e.pointerId !== resState.pointerId || !AppState.editingTextObj) return;
                const zoom = Math.max(0.1, AppState.viewZoom || 1);
                const dx = (e.clientX - resState.startClientX) / zoom;
                const dy = (e.clientY - resState.startClientY) / zoom;
                const maxW = Math.max(220, PAGE_WIDTH - AppState.editingTextObj.x - 12);
                const newW = Math.round(Math.max(220, Math.min(maxW, resState.origW + dx)));
                const newMinH = Math.round(Math.max(72, Math.min(900, resState.origMinH + dy)));
                AppState.editingTextObj.w = newW;
                wrap.style.width = newW + 'px';
                area.style.minHeight = newMinH + 'px';
            });
            const endResize = (e) => {
                if (!resState || e.pointerId !== resState.pointerId) return;
                try { resizeHandle.releasePointerCapture(e.pointerId); } catch (_) {}
                resState = null;
            };
            resizeHandle.addEventListener('pointerup', endResize);
            resizeHandle.addEventListener('pointercancel', endResize);
        }
    }

    // =========================================================================
    // 14. TOOLBAR, STRICHSTÄRKEN-SLOTS, FARBEN & LINEAL BINDINGS
    // =========================================================================
    function getCurrentStrokeWidth() {
        const sub = AppState.penSubMode || 'ballpoint';
        const slots = AppState.widthSlots[sub] || AppState.widthSlots.ballpoint;
        return slots[AppState.activeWidthSlot] || 4.0;
    }

    function updateWidthSlotUI() {
        const sub = AppState.penSubMode || 'ballpoint';
        const slots = AppState.widthSlots[sub] || AppState.widthSlots.ballpoint;
        for (let i = 0; i < 3; i++) {
            const w = slots[i];
            const prev = document.getElementById('width-preview-' + i);
            const val = document.getElementById('width-val-' + i);
            if (prev) prev.style.height = Math.max(2, Math.min(14, w * 0.65)) + 'px';
            if (val) val.textContent = Number(w).toFixed(1);
        }
        document.querySelectorAll('.width-slot-btn').forEach((btn, idx) => {
            btn.classList.toggle('active', idx === AppState.activeWidthSlot);
        });
    }

    function setActiveTool(toolName) {
        commitInlineTextIfActive();
        if (toolName !== 'lasso') clearLassoSelection();
        if (toolName !== 'select') {
            clearObjectSelection();
        }
        if (toolName !== 'image' && toolName !== 'select') {
            AppState.selectedImageId = null;
        }
        if (toolName !== 'lab' && toolName !== 'select') {
            AppState.selectedLabId = null;
            if (window.WebNotesLab) {
                window.WebNotesLab.openLabDrawer(false);
                window.WebNotesLab.syncLabInspectorUI();
            }
        }
        if (!AppState.mousePanState) {
            setCanvasCursor(getToolCanvasCursor(toolName));
        }
        drawUIOverlay();
        AppState.activeTool = toolName;

        document.querySelectorAll('.top-bar-center .tool-btn[data-tool]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tool === toolName);
        });

        const extraWrap = document.getElementById('pill-extra-controls');
        const eraserGroup = document.getElementById('eraser-options');
        const shapeGroup = document.getElementById('shape-options');
        const imageGroup = document.getElementById('image-options');
        const labGroup = document.getElementById('lab-options');

        eraserGroup.classList.add('hidden');
        shapeGroup.classList.add('hidden');
        if (imageGroup) imageGroup.classList.add('hidden');
        if (labGroup) labGroup.classList.add('hidden');
        extraWrap.classList.add('hidden');

        const shapeDrawer = document.getElementById('shape-catalog-drawer');
        const isShapeMode = (toolName === 'shapes' || (toolName === 'pen' && AppState.penSubMode === 'shape_draw'));
        if (shapeDrawer && !isShapeMode) {
            shapeDrawer.classList.add('hidden');
        }

        if (toolName === 'eraser') {
            extraWrap.classList.remove('hidden');
            eraserGroup.classList.remove('hidden');
        } else if (isShapeMode) {
            extraWrap.classList.remove('hidden');
            shapeGroup.classList.remove('hidden');
            if (shapeDrawer) shapeDrawer.classList.remove('hidden');
        } else if (toolName === 'image' && imageGroup) {
            extraWrap.classList.remove('hidden');
            imageGroup.classList.remove('hidden');
        } else if (toolName === 'lab' && labGroup) {
            extraWrap.classList.remove('hidden');
            labGroup.classList.remove('hidden');
            if (window.WebNotesLab) {
                window.WebNotesLab.openLabDrawer(true);
            }
        }
    }

    function buildRulerScaleSVG() {
        const ticksEl = DOM.rulerEl ? DOM.rulerEl.querySelector('.ruler-ticks') : null;
        if (!ticksEl) return;
        // .interactive-ruler hat width: 680px + border: 2px (box-sizing: border-box) -> Innenbreite exakt 676px!
        // SVG-viewBox und CSS-Breite müssen 1:1 identisch sein (676px), damit 1 SVG-Einheit = exakt 1 Seiten-Pixel ist.
        const innerW = 676;
        const startX = 18; // 12 cm * 53.3333px = 640px -> 18px Rand links & rechts
        const mmStep = PX_PER_CM / 10;
        const parts = [];
        for (let mm = 0; mm <= 120; mm++) {
            const x = startX + mm * mmStep;
            const isCm = mm % 10 === 0;
            const isHalfCm = mm % 5 === 0;
            const h = isCm ? 17 : (isHalfCm ? 11 : 6.5);
            parts.push(`<line x1="${x.toFixed(2)}" y1="0" x2="${x.toFixed(2)}" y2="${h}" stroke="${isCm ? '#0369a1' : '#0284c7'}" stroke-width="${isCm ? 1.5 : (isHalfCm ? 1.1 : 0.85)}"/>`);
            if (isCm) {
                const cm = mm / 10;
                parts.push(`<text x="${x.toFixed(2)}" y="28" text-anchor="middle" font-size="11" font-weight="800" fill="#0369a1">${cm}</text>`);
            }
        }
        ticksEl.innerHTML = `<svg viewBox="0 0 ${innerW} 32" width="${innerW}" height="32" style="display:block;width:${innerW}px;height:32px;overflow:visible;">${parts.join('')}</svg>`;
    }

    function initRulerInteractions() {
        buildRulerScaleSVG();
        const rulerEl = DOM.rulerEl;
        const rotHandle = document.getElementById('ruler-rotate-handle');

        rulerEl.addEventListener('pointerdown', (e) => {
            if (e.target.closest('#btn-ruler-snap-0')) return;
            e.stopPropagation();
            e.preventDefault();
            rulerEl.setPointerCapture(e.pointerId);
            if (e.target === rotHandle || e.target.closest('#ruler-rotate-handle')) {
                AppState.ruler.rotating = true;
                AppState.ruler.dragStartY = e.clientY;
                AppState.ruler.startAngle = AppState.ruler.angleDeg;
            } else {
                AppState.ruler.dragging = true;
                AppState.ruler.dragStartX = e.clientX;
                AppState.ruler.dragStartY = e.clientY;
                AppState.ruler.startRulerX = AppState.ruler.x;
                AppState.ruler.startRulerY = AppState.ruler.y;
            }
        });

        rulerEl.addEventListener('pointermove', (e) => {
            if (!AppState.ruler.dragging && !AppState.ruler.rotating) return;
            e.stopPropagation();
            e.preventDefault();
            if (AppState.ruler.dragging) {
                const dx = (e.clientX - AppState.ruler.dragStartX) / AppState.viewZoom;
                const dy = (e.clientY - AppState.ruler.dragStartY) / AppState.viewZoom;
                AppState.ruler.x = AppState.ruler.startRulerX + dx;
                AppState.ruler.y = AppState.ruler.startRulerY + dy;
            } else if (AppState.ruler.rotating) {
                const dy = e.clientY - AppState.ruler.dragStartY;
                AppState.ruler.angleDeg = Math.round((AppState.ruler.startAngle + dy * 0.45) % 360);
            }
            updateRulerTransform();
        });

        rulerEl.addEventListener('pointerup', (e) => {
            AppState.ruler.dragging = false;
            AppState.ruler.rotating = false;
            try { rulerEl.releasePointerCapture(e.pointerId); } catch (_) {}
        });

        document.getElementById('btn-ruler-snap-0').addEventListener('click', (e) => {
            e.stopPropagation();
            AppState.ruler.angleDeg = (Math.abs(AppState.ruler.angleDeg) < 45) ? 90 : 0;
            updateRulerTransform();
        });
    }

    function updateRulerTransform() {
        DOM.rulerEl.style.transform = `translate(${AppState.ruler.x}px, ${AppState.ruler.y}px) rotate(${AppState.ruler.angleDeg}deg)`;
        DOM.rulerAngleBadge.textContent = `${AppState.ruler.angleDeg}°`;
    }

    // =========================================================================
    // 14b. INTERAKTIVES GEODREIECK (EXAKTER CM-MASSSTAB, WINKELMESSER, KANTEN-SNAPPING)
    // =========================================================================
    function buildGeodreieckSVG() {
        const svg = DOM.geoSvg;
        if (!svg) return;

        const W = 852;
        const H = 426;
        const CX = 426;
        const CY = 426;

        const parts = [];
        parts.push(`
            <defs>
                <linearGradient id="geo-glass-grad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="rgba(235, 244, 255, 0.78)"/>
                    <stop offset="100%" stop-color="rgba(255, 255, 255, 0.70)"/>
                </linearGradient>
                <clipPath id="geo-tri-clip">
                    <polygon points="0,${H} ${CX},0 ${W},${H}"/>
                </clipPath>
            </defs>
        `);

        // 1. Hauptkörper (klick-/ziehbar nur innerhalb des Dreiecks!)
        parts.push(`<polygon class="geo-hit-area" points="0,${H} ${CX},0 ${W},${H}" fill="url(#geo-glass-grad)" stroke="#334155" stroke-width="2" stroke-linejoin="round"/>`);

        // Alles Innere sauber aufs Dreieck clippen
        parts.push(`<g clip-path="url(#geo-tri-clip)" pointer-events="none">`);

        // 2. Farbiger Winkelmesser-Bogen (angelehnt an klassisches Schul-Geodreieck)
        const arcBand = (degStart, degEnd, rIn, rOut, fill) => {
            const a1 = (degStart * Math.PI) / 180;
            const a2 = (degEnd * Math.PI) / 180;
            const x1o = CX + rOut * Math.cos(a1), y1o = CY - rOut * Math.sin(a1);
            const x2o = CX + rOut * Math.cos(a2), y2o = CY - rOut * Math.sin(a2);
            const x2i = CX + rIn * Math.cos(a2),  y2i = CY - rIn * Math.sin(a2);
            const x1i = CX + rIn * Math.cos(a1),  y1i = CY - rIn * Math.sin(a1);
            return `<path d="M${x1o.toFixed(1)},${y1o.toFixed(1)} A${rOut},${rOut} 0 0,0 ${x2o.toFixed(1)},${y2o.toFixed(1)} L${x2i.toFixed(1)},${y2i.toFixed(1)} A${rIn},${rIn} 0 0,1 ${x1i.toFixed(1)},${y1i.toFixed(1)} Z" fill="${fill}"/>`;
        };
        const rBandIn = 212;
        const rBandOut = 242;
        parts.push(arcBand(6, 25, rBandIn, rBandOut, 'rgba(250, 232, 100, 0.72)'));
        parts.push(arcBand(25, 45, rBandIn, rBandOut, 'rgba(154, 230, 150, 0.65)'));
        parts.push(arcBand(45, 65, rBandIn, rBandOut, 'rgba(135, 218, 240, 0.66)'));
        parts.push(arcBand(65, 115, rBandIn, rBandOut, 'rgba(244, 148, 152, 0.72)'));
        parts.push(arcBand(115, 135, rBandIn, rBandOut, 'rgba(135, 218, 240, 0.66)'));
        parts.push(arcBand(135, 155, rBandIn, rBandOut, 'rgba(154, 230, 150, 0.65)'));
        parts.push(arcBand(155, 174, rBandIn, rBandOut, 'rgba(250, 232, 100, 0.72)'));

        // Raute bei 90°
        parts.push(`<polygon points="${CX},${CY - rBandOut - 12} ${CX + 13},${CY - (rBandIn + rBandOut) / 2} ${CX},${CY - rBandIn + 12} ${CX - 13},${CY - (rBandIn + rBandOut) / 2}" fill="rgba(244, 148, 152, 0.85)"/>`);

        // 3. Grad-Striche am inneren Halbkreis (r = 186..198) & an den beiden 45°-Schenkeln
        const rInnerBase = 186;
        for (let deg = 5; deg <= 175; deg++) {
            const rad = (deg * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            const isTen = deg % 10 === 0;
            const isFive = deg % 5 === 0;

            // Innerer Halbkreis
            const lenIn = isTen ? 14 : (isFive ? 10 : 6);
            const ix1 = CX + rInnerBase * cos;
            const iy1 = CY - rInnerBase * sin;
            const ix2 = CX + (rInnerBase + lenIn) * cos;
            const iy2 = CY - (rInnerBase + lenIn) * sin;
            parts.push(`<line x1="${ix1.toFixed(1)}" y1="${iy1.toFixed(1)}" x2="${ix2.toFixed(1)}" y2="${iy2.toFixed(1)}" stroke="#1e293b" stroke-width="${isTen ? 1.4 : 0.85}"/>`);

            // Äußere 45°-Schenkel (Strahl vom Nullpunkt bis zur Kante)
            const tEdge = H / (Math.abs(cos) + sin);
            const lenOut = isTen ? 18 : (isFive ? 12 : 7);
            const ox1 = CX + tEdge * cos;
            const oy1 = CY - tEdge * sin;
            const ox2 = CX + (tEdge - lenOut) * cos;
            const oy2 = CY - (tEdge - lenOut) * sin;
            parts.push(`<line x1="${ox1.toFixed(1)}" y1="${oy1.toFixed(1)}" x2="${ox2.toFixed(1)}" y2="${oy2.toFixed(1)}" stroke="#1e293b" stroke-width="${isTen ? 1.4 : 0.85}"/>`);

            // Lange Winkellinien bei jedem 10°-Schritt im oberen Bereich
            if (isTen && deg >= 20 && deg <= 160 && deg !== 90) {
                const lx1 = CX + (rBandOut + 3) * cos;
                const ly1 = CY - (rBandOut + 3) * sin;
                const lx2 = CX + (tEdge - 18) * cos;
                const ly2 = CY - (tEdge - 18) * sin;
                if (tEdge - 18 > rBandOut + 6) {
                    parts.push(`<line x1="${lx1.toFixed(1)}" y1="${ly1.toFixed(1)}" x2="${lx2.toFixed(1)}" y2="${ly2.toFixed(1)}" stroke="#475569" stroke-width="0.9" opacity="0.75"/>`);
                }
            }
        }

        // 4. Grad-Zahlen (äußere Skala 10..170 im Farbband, innere Gegenskala 170..10)
        for (let deg = 10; deg <= 170; deg += 10) {
            const rad = (deg * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            const rot = 90 - deg;

            // Äußere Skala (rechts 10..90..170 links)
            const rTextOut = 227;
            const tx = CX + rTextOut * cos;
            const ty = CY - rTextOut * sin;
            parts.push(`<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${deg === 90 ? 18 : 13.5}" font-weight="800" fill="#0f172a" transform="rotate(${rot.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)})">${deg}</text>`);

            // Innere Gegenskala (170..10, ohne doppelte 90)
            if (deg !== 90) {
                const rTextIn = 204;
                const ix = CX + rTextIn * cos;
                const iy = CY - rTextIn * sin;
                parts.push(`<text x="${ix.toFixed(1)}" y="${iy.toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="11" font-weight="700" fill="#334155" transform="rotate(${rot.toFixed(1)} ${ix.toFixed(1)} ${iy.toFixed(1)})">${180 - deg}</text>`);
            }
        }

        // 5. 90°-Mittellinie & 45°-Hilfslinien
        parts.push(`<line x1="${CX}" y1="${CY}" x2="${CX}" y2="0" stroke="#0f172a" stroke-width="1.35"/>`);
        parts.push(`<line x1="${CX}" y1="${CY}" x2="${(CX - 180 * Math.SQRT1_2).toFixed(1)}" y2="${(CY - 180 * Math.SQRT1_2).toFixed(1)}" stroke="#334155" stroke-width="1" stroke-dasharray="6 5"/>`);
        parts.push(`<line x1="${CX}" y1="${CY}" x2="${(CX + 180 * Math.SQRT1_2).toFixed(1)}" y2="${(CY - 180 * Math.SQRT1_2).toFixed(1)}" stroke="#334155" stroke-width="1" stroke-dasharray="6 5"/>`);

        // 6. Parallellinien alle 0,5 cm bis 3,5 cm + vertikale Abstandsskalen (1..3 cm)
        for (let halfCm = 1; halfCm <= 7; halfCm++) {
            const distPx = halfCm * (PX_PER_CM / 2);
            const yPos = CY - distPx;
            const maxHalfSpan = Math.sqrt(Math.max(0, 178 * 178 - distPx * distPx)) - 10;
            if (maxHalfSpan > 20) {
                const isWholeCm = halfCm % 2 === 0;
                parts.push(`<line x1="${(CX - maxHalfSpan).toFixed(1)}" y1="${yPos.toFixed(1)}" x2="${(CX + maxHalfSpan).toFixed(1)}" y2="${yPos.toFixed(1)}" stroke="#334155" stroke-width="${isWholeCm ? 1.1 : 0.75}" opacity="${isWholeCm ? 0.82 : 0.55}"/>`);
                if (isWholeCm) {
                    const cmVal = halfCm / 2;
                    const labelOffset = Math.min(118, maxHalfSpan - 6);
                    parts.push(`<text x="${(CX - labelOffset).toFixed(1)}" y="${(yPos - 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="#1e293b">${cmVal}</text>`);
                    parts.push(`<text x="${(CX + labelOffset).toFixed(1)}" y="${(yPos - 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="#1e293b">${cmVal}</text>`);
                }
            }
        }

        // 7. Untere Zentimeter- & Millimeterskala (-8 cm bis +8 cm, Nullpunkt genau bei CX)
        const mmStep = PX_PER_CM / 10;
        for (let mm = -78; mm <= 78; mm++) {
            const xPos = CX + mm * mmStep;
            const absMm = Math.abs(mm);
            const isCm = absMm % 10 === 0;
            const isHalfCm = absMm % 5 === 0;
            const tickH = isCm ? 17 : (isHalfCm ? 11 : 6.5);
            parts.push(`<line x1="${xPos.toFixed(2)}" y1="${CY}" x2="${xPos.toFixed(2)}" y2="${(CY - tickH).toFixed(2)}" stroke="#0f172a" stroke-width="${isCm ? 1.5 : (isHalfCm ? 1.1 : 0.8)}"/>`);
            if (isCm && absMm <= 70) {
                const cmLabel = absMm / 10;
                parts.push(`<text x="${xPos.toFixed(2)}" y="${CY - 22}" text-anchor="middle" font-size="13.5" font-weight="800" fill="#0f172a">${cmLabel}</text>`);
            }
        }

        // Roter Nullpunkt-Marker direkt an der Hypotenuse
        parts.push(`<circle cx="${CX}" cy="${CY}" r="3.5" fill="#dc2626"/>`);

        parts.push(`</g>`);
        svg.innerHTML = parts.join('');
    }

    function updateGeodreieckTransform() {
        if (!DOM.geoEl) return;
        const g = AppState.geodreieck;
        DOM.geoEl.style.transform = `translate(${g.x - 426}px, ${g.y - 426}px) rotate(${g.angleDeg}deg)`;
        if (DOM.geoAngleBadge) {
            const norm = ((Math.round(g.angleDeg) % 360) + 360) % 360;
            DOM.geoAngleBadge.textContent = `${norm}°`;
        }
    }

    function initGeodreieckInteractions() {
        buildGeodreieckSVG();
        const geoEl = DOM.geoEl;
        if (!geoEl) return;
        const rotHandle = document.getElementById('geodreieck-rotate-handle');
        const btnSnap = document.getElementById('btn-geo-snap-angle');
        const btnClose = document.getElementById('btn-geo-close');

        geoEl.addEventListener('pointerdown', (e) => {
            if (e.target.closest('#btn-geo-snap-angle') || e.target.closest('#btn-geo-close')) return;
            e.stopPropagation();
            e.preventDefault();
            geoEl.setPointerCapture(e.pointerId);
            if (e.target === rotHandle || e.target.closest('#geodreieck-rotate-handle')) {
                AppState.geodreieck.rotating = true;
            } else {
                AppState.geodreieck.dragging = true;
                AppState.geodreieck.dragStartX = e.clientX;
                AppState.geodreieck.dragStartY = e.clientY;
                AppState.geodreieck.startX = AppState.geodreieck.x;
                AppState.geodreieck.startY = AppState.geodreieck.y;
                geoEl.classList.add('is-dragging');
            }
        });

        geoEl.addEventListener('pointermove', (e) => {
            if (!AppState.geodreieck.dragging && !AppState.geodreieck.rotating) return;
            e.stopPropagation();
            e.preventDefault();
            if (AppState.geodreieck.dragging) {
                const dx = (e.clientX - AppState.geodreieck.dragStartX) / AppState.viewZoom;
                const dy = (e.clientY - AppState.geodreieck.dragStartY) / AppState.viewZoom;
                AppState.geodreieck.x = AppState.geodreieck.startX + dx;
                AppState.geodreieck.y = AppState.geodreieck.startY + dy;
            } else if (AppState.geodreieck.rotating) {
                const pt = clientToPageCoordsRaw(e.clientX, e.clientY);
                const dx = pt.x - AppState.geodreieck.x;
                const dy = pt.y - AppState.geodreieck.y;
                let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
                deg = ((deg % 360) + 360) % 360;
                // Sanftes Einrasten bei 45°-Vielfachen (±2°)
                const nearest45 = Math.round(deg / 45) * 45;
                if (Math.abs(deg - nearest45) <= 2.0) {
                    deg = nearest45 % 360;
                } else {
                    deg = Math.round(deg);
                }
                AppState.geodreieck.angleDeg = deg;
            }
            updateGeodreieckTransform();
        });

        const endGeoDrag = (e) => {
            AppState.geodreieck.dragging = false;
            AppState.geodreieck.rotating = false;
            geoEl.classList.remove('is-dragging');
            try { geoEl.releasePointerCapture(e.pointerId); } catch (_) {}
        };
        geoEl.addEventListener('pointerup', endGeoDrag);
        geoEl.addEventListener('pointercancel', endGeoDrag);

        if (btnSnap) {
            btnSnap.addEventListener('click', (e) => {
                e.stopPropagation();
                const cur = ((Math.round(AppState.geodreieck.angleDeg) % 360) + 360) % 360;
                const stops = [0, 45, 90, 135, 180, 270];
                const next = stops.find(a => a > cur + 1) ?? 0;
                AppState.geodreieck.angleDeg = next;
                updateGeodreieckTransform();
            });
        }

        if (btnClose) {
            btnClose.addEventListener('click', (e) => {
                e.stopPropagation();
                AppState.geodreieck.visible = false;
                DOM.geoEl.classList.add('hidden');
                const toggleBtn = document.getElementById('btn-toggle-geodreieck');
                if (toggleBtn) toggleBtn.classList.remove('active');
            });
        }
    }

    // =========================================================================
    // 14c. INTERAKTIVER ZIRKEL (NADEL, RADIUS IN CM, KREISBÖGEN & VOLLKREIS)
    // =========================================================================
    const COMPASS_MIN_R = PX_PER_CM * 0.5;  // 0,5 cm
    const COMPASS_MAX_R = PX_PER_CM * 10.5; // 10,5 cm

    function normalizeAngleDelta(delta) {
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        return delta;
    }

    function renderCompassVisual() {
        if (!DOM.compassSvg || !AppState.compass.visible) return;
        const c = AppState.compass;
        const px = c.cx + c.radius * Math.cos(c.angleRad);
        const py = c.cy + c.radius * Math.sin(c.angleRad);

        // Zirkel-Scharnier (Kopf) perspektivisch über der Mitte der beiden Spitzen
        const mx = (c.cx + px) * 0.5;
        const my = (c.cy + py) * 0.5;
        const legLen = Math.max(c.radius * 0.85, 165);
        const hingeH = Math.max(115, Math.sqrt(Math.max(13225, legLen * legLen - (c.radius * 0.5) * (c.radius * 0.5))));
        const hx = mx;
        const hy = my - hingeH;

        const leadColor = AppState.activeColor || '#111827';
        const rCm = (c.radius / PX_PER_CM).toFixed(1).replace('.', ',');

        const sweepBadge = c.mode === 'draw'
            ? `<g>
                <rect x="${(px + 20).toFixed(1)}" y="${(py - 34).toFixed(1)}" width="54" height="24" rx="12" fill="rgba(15,23,42,0.88)"/>
                <text x="${(px + 47).toFixed(1)}" y="${(py - 22).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="12" font-weight="800" fill="#ffffff">${Math.min(360, Math.round(Math.abs(c.totalSweepRad) * 180 / Math.PI))}°</text>
               </g>`
            : '';

        DOM.compassSvg.innerHTML = `
            <defs>
                <linearGradient id="compass-metal" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stop-color="#e2e8f0"/>
                    <stop offset="50%" stop-color="#94a3b8"/>
                    <stop offset="100%" stop-color="#475569"/>
                </linearGradient>
            </defs>
            <!-- Gestrichelter Vorschau-Kreis -->
            <circle cx="${c.cx.toFixed(1)}" cy="${c.cy.toFixed(1)}" r="${c.radius.toFixed(1)}" fill="none" stroke="rgba(2, 132, 199, 0.45)" stroke-width="1.6" stroke-dasharray="6 5"/>
            <!-- Radius-Hilfslinie -->
            <line x1="${c.cx.toFixed(1)}" y1="${c.cy.toFixed(1)}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="rgba(2, 132, 199, 0.5)" stroke-width="1.4" stroke-dasharray="4 4"/>
            <!-- Linker Schenkel (Nadel-Schenkel) -->
            <line x1="${hx.toFixed(1)}" y1="${hy.toFixed(1)}" x2="${c.cx.toFixed(1)}" y2="${c.cy.toFixed(1)}" stroke="#334155" stroke-width="8" stroke-linecap="round"/>
            <line x1="${hx.toFixed(1)}" y1="${hy.toFixed(1)}" x2="${c.cx.toFixed(1)}" y2="${c.cy.toFixed(1)}" stroke="url(#compass-metal)" stroke-width="5" stroke-linecap="round"/>
            <!-- Rechter Schenkel (Zeichen-Schenkel) -->
            <line x1="${hx.toFixed(1)}" y1="${hy.toFixed(1)}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="#334155" stroke-width="8" stroke-linecap="round"/>
            <line x1="${hx.toFixed(1)}" y1="${hy.toFixed(1)}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="url(#compass-metal)" stroke-width="5" stroke-linecap="round"/>
            <!-- Farbige Mine an der Zeichenspitze -->
            <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5" fill="${leadColor}" stroke="#ffffff" stroke-width="1.5"/>
            <!-- Zirkelkopf (Griff oben + Gelenk) -->
            <line x1="${hx.toFixed(1)}" y1="${(hy - 28).toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="#1e293b" stroke-width="7" stroke-linecap="round"/>
            <line x1="${hx.toFixed(1)}" y1="${(hy - 26).toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="#94a3b8" stroke-width="3.5" stroke-linecap="round"/>
            <circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="12" fill="#334155" stroke="#e2e8f0" stroke-width="2.5"/>
            <circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="4.5" fill="#cbd5e1"/>
            ${sweepBadge}
        `;

        // Griffe positionieren
        DOM.compassCenterHandle.style.left = `${c.cx}px`;
        DOM.compassCenterHandle.style.top = `${c.cy}px`;

        DOM.compassDrawHandle.style.left = `${px}px`;
        DOM.compassDrawHandle.style.top = `${py}px`;
        DOM.compassDrawHandle.style.background = leadColor;

        const radHandleDist = Math.max(38, c.radius * 0.52);
        DOM.compassRadiusHandle.style.left = `${c.cx + radHandleDist * Math.cos(c.angleRad)}px`;
        DOM.compassRadiusHandle.style.top = `${c.cy + radHandleDist * Math.sin(c.angleRad)}px`;

        // Kompaktes HUD über der Zirkelspitze (im sichtbaren Seitenbereich halten)
        const hudX = Math.max(150, Math.min(PAGE_WIDTH - 150, c.cx));
        const hudY = Math.max(54, c.cy - 34);
        DOM.compassHud.style.left = `${hudX}px`;
        DOM.compassHud.style.top = `${hudY}px`;
        DOM.compassRadiusBadge.textContent = `r = ${rCm} cm`;
    }

    function commitCompassStroke(stroke) {
        const pageData = getCurrentPageData();
        if (!pageData || !stroke || stroke.points.length < 2) return;
        pageData.strokes.push(stroke);
        drawSmoothStrokeOnContext(mainCtx, stroke);
        hiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        uiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        triggerPageAutoSave();
        scheduleThumbnailRefresh(AppState.currentPageIndex);
    }

    function drawCompassFullCircle() {
        const c = AppState.compass;
        const pageData = getCurrentPageData();
        if (!pageData) return;

        saveHistorySnapshot();
        const mode = AppState.penSubMode === 'highlighter' ? 'highlighter' : 'ballpoint';
        const steps = 180;
        const points = [];
        const now = performance.now();
        for (let i = 0; i <= steps; i++) {
            const a = c.angleRad + (i / steps) * Math.PI * 2;
            points.push({
                x: c.cx + c.radius * Math.cos(a),
                y: c.cy + c.radius * Math.sin(a),
                t: now + i
            });
        }
        const circleStroke = {
            id: 'str_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            mode,
            color: AppState.activeColor,
            width: getCurrentStrokeWidth(),
            points,
            isSnappedLine: true
        };
        commitCompassStroke(circleStroke);
    }

    function initCompassInteractions() {
        const compassEl = DOM.compassEl;
        if (!compassEl) return;

        const startHandleDrag = (mode, handleEl) => {
            handleEl.addEventListener('pointerdown', (e) => {
                e.stopPropagation();
                e.preventDefault();
                handleEl.setPointerCapture(e.pointerId);
                const pt = clientToPageCoordsRaw(e.clientX, e.clientY);
                const c = AppState.compass;
                c.mode = mode;
                c.pointerId = e.pointerId;

                if (mode === 'move') {
                    c.dragOffsetX = pt.x - c.cx;
                    c.dragOffsetY = pt.y - c.cy;
                } else if (mode === 'draw') {
                    saveHistorySnapshot();
                    const startAngle = c.angleRad;
                    c.lastDrawAngle = startAngle;
                    c.totalSweepRad = 0;
                    const strokeMode = AppState.penSubMode === 'highlighter' ? 'highlighter' : 'ballpoint';
                    c.drawStroke = {
                        id: 'str_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                        mode: strokeMode,
                        color: AppState.activeColor,
                        width: getCurrentStrokeWidth(),
                        points: [{
                            x: c.cx + c.radius * Math.cos(startAngle),
                            y: c.cy + c.radius * Math.sin(startAngle),
                            t: performance.now()
                        }],
                        isSnappedLine: true
                    };
                }
                renderCompassVisual();
            });

            handleEl.addEventListener('pointermove', (e) => {
                const c = AppState.compass;
                if (c.mode !== mode || c.pointerId !== e.pointerId) return;
                e.stopPropagation();
                e.preventDefault();
                const pt = clientToPageCoordsRaw(e.clientX, e.clientY);

                if (mode === 'move') {
                    c.cx = Math.max(20, Math.min(PAGE_WIDTH - 20, pt.x - c.dragOffsetX));
                    c.cy = Math.max(20, Math.min(PAGE_HEIGHT - 20, pt.y - c.dragOffsetY));
                } else if (mode === 'radius') {
                    const dist = Math.hypot(pt.x - c.cx, pt.y - c.cy);
                    // Handle sitzt bei ~0.52 * radius -> beim Ziehen direkt am Finger ausrichten oder skaliert
                    const targetR = Math.max(COMPASS_MIN_R, Math.min(COMPASS_MAX_R, dist / 0.52));
                    // Sanftes Einrasten auf 0,1 cm
                    c.radius = Math.round((targetR / PX_PER_CM) * 10) / 10 * PX_PER_CM;
                    c.angleRad = Math.atan2(pt.y - c.cy, pt.x - c.cx);
                } else if (mode === 'draw' && c.drawStroke) {
                    const newAngle = Math.atan2(pt.y - c.cy, pt.x - c.cx);
                    const delta = normalizeAngleDelta(newAngle - c.lastDrawAngle);
                    if (Math.abs(delta) > 0.004) {
                        const subSteps = Math.max(1, Math.ceil(Math.abs(delta) / 0.035));
                        const now = performance.now();
                        for (let i = 1; i <= subSteps; i++) {
                            const a = c.lastDrawAngle + (delta * i) / subSteps;
                            c.drawStroke.points.push({
                                x: c.cx + c.radius * Math.cos(a),
                                y: c.cy + c.radius * Math.sin(a),
                                t: now
                            });
                        }
                        c.lastDrawAngle = newAngle;
                        c.angleRad = newAngle;
                        c.totalSweepRad += delta;

                        // Live-Vorschau des gezeichneten Kreisbogens
                        if (c.drawStroke.mode === 'highlighter') {
                            hiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
                            drawSmoothStrokeOnContext(hiCtx, c.drawStroke);
                        } else {
                            uiCtx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
                            drawSmoothStrokeOnContext(uiCtx, c.drawStroke);
                        }
                    }
                }
                renderCompassVisual();
            });

            const endHandleDrag = (e) => {
                const c = AppState.compass;
                if (c.mode !== mode || c.pointerId !== e.pointerId) return;
                if (mode === 'draw' && c.drawStroke) {
                    const finished = c.drawStroke;
                    c.drawStroke = null;
                    commitCompassStroke(finished);
                }
                c.mode = null;
                c.pointerId = null;
                try { handleEl.releasePointerCapture(e.pointerId); } catch (_) {}
                renderCompassVisual();
            };

            handleEl.addEventListener('pointerup', endHandleDrag);
            handleEl.addEventListener('pointercancel', endHandleDrag);
        };

        startHandleDrag('move', DOM.compassCenterHandle);
        startHandleDrag('radius', DOM.compassRadiusHandle);
        startHandleDrag('draw', DOM.compassDrawHandle);

        const btnMinus = document.getElementById('btn-compass-rad-minus');
        const btnPlus = document.getElementById('btn-compass-rad-plus');
        const btnFull = document.getElementById('btn-compass-full-circle');
        const btnClose = document.getElementById('btn-compass-close');

        if (btnMinus) {
            btnMinus.addEventListener('click', (e) => {
                e.stopPropagation();
                AppState.compass.radius = Math.max(COMPASS_MIN_R, AppState.compass.radius - PX_PER_CM * 0.5);
                renderCompassVisual();
            });
        }
        if (btnPlus) {
            btnPlus.addEventListener('click', (e) => {
                e.stopPropagation();
                AppState.compass.radius = Math.min(COMPASS_MAX_R, AppState.compass.radius + PX_PER_CM * 0.5);
                renderCompassVisual();
            });
        }
        if (btnFull) {
            btnFull.addEventListener('click', (e) => {
                e.stopPropagation();
                drawCompassFullCircle();
            });
        }
        if (btnClose) {
            btnClose.addEventListener('click', (e) => {
                e.stopPropagation();
                AppState.compass.visible = false;
                DOM.compassEl.classList.add('hidden');
                const toggleBtn = document.getElementById('btn-toggle-compass');
                if (toggleBtn) toggleBtn.classList.remove('active');
            });
        }
    }

    // =========================================================================
    // 15. SPEICHER-HOOKS (2-MINUTEN INTERVALL + SOFORT BEI SEITENWECHSEL / SCHLIESSEN)
    //     Verhindert jegliche CPU-/Netzwerk-Unterbrechung während des Schreibens!
    // =========================================================================
    const AUTO_SAVE_INTERVAL_MS = 120000; // 2 Minuten (120.000 ms)
    let dirtyPagesSet = new Set();

    function triggerPageAutoSave() {
        if (!AppState.currentNotebook) return;
        const pageMeta = getCurrentPageMeta();
        const pageData = getCurrentPageData();
        if (!pageMeta || !pageData) return;

        const key = pageMeta.id;
        dirtyPagesSet.add(key);

        if (typeof window.WebNotesApp.scheduleGranularPageSave === 'function') {
            window.WebNotesApp.scheduleGranularPageSave();
            return;
        }

        // Timer NICHT bei jedem Strich neu starten, sondern einmalig für 2 Minuten laufen lassen
        if (!AppState.saveTimers[key]) {
            AppState.saveTimers[key] = setTimeout(() => {
                delete AppState.saveTimers[key];
                executeBackgroundPageSave(AppState.currentNotebook.id, key);
            }, AUTO_SAVE_INTERVAL_MS);
        }
    }

    async function executeBackgroundPageSave(notebookId, pageId) {
        // Niemals mitten in einem laufenden Stiftzug speichern – warte bis Stift abgesetzt ist!
        if (AppState.isPenDrawing) {
            AppState.saveTimers[pageId] = setTimeout(() => {
                delete AppState.saveTimers[pageId];
                executeBackgroundPageSave(notebookId, pageId);
            }, 3000);
            return;
        }

        const pageData = AppState.pagesCache[pageId];
        if (!pageData || !dirtyPagesSet.has(pageId)) return;

        dirtyPagesSet.delete(pageId);
        setSyncStatus('saving', 'Speichert...');

        try {
            const res = await apiCall('save_page', {
                notebookId,
                pageId,
                baseTimestamp: pageData.lastModified || 0,
                pageData
            });
            if (res.ok) {
                pageData.lastModified = res.lastModified;
                if (AppState.currentNotebook && AppState.currentNotebook.pages) {
                    const pMeta = AppState.currentNotebook.pages.find(p => p.id === pageId);
                    if (pMeta) pMeta.lastModified = res.lastModified;
                }
                setSyncStatus('saved', 'Gespeichert ✓');
            } else {
                dirtyPagesSet.add(pageId);
                setSyncStatus('offline', 'Offline-Puffer!');
            }
        } catch (_) {
            dirtyPagesSet.add(pageId);
            setSyncStatus('offline', 'Offline-Puffer!');
        }
    }

    function flushPendingPageSave() {
        if (typeof window.WebNotesApp.flushOfflineQueue === 'function') {
            window.WebNotesApp.flushOfflineQueue(true);
            return;
        }
        if (!AppState.currentNotebook) return;
        const nbId = AppState.currentNotebook.id;
        Array.from(dirtyPagesSet).forEach(pageId => {
            if (AppState.saveTimers[pageId]) {
                clearTimeout(AppState.saveTimers[pageId]);
                delete AppState.saveTimers[pageId];
            }
            executeBackgroundPageSave(nbId, pageId);
        });
    }

    async function saveNotebookMeta() {
        if (!AppState.currentNotebook) return;
        setSyncStatus('saving', 'Speichert...');
        try {
            const res = await apiCall('save_meta', {
                notebookId: AppState.currentNotebook.id,
                title: AppState.currentNotebook.title,
                folderId: AppState.currentNotebook.folderId,
                coverStyle: AppState.currentNotebook.coverStyle,
                pages: AppState.currentNotebook.pages
            });
            if (res.ok && res.meta) {
                AppState.currentNotebook = res.meta;
                setSyncStatus('saved', 'Gespeichert ✓');
            }
        } catch (_) {
            setSyncStatus('offline', 'Offline-Puffer!');
        }
    }

    // =========================================================================
    // 16. UI-EVENT-LISTENER INITIALISIEREN
    // =========================================================================
    function bindUIEvents() {
        // Dashboard-Buttons (Neuer Ordner, Neues Heft, Suche, Sortierung)
        document.getElementById('btn-new-folder').addEventListener('click', () => openFolderModal(null));
        document.getElementById('btn-new-notebook').addEventListener('click', () => openNewNotebookModal());
        document.getElementById('btn-open-settings').addEventListener('click', () => {
            updateBackupModalModeUI();
            document.getElementById('settings-modal').classList.remove('hidden');
        });

        // Backup & Wiederherstellung (PHP-Server .zip/.json & GitHub-Pages Demo .json)
        const btnBackupExport = document.getElementById('btn-backup-export');
        const btnBackupImport = document.getElementById('btn-backup-import');
        const hiddenBackupInput = document.getElementById('hidden-backup-input');

        function setBackupStatus(type, text) {
            const box = document.getElementById('backup-status-box');
            if (!box) return;
            if (!text) {
                box.classList.add('hidden');
                box.textContent = '';
                box.className = 'backup-status-box hidden';
                return;
            }
            box.className = `backup-status-box is-${type}`;
            box.textContent = text;
        }

        function updateBackupModalModeUI() {
            setBackupStatus('', '');
            const hint = document.getElementById('backup-mode-hint');
            const serverCheck = document.getElementById('link-server-check');
            if (isStaticDemoMode) {
                if (hint) {
                    hint.textContent = 'Demo-Modus (Lokal): Sichert alle deine Test-Hefte & Ordner als .json-Datei. Du kannst sie jederzeit wieder einspielen – oder später sogar direkt auf deinen eigenen PHP-Server importieren.';
                }
                if (btnBackupExport) btnBackupExport.textContent = '⬇ Alle Hefte sichern (.json)';
                if (hiddenBackupInput) hiddenBackupInput.removeAttribute('accept');
                if (serverCheck) serverCheck.classList.add('hidden');
            } else {
                if (hint) {
                    hint.textContent = 'Sichert alle Ordner, Hefte, Seiten sowie eingebettete Bilder & PDFs als .zip-Archiv. Wiederherstellung unterstützt komplette .zip-Backups und Demo-.json-Dateien.';
                }
                if (btnBackupExport) btnBackupExport.textContent = '⬇ Alle Hefte sichern (.zip)';
                if (hiddenBackupInput) hiddenBackupInput.removeAttribute('accept');
                if (serverCheck) serverCheck.classList.remove('hidden');
            }
        }

        function makeBackupTimestamp() {
            const d = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
        }

        if (btnBackupExport) {
            btnBackupExport.addEventListener('click', async () => {
                btnBackupExport.disabled = true;
                try {
                    if (isStaticDemoMode) {
                        const store = loadStaticDemoStore();
                        const payload = {
                            format: 'mintboard-demo-backup-v1',
                            exportedAt: new Date().toISOString(),
                            folders: store.folders || [],
                            notebooks: store.notebooks || {}
                        };
                        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `mintboard-demo-backup-${makeBackupTimestamp()}.json`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                        const nbCount = Object.keys(payload.notebooks).length;
                        setBackupStatus('success', `Backup heruntergeladen (${payload.folders.length} Ordner, ${nbCount} Hefte).`);
                    } else {
                        setBackupStatus('info', 'Erstelle vollständiges Server-Backup (.zip)…');
                        const resp = await fetch('api.php?action=export_backup', { credentials: 'same-origin' });
                        if (!resp.ok) {
                            let errMsg = `HTTP ${resp.status}`;
                            try {
                                const errJson = await resp.json();
                                if (errJson && errJson.error) errMsg = errJson.error;
                            } catch (_) {}
                            throw new Error(errMsg);
                        }
                        const blob = await resp.blob();
                        const disp = resp.headers.get('Content-Disposition') || '';
                        const match = disp.match(/filename="([^"]+)"/);
                        const fileName = match ? match[1] : `mintboard-backup-${makeBackupTimestamp()}.zip`;
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = fileName;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        setTimeout(() => URL.revokeObjectURL(url), 1500);
                        const mb = (blob.size / (1024 * 1024)).toFixed(2).replace('.', ',');
                        setBackupStatus('success', `Komplett-Backup gespeichert (${fileName}, ${mb} MB).`);
                    }
                } catch (err) {
                    setBackupStatus('error', 'Backup fehlgeschlagen: ' + (err.message || err));
                } finally {
                    btnBackupExport.disabled = false;
                }
            });
        }

        if (btnBackupImport && hiddenBackupInput) {
            btnBackupImport.addEventListener('click', () => {
                hiddenBackupInput.value = '';
                hiddenBackupInput.click();
            });

            hiddenBackupInput.addEventListener('change', async () => {
                const file = hiddenBackupInput.files && hiddenBackupInput.files[0];
                if (!file) return;

                const modeRadio = document.querySelector('input[name="backup-restore-mode"]:checked');
                const mode = modeRadio ? modeRadio.value : 'merge';

                if (mode === 'replace') {
                    const ok = window.confirm('Achtung: Alle aktuell vorhandenen Hefte und Ordner werden durch das Backup ersetzt. Wirklich fortfahren?');
                    if (!ok) return;
                }

                btnBackupImport.disabled = true;
                if (btnBackupExport) btnBackupExport.disabled = true;

                try {
                    const lowerName = file.name.toLowerCase();
                    const isJsonFile = lowerName.endsWith('.json') || file.type === 'application/json';
                    const isZipFile = lowerName.endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';

                    if (isStaticDemoMode) {
                        if (!isJsonFile) {
                            throw new Error('Im lokalen Demo-Modus können nur .json-Backups wiederhergestellt werden (.zip-Archive erfordern den PHP-Server).');
                        }
                        setBackupStatus('info', 'Lese Backup-Datei ein…');
                        const text = await file.text();
                        const parsed = JSON.parse(text);
                        if (!parsed || !Array.isArray(parsed.folders) || !parsed.notebooks || typeof parsed.notebooks !== 'object') {
                            throw new Error('Ungültiges Mint-Board Backup-Format.');
                        }

                        const current = loadStaticDemoStore();
                        let addedFolders = 0;
                        let restoredNotebooks = 0;

                        if (mode === 'replace') {
                            staticDemoMemStore = {
                                folders: parsed.folders,
                                notebooks: parsed.notebooks
                            };
                            addedFolders = parsed.folders.length;
                            restoredNotebooks = Object.keys(parsed.notebooks).length;
                        } else {
                            const folderIds = new Set(current.folders.map(f => f.id));
                            for (const f of parsed.folders) {
                                if (f && f.id && !folderIds.has(f.id)) {
                                    current.folders.push(f);
                                    folderIds.add(f.id);
                                    addedFolders++;
                                }
                            }
                            for (const [nbId, nbData] of Object.entries(parsed.notebooks)) {
                                if (nbData && nbData.meta) {
                                    current.notebooks[nbId] = nbData;
                                    restoredNotebooks++;
                                }
                            }
                            staticDemoMemStore = current;
                        }

                        saveStaticDemoStore(staticDemoMemStore);
                        AppState.pagesCache = {};
                        await loadDashboard();
                        setBackupStatus('success', `Wiederherstellung abgeschlossen: ${addedFolders} Ordner und ${restoredNotebooks} Hefte geladen.`);
                    } else {
                        if (!isZipFile && !isJsonFile) {
                            throw new Error('Bitte eine .zip- oder .json-Backup-Datei auswählen.');
                        }

                        const CHUNK_SIZE = 1536 * 1024; // 1,5 MB pro Chunk (funktioniert auf jedem PHP-Shared-Hosting)
                        const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
                        const uploadId = 'bkp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);

                        for (let i = 0; i < totalChunks; i++) {
                            const start = i * CHUNK_SIZE;
                            const end = Math.min(file.size, start + CHUNK_SIZE);
                            const slice = file.slice(start, end);
                            const pct = Math.round(((i + 1) / totalChunks) * 100);
                            setBackupStatus('info', `Lade Backup auf den Server hoch… ${pct} % (${i + 1}/${totalChunks})`);

                            const fd = new FormData();
                            fd.append('uploadId', uploadId);
                            fd.append('chunkIndex', String(i));
                            fd.append('totalChunks', String(totalChunks));
                            fd.append('chunk', slice, 'chunk.part');

                            const chunkResp = await fetch('api.php?action=import_backup_chunk', {
                                method: 'POST',
                                credentials: 'same-origin',
                                body: fd
                            });
                            const chunkJson = await chunkResp.json().catch(() => null);
                            if (!chunkResp.ok || !chunkJson || !chunkJson.ok) {
                                throw new Error((chunkJson && chunkJson.error) || `Chunk-Upload fehlgeschlagen (HTTP ${chunkResp.status})`);
                            }
                        }

                        setBackupStatus('info', 'Prüfe Archiv & stelle Hefte wieder her…');
                        const finalResp = await fetch('api.php?action=import_backup_finalize', {
                            method: 'POST',
                            credentials: 'same-origin',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                uploadId,
                                mode,
                                fileType: isJsonFile ? 'json' : 'zip'
                            })
                        });
                        const finalJson = await finalResp.json().catch(() => null);
                        if (!finalResp.ok || !finalJson || !finalJson.ok) {
                            throw new Error((finalJson && finalJson.error) || `Wiederherstellung fehlgeschlagen (HTTP ${finalResp.status})`);
                        }

                        AppState.pagesCache = {};
                        try { localStorage.removeItem('webnotes_dashboard_cache'); } catch (_) {}
                        await loadDashboard();
                        setBackupStatus(
                            'success',
                            `Erfolgreich wiederhergestellt: ${finalJson.restoredNotebooks} Hefte, ${finalJson.restoredFolders} Ordner (${finalJson.restoredFiles} Dateien).`
                        );
                    }
                } catch (err) {
                    setBackupStatus('error', 'Fehler bei der Wiederherstellung: ' + (err.message || err));
                } finally {
                    btnBackupImport.disabled = false;
                    if (btnBackupExport) btnBackupExport.disabled = false;
                }
            });
        }

        DOM.dashSearchInput.addEventListener('input', () => {
            AppState.searchQuery = DOM.dashSearchInput.value;
            renderNotebooksGrid();
        });

        DOM.sortNotebooksSelect.addEventListener('change', () => {
            AppState.sortOrder = DOM.sortNotebooksSelect.value;
            renderNotebooksGrid();
        });

        // Modal-Schließen-Buttons
        document.querySelectorAll('[data-close-modal]').forEach(btn => {
            btn.addEventListener('click', () => {
                const target = document.getElementById(btn.dataset.closeModal);
                if (target) target.classList.add('hidden');
            });
        });

        // Heft-Aktionen Modal (Symbole statt Zahlen-Prompt)
        document.getElementById('btn-nb-act-rename').addEventListener('click', async () => {
            if (!activeMenuNotebook) return;
            const newTitle = document.getElementById('nb-actions-rename-input').value.trim();
            if (!newTitle) return;
            await apiCall('save_meta', { notebookId: activeMenuNotebook.id, title: newTitle });
            document.getElementById('notebook-actions-modal').classList.add('hidden');
            await loadDashboard();
        });
        document.getElementById('btn-nb-act-move').addEventListener('click', async () => {
            if (!activeMenuNotebook) return;
            const folderId = document.getElementById('nb-actions-folder-select').value;
            if (!folderId) return;
            await apiCall('save_meta', { notebookId: activeMenuNotebook.id, folderId });
            document.getElementById('notebook-actions-modal').classList.add('hidden');
            await loadDashboard();
        });
        document.getElementById('btn-nb-act-duplicate').addEventListener('click', async () => {
            if (!activeMenuNotebook) return;
            await apiCall('duplicate_notebook', { notebookId: activeMenuNotebook.id });
            document.getElementById('notebook-actions-modal').classList.add('hidden');
            await loadDashboard();
        });
        document.getElementById('btn-nb-act-delete').addEventListener('click', async () => {
            if (!activeMenuNotebook) return;
            if (!window.confirm(`Heft „${activeMenuNotebook.title}“ wirklich unwiderruflich löschen?`)) return;
            const deletedId = activeMenuNotebook.id;
            await apiCall('delete_notebook', { notebookId: deletedId });
            await NotebookCacheDB.deleteNotebook(deletedId);
            document.getElementById('notebook-actions-modal').classList.add('hidden');
            await loadDashboard();
        });

        // Ordner-Modal Formular
        document.querySelectorAll('#folder-color-picker .color-swatch').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#folder-color-picker .color-swatch').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
            });
        });

        document.getElementById('folder-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const editId = document.getElementById('folder-edit-id').value;
            const name = document.getElementById('folder-input-name').value.trim();
            const activeSwatch = document.querySelector('#folder-color-picker .color-swatch.active');
            const color = activeSwatch ? activeSwatch.dataset.folderColor : '#6ea864';
            if (!name) return;

            if (editId) {
                const f = AppState.folders.find(x => x.id === editId);
                if (f) { f.name = name; f.color = color; }
            } else {
                AppState.folders.push({
                    id: 'fld_' + Date.now(),
                    name,
                    color,
                    createdAt: Date.now(),
                    order: AppState.folders.length + 1
                });
            }

            await apiCall('save_folders', { folders: AppState.folders });
            document.getElementById('folder-modal').classList.add('hidden');
            renderDashboard();
        });

        document.getElementById('btn-delete-folder').addEventListener('click', async () => {
            const editId = document.getElementById('folder-edit-id').value;
            if (!editId) return;
            if (!window.confirm('Diesen Ordner wirklich löschen?')) return;
            AppState.folders = AppState.folders.filter(f => f.id !== editId);
            if (AppState.selectedFolderId === editId) AppState.selectedFolderId = 'all';
            await apiCall('save_folders', { folders: AppState.folders });
            document.getElementById('folder-modal').classList.add('hidden');
            renderDashboard();
        });

        // Neues-Heft-Modal Auswahl-Karten
        document.querySelectorAll('#cover-presets-grid .cover-preset-card').forEach(card => {
            card.addEventListener('click', () => {
                document.querySelectorAll('#cover-presets-grid .cover-preset-card').forEach(c => c.classList.remove('active'));
                card.classList.add('active');
            });
        });
        document.querySelectorAll('#nb-paper-color-choices .paper-color-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#nb-paper-color-choices .paper-color-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
            });
        });
        document.querySelectorAll('#nb-template-grid .template-card').forEach(card => {
            card.addEventListener('click', () => {
                document.querySelectorAll('#nb-template-grid .template-card').forEach(c => c.classList.remove('active'));
                card.classList.add('active');
            });
        });

        document.getElementById('notebook-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const title = document.getElementById('nb-input-title').value.trim() || 'Neues Heft';
            const folderId = document.getElementById('nb-input-folder').value || 'fld_mint';
            const activeCov = document.querySelector('#cover-presets-grid .cover-preset-card.active');
            const preset = activeCov ? activeCov.dataset.coverPreset : 'sage';
            const bgColor = activeCov ? activeCov.dataset.bg : '#88b378';
            const spineColor = activeCov ? activeCov.dataset.spine : '#a3c995';
            const coverImage = activeCov ? (activeCov.dataset.coverImage || null) : null;
            const pattern = document.getElementById('nb-cover-pattern').value || 'school_label';
            const subject = (document.getElementById('nb-input-subject')?.value || '').trim();
            const className = (document.getElementById('nb-input-class')?.value || '').trim();
            const activePaperCol = document.querySelector('#nb-paper-color-choices .paper-color-btn.active');
            const paperColor = activePaperCol ? activePaperCol.dataset.paperColor : '#fbf8ee';
            const activeTpl = document.querySelector('#nb-template-grid .template-card.active');
            const paperTemplate = activeTpl ? activeTpl.dataset.template : 'grid_5mm';

            const res = await apiCall('create_notebook', {
                title,
                folderId,
                hasCover: preset !== 'none',
                paperColor,
                paperTemplate,
                coverStyle: {
                    preset,
                    bgColor,
                    spineColor,
                    coverImage,
                    pattern,
                    subject,
                    className,
                    labelTitle: title
                }
            });

            document.getElementById('notebook-modal').classList.add('hidden');
            if (res.ok && res.notebook) {
                await loadDashboard();
                await openNotebook(res.notebook.id, 0);
            }
        });

        // Editor Top-Bar Navigation & Werkzeuge
        document.getElementById('btn-back-dashboard').addEventListener('click', async () => {
            commitInlineTextIfActive();
            flushPendingPageSave();
            DOM.editorView.classList.add('hidden');
            DOM.dashboardView.classList.remove('hidden');
            await loadDashboard();
        });

        // Beim Tab-Wechsel oder Schließen des Fensters ungespeicherte Seiten sofort sichern
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                flushPendingPageSave();
            }
        });
        window.addEventListener('beforeunload', () => {
            flushPendingPageSave();
        });

        document.getElementById('btn-toggle-sidebar').addEventListener('click', (e) => {
            DOM.pagesSidebar.classList.toggle('collapsed');
            e.currentTarget.classList.toggle('active', !DOM.pagesSidebar.classList.contains('collapsed'));
        });

        DOM.notebookTitleInput.addEventListener('change', async () => {
            if (!AppState.currentNotebook) return;
            AppState.currentNotebook.title = DOM.notebookTitleInput.value.trim() || 'Heft';
            await saveNotebookMeta();
        });

        document.getElementById('btn-undo').addEventListener('click', performUndo);
        document.getElementById('btn-redo').addEventListener('click', performRedo);

        document.querySelectorAll('.top-bar-center .tool-btn[data-tool]').forEach(btn => {
            btn.addEventListener('click', () => setActiveTool(btn.dataset.tool));
        });

        // Papier-Vorlage der aktuellen Seite ändern
        document.getElementById('btn-paper-template').addEventListener('click', () => {
            const currentPattern = AppState.currentNotebook?.coverStyle?.pattern || 'school_label';
            document.querySelectorAll('#page-cover-pattern-choices .paper-color-btn').forEach(b => {
                b.classList.toggle('active', b.dataset.pageCoverPattern === currentPattern);
            });
            document.getElementById('page-template-modal').classList.remove('hidden');
        });
        document.querySelectorAll('#page-cover-pattern-choices .paper-color-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                document.querySelectorAll('#page-cover-pattern-choices .paper-color-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                if (!AppState.currentNotebook) return;
                const cov = AppState.currentNotebook.coverStyle || {};
                cov.pattern = btn.dataset.pageCoverPattern || 'school_label';
                AppState.currentNotebook.coverStyle = cov;
                await renderCurrentPageFull();
                await updateSingleThumbnail(AppState.currentPageIndex);
                await saveNotebookMeta();
            });
        });
        document.querySelectorAll('#page-paper-color-choices .paper-color-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const pMeta = getCurrentPageMeta();
                if (!pMeta) return;
                pMeta.paperColor = btn.dataset.pageColor;
                await renderCurrentPageFull();
                await updateSingleThumbnail(AppState.currentPageIndex);
                await saveNotebookMeta();
            });
        });
        document.querySelectorAll('#page-template-grid .template-card').forEach(card => {
            card.addEventListener('click', async () => {
                const pMeta = getCurrentPageMeta();
                if (!pMeta) return;
                const tpl = card.dataset.pageTpl;
                pMeta.paperTemplate = tpl;
                pMeta.isCover = tpl.startsWith('cover_');
                if (AppState.currentPageIndex === 0 && pMeta.isCover && AppState.currentNotebook) {
                    const preset = tpl.replace(/^cover_/, '');
                    const cov = AppState.currentNotebook.coverStyle || {};
                    cov.preset = preset;
                    cov.coverImage = COVER_IMAGE_PRESETS[tpl] || null;
                    AppState.currentNotebook.coverStyle = cov;
                }
                await renderCurrentPageFull();
                await updateSingleThumbnail(AppState.currentPageIndex);
                await saveNotebookMeta();
            });
        });

        // Interaktives Lineal ein-/ausblenden
        document.getElementById('btn-toggle-ruler').addEventListener('click', (e) => {
            AppState.ruler.visible = !AppState.ruler.visible;
            DOM.rulerEl.classList.toggle('hidden', !AppState.ruler.visible);
            e.currentTarget.classList.toggle('active', AppState.ruler.visible);
            updateRulerTransform();
        });

        // Unterrichts-Sticker Katalog ein-/ausblenden & Sticker als Bild auf die Seite einfügen
        const btnToggleStickers = document.getElementById('btn-toggle-stickers');
        const stickerPopover = document.getElementById('sticker-picker-popover');
        const btnCloseStickers = document.getElementById('btn-close-sticker-picker');

        function setStickerPopoverOpen(open) {
            if (!stickerPopover) return;
            stickerPopover.classList.toggle('hidden', !open);
            if (btnToggleStickers) btnToggleStickers.classList.toggle('active', open);
        }

        if (btnToggleStickers && stickerPopover) {
            btnToggleStickers.addEventListener('click', (e) => {
                e.stopPropagation();
                setStickerPopoverOpen(stickerPopover.classList.contains('hidden'));
            });
        }

        if (btnCloseStickers) {
            btnCloseStickers.addEventListener('click', (e) => {
                e.stopPropagation();
                setStickerPopoverOpen(false);
            });
        }

        document.querySelectorAll('.sticker-card-btn').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const src = btn.dataset.stickerSrc;
                const label = btn.dataset.stickerLabel || 'Sticker';
                const pageData = getCurrentPageData();
                if (!src || !pageData) return;

                try {
                    const imgEl = await loadImageAsset(src);
                    const natW = (imgEl && imgEl.naturalWidth) ? imgEl.naturalWidth : 320;
                    const natH = (imgEl && imgEl.naturalHeight) ? imgEl.naturalHeight : 320;

                    const targetW = 210;
                    const targetH = targetW * (natH / Math.max(1, natW));

                    // Im aktuell sichtbaren Bereich des Viewports platzieren
                    const vpRect = DOM.canvasViewport.getBoundingClientRect();
                    const centerPt = clientToPageCoordsRaw(
                        vpRect.left + vpRect.width * 0.5,
                        vpRect.top + vpRect.height * 0.45
                    );
                    const x = Math.max(20, Math.min(PAGE_WIDTH - targetW - 20, centerPt.x - targetW * 0.5));
                    const y = Math.max(20, Math.min(PAGE_HEIGHT - targetH - 20, centerPt.y - targetH * 0.5));

                    saveHistorySnapshot();
                    const newSticker = {
                        id: 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                        url: src,
                        fileName: src.split('/').pop(),
                        x,
                        y,
                        w: targetW,
                        h: targetH,
                        rotation: 0
                    };
                    if (!Array.isArray(pageData.images)) pageData.images = [];
                    pageData.images.push(newSticker);

                    AppState.selectedImageId = newSticker.id;
                    setActiveTool('image');
                    setStickerPopoverOpen(false);
                    await redrawMainCanvas();
                    drawUIOverlay();
                    triggerPageAutoSave();
                    scheduleThumbnailRefresh(AppState.currentPageIndex);
                    showCanvasToast(`Sticker „${label}“ eingefügt – zum Verschieben, Skalieren & Drehen antippen ✓`);
                } catch (err) {
                    showCanvasToast('Sticker konnte nicht geladen werden.');
                }
            });
        });

        // Interaktives Geodreieck ein-/ausblenden
        const btnToggleGeo = document.getElementById('btn-toggle-geodreieck');
        if (btnToggleGeo) {
            btnToggleGeo.addEventListener('click', (e) => {
                AppState.geodreieck.visible = !AppState.geodreieck.visible;
                DOM.geoEl.classList.toggle('hidden', !AppState.geodreieck.visible);
                e.currentTarget.classList.toggle('active', AppState.geodreieck.visible);
                updateGeodreieckTransform();
            });
        }

        // Interaktiver Zirkel ein-/ausblenden
        const btnToggleCompass = document.getElementById('btn-toggle-compass');
        if (btnToggleCompass) {
            btnToggleCompass.addEventListener('click', (e) => {
                AppState.compass.visible = !AppState.compass.visible;
                DOM.compassEl.classList.toggle('hidden', !AppState.compass.visible);
                e.currentTarget.classList.toggle('active', AppState.compass.visible);
                if (AppState.compass.visible) renderCompassVisual();
            });
        }

        // Sub-Bar: Kugelschreiber / Textmarker / Formen-Modus / Labor-Baukasten
        document.querySelectorAll('#pill-pen-modes .submode-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const sub = btn.dataset.submode;
                document.querySelectorAll('#pill-pen-modes .submode-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                if (sub === 'lab') {
                    setActiveTool('lab');
                } else {
                    AppState.penSubMode = sub;
                    setActiveTool('pen');
                    updateWidthSlotUI();
                }
            });
        });

        // 3 Strichstärken-Slots + Feinjustierungs-Popover
        const widthPopover = document.getElementById('width-popover');
        const widthSlider = document.getElementById('width-slider-input');
        const widthLabel = document.getElementById('width-slider-label');

        document.querySelectorAll('.width-slot-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const slotIdx = parseInt(btn.dataset.slot, 10);
                if (AppState.activeWidthSlot === slotIdx && !widthPopover.classList.contains('hidden')) {
                    widthPopover.classList.add('hidden');
                    return;
                }
                AppState.activeWidthSlot = slotIdx;
                updateWidthSlotUI();

                const sub = AppState.penSubMode || 'ballpoint';
                const currVal = AppState.widthSlots[sub][slotIdx];
                document.getElementById('width-popover-slot-num').textContent = String(slotIdx + 1);
                widthSlider.value = String(currVal);
                widthLabel.textContent = Number(currVal).toFixed(1) + ' px';
                widthPopover.classList.remove('hidden');
            });
        });

        widthSlider.addEventListener('input', () => {
            const val = parseFloat(widthSlider.value);
            const sub = AppState.penSubMode || 'ballpoint';
            AppState.widthSlots[sub][AppState.activeWidthSlot] = val;
            widthLabel.textContent = val.toFixed(1) + ' px';
            updateWidthSlotUI();
        });

        document.querySelectorAll('.preset-chip[data-preset-w]').forEach(chip => {
            chip.addEventListener('click', () => {
                const val = parseFloat(chip.dataset.presetW);
                const sub = AppState.penSubMode || 'ballpoint';
                AppState.widthSlots[sub][AppState.activeWidthSlot] = val;
                widthSlider.value = String(val);
                widthLabel.textContent = val.toFixed(1) + ' px';
                updateWidthSlotUI();
            });
        });

        document.addEventListener('pointerdown', (e) => {
            if (!e.target.closest('#width-popover') && !e.target.closest('.width-slot-btn')) {
                widthPopover.classList.add('hidden');
            }
        });

        // Farb-Slots
        document.querySelectorAll('#pill-colors .color-swatch[data-color]').forEach(sw => {
            sw.addEventListener('click', () => {
                AppState.activeColor = sw.dataset.color;
                document.querySelectorAll('#pill-colors .color-swatch').forEach(s => s.classList.remove('active'));
                sw.classList.add('active');
                if (AppState.compass.visible) renderCompassVisual();
            });
        });

        const customColorInput = document.getElementById('custom-color-input');
        const customColorLabel = document.getElementById('custom-color-label');
        customColorInput.addEventListener('input', () => {
            AppState.activeColor = customColorInput.value;
            customColorLabel.style.setProperty('--swatch-color', customColorInput.value);
            document.querySelectorAll('#pill-colors .color-swatch').forEach(s => s.classList.remove('active'));
            customColorLabel.classList.add('active');
            if (AppState.compass.visible) renderCompassVisual();
        });

        // Radierer- & Formen-Suboptionen
        document.querySelectorAll('[data-eraser-mode]').forEach(btn => {
            btn.addEventListener('click', () => {
                AppState.eraserMode = btn.dataset.eraserMode;
                document.querySelectorAll('[data-eraser-mode]').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
            });
        });

        document.getElementById('btn-clear-page').addEventListener('click', () => {
            const pageData = getCurrentPageData();
            if (!pageData) return;
            if (!window.confirm('Alle Striche und Formen auf dieser Seite löschen?')) return;
            saveHistorySnapshot();
            pageData.strokes = [];
            pageData.shapes = [];
            pageData.texts = [];
            pageData.stickers = [];
            redrawMainCanvas();
            triggerPageAutoSave();
        });

        const shapeDrawerEl = document.getElementById('shape-catalog-drawer');
        const btnOpenShapeDrawer = document.getElementById('btn-shape-open-catalog');
        const btnCloseShapeDrawer = document.getElementById('btn-close-shape-drawer');
        const shapeActiveLabelEl = document.getElementById('shape-active-label');
        const shapeBoxOptionsEl = document.getElementById('shape-box-options');
        const shapeFillOptionsEl = document.getElementById('shape-fill-options');
        const shapeBoxLabelInput = document.getElementById('shape-box-label-input');
        const shapeBoxRadiusInput = document.getElementById('shape-box-radius');
        const shapeBoxRadiusVal = document.getElementById('shape-box-radius-val');

        function syncShapeBoxOptionsUI() {
            if (shapeBoxOptionsEl) {
                shapeBoxOptionsEl.classList.toggle('hidden', AppState.shapeType !== 'info_box');
            }
            if (shapeFillOptionsEl) {
                const isFillable = (AppState.shapeType === 'rect' || AppState.shapeType === 'ellipse' || AppState.shapeType === 'callout' || AppState.shapeType === 'info_box');
                shapeFillOptionsEl.classList.toggle('hidden', !isFillable);
            }
        }

        if (shapeDrawerEl) {
            shapeDrawerEl.addEventListener('pointerdown', (e) => e.stopPropagation());
        }
        if (btnOpenShapeDrawer && shapeDrawerEl) {
            btnOpenShapeDrawer.addEventListener('click', () => {
                shapeDrawerEl.classList.toggle('hidden');
            });
        }
        if (btnCloseShapeDrawer && shapeDrawerEl) {
            btnCloseShapeDrawer.addEventListener('click', () => {
                shapeDrawerEl.classList.add('hidden');
            });
        }

        if (shapeBoxLabelInput) {
            shapeBoxLabelInput.addEventListener('keydown', (e) => e.stopPropagation());
            shapeBoxLabelInput.addEventListener('input', () => {
                AppState.boxLabel = shapeBoxLabelInput.value;
                document.querySelectorAll('[data-box-preset]').forEach(ch => {
                    ch.classList.toggle('active', ch.dataset.boxPreset === AppState.boxLabel.trim());
                });
            });
        }

        document.querySelectorAll('[data-box-preset]').forEach(chip => {
            chip.addEventListener('click', () => {
                const val = chip.dataset.boxPreset || '';
                AppState.boxLabel = val;
                if (shapeBoxLabelInput) shapeBoxLabelInput.value = val;
                document.querySelectorAll('[data-box-preset]').forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
            });
        });

        if (shapeBoxRadiusInput) {
            shapeBoxRadiusInput.addEventListener('input', () => {
                const r = parseInt(shapeBoxRadiusInput.value, 10) || 0;
                AppState.boxRadius = r;
                if (shapeBoxRadiusVal) shapeBoxRadiusVal.textContent = r + ' px';
            });
        }

        const shapeBoxLabelSizeInput = document.getElementById('shape-box-labelsize');
        const shapeBoxLabelSizeVal = document.getElementById('shape-box-labelsize-val');
        if (shapeBoxLabelSizeInput) {
            shapeBoxLabelSizeInput.addEventListener('input', () => {
                const sz = parseInt(shapeBoxLabelSizeInput.value, 10) || 20;
                AppState.boxLabelSize = sz;
                if (shapeBoxLabelSizeVal) shapeBoxLabelSizeVal.textContent = sz + ' px';
            });
        }

        // Füllfarbe & Deckkraft im Formen-Katalog (für neue Formen)
        const shapeFillCustom = document.getElementById('shape-fill-custom');
        const shapeFillOpacityInput = document.getElementById('shape-fill-opacity');
        const shapeFillOpacityVal = document.getElementById('shape-fill-opacity-val');

        document.querySelectorAll('[data-shape-fill]').forEach(dot => {
            dot.addEventListener('click', () => {
                AppState.shapeFillColor = dot.dataset.shapeFill || 'none';
                document.querySelectorAll('[data-shape-fill]').forEach(d => d.classList.remove('active'));
                dot.classList.add('active');
                if (shapeFillCustom && /^#[0-9a-f]{6}$/i.test(AppState.shapeFillColor)) {
                    shapeFillCustom.value = AppState.shapeFillColor;
                }
            });
        });

        if (shapeFillCustom) {
            shapeFillCustom.addEventListener('input', () => {
                AppState.shapeFillColor = shapeFillCustom.value;
                document.querySelectorAll('[data-shape-fill]').forEach(d => d.classList.remove('active'));
            });
        }

        if (shapeFillOpacityInput) {
            shapeFillOpacityInput.addEventListener('input', () => {
                const pct = parseInt(shapeFillOpacityInput.value, 10) || 20;
                AppState.shapeFillOpacity = pct / 100;
                if (shapeFillOpacityVal) shapeFillOpacityVal.textContent = pct + ' %';
            });
        }

        document.querySelectorAll('[data-shape-type]').forEach(btn => {
            btn.addEventListener('click', () => {
                AppState.shapeType = btn.dataset.shapeType;
                document.querySelectorAll('[data-shape-type]').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                if (shapeActiveLabelEl) {
                    shapeActiveLabelEl.textContent = btn.dataset.shapeLabel || btn.textContent.trim();
                }
                syncShapeBoxOptionsUI();
            });
        });
        syncShapeBoxOptionsUI();

        // Lasso-Kontextmenü Aktionen
        document.getElementById('lasso-btn-delete').addEventListener('click', () => {
            const pageData = getCurrentPageData();
            const sel = AppState.lassoSelection;
            if (!pageData || !sel) return;
            saveHistorySnapshot();
            pageData.strokes = pageData.strokes.filter(s => !sel.strokeIds.includes(s.id));
            pageData.shapes = pageData.shapes.filter(s => !sel.shapeIds.includes(s.id));
            pageData.texts = pageData.texts.filter(t => !sel.textIds.includes(t.id));
            pageData.images = pageData.images.filter(im => !sel.imageIds.includes(im.id));
            pageData.stickers = pageData.stickers.filter(st => !sel.stickerIds.includes(st.id));
            clearLassoSelection();
            redrawMainCanvas();
            triggerPageAutoSave();
        });

        document.getElementById('lasso-btn-recolor').addEventListener('click', () => {
            const pageData = getCurrentPageData();
            const sel = AppState.lassoSelection;
            if (!pageData || !sel) return;
            saveHistorySnapshot();
            pageData.strokes.forEach(s => { if (sel.strokeIds.includes(s.id)) s.color = AppState.activeColor; });
            pageData.shapes.forEach(s => { if (sel.shapeIds.includes(s.id)) s.color = AppState.activeColor; });
            pageData.texts.forEach(t => { if (sel.textIds.includes(t.id)) t.color = AppState.activeColor; });
            redrawMainCanvas();
            triggerPageAutoSave();
        });

        document.getElementById('lasso-btn-duplicate').addEventListener('click', () => {
            const pageData = getCurrentPageData();
            const sel = AppState.lassoSelection;
            if (!pageData || !sel) return;
            saveHistorySnapshot();
            const offset = 28;
            pageData.strokes.slice().forEach(s => {
                if (sel.strokeIds.includes(s.id)) {
                    const copy = JSON.parse(JSON.stringify(s));
                    copy.id = 'str_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
                    copy.points.forEach(p => { p.x += offset; p.y += offset; });
                    pageData.strokes.push(copy);
                }
            });
            redrawMainCanvas();
            triggerPageAutoSave();
        });

        // Bild-Werkzeug Optionen (+ Bild wählen, 90° drehen, Bild löschen)
        document.getElementById('btn-img-upload').addEventListener('click', () => {
            document.getElementById('hidden-image-input').click();
        });
        document.getElementById('btn-img-rotate90').addEventListener('click', () => {
            const pageData = getCurrentPageData();
            if (!pageData || !AppState.selectedImageId) return;
            const im = (pageData.images || []).find(x => x.id === AppState.selectedImageId);
            if (!im) return;
            saveHistorySnapshot();
            im.rotation = (im.rotation || 0) + Math.PI * 0.5;
            redrawMainCanvas();
            triggerPageAutoSave();
        });
        document.getElementById('btn-img-delete').addEventListener('click', () => {
            const pageData = getCurrentPageData();
            if (!pageData || !AppState.selectedImageId) return;
            saveHistorySnapshot();
            pageData.images = (pageData.images || []).filter(x => x.id !== AppState.selectedImageId);
            AppState.selectedImageId = null;
            redrawMainCanvas();
            triggerPageAutoSave();
        });

        // Schwebende Bild-Aktionsleiste (Duplizieren & Mülleimer direkt am Bild)
        document.getElementById('img-btn-duplicate').addEventListener('click', () => {
            const pageData = getCurrentPageData();
            if (!pageData || !AppState.selectedImageId) return;
            const src = (pageData.images || []).find(x => x.id === AppState.selectedImageId);
            if (!src) return;
            saveHistorySnapshot();
            const copy = {
                ...src,
                id: 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                x: Math.min(PAGE_WIDTH - src.w - 10, src.x + 28),
                y: Math.min(PAGE_HEIGHT - src.h - 10, src.y + 28)
            };
            pageData.images.push(copy);
            AppState.selectedImageId = copy.id;
            redrawMainCanvas();
            triggerPageAutoSave();
        });
        document.getElementById('img-btn-delete').addEventListener('click', () => {
            document.getElementById('btn-img-delete').click();
        });

        // Inline Rich-Text-Editor initialisieren
        initRichTextEditorEvents();

        // Seiten hinzufügen & Blättern
        document.getElementById('btn-add-page-top').addEventListener('click', insertBlankPageAfterCurrent);
        document.getElementById('btn-sidebar-add-page').addEventListener('click', insertBlankPageAfterCurrent);
        document.getElementById('btn-prev-page').addEventListener('click', () => {
            if (AppState.currentPageIndex > 0) selectPage(AppState.currentPageIndex - 1);
        });
        document.getElementById('btn-next-page').addEventListener('click', () => {
            if (!AppState.currentNotebook) return;
            if (AppState.currentPageIndex < AppState.currentNotebook.pages.length - 1) {
                selectPage(AppState.currentPageIndex + 1);
            } else {
                insertBlankPageAfterCurrent();
            }
        });

        // Zoom-Buttons
        document.getElementById('btn-zoom-in').addEventListener('click', () => setZoom(AppState.viewZoom * 1.15));
        document.getElementById('btn-zoom-out').addEventListener('click', () => setZoom(AppState.viewZoom * 0.87));
        document.getElementById('btn-zoom-reset').addEventListener('click', () => fitPageToViewport());
        const btnFitWidth = document.getElementById('btn-zoom-fit-width');
        if (btnFitWidth) btnFitWidth.addEventListener('click', fitPageToWidth);
        const btnCenterH = document.getElementById('btn-zoom-center-h');
        if (btnCenterH) btnCenterH.addEventListener('click', centerPageHorizontally);
        const btnCenterV = document.getElementById('btn-zoom-center-v');
        if (btnCenterV) btnCenterV.addEventListener('click', centerPageVertically);
        const btnZoomLock = document.getElementById('btn-zoom-lock');
        if (btnZoomLock) btnZoomLock.addEventListener('click', () => setZoomLocked(!AppState.isZoomLocked));

        // Tastatur-Shortcuts (Strg+Z / Strg+Y / Entf / Leertaste für Maus-Panning)
        window.addEventListener('keydown', (e) => {
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable || (e.target.closest && (e.target.closest('#inline-text-editor-wrap') || e.target.closest('#rich-text-floating-toolbar')))) return;
            if (e.code === 'Space' && !e.repeat) {
                e.preventDefault();
                AppState.isSpacePressed = true;
                if (!AppState.mousePanState) setCanvasCursor('grab');
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) performRedo(); else performUndo();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                performRedo();
            } else if (e.key === 'Delete' || e.key === 'Backspace') {
                if (AppState.selectedObject) {
                    e.preventDefault();
                    const delObjBtn = document.getElementById('btn-obj-delete');
                    if (delObjBtn) delObjBtn.click();
                } else if (AppState.selectedImageId) {
                    e.preventDefault();
                    const delImgBtn = document.getElementById('img-btn-delete');
                    if (delImgBtn) delImgBtn.click();
                } else if (AppState.lassoSelection) {
                    e.preventDefault();
                    document.getElementById('lasso-btn-delete').click();
                } else if (AppState.selectedLabId) {
                    e.preventDefault();
                    const delBtn = document.getElementById('lab-insp-delete');
                    if (delBtn) delBtn.click();
                }
            }
        });
        window.addEventListener('keyup', (e) => {
            if (e.code === 'Space') {
                AppState.isSpacePressed = false;
                if (!AppState.mousePanState) {
                    setCanvasCursor(getToolCanvasCursor(AppState.activeTool));
                }
            }
        });

        initObjectInspectorEvents();
    }

    function showCanvasToast(msg) {
        if (!DOM.canvasToast) return;
        DOM.canvasToast.textContent = msg;
        DOM.canvasToast.classList.remove('hidden');
        clearTimeout(showCanvasToast._t);
        showCanvasToast._t = setTimeout(() => {
            DOM.canvasToast.classList.add('hidden');
        }, 2100);
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    // Exportiere zentrale Funktionen für Meilenstein 4 (app.js – Teil 2)
    Object.assign(window.WebNotesApp, {
        apiCall,
        cacheDB: NotebookCacheDB,
        setSyncStatus,
        getCurrentPageMeta,
        getCurrentPageData,
        renderPageBackgroundToContext,
        renderPageObjectsToContext,
        renderCurrentPageFull,
        redrawMainCanvas,
        renderSidebarThumbnails,
        updateSingleThumbnail,
        saveHistorySnapshot,
        saveNotebookMeta,
        triggerPageAutoSave,
        flushPendingPageSave,
        selectPage,
        setActiveTool,
        showCanvasToast,
        loadImageAsset,
        getSelectedLabId: () => AppState.selectedLabId,
        setSelectedLabId: (id) => {
            AppState.selectedLabId = id;
            drawUIOverlay();
        },
        PAGE_WIDTH,
        PAGE_HEIGHT
    });

    // Boot-Sequenz beim Laden des DOMs
    document.addEventListener('DOMContentLoaded', () => {
        initDOMReferences();
        initCanvasPointerEngine();
        initRulerInteractions();
        initGeodreieckInteractions();
        initCompassInteractions();
        bindUIEvents();
        updateWidthSlotUI();
        checkAuthAndBoot();
    });

})();

// =============================================================================
// MEILENSTEIN 4 (app.js – Teil 2):
// - Granulare Sync-Engine & localStorage Offline-Queue (iPad-Resilienz)
// - Stale-Tab Konfliktschutz (409 Conflict + Merge) & Auto-Poll beim Tab-Wechsel
// - Server-Asset Medien-Pipeline (Datei-Dialog, Drag & Drop, Ctrl+V Snipping Tool)
// - PDF-Import (pdf.js @ Scale 2.5) & 300-DPI PDF-Export (jsPDF @ 2480 x 3508 px)
// =============================================================================
(function () {
    'use strict';

    const OFFLINE_QUEUE_KEY = 'webnotes_offline_save_queue_v1';
    const AUTO_SAVE_INTERVAL_MS = 120000; // 2 Minuten während aktivem Unterricht

    let queueTimers = {};
    let isFlushingQueue = false;
    let activeConflictContext = null;

    function getApp() {
        return window.WebNotesApp;
    }

    // -------------------------------------------------------------------------
    // 1. OFFLINE-QUEUE IM LOCALSTORAGE & GRANULARES SPEICHERN
    // -------------------------------------------------------------------------
    function readOfflineQueue() {
        try {
            const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch (_) {
            return {};
        }
    }

    function writeOfflineQueue(queue) {
        try {
            localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
        } catch (err) {
            console.warn('localStorage Quota erreicht:', err);
        }
    }

    function enqueuePageLocally(notebookId, pageId, pageData) {
        const queue = readOfflineQueue();
        const key = `${notebookId}::${pageId}`;
        queue[key] = {
            notebookId,
            pageId,
            baseTimestamp: pageData.lastModified || 0,
            pageData: JSON.parse(JSON.stringify(pageData)),
            queuedAt: Date.now()
        };
        writeOfflineQueue(queue);

        // Zusätzlich lokalen Heft-Cache in IndexedDB aktualisieren (kein 5-MB-Limit)
        try {
            const app = getApp();
            if (app.state.currentNotebook && app.state.currentNotebook.id === notebookId && app.cacheDB) {
                app.cacheDB.saveNotebook(notebookId, app.state.currentNotebook, app.state.pagesCache);
            }
        } catch (_) {}
    }

    function removePageFromOfflineQueue(notebookId, pageId) {
        const queue = readOfflineQueue();
        const key = `${notebookId}::${pageId}`;
        if (queue[key]) {
            delete queue[key];
            writeOfflineQueue(queue);
        }
    }

    function scheduleGranularPageSave() {
        const app = getApp();
        const nb = app.state.currentNotebook;
        const pageMeta = app.getCurrentPageMeta();
        const pageData = app.getCurrentPageData();
        if (!nb || !pageMeta || !pageData) return;

        // Sofort lokal im Offline-Puffer sichern (0ms Netzwerk-Last)
        enqueuePageLocally(nb.id, pageMeta.id, pageData);

        if (!navigator.onLine) {
            app.setSyncStatus('offline', 'Offline gespeichert (Puffer)');
            return;
        }

        const key = `${nb.id}::${pageMeta.id}`;
        if (!queueTimers[key]) {
            queueTimers[key] = setTimeout(() => {
                delete queueTimers[key];
                flushOfflineQueue();
            }, AUTO_SAVE_INTERVAL_MS);
        }
    }

    async function flushOfflineQueue(force = false) {
        const app = getApp();
        if (isFlushingQueue) return;
        if (!force && app.state.isPenDrawing) {
            // Niemals während einer aktiven Stift-Bewegung synchronisieren!
            setTimeout(() => flushOfflineQueue(false), 3000);
            return;
        }

        const queue = readOfflineQueue();
        const keys = Object.keys(queue);
        if (keys.length === 0) return;

        if (!navigator.onLine) {
            app.setSyncStatus('offline', 'Offline gespeichert (Puffer)');
            return;
        }

        isFlushingQueue = true;
        app.setSyncStatus('saving', 'Speichert...');

        try {
            for (const key of keys) {
                const entry = queue[key];
                const res = await app.apiCall('save_page', {
                    notebookId: entry.notebookId,
                    pageId: entry.pageId,
                    baseTimestamp: entry.baseTimestamp,
                    pageData: entry.pageData
                });

                if (res.ok) {
                    removePageFromOfflineQueue(entry.notebookId, entry.pageId);
                    if (app.state.pagesCache[entry.pageId]) {
                        app.state.pagesCache[entry.pageId].lastModified = res.lastModified;
                    }
                    if (app.state.currentNotebook && app.state.currentNotebook.id === entry.notebookId) {
                        const pm = app.state.currentNotebook.pages.find(p => p.id === entry.pageId);
                        if (pm) pm.lastModified = res.lastModified;
                    }
                } else if (res._httpStatus === 409 && res.conflict) {
                    // Stale-Tab Konflikt (anderes Gerät hat neuere Version gespeichert)
                    activeConflictContext = {
                        entry,
                        serverPage: res.serverPage,
                        serverTimestamp: res.serverTimestamp
                    };
                    document.getElementById('conflict-modal').classList.remove('hidden');
                    app.setSyncStatus('error', 'Sync-Konflikt (409)');
                    isFlushingQueue = false;
                    return;
                } else if (res._httpStatus === 404) {
                    // Heft oder Seite existiert auf dem Server nicht mehr (z. B. auf anderem Gerät gelöscht):
                    // Verwaisten Eintrag aus dem Puffer entfernen, damit nachfolgende Änderungen nicht blockiert werden.
                    console.warn('Verwaisten Offline-Queue-Eintrag entfernt (404):', key);
                    removePageFromOfflineQueue(entry.notebookId, entry.pageId);
                    continue;
                } else {
                    throw new Error(res.error || 'Server-Fehler beim Speichern');
                }
            }

            app.setSyncStatus('saved', 'Gespeichert ✓');
        } catch (err) {
            console.warn('Offline-Queue Sync fehlgeschlagen:', err);
            app.setSyncStatus('offline', 'Offline gespeichert (Puffer)');
        } finally {
            isFlushingQueue = false;
        }
    }

    // -------------------------------------------------------------------------
    // 2. KONFLIKT-AUFLÖSUNG (409) & MULTI-DEVICE SYNC-POLLING (IPAD <-> PC)
    // -------------------------------------------------------------------------
    function bindConflictResolutionModal() {
        const modal = document.getElementById('conflict-modal');
        const app = getApp();

        document.getElementById('btn-conflict-load-server').addEventListener('click', async () => {
            if (!activeConflictContext) return;
            const { entry, serverPage } = activeConflictContext;
            removePageFromOfflineQueue(entry.notebookId, entry.pageId);
            app.state.pagesCache[entry.pageId] = serverPage;
            modal.classList.add('hidden');
            activeConflictContext = null;
            await app.renderCurrentPageFull();
            await app.updateSingleThumbnail(app.state.currentPageIndex);
            app.setSyncStatus('saved', 'Server-Stand geladen ✓');
        });

        document.getElementById('btn-conflict-merge').addEventListener('click', async () => {
            if (!activeConflictContext) return;
            const { entry, serverPage, serverTimestamp } = activeConflictContext;
            const merged = mergePageDataById(serverPage, entry.pageData);
            merged.lastModified = serverTimestamp;
            app.state.pagesCache[entry.pageId] = merged;

            const res = await app.apiCall('save_page', {
                notebookId: entry.notebookId,
                pageId: entry.pageId,
                baseTimestamp: serverTimestamp,
                force: true,
                pageData: merged
            });
            if (res.ok) {
                merged.lastModified = res.lastModified;
                removePageFromOfflineQueue(entry.notebookId, entry.pageId);
                app.setSyncStatus('saved', 'Zusammengeführt ✓');
            }
            modal.classList.add('hidden');
            activeConflictContext = null;
            await app.renderCurrentPageFull();
            await app.updateSingleThumbnail(app.state.currentPageIndex);
        });

        document.getElementById('btn-conflict-force-local').addEventListener('click', async () => {
            if (!activeConflictContext) return;
            const { entry } = activeConflictContext;
            const res = await app.apiCall('save_page', {
                notebookId: entry.notebookId,
                pageId: entry.pageId,
                force: true,
                pageData: entry.pageData
            });
            if (res.ok) {
                if (app.state.pagesCache[entry.pageId]) {
                    app.state.pagesCache[entry.pageId].lastModified = res.lastModified;
                }
                removePageFromOfflineQueue(entry.notebookId, entry.pageId);
                app.setSyncStatus('saved', 'Gespeichert ✓');
            }
            modal.classList.add('hidden');
            activeConflictContext = null;
        });
    }

    function mergePageDataById(serverData, localData) {
        const mergeArr = (arrA = [], arrB = []) => {
            const map = new Map();
            arrA.forEach(item => { if (item && item.id) map.set(item.id, item); });
            arrB.forEach(item => { if (item && item.id) map.set(item.id, item); });
            return Array.from(map.values());
        };
        return {
            pageId: localData.pageId || serverData.pageId,
            lastModified: Math.max(serverData.lastModified || 0, localData.lastModified || 0),
            strokes: mergeArr(serverData.strokes, localData.strokes),
            shapes: mergeArr(serverData.shapes, localData.shapes),
            texts: mergeArr(serverData.texts, localData.texts),
            images: mergeArr(serverData.images, localData.images),
            stickers: mergeArr(serverData.stickers, localData.stickers),
            backgroundAsset: localData.backgroundAsset || serverData.backgroundAsset || null
        };
    }

    async function pollServerForChanges(showFeedback = false) {
        const app = getApp();
        const nb = app.state.currentNotebook;
        if (!nb || !navigator.onLine) return;

        // Zuerst eventuelle lokale Änderungen hochladen
        await flushOfflineQueue(false);

        try {
            const res = await app.apiCall('poll_meta', { notebookId: nb.id }, 'GET');
            if (!res.ok || !res.meta) return;

            const serverMeta = res.meta;
            let reloadedAny = false;

            for (const sPage of (serverMeta.pages || [])) {
                const localCached = app.state.pagesCache[sPage.id];
                if (localCached && (sPage.lastModified || 0) > (localCached.lastModified || 0)) {
                    const pRes = await app.apiCall('get_page', {
                        notebookId: nb.id,
                        pageId: sPage.id
                    }, 'GET');
                    if (pRes.ok && pRes.page) {
                        app.state.pagesCache[sPage.id] = pRes.page;
                        reloadedAny = true;
                    }
                }
            }

            if (reloadedAny || (serverMeta.lastModified || 0) > (nb.lastModified || 0)) {
                app.state.currentNotebook = serverMeta;
                await app.renderCurrentPageFull();
                await app.renderSidebarThumbnails();
                app.showCanvasToast('Änderungen vom anderen Gerät synchronisiert ✓');
            } else if (showFeedback) {
                app.showCanvasToast('Aktuellster Stand bereits geladen ✓');
            }
        } catch (_) {}
    }

    // -------------------------------------------------------------------------
    // 3. MEDIEN-PIPELINE: BILD-UPLOAD (DATEI, DRAG & DROP, CTRL+V SNIPPING TOOL)
    // -------------------------------------------------------------------------
    async function uploadAndInsertImageFile(fileOrBlob, dropClientX = null, dropClientY = null) {
        const app = getApp();
        const nb = app.state.currentNotebook;
        const pageData = app.getCurrentPageData();
        if (!nb || !pageData || !fileOrBlob) return;

        app.setSyncStatus('saving', 'Lädt Bild hoch...');
        const formData = new FormData();
        formData.append('notebookId', nb.id);
        formData.append('assetType', 'img');
        formData.append('file', fileOrBlob, fileOrBlob.name || 'paste.png');

        try {
            const res = await app.apiCall('upload_asset', formData, 'POST');
            if (!res.ok || !res.url) {
                throw new Error(res.error || 'Bild-Upload fehlgeschlagen');
            }

            const imgEl = await app.loadImageAsset(res.url);
            const natW = (imgEl && imgEl.naturalWidth) ? imgEl.naturalWidth : (res.width || 480);
            const natH = (imgEl && imgEl.naturalHeight) ? imgEl.naturalHeight : (res.height || 360);

            // Auf sinnvolle Breite skalieren (max. 620px auf der A4-Seite)
            const targetW = Math.min(620, Math.max(180, natW));
            const targetH = targetW * (natH / Math.max(1, natW));

            let x = (app.PAGE_WIDTH - targetW) * 0.5;
            let y = 180;
            if (dropClientX !== null && dropClientY !== null) {
                const rect = document.getElementById('ui-canvas').getBoundingClientRect();
                x = Math.max(20, Math.min(app.PAGE_WIDTH - targetW - 20, ((dropClientX - rect.left) / rect.width) * app.PAGE_WIDTH - targetW * 0.5));
                y = Math.max(20, Math.min(app.PAGE_HEIGHT - targetH - 20, ((dropClientY - rect.top) / rect.height) * app.PAGE_HEIGHT - targetH * 0.5));
            }

            app.saveHistorySnapshot();
            const newImg = {
                id: 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                url: res.url,
                fileName: res.fileName,
                x,
                y,
                w: targetW,
                h: targetH,
                rotation: 0
            };
            pageData.images.push(newImg);

            app.state.selectedImageId = newImg.id;
            app.setActiveTool('image');
            await app.redrawMainCanvas();
            app.triggerPageAutoSave();
            app.setSyncStatus('saved', 'Bild gespeichert ✓');
            app.showCanvasToast('Bild eingefügt – zum Verschieben, Skalieren & Drehen antippen ✓');
        } catch (err) {
            alert('Bild konnte nicht hochgeladen werden: ' + err.message);
            app.setSyncStatus('error', 'Upload-Fehler');
        }
    }

    function bindMediaImportEvents() {
        const imgInput = document.getElementById('hidden-image-input');
        imgInput.addEventListener('change', async () => {
            if (imgInput.files && imgInput.files[0]) {
                await uploadAndInsertImageFile(imgInput.files[0]);
                imgInput.value = '';
            }
        });

        // Drag & Drop auf das Wacom Cintiq / Canvas-Viewport
        const viewport = document.getElementById('canvas-viewport');
        viewport.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
        });
        viewport.addEventListener('drop', async (e) => {
            e.preventDefault();
            const files = e.dataTransfer && e.dataTransfer.files;
            if (!files || files.length === 0) return;
            for (const f of files) {
                if (f.type.startsWith('image/')) {
                    await uploadAndInsertImageFile(f, e.clientX, e.clientY);
                } else if (f.type === 'application/pdf') {
                    await importPdfFileIntoNotebook(f);
                }
            }
        });

        // Ctrl+V aus Windows Zwischenablage / Snipping Tool!
        window.addEventListener('paste', async (e) => {
            const app = getApp();
            if (!app.state.currentNotebook) return;
            if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) {
                return;
            }
            const items = (e.clipboardData && e.clipboardData.items) ? Array.from(e.clipboardData.items) : [];
            for (const item of items) {
                if (item.type && item.type.startsWith('image/')) {
                    e.preventDefault();
                    const blob = item.getAsFile();
                    if (blob) {
                        await uploadAndInsertImageFile(blob);
                    }
                    break;
                }
            }
        });
    }

    // -------------------------------------------------------------------------
    // 4. PDF-IMPORT (PDF.JS IN HOHER AUFLÖSUNG SCALE 2.5 -> SERVER-ASSETS)
    // -------------------------------------------------------------------------
    async function importPdfFileIntoNotebook(file) {
        const app = getApp();
        const nb = app.state.currentNotebook;
        if (!nb || !file) return;
        if (!window.pdfjsLib) {
            alert('PDF.js ist nicht geladen. Bitte setup_libs.php aufrufen.');
            return;
        }

        const progModal = document.getElementById('progress-modal');
        const progTitle = document.getElementById('progress-modal-title');
        const progSub = document.getElementById('progress-modal-sub');
        const progFill = document.getElementById('progress-bar-fill');

        progTitle.textContent = 'PDF-Arbeitsblatt importieren...';
        progSub.textContent = 'Lese PDF-Dokument...';
        progFill.style.width = '5%';
        progModal.classList.remove('hidden');

        try {
            const arrayBuffer = await file.arrayBuffer();
            const pdfDoc = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
            const totalPages = pdfDoc.numPages;

            const offCanvas = document.createElement('canvas');
            const offCtx = offCanvas.getContext('2d');
            let insertAt = app.state.currentPageIndex + 1;

            for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
                progSub.textContent = `Rendere & lade PDF-Seite ${pageNum} von ${totalPages} hoch...`;
                progFill.style.width = Math.round((pageNum / totalPages) * 90) + '%';

                const pdfPage = await pdfDoc.getPage(pageNum);
                const viewport = pdfPage.getViewport({ scale: 2.5 });
                offCanvas.width = viewport.width;
                offCanvas.height = viewport.height;

                offCtx.fillStyle = '#ffffff';
                offCtx.fillRect(0, 0, offCanvas.width, offCanvas.height);
                await pdfPage.render({ canvasContext: offCtx, viewport }).promise;

                const blob = await new Promise(resolve => offCanvas.toBlob(resolve, 'image/png'));
                const fd = new FormData();
                fd.append('notebookId', nb.id);
                fd.append('assetType', 'pdf_bg');
                fd.append('file', blob, `pdf_p${pageNum}.png`);

                const upRes = await app.apiCall('upload_asset', fd, 'POST');
                if (!upRes.ok || !upRes.url) {
                    throw new Error(`Fehler bei PDF-Seite ${pageNum}`);
                }

                const newPageId = 'page_pdf_' + Date.now() + '_' + pageNum;
                const pageMeta = {
                    id: newPageId,
                    isCover: false,
                    paperColor: '#ffffff',
                    paperTemplate: 'blank',
                    backgroundAsset: upRes.url,
                    lastModified: Date.now()
                };
                const pageData = {
                    pageId: newPageId,
                    lastModified: Date.now(),
                    strokes: [],
                    shapes: [],
                    texts: [],
                    images: [],
                    stickers: [],
                    backgroundAsset: upRes.url
                };

                nb.pages.splice(insertAt, 0, pageMeta);
                app.state.pagesCache[newPageId] = pageData;

                // Seite direkt auf Server speichern
                await app.apiCall('save_page', {
                    notebookId: nb.id,
                    pageId: newPageId,
                    force: true,
                    pageData
                });
                insertAt++;
            }

            await app.saveNotebookMeta();
            await app.selectPage(app.state.currentPageIndex + 1);
            await app.renderSidebarThumbnails();
            progFill.style.width = '100%';
            app.showCanvasToast(`${totalPages} PDF-Seiten importiert ✓`);
        } catch (err) {
            alert('PDF-Import fehlgeschlagen: ' + err.message);
        } finally {
            progModal.classList.add('hidden');
        }
    }

    // -------------------------------------------------------------------------
    // 5. VERLUSTFREIER 300-DPI PDF-EXPORT (2480 x 3508 PX / DIN A4) MIT JSPDF
    // -------------------------------------------------------------------------
    async function exportNotebookTo300DpiPdf() {
        const app = getApp();
        const nb = app.state.currentNotebook;
        if (!nb) return;
        if (!window.jspdf || !window.jspdf.jsPDF) {
            alert('jsPDF ist nicht geladen. Bitte setup_libs.php aufrufen.');
            return;
        }

        // Ungespeicherte Änderungen vorher flushen
        await flushOfflineQueue(true);

        const progModal = document.getElementById('progress-modal');
        const progTitle = document.getElementById('progress-modal-title');
        const progSub = document.getElementById('progress-modal-sub');
        const progFill = document.getElementById('progress-bar-fill');

        progTitle.textContent = 'Verlustfreier 300-DPI PDF-Export...';
        progSub.textContent = 'Lade alle Seiten des Heftes...';
        progFill.style.width = '5%';
        progModal.classList.remove('hidden');

        try {
            const EXPORT_W = 2480; // 300 DPI DIN A4 Breite
            const EXPORT_H = 3508; // 300 DPI DIN A4 Höhe
            const exportCanvas = document.createElement('canvas');
            exportCanvas.width = EXPORT_W;
            exportCanvas.height = EXPORT_H;
            const exportCtx = exportCanvas.getContext('2d');

            const { jsPDF } = window.jspdf;
            const pdf = new jsPDF({
                orientation: 'portrait',
                unit: 'mm',
                format: 'a4',
                compress: true
            });

            const total = nb.pages.length;
            for (let i = 0; i < total; i++) {
                const pMeta = nb.pages[i];
                if (!app.state.pagesCache[pMeta.id]) {
                    progSub.textContent = `Lade Seite ${i + 1} von ${total}...`;
                    try {
                        const pRes = await app.apiCall('get_page', {
                            notebookId: nb.id,
                            pageId: pMeta.id
                        }, 'GET');
                        if (pRes.ok && pRes.page) {
                            app.state.pagesCache[pMeta.id] = pRes.page;
                        }
                    } catch (_) {}
                }
                const pData = app.state.pagesCache[pMeta.id] || {
                    strokes: [], shapes: [], texts: [], images: [], stickers: [], backgroundAsset: pMeta.backgroundAsset || null
                };

                progSub.textContent = `Rendere Seite ${i + 1} von ${total} in 300 DPI (2480 × 3508 px)...`;
                progFill.style.width = Math.round(((i + 1) / total) * 95) + '%';

                exportCtx.clearRect(0, 0, EXPORT_W, EXPORT_H);
                await app.renderPageBackgroundToContext(exportCtx, EXPORT_W, EXPORT_H, pMeta, nb);
                await app.renderPageObjectsToContext(exportCtx, EXPORT_W, EXPORT_H, pData);

                const imgDataUrl = exportCanvas.toDataURL('image/jpeg', 0.95);
                if (i > 0) {
                    pdf.addPage('a4', 'portrait');
                }
                pdf.addImage(imgDataUrl, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');

                // Kurzes Event-Loop-Yield damit UI flüssig bleibt
                await new Promise(r => setTimeout(r, 10));
            }

            const safeFileName = (nb.title || 'WebNotes_Heft').replace(/[^a-zA-Z0-9äöüÄÖÜß_\- ]/g, '_') + '.pdf';
            pdf.save(safeFileName);
            progFill.style.width = '100%';
            app.showCanvasToast(`PDF-Export (${safeFileName}) abgeschlossen ✓`);
        } catch (err) {
            alert('Fehler beim PDF-Export: ' + err.message);
        } finally {
            progModal.classList.add('hidden');
        }
    }

    // -------------------------------------------------------------------------
    // 6. INITIALISIERUNG TEIL 2
    // -------------------------------------------------------------------------
    document.addEventListener('DOMContentLoaded', () => {
        const app = getApp();
        app.scheduleGranularPageSave = scheduleGranularPageSave;
        app.flushOfflineQueue = flushOfflineQueue;

        bindConflictResolutionModal();
        bindMediaImportEvents();

        // PDF-Import & Export Buttons
        const pdfInput = document.getElementById('hidden-pdf-input');
        document.getElementById('btn-import-pdf').addEventListener('click', () => pdfInput.click());
        pdfInput.addEventListener('change', async () => {
            if (pdfInput.files && pdfInput.files[0]) {
                await importPdfFileIntoNotebook(pdfInput.files[0]);
                pdfInput.value = '';
            }
        });
        document.getElementById('btn-export-pdf').addEventListener('click', exportNotebookTo300DpiPdf);

        // Sync-Prüfen-Button & automatischer Tab-Wechsel-Sync
        document.getElementById('btn-poll-sync').addEventListener('click', () => pollServerForChanges(true));
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                pollServerForChanges(false);
            } else {
                flushOfflineQueue(true);
            }
        });
        window.addEventListener('online', () => {
            flushOfflineQueue(true);
        });
        window.addEventListener('focus', () => {
            pollServerForChanges(false);
        });

        // Falls beim Start noch gepufferte Offline-Daten im localStorage liegen, sofort synchronisieren
        setTimeout(() => {
            if (navigator.onLine) flushOfflineQueue(false);
        }, 1500);
    });
})();
