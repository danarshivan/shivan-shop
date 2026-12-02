const PHASE4_BRANCHES = new Set(["shop1", "shop2"]);
const phase4Json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" } });
const phase4Error = (message, status = 400) => phase4Json({ error: message }, status);
const phase4Now = () => new Date().toISOString();
const phase4Id = () => crypto.randomUUID();
const phase4Int = (value, min = 0, max = 1_000_000_000_000) => Number.isSafeInteger(Number(value)) && Number(value) >= min && Number(value) <= max ? Number(value) : null;
const phase4Object = async request => { const value = await request.json().catch(() => null); return value && typeof value === "object" && !Array.isArray(value) ? value : null; };
const phase4Parse = (value, fallback = {}) => { try { const parsed = JSON.parse(String(value || "")); return parsed && typeof parsed === "object" ? parsed : fallback; } catch { return fallback; } };
const phase4First = (env, sql, ...values) => env.DB.prepare(sql).bind(...values).first();
const phase4All = async (env, sql, ...values) => (await env.DB.prepare(sql).bind(...values).all()).results || [];
const phase4RunBatch = (env, statements) => env.DB.batch(statements);
const phase4RequestOk = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
const phase4BranchName = id => id === "shop1" ? "Shivan Shop 1" : "Shivan Shop 2";

function phase4Branch(url, account, assignedBranchId, requested = "") {
  const branchId = String(requested || url.searchParams.get("branchId") || "");
  if (account.role === "staff") {
    if (!PHASE4_BRANCHES.has(assignedBranchId)) return { error: phase4Error("The Main Owner must assign your store before you can continue.", 403) };
    if (branchId && branchId !== assignedBranchId) return { error: phase4Error("You can only access your assigned store.", 403) };
    return { branchId: assignedBranchId };
  }
  if (branchId && !PHASE4_BRANCHES.has(branchId)) return { error: phase4Error("Choose a valid store.") };
  return { branchId };
}

async function phase4CanCustomerData(env, account, isMainOwner) {
  if (isMainOwner) return true;
  return account?.role === "staff" && !!await phase4First(env, "SELECT 1 AS allowed FROM staff_account_permissions WHERE staff_id=? AND permission='customer_information'", account.id);
}
async function phase4CanOrders(env, account, isMainOwner) {
  if (isMainOwner) return true;
  return account?.role === "staff" && !!await phase4First(env, "SELECT 1 AS allowed FROM staff_phase3_permissions WHERE staff_id=? AND permission='orders'", account.id);
}
async function phase4CanSales(env, account, isMainOwner) {
  if (isMainOwner) return true;
  return account?.role === "staff" && !!await phase4First(env, "SELECT 1 AS allowed FROM staff_phase3_permissions WHERE staff_id=? AND permission='sales'", account.id);
}
async function phase4CanInventory(env, account, isMainOwner) {
  if (isMainOwner) return true;
  return account?.role === "staff" && !!await phase4First(env, "SELECT 1 AS allowed FROM staff_account_permissions WHERE staff_id=? AND permission='inventory'", account.id);
}
function phase4Audit(env, account, action, requestId, branchId = null, details = {}) {
  return env.DB.prepare("INSERT INTO owner_activity_log (id,request_id,actor_id,actor_role,action,branch_id,details_json,created_at) VALUES (?,?,?,?,?,?,?,?)")
    .bind(phase4Id(), requestId, account.id, account.role === "owner" ? "owner" : "employee", action, branchId, JSON.stringify(details), phase4Now());
}

async function phase4ExpirePoints(env, accountId) {
  const now = phase4Now();
  const expired = await phase4All(env, `SELECT e.id,e.source_order_id,e.points_delta,e.expires_at,
      COALESCE((SELECT SUM(a.points) FROM customer_loyalty_allocations a JOIN customer_loyalty_ledger r ON r.id=a.redemption_ledger_id
        WHERE a.earned_ledger_id=e.id AND NOT EXISTS (SELECT 1 FROM customer_loyalty_ledger x WHERE x.idempotency_key='restore-redemption:'||r.source_order_id)),0) AS allocated
    FROM customer_loyalty_ledger e WHERE e.account_id=? AND e.event_type='earned' AND e.expires_at IS NOT NULL AND e.expires_at<=?
      AND NOT EXISTS (SELECT 1 FROM customer_loyalty_ledger x WHERE x.idempotency_key='expired:'||e.id)
      AND NOT EXISTS (SELECT 1 FROM customer_loyalty_ledger x WHERE x.idempotency_key='reversed:'||e.source_order_id)`, accountId, now);
  const writes = expired.map(row => ({ row, points: Math.max(0, Number(row.points_delta) - Number(row.allocated)) })).filter(entry => entry.points > 0).map(({ row, points }) =>
    env.DB.prepare("INSERT OR IGNORE INTO customer_loyalty_ledger (id,account_id,event_type,points_delta,source_type,source_order_id,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(phase4Id(), accountId, "expired", -points, "expiration", row.source_order_id, `expired:${row.id}`, now));
  if (writes.length) await phase4RunBatch(env, writes);
}

async function phase4LoyaltySummary(env, accountId) {
  await phase4ExpirePoints(env, accountId);
  const [settings, rows] = await Promise.all([
    phase4First(env, "SELECT rewards_enabled,earning_points,earning_spend_iqd,point_value_iqd,minimum_redeem_points,points_expire_days,combine_product_discounts,combine_promotions,combine_points FROM owner_phase4_settings WHERE singleton=1"),
    phase4All(env, "SELECT l.id,l.event_type,l.points_delta,l.source_type,l.source_order_id,l.expires_at,l.created_at,CASE WHEN l.event_type='pending' AND lower(COALESCE(json_extract(o.payload,'$.status'),'')) IN ('cancelled','canceled','rejected','ملغي','ملغى','هەڵوەشاوە') THEN 1 ELSE 0 END AS pending_cancelled FROM customer_loyalty_ledger l LEFT JOIN orders o ON o.id=l.source_order_id WHERE l.account_id=? ORDER BY l.created_at DESC,l.id DESC LIMIT 300", accountId),
  ]);
  const balance = rows.reduce((sum, row) => row.event_type === "pending" ? sum : sum + Number(row.points_delta), 0);
  return { enabled: !!settings?.rewards_enabled, balance: Math.max(0, balance), settings: settings ? { earningPoints: settings.earning_points, earningSpendIqd: settings.earning_spend_iqd, pointValueIqd: settings.point_value_iqd, minimumRedeemPoints: settings.minimum_redeem_points, pointsExpireDays: settings.points_expire_days } : null, history: rows.map(row => ({ id: row.id, type: row.pending_cancelled ? "reversed" : row.event_type, points: row.pending_cancelled ? 0 : Number(row.points_delta), source: row.source_type, orderId: row.source_order_id, expiresAt: row.expires_at, createdAt: row.created_at })) };
}

async function phase4ProductPrice(product, priceDetails) {
  try { const price = await priceDetails(product); return { finalPrice: Number(price.finalPrice), originalPrice: Number(price.originalPrice), discountPercent: Number(price.discountPercent) || 0 }; }
  catch { return null; }
}

async function phase4PromotionQuote(env, accountId, code, items, catalog, priceDetails, subtotal, settings) {
  if (!code) return { promoCodeId: "", promoCode: "", promoDiscountIqd: 0, promotion: null };
  const promo = await phase4First(env, "SELECT * FROM owner_promo_codes WHERE code=? COLLATE NOCASE", String(code).trim());
  const now = phase4Now();
  if (!promo || !promo.active || promo.starts_at > now || promo.expires_at <= now || (promo.max_uses != null && Number(promo.uses) >= Number(promo.max_uses))) throw Object.assign(new Error("That promo code is unavailable or expired."), { status: 409 });
  if (promo.target_type === "customer" && promo.target_id !== accountId) throw Object.assign(new Error("That promo code is not available for this account."), { status: 403 });
  const previous = await phase4First(env, "SELECT COUNT(*) AS count FROM owner_promo_redemptions WHERE promo_id=? AND account_id=?", promo.id, accountId);
  if (promo.max_uses_per_customer != null && Number(previous?.count || 0) >= Number(promo.max_uses_per_customer)) throw Object.assign(new Error("This account has used this promo code the allowed number of times."), { status: 409 });
  const eligible = [];
  for (const item of items) {
    const product = catalog.find(candidate => String(candidate.id) === String(item.productId));
    if (!product) continue;
    if (promo.target_type === "product" && String(product.id) !== String(promo.target_id)) continue;
    if (promo.target_type === "category" && String(product.categoryId ?? product.category ?? "") !== String(promo.target_id)) continue;
    if (promo.branch_scope !== "both" && ![promo.branch_scope, "both"].includes(String(product.storeAvailability || ""))) continue;
    const productPrice = await phase4ProductPrice(product, priceDetails); if (!productPrice) continue;
    if (!(promo.combine_product_discounts && settings.combine_product_discounts) && productPrice.discountPercent > 0) continue;
    eligible.push({ product, amount: productPrice.finalPrice * Number(item.qty) });
  }
  const eligibleSubtotal = eligible.reduce((sum, item) => sum + item.amount, 0);
  if (eligibleSubtotal < Number(promo.minimum_order_iqd)) throw Object.assign(new Error("The eligible items do not meet this promo code's minimum."), { status: 409 });
  if (!eligibleSubtotal) throw Object.assign(new Error("This promo code does not apply to the selected items."), { status: 409 });
  const eligibleBranches = new Set(eligible.map(item => String(item.product.storeAvailability || "")).filter(branch => PHASE4_BRANCHES.has(branch)));
  if (eligibleBranches.size > 1 && !settings.combine_promotions) throw Object.assign(new Error("The Main Owner has not enabled applying one promotion across both store assignments."), { status: 409 });
  const amount = promo.discount_type === "percent" ? Math.floor(eligibleSubtotal * Number(promo.amount) / 100) : Math.min(eligibleSubtotal, Number(promo.amount));
  if (!Number.isSafeInteger(amount) || amount < 1) throw Object.assign(new Error("This promotion does not create a discount for the selected items."), { status: 409 });
  return { promoCodeId: promo.id, promoCode: promo.code, promoDiscountIqd: amount, promotion: { code: promo.code, discountType: promo.discount_type, amount: Number(promo.amount), expiresAt: promo.expires_at } };
}

async function phase4Catalog(env) {
  const row = await phase4First(env, "SELECT value FROM shop_state WHERE key='shivan_shop_products'");
  const products = phase4Parse(row?.value, []);
  return Array.isArray(products) ? products : null;
}

function phase4ComputedFinal(subtotal, promoDiscount, points, pointValue, deliveryFee) {
  if (!Number.isSafeInteger(subtotal) || !Number.isSafeInteger(promoDiscount) || !Number.isSafeInteger(points) || !Number.isSafeInteger(pointValue) || !Number.isSafeInteger(deliveryFee)) return null;
  const total = subtotal - promoDiscount - points * pointValue + deliveryFee;
  return total >= 0 && Number.isSafeInteger(total) ? total : null;
}

export async function preparePhase4OrderTerms({ env, accountId, orderId, items, catalog, priceDetails, subtotal, promoCode = "", requestedPoints = 0, deliveryFee = 0, transactionGate = null }) {
  const settings = await phase4First(env, "SELECT * FROM owner_phase4_settings WHERE singleton=1");
  if (!settings) throw Object.assign(new Error("Phase 4 settings are unavailable. Apply the safe migration and retry."), { status: 503 });
  const promo = await phase4PromotionQuote(env, accountId, promoCode, items, catalog, priceDetails, subtotal, settings);
  const rewards = await phase4LoyaltySummary(env, accountId);
  const points = requestedPoints === "" || requestedPoints == null ? 0 : phase4Int(requestedPoints, 0, 1_000_000_000);
  if (points === null || points > rewards.balance) throw Object.assign(new Error("The requested points exceed this account's available balance."), { status: 409 });
  if (points && (!rewards.enabled || points < Number(rewards.settings?.minimumRedeemPoints || Infinity))) throw Object.assign(new Error("Points are unavailable or below the configured minimum."), { status: 409 });
  const promotion = promoCode ? await phase4First(env, "SELECT combine_points FROM owner_promo_codes WHERE id=?", promo.promoCodeId) : null;
  if (points && promoCode && (!settings.combine_points || !promotion?.combine_points)) throw Object.assign(new Error("The Owner has not enabled combining this promotion with points."), { status: 409 });
  const pointValue = points * Number(rewards.settings?.pointValueIqd || 0);
  const total = phase4ComputedFinal(subtotal, promo.promoDiscountIqd, points, Number(rewards.settings?.pointValueIqd || 0), deliveryFee);
  if (total === null) throw Object.assign(new Error("The selected discounts exceed the order total."), { status: 409 });
  const statements = [];
  const gateSql = transactionGate ? " WHERE EXISTS (SELECT 1 FROM user_state WHERE account_id=? AND key=? AND value=?)" : "";
  const gateValues = transactionGate ? [transactionGate.accountId, transactionGate.operationKey, transactionGate.pendingToken] : [];
  if (promo.promoCodeId) statements.push(env.DB.prepare(`INSERT INTO owner_promo_redemptions (id,promo_id,account_id,order_id,discount_iqd,request_id,created_at) SELECT ?,?,?,?,?,?,?${gateSql}`)
    .bind(phase4Id(), promo.promoCodeId, accountId, orderId, promo.promoDiscountIqd, `promo:${orderId}`, phase4Now(), ...gateValues));
  if (points) {
    const redemptionId = phase4Id(); const createdAt = phase4Now();
    const lots = await phase4All(env, `SELECT e.id,e.points_delta,e.expires_at,
      COALESCE((SELECT SUM(a.points) FROM customer_loyalty_allocations a JOIN customer_loyalty_ledger r ON r.id=a.redemption_ledger_id
        WHERE a.earned_ledger_id=e.id AND NOT EXISTS (SELECT 1 FROM customer_loyalty_ledger x WHERE x.idempotency_key='restore-redemption:'||r.source_order_id)),0) AS allocated
      FROM customer_loyalty_ledger e WHERE e.account_id=? AND e.event_type='earned' AND (e.expires_at IS NULL OR e.expires_at>?)
        AND NOT EXISTS (SELECT 1 FROM customer_loyalty_ledger x WHERE x.idempotency_key='reversed:'||e.source_order_id) ORDER BY e.expires_at IS NULL,e.expires_at,e.created_at,e.id`, accountId, createdAt);
    let remaining = points; const allocations = [];
    for (const lot of lots) { const available = Math.max(0, Number(lot.points_delta) - Number(lot.allocated)); const take = Math.min(remaining, available); if (take) { allocations.push([redemptionId, lot.id, take, createdAt]); remaining -= take; } if (!remaining) break; }
    if (remaining) throw Object.assign(new Error("The available points could not be allocated safely. Refresh your balance."), { status: 409 });
    statements.push(env.DB.prepare(`INSERT INTO customer_loyalty_ledger (id,account_id,event_type,points_delta,source_type,source_order_id,idempotency_key,actor_id,created_at) SELECT ?,?, 'redeemed',?,'redemption',?,?,?,?${gateSql}`)
      .bind(redemptionId, accountId, -points, orderId, `redeem:${orderId}`, accountId, createdAt, ...gateValues));
    for (const allocation of allocations) statements.push(env.DB.prepare(`INSERT INTO customer_loyalty_allocations (redemption_ledger_id,earned_ledger_id,points,created_at) SELECT ?,?,?,?${gateSql}`).bind(...allocation, ...gateValues));
  }
  return { promoCodeId: promo.promoCodeId || "", promoCode: promo.promoCode || "", promoDiscountIqd: promo.promoDiscountIqd || 0, loyaltyRedemptionPoints: points, loyaltyDiscountIqd: pointValue, total, rewardsEligibleSubtotal: Math.max(0, subtotal - (promo.promoDiscountIqd || 0) - pointValue), statements, promo };
}

async function phase4CustomerQuote({ env, accountId, items, catalog, priceDetails, subtotal, promoCode = "", requestedPoints = 0 }) {
  return preparePhase4OrderTerms({ env, accountId, orderId: `quote-${phase4Id()}`, items, catalog, priceDetails, subtotal, promoCode, requestedPoints, deliveryFee: 0 });
}

export async function handleOwnerDashboardPhase4({ request, env, account, route, isMainOwner, staffBranchId, priceDetails }) {
  const url = new URL(request.url); const path = route.slice("owner-dashboard/v2/phase4/".length);
  const now = phase4Now();

  if (path === "config" && request.method === "GET") {
    if (!isMainOwner) return phase4Error("Only the Main Owner can view Phase 4 settings.", 403);
    const config = await phase4First(env, "SELECT rewards_enabled,earning_points,earning_spend_iqd,point_value_iqd,minimum_redeem_points,points_expire_days,combine_product_discounts,combine_promotions,combine_points,exchange_enabled,exchange_period_days,updated_at FROM owner_phase4_settings WHERE singleton=1");
    return phase4Json({ config });
  }
  if (path === "config" && request.method === "PUT") {
    if (!isMainOwner) return phase4Error("Only the Main Owner can change Phase 4 settings.", 403);
    const body = await phase4Object(request); const allowed = new Set(["rewardsEnabled","earningPoints","earningSpendIqd","pointValueIqd","minimumRedeemPoints","pointsExpireDays","combineProductDiscounts","combinePromotions","combinePoints","exchangeEnabled","exchangePeriodDays","requestId"]);
    if (!body || Object.keys(body).some(key => !allowed.has(key)) || !phase4RequestOk(body.requestId)) return phase4Error("Enter valid Phase 4 settings and request reference.");
    const enabled = body.rewardsEnabled === true;
    const earningPoints = body.earningPoints == null || body.earningPoints === "" ? null : phase4Int(body.earningPoints, 1, 1_000_000);
    const earningSpend = body.earningSpendIqd == null || body.earningSpendIqd === "" ? null : phase4Int(body.earningSpendIqd, 1);
    const pointValue = body.pointValueIqd == null || body.pointValueIqd === "" ? null : phase4Int(body.pointValueIqd, 1, 1_000_000_000);
    const minimum = body.minimumRedeemPoints == null || body.minimumRedeemPoints === "" ? null : phase4Int(body.minimumRedeemPoints, 1, 1_000_000_000);
    const expiration = body.pointsExpireDays == null || body.pointsExpireDays === "" ? null : phase4Int(body.pointsExpireDays, 1, 3650);
    const exchangeEnabled = body.exchangeEnabled === true;
    const exchangeDays = body.exchangePeriodDays == null || body.exchangePeriodDays === "" ? null : phase4Int(body.exchangePeriodDays, 1, 365);
    if (enabled && [earningPoints, earningSpend, pointValue, minimum, expiration].some(value => value === null)) return phase4Error("Rewards stay off until the Main Owner enters every earning, redemption, and expiration rule.");
    if (exchangeEnabled && exchangeDays === null) return phase4Error("Exchanges stay off until the Main Owner configures an eligibility period.");
    const write = env.DB.prepare(`UPDATE owner_phase4_settings SET rewards_enabled=?,earning_points=?,earning_spend_iqd=?,point_value_iqd=?,minimum_redeem_points=?,points_expire_days=?,combine_product_discounts=?,combine_promotions=?,combine_points=?,exchange_enabled=?,exchange_period_days=?,updated_by=?,updated_at=? WHERE singleton=1`)
      .bind(enabled ? 1 : 0, earningPoints, earningSpend, pointValue, minimum, expiration, body.combineProductDiscounts === true ? 1 : 0, body.combinePromotions === true ? 1 : 0, body.combinePoints === true ? 1 : 0, exchangeEnabled ? 1 : 0, exchangeDays, account.id, now);
    try { await phase4RunBatch(env, [write, phase4Audit(env, account, "phase4.settings.changed", body.requestId, null, { rewardsEnabled: enabled, exchangeEnabled })]); }
    catch { return phase4Error("The Phase 4 settings could not be saved.", 503); }
    return phase4Json({ ok: true, persisted: true, rewardsEnabled: enabled, exchangeEnabled });
  }

  if (path === "promos" && request.method === "GET") {
    if (!isMainOwner) return phase4Error("Only the Main Owner can manage promotions.", 403);
    const rows = await phase4All(env, "SELECT id,code,discount_type,amount,minimum_order_iqd,target_type,target_id,branch_scope,starts_at,expires_at,max_uses,max_uses_per_customer,uses,active,combine_product_discounts,combine_points,created_at FROM owner_promo_codes ORDER BY created_at DESC LIMIT 300");
    return phase4Json({ promos: rows.map(row => ({ id: row.id, code: row.code, discountType: row.discount_type, amount: Number(row.amount), minimumOrderIqd: Number(row.minimum_order_iqd), targetType: row.target_type, targetId: row.target_id, branchScope: row.branch_scope, startsAt: row.starts_at, expiresAt: row.expires_at, maxUses: row.max_uses == null ? null : Number(row.max_uses), maxUsesPerCustomer: row.max_uses_per_customer == null ? null : Number(row.max_uses_per_customer), uses: Number(row.uses), active: !!row.active, combineProductDiscounts: !!row.combine_product_discounts, combinePoints: !!row.combine_points, createdAt: row.created_at })) });
  }
  if (path === "promos" && request.method === "POST") {
    if (!isMainOwner) return phase4Error("Only the Main Owner can create promo codes.", 403);
    const body = await phase4Object(request); const code = String(body?.code || "").trim().toUpperCase(); const id = phase4Id();
    const type = body?.discountType; const amount = phase4Int(body?.amount, 1, type === "percent" ? 100 : 1_000_000_000); const minimum = phase4Int(body?.minimumOrderIqd ?? 0, 0);
    const targetType = String(body?.targetType || "all"), targetId = String(body?.targetId || "").trim(); const branch = String(body?.branchScope || "both");
    const startsAt = String(body?.startsAt || ""), expiresAt = String(body?.expiresAt || ""); const maxUses = body?.maxUses === "" || body?.maxUses == null ? null : phase4Int(body.maxUses, 1, 100_000_000); const perCustomer = body?.maxUsesPerCustomer == null || body.maxUsesPerCustomer === "" ? null : phase4Int(body.maxUsesPerCustomer, 1, 1_000_000);
    if (!body || Object.keys(body).some(key => !["code","discountType","amount","minimumOrderIqd","targetType","targetId","branchScope","startsAt","expiresAt","maxUses","maxUsesPerCustomer","combineProductDiscounts","combinePoints","requestId"].includes(key)) || !phase4RequestOk(body.requestId) || !/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(code) || !["percent","fixed"].includes(type) || amount === null || minimum === null || !["all","product","category","customer"].includes(targetType) || (targetType !== "all" && !targetId) || !["shop1","shop2","both"].includes(branch) || !Number.isFinite(Date.parse(startsAt)) || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.parse(startsAt) || (body.maxUses != null && body.maxUses !== "" && maxUses === null) || (body.maxUsesPerCustomer != null && body.maxUsesPerCustomer !== "" && perCustomer === null)) return phase4Error("Enter a valid promotion code, eligibility, dates, and usage limits.");
    const created = phase4Now();
    try { await phase4RunBatch(env, [env.DB.prepare("INSERT INTO owner_promo_codes (id,code,discount_type,amount,minimum_order_iqd,target_type,target_id,branch_scope,starts_at,expires_at,max_uses,max_uses_per_customer,active,combine_product_discounts,combine_points,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)").bind(id, code, type, amount, minimum, targetType, targetId || null, branch, new Date(startsAt).toISOString(), new Date(expiresAt).toISOString(), maxUses, perCustomer, body.combineProductDiscounts === true ? 1 : 0, body.combinePoints === true ? 1 : 0, account.id, created, created), phase4Audit(env, account, "phase4.promo.created", body.requestId, branch === "both" ? null : branch, { promoId: id, code, targetType, targetId: targetId || null })]); }
    catch { return phase4Error("This promotion could not be saved. Check for a duplicate code.", 409); }
    return phase4Json({ ok: true, persisted: true, id, code }, 201);
  }
  if (path.startsWith("promos/") && request.method === "PATCH") {
    if (!isMainOwner) return phase4Error("Only the Main Owner can update promotions.", 403);
    const promoId = decodeURIComponent(path.slice("promos/".length)); const body = await phase4Object(request);
    if (!/^[A-Za-z0-9_-]{8,120}$/.test(promoId) || typeof body?.active !== "boolean" || Object.keys(body).some(key => !["active","requestId"].includes(key)) || !phase4RequestOk(body.requestId)) return phase4Error("Choose a saved promotion and whether it is active.");
    try { const result = await phase4RunBatch(env, [env.DB.prepare("UPDATE owner_promo_codes SET active=?,updated_at=? WHERE id=?").bind(body.active ? 1 : 0, now, promoId), phase4Audit(env, account, "phase4.promo.status_changed", body.requestId, null, { promoId, active: body.active })]); if (!Number(result[0]?.meta?.changes)) return phase4Error("Promotion not found.", 404); }
    catch { return phase4Error("The promotion status could not be saved.", 503); }
    return phase4Json({ ok: true, persisted: true, active: body.active });
  }

  if (path === "customers" && request.method === "GET") {
    if (!await phase4CanCustomerData(env, account, isMainOwner)) return phase4Error("Customer information permission is required.", 403);
    if (account.role === "staff" && !PHASE4_BRANCHES.has(staffBranchId)) return phase4Error("The Main Owner must assign your store before you can continue.", 403);
    const query = String(url.searchParams.get("q") || "").trim().slice(0, 80); const like = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    const branchId = account.role === "staff" ? staffBranchId : "";
    const orderCount = branchId ? "(SELECT COUNT(DISTINCT f.order_id) FROM owner_order_fulfillments f JOIN orders o ON o.id=f.order_id WHERE o.account_id=a.id AND f.branch_id=?)" : "(SELECT COUNT(*) FROM orders o WHERE o.account_id=a.id)";
    const spend = branchId ? "(SELECT COALESCE(SUM(f.total_iqd),0) FROM owner_order_fulfillments f JOIN orders o ON o.id=f.order_id WHERE o.account_id=a.id AND f.branch_id=? AND f.status='delivered' AND upper(COALESCE(json_extract(o.payload,'$.paymentStatus'),''))='PAID')" : "(SELECT COALESCE(SUM(CAST(json_extract(o.payload,'$.total') AS INTEGER)),0) FROM orders o WHERE o.account_id=a.id AND upper(COALESCE(json_extract(o.payload,'$.paymentStatus'),''))='PAID')";
    const visibleOrders = branchId ? "EXISTS (SELECT 1 FROM orders so JOIN owner_order_fulfillments sf ON sf.order_id=so.id WHERE so.account_id=a.id AND sf.branch_id=?)" : "1=1";
    const pointsBalance = isMainOwner ? "(SELECT COALESCE(SUM(CASE WHEN l.event_type='pending' OR (l.event_type='earned' AND l.expires_at IS NOT NULL AND datetime(l.expires_at)<=datetime(?)) THEN 0 ELSE l.points_delta END),0) FROM customer_loyalty_ledger l WHERE l.account_id=a.id)" : "NULL";
    const values = [...(isMainOwner ? [now] : []), ...(branchId ? [branchId, branchId, branchId] : []), query, like, like];
    const rows = await phase4All(env, `SELECT a.id,a.name,a.identifier,a.created_at,${orderCount} AS order_count,${spend} AS spend_iqd,${pointsBalance} AS points_balance
      FROM accounts a WHERE a.role='customer' AND ${visibleOrders} AND (?='' OR a.name LIKE ? ESCAPE '\\' OR a.identifier LIKE ? ESCAPE '\\') ORDER BY a.created_at DESC LIMIT 150`, ...values);
    return phase4Json({ customers: rows.map(row => ({ id: row.id, name: row.name, identifier: row.identifier, createdAt: row.created_at, orderCount: Number(row.order_count), spendIqd: Number(row.spend_iqd), pointsBalance: row.points_balance == null ? null : Math.max(0, Number(row.points_balance)) })) });
  }
  if (path.startsWith("customers/") && request.method === "GET") {
    if (!await phase4CanCustomerData(env, account, isMainOwner)) return phase4Error("Customer information permission is required.", 403);
    if (account.role === "staff" && !PHASE4_BRANCHES.has(staffBranchId)) return phase4Error("The Main Owner must assign your store before you can continue.", 403);
    const customerId = decodeURIComponent(path.slice("customers/".length));
    const customerScope = account.role === "staff" ? " AND EXISTS (SELECT 1 FROM orders so JOIN owner_order_fulfillments sf ON sf.order_id=so.id WHERE so.account_id=a.id AND sf.branch_id=?)" : "";
    const customer = await phase4First(env, `SELECT a.id,a.name,a.identifier,a.created_at FROM accounts a WHERE a.id=? AND a.role='customer'${customerScope}`, customerId, ...(account.role === "staff" ? [staffBranchId] : [])); if (!customer) return phase4Error("Customer not found in your assigned store.", 404);
    const orders = await phase4All(env, "SELECT id,payload,created_at FROM orders WHERE account_id=? ORDER BY created_at DESC LIMIT 100", customerId);
    const visibleOrders = [];
    for (const row of orders) {
      const payload = phase4Parse(row.payload, {});
      if (account.role !== "staff") { visibleOrders.push(payload); continue; }
      const fulfillments = await phase4All(env, "SELECT product_id,variant_qr_id,product_name,image_url,color,size,quantity,unit_price_iqd,original_unit_price_iqd,discount_percent,total_iqd,status FROM owner_order_fulfillments WHERE order_id=? AND branch_id=? AND status<>'cancelled' ORDER BY line_index", row.id, staffBranchId);
      if (!fulfillments.length) continue;
      const items = fulfillments.map(line => ({ productId: line.product_id, qrId: line.variant_qr_id, name: line.product_name, image: line.image_url, color: line.color, size: line.size, qty: Number(line.quantity), price: Number(line.unit_price_iqd), originalPrice: Number(line.original_unit_price_iqd), discount: Number(line.discount_percent), fulfillmentStatus: line.status }));
      const subtotal = fulfillments.reduce((sum, line) => sum + Number(line.total_iqd), 0);
      visibleOrders.push({ id: payload.id || row.id, date: payload.date, createdAt: payload.createdAt || row.created_at, status: payload.status, items, subtotal, total: subtotal, paymentMethod: payload.paymentMethod, paymentStatus: payload.paymentStatus, branchId: staffBranchId });
    }
    const loyalty = isMainOwner ? await phase4LoyaltySummary(env, customerId) : null;
    return phase4Json({ customer: { id: customer.id, name: customer.name, identifier: customer.identifier, createdAt: customer.created_at, pointsBalance: loyalty?.balance ?? null, pointsHistory: loyalty?.history || [], orders: visibleOrders, orderCount: visibleOrders.length, spendIqd: visibleOrders.reduce((sum, order) => sum + (String(order.paymentStatus || "").toUpperCase() === "PAID" ? Number(order.total) || 0 : 0), 0) } });
  }
  if (path.startsWith("customers/") && request.method === "PATCH") {
    if (!isMainOwner) return phase4Error("Only the Main Owner can edit customer account details.", 403);
    const customerId = decodeURIComponent(path.slice("customers/".length)); const body = await phase4Object(request); const name = String(body?.name || "").trim().slice(0, 80); const identifier = String(body?.identifier || "").trim().slice(0, 160);
    if (!/^[A-Za-z0-9_-]{8,120}$/.test(customerId) || !name || !identifier || Object.keys(body).some(key => !["name","identifier","requestId"].includes(key)) || !phase4RequestOk(body.requestId)) return phase4Error("Enter a customer name and account identifier.");
    try { const result = await phase4RunBatch(env, [env.DB.prepare("UPDATE accounts SET name=?,identifier=? WHERE id=? AND role='customer'").bind(name, identifier, customerId), phase4Audit(env, account, "phase4.customer.profile_changed", body.requestId, null, { customerId })]); if (!Number(result[0]?.meta?.changes)) return phase4Error("Customer not found.", 404); }
    catch { return phase4Error("The customer profile could not be saved. Check for a duplicate identifier.", 409); }
    return phase4Json({ ok: true, persisted: true });
  }

  if (path === "notifications" && request.method === "GET") {
    if (account.role === "staff" && !account.permissions?.includes("notifications")) return phase4Error("Notification permission is required.", 403);
    const branch = phase4Branch(url, account, staffBranchId); if (branch.error) return branch.error;
    const scope = account.role === "staff" ? branch.branchId : branch.branchId || "all";
    const prefs = await phase4All(env, "SELECT event_type,enabled FROM owner_phase4_notification_preferences WHERE actor_id=? AND branch_id IN (?, 'all') ORDER BY event_type", account.id, scope);
    const enabled = new Map(prefs.map(row => [row.event_type, !!row.enabled]));
    const alerts = [];
    if (await phase4CanOrders(env, account, isMainOwner)) {
      const orderScope = branch.branchId ? "WHERE f.branch_id=?" : "";
      const rows = await phase4All(env, `SELECT DISTINCT o.id,o.payload,o.created_at,f.branch_id FROM orders o LEFT JOIN owner_order_fulfillments f ON f.order_id=o.id ${orderScope} ORDER BY o.created_at DESC LIMIT 80`, ...(branch.branchId ? [branch.branchId] : []));
      for (const row of rows) { const order = phase4Parse(row.payload, {}), status = String(order.status || "").trim().toLowerCase(); if (["delivered","completed","complete","cancelled","canceled","rejected","تم التسليم","مكتمل","ملغي","ملغى"].includes(status)) continue; alerts.push({ id: `order:${row.id}:${row.branch_id || "unassigned"}`, type: "new_order", branchId: row.branch_id || null, title: "New online order", detail: String(order.id || row.id), createdAt: row.created_at }); }
    }
    if (await phase4CanInventory(env, account, isMainOwner)) {
      const filter = branch.branchId ? "WHERE i.branch_id=? AND" : "WHERE"; const rows = await phase4All(env, `SELECT i.product_id,i.branch_id,i.variant_qr_id,i.quantity,t.low_stock_threshold,i.updated_at FROM product_branch_inventory i LEFT JOIN owner_branch_thresholds t ON t.branch_id=i.branch_id ${filter} i.inventory_status='confirmed' AND i.quantity IS NOT NULL AND i.quantity<=COALESCE(t.low_stock_threshold,5) ORDER BY i.updated_at DESC LIMIT 80`, ...(branch.branchId ? [branch.branchId] : []));
      for (const row of rows) alerts.push({ id: `stock:${row.product_id}:${row.variant_qr_id}:${row.branch_id}`, type: Number(row.quantity) === 0 ? "out_of_stock" : "low_stock", branchId: row.branch_id, title: Number(row.quantity) === 0 ? "Out of stock" : "Low stock", detail: `${row.product_id} · ${phase4BranchName(row.branch_id)}`, createdAt: row.updated_at });
    }
    if (await phase4CanSales(env, account, isMainOwner)) {
      const sales = branch.branchId ? await phase4All(env, "SELECT id,branch_id,product_name,quantity,total_iqd,sales_channel,created_at FROM owner_branch_sales WHERE branch_id=? ORDER BY created_at DESC LIMIT 40", branch.branchId) : await phase4All(env, "SELECT id,branch_id,product_name,quantity,total_iqd,sales_channel,created_at FROM owner_branch_sales ORDER BY created_at DESC LIMIT 40");
      for (const sale of sales) alerts.push({ id: `sale:${sale.id}`, type: "sales", branchId: sale.branch_id, title: sale.sales_channel === "qr" ? "In-store sale" : "Online sale", detail: `${sale.product_name} × ${Number(sale.quantity)} · ${Number(sale.total_iqd)} IQD`, createdAt: sale.created_at });
    }
    if (account.role === "owner") {
      const logs = await phase4All(env, `SELECT id,action,branch_id,details_json,created_at FROM owner_activity_log WHERE action LIKE 'branch_inventory.transfer%' OR action LIKE 'phase3.%' ORDER BY created_at DESC LIMIT 50`);
      for (const row of logs) if (!branch.branchId || row.branch_id === branch.branchId) alerts.push({ id: `activity:${row.id}`, type: String(row.action).includes("transfer") ? "stock_transfer" : "employee_activity", branchId: row.branch_id, title: String(row.action).includes("transfer") ? "Stock transfer" : "Employee activity", detail: row.action, createdAt: row.created_at });
    } else if (account.role === "staff") {
      const logs = await phase4All(env, "SELECT id,action,branch_id,created_at FROM owner_activity_log WHERE branch_id=? ORDER BY created_at DESC LIMIT 40", branch.branchId);
      for (const row of logs) alerts.push({ id: `activity:${row.id}`, type: String(row.action).includes("transfer") ? "stock_transfer" : "employee_activity", branchId: row.branch_id, title: String(row.action).includes("transfer") ? "Stock transfer" : "Employee activity", detail: row.action, createdAt: row.created_at });
    }
    const soon = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(), recently = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const promos = await phase4All(env, "SELECT id,code,expires_at,branch_scope FROM owner_promo_codes WHERE active=1 AND expires_at>? AND expires_at<=? ORDER BY expires_at LIMIT 50", now, soon);
    for (const promo of promos) if (!branch.branchId || promo.branch_scope === "both" || promo.branch_scope === branch.branchId) alerts.push({ id: `promo:${promo.id}`, type: "discount_expiring", branchId: promo.branch_scope === "both" ? null : promo.branch_scope, title: "Promotion expiring soon", detail: promo.code, createdAt: promo.expires_at });
    const expiredPromos = await phase4All(env, "SELECT id,code,expires_at,branch_scope FROM owner_promo_codes WHERE active=1 AND expires_at>? AND expires_at<=? ORDER BY expires_at DESC LIMIT 50", recently, now);
    for (const promo of expiredPromos) if (!branch.branchId || promo.branch_scope === "both" || promo.branch_scope === branch.branchId) alerts.push({ id: `promo-expired:${promo.id}`, type: "discount_expired", branchId: promo.branch_scope === "both" ? null : promo.branch_scope, title: "Promotion expired", detail: promo.code, createdAt: promo.expires_at });
    const catalog = await phase4Catalog(env);
    for (const product of catalog || []) {
      if (product?.published === false || product?.deleted === true || product?.discountTimerEnabled !== true || Number(product.discount ?? product.discountPercent) <= 0) continue;
      const assignment = String(product.storeAvailability || ""); if (branch.branchId && assignment !== "both" && assignment !== branch.branchId) continue;
      const endAt = Date.parse(String(product.discountEndsAt || "")); if (!Number.isFinite(endAt)) continue;
      const price = await phase4ProductPrice(product, priceDetails);
      if (endAt > Date.now() && endAt <= Date.now() + 48 * 60 * 60 * 1000 && Number(price?.discountPercent) > 0) alerts.push({ id: `product-discount:${product.id}:${endAt}`, type: "discount_expiring", branchId: assignment === "both" ? null : assignment, title: "Product discount expiring", detail: String(product.name || product.names?.en || product.id), createdAt: new Date(endAt).toISOString() });
      else if (endAt <= Date.now() && endAt > Date.now() - 48 * 60 * 60 * 1000) alerts.push({ id: `product-discount-expired:${product.id}:${endAt}`, type: "discount_expired", branchId: assignment === "both" ? null : assignment, title: "Product discount expired", detail: String(product.name || product.names?.en || product.id), createdAt: new Date(endAt).toISOString() });
    }
    const filtered = alerts.filter(alert => enabled.get(alert.type) !== false).sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,100);
    return phase4Json({ preferences: Object.fromEntries(enabled), alerts: filtered });
  }
  if (path === "notifications" && request.method === "PUT") {
    if (account.role === "staff" && !account.permissions?.includes("notifications")) return phase4Error("Notification permission is required.", 403);
    const body = await phase4Object(request); const events = ["new_order","sales","low_stock","out_of_stock","employee_activity","stock_transfer","discount_expiring","discount_expired","exchange"];
    const branch = phase4Branch(url, account, staffBranchId, body?.branchId || ""); if (branch.error) return branch.error;
    const target = account.role === "staff" ? branch.branchId : branch.branchId || "all";
    if (!body || !Array.isArray(body.preferences) || body.preferences.length > events.length || body.preferences.some(item => !events.includes(item?.eventType) || typeof item.enabled !== "boolean") || Object.keys(body).some(key => !["branchId","preferences","requestId"].includes(key)) || !phase4RequestOk(body.requestId)) return phase4Error("Choose valid notification preferences.");
    try { await phase4RunBatch(env, [...body.preferences.map(item => env.DB.prepare("INSERT INTO owner_phase4_notification_preferences (actor_id,branch_id,event_type,enabled,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(actor_id,branch_id,event_type) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at").bind(account.id, target, item.eventType, item.enabled ? 1 : 0, now)), phase4Audit(env, account, "phase4.notifications.preferences_changed", body.requestId, target === "all" ? null : target, { count: body.preferences.length })]); }
    catch { return phase4Error("Notification preferences could not be saved.", 503); }
    return phase4Json({ ok: true, persisted: true });
  }

  if (path === "couriers" && request.method === "GET") {
    if (!await phase4CanOrders(env, account, isMainOwner)) return phase4Error("Order permission is required.", 403);
    const branch = phase4Branch(url, account, staffBranchId); if (branch.error) return branch.error;
    const rows = branch.branchId ? await phase4All(env, "SELECT id,branch_id,name,phone,active,created_at FROM owner_couriers WHERE branch_id=? ORDER BY active DESC,name", branch.branchId) : await phase4All(env, "SELECT id,branch_id,name,phone,active,created_at FROM owner_couriers ORDER BY branch_id,active DESC,name");
    const assignments = branch.branchId ? await phase4All(env, "SELECT f.id AS fulfillment_id,f.order_id,f.branch_id,f.product_name,f.quantity,f.status,fc.courier_id,c.name AS courier_name FROM owner_order_fulfillments f LEFT JOIN owner_fulfillment_couriers fc ON fc.fulfillment_id=f.id LEFT JOIN owner_couriers c ON c.id=fc.courier_id WHERE f.branch_id=? AND f.status IN ('reserved','processing','shipped') ORDER BY f.created_at DESC LIMIT 100", branch.branchId) : await phase4All(env, "SELECT f.id AS fulfillment_id,f.order_id,f.branch_id,f.product_name,f.quantity,f.status,fc.courier_id,c.name AS courier_name FROM owner_order_fulfillments f LEFT JOIN owner_fulfillment_couriers fc ON fc.fulfillment_id=f.id LEFT JOIN owner_couriers c ON c.id=fc.courier_id WHERE f.status IN ('reserved','processing','shipped') ORDER BY f.created_at DESC LIMIT 100");
    return phase4Json({ couriers: rows.map(row => ({ id: row.id, branchId: row.branch_id, name: row.name, phone: row.phone, active: !!row.active, createdAt: row.created_at })), assignments: assignments.map(row => ({ fulfillmentId: row.fulfillment_id, orderId: row.order_id, branchId: row.branch_id, productName: row.product_name, quantity: Number(row.quantity), status: row.status, courierId: row.courier_id || "", courierName: row.courier_name || "" })) });
  }
  if (path === "couriers" && request.method === "POST") {
    if (!isMainOwner) return phase4Error("Only the Main Owner can manage couriers.", 403);
    const body = await phase4Object(request); const branchId = String(body?.branchId || ""); const name = String(body?.name || "").trim(); const phone = String(body?.phone || "").trim();
    if (!body || !PHASE4_BRANCHES.has(branchId) || !name || name.length > 120 || phone.length > 60 || Object.keys(body).some(key => !["branchId","name","phone","requestId"].includes(key)) || !phase4RequestOk(body.requestId)) return phase4Error("Enter a courier name, contact, and store.");
    const id = phase4Id(); try { await phase4RunBatch(env, [env.DB.prepare("INSERT INTO owner_couriers (id,branch_id,name,phone,active,created_by,created_at,updated_at) VALUES (?,?,?,?,1,?,?,?)").bind(id, branchId, name, phone, account.id, now, now), phase4Audit(env, account, "phase4.courier.created", body.requestId, branchId, { courierId: id })]); }
    catch { return phase4Error("The courier could not be saved. Check for a duplicate name in this store.", 409); }
    return phase4Json({ ok: true, persisted: true, courierId: id }, 201);
  }
  if (/^couriers\/[^/]+$/.test(path) && request.method === "PATCH") {
    if (!isMainOwner) return phase4Error("Only the Main Owner can edit couriers.", 403);
    const courierId = decodeURIComponent(path.slice("couriers/".length)); const body = await phase4Object(request);
    if (!body || !phase4RequestOk(body.requestId) || Object.keys(body).some(key => !["name","phone","active","requestId"].includes(key)) || (body.active != null && typeof body.active !== "boolean")) return phase4Error("Choose valid courier details.");
    const existing = await phase4First(env, "SELECT id,branch_id,name,phone,active FROM owner_couriers WHERE id=?", courierId); if (!existing) return phase4Error("Courier not found.", 404);
    const name = body.name == null ? existing.name : String(body.name).trim(), phone = body.phone == null ? existing.phone : String(body.phone).trim(), active = body.active == null ? !!existing.active : body.active;
    if (!name || name.length > 120 || phone.length > 60) return phase4Error("Enter a valid courier name and phone number.");
    if (!active && existing.active) { const assigned = await phase4First(env, "SELECT COUNT(*) AS count FROM owner_fulfillment_couriers fc JOIN owner_order_fulfillments f ON f.id=fc.fulfillment_id WHERE fc.courier_id=? AND f.status IN ('reserved','processing','shipped')", courierId); if (Number(assigned?.count || 0) > 0) return phase4Error("Reassign this courier's active deliveries before deactivating the account.", 409); }
    try { await phase4RunBatch(env, [env.DB.prepare("UPDATE owner_couriers SET name=?,phone=?,active=?,updated_at=? WHERE id=?").bind(name, phone, active ? 1 : 0, now, courierId), phase4Audit(env, account, "phase4.courier.updated", body.requestId, existing.branch_id, { courierId, active })]); }
    catch { return phase4Error("Courier details could not be saved. Check for a duplicate name in this store.", 409); }
    return phase4Json({ ok: true, persisted: true, courierId, active });
  }
  if (path === "couriers/assign" && request.method === "POST") {
    if (!await phase4CanOrders(env, account, isMainOwner)) return phase4Error("Order permission is required.", 403);
    const body = await phase4Object(request); const fulfillmentId = String(body?.fulfillmentId || ""), courierId = String(body?.courierId || "");
    if (!/^[A-Za-z0-9_-]{8,120}$/.test(fulfillmentId) || (courierId && !/^[A-Za-z0-9_-]{8,120}$/.test(courierId)) || !phase4RequestOk(body?.requestId) || Object.keys(body).some(key => !["fulfillmentId","courierId","requestId"].includes(key))) return phase4Error("Choose a saved fulfillment and courier.");
    const fulfillment = await phase4First(env, "SELECT id,branch_id,status FROM owner_order_fulfillments WHERE id=?", fulfillmentId); if (!fulfillment || ["cancelled","delivered"].includes(fulfillment.status)) return phase4Error("An active fulfillment is required.", 409);
    if (account.role === "staff" && fulfillment.branch_id !== staffBranchId) return phase4Error("You can only assign delivery in your assigned store.", 403);
    const prior = await phase4First(env, "SELECT id,branch_id FROM owner_activity_log WHERE request_id=?", body.requestId);
    if (prior) return prior.branch_id === fulfillment.branch_id ? phase4Json({ ok: true, duplicate: true, fulfillmentId, branchId: fulfillment.branch_id }) : phase4Error("Request reference was already used.", 409);
    if (!courierId) {
      try { await phase4RunBatch(env, [env.DB.prepare("DELETE FROM owner_fulfillment_couriers WHERE fulfillment_id=? AND branch_id=?").bind(fulfillmentId, fulfillment.branch_id), phase4Audit(env, account, "phase4.courier.unassigned", body.requestId, fulfillment.branch_id, { fulfillmentId })]); }
      catch { return phase4Error("The courier assignment could not be removed.", 409); }
      return phase4Json({ ok: true, persisted: true, fulfillmentId, branchId: fulfillment.branch_id, unassigned: true });
    }
    const courier = await phase4First(env, "SELECT id FROM owner_couriers WHERE id=? AND branch_id=? AND active=1", courierId, fulfillment.branch_id); if (!courier) return phase4Error("Choose an active courier assigned to this store.", 409);
    try { await phase4RunBatch(env, [env.DB.prepare("INSERT INTO owner_fulfillment_couriers (fulfillment_id,branch_id,courier_id,assigned_by,request_id,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(fulfillment_id) DO UPDATE SET courier_id=excluded.courier_id,assigned_by=excluded.assigned_by,request_id=excluded.request_id,updated_at=excluded.updated_at").bind(fulfillmentId, fulfillment.branch_id, courierId, account.id, body.requestId, now), phase4Audit(env, account, "phase4.courier.assigned", body.requestId, fulfillment.branch_id, { fulfillmentId, courierId })]); }
    catch { return phase4Error("The courier assignment could not be saved.", 409); }
    return phase4Json({ ok: true, persisted: true });
  }

  if (path === "exchanges" && request.method === "GET") {
    if (!isMainOwner && !await phase4CanOrders(env, account, false)) return phase4Error("Order permission is required.", 403);
    const config = await phase4First(env, "SELECT exchange_enabled,exchange_period_days FROM owner_phase4_settings WHERE singleton=1");
    if (!config?.exchange_enabled) return phase4Json({ enabled: false, exchanges: [] });
    const branch = phase4Branch(url, account, staffBranchId); if (branch.error) return branch.error;
    const rows = branch.branchId ? await phase4All(env, "SELECT id,order_id,branch_id,source_product_id,source_variant_qr_id,source_quantity,replacement_product_id,replacement_variant_qr_id,replacement_quantity,price_difference_iqd,price_difference_payment_method,created_at FROM owner_exchanges WHERE branch_id=? ORDER BY created_at DESC LIMIT 150", branch.branchId) : await phase4All(env, "SELECT id,order_id,branch_id,source_product_id,source_variant_qr_id,source_quantity,replacement_product_id,replacement_variant_qr_id,replacement_quantity,price_difference_iqd,price_difference_payment_method,created_at FROM owner_exchanges ORDER BY created_at DESC LIMIT 150");
    return phase4Json({ enabled: true, exchanges: rows.map(row => ({ id: row.id, orderId: row.order_id, branchId: row.branch_id, sourceProductId: row.source_product_id, sourceQrId: row.source_variant_qr_id, sourceQuantity: Number(row.source_quantity), replacementProductId: row.replacement_product_id, replacementQrId: row.replacement_variant_qr_id, replacementQuantity: Number(row.replacement_quantity), priceDifferenceIqd: Number(row.price_difference_iqd), priceDifferencePaymentMethod: row.price_difference_payment_method, createdAt: row.created_at })) });
  }
  if (path === "exchanges" && request.method === "POST") {
    if (!await phase4CanOrders(env, account, isMainOwner) || !await phase4CanInventory(env, account, isMainOwner)) return phase4Error("Order and inventory permissions are required.", 403);
    const config = await phase4First(env, "SELECT exchange_enabled,exchange_period_days FROM owner_phase4_settings WHERE singleton=1");
    if (!config?.exchange_enabled || !config.exchange_period_days) return phase4Error("The exchange system is disabled by the Main Owner.", 403);
    const body = await phase4Object(request); const idempotency = body?.requestId; const orderId = String(body?.orderId || ""), fulfillmentId = String(body?.fulfillmentId || ""), branchId = String(body?.branchId || "");
    const sourceProductId = String(body?.sourceProductId || ""), sourceQrId = String(body?.sourceQrId || "").toLowerCase(), replacementProductId = String(body?.replacementProductId || ""), replacementQrId = String(body?.replacementQrId || "").toLowerCase();
    const sourceQuantity = phase4Int(body?.sourceQuantity, 1, 1000000), replacementQuantity = phase4Int(body?.replacementQuantity, 1, 1000000), priceDifferencePaymentMethod = String(body?.priceDifferencePaymentMethod || "not_required");
    if (!body || !phase4RequestOk(idempotency) || !PHASE4_BRANCHES.has(branchId) || !orderId || !fulfillmentId || !sourceProductId || !replacementProductId || !/^[0-9a-f-]{36}$/.test(sourceQrId) || !/^[0-9a-f-]{36}$/.test(replacementQrId) || sourceQuantity === null || replacementQuantity === null || !["not_required","cash","visa","fib","bank_transfer"].includes(priceDifferencePaymentMethod) || (sourceProductId === replacementProductId && sourceQrId === replacementQrId) || Object.keys(body).some(key => !["orderId","fulfillmentId","branchId","sourceProductId","sourceQrId","sourceQuantity","replacementProductId","replacementQrId","replacementQuantity","priceDifferencePaymentMethod","requestId"].includes(key))) return phase4Error("Enter existing order variants, quantities, and store details.");
    if (account.role === "staff" && branchId !== staffBranchId) return phase4Error("You can only process exchanges in your assigned store.", 403);
    const prior = await phase4First(env, "SELECT id,branch_id FROM owner_exchanges WHERE request_id=?", idempotency); if (prior) return prior.branch_id === branchId ? phase4Json({ ok: true, duplicate: true, exchangeId: prior.id }) : phase4Error("Request reference was already used.", 409);
    const fulfillment = await phase4First(env, "SELECT * FROM owner_order_fulfillments WHERE id=? AND order_id=? AND branch_id=? AND status='delivered'", fulfillmentId, orderId, branchId); if (!fulfillment) return phase4Error("A delivered order fulfillment in this store is required.", 409);
    if (String(fulfillment.product_id) !== sourceProductId || String(fulfillment.variant_qr_id).toLowerCase() !== sourceQrId) return phase4Error("The returned variant must match the delivered order item in this store.", 409);
    const orderRow = await phase4First(env, "SELECT account_id,created_at FROM orders WHERE id=?", orderId); if (!orderRow) return phase4Error("The saved customer order was not found.", 404);
    const deliveredDate = fulfillment.delivered_at || fulfillment.updated_at;
    if (!Number.isFinite(Date.parse(deliveredDate)) || Date.parse(deliveredDate) + Number(config.exchange_period_days) * 86400000 < Date.now()) return phase4Error("The configured exchange period has expired.", 409);
    const already = await phase4First(env, "SELECT COALESCE(SUM(source_quantity),0) AS quantity FROM owner_exchanges WHERE fulfillment_id=? AND source_product_id=? AND source_variant_qr_id=?", fulfillmentId, sourceProductId, sourceQrId);
    if (Number(already?.quantity || 0) + sourceQuantity > Number(fulfillment.quantity)) return phase4Error("The requested quantity exceeds the unexchanged delivered items.", 409);
    const catalog = await phase4Catalog(env); if (!catalog) return phase4Error("The shared product catalog is unavailable.", 503);
    const sourceProduct = catalog.find(product => String(product.id) === sourceProductId), replacementProduct = catalog.find(product => String(product.id) === replacementProductId);
    const sourceVariant = sourceProduct?.variants?.find(variant => String(variant.qrId || "").toLowerCase() === sourceQrId), replacementVariant = replacementProduct?.variants?.find(variant => String(variant.qrId || "").toLowerCase() === replacementQrId);
    if (!sourceVariant || !replacementVariant || replacementProduct.published === false || replacementProduct.deleted === true || ![branchId,"both"].includes(String(replacementProduct.storeAvailability || ""))) return phase4Error("Use saved catalog variants available in this store.", 409);
    const sourceStock = await phase4First(env, "SELECT quantity,inventory_status FROM product_branch_inventory WHERE product_id=? AND variant_qr_id=? AND branch_id=?", sourceProductId, sourceQrId, branchId);
    const replacementStock = await phase4First(env, "SELECT quantity,inventory_status FROM product_branch_inventory WHERE product_id=? AND variant_qr_id=? AND branch_id=?", replacementProductId, replacementQrId, branchId);
    if (sourceStock?.inventory_status !== "confirmed" || sourceStock.quantity == null || replacementStock?.inventory_status !== "confirmed" || replacementStock.quantity == null) return phase4Error("Both variant quantities must be confirmed by the store before an exchange.", 409);
    if (Number(replacementStock.quantity) < replacementQuantity) return phase4Error("The replacement quantity is not available.", 409);
    const replacementPrice = await phase4ProductPrice(replacementProduct, priceDetails);
    if (!replacementPrice) return phase4Error("The replacement product price could not be verified.", 409);
    const paidSourcePrice = Number(fulfillment.unit_price_iqd);
    if (!Number.isSafeInteger(paidSourcePrice) || paidSourcePrice < 0) return phase4Error("The original order item price could not be verified.", 409);
    const priceDifference = replacementPrice.finalPrice * replacementQuantity - paidSourcePrice * sourceQuantity;
    if (priceDifference < 0) return phase4Error("This exchange requires a customer refund and cannot be completed as an exchange.", 409);
    if (!Number.isSafeInteger(priceDifference) || priceDifference > 1_000_000_000_000 || (priceDifference === 0 && priceDifferencePaymentMethod !== "not_required") || (priceDifference > 0 && priceDifferencePaymentMethod === "not_required")) return phase4Error("Record the actual payment method for a positive exchange price difference.", 409);
    const exchangeId = phase4Id();
    try { await phase4RunBatch(env, [env.DB.prepare("INSERT INTO owner_exchanges (id,order_id,fulfillment_id,account_id,branch_id,source_product_id,source_variant_qr_id,source_quantity,replacement_product_id,replacement_variant_qr_id,replacement_quantity,source_inventory_before,replacement_inventory_before,price_difference_iqd,price_difference_payment_method,request_id,actor_id,actor_role,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(exchangeId, orderId, fulfillmentId, orderRow.account_id, branchId, sourceProductId, sourceQrId, sourceQuantity, replacementProductId, replacementQrId, replacementQuantity, Number(sourceStock.quantity), Number(replacementStock.quantity), priceDifference, priceDifferencePaymentMethod, idempotency, account.id, account.role === "owner" ? "owner" : "employee", now)]); }
    catch { return phase4Error("The exchange was not recorded. Inventory may have changed; refresh and retry.", 409); }
    return phase4Json({ ok: true, persisted: true, exchangeId, priceDifferenceIqd: priceDifference, priceDifferencePaymentMethod });
  }

  if (path === "couriers/assignment" && request.method === "GET") return phase4Error("Use the Orders fulfillment view to read courier assignments.", 404);
  return phase4Error("Phase 4 route not found.", 404);
}

export async function handleCustomerPhase4({ request, env, account, route, priceDetails }) {
  if (!account) return phase4Error("Sign in to continue.", 401);
  if (account.role !== "customer") return phase4Error("Customer access is required.", 403);
  if (request.method === "GET" && route === "phase4/rewards") return phase4Json(await phase4LoyaltySummary(env, account.id));
  if (request.method === "POST" && route === "phase4/quote") {
    const body = await phase4Object(request); const items = body?.items;
    if (!body || !Array.isArray(items) || items.length > 100 || Object.keys(body).some(key => !["items","promoCode","loyaltyRedemptionPoints"].includes(key))) return phase4Error("Checkout items are invalid.");
    const catalog = await phase4Catalog(env); if (!catalog) return phase4Error("The shared catalog is unavailable.", 503);
    const settings = await phase4First(env, "SELECT * FROM owner_phase4_settings WHERE singleton=1");
    const normalized = []; let subtotal = 0;
    for (const item of items) {
      const qty = phase4Int(item?.qty, 1, 99); const product = catalog.find(row => String(row.id) === String(item?.productId));
      if (!qty || !product || product.published === false || product.deleted === true) return phase4Error("A selected product is no longer available.", 409);
      const priced = await phase4ProductPrice(product, priceDetails); if (!priced || !Number.isSafeInteger(priced.finalPrice * qty)) return phase4Error("A saved product price could not be verified.", 409);
      const lineTotal = priced.finalPrice * qty; subtotal += lineTotal; normalized.push({ productId: String(product.id), qty, category: String(product.category || ""), branch: String(product.storeAvailability || "") });
    }
    if (!Number.isSafeInteger(subtotal)) return phase4Error("The checkout total is outside the supported range.", 409);
    const rewards = await phase4LoyaltySummary(env, account.id);
    const requestedPoints = body.loyaltyRedemptionPoints == null || body.loyaltyRedemptionPoints === "" ? 0 : phase4Int(body.loyaltyRedemptionPoints, 0, rewards.balance);
    if (requestedPoints === null) return phase4Error("The requested points exceed this account's available balance.", 409);
    let terms;
    try { terms = await phase4CustomerQuote({ env, accountId: account.id, items: normalized, catalog, priceDetails, subtotal, promoCode: String(body.promoCode || ""), requestedPoints }); }
    catch (error) { return phase4Error(error.message, error.status || 409); }
    return phase4Json({ subtotalIqd: subtotal, promo: terms.promo, loyalty: { enabled: rewards.enabled, balance: rewards.balance, requestedPoints, pointValueIqd: terms.loyaltyDiscountIqd, maximumPoints: rewards.enabled ? rewards.balance : 0 }, itemsAfterDiscountsIqd: subtotal - terms.promoDiscountIqd - terms.loyaltyDiscountIqd, promotionSettings: { combineProductDiscounts: !!settings?.combine_product_discounts, combinePromotions: !!settings?.combine_promotions, combinePoints: !!settings?.combine_points } });
  }
  return phase4Error("Phase 4 customer route not found.", 404);
}
