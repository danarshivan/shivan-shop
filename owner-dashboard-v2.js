/* Phase 2 Owner Dashboard. The existing dashboard remains the default; this
   module is only entered after the server-side Phase 1 feature flag is on. */
var ownerV2FeatureEnabled = false;
(function () {
  "use strict";
  const state = { role: "", permissions: [], branches: [], selectedBranchId: "", tab: "home", page: "", bootstrap: null, products: [], inventory: null, review: null, alerts: null, activity: null, transfers: null, sales: null, variant: null, selectedSaleBranchId: "", saving: false };
  let cameraStream = null, cameraGeneration = 0, cameraTimer = 0, cameraBusy = false, torchOn = false;
  const branchName = id => id === "shop1" ? "Shivan Shop 1" : id === "shop2" ? "Shivan Shop 2" : "";
  const text = (en, ku = en, ar = en) => ownerDashboardText(en, ku, ar);
  const safe = value => escapeHtml(String(value ?? ""));
  const can = permission => state.role === "owner" || state.permissions.includes(permission);
  const isMainOwner = () => state.role === "owner";
  const selectedBranch = () => state.selectedBranchId || "";
  const queryBranch = required => selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : required ? "" : "";
  const api = (path, options) => cloudRequest(`/api/owner-dashboard/v2/${path}`, options);
  const id = () => crypto.randomUUID();
  const branchSelector = () => state.role === "owner"
    ? `<label class="owner-v2-store-picker"><span>${safe(text("Current store"))}</span><select aria-label="${safe(text("Choose a store"))}" onchange="ownerV2SetBranch(this.value)"><option value="">${safe(text("Choose a store"))}</option>${state.branches.map(branch => `<option value="${safe(branch.id)}" ${selectedBranch() === branch.id ? "selected" : ""}>${safe(branch.name)}</option>`).join("")}</select></label>`
    : `<span class="owner-v2-assignment">${safe(branchName(state.selectedBranchId))}</span>`;

  function launchMarkup() {
    return `<section class="owner-v2-launcher" id="ownerV2Launcher"><div><span class="owner-v2-kicker">${safe(text("PHASE 2 · FEATURE FLAGGED"))}</span><h3>${safe(text("New Owner Dashboard"))}</h3><p>${safe(text("Branch inventory, secure Scan & Sell, alerts, and owner tools."))}</p></div><button type="button" onclick="openOwnerDashboardPhase2()">${safe(text("Open new dashboard"))} <span aria-hidden="true">›</span></button></section>`;
  }

  function syncLauncher() {
    const host = document.querySelector("#ownerDashboardPage .owner-dashboard-command-center");
    if (!host) return;
    host.querySelector("#ownerV2Launcher")?.remove();
    if (ownerV2FeatureEnabled) host.insertAdjacentHTML("afterbegin", launchMarkup());
  }

  async function refreshFlag() {
    if (!isOwner() && !isStaffSession()) { ownerV2FeatureEnabled = false; return false; }
    try {
      const result = await api("flag");
      ownerV2FeatureEnabled = result?.enabled === true;
      if (ownerPanel === "dashboard") syncLauncher();
      if (ownerPanel === "phase2" && !ownerV2FeatureEnabled) renderOwnerPanel("dashboard", { replaceHistory: true });
      return ownerV2FeatureEnabled;
    } catch { ownerV2FeatureEnabled = false; return false; }
  }

  async function openDashboard() {
    if (!isOwner() && !isStaffSession()) return false;
    try {
      const result = await api("flag");
      ownerV2FeatureEnabled = result?.enabled === true;
      if (!ownerV2FeatureEnabled) { showToast(text("The new dashboard feature is not enabled.")); return false; }
      return renderOwnerPanel("phase2");
    } catch (error) { showToast(error.message || text("The new dashboard could not be opened.")); return false; }
  }

  function renderDashboard(box) {
    stopCamera();
    state.tab = "home"; state.page = ""; state.variant = null; state.saving = false;
    box.innerHTML = `<section class="owner-v2-root" aria-label="${safe(text("New Owner Dashboard"))}">
      <header class="owner-v2-header"><button type="button" class="owner-v2-back" onclick="ownerNavigateBack()" aria-label="${safe(text("Back"))}">‹</button><div class="owner-v2-brand"><strong>SHIVAN SHOP</strong><small>${safe(text("Owner Dashboard"))}</small></div>${branchSelector()}</header>
      <main class="owner-v2-content" id="ownerV2Content" aria-live="polite"><p class="owner-v2-loading">${safe(text("Loading secure store data…"))}</p></main>
      <nav class="owner-v2-bottom-nav" aria-label="${safe(text("Owner navigation"))}"><button data-v2-tab="home" onclick="ownerV2SetTab('home')"><span aria-hidden="true">⌂</span><small>${safe(text("Home"))}</small></button><button data-v2-tab="scan" onclick="ownerV2SetTab('scan')"><span aria-hidden="true">⌗</span><small>${safe(text("Scan"))}</small></button><button data-v2-tab="alerts" onclick="ownerV2SetTab('alerts')"><span aria-hidden="true">◉</span><small>${safe(text("Alerts"))}</small></button><button data-v2-tab="profile" onclick="ownerV2SetTab('profile')"><span aria-hidden="true">♙</span><small>${safe(text("Profile"))}</small></button></nav>
    </section>`;
    api("bootstrap").then(result => {
      if (ownerPanel !== "phase2" || !box.isConnected) return;
      state.bootstrap = result; state.role = result.role; state.permissions = result.permissions || []; state.branches = result.branches || [];
      state.selectedBranchId = result.selectedBranchId || "";
      const picker = box.querySelector(".owner-v2-header");
      if (picker) picker.querySelector(".owner-v2-store-picker, .owner-v2-assignment")?.replaceWith(document.createRange().createContextualFragment(branchSelector()));
      renderPage();
    }).catch(error => {
      if (ownerPanel === "phase2" && box.isConnected) box.querySelector("#ownerV2Content").innerHTML = `<div class="owner-v2-empty"><strong>${safe(text("Dashboard unavailable"))}</strong><p>${safe(error.message || text("Refresh and try again."))}</p><button class="owner-v2-secondary" onclick="ownerV2Refresh()">${safe(text("Retry"))}</button></div>`;
    });
  }

  function renderPage() {
    const content = document.getElementById("ownerV2Content");
    if (!content) return;
    document.querySelectorAll(".owner-v2-bottom-nav [data-v2-tab]").forEach(button => {
      const active = button.dataset.v2Tab === state.tab;
      button.classList.toggle("active", active); if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    });
    if (state.page === "inventory") return renderInventory(content);
    if (state.page === "review") return renderReview(content);
    if (state.page === "transfers") return renderTransfers(content);
    if (state.page === "history") return renderHistory(content);
    if (state.page === "products") return renderProducts(content);
    if (state.page === "sales") return renderSales(content);
    if (state.tab === "scan") return renderScan(content);
    if (state.tab === "alerts") return renderAlerts(content);
    if (state.tab === "profile") return renderProfile(content);
    return renderHome(content);
  }

  function setTab(tab) {
    if (!["home", "scan", "alerts", "profile"].includes(tab)) return false;
    state.page = ""; state.tab = tab; state.variant = null;
    if (tab === "scan") {
      if (!can("inventory")) { renderPage(); return false; }
      let permission;
      try { permission = navigator.mediaDevices?.getUserMedia ? navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 960 }, height: { ideal: 720 } }, audio: false }) : Promise.reject(new Error(text("Camera access requires HTTPS or a localhost preview."))); }
      catch (error) { permission = Promise.reject(error); }
      renderPage(); startCamera(permission); return true;
    }
    stopCamera(); renderPage();
    if (tab === "alerts") loadAlerts();
    return true;
  }

  function setBranch(branchId) {
    if (state.role === "employee") return false;
    if (branchId && !state.branches.some(branch => branch.id === branchId)) return false;
    state.selectedBranchId = branchId; state.inventory = null; state.activity = null; state.alerts = null; renderPage();
    if (state.page === "inventory") loadInventory();
    else if (state.page === "history") loadActivity();
    else if (state.tab === "alerts") loadAlerts();
    return true;
  }

  function navigate(page) {
    stopCamera(); state.page = page; renderPage();
    if (page === "inventory") loadInventory();
    else if (page === "review") loadReview();
    else if (page === "transfers") { loadProducts().then(loadTransfers); }
    else if (page === "history") loadActivity();
    else if (page === "products") loadProducts();
    else if (page === "sales") loadSales();
  }

  function homeMarkup() {
    const count = Number(state.bootstrap?.productCount) || 0;
    const review = Number(state.bootstrap?.reviewCount) || 0;
    return `<section class="owner-v2-welcome"><span class="owner-v2-kicker">${safe(text("SHIVAN SHOP · OWNER"))}</span><h2>${safe(text("Your stores, clearly managed."))}</h2><p>${safe(text("One shared catalog. Confirmed stock tracked separately by store."))}</p></section>
      <section class="owner-v2-stats"><article><strong>${count}</strong><small>${safe(text("Shared products"))}</small></article><article><strong>${review}</strong><small>${safe(text("Quantities needing review"))}</small></article></section>
      ${can("inventory") ? `<button class="owner-v2-scan-primary" onclick="ownerV2SetTab('scan')"><span aria-hidden="true">⌗</span><span><strong>${safe(text("Scan & Sell"))}</strong><small>${safe(text("Start a branch sale"))}</small></span><b aria-hidden="true">›</b></button>` : ""}
      <div class="owner-v2-section-title"><h3>${safe(text("Select a store"))}</h3><span>${state.role === "employee" ? safe(text("Assigned access")) : safe(text("Branch inventory"))}</span></div>
      <section class="owner-v2-branch-cards">${state.branches.map(branch => `<button type="button" class="owner-v2-branch-card ${selectedBranch() === branch.id ? "selected" : ""}" onclick="ownerV2SetBranch('${safe(branch.id)}')"><span class="owner-v2-store-icon" aria-hidden="true">▣</span><strong>${safe(branch.name)}</strong><small>${selectedBranch() === branch.id ? safe(text("Selected store")) : safe(text("Select this store"))}</small><span aria-hidden="true">›</span></button>`).join("")}</section>
      <div class="owner-v2-section-title"><h3>${safe(text("Management"))}</h3><span>${safe(text("Permission-based tools"))}</span></div>
      <section class="owner-v2-action-grid">${can("products") || isMainOwner() ? `<button onclick="ownerV2Navigate('products')"><span>◇</span><strong>${safe(text("Products"))}</strong><small>${safe(text("Shared IDs and catalog"))}</small></button><button onclick="ownerV2OpenLegacy('categories')"><span>▤</span><strong>${safe(text("Categories"))}</strong><small>${safe(text("Images, order, visibility"))}</small></button>` : ""}${can("inventory") ? `<button onclick="ownerV2Navigate('inventory')"><span>▦</span><strong>${safe(text("Branch inventory"))}</strong><small>${safe(text("Stock, alerts, history"))}</small></button><button onclick="ownerV2Navigate('history')"><span>◷</span><strong>${safe(text("Stock history"))}</strong><small>${safe(text("Audited changes"))}</small></button>` : ""}${isMainOwner() ? `<button onclick="ownerV2Navigate('review')"><span>✓</span><strong>${safe(text("Review inventory"))}</strong><small>${review} ${safe(text("rows need explicit review"))}</small></button>${can("inventory") ? `<button onclick="ownerV2Navigate('transfers')"><span>⇄</span><strong>${safe(text("Stock transfers"))}</strong><small>${safe(text("Secure branch transfer"))}</small></button>` : ""}<button onclick="ownerV2OpenLegacy('settings-staff-accounts')"><span>♙</span><strong>${safe(text("Employee access"))}</strong><small>${safe(text("Accounts and permissions"))}</small></button>` : ""}</section>
      ${can("reports") ? `<button class="owner-v2-wide-action" onclick="ownerV2Navigate('sales')">${safe(text("In-store sales report"))} <span aria-hidden="true">›</span></button>` : ""}`;
  }

  function renderHome(content) { content.innerHTML = homeMarkup(); }

  async function loadProducts() {
    const path = `products${selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : ""}`;
    try { const result = await api(path); state.products = result.products || []; if (state.page === "products" || state.page === "transfers") renderPage(); return state.products; }
    catch (error) { showToast(error.message || text("Products could not be loaded.")); state.products = []; return []; }
  }

  function renderProducts(content) {
    content.innerHTML = `<div class="owner-v2-page-heading"><button onclick="ownerV2Navigate('')" aria-label="${safe(text("Back"))}">‹</button><div><h2>${safe(text("Products"))}</h2><p>${safe(text("One shared product record across both stores."))}</p></div></div><div class="owner-v2-inline-actions">${can("products") || isMainOwner() ? `<button class="owner-v2-primary" onclick="ownerV2OpenLegacy('products')">${safe(text("Manage products"))}</button>` : ""}<button class="owner-v2-secondary" onclick="ownerV2OpenLegacy('categories')">${safe(text("Manage categories"))}</button></div><div class="owner-v2-product-list">${state.products.length ? state.products.map(product => `<article class="owner-v2-product-row"><img src="${safe(safeImageUrl(product.image || product.images?.[0] || ""))}" alt="" loading="lazy"><div><strong>${safe(product.name)}</strong><small>${safe(text("Shared product ID"))}: ${safe(product.id)}</small><small>${safe(text("Store assignment"))}: ${safe(product.storeAvailability === "unspecified" ? text("Unspecified") : product.storeAvailability === "both" ? text("Both stores") : branchName(product.storeAvailability))} · ${Number(product.variants?.length) || 0} ${safe(text("variants"))}</small></div><button type="button" onclick="ownerV2EditProduct(this)" data-product-id="${safe(product.id)}" aria-label="${safe(text("Edit product"))}">›</button></article>`).join("") : `<div class="owner-v2-empty">${safe(text("No products are available for this store."))}</div>`}</div>`;
  }

  function renderInventory(content) {
    if (!selectedBranch()) { content.innerHTML = `<div class="owner-v2-page-heading"><h2>${safe(text("Branch inventory"))}</h2></div><div class="owner-v2-empty">${safe(text("Choose a store above to view its inventory."))}</div>`; return; }
    const items = state.inventory?.items || [];
    content.innerHTML = `<div class="owner-v2-page-heading"><button onclick="ownerV2Navigate('')">‹</button><div><h2>${safe(text("Branch inventory"))}</h2><p>${safe(branchName(selectedBranch()))} · ${Number(state.inventory?.needsReview) || 0} ${safe(text("need review"))}</p></div><button class="owner-v2-icon-button" onclick="ownerV2Navigate('history')" aria-label="${safe(text("Stock history"))}">◷</button></div><div class="owner-v2-inline-actions"><button class="owner-v2-secondary" onclick="ownerV2Navigate('review')">${safe(text("Review quantities"))}</button><button class="owner-v2-secondary" onclick="ownerV2Navigate('history')">${safe(text("Stock history"))}</button></div><div class="owner-v2-inventory-list">${items.length ? items.map(item => `<article class="owner-v2-inventory-row" data-product-id="${safe(item.productId)}" data-qr="${safe(item.qrId)}"><div class="owner-v2-inventory-main"><img src="${safe(safeImageUrl(item.image))}" alt="" loading="lazy"><div><strong>${safe(item.productName)}</strong><small>${safe(item.size || text("One size"))} · ${safe(item.color || text("Color unspecified"))}</small><span class="${item.inventoryStatus === "confirmed" ? "confirmed" : "needs-review"}">${item.inventoryStatus === "confirmed" ? `${safe(text("Confirmed stock"))}: ${Number(item.quantity)}` : safe(text("Needs owner review · quantity unknown"))}</span></div></div>${item.inventoryStatus === "confirmed" ? `<div class="owner-v2-adjust-row"><input class="owner-v2-adjust-quantity" type="number" min="1" max="999999" step="1" inputmode="numeric" placeholder="${safe(text("Qty"))}" aria-label="${safe(text("Adjustment quantity"))}"><button onclick="ownerV2AdjustInventory(this,1)">+ ${safe(text("Add"))}</button><button class="remove" onclick="ownerV2AdjustInventory(this,-1)">− ${safe(text("Remove"))}</button></div>` : `<small class="owner-v2-muted">${safe(text("Exact stock stays unknown until reviewed."))}</small>`}</article>`).join("") : `<div class="owner-v2-empty">${safe(text("No branch variants are available."))}</div>`}</div>`;
    if (!state.inventory) { content.querySelector(".owner-v2-inventory-list").innerHTML = `<div class="owner-v2-loading">${safe(text("Loading branch inventory…"))}</div>`; }
  }

  async function loadInventory() {
    if (!selectedBranch()) return;
    try { state.inventory = await api(`inventory?branchId=${encodeURIComponent(selectedBranch())}`); if (state.page === "inventory") renderPage(); }
    catch (error) { showToast(error.message || text("Branch inventory could not be loaded.")); state.inventory = { items: [], needsReview: 0 }; if (state.page === "inventory") renderPage(); }
  }

  async function adjustInventory(button, direction) {
    const row = button.closest("[data-product-id][data-qr]"); const input = row?.querySelector(".owner-v2-adjust-quantity");
    const quantity = Number(input?.value); const branchId = selectedBranch();
    if (!row || !branchId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999999) { showToast(text("Enter a whole adjustment quantity greater than zero.")); input?.focus(); return false; }
    button.disabled = true;
    try {
      await api("inventory/adjust", { method: "POST", body: JSON.stringify({ branchId, productId: row.dataset.productId, qrId: row.dataset.qr, delta: quantity * direction, requestId: id() }) });
      state.inventory = null; await loadInventory(); showToast(text("Branch stock updated and recorded.")); return true;
    } catch (error) { showToast(error.message || text("Stock adjustment could not be confirmed.")); button.disabled = false; return false; }
  }

  async function loadReview() {
    if (!isMainOwner()) return;
    try { state.review = await api("review"); if (state.page === "review") renderPage(); }
    catch (error) { showToast(error.message || text("Inventory review could not be loaded.")); state.review = { items: [], needsReview: 0 }; if (state.page === "review") renderPage(); }
  }

  function renderReview(content) {
    if (!isMainOwner()) { content.innerHTML = `<div class="owner-v2-empty">${safe(text("Only the Main Owner can review inventory."))}</div>`; return; }
    const unreviewed = (state.review?.items || []).filter(item => item.inventoryStatus !== "confirmed");
    content.innerHTML = `<div class="owner-v2-page-heading"><button onclick="ownerV2Navigate('')">‹</button><div><h2>${safe(text("Inventory review"))}</h2><p>${Number(state.review?.needsReview ?? state.bootstrap?.reviewCount) || 0} ${safe(text("rows need an explicit quantity"))}</p></div></div><p class="owner-v2-review-note">${safe(text("Unknown quantities are left blank. Enter a measured count for each product variant and store; nothing is inferred from shared stock."))}</p><div class="owner-v2-review-list">${state.review ? unreviewed.map(item => `<article class="owner-v2-review-row" data-product-id="${safe(item.productId)}" data-qr="${safe(item.qrId)}" data-branch-id="${safe(item.branchId)}" data-updated-at="${safe(item.updatedAt)}"><img src="${safe(safeImageUrl(item.image))}" alt="" loading="lazy"><div class="owner-v2-review-copy"><strong>${safe(item.productName)}</strong><small>${safe(branchName(item.branchId))} · ${safe(item.size || text("One size"))} · ${safe(item.color || text("Color unspecified"))}</small><span>${safe(text("Unconfirmed · enter an actual count"))}</span></div><label><span>${safe(text("Quantity"))}</span><input type="number" min="0" max="1000000" step="1" inputmode="numeric" placeholder="—" aria-label="${safe(text("Measured branch quantity"))}"></label><button class="owner-v2-primary" onclick="ownerV2SaveReview(this)">${safe(text("Confirm"))}</button></article>`).join("") : `<div class="owner-v2-loading">${safe(text("Loading all branch variants…"))}</div>`}${state.review && !unreviewed.length ? `<div class="owner-v2-empty">${safe(text("All branch quantities have been reviewed."))}</div>` : ""}</div>`;
  }

  async function saveReview(button) {
    const row = button.closest("[data-product-id][data-qr][data-branch-id]"); const input = row?.querySelector("input");
    if (!row || !input || String(input.value).trim() === "") { showToast(text("Enter the measured quantity. Blank does not mean zero.")); input?.focus(); return false; }
    const quantity = Number(input.value);
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1000000) { showToast(text("Enter a whole quantity from 0 to 1,000,000.")); return false; }
    button.disabled = true;
    try {
      await api("review", { method: "PUT", body: JSON.stringify({ productId: row.dataset.productId, qrId: row.dataset.qr, branchId: row.dataset.branchId, quantity, expectedUpdatedAt: row.dataset.updatedAt || "", requestId: id() }) });
      state.review = null; state.bootstrap = { ...state.bootstrap, reviewCount: Math.max(0, Number(state.bootstrap?.reviewCount || 0) - 1) }; await loadReview(); showToast(text("Measured quantity saved.")); return true;
    } catch (error) { showToast(error.message || text("The inventory review could not be saved.")); button.disabled = false; return false; }
  }

  async function loadAlerts() {
    if (!can("notifications")) { state.alerts = { alerts: [] }; renderPage(); return; }
    try { state.alerts = await api(`alerts${selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : ""}`); renderPage(); }
    catch (error) { state.alerts = { alerts: [], error: error.message }; renderPage(); }
  }

  function renderAlerts(content) {
    if (!can("notifications")) { content.innerHTML = `<div class="owner-v2-page-heading"><h2>${safe(text("Alerts"))}</h2></div><div class="owner-v2-empty">${safe(text("Notifications permission is required to view store alerts."))}</div>`; return; }
    const alerts = state.alerts?.alerts || [];
    const thresholds = state.alerts?.thresholdByBranch || {};
    content.innerHTML = `<div class="owner-v2-page-heading"><div><h2>${safe(text("Store alerts"))}</h2><p>${alerts.length} ${safe(text("confirmed low-stock variants"))}</p></div><button class="owner-v2-icon-button" onclick="ownerV2RefreshAlerts()">↻</button></div>${isMainOwner() ? `<section class="owner-v2-thresholds"><strong>${safe(text("Low-stock alert thresholds"))}</strong>${state.branches.map(branch => `<label>${safe(branch.name)}<input type="number" min="0" max="1000000" step="1" value="${Number(thresholds[branch.id] ?? 5)}" data-threshold-branch="${safe(branch.id)}"><button onclick="ownerV2SaveThreshold(this)">${safe(text("Save"))}</button></label>`).join("")}</section>` : ""}<div class="owner-v2-alert-list">${alerts.map(item => `<article class="owner-v2-alert-row"><span class="${item.status === "out_of_stock" ? "critical" : "warning"}">${item.status === "out_of_stock" ? "!" : "◷"}</span><div><strong>${safe(item.productName)}</strong><small>${safe(branchName(item.branchId))} · ${safe(item.size || "—")} · ${safe(item.color || "—")}</small></div><b>${item.quantity == null ? safe(text("Low stock")) : `${Number(item.quantity)} ${safe(text("left"))}`}</b></article>`).join("")}${state.alerts?.error ? `<p class="owner-v2-error">${safe(state.alerts.error)}</p>` : ""}${state.alerts && !alerts.length ? `<div class="owner-v2-empty">${safe(text("No confirmed low-stock alerts."))}</div>` : ""}</div>`;
  }

  async function saveThreshold(button) {
    if (!isMainOwner()) return false;
    const label = button.closest("label"), input = label?.querySelector("input"), threshold = Number(input?.value), branchId = input?.dataset.thresholdBranch;
    if (!Number.isSafeInteger(threshold) || threshold < 0 || threshold > 1000000) { showToast(text("Enter a valid whole threshold.")); return false; }
    button.disabled = true;
    try { await api("threshold", { method: "PUT", body: JSON.stringify({ branchId, threshold }) }); await loadAlerts(); showToast(text("Alert threshold saved.")); return true; }
    catch (error) { showToast(error.message || text("Threshold was not saved.")); button.disabled = false; return false; }
  }

  function renderProfile(content) {
    const account = cloudAccount || {};
    const actions = `${can("products") || isMainOwner() ? `<button onclick="ownerV2Navigate('products')">${safe(text("Products"))}<span>›</span></button><button onclick="ownerV2OpenLegacy('categories')">${safe(text("Categories"))}<span>›</span></button>` : ""}${can("inventory") ? `<button onclick="ownerV2Navigate('inventory')">${safe(text("Branch inventory"))}<span>›</span></button><button onclick="ownerV2Navigate('history')">${safe(text("Stock history"))}<span>›</span></button>` : ""}${isMainOwner() ? `<button onclick="ownerV2Navigate('review')">${safe(text("Inventory review"))}<span>›</span></button>${can("inventory") ? `<button onclick="ownerV2Navigate('transfers')">${safe(text("Stock transfers"))}<span>›</span></button>` : ""}<button onclick="ownerV2OpenLegacy('settings-staff-accounts')">${safe(text("Employee accounts & permissions"))}<span>›</span></button>` : ""}${can("reports") ? `<button onclick="ownerV2Navigate('sales')">${safe(text("In-store sales report"))}<span>›</span></button>` : ""}<button class="logout" onclick="ownerV2Logout()">${safe(text("Log out"))}<span>↗</span></button>`;
    content.innerHTML = `<section class="owner-v2-profile-card"><span class="owner-v2-profile-icon">♙</span><div><h2>${safe(text("Owner profile"))}</h2><p>${safe(account.name || account.identifier || text("Authorized account"))}</p><small>${state.role === "owner" ? safe(text("Main Owner · access to both stores")) : safe(branchName(state.selectedBranchId))}</small></div></section><section class="owner-v2-profile-menu">${actions}</section>`;
  }

  async function renderTransfers(content) {
    if (!isMainOwner()) { content.innerHTML = `<div class="owner-v2-empty">${safe(text("Only the Main Owner can transfer stock."))}</div>`; return; }
    const all = state.products || [];
    const choices = all.filter(product => product.storeAvailability === "both").flatMap(product => (product.variants || []).map(variant => ({ value: `${product.id}::${variant.qrId}`, label: `${product.name} · ${variant.size || text("One size")} · ${variant.color || text("Color unspecified")}` })));
    content.innerHTML = `<div class="owner-v2-page-heading"><button onclick="ownerV2Navigate('')">‹</button><div><h2>${safe(text("Stock transfers"))}</h2><p>${safe(text("Move confirmed stock between stores."))}</p></div></div>${selectedBranch() ? `<form class="owner-v2-transfer-form" onsubmit="ownerV2SubmitTransfer(event)"><label>${safe(text("From"))}<select name="fromBranch" required><option value="${safe(selectedBranch())}">${safe(branchName(selectedBranch()))}</option></select></label><label>${safe(text("To"))}<select name="toBranch" required><option value="${safe(selectedBranch() === "shop1" ? "shop2" : "shop1")}">${safe(branchName(selectedBranch() === "shop1" ? "shop2" : "shop1"))}</option></select></label><label>${safe(text("Product variant"))}<select name="variant" required><option value="">${safe(text("Choose a product"))}</option>${choices.map(option => `<option value="${safe(option.value)}">${safe(option.label)}</option>`).join("")}</select></label><label>${safe(text("Quantity"))}<input name="quantity" type="number" min="1" max="1000000" step="1" required></label><button class="owner-v2-primary" type="submit" ${choices.length ? "" : "disabled"}>${safe(text("Confirm transfer"))}</button><p class="owner-v2-muted">${safe(text("Both store quantities must already be explicitly confirmed. Product assignment must include both stores."))}</p></form>` : `<div class="owner-v2-empty">${safe(text("Choose the source store above first."))}</div>`}<section class="owner-v2-transfer-history"><h3>${safe(text("Recent transfers"))}</h3>${(state.transfers || []).map(item => `<article><strong>${safe(item.product_id)} · ${safe(item.variant_qr_id)}</strong><small>${safe(branchName(item.from_branch_id))} → ${safe(branchName(item.to_branch_id))} · ${Number(item.quantity)} · ${safe(new Date(item.created_at).toLocaleString())}</small></article>`).join("")}${state.transfers && !state.transfers.length ? `<p>${safe(text("No stock transfers recorded."))}</p>` : ""}</section>`;
  }

  async function loadTransfers() {
    try { const result = await api(`transfers${selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : ""}`); state.transfers = result.transfers || []; if (state.page === "transfers") renderPage(); }
    catch (error) { showToast(error.message || text("Transfer history could not be loaded.")); state.transfers = []; if (state.page === "transfers") renderPage(); }
  }

  async function submitTransfer(event) {
    event.preventDefault();
    if (!isMainOwner()) return false;
    const form = event.currentTarget, data = new FormData(form), [productId, qrId] = String(data.get("variant") || "").split("::"), quantity = Number(data.get("quantity"));
    const body = { productId, qrId, fromBranchId: data.get("fromBranch"), toBranchId: data.get("toBranch"), quantity, operationId: id() };
    if (!productId || !qrId || !Number.isSafeInteger(quantity) || quantity < 1) { showToast(text("Choose a valid product variant and quantity.")); return false; }
    if (!window.confirm(text("Confirm this stock transfer? Both branch quantities will be updated together."))) return false;
    const button = form.querySelector("button[type=submit]"); button.disabled = true;
    try { await api("transfers", { method: "POST", body: JSON.stringify(body) }); state.transfers = null; await loadTransfers(); if (state.inventory) state.inventory = null; showToast(text("Stock transfer recorded securely.")); return true; }
    catch (error) { showToast(error.message || text("Transfer was not completed.")); button.disabled = false; return false; }
  }

  async function loadActivity() {
    if (!can("inventory") && !can("reports")) return;
    try { const result = await api(`activity${selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : ""}`); state.activity = result.events || []; if (state.page === "history") renderPage(); }
    catch (error) { showToast(error.message || text("Stock history could not be loaded.")); state.activity = []; if (state.page === "history") renderPage(); }
  }

  function renderHistory(content) {
    const events = state.activity || [];
    content.innerHTML = `<div class="owner-v2-page-heading"><button onclick="ownerV2Navigate('inventory')">‹</button><div><h2>${safe(text("Stock history"))}</h2><p>${safe(text("Audited changes by store and account."))}</p></div></div><div class="owner-v2-history-list">${events.map(item => `<article><span class="owner-v2-history-mark">◷</span><div><strong>${safe(item.action.replaceAll("_", " "))}</strong><small>${safe(item.actorName)} · ${safe(item.actorRole)} · ${safe(branchName(item.branchId))}</small><small>${safe(item.productId || "")} · ${safe(item.qrId || "")}</small></div><b>${item.quantityDelta == null ? "—" : `${Number(item.quantityDelta) > 0 ? "+" : ""}${Number(item.quantityDelta)}`}</b><time>${safe(new Date(item.createdAt).toLocaleString())}</time></article>`).join("")}${state.activity && !events.length ? `<div class="owner-v2-empty">${safe(text("No stock history is recorded for this store."))}</div>` : ""}${state.activity === null ? `<div class="owner-v2-loading">${safe(text("Loading audit history…"))}</div>` : ""}</div>`;
  }

  async function loadSales() {
    if (!can("reports")) return;
    try { state.sales = await api(`sales${selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : ""}`); if (state.page === "sales") renderPage(); }
    catch (error) { showToast(error.message || text("In-store sales report could not be loaded.")); state.sales = { sales: [], summary: {} }; if (state.page === "sales") renderPage(); }
  }

  function renderSales(content) {
    const result = state.sales;
    content.innerHTML = `<div class="owner-v2-page-heading"><button onclick="ownerV2Navigate('')">‹</button><div><h2>${safe(text("In-store sales"))}</h2><p>${safe(text("Separate from online orders."))}</p></div></div>${result ? `<div class="owner-v2-stats"><article><strong>${Number(result.summary?.sales) || 0}</strong><small>${safe(text("Sales"))}</small></article><article><strong>${Number(result.summary?.units) || 0}</strong><small>${safe(text("Units"))}</small></article><article><strong>${safe(formatPrice(Number(result.summary?.revenue) || 0))}</strong><small>${safe(text("Revenue"))}</small></article></div>` : `<p class="owner-v2-loading">${safe(text("Loading in-store sales…"))}</p>`}<div class="owner-v2-sales-list">${(result?.sales || []).map(sale => `<article><img src="${safe(safeImageUrl(sale.image))}" alt="" loading="lazy"><div><strong>${safe(sale.productName)}</strong><small>${safe(branchName(sale.branchId))} · ${safe(sale.size || "—")} · ${safe(sale.color || "—")} · Qty ${Number(sale.quantity)}</small><small>${safe(new Date(sale.createdAt).toLocaleString())}</small></div><b>${safe(formatPrice(Number(sale.total) || 0))}</b></article>`).join("")}${result && !result.sales?.length ? `<div class="owner-v2-empty">${safe(text("No in-store sales have been recorded."))}</div>` : ""}</div>`;
  }

  function renderScan(content) {
    if (!can("inventory")) { content.innerHTML = `<div class="owner-v2-page-heading"><h2>${safe(text("Scan & Sell"))}</h2></div><div class="owner-v2-empty">${safe(text("Inventory permission is required to use the scanner."))}</div>`; return; }
    const variant = state.variant;
    content.innerHTML = `<div class="owner-v2-page-heading"><div><span class="owner-v2-kicker">${safe(text("POINT OF SALE"))}</span><h2>${safe(text("Scan & Sell"))}</h2><p>${safe(text("In-store sales are recorded separately from online orders."))}</p></div><button class="owner-v2-icon-button" onclick="ownerV2SetTab('home')" aria-label="${safe(text("Close scanner"))}">×</button></div><section class="owner-v2-scanner" id="ownerV2Scanner"><video id="ownerV2Video" playsinline muted autoplay></video><div class="owner-v2-scan-frame" aria-hidden="true"><i></i></div><p id="ownerV2ScanStatus" role="status" aria-live="polite">${safe(text("Opening rear camera…"))}</p><button id="ownerV2RetryScan" class="owner-v2-secondary" onclick="ownerV2SetTab('scan')" hidden>${safe(text("Scan again"))}</button><button id="ownerV2Torch" class="owner-v2-torch" onclick="ownerV2ToggleTorch()" aria-label="${safe(text("Flashlight"))}" disabled>⚡</button><canvas id="ownerV2Canvas" hidden></canvas></section>${variant ? saleMarkup(variant) : `<p class="owner-v2-scan-hint">${safe(text("Center one Shivan Shop product QR code in the frame."))}</p>`}`;
  }

  function saleMarkup(data) {
    const variant = data.variant; const branchKeys = Object.keys(data.branches || {});
    const assigned = data.assignedTo;
    const availableBranches = branchKeys.filter(branchId => (assigned === "both" || assigned === branchId) && data.branches[branchId].inventoryStatus === "confirmed" && Number(data.branches[branchId].quantity) > 0);
    const selected = state.selectedSaleBranchId && availableBranches.includes(state.selectedSaleBranchId) ? state.selectedSaleBranchId : state.role === "employee" ? state.selectedBranchId : "";
    const selectedStock = selected ? data.branches[selected] : null;
    const image = variant.image ? `<img src="${safe(safeImageUrl(variant.image))}" alt="${safe(variant.productName)}">` : `<span class="owner-v2-product-fallback">◇</span>`;
    const stockLabel = selectedStock?.inventoryStatus === "confirmed" ? `${safe(text("Available stock"))}: ${Number(selectedStock.quantity)}` : safe(text("Quantity needs owner review"));
    const max = selectedStock?.inventoryStatus === "confirmed" && selectedStock.quantity != null ? Number(selectedStock.quantity) : 0;
    return `<article class="owner-v2-sale-card" data-max-stock="${max}"><div class="owner-v2-sale-head">${image}<div><h3>${safe(variant.productName)}</h3><p>${safe(text("Size"))}: ${safe(variant.size || text("One size"))} · ${safe(text("Color"))}: ${safe(variant.colorName || variant.color || "—")}</p><small>${stockLabel}</small></div></div><div class="owner-v2-branch-availability">${branchKeys.map(branchId => { const item = data.branches[branchId]; const assignedHere = assigned === "both" || assigned === branchId; const available = assignedHere && item.inventoryStatus === "confirmed" && Number(item.quantity) > 0; return `<span class="${available ? "available" : "unavailable"}">${available ? "✓" : "×"} ${safe(branchName(branchId))}${item.inventoryStatus !== "confirmed" && assignedHere ? ` · ${safe(text("Needs review"))}` : item.inventoryStatus === "confirmed" ? ` · ${Number(item.quantity)}` : ` · ${safe(text("Not assigned"))}`}</span>`; }).join("")}</div>${state.role === "owner" ? `<label class="owner-v2-sale-branch">${safe(text("Confirm selling store"))}<select id="ownerV2SaleBranch" onchange="ownerV2SelectSaleBranch(this.value)"><option value="">${safe(text("Choose a store"))}</option>${availableBranches.map(branchId => `<option value="${safe(branchId)}" ${selected === branchId ? "selected" : ""}>${safe(branchName(branchId))}</option>`).join("")}</select></label>` : `<div class="owner-v2-sale-branch">${safe(text("Assigned store"))}: ${safe(branchName(state.selectedBranchId))}</div>`}<div class="owner-v2-sale-price"><span>${safe(text("Unit price"))}</span><strong>${safe(formatPrice(Number(variant.unitPrice)))}</strong>${variant.discountPercent ? `<small><s>${safe(formatPrice(Number(variant.originalPrice)))}</s> · −${Number(variant.discountPercent)}%</small>` : ""}</div><label class="owner-v2-sale-qty">${safe(text("Quantity"))}<input id="ownerV2SaleQuantity" type="number" min="1" max="${max}" value="1" inputmode="numeric" ${max < 1 || (state.role === "owner" && !selected) ? "disabled" : ""} oninput="ownerV2UpdateTotal()"></label><div class="owner-v2-sale-total"><span>${safe(text("Sale total"))}</span><strong id="ownerV2SaleTotal">${safe(formatPrice(Number(variant.unitPrice)))}</strong></div><button class="owner-v2-primary" id="ownerV2ConfirmSale" onclick="ownerV2ConfirmSale()" ${max < 1 || (state.role === "owner" && !selected) ? "disabled" : ""}>${safe(text("Confirm Sale"))}</button></article>`;
  }

  function selectSaleBranch(branchId) { state.selectedSaleBranchId = branchId; if (state.variant) { const host = document.getElementById("ownerV2Content"); if (host) renderScan(host); } }
  function updateTotal() {
    const input = document.getElementById("ownerV2SaleQuantity"), total = document.getElementById("ownerV2SaleTotal"), button = document.getElementById("ownerV2ConfirmSale");
    const qty = Number(input?.value), max = Number(input?.closest(".owner-v2-sale-card")?.dataset.maxStock || 0), price = Number(state.variant?.variant?.unitPrice || 0);
    const valid = Number.isSafeInteger(qty) && qty > 0 && qty <= max && Number.isSafeInteger(qty * price);
    if (total) total.textContent = valid ? formatPrice(qty * price) : "—";
    if (button) button.disabled = !valid || state.saving || (state.role === "owner" && !state.selectedSaleBranchId);
    return valid;
  }

  async function lookupQr(value) {
    try {
      const result = await api(`scan?qr=${encodeURIComponent(value)}`);
      if (ownerPanel !== "phase2" || state.tab !== "scan") return false;
      state.variant = result; state.selectedSaleBranchId = state.role === "employee" ? state.selectedBranchId : "";
      const host = document.getElementById("ownerV2Content"); if (host) renderScan(host); return true;
    } catch (error) {
      const status = document.getElementById("ownerV2ScanStatus"), retry = document.getElementById("ownerV2RetryScan");
      if (status) status.textContent = error.message || text("QR code not recognized. Scan a saved Shivan Shop product code.");
      if (retry) retry.hidden = false;
      return false;
    }
  }

  async function startCamera(permission) {
    const generation = ++cameraGeneration;
    const getStream = Promise.resolve(permission).then(stream => { if (generation !== cameraGeneration || ownerPanel !== "phase2" || state.tab !== "scan") { stream.getTracks().forEach(track => track.stop()); } return stream; });
    try {
      const [reader, stream] = await Promise.all([loadQrVendorScript("jsQR.js", "jsQR"), getStream]);
      if (generation !== cameraGeneration || ownerPanel !== "phase2" || state.tab !== "scan") { stream.getTracks().forEach(track => track.stop()); return false; }
      const video = document.getElementById("ownerV2Video"), torch = document.getElementById("ownerV2Torch"), track = stream.getVideoTracks?.()[0];
      if (!video || !reader) throw new Error(text("The QR scanner is unavailable."));
      cameraStream = stream; video.srcObject = stream; await video.play();
      let canTorch = false; try { canTorch = Boolean(track?.getCapabilities?.().torch); } catch {}
      if (torch) { torch.disabled = !canTorch; torch.title = canTorch ? text("Toggle flashlight") : text("Flashlight unavailable"); }
      const status = document.getElementById("ownerV2ScanStatus"); if (status) status.textContent = text("Center a product QR code in the frame.");
      scanFrame(generation); return true;
    } catch (error) {
      if (generation !== cameraGeneration) return false;
      getStream.then(stream => stream.getTracks().forEach(track => track.stop())).catch(() => {});
      stopCamera();
      const status = document.getElementById("ownerV2ScanStatus"), retry = document.getElementById("ownerV2RetryScan");
      if (status) status.textContent = error?.name === "NotAllowedError" ? text("Camera access was denied. Allow camera access in the browser, then try again.") : error?.message || text("The rear camera could not start.");
      if (retry) retry.hidden = false; return false;
    }
  }

  function scanFrame(generation) {
    const video = document.getElementById("ownerV2Video"), canvas = document.getElementById("ownerV2Canvas");
    if (generation !== cameraGeneration || !cameraStream || !video || !canvas || ownerPanel !== "phase2" || state.tab !== "scan") return;
    try {
      if (video.readyState >= 2 && !cameraBusy) {
        cameraBusy = true; const width = Math.min(960, video.videoWidth || 960), height = Math.max(1, Math.round(width * (video.videoHeight || 720) / (video.videoWidth || 960)));
        canvas.width = width; canvas.height = height; const ctx = canvas.getContext("2d", { willReadFrequently: true }); ctx.drawImage(video, 0, 0, width, height);
        const pixels = ctx.getImageData(0, 0, width, height), found = window.jsQR(pixels.data, width, height, { inversionAttempts: "dontInvert" }); cameraBusy = false;
        if (found?.data) { stopCamera(); lookupQr(found.data); return; }
      }
    } catch { cameraBusy = false; stopCamera(); const status = document.getElementById("ownerV2ScanStatus"); if (status) status.textContent = text("The camera preview could not read a frame. Try scanning again."); document.getElementById("ownerV2RetryScan")?.removeAttribute("hidden"); return; }
    cameraTimer = setTimeout(() => scanFrame(generation), 220);
  }

  function stopCamera() {
    cameraGeneration++; if (cameraTimer) clearTimeout(cameraTimer); cameraTimer = 0; cameraBusy = false;
    if (cameraStream) cameraStream.getTracks().forEach(track => track.stop()); cameraStream = null; torchOn = false;
    const video = document.getElementById("ownerV2Video"); if (video) { video.pause?.(); video.srcObject = null; }
    const torch = document.getElementById("ownerV2Torch"); if (torch) { torch.disabled = true; torch.setAttribute("aria-pressed", "false"); }
  }

  async function toggleTorch() {
    const track = cameraStream?.getVideoTracks?.()[0]; let supported = false;
    try { supported = Boolean(track?.getCapabilities?.().torch); } catch {}
    if (!track || !supported || !track.applyConstraints) return false;
    try { torchOn = !torchOn; await track.applyConstraints({ advanced: [{ torch: torchOn }] }); document.getElementById("ownerV2Torch")?.setAttribute("aria-pressed", String(torchOn)); return true; }
    catch { showToast(text("Flashlight is not available on this camera.")); return false; }
  }

  async function confirmSale() {
    if (!state.variant || state.saving || !updateTotal()) return false;
    const branchId = state.role === "employee" ? state.selectedBranchId : state.selectedSaleBranchId;
    if (!branchId) { showToast(text("Choose the store for this sale.")); return false; }
    const quantity = Number(document.getElementById("ownerV2SaleQuantity")?.value), variant = state.variant.variant;
    state.saving = true; const button = document.getElementById("ownerV2ConfirmSale"); if (button) { button.disabled = true; button.textContent = text("Recording sale…"); }
    try {
      await api("sales", { method: "POST", body: JSON.stringify({ branchId, productId: variant.productId, qrId: variant.qrId, quantity, operationId: id() }) });
      state.variant = null; state.selectedSaleBranchId = ""; state.saving = false; showToast(text("Sale confirmed and branch inventory updated."));
      setTab("scan"); return true;
    } catch (error) { state.saving = false; showToast(error.message || text("The sale was not confirmed. Check stock and try again.")); if (button) button.disabled = false; return false; }
  }

  function openLegacy(route) {
    stopCamera();
    if (ownerPanelHasPendingWork()) { showToast(text("Save or finish the current Owner change before switching sections.")); return false; }
    return renderOwnerPanel(route);
  }

  function editProduct(button) {
    const productId = button?.dataset.productId; if (!productId) return false;
    if (ownerPanelHasPendingWork()) { showToast(text("Finish the current Owner change first.")); return false; }
    renderOwnerPanel("products"); editOwnerProduct(productId); return true;
  }

  async function saveReviewLegacy(button) { return saveReview(button); }
  function navigateTo(page) { state.page = page; if (!page) state.tab = "home"; stopCamera(); renderPage(); if (page === "inventory") loadInventory(); else if (page === "review") loadReview(); else if (page === "transfers") loadProducts().then(loadTransfers); else if (page === "history") loadActivity(); else if (page === "products") loadProducts(); else if (page === "sales") loadSales(); return true; }

  async function refresh() {
    if (!await refreshFlag()) return false;
    if (ownerPanel !== "phase2") return true;
    const box = document.getElementById("ownerPanelSectionContent");
    if (!box?.isConnected) return true;
    return renderDashboard(box);
  }
  function logoutFromV2() {
    stopCamera(); ownerV2FeatureEnabled = false;
    document.querySelector(".app")?.classList.remove("owner-v2-active");
    return typeof window.logout === "function" ? window.logout() : false;
  }
  function refreshAlerts() { state.alerts = null; return loadAlerts(); }

  window.openOwnerDashboardPhase2 = openDashboard;
  window.refreshOwnerPhase2Flag = refreshFlag;
  window.renderOwnerDashboardV2 = renderDashboard;
  window.stopOwnerV2Camera = stopCamera;
  window.ownerV2Refresh = refresh;
  window.ownerV2Logout = logoutFromV2;
  window.ownerV2SetTab = setTab;
  window.ownerV2SetBranch = setBranch;
  window.ownerV2Navigate = navigateTo;
  window.ownerV2OpenLegacy = openLegacy;
  window.ownerV2EditProduct = editProduct;
  window.ownerV2AdjustInventory = adjustInventory;
  window.ownerV2SaveReview = saveReviewLegacy;
  window.ownerV2RefreshAlerts = refreshAlerts;
  window.ownerV2SaveThreshold = saveThreshold;
  window.ownerV2SubmitTransfer = submitTransfer;
  window.ownerV2SelectSaleBranch = selectSaleBranch;
  window.ownerV2UpdateTotal = updateTotal;
  window.ownerV2ConfirmSale = confirmSale;
  window.ownerV2ToggleTorch = toggleTorch;

  const init = () => { if ((isOwner() || isStaffSession()) && ownerPanel === "dashboard") refreshFlag(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true }); else setTimeout(init, 0);
})();
