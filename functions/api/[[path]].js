import { handleOwnerDashboardPhase3 } from "../owner-dashboard-phase3.js";
import { handleOwnerDashboardPhase4, handleCustomerPhase4, preparePhase4OrderTerms } from "../owner-dashboard-phase4.js";

const OWNER_IDENTIFIER = "07502342153";
const COOKIE_NAME = "shivan_session";
const SESSION_SECONDS = 60 * 60 * 24 * 30;
const OWNER_APPEARANCE_KEY = "shivan_shop_owner_appearance";
const OWNER_SMART_ALERTS_KEY = "shivan_shop_owner_alerts";
const OWNER_NOTIFICATION_PREFERENCES_KEY = "shivan_shop_owner_notification_preferences";
const OWNER_NOTIFICATION_EVENT_TYPES = ["new_order","low_stock","out_of_stock","discount_expiring","discount_expired"];
const STAFF_PERMISSION_KEYS = Object.freeze(["orders","products","inventory","prices","reports","customer_information","notifications"]);
const PRODUCT_PRICE_FIELDS = Object.freeze(["price","discount","discountPercent","discountTimerEnabled","discountEndsAt"]);
const PRODUCT_INVENTORY_FIELDS = Object.freeze(["stock","variants","sizes","colors","colorNames"]);
const MAX_DELIVERY_ZONE_FEE_IQD = 10000000;
const SHOP_KEYS = new Set([
  "shivan_shop_products",
  "shivan_shop_ads",
  "shivan_shop_ios_onboarding_images",
  "shivan_shop_owner_appearance",
  "shivan_shop_owner_alerts",
  "shivan_shop_owner_notification_preferences",
  "shivan_shop_categories",
  "shivan_shop_category_meta",
  "shivan_shop_category_renames",
  "shivan_shop_deleted_categories",
]);
const USER_KEYS = new Set(["cart", "favorites", "settings", "support"]);
const OWNER_CATEGORY_KEYS = new Set(["shivan_shop_categories", "shivan_shop_category_meta", "shivan_shop_category_renames", "shivan_shop_deleted_categories"]);
const PRODUCTS_KEY = "shivan_shop_products";
const INVENTORY_OPERATION_PREFIX = "inventory-op:";
// D1's row limit is 2,000,000 bytes. Base64 adds roughly one third, so leave
// room for JSON, key, and timestamp bytes instead of approaching the hard cap.
const MAX_SHOP_IMAGE_BYTES = 1_300_000;
const MAX_RECEIPT_IMAGE_BYTES = 1_000_000;

const json = (value, status = 200, extraHeaders = {}) => new Response(JSON.stringify(value), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders },
});

const error = (message, status = 400) => json({ error: message }, status);

const OWNER_SAVE_LOG_FIELDS = new Set([
  "method", "mime", "bytes", "payloadBytes", "productCount", "imageCount", "status", "code", "elapsedMs", "d1Success", "storage", "r2Success",
]);

function ownerSaveRequestId(request) {
  const supplied = String(request.headers.get("X-Client-Request-ID") || "");
  return /^[A-Za-z0-9_-]{12,80}$/.test(supplied) ? supplied : crypto.randomUUID();
}

function logOwnerSave(stage, requestId, details = {}) {
  if (!requestId) return;
  const safeDetails = Object.fromEntries(Object.entries(details).filter(([key, value]) =>
    OWNER_SAVE_LOG_FIELDS.has(key) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean"),
  ));
  console.info("[shivan-shop-owner-save]", JSON.stringify({ stage, requestId, ...safeDetails }));
}

function d1FailureCode(exception) {
  const code = String(exception?.code || "").toUpperCase();
  if (/^SQLITE_(?:TOOBIG|FULL|BUSY|LOCKED|READONLY|CONSTRAINT)$/.test(code)) return `D1_${code.slice(7)}`;
  const message = String(exception?.message || "");
  if (/SQLITE_TOOBIG|too big|too large/i.test(message)) return "D1_VALUE_TOO_LARGE";
  if (/SQLITE_FULL|database or disk is full/i.test(message)) return "D1_STORAGE_FULL";
  if (/SQLITE_BUSY|database is locked/i.test(message)) return "D1_BUSY";
  if (/SQLITE_CONSTRAINT/i.test(message)) return "D1_CONSTRAINT";
  if (exception instanceof RangeError) return "IMAGE_LIMIT_EXCEEDED";
  return "D1_WRITE_FAILED";
}

function isD1Conflict(exception) {
  return /SQLITE_CONSTRAINT|unique constraint|already exists/i.test(String(exception?.code || "") + " " + String(exception?.message || ""));
}

function tracedError(message, status, requestId, code, stage) {
  return json({ error: message, requestId, code, stage }, status, { "X-Request-ID": requestId });
}

function requireD1WriteSuccess(result, operation) {
  const results = Array.isArray(result) ? result : [result];
  if (!results.length || results.some(item => item?.success !== true)) {
    const detail = results.find(item => item?.success === false)?.error;
    throw new Error(`${operation} was not confirmed by D1${detail ? `: ${detail}` : ""}.`);
  }
}
const now = () => new Date().toISOString();
const asJson = (value, fallback = null) => {
  try { return JSON.parse(value); } catch { return fallback; }
};

function productDiscountTimerDetails(product, discountPercent) {
  const invalid = () => {
    const exception = new Error("Product discount timer is invalid.");
    exception.code = "INVALID_PRODUCT_DISCOUNT_TIMER";
    return exception;
  };
  const hasEnabled = Object.prototype.hasOwnProperty.call(product || {}, "discountTimerEnabled");
  if (hasEnabled && typeof product.discountTimerEnabled !== "boolean") throw invalid();
  const enabled = product?.discountTimerEnabled === true;
  const rawEnd = product?.discountEndsAt;
  const hasEnd = rawEnd !== undefined && rawEnd !== null && rawEnd !== "";
  if (enabled !== hasEnd) throw invalid();
  if (enabled) {
    if (!discountPercent || typeof rawEnd !== "string") throw invalid();
    const endTime = Date.parse(rawEnd);
    if (!Number.isFinite(endTime) || new Date(endTime).toISOString() !== rawEnd) throw invalid();
  }
  return { discountTimerEnabled: enabled, discountEndsAt: enabled ? rawEnd : "" };
}

function productPriceDetails(product) {
  const invalid = () => {
    const exception = new Error("Product price or discount is invalid.");
    exception.code = "INVALID_PRODUCT_PRICING";
    return exception;
  };
  const parseWholeNumber = value => {
    if (typeof value === "number") return Number.isSafeInteger(value) ? value : NaN;
    if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
    return NaN;
  };
  const originalPrice = parseWholeNumber(product?.price);
  if (!product || typeof product !== "object" || Array.isArray(product) || !Number.isSafeInteger(originalPrice) || originalPrice < 0) throw invalid();
  const hasDiscount = Object.prototype.hasOwnProperty.call(product, "discount") && product.discount !== null && product.discount !== "";
  const discountPercent = hasDiscount ? parseWholeNumber(product.discount) : 0;
  if (hasDiscount && (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 99)) throw invalid();
  const discountTimer = productDiscountTimerDetails(product, discountPercent);
  const finalPrice = Number((BigInt(originalPrice) * BigInt(100 - discountPercent) + 50n) / 100n);
  if (!Number.isSafeInteger(finalPrice) || finalPrice < 0) throw invalid();
  return { originalPrice, discountPercent, finalPrice, ...discountTimer };
}

function validateProductPriceDetails(products) {
  for (const product of products) productPriceDetails(product);
}
function validateProductStoreAvailability(products) {
  const allowed = new Set(["shop1", "shop2", "both"]);
  for (const product of products) {
    if (!product || typeof product !== "object" || Array.isArray(product) || !Object.hasOwn(product, "storeAvailability")) continue;
    if (typeof product.storeAvailability !== "string" || !allowed.has(product.storeAvailability)) throw shopValidationError("INVALID_PRODUCT_STORE_AVAILABILITY", "Store availability must be Shivan Shop 1, Shivan Shop 2, or Both Shops.");
  }
}

function createVariantQrId(used = new Set()) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = crypto.randomUUID().toLowerCase();
    if (!used.has(id)) { used.add(id); return id; }
  }
  throw new Error("A unique variant QR code could not be generated.");
}

function normalizeVariantColor(value) {
  const color = String(value || "").trim().toLowerCase();
  return /^#[0-9a-f]{3}$/.test(color) ? `#${color.slice(1).split("").map(char => char + char).join("")}` : color;
}

function completeProductVariants(product) {
  const sizes = Array.isArray(product?.sizes) && product.sizes.length ? product.sizes.map(value => String(value)) : ["One Size"];
  const colors = Array.isArray(product?.colors) && product.colors.length
    ? product.colors.map(value => normalizeVariantColor(typeof value === "object" ? value?.value : value)).filter(Boolean)
    : ["#111111"];
  const pairs = colors.flatMap(color => sizes.map(size => ({ color, size })));
  const current = Array.isArray(product?.variants) ? product.variants : [];
  let variants;
  if (!current.length) {
    let remaining = Math.max(0, Math.floor(Number(product?.stock) || 0));
    variants = pairs.map((pair, index) => {
      const stock = index === pairs.length - 1 ? remaining : Math.floor(remaining / (pairs.length - index));
      remaining -= stock;
      return { ...pair, stock };
    });
  } else {
    variants = current.map(item => ({
      ...item,
      color: normalizeVariantColor(item?.color),
      size: String(item?.size || ""),
      stock: Math.max(0, Math.floor(Number(item?.stock) || 0)),
    }));
    for (const pair of pairs) {
      if (!variants.some(item => item.color === pair.color && item.size === pair.size)) variants.push({ ...pair, stock: 0 });
    }
  }
  const totalStock = variants.reduce((sum, item) => sum + item.stock, 0);
  return { ...product, sizes, colors, variants, stock: totalStock };
}

function normalizeProductQrIds(products, previousProducts = []) {
  if (!Array.isArray(products)) throw new Error("Shop inventory is invalid.");
  const priorById = new Map(previousProducts.map(product => [String(product?.id), product]));
  const used = new Set();
  return products.map(rawProduct => {
    const product = completeProductVariants(rawProduct);
    const previous = priorById.get(String(product?.id));
    const previousVariants = Array.isArray(previous?.variants) ? previous.variants : [];
    const variants = Array.isArray(product?.variants) ? product.variants : [];
    const normalizedVariants = variants.map(variant => {
      const color = normalizeVariantColor(variant?.color);
      const size = String(variant?.size || "").trim();
      const previousVariant = previousVariants.find(item =>
        normalizeVariantColor(item?.color) === color && String(item?.size || "").trim() === size,
      );
      const oldId = String(previousVariant?.qrId || "").toLowerCase();
      let qrId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(oldId) && !used.has(oldId)
        ? oldId
        : "";
      if (!qrId) qrId = createVariantQrId(used);
      else used.add(qrId);
      return { ...variant, qrId };
    });
    return { ...product, variants: normalizedVariants };
  });
}

function inventoryQrPayload(qrId) {
  return `SHIVAN-VARIANT:1:${qrId}`;
}

function parseInventoryQrId(value) {
  const match = String(value || "").match(/^(?:SHIVAN-VARIANT:1:)?([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
  return match ? match[1].toLowerCase() : "";
}

function findVariantByQrId(products, qrId) {
  for (const product of products) {
    const variant = Array.isArray(product?.variants) ? product.variants.find(item => String(item?.qrId || "").toLowerCase() === qrId) : null;
    if (variant) return { product, variant };
  }
  return null;
}

async function broadcastSync(env) {
  if (!env.SYNC_HUB) return;
  try {
    const id = env.SYNC_HUB.idFromName("shivan-shop");
    const hub = env.SYNC_HUB.get(id);
    await hub.fetch("https://sync-hub.internal/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "sync" }),
    });
  } catch (exception) {
    console.error("Realtime sync notification failed.", exception);
  }
}

async function pushHubRequest(env, path, body) {
  if (!env.SYNC_HUB) throw new Error("Owner push delivery is not connected.");
  const id = env.SYNC_HUB.idFromName("shivan-shop");
  const hub = env.SYNC_HUB.get(id);
  const response = await hub.fetch(`https://sync-hub.internal${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

function publicPushConfiguration(result) {
  if (!result.response.ok) return error("Push notifications are not configured yet.", result.response.status || 503);
  const publicKey = typeof result.payload?.publicKey === "string" ? result.payload.publicKey : "";
  if (!publicKey) return error("The public push key is unavailable.", 503);
  return json({ ok: true, publicKey }, 200, { "Cache-Control": "no-store" });
}

async function queueOwnerPushEvent(env, ownerId, event) {
  if (!env.SYNC_HUB) return false;
  try {
    const result = await pushHubRequest(env, "/push/event", { ownerId, event });
    if (!result.response.ok) console.warn("Owner push event queue rejected.", { status: result.response.status, code: String(result.payload?.code || "PUSH_QUEUE_FAILED") });
    return result.response.ok;
  } catch (exception) {
    console.warn("Owner push event could not be queued.", { code: String(exception?.name || "PUSH_QUEUE_FAILED") });
    return false;
  }
}

function customerPushImage(product) {
  const values = [product?.image, ...(Array.isArray(product?.images) ? product.images : [])];
  for (const value of values) {
    const image = String(typeof value === "object" ? value?.url || value?.src || "" : value || "");
    if (/^\/api\/media\/shop\/[A-Za-z0-9_-]{43}\.(?:jpg|png|webp|gif)$/i.test(image)) return image;
  }
  return "";
}

function isCustomerProductPublished(product) {
  if (!product || product.published === false || product.isPublished === false || product.deleted === true || product.isDeleted === true) return false;
  return !["draft", "unpublished", "deleted"].includes(String(product.status || "").toLowerCase());
}

function customerProductDiscount(product) {
  const value = Number(product?.discount ?? product?.discountPercent ?? product?.discount_percent ?? 0);
  if (!Number.isInteger(value) || value < 1 || value > 99) return 0;
  if (product?.discountTimerEnabled === true) {
    const endAt = Date.parse(String(product?.discountEndsAt || ""));
    if (!Number.isFinite(endAt) || endAt <= Date.now()) return 0;
  }
  return value;
}

async function queueCustomerProductEvents(env, ownerId, previousProducts, nextProducts, requestId = crypto.randomUUID()) {
  if (!env.SYNC_HUB || !Array.isArray(previousProducts) || !Array.isArray(nextProducts)) return;
  const previousById = new Map(previousProducts.map(product => [String(product?.id ?? ""), product]).filter(([id]) => id));
  for (const product of nextProducts) {
    if (!isCustomerProductPublished(product)) continue;
    const id = String(product?.id ?? "").slice(0, 100);
    if (!id) continue;
    const name = String(product?.name || product?.names?.en || "New fashion model").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100) || "New fashion model";
    const previous = previousById.get(id);
    const image = customerPushImage(product);
    const url = `/?customerPush=product&productId=${encodeURIComponent(id)}`;
    const events = [];
    if (!previous) {
      events.push({ eventId: `new-arrival:${encodeURIComponent(id)}:${encodeURIComponent(requestId)}`, type: "new_arrival", title: `New arrival: ${name}`, body: "A new fashion model is now available at Shivan Shop.", url, productId: id, image });
    }
    const before = previous ? customerProductDiscount(previous) : 0;
    const after = customerProductDiscount(product);
    const beforeEnd = previous?.discountTimerEnabled === true ? String(previous.discountEndsAt || "") : "";
    const afterEnd = product?.discountTimerEnabled === true ? String(product.discountEndsAt || "") : "";
    if (after && (!previous || before !== after || beforeEnd !== afterEnd)) {
      const endSignature = afterEnd || "ongoing";
      events.push({ eventId: `discount:${encodeURIComponent(id)}:${after}:${encodeURIComponent(endSignature)}:${encodeURIComponent(requestId)}`, type: "discount", title: `${after}% off: ${name}`, body: `A new ${after}% offer is available at Shivan Shop.`, url, productId: id, image });
    }
    for (const event of events) {
      try {
        const result = await pushHubRequest(env, "/push/customer-event", { ownerId: String(ownerId), event });
        if (!result.response.ok) console.warn("Customer product notification queue rejected.", { status: result.response.status, type: event.type });
      } catch (exception) {
        console.warn("Customer product notification could not be queued.", { code: String(exception?.name || "CUSTOMER_PUSH_QUEUE_FAILED"), type: event.type });
      }
    }
  }
}

async function queueNewOrderPush(env, orderId) {
  try {
    const owner = await env.DB.prepare("SELECT id FROM accounts WHERE role='owner' LIMIT 1").first();
    if (!owner?.id) return false;
    const id = String(orderId || "").slice(0, 100);
    if (!id) return false;
    const preferencesRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(OWNER_NOTIFICATION_PREFERENCES_KEY).first();
    if (!normalizeOwnerNotificationPreferences(asJson(preferencesRow?.value, {})).new_order.push) return false;
    return queueOwnerPushEvent(env, String(owner.id), {
      eventId: `order:${encodeURIComponent(id)}`,
      type: "new_order",
      title: "New order received",
      body: `Order #${id} is ready to review.`,
      url: `/?ownerPush=orders&order=${encodeURIComponent(id)}`,
    });
  } catch {
    console.warn("Owner order push could not resolve its recipient.");
    return false;
  }
}

function compactPushProducts(products) {
  return (Array.isArray(products) ? products : []).slice(0, 10000).map(product => ({
    id: String(product?.id || "").slice(0, 100),
    name: String(product?.name || product?.names?.en || "Product").slice(0, 100),
    discount: product?.discount,
    discountPercent: product?.discountPercent,
    discount_percent: product?.discount_percent,
    discountTimerEnabled: product?.discountTimerEnabled === true,
    discountEndsAt: product?.discountEndsAt,
    stock: product?.stock,
    variants: (Array.isArray(product?.variants) ? product.variants : []).slice(0, 120).map(variant => ({
      qrId: String(variant?.qrId || "").slice(0, 140),
      color: String(variant?.color || "").slice(0, 40),
      size: String(variant?.size || "").slice(0, 40),
      stock: variant?.stock,
    })),
  }));
}

async function syncOwnerPushPreferences(env,ownerId,preferences,{refreshDiscounts=false}={}){
  if(!env.SYNC_HUB||!ownerId)return false;
  const normalized=normalizeOwnerNotificationPreferences(preferences);
  const result=await pushHubRequest(env,"/push/preferences",{ownerId:String(ownerId),preferences:normalized});
  if(!result.response.ok)throw new Error("Owner push preferences could not be synchronized.");
  if(refreshDiscounts){
    const productRow=await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first(),products=asJson(productRow?.value,[]);
    if(Array.isArray(products)){const discounts=await pushHubRequest(env,"/push/discounts",{ownerId:String(ownerId),products:compactPushProducts(products)});if(!discounts.response.ok)throw new Error("Owner timed discount notifications could not be synchronized.");}
  }
  return true;
}

async function syncOwnerPushProductEvents(env, ownerId, products) {
  if (!env.SYNC_HUB || !ownerId) return;
  try {
    const row = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(OWNER_NOTIFICATION_PREFERENCES_KEY).first();
    await syncOwnerPushPreferences(env, ownerId, asJson(row?.value, {}));
  } catch (exception) {
    console.warn("Owner push preferences could not be synchronized; alert snapshot was skipped.", { code: String(exception?.name || "PUSH_PREF_SYNC_FAILED") });
    return;
  }
  const compact = compactPushProducts(products);
  for (const [path, key] of [["/push/stock-snapshot", "products"], ["/push/discounts", "products"]]) {
    try {
      const result = await pushHubRequest(env, path, { ownerId, [key]: compact });
      if (!result.response.ok) console.warn("Owner push state sync rejected.", { path, status: result.response.status });
    } catch (exception) {
      console.warn("Owner push state sync failed.", { path, code: String(exception?.name || "PUSH_SYNC_FAILED") });
    }
  }
}

async function syncCurrentOwnerPushProducts(env, ownerId, { strict = false } = {}) {
  try {
    const row = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
    const products = asJson(row?.value, []);
    if (!Array.isArray(products)) throw new Error("Shared product data is unavailable.");
    await syncOwnerPushProductEvents(env, ownerId, products);
  } catch (exception) {
    console.warn("Owner push inventory state could not be synchronized.", { code: String(exception?.name || "PUSH_SYNC_FAILED") });
    if (strict) throw exception;
  }
}

async function handleOwnerPush(request, env, account, route, url) {
  const denied = requireOwnerRole(account);
  if (denied) return denied;
  if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return error("Cross-origin push settings are not allowed.", 403);
  if (route === "push/customer-broadcasts" && request.method === "GET") {
    try {
      const result = await pushHubRequest(env, "/push/customer-broadcasts");
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch { return error("Customer notification history is temporarily unavailable.", 503); }
  }
  if (route === "push/customer-broadcast" && request.method === "POST") {
    const raw = await request.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > 5000) return error("The customer notification is too large.", 413);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    const type = String(body?.type || "special_offer");
    const title = String(body?.title || "").trim().slice(0, 100);
    const message = String(body?.message || "").trim().slice(0, 220);
    const requestId = String(body?.requestId || "");
    if (!["special_offer", "announcement"].includes(type)) return error("Choose a supported customer notification type.");
    if (!title || !message || !/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) return error("Add a title and message before sending the customer notification.");
    const productId = String(body?.productId || "").trim().slice(0, 100);
    let product = null;
    if (productId) {
      try {
        const row = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
        const products = asJson(row?.value, null);
        if (!Array.isArray(products)) return error("Saved product data could not be checked. The notification was not sent.", 503);
        product = products.find(item => String(item?.id ?? "") === productId) || null;
      } catch { return error("Saved product data could not be checked. The notification was not sent.", 503); }
      if (!isCustomerProductPublished(product)) return error("That product is not published in the shared catalog. Publish it before sending a notification.", 409);
    }
    const eventId = `${type === "announcement" ? "announcement" : "special-offer"}:${requestId}`;
    const path = product ? `/?customerPush=product&productId=${encodeURIComponent(productId)}` : `/?customerPush=offers&offerId=${encodeURIComponent(eventId)}`;
    const event = {
      eventId, type, title, body: message,
      url: path, productId, image: product ? customerPushImage(product) : "",
    };
    try {
      const result = await pushHubRequest(env, "/push/customer-broadcast", { ownerId: String(account.id), event });
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch { return error("The offer could not be queued. Check the connection and try again.", 503); }
  }
  if (route === "push/config" && request.method === "GET") {
    try {
      const result = await pushHubRequest(env, "/push/config");
      return publicPushConfiguration(result);
    } catch {
      return error("Owner push notifications are not connected yet.", 503);
    }
  }
  if (route === "push/subscription/status" && request.method === "POST") {
    const raw = await request.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > 5000) return error("The device push subscription is invalid.", 413);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    const endpoint = String(body?.endpoint || "");
    if (endpoint.length > 4096) return error("The device push subscription is invalid.");
    try {
      const result = await pushHubRequest(env, "/push/subscription-status", { ownerId: String(account.id), endpoint });
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch {
      return error("This device notification status could not be checked.", 503);
    }
  }
  if (route === "push/test" && request.method === "POST") {
    const raw = await request.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > 5000) return error("The test request is too large.", 413);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    const endpoint = String(body?.endpoint || "");
    const requestId = String(body?.requestId || "");
    if (!endpoint || endpoint.length > 4096 || !/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) return error("A registered device and valid test request are required.");
    try {
      const result = await pushHubRequest(env, "/push/test", { ownerId: String(account.id), endpoint, requestId });
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch {
      return error("The one-device test notification could not be submitted. Check the device before retrying.", 503);
    }
  }
  if (route === "push/subscription" && request.method === "POST") {
    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > 16000) return error("Push subscription is too large.", 413);
    const raw = await request.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > 16000) return error("Push subscription is too large.", 413);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    if (!body?.subscription || typeof body.subscription !== "object") return error("The browser push subscription is invalid.");
    try {
      const result = await pushHubRequest(env, "/push/subscription", { ownerId: String(account.id), subscription: body.subscription, previousEndpoint: String(body.previousEndpoint || "") });
      if (result.response.ok) {
        try { await syncCurrentOwnerPushProducts(env, String(account.id), { strict: true }); }
        catch {
          await pushHubRequest(env, "/push/unsubscribe", { ownerId: String(account.id), endpoint: String(body.subscription.endpoint || "") }).catch(() => {});
          return error("The device subscription could not be prepared with the current store offers. Try enabling notifications again.", 503);
        }
      }
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch {
      return error("The device could not be registered for Owner notifications.", 503);
    }
  }
  if (route === "push/subscription" && request.method === "DELETE") {
    const body = await request.json().catch(() => null);
    const endpoint = String(body?.endpoint || "");
    if (!endpoint || endpoint.length > 4096) return error("The device push subscription is invalid.");
    try {
      const result = await pushHubRequest(env, "/push/unsubscribe", { ownerId: String(account.id), endpoint });
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch {
      return error("This device could not be removed from Owner notifications.", 503);
    }
  }
  return error("Owner push route not found.", 404);
}

async function handleCustomerPush(request, env, account, route, url) {
  if (!account) return error("Sign in to manage customer notifications.", 401);
  if (account.role !== "customer") return error("Customer notifications are available to customer accounts only.", 403);
  if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return error("Cross-origin notification settings are not allowed.", 403);
  if (route === "customer-push/config" && request.method === "GET") {
    try {
      const result = await pushHubRequest(env, "/push/config");
      return publicPushConfiguration(result);
    } catch { return error("Customer notifications are not connected yet.", 503); }
  }
  if (route === "customer-push/subscription" && request.method === "POST") {
    const raw = await request.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > 16000) return error("Push subscription is too large.", 413);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    if (!body?.subscription || typeof body.subscription !== "object") return error("The browser push subscription is invalid.");
    try {
      const result = await pushHubRequest(env, "/push/customer-subscription", {
        customerId: String(account.id), subscription: body.subscription,
        previousEndpoint: String(body.previousEndpoint || ""),
      });
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch { return error("This device could not be registered for customer notifications.", 503); }
  }
  if (route === "customer-push/subscription/status" && request.method === "POST") {
    const raw = await request.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > 5000) return error("The device push subscription is invalid.", 413);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    const endpoint = String(body?.endpoint || "");
    if (!endpoint || endpoint.length > 4096) return error("The device push subscription is invalid.");
    try {
      const result = await pushHubRequest(env, "/push/customer-subscription-status", { customerId: String(account.id), endpoint });
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch { return error("This device notification status could not be checked.", 503); }
  }
  if (route === "customer-push/preferences" && request.method === "POST") {
    const raw = await request.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > 2000) return error("Notification status request is too large.", 413);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    const endpoint = String(body?.endpoint || "");
    if (endpoint.length > 4096) return error("The device push subscription is invalid.");
    try {
      const result = await pushHubRequest(env, "/push/customer-notification-status", { customerId: String(account.id), endpoint });
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch { return error("Notification status could not be checked.", 503); }
  }
  if (route === "customer-push/subscription" && request.method === "DELETE") {
    const raw = await request.text().catch(() => "");
    if (new TextEncoder().encode(raw).byteLength > 5000) return error("The device push subscription is invalid.", 413);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    const endpoint = String(body?.endpoint || "");
    if (!endpoint || endpoint.length > 4096) return error("The device push subscription is invalid.");
    try {
      const result = await pushHubRequest(env, "/push/customer-unsubscribe", { customerId: String(account.id), endpoint });
      return json(result.payload, result.response.status, { "Cache-Control": "no-store" });
    } catch { return error("This device could not be removed from customer notifications.", 503); }
  }
  return error("Customer notification route not found.", 404);
}

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function digest(value) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

async function digestBytes(value) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", value)));
}

async function passwordHash(password, salt) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  // Cloudflare Workers rejects Web Crypto PBKDF2 iteration counts above 100,000.
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: fromBase64(salt), iterations: 100000, hash: "SHA-256" }, material, 256);
  return base64url(new Uint8Array(bits));
}

function isMainOwnerAccount(account) {
  return account?.role === "owner" && String(account.identifier || "").trim().toLowerCase() === OWNER_IDENTIFIER;
}

const STORE_BRANCH_IDS = new Set(["shop1", "shop2"]);

function normalizeStoreBranchId(value) {
  const branchId = String(value || "").trim();
  return STORE_BRANCH_IDS.has(branchId) ? branchId : "";
}

async function assignedStaffBranch(env, staffId) {
  const row = await env.DB.prepare("SELECT branch_id FROM staff_store_assignments WHERE staff_id=?").bind(String(staffId || "")).first();
  return normalizeStoreBranchId(row?.branch_id) || "";
}

function activityLogStatement(env, actor, action, details = {}) {
  const actorRole = actor?.role === "staff" ? "employee" : actor?.role === "owner" ? "owner" : "";
  if (!actorRole || !actor?.id) throw new TypeError("An authenticated store actor is required for activity logging.");
  const branchId = normalizeStoreBranchId(details.branchId) || null;
  const requestId = typeof details.requestId === "string" && details.requestId.length <= 100 ? details.requestId : null;
  const onlyIfChanged = details.onlyIfChanged === true;
  const safeDetails = { ...details };
  delete safeDetails.branchId;
  delete safeDetails.requestId;
  delete safeDetails.onlyIfChanged;
  const detailsJson = JSON.stringify(safeDetails);
  if (detailsJson.length > 2000) throw new RangeError("Activity log details are too large.");
  const sql = onlyIfChanged
    ? "INSERT INTO owner_activity_log (id, request_id, actor_id, actor_role, action, branch_id, product_id, variant_qr_id, quantity_delta, details_json, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes()=1"
    : "INSERT INTO owner_activity_log (id, request_id, actor_id, actor_role, action, branch_id, product_id, variant_qr_id, quantity_delta, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
  return env.DB.prepare(sql)
    .bind(crypto.randomUUID(), requestId, String(actor.id), actorRole, String(action).slice(0, 80), branchId, details.productId == null ? null : String(details.productId).slice(0, 120), details.variantQrId == null ? null : String(details.variantQrId).slice(0, 80), Number.isSafeInteger(details.quantityDelta) ? details.quantityDelta : null, detailsJson, now());
}

function staffHasPermission(account, permission) {
  return account?.role === "owner" || account?.role === "staff" && Array.isArray(account.permissions) && account.permissions.includes(permission);
}

function requireStaffPermission(account, permission, action = "continue") {
  if (!account) return error("Sign in to continue.", 401);
  if (!staffHasPermission(account, permission)) return error(`You do not have permission to ${action}.`, 403);
  return null;
}

function normalizeStaffPermissions(value) {
  if (!Array.isArray(value) || value.some(permission => typeof permission !== "string" || !STAFF_PERMISSION_KEYS.includes(permission))) return null;
  return [...new Set(value)];
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function sameProductFields(left, right, fields) {
  return fields.every(field => stableJson(left?.[field]) === stableJson(right?.[field]) && Object.hasOwn(left || {}, field) === Object.hasOwn(right || {}, field));
}

function productBaseFields(product) {
  const output = { ...(product || {}) };
  for (const field of [...PRODUCT_PRICE_FIELDS, ...PRODUCT_INVENTORY_FIELDS]) delete output[field];
  return output;
}

function applyProductFieldGroup(target, source, fields) {
  for (const field of fields) {
    if (Object.hasOwn(source || {}, field)) target[field] = source[field];
    else delete target[field];
  }
}

function productGroupHasConfiguredValues(product, fields) {
  if (fields === PRODUCT_PRICE_FIELDS) {
    return PRODUCT_PRICE_FIELDS.some(field => {
      if (!Object.hasOwn(product || {}, field)) return false;
      const value = product[field];
      return field === "price" ? Number(value) !== 0 : field === "discount" || field === "discountPercent" ? Number(value) !== 0 : field === "discountTimerEnabled" ? value === true : Boolean(value);
    });
  }
  return Number(product?.stock) > 0 || (Array.isArray(product?.variants) && product.variants.some(variant => Number(variant?.stock) > 0)) || ["variants","sizes","colors","colorNames"].some(field => Array.isArray(product?.[field]) && product[field].length > 0);
}

function staffOrderView(order, includeCustomerInformation = false) {
  const safe = { ...(order && typeof order === "object" && !Array.isArray(order) ? order : {}) };
  if (!includeCustomerInformation) {
    for (const field of ["name","email","customerName","customerEmail","phone","customerPhone","city","area","address","deliveryAddress","customerAddress","recipientName","recipientPhone","userId","receiptImage","fibPaymentId"]) delete safe[field];
  }
  return safe;
}

function staffAlertView(value, includeExactInventory = false) {
  if (includeExactInventory) return value;
  const state = asJson(value, {});
  if (!state || typeof state !== "object" || Array.isArray(state)) return JSON.stringify({});
  return JSON.stringify({
    ...state,
    alerts: (Array.isArray(state.alerts) ? state.alerts : []).map(alert => {
      if (!alert || typeof alert !== "object" || !["low_stock", "out_of_stock"].includes(alert.type)) return alert;
      const safe = { ...alert };
      delete safe.quantity;
      return safe;
    }),
  });
}

function cookieValue(request, name) {
  const header = request.headers.get("Cookie") || "";
  const entry = header.split(";").map(value => value.trim()).find(value => value.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : "";
}

function sessionCookie(token, secure = true) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}${secure ? "; Secure" : ""}`;
}

async function createSession(env, accountId, secure) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await digest(token);
  const result = await env.DB.prepare("INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)")
    .bind(tokenHash, accountId, Math.floor(Date.now() / 1000) + SESSION_SECONDS).run();
  requireD1WriteSuccess(result, "Session storage");
  return sessionCookie(token, secure);
}

async function createStaffSession(env, staffId, secure) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await digest(token);
  const result = await env.DB.prepare("INSERT INTO staff_sessions (token_hash, staff_id, expires_at) VALUES (?, ?, ?)")
    .bind(tokenHash, staffId, Math.floor(Date.now() / 1000) + SESSION_SECONDS).run();
  requireD1WriteSuccess(result, "Staff session storage");
  return sessionCookie(token, secure);
}

async function staffPermissionsFor(env, staffId) {
  const result = await env.DB.prepare("SELECT permission FROM staff_account_permissions WHERE staff_id=? ORDER BY permission").bind(staffId).all();
  return (result.results || []).map(row => String(row.permission)).filter(permission => STAFF_PERMISSION_KEYS.includes(permission));
}

async function currentAccount(request, env) {
  const token = cookieValue(request, COOKIE_NAME);
  if (!token) return null;
  const tokenHash = await digest(token), timestamp = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    "SELECT a.id, a.identifier, a.name, a.role FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=? AND s.expires_at>?"
  ).bind(tokenHash, timestamp).first();
  if (row) return { id: row.id, identifier: row.identifier, name: row.name, role: row.role };
  const staff = await env.DB.prepare(
    "SELECT a.id, a.identifier, a.name FROM staff_sessions s JOIN staff_accounts a ON a.id=s.staff_id WHERE s.token_hash=? AND s.expires_at>? AND a.disabled=0"
  ).bind(tokenHash, timestamp).first();
  if (!staff) return null;
  return { id: staff.id, identifier: staff.identifier, name: staff.name, role: "staff", permissions: await staffPermissionsFor(env, staff.id) };
}

async function ensureSession(request, env) {
  const account = await currentAccount(request, env);
  return account ? { account } : { response: error("Sign in to continue.", 401) };
}

async function ownerExists(env) {
  const row = await env.DB.prepare("SELECT id FROM accounts WHERE role='owner' LIMIT 1").first();
  return Boolean(row);
}

function customerProductInventoryView(rawProduct) {
  const product = completeProductVariants(rawProduct && typeof rawProduct === "object" && !Array.isArray(rawProduct) ? rawProduct : {});
  const totalStock = product.variants.reduce((sum, variant) => sum + Math.max(0, Number(variant.stock) || 0), 0);
  const safeProduct = {
    ...product,
    inventoryAvailabilityOnly: true,
    inStock: totalStock > 0,
    variants: product.variants.map(({ stock, ...variant }) => ({ ...variant, inStock: Number(stock) > 0 })),
  };
  delete safeProduct.stock;
  return safeProduct;
}

function customerProductsValue(value) {
  try {
    const products = JSON.parse(value);
    return JSON.stringify(Array.isArray(products) ? products.map(customerProductInventoryView) : []);
  } catch {
    return "[]";
  }
}

async function getShopState(env, account = null) {
  // Legacy D1 media rows stay out of bootstrap/realtime responses; current
  // catalog records reference R2-backed URLs instead of embedding image bytes.
  const result = await env.DB.prepare("SELECT key, value FROM shop_state WHERE key < 'media:' OR key >= 'media;'").all();
  const includeOwnerPrivate = account?.role === "owner";
  // The shared legacy quantity is not a branch quantity. Only the Main Owner
  // may see it; assigned employees use the branch-scoped inventory endpoints.
  const canSeeExactInventory = isMainOwnerAccount(account);
  const employeeBranchId = account?.role === "staff" ? await assignedStaffBranch(env, account.id) : "";
  return Object.fromEntries((result.results || [])
    .filter(row => includeOwnerPrivate || !["shivan_shop_owner_alerts", OWNER_NOTIFICATION_PREFERENCES_KEY].includes(row.key))
    .map(row => {
      if (row.key !== PRODUCTS_KEY) return [row.key, row.value];
      if (account?.role === "staff") {
        const saved = asJson(row.value, []);
        const scoped = Array.isArray(saved) && employeeBranchId ? saved.filter(product => product?.storeAvailability === employeeBranchId || product?.storeAvailability === "both") : [];
        return [row.key, customerProductsValue(JSON.stringify(scoped))];
      }
      return [row.key, !canSeeExactInventory ? customerProductsValue(row.value) : row.value];
    }));
}

function mediaExtension(type) {
  return ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" })[type] || "bin";
}

async function readImageUpload(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Image upload is empty.");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_SHOP_IMAGE_BYTES) {
        await reader.cancel();
        throw new RangeError("Image upload exceeds the 1.3 MB compressed-image limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function imageMatchesMime(bytes, mime) {
  const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
  if (mime === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === "image/png") return bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
  if (mime === "image/webp") return bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  if (mime === "image/gif") return bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(ascii(0, 6));
  return false;
}

function mediaStorageError(message, code = "R2_WRITE_FAILED") {
  const exception = new Error(message);
  exception.code = code;
  return exception;
}

async function putShopImage(env, key, mime, bytes) {
  if (!env.MEDIA || typeof env.MEDIA.put !== "function") {
    throw mediaStorageError("The shared R2 image bucket is not connected.", "MEDIA_UNAVAILABLE");
  }
  try {
    const object = await env.MEDIA.put(key, bytes, {
      httpMetadata: {
        contentType: mime,
        cacheControl: "public, max-age=31536000, immutable",
      },
    });
    if (!object) throw new Error("R2 did not confirm the image write.");
    return object;
  } catch {
    throw mediaStorageError("R2 did not confirm the image write.");
  }
}

async function handleMediaUpload(request, env, account, url) {
  const requestId = ownerSaveRequestId(request);
  const startedAt = Date.now();
  const mime = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  logOwnerSave("image.upload.received", requestId, {
    method: request.method,
    mime,
    bytes: Number(request.headers.get("Content-Length")) || 0,
  });
  if (request.method !== "POST") return tracedError("Method not allowed.", 405, requestId, "METHOD_NOT_ALLOWED", "image.upload.method");
  if (request.headers.get("Origin") !== url.origin) return tracedError("Cross-origin image uploads are not allowed.", 403, requestId, "ORIGIN_REJECTED", "image.upload.origin");
  if (!account) {
    logOwnerSave("image.upload.auth_rejected", requestId, { status: 401, code: "AUTH_REQUIRED" });
    return tracedError("Sign in to continue.", 401, requestId, "AUTH_REQUIRED", "image.upload.auth");
  }
  if (!staffHasPermission(account, "products")) {
    logOwnerSave("image.upload.auth_rejected", requestId, { status: 403, code: "OWNER_REQUIRED" });
    return tracedError("Only staff with product permission or the Main Owner can upload shop images.", 403, requestId, "OWNER_REQUIRED", "image.upload.auth");
  }
  if (!Object.hasOwn({ "image/jpeg": true, "image/png": true, "image/webp": true, "image/gif": true }, mime)) {
    return tracedError("Upload a JPEG, PNG, WebP, or GIF image.", 415, requestId, "UNSUPPORTED_IMAGE_TYPE", "image.upload.validate");
  }
  if (!env.MEDIA || typeof env.MEDIA.put !== "function") {
    logOwnerSave("image.upload.r2_unavailable", requestId, { status: 503, code: "MEDIA_UNAVAILABLE" });
    return tracedError("Shared image storage is not connected. The image was not saved.", 503, requestId, "MEDIA_UNAVAILABLE", "image.upload.r2_write");
  }
  let bytes;
  try { bytes = await readImageUpload(request); }
  catch (exception) {
    const tooLarge = exception instanceof RangeError;
    const code = tooLarge ? "IMAGE_LIMIT_EXCEEDED" : "IMAGE_READ_FAILED";
    logOwnerSave("image.upload.read_failed", requestId, { code, status: tooLarge ? 413 : 400 });
    return tracedError(tooLarge
      ? "Image upload exceeds the 1.3 MB compressed-image limit. Crop or reduce the image and try again."
      : "Image upload could not be read.", tooLarge ? 413 : 400, requestId, code, "image.upload.read");
  }
  if (!bytes.byteLength || !imageMatchesMime(bytes, mime)) {
    logOwnerSave("image.upload.validation_failed", requestId, { mime, bytes: bytes.byteLength, status: 415, code: "INVALID_IMAGE_BYTES" });
    return tracedError("The uploaded file is not a valid image of the declared type.", 415, requestId, "INVALID_IMAGE_BYTES", "image.upload.validate");
  }
  const key = `shop/${await digestBytes(bytes)}.${mediaExtension(mime)}`;
  try {
    logOwnerSave("image.upload.r2_write_started", requestId, { mime, bytes: bytes.byteLength, storage: "R2" });
    await putShopImage(env, key, mime, bytes);
  } catch (exception) {
    const code = exception?.code || "R2_WRITE_FAILED";
    logOwnerSave("image.upload.r2_write_failed", requestId, {
      mime, bytes: bytes.byteLength, status: 503, code, elapsedMs: Date.now() - startedAt, storage: "R2", r2Success: false,
    });
    return tracedError("The image could not be saved to shared cloud storage.", 503, requestId, code, "image.upload.r2_write");
  }
  logOwnerSave("image.upload.r2_write_confirmed", requestId, {
    mime, bytes: bytes.byteLength, status: 201, elapsedMs: Date.now() - startedAt, storage: "R2", r2Success: true,
  });
  return json({ url: `/api/media/${key}`, persisted: true, requestId }, 201, { "X-Request-ID": requestId });
}

function toBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

async function persistImages(value, env, mediaWrites = new Map()) {
  if (typeof value === "string") {
    const match = value.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([a-z0-9+/=]+)$/i);
    if (!match) return value;
    if (match[2].length > Math.ceil(MAX_SHOP_IMAGE_BYTES * 4 / 3) + 4) throw new RangeError("An image is larger than the 1.3 MB compressed-image limit.");
    const mime = match[1].toLowerCase();
    const bytes = fromBase64(match[2]);
    if (bytes.byteLength > MAX_SHOP_IMAGE_BYTES) throw new RangeError("An image is larger than the 1.3 MB compressed-image limit.");
    const hash = await digestBytes(bytes);
    const key = `shop/${hash}.${mediaExtension(mime)}`;
    if (!imageMatchesMime(bytes, mime)) throw new Error("An image has invalid file data.");
    mediaWrites.set(key, { key, mime, bytes });
    return `/api/media/${key}`;
  }
  if (Array.isArray(value)) return Promise.all(value.map(item => persistImages(item, env, mediaWrites)));
  if (value && typeof value === "object") {
    const entries = await Promise.all(Object.entries(value).map(async ([key, child]) => [key, await persistImages(child, env, mediaWrites)]));
    return Object.fromEntries(entries);
  }
  return value;
}

async function persistShopImages(env, images, requestId = "") {
  const entries = [...images.values()];
  if (!entries.length) return;
  if (!env.MEDIA || typeof env.MEDIA.put !== "function") {
    throw mediaStorageError("The shared R2 image bucket is not connected.", "MEDIA_UNAVAILABLE");
  }
  for (let index = 0; index < entries.length; index += 20) {
    const batch = entries.slice(index, index + 20);
    logOwnerSave("shop.images.r2_batch_started", requestId, { imageCount: batch.length, storage: "R2" });
    const outcomes = await Promise.allSettled(batch.map(image => putShopImage(env, image.key, image.mime, image.bytes)));
    const failed = outcomes.find(outcome => outcome.status === "rejected");
    if (failed) {
      const exception = failed.reason;
      logOwnerSave("shop.images.r2_batch_failed", requestId, { imageCount: batch.length, status: 503, code: exception?.code || "R2_WRITE_FAILED", storage: "R2", r2Success: false });
      throw exception?.code ? exception : mediaStorageError("R2 did not confirm one or more image writes.");
    }
    logOwnerSave("shop.images.r2_batch_confirmed", requestId, { imageCount: batch.length, storage: "R2", r2Success: true });
  }
}

async function persistReceiptImage(value, env) {
  const receipt = String(value || "");
  if (!receipt) return "";
  if (/^\/api\/media\/receipts\/[A-Za-z0-9_-]{40,50}\.(?:jpg|png|webp)$/i.test(receipt)) return receipt;
  const match = receipt.match(/^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/=]+)$/i);
  if (!match) throw new Error("The FIB receipt image is invalid.");
  const mime = match[1].toLowerCase();
  const bytes = fromBase64(match[2]);
  if (bytes.byteLength > MAX_RECEIPT_IMAGE_BYTES) throw new RangeError("The receipt image exceeds the 1 MB upload limit.");
  if (!bytes.byteLength || !imageMatchesMime(bytes, mime)) throw new Error("The FIB receipt image is invalid.");
  const hash = await digestBytes(bytes);
  const key = `receipts/${hash}.${mediaExtension(mime)}`;
  const result = await env.DB.prepare("INSERT INTO shop_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING")
    .bind(`media:${key}`, JSON.stringify({ mime, data: toBase64(bytes) }), now()).run();
  requireD1WriteSuccess(result, "Receipt image storage");
  return `/api/media/${key}`;
}

function fibBaseUrl(env) {
  const environment = String(env.FIB_ENV || "stage").toLowerCase();
  return ({
    dev: "https://fib.dev.fib.iq",
    stage: "https://fib.stage.fib.iq",
    prod: "https://fib.prod.fib.iq",
  })[environment] || "https://fib.stage.fib.iq";
}

async function fibApi(env, path, { method = "GET", body = null } = {}) {
  if (!env.FIB_CLIENT_ID || !env.FIB_CLIENT_SECRET) throw new Error("FIB online payments are not configured. Add the FIB merchant credentials to the hosted site.");
  const baseUrl = fibBaseUrl(env);
  const form = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: env.FIB_CLIENT_ID,
    client_secret: env.FIB_CLIENT_SECRET,
  });
  const authResponse = await fetch(`${baseUrl}/auth/realms/fib-online-shop/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const authData = await authResponse.json().catch(() => ({}));
  if (!authResponse.ok || !authData.access_token) throw new Error("FIB authentication failed. Check the configured FIB credentials.");
  const response = await fetch(`${baseUrl}/protected/v1/payments${path}`, {
    method,
    headers: { Authorization: `Bearer ${authData.access_token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `FIB payment request failed (${response.status}).`);
  return data;
}

async function fibPaymentStatus(env, paymentId) {
  return fibApi(env, `/${encodeURIComponent(paymentId)}/status`);
}

function verifiedFibPaymentStatus(data, expectedAmount) {
  const status = String(data?.status || "").toUpperCase();
  const monetaryValue = data?.amount;
  const amount = Number(monetaryValue?.amount);
  const currency = String(monetaryValue?.currency || "").toUpperCase();
  if (!["PAID", "UNPAID", "DECLINED"].includes(status)) throw new Error("FIB returned an unknown payment status.");
  if (!Number.isFinite(amount) || amount !== Number(expectedAmount) || currency !== "IQD") throw new Error("FIB returned a missing or mismatched payment amount.");
  return status;
}

function isFibAppLink(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && ["fib.iq", "first-iraqi-bank.co"].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch { return false; }
}

async function handleCreateFibPayment(request, env, account) {
  if (request.method !== "POST") return error("Method not allowed.", 405);
  if (!account) return error("Sign in to continue.", 401);
  if (account.role === "staff") return error("Staff accounts cannot create customer payments.", 403);
  const body = await request.json().catch(() => null);
  const orderId = String(body?.orderId || "").slice(0, 100);
  const items = Array.isArray(body?.items) ? body.items.slice(0, 50) : [];
  if (!/^S[a-zA-Z0-9_-]{8,96}$/.test(orderId) || !items.length) return error("Checkout details are invalid.");
  const productRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key='shivan_shop_products'").first();
  const products = asJson(productRow?.value, []);
  if (!Array.isArray(products)) return error("Shop inventory is not available.", 409);
  const requested = new Map();
  let amount = 0;
  for (const item of items) {
    const productId = Number(item?.productId);
    const size = String(item?.size || "");
    const color = String(item?.color || "").toLowerCase();
    const quantity = Math.floor(Number(item?.qty) || 0);
    if (!Number.isFinite(productId) || !size || !/^#[0-9a-f]{3,6}$/.test(color) || quantity < 1 || quantity > 99) return error("Cart item details are invalid.");
    const key = JSON.stringify([productId, size, color]);
    requested.set(key, (requested.get(key) || 0) + quantity);
    const product = products.find(entry => Number(entry.id) === productId);
    const variant = product?.variants?.find(entry => String(entry.size) === size && String(entry.color).toLowerCase() === color);
    if (!variant || Number(variant.stock) < (requested.get(key) || quantity)) return error("A selected size or color is no longer available.", 409);
    let pricing;
    try { pricing = productPriceDetails(product); }
    catch { return error("A product price or discount is invalid. Refresh the shop and try again.", 409); }
    amount += pricing.finalPrice * quantity;
    if (!Number.isSafeInteger(amount)) return error("The payment total is invalid.", 409);
  }
  const delivery = await readDeliverySelection(env, body?.deliveryZoneId);
  if (!delivery.ok) return error(delivery.message, 409);
  let phase4Terms;
  try { phase4Terms = await preparePhase4OrderTerms({ env, accountId: account.id, orderId, items, catalog: products, priceDetails: productPriceDetails, subtotal: amount, promoCode: String(body?.promoCode || ""), requestedPoints: body?.loyaltyRedemptionPoints || 0, deliveryFee: delivery.fee }); }
  catch (exception) { return error(exception.message || "The payment discounts could not be verified.", exception.status || 409); }
  amount = phase4Terms.total;
  if (!Number.isSafeInteger(amount)) return error("The payment total is invalid.", 409);
  if (amount <= 250) return error("FIB requires a payment amount greater than 250 IQD.");

  const existing = await env.DB.prepare("SELECT payment_id, amount, app_link, status, valid_until FROM fib_payments WHERE account_id=? AND order_id=? ORDER BY created_at DESC LIMIT 1")
    .bind(account.id, orderId).first();
  if (existing) {
    if (Number(existing.amount) !== amount) return error("The cart total changed. Reopen checkout before creating a new FIB payment.", 409);
    let status;
    try {
      const statusData = await fibPaymentStatus(env, existing.payment_id);
      status = verifiedFibPaymentStatus(statusData, existing.amount);
    } catch (exception) {
      return error(exception.message || "Could not check the existing FIB payment.", 502);
    }
    try {
      const result = await env.DB.prepare("UPDATE fib_payments SET status=?, updated_at=? WHERE payment_id=?").bind(status, now(), existing.payment_id).run();
      requireD1WriteSuccess(result, "FIB payment status storage");
    } catch { return error("The shared database could not confirm the FIB payment status.", 503); }
    if (["UNPAID", "PAID"].includes(status) && existing.app_link) return json({ paymentId: existing.payment_id, personalAppLink: existing.app_link, amount, status, validUntil: existing.valid_until });
  }

  let payment;
  try {
    payment = await fibApi(env, "", { method: "POST", body: {
      monetaryValue: { amount: String(amount), currency: "IQD" },
      description: `Shivan Shop ${orderId}`.slice(0, 50),
    } });
  } catch (exception) {
    return error(exception.message || "Could not create a FIB payment.", 502);
  }
  const paymentId = String(payment.paymentId || "");
  const appLink = payment.personalAppLink || payment.businessAppLink || payment.corporateAppLink || "";
  if (!paymentId || !isFibAppLink(appLink)) return error("FIB did not return a valid mobile app payment link.", 502);
  const status = String(payment.status || "UNPAID").toUpperCase();
  try {
    const result = await env.DB.prepare("INSERT INTO fib_payments (payment_id, account_id, order_id, amount, app_link, status, valid_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(paymentId, account.id, orderId, amount, appLink, status, String(payment.validUntil || ""), now(), now()).run();
    requireD1WriteSuccess(result, "FIB payment storage");
  } catch { return error("The FIB payment was created, but its details could not be saved. Do not pay again; contact the store owner.", 503); }
  return json({ paymentId, personalAppLink: appLink, amount, status, validUntil: payment.validUntil || "" });
}

async function handleFibPaymentStatus(request, env, account) {
  if (request.method !== "POST") return error("Method not allowed.", 405);
  if (!account) return error("Sign in to continue.", 401);
  if (account.role === "staff") return error("Staff accounts cannot access customer payment status.", 403);
  const body = await request.json().catch(() => null);
  const paymentId = String(body?.paymentId || "").slice(0, 100);
  if (!paymentId) return error("Payment reference is missing.");
  const payment = await env.DB.prepare("SELECT payment_id, account_id, order_id, amount, status FROM fib_payments WHERE payment_id=?").bind(paymentId).first();
  if (!payment || (account.role !== "owner" && payment.account_id !== account.id)) return error("FIB payment was not found.", 404);
  let status;
  try {
    const statusData = await fibPaymentStatus(env, paymentId);
    status = verifiedFibPaymentStatus(statusData, payment.amount);
  } catch (exception) {
    return error(exception.message || "Could not verify the FIB payment.", 502);
  }
  try {
    const result = await env.DB.prepare("UPDATE fib_payments SET status=?, updated_at=? WHERE payment_id=?").bind(status, now(), paymentId).run();
    requireD1WriteSuccess(result, "FIB payment status storage");
  } catch { return error("The shared database could not confirm the FIB payment status.", 503); }
  return json({ paymentId, orderId: payment.order_id, amount: Number(payment.amount), status });
}

function shopValidationError(code,message){const exception=new Error(message);exception.code=code;return exception;}
function normalizeOwnerNotificationPreferences(value){
  if(!value||typeof value!=="object"||Array.isArray(value))throw shopValidationError("INVALID_NOTIFICATION_PREFERENCES","Owner notification preferences must be an object.");
  const result={version:1};
  for(const type of OWNER_NOTIFICATION_EVENT_TYPES){
    const row=value[type]===undefined?{}:value[type];
    if(!row||typeof row!=="object"||Array.isArray(row))throw shopValidationError("INVALID_NOTIFICATION_PREFERENCES","Each Owner notification preference must be an object.");
    for(const channel of ["inApp","push"])if(row[channel]!==undefined&&typeof row[channel]!=="boolean")throw shopValidationError("INVALID_NOTIFICATION_PREFERENCES","Owner notification preferences must use true or false values.");
    result[type]={inApp:row.inApp!==false,push:row.push!==false};
  }
  return result;
}
function normalizeOwnerDeliveryConfiguration(value){
  if(!value||typeof value!=="object"||Array.isArray(value))throw shopValidationError("INVALID_DELIVERY_SETTINGS","Store delivery settings must be an object.");
  if(value.deliveryChargingEnabled!==undefined&&typeof value.deliveryChargingEnabled!=="boolean")throw shopValidationError("INVALID_DELIVERY_SETTINGS","Delivery charging must be enabled or disabled.");
  const zones=Array.isArray(value.deliveryZones)?value.deliveryZones:[];
  if(!Array.isArray(value.deliveryZones)&&value.deliveryZones!==undefined)throw shopValidationError("INVALID_DELIVERY_SETTINGS","Delivery zones must be a list.");
  if(zones.length>100)throw shopValidationError("INVALID_DELIVERY_SETTINGS","No more than 100 delivery zones can be saved.");
  const ids=new Set(),names=new Set(),normalized=[];
  for(const zone of zones){
    const id=String(zone?.id||"").trim(),name=String(zone?.name||"").trim(),fee=zone?.fee,normalizedName=name.toLocaleLowerCase();
    if(!/^[A-Za-z0-9_-]{8,80}$/.test(id)||name.length<2||name.length>80||!Number.isSafeInteger(fee)||fee<0||fee>MAX_DELIVERY_ZONE_FEE_IQD)throw shopValidationError("INVALID_DELIVERY_SETTINGS","Each delivery zone needs an ID, name, and whole nonnegative IQD fee.");
    if(ids.has(id)||names.has(normalizedName))throw shopValidationError("INVALID_DELIVERY_SETTINGS","Delivery zone IDs and names must be unique.");
    ids.add(id);names.add(normalizedName);normalized.push({id,name,fee});
  }
  const enabled=value.deliveryChargingEnabled===true;
  if(enabled&&!normalized.length)throw shopValidationError("INVALID_DELIVERY_SETTINGS","Add at least one delivery zone before enabling delivery charges.");
  return{deliveryZones:normalized,deliveryChargingEnabled:enabled};
}
function resolveDeliverySelection(appearance,requestedZoneId){
  let config;try{config=normalizeOwnerDeliveryConfiguration(appearance||{});}catch(exception){return{ok:false,message:"The store delivery settings are invalid. Contact the store owner."};}
  const id=String(requestedZoneId||"");
  if(!config.deliveryChargingEnabled)return id?{ok:false,message:"Delivery charging is inactive. Refresh checkout and try again."}:{ok:true,zoneId:"",zoneName:"",fee:0};
  const zone=config.deliveryZones.find(item=>item.id===id);
  if(!zone)return{ok:false,message:"Choose a valid delivery zone before payment or order submission."};
  return{ok:true,zoneId:zone.id,zoneName:zone.name,fee:zone.fee};
}
async function readDeliverySelection(env,requestedZoneId){
  try{const row=await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(OWNER_APPEARANCE_KEY).first();return resolveDeliverySelection(asJson(row?.value,{}),requestedZoneId);}
  catch{return{ok:false,message:"The store delivery settings could not be verified. Try again."};}
}

function validateOwnerCategoryMetadata(value) {
  const invalid = message => shopValidationError("INVALID_CATEGORY_DATA", message);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("Category metadata must be an object.");
  const entries = Object.entries(value);
  if (entries.length > 250) throw invalid("A maximum of 250 category entries is supported.");
  for (const [name, category] of entries) {
    if (!name.trim() || name.length > 40 || !category || typeof category !== "object" || Array.isArray(category)) throw invalid("Category metadata is invalid.");
    if (category.en !== undefined && (typeof category.en !== "string" || category.en.trim().length > 40)) throw invalid("Category English names must be 40 characters or fewer.");
    if (category.ar !== undefined && (typeof category.ar !== "string" || category.ar.trim().length > 40)) throw invalid("Category Arabic names must be 40 characters or fewer.");
    if (category.visible !== undefined && typeof category.visible !== "boolean") throw invalid("Category visibility must be true or false.");
    if (category.order !== undefined && (!Number.isSafeInteger(category.order) || category.order < 0 || category.order > 10000)) throw invalid("Category order is invalid.");
    if (category.emoji !== undefined && (typeof category.emoji !== "string" || category.emoji.length > 8)) throw invalid("Legacy category metadata is invalid.");
    if (category.image !== undefined && category.image !== "") {
      if (typeof category.image !== "string") throw invalid("Category images must use a shared image address.");
      const sharedImage = /^\/api\/media\/shop\/[A-Za-z0-9_-]{43}\.(?:jpg|png|webp|gif)$/i.test(category.image);
      const inlineImage = /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(category.image);
      if (!sharedImage && !inlineImage) throw invalid("Category images must be uploaded to the shared image storage.");
    }
  }
}

function validateOwnerCategoryNames(value) {
  if (!Array.isArray(value) || value.length > 250) throw shopValidationError("INVALID_CATEGORY_DATA", "Category names must be a list.");
  const seen = new Set();
  for (const category of value) {
    if (typeof category !== "string" || !category.trim() || category.trim().length > 40) throw shopValidationError("INVALID_CATEGORY_DATA", "Category names must be 40 characters or fewer.");
    const key = category.trim().toLocaleLowerCase();
    if (seen.has(key)) throw shopValidationError("INVALID_CATEGORY_DATA", "Category names must be unique.");
    seen.add(key);
  }
}
async function saveShopValue(env, key, rawValue, requestId = "", actor = null) {
  if (!SHOP_KEYS.has(key)) throw new Error("Unsupported shop data key.");
  let value = String(rawValue ?? "");
  if (key === OWNER_NOTIFICATION_PREFERENCES_KEY) value = JSON.stringify(normalizeOwnerNotificationPreferences(asJson(value, null)));
  if (key === OWNER_APPEARANCE_KEY) {
    const parsed = asJson(value, null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw shopValidationError("INVALID_DELIVERY_SETTINGS", "Store settings must be an object.");
    value = JSON.stringify({ ...parsed, ...normalizeOwnerDeliveryConfiguration(parsed) });
  }
  if (key === "shivan_shop_categories") {
    const categories = asJson(value, null);
    validateOwnerCategoryNames(categories);
    value = JSON.stringify(categories.map(category => category.trim()));
  }
  if (key === "shivan_shop_category_meta") {
    const metadata = asJson(value, null);
    validateOwnerCategoryMetadata(metadata);
    const mediaWrites = new Map();
    value = JSON.stringify(await persistImages(metadata, env, mediaWrites));
    await persistShopImages(env, mediaWrites, requestId);
  }
  if (key === "shivan_shop_ios_onboarding_images") {
    const images = asJson(value, null);
    if (!Array.isArray(images) || images.length !== 3 || !images.every(validPromotionalImageUrl)) {
      const validationError = new Error("Exactly three secure promotional image URLs are required.");
      validationError.code = "INVALID_PROMOTIONAL_IMAGES";
      throw validationError;
    }
    value = JSON.stringify(images);
  }
  if (key === "shivan_shop_products" || key === "shivan_shop_ads") {
    const parsed = asJson(value);
    if (!Array.isArray(parsed)) throw new Error("Shop data must be a list.");
    if (key === PRODUCTS_KEY) {
      validateProductPriceDetails(parsed);
      validateProductStoreAvailability(parsed);
      if (parsed.some(product => product && Object.hasOwn(product, "isNewModel") && typeof product.isNewModel !== "boolean")) throw shopValidationError("INVALID_NEW_MODEL_STATE", "New model membership must be true or false.");
      const previousRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
      const previousProducts = asJson(previousRow?.value, []);
      const previousProductList = Array.isArray(previousProducts) ? previousProducts : [];
      const previousById = new Map(previousProductList.map(product => [String(product?.id ?? ""), product]));
      const assignmentsPreserved = parsed.map(product => {
        if (!product || typeof product !== "object" || Array.isArray(product) || Object.hasOwn(product, "storeAvailability")) return product;
        const previous = previousById.get(String(product.id ?? ""));
        return ["shop1", "shop2", "both"].includes(previous?.storeAvailability) ? { ...product, storeAvailability: previous.storeAvailability } : product;
      });
      value = JSON.stringify(normalizeProductQrIds(assignmentsPreserved, previousProductList));
    }
    const normalized = asJson(value, parsed);
    const mediaWrites = new Map();
    value = JSON.stringify(await persistImages(normalized, env, mediaWrites));
    // Write image bytes to shared R2 before saving URLs into D1. If any object
    // write fails, the product/banner record is left untouched.
    await persistShopImages(env, mediaWrites, requestId);
  }
  logOwnerSave("shop.data.d1_write_started", requestId, {
    payloadBytes: new TextEncoder().encode(value).byteLength,
    productCount: key === "shivan_shop_products" ? (asJson(value, []).length || 0) : 0,
  });
  const timestamp = now();
  const saveStatement = env.DB.prepare("INSERT INTO shop_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
    .bind(key, value, timestamp);
  let result;
  if (actor?.role === "staff") {
    const branchId = await assignedStaffBranch(env, actor.id);
    if (!branchId) throw new Error("The Main Owner must assign an employee to a store before they can make changes.");
    const scopedSave = env.DB.prepare("INSERT INTO shop_state (key, value, updated_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM staff_store_assignments WHERE staff_id=? AND branch_id=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
      .bind(key, value, timestamp, actor.id, branchId);
    result = await env.DB.batch([scopedSave, activityLogStatement(env, actor, "employee.shop_data.updated", { branchId, details: { key }, onlyIfChanged: true })]);
    if (Number(result?.[0]?.meta?.changes) !== 1 || Number(result?.[1]?.meta?.changes) !== 1) {
      const scopedError = new Error("The Main Owner must assign your store before you can make changes.");
      scopedError.code = "STAFF_BRANCH_ASSIGNMENT_REQUIRED";
      throw scopedError;
    }
  } else result = await saveStatement.run();
  requireD1WriteSuccess(result, "Shop data storage");
  logOwnerSave("shop.data.d1_write_confirmed", requestId, { payloadBytes: new TextEncoder().encode(value).byteLength, d1Success: true });
  return value;
}

function requireOwnerRole(account) {
  if (!account) return error("Sign in with the store owner account to continue.", 401);
  if (account.role !== "owner") return error("Only the store owner can manage Owner and customer notification settings.", 403);
  return null;
}

function requireOwner(account) {
  if (!account) return error("Sign in with the store owner account to manage inventory.", 401);
  if (!isMainOwnerAccount(account) && !(account.role === "staff" && staffHasPermission(account, "inventory"))) return error("Inventory permission is required to manage stock.", 403);
  return null;
}

function inventoryVariantView(match) {
  if (!match) return null;
  const { product, variant } = match;
  return {
    qrId: variant.qrId,
    qr: inventoryQrPayload(variant.qrId),
    productId: product.id,
    productName: String(product.name || product.names?.en || "Product"),
    color: variant.color,
    colorName: (product.colorNames || [])[Math.max(0, (product.colors || []).indexOf(variant.color))] || String(variant.color || ""),
    size: String(variant.size || ""),
    stock: Math.max(0, Math.floor(Number(variant.stock) || 0)),
  };
}

function branchInventoryVariantView(match, branchRow) {
  if (!match || branchRow?.inventory_status !== "confirmed" || branchRow.quantity == null || !Number.isSafeInteger(Number(branchRow.quantity))) return null;
  return { ...inventoryVariantView(match), stock: Number(branchRow.quantity), branchId: String(branchRow.branch_id), inventoryStatus: "confirmed" };
}

async function adjustAssignedBranchInventory(env, account, match, branchRow, qrId, action, quantity, operationId, operationKey) {
  const stock = Number(branchRow?.quantity);
  if (branchRow?.inventory_status !== "confirmed" || branchRow.quantity == null || !Number.isSafeInteger(stock) || stock < 0) return json({ error: "The Main Owner must confirm this branch quantity before an employee can change it.", code: "BRANCH_INVENTORY_NEEDS_REVIEW" }, 409);
  if (action === "sale" && quantity > stock) return error(stock === 0 ? "This branch variant is out of stock." : "There is not enough stock in your assigned branch.", 409);
  if (action === "restock" && stock + quantity > 1000000) return error("The resulting branch stock is above the supported limit.", 400);
  const nextStock = action === "sale" ? stock - quantity : stock + quantity;
  const branchId = String(branchRow.branch_id);
  const timestamp = now();
  const pendingToken = `pending:${crypto.randomUUID()}`;
  const resultVariant = { ...inventoryVariantView(match), stock: nextStock, branchId, inventoryStatus: "confirmed" };
  const completedValue = JSON.stringify({ state: "complete", action, quantity, variant: resultVariant, branchId, completedAt: timestamp });
  const statements = [
    env.DB.prepare("INSERT INTO staff_state (staff_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(staff_id, key) DO NOTHING").bind(account.id, operationKey, pendingToken, timestamp),
    env.DB.prepare("UPDATE product_branch_inventory SET quantity=?, updated_by=?, updated_at=? WHERE product_id=? AND branch_id=? AND variant_qr_id=? AND quantity=? AND inventory_status='confirmed' AND EXISTS (SELECT 1 FROM staff_store_assignments WHERE staff_id=? AND branch_id=?)")
      .bind(nextStock, account.id, timestamp, String(match.product.id), branchId, qrId, stock, account.id, branchId),
    env.DB.prepare("UPDATE staff_state SET value=?, updated_at=? WHERE staff_id=? AND key=? AND value=? AND changes()=1")
      .bind(completedValue, timestamp, account.id, operationKey, pendingToken),
    activityLogStatement(env, account, `branch_inventory.${action}`, { branchId, productId: String(match.product.id), variantQrId: qrId, quantityDelta: action === "sale" ? -quantity : quantity, requestId: operationId, onlyIfChanged: true }),
    env.DB.prepare("DELETE FROM staff_state WHERE staff_id=? AND key=? AND value=?").bind(account.id, operationKey, pendingToken),
  ];
  let results;
  try { results = await env.DB.batch(statements); requireD1WriteSuccess(results, "Branch inventory adjustment"); }
  catch { return error("The assigned branch inventory could not confirm this change. Refresh before retrying.", 503); }
  if (Number(results?.[0]?.meta?.changes) !== 1) {
    const raced = await env.DB.prepare("SELECT value FROM staff_state WHERE staff_id=? AND key=?").bind(account.id, operationKey).first();
    const saved = asJson(raced?.value, {});
    if (saved.state === "complete" && saved.branchId === branchId) return json({ ok: true, duplicate: true, variant: saved.variant, action: saved.action, quantity: saved.quantity });
    return error("This inventory operation was already used or your store assignment changed. Refresh and try again.", 409);
  }
  if (Number(results?.[1]?.meta?.changes) !== 1 || Number(results?.[2]?.meta?.changes) !== 1 || Number(results?.[3]?.meta?.changes) !== 1) return error("The branch stock change could not be confirmed. Refresh the inventory before retrying.", 409);
  return json({ ok: true, duplicate: false, variant: resultVariant, action, quantity, branchId });
}

function posSaleView(row) {
  return {
    id: String(row.id || ""), operationId: String(row.operation_id || ""),
    productId: String(row.product_id || ""), productName: String(row.product_name || "Product"),
    qrId: String(row.variant_qr_id || ""), image: String(row.image_url || ""),
    color: String(row.color || ""), size: String(row.size || ""),
    quantity: Number(row.quantity) || 0, unitPrice: Number(row.unit_price_iqd) || 0,
    originalUnitPrice: Number(row.original_unit_price_iqd) || 0,
    discountPercent: Number(row.discount_percent) || 0, total: Number(row.total_iqd) || 0,
    createdAt: String(row.created_at || ""),
  };
}

function replayPosSale(row, account, qrId, quantity) {
  if (!row) return null;
  if (String(row.owner_id || "") !== String(account?.id || "") || String(row.variant_qr_id || "").toLowerCase() !== qrId || Number(row.quantity) !== quantity) {
    return error("This sale reference has already been used for a different sale. Scan the product again.", 409);
  }
  return json({ ok: true, confirmed: true, duplicate: true, sale: posSaleView(row) });
}

function posVariantView(match) {
  if (!match) return null;
  const { product, variant } = match;
  let pricing;
  try { pricing = productPriceDetails(product); }
  catch { return null; }
  const discountPercent = customerProductDiscount(product);
  const unitPrice = Number((BigInt(pricing.originalPrice) * BigInt(100 - discountPercent) + 50n) / 100n);
  const stock = Number(variant.stock);
  if (!Number.isSafeInteger(stock) || stock < 0 || !Number.isSafeInteger(unitPrice)) return null;
  const colorIndex = (product.colors || []).findIndex(value => normalizeVariantColor(typeof value === "object" ? value?.value : value) === variant.color);
  const images = Array.isArray(product.images) ? product.images : [];
  const imageValues = [
    ...images.filter(item => normalizeVariantColor(item?.color) === variant.color).map(item => item?.url || item?.src),
    ...images.map(item => item?.url || item?.src), product.image,
  ];
  const image = imageValues.map(value => String(value || "").trim()).find(value =>
    /^https:\/\//i.test(value) || /^\/api\/media\//.test(value) || /^data:image\//i.test(value),
  ) || "";
  return {
    qrId: variant.qrId, productId: String(product.id),
    productName: String(product.name || product.names?.en || "Product"), image,
    color: String(variant.color || ""),
    colorName: (product.colorNames || [])[Math.max(0, colorIndex)] || String(variant.color || ""),
    size: String(variant.size || ""), stock, originalPrice: pricing.originalPrice,
    discountPercent, unitPrice,
  };
}

async function handlePos(request, env, account, route) {
  const url = new URL(request.url);
  if (route === "pos/sales" && request.method === "GET") {
    if (!account) return error("Sign in with the store owner account to view in-store sales.", 401);
    if (account.role !== "owner" && !(account.role === "staff" && staffHasPermission(account, "reports"))) return error("Owner reports permission is required to view in-store sales.", 403);
    const parseBoundary = (value, fallback) => {
      if (!value) return fallback;
      const time = Date.parse(value);
      return Number.isFinite(time) ? new Date(time).toISOString() : "";
    };
    const from = parseBoundary(url.searchParams.get("from"), "1970-01-01T00:00:00.000Z");
    const to = parseBoundary(url.searchParams.get("to"), new Date().toISOString());
    if (!from || !to || from > to) return error("Choose a valid in-store sales date range.");
    const result = await env.DB.prepare("SELECT id, operation_id, product_id, product_name, variant_qr_id, image_url, color, size, quantity, unit_price_iqd, original_unit_price_iqd, discount_percent, total_iqd, created_at FROM pos_sales WHERE created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT 25").bind(from, to).all();
    const aggregate = await env.DB.prepare("SELECT COUNT(*) AS sale_count, COALESCE(SUM(quantity), 0) AS units_sold, COALESCE(SUM(total_iqd), 0) AS revenue_iqd FROM pos_sales WHERE created_at >= ? AND created_at <= ?").bind(from, to).first();
    return json({ ok: true, summary: { sales: Number(aggregate?.sale_count) || 0, units: Number(aggregate?.units_sold) || 0, revenue: Number(aggregate?.revenue_iqd) || 0 }, recent: (result?.results || []).map(posSaleView) }, 200, { "Cache-Control": "private, no-store" });
  }

  const denied = requireOwnerRole(account);
  if (denied) return denied;
  if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return error("Cross-origin POS changes are not allowed.", 403);

  if (route === "pos/variant" && request.method === "GET") {
    const qrId = parseInventoryQrId(url.searchParams.get("qr"));
    if (!qrId) return error("That QR code is not a Shivan Shop product variant.");
    const row = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
    const products = asJson(row?.value, []);
    const match = Array.isArray(products) ? findVariantByQrId(products, qrId) : null;
    if (!match) return error("This product variant was not found in the shared inventory.", 404);
    const variant = posVariantView(match);
    if (!variant) return error("This product has invalid pricing or inventory data. Correct it before selling.", 409);
    return json({ ok: true, variant }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "pos/sales" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const qrId = parseInventoryQrId(body?.qrId);
    const quantity = Number(body?.quantity);
    const operationId = String(body?.operationId || "").toLowerCase();
    if (!qrId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000) return error("Scan a product and choose a valid whole quantity.");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)) return error("The sale confirmation reference is invalid.");
    const prior = await env.DB.prepare("SELECT id, owner_id, operation_id, product_id, product_name, variant_qr_id, image_url, color, size, quantity, unit_price_iqd, original_unit_price_iqd, discount_percent, total_iqd, created_at FROM pos_sales WHERE operation_id=?").bind(operationId).first();
    if (prior) return replayPosSale(prior, account, qrId, quantity);

    const productRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
    const products = asJson(productRow?.value, null);
    if (!Array.isArray(products) || typeof productRow?.value !== "string") return error("Shared inventory is unavailable.", 503);
    const match = findVariantByQrId(products, qrId);
    if (!match) return error("This product variant was not found in the shared inventory.", 404);
    const variant = posVariantView(match);
    if (!variant) return error("This product has invalid pricing or inventory data. Correct it before selling.", 409);
    if (quantity > variant.stock) return error(variant.stock === 0 ? "This variant is out of stock." : "There is not enough stock for that sale.", 409);
    const total = variant.unitPrice * quantity;
    if (!Number.isSafeInteger(total)) return error("The sale total is above the supported limit.", 400);
    const nextProducts = products.map(product => {
      if (String(product.id) !== variant.productId) return product;
      const nextVariants = (product.variants || []).map(item => String(item.qrId || "").toLowerCase() === qrId ? { ...item, stock: variant.stock - quantity } : item);
      return { ...product, variants: nextVariants, stock: nextVariants.reduce((sum, item) => sum + Math.max(0, Math.floor(Number(item.stock) || 0)), 0) };
    });
    const nextProductsValue = JSON.stringify(nextProducts);
    const createdAt = now();
    const saleId = crypto.randomUUID();
    const update = env.DB.prepare("UPDATE shop_state SET value=?, updated_at=? WHERE key=? AND value=?")
      .bind(nextProductsValue, createdAt, PRODUCTS_KEY, productRow.value);
    const insert = env.DB.prepare("INSERT INTO pos_sales (id, operation_id, owner_id, product_id, product_name, variant_qr_id, image_url, color, size, quantity, unit_price_iqd, original_unit_price_iqd, discount_percent, total_iqd, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes()=1")
      .bind(saleId, operationId, account.id, variant.productId, variant.productName, qrId, variant.image, variant.color, variant.size, quantity, variant.unitPrice, variant.originalPrice, variant.discountPercent, total, createdAt);
    let results;
    try {
      results = await env.DB.batch([update, insert]);
      requireD1WriteSuccess(results, "In-store sale");
    } catch {
      const duplicate = await env.DB.prepare("SELECT id, owner_id, operation_id, product_id, product_name, variant_qr_id, image_url, color, size, quantity, unit_price_iqd, original_unit_price_iqd, discount_percent, total_iqd, created_at FROM pos_sales WHERE operation_id=?").bind(operationId).first();
      if (duplicate) return replayPosSale(duplicate, account, qrId, quantity);
      return error("The database could not confirm this sale. Check inventory before retrying.", 503);
    }
    if (Number(results?.[0]?.meta?.changes) !== 1 || Number(results?.[1]?.meta?.changes) !== 1) {
      const duplicate = await env.DB.prepare("SELECT id, owner_id, operation_id, product_id, product_name, variant_qr_id, image_url, color, size, quantity, unit_price_iqd, original_unit_price_iqd, discount_percent, total_iqd, created_at FROM pos_sales WHERE operation_id=?").bind(operationId).first();
      if (duplicate) return replayPosSale(duplicate, account, qrId, quantity);
      return error("Inventory changed while this sale was being confirmed. Refresh the variant and try again.", 409);
    }
    try { await broadcastSync(env); } catch { /* the confirmed D1 stock value remains available through refresh */ }
    return json({ ok: true, confirmed: true, duplicate: false, sale: posSaleView({ id: saleId, operation_id: operationId, product_id: variant.productId, product_name: variant.productName, variant_qr_id: qrId, image_url: variant.image, color: variant.color, size: variant.size, quantity, unit_price_iqd: variant.unitPrice, original_unit_price_iqd: variant.originalPrice, discount_percent: variant.discountPercent, total_iqd: total, created_at: createdAt }), remainingStock: variant.stock - quantity });
  }

  return error("Not found.", 404);
}

async function handleInventory(request, env, account, route) {
  const denied = requireOwner(account);
  if (denied) return denied;
  const url = new URL(request.url);
  if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return error("Cross-origin inventory changes are not allowed.", 403);

  if (route === "inventory/qr/ensure" && request.method === "POST") {
    if (!isMainOwnerAccount(account)) return error("Only the Main Owner can prepare QR codes for shared products.", 403);
    const row = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
    if (typeof row?.value !== "string") return json({ ok: true, changed: false, products: [] });
    const previous = asJson(row.value, null);
    if (!Array.isArray(previous)) return error("Shop inventory is invalid.", 409);
    const products = normalizeProductQrIds(previous, previous);
    const nextValue = JSON.stringify(products);
    let changed = nextValue !== row.value;
    if (changed) {
      const result = await env.DB.prepare("UPDATE shop_state SET value=?, updated_at=? WHERE key=? AND value=?")
        .bind(nextValue, now(), PRODUCTS_KEY, row.value).run();
      requireD1WriteSuccess(result, "Variant QR code storage");
      if (Number(result?.meta?.changes) !== 1) return error("Inventory changed while QR codes were being prepared. Refresh and try again.", 409);
      await broadcastSync(env);
    }
    const variantCount = products.reduce((sum, product) => sum + (product.variants?.length || 0), 0);
    return json({ ok: true, changed, variantCount, products });
  }

  if (route === "inventory/variant" && request.method === "GET") {
    const qrId = parseInventoryQrId(url.searchParams.get("qr"));
    if (!qrId) return error("That QR code is not a Shivan Shop product variant.");
    const row = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
    const products = asJson(row?.value, []);
    const match = Array.isArray(products) ? findVariantByQrId(products, qrId) : null;
    if (!match) return error("This product variant was not found in the shared inventory.", 404);
    if (account.role === "staff") {
      const branchId = await assignedStaffBranch(env, account.id);
      if (!branchId) return error("The Main Owner must assign your store before you can access branch inventory.", 403);
      if (match.product.storeAvailability !== branchId && match.product.storeAvailability !== "both") return error("This product is not assigned to your store.", 404);
      const requestedBranch = url.searchParams.get("branchId");
      if (requestedBranch && normalizeStoreBranchId(requestedBranch) !== branchId) return error("You can only access inventory for your assigned store.", 403);
      const branchRow = await env.DB.prepare("SELECT branch_id, quantity, inventory_status FROM product_branch_inventory WHERE product_id=? AND branch_id=? AND variant_qr_id=?")
        .bind(String(match.product.id), branchId, qrId).first();
      const variant = branchInventoryVariantView(match, branchRow);
      if (!variant) return json({ error: "The Main Owner must review this branch quantity before it can be used.", code: "BRANCH_INVENTORY_NEEDS_REVIEW", branchId }, 409);
      return json({ ok: true, variant }, 200, { "Cache-Control": "private, no-store" });
    }
    return json({ ok: true, variant: inventoryVariantView(match) });
  }

  if (route === "inventory/operation" && request.method === "GET") {
    const operationId = String(url.searchParams.get("operationId") || "").toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)) return error("The inventory operation reference is invalid.");
    const row = account.role === "staff"
      ? await env.DB.prepare("SELECT value FROM staff_state WHERE staff_id=? AND key=?").bind(account.id, `${INVENTORY_OPERATION_PREFIX}${operationId}`).first()
      : await env.DB.prepare("SELECT value FROM user_state WHERE account_id=? AND key=?").bind(account.id, `${INVENTORY_OPERATION_PREFIX}${operationId}`).first();
    if (!row) return json({ ok: true, found: false });
    const operation = asJson(row.value, {});
    if (account.role === "staff") {
      const branchId = await assignedStaffBranch(env, account.id);
      if (!branchId || operation.branchId !== branchId) return error("This inventory operation is outside your assigned store.", 403);
    }
    if (operation.state !== "complete") return json({ ok: true, found: true, pending: true }, 202);
    return json({ ok: true, found: true, pending: false, operation });
  }

  if (route === "inventory/adjust" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const qrId = parseInventoryQrId(body?.qrId);
    const action = String(body?.action || "");
    const quantity = Number(body?.quantity);
    const operationId = String(body?.operationId || "").toLowerCase();
    if (!qrId || !["sale", "restock"].includes(action) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999999) return error("Choose a valid variant, action, and whole quantity.");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)) return error("The inventory operation reference is invalid.");
    const operationKey = `${INVENTORY_OPERATION_PREFIX}${operationId}`;
    const operationTable = account.role === "staff" ? "staff_state" : "user_state";
    const operationOwnerColumn = account.role === "staff" ? "staff_id" : "account_id";
    const staffBranchId = account.role === "staff" ? await assignedStaffBranch(env, account.id) : "";
    if (account.role === "staff" && !staffBranchId) return error("The Main Owner must assign your store before you can change branch inventory.", 403);
    const previousOperation = await env.DB.prepare(`SELECT value FROM ${operationTable} WHERE ${operationOwnerColumn}=? AND key=?`).bind(account.id, operationKey).first();
    if (previousOperation) {
      const saved = asJson(previousOperation.value, {});
      if (saved.state === "complete") {
        if (account.role === "staff" && saved.branchId !== staffBranchId) return error("This inventory operation is outside your assigned store.", 403);
        return json({ ok: true, duplicate: true, variant: saved.variant, action: saved.action, quantity: saved.quantity });
      }
      return error("This inventory change is already being processed. Wait briefly, then scan again.", 409);
    }

    const productRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
    const products = asJson(productRow?.value, null);
    if (!Array.isArray(products)) return error("Shared inventory is unavailable.", 503);
    const match = findVariantByQrId(products, qrId);
    if (!match) return error("This product variant was not found in the shared inventory.", 404);
    if (account.role === "staff") {
      if (match.product.storeAvailability !== staffBranchId && match.product.storeAvailability !== "both") return error("This product is not assigned to your store.", 404);
      const branchRow = await env.DB.prepare("SELECT branch_id, quantity, inventory_status FROM product_branch_inventory WHERE product_id=? AND branch_id=? AND variant_qr_id=?")
        .bind(String(match.product.id), staffBranchId, qrId).first();
      if (!branchInventoryVariantView(match, branchRow)) return json({ error: "The Main Owner must review this branch quantity before it can be changed.", code: "BRANCH_INVENTORY_NEEDS_REVIEW", branchId: staffBranchId }, 409);
      return adjustAssignedBranchInventory(env, account, match, branchRow, qrId, action, quantity, operationId, operationKey);
    }
    const stock = Math.max(0, Math.floor(Number(match.variant.stock) || 0));
    if (action === "sale" && quantity > stock) return error(stock === 0 ? "This variant is out of stock." : "There is not enough stock for that sale.", 409);
    if (action === "restock" && stock + quantity > 1000000) return error("The resulting stock is above the supported limit.", 400);
    const nextStock = action === "sale" ? stock - quantity : stock + quantity;
    match.variant.stock = nextStock;
    match.product.stock = (match.product.variants || []).reduce((sum, item) => sum + Math.max(0, Math.floor(Number(item.stock) || 0)), 0);
    const nextProductsValue = JSON.stringify(products);
    const pendingToken = `pending:${crypto.randomUUID()}`;
    const resultVariant = { ...inventoryVariantView(match), stock: nextStock };
    const completedValue = JSON.stringify({ state: "complete", action, quantity, variant: resultVariant, completedAt: now() });
    const statements = [
      env.DB.prepare(`INSERT INTO ${operationTable} (${operationOwnerColumn}, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(${operationOwnerColumn}, key) DO NOTHING`)
        .bind(account.id, operationKey, pendingToken, now()),
      env.DB.prepare(`UPDATE shop_state SET value=?, updated_at=? WHERE key=? AND value=? AND EXISTS (SELECT 1 FROM ${operationTable} WHERE ${operationOwnerColumn}=? AND key=? AND value=?)`)
        .bind(nextProductsValue, now(), PRODUCTS_KEY, productRow.value, account.id, operationKey, pendingToken),
      env.DB.prepare(`UPDATE ${operationTable} SET value=?, updated_at=? WHERE ${operationOwnerColumn}=? AND key=? AND value=? AND EXISTS (SELECT 1 FROM shop_state WHERE key=? AND value=?)`)
        .bind(completedValue, now(), account.id, operationKey, pendingToken, PRODUCTS_KEY, nextProductsValue),
      activityLogStatement(env, account, `legacy_inventory.${action}`, { productId: String(match.product.id), variantQrId: qrId, quantityDelta: action === "sale" ? -quantity : quantity, requestId: operationId, onlyIfChanged: true }),
      env.DB.prepare(`DELETE FROM ${operationTable} WHERE ${operationOwnerColumn}=? AND key=? AND value=?`)
        .bind(account.id, operationKey, pendingToken),
    ];
    let results;
    try {
      results = await env.DB.batch(statements);
      requireD1WriteSuccess(results, "Inventory adjustment");
    } catch {
      return error("The shared database could not confirm this stock change. Check the current stock before trying again.", 503);
    }
    if (Number(results?.[0]?.meta?.changes) !== 1) {
      const racedOperation = await env.DB.prepare(`SELECT value FROM ${operationTable} WHERE ${operationOwnerColumn}=? AND key=?`).bind(account.id, operationKey).first();
      const saved = asJson(racedOperation?.value, {});
      if (saved.state === "complete") return json({ ok: true, duplicate: true, variant: saved.variant, action: saved.action, quantity: saved.quantity });
      return error("Inventory changed on another device. Refresh the variant and try again.", 409);
    }
    if (Number(results?.[1]?.meta?.changes) !== 1 || Number(results?.[2]?.meta?.changes) !== 1 || Number(results?.[3]?.meta?.changes) !== 1) return error("The stock change could not be confirmed. Refresh the inventory before retrying.", 503);
    await broadcastSync(env);
    await syncCurrentOwnerPushProducts(env, String(account.id));
    return json({ ok: true, duplicate: false, variant: resultVariant, action, quantity });
  }
  return error("Inventory route not found.", 404);
}

function validPromotionalImageUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return false;
  if (/^\/api\/media\/shop\/[A-Za-z0-9_-]{43}\.(?:jpg|png|webp|gif)$/i.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}

function accountView(row) {
  return { id: row.id, name: row.name, identifier: row.identifier, role: row.role, createdAt: row.created_at };
}

async function staffAccountList(env) {
  const result = await env.DB.prepare("SELECT a.id, a.identifier, a.name, a.disabled, a.created_at, a.updated_at, p.permission, x.branch_id FROM staff_accounts a LEFT JOIN staff_account_permissions p ON p.staff_id=a.id LEFT JOIN staff_store_assignments x ON x.staff_id=a.id ORDER BY a.created_at DESC, a.id").all();
  const accounts = new Map();
  for (const row of result.results || []) {
    let account = accounts.get(row.id);
    if (!account) {
      account = { id: row.id, identifier: row.identifier, name: row.name, disabled: Number(row.disabled) === 1, createdAt: row.created_at, updatedAt: row.updated_at, assignedBranchId: normalizeStoreBranchId(row.branch_id) || null, permissions: [] };
      accounts.set(row.id, account);
    }
    if (STAFF_PERMISSION_KEYS.includes(row.permission) && !account.permissions.includes(row.permission)) account.permissions.push(row.permission);
  }
  return [...accounts.values()];
}

async function staffAccountById(env, id) {
  const row = await env.DB.prepare("SELECT a.id, a.identifier, a.name, a.disabled, a.created_at, a.updated_at, x.branch_id FROM staff_accounts a LEFT JOIN staff_store_assignments x ON x.staff_id=a.id WHERE a.id=?").bind(id).first();
  if (!row) return null;
  return { id: row.id, identifier: row.identifier, name: row.name, disabled: Number(row.disabled) === 1, createdAt: row.created_at, updatedAt: row.updated_at, assignedBranchId: normalizeStoreBranchId(row.branch_id) || null, permissions: await staffPermissionsFor(env, id) };
}

async function phase1DashboardEnabled(env) {
  const row = await env.DB.prepare("SELECT enabled FROM owner_dashboard_flags WHERE flag=?").bind("phase1").first();
  return Number(row?.enabled) === 1;
}

function phase1InventoryKey(productId, qrId, branchId) {
  return JSON.stringify([String(productId || ""), String(qrId || "").toLowerCase(), String(branchId || "")]);
}

async function handleOwnerDashboardPhase1(request, env, account, route) {
  if (!account) return error("Sign in with the Main Owner account to continue.", 401);
  if (!isMainOwnerAccount(account)) return error("Only the Main Owner can access the Phase 1 dashboard.", 403);
  const url = new URL(request.url);

  if (route === "owner-dashboard/phase1/flag" && request.method === "GET") {
    return json({ enabled: await phase1DashboardEnabled(env) }, 200, { "Cache-Control": "private, no-store" });
  }
  if (route === "owner-dashboard/phase1/flag" && request.method === "PUT") {
    const body = await request.json().catch(() => null);
    if (typeof body?.enabled !== "boolean" || Object.keys(body).some(key => key !== "enabled")) return error("Choose whether the Phase 1 dashboard is enabled.");
    const enabled = body.enabled ? 1 : 0;
    const timestamp = now();
    const statements = [
      env.DB.prepare("INSERT INTO owner_dashboard_flags (flag, enabled, updated_by, updated_at) VALUES ('phase1', ?, ?, ?) ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=excluded.updated_at").bind(enabled, account.id, timestamp),
      activityLogStatement(env, account, enabled ? "phase1_dashboard.enabled" : "phase1_dashboard.disabled", { details: { enabled: Boolean(enabled) } }),
    ];
    try { requireD1WriteSuccess(await env.DB.batch(statements), "Phase 1 dashboard feature flag"); }
    catch { return error("The Phase 1 dashboard setting could not be saved.", 503); }
    return json({ ok: true, enabled: Boolean(enabled) }, 200, { "Cache-Control": "private, no-store" });
  }

  if (!await phase1DashboardEnabled(env)) return error("The Phase 1 dashboard is disabled. Enable it from the Main Owner dashboard first.", 403);

  if (route === "owner-dashboard/phase1/activity" && request.method === "GET") {
    const result = await env.DB.prepare("SELECT l.id, l.actor_id, l.actor_role, l.action, l.branch_id, l.product_id, l.variant_qr_id, l.quantity_delta, l.details_json, l.created_at, COALESCE(a.name, s.name, 'Account') AS actor_name FROM owner_activity_log l LEFT JOIN accounts a ON a.id=l.actor_id LEFT JOIN staff_accounts s ON s.id=l.actor_id ORDER BY l.created_at DESC, l.id DESC LIMIT 100").all();
    return json({ events: (result.results || []).map(row => ({ id: row.id, actorId: row.actor_id, actorRole: row.actor_role, actorName: row.actor_name, action: row.action, branchId: row.branch_id, productId: row.product_id, variantQrId: row.variant_qr_id, quantityDelta: row.quantity_delta == null ? null : Number(row.quantity_delta), details: asJson(row.details_json, {}), createdAt: row.created_at })) }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/phase1/inventory" && request.method === "GET") {
    const row = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
    const products = asJson(row?.value, null);
    if (!Array.isArray(products)) return error("The shared product catalog is unavailable.", 503);
    const stored = await env.DB.prepare("SELECT product_id, branch_id, variant_qr_id, color, size, quantity, inventory_status, updated_at FROM product_branch_inventory ORDER BY product_id, variant_qr_id, branch_id").all();
    const inventory = new Map((stored.results || []).map(item => [phase1InventoryKey(item.product_id, item.variant_qr_id, item.branch_id), item]));
    let needsReview = 0;
    const catalog = products.map(product => ({
      id: String(product?.id ?? ""),
      name: String(product?.name || product?.names?.en || "Product"),
      image: String(product?.image || product?.images?.[0] || ""),
      variants: (Array.isArray(product?.variants) ? product.variants : []).map(variant => {
        const qrId = String(variant?.qrId || "").toLowerCase();
        const branches = Object.fromEntries(["shop1", "shop2"].map(branchId => {
          const saved = inventory.get(phase1InventoryKey(product.id, qrId, branchId));
          const inventoryStatus = saved?.inventory_status === "confirmed" && saved.quantity != null && Number.isSafeInteger(Number(saved.quantity)) ? "confirmed" : "needs_review";
          if (inventoryStatus !== "confirmed") needsReview++;
          return [branchId, { quantity: inventoryStatus === "confirmed" ? Number(saved.quantity) : null, inventoryStatus, updatedAt: String(saved?.updated_at || "") }];
        }));
        return { qrId, color: String(variant?.color || ""), size: String(variant?.size || ""), legacySharedStock: Math.max(0, Math.floor(Number(variant?.stock) || 0)), branches };
      }),
    }));
    return json({ branches: [{ id: "shop1", name: "Shivan Shop 1" }, { id: "shop2", name: "Shivan Shop 2" }], needsReview, products: catalog }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/phase1/inventory" && request.method === "PUT") {
    const body = await request.json().catch(() => null);
    const productId = String(body?.productId || "").trim();
    const qrId = parseInventoryQrId(body?.qrId);
    const branchId = normalizeStoreBranchId(body?.branchId);
    const quantity = Number(body?.quantity);
    const expectedUpdatedAt = String(body?.expectedUpdatedAt || "");
    const requestId = String(body?.requestId || "").toLowerCase();
    if (!productId || productId.length > 120 || !qrId || !branchId || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1000000 || expectedUpdatedAt.length > 40 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) return error("Choose a valid product variant, store, quantity, and current inventory revision.");
    if (Object.keys(body || {}).some(key => !["productId", "qrId", "branchId", "quantity", "expectedUpdatedAt", "requestId"].includes(key))) return error("Only reviewed branch quantities can be saved here.");
    const productRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
    const products = asJson(productRow?.value, []);
    const match = Array.isArray(products) ? findVariantByQrId(products, qrId) : null;
    if (!match || String(match.product?.id ?? "") !== productId) return error("That product variant no longer matches the saved catalog.", 409);
    const timestamp = now();
    const update = expectedUpdatedAt
      ? env.DB.prepare("UPDATE product_branch_inventory SET quantity=?, inventory_status='confirmed', updated_by=?, updated_at=? WHERE product_id=? AND branch_id=? AND variant_qr_id=? AND updated_at=?")
        .bind(quantity, account.id, timestamp, productId, branchId, qrId, expectedUpdatedAt)
      : env.DB.prepare("INSERT INTO product_branch_inventory (product_id, branch_id, variant_qr_id, color, size, quantity, inventory_status, created_at, updated_at, updated_by) SELECT ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ? WHERE EXISTS (SELECT 1 FROM store_branches WHERE id=?) ON CONFLICT(product_id, variant_qr_id, branch_id) DO NOTHING")
        .bind(productId, branchId, qrId, String(match.variant.color || ""), String(match.variant.size || ""), quantity, timestamp, timestamp, account.id, branchId);
    const audit = activityLogStatement(env, account, "branch_inventory.confirmed", { branchId, productId, variantQrId: qrId, quantityDelta: null, requestId, onlyIfChanged: true, previousStatus: "needs_review_or_confirmed" });
    let results;
    try { results = await env.DB.batch([update, audit]); requireD1WriteSuccess(results, "Branch inventory review"); }
    catch { return error("The reviewed branch quantity could not be saved.", 503); }
    if (Number(results?.[0]?.meta?.changes) !== 1) return error("This branch quantity changed on another device. Refresh and review it again.", 409);
    await broadcastSync(env);
    return json({ ok: true, persisted: true, productId, qrId, branchId, quantity, inventoryStatus: "confirmed", updatedAt: now() }, 200, { "Cache-Control": "private, no-store" });
  }

  return error("Phase 1 dashboard route not found.", 404);
}

function ownerV2Uuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(String(value || "").toLowerCase());
}

function ownerV2ProductInBranch(product, branchId) {
  return product?.storeAvailability === branchId || product?.storeAvailability === "both";
}

async function ownerV2Catalog(env) {
  const saved = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
  if (!saved) return { saved: { value: "[]" }, products: [] };
  const products = asJson(saved?.value, null);
  return Array.isArray(products) ? { saved, products } : null;
}

function ownerV2BranchFor(url, account, assignedBranchId, required = true) {
  const requested = url.searchParams.get("branchId") || "";
  if (account.role === "staff") {
    if (!assignedBranchId) return { response: error("The Main Owner must assign your store before you can continue.", 403) };
    if (requested && normalizeStoreBranchId(requested) !== assignedBranchId) return { response: error("You can only access your assigned store.", 403) };
    return { branchId: assignedBranchId };
  }
  if (!requested && !required) return { branchId: "" };
  const branchId = normalizeStoreBranchId(requested);
  return branchId ? { branchId } : { response: error("Choose Shivan Shop 1 or Shivan Shop 2.", 400) };
}

function ownerV2InventoryView(match, saved) {
  const status = saved?.inventory_status === "confirmed" && saved.quantity != null && Number.isSafeInteger(Number(saved.quantity)) ? "confirmed" : "needs_review";
  return {
    productId: String(match.product.id), productName: String(match.product.name || match.product.names?.en || "Product"),
    image: String(match.product.image || match.product.images?.[0] || ""), qrId: String(match.variant.qrId || "").toLowerCase(),
    color: String(match.variant.color || ""), size: String(match.variant.size || ""),
    storeAvailability: String(match.product.storeAvailability || ""), inventoryStatus: status,
    quantity: status === "confirmed" ? Number(saved.quantity) : null, updatedAt: String(saved?.updated_at || ""),
  };
}

function ownerV2Permission(account, permission) {
  return isMainOwnerAccount(account) || account?.role === "staff" && staffHasPermission(account, permission);
}

async function handleOwnerDashboardV2(request, env, account, route) {
  const url = new URL(request.url);
  if (!account) return error("Sign in to open the Owner Dashboard.", 401);
  const isMainOwner = isMainOwnerAccount(account);
  const staffBranchId = account.role === "staff" ? await assignedStaffBranch(env, account.id) : "";
  if (route === "owner-dashboard/v2/flag" && request.method === "GET") {
    if (!isMainOwner && !(account.role === "staff" && staffBranchId)) return error("Only an authorized Owner or assigned employee can access this dashboard.", 403);
    return json({ enabled: await phase1DashboardEnabled(env), role: isMainOwner ? "owner" : "employee", assignedBranchId: staffBranchId || null }, 200, { "Cache-Control": "private, no-store" });
  }
  if (!isMainOwner && account.role !== "staff") return error("Only an authorized Owner or assigned employee can access this dashboard.", 403);
  if (account.role === "staff" && !staffBranchId) return error("The Main Owner must assign your store before you can continue.", 403);
  if (!await phase1DashboardEnabled(env)) return error("The new Owner Dashboard is not enabled.", 403);
  if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin && request.method !== "GET") return error("Cross-origin Owner Dashboard changes are not allowed.", 403);

  if (route.startsWith("owner-dashboard/v2/phase3/")) return handleOwnerDashboardPhase3({ request, env, account, route, isMainOwner, staffBranchId });
  if (route.startsWith("owner-dashboard/v2/phase4/")) return handleOwnerDashboardPhase4({ request, env, account, route, isMainOwner, staffBranchId, priceDetails: productPriceDetails });

  if (route === "owner-dashboard/v2/bootstrap" && request.method === "GET") {
    const catalog = await ownerV2Catalog(env);
    if (!catalog) return error("The shared product catalog is unavailable.", 503);
    const savedInventory = await env.DB.prepare("SELECT product_id, branch_id, variant_qr_id, quantity, inventory_status FROM product_branch_inventory").all();
    const inventory = new Map((savedInventory.results || []).map(row => [phase1InventoryKey(row.product_id, row.variant_qr_id, row.branch_id), row]));
    const visibleBranches = isMainOwner ? ["shop1", "shop2"] : [staffBranchId];
    const visibleProducts = isMainOwner ? catalog.products : catalog.products.filter(product => ownerV2ProductInBranch(product, staffBranchId));
    let reviewCount = 0;
    for (const product of visibleProducts) for (const variant of product.variants || []) for (const branchId of visibleBranches) {
      const row = inventory.get(phase1InventoryKey(product.id, variant.qrId, branchId));
      if (row?.inventory_status !== "confirmed" || row.quantity == null || !Number.isSafeInteger(Number(row.quantity))) reviewCount++;
    }
    const phase3Permissions = isMainOwner ? ["orders", "sales", "reports", "expenses", "cash_register", "suppliers", "purchases", "invoices", "performance"] : (await env.DB.prepare("SELECT permission FROM staff_phase3_permissions WHERE staff_id=? ORDER BY permission").bind(account.id).all()).results.map(row => row.permission);
    return json({
      role: isMainOwner ? "owner" : "employee",
      branches: isMainOwner ? [{ id: "shop1", name: "Shivan Shop 1" }, { id: "shop2", name: "Shivan Shop 2" }] : [{ id: staffBranchId, name: staffBranchId === "shop1" ? "Shivan Shop 1" : "Shivan Shop 2" }],
      selectedBranchId: isMainOwner ? "" : staffBranchId,
      permissions: isMainOwner ? [...STAFF_PERMISSION_KEYS] : (Array.isArray(account.permissions) ? account.permissions : []),
      phase3Permissions,
      productCount: visibleProducts.length,
      reviewCount,
    }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === 'owner-dashboard/v2/products' && request.method === 'GET') {
    if (!ownerV2Permission(account, 'products') && !ownerV2Permission(account, 'inventory')) return error('Product or inventory permission is required.', 403);
    const branch = ownerV2BranchFor(url, account, staffBranchId, false);
    if (branch.response) return branch.response;
    const catalog = await ownerV2Catalog(env);
    if (!catalog) return error('The shared product catalog is unavailable.', 503);
    const canViewPrices = ownerV2Permission(account, 'prices');
    const canViewInventory = ownerV2Permission(account, 'inventory');
    const branchIds = branch.branchId ? [branch.branchId] : ['shop1', 'shop2'];
    const inventoryRows = canViewInventory
      ? await env.DB.prepare('SELECT product_id, branch_id, variant_qr_id, quantity, inventory_status FROM product_branch_inventory WHERE branch_id IN (' + branchIds.map(() => '?').join(',') + ')').bind(...branchIds).all()
      : { results: [] };
    const inventory = new Map((inventoryRows.results || []).map(row => [phase1InventoryKey(row.product_id, row.variant_qr_id, row.branch_id), row]));
    const result = catalog.products.filter(product => !branch.branchId || ownerV2ProductInBranch(product, branch.branchId)).map(product => {
      const variants = Array.isArray(product.variants) ? product.variants : [];
      const branchStock = canViewInventory ? Object.fromEntries(branchIds.map(branchId => {
        if (!ownerV2ProductInBranch(product, branchId)) return [branchId, { inventoryStatus: 'not_assigned', quantity: null, confirmedVariantCount: 0, totalVariants: variants.length }];
        let quantity = 0;
        let confirmedVariantCount = 0;
        for (const variant of variants) {
          const qrId = String(variant.qrId || '').toLowerCase();
          const saved = inventory.get(phase1InventoryKey(product.id, qrId, branchId));
          if (saved?.inventory_status === 'confirmed' && saved.quantity != null && Number.isSafeInteger(Number(saved.quantity)) && Number(saved.quantity) >= 0) {
            quantity += Number(saved.quantity);
            confirmedVariantCount += 1;
          }
        }
        const complete = variants.length > 0 && confirmedVariantCount === variants.length && Number.isSafeInteger(quantity);
        return [branchId, { inventoryStatus: complete ? 'confirmed' : 'needs_review', quantity: complete ? quantity : null, confirmedVariantCount, totalVariants: variants.length }];
      })) : null;
      const view = {
        id: String(product.id), name: String(product.name || product.names?.en || 'Product'), names: product.names || {},
        image: String(product.image || product.images?.[0] || ''), images: Array.isArray(product.images) ? product.images : [],
        category: String(product.category || ''), storeAvailability: String(product.storeAvailability || 'unspecified'),
        published: isCustomerProductPublished(product),
        sizes: Array.isArray(product.sizes) ? product.sizes : [], colors: Array.isArray(product.colors) ? product.colors : [],
        colorNames: Array.isArray(product.colorNames) ? product.colorNames : [], description: String(product.description || ''),
        variants: variants.map(variant => {
          const qrId = String(variant.qrId || '').toLowerCase();
          const item = { qrId, color: String(variant.color || ''), size: String(variant.size || '') };
          if (canViewInventory && isMainOwnerAccount(account) && Object.hasOwn(variant, 'stock')) item.stock = variant.stock;
          else if (canViewInventory && branch.branchId) {
            const saved = inventory.get(phase1InventoryKey(product.id, qrId, branch.branchId));
            if (saved?.inventory_status === 'confirmed' && saved.quantity != null && Number.isSafeInteger(Number(saved.quantity))) item.stock = Number(saved.quantity);
          }
          return item;
        })
      };
      if (canViewPrices) {
        if (Object.hasOwn(product, 'price')) view.price = product.price;
        if (Object.hasOwn(product, 'discount')) view.discount = product.discount;
        if (Object.hasOwn(product, 'discountTimerEnabled')) view.discountTimerEnabled = product.discountTimerEnabled;
        if (Object.hasOwn(product, 'discountEndsAt')) view.discountEndsAt = product.discountEndsAt;
      }
      if (canViewInventory) {
        view.ownerV2BranchStock = branchStock;
        view.ownerV2BranchIds = branchIds;
        view.ownerV2InventoryVisible = true;
        view.stock = branch.branchId && branchStock[branch.branchId]?.inventoryStatus === 'confirmed'
          ? branchStock[branch.branchId].quantity
          : null;
      } else view.ownerV2InventoryVisible = false;
      if (isMainOwnerAccount(account) && Object.hasOwn(product, 'isNewModel')) view.isNewModel = product.isNewModel;
      return view;
    });
    return json({ products: result, branchId: branch.branchId || null }, 200, { 'Cache-Control': 'private, no-store' });
  }

  if (route === "owner-dashboard/v2/inventory" && request.method === "GET") {
    if (!ownerV2Permission(account, "inventory")) return error("Inventory permission is required.", 403);
    const branch = ownerV2BranchFor(url, account, staffBranchId);
    if (branch.response) return branch.response;
    const catalog = await ownerV2Catalog(env);
    if (!catalog) return error("The shared product catalog is unavailable.", 503);
    const stored = await env.DB.prepare("SELECT product_id, branch_id, variant_qr_id, color, size, quantity, inventory_status, updated_at FROM product_branch_inventory WHERE branch_id=?").bind(branch.branchId).all();
    const rows = new Map((stored.results || []).map(row => [phase1InventoryKey(row.product_id, row.variant_qr_id, row.branch_id), row]));
    const items = [];
    for (const product of catalog.products) {
      if (account.role === "staff" && !ownerV2ProductInBranch(product, branch.branchId)) continue;
      for (const variant of product.variants || []) {
        const qrId = String(variant.qrId || "").toLowerCase();
        const row = rows.get(phase1InventoryKey(product.id, qrId, branch.branchId));
        items.push(ownerV2InventoryView({ product, variant }, row));
      }
    }
    return json({ branchId: branch.branchId, items, needsReview: items.filter(item => item.inventoryStatus !== "confirmed").length }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/review" && request.method === "GET") {
    if (!isMainOwner) return error("Only the Main Owner can review branch inventory.", 403);
    const catalog = await ownerV2Catalog(env);
    if (!catalog) return error("The shared product catalog is unavailable.", 503);
    const stored = await env.DB.prepare("SELECT product_id, branch_id, variant_qr_id, color, size, quantity, inventory_status, updated_at FROM product_branch_inventory").all();
    const rows = new Map((stored.results || []).map(row => [phase1InventoryKey(row.product_id, row.variant_qr_id, row.branch_id), row]));
    const items = [];
    for (const product of catalog.products) for (const variant of product.variants || []) {
      for (const branchId of ["shop1", "shop2"]) {
        const qrId = String(variant.qrId || "").toLowerCase();
        const row = rows.get(phase1InventoryKey(product.id, qrId, branchId));
        const view = ownerV2InventoryView({ product, variant }, row);
        items.push({ ...view, branchId });
      }
    }
    return json({ items, needsReview: items.filter(item => item.inventoryStatus !== "confirmed").length }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/review" && request.method === "PUT") {
    if (!isMainOwner) return error("Only the Main Owner can confirm branch inventory.", 403);
    const body = await request.json().catch(() => null);
    const productId = String(body?.productId || "").trim();
    const qrId = parseInventoryQrId(body?.qrId);
    const branchId = normalizeStoreBranchId(body?.branchId);
    const quantity = Number(body?.quantity);
    const expectedUpdatedAt = String(body?.expectedUpdatedAt || "");
    const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["productId", "qrId", "branchId", "quantity", "expectedUpdatedAt", "requestId"].includes(key))) return error("Only an explicitly reviewed branch quantity can be saved.");
    if (!productId || !qrId || !branchId || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1000000 || expectedUpdatedAt.length > 40 || !ownerV2Uuid(requestId)) return error("Enter and confirm one explicit whole branch quantity.");
    const catalog = await ownerV2Catalog(env);
    const match = catalog?.products?.length ? findVariantByQrId(catalog.products, qrId) : null;
    if (!match || String(match.product.id) !== productId) return error("That product variant no longer matches the shared catalog.", 409);
    const timestamp = now();
    const write = expectedUpdatedAt
      ? env.DB.prepare("UPDATE product_branch_inventory SET quantity=?, inventory_status='confirmed', updated_by=?, updated_at=? WHERE product_id=? AND branch_id=? AND variant_qr_id=? AND updated_at=?")
        .bind(quantity, account.id, timestamp, productId, branchId, qrId, expectedUpdatedAt)
      : env.DB.prepare("INSERT INTO product_branch_inventory (product_id, branch_id, variant_qr_id, color, size, quantity, inventory_status, created_at, updated_at, updated_by) SELECT ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ? WHERE EXISTS (SELECT 1 FROM store_branches WHERE id=?) ON CONFLICT(product_id, variant_qr_id, branch_id) DO NOTHING")
        .bind(productId, branchId, qrId, String(match.variant.color || ""), String(match.variant.size || ""), quantity, timestamp, timestamp, account.id, branchId);
    try {
      const results = await env.DB.batch([write, activityLogStatement(env, account, "branch_inventory.confirmed", { branchId, productId, variantQrId: qrId, requestId, onlyIfChanged: true })]);
      requireD1WriteSuccess(results, "Phase 2 inventory review");
      if (Number(results?.[0]?.meta?.changes) !== 1) return error("This branch quantity changed on another device. Refresh and review it again.", 409);
    } catch { return error("The reviewed branch quantity could not be saved.", 503); }
    await broadcastSync(env);
    return json({ ok: true, persisted: true, productId, qrId, branchId, quantity, inventoryStatus: "confirmed", updatedAt: timestamp }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/inventory/adjust" && request.method === "POST") {
    if (!ownerV2Permission(account, "inventory")) return error("Inventory permission is required.", 403);
    const body = await request.json().catch(() => null);
    const branchId = normalizeStoreBranchId(body?.branchId);
    const qrId = parseInventoryQrId(body?.qrId);
    const productId = String(body?.productId || "").trim();
    const delta = Number(body?.delta);
    const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["branchId", "qrId", "productId", "delta", "requestId"].includes(key))) return error("Only a branch stock adjustment can be submitted.");
    if (!branchId || !qrId || !productId || !Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 999999 || !ownerV2Uuid(requestId)) return error("Choose a variant and a valid stock adjustment.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only adjust inventory in your assigned store.", 403);
    const prior = await env.DB.prepare("SELECT actor_id, branch_id, product_id, variant_qr_id, quantity_delta FROM owner_activity_log WHERE request_id=?").bind(requestId).first();
    if (prior) {
      if (String(prior.actor_id) !== String(account.id) || prior.branch_id !== branchId || String(prior.product_id) !== productId || String(prior.variant_qr_id).toLowerCase() !== qrId || Number(prior.quantity_delta) !== delta) return error("This stock operation reference was already used.", 409);
      const current = await env.DB.prepare("SELECT quantity, inventory_status FROM product_branch_inventory WHERE product_id=? AND branch_id=? AND variant_qr_id=?").bind(productId, branchId, qrId).first();
      return json({ ok: true, duplicate: true, quantity: current?.inventory_status === "confirmed" ? Number(current.quantity) : null });
    }
    const catalog = await ownerV2Catalog(env);
    const match = catalog?.products?.length ? findVariantByQrId(catalog.products, qrId) : null;
    if (!match || String(match.product.id) !== productId) return error("That product variant no longer matches the shared catalog.", 409);
    if (!ownerV2ProductInBranch(match.product, branchId)) return error("This product is not assigned to that store.", 403);
    const current = await env.DB.prepare("SELECT quantity, inventory_status FROM product_branch_inventory WHERE product_id=? AND branch_id=? AND variant_qr_id=?").bind(productId, branchId, qrId).first();
    if (current?.inventory_status !== "confirmed" || current.quantity == null || !Number.isSafeInteger(Number(current.quantity))) return json({ error: "The Main Owner must review this branch quantity before it can be adjusted.", code: "BRANCH_INVENTORY_NEEDS_REVIEW" }, 409);
    const next = Number(current.quantity) + delta;
    if (next < 0) return error("This adjustment would make branch stock negative.", 409);
    if (next > 1000000) return error("The adjusted quantity exceeds the supported limit.", 400);
    const timestamp = now();
    try {
      const results = await env.DB.batch([
        env.DB.prepare("UPDATE product_branch_inventory SET quantity=?, updated_by=?, updated_at=? WHERE product_id=? AND branch_id=? AND variant_qr_id=? AND quantity=? AND inventory_status='confirmed'").bind(next, account.id, timestamp, productId, branchId, qrId, Number(current.quantity)),
        activityLogStatement(env, account, "branch_inventory.adjusted", { branchId, productId, variantQrId: qrId, quantityDelta: delta, requestId, onlyIfChanged: true }),
      ]);
      requireD1WriteSuccess(results, "Branch stock adjustment");
      if (Number(results?.[0]?.meta?.changes) !== 1) return error("Inventory changed on another device. Refresh before retrying.", 409);
    } catch {
      const raced = await env.DB.prepare("SELECT actor_id, branch_id, product_id, variant_qr_id, quantity_delta FROM owner_activity_log WHERE request_id=?").bind(requestId).first();
      if (raced && String(raced.actor_id) === String(account.id) && raced.branch_id === branchId && String(raced.product_id) === productId && String(raced.variant_qr_id).toLowerCase() === qrId && Number(raced.quantity_delta) === delta) return json({ ok: true, duplicate: true, quantity: next });
      return error("The branch stock adjustment could not be confirmed.", 503);
    }
    await broadcastSync(env);
    return json({ ok: true, duplicate: false, branchId, productId, qrId, delta, quantity: next, updatedAt: timestamp }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/transfers" && request.method === "GET") {
    if (!ownerV2Permission(account, "inventory")) return error("Inventory permission is required.", 403);
    const branch = ownerV2BranchFor(url, account, staffBranchId, false);
    if (branch.response) return branch.response;
    const result = branch.branchId || !isMainOwner
      ? await env.DB.prepare("SELECT id, operation_id, actor_id, actor_role, product_id, variant_qr_id, from_branch_id, to_branch_id, quantity, source_before, destination_before, created_at FROM owner_branch_transfers WHERE from_branch_id=? OR to_branch_id=? ORDER BY created_at DESC LIMIT 100").bind(branch.branchId || staffBranchId, branch.branchId || staffBranchId).all()
      : await env.DB.prepare("SELECT id, operation_id, actor_id, actor_role, product_id, variant_qr_id, from_branch_id, to_branch_id, quantity, source_before, destination_before, created_at FROM owner_branch_transfers ORDER BY created_at DESC LIMIT 100").all();
    return json({ transfers: result.results || [] }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/transfers" && request.method === "POST") {
    if (!isMainOwner) return error("Only the Main Owner can transfer stock between stores.", 403);
    if (!ownerV2Permission(account, "inventory")) return error("Inventory permission is required.", 403);
    const body = await request.json().catch(() => null);
    const productId = String(body?.productId || "").trim();
    const qrId = parseInventoryQrId(body?.qrId);
    const fromBranchId = normalizeStoreBranchId(body?.fromBranchId);
    const toBranchId = normalizeStoreBranchId(body?.toBranchId);
    const quantity = Number(body?.quantity);
    const operationId = String(body?.operationId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["productId", "qrId", "fromBranchId", "toBranchId", "quantity", "operationId"].includes(key))) return error("Only a reviewed branch transfer can be submitted.");
    if (!productId || !qrId || !fromBranchId || !toBranchId || fromBranchId === toBranchId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000 || !ownerV2Uuid(operationId)) return error("Choose two different stores, a product variant, and a valid transfer quantity.");
    const prior = await env.DB.prepare("SELECT actor_id, product_id, variant_qr_id, from_branch_id, to_branch_id, quantity FROM owner_branch_transfers WHERE operation_id=?").bind(operationId).first();
    if (prior) {
      if (String(prior.actor_id) !== String(account.id) || String(prior.product_id) !== productId || String(prior.variant_qr_id).toLowerCase() !== qrId || prior.from_branch_id !== fromBranchId || prior.to_branch_id !== toBranchId || Number(prior.quantity) !== quantity) return error("This transfer reference was already used for a different operation.", 409);
      return json({ ok: true, duplicate: true, transfer: prior }, 200, { "Cache-Control": "private, no-store" });
    }
    const catalog = await ownerV2Catalog(env);
    const match = catalog?.products?.length ? findVariantByQrId(catalog.products, qrId) : null;
    if (!match || String(match.product.id) !== productId) return error("That product variant no longer matches the shared catalog.", 409);
    if (match.product.storeAvailability !== "both") return error("Assign this product to Both Shops before transferring its stock.", 409);
    const [source, destination] = await Promise.all([
      env.DB.prepare("SELECT quantity, inventory_status FROM product_branch_inventory WHERE product_id=? AND variant_qr_id=? AND branch_id=?").bind(productId, qrId, fromBranchId).first(),
      env.DB.prepare("SELECT quantity, inventory_status FROM product_branch_inventory WHERE product_id=? AND variant_qr_id=? AND branch_id=?").bind(productId, qrId, toBranchId).first(),
    ]);
    if (source?.inventory_status !== "confirmed" || destination?.inventory_status !== "confirmed" || source.quantity == null || destination.quantity == null || !Number.isSafeInteger(Number(source.quantity)) || !Number.isSafeInteger(Number(destination.quantity))) return json({ error: "Review both store quantities before transferring stock.", code: "BRANCH_INVENTORY_NEEDS_REVIEW" }, 409);
    if (Number(source.quantity) < quantity) return error("There is not enough confirmed stock in the source store.", 409);
    if (Number(destination.quantity) + quantity > 1000000) return error("The destination quantity would exceed the supported limit.", 409);
    const timestamp = now();
    try {
      const result = await env.DB.prepare("INSERT INTO owner_branch_transfers (id, operation_id, actor_id, actor_role, product_id, variant_qr_id, from_branch_id, to_branch_id, quantity, source_before, destination_before, created_at) VALUES (?, ?, ?, 'owner', ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(operationId, operationId, account.id, productId, qrId, fromBranchId, toBranchId, quantity, Number(source.quantity), Number(destination.quantity), timestamp).run();
      requireD1WriteSuccess(result, "Branch stock transfer");
      if (Number(result?.meta?.changes) !== 1) return error("The stock transfer could not be confirmed.", 409);
    } catch {
      const raced = await env.DB.prepare("SELECT actor_id, product_id, variant_qr_id, from_branch_id, to_branch_id, quantity FROM owner_branch_transfers WHERE operation_id=?").bind(operationId).first();
      if (raced && String(raced.actor_id) === String(account.id) && String(raced.product_id) === productId && String(raced.variant_qr_id).toLowerCase() === qrId && raced.from_branch_id === fromBranchId && raced.to_branch_id === toBranchId && Number(raced.quantity) === quantity) return json({ ok: true, duplicate: true, transfer: raced });
      return error("The transfer could not be completed. Refresh both store quantities and try again.", 409);
    }
    await broadcastSync(env);
    return json({ ok: true, duplicate: false, transfer: { operationId, productId, qrId, fromBranchId, toBranchId, quantity, createdAt: timestamp } }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/threshold" && request.method === "PUT") {
    if (!isMainOwner) return error("Only the Main Owner can change low-stock thresholds.", 403);
    const body = await request.json().catch(() => null);
    const branchId = normalizeStoreBranchId(body?.branchId);
    const threshold = Number(body?.threshold);
    if (Object.keys(body || {}).some(key => !["branchId", "threshold"].includes(key)) || !branchId || !Number.isSafeInteger(threshold) || threshold < 0 || threshold > 1000000) return error("Enter a valid low-stock threshold.");
    const timestamp = now();
    const requestId = crypto.randomUUID();
    const results = await env.DB.batch([
      env.DB.prepare("INSERT INTO owner_branch_thresholds (branch_id, low_stock_threshold, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(branch_id) DO UPDATE SET low_stock_threshold=excluded.low_stock_threshold, updated_by=excluded.updated_by, updated_at=excluded.updated_at").bind(branchId, threshold, account.id, timestamp),
      activityLogStatement(env, account, "branch_inventory.threshold_changed", { branchId, requestId, details: { threshold } }),
    ]);
    requireD1WriteSuccess(results, "Low-stock threshold");
    return json({ ok: true, branchId, threshold }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/alerts" && request.method === "GET") {
    if (!ownerV2Permission(account, "notifications")) return error("Notifications permission is required to view Owner Alerts.", 403);
    const branch = ownerV2BranchFor(url, account, staffBranchId, false);
    if (branch.response) return branch.response;
    const thresholds = await env.DB.prepare("SELECT branch_id, low_stock_threshold FROM owner_branch_thresholds").all();
    const thresholdMap = new Map((thresholds.results || []).map(row => [row.branch_id, Number(row.low_stock_threshold)]));
    const branches = branch.branchId ? [branch.branchId] : isMainOwner ? ["shop1", "shop2"] : [staffBranchId];
    const catalog = await ownerV2Catalog(env);
    if (!catalog) return error("The shared product catalog is unavailable.", 503);
    const alerts = [];
    for (const branchId of branches) {
      const inventory = await env.DB.prepare("SELECT product_id, variant_qr_id, quantity, inventory_status FROM product_branch_inventory WHERE branch_id=? AND inventory_status='confirmed' AND quantity IS NOT NULL AND quantity<=?").bind(branchId, thresholdMap.get(branchId) ?? 5).all();
      for (const row of inventory.results || []) {
        const match = findVariantByQrId(catalog.products, row.variant_qr_id);
        if (!match || String(match.product.id) !== String(row.product_id) || !ownerV2ProductInBranch(match.product, branchId)) continue;
        alerts.push({ branchId, productId: String(row.product_id), productName: String(match.product.name || match.product.names?.en || "Product"), qrId: String(row.variant_qr_id), color: String(match.variant.color || ""), size: String(match.variant.size || ""), status: Number(row.quantity) === 0 ? "out_of_stock" : "low_stock", ...(ownerV2Permission(account, "inventory") ? { quantity: Number(row.quantity) } : {}) });
      }
    }
    return json({ alerts, thresholdByBranch: Object.fromEntries(branches.map(id => [id, thresholdMap.get(id) ?? 5])) }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/activity" && request.method === "GET") {
    if (!ownerV2Permission(account, "inventory") && !ownerV2Permission(account, "reports")) return error("Inventory or reports permission is required to view stock history.", 403);
    const branch = ownerV2BranchFor(url, account, staffBranchId, false);
    if (branch.response) return branch.response;
    const queryBranch = branch.branchId || (isMainOwner ? "" : staffBranchId);
    const result = queryBranch
      ? await env.DB.prepare("SELECT l.id, l.actor_id, l.actor_role, l.action, l.branch_id, l.product_id, l.variant_qr_id, l.quantity_delta, l.details_json, l.created_at, COALESCE(a.name,s.name,'Account') AS actor_name FROM owner_activity_log l LEFT JOIN accounts a ON a.id=l.actor_id LEFT JOIN staff_accounts s ON s.id=l.actor_id WHERE l.branch_id=? ORDER BY l.created_at DESC, l.id DESC LIMIT 100").bind(queryBranch).all()
      : await env.DB.prepare("SELECT l.id, l.actor_id, l.actor_role, l.action, l.branch_id, l.product_id, l.variant_qr_id, l.quantity_delta, l.details_json, l.created_at, COALESCE(a.name,s.name,'Account') AS actor_name FROM owner_activity_log l LEFT JOIN accounts a ON a.id=l.actor_id LEFT JOIN staff_accounts s ON s.id=l.actor_id ORDER BY l.created_at DESC, l.id DESC LIMIT 100").all();
    return json({ events: (result.results || []).map(row => ({ id: row.id, actorId: row.actor_id, actorRole: row.actor_role, actorName: row.actor_name, action: row.action, branchId: row.branch_id, productId: row.product_id, qrId: row.variant_qr_id, quantityDelta: row.quantity_delta == null ? null : Number(row.quantity_delta), details: asJson(row.details_json, {}), createdAt: row.created_at })) }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/scan" && request.method === "GET") {
    if (!ownerV2Permission(account, "inventory")) return error("Inventory permission is required to scan products.", 403);
    const requestedBranch = ownerV2BranchFor(url, account, staffBranchId, false);
    if (requestedBranch.response) return requestedBranch.response;
    const qrId = parseInventoryQrId(url.searchParams.get("qr"));
    if (!qrId) return error("Scan a valid Shivan Shop product QR code.");
    const catalog = await ownerV2Catalog(env);
    const match = catalog?.products?.length ? findVariantByQrId(catalog.products, qrId) : null;
    if (!match || !isCustomerProductPublished(match.product)) return error("This QR code is not linked to a published product.", 404);
    const priced = posVariantView(match);
    if (!priced) return error("This product has invalid price information. Correct it before selling.", 409);
    if (account.role === "staff" && !ownerV2ProductInBranch(match.product, staffBranchId)) return error("This product is not assigned to your store.", 404);
    const branchIds = isMainOwner ? ["shop1", "shop2"] : [staffBranchId];
    const branches = {};
    for (const branchId of branchIds) {
      const row = await env.DB.prepare("SELECT quantity, inventory_status FROM product_branch_inventory WHERE product_id=? AND branch_id=? AND variant_qr_id=?").bind(String(match.product.id), branchId, qrId).first();
      branches[branchId] = { inventoryStatus: row?.inventory_status === "confirmed" && row.quantity != null && Number.isSafeInteger(Number(row.quantity)) ? "confirmed" : "needs_review", quantity: row?.inventory_status === "confirmed" && row.quantity != null && Number.isSafeInteger(Number(row.quantity)) ? Number(row.quantity) : null };
    }
    const { stock: _legacyStock, ...safePrice } = priced;
    return json({ variant: safePrice, branches, assignedTo: String(match.product.storeAvailability || "unspecified") }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/sales" && request.method === "GET") {
    if (!ownerV2Permission(account, "reports")) return error("Reports permission is required to view in-store sales.", 403);
    const branch = ownerV2BranchFor(url, account, staffBranchId, false);
    if (branch.response) return branch.response;
    const selected = branch.branchId || (isMainOwner ? "" : staffBranchId);
    const result = selected
      ? await env.DB.prepare("SELECT * FROM owner_branch_sales WHERE branch_id=? ORDER BY created_at DESC LIMIT 100").bind(selected).all()
      : await env.DB.prepare("SELECT * FROM owner_branch_sales ORDER BY created_at DESC LIMIT 100").all();
    const aggregate = selected
      ? await env.DB.prepare("SELECT COUNT(*) AS sales, COALESCE(SUM(quantity),0) AS units, COALESCE(SUM(total_iqd),0) AS revenue FROM owner_branch_sales WHERE branch_id=?").bind(selected).first()
      : await env.DB.prepare("SELECT COUNT(*) AS sales, COALESCE(SUM(quantity),0) AS units, COALESCE(SUM(total_iqd),0) AS revenue FROM owner_branch_sales").first();
    return json({ summary: { sales: Number(aggregate?.sales) || 0, units: Number(aggregate?.units) || 0, revenue: Number(aggregate?.revenue) || 0 }, sales: (result.results || []).map(row => ({ id: row.id, branchId: row.branch_id, productId: row.product_id, productName: row.product_name, qrId: row.variant_qr_id, image: row.image_url, color: row.color, size: row.size, quantity: Number(row.quantity), unitPrice: Number(row.unit_price_iqd), originalUnitPrice: Number(row.original_unit_price_iqd), discountPercent: Number(row.discount_percent), total: Number(row.total_iqd), paymentMethod: row.payment_method || "not_recorded", channel: row.sales_channel || "qr", costIqd: row.cost_iqd == null ? null : Number(row.cost_iqd), costUnknownQuantity: Number(row.cost_unknown_quantity ?? row.quantity), invoiceNumber: row.invoice_number || null, actorId: row.actor_id, actorRole: row.actor_role, createdAt: row.created_at })) }, 200, { "Cache-Control": "private, no-store" });
  }

  if (route === "owner-dashboard/v2/sales" && request.method === "POST") {
    if (!ownerV2Permission(account, "inventory")) return error("Inventory permission is required to record an in-store sale.", 403);
    const body = await request.json().catch(() => null);
    const branchId = normalizeStoreBranchId(body?.branchId);
    const productId = String(body?.productId || "").trim();
    const qrId = parseInventoryQrId(body?.qrId);
    const quantity = Number(body?.quantity);
    const operationId = String(body?.operationId || "").toLowerCase();
    const paymentMethod = String(body?.paymentMethod || "not_recorded");
    if (Object.keys(body || {}).some(key => !["branchId", "productId", "qrId", "quantity", "paymentMethod", "operationId"].includes(key))) return error("Only a confirmed in-store sale can be submitted.");
    if (!branchId || !productId || !qrId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000 || !ownerV2Uuid(operationId) || !["cash", "visa", "fib", "bank_transfer", "not_recorded"].includes(paymentMethod)) return error("Confirm the store, product, payment method, and a valid whole sale quantity.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("Employees can sell only from their assigned store.", 403);
    const prior = await env.DB.prepare("SELECT * FROM owner_branch_sales WHERE operation_id=?").bind(operationId).first();
    const samePrior = row => row && String(row.actor_id) === String(account.id) && row.branch_id === branchId && String(row.product_id) === productId && String(row.variant_qr_id).toLowerCase() === qrId && Number(row.quantity) === quantity && String(row.payment_method || "not_recorded") === paymentMethod;
    if (prior) return samePrior(prior) ? json({ ok: true, confirmed: true, duplicate: true, sale: { id: prior.id, branchId: prior.branch_id, productId: prior.product_id, productName: prior.product_name, qrId: prior.variant_qr_id, quantity: Number(prior.quantity), total: Number(prior.total_iqd), createdAt: prior.created_at } }, 200, { "Cache-Control": "private, no-store" }) : error("This sale reference has already been used for a different sale.", 409);
    const catalog = await ownerV2Catalog(env);
    if (!catalog) return error("The shared product catalog is unavailable.", 503);
    const match = findVariantByQrId(catalog.products, qrId);
    if (!match || String(match.product.id) !== productId || !isCustomerProductPublished(match.product)) return error("That QR code no longer matches a published product.", 404);
    if (!ownerV2ProductInBranch(match.product, branchId)) return error("This product is not assigned to the selected store.", 403);
    const branchRow = await env.DB.prepare("SELECT quantity, inventory_status FROM product_branch_inventory WHERE product_id=? AND branch_id=? AND variant_qr_id=?").bind(productId, branchId, qrId).first();
    if (branchRow?.inventory_status !== "confirmed" || branchRow.quantity == null || !Number.isSafeInteger(Number(branchRow.quantity))) return json({ error: "The Main Owner must confirm this store quantity before it can be sold.", code: "BRANCH_INVENTORY_NEEDS_REVIEW" }, 409);
    if (quantity > Number(branchRow.quantity)) return error(Number(branchRow.quantity) === 0 ? "This variant is out of stock in this store." : "There is not enough confirmed stock in this store.", 409);
    if (paymentMethod === "cash" && !await env.DB.prepare("SELECT id FROM owner_cash_registers WHERE branch_id=? AND closed_at IS NULL").bind(branchId).first()) return error("Open the branch cash register before confirming a cash sale.", 409);
    const priced = posVariantView(match);
    if (!priced) return error("This product has invalid pricing. Correct it before selling.", 409);
    const total = priced.unitPrice * quantity;
    if (!Number.isSafeInteger(total)) return error("The sale total is above the supported limit.", 400);
    const ownerRow = isMainOwner ? { id: account.id } : await env.DB.prepare("SELECT id FROM accounts WHERE role='owner' AND lower(identifier)=lower(?)").bind(OWNER_IDENTIFIER).first();
    if (!ownerRow?.id) return error("The Main Owner account could not be resolved for this sale.", 503);
    const createdAt = now();
    const saleId = crypto.randomUUID();
    const costLots = (await env.DB.prepare("SELECT id,remaining_quantity,unit_cost_iqd FROM owner_inventory_cost_lots WHERE branch_id=? AND product_id=? AND variant_qr_id=? AND remaining_quantity>0 ORDER BY created_at,id").bind(branchId, productId, qrId).all()).results || [];
    let costQuantityRemaining = quantity, knownCostIqd = 0, costKnownQuantity = 0;
    const costAllocation = [];
    for (const lot of costLots) {
      if (!costQuantityRemaining) break;
      const take = Math.min(costQuantityRemaining, Number(lot.remaining_quantity) || 0);
      const costPart = take * Number(lot.unit_cost_iqd);
      if (!Number.isSafeInteger(costPart) || !Number.isSafeInteger(knownCostIqd + costPart)) return error("Recorded purchase costs exceed the supported range.", 409);
      costQuantityRemaining -= take; costKnownQuantity += take; knownCostIqd += costPart; costAllocation.push({ lotId: lot.id, quantity: take });
    }
    const costUnknownQuantity = quantity - costKnownQuantity;
    const invoiceNumber = `SH${branchId === "shop1" ? "1" : "2"}-${createdAt.slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`;
    const inventoryUpdate = env.DB.prepare("UPDATE product_branch_inventory SET quantity=quantity-?, updated_by=?, updated_at=? WHERE product_id=? AND branch_id=? AND variant_qr_id=? AND inventory_status='confirmed' AND quantity=? AND quantity>=? AND EXISTS (SELECT 1 FROM shop_state WHERE key=? AND value=?)")
      .bind(quantity, account.id, createdAt, productId, branchId, qrId, Number(branchRow.quantity), quantity, PRODUCTS_KEY, catalog.saved.value);
    const saleInsert = env.DB.prepare("INSERT INTO owner_branch_sales (id, operation_id, owner_id, actor_id, actor_role, branch_id, product_id, product_name, variant_qr_id, image_url, color, size, quantity, unit_price_iqd, original_unit_price_iqd, discount_percent, total_iqd, payment_method, sales_channel, cost_iqd, cost_unknown_quantity, cost_allocation_json, invoice_number, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'qr', ?, ?, ?, ?, ? WHERE changes()=1")
      .bind(saleId, operationId, ownerRow.id, account.id, isMainOwner ? "owner" : "employee", branchId, productId, priced.productName, qrId, priced.image, priced.color, priced.size, quantity, priced.unitPrice, priced.originalPrice, priced.discountPercent, total, paymentMethod, knownCostIqd, costUnknownQuantity, JSON.stringify(costAllocation), invoiceNumber, createdAt);
    const audit = activityLogStatement(env, account, "branch_pos.sale", { branchId, productId, variantQrId: qrId, quantityDelta: -quantity, requestId: operationId, onlyIfChanged: true, details: { saleId, totalIqd: total, paymentMethod, invoiceNumber } });
    let results;
    try { results = await env.DB.batch([inventoryUpdate, saleInsert, audit]); requireD1WriteSuccess(results, "Branch Point of Sale"); }
    catch {
      const raced = await env.DB.prepare("SELECT * FROM owner_branch_sales WHERE operation_id=?").bind(operationId).first();
      if (samePrior(raced)) return json({ ok: true, confirmed: true, duplicate: true, sale: { id: raced.id, branchId: raced.branch_id, productId: raced.product_id, productName: raced.product_name, qrId: raced.variant_qr_id, quantity: Number(raced.quantity), total: Number(raced.total_iqd), paymentMethod: raced.payment_method || "not_recorded", invoiceNumber: raced.invoice_number || null, createdAt: raced.created_at } }, 200, { "Cache-Control": "private, no-store" });
      return error("The sale could not be confirmed. Refresh the store quantity before retrying.", 409);
    }
    if (Number(results?.[0]?.meta?.changes) !== 1 || Number(results?.[1]?.meta?.changes) !== 1 || Number(results?.[2]?.meta?.changes) !== 1) {
      const raced = await env.DB.prepare("SELECT * FROM owner_branch_sales WHERE operation_id=?").bind(operationId).first();
      if (samePrior(raced)) return json({ ok: true, confirmed: true, duplicate: true, sale: { id: raced.id, branchId: raced.branch_id, productId: raced.product_id, productName: raced.product_name, qrId: raced.variant_qr_id, quantity: Number(raced.quantity), total: Number(raced.total_iqd), paymentMethod: raced.payment_method || "not_recorded", invoiceNumber: raced.invoice_number || null, createdAt: raced.created_at } }, 200, { "Cache-Control": "private, no-store" });
      return error("Inventory changed while this sale was being confirmed. Refresh and try again.", 409);
    }
    try { await broadcastSync(env); } catch { /* the confirmed branch quantity is available through refresh */ }
    return json({ ok: true, confirmed: true, duplicate: false, sale: { id: saleId, branchId, productId, productName: priced.productName, qrId, quantity, unitPrice: priced.unitPrice, total, paymentMethod, invoiceNumber, createdAt }, remainingStock: Number(branchRow.quantity) - quantity }, 200, { "Cache-Control": "private, no-store" });
  }

  return error("Phase 2 dashboard route not found.", 404);
}

async function handleStaffAccounts(request, env, account, route, secure) {
  if (!account) return error("Sign in with the Main Owner account to manage staff accounts.", 401);
  if (!isMainOwnerAccount(account)) return error("Only the Main Owner can manage staff accounts and permissions.", 403);

  if (route === "staff-accounts" && request.method === "GET") return json({ accounts: await staffAccountList(env) });

  if (route === "staff-accounts" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return error("Staff account details are invalid.");
    if (Object.keys(body).some(key => !["name","identifier","password","permissions","branchId"].includes(key))) return error("Only staff account details, permissions, and store assignment can be changed.", 400);
    const name = String(body.name || "").trim().slice(0, 80);
    const identifier = String(body.identifier || "").trim().toLowerCase().slice(0, 160);
    const password = String(body.password || "");
    const permissions = normalizeStaffPermissions(body.permissions);
    const branchId = normalizeStoreBranchId(body.branchId);
    if (!name || !identifier || identifier.length < 3 || /\s/.test(identifier)) return error("Enter a staff name and a valid email or phone number.");
    if (identifier === OWNER_IDENTIFIER) return error("The Main Owner phone number is reserved.", 403);
    if (password.length < 12 || password.length > 128) return error("Choose a staff password with 12 to 128 characters.");
    if (!permissions) return error("Choose valid staff permissions.");
    if (!branchId) return error("Assign each new employee to Shivan Shop 1 or Shivan Shop 2.");
    const existingAccount = await env.DB.prepare("SELECT id FROM accounts WHERE identifier=? COLLATE NOCASE").bind(identifier).first();
    const existingStaff = await env.DB.prepare("SELECT id FROM staff_accounts WHERE identifier=? COLLATE NOCASE").bind(identifier).first();
    if (existingAccount || existingStaff) return error("An account already uses that email or phone number.", 409);
    const id = crypto.randomUUID(), salt = base64url(crypto.getRandomValues(new Uint8Array(16))), hash = await passwordHash(password, salt), timestamp = now();
    const statements = [env.DB.prepare("INSERT INTO staff_accounts (id, identifier, name, password_salt, password_hash, disabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)")
      .bind(id, identifier, name, salt, hash, account.id, timestamp, timestamp),
    env.DB.prepare("INSERT INTO staff_store_assignments (staff_id, branch_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)").bind(id, branchId, account.id, timestamp)];
    for (const permission of permissions) statements.push(env.DB.prepare("INSERT INTO staff_account_permissions (staff_id, permission, granted_by, updated_at) VALUES (?, ?, ?, ?)").bind(id, permission, account.id, timestamp));
    statements.push(activityLogStatement(env, account, "employee.created", { branchId, details: { staffId: id, permissionCount: permissions.length } }));
    try { requireD1WriteSuccess(await env.DB.batch(statements), "Staff account storage"); }
    catch (exception) { return isD1Conflict(exception) ? error("An account already uses that email or phone number.", 409) : error("The staff account could not be saved to the shared database.", 503); }
    return json({ account: await staffAccountById(env, id) }, 201);
  }

  const match = route.match(/^staff-accounts\/([^/]+)(?:\/(password))?$/);
  if (!match) return error("Staff account route not found.", 404);
  let id;
  try { id = decodeURIComponent(match[1]); } catch { return error("Staff account ID is invalid."); }
  if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) return error("Staff account ID is invalid.");
  const existing = await staffAccountById(env, id);
  if (!existing) return error("Staff account was not found.", 404);

  if (match[2] === "password" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.password !== "string" || Object.keys(body).some(key => key !== "password")) return error("Enter a new staff password.");
    if (body.password.length < 12 || body.password.length > 128) return error("Choose a staff password with 12 to 128 characters.");
    const salt = base64url(crypto.getRandomValues(new Uint8Array(16))), hash = await passwordHash(body.password, salt), timestamp = now();
    try {
      const result = await env.DB.batch([
        env.DB.prepare("UPDATE staff_accounts SET password_salt=?, password_hash=?, updated_at=? WHERE id=?").bind(salt, hash, timestamp, id),
        env.DB.prepare("DELETE FROM staff_sessions WHERE staff_id=?").bind(id),
      ]);
      requireD1WriteSuccess(result, "Staff password reset");
    } catch { return error("The staff password could not be reset.", 503); }
    return json({ ok: true, revokedSessions: true });
  }

  if (!match[2] && request.method === "PATCH") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return error("Staff account changes are invalid.");
    if (Object.keys(body).some(key => !["name","identifier","permissions","disabled","password","branchId"].includes(key))) return error("Staff roles and account credentials cannot be changed here.", 400);
    if (!Object.keys(body).length) return error("Choose a staff account change.");
    const name = body.name === undefined ? existing.name : String(body.name || "").trim().slice(0, 80);
    const identifier = body.identifier === undefined ? existing.identifier : String(body.identifier || "").trim().toLowerCase().slice(0, 160);
    const disabled = body.disabled === undefined ? existing.disabled : body.disabled;
    const permissions = body.permissions === undefined ? existing.permissions : normalizeStaffPermissions(body.permissions);
    const password = body.password === undefined ? "" : String(body.password);
    const branchId = body.branchId === undefined ? existing.assignedBranchId : body.branchId === null || body.branchId === "" ? null : normalizeStoreBranchId(body.branchId);
    if (!name || !identifier || identifier.length < 3 || /\s/.test(identifier)) return error("Enter a staff name and a valid email or phone number.");
    if (identifier === OWNER_IDENTIFIER) return error("The Main Owner phone number is reserved.", 403);
    if (typeof disabled !== "boolean") return error("Choose whether this staff account is enabled or disabled.");
    if (!permissions) return error("Choose valid staff permissions.");
    if (password && (password.length < 12 || password.length > 128)) return error("Choose a staff password with 12 to 128 characters.");
    if (body.branchId !== undefined && body.branchId !== null && body.branchId !== "" && !branchId) return error("Choose Shivan Shop 1 or Shivan Shop 2 for this employee.");
    const duplicateAccount = await env.DB.prepare("SELECT id FROM accounts WHERE identifier=? COLLATE NOCASE").bind(identifier).first();
    const duplicateStaff = await env.DB.prepare("SELECT id FROM staff_accounts WHERE identifier=? COLLATE NOCASE AND id<>?").bind(identifier, id).first();
    if (duplicateAccount || duplicateStaff) return error("An account already uses that email or phone number.", 409);
    const timestamp = now();
    const statements = [env.DB.prepare("UPDATE staff_accounts SET name=?, identifier=?, disabled=?, updated_at=? WHERE id=?").bind(name, identifier, disabled ? 1 : 0, timestamp, id)];
    const branchChanged = body.branchId !== undefined && branchId !== existing.assignedBranchId;
    if (branchChanged) {
      if (branchId) statements.push(env.DB.prepare("INSERT INTO staff_store_assignments (staff_id, branch_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?) ON CONFLICT(staff_id) DO UPDATE SET branch_id=excluded.branch_id, assigned_by=excluded.assigned_by, assigned_at=excluded.assigned_at").bind(id, branchId, account.id, timestamp));
      else statements.push(env.DB.prepare("DELETE FROM staff_store_assignments WHERE staff_id=?").bind(id));
      statements.push(env.DB.prepare("DELETE FROM staff_sessions WHERE staff_id=?").bind(id));
      statements.push(activityLogStatement(env, account, "employee.branch_assignment.changed", { branchId, details: { staffId: id, assigned: Boolean(branchId) } }));
    }
    if (password) {
      const salt = base64url(crypto.getRandomValues(new Uint8Array(16))), hash = await passwordHash(password, salt);
      statements.push(env.DB.prepare("UPDATE staff_accounts SET password_salt=?, password_hash=?, updated_at=? WHERE id=?").bind(salt, hash, timestamp, id));
      statements.push(env.DB.prepare("DELETE FROM staff_sessions WHERE staff_id=?").bind(id));
    }
    if (body.permissions !== undefined) {
      statements.push(env.DB.prepare("DELETE FROM staff_account_permissions WHERE staff_id=?").bind(id));
      for (const permission of permissions) statements.push(env.DB.prepare("INSERT INTO staff_account_permissions (staff_id, permission, granted_by, updated_at) VALUES (?, ?, ?, ?)").bind(id, permission, account.id, timestamp));
    }
    if (disabled) statements.push(env.DB.prepare("DELETE FROM staff_sessions WHERE staff_id=?").bind(id));
    try { requireD1WriteSuccess(await env.DB.batch(statements), "Staff account update"); }
    catch (exception) { return isD1Conflict(exception) ? error("An account already uses that email or phone number.", 409) : error("The staff account could not be updated.", 503); }
    return json({ account: await staffAccountById(env, id) });
  }
  return error("Method not allowed.", 405);
}

async function handleAuth(request, env, route, secure) {
  if (route === "auth/setup-owner" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || !env.OWNER_SETUP_TOKEN || body.setupToken !== env.OWNER_SETUP_TOKEN) return error("Owner setup code is incorrect.", 403);
    if (await ownerExists(env)) return error("The store owner account is already set up.", 409);
    const name = String(body.name || "Shivan Shop").trim().slice(0, 80);
    const identifier = String(body.identifier || OWNER_IDENTIFIER).trim().toLowerCase();
    const password = String(body.password || "");
    if (identifier !== OWNER_IDENTIFIER) return error("Use the store owner phone number for this account.");
    if (password.length < 10) return error("Choose a password with at least 10 characters.");
    const salt = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(password, salt);
    const id = crypto.randomUUID();
    try {
      const result = await env.DB.prepare("INSERT INTO accounts (id, identifier, name, role, password_salt, password_hash, created_at) VALUES (?, ?, ?, 'owner', ?, ?, ?)")
        .bind(id, identifier, name, salt, hash, now()).run();
      requireD1WriteSuccess(result, "Owner account storage");
    } catch (exception) {
      return isD1Conflict(exception) ? error("An account already uses that phone number.", 409) : error("The owner account could not be saved to the shared database.", 503);
    }
    let setCookie;
    try { setCookie = await createSession(env, id, secure); }
    catch { return error("The owner account was saved, but sign-in could not be started. Please sign in again.", 503); }
    return json({ account: { id, identifier, name, role: "owner" } }, 201, { "Set-Cookie": setCookie });
  }

  if (route === "auth/signup" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body) return error("Invalid sign-up details.");
    const name = String(body.name || "").trim().slice(0, 80);
    const identifier = String(body.identifier || "").trim().toLowerCase().slice(0, 160);
    const password = String(body.password || "");
    if (!name || !identifier || password.length < 8) return error("Enter your name and contact, and use a password with at least 8 characters.");
    if (identifier === OWNER_IDENTIFIER) return error("That phone number is reserved for the store owner.");
    const id = crypto.randomUUID();
    const salt = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(password, salt);
    try {
      const result = await env.DB.prepare("INSERT INTO accounts (id, identifier, name, role, password_salt, password_hash, created_at) VALUES (?, ?, ?, 'customer', ?, ?, ?)")
        .bind(id, identifier, name, salt, hash, now()).run();
      requireD1WriteSuccess(result, "Customer account storage");
    } catch (exception) {
      return isD1Conflict(exception) ? error("An account with that email or phone number already exists.", 409) : error("The account could not be saved to the shared database.", 503);
    }
    let setCookie;
    try { setCookie = await createSession(env, id, secure); }
    catch { return error("The account was saved, but sign-in could not be started. Please sign in again.", 503); }
    return json({ account: { id, identifier, name, role: "customer" } }, 201, { "Set-Cookie": setCookie });
  }

  if (route === "auth/login" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const identifier = String(body?.identifier || "").trim().toLowerCase();
    const password = String(body?.password || "");
    if (!identifier || !password) return error("Enter your email or phone and password.");
    const row = await env.DB.prepare("SELECT * FROM accounts WHERE identifier=? COLLATE NOCASE").bind(identifier).first();
    if (row) {
      if (await passwordHash(password, row.password_salt) !== row.password_hash) return error("The email/phone number or password is incorrect.", 401);
      let setCookie;
      try { setCookie = await createSession(env, row.id, secure); }
      catch { return error("Sign-in could not be completed. Please try again.", 503); }
      return json({ account: accountView(row) }, 200, { "Set-Cookie": setCookie });
    }
    const staff = await env.DB.prepare("SELECT * FROM staff_accounts WHERE identifier=? COLLATE NOCASE AND disabled=0").bind(identifier).first();
    if (!staff || await passwordHash(password, staff.password_salt) !== staff.password_hash) return error("The email/phone number or password is incorrect.", 401);
    let setCookie;
    try { setCookie = await createStaffSession(env, staff.id, secure); }
    catch { return error("Sign-in could not be completed. Please try again.", 503); }
    return json({ account: { id: staff.id, identifier: staff.identifier, name: staff.name, role: "staff", permissions: await staffPermissionsFor(env, staff.id) } }, 200, { "Set-Cookie": setCookie });
  }

  if (route === "auth/me" && request.method === "GET") {
    return json({ account: await currentAccount(request, env) });
  }

  if (route === "auth/logout" && request.method === "POST") {
    const token = cookieValue(request, COOKIE_NAME);
    if (token) {
      try {
        const tokenHash = await digest(token);
        const result = await env.DB.batch([
          env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(tokenHash),
          env.DB.prepare("DELETE FROM staff_sessions WHERE token_hash=?").bind(tokenHash),
        ]);
        requireD1WriteSuccess(result, "Session removal");
      } catch {
        return json({ error: "The session could not be revoked from the shared database." }, 503, { "Set-Cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}` });
      }
    }
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}` });
  }

  if (route === "auth/password" && request.method === "POST") {
    const { account, response } = await ensureSession(request, env);
    if (response) return response;
    const body = await request.json().catch(() => null);
    const oldPassword = String(body?.oldPassword || "");
    const newPassword = String(body?.newPassword || "");
    const staffAccount = account.role === "staff";
    const row = await env.DB.prepare(staffAccount
      ? "SELECT password_salt, password_hash FROM staff_accounts WHERE id=? AND disabled=0"
      : "SELECT password_salt, password_hash FROM accounts WHERE id=?").bind(account.id).first();
    if (!row || await passwordHash(oldPassword, row.password_salt) !== row.password_hash) return error("Current password is incorrect.", 401);
    if (newPassword.length < (staffAccount ? 12 : 10) || newPassword.length > 128) return error(staffAccount ? "Choose a password with 12 to 128 characters." : "Choose a password with at least 10 characters.");
    const salt = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(newPassword, salt);
    try {
      if (staffAccount) {
        const results = await env.DB.batch([
          env.DB.prepare("UPDATE staff_accounts SET password_salt=?, password_hash=?, updated_at=? WHERE id=? AND disabled=0").bind(salt, hash, now(), account.id),
          env.DB.prepare("DELETE FROM staff_sessions WHERE staff_id=?").bind(account.id),
        ]);
        requireD1WriteSuccess(results, "Staff password storage");
      } else {
        const result = await env.DB.prepare("UPDATE accounts SET password_salt=?, password_hash=? WHERE id=?").bind(salt, hash, account.id).run();
        requireD1WriteSuccess(result, "Password storage");
      }
    } catch { return error("The password change could not be saved to the shared database.", 503); }
    if (staffAccount) {
      try { return json({ ok: true }, 200, { "Set-Cookie": await createStaffSession(env, account.id, secure) }); }
      catch { return error("The password was changed, but sign-in could not be refreshed. Please sign in again.", 503); }
    }
    return json({ ok: true });
  }

  if (route === "auth/owner-password" && request.method === "POST") {
    const { account, response } = await ensureSession(request, env);
    if (response) return response;
    if (!isMainOwnerAccount(account)) return error("Only the Main Owner can change Owner access settings.", 403);
    const body = await request.json().catch(() => null);
    const oldPassword = String(body?.oldPassword || "");
    const newPassword = String(body?.newPassword || "");
    const row = await env.DB.prepare("SELECT password_salt, password_hash FROM accounts WHERE id=?").bind(account.id).first();
    if (!row || await passwordHash(oldPassword, row.password_salt) !== row.password_hash) return error("Current password is incorrect.", 401);
    if (newPassword.length < 10) return error("Choose a password with at least 10 characters.");
    const salt = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(newPassword, salt);
    try {
      const result = await env.DB.prepare("UPDATE accounts SET password_salt=?, password_hash=? WHERE id=?").bind(salt, hash, account.id).run();
      requireD1WriteSuccess(result, "Owner password storage");
    } catch { return error("The Owner password could not be saved to the shared database.", 503); }
    return json({ ok: true });
  }

  return error("Not found.", 404);
}

async function prepareStaffProductWrite(env, rawValue, account) {
  const incoming = asJson(rawValue, null);
  if (!Array.isArray(incoming)) return { response: error("Shop data must be a list.") };
  const previousRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
  const previous = asJson(previousRow?.value, []);
  if (!Array.isArray(previous)) return { response: error("Saved product data is invalid.", 409) };
  const previousById = new Map(previous.map(product => [String(product?.id ?? ""), product]));
  const staffBranchId = account?.role === "staff" ? await assignedStaffBranch(env, account.id) : "";
  if (account?.role === "staff" && !staffBranchId) return { response: error("The Main Owner must assign your store before you can edit products.", 403) };
  if (account?.role === "staff") {
    for (const product of incoming) {
      if (!product || typeof product !== "object" || Array.isArray(product)) continue;
      const oldProduct = previousById.get(String(product.id ?? ""));
      const explicitlyIncludesSharedStock = Object.hasOwn(product, "stock") || (Array.isArray(product.variants) && product.variants.some(variant => Object.hasOwn(variant || {}, "stock")));
      if (oldProduct && explicitlyIncludesSharedStock && !sameProductFields(product, oldProduct, PRODUCT_INVENTORY_FIELDS)) return { response: error("Employees cannot change shared legacy stock. Use inventory for your assigned store after the Main Owner reviews its quantity.", 403) };
      if (oldProduct) {
        const incomingDetails = productBaseFields(product), savedDetails = productBaseFields(oldProduct);
        delete incomingDetails.inventoryAvailabilityOnly; delete incomingDetails.inStock;
        const detailsChanged = stableJson(incomingDetails) !== stableJson(savedDetails);
        const pricesChanged = !sameProductFields(product, oldProduct, PRODUCT_PRICE_FIELDS);
        if ((detailsChanged || pricesChanged) && oldProduct.storeAvailability !== staffBranchId) return { response: error("Employees can edit only products assigned solely to their store. Shared and unassigned products require the Main Owner.", 403) };
      }
    }
  }
  const writeProducts = incoming.map(rawProduct => {
    if (!rawProduct || typeof rawProduct !== "object" || Array.isArray(rawProduct)) return rawProduct;
    const product = { ...rawProduct };
    const hasExactStock = Object.hasOwn(product, "stock") || (Array.isArray(product.variants) && product.variants.some(variant => Object.hasOwn(variant || {}, "stock")));
    const oldProduct = previousById.get(String(product.id ?? ""));
    if (account?.role === "staff") {
      if (oldProduct && Object.hasOwn(oldProduct, "isNewModel")) product.isNewModel = oldProduct.isNewModel;
      else delete product.isNewModel;
      if (oldProduct && Object.hasOwn(oldProduct, "storeAvailability")) product.storeAvailability = oldProduct.storeAvailability;
      else delete product.storeAvailability;
      // Employee stock is maintained per assigned branch, never in the shared
      // customer catalog. Preserve legacy aggregate values byte-for-byte.
      if (oldProduct) {
        product.stock = oldProduct.stock;
        product.variants = Array.isArray(oldProduct.variants) ? oldProduct.variants.map(variant => ({ ...variant })) : [];
      } else {
        product.stock = 0;
        if (Array.isArray(product.variants)) product.variants = product.variants.map(variant => ({ ...variant, stock: 0 }));
        product.storeAvailability = staffBranchId;
      }
    }
    if (product.inventoryAvailabilityOnly === true && account?.role === "staff" && !staffHasPermission(account, "inventory") && oldProduct && !hasExactStock) {
      product.stock = oldProduct.stock;
      const oldVariants = Array.isArray(oldProduct.variants) ? oldProduct.variants : [];
      product.variants = (Array.isArray(product.variants) ? product.variants : oldVariants).map(variant => {
        const saved = oldVariants.find(item => normalizeVariantColor(item?.color) === normalizeVariantColor(variant?.color) && String(item?.size || "") === String(variant?.size || ""));
        const restored = { ...variant, stock: Math.max(0, Math.floor(Number(saved?.stock) || 0)) };
        if (saved?.qrId) restored.qrId = saved.qrId;
        return restored;
      });
    }
    delete product.inventoryAvailabilityOnly;
    delete product.inStock;
    if (Array.isArray(product.variants)) product.variants = product.variants.map(variant => {
      const clean = { ...variant };
      delete clean.inStock;
      return clean;
    });
    return product;
  });
  const normalizedIncoming = normalizeProductQrIds(writeProducts, previous);
  const seen = new Set(), merged = [];
  for (const product of normalizedIncoming) {
    const id = String(product?.id ?? "");
    if (!product || typeof product !== "object" || Array.isArray(product) || !id || seen.has(id)) return { response: error("Product data is invalid.") };
    seen.add(id);
    const oldProduct = previousById.get(id);
    if (!oldProduct) {
      if (!staffHasPermission(account, "products")) return { response: error("Product permission is required to add products.", 403) };
      if (productGroupHasConfiguredValues(product, PRODUCT_PRICE_FIELDS) && !staffHasPermission(account, "prices")) return { response: error("Price permission is required to set a new product price or discount.", 403) };
      if (productGroupHasConfiguredValues(product, PRODUCT_INVENTORY_FIELDS) && !staffHasPermission(account, "inventory")) return { response: error("Inventory permission is required to configure product variants or stock.", 403) };
      const next = { ...product };
      if (!staffHasPermission(account, "prices")) { next.price = 0; for (const field of PRODUCT_PRICE_FIELDS.slice(1)) delete next[field]; }
      if (!staffHasPermission(account, "inventory")) { next.stock = 0; for (const field of PRODUCT_INVENTORY_FIELDS.slice(1)) delete next[field]; }
      merged.push(next);
      continue;
    }
    if (!staffHasPermission(account, "products") && stableJson(productBaseFields(product)) !== stableJson(productBaseFields(oldProduct))) return { response: error("Product permission is required to edit product details.", 403) };
    if (!staffHasPermission(account, "prices") && !sameProductFields(product, oldProduct, PRODUCT_PRICE_FIELDS)) return { response: error("Price permission is required to change prices or discounts.", 403) };
    if (!staffHasPermission(account, "inventory") && !sameProductFields(product, oldProduct, PRODUCT_INVENTORY_FIELDS)) return { response: error("Inventory permission is required to change variants or stock.", 403) };
    const next = { ...oldProduct };
    if (staffHasPermission(account, "products")) {
      for (const field of Object.keys(next)) if (![...PRODUCT_PRICE_FIELDS, ...PRODUCT_INVENTORY_FIELDS].includes(field) && !Object.hasOwn(product, field)) delete next[field];
      for (const [field, value] of Object.entries(product)) if (![...PRODUCT_PRICE_FIELDS, ...PRODUCT_INVENTORY_FIELDS].includes(field)) next[field] = value;
    }
    if (staffHasPermission(account, "prices")) applyProductFieldGroup(next, product, PRODUCT_PRICE_FIELDS);
    if (staffHasPermission(account, "inventory")) applyProductFieldGroup(next, product, PRODUCT_INVENTORY_FIELDS);
    merged.push(next);
  }
  const removed = previous.filter(product => !seen.has(String(product?.id ?? "")));
  if (removed.some(product => product?.storeAvailability === staffBranchId || product?.storeAvailability === "both")) return { response: error("Employees cannot remove shared products. Ask the Main Owner to remove a product.", 403) };
  // The staff sync response contains only products visible to the assigned
  // store. Preserve the omitted branches and unassigned catalog records in
  // their existing order when applying that partial catalog write.
  const incomingById = new Map(merged.map(product => [String(product?.id ?? ""), product]));
  const priorIds = new Set(previous.map(product => String(product?.id ?? "")));
  const scopedValue = previous.map(product => incomingById.get(String(product?.id ?? "")) || product);
  for (const product of merged) if (!priorIds.has(String(product?.id ?? ""))) scopedValue.push(product);
  return { value: JSON.stringify(scopedValue) };
}

function staffPermissionForShopKey(key) {
  if (key === OWNER_SMART_ALERTS_KEY) return "notifications";
  if ([PRODUCTS_KEY,"shivan_shop_categories","shivan_shop_category_meta","shivan_shop_category_renames","shivan_shop_deleted_categories"].includes(key)) return "products";
  return "";
}

async function handleSync(request, env, account) {
  if (request.method === "GET") {
    const shop = await getShopState(env, account);
    if (account?.role === "staff" && staffHasPermission(account, "notifications")) {
      const alerts = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(OWNER_SMART_ALERTS_KEY).first();
      if (typeof alerts?.value === "string") shop[OWNER_SMART_ALERTS_KEY] = staffAlertView(alerts.value, staffHasPermission(account, "inventory"));
    }
    if (!account) return json({ shop, user: null, account: null });
    const result = await env.DB.prepare("SELECT key, value FROM user_state WHERE account_id=? AND key NOT LIKE 'inventory-op:%'").bind(account.id).all();
    const user = Object.fromEntries((result.results || []).map(row => [row.key, row.value]));
    const staffCanSeeOrders = account.role === "staff" && (staffHasPermission(account, "orders") || staffHasPermission(account, "reports"));
    if (account.role === "owner" || staffCanSeeOrders) {
      const orderRows = account.role === "owner"
        ? await env.DB.prepare("SELECT payload FROM orders ORDER BY created_at DESC").all()
        : await env.DB.prepare("SELECT payload FROM orders ORDER BY created_at DESC").all();
      const orders = (orderRows.results || []).map(row => asJson(row.payload, {}));
      user.shivan_shop_orders = JSON.stringify(account.role === "staff" ? orders.map(order => staffOrderView(order, staffHasPermission(account, "customer_information"))) : orders);
    } else if (account.role !== "staff") {
      const orderRows = await env.DB.prepare("SELECT payload FROM orders WHERE account_id=? ORDER BY created_at DESC").bind(account.id).all();
      user.shivan_shop_orders = JSON.stringify((orderRows.results || []).map(row => asJson(row.payload, {})));
    }
    if (account.role === "owner") {
      const supportRows = await env.DB.prepare("SELECT value FROM user_state WHERE key='support'").all();
      user.shivan_shop_support = JSON.stringify((supportRows.results || []).flatMap(row => asJson(row.value, [])));
      const accounts = await env.DB.prepare("SELECT id, identifier, name, role, created_at FROM accounts WHERE role='customer' ORDER BY created_at DESC").all();
      user.accounts = JSON.stringify((accounts.results || []).map(accountView));
    } else if (account.role === "staff" && staffHasPermission(account, "customer_information")) {
      const supportRows = await env.DB.prepare("SELECT value FROM user_state WHERE key='support'").all();
      user.shivan_shop_support = JSON.stringify((supportRows.results || []).flatMap(row => asJson(row.value, [])));
      const accounts = await env.DB.prepare("SELECT id, identifier, name, role, created_at FROM accounts WHERE role='customer' ORDER BY created_at DESC").all();
      user.accounts = JSON.stringify((accounts.results || []).map(accountView));
    }
    return json({ shop, user, account });
  }

  if (request.method === "DELETE") {
    if (!account) return error("Sign in to continue.", 401);
    const key = String(new URL(request.url).searchParams.get("key") || "");
    if (SHOP_KEYS.has(key)) {
      const requestId = ownerSaveRequestId(request);
      if (account.role !== "owner") {
        logOwnerSave("shop.sync.auth_rejected", requestId, { status: 403, code: "OWNER_REQUIRED" });
        return tracedError("Only the store owner can change shop settings.", 403, requestId, "OWNER_REQUIRED", "shop.sync.delete.auth");
      }
      try {
        const result = await env.DB.prepare("INSERT INTO shop_state (key, value, updated_at) VALUES (?, '', ?) ON CONFLICT(key) DO UPDATE SET value='', updated_at=excluded.updated_at").bind(key, now()).run();
        requireD1WriteSuccess(result, "Shop data removal");
      } catch (exception) {
        const code = d1FailureCode(exception);
        logOwnerSave("shop.sync.d1_delete_failed", requestId, { status: 503, code, d1Success: false });
        return tracedError("The shared database could not confirm this shop change.", 503, requestId, code, "shop.sync.delete");
      }
      await broadcastSync(env);
      logOwnerSave("shop.sync.d1_delete_confirmed", requestId, { status: 200, d1Success: true });
      return json({ ok: true, key, persisted: true, requestId }, 200, { "X-Request-ID": requestId });
    }
    const userKey = key === "shivan_shop_support" ? "support" : key === "shivan_shop_settings" ? "settings" : key.startsWith("shivan_shop_cart_") ? "cart" : key.startsWith("shivan_shop_favorites_") ? "favorites" : "";
    if (!USER_KEYS.has(userKey)) return error("Unsupported sync key.");
    try {
      const result = await env.DB.prepare("DELETE FROM user_state WHERE account_id=? AND key=?").bind(account.id, userKey).run();
      requireD1WriteSuccess(result, "User data removal");
    } catch { return error("The shared database could not confirm removing this saved data.", 503); }
    await broadcastSync(env);
    return json({ ok: true });
  }
  if (request.method !== "PUT") return error("Method not allowed.", 405);
  const requestId = ownerSaveRequestId(request);
  if (!account) {
    logOwnerSave("shop.sync.auth_rejected", requestId, { status: 401, code: "AUTH_REQUIRED" });
    return tracedError("Sign in to save changes across devices.", 401, requestId, "AUTH_REQUIRED", "shop.sync.auth");
  }
  const body = await request.json().catch(() => null);
  const key = String(body?.key || "");
  const value = String(body?.value ?? "");
  if (SHOP_KEYS.has(key)) {
    if (account.role === "staff" && !await assignedStaffBranch(env, account.id)) return error("The Main Owner must assign your store before you can make changes.", 403);
    const isProductSave = key === "shivan_shop_products";
    let valueToSave = value;
    if (account.role === "staff") {
      if (OWNER_CATEGORY_KEYS.has(key)) return tracedError("Only the Main Owner can manage product categories.", 403, requestId, "MAIN_OWNER_REQUIRED", "category.sync.auth");
      if (key === OWNER_APPEARANCE_KEY || key === OWNER_NOTIFICATION_PREFERENCES_KEY) return tracedError("Only the Main Owner can change protected store settings.", 403, requestId, "MAIN_OWNER_REQUIRED", "shop.sync.auth");
      if (isProductSave) {
        const prepared = await prepareStaffProductWrite(env, value, account);
        if (prepared.response) return tracedError((await prepared.response.clone().json()).error, prepared.response.status, requestId, "STAFF_PERMISSION_REQUIRED", "product.sync.auth");
        valueToSave = prepared.value;
      } else {
        const permission = staffPermissionForShopKey(key);
        if (!permission || !staffHasPermission(account, permission)) return tracedError("You do not have permission to change this shop data.", 403, requestId, "STAFF_PERMISSION_REQUIRED", "shop.sync.auth");
      }
    } else if (account.role !== "owner") {
      logOwnerSave(isProductSave ? "product.sync.auth_rejected" : "shop.sync.auth_rejected", requestId, { status: 403, code: "OWNER_REQUIRED" });
      return tracedError("Only the store owner can change shop settings.", 403, requestId, "OWNER_REQUIRED", isProductSave ? "product.sync.auth" : "shop.sync.auth");
    }
    const productList = isProductSave ? asJson(valueToSave, []) : [];
    let previousProductList = null;
    if (isProductSave) {
      try {
        const previousRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(PRODUCTS_KEY).first();
        const previous = asJson(previousRow?.value, []);
        if (Array.isArray(previous)) previousProductList = previous;
      } catch (exception) {
        console.warn("Customer product notifications skipped because the previous shared catalog could not be read.", { code: d1FailureCode(exception) });
      }
    }
    if (isProductSave) logOwnerSave("product.sync.request_received", requestId, {
      method: request.method,
      payloadBytes: new TextEncoder().encode(value).byteLength,
      productCount: Array.isArray(productList) ? productList.length : 0,
      imageCount: Array.isArray(productList) ? productList.reduce((sum, product) => sum + (Array.isArray(product?.images) ? product.images.length : product?.image ? 1 : 0), 0) : 0,
    });
    let persistedValue = valueToSave;
    try { persistedValue = await saveShopValue(env, key, valueToSave, requestId, account); }
    catch (exception) {
      if (exception?.code === "STAFF_BRANCH_ASSIGNMENT_REQUIRED") return tracedError(exception.message, 403, requestId, exception.code, "shop.sync.branch_scope");
      if (exception?.code === "INVALID_PROMOTIONAL_IMAGES") {
        return tracedError(exception.message, 400, requestId, exception.code, "shop.sync.validate");
      }
      if (exception?.code === "INVALID_PRODUCT_PRICING") {
        return tracedError("Product price or discount is invalid. Use a whole nonnegative IQD price and a discount from 1% to 99%.", 400, requestId, exception.code, "shop.sync.validate");
      }
      if (exception?.code === "INVALID_NOTIFICATION_PREFERENCES" || exception?.code === "INVALID_DELIVERY_SETTINGS" || exception?.code === "INVALID_PRODUCT_STORE_AVAILABILITY" || exception?.code === "INVALID_CATEGORY_DATA") {
        return tracedError(exception.message, 400, requestId, exception.code, "shop.sync.validate");
      }
      if (exception?.code === "INVALID_PRODUCT_DISCOUNT_TIMER") {
        return tracedError("Limited-time discounts need a valid 1% to 99% discount and an exact ISO end date and time.", 400, requestId, exception.code, "shop.sync.validate");
      }
      const tooLarge = exception instanceof RangeError;
      const mediaFailure = exception?.code === "MEDIA_UNAVAILABLE" || exception?.code === "R2_WRITE_FAILED";
      const code = tooLarge ? "IMAGE_LIMIT_EXCEEDED" : mediaFailure ? exception.code : d1FailureCode(exception);
      const failureStage = mediaFailure ? "r2_write_failed" : "d1_write_failed";
      logOwnerSave(isProductSave ? `product.sync.${failureStage}` : `shop.sync.${failureStage}`, requestId, {
        payloadBytes: new TextEncoder().encode(value).byteLength,
        productCount: Array.isArray(productList) ? productList.length : 0,
        status: tooLarge ? 413 : 503,
        code,
        ...(mediaFailure ? { storage: "R2", r2Success: false } : {}),
        d1Success: false,
      });
      if (tooLarge) return tracedError(exception.message || "Shop images exceed the shared storage limit.", 413, requestId, code, isProductSave ? "product.sync.validate" : "shop.sync.validate");
      if (mediaFailure) return tracedError("The image could not be saved to shared cloud storage. The product or banner was not changed.", 503, requestId, code, isProductSave ? "product.sync.r2_write" : "shop.sync.r2_write");
      return tracedError(isProductSave
        ? "The shared database could not confirm this product save. Your device will keep it queued for retry."
        : "The shared database could not confirm this shop update. Your device will keep it queued for retry.", 503, requestId, code, isProductSave ? "product.sync.d1_write" : "shop.sync.d1_write");
    }
    if (key === OWNER_NOTIFICATION_PREFERENCES_KEY) {
      try { await syncOwnerPushPreferences(env, String(account.id), asJson(persistedValue, {}), { refreshDiscounts: true }); }
      catch (exception) { return tracedError("Owner preferences were saved, but push delivery could not be synchronized. The device will retry.", 503, requestId, "PUSH_PREF_SYNC_FAILED", "shop.sync.push_preferences"); }
    }
    await broadcastSync(env);
    if (isProductSave) {
      if (account.role === "owner") {
        if (previousProductList) await queueCustomerProductEvents(env, String(account.id), previousProductList, asJson(persistedValue, []), requestId);
        await syncCurrentOwnerPushProducts(env, String(account.id));
      }
      logOwnerSave("product.sync.d1_write_confirmed", requestId, {
        payloadBytes: new TextEncoder().encode(value).byteLength,
        productCount: Array.isArray(productList) ? productList.length : 0,
        status: 200,
        d1Success: true,
      });
      return json({ ok: true, key, persisted: true, requestId }, 200, { "X-Request-ID": requestId });
    }
    logOwnerSave("shop.sync.d1_write_confirmed", requestId, { payloadBytes: new TextEncoder().encode(value).byteLength, d1Success: true });
    return json({ ok: true, key, persisted: true, requestId }, 200, { "X-Request-ID": requestId });
  }

  if (key === "shivan_shop_orders") {
    if (account.role === "staff") return error("Staff cannot create or replace customer order records.", 403);
    const list = asJson(value);
    if (!Array.isArray(list)) return error("Order data is invalid.");
    const updates = [];
    const customerOrderWrites = [];
    const submittedOrderIds = new Set();
    const productRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key='shivan_shop_products'").first();
    const products = asJson(productRow?.value, []);
    if (!Array.isArray(products)) return error("Shop inventory is invalid.", 409);
    const operationKey = `inventory-txn:${crypto.randomUUID()}`;
    const pendingToken = `pending:${crypto.randomUUID()}`;
    let inventoryChanged = false;
    const savedOrders = [];
    for (const order of list.slice(0, 2000)) {
      const orderId = String(order?.id || "").slice(0, 100);
      const orderAccountId = String(order?.userId || "");
      if (!orderId || !orderAccountId) continue;
      if (account.role !== "owner" && orderAccountId !== account.id) continue;
      if (submittedOrderIds.has(orderId)) return error("An order was submitted more than once in this request.", 409);
      submittedOrderIds.add(orderId);
      let trustedOrder = order;
      let phase4Statements = [];
      if (account.role !== "owner") {
        const existing = await env.DB.prepare("SELECT account_id FROM orders WHERE id=?").bind(orderId).first();
        if (existing?.account_id === account.id) continue;
        if (existing) return error("This order number is already in use.", 409);
        const paymentMethod = String(order.paymentMethod || "");
        const fibPaymentId = String(order.fibPaymentId || "").slice(0, 100);
        if (!["fib", "visa", "cash"].includes(paymentMethod)) return error("Choose a valid payment method.");
        if (paymentMethod !== "fib" && (order.receiptImage || fibPaymentId)) return error("FIB payment information can only be attached to an FIB order.");
        if (!Array.isArray(order.items) || !order.items.length) return error("Order items are invalid.");
        const requested = new Map();
        const trustedItems = [];
        let trustedTotal = 0;
        for (const item of order.items) {
          const productId = Number(item?.productId);
          const size = String(item?.size || "");
          const color = String(item?.color || "").toLowerCase();
          const quantity = Math.floor(Number(item?.qty) || 0);
          if (!Number.isFinite(productId) || !size || !/^#[0-9a-f]{3,6}$/.test(color) || quantity < 1 || quantity > 99) return error("Order item details are invalid.");
          const itemKey = JSON.stringify([productId, size, color]);
          requested.set(itemKey, (requested.get(itemKey) || 0) + quantity);
          const product = products.find(entry => Number(entry.id) === productId);
          if (!product) return error("A selected product is no longer available.", 409);
          let pricing;
          try { pricing = productPriceDetails(product); }
          catch { return error("A product price or discount is invalid. Refresh the shop and try again.", 409); }
          const trustedItem = { ...item, productId, size, color, qty: quantity, price: pricing.finalPrice, originalPrice: pricing.originalPrice };
          delete trustedItem.discount;
          if (pricing.discountPercent) trustedItem.discount = pricing.discountPercent;
          trustedItems.push(trustedItem);
          trustedTotal += pricing.finalPrice * quantity;
          if (!Number.isSafeInteger(trustedTotal)) return error("The order total is invalid.", 409);
        }
        for (const [itemKey, quantity] of requested) {
          const [productId, size, color] = JSON.parse(itemKey);
          const product = products.find(item => Number(item.id) === productId);
          const variant = product?.variants?.find(item => String(item.size) === size && String(item.color).toLowerCase() === color);
          if (!variant || Number(variant.stock) < quantity) return error("One or more selected sizes or colors are no longer available.", 409);
          variant.stock = Math.max(0, Math.floor(Number(variant.stock) - quantity));
          product.stock = (product.variants || []).reduce((sum, item) => sum + Math.max(0, Math.floor(Number(item.stock) || 0)), 0);
          inventoryChanged = true;
        }
        const delivery = await readDeliverySelection(env, order.deliveryZoneId);
        if (!delivery.ok) return error(delivery.message, 409);
        const subtotal = trustedTotal;
        let phase4Terms;
        try { phase4Terms = await preparePhase4OrderTerms({ env, accountId: account.id, orderId, items: trustedItems, catalog: products, priceDetails: productPriceDetails, subtotal, promoCode: String(order.promoCode || ""), requestedPoints: order.loyaltyRedemptionPoints || 0, deliveryFee: delivery.fee, transactionGate: { accountId: account.id, operationKey, pendingToken } }); }
        catch (exception) { return error(exception.message || "The checkout discounts could not be verified.", exception.status || 409); }
        phase4Statements = phase4Terms.statements || [];
        trustedTotal = phase4Terms.total;
        let paymentStatus="";
        if (paymentMethod === "fib") {
          if (!fibPaymentId) return error("Create a FIB gateway payment before placing this order.", 409);
          const linkedPayment = await env.DB.prepare("SELECT amount FROM fib_payments WHERE payment_id=? AND account_id=? AND order_id=?").bind(fibPaymentId, account.id, orderId).first();
          if (!linkedPayment || Number(linkedPayment.amount) !== trustedTotal) return error("The FIB payment does not match this order.", 409);
          let statusData;
          try { statusData = await fibPaymentStatus(env, fibPaymentId); }
          catch (exception) { return error(exception.message || "Could not verify the FIB payment.", 502); }
          let status;
          try { status = verifiedFibPaymentStatus(statusData, trustedTotal); }
          catch (exception) { return error(exception.message || "Could not verify the FIB payment amount.", 409); }
          try {
            const result = await env.DB.prepare("UPDATE fib_payments SET status=?, updated_at=? WHERE payment_id=?").bind(status, now(), fibPaymentId).run();
            requireD1WriteSuccess(result, "FIB payment status storage");
          } catch { return error("The shared database could not confirm the FIB payment status. The order was not saved.", 503); }
          if (status !== "PAID") return error("FIB has not confirmed the payment yet.", 409);
          paymentStatus="PAID";
        }
        trustedOrder = { ...order, items: trustedItems, subtotal, promoCode: phase4Terms.promoCode, promoCodeId: phase4Terms.promoCodeId, promoDiscountIqd: phase4Terms.promoDiscountIqd, loyaltyRedemptionPoints: phase4Terms.loyaltyRedemptionPoints, loyaltyDiscountIqd: phase4Terms.loyaltyDiscountIqd, rewardsEligibleSubtotal: phase4Terms.rewardsEligibleSubtotal, deliveryZoneId: delivery.zoneId, deliveryZoneName: delivery.zoneName, deliveryFee: delivery.fee, total: trustedTotal, paymentMethod, fibPaymentId, paymentStatus, userId: account.id };
      }
      try { trustedOrder = { ...trustedOrder, receiptImage: await persistReceiptImage(trustedOrder.receiptImage, env) }; }
      catch (exception) {
        const tooLarge = exception instanceof RangeError;
        return error(tooLarge ? exception.message : "The transfer receipt could not be saved to the shared database.", tooLarge ? 413 : 503);
      }
      const orderUserId = account.role === "owner" ? orderAccountId : account.id;
      const payload = { ...trustedOrder, userId: orderUserId };
      savedOrders.push({ id: orderId, receiptImage: payload.receiptImage || "", paymentStatus: payload.paymentStatus || "", fibPaymentId: payload.fibPaymentId || "" });
      const orderInsert = env.DB.prepare("INSERT INTO orders (id, account_id, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at")
        .bind(orderId, orderUserId, JSON.stringify(payload), String(order.date || now()), now());
      if (account.role === "owner") updates.push(orderInsert);
      else customerOrderWrites.push({ orderInsert, values: [orderId, orderUserId, JSON.stringify(payload), String(order.date || now()), now()], phase4Statements });
    }
    if (inventoryChanged) {
      const productValue = JSON.stringify(products);
      const markerValue = JSON.stringify({ state: "pending", createdAt: now() });
      const transaction = [
        env.DB.prepare("UPDATE shop_state SET value=?, updated_at=? WHERE key='shivan_shop_products' AND value=?")
          .bind(productValue, now(), productRow.value),
        env.DB.prepare("INSERT INTO user_state (account_id, key, value, updated_at) SELECT ?, ?, ?, ? WHERE changes()=1 ON CONFLICT(account_id, key) DO NOTHING")
          .bind(account.id, operationKey, pendingToken, now()),
      ];
      for (const entry of customerOrderWrites) transaction.push(...(entry.phase4Statements || []));
      for (const entry of customerOrderWrites) {
        transaction.push(env.DB.prepare("INSERT INTO orders (id, account_id, payload, created_at, updated_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM user_state WHERE account_id=? AND key=? AND value=?) ON CONFLICT(id) DO NOTHING")
          .bind(...entry.values, account.id, operationKey, pendingToken));
      }
      transaction.push(env.DB.prepare("DELETE FROM user_state WHERE account_id=? AND key=? AND value=?").bind(account.id, operationKey, pendingToken));
      try {
        const results = await env.DB.batch(transaction);
        requireD1WriteSuccess(results, "Order and inventory storage");
        if (Number(results?.[0]?.meta?.changes) !== 1) return error("Inventory changed on another device. Refresh your cart and submit the order again.", 409);
        if (Number(results?.[1]?.meta?.changes) !== 1) return error("The shared database could not confirm the order transaction.", 503);
        const firstOrderWriteIndex = 2 + customerOrderWrites.reduce((total, entry) => total + (entry.phase4Statements || []).length, 0);
        if (customerOrderWrites.some((_, index) => Number(results?.[firstOrderWriteIndex + index]?.meta?.changes) !== 1)) return error("The shared database could not confirm every order item.", 503);
      } catch { return error("The order could not be confirmed by the shared database. Inventory was not confirmed as changed.", 503); }
      await broadcastSync(env);
      if (account.role !== "owner") {
        for (const saved of savedOrders) await queueNewOrderPush(env, saved.id);
      }
      if (inventoryChanged) {
        const owner = await env.DB.prepare("SELECT id FROM accounts WHERE role='owner' LIMIT 1").first().catch(() => null);
        if (owner?.id) await syncCurrentOwnerPushProducts(env, String(owner.id));
      }
      return json({ ok: true, savedOrders });
    }
    if (updates.length) {
      try {
        const results = await env.DB.batch(updates);
        requireD1WriteSuccess(results, "Order and inventory storage");
      } catch { return error("The order could not be confirmed by the shared database. Inventory was not confirmed as changed.", 503); }
      await broadcastSync(env);
    }
    return json({ ok: true, savedOrders });
  }

  let userKey = "";
  if (key === "shivan_shop_support") userKey = "support";
  else if (key === "shivan_shop_settings") userKey = "settings";
  else if (key.startsWith("shivan_shop_cart_")) userKey = "cart";
  else if (key.startsWith("shivan_shop_favorites_")) userKey = "favorites";
  if (account.role === "staff") return error("Staff accounts cannot change customer data.", 403);
  if (!USER_KEYS.has(userKey)) return error("Unsupported sync key.");
  const parsed = asJson(value);
  if (parsed === null) return error("Saved data is invalid.");
  if (userKey === "support" && (!Array.isArray(parsed) || parsed.some(item => String(item?.userId) !== account.id))) return error("Support data does not belong to this account.", 403);
  try {
    const result = await env.DB.prepare("INSERT INTO user_state (account_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(account_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
      .bind(account.id, userKey, value, now()).run();
    requireD1WriteSuccess(result, "User data storage");
  } catch { return error("The shared database could not confirm saving this data.", 503); }
  await broadcastSync(env);
  return json({ ok: true });
}

async function handleProfile(request, env, account) {
  if (!account || request.method !== "PUT") return error("Sign in to update your profile.", 401);
  const body = await request.json().catch(() => null);
  const name = String(body?.name || "").trim().slice(0, 80);
  const identifier = String(body?.identifier || "").trim().toLowerCase().slice(0, 160);
  if (!name || !identifier) return error("Enter your name and contact information.");
  if (account.role === "owner" && identifier !== OWNER_IDENTIFIER) return error("The store owner phone number cannot be changed.", 403);
  if (account.role !== "owner" && identifier === OWNER_IDENTIFIER) return error("That phone number is reserved for the store owner.", 403);
  try {
    const result = account.role === "staff"
      ? await env.DB.prepare("UPDATE staff_accounts SET name=?, identifier=?, updated_at=? WHERE id=? AND disabled=0").bind(name, identifier, now(), account.id).run()
      : await env.DB.prepare("UPDATE accounts SET name=?, identifier=? WHERE id=?").bind(name, identifier, account.id).run();
    requireD1WriteSuccess(result, "Profile storage");
  } catch (exception) {
    return isD1Conflict(exception) ? error("That email or phone number is already in use.", 409) : error("The shared database could not confirm this profile change.", 503);
  }
  await broadcastSync(env);
  return json({ account: { ...account, name, identifier, ...(account.role === "staff" ? { permissions: await staffPermissionsFor(env, account.id) } : {}) } });
}

async function handleMigration(request, env, account) {
  if (!isMainOwnerAccount(account)) return error("Only the Main Owner can import the saved shop.", 403);
  const body = await request.json().catch(() => null);
  if (body?.format !== "shivan-shop-cloud-v1") return error("This backup file is not supported.");
  const shop = body.shop && typeof body.shop === "object" ? body.shop : {};
  for (const key of SHOP_KEYS) {
    if (typeof shop[key] === "string") await saveShopValue(env, key, shop[key]);
  }
  const accounts = Array.isArray(body.accounts) ? body.accounts.slice(0, 5000) : [];
  for (const item of accounts) {
    const identifier = String(item?.identifier || "").trim().toLowerCase();
    const id = String(item?.id || "");
    if (!id || !identifier || identifier === OWNER_IDENTIFIER || item.role === "owner" || !item.passwordSalt || !item.passwordHash) continue;
    const result = await env.DB.prepare("INSERT OR IGNORE INTO accounts (id, identifier, name, role, password_salt, password_hash, created_at) VALUES (?, ?, ?, 'customer', ?, ?, ?)")
      .bind(id, identifier, String(item.name || "Customer").slice(0, 80), String(item.passwordSalt), String(item.passwordHash), String(item.createdAt || now())).run();
    requireD1WriteSuccess(result, "Imported account storage");
  }
  const userState = body.userState && typeof body.userState === "object" ? body.userState : {};
  for (const [accountId, entries] of Object.entries(userState)) {
    const exists = await env.DB.prepare("SELECT id FROM accounts WHERE id=? AND role='customer'").bind(accountId).first();
    if (!exists || !entries || typeof entries !== "object") continue;
    for (const [key, value] of Object.entries(entries)) {
      if (!USER_KEYS.has(key) || typeof value !== "string") continue;
      let savedValue = value;
      if (key === "support") {
        const messages = asJson(value, []);
        savedValue = JSON.stringify(Array.isArray(messages) ? messages.map(message => ({ ...message, userId: accountId })) : []);
      }
      const result = await env.DB.prepare("INSERT INTO user_state (account_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(account_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
        .bind(accountId, key, savedValue, now()).run();
      requireD1WriteSuccess(result, "Imported user data storage");
    }
  }
  const orders = Array.isArray(body.orders) ? body.orders.slice(0, 10000) : [];
  for (const order of orders) {
    const id = String(order?.id || "");
    const accountId = String(order?.userId || "");
    if (!id || !accountId) continue;
    const exists = await env.DB.prepare("SELECT id FROM accounts WHERE id=?").bind(accountId).first();
    if (!exists) continue;
    const payload = { ...order, userId: accountId };
    const result = await env.DB.prepare("INSERT OR IGNORE INTO orders (id, account_id, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, accountId, JSON.stringify(payload), String(order.date || now()), now()).run();
    requireD1WriteSuccess(result, "Imported order storage");
  }
  await broadcastSync(env);
  return json({ ok: true, accountsImported: accounts.length, ordersImported: orders.length });
}

function nextOwnerOrderWorkflowStatus(status) {
  const value = String(status || "").trim().toLocaleLowerCase();
  if (/cancel|canceled|cancelled|هەڵوەشاندنەوە|ملغي|إلغاء|گەهشت|delivered|complete|completed|fulfilled/.test(value)) return "";
  if (/پێچرا|هاتە ناردن|process|ship|transit|dispatched/.test(value)) return "گەهشت";
  return "پێچرا";
}

async function handleNextOwnerOrderStatus(request, env, account, route) {
  if (request.method !== "PATCH") return error("Method not allowed.", 405);
  if (!account) return error("Sign in to continue.", 401);
  if (!staffHasPermission(account, "orders")) return error("Order permission is required to update order status.", 403);

  let orderId;
  try { orderId = decodeURIComponent(route.slice("orders/".length, -"/next-status".length)); }
  catch { return error("The order number is invalid."); }
  if (!orderId || orderId.length > 100 || orderId.includes("/")) return error("The order number is invalid.");

  const body = await request.json().catch(() => null);
  if (!body || typeof body.expectedStatus !== "string") return error("The current order status is required.");
  let row;
  try { row = await env.DB.prepare("SELECT payload FROM orders WHERE id=?").bind(orderId).first(); }
  catch { return error("The shared database could not read this order status. Try again.", 503); }
  if (!row) return error("This order is no longer available.", 404);
  const order = asJson(row.payload);
  if (!order || String(order.id || "") !== orderId) return error("Saved order data is invalid.", 409);
  const currentStatus = String(order.status || "");
  if (body.expectedStatus !== currentStatus) return json({ error: "This order changed elsewhere. Refresh its status and try again.", code: "ORDER_STATUS_CHANGED" }, 409);
  const nextStatus = nextOwnerOrderWorkflowStatus(currentStatus);
  if (!nextStatus) return json({ error: "This order has no further status step.", code: "ORDER_STATUS_FINAL" }, 409);

  try {
    const result = await env.DB.batch([
      env.DB.prepare("UPDATE orders SET payload=json_set(payload, '$.status', ?) WHERE id=? AND payload=?").bind(nextStatus, orderId, String(row.payload)),
      activityLogStatement(env, account, "order.status.changed", { requestId: crypto.randomUUID(), details: { orderId, fromStatus: currentStatus, toStatus: nextStatus }, onlyIfChanged: true }),
    ]);
    requireD1WriteSuccess(result, "Order status storage");
    if (Number(result?.[0]?.meta?.changes) !== 1) return json({ error: "This order changed elsewhere. Refresh its status and try again.", code: "ORDER_STATUS_CHANGED" }, 409);
    if (Number(result?.[1]?.meta?.changes) !== 1) return error("The order status change could not be audited. The status was not changed.", 503);
  } catch {
    return error("The shared database could not confirm this order status update. The order was not changed.", 503);
  }

  try { await broadcastSync(env); } catch { /* The confirmed D1 status remains available through the normal refresh path. */ }
  return json({ ok: true, persisted: true, orderId, status: nextStatus });
}

export async function onRequest({ request, env }) {
  if (!env.DB) return error("Cloud database is not connected yet.", 503);
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api\/?/, "").replace(/\/+$/, "");
  const secure = url.protocol === "https:";

  if (route === "media/upload") return handleMediaUpload(request, env, await currentAccount(request, env), url);

  if (route.startsWith("media/") && request.method === "GET") {
    const key = route.slice("media/".length).split("/").map(segment => decodeURIComponent(segment)).join("/");
    const privateReceipt = key.startsWith("receipts/");
    const mediaMatch = key.match(/^(shop|receipts)\/([A-Za-z0-9_-]{43})\.(jpg|png|webp|gif)$/i);
    if (!mediaMatch || (privateReceipt !== (mediaMatch[1] === "receipts"))) return new Response("Not found", { status: 404 });
    if (privateReceipt) {
      const mediaAccount = await currentAccount(request, env);
      if (!mediaAccount || !staffHasPermission(mediaAccount, "orders") || !staffHasPermission(mediaAccount, "customer_information")) return error("Order and customer information permission is required to view payment receipts.", 403);
    }
    const mediaRow = await env.DB.prepare("SELECT value FROM shop_state WHERE key=?").bind(`media:${key}`).first();
    if (mediaRow) {
      const media = asJson(mediaRow.value);
      if (!media || !/^image\/(?:jpeg|png|webp|gif)$/.test(media.mime) || typeof media.data !== "string") return error("Stored image data is invalid.", 500);
      const bytes = fromBase64(media.data);
      const headers = new Headers({
        "Content-Type": media.mime,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": privateReceipt ? "private, no-store" : "public, max-age=31536000, immutable",
      });
      return new Response(bytes, { headers });
    }
    // Keep D1-first reads for images saved by older deployments, then serve
    // current and legacy R2 objects through the same stable media URL.
    if (env.MEDIA) {
      const object = await env.MEDIA.get(key);
      if (object) {
        const headers = new Headers();
        if (typeof object.writeHttpMetadata === "function") object.writeHttpMetadata(headers);
        if (!headers.has("Content-Type")) {
          const mimeByExtension = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
          headers.set("Content-Type", mimeByExtension[mediaMatch[3].toLowerCase()]);
        }
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Cache-Control", privateReceipt ? "private, no-store" : "public, max-age=31536000, immutable");
        return new Response(object.body, { headers });
      }
    }
    return new Response("Not found", { status: 404 });
  }

  if (route === "bootstrap" && request.method === "GET") {
    return json({ ownerSetupRequired: !(await ownerExists(env)), shop: await getShopState(env) });
  }
  if (route === "customer-push/offer" && request.method === "GET") {
    const eventId = String(url.searchParams.get("eventId") || "").slice(0, 300);
    if (!eventId) return error("Notification not found.", 404);
    try {
      const result = await pushHubRequest(env, `/push/customer-offer?eventId=${encodeURIComponent(eventId)}`);
      return json(result.payload, result.response.status, { "Cache-Control": "public, max-age=60" });
    } catch { return error("This offer is temporarily unavailable.", 503); }
  }
  if (route.startsWith("auth/")) return handleAuth(request, env, route, secure);
  const account = await currentAccount(request, env);
  if (route === "phase4/rewards" || route === "phase4/quote") return handleCustomerPhase4({ request, env, account, route, priceDetails: productPriceDetails });
  if (route === "owner-dashboard/v2" || route.startsWith("owner-dashboard/v2/")) return handleOwnerDashboardV2(request, env, account, route);
  if (route === "owner-dashboard/phase1" || route.startsWith("owner-dashboard/phase1/")) return handleOwnerDashboardPhase1(request, env, account, route);
  if (route === "staff-accounts" || route.startsWith("staff-accounts/")) return handleStaffAccounts(request, env, account, route, secure);
  if (route.startsWith("push/")) return handleOwnerPush(request, env, account, route, url);
  if (route.startsWith("customer-push/")) return handleCustomerPush(request, env, account, route, url);
  if (route.startsWith("pos/")) return handlePos(request, env, account, route);
  if (route.startsWith("inventory/")) return handleInventory(request, env, account, route);
  if (route.startsWith("orders/") && route.endsWith("/next-status")) return handleNextOwnerOrderStatus(request, env, account, route);
  if (route === "realtime") {
    if (request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return error("WebSocket connection required.", 426);
    if (!account) return error("Sign in to connect live sync.", 401);
    if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return error("Cross-origin sync is not allowed.", 403);
    if (!env.SYNC_HUB) return error("Realtime sync is not configured yet.", 503);
    const id = env.SYNC_HUB.idFromName("shivan-shop");
    return env.SYNC_HUB.get(id).fetch(request);
  }
  if (route === "sync") return handleSync(request, env, account);
  if (route === "fib/create-payment") return handleCreateFibPayment(request, env, account);
  if (route === "fib/payment-status") return handleFibPaymentStatus(request, env, account);
  if (route === "profile") return handleProfile(request, env, account);
  if (route === "migrate" && request.method === "POST") return handleMigration(request, env, account);
  return error("Not found.", 404);
}
