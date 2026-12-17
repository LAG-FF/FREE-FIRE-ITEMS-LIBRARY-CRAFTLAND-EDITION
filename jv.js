// ═══════════ Config ═══════════
const CDN_URL            = "https://cdn.jsdelivr.net/gh/ShahGCreator/icon@main/PNG/";
const ITEMS_PER_PAGE     = 80;
const SEARCH_DEBOUNCE_MS = 250;
const FIRST_BATCH        = 80;
const PARSE_CHUNK        = 2000;
const FAB_POS_KEY        = "fflib_fab_pos";
const DEV_FIELDS_KEY     = "fflib_dev_fields";

// ═══════════ State ═══════════
let iconsData      = [];
let filteredData   = [];
let currentPage    = 1;
let debounceTimer  = null;
let isLoading      = true;
let isDevMode      = false;
let selectedItems  = new Map(); // itemId -> item object
let currentPageIds = [];
let pendingOpenId  = null;
let devFields      = { name: true, itemId: false, iconName: false, description: false };

const $ = id => document.getElementById(id);
const els = {};

// ═══════════ Image observer ═══════════
const imgObserver = new IntersectionObserver((entries, obs) => {
  entries.forEach(entry => {
    if (!entry.isIntersecting) return;
    const img  = entry.target;
    const src  = img.dataset.src;
    const rare = img.dataset.rare || "COMMON";
    if (!src) return;
    const preload   = new Image();
    preload.onload  = () => {
      img.src = src;
      img.removeAttribute("data-src");
      img.parentElement?.querySelector(".img-shimmer")?.remove();
    };
    preload.onerror = () => {
      img.src = `error/${rare}.png`;
      img.removeAttribute("data-src");
      img.parentElement?.querySelector(".img-shimmer")?.remove();
    };
    preload.src = src;
    obs.unobserve(img);
  });
}, { rootMargin: "150px" });

// ═══════════ Boot ═══════════
document.addEventListener("DOMContentLoaded", () => {
  els.search          = $("search");
  els.tagFilter       = $("tagFilter");
  els.typeFilter      = $("typeFilter");
  els.rareFilter      = $("rareFilter");
  els.grid            = $("iconGrid");
  els.pagination      = $("pagination");
  els.modal           = $("modal");
  els.devToggle       = $("devToggle");
  els.devToolbar      = $("devToolbar");
  els.devSelCount     = $("devSelCount");
  els.settingsOverlay = $("settingsOverlay");

  const yr = $("settingsYear");
  if (yr) yr.textContent = new Date().getFullYear();

  // Restore dev field toggles
  try {
    const saved = JSON.parse(localStorage.getItem(DEV_FIELDS_KEY) || "null");
    if (saved) devFields = { ...devFields, ...saved };
  } catch(e) {}
  syncDevFieldCheckboxes();

  const urlParams = new URLSearchParams(location.search);
  const iidParam  = urlParams.get("iid") || "";
  if (iidParam) pendingOpenId = iidParam.trim();

  if (els.search) {
    els.search.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        clearTimeout(debounceTimer);
        currentPage = 1;
        filterIcons();
      }
    });
    els.search.addEventListener("input", () => {
      const clean = els.search.value.replace(/[\r\n]/g, "");
      if (clean !== els.search.value) els.search.value = clean;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => { currentPage = 1; filterIcons(); }, SEARCH_DEBOUNCE_MS);
    });
    els.search.addEventListener("paste", e => {
      e.preventDefault();
      const text  = (e.clipboardData || window.clipboardData).getData("text");
      const clean = text.replace(/[\r\n]+/g, " ").trim();
      document.execCommand("insertText", false, clean);
    });
  }

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") closeModal();
  });

  ["tagFilter","typeFilter","rareFilter"].forEach(id => {
    const el = $(id);
    if (el) el.addEventListener("change", () => { currentPage = 1; filterIcons(); });
  });

  if (els.modal) {
    els.modal.addEventListener("click", e => { if (e.target === els.modal) closeModal(); });
  }

  $("copyIdBtn")?.addEventListener("click", () => {
    const v = $("modalItemId")?.textContent?.trim();
    if (v) copyToClipboard(v, $("copyIdBtn"));
  });
  $("copyIconBtn")?.addEventListener("click", () => {
    const v = $("modalIconName")?.textContent?.trim();
    if (v) copyToClipboard(v, $("copyIconBtn"));
  });
  $("copyDescBtn")?.addEventListener("click", () => {
    const v = $("modalDescription")?.textContent?.trim();
    if (v) copyToClipboard(v, $("copyDescBtn"));
  });
  $("modalShareBtn")?.addEventListener("click", shareItem);
  $("modalDownloadBtn")?.addEventListener("click", downloadModalIcon);
  $("modalCloseBtn")?.addEventListener("click", closeModal);

  $("settingsCloseBtn")?.addEventListener("click", closeSettings);
  els.settingsOverlay?.addEventListener("click", e => {
    if (e.target === els.settingsOverlay) closeSettings();
  });
  $("sharePageRow")?.addEventListener("click", shareCurrentPage);

  els.devToggle?.addEventListener("change", e => onDevToggle(e.target.checked));

  // Dev field toggles
  document.querySelectorAll(".dev-field input").forEach(cb => {
    cb.addEventListener("change", () => {
      devFields[cb.dataset.field] = cb.checked;
      localStorage.setItem(DEV_FIELDS_KEY, JSON.stringify(devFields));
    });
  });

  // Dev action buttons
  $("devSelectAllBtn")?.addEventListener("click", selectAllOnPage);
  $("devClearBtn")?.addEventListener("click", clearSelection);
  $("devCopyBtn")?.addEventListener("click", copySelectedByFields);
  $("devDlJsonBtn")?.addEventListener("click", () => downloadSelected('json'));
  $("devDlTxtBtn")?.addEventListener("click", () => downloadSelected('txt'));
  $("devDlZipBtn")?.addEventListener("click", () => downloadSelected('zip'));

  initFAB();
  startLoadingAnimation();
  async function fetchIconsStreamed() {
  showSkeletonGrid(FIRST_BATCH);
  try {
    const response = await fetch("data.msgpack.gz");
    if (!response.ok) throw new Error("Fetch failed: " + response.status);

    const buffer = await response.arrayBuffer();
    const u8 = new Uint8Array(buffer);

    // Sniff gzip magic bytes: 0x1f 0x8b
    let raw;
    if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b) {
      raw = await decompressGzip(buffer);
    } else {
      // Already decompressed by server/proxy — use as-is
      raw = u8;
    }

    const data = msgpackDecode(raw);
    await processInChunks(data);
    readQueryParams();
    if (pendingOpenId) tryOpenPendingItem();
    else filterIcons();
  } catch (err) {
    console.error("fetchIconsStreamed error:", err);
    showErrorState(els.grid);
    if (els.pagination) els.pagination.style.display = "none";
  }
};
});

// ═══════════ FAB ═══════════
function initFAB() {
  const fab = $("fabSettings");
  if (!fab) return;

  let dragging = false;
  let startX, startY, startLeft, startTop;
  const SIZE = 44;
  const THRESH = 8;

  try {
    const saved = JSON.parse(localStorage.getItem(FAB_POS_KEY) || "null");
    if (saved) {
      fab.style.right  = "auto";
      fab.style.bottom = "auto";
      fab.style.left   = clamp(saved.x, 0, window.innerWidth  - SIZE) + "px";
      fab.style.top    = clamp(saved.y, 0, window.innerHeight - SIZE) + "px";
    }
  } catch(e) {}

  fab.addEventListener("pointerdown", e => {
    dragging = false;
    startX = e.clientX; startY = e.clientY;
    const rect = fab.getBoundingClientRect();
    startLeft = rect.left; startTop = rect.top;
    fab.style.right = "auto";
    fab.style.bottom = "auto";
    fab.style.left = startLeft + "px";
    fab.style.top = startTop + "px";
    fab.style.transition = "none";
    fab.setPointerCapture(e.pointerId);
  });

  fab.addEventListener("pointermove", e => {
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!dragging && (Math.abs(dx) > THRESH || Math.abs(dy) > THRESH)) dragging = true;
    if (!dragging) return;
    fab.style.left = clamp(startLeft + dx, 0, window.innerWidth  - SIZE) + "px";
    fab.style.top  = clamp(startTop  + dy, 0, window.innerHeight - SIZE) + "px";
  });

  fab.addEventListener("pointerup", () => {
    fab.style.transition = "";
    const wasDragging = dragging;
    dragging = false;
    if (wasDragging) {
      try {
        localStorage.setItem(FAB_POS_KEY, JSON.stringify({
          x: parseFloat(fab.style.left),
          y: parseFloat(fab.style.top)
        }));
      } catch(e) {}
    }
  });

  fab.addEventListener("pointercancel", () => { fab.style.transition = ""; dragging = false; });
  fab.addEventListener("contextmenu", e => e.preventDefault());
  fab.addEventListener("click", () => {
    if (!dragging) {
      fab.classList.add("spinning");
      setTimeout(() => fab.classList.remove("spinning"), 500);
      toggleSettings();
    }
  });
}

function clamp(val, min, max) { return Math.min(Math.max(val, min), max); }

// ═══════════ Settings ═══════════
function toggleSettings() { els.settingsOverlay?.classList.toggle("open"); }
function closeSettings() { els.settingsOverlay?.classList.remove("open"); }

// ═══════════ Dev mode ═══════════
function onDevToggle(checked) {
  isDevMode = checked;
  if (!checked) {
    clearSelection();
    els.devToolbar.style.display = "none";
  } else {
    els.devToolbar.style.display = "flex";
  }
  if (!isLoading) renderIcons();
  updateDevSelCount();
}

function syncDevFieldCheckboxes() {
  document.querySelectorAll(".dev-field input").forEach(cb => {
    cb.checked = !!devFields[cb.dataset.field];
  });
}

function selectAllOnPage() {
  const start = (currentPage - 1) * ITEMS_PER_PAGE;
  const pageItems = filteredData.slice(start, start + ITEMS_PER_PAGE);
  pageItems.forEach(it => selectedItems.set(it.itemId, it));
  renderIcons();
  updateDevSelCount();
}

function clearSelection() {
  selectedItems.clear();
  document.querySelectorAll(".icon-card.dev-selected").forEach(c => c.classList.remove("dev-selected"));
  updateDevSelCount();
}

function updateDevSelCount() {
  if (els.devSelCount) els.devSelCount.textContent = selectedItems.size;
}

function getActiveFields() {
  return Object.keys(devFields).filter(k => devFields[k]);
}

function getSelectedOrPageItems() {
  if (selectedItems.size > 0) return [...selectedItems.values()];
  const start = (currentPage - 1) * ITEMS_PER_PAGE;
  return filteredData.slice(start, start + ITEMS_PER_PAGE);
}

function buildSelectedContent(items, format) {
  const fields = getActiveFields();
  if (!fields.length) return null;

  if (format === "txt") {
    if (fields.length === 1) {
      return items.map(it => it[fields[0]] ?? "").join(", ");
    }
    return items.map(it => {
      return fields.map(f => `${f}: ${it[f] ?? ""}`).join(" | ");
    }).join("\n");
  }

  // JSON
  if (fields.length === 1) {
    return JSON.stringify(items.map(it => it[fields[0]] ?? ""), null, 2);
  }
  const objs = items.map(it => {
    const o = {};
    fields.forEach(f => { o[f] = it[f] ?? ""; });
    return o;
  });
  return JSON.stringify(objs, null, 2);
}

function copySelectedByFields() {
  const items = getSelectedOrPageItems();
  if (!items.length) return;
  const fields = getActiveFields();
  if (!fields.length) {
    flashButton($("devCopyBtn"), "Pick a field");
    return;
  }

  let content;
  if (fields.length === 1) {
    content = items.map(it => it[fields[0]] ?? "").join(", ");
  } else {
    const objs = items.map(it => {
      const o = {};
      fields.forEach(f => { o[f] = it[f] ?? ""; });
      return o;
    });
    content = JSON.stringify(objs);
  }

  copyToClipboard(content, $("devCopyBtn"));
}

function downloadSelected(kind) {
  const items = getSelectedOrPageItems();
  if (!items.length) return;
  const fields = getActiveFields();
  if (!fields.length) {
    flashButton($("devDlJsonBtn"), "Pick a field");
    return;
  }

  if (kind === "zip") {
    if (typeof JSZip === "undefined") {
      alert("ZIP library not loaded yet. Try again in a moment.");
      return;
    }
    const zip = new JSZip();
    const jsonContent = buildSelectedContent(items, "json");
    const txtContent  = buildSelectedContent(items, "txt");

    zip.file("items.json", jsonContent);
    zip.file("items.txt",  txtContent);

    const imgFolder = zip.folder("icons");
    flashButton($("devDlZipBtn"), "Fetching…");

    Promise.all(items.map(it => {
      return fetch(it.imageUrl)
        .then(r => r.ok ? r.blob() : Promise.reject())
        .then(blob => { imgFolder.file(`${it.itemId}.png`, blob); })
        .catch(() => {});
    })).then(() => {
      zip.generateAsync({ type: "blob" }).then(blob => {
        triggerDownload(blob, `lagff-items-${Date.now()}.zip`);
        flashButton($("devDlZipBtn"), "Done!");
      });
    });
    return;
  }

  const isJson = kind === "json";
  const content = buildSelectedContent(items, kind);
  const mime = isJson ? "application/json" : "text/plain";
  const ext  = isJson ? "json" : "txt";
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  triggerDownload(blob, `lagff-items-${Date.now()}.${ext}`);
  flashButton(isJson ? $("devDlJsonBtn") : $("devDlTxtBtn"), "Done!");
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function flashButton(btn, text) {
  if (!btn) return;
  const orig = btn.dataset.origHtml || btn.innerHTML;
  btn.dataset.origHtml = orig;
  btn.innerHTML = text;
  btn.classList.add("copied");
  setTimeout(() => {
    btn.innerHTML = orig;
    btn.classList.remove("copied");
    delete btn.dataset.origHtml;
  }, 1500);
}

// ═══════════ Share ═══════════
function shareCurrentPage() {
  const url    = buildShareURL(null);
  const status = $("sharePageStatus");
  copyToClipboard(url, null);
  if (status) {
    const origSVG = status.innerHTML;
    status.classList.add("copied");
    status.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>`;
    setTimeout(() => { status.classList.remove("copied"); status.innerHTML = origSVG; }, 1800);
  }
}

function shareItem() {
  const itemId = $("modalItemId")?.textContent?.trim();
  if (!itemId) return;
  copyToClipboard(buildShareURL(itemId), $("modalShareBtn"));
}

function buildShareURL(itemId) {
  const params = new URLSearchParams();
  if (itemId) {
    params.set("iid", itemId);
    const name = $("modalName")?.textContent?.trim()        || "";
    const icon = $("modalIconName")?.textContent?.trim()    || "";
    const desc = $("modalDescription")?.textContent?.trim() || "";
    if (name) params.set("iname", name);
    if (icon) params.set("iicon", icon);
    if (desc) params.set("idesc", desc);
  } else {
    const o = (els.tagFilter?.value  || "").toLowerCase();
    const t = (els.typeFilter?.value || "").toLowerCase();
    const r = (els.rareFilter?.value || "").toUpperCase();
    if (o) params.set("o", o);
    if (r) params.set("r", r);
    if (t) params.set("t", t);
    const q = (els.search?.value || "").toLowerCase().trim();
    if (q) params.set("q", q);
    if (currentPage > 1) params.set("p", currentPage);
  }
  return `${location.origin}${location.pathname}?${params}`;
}

// ═══════════ Clipboard ═══════════
function copyToClipboard(text, btn) {
  const done = () => {
    if (!btn) return;
    const orig = btn.innerHTML;
    btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Copied`;
    btn.classList.add("copied");
    setTimeout(() => { btn.innerHTML = orig; btn.classList.remove("copied"); }, 1800);
  };
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
}

function fallbackCopy(text, cb) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.cssText = "position:fixed;opacity:0;top:0;left:0;";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); } catch(e) {}
  document.body.removeChild(ta);
  if (cb) cb();
}

// ═══════════ Inline gzip decompressor ═══════════
async function decompressGzip(buffer) {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(buffer);
  writer.close();
  const chunks = [];
  const reader = ds.readable.getReader();
  let totalLen = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLen += value.length;
  }
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

// ═══════════ Inline msgpack decoder ═══════════
const msgpackDecode = (() => {
  const td = new TextDecoder();
  return function decode(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let p = 0;
    const ru8  = () => u8[p++];
    const ru16 = () => { const v = dv.getUint16(p); p += 2; return v; };
    const ru32 = () => { const v = dv.getUint32(p); p += 4; return v; };
    const ri8  = () => { const v = dv.getInt8(p);  p++;    return v; };
    const ri16 = () => { const v = dv.getInt16(p); p += 2; return v; };
    const ri32 = () => { const v = dv.getInt32(p); p += 4; return v; };
    const rf32 = () => { const v = dv.getFloat32(p); p += 4; return v; };
    const rf64 = () => { const v = dv.getFloat64(p); p += 8; return v; };
    const rstr = (len) => { const s = td.decode(u8.subarray(p, p + len)); p += len; return s; };
    const rbin = (len) => { const b = u8.slice(p, p + len); p += len; return b; };
    const rarr = (len) => { const a = new Array(len); for (let i = 0; i < len; i++) a[i] = rv(); return a; };
    const rmap = (len) => {
      const o = Object.create(null);
      for (let i = 0; i < len; i++) { const k = rv(); o[k] = rv(); }
      return o;
    };
    function rv() {
      const b = ru8();
      if (b <= 0x7f) return b;
      if (b >= 0xe0) return b - 256;
      const hi4 = b & 0xf0;
      if (hi4 === 0x80) return rmap(b & 0x0f);
      if (hi4 === 0x90) return rarr(b & 0x0f);
      if ((b & 0xe0) === 0xa0) return rstr(b & 0x1f);
      switch (b) {
        case 0xc0: return null;
        case 0xc2: return false;
        case 0xc3: return true;
        case 0xc4: return rbin(ru8());
        case 0xc5: return rbin(ru16());
        case 0xc6: return rbin(ru32());
        case 0xca: return rf32();
        case 0xcb: return rf64();
        case 0xcc: return ru8();
        case 0xcd: return ru16();
        case 0xce: return ru32();
        case 0xcf: { const hi = ru32(), lo = ru32(); return hi * 0x100000000 + lo; }
        case 0xd0: return ri8();
        case 0xd1: return ri16();
        case 0xd2: return ri32();
        case 0xd3: { const hi = ri32(), lo = ru32(); return hi * 0x100000000 + lo; }
        case 0xd9: return rstr(ru8());
        case 0xda: return rstr(ru16());
        case 0xdb: return rstr(ru32());
        case 0xdc: return rarr(ru16());
        case 0xdd: return rarr(ru32());
        case 0xde: return rmap(ru16());
        case 0xdf: return rmap(ru32());
        default: throw new Error("Unknown msgpack byte: 0x" + b.toString(16));
      }
    }
    return rv();
  };
})();

// ═══════════ Fetch + decode ═══════════
async function fetchIconsStreamed() {
  showSkeletonGrid(FIRST_BATCH);
  try {
    const response = await fetch("data.msgpack.gz");
    if (!response.ok) throw new Error("Fetch failed: " + response.status);

    const buffer = await response.arrayBuffer();
    const decompressed = await decompressGzip(buffer);
    const data = msgpackDecode(decompressed);

    await processInChunks(data);
    readQueryParams();
    if (pendingOpenId) tryOpenPendingItem();
    else filterIcons();
  } catch (err) {
    console.error("fetchIconsStreamed error:", err);
    showErrorState(els.grid);
    if (els.pagination) els.pagination.style.display = "none";
  }
}

function processInChunks(data) {
  return new Promise(resolve => {
    let i = 0;
    function nextChunk() {
      const end = Math.min(i + PARSE_CHUNK, data.length);
      for (; i < end; i++) {
        const item = data[i];
        const id   = item.itemID || "";
        const rare = (item.Rare || "COMMON").toUpperCase();
        iconsData.push({
          itemId:      id || "Unknown ID",
          name:        item.name        || "Name Not Found",
          iconName:    item.icon        || "No Icon",
          tag:         (item.tag        || "").toLowerCase(),
          type:        (item.type       || "").toLowerCase(),
          rare,
          description: item.description || "No Description",
          imageUrl:    id ? `${CDN_URL}${id}.png` : `error/${rare}.png`,
          _search: [
            item.name||"", id, item.icon||"",
            item.description||"", item.tag||"", item.type||"", rare
          ].join(" ").toLowerCase()
        });
      }
      if (i >= FIRST_BATCH && isLoading) {
        isLoading    = false;
        filteredData = [...iconsData];
        renderIcons();
      }
      if (i < data.length) requestAnimationFrame(nextChunk);
      else resolve();
    }
    requestAnimationFrame(nextChunk);
  });
}

// ═══════════ Skeleton ═══════════
function showSkeletonGrid(count = ITEMS_PER_PAGE) {
  if (!els.grid) return;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const card = document.createElement("div");
    card.className = "icon-card skeleton";
    const inner = document.createElement("div");
    inner.className = "skeleton-img shimmer";
    card.appendChild(inner);
    frag.appendChild(card);
  }
  els.grid.innerHTML = "";
  els.grid.appendChild(frag);
  if (els.pagination) els.pagination.style.display = "none";
}

// ═══════════ Filter ═══════════
function filterIcons() {
  if (isLoading) return;
  const query        = (els.search?.value     || "").toLowerCase().trim();
  const selectedTag  = (els.tagFilter?.value  || "").toLowerCase();
  const selectedType = (els.typeFilter?.value || "").toLowerCase();
  const selectedRare = (els.rareFilter?.value || "").toUpperCase();

  filteredData = iconsData.filter(icon => {
    if (query        && !icon._search.includes(query)) return false;
    if (selectedTag  && icon.tag  !== selectedTag)     return false;
    if (selectedType && icon.type !== selectedType)    return false;
    if (selectedRare && icon.rare !== selectedRare)    return false;
    return true;
  });

  const totalPages = Math.ceil(filteredData.length / ITEMS_PER_PAGE) || 1;
  if (currentPage > totalPages) currentPage = 1;

  updateURL();
  renderIcons();
}

// ═══════════ Pending open ═══════════
function tryOpenPendingItem() {
  if (!pendingOpenId) return;
  const targetId = pendingOpenId;
  pendingOpenId = null;

  let item = iconsData.find(i => i.itemId === targetId);

  if (!item) {
    const up   = new URLSearchParams(location.search);
    const name = up.get("iname") || "";
    const icon = up.get("iicon") || "";
    const desc = up.get("idesc") || "";
    if (name || icon || desc) {
      item = {
        itemId:      targetId,
        name:        name || "Item #" + targetId,
        iconName:    icon || "",
        description: desc || "",
        imageUrl:    `${CDN_URL}${targetId}.png`,
        rare:        "COMMON"
      };
    }
  }

  if (!item) return;

  if (els.search) els.search.value = "";
  filteredData = [...iconsData];
  currentPage  = 1;
  history.replaceState(null, "", location.pathname);
  renderIcons();

  setTimeout(() => {
    openModal(item);
  }, 650);
}

// ═══════════ Render ═══════════
function renderIcons() {
  const start   = (currentPage - 1) * ITEMS_PER_PAGE;
  const visible = filteredData.slice(start, start + ITEMS_PER_PAGE);

  currentPageIds = visible.map(i => i.itemId);

  els.grid.querySelectorAll("img[data-src]").forEach(img => imgObserver.unobserve(img));

  if (!visible.length) {
    showErrorState(els.grid);
    if (els.pagination) els.pagination.style.display = "none";
    return;
  }

  if (els.pagination) els.pagination.style.display = "flex";

  const frag = document.createDocumentFragment();
  visible.forEach(icon => {
    const card = document.createElement("div");
    card.className = "icon-card";
    if (isDevMode && selectedItems.has(icon.itemId)) card.classList.add("dev-selected");

    const wrap = document.createElement("div");
    wrap.className = "img-wrap";

    const shimmer = document.createElement("div");
    shimmer.className = "img-shimmer shimmer";

    const img = document.createElement("img");
    img.alt          = icon.name;
    img.decoding     = "async";
    img.dataset.src  = icon.imageUrl;
    img.dataset.rare = icon.rare;
    img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

    imgObserver.observe(img);
    wrap.appendChild(shimmer);
    wrap.appendChild(img);
    card.appendChild(wrap);

    card.addEventListener("contextmenu", e => e.preventDefault());

    card.addEventListener("click", () => {
      if (isDevMode) {
        if (selectedItems.has(icon.itemId)) {
          selectedItems.delete(icon.itemId);
          card.classList.remove("dev-selected");
        } else {
          selectedItems.set(icon.itemId, icon);
          card.classList.add("dev-selected");
        }
        updateDevSelCount();
      } else {
        openModal(icon);
      }
    });

    frag.appendChild(card);
  });

  els.grid.innerHTML = "";
  els.grid.appendChild(frag);
  updatePagination();
}

// ═══════════ Pagination ═══════════
function updatePagination() {
  if (!els.pagination) return;
  const total = Math.ceil(filteredData.length / ITEMS_PER_PAGE);
  const frag  = document.createDocumentFragment();
  for (let i = 1; i <= total; i++) {
    const btn = document.createElement("button");
    btn.textContent = i;
    if (i === currentPage) btn.classList.add("active");
    btn.addEventListener("click", () => {
      currentPage = i;
      updateURL();
      renderIcons();
      window.scrollTo({ top: 130, behavior: "smooth" });
    });
    frag.appendChild(btn);
  }
  els.pagination.innerHTML = "";
  els.pagination.appendChild(frag);
}

// ═══════════ URL ═══════════
function updateURL() {
  const params = new URLSearchParams();
  const q = (els.search?.value     || "").toLowerCase().trim();
  const o = (els.tagFilter?.value  || "").toLowerCase();
  const t = (els.typeFilter?.value || "").toLowerCase();
  const r = (els.rareFilter?.value || "").toUpperCase();
  if (o)               params.set("o", o);
  if (currentPage > 1) params.set("p", currentPage);
  if (r)               params.set("r", r);
  if (t)               params.set("t", t);
  if (q)               params.set("q", q);
  history.replaceState(null, "", `${location.pathname}?${params}`);
}

function readQueryParams() {
  const p = new URLSearchParams(location.search);
  if (p.get("iid")) return;
  currentPage = parseInt(p.get("p")) || 1;
  const q = p.get("q") || "";
  if (els.search) els.search.value = q;
  setSelectValue(els.tagFilter,  p.get("o") || "");
  setSelectValue(els.typeFilter, p.get("t") || "");
  setSelectValue(els.rareFilter, p.get("r") || "", true);
}

function setSelectValue(select, value, upper = false) {
  if (!select || !value) return;
  const v = upper ? value.toUpperCase() : value.toLowerCase();
  for (const opt of select.options) {
    if ((upper ? opt.value.toUpperCase() : opt.value.toLowerCase()) === v) {
      select.value = opt.value; return;
    }
  }
  const opt = document.createElement("option");
  opt.value = upper ? v : value;
  opt.textContent = opt.value;
  select.appendChild(opt);
  select.value = opt.value;
}

// ═══════════ Modal ═══════════
function openModal(item) {
  if (!els.modal) return;
  const modalImg     = $("modalImage");
  const modalShimmer = $("modalShimmer");

  if (modalShimmer) modalShimmer.style.display = "block";
  modalImg.classList.add("loading");
  modalImg.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

  $("modalName").textContent        = item.name        || "No Name";
  $("modalItemId").textContent      = item.itemId      || "No ID";
  $("modalIconName").textContent    = item.iconName    || "No Icon Name";
  $("modalDescription").textContent = item.description || "No Description";

  els.modal.dataset.currentItemId = item.itemId;
  els.modal.dataset.currentImage  = item.imageUrl;

  els.modal.classList.add("open");

  const preload   = new Image();
  preload.onload  = () => {
    modalImg.src = item.imageUrl;
    modalImg.classList.remove("loading");
    if (modalShimmer) modalShimmer.style.display = "none";
  };
  preload.onerror = () => {
    modalImg.src = `error/${item.rare || "COMMON"}.png`;
    modalImg.classList.remove("loading");
    if (modalShimmer) modalShimmer.style.display = "none";
  };
  preload.src = item.imageUrl || `error/${item.rare || "COMMON"}.png`;
}

function closeModal() {
  if (els.modal) els.modal.classList.remove("open");
}

async function downloadModalIcon() {
  const itemId   = els.modal?.dataset.currentItemId;
  const imageUrl = els.modal?.dataset.currentImage;
  if (!itemId || !imageUrl) return;
  const btn  = $("modalDownloadBtn");
  const orig = btn.innerHTML;
  btn.innerHTML = "…";
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) throw new Error("fetch failed");
    const blob = await res.blob();
    triggerDownload(blob, `${itemId}.png`);
    btn.innerHTML = "✓ Saved";
    setTimeout(() => { btn.innerHTML = orig; }, 1500);
  } catch (e) {
    btn.innerHTML = "Failed";
    setTimeout(() => { btn.innerHTML = orig; }, 1500);
  }
}

// ═══════════ Error state ═══════════
function showErrorState(grid) {
  const year = new Date().getFullYear();
  grid.innerHTML = `
    <div class="no-items">
      <div class="no-items-icon">✕</div>
      <h2>No Items Found</h2>
      <p class="sub">Nothing matches your search or filter.</p>
      <div class="footer">© LAG FF ${year} · Craftland Edition</div>
    </div>`;
}

// ═══════════ Loading bar ═══════════
function updateLoadBar(fraction) {
  const bar     = $("loadingBar");
  const percent = $("loadingPercentage");
  if (bar)     bar.style.width     = Math.floor(fraction * 100) + "%";
  if (percent) percent.textContent = Math.floor(fraction * 100) + "%";
}

function startLoadingAnimation() {
  const overlay   = $("loadingOverlay");
  const header    = $("header");
  const container = $("container");
  const spinner   = $("loadingSpinner");
  if (!overlay) return;

  let progress  = 0;
  let completed = false;

  function tick() {
    if (!completed) {
      if (progress < 30) progress += 0.8;
      else if (progress < 60) progress += 0.4;
      else if (progress < 85) progress += 0.15;
      else if (progress < 95) progress += 0.05;
    } else {
      progress += 2;
    }
    if (progress > 100) progress = 100;
    updateLoadBar(progress / 100);
    if (progress < 100) requestAnimationFrame(tick);
    else {
      overlay.style.display = "none";
      if (header) header.style.display = "block";
      if (container) container.style.display = "block";
      if (spinner) spinner.style.display = "none";
    }
  }
  requestAnimationFrame(tick);
  function waitAndHide() {
    const hasCards = els.grid?.querySelector(".icon-card:not(.skeleton)");
    if (hasCards) completed = true;
    else requestAnimationFrame(waitAndHide);
  }
  requestAnimationFrame(waitAndHide);
}
