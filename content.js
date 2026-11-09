// content.js

// Check for Auto Mode & Settings
const urlParams = new URLSearchParams(window.location.search);
const isAutoMode = urlParams.get('auto') === 'true';
const settingScrollSpeed = parseInt(urlParams.get('speed')) || 200;
const settingCloseDelay = parseInt(urlParams.get('delay')) || 3;
const downloadFormat = urlParams.get('format') || 'images'; // 'images', 'pdf', 'zip'

// --- Configuration ---
const MIN_WIDTH = 200;
const MIN_HEIGHT = 200;

// Global state
let allFoundCandidates = [];
let globalSeenUrls = new Set();
let processedCanvases = new WeakSet();
let autoScrollTimer = null;

// ========== PROGRESS INDICATOR ==========
function createProgressOverlay() {
    if (document.getElementById('ed-progress-overlay')) return;

    const overlay = document.createElement('div');
    overlay.id = 'ed-progress-overlay';
    overlay.innerHTML = `
        <div id="ed-progress-box">
            <div id="ed-progress-title">Epsilon Downloader</div>
            <div id="ed-progress-status">Initializing...</div>
            <div id="ed-progress-bar-container">
                <div id="ed-progress-bar"></div>
            </div>
            <div id="ed-progress-count"></div>
        </div>
    `;
    overlay.style.cssText = `
        position: fixed; top: 0; left: 0; right: 0; bottom: 0;
        background: rgba(0,0,0,0.7); z-index: 999999;
        display: flex; align-items: center; justify-content: center;
    `;

    const box = overlay.querySelector('#ed-progress-box');
    box.style.cssText = `
        background: #1a1a1a; border-radius: 12px; padding: 24px 32px;
        min-width: 300px; text-align: center; box-shadow: 0 8px 32px rgba(0,0,0,0.5);
    `;

    overlay.querySelector('#ed-progress-title').style.cssText = `
        color: #dc2626; font-size: 18px; font-weight: bold; margin-bottom: 16px;
    `;
    overlay.querySelector('#ed-progress-status').style.cssText = `
        color: #fff; font-size: 14px; margin-bottom: 12px;
    `;
    overlay.querySelector('#ed-progress-bar-container').style.cssText = `
        background: #333; border-radius: 8px; height: 8px; overflow: hidden; margin-bottom: 8px;
    `;
    overlay.querySelector('#ed-progress-bar').style.cssText = `
        background: linear-gradient(90deg, #dc2626, #f87171); height: 100%; width: 0%;
        transition: width 0.3s ease;
    `;
    overlay.querySelector('#ed-progress-count').style.cssText = `
        color: #888; font-size: 12px;
    `;

    document.body.appendChild(overlay);
}

function updateProgress(status, percent, count) {
    const statusEl = document.getElementById('ed-progress-status');
    const barEl = document.getElementById('ed-progress-bar');
    const countEl = document.getElementById('ed-progress-count');

    if (statusEl) statusEl.textContent = status;
    if (barEl) barEl.style.width = `${percent}%`;
    if (countEl) countEl.textContent = count || '';
}

function removeProgressOverlay() {
    const overlay = document.getElementById('ed-progress-overlay');
    if (overlay) overlay.remove();
}

// ========== ZIP GENERATION ==========
async function generateZip(imageUrls) {
    if (!window.JSZip) {
        throw new Error('JSZip library not loaded');
    }

    const zip = new JSZip();
    const total = imageUrls.length;

    for (let i = 0; i < total; i++) {
        updateProgress('Creating ZIP...', ((i + 1) / total) * 100, `${i + 1} / ${total} images`);

        const url = imageUrls[i];
        const filename = `${String(i + 1).padStart(3, '0')}.jpg`;

        try {
            // Convert data URL to blob
            if (url.startsWith('data:')) {
                const response = await fetch(url);
                const blob = await response.blob();
                zip.file(filename, blob);
            } else {
                // For regular URLs, try to fetch
                const response = await fetch(url);
                const blob = await response.blob();
                zip.file(filename, blob);
            }
        } catch (e) {
            console.warn(`Failed to add image ${i + 1} to ZIP:`, e);
        }
    }

    updateProgress('Compressing ZIP...', 100, 'Please wait...');
    const blob = await zip.generateAsync({ type: 'blob' });
    return URL.createObjectURL(blob);
}

// ========== EPUB GENERATION ==========
function escapeXml(value) {
    return String(value).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
    }[c]));
}

async function fetchEpubImage(url) {
    const blob = await (await fetch(url)).blob();
    if (blob.type === 'image/jpeg' || blob.type === 'image/png') {
        return { blob, ext: blob.type === 'image/png' ? 'png' : 'jpg', mime: blob.type };
    }

    // Convert WebP/GIF/etc. to JPEG: not every EPUB reader supports WebP.
    try {
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        bitmap.close();
        const jpeg = await new Promise((resolve, reject) => {
            canvas.toBlob(b => b ? resolve(b) : reject(new Error('Image conversion failed')), 'image/jpeg', 0.92);
        });
        return { blob: jpeg, ext: 'jpg', mime: 'image/jpeg' };
    } catch (e) {
        // A server error page is not an image; skip it instead of packing HTML.
        if (!blob.type.startsWith('image/')) throw e;
        // Fall back to the original file rather than dropping the page.
        const subtype = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
        return { blob, ext: subtype, mime: blob.type };
    }
}

async function generateEpub(imageUrls, title) {
    if (!window.JSZip) {
        throw new Error('JSZip library not loaded');
    }

    const zip = new JSZip();
    const total = imageUrls.length;
    const bookTitle = escapeXml(title || 'Manga Chapter');
    const bookId = 'urn:uuid:' + (crypto.randomUUID ? crypto.randomUUID() : Date.now());
    const pages = [];
    const images = [];

    // The mimetype entry must be the first file and stored without compression.
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

    for (let i = 0; i < total; i++) {
        updateProgress('Creating EPUB...', (i / total) * 85, `${i + 1} / ${total} images`);

        try {
            const image = await fetchEpubImage(imageUrls[i]);
            const num = String(i + 1).padStart(3, '0');
            const imageName = `images/${num}.${image.ext}`;
            const pageName = `page_${num}.xhtml`;
            const imageId = `img_${i + 1}`;
            const pageId = `page_${i + 1}`;

            zip.file(`OEBPS/${imageName}`, image.blob);
            zip.file(`OEBPS/${pageName}`, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
<head>
  <meta charset="utf-8"/>
  <title>Page ${i + 1}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <div class="page"><img src="${imageName}" alt="Page ${i + 1}"/></div>
</body>
</html>`);

            images.push({ id: imageId, name: imageName, mime: image.mime });
            pages.push({ id: pageId, name: pageName });
        } catch (e) {
            console.warn(`Failed to add image ${i + 1} to EPUB:`, e);
        }
    }

    if (pages.length === 0) {
        throw new Error('No images could be fetched for the EPUB');
    }

    zip.file('OEBPS/style.css', `html, body { margin: 0; padding: 0; }
.page { text-align: center; }
.page img { max-width: 100%; height: auto; }`);

    const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const manifest = [
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
        '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
        '<item id="css" href="style.css" media-type="text/css"/>',
        ...images.map(img => `<item id="${img.id}" href="${img.name}" media-type="${img.mime}"/>`),
        ...pages.map(page => `<item id="${page.id}" href="${page.name}" media-type="application/xhtml+xml"/>`)
    ].join('\n    ');
    const spine = pages.map(page => `<itemref idref="${page.id}"/>`).join('\n    ');
    const navItems = pages.map((page, i) => `<li><a href="${page.name}">Page ${i + 1}</a></li>`).join('\n      ');
    const ncxNavPoints = pages.map((page, i) => `
    <navPoint id="navPoint-${i + 1}" playOrder="${i + 1}">
      <navLabel><text>Page ${i + 1}</text></navLabel>
      <content src="${page.name}"/>
    </navPoint>`).join('');

    zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${bookId}</dc:identifier>
    <dc:title>${bookTitle}</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    ${manifest}
  </manifest>
  <spine toc="ncx">
    ${spine}
  </spine>
</package>`);

    zip.file('OEBPS/nav.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en">
<head><meta charset="utf-8"/><title>${bookTitle}</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>${bookTitle}</h1>
    <ol>
      ${navItems}
    </ol>
  </nav>
</body>
</html>`);

    zip.file('OEBPS/toc.ncx', `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${bookId}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${bookTitle}</text></docTitle>
  <navMap>${ncxNavPoints}
  </navMap>
</ncx>`);

    zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);

    updateProgress('Compressing EPUB...', 95, `${pages.length} pages`);
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
    return URL.createObjectURL(blob);
}

// ========== FINISH AUTO DOWNLOAD ==========
function reportAutoFailure(message) {
    console.error(message);
    if (isAutoMode) {
        // Close this tab and let the background move on to the next chapter.
        chrome.runtime.sendMessage({
            action: "download_images",
            images: [],
            chapterTitle: document.title,
            autoClose: true
        });
    } else {
        alert(message);
    }
}

async function finishAutoDownload() {
    console.log(`Auto Scroll Finished. Format: ${downloadFormat}`);

    createProgressOverlay();
    updateProgress('Processing images...', 10, '');

    const candidates = getAllCandidates();
    const selectedUrls = candidates.map(c => c.src);

    // Get title
    let title = document.title;
    const h1 = document.querySelector('h1');
    if (h1) title = h1.innerText;
    title = title.replace(/[<>:"/\\|?*]/g, "").trim();

    if (selectedUrls.length === 0) {
        removeProgressOverlay();
        reportAutoFailure("Epsilon Downloader: No images found. Scroll might have failed.");
        return;
    }

    updateProgress(`Found ${selectedUrls.length} images`, 20, '');

    // ===== PDF FORMAT =====
    if (downloadFormat === 'pdf') {
        try {
            updateProgress('Generating PDF...', 30, '');

            if (!window.jspdf || !window.jspdf.jsPDF) {
                throw new Error('jsPDF library not loaded');
            }

            const pdfUrl = await generatePdf(selectedUrls);
            updateProgress('Downloading PDF...', 90, '');

            chrome.runtime.sendMessage({
                action: "download_images",
                isPdf: true,
                pdfUrl: pdfUrl,
                chapterTitle: title,
                autoClose: true
            });

            setTimeout(removeProgressOverlay, 1500);
            return;

        } catch (e) {
            removeProgressOverlay();
            reportAutoFailure("Error generating PDF: " + e.message);
            return;
        }
    }

    // ===== EPUB FORMAT =====
    if (downloadFormat === 'epub') {
        try {
            updateProgress('Generating EPUB...', 30, '');

            const epubUrl = await generateEpub(selectedUrls, title);
            updateProgress('Downloading EPUB...', 90, '');

            chrome.runtime.sendMessage({
                action: "download_images",
                isEpub: true,
                epubUrl: epubUrl,
                chapterTitle: title,
                autoClose: true
            });

            setTimeout(removeProgressOverlay, 1500);
            return;

        } catch (e) {
            removeProgressOverlay();
            reportAutoFailure("Error generating EPUB: " + e.message);
            return;
        }
    }

    // ===== ZIP FORMAT =====
    if (downloadFormat === 'zip') {
        try {
            updateProgress('Creating ZIP archive...', 30, '');

            if (!window.JSZip) {
                throw new Error('JSZip library not loaded');
            }

            const zipUrl = await generateZip(selectedUrls);
            updateProgress('Downloading ZIP...', 90, '');

            chrome.runtime.sendMessage({
                action: "download_images",
                isZip: true,
                zipUrl: zipUrl,
                chapterTitle: title,
                autoClose: true
            });

            setTimeout(removeProgressOverlay, 1500);
            return;

        } catch (e) {
            removeProgressOverlay();
            reportAutoFailure("Error generating ZIP: " + e.message);
            return;
        }
    }

    // ===== IMAGES FORMAT (Default) =====
    updateProgress('Downloading images...', 50, `${selectedUrls.length} files`);

    chrome.runtime.sendMessage({
        action: "download_images",
        images: selectedUrls,
        chapterTitle: title,
        autoClose: true
    });

    setTimeout(removeProgressOverlay, 1500);
}

async function generatePdf(imageUrls) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({
        orientation: 'p',
        unit: 'px',
        format: 'a4',
        putOnlyUsedFonts: true
    });

    doc.deletePage(1); // Remove default first page

    const total = imageUrls.length;

    for (let i = 0; i < total; i++) {
        const url = imageUrls[i];
        updateProgress('Creating PDF...', 30 + ((i + 1) / total) * 50, `${i + 1} / ${total} images`);

        try {
            const img = await loadImage(url);
            const imgWidth = img.width;
            const imgHeight = img.height;

            doc.addPage([imgWidth, imgHeight]);
            doc.addImage(img, 'JPEG', 0, 0, imgWidth, imgHeight);

        } catch (e) {
            console.warn("Skipping bad image for PDF:", url);
        }
    }

    updateProgress('Finalizing PDF...', 85, '');
    return doc.output('datauristring');
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = "Anonymous";
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

function createDownloadButton() {
    const existing = document.getElementById('epsilon-downloader-btn');
    if (existing) existing.remove();

    const btn = document.createElement('button');
    btn.id = 'epsilon-downloader-btn';
    btn.innerText = 'Download Chapter (0)';
    document.body.appendChild(btn);

    btn.addEventListener('click', () => {
        scanAndShowModal();
    });

    startAutoCapture();

    if (isAutoMode) {
        console.log(`Auto Mode: speed=${settingScrollSpeed}ms, delay=${settingCloseDelay}s, format=${downloadFormat}`);
        // Show progress overlay during scrolling
        createProgressOverlay();
        updateProgress('Scrolling page...', 5, 'Capturing images');
        setTimeout(startAutoScroll, 1000);
    }
}

// True while a visible canvas is still waiting to be rendered/captured.
function hasPendingVisibleCanvas() {
    const container = document.querySelector('section.flex.flex-col.mx-auto.gap-0');
    if (!container) return false;

    for (const canvas of container.querySelectorAll('canvas')) {
        if (processedCanvases.has(canvas)) continue;
        const rect = canvas.getBoundingClientRect();
        if (rect.bottom >= 0 && rect.top <= window.innerHeight) return true;
    }
    return false;
}

function startAutoScroll() {
    console.log("Starting fast auto-scroll...");

    // Jump most of a screen per tick instead of crawling 50px at a time.
    const step = Math.max(300, Math.floor(window.innerHeight * 0.75));
    const stepInterval = Math.max(50, settingScrollSpeed); // ms between steps

    let lastScrollY = -1;
    let lastScrollHeight = 0;
    let stableTicks = 0;
    let waitStartedAt = 0;

    // Stop the site's smooth-scroll CSS from slowing us down.
    const html = document.documentElement;
    const previousScrollBehavior = html.style.scrollBehavior;
    html.style.scrollBehavior = 'auto';

    autoScrollTimer = setInterval(() => {
        scanForNewCanvases();

        // Wait for on-screen canvases to finish rendering before moving on, so
        // fast scrolling can't skip pages. The timeout keeps a broken image
        // from stalling the whole download.
        if (hasPendingVisibleCanvas()) {
            if (!waitStartedAt) waitStartedAt = Date.now();
            if (Date.now() - waitStartedAt >= 3000) {
                waitStartedAt = 0;
                window.scrollBy(0, step);
                scanForNewCanvases();
            }
        } else {
            waitStartedAt = 0;
            window.scrollBy(0, step);
            scanForNewCanvases();
        }

        const scrollHeight = document.body.scrollHeight;
        const currentScroll = window.scrollY;
        const atBottom = (window.innerHeight + currentScroll) >= scrollHeight - 50;

        // Lazy-loaded pages increase the page height, so only stop once it settles.
        if (currentScroll === lastScrollY && scrollHeight === lastScrollHeight) stableTicks++;
        else stableTicks = 0;
        lastScrollY = currentScroll;
        lastScrollHeight = scrollHeight;

        const scrollPercent = scrollHeight > window.innerHeight
            ? Math.min(100, (currentScroll / (scrollHeight - window.innerHeight)) * 100)
            : 100;
        const capturedCount = allFoundCandidates.length;
        updateProgress('Scrolling page...', Math.max(5, scrollPercent * 0.5), `Captured: ${capturedCount} images`);

        if (atBottom && stableTicks >= 3) {
            clearInterval(autoScrollTimer);
            html.style.scrollBehavior = previousScrollBehavior;
            console.log(`Bottom reached. Waiting ${settingCloseDelay}s...`);
            updateProgress('Scroll complete!', 50, `Found ${capturedCount} images. Processing...`);
            setTimeout(finishAutoDownload, settingCloseDelay * 1000);
        }
    }, stepInterval);
}

// Throttling utility
function throttle(func, limit) {
    let inThrottle;
    return function () {
        const args = arguments;
        const context = this;
        if (!inThrottle) {
            func.apply(context, args);
            inThrottle = true;
            setTimeout(() => inThrottle = false, limit);
        }
    }
}

function startAutoCapture() {
    console.log("Starting auto-capture observer...");

    // Check immediately
    scanForNewCanvases();

    // Check on scroll (throttled to 100ms for faster capture)
    window.addEventListener('scroll', throttle(scanForNewCanvases, 100));

    // Also check periodically so canvases that render after a scroll are caught
    setInterval(scanForNewCanvases, 250);
}

function scanForNewCanvases() {
    const container = document.querySelector('section.flex.flex-col.mx-auto.gap-0');
    if (!container) return; // Not on the manga page yet

    const canvases = container.querySelectorAll('canvas');
    let addedCount = 0;

    canvases.forEach((canvas, idx) => {
        // Skip if already snapped
        if (processedCanvases.has(canvas)) return;

        // Skip if not fully loaded/rendered
        if (canvas.width < MIN_WIDTH || canvas.height < MIN_HEIGHT) return;

        try {
            // Snapshot!
            const dataUrl = canvas.toDataURL('image/jpeg', 0.95);

            // Double check dedup by content (just in case)
            if (!globalSeenUrls.has(dataUrl)) {
                allFoundCandidates.push({
                    element: canvas,
                    type: 'canvas_snapshot',
                    src: dataUrl,
                    width: canvas.width,
                    height: canvas.height,
                    isCanvas: true,
                    id: `canvas-${Date.now()}-${idx}`,
                    isSigned: false,
                    selected: true // Auto-select captured ones
                });
                globalSeenUrls.add(dataUrl);
            }

            // Mark element as processed so we don't snapshot it again
            processedCanvases.add(canvas);
            addedCount++;

        } catch (e) {
            // console.warn('Snapshot failed', e);
        }
    });

    if (addedCount > 0) {
        // Update button text
        const btn = document.getElementById('epsilon-downloader-btn');
        if (btn) btn.innerText = `Download Chapter (${allFoundCandidates.length})`;
    }
}

// Scrape page for anything looking like an image
function getAllCandidates() {
    // Just return what we have accumulated, plus maybe a quick check for non-canvas images

    // STRATEGY 1: Check for JSON data (Run once if empty)
    if (allFoundCandidates.length === 0) {
        const appEl = document.getElementById('app');
        if (appEl) {
            const rawData = appEl.getAttribute('data-page');
            if (rawData) {
                try {
                    const data = JSON.parse(rawData);
                    const signedUrls = data?.props?.data?.signed_urls;
                    if (Array.isArray(signedUrls)) {
                        signedUrls.forEach(url => {
                            if (!globalSeenUrls.has(url)) {
                                allFoundCandidates.push({ type: 'json', src: url, width: 1000, height: 1500, isSigned: true, selected: true });
                                globalSeenUrls.add(url);
                            }
                        });
                    }
                } catch (e) { }
            }
        }
    }

    return allFoundCandidates;
}

function scanAndShowModal() {
    const candidates = getAllCandidates();

    // Initial Filter: select likely candidates if they are new
    candidates.forEach(c => {
        if (c.selected === undefined) {
            if (c.type === 'json') c.selected = true;
            else {
                const isBigEnough = (c.width > MIN_WIDTH || c.height > MIN_HEIGHT);
                c.selected = isBigEnough;
            }
        }
    });

    if (candidates.length === 0) {
        alert("No images found yet. Please scroll down to load canvases and try again.");
        return;
    }

    showSelectionModal(candidates);
}

function showSelectionModal(candidates) {
    // defined in a way to easily remove it later
    const modalId = 'ed-modal-overlay';
    const existing = document.getElementById(modalId);
    if (existing) existing.remove();

    // HTML Structure
    const overlay = document.createElement('div');
    overlay.id = modalId;

    const content = document.createElement('div');
    content.id = 'ed-modal-content';

    // Title
    let title = document.title;
    const h1 = document.querySelector('h1');
    if (h1) title = h1.innerText;
    title = title.replace(/[<>:"/\\|?*]/g, "").trim(); // Sanitize

    content.innerHTML = `
      <div class="ed-modal-header">
        <h2>Found ${candidates.length} Images - ${title}</h2>
        <button class="ed-modal-close">&times;</button>
      </div>
      <div class="ed-modal-toolbar">
        <button id="ed-btn-all" class="ed-btn-sm">Select All</button>
        <button id="ed-btn-none" class="ed-btn-sm">Select None</button>
        <button id="ed-btn-big" class="ed-btn-sm">Smart Select (>200px)</button>
        <div style="flex:1;"></div>
        <select id="ed-format-select" style="padding:6px 10px; border-radius:4px; background:#333; color:#fff; border:1px solid #555; margin-right:8px;">
          <option value="images">📁 Images</option>
          <option value="pdf">📄 PDF</option>
          <option value="epub">📚 EPUB</option>
          <option value="zip">📦 ZIP</option>
        </select>
        <button id="ed-btn-download" class="ed-btn-sm ed-btn-primary">Download (<span id="ed-count">0</span>)</button>
      </div>
      <div class="ed-image-grid" id="ed-grid"></div>
    `;

    overlay.appendChild(content);
    document.body.appendChild(overlay);

    // Render Grid
    const grid = content.querySelector('#ed-grid');
    const updateCount = () => {
        const count = candidates.filter(c => c.selected).length;
        content.querySelector('#ed-count').innerText = count;
    };

    candidates.forEach((c, index) => {
        const card = document.createElement('div');
        card.className = `ed-image-card ${c.selected ? 'selected' : ''}`;
        card.innerHTML = `
            <img src="${c.src}" loading="lazy">
            <div class="ed-checkbox-overlay"></div>
            <div class="ed-res-tag">${c.isSigned ? 'HD Source' : (c.width || '?') + ' x ' + (c.height || '?')}</div>
        `;

        // Toggle Logic
        card.addEventListener('click', () => {
            c.selected = !c.selected;
            if (c.selected) card.classList.add('selected');
            else card.classList.remove('selected');
            updateCount();
        });

        grid.appendChild(card);
        c.cardElement = card; // Store ref to update UI from toolbar
    });

    updateCount();

    // Event Listeners
    content.querySelector('.ed-modal-close').addEventListener('click', () => overlay.remove());

    // Toolbar Actions
    content.querySelector('#ed-btn-all').addEventListener('click', () => {
        candidates.forEach(c => {
            c.selected = true;
            c.cardElement.classList.add('selected');
        });
        updateCount();
    });

    content.querySelector('#ed-btn-none').addEventListener('click', () => {
        candidates.forEach(c => {
            c.selected = false;
            c.cardElement.classList.remove('selected');
        });
        updateCount();
    });

    content.querySelector('#ed-btn-big').addEventListener('click', () => {
        candidates.forEach(c => {
            if (c.type === 'json') c.selected = true;
            else c.selected = (c.width > MIN_WIDTH || c.height > MIN_HEIGHT);

            if (c.selected) c.cardElement.classList.add('selected');
            else c.cardElement.classList.remove('selected');
        });
        updateCount();
    });

    content.querySelector('#ed-btn-download').addEventListener('click', async () => {
        const selectedUrls = candidates.filter(c => c.selected).map(c => c.src);
        if (selectedUrls.length === 0) {
            alert("No images selected!");
            return;
        }

        const formatSelect = content.querySelector('#ed-format-select');
        const selectedFormat = formatSelect ? formatSelect.value : 'images';

        // Close modal first
        overlay.remove();

        // Show progress overlay
        createProgressOverlay();
        updateProgress('Preparing download...', 10, `${selectedUrls.length} images`);

        try {
            if (selectedFormat === 'pdf') {
                // PDF Generation
                updateProgress('Generating PDF...', 20, '');

                if (!window.jspdf || !window.jspdf.jsPDF) {
                    throw new Error('jsPDF library not loaded');
                }

                const pdfUrl = await generatePdf(selectedUrls);
                updateProgress('Downloading PDF...', 90, '');

                chrome.runtime.sendMessage({
                    action: "download_images",
                    isPdf: true,
                    pdfUrl: pdfUrl,
                    chapterTitle: title
                });

            } else if (selectedFormat === 'epub') {
                // EPUB Generation
                updateProgress('Generating EPUB...', 20, '');

                const epubUrl = await generateEpub(selectedUrls, title);
                updateProgress('Downloading EPUB...', 90, '');

                chrome.runtime.sendMessage({
                    action: "download_images",
                    isEpub: true,
                    epubUrl: epubUrl,
                    chapterTitle: title
                });

            } else if (selectedFormat === 'zip') {
                // ZIP Generation
                updateProgress('Creating ZIP...', 20, '');

                if (!window.JSZip) {
                    throw new Error('JSZip library not loaded');
                }

                const zipUrl = await generateZip(selectedUrls);
                updateProgress('Downloading ZIP...', 90, '');

                chrome.runtime.sendMessage({
                    action: "download_images",
                    isZip: true,
                    zipUrl: zipUrl,
                    chapterTitle: title
                });

            } else {
                // Default: Individual images
                updateProgress('Downloading images...', 50, `${selectedUrls.length} files`);

                chrome.runtime.sendMessage({
                    action: "download_images",
                    images: selectedUrls,
                    chapterTitle: title
                });
            }

            setTimeout(removeProgressOverlay, 2000);

        } catch (e) {
            removeProgressOverlay();
            console.error("Download failed:", e);
            alert("Download failed: " + e.message);
        }
    });
}
// Init
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createDownloadButton);
} else {
    createDownloadButton();
}
