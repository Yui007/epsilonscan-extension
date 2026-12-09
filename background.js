// background.js

const QUEUE_KEY = 'edQueue';
const SETTINGS_KEY = 'edSettings';
const ACTIVE_TAB_KEY = 'edActiveTab';
const DEFAULT_SETTINGS = { scrollSpeed: 200, closeDelay: 3, format: 'images' };

// Session storage survives service-worker shutdowns but not a browser restart,
// which is exactly the lifetime a batch queue should have.
const store = chrome.storage.session || chrome.storage.local;

let isProcessingQueue = false;

function sanitizeFolderName(name) {
  return (name || "Unknown_Chapter").replace(/[<>:"/\\|?*]/g, "").trim();
}

async function getStored(key, fallback) {
  const data = await store.get(key);
  return data[key] === undefined ? fallback : data[key];
}

// MV3 service workers can be shut down between chapters, so the queue lives in
// storage instead of memory. Called on every worker start to resume a batch.
async function resumeQueue() {
  try {
    const activeTabId = await getStored(ACTIVE_TAB_KEY, null);
    if (activeTabId !== null) {
      const tab = await chrome.tabs.get(activeTabId).catch(() => null);
      if (tab) return; // Still downloading in that tab
      await store.remove(ACTIVE_TAB_KEY);
    }
    if ((await getStored(QUEUE_KEY, [])).length > 0) {
      processQueue();
    }
  } catch (e) {
    console.error('Queue resume failed:', e);
  }
}
resumeQueue();

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

  // Screenshot capture for readers that paint pages on protected canvases.
  if (request.action === "capture_tab") {
    chrome.tabs.update(sender.tab.id, { active: true }, () => {
      // captureVisibleTab fails when the window is behind another app.
      chrome.windows.update(sender.tab.windowId, { focused: true }, () => {
        chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'jpeg', quality: 92 }, (dataUrl) => {
          if (chrome.runtime.lastError) sendResponse({ error: chrome.runtime.lastError.message });
          else sendResponse({ dataUrl });
        });
      });
    });
    return true;
  }

  if (request.action === "download_images") {
    const { chapterTitle, autoClose } = request;
    const folderName = sanitizeFolderName(chapterTitle);

    // Handle PDF download
    if (request.isPdf) {
      console.log(`Downloading PDF for ${chapterTitle}`);
      chrome.downloads.download({
        url: request.pdfUrl,
        filename: `EpsilonDownloader/${folderName}/${folderName}.pdf`,
        conflictAction: 'overwrite'
      });
    }

    // Handle EPUB download
    else if (request.isEpub) {
      console.log(`Downloading EPUB for ${chapterTitle}`);
      chrome.downloads.download({
        url: request.epubUrl,
        filename: `EpsilonDownloader/${folderName}/${folderName}.epub`,
        conflictAction: 'overwrite'
      });
    }

    // Handle ZIP download
    else if (request.isZip) {
      console.log(`Downloading ZIP for ${chapterTitle}`);
      chrome.downloads.download({
        url: request.zipUrl,
        filename: `EpsilonDownloader/${folderName}.zip`,
        conflictAction: 'overwrite'
      });
    }

    // Handle individual images download
    else {
      const { images } = request;
      console.log(`Downloading ${images.length} images for ${chapterTitle}`);

      images.forEach((url, index) => {
        const paddedIndex = String(index + 1).padStart(3, '0');
        let ext = 'jpg';
        if (url.startsWith('data:')) {
          if (url.includes('image/png')) ext = 'png';
          else if (url.includes('image/webp')) ext = 'webp';
        } else {
          let parts = url.split('.').pop().split(/[?#]/)[0];
          if (parts && parts.length <= 4) ext = parts;
        }

        chrome.downloads.download({
          url: url,
          filename: `EpsilonDownloader/${folderName}/${paddedIndex}.${ext}`,
          conflictAction: 'overwrite'
        });
      });
    }

    if (autoClose && sender.tab) {
      console.log(`Auto-download finished for tab ${sender.tab.id}. Closing...`);
      // Give blob/data URLs a moment to start downloading before the tab dies.
      setTimeout(() => chrome.tabs.remove(sender.tab.id), 2000);
    }

    sendResponse({ status: "started" });
  }

  if (request.action === "queue_downloads") {
    const { urls, settings } = request;
    if (urls && urls.length > 0) {
      (async () => {
        const queue = await getStored(QUEUE_KEY, []);
        queue.push(...urls);
        await store.set({ [QUEUE_KEY]: queue });
        if (settings) {
          await store.set({ [SETTINGS_KEY]: settings });
        }
        console.log(`Added ${urls.length} chapters to queue. Total: ${queue.length}`);
        processQueue();
      })();
    }
    sendResponse({ status: "queued" });
  }
});

// Continue the batch when a download tab closes (finished or manually closed).
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    if (tabId !== await getStored(ACTIVE_TAB_KEY, null)) return;
    await store.remove(ACTIVE_TAB_KEY);
    isProcessingQueue = false;
    processQueue();
  } catch (e) {
    console.error('Queue advance failed:', e);
  }
});

async function processQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;

  try {
    const activeTabId = await getStored(ACTIVE_TAB_KEY, null);
    if (activeTabId !== null) {
      const tab = await chrome.tabs.get(activeTabId).catch(() => null);
      if (tab) return; // Still downloading in that tab
      await store.remove(ACTIVE_TAB_KEY);
    }

    const queue = await getStored(QUEUE_KEY, []);
    if (queue.length === 0) {
      isProcessingQueue = false;
      console.log("Queue finished.");
      return;
    }

    const url = queue.shift();
    if (queue.length > 0) {
      await store.set({ [QUEUE_KEY]: queue });
    } else {
      await store.remove(QUEUE_KEY);
    }

    const settings = { ...DEFAULT_SETTINGS, ...(await getStored(SETTINGS_KEY, {})) };
    console.log("Processing:", url);

    // Open tab with auto param + settings + format
    const separator = url.includes('?') ? '&' : '?';
    const targetUrl = `${url}${separator}auto=true&speed=${settings.scrollSpeed}&delay=${settings.closeDelay}&format=${settings.format}`;

    // Open in the foreground so the user can see each chapter being read/exported.
    const tab = await chrome.tabs.create({ url: targetUrl, active: true });
    await store.set({ [ACTIVE_TAB_KEY]: tab.id });
  } catch (e) {
    console.error('Queue processing failed:', e);
    isProcessingQueue = false;
  }
}
