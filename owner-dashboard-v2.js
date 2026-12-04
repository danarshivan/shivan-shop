/* Phase 2 Owner Dashboard. The existing dashboard remains the default; this
   module is only entered after the server-side Phase 1 feature flag is on. */
var ownerV2FeatureEnabled = false;
(function () {
  "use strict";
  const state = { role: "", permissions: [], phase3Permissions: [], branches: [], selectedBranchId: "", tab: "home", page: "", pageHistory: [], bootstrap: null, products: [], productsBranchId: null, productsLoading: false, productsLoadId: 0, inventory: null, review: null, alerts: null, activity: null, transfers: null, sales: null, variant: null, selectedSaleBranchId: "", paymentMethod: "not_recorded", phase3Data: {}, phase3Period: "month", phase3OrderId: "", phase3OrderFilter: "all", phase4Data: {}, phase4Config: null, invoice: null, saving: false };
  let cameraStream = null, cameraGeneration = 0, cameraTimer = 0, cameraBusy = false, torchOn = false;
  const branchName = id => id === "shop1" ? "Shivan Shop 1" : id === "shop2" ? "Shivan Shop 2" : "";
  const phase4Translations = {
    "Phase 4 · Customer features": ["قۆناغا ٤ · تایبەتمەندیێن کڕیار", "المرحلة 4 · ميزات العملاء"],
    "Rewards & exchange rules": ["ڕێکخستنێن خەڵات و گۆڕین", "إعدادات المكافآت والاستبدال"],
    "Discounts & promo codes": ["داشکاندن و کۆدێن پێشکێشێ", "الخصومات والرموز الترويجية"],
    "Customer management": ["بەرێڤەبرنا کڕیاران", "إدارة العملاء"],
    "Smart alerts & preferences": ["ئاگەهداری و هەلبژاردن", "التنبيهات والتفضيلات"],
    "Delivery & couriers": ["گەهاندن و گەهێنەر", "التوصيل والمندوبون"],
    "Exchanges": ["گۆڕین", "الاستبدال"],
    "Protected and configurable": ["پاراستی و ڕێکخستنی", "محمي وقابل للتهيئة"],
    "Configure values before activating": ["بەهاکان پێش چالاککرنێ ڕێکبخە", "اضبط القيم قبل التفعيل"],
    "Targeted offers and usage limits": ["پێشکێشێن دیاریکری و سنوورێ بەکارهێنانێ", "عروض محددة وحدود الاستخدام"],
    "Profiles, orders, spending, points": ["پرۆفایل، داخوازی، خەرجی و خاڵ", "الملفات والطلبات والإنفاق والنقاط"],
    "Existing zones plus branch couriers": ["ناڤچەیێن هەیی و گەهێنەرێن لقان", "المناطق الحالية ومندوبو الفروع"],
    "Owner controlled · disabled by default": ["ب ژێدەستێ خاوەن · ل سەرەتاڤە ناچالاک", "بإدارة المالك · معطل افتراضياً"],
    "Open existing store settings": ["ڤەکرنا ڕێکخستنێن فرۆشگەهێ", "فتح إعدادات المتجر الحالية"],
    "Rewards have no default rates. They remain off until every value is configured and activated. Exchanges also remain off until the Main Owner configures a period and enables them.": ["خەڵات نرخێن بنچینەیی نینن؛ هەتا هەمی بەها نەهاتینە ڕێکخستن و چالاککرنێ ناچالاک دەمینن. گۆڕین ژی هەتا خاوەنێ سەرەکی ماوەکێ ڕێکخست و چالاک نەکەت ناچالاکە.", "لا توجد معدلات افتراضية للمكافآت؛ تبقى متوقفة حتى يضبط المالك كل القيم ويفعلها. ويظل الاستبدال متوقفاً حتى يحدد المالك الرئيسي المدة ويفعله."],
    "Points earned per spend amount": ["خاڵێن وەرگرتی بۆ هەر بڕێ خەرجیێ", "النقاط المكتسبة لكل مبلغ إنفاق"],
    "Spend amount in IQD": ["بڕێ خەرجیێ ب دینار", "مبلغ الإنفاق بالدينار"],
    "Value per point in IQD": ["بهای هەر خاڵەکێ ب دینار", "قيمة النقطة بالدينار"],
    "Minimum points to redeem": ["کەمترین ژمارا خاڵان بۆ بەکارهێنانێ", "الحد الأدنى للنقاط للاستبدال"],
    "Points expiration · days": ["ماوەیا خاڵان · ڕۆژ", "انتهاء صلاحية النقاط · أيام"],
    "Activate customer rewards": ["چالاککرنا خەڵاتێن کڕیاران", "تفعيل مكافآت العملاء"],
    "Allow promotion plus product discount": ["ڕێدان ب پێشکێشێ ل گەل داشکاندنا بەرهەمێ", "السماح بجمع العرض مع خصم المنتج"],
    "Allow promotions across combined eligibility": ["ڕێدان ب پێشکێشێ ل هەردوو لقان", "السماح بالعروض عبر الفرعين"],
    "Allow points with a promo code": ["ڕێدان ب خاڵان ل گەل کۆدێ پێشکێشێ", "السماح باستخدام النقاط مع رمز ترويجي"],
    "Exchange period · days": ["ماوەیا گۆڕینێ · ڕۆژ", "مدة الاستبدال · أيام"],
    "Activate exchanges · no customer refunds": ["چالاککرنا گۆڕینێ · ڤەگەڕاندنا پارە نینە", "تفعيل الاستبدال · لا توجد مبالغ مستردة للعملاء"],
    "Save settings": ["پاشەکەفتکرنا ڕێکخستنان", "حفظ الإعدادات"],
    "Promo code": ["کۆدێ پێشکێشێ", "الرمز الترويجي"],
    "Discount type": ["جۆرێ داشکاندنێ", "نوع الخصم"],
    "Percentage": ["لەسەدا", "نسبة مئوية"],
    "Fixed amount · IQD": ["بڕا جێگیر · دینار", "مبلغ ثابت · دينار"],
    "Amount": ["بڕ", "المبلغ"],
    "Minimum eligible order · IQD": ["کەمترین داخوازیێن گونجاو · دینار", "الحد الأدنى للطلب المؤهل · دينار"],
    "Target": ["ئامانج", "الفئة المستهدفة"],
    "All products": ["هەمی بەرهەم", "كل المنتجات"],
    "Product ID": ["ناسناما بەرهەمێ", "معرف المنتج"],
    "Category": ["جۆر", "الفئة"],
    "Customer account ID": ["ناسناما هەژمارا کڕیارێ", "معرف حساب العميل"],
    "Target ID · when required": ["ناسناما ئامانجێ · دەمێ پێدڤی", "معرف الهدف · عند الحاجة"],
    "Stores": ["فرۆشگەه", "المتاجر"],
    "Both stores": ["هەردوو فرۆشگەه", "كلا المتجرين"],
    "Starts": ["دەستپێک", "يبدأ"],
    "Expires": ["بەسەرچوون", "ينتهي"],
    "Total uses · blank unlimited": ["کۆیا بەکارهێنانێ · بەتاڵ = ب سنوور", "إجمالي الاستخدام · فارغ = بلا حد"],
    "Uses per customer · blank unlimited": ["بەکارهێنان بۆ هەر کڕیارەکێ · بەتاڵ = ب سنوور", "الاستخدام لكل عميل · فارغ = بلا حد"],
    "May combine with product discount (also requires global rule)": ["دشێت ل گەل داشکاندنا بەرهەمێ بهێتە کۆکرن (ڕێکخستنا گشتی ژی پێدڤیە)", "يمكن جمعه مع خصم المنتج (يتطلب تفعيل القاعدة العامة أيضاً)"],
    "May combine with points (also requires global rule)": ["دشێت ل گەل خاڵان بهێتە کۆکرن (ڕێکخستنا گشتی ژی پێدڤیە)", "يمكن جمعه مع النقاط (يتطلب تفعيل القاعدة العامة أيضاً)"],
    "Create promotion": ["دروستکرنا پێشکێشێ", "إنشاء العرض"],
    "No promotions have been created.": ["هیچ پێشکێش نەهاتینە دروستکرن.", "لم يتم إنشاء عروض بعد."],
    "Pause": ["راوەستاندن", "إيقاف مؤقت"],
    "Activate": ["چالاککرن", "تفعيل"],
    "Orders": ["داخوازی", "الطلبات"], "Spend": ["خەرجی", "الإنفاق"], "Points": ["خاڵ", "النقاط"],
    "Name": ["ناڤ", "الاسم"], "Contact": ["پەیوەندی", "معلومات الاتصال"], "Save profile": ["پاشەکەفتکرنا پرۆفایلێ", "حفظ الملف"],
    "Order history": ["مێژوویا داخوازیان", "سجل الطلبات"], "Rewards history": ["مێژوویا خەڵاتێ", "سجل المكافآت"], "No points activity yet.": ["هێشتا چالاکییا خاڵان نینە.", "لا توجد حركة نقاط بعد."],
    "Search by name or contact": ["ل گەری ناڤ یان پەیوەندیێ بگەڕێ", "ابحث بالاسم أو معلومات الاتصال"], "Search": ["گەڕان", "بحث"], "orders": ["داخوازی", "طلبات"], "No customers match this search.": ["هیچ کڕیارەک ناگونجیت ل گەل ڤی گەڕانێ.", "لا يوجد عملاء يطابقون هذا البحث."],
    "No alerts match your preferences.": ["هیچ ئاگەهداریەک ل گەل هەلبژاردنێن تە نینە.", "لا توجد تنبيهات تطابق تفضيلاتك."], "Save preferences": ["پاشەکەفتکرنا هەلبژاردنان", "حفظ التفضيلات"],
    "Manage delivery zones and fees": ["بەرێڤەبرنا ناڤچە و خەرجیێن گەهاندنێ", "إدارة مناطق ورسوم التوصيل"], "Store": ["فرۆشگەه", "المتجر"], "Courier name": ["ناڤێ گەهێنەرێ", "اسم المندوب"], "Phone": ["تەلەفۆن", "الهاتف"], "Save courier": ["پاشەکەفتکرنا گەهێنەرێ", "حفظ المندوب"],
    "Courier accounts": ["هەژمارێن گەهێنەران", "حسابات المندوبين"], "No couriers are configured.": ["هیچ گەهێنەرەک نەهاتە ڕێکخستن.", "لم يتم إعداد مندوبين."], "Active delivery assignments": ["سپاردنێن گەهاندنێن چالاک", "تكليفات التوصيل النشطة"], "items": ["بەرهەم", "عناصر"], "Assign courier": ["سپاردنا گەهێنەرێ", "تعيين مندوب"], "Unassigned": ["نەهاتییە سپاردن", "غير معيّن"], "Save assignment": ["پاشەکەفتکرنا سپاردنێ", "حفظ التعيين"], "No active deliveries need a courier.": ["هیچ گەهاندنەکا چالاک پێدڤی ب گەهێنەرێ نینە.", "لا توجد توصيلات نشطة تحتاج إلى مندوب."],
    "Save details": ["پاشەکەفتکرنا وردەکاریان", "حفظ التفاصيل"], "Deactivate": ["ناچالاککرن", "إلغاء التفعيل"], "Courier details saved.": ["وردەکاریێن گەهێنەرێ هاتنە پاشەکەفتکرن.", "تم حفظ بيانات المندوب."], "Courier activated.": ["گەهێنەر چالاک کرا.", "تم تفعيل المندوب."], "Courier deactivated.": ["گەهێنەر ناچالاک کرا.", "تم إلغاء تفعيل المندوب."], "Courier assigned.": ["گەهێنەر هاتە سپاردن.", "تم تعيين المندوب."], "Courier assignment removed.": ["سپاردنا گەهێنەرێ هاتە ژێبرن.", "تم إلغاء تعيين المندوب."],
    "Price difference payment": ["پارەدانا جیاوازییا نرخێ", "دفع فرق السعر"], "No payment required": ["پارەدان پێدڤی نینە", "لا يلزم دفع"], "Bank transfer": ["گواستنەوەیا بانکی", "تحويل مصرفي"], "Order ID": ["ناسناما داخوازیێ", "معرف الطلب"], "Fulfillment ID": ["ناسناما جێبەجێکرنێ", "معرف التنفيذ"], "Returned product ID": ["ناسناما بەرهەمێ ڤەگەڕای", "معرف المنتج المستبدل"], "Returned QR variant ID": ["ناسناما QR یا جۆرێ ڤەگەڕای", "معرف QR للخيار المستبدل"], "Returned quantity": ["ژمارا ڤەگەڕای", "الكمية المستبدلة"], "Replacement product ID": ["ناسناما بەرهەمێ جێگر", "معرف المنتج البديل"], "Replacement QR variant ID": ["ناسناما QR یا جۆرێ جێگر", "معرف QR للخيار البديل"], "Replacement quantity": ["ژمارا بەرهەمێ جێگر", "كمية المنتج البديل"], "Confirm exchange": ["پشتڕاستکرنا گۆڕینێ", "تأكيد الاستبدال"],
    "New order": ["داخوازییا نوو", "طلب جديد"], "In-store sale": ["فرۆشتنا ناڤ فرۆشگەهێ", "مبيعة داخل المتجر"], "Online sale": ["فرۆشتنا ئۆنلاین", "مبيعة عبر الإنترنت"], "Low stock": ["کۆگا کەمە", "مخزون منخفض"], "Out of stock": ["کۆگا نەما", "نفد المخزون"], "Employee activity": ["چالاکییا کارمەندێ", "نشاط الموظف"], "Stock transfer": ["گواستنەوەیا کۆگایێ", "نقل المخزون"], "Promotion expiring soon": ["پێشکێش نزیکە ببیتە بەسەرچوو", "العرض سينتهي قريباً"], "Promotion expired": ["پێشکێش بەسەرچوو", "انتهى العرض"], "Product discount expiring": ["داشکاندنا بەرهەمێ نزیکە ببیتە بەسەرچوو", "خصم المنتج سينتهي قريباً"], "Product discount expired": ["داشکاندنا بەرهەمێ بەسەرچوو", "انتهى خصم المنتج"],
  };
  const text = (en, ku, ar) => { const fallback = phase4Translations[en]; return ownerDashboardText(en, ku ?? fallback?.[0] ?? en, ar ?? fallback?.[1] ?? en); };
  const safe = value => escapeHtml(String(value ?? ""));
  const can = permission => state.role === "owner" || state.permissions.includes(permission);
  const can3 = permission => state.role === "owner" || state.phase3Permissions.includes(permission);
  const isMainOwner = () => state.role === "owner";
  const selectedBranch = () => state.selectedBranchId || "";
  const queryBranch = required => selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : required ? "" : "";
  const api = (path, options) => cloudRequest(`/api/owner-dashboard/v2/${path}`, options);
  const id = () => crypto.randomUUID();
  const branchSelector = () => state.role === "owner"
    ? `<label class="owner-v2-store-picker"><span>${safe(text("Current store"))}</span><select aria-label="${safe(text("Choose a store"))}" onchange="ownerV2SetBranch(this.value)"><option value="">${safe(text("Choose a store"))}</option>${state.branches.map(branch => `<option value="${safe(branch.id)}" ${selectedBranch() === branch.id ? "selected" : ""}>${safe(branch.name)}</option>`).join("")}</select></label>`
    : `<span class="owner-v2-assignment">${safe(branchName(state.selectedBranchId))}</span>`;
  const unreadAlertCount = () => { try { return Number(ownerSmartAlertUnreadCount()) || 0; } catch { return 0; } };
  const unreadOrderCount = () => { try { const alerts = readOwnerSmartAlertState()?.alerts || []; return alerts.filter(alert => alert.type === "new_order" && !alert.readAt).length; } catch { return 0; } };
  const badgeMarkup = (count, label) => count ? `<span class="owner-v2-nav-badge" aria-label="${count} ${safe(label)}">${count > 99 ? "99+" : count}</span>` : "";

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
    const enteringShell = window.ownerV2ShellActive !== true;
    window.ownerV2ShellActive = true;
    if (enteringShell) { const app = document.getElementById("mainApp"); if (app) app.scrollTop = 0; }
    stopCamera();
    state.tab = "home"; state.page = ""; state.variant = null; state.saving = false;
    box.innerHTML = `<section class="owner-v2-root" aria-label="${safe(text("New Owner Dashboard"))}">
      <header class="owner-v2-header"><div class="owner-v2-brand"><strong>${safe(text("Shivan Shop"))}</strong><small>${safe(text("Owner Dashboard"))}</small></div>${branchSelector()}</header>
      <main class="owner-v2-content" id="ownerV2Content" aria-live="polite"><p class="owner-v2-loading">${safe(text("Loading secure store data…"))}</p></main>
      <nav class="owner-v2-bottom-nav" aria-label="${safe(text("Owner navigation"))}"><button data-v2-tab="home" onclick="ownerV2SetTab('home')"><span aria-hidden="true">⌂</span><small>${safe(text("Dashboard"))}</small></button><button data-v2-tab="orders" onclick="ownerV2SetTab('orders')"><span aria-hidden="true">▤</span><small>${safe(text("Orders"))}</small>${badgeMarkup(unreadOrderCount(), text("unread orders"))}</button><button class="owner-v2-scan-tab" data-v2-tab="scan" onclick="ownerV2SetTab('scan')"><span aria-hidden="true">⌗</span><small>${safe(text("Scan"))}</small></button><button data-v2-tab="alerts" onclick="ownerV2SetTab('alerts')"><span aria-hidden="true">◉</span><small>${safe(text("Alerts"))}</small>${badgeMarkup(unreadAlertCount(), text("unread alerts"))}</button><button data-v2-tab="profile" onclick="ownerV2SetTab('profile')"><span aria-hidden="true">♙</span><small>${safe(text("Profile"))}</small></button></nav>
    </section>`;
    api("bootstrap").then(result => {
      if (ownerPanel !== "phase2" || !box.isConnected) return;
      state.bootstrap = result; state.role = result.role; state.permissions = result.permissions || []; state.phase3Permissions = result.phase3Permissions || []; state.branches = result.branches || [];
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
    window.ownerV2CurrentPage = state.page;
    document.querySelectorAll(".owner-v2-bottom-nav [data-v2-tab]").forEach(button => {
      const active = button.dataset.v2Tab === state.tab;
      button.classList.toggle("active", active); if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    });
    document.querySelectorAll(".owner-v2-bottom-nav [data-v2-tab='orders'] .owner-v2-nav-badge").forEach(badge => badge.remove());
    document.querySelectorAll(".owner-v2-bottom-nav [data-v2-tab='alerts'] .owner-v2-nav-badge").forEach(badge => badge.remove());
    const orderTab = document.querySelector(".owner-v2-bottom-nav [data-v2-tab='orders']"), alertTab = document.querySelector(".owner-v2-bottom-nav [data-v2-tab='alerts']");
    if (orderTab && unreadOrderCount()) orderTab.insertAdjacentHTML("beforeend", badgeMarkup(unreadOrderCount(), text("unread orders")));
    if (alertTab && unreadAlertCount()) alertTab.insertAdjacentHTML("beforeend", badgeMarkup(unreadAlertCount(), text("unread alerts")));
    if (["products", "product-editor", "categories", "discounts", "banners", "employees", "settings", "settings-appearance", "settings-information", "settings-notifications", "settings-delivery", "settings-security", "settings-backup", "customer-notifications"].includes(state.page)) return renderEmbeddedModule(content);
    if (state.page === "inventory") return renderInventory(content);
    if (state.page === "qr-inventory") return renderQrInventory(content);
    if (state.page === "review") return renderReview(content);
    if (state.page === "transfers") return renderTransfers(content);
    if (state.page === "history") return renderHistory(content);
    if (state.page === "phase3-order-detail") return renderPhase3OrderDetail(content);
    if (state.page === "products") return renderProducts(content);
    if (state.page === "sales") return renderSales(content);
    if (state.page.startsWith("phase3-")) return renderPhase3(content);
    if (state.page.startsWith("phase4-")) return renderPhase4(content);
    if (state.tab === "scan") return renderScan(content);
    if (state.tab === "alerts") return renderAlerts(content);
    if (state.tab === "profile") return renderProfile(content);
    return renderHome(content);
  }

  function setTab(tab) {
    if (!["home", "orders", "scan", "alerts", "profile"].includes(tab)) return false;
    if (state.page === "product-editor" && ownerProductMode === "form" && ownerProductWorkflowId) { showToast(text("Save or cancel the current product draft before changing sections.")); return false; }
    state.page = ""; state.pageHistory = []; state.tab = tab; state.variant = null;
    if (tab === "orders") { if (!can3("orders")) { renderPage(); return false; } state.page = "phase3-orders"; renderPage(); loadPhase3("phase3-orders"); return true; }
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
    if (state.page === "product-editor" && ownerProductMode === "form" && ownerProductWorkflowId) { showToast(text("Save or cancel the current product draft before changing stores.")); return false; }
    if (state.role === "employee") return false;
    if (branchId && !state.branches.some(branch => branch.id === branchId)) return false;
    state.selectedBranchId = branchId;
    if (state.page === "phase3-order-detail") { state.page = "phase3-orders"; state.pageHistory = []; state.phase3OrderId = ""; }
    const picker = document.querySelector(".owner-v2-store-picker select");
    if (picker && picker.value !== branchId) picker.value = branchId;
    state.inventory = null; state.activity = null; state.alerts = null; state.transfers = null; state.sales = null;
    if (["products", "product-editor", "categories", "discounts"].includes(state.page)) { state.productsBranchId = null; state.productsLoading = true; }
    renderPage();
    if (["products", "product-editor", "categories", "discounts"].includes(state.page)) loadProducts();
    else if (state.page === "inventory") loadInventory();
    else if (state.page === "history") loadActivity();
    else if (state.page === "transfers") loadTransfers();
    else if (state.page === "sales") loadSales();
    else if (state.tab === "alerts") loadAlerts();
    else if (state.page.startsWith("phase3-")) loadPhase3(state.page);
    else if (["phase4-promos", "phase4-alerts", "phase4-couriers", "phase4-exchanges"].includes(state.page)) loadPhase4(state.page);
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
    else if (page.startsWith("phase3-")) loadPhase3(page);
    else if (page.startsWith("phase4-")) loadPhase4(page);
  }

  function homeMarkup() {
    const count = Number(state.bootstrap?.productCount) || 0;
    const review = Number(state.bootstrap?.reviewCount) || 0;
    return `<section class="owner-v2-welcome"><span class="owner-v2-kicker">${safe(text("OWNER WORKSPACE"))}</span><h2>${safe(text("Your stores, clearly managed."))}</h2><p>${safe(text("One shared catalog. Confirmed stock tracked separately by store."))}</p></section>
      <section class="owner-v2-stats"><article><strong>${count}</strong><small>${safe(text("Shared products"))}</small></article><article><strong>${review}</strong><small>${safe(text("Quantities needing review"))}</small></article></section>
      <div class="owner-v2-section-title"><h3>${safe(text("Select a store"))}</h3><span>${state.role === "employee" ? safe(text("Assigned access")) : safe(text("Branch inventory"))}</span></div>
      <section class="owner-v2-branch-cards">${state.branches.map(branch => `<button type="button" class="owner-v2-branch-card ${selectedBranch() === branch.id ? "selected" : ""}" onclick="ownerV2SetBranch('${safe(branch.id)}')"><span class="owner-v2-store-icon" aria-hidden="true">▣</span><strong>${safe(branch.name)}</strong><small>${selectedBranch() === branch.id ? safe(text("Selected store")) : safe(text("Select this store"))}</small><span aria-hidden="true">›</span></button>`).join("")}</section>
      <div class="owner-v2-section-title"><h3>${safe(text("Management"))}</h3><span>${safe(text("Permission-based tools"))}</span></div>
       <section class="owner-v2-action-grid">${can("products") || isMainOwner() ? `<button onclick="ownerV2Navigate('products')"><span>◇</span><strong>${safe(text("Products"))}</strong><small>${safe(text("Shared IDs and catalog"))}</small></button><button onclick="ownerV2Navigate('categories')"><span>▤</span><strong>${safe(text("Categories"))}</strong><small>${safe(text("Images, order, visibility"))}</small></button><button onclick="ownerV2Navigate('discounts')"><span>%</span><strong>${safe(text("Discounts & Promo Codes"))}</strong><small>${safe(text("Offers and usage limits"))}</small></button>` : ""}${can("inventory") ? `<button onclick="ownerV2Navigate('inventory')"><span>▦</span><strong>${safe(text("Branch inventory"))}</strong><small>${safe(text("Confirmed stock by store"))}</small></button><button onclick="ownerV2Navigate('qr-inventory')"><span>▧</span><strong>${safe(text("QR Inventory"))}</strong><small>${safe(text("Product variants and QR codes"))}</small></button><button onclick="ownerV2Navigate('history')"><span>◷</span><strong>${safe(text("Stock history"))}</strong><small>${safe(text("Audited changes"))}</small></button>` : ""}${isMainOwner() ? `<button onclick="ownerV2Navigate('review')"><span>✓</span><strong>${safe(text("Review inventory"))}</strong><small>${review} ${safe(text("rows need explicit review"))}</small></button>${can("inventory") ? `<button onclick="ownerV2Navigate('transfers')"><span>⇄</span><strong>${safe(text("Stock transfers"))}</strong><small>${safe(text("Secure branch transfer"))}</small></button>` : ""}<button onclick="ownerV2Navigate('employees')"><span>♙</span><strong>${safe(text("Employees & Permissions"))}</strong><small>${safe(text("Accounts and access"))}</small></button><button onclick="ownerV2Navigate('banners')"><span>▧</span><strong>${safe(text("Banners"))}</strong><small>${safe(text("Store promotions"))}</small></button>` : ""}</section>
      ${can("reports") ? `<button class="owner-v2-wide-action" onclick="ownerV2Navigate('sales')">${safe(text("In-store sales report"))} <span aria-hidden="true">›</span></button>` : ""}
      ${phase3ToolsMarkup()}
      ${phase4ToolsMarkup()}`;
  }

  function phase4ToolsMarkup() {
    const tools = [];
    if (isMainOwner()) tools.push(["settings", "Store Settings", "Open all management and account settings"], ["phase4-settings", "Rewards & exchange rules", "Configure values before activating"], ["phase4-promos", "Discounts & promo codes", "Targeted offers and usage limits"], ["phase4-customers", "Customer management", "Profiles, orders, spending, points"], ["phase4-couriers", "Delivery & couriers", "Existing zones plus branch couriers"], ["phase4-exchanges", "Exchanges", "Owner controlled · disabled by default"], ["phase4-appearance", "Appearance & settings", "Open existing store settings"]);
    if (can("notifications")) tools.push(["phase4-alerts", "Smart alerts & preferences", "Existing in-app and push channels"]);
    if (!isMainOwner() && can("customer_information")) tools.push(["phase4-customers", "Customer management", "Profiles, orders, spending, points"]);
    if (!tools.length) return "";
    return `<div class="owner-v2-section-title"><h3>${safe(text("Phase 4 · Customer features"))}</h3><span>${safe(text("Protected and configurable"))}</span></div><section class="owner-v2-action-grid owner-v2-phase4-tools">${tools.map(([page,title,description]) => `<button type="button" onclick="ownerV2Navigate('${page}')"><span aria-hidden="true">${page.includes("promo") ? "%" : page.includes("customer") ? "♙" : page.includes("courier") ? "⇢" : page.includes("exchange") ? "⇄" : page.includes("alerts") ? "◉" : page.includes("appearance") ? "✧" : "★"}</span><strong>${safe(text(title))}</strong><small>${safe(text(description))}</small></button>`).join("")}</section>`;
  }

  function phase3ToolsMarkup() {
    const tools = [
      ["sales", "phase3-sales", "Sales", "فرۆتن", "المبيعات", "QR and online transactions"],
      ["reports", "phase3-reports", "Financial reports", "راپۆرتێن دارایی", "التقارير المالية", "Daily, weekly, monthly, yearly"],
      ["expenses", "phase3-expenses", "Expenses", "خەرجی", "المصروفات", "Branch expense records"],
      ["cash_register", "phase3-cash", "Cash register", "سندووقێ پارەیێ", "سجل النقدية", "Opening, movements, closeout"],
      ["suppliers", "phase3-suppliers", "Suppliers", "دابینکەر", "الموردون", "Supplier accounts and balances"],
      ["purchases", "phase3-purchases", "Purchases", "کڕین", "المشتريات", "Invoices, receipts, payments"],
      ["invoices", "phase3-invoices", "Receipts & invoices", "پسوول و فاکتور", "الإيصالات والفواتير", "View, share, print or save PDF"],
      ["performance", "phase3-performance", "Employee performance", "کارایی کارمەندان", "أداء الموظفين", "Authorized sales summaries"],
    ];
    const visible = tools.filter(([permission]) => can3(permission));
    if (isMainOwner()) visible.push(["owner", "phase3-permissions", "Employee permissions", "مۆڵەتێن کارمەندان", "صلاحيات الموظفين", "Manage Phase 3 access"]);
    if (!visible.length) return "";
    return `<div class="owner-v2-section-title"><h3>${safe(text("Phase 3 · Finance & orders", "قۆناغا ٣ · دارایی و داخوازی", "المرحلة ٣ · المالية والطلبات"))}</h3><span>${safe(text("Permission-based", "بەپێی مۆڵەتان", "حسب الصلاحيات"))}</span></div><section class="owner-v2-action-grid owner-v2-phase3-tools">${visible.map(([permission, page, en, ku, ar, desc]) => `<button type="button" onclick="ownerV2Navigate('${page}')"><span aria-hidden="true">${permission === "orders" ? "▣" : permission === "sales" ? "◈" : permission === "reports" ? "▤" : permission === "cash_register" ? "▦" : permission === "purchases" ? "⇧" : permission === "invoices" ? "▧" : "◇"}</span><strong>${safe(text(en, ku, ar))}</strong><small>${safe(text(desc))}</small></button>`).join("")}</section>`;
  }

  function renderHome(content) { content.innerHTML = homeMarkup(); }

  async function loadProducts() {
    const branchId = selectedBranch();
    const loadId = ++state.productsLoadId;
    state.productsBranchId = branchId; state.productsLoading = true;
    if (["products", "product-editor", "categories", "discounts", "transfers"].includes(state.page)) renderPage();
    const path = `products${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ""}`;
    try {
      const result = await api(path);
      if (loadId !== state.productsLoadId || selectedBranch() !== branchId) return state.products;
      state.products = result.products || []; products = state.products;
      state.productsBranchId = result.branchId || branchId; state.productsLoading = false;
      if (["products", "product-editor", "categories", "discounts", "transfers"].includes(state.page)) renderPage();
      return state.products;
    } catch (error) {
      if (loadId !== state.productsLoadId || selectedBranch() !== branchId) return state.products;
      state.products = []; products = state.products; state.productsBranchId = branchId; state.productsLoading = false;
      showToast(error.message || text("Products could not be loaded."));
      if (["products", "product-editor", "categories", "discounts", "transfers"].includes(state.page)) renderPage();
      return [];
    }
  }

  function embeddedHeading(title) {
    return '<div class="owner-v2-page-heading"><button type="button" onclick="ownerV2Back()" aria-label="' + safe(text("Back")) + '">‹</button><div><h2>' + safe(text(title)) + '</h2><p>' + safe(selectedBranch() ? branchName(selectedBranch()) : text("Both stores")) + '</p></div></div>';
  }

  function renderEmbeddedModule(content) {
    const titles = {
      products: "Products", "product-editor": "Edit Product", categories: "Categories", discounts: "Discounts & Promo Codes", banners: "Banners", employees: "Employees & Permissions",
      settings: "Store Settings", "settings-appearance": "Appearance", "settings-information": "Store Information", "customer-notifications": "Customer Notifications",
      "settings-notifications": "Notifications", "settings-delivery": "Delivery & Orders", "settings-security": "Security", "settings-backup": "Backup & Sync"
    };
    const page = state.page;
    if (["products", "product-editor", "discounts"].includes(page) && !(isMainOwner() || (page === "products" ? can("products") : can("prices")))) {
      content.innerHTML = '<div class="owner-v2-empty">' + safe(text("This module is not included in your access permissions.")) + '</div>'; return false;
    }
    if (page === "categories" && !isMainOwner()) { content.innerHTML = '<div class="owner-v2-empty">' + safe(text("Only the Main Owner can manage categories.")) + '</div>'; return false; }
    if (page === "banners" && !isMainOwner()) { content.innerHTML = '<div class="owner-v2-empty">' + safe(text("Only the Main Owner can manage banners.")) + '</div>'; return false; }
    if (["employees", "settings", "settings-appearance", "settings-information", "settings-notifications", "settings-delivery", "settings-security", "settings-backup", "customer-notifications"].includes(page) && !isMainOwner()) {
      content.innerHTML = '<div class="owner-v2-empty">' + safe(text("This section is limited to the Main Owner.")) + '</div>'; return false;
    }
    content.innerHTML = embeddedHeading(page === "product-editor" ? (editingProductId ? "Edit Product" : "Add Product") : (titles[page] || "Management")) + '<div id="ownerV2EmbeddedModule" class="owner-v2-embedded-module' + (page === "product-editor" ? " owner-v2-product-editor-page" : "") + '"></div>';
    const host = content.querySelector("#ownerV2EmbeddedModule");
    ownerPanel = "phase2";
    if (["products", "product-editor", "categories", "discounts"].includes(page)) {
      ownerProductMode = page === "categories" ? "categories" : (page === "product-editor" || ownerProductMode === "form") ? "form" : "list";
      if (page !== "product-editor") ownerDashboardNavKey = page;
      else if (ownerDashboardNavKey !== "discounts") ownerDashboardNavKey = "products";
      products = state.products || products;
      renderOwnerProducts(host);
      host.querySelector(".owner-product-nav")?.remove();
      if (page === "product-editor") {
        const basicPanel = host.querySelector("#ownerProductBasicPanel");
        const names = basicPanel?.querySelector(".owner-product-name-fields");
        if (basicPanel && names) {
          const layout = document.createElement("div"); layout.className = "owner-v2-product-basic-layout";
          const photo = document.createElement("div"); photo.className = "owner-v2-product-photo-preview";
          const record = (products || []).find(item => String(item.id) === String(editingProductId));
          photo.innerHTML = record?.image ? `<img src="${safe(safeImageUrl(record.image))}" alt="${safe(getProductName(record))}">` : `<span aria-hidden="true">◇</span><small>${safe(text("Product photo preview"))}</small>`;
          const photoEdit = document.createElement("button"); photoEdit.type = "button"; photoEdit.className = "owner-v2-product-photo-edit"; photoEdit.setAttribute("aria-label", text("Edit product photos")); photoEdit.textContent = "✎";
          photoEdit.addEventListener("click", () => selectOwnerProductEditorTab("photos")); photo.append(photoEdit);
          basicPanel.insertBefore(layout, names); layout.append(photo, names);
        }
        const variantsTab = host.querySelector('[data-owner-product-tab="inventory"]');
        if (variantsTab) variantsTab.textContent = text("Variants", "جۆر و هەڵبژاردن", "الخيارات");
        const priceInput = host.querySelector("#ownerProductPrice");
        const priceLabel = priceInput?.closest("label");
        if (priceLabel?.firstChild?.nodeType === 3) priceLabel.firstChild.nodeValue = text("Price per piece (IQD)", "نرخا هەر دانەیەک (IQD)", "سعر القطعة (دينار عراقي)");
        const descriptionInput = host.querySelector("#ownerProductDescription");
        const descriptionLabel = descriptionInput?.closest("label");
        if (descriptionLabel?.firstChild?.nodeType === 3) descriptionLabel.firstChild.nodeValue = text("Description (optional)", "کورتە زانیاری (ئارەزوومەندانە)", "الوصف (اختياري)");
        host.querySelector(".owner-product-editor-head button[type=submit]")?.remove();
        const saveButton = host.querySelector(".owner-product-save-actions button[type=submit]");
        if (saveButton) saveButton.textContent = text("Save Product", "بەرهەم پاشەکەفت بکە", "احفظ المنتج");
      }
      return true;
    }
    const renderers = {
      banners: renderOwnerAds,
      employees: renderOwnerStaffAccounts,
      "settings-appearance": renderOwnerAppearance,
      "settings-information": renderOwnerStoreInformation,
      "settings-notifications": renderOwnerNotificationSettings,
      "customer-notifications": renderOwnerCustomerNotifications,
      "settings-delivery": renderOwnerDeliverySettings,
      "settings-security": renderOwnerSecuritySettings,
      "settings-backup": renderOwnerBackupSync
    };
    if (page === "settings") {
      host.innerHTML = '<div class="owner-v2-action-grid">' + [
        ["settings-appearance", "Appearance"], ["settings-information", "Store Information"], ["settings-notifications", "Notifications"],
        ["settings-delivery", "Delivery & Orders"], ["settings-security", "Security"], ["settings-backup", "Backup & Sync"], ["employees", "Employee accounts & permissions"], ["customer-notifications", "Customer Notifications"]
      ].map(([route, title]) => '<button type="button" onclick="ownerV2Navigate(\'' + route + '\')"><strong>' + safe(text(title)) + '</strong><span aria-hidden="true">›</span></button>').join("") + '</div>';
      return true;
    }
    const renderer = renderers[page];
    if (typeof renderer !== "function") { host.innerHTML = '<div class="owner-v2-empty">' + safe(text("This section is unavailable.")) + '</div>'; return false; }
    renderer(host);
    return true;
  }

  function routeManagementModule(section, options = {}) {
    if (!window.ownerV2ShellActive) return false;
    const routes = {
      dashboard: "", products: "products", categories: "categories", discounts: "discounts", ads: "banners", banners: "banners",
      "qr-inventory": "qr-inventory", inventory: "inventory",
      appearance: "settings-appearance", colors: "settings-appearance", "settings-appearance": "settings-appearance",
      "settings-information": "settings-information", "settings-notifications": "settings-notifications",
      "settings-delivery": "settings-delivery", "settings-security": "settings-security",
      "settings-backup": "settings-backup", "settings-staff-accounts": "employees", "customer-notifications": "customer-notifications",
      "store-settings": "settings", settings: "settings"
    };
    let target = routes[section];
    if (section === "products" && !options.forceRoute) {
      if (ownerProductMode === "form") target = "product-editor";
      else if (ownerProductMode === "categories") target = "categories";
      else if (ownerDashboardNavKey === "discounts") target = "discounts";
    }
    if (section === "alerts") { if (!isMainOwner() && !can("notifications")) return false; return setTab("alerts"); }
    if (target === undefined) { showToast(text("This destination is not available inside the new dashboard.")); return false; }
    if (section === "dashboard") { state.pageHistory = []; state.page = ""; state.tab = "home"; renderPage(); return true; }
    if (target === "categories" && !isMainOwner()) return false;
    if (target === "banners" && !isMainOwner()) return false;
    if (target === "discounts" && !(isMainOwner() || can("prices"))) return false;
    if (target === "qr-inventory" && !isMainOwner()) return false;
    if (["products", "product-editor"].includes(target) && !(isMainOwner() || can("products"))) return false;
    if (["inventory", "qr-inventory", "review", "transfers", "history"].includes(target) && !(isMainOwner() || can("inventory"))) return false;
    if (["settings-staff-accounts", "settings-appearance", "settings-information", "settings-notifications", "settings-delivery", "settings-security", "settings-backup", "customer-notifications"].includes(section) && !isMainOwner()) return false;
    ownerPanel = "phase2";
    if (state.page === "product-editor" && target === "products" && ownerProductMode !== "form") return navigateTo("");
    if (target !== state.page) navigateTo(target);
    else renderPage();
    return true;
  }

  function exitDashboard() {
    if (ownerProductMode === "form" && ownerProductWorkflowId) { showToast(text("Save or cancel the current product draft before leaving.")); return false; }
    stopCamera(); window.ownerV2ShellActive = false; window.ownerV2CurrentPage = "";
    document.querySelector(".app")?.classList.remove("owner-v2-active");
    if (typeof window.openView === "function") return window.openView("home");
    return false;
  }

  async function headerBack() {
    if (state.page === "product-editor" && ownerProductMode === "form" && ownerProductWorkflowId) {
      if (!await showOwnerConfirm(text("Discard this product draft and return?", "ڤێ پڕۆژەیا بەرهەمێ هەڵبوەشێنە و ڤەگەڕە؟", "هل تريد إلغاء مسودة المنتج والعودة؟"))) return false;
      if (typeof cancelProductEdit === "function") return cancelProductEdit();
      return false;
    }
    return state.page ? navigateTo("") : exitDashboard();
  }

  function renderProducts(content) {
    ownerDashboardNavKey = "products";
    ownerProductMode = ownerProductMode === "form" ? "form" : "list";
    if (state.productsLoading || state.productsBranchId !== selectedBranch()) {
      content.innerHTML = `${embeddedHeading("Products")}<div class="owner-v2-loading">${safe(text("Loading products for this store…"))}</div>`;
      return;
    }
    renderOwnerProducts(content);
  }
  function renderInventory(content) {
    if (!selectedBranch()) { content.innerHTML = `<div class="owner-v2-page-heading"><h2>${safe(text("Branch inventory"))}</h2></div><div class="owner-v2-empty">${safe(text("Choose a store above to view its inventory."))}</div>`; return; }
    const items = state.inventory?.items || [];
    content.innerHTML = `<div class="owner-v2-page-heading"><button onclick="ownerV2Navigate('')">‹</button><div><h2>${safe(text("Branch inventory"))}</h2><p>${safe(branchName(selectedBranch()))} · ${Number(state.inventory?.needsReview) || 0} ${safe(text("need review"))}</p></div><button class="owner-v2-icon-button" onclick="ownerV2Navigate('history')" aria-label="${safe(text("Stock history"))}">◷</button></div><div class="owner-v2-inline-actions"><button class="owner-v2-secondary" onclick="ownerV2Navigate('review')">${safe(text("Review quantities"))}</button><button class="owner-v2-secondary" onclick="ownerV2Navigate('history')">${safe(text("Stock history"))}</button></div><div class="owner-v2-inventory-list">${items.length ? items.map(item => `<article class="owner-v2-inventory-row" data-product-id="${safe(item.productId)}" data-qr="${safe(item.qrId)}"><div class="owner-v2-inventory-main"><img src="${safe(safeImageUrl(item.image))}" alt="" loading="lazy"><div><strong>${safe(item.productName)}</strong><small>${safe(item.size || text("One size"))} · ${safe(item.color || text("Color unspecified"))}</small><span class="${item.inventoryStatus === "confirmed" ? "confirmed" : "needs-review"}">${item.inventoryStatus === "confirmed" ? `${safe(text("Confirmed stock"))}: ${Number(item.quantity)}` : safe(text("Needs owner review · quantity unknown"))}</span></div></div>${item.inventoryStatus === "confirmed" ? `<div class="owner-v2-adjust-row"><input class="owner-v2-adjust-quantity" type="number" min="1" max="999999" step="1" inputmode="numeric" placeholder="${safe(text("Qty"))}" aria-label="${safe(text("Adjustment quantity"))}"><button onclick="ownerV2AdjustInventory(this,1)">+ ${safe(text("Add"))}</button><button class="remove" onclick="ownerV2AdjustInventory(this,-1)">− ${safe(text("Remove"))}</button></div>` : `<small class="owner-v2-muted">${safe(text("Exact stock stays unknown until reviewed."))}</small>`}</article>`).join("") : `<div class="owner-v2-empty">${safe(text("No branch variants are available."))}</div>`}</div>`;
    if (!state.inventory) { content.querySelector(".owner-v2-inventory-list").innerHTML = `<div class="owner-v2-loading">${safe(text("Loading branch inventory…"))}</div>`; }
  }

  function renderQrInventory(content) {
    if (!isMainOwner()) { content.innerHTML = `<div class="owner-v2-empty">${safe(text("QR Inventory is limited to the Main Owner."))}</div>`; return false; }
    content.innerHTML = `<div class="owner-v2-page-heading"><button type="button" onclick="ownerV2Navigate('')" aria-label="${safe(text("Back"))}">‹</button><div><h2>${safe(text("QR Inventory"))}</h2><p>${safe(selectedBranch() ? branchName(selectedBranch()) : text("Shared product variants and QR codes"))}</p></div></div><div id="ownerV2QrInventory" class="owner-v2-embedded-module owner-v2-qr-inventory"></div>`;
    const host = content.querySelector("#ownerV2QrInventory");
    if (typeof window.renderOwnerInventory !== "function") { host.innerHTML = `<div class="owner-v2-empty">${safe(text("QR Inventory is unavailable right now."))}</div>`; return false; }
    window.renderOwnerInventory(host);
    return true;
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
    content.innerHTML = `<div class="owner-v2-page-heading"><div><h2>${safe(text("Alerts"))}</h2><p>${unreadAlertCount()} ${safe(text("unread alerts"))} · ${alerts.length} ${safe(text("confirmed low-stock variants"))}</p></div><button class="owner-v2-icon-button" onclick="ownerV2RefreshAlerts()" aria-label="${safe(text("Refresh alerts"))}">↻</button></div><section class="owner-v2-smart-alert-embed"><div id="ownerV2SmartAlerts"></div></section>${isMainOwner() ? `<section class="owner-v2-thresholds"><strong>${safe(text("Low-stock alert thresholds"))}</strong>${state.branches.map(branch => `<label>${safe(branch.name)}<input type="number" min="0" max="1000000" step="1" value="${Number(thresholds[branch.id] ?? 5)}" data-threshold-branch="${safe(branch.id)}"><button onclick="ownerV2SaveThreshold(this)">${safe(text("Save"))}</button></label>`).join("")}</section>` : ""}<div class="owner-v2-alert-list">${alerts.map(item => `<article class="owner-v2-alert-row"><span class="${item.status === "out_of_stock" ? "critical" : "warning"}">${item.status === "out_of_stock" ? "!" : "◷"}</span><div><strong>${safe(item.productName)}</strong><small>${safe(branchName(item.branchId))} · ${safe(item.size || "—")} · ${safe(item.color || "—")}</small></div><b>${item.quantity == null ? safe(text("Low stock")) : `${Number(item.quantity)} ${safe(text("left"))}`}</b></article>`).join("")}${state.alerts?.error ? `<p class="owner-v2-error">${safe(state.alerts.error)}</p>` : ""}${state.alerts && !alerts.length ? `<div class="owner-v2-empty">${safe(text("No confirmed low-stock alerts."))}</div>` : ""}</div>`;
    const smartAlerts = content.querySelector("#ownerV2SmartAlerts");
    if (smartAlerts && typeof renderOwnerSmartAlerts === "function") renderOwnerSmartAlerts(smartAlerts, false);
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
    const actions = `${can("products") || isMainOwner() ? `<button onclick="ownerV2Navigate('products')">${safe(text("Products"))}<span>›</span></button><button onclick="ownerV2Navigate('categories')">${safe(text("Categories"))}<span>›</span></button>` : ""}${can("inventory") ? `<button onclick="ownerV2Navigate('inventory')">${safe(text("Branch inventory"))}<span>›</span></button><button onclick="ownerV2Navigate('history')">${safe(text("Stock history"))}<span>›</span></button>` : ""}${isMainOwner() ? `<button onclick="ownerV2Navigate('review')">${safe(text("Inventory review"))}<span>›</span></button>${can("inventory") ? `<button onclick="ownerV2Navigate('transfers')">${safe(text("Stock transfers"))}<span>›</span></button>` : ""}<button onclick="ownerV2Navigate('employees')">${safe(text("Employee accounts & permissions"))}<span>›</span></button>` : ""}${can("reports") ? `<button onclick="ownerV2Navigate('sales')">${safe(text("In-store sales report"))}<span>›</span></button>` : ""}<button class="logout" onclick="ownerV2Logout()">${safe(text("Log out"))}<span>↗</span></button>`;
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

  const phase3Pages = {
    "phase3-orders": ["orders", "orders", "Orders & Fulfillment", "داخوازی و گەهاندن", "الطلبات والتنفيذ", false],
    "phase3-sales": ["sales", "sales", "Sales", "فرۆتن", "المبيعات", false],
    "phase3-reports": ["reports", "reports", "Financial Reports", "راپۆرتێن دارایی", "التقارير المالية", false],
    "phase3-expenses": ["expenses", "expenses", "Expenses", "خەرجی", "المصروفات", true],
    "phase3-cash": ["cash-register", "cash_register", "Cash Register", "سندووقێ پارەیێ", "سجل النقدية", true],
    "phase3-suppliers": ["suppliers", "suppliers", "Suppliers", "دابینکەر", "الموردون", true],
    "phase3-purchases": ["purchases", "purchases", "Suppliers & Purchases", "دابینکەر و کڕین", "الموردون والمشتريات", true],
    "phase3-invoices": ["invoices", "invoices", "Receipts & Invoices", "پسوول و فاکتور", "الإيصالات والفواتير", true],
    "phase3-performance": ["performance", "performance", "Employee Performance", "کارایی کارمەندان", "أداء الموظفين", false],
    "phase3-permissions": ["permissions", "owner", "Employee Permissions", "مۆڵەتێن کارمەندان", "صلاحيات الموظفين", false],
  };
  const phase3Periods = [["day", "Today", "ئەمڕۆ", "اليوم"], ["week", "This week", "ڤێ هەفتەیێ", "هذا الأسبوع"], ["month", "This month", "ڤێ مانگێ", "هذا الشهر"], ["year", "This year", "ڤێ سالێ", "هذا العام"]];

  async function loadPhase3(page = state.page) {
    const config = phase3Pages[page]; if (!config) return false;
    const [route, permission, title] = config;
    if (permission !== "owner" && !can3(permission)) { state.phase3Data[page] = { error: text("This module is not included in your access permissions.", "ئەم بەشە ل مۆڵەتێن تەدا نینە.", "هذه الوحدة غير مدرجة ضمن صلاحياتك.") }; renderPage(); return false; }
    if (config[5] && !selectedBranch()) { state.phase3Data[page] = { needsBranch: true }; renderPage(); return false; }
    state.phase3Data[page] = null; renderPage();
    try {
      const query = new URLSearchParams(); if (selectedBranch()) query.set("branchId", selectedBranch());
      if (["phase3-sales", "phase3-reports", "phase3-performance"].includes(page)) query.set("period", state.phase3Period);
      const suffix = query.toString() ? `?${query}` : "";
      if (page === "phase3-permissions") state.phase3Data[page] = await api(`phase3/${route}`);
      else if (page === "phase3-purchases") {
        const [purchases, metadata] = await Promise.all([api(`phase3/purchases${suffix}`), api(`phase3/purchases/metadata${suffix}`)]);
        state.phase3Data[page] = { ...purchases, ...metadata };
      } else state.phase3Data[page] = await api(`phase3/${route}${suffix}`);
      if (state.page === page) renderPage(); return true;
    } catch (error) { state.phase3Data[page] = { error: error.message || text("Could not load this module.") }; if (state.page === page) renderPage(); return false; }
  }

  function phase3Heading(title, ku, ar) {
    return `<div class="owner-v2-page-heading"><button type="button" onclick="ownerV2Navigate('')" aria-label="${safe(text("Back", "ڤەگەڕان", "رجوع"))}">‹</button><div><h2>${safe(text(title, ku, ar))}</h2><p>${safe(selectedBranch() ? branchName(selectedBranch()) : text("Both stores", "هەردوو فرۆشگە", "كلا المتجرين"))}</p></div><button type="button" class="owner-v2-icon-button" onclick="ownerV2LoadPhase3()" aria-label="${safe(text("Refresh", "نویکرن", "تحديث"))}">↻</button></div>`;
  }

  function phase3PeriodMarkup() {
    return `<label class="owner-v2-p3-period">${safe(text("Report period", "ماوەی راپۆرتێ", "فترة التقرير"))}<select onchange="ownerV2SetPhase3Period(this.value)">${phase3Periods.map(([value, en, ku, ar]) => `<option value="${value}" ${state.phase3Period === value ? "selected" : ""}>${safe(text(en, ku, ar))}</option>`).join("")}</select></label>`;
  }

  function phase3Money(value) { return safe(formatPrice(Number(value) || 0)); }

  function phase3OrderMarkup(order) {
    return `<article class="owner-v2-p3-card"><div class="owner-v2-p3-card-head"><div><strong>#${safe(order.id)}</strong><small>${safe(new Date(order.createdAt).toLocaleString())} · ${safe(order.customer?.name || text("Customer details restricted", "وردەکاریێن کڕیار سنووردارن", "بيانات العميل محمية"))}</small></div><span class="owner-v2-p3-status">${safe(order.status)}</span></div>${order.customer ? `<p class="owner-v2-p3-muted">${safe(order.customer.phone)} · ${safe(order.customer.address || "—")} · ${safe(order.customer.deliveryMethod || "—")} · ${phase3Money(order.customer.deliveryFee)}</p>` : ""}<div class="owner-v2-p3-lines">${order.lines.map(line => {
      const fulfillments = Array.isArray(line.fulfillments) ? line.fulfillments : [];
      const remaining = Math.max(0, Number(line.remainingQuantity) || 0);
      const candidates = (line.candidates || []).filter(candidate => candidate.assigned && candidate.available);
      const mayReserve = can3("orders") && can("inventory");
      const options = candidates.map(candidate => `<option value="${safe(candidate.branchId)}" data-stock="${candidate.quantity == null ? "" : Number(candidate.quantity)}">${safe(branchName(candidate.branchId))}${candidate.quantity == null ? "" : ` · ${Number(candidate.quantity)} ${safe(text("available"))}`}</option>`).join("");
      const allocationMarkup = fulfillments.map(fulfillment => `<div class="owner-v2-p3-allocation"><div><strong>${safe(branchName(fulfillment.branchId))} · ${safe(fulfillment.status)}</strong><small>${safe(text("Reserved quantity"))}: ${Number(fulfillment.quantity)} · ${phase3Money(line.unitPrice)} × ${Number(fulfillment.quantity)} = ${phase3Money(line.unitPrice * Number(fulfillment.quantity))}${fulfillment.invoiceNumber ? ` · ${safe(text("Invoice"))} ${safe(fulfillment.invoiceNumber)}` : ""}</small></div><div class="owner-v2-p3-inline">${phase3NextStatus(fulfillment.status).map(next => `<button class="owner-v2-secondary" type="button" onclick="ownerV2Phase3Status('${safe(fulfillment.id)}','${safe(fulfillment.status)}','${next}')">${safe(text(next === "processing" ? "Start processing" : next === "shipped" ? "Mark shipped" : next === "delivered" ? "Mark delivered" : "Cancel reservation"))}</button>`).join("")}</div></div>`).join("");
      let reserveMarkup = "";
      if (remaining > 0 && mayReserve && options) reserveMarkup = `<div class="owner-v2-p3-inline owner-v2-p3-reserve"><select aria-label="${safe(text("Choose fulfillment store"))}" data-p3-branch onchange="ownerV2FulfillmentBranchChanged(this)">${options}</select><label>${safe(text("Reserve quantity"))}<input data-p3-quantity type="number" min="1" max="${Math.min(remaining, Number(candidates[0].quantity) || remaining)}" value="1" step="1" inputmode="numeric"></label><button class="owner-v2-primary" type="button" onclick="ownerV2ReserveOrderLine('${safe(order.id)}',${line.lineIndex},this)">${safe(text("Reserve & assign"))}</button></div>`;
      else if (remaining > 0 && mayReserve) reserveMarkup = `<p class="owner-v2-p3-warning">${safe(text("No confirmed stock is available for an assigned branch. Unknown quantities remain unavailable until reviewed.", "ستۆکا پشتڕاستکری بۆ لقەکێ نینە؛ ژمارێن نەزانراو ناهێنە بەکارئینان.", "لا يتوفر مخزون مؤكد للفرع؛ الكميات المجهولة لا تستخدم حتى مراجعتها."))}</p>`;
      else if (remaining > 0 && !mayReserve) reserveMarkup = `<p class="owner-v2-p3-muted">${safe(text("Order viewing is available, but inventory permission is required to reserve stock."))}</p>`;
      return `<div class="owner-v2-p3-line"><img src="${safe(safeImageUrl(line.image))}" alt="" loading="lazy"><div><strong>${safe(line.productName)}</strong><small>${safe(line.size || text("One size"))} · ${safe(line.color || "—")} · ${safe(text("Ordered quantity"))}: ${Number(line.quantity)} · ${safe(text("Remaining to assign"))}: ${remaining}</small><small>${phase3Money(line.unitPrice)} each · ${safe(text("Order line total"))}: ${phase3Money(line.unitPrice * Number(line.quantity))}</small><div class="owner-v2-p3-allocations">${allocationMarkup || `<small>${safe(text("No branch reservation yet."))}</small>`}</div>${reserveMarkup}</div></div>`;
    }).join("")}</div></article>`;
  }
  function phase3NextStatus(current) { return current === "reserved" ? ["processing", "cancelled"] : current === "processing" ? ["shipped", "cancelled"] : current === "shipped" ? ["delivered"] : []; }

  function phase3OrderAmount(order) { return (Array.isArray(order?.lines) ? order.lines : []).reduce((sum, line) => sum + (Number(line.unitPrice) || 0) * (Number(line.quantity) || 0), 0); }
  function phase3SetOrderFilter(filter) { state.phase3OrderFilter = filter; renderPage(); }
  function phase3OpenOrder(orderId) { state.phase3OrderId = String(orderId || ""); if (!state.phase3OrderId) return false; return navigateTo("phase3-order-detail"); }
  function phase3RenderOrders(content, data) {
    const orders = [...(Array.isArray(data?.orders) ? data.orders : [])].sort((a,b) => {
      const completed = order => ["delivered","completed","complete","cancelled","canceled","rejected"].includes(String(order?.status || "").toLowerCase());
      return Number(completed(a)) - Number(completed(b)) || (Date.parse(b.createdAt || "") || 0) - (Date.parse(a.createdAt || "") || 0);
    });
    const filters = [["all","All"],["new","New"],["processing","Processing"],["shipped","Shipped"],["history","Completed & Cancelled"]];
    const normalized = order => String(order?.status || "").trim().toLowerCase();
    const matches = order => state.phase3OrderFilter === "all" || (state.phase3OrderFilter === "new" ? ["new","pending"].includes(normalized(order)) : state.phase3OrderFilter === "history" ? ["delivered","completed","complete","cancelled","canceled","rejected"].includes(normalized(order)) : normalized(order) === state.phase3OrderFilter);
    const visible = orders.filter(matches);
    content.innerHTML = `${phase3Heading("Orders", "داخوازی", "الطلبات")}<div class="owner-v2-order-filters" role="group" aria-label="${safe(text("Filter orders"))}">${filters.map(([key,label]) => `<button type="button" class="${state.phase3OrderFilter === key ? "active" : ""}" aria-pressed="${state.phase3OrderFilter === key}" onclick="ownerV2SetOrderFilter('${key}')">${safe(text(label))}</button>`).join("")}</div><div class="owner-v2-order-list">${visible.map(order => { const line = (order.lines || []).find(item => item.image); const count = (order.lines || []).reduce((sum,item) => sum + (Number(item.quantity) || 0), 0); const date = order.createdAt && Number.isFinite(Date.parse(order.createdAt)) ? new Date(order.createdAt).toLocaleString() : "—"; return `<button class="owner-v2-order-summary" type="button" onclick="ownerV2OpenOrder('${safe(order.id)}')"><img src="${safe(safeImageUrl(line?.image || ""))}" alt="" loading="lazy"><span class="owner-v2-order-copy"><strong>Order #${safe(order.id)}</strong><small>${safe(date)} · ${count} ${safe(text(count === 1 ? "item" : "items"))}</small><b>${phase3Money(phase3OrderAmount(order))}</b></span><span class="owner-v2-order-status">${safe(order.status || text("Unknown status"))}</span><span aria-hidden="true">›</span></button>`; }).join("")}${data && !visible.length ? `<div class="owner-v2-empty">${safe(text(orders.length ? "No orders in this status." : "No eligible online orders are available.", "ڤێ چەشنە داخوازی نینن.", "لا توجد طلبات بهذه الحالة."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading branch orders…"))}</div>` : ""}</div>`;
  }
  function renderPhase3OrderDetail(content) {
    const order = (state.phase3Data["phase3-orders"]?.orders || []).find(item => String(item.id) === state.phase3OrderId);
    const heading = `<div class="owner-v2-page-heading"><button type="button" onclick="ownerV2Navigate('')" aria-label="${safe(text("Back"))}">‹</button><div><h2>${safe(text("Order Details"))}</h2><p>${safe(selectedBranch() ? branchName(selectedBranch()) : text("Both stores"))}</p></div></div>`;
    if (!order) { content.innerHTML = `${heading}<div class="owner-v2-empty">${safe(text("This order is not available in the selected store."))}</div>`; return; }
    content.innerHTML = `${heading}<div class="owner-v2-order-detail-meta"><strong>Order #${safe(order.id)}</strong><span>${safe(order.status || text("Unknown status"))}</span><small>${safe(order.createdAt && Number.isFinite(Date.parse(order.createdAt)) ? new Date(order.createdAt).toLocaleString() : "—")}</small><b>${phase3Money(phase3OrderAmount(order))}</b></div>${phase3OrderMarkup(order)}`;
  }

  function phase3RenderSales(content, data) {
    content.innerHTML = `${phase3Heading("Sales", "فرۆتن", "المبيعات")}${phase3PeriodMarkup()}<div class="owner-v2-stats"><article><strong>${Number(data?.summary?.transactions) || 0}</strong><small>${safe(text("Transactions", "مامەڵە", "المعاملات"))}</small></article><article><strong>${Number(data?.summary?.units) || 0}</strong><small>${safe(text("Units", "دانە", "القطع"))}</small></article><article><strong>${phase3Money(data?.summary?.revenueIqd)}</strong><small>${safe(text("Revenue", "داهات", "الإيراد"))}</small></article></div><div class="owner-v2-p3-list">${(data?.sales || []).map(sale => `<article class="owner-v2-p3-line"><img src="${safe(safeImageUrl(sale.image))}" alt="" loading="lazy"><div><strong>${safe(sale.productName)} · ${safe(sale.channel === "qr" ? text("QR sale", "فرۆتنا QR", "بيع QR") : text("Online fulfillment", "گەهاندنا ئینتەرنێت", "تنفيذ إلكتروني"))}</strong><small>${safe(branchName(sale.branchId))} · ${safe(sale.employeeName || "—")} · ${safe(sale.paymentMethod)} · ${Number(sale.quantity)} × ${phase3Money(sale.unitPrice)}</small><small>${safe(new Date(sale.createdAt).toLocaleString())} · ${safe(sale.invoiceNumber || "")}</small></div><b>${phase3Money(sale.total)}</b></article>`).join("")}${data && !data.sales?.length ? `<div class="owner-v2-empty">${safe(text("No sales in this period."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading sales…"))}</div>` : ""}</div>`;
  }

  function phase3RenderReports(content, data) {
    content.innerHTML = `${phase3Heading("Financial Reports", "راپۆرتێن دارایی", "التقارير المالية")}${phase3PeriodMarkup()}<section class="owner-v2-stats owner-v2-p3-financial"><article><small>${safe(text("Revenue", "داهات", "الإيراد"))}</small><strong>${phase3Money(data?.revenueIqd)}</strong></article><article><small>${safe(text("Known product cost", "تێچوونا بەرهەمێن زانای", "تكلفة المنتجات المعروفة"))}</small><strong>${phase3Money(data?.knownCostIqd)}</strong></article><article><small>${safe(text("Expenses", "خەرجی", "المصروفات"))}</small><strong>${phase3Money(data?.expensesIqd)}</strong></article><article><small>${safe(text("Net profit", "قازانجا پاک", "صافي الربح"))}</small><strong>${data?.netProfitIqd == null ? "—" : phase3Money(data.netProfitIqd)}</strong></article></section><div class="owner-v2-p3-note ${data?.costsComplete === false ? "warning" : ""}">${data?.costsComplete === false ? safe(text(`Net profit is withheld because purchase cost is unknown for ${Number(data.costUnknownUnits) || 0} sold units.`, `قازانجا پاک ناهێتە دیارکرن چونکی تێچوونا کڕینێ بۆ ${Number(data.costUnknownUnits) || 0} دانە نینە.`, `صافي الربح غير متاح لأن تكلفة الشراء غير معروفة لـ ${Number(data.costUnknownUnits) || 0} قطعة.`)) : safe(text("All recorded product costs are known for the selected period.", "هەمی تێچوونێن بەرهەمی یێن تۆمارکری بۆ ڤێ ماوەیێ دیارە.", "جميع تكاليف المنتجات المسجلة معروفة للفترة المحددة."))}</div><p class="owner-v2-p3-muted">${safe(text("Delivery charges are not allocated as revenue until the source records provide a branch-level amount.", "خەرجیێن گەهاندنێ وەک داهات ناهێنە دابەشکرن بێ داتایەکا لقێ.", "لا توزع رسوم التوصيل كإيراد حتى تتوفر بيانات خاصة بالفرع."))}</p>`;
  }

  function phase3RenderExpenses(content, data) {
    content.innerHTML = `${phase3Heading("Expenses", "خەرجی", "المصروفات")}<form class="owner-v2-p3-form" onsubmit="return false"><label>${safe(text("Expense category", "جۆرێ خەرجیێ", "فئة المصروف"))}<select id="p3ExpenseCategory"><option value="rent">${safe(text("Rent", "کرێ", "الإيجار"))}</option><option value="salary">${safe(text("Salaries", "مووچە", "الرواتب"))}</option><option value="electricity">${safe(text("Electricity", "کارەبا", "الكهرباء"))}</option><option value="transportation">${safe(text("Transportation", "گواستن", "النقل"))}</option><option value="custom">${safe(text("Custom", "تر", "مخصص"))}</option></select></label><label>${safe(text("Description", "شەرح", "الوصف"))}<input id="p3ExpenseDescription" maxlength="240"></label><label>${safe(text("Amount (IQD)", "بڕ (IQD)", "المبلغ (IQD)"))}<input id="p3ExpenseAmount" type="number" min="1" step="1" inputmode="numeric"></label><label>${safe(text("Payment method", "شێوازی پارەدان", "طريقة الدفع"))}<select id="p3ExpenseMethod"><option value="cash">${safe(text("Cash", "کاش", "نقداً"))}</option><option value="visa">Visa</option><option value="fib">FIB</option><option value="bank_transfer">${safe(text("Bank transfer", "حەواڵە", "تحويل مصرفي"))}</option></select></label><button class="owner-v2-primary" onclick="ownerV2CreateExpense()">${safe(text("Save expense", "خەرجی پاشەکەفت بکە", "حفظ المصروف"))}</button></form><div class="owner-v2-p3-list">${(data?.expenses || []).map(row => `<article class="owner-v2-p3-card owner-v2-p3-row"><div><strong>${safe(row.description)}</strong><small>${safe(text(row.category))} · ${safe(row.paymentMethod)} · ${safe(new Date(row.createdAt).toLocaleString())}</small></div><b>${phase3Money(row.amountIqd)}</b></article>`).join("")}${data && !data.expenses?.length ? `<div class="owner-v2-empty">${safe(text("No expenses recorded for this store."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading expenses…"))}</div>` : ""}</div>`;
  }

  function phase3RenderCash(content, data) {
    const open = data?.open; const movements = open?.movements || [];
    content.innerHTML = `${phase3Heading("Cash Register", "سندووقێ پارەیێ", "سجل النقدية")}<div class="owner-v2-p3-note">${safe(text("One open register is allowed per branch. Closing records the counted balance and discrepancy.", "بۆ هەر لقەکێ تەنێ سندووقەک دکارە ڤەکری بیت. داخستن بڕێ ژمێری و جیاوازیێ تۆمار دکەت.", "يسمح بسجل نقدي مفتوح واحد لكل فرع. يسجل الإغلاق الرصيد المعدود والفرق."))}</div>${open ? `<section class="owner-v2-p3-card"><strong>${safe(text("Open Register", "سندووقێ ڤەکری", "السجل المفتوح"))}</strong><div class="owner-v2-p3-kpis"><span>${safe(text("Opening", "دەستپێک", "الافتتاح"))}<b>${phase3Money(open.openingBalanceIqd)}</b></span><span>${safe(text("Expected now", "ئێستا پێشبینی", "المتوقع الآن"))}<b>${phase3Money(open.expectedBalanceIqd)}</b></span></div><form class="owner-v2-p3-form compact" onsubmit="return false"><label>${safe(text("Deposit or withdrawal", "زێدەکرن یان ڤەگێڕان", "إيداع أو سحب"))}<select id="p3CashType" onchange="ownerV2CashTypeChanged(this.value)"><option value="deposit">${safe(text("Deposit", "زێدەکرن", "إيداع"))}</option><option value="withdrawal">${safe(text("Withdrawal", "ڤەگێڕان", "سحب"))}</option></select></label><label>${safe(text("Amount (IQD)", "بڕ (IQD)", "المبلغ (IQD)"))}<input id="p3CashMovementAmount" type="number" min="1" step="1"></label><button class="owner-v2-secondary" onclick="ownerV2CashMovement()">${safe(text("Record movement", "مامەڵە تۆمار بکە", "تسجيل الحركة"))}</button></form><form class="owner-v2-p3-form compact" onsubmit="return false"><label>${safe(text("Counted closing balance (IQD)", "بڕێ داخستنێ (IQD)", "الرصيد المعدود عند الإغلاق (IQD)"))}<input id="p3CashCloseAmount" type="number" min="0" step="1"></label><button class="owner-v2-primary" onclick="ownerV2CloseCashRegister()">${safe(text("Close register", "سندووق داخە", "إغلاق السجل"))}</button></form><div class="owner-v2-p3-list">${movements.map(row => `<div class="owner-v2-p3-row"><span>${safe(row.type)} · ${safe(new Date(row.createdAt).toLocaleString())}</span><b>${row.direction === "in" ? "+" : "−"}${phase3Money(row.amountIqd)}</b></div>`).join("")}</div></section>` : `<form class="owner-v2-p3-form" onsubmit="return false"><label>${safe(text("Opening balance (IQD)", "بڕێ دەستپێک (IQD)", "الرصيد الافتتاحي (IQD)"))}<input id="p3CashOpeningAmount" type="number" min="0" step="1"></label><button class="owner-v2-primary" onclick="ownerV2OpenCashRegister()">${safe(text("Open register", "سندووق ڤەکە", "فتح السجل"))}</button></form>`}<h3 class="owner-v2-p3-subheading">${safe(text("Recent registers", "سندووقێن نێزیک", "السجلات الأخيرة"))}</h3><div class="owner-v2-p3-list">${(data?.registers || []).filter(row => row.closedAt).slice(0,8).map(row => `<article class="owner-v2-p3-card owner-v2-p3-row"><div><strong>${safe(new Date(row.openedAt).toLocaleString())}</strong><small>${safe(text("Expected", "پێشبینی", "المتوقع"))}: ${phase3Money(row.expectedBalanceIqd)} · ${safe(text("Counted", "ژمێری", "المعدود"))}: ${phase3Money(row.closingCountIqd)} · ${safe(text("Difference", "جیاوازی", "الفرق"))}: ${phase3Money(row.discrepancyIqd)}</small></div></article>`).join("")}</div>`;
  }

  function phase3RenderSuppliers(content, data) {
    content.innerHTML = `${phase3Heading("Suppliers", "دابینکەر", "الموردون")}<form class="owner-v2-p3-form" onsubmit="return false"><label>${safe(text("Supplier name", "ناڤێ دابینکەری", "اسم المورد"))}<input id="p3SupplierName" maxlength="120"></label><label>${safe(text("Contact name", "ناڤێ پەیوەندیێ", "اسم جهة الاتصال"))}<input id="p3SupplierContact" maxlength="120"></label><label>${safe(text("Phone", "مۆبایل", "الهاتف"))}<input id="p3SupplierPhone" maxlength="60"></label><label>${safe(text("Email", "ئیمەیڵ", "البريد الإلكتروني"))}<input id="p3SupplierEmail" type="email" maxlength="160"></label><label>${safe(text("Notes", "تێبینی", "ملاحظات"))}<input id="p3SupplierNotes" maxlength="500"></label><button class="owner-v2-primary" onclick="ownerV2CreateSupplier()">${safe(text("Save supplier", "دابینکەر پاشەکەفت بکە", "حفظ المورد"))}</button></form><div class="owner-v2-p3-list">${(data?.suppliers || []).map(row => `<article class="owner-v2-p3-card owner-v2-p3-row"><div><strong>${safe(row.name)}</strong><small>${safe(row.contactName)} · ${safe(row.phone)} · ${safe(row.email)}</small><small>${safe(text("Invoiced", "فاکتورکرای", "المفوتر"))}: ${phase3Money(row.invoicedIqd)} · ${safe(text("Paid", "هاتییە دان", "المدفوع"))}: ${phase3Money(row.paidIqd)} · ${safe(text("Balance", "ماوە", "الرصيد"))}: ${phase3Money(row.balanceIqd)}</small></div><span class="owner-v2-p3-status">${row.active ? safe(text("Active", "چالاک", "نشط")) : safe(text("Inactive", "ناچالاک", "غير نشط"))}</span></article>`).join("")}${data && !data.suppliers?.length ? `<div class="owner-v2-empty">${safe(text("No suppliers saved for this store."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading suppliers…"))}</div>` : ""}</div>`;
  }

  function phase3RenderPurchases(content, data) {
    const productOptions = (data?.products || []).flatMap(product => (product.variants || []).map(variant => `<option value="${safe(`${product.id}|${variant.qrId}`)}">${safe(product.name)} · ${safe(variant.size || "—")} · ${safe(variant.color || "—")}</option>`)).join("");
    const supplierOptions = (data?.suppliers || []).map(row => `<option value="${safe(row.id)}">${safe(row.name)}</option>`).join("");
    content.innerHTML = `${phase3Heading("Suppliers & Purchases", "دابینکەر و کڕین", "الموردون والمشتريات")}<p class="owner-v2-p3-note">${safe(text("Enter unit costs exactly as shown on the supplier invoice. Stock changes only after goods are received and the branch quantity is confirmed.", "تێچوویا دانەیێ وەک ل فاکتورا دابینکەری هاتییە بنڤیسە. ستۆک تەنێ پشتی وەرگرتنا کاڵای و پشتڕاستکرنا لقێ دگۆڕیت.", "أدخل تكلفة الوحدة كما هي في فاتورة المورد. لا يتغير المخزون إلا بعد استلام البضاعة وتأكيد كمية الفرع."))}</p><form class="owner-v2-p3-form" onsubmit="return false"><label>${safe(text("Supplier", "دابینکەر", "المورد"))}<select id="p3PurchaseSupplier"><option value="">${safe(text("Choose supplier"))}</option>${supplierOptions}</select></label><label>${safe(text("Supplier invoice number", "ژمارا فاکتورا دابینکەری", "رقم فاتورة المورد"))}<input id="p3SupplierInvoiceNo" maxlength="80"></label><label>${safe(text("Product variant", "وەشانا بەرهەمی", "نسخة المنتج"))}<select id="p3PurchaseVariant"><option value="">${safe(text("Choose a saved product variant"))}</option>${productOptions}</select></label><label>${safe(text("Ordered quantity", "ژمارا داخوازی", "الكمية المطلوبة"))}<input id="p3PurchaseQuantity" type="number" min="1" step="1"></label><label>${safe(text("Actual unit cost (IQD)", "تێچوویا ڕاستەقینە (IQD)", "تكلفة الوحدة الفعلية (IQD)"))}<input id="p3PurchaseUnitCost" type="number" min="0" step="1"></label><button class="owner-v2-primary" onclick="ownerV2CreatePurchase()">${safe(text("Save purchase invoice", "فاکتورا کڕینێ پاشەکەفت بکە", "حفظ فاتورة الشراء"))}</button></form><div class="owner-v2-p3-list">${(data?.purchases || []).map(purchase => `<article class="owner-v2-p3-card"><div class="owner-v2-p3-card-head"><div><strong>${safe(purchase.supplierName)} · ${safe(purchase.supplierInvoiceNumber)}</strong><small>${safe(purchase.status)} · ${safe(new Date(purchase.createdAt).toLocaleString())}</small></div><b>${phase3Money(purchase.balanceIqd)}</b></div><div class="owner-v2-p3-lines">${purchase.lines.map(line => `<div class="owner-v2-p3-line" data-p3-item-id="${safe(line.id)}" data-p3-purchase-id="${safe(purchase.id)}"><div><strong>${safe(line.productName)}</strong><small>${safe(line.size)} · ${safe(line.color)} · ${safe(line.receivedQuantity)}/${safe(line.orderedQuantity)} · ${phase3Money(line.unitCostIqd)} ${safe(text("per unit"))}</small></div>${line.receivedQuantity < line.orderedQuantity ? `<div class="owner-v2-p3-inline"><input aria-label="${safe(text("Received quantity"))}" data-p3-receive max="${line.orderedQuantity - line.receivedQuantity}" min="1" type="number" value="${line.orderedQuantity - line.receivedQuantity}"><button class="owner-v2-secondary" onclick="ownerV2ReceivePurchaseItem(this)">${safe(text("Receive goods"))}</button></div>` : `<span class="owner-v2-p3-status">${safe(text("Received"))}</span>`}</div>`).join("")}<div class="owner-v2-p3-inline"><input type="number" min="1" step="1" data-p3-pay-amount placeholder="${safe(text("Payment amount (IQD)"))}"><select data-p3-pay-method><option value="bank_transfer">${safe(text("Bank transfer"))}</option><option value="cash">${safe(text("Cash"))}</option><option value="visa">Visa</option><option value="fib">FIB</option></select><button class="owner-v2-secondary" onclick="ownerV2PayPurchase(this,'${safe(purchase.id)}')">${safe(text("Record payment"))}</button></div></article>`).join("")}${data && !data.purchases?.length ? `<div class="owner-v2-empty">${safe(text("No purchase invoices recorded for this store."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading purchases…"))}</div>` : ""}</div>`;
  }

  function phase3RenderInvoices(content, data) {
    if (state.invoice) {
      const invoice = state.invoice;
      content.innerHTML = `${phase3Heading("Invoice", "فاکتور", "الفاتورة")}<article class="owner-v2-p3-card owner-v2-p3-invoice"><p class="owner-v2-kicker">SHIVAN SHOP</p><h3>${safe(invoice.invoiceNumber)}</h3><p>${safe(invoice.branchName)} · ${safe(new Date(invoice.issuedAt).toLocaleString())}</p><p>${safe(text("Employee", "کارمەند", "الموظف"))}: ${safe(invoice.actorName || text("Account"))} (${safe(invoice.actorId)}) · ${safe(text("Payment", "پارەدان", "الدفع"))}: ${safe(invoice.paymentMethod)}</p>${(invoice.items?.items || []).map(item => `<div class="owner-v2-p3-row"><span>${safe(item.name)} · ${safe(item.size)} · ${safe(item.color)} × ${Number(item.quantity)}</span><b>${phase3Money(item.totalIqd)}</b></div>`).join("")}<hr><div class="owner-v2-p3-row"><strong>${safe(text("Subtotal", "کۆیا بەرهەمان", "المجموع الفرعي"))}</strong><strong>${phase3Money(invoice.subtotalIqd)}</strong></div><div class="owner-v2-p3-inline"><button class="owner-v2-primary" onclick="window.print()">${safe(text("Print / Save PDF", "چاپ / پاشەکەفت وەک PDF", "طباعة / حفظ PDF"))}</button><button class="owner-v2-secondary" onclick="ownerV2ShareInvoice()">${safe(text("Share invoice", "فاکتور هاوبەش بکە", "مشاركة الفاتورة"))}</button><button class="owner-v2-secondary" onclick="ownerV2CloseInvoice()">${safe(text("Back to invoices", "ڤەگەڕە بۆ فاکتورا", "العودة للفواتير"))}</button></div></article>`;
      return;
    }
    content.innerHTML = `${phase3Heading("Receipts & Invoices", "پسوول و فاکتور", "الإيصالات والفواتير")}<div class="owner-v2-p3-list">${(data?.invoices || []).map(invoice => `<button type="button" class="owner-v2-p3-card owner-v2-p3-invoice-row" onclick="ownerV2ViewInvoice('${safe(invoice.id)}')"><span><strong>${safe(invoice.invoiceNumber)}</strong><small>${safe(invoice.branchName)} · ${safe(invoice.sourceType === "qr_sale" ? text("In-store sale") : text("Online order"))} · ${safe(new Date(invoice.issuedAt).toLocaleString())}</small></span><b>${phase3Money(invoice.subtotalIqd)} ›</b></button>`).join("")}${data && !data.invoices?.length ? `<div class="owner-v2-empty">${safe(text("No invoices have been issued yet."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading invoices…"))}</div>` : ""}</div>`;
  }

  function phase3RenderPerformance(content, data) {
    content.innerHTML = `${phase3Heading("Employee Performance", "کارایی کارمەندان", "أداء الموظفين")}${phase3PeriodMarkup()}<div class="owner-v2-p3-list">${(data?.employees || []).map(row => `<article class="owner-v2-p3-card owner-v2-p3-row"><div><strong>${safe(row.employeeName)}</strong><small>${safe(text("QR sales", "فرۆتنێن QR", "مبيعات QR"))}: ${Number(row.qrSales)} · ${safe(text("Online orders completed", "داخوازیێن تەمامکری", "الطلبات المكتملة"))}: ${Number(row.onlineFulfillments)} · ${safe(text("Items sold", "بەرهەمێن فرۆشی", "القطع المباعة"))}: ${Number(row.units)}</small></div><b>${phase3Money(row.revenueIqd)}</b></article>`).join("")}${data && !data.employees?.length ? `<div class="owner-v2-empty">${safe(text("No employee sales are recorded for this period."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading performance…"))}</div>` : ""}</div>`;
  }

  function phase3RenderPermissions(content, data) {
    content.innerHTML = `${phase3Heading("Employee Permissions", "مۆڵەتێن کارمەندان", "صلاحيات الموظفين")}<p class="owner-v2-p3-note">${safe(text("Only the Main Owner can grant Phase 3 access. Existing employee accounts and branch assignments are preserved.", "تەنێ خاوەنێ سەرەکی دکارە مۆڵەتان بدەت. هژمار و لقێن کارمەندان دهێنە پاراستن.", "المالك الرئيسي فقط يمكنه منح صلاحيات المرحلة الثالثة. تبقى حسابات الموظفين وتعييناتهم كما هي."))}</p><div class="owner-v2-p3-list">${(data?.employees || []).map(employee => `<article class="owner-v2-p3-card owner-v2-p3-employee" data-p3-staff-id="${safe(employee.id)}"><strong>${safe(employee.name)} · ${safe(branchName(employee.branchId))}</strong><small>${safe(employee.identifier)}${employee.disabled ? ` · ${safe(text("Disabled", "ناچالاک", "معطل"))}` : ""}</small><div class="owner-v2-p3-permissions">${(data?.permissions || []).map(permission => `<label><input type="checkbox" data-p3-permission="${safe(permission)}" ${employee.permissions.includes(permission) ? "checked" : ""}>${safe(text(permission.replaceAll("_", " ")))}</label>`).join("")}</div><button class="owner-v2-primary" onclick="ownerV2SavePhase3Permissions(this)">${safe(text("Save permissions", "مۆڵەتان پاشەکەفت بکە", "حفظ الصلاحيات"))}</button></article>`).join("")}${data && !data.employees?.length ? `<div class="owner-v2-empty">${safe(text("No employee accounts exist yet."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading employees…"))}</div>` : ""}</div>`;
  }

  function renderPhase3(content) {
    const config = phase3Pages[state.page]; if (!config) return;
    const data = state.phase3Data[state.page];
    if (data?.needsBranch) { content.innerHTML = `${phase3Heading(config[2], config[3], config[4])}<div class="owner-v2-empty">${safe(text("Choose a store from the top selector to continue.", "بۆ بەردەوامبوون ل ژێرە لقەکێ هەلبژێرە.", "اختر متجراً من القائمة أعلاه للمتابعة."))}</div>`; return; }
    if (data?.error) { content.innerHTML = `${phase3Heading(config[2], config[3], config[4])}<div class="owner-v2-empty"><strong>${safe(text("This section could not be opened."))}</strong><p>${safe(data.error)}</p><button class="owner-v2-secondary" onclick="ownerV2LoadPhase3()">${safe(text("Retry"))}</button></div>`; return; }
    if (state.page === "phase3-orders") return phase3RenderOrders(content, data);
    if (state.page === "phase3-sales") return phase3RenderSales(content, data);
    if (state.page === "phase3-reports") return phase3RenderReports(content, data);
    if (state.page === "phase3-expenses") return phase3RenderExpenses(content, data);
    if (state.page === "phase3-cash") return phase3RenderCash(content, data);
    if (state.page === "phase3-suppliers") return phase3RenderSuppliers(content, data);
    if (state.page === "phase3-purchases") return phase3RenderPurchases(content, data);
    if (state.page === "phase3-invoices") return phase3RenderInvoices(content, data);
    if (state.page === "phase3-performance") return phase3RenderPerformance(content, data);
    return phase3RenderPermissions(content, data);
  }

  const phase4Pages = {
    "phase4-settings": ["config", "Rewards & exchange rules"],
    "phase4-promos": ["promos", "Discounts & promo codes"],
    "phase4-customers": ["customers", "Customer management"],
    "phase4-alerts": ["notifications", "Smart alerts & preferences"],
    "phase4-couriers": ["couriers", "Delivery & couriers"],
    "phase4-exchanges": ["exchanges", "Exchanges"],
  };
  async function loadPhase4(page = state.page) {
    if (page === "phase4-appearance") { navigateTo("settings-appearance"); return true; }
    const config = phase4Pages[page]; if (!config) return false;
    if (!isMainOwner() && page !== "phase4-alerts" && !(page === "phase4-customers" && can("customer_information"))) { state.phase4Data[page] = { error: text("This module is limited to authorized accounts.") }; renderPage(); return false; }
    state.phase4Data[page] = null; renderPage();
    try {
      const suffix = state.role === "owner" && selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : "";
      state.phase4Data[page] = await api(`phase4/${config[0]}${page === "phase4-customers" ? `?q=${encodeURIComponent(state.phase4Query || "")}` : suffix}`);
      if (page === "phase4-settings") state.phase4Config = state.phase4Data[page]?.config || null;
      if (state.page === page) renderPage(); return true;
    } catch (error) { state.phase4Data[page] = { error: error.message || text("This section could not be loaded.") }; if (state.page === page) renderPage(); return false; }
  }
  function phase4Heading(title) { return `<div class="owner-v2-page-heading"><button type="button" onclick="ownerV2Navigate('')" aria-label="${safe(text("Back"))}">‹</button><div><h2>${safe(text(title))}</h2><p>${safe(selectedBranch() ? branchName(selectedBranch()) : text("Both stores"))}</p></div><button type="button" class="owner-v2-icon-button" onclick="ownerV2LoadPhase4()" aria-label="${safe(text("Refresh"))}">↻</button></div>`; }
  function renderPhase4Couriers(config, data) {
    const couriers = data?.couriers || [], assignments = data?.assignments || [];
    const branchOptions = `<option value="shop1">${safe(text("Shivan Shop 1"))}</option><option value="shop2">${safe(text("Shivan Shop 2"))}</option>`;
    return `${phase4Heading(config[1])}<div class="owner-v2-inline-actions"><button class="owner-v2-secondary" onclick="ownerV2Navigate('settings-delivery')">${safe(text("Manage delivery zones and fees"))}</button></div>${isMainOwner() ? `<form class="owner-v2-p3-form" onsubmit="return false"><label>${safe(text("Store"))}<select id="p4CourierBranch">${branchOptions.replace(`value="${selectedBranch()}"`, `value="${selectedBranch()}" selected`)}</select></label><label>${safe(text("Courier name"))}<input id="p4CourierName" maxlength="120"></label><label>${safe(text("Phone"))}<input id="p4CourierPhone" maxlength="60"></label><button class="owner-v2-primary" onclick="ownerV2CreateCourier()">${safe(text("Save courier"))}</button></form>` : ""}<h3 class="owner-v2-p4-subheading">${safe(text("Courier accounts"))}</h3><div class="owner-v2-p3-list">${couriers.map(row => `<article class="owner-v2-p3-card owner-v2-p4-courier-editor"><div class="owner-v2-p3-card-head"><div><strong>${safe(row.name)}</strong><small>${safe(branchName(row.branchId))} · ${safe(row.phone || text("No phone recorded"))}</small></div><span class="owner-v2-p3-status">${safe(row.active ? text("Active") : text("Inactive"))}</span></div>${isMainOwner() ? `<label>${safe(text("Name"))}<input data-p4-courier-name value="${safe(row.name)}" maxlength="120"></label><label>${safe(text("Phone"))}<input data-p4-courier-phone value="${safe(row.phone || "")}" maxlength="60"></label><div class="owner-v2-p4-actions"><button class="owner-v2-secondary" onclick="ownerV2UpdateCourier('${safe(row.id)}',this)">${safe(text("Save details"))}</button><button class="owner-v2-secondary" onclick="ownerV2SetCourierActive('${safe(row.id)}',${!row.active})">${safe(row.active ? text("Deactivate") : text("Activate"))}</button></div>` : ""}</article>`).join("")}${data && !couriers.length ? `<div class="owner-v2-empty">${safe(text("No couriers are configured."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading couriers…"))}</div>` : ""}</div><h3 class="owner-v2-p4-subheading">${safe(text("Active delivery assignments"))}</h3><div class="owner-v2-p3-list">${assignments.map(row => { const options = couriers.filter(courier => courier.active && courier.branchId === row.branchId).map(courier => `<option value="${safe(courier.id)}" ${courier.id === row.courierId ? "selected" : ""}>${safe(courier.name)}</option>`).join(""); return `<article class="owner-v2-p3-card owner-v2-p4-assignment"><div class="owner-v2-p3-card-head"><div><strong>${safe(row.productName)} · ${Number(row.quantity)} ${safe(text("items"))}</strong><small>${safe(row.orderId)} · ${safe(branchName(row.branchId))} · ${safe(text(row.status))}</small></div><span class="owner-v2-p3-status">${safe(row.courierName || text("Unassigned"))}</span></div><label>${safe(text("Assign courier"))}<select data-p4-assignment-courier><option value="">${safe(text("Unassigned"))}</option>${options}</select></label><button class="owner-v2-secondary" onclick="ownerV2AssignCourier('${safe(row.fulfillmentId)}',this)">${safe(text("Save assignment"))}</button></article>`; }).join("")}${data && !assignments.length ? `<div class="owner-v2-empty">${safe(text("No active deliveries need a courier."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading delivery assignments…"))}</div>` : ""}</div>`;
  }
  function renderPhase4(content) {
    const config = phase4Pages[state.page]; const data = state.phase4Data[state.page];
    if (state.page === "phase4-appearance") return;
    if (!config) return;
    if (data?.error) { content.innerHTML = `${phase4Heading(config[1])}<div class="owner-v2-empty"><strong>${safe(text("This section could not be opened."))}</strong><p>${safe(data.error)}</p><button class="owner-v2-secondary" onclick="ownerV2LoadPhase4()">${safe(text("Retry"))}</button></div>`; return; }
    if (state.page === "phase4-settings") {
      const c = data?.config || {};
      content.innerHTML = `${phase4Heading(config[1])}<p class="owner-v2-p3-note">${safe(text("Rewards have no default rates. They remain off until every value is configured and activated. Exchanges also remain off until the Main Owner configures a period and enables them."))}</p><form class="owner-v2-p3-form" onsubmit="return false"><label><span>${safe(text("Points earned per spend amount"))}</span><input id="p4EarnPoints" type="number" min="1" value="${c.earning_points ?? ""}" placeholder="—"></label><label><span>${safe(text("Spend amount in IQD"))}</span><input id="p4EarnSpend" type="number" min="1" value="${c.earning_spend_iqd ?? ""}" placeholder="—"></label><label><span>${safe(text("Value per point in IQD"))}</span><input id="p4PointValue" type="number" min="1" value="${c.point_value_iqd ?? ""}" placeholder="—"></label><label><span>${safe(text("Minimum points to redeem"))}</span><input id="p4MinPoints" type="number" min="1" value="${c.minimum_redeem_points ?? ""}" placeholder="—"></label><label><span>${safe(text("Points expiration · days"))}</span><input id="p4ExpireDays" type="number" min="1" max="3650" value="${c.points_expire_days ?? ""}" placeholder="—"></label><label class="owner-v2-p4-toggle"><input id="p4RewardsEnabled" type="checkbox" ${c.rewards_enabled ? "checked" : ""}>${safe(text("Activate customer rewards"))}</label><label class="owner-v2-p4-toggle"><input id="p4CombineDiscounts" type="checkbox" ${c.combine_product_discounts ? "checked" : ""}>${safe(text("Allow promotion plus product discount"))}</label><label class="owner-v2-p4-toggle"><input id="p4CombinePromos" type="checkbox" ${c.combine_promotions ? "checked" : ""}>${safe(text("Allow promotions across combined eligibility"))}</label><label class="owner-v2-p4-toggle"><input id="p4CombinePoints" type="checkbox" ${c.combine_points ? "checked" : ""}>${safe(text("Allow points with a promo code"))}</label><label><span>${safe(text("Exchange period · days"))}</span><input id="p4ExchangeDays" type="number" min="1" max="365" value="${c.exchange_period_days ?? ""}" placeholder="—"></label><label class="owner-v2-p4-toggle"><input id="p4ExchangeEnabled" type="checkbox" ${c.exchange_enabled ? "checked" : ""}>${safe(text("Activate exchanges · no customer refunds"))}</label><button class="owner-v2-primary" onclick="ownerV2SavePhase4Config()">${safe(text("Save settings"))}</button></form>`;
      return;
    }
    if (state.page === "phase4-promos") {
      const promos = data?.promos || [];
      content.innerHTML = `${phase4Heading(config[1])}<form class="owner-v2-p3-form" onsubmit="return false"><label>${safe(text("Promo code"))}<input id="p4PromoCode" maxlength="40" autocomplete="off"></label><label>${safe(text("Discount type"))}<select id="p4PromoType"><option value="percent">${safe(text("Percentage"))}</option><option value="fixed">${safe(text("Fixed amount · IQD"))}</option></select></label><label>${safe(text("Amount"))}<input id="p4PromoAmount" type="number" min="1" step="1"></label><label>${safe(text("Minimum eligible order · IQD"))}<input id="p4PromoMinimum" type="number" min="0" value="0" step="1"></label><label>${safe(text("Target"))}<select id="p4PromoTarget"><option value="all">${safe(text("All products"))}</option><option value="product">${safe(text("Product ID"))}</option><option value="category">${safe(text("Category"))}</option><option value="customer">${safe(text("Customer account ID"))}</option></select></label><label>${safe(text("Target ID · when required"))}<input id="p4PromoTargetId" maxlength="120"></label><label>${safe(text("Stores"))}<select id="p4PromoBranch"><option value="both">${safe(text("Both stores"))}</option><option value="shop1">Shivan Shop 1</option><option value="shop2">Shivan Shop 2</option></select></label><label>${safe(text("Starts"))}<input id="p4PromoStarts" type="datetime-local"></label><label>${safe(text("Expires"))}<input id="p4PromoExpires" type="datetime-local"></label><label>${safe(text("Total uses · blank unlimited"))}<input id="p4PromoMax" type="number" min="1" step="1"></label><label>${safe(text("Uses per customer · blank unlimited"))}<input id="p4PromoPerCustomer" type="number" min="1"></label><label class="owner-v2-p4-toggle"><input id="p4PromoCombineDiscount" type="checkbox">${safe(text("May combine with product discount (also requires global rule)"))}</label><label class="owner-v2-p4-toggle"><input id="p4PromoCombinePoints" type="checkbox">${safe(text("May combine with points (also requires global rule)"))}</label><button class="owner-v2-primary" onclick="ownerV2CreatePromo()">${safe(text("Create promotion"))}</button></form><div class="owner-v2-p3-list">${promos.map(promo => `<article class="owner-v2-p3-card"><div class="owner-v2-p3-card-head"><div><strong>${safe(promo.code)} · ${promo.discountType === "percent" ? `${promo.amount}%` : phase3Money(promo.amount)}</strong><small>${safe(promo.targetType)} · ${safe(promo.branchScope)} · ${Number(promo.uses)} / ${promo.maxUses ?? "∞"}</small><small>${safe(promo.startsAt)} – ${safe(promo.expiresAt)}</small></div><button class="owner-v2-secondary" type="button" onclick="ownerV2SetPromoActive('${safe(promo.id)}',${!promo.active})">${safe(promo.active ? text("Pause") : text("Activate"))}</button></div></article>`).join("")}${data && !promos.length ? `<div class="owner-v2-empty">${safe(text("No promotions have been created."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading promotions…"))}</div>` : ""}</div>`;
      return;
    }
    if (state.page === "phase4-customers") {
      const customer = data?.customer; const customers = data?.customers || [];
      content.innerHTML = `${phase4Heading(config[1])}${customer ? `<article class="owner-v2-p3-card"><h3>${safe(customer.name)}</h3><p>${safe(customer.identifier)}</p><div class="owner-v2-p4-summary"><span>${safe(text("Orders"))}: ${Number(customer.orderCount)}</span><span>${safe(text("Spend"))}: ${phase3Money(customer.spendIqd)}</span>${customer.pointsBalance == null ? "" : `<span>${safe(text("Points"))}: ${Number(customer.pointsBalance)}</span>`}</div><label>${safe(text("Name"))}<input id="p4CustomerName" value="${safe(customer.name)}"></label><label>${safe(text("Contact"))}<input id="p4CustomerContact" value="${safe(customer.identifier)}"></label>${isMainOwner() ? `<button class="owner-v2-primary" onclick="ownerV2SaveCustomer('${safe(customer.id)}')">${safe(text("Save profile"))}</button>` : ""}<h3>${safe(text("Order history"))}</h3>${(customer.orders || []).map(order => `<article class="owner-v2-p3-row"><div><strong>${safe(order.id)}</strong><small>${safe(order.status || "—")} · ${safe(order.date || order.createdAt || "—")}</small></div><b>${phase3Money(order.total)}</b></article>`).join("")}${isMainOwner() && customer.pointsBalance != null ? `<h3>${safe(text("Rewards history"))}</h3>${(customer.pointsHistory || []).map(row => `<article class="owner-v2-p3-row"><div><strong>${safe(text(row.type))} · ${Number(row.points) > 0 ? "+" : ""}${Number(row.points)}</strong><small>${safe(row.orderId || row.expiresAt || row.createdAt || "")}</small></div></article>`).join("") || `<p class="owner-v2-p3-muted">${safe(text("No points activity yet."))}</p>`}` : ""}</article>` : `<form class="owner-v2-p3-inline" onsubmit="return ownerV2SearchCustomers(event)"><input id="p4CustomerSearch" value="${safe(state.phase4Query || "")}" placeholder="${safe(text("Search by name or contact"))}"><button class="owner-v2-primary">${safe(text("Search"))}</button></form><div class="owner-v2-p3-list">${customers.map(row => `<button type="button" class="owner-v2-p3-card owner-v2-p3-invoice-row" onclick="ownerV2OpenCustomer('${safe(row.id)}')"><span><strong>${safe(row.name)}</strong><small>${safe(row.identifier)} · ${Number(row.orderCount)} ${safe(text("orders"))}</small></span><b>${phase3Money(row.spendIqd)} ›</b></button>`).join("")}${data && !customers.length ? `<div class="owner-v2-empty">${safe(text("No customers match this search."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading customer records…"))}</div>` : ""}</div>`}`;
      return;
    }
    if (state.page === "phase4-alerts") {
      const eventTypes = ["new_order","sales","low_stock","out_of_stock","employee_activity","stock_transfer","discount_expiring","discount_expired","exchange"];
      content.innerHTML = `${phase4Heading(config[1])}<form class="owner-v2-p4-preferences" onsubmit="return false">${eventTypes.map(type => `<label><input type="checkbox" data-p4-event="${type}" ${data?.preferences?.[type] !== false ? "checked" : ""}>${safe(text(type.replaceAll("_", " ")))}</label>`).join("")}<button class="owner-v2-primary" onclick="ownerV2SavePhase4Preferences()">${safe(text("Save preferences"))}</button></form><div class="owner-v2-p3-list">${(data?.alerts || []).map(alert => `<article class="owner-v2-p3-card owner-v2-p3-row"><div><strong>${safe(alert.title)} · ${safe(alert.detail)}</strong><small>${safe(alert.branchId ? branchName(alert.branchId) : text("Both stores"))} · ${safe(alert.createdAt)}</small></div><span class="owner-v2-p3-status">${safe(alert.type.replaceAll("_", " "))}</span></article>`).join("")}${data && !data.alerts?.length ? `<div class="owner-v2-empty">${safe(text("No alerts match your preferences."))}</div>` : data === null ? `<div class="owner-v2-loading">${safe(text("Loading alerts…"))}</div>` : ""}</div>`;
      return;
    }
    if (state.page === "phase4-couriers") {
      content.innerHTML = renderPhase4Couriers(config, data);
      return;
    }    if (state.page === "phase4-exchanges") {
      const exchanges = data?.exchanges || []; const c = state.phase4Config;
      content.innerHTML = `${phase4Heading(config[1])}${!data?.enabled ? `<div class="owner-v2-p3-note warning">${safe(text("Exchanges are disabled. Configure and activate them in Rewards & exchange rules before this panel is available."))}</div><button class="owner-v2-secondary" onclick="ownerV2Navigate('phase4-settings')">${safe(text("Open exchange settings"))}</button>` : `<p class="owner-v2-p3-note">${safe(text("Exchanges only · no customer refunds. Both store quantities must be confirmed; only delivered order items within the configured period are eligible."))}</p><form class="owner-v2-p3-form" onsubmit="return false"><label>${safe(text("Order ID"))}<input id="p4ExchangeOrder"></label><label>${safe(text("Fulfillment ID"))}<input id="p4ExchangeFulfillment"></label><label>${safe(text("Store"))}<select id="p4ExchangeBranch"><option value="shop1">Shivan Shop 1</option><option value="shop2">Shivan Shop 2</option></select></label><label>${safe(text("Returned product ID"))}<input id="p4ExchangeSourceProduct"></label><label>${safe(text("Returned QR variant ID"))}<input id="p4ExchangeSourceQr"></label><label>${safe(text("Returned quantity"))}<input id="p4ExchangeSourceQty" type="number" min="1"></label><label>${safe(text("Replacement product ID"))}<input id="p4ExchangeReplacementProduct"></label><label>${safe(text("Replacement QR variant ID"))}<input id="p4ExchangeReplacementQr"></label><label>${safe(text("Replacement quantity"))}<input id="p4ExchangeReplacementQty" type="number" min="1"></label><label>${safe(text("Price difference payment"))}<select id="p4ExchangePaymentMethod"><option value="not_required">${safe(text("No payment required"))}</option><option value="cash">Cash</option><option value="visa">Visa</option><option value="fib">FIB</option><option value="bank_transfer">${safe(text("Bank transfer"))}</option></select></label><button class="owner-v2-primary" onclick="ownerV2CreateExchange()">${safe(text("Confirm exchange"))}</button></form>`}<div class="owner-v2-p3-list">${exchanges.map(row => `<article class="owner-v2-p3-card"><strong>${safe(row.orderId)} · ${safe(branchName(row.branchId))}</strong><small>${safe(row.sourceProductId)} × ${Number(row.sourceQuantity)} → ${safe(row.replacementProductId)} × ${Number(row.replacementQuantity)} · Δ ${phase3Money(row.priceDifferenceIqd)}</small></article>`).join("")}${data?.enabled && !exchanges.length ? `<div class="owner-v2-empty">${safe(text("No exchanges have been recorded."))}</div>` : ""}</div>`;
    }
  }
  async function phase4Action(path, body, success, method = "POST") { try { await api(`phase4/${path}`, { method, body: JSON.stringify(body) }); showToast(text(success)); await loadPhase4(); return true; } catch (error) { showToast(error.message || text("The change could not be saved.")); return false; } }
  const phase4Value = id => document.getElementById(id)?.value ?? "";
  async function savePhase4Config() {
    if (!isMainOwner()) return false;
    const body = { rewardsEnabled: document.getElementById("p4RewardsEnabled")?.checked === true, earningPoints: phase4Value("p4EarnPoints"), earningSpendIqd: phase4Value("p4EarnSpend"), pointValueIqd: phase4Value("p4PointValue"), minimumRedeemPoints: phase4Value("p4MinPoints"), pointsExpireDays: phase4Value("p4ExpireDays"), combineProductDiscounts: document.getElementById("p4CombineDiscounts")?.checked === true, combinePromotions: document.getElementById("p4CombinePromos")?.checked === true, combinePoints: document.getElementById("p4CombinePoints")?.checked === true, exchangeEnabled: document.getElementById("p4ExchangeEnabled")?.checked === true, exchangePeriodDays: phase4Value("p4ExchangeDays"), requestId: id() };
    const ok = await phase4Action("config", body, "Phase 4 settings saved.", "PUT"); return ok;
  }
  async function createPromo() {
    const iso = value => value ? new Date(value).toISOString() : "";
    const body = { code: phase4Value("p4PromoCode"), discountType: phase4Value("p4PromoType"), amount: phase4Value("p4PromoAmount"), minimumOrderIqd: phase4Value("p4PromoMinimum"), targetType: phase4Value("p4PromoTarget"), targetId: phase4Value("p4PromoTargetId"), branchScope: phase4Value("p4PromoBranch"), startsAt: iso(phase4Value("p4PromoStarts")), expiresAt: iso(phase4Value("p4PromoExpires")), maxUses: phase4Value("p4PromoMax"), maxUsesPerCustomer: phase4Value("p4PromoPerCustomer"), combineProductDiscounts: document.getElementById("p4PromoCombineDiscount")?.checked === true, combinePoints: document.getElementById("p4PromoCombinePoints")?.checked === true, requestId: id() };
    return phase4Action("promos", body, "Promotion saved.");
  }
  async function setPromoActive(promoId, active) { return phase4Action(`promos/${encodeURIComponent(promoId)}`, { active, requestId: id() }, active ? "Promotion activated." : "Promotion paused.", "PATCH"); }
  async function searchCustomers(event) { event?.preventDefault(); state.phase4Query = phase4Value("p4CustomerSearch").trim(); return loadPhase4("phase4-customers"); }
  async function openCustomer(customerId) { state.phase4CustomerId = customerId; state.phase4Data["phase4-customers"] = await api(`phase4/customers/${encodeURIComponent(customerId)}`); renderPage(); }
  async function saveCustomer(customerId) { return phase4Action(`customers/${encodeURIComponent(customerId)}`, { name: phase4Value("p4CustomerName"), identifier: phase4Value("p4CustomerContact"), requestId: id() }, "Customer profile updated.", "PATCH"); }
  async function savePhase4Preferences() { const preferences = [...document.querySelectorAll("[data-p4-event]")].map(input => ({ eventType: input.dataset.p4Event, enabled: input.checked })); return phase4Action(`notifications${selectedBranch() ? `?branchId=${encodeURIComponent(selectedBranch())}` : ""}`, { branchId: selectedBranch(), preferences, requestId: id() }, "Notification preferences saved.", "PUT"); }
  async function createCourier() { return phase4Action("couriers", { branchId: phase4Value("p4CourierBranch"), name: phase4Value("p4CourierName"), phone: phase4Value("p4CourierPhone"), requestId: id() }, "Courier saved."); }
  async function updateCourier(courierId, button) { const card = button?.closest(".owner-v2-p4-courier-editor"); if (!card) return false; return phase4Action(`couriers/${encodeURIComponent(courierId)}`, { name: card.querySelector("[data-p4-courier-name]")?.value || "", phone: card.querySelector("[data-p4-courier-phone]")?.value || "", requestId: id() }, "Courier details saved.", "PATCH"); }
  async function setCourierActive(courierId, active) { return phase4Action(`couriers/${encodeURIComponent(courierId)}`, { active, requestId: id() }, active ? "Courier activated." : "Courier deactivated.", "PATCH"); }
  async function assignCourier(fulfillmentId, button) { const card = button?.closest(".owner-v2-p4-assignment"); const courierId = card?.querySelector("[data-p4-assignment-courier]")?.value || ""; if (!card) return false; return phase4Action("couriers/assign", { fulfillmentId, courierId, requestId: id() }, courierId ? "Courier assigned." : "Courier assignment removed."); }
  async function createExchange() { return phase4Action("exchanges", { orderId: phase4Value("p4ExchangeOrder"), fulfillmentId: phase4Value("p4ExchangeFulfillment"), branchId: phase4Value("p4ExchangeBranch"), sourceProductId: phase4Value("p4ExchangeSourceProduct"), sourceQrId: phase4Value("p4ExchangeSourceQr"), sourceQuantity: phase4Value("p4ExchangeSourceQty"), replacementProductId: phase4Value("p4ExchangeReplacementProduct"), replacementQrId: phase4Value("p4ExchangeReplacementQr"), replacementQuantity: phase4Value("p4ExchangeReplacementQty"), priceDifferencePaymentMethod: phase4Value("p4ExchangePaymentMethod"), requestId: id() }, "Exchange recorded."); }

  async function phase3Action(path, body, success, method = "POST") {
    try { await api(`phase3/${path}`, { method, body: JSON.stringify(body) }); showToast(text(success, success, success)); const page = state.page === "phase3-order-detail" ? "phase3-orders" : state.page; await loadPhase3(page); if (state.page === "phase3-order-detail") renderPage(); return true; }
    catch (error) { showToast(error.message || text("The change could not be saved.")); return false; }
  }
  const phase3Value = id => document.getElementById(id)?.value ?? "";
  async function phase3ReserveOrderLine(orderId, lineIndex, button) {
    const row = button?.closest(".owner-v2-p3-reserve");
    const branchId = row?.querySelector("[data-p3-branch]")?.value;
    const quantity = Number(row?.querySelector("[data-p3-quantity]")?.value);
    if (!branchId) return showToast(text("Choose a store first."));
    if (!Number.isSafeInteger(quantity) || quantity < 1) return showToast(text("Enter a whole reservation quantity greater than zero."));
    return phase3Action("orders/fulfill", { orderId, lineIndex, branchId, quantity, requestId: id() }, text("Order item reserved."));
  }
  function phase3FulfillmentBranchChanged(select) { const input = select?.closest(".owner-v2-p3-reserve")?.querySelector("[data-p3-quantity]"); if (!input) return false; const option = select.selectedOptions?.[0]; const stock = Number(option?.dataset.stock); const max = Number.isSafeInteger(stock) && stock > 0 ? stock : Number(input.max); input.max = String(max); if (Number(input.value) > max) input.value = String(max); return true; }
  async function phase3Status(fulfillmentId, expectedStatus, status) { return phase3Action("orders/status", { fulfillmentId, expectedStatus, status, requestId: id() }, text("Order fulfillment updated.")); }
  async function phase3CreateExpense() { return phase3Action("expenses", { branchId: selectedBranch(), category: phase3Value("p3ExpenseCategory"), description: phase3Value("p3ExpenseDescription"), amountIqd: Number(phase3Value("p3ExpenseAmount")), paymentMethod: phase3Value("p3ExpenseMethod"), requestId: id() }, text("Expense saved.")); }
  async function phase3OpenCash() { return phase3Action("cash-register/open", { branchId: selectedBranch(), openingBalanceIqd: Number(phase3Value("p3CashOpeningAmount")), requestId: id() }, text("Cash register opened.")); }
  async function phase3CashMovement() { const type = phase3Value("p3CashType"); return phase3Action("cash-register/movement", { branchId: selectedBranch(), direction: type === "deposit" ? "in" : "out", type, amountIqd: Number(phase3Value("p3CashMovementAmount")), requestId: id() }, text("Cash movement recorded.")); }
  async function phase3CloseCash() { const register = state.phase3Data[state.page]?.open; if (!register) return false; return phase3Action("cash-register/close", { branchId: selectedBranch(), registerId: register.id, closingCountIqd: Number(phase3Value("p3CashCloseAmount")), requestId: id() }, text("Register closed and discrepancy recorded.")); }
  async function phase3CreateSupplier() { return phase3Action("suppliers", { branchId: selectedBranch(), name: phase3Value("p3SupplierName"), contactName: phase3Value("p3SupplierContact"), phone: phase3Value("p3SupplierPhone"), email: phase3Value("p3SupplierEmail"), notes: phase3Value("p3SupplierNotes"), requestId: id() }, text("Supplier saved.")); }
  async function phase3CreatePurchase() {
    const [productId, qrId] = phase3Value("p3PurchaseVariant").split("|");
    if (!productId || !qrId) return showToast(text("Choose a saved product variant."));
    return phase3Action("purchases", { branchId: selectedBranch(), supplierId: phase3Value("p3PurchaseSupplier"), supplierInvoiceNumber: phase3Value("p3SupplierInvoiceNo"), lines: [{ productId, qrId, quantity: Number(phase3Value("p3PurchaseQuantity")), unitCostIqd: Number(phase3Value("p3PurchaseUnitCost")) }], requestId: id() }, text("Purchase invoice saved."));
  }
  async function phase3ReceivePurchaseItem(button) { const row = button?.closest("[data-p3-item-id]"); return phase3Action("purchases/receive", { purchaseId: row?.dataset.p3PurchaseId, itemId: row?.dataset.p3ItemId, quantity: Number(row?.querySelector("[data-p3-receive]")?.value), requestId: id() }, text("Received goods added to confirmed branch inventory.")); }
  async function phase3PayPurchase(button, purchaseId) { const row = button?.closest(".owner-v2-p3-card"); return phase3Action("purchases/pay", { purchaseId, amountIqd: Number(row?.querySelector("[data-p3-pay-amount]")?.value), paymentMethod: row?.querySelector("[data-p3-pay-method]")?.value, requestId: id() }, text("Supplier payment recorded.")); }
  async function phase3SavePermissions(button) { const card = button?.closest("[data-p3-staff-id]"); if (!card) return false; const permissions = [...card.querySelectorAll("[data-p3-permission]:checked")].map(input => input.dataset.p3Permission); return phase3Action("permissions", { staffId: card.dataset.p3StaffId, permissions, requestId: id() }, text("Employee permissions saved."), "PUT"); }
  async function phase3ViewInvoice(invoiceId) { try { state.invoice = (await api(`phase3/invoices/${encodeURIComponent(invoiceId)}`)).invoice; renderPage(); } catch (error) { showToast(error.message || text("Invoice could not be loaded.")); } }
  function phase3CloseInvoice() { state.invoice = null; loadPhase3(); }
  async function phase3ShareInvoice() { const invoice = state.invoice; if (!invoice) return false; const summary = `${invoice.invoiceNumber}\n${invoice.branchName}\n${new Date(invoice.issuedAt).toLocaleString()}\n${phase3Money(invoice.subtotalIqd)}`; try { if (navigator.share) await navigator.share({ title: invoice.invoiceNumber, text: summary }); else await navigator.clipboard.writeText(summary); showToast(text("Invoice details shared.")); return true; } catch { return false; } }
  function phase3SetPeriod(value) { if (!phase3Periods.some(period => period[0] === value)) return false; state.phase3Period = value; return loadPhase3(); }
  function phase3CashTypeChanged(value) { const amount = document.getElementById("p3CashMovementAmount"); if (amount) amount.setAttribute("aria-label", value === "deposit" ? text("Deposit amount") : text("Withdrawal amount")); }
  function phase3Reload() { state.phase3Data[state.page] = null; return loadPhase3(); }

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
    return `<article class="owner-v2-sale-card" data-max-stock="${max}"><div class="owner-v2-sale-head">${image}<div><h3>${safe(variant.productName)}</h3><p>${safe(text("Size"))}: ${safe(variant.size || text("One size"))} · ${safe(text("Color"))}: ${safe(variant.colorName || variant.color || "—")}</p><small>${stockLabel}</small></div></div><div class="owner-v2-branch-availability">${branchKeys.map(branchId => { const item = data.branches[branchId]; const assignedHere = assigned === "both" || assigned === branchId; const available = assignedHere && item.inventoryStatus === "confirmed" && Number(item.quantity) > 0; return `<span class="${available ? "available" : "unavailable"}">${available ? "✓" : "×"} ${safe(branchName(branchId))}${item.inventoryStatus !== "confirmed" && assignedHere ? ` · ${safe(text("Needs review"))}` : item.inventoryStatus === "confirmed" ? ` · ${Number(item.quantity)}` : ` · ${safe(text("Not assigned"))}`}</span>`; }).join("")}</div>${state.role === "owner" ? `<label class="owner-v2-sale-branch">${safe(text("Confirm selling store"))}<select id="ownerV2SaleBranch" onchange="ownerV2SelectSaleBranch(this.value)"><option value="">${safe(text("Choose a store"))}</option>${availableBranches.map(branchId => `<option value="${safe(branchId)}" ${selected === branchId ? "selected" : ""}>${safe(branchName(branchId))}</option>`).join("")}</select></label>` : `<div class="owner-v2-sale-branch">${safe(text("Assigned store"))}: ${safe(branchName(state.selectedBranchId))}</div>`}<label class="owner-v2-sale-branch">${safe(text("Payment method"))}<select id="ownerV2SalePayment" onchange="ownerV2SelectSalePayment(this.value)"><option value="not_recorded" ${state.paymentMethod === "not_recorded" ? "selected" : ""}>${safe(text("Not recorded"))}</option><option value="cash" ${state.paymentMethod === "cash" ? "selected" : ""}>${safe(text("Cash"))}</option><option value="visa" ${state.paymentMethod === "visa" ? "selected" : ""}>${safe(text("Visa"))}</option><option value="fib" ${state.paymentMethod === "fib" ? "selected" : ""}>FIB</option><option value="bank_transfer" ${state.paymentMethod === "bank_transfer" ? "selected" : ""}>${safe(text("Bank transfer"))}</option></select></label><div class="owner-v2-sale-price"><span>${safe(text("Unit price"))}</span><strong>${safe(formatPrice(Number(variant.unitPrice)))}</strong>${variant.discountPercent ? `<small><s>${safe(formatPrice(Number(variant.originalPrice)))}</s> · −${Number(variant.discountPercent)}%</small>` : ""}</div><label class="owner-v2-sale-qty">${safe(text("Quantity"))}<input id="ownerV2SaleQuantity" type="number" min="1" max="${max}" value="1" inputmode="numeric" ${max < 1 || (state.role === "owner" && !selected) ? "disabled" : ""} oninput="ownerV2UpdateTotal()"></label><div class="owner-v2-sale-total"><span>${safe(text("Sale total"))}</span><strong id="ownerV2SaleTotal">${safe(formatPrice(Number(variant.unitPrice)))}</strong></div><button class="owner-v2-primary" id="ownerV2ConfirmSale" onclick="ownerV2ConfirmSale()" ${max < 1 || (state.role === "owner" && !selected) ? "disabled" : ""}>${safe(text("Confirm Sale"))}</button></article>`;
  }

  function selectSaleBranch(branchId) { state.selectedSaleBranchId = branchId; if (state.variant) { const host = document.getElementById("ownerV2Content"); if (host) renderScan(host); } }
  function selectSalePayment(method) { if (["cash", "visa", "fib", "bank_transfer", "not_recorded"].includes(method)) state.paymentMethod = method; }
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
      await api("sales", { method: "POST", body: JSON.stringify({ branchId, productId: variant.productId, qrId: variant.qrId, quantity, paymentMethod: state.paymentMethod, operationId: id() }) });
      state.variant = null; state.selectedSaleBranchId = ""; state.saving = false; showToast(text("Sale confirmed and branch inventory updated."));
      setTab("scan"); return true;
    } catch (error) { state.saving = false; showToast(error.message || text("The sale was not confirmed. Check stock and try again.")); if (button) button.disabled = false; return false; }
  }


  function editProduct(button) {
    const productId = button?.dataset.productId; if (!productId) return false;
    if (ownerPanelHasPendingWork()) { showToast(text("Finish the current Owner change first.")); return false; }
    renderOwnerPanel("products"); editOwnerProduct(productId); return true;
  }

  async function saveReviewLegacy(button) { return saveReview(button); }
  function navigateTo(page) {
    if (page === "phase4-appearance") page = "settings-appearance";
    if (page === "qr-inventory" && !isMainOwner()) { showToast(text("QR Inventory is limited to the Main Owner.")); return false; }
    if (["inventory", "qr-inventory", "review", "transfers", "history"].includes(page) && !(isMainOwner() || can("inventory"))) { showToast(text("This module is not included in your access permissions.")); return false; }
    const isLeavingProductDraft = state.page === "product-editor" && ownerProductMode === "form" && ownerProductWorkflowId && page !== "product-editor";
    if (isLeavingProductDraft) { showToast(text("Save or cancel the current product draft before changing sections.")); return false; }
    let restorePosition = null;
    if (!page) {
      const previous = state.pageHistory.pop();
      state.page = previous?.page || ""; state.tab = previous?.tab || "home"; restorePosition = previous?.scroll || null;
    } else if (page !== state.page) state.pageHistory.push({ page: state.page, tab: state.tab, scroll: { windowY: window.scrollY || 0, appY: document.getElementById("mainApp")?.scrollTop || 0, contentY: document.getElementById("ownerV2Content")?.scrollTop || 0 } });
    state.page = page;
    if (page === "phase3-orders" || page === "phase3-order-detail") state.tab = "orders";
    if (page === "product-editor") ownerProductMode = "form";
    stopCamera(); renderPage();
    requestAnimationFrame(() => {
      const content = document.getElementById("ownerV2Content");
      const app = document.getElementById("mainApp");
      if (restorePosition) { if (app) app.scrollTop = restorePosition.appY || 0; if (content) content.scrollTop = restorePosition.contentY || 0; window.scrollTo(0, restorePosition.windowY || 0); }
      else { if (app) app.scrollTop = 0; if (content) content.scrollTop = 0; window.scrollTo(0, 0); }
    });
    if (page === "inventory") loadInventory();
    else if (page === "review") loadReview();
    else if (page === "transfers") { if (!state.products.length) loadProducts().then(loadTransfers); else loadTransfers(); }
    else if (page === "history") loadActivity();
    else if (["products", "product-editor", "categories", "discounts"].includes(page)) loadProducts();
    else if (page === "sales") loadSales();
    else if (page.startsWith("phase3-")) loadPhase3(page);
    else if (page.startsWith("phase4-")) loadPhase4(page);
    return true;
  }

  async function refresh() {
    if (!await refreshFlag()) return false;
    if (ownerPanel !== "phase2") return true;
    const box = document.getElementById("ownerPanelSectionContent");
    if (!box?.isConnected) return true;
    return renderDashboard(box);
  }
  function logoutFromV2() {
    stopCamera(); ownerV2FeatureEnabled = false; window.ownerV2ShellActive = false; window.ownerV2CurrentPage = "";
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
  window.ownerV2RouteModule = routeManagementModule;
  window.ownerV2CurrentPage = "";
  window.ownerV2QrInventoryActive = () => window.ownerV2ShellActive === true && window.ownerV2CurrentPage === "qr-inventory";
  window.ownerV2Back = () => navigateTo("");
  window.ownerV2Exit = exitDashboard;
  window.ownerV2HeaderBack = headerBack;
  window.ownerV2Navigate = navigateTo;

  window.ownerV2EditProduct = editProduct;
  window.ownerV2AdjustInventory = adjustInventory;
  window.ownerV2SaveReview = saveReviewLegacy;
  window.ownerV2RefreshAlerts = refreshAlerts;
  window.ownerV2SaveThreshold = saveThreshold;
  window.ownerV2SubmitTransfer = submitTransfer;
  window.ownerV2SelectSaleBranch = selectSaleBranch;
  window.ownerV2SelectSalePayment = selectSalePayment;
  window.ownerV2UpdateTotal = updateTotal;
  window.ownerV2ConfirmSale = confirmSale;
  window.ownerV2ToggleTorch = toggleTorch;
  window.ownerV2LoadPhase3 = phase3Reload;
  window.ownerV2LoadPhase4 = () => loadPhase4();
  window.ownerV2SavePhase4Config = savePhase4Config;
  window.ownerV2CreatePromo = createPromo;
  window.ownerV2SetPromoActive = setPromoActive;
  window.ownerV2SearchCustomers = searchCustomers;
  window.ownerV2OpenCustomer = openCustomer;
  window.ownerV2SaveCustomer = saveCustomer;
  window.ownerV2SavePhase4Preferences = savePhase4Preferences;
  window.ownerV2CreateCourier = createCourier;
  window.ownerV2UpdateCourier = updateCourier;
  window.ownerV2SetCourierActive = setCourierActive;
  window.ownerV2AssignCourier = assignCourier;
  window.ownerV2CreateExchange = createExchange;
  window.ownerV2ReserveOrderLine = phase3ReserveOrderLine;
  window.ownerV2FulfillmentBranchChanged = phase3FulfillmentBranchChanged;
  window.ownerV2Phase3Status = phase3Status;
  window.ownerV2SetPhase3Period = phase3SetPeriod;
  window.ownerV2SetOrderFilter = phase3SetOrderFilter;
  window.ownerV2OpenOrder = phase3OpenOrder;
  window.ownerV2CreateExpense = phase3CreateExpense;
  window.ownerV2OpenCashRegister = phase3OpenCash;
  window.ownerV2CashMovement = phase3CashMovement;
  window.ownerV2CloseCashRegister = phase3CloseCash;
  window.ownerV2CashTypeChanged = phase3CashTypeChanged;
  window.ownerV2CreateSupplier = phase3CreateSupplier;
  window.ownerV2CreatePurchase = phase3CreatePurchase;
  window.ownerV2ReceivePurchaseItem = phase3ReceivePurchaseItem;
  window.ownerV2PayPurchase = phase3PayPurchase;
  window.ownerV2SavePhase3Permissions = phase3SavePermissions;
  window.ownerV2ViewInvoice = phase3ViewInvoice;
  window.ownerV2CloseInvoice = phase3CloseInvoice;
  window.ownerV2ShareInvoice = phase3ShareInvoice;

  const init = () => { if ((isOwner() || isStaffSession()) && ownerPanel === "dashboard") refreshFlag(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true }); else setTimeout(init, 0);
})();
