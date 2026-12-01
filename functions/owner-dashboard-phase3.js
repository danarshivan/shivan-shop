const PHASE3_PERMISSIONS = Object.freeze(["orders", "sales", "reports", "expenses", "cash_register", "suppliers", "purchases", "invoices", "performance"]);
const BRANCHES = new Set(["shop1", "shop2"]);
const PAYMENT_METHODS = new Set(["cash", "visa", "fib", "bank_transfer", "not_recorded"]);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" } });
const error = (message, status = 400) => json({ error: message }, status);
const uid = () => crypto.randomUUID();
const stamp = () => new Date().toISOString();
const safeInt = (value, min = 0, max = 1_000_000_000_000) => Number.isSafeInteger(Number(value)) && Number(value) >= min && Number(value) <= max ? Number(value) : null;
const parseObject = async request => { const value = await request.json().catch(() => null); return value && typeof value === "object" && !Array.isArray(value) ? value : null; };
const parseJson = (value, fallback = {}) => { try { const result = JSON.parse(String(value || "")); return result && typeof result === "object" ? result : fallback; } catch { return fallback; } };
const idOk = value => /^[A-Za-z0-9_-]{8,120}$/.test(String(value || ""));
const requestOk = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
const qrOk = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
const branchName = id => id === "shop1" ? "Shivan Shop 1" : id === "shop2" ? "Shivan Shop 2" : "";
const dbFirst = async (env, sql, ...values) => env.DB.prepare(sql).bind(...values).first();
const dbAll = async (env, sql, ...values) => (await env.DB.prepare(sql).bind(...values).all()).results || [];
const runBatch = async (env, statements) => env.DB.batch(statements);

async function phase3Allowed(env, account, permission, mainOwner) {
  if (mainOwner) return true;
  if (permission === "inventory") return account?.role === "staff" && !!await dbFirst(env, "SELECT 1 AS allowed FROM staff_account_permissions WHERE staff_id=? AND permission='inventory'", account.id);
  if (account?.role !== "staff" || !PHASE3_PERMISSIONS.includes(permission)) return false;
  return !!await dbFirst(env, "SELECT 1 AS allowed FROM staff_phase3_permissions WHERE staff_id=? AND permission=?", account.id, permission);
}
async function canViewCustomerInformation(env, account, mainOwner) {
  return mainOwner || account?.role === "staff" && !!await dbFirst(env, "SELECT 1 AS allowed FROM staff_account_permissions WHERE staff_id=? AND permission='customer_information'", account.id);
}

function phase3Branch(url, account, assignedBranchId, required = true, bodyBranch = "") {
  const requested = String(bodyBranch || url.searchParams.get("branchId") || "");
  if (account.role === "staff") {
    if (!BRANCHES.has(assignedBranchId)) return { response: error("The Main Owner must assign your store before you can continue.", 403) };
    if (requested && requested !== assignedBranchId) return { response: error("You can only access your assigned store.", 403) };
    return { branchId: assignedBranchId };
  }
  if (!requested && !required) return { branchId: "" };
  return BRANCHES.has(requested) ? { branchId: requested } : { response: error("Choose Shivan Shop 1 or Shivan Shop 2.", 400) };
}

async function requirePermission(env, account, mainOwner, key) {
  return await phase3Allowed(env, account, key, mainOwner) ? null : error(`The ${key.replaceAll("_", " ")} permission is required.`, 403);
}

function audit(env, account, { requestId, action, branchId = null, productId = null, qrId = null, delta = null, details = {} }) {
  return env.DB.prepare("INSERT INTO owner_activity_log (id,request_id,actor_id,actor_role,action,branch_id,product_id,variant_qr_id,quantity_delta,details_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .bind(uid(), requestId, account.id, account.role === "owner" ? "owner" : "employee", action, branchId, productId, qrId, delta, JSON.stringify(details), stamp());
}

function accountRole(actor, mainOwner) { return mainOwner ? "owner" : "employee"; }

async function catalogVariant(env, productId, qrId) {
  const saved = await dbFirst(env, "SELECT value FROM shop_state WHERE key='shivan_shop_products'");
  const products = parseJson(saved?.value, []);
  if (!Array.isArray(products)) return null;
  for (const product of products) {
    if (String(product?.id) !== productId) continue;
    const variant = (Array.isArray(product.variants) ? product.variants : []).find(item => String(item.qrId || "").toLowerCase() === qrId.toLowerCase());
    if (variant) return { product, variant };
  }
  return null;
}

function published(product) { return product && product.published !== false && product.hidden !== true && product.deleted !== true; }
function belongs(product, branchId) { return product?.storeAvailability === "both" || product?.storeAvailability === branchId; }
function lineSnapshot(line) {
  const qty = safeInt(line?.qty ?? line?.quantity, 1, 1_000_000);
  const price = safeInt(line?.price ?? line?.unitPrice, 0);
  const original = safeInt(line?.originalPrice ?? line?.price ?? line?.unitPrice, 0);
  const discount = safeInt(line?.discount ?? line?.discountPercent ?? 0, 0, 99);
  const qrId = String(line?.qrId || line?.variantQrId || line?.variant?.qrId || "").toLowerCase();
  if (!qty || price === null || original === null || discount === null || !qrOk(qrId)) return null;
  return { qty, price, original, discount, qrId, size: String(line?.size || "").slice(0, 80), color: String(line?.colorName || line?.color || "").slice(0, 120), name: String(line?.productName || line?.name || "").slice(0, 160), image: String(line?.image || line?.imageUrl || "").slice(0, 500) };
}

async function resolveCost(env, branchId, productId, qrId, quantity) {
  const lots = await dbAll(env, "SELECT id,remaining_quantity,unit_cost_iqd FROM owner_inventory_cost_lots WHERE branch_id=? AND product_id=? AND variant_qr_id=? AND remaining_quantity>0 ORDER BY created_at,id", branchId, productId, qrId);
  let remaining = quantity, total = 0, knownQuantity = 0;
  const allocation = [];
  for (const lot of lots) {
    if (!remaining) break;
    const take = Math.min(remaining, Number(lot.remaining_quantity) || 0);
    if (!take) continue;
    const amount = take * Number(lot.unit_cost_iqd);
    if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(total + amount)) throw new Error("Recorded purchase cost is outside the supported range.");
    total += amount; knownQuantity += take; remaining -= take;
    allocation.push({ lotId: lot.id, quantity: take });
  }
  return { cost: total, knownQuantity, unknownQuantity: remaining, allocation };
}

async function branchStock(env, productId, qrId, branchId) {
  return dbFirst(env, "SELECT quantity,inventory_status,updated_at FROM product_branch_inventory WHERE product_id=? AND variant_qr_id=? AND branch_id=?", productId, qrId, branchId);
}

function reportBounds(url) {
  const period = ["day", "week", "month", "year"].includes(url.searchParams.get("period")) ? url.searchParams.get("period") : "month";
  const end = new Date(); let start = new Date(end);
  if (period === "day") start.setUTCHours(0, 0, 0, 0);
  if (period === "week") { start.setUTCHours(0, 0, 0, 0); start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7)); }
  if (period === "month") { start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1)); }
  if (period === "year") { start = new Date(Date.UTC(end.getUTCFullYear(), 0, 1)); }
  const from = url.searchParams.get("from"); const to = url.searchParams.get("to");
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) start = new Date(`${from}T00:00:00.000Z`);
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) end.setTime(new Date(`${to}T23:59:59.999Z`).getTime());
  return { period, from: start.toISOString(), to: end.toISOString() };
}

function invoiceNumber(branchId, createdAt = stamp()) {
  const date = createdAt.slice(0, 10).replaceAll("-", "");
  return `${branchId === "shop1" ? "SH1" : "SH2"}-${date}-${uid().replaceAll("-", "").slice(0, 10).toUpperCase()}`;
}

function orderCancelled(payload) {
  const status = String(payload?.status || "").toLowerCase();
  return /cancel|reject|هەڵوەش|إلغاء|ملغي/.test(status);
}

function orderItems(payload) { return Array.isArray(payload?.items) ? payload.items : []; }

function periodMatch(rowDate, from, to) { return String(rowDate || "") >= from && String(rowDate || "") <= to; }

async function phase3SalesData(env, branchId, from, to) {
  const branchFilter = branchId ? " AND branch_id=?" : "";
  const qrRows = await dbAll(env, `SELECT s.*,COALESCE(a.name,st.name,'Account') AS employee_name FROM owner_branch_sales s LEFT JOIN accounts a ON a.id=s.actor_id LEFT JOIN staff_accounts st ON st.id=s.actor_id WHERE s.created_at>=? AND s.created_at<=?${branchFilter} ORDER BY s.created_at DESC`, ...(branchId ? [from, to, branchId] : [from, to]));
  const onlineRows = await dbAll(env, `SELECT f.*,COALESCE(a.name,st.name,'Account') AS employee_name FROM owner_order_fulfillments f LEFT JOIN accounts a ON a.id=f.completed_by LEFT JOIN staff_accounts st ON st.id=f.completed_by WHERE f.status='delivered' AND f.delivered_at>=? AND f.delivered_at<=?${branchId ? " AND f.branch_id=?" : ""} ORDER BY f.delivered_at DESC`, ...(branchId ? [from, to, branchId] : [from, to]));
  const qr = qrRows.map(row => ({ id: row.id, channel: "qr", branchId: row.branch_id, employeeId: row.actor_id, employeeName: row.employee_name, productId: row.product_id, productName: row.product_name, qrId: row.variant_qr_id, image: row.image_url, size: row.size, color: row.color, quantity: Number(row.quantity), unitPrice: Number(row.unit_price_iqd), discountPercent: Number(row.discount_percent), total: Number(row.total_iqd), paymentMethod: row.payment_method || "not_recorded", costIqd: row.cost_iqd == null ? null : Number(row.cost_iqd), costUnknownQuantity: Number(row.cost_unknown_quantity ?? row.quantity), invoiceNumber: row.invoice_number || null, createdAt: row.created_at }));
  const online = onlineRows.map(row => ({ id: row.id, channel: "online", branchId: row.branch_id, employeeId: row.completed_by, employeeName: row.employee_name, orderId: row.order_id, productId: row.product_id, productName: row.product_name, qrId: row.variant_qr_id, image: row.image_url, size: row.size, color: row.color, quantity: Number(row.quantity), unitPrice: Number(row.unit_price_iqd), discountPercent: Number(row.discount_percent), total: Number(row.total_iqd), paymentMethod: row.payment_method, costIqd: row.cost_iqd == null ? null : Number(row.cost_iqd), costUnknownQuantity: Number(row.cost_unknown_quantity ?? row.quantity), invoiceNumber: row.invoice_number || null, createdAt: row.delivered_at }));
  return [...qr, ...online].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function handleOwnerDashboardPhase3({ request, env, account, route, isMainOwner, staffBranchId }) {
  const url = new URL(request.url);
  const base = "owner-dashboard/v2/phase3/";
  const path = route.slice(base.length);
  if (request.method === "GET" && path === "permissions") {
    if (!isMainOwner) return error("Only the Main Owner can manage Phase 3 permissions.", 403);
    const rows = await dbAll(env, "SELECT s.id,s.name,s.identifier,s.disabled,a.branch_id,p.permission FROM staff_accounts s LEFT JOIN staff_store_assignments a ON a.staff_id=s.id LEFT JOIN staff_phase3_permissions p ON p.staff_id=s.id ORDER BY s.name,p.permission");
    const accounts = new Map();
    for (const row of rows) { if (!accounts.has(row.id)) accounts.set(row.id, { id: row.id, name: row.name, identifier: row.identifier, disabled: !!row.disabled, branchId: row.branch_id, permissions: [] }); if (row.permission) accounts.get(row.id).permissions.push(row.permission); }
    return json({ permissions: PHASE3_PERMISSIONS, employees: [...accounts.values()] });
  }
  if (request.method === "PUT" && path === "permissions") {
    if (!isMainOwner) return error("Only the Main Owner can manage Phase 3 permissions.", 403);
    const body = await parseObject(request); const staffId = String(body?.staffId || ""); const permissions = body?.permissions;
    if (Object.keys(body || {}).some(key => !["staffId", "permissions", "requestId"].includes(key)) || !idOk(staffId) || !Array.isArray(permissions) || !requestOk(body.requestId) || permissions.some(key => !PHASE3_PERMISSIONS.includes(key))) return error("Choose an employee and valid Phase 3 permissions.");
    if (!await dbFirst(env, "SELECT id FROM staff_accounts WHERE id=?", staffId)) return error("Employee not found.", 404);
    const writes = [env.DB.prepare("DELETE FROM staff_phase3_permissions WHERE staff_id=?").bind(staffId), ...permissions.map(permission => env.DB.prepare("INSERT INTO staff_phase3_permissions (staff_id,permission,granted_by,updated_at) VALUES (?,?,?,?)").bind(staffId, permission, account.id, stamp())), audit(env, account, { requestId: body.requestId, action: "phase3.permissions_changed", details: { staffId, permissions } })];
    await runBatch(env, writes); return json({ ok: true, staffId, permissions });
  }

  if (path === "orders" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "orders"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId, false); if (branch.response) return branch.response;
    const selectedBranches = branch.branchId ? [branch.branchId] : isMainOwner ? ["shop1", "shop2"] : [staffBranchId];
    const orders = await dbAll(env, "SELECT id,account_id,payload,created_at,updated_at FROM orders ORDER BY created_at DESC LIMIT 200");
    const result = [];
    for (const row of orders) {
      const payload = parseJson(row.payload); if (orderCancelled(payload)) continue;
      const items = orderItems(payload); if (!items.length) continue;
      const fulfillments = await dbAll(env, "SELECT id,line_index,branch_id,product_id,variant_qr_id,quantity,status,total_iqd,invoice_number,created_at,updated_at,delivered_at FROM owner_order_fulfillments WHERE order_id=?", row.id);
      const byLine = new Map();
      for (const item of fulfillments) { const key = Number(item.line_index); if (!byLine.has(key)) byLine.set(key, []); byLine.get(key).push(item); }
      const visibleLines = [];
      for (let index = 0; index < items.length; index++) {
        const line = items[index]; const snapshot = lineSnapshot(line); if (!snapshot) continue;
        const product = (await catalogVariant(env, String(line.productId || ""), snapshot.qrId))?.product;
        if (!product || !published(product)) continue;
        const assigned = product.storeAvailability;
        const candidates = [];
        for (const branchId of selectedBranches) {
          if (!belongs(product, branchId)) continue;
          const stock = await branchStock(env, String(product.id), snapshot.qrId, branchId);
          candidates.push({ branchId, assigned: true, confirmed: stock?.inventory_status === "confirmed" && stock.quantity != null, available: stock?.inventory_status === "confirmed" && stock.quantity != null && Number(stock.quantity) > 0, ...(await phase3Allowed(env, account, "inventory", isMainOwner) ? { quantity: stock?.inventory_status === "confirmed" && stock.quantity != null ? Number(stock.quantity) : null } : {}) });
        }
        const existing = (byLine.get(index) || []).map(row => ({ id: row.id, branchId: row.branch_id, quantity: Number(row.quantity), status: row.status, invoiceNumber: row.invoice_number || null, updatedAt: row.updated_at, deliveredAt: row.delivered_at || null }));
        const alreadyFulfilled = existing.filter(row => row.status !== "cancelled").reduce((sum, row) => sum + row.quantity, 0);
        visibleLines.push({ lineIndex: index, productId: String(product.id), productName: snapshot.name || String(product.name || product.names?.en || "Product"), image: snapshot.image || String(product.image || product.images?.[0] || ""), qrId: snapshot.qrId, size: snapshot.size || String((product.variants || []).find(v => String(v.qrId).toLowerCase() === snapshot.qrId)?.size || ""), color: snapshot.color || String((product.variants || []).find(v => String(v.qrId).toLowerCase() === snapshot.qrId)?.color || ""), quantity: snapshot.qty, remainingQuantity: Math.max(0, snapshot.qty - alreadyFulfilled), unitPrice: snapshot.price, originalUnitPrice: snapshot.original, discountPercent: snapshot.discount, candidates, fulfillments: existing, storeAssignment: assigned || "unspecified" });
      }
      if (!visibleLines.length) continue;
      const customerDetailsAllowed = await canViewCustomerInformation(env, account, isMainOwner);
      result.push({ id: row.id, createdAt: payload.createdAt || row.created_at, updatedAt: row.updated_at, status: String(payload.status || "unknown"), customer: customerDetailsAllowed ? { name: String(payload.name || ""), phone: String(payload.phone || ""), address: String(payload.address || [payload.city, payload.area].filter(Boolean).join(", ") || ""), deliveryMethod: String(payload.deliveryMethod || payload.deliveryZoneName || ""), deliveryFee: safeInt(payload.deliveryFee ?? 0) ?? 0 } : null, paymentMethod: PAYMENT_METHODS.has(payload.paymentMethod) ? payload.paymentMethod : "not_recorded", lines: visibleLines });
    }
    return json({ orders: result });
  }

  if (path === "orders/fulfill" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "orders"); if (denied) return denied;
    const invDenied = await requirePermission(env, account, isMainOwner, "inventory"); if (invDenied) return invDenied;
    const body = await parseObject(request); const orderId = String(body?.orderId || ""); const lineIndex = safeInt(body?.lineIndex, 0, 999); const branchId = String(body?.branchId || ""); const quantity = safeInt(body?.quantity, 1, 1_000_000); const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["orderId", "lineIndex", "branchId", "quantity", "requestId"].includes(key)) || !idOk(orderId) || lineIndex === null || !BRANCHES.has(branchId) || quantity === null || !requestOk(requestId)) return error("Choose a saved order item, store, quantity, and request reference.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only fulfill orders in your assigned store.", 403);
    const prior = await dbFirst(env, "SELECT * FROM owner_order_fulfillments WHERE request_id=?", requestId);
    if (prior) return prior.order_id === orderId && Number(prior.line_index) === lineIndex && prior.branch_id === branchId && Number(prior.quantity) === quantity && prior.created_by === account.id ? json({ ok: true, duplicate: true, fulfillmentId: prior.id, status: prior.status, branchId: prior.branch_id, quantity: Number(prior.quantity) }) : error("This reservation reference was already used for a different item.", 409);
    const orderRow = await dbFirst(env, "SELECT id,payload FROM orders WHERE id=?", orderId); if (!orderRow) return error("Saved customer order not found.", 404);
    const order = parseJson(orderRow.payload); if (orderCancelled(order)) return error("Cancelled orders cannot be fulfilled.", 409);
    const line = orderItems(order)[lineIndex]; const snapshot = lineSnapshot(line); if (!snapshot) return error("This saved order line does not contain an exact QR variant and price snapshot.", 409);
    const match = await catalogVariant(env, String(line.productId || ""), snapshot.qrId); if (!match || !published(match.product) || !belongs(match.product, branchId)) return error("This order item is not assigned to the selected store.", 403);
    const stock = await branchStock(env, String(match.product.id), snapshot.qrId, branchId); if (stock?.inventory_status !== "confirmed" || stock.quantity == null || !Number.isSafeInteger(Number(stock.quantity))) return error("This store quantity is not confirmed; ask the Main Owner to review it.", 409);
    if (quantity > snapshot.qty) return error("Reservation quantity cannot exceed the saved order line quantity.", 400);
    const reserved = await dbFirst(env, "SELECT COALESCE(SUM(quantity),0) AS quantity FROM owner_order_fulfillments WHERE order_id=? AND line_index=? AND status<>'cancelled'", orderId, lineIndex);
    if (Number(reserved?.quantity || 0) + quantity > snapshot.qty) return error("That order line is already fully or partially reserved.", 409);
    if (Number(stock.quantity) < quantity) return error("There is not enough confirmed stock in this branch for that quantity.", 409);
    const costing = await resolveCost(env, branchId, String(match.product.id), snapshot.qrId, quantity); const currentTime = stamp(); const total = snapshot.price * quantity;
    if (!Number.isSafeInteger(total) || total > 1_000_000_000_000) return error("The saved line total is outside the supported range.");
    const paymentMethod = PAYMENT_METHODS.has(order.paymentMethod) ? order.paymentMethod : "not_recorded";
    const fulfillmentId = uid();
    const insert = env.DB.prepare("INSERT INTO owner_order_fulfillments (id,order_id,line_index,branch_id,product_id,variant_qr_id,product_name,image_url,color,size,quantity,unit_price_iqd,original_unit_price_iqd,discount_percent,total_iqd,payment_method,status,inventory_before,cost_iqd,cost_unknown_quantity,cost_allocation_json,request_id,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(fulfillmentId, orderId, lineIndex, branchId, String(match.product.id), snapshot.qrId, snapshot.name || String(match.product.name || match.product.names?.en || "Product"), snapshot.image || String(match.product.image || match.product.images?.[0] || ""), snapshot.color, snapshot.size, quantity, snapshot.price, snapshot.original, snapshot.discount, total, paymentMethod, "reserved", Number(stock.quantity), costing.cost, costing.unknownQuantity, JSON.stringify(costing.allocation), requestId, account.id, currentTime, currentTime);
    try { const writes = await runBatch(env, [insert]); if (Number(writes?.[0]?.meta?.changes) !== 1) return error("The order item was already reserved on another device.", 409); }
    catch { const raced = await dbFirst(env, "SELECT * FROM owner_order_fulfillments WHERE request_id=?", requestId); if (raced && raced.order_id === orderId && Number(raced.line_index) === lineIndex && raced.branch_id === branchId && Number(raced.quantity) === quantity && raced.created_by === account.id) return json({ ok: true, duplicate: true, fulfillmentId: raced.id, status: raced.status, branchId: raced.branch_id, quantity: Number(raced.quantity) }); return error("The reservation could not be confirmed. Refresh stock and try again.", 409); }
    return json({ ok: true, duplicate: false, fulfillmentId, branchId, quantity, remainingStock: Number(stock.quantity) - quantity });
  }

  if (path === "orders/status" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "orders"); if (denied) return denied;
    const body = await parseObject(request); const fulfillmentId = String(body?.fulfillmentId || ""); const expectedStatus = String(body?.expectedStatus || ""); const nextStatus = String(body?.status || ""); const requestId = String(body?.requestId || "").toLowerCase();
    const allowed = new Set(["reserved:processing", "processing:shipped", "processing:cancelled", "reserved:cancelled", "shipped:delivered"]);
    if (Object.keys(body || {}).some(key => !["fulfillmentId", "expectedStatus", "status", "requestId"].includes(key)) || !idOk(fulfillmentId) || !allowed.has(`${expectedStatus}:${nextStatus}`) || !requestOk(requestId)) return error("That order status transition is not allowed.");
    if (nextStatus === "cancelled") { const invDenied = await requirePermission(env, account, isMainOwner, "inventory"); if (invDenied) return invDenied; }
    const priorEvent = await dbFirst(env, "SELECT fulfillment_id,to_status FROM owner_order_fulfillment_events WHERE request_id=?", requestId);
    if (priorEvent) return priorEvent.fulfillment_id === fulfillmentId && priorEvent.to_status === nextStatus ? json({ ok: true, duplicate: true, status: nextStatus }) : error("This request reference was already used.", 409);
    const priorRequest = await dbFirst(env, "SELECT fulfillment_id,target_status FROM owner_order_fulfillment_requests WHERE request_id=?", requestId);
    if (priorRequest) return priorRequest.fulfillment_id === fulfillmentId && priorRequest.target_status === nextStatus ? json({ ok: true, duplicate: true, status: nextStatus }) : error("This request reference was already used.", 409);
    const row = await dbFirst(env, "SELECT * FROM owner_order_fulfillments WHERE id=?", fulfillmentId); if (!row) return error("Branch fulfillment not found.", 404);
    if (account.role === "staff" && row.branch_id !== staffBranchId) return error("You can only manage orders for your assigned store.", 403);
    if (row.status !== expectedStatus) return error("This order changed on another device. Refresh the list.", 409);
    const issued = nextStatus === "delivered" ? invoiceNumber(row.branch_id) : row.invoice_number;
    const updatedAt = stamp();
    const requestWrite = env.DB.prepare("INSERT INTO owner_order_fulfillment_requests (request_id,fulfillment_id,target_status,actor_id,created_at) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM owner_order_fulfillments WHERE id=? AND status=?)")
      .bind(requestId, fulfillmentId, nextStatus, account.id, updatedAt, fulfillmentId, expectedStatus);
    const update = env.DB.prepare("UPDATE owner_order_fulfillments SET status=?,invoice_number=?,completed_by=?,updated_at=?,delivered_at=? WHERE id=? AND status=?")
      .bind(nextStatus, issued, account.id, updatedAt, nextStatus === "delivered" ? updatedAt : row.delivered_at, fulfillmentId, expectedStatus);
    try { const writes = await runBatch(env, [requestWrite, update]); if (Number(writes?.[0]?.meta?.changes) !== 1 || Number(writes?.[1]?.meta?.changes) !== 1) return error("This order changed on another device. Refresh the list.", 409); }
    catch (exception) { return error(String(exception?.message || "The order status could not be saved."), 409); }
    return json({ ok: true, status: nextStatus, invoiceNumber: issued || null });
  }

  if (path === "sales" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "sales"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId, false); if (branch.response) return branch.response;
    const bounds = reportBounds(url); const sales = await phase3SalesData(env, branch.branchId, bounds.from, bounds.to);
    return json({ period: bounds, sales, summary: { transactions: sales.length, units: sales.reduce((sum, item) => sum + item.quantity, 0), revenueIqd: sales.reduce((sum, item) => sum + item.total, 0), channels: { qr: sales.filter(item => item.channel === "qr").length, online: sales.filter(item => item.channel === "online").length } } });
  }

  if (path === "reports" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "reports"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId, false); if (branch.response) return branch.response;
    const bounds = reportBounds(url); const sales = await phase3SalesData(env, branch.branchId, bounds.from, bounds.to);
    const expenseRows = await dbAll(env, `SELECT amount_iqd,category FROM owner_expenses WHERE created_at>=? AND created_at<=?${branch.branchId ? " AND branch_id=?" : ""}`, ...(branch.branchId ? [bounds.from, bounds.to, branch.branchId] : [bounds.from, bounds.to]));
    const revenue = sales.reduce((sum, sale) => sum + sale.total, 0); const knownCost = sales.reduce((sum, sale) => sum + (sale.costIqd || 0), 0); const unknownUnits = sales.reduce((sum, sale) => sum + sale.costUnknownQuantity, 0); const expenses = expenseRows.reduce((sum, row) => sum + Number(row.amount_iqd), 0);
    return json({ period: bounds, branches: branch.branchId ? [branch.branchId] : ["shop1", "shop2"], revenueIqd: revenue, knownCostIqd: knownCost, costUnknownUnits: unknownUnits, expensesIqd: expenses, netProfitIqd: unknownUnits === 0 ? revenue - knownCost - expenses : null, costsComplete: unknownUnits === 0, salesCount: sales.length, expenseCount: expenseRows.length, expenseCategories: Object.fromEntries([...new Set(expenseRows.map(row => row.category))].map(key => [key, expenseRows.filter(row => row.category === key).reduce((sum, row) => sum + Number(row.amount_iqd), 0)])) });
  }

  if (path === "expenses" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "expenses"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId); if (branch.response) return branch.response;
    const rows = await dbAll(env, "SELECT id,branch_id,category,description,amount_iqd,payment_method,actor_id,created_at FROM owner_expenses WHERE branch_id=? ORDER BY created_at DESC LIMIT 200", branch.branchId);
    return json({ expenses: rows.map(row => ({ id: row.id, branchId: row.branch_id, category: row.category, description: row.description, amountIqd: Number(row.amount_iqd), paymentMethod: row.payment_method, actorId: row.actor_id, createdAt: row.created_at })) });
  }
  if (path === "expenses" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "expenses"); if (denied) return denied;
    const body = await parseObject(request); const branchId = String(body?.branchId || ""); const category = String(body?.category || ""); const description = String(body?.description || "").trim(); const amount = safeInt(body?.amountIqd, 1); const method = String(body?.paymentMethod || ""); const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["branchId", "category", "description", "amountIqd", "paymentMethod", "requestId"].includes(key)) || !BRANCHES.has(branchId) || !["rent", "salary", "electricity", "transportation", "custom"].includes(category) || !description || description.length > 240 || amount === null || !["cash", "visa", "fib", "bank_transfer"].includes(method) || !requestOk(requestId)) return error("Enter valid expense details.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only record expenses for your assigned store.", 403);
    const prior = await dbFirst(env, "SELECT id,branch_id,category,amount_iqd FROM owner_expenses WHERE request_id=?", requestId);
    if (prior) return prior.branch_id === branchId && prior.category === category && Number(prior.amount_iqd) === amount ? json({ ok: true, duplicate: true, id: prior.id }) : error("This expense request reference was already used.", 409);
    const id = uid(), createdAt = stamp(); const expense = env.DB.prepare("INSERT INTO owner_expenses (id,branch_id,category,description,amount_iqd,payment_method,request_id,actor_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)").bind(id, branchId, category, description, amount, method, requestId, account.id, createdAt);
    const activity = audit(env, account, { requestId, action: "finance.expense_recorded", branchId, delta: null, details: { expenseId: id, category, amountIqd: amount, paymentMethod: method } });
    let statements = [expense];
    if (method === "cash") { const register = await dbFirst(env, "SELECT id FROM owner_cash_registers WHERE branch_id=? AND closed_at IS NULL", branchId); if (!register) return error("Open the branch cash register before recording a cash expense.", 409); statements.push(env.DB.prepare("INSERT INTO owner_cash_movements (id,register_id,branch_id,direction,movement_type,amount_iqd,reference_type,reference_id,request_id,actor_id,created_at) VALUES (?,?,?,'out','expense',?,'expense',?,?,?,?)").bind(uid(), register.id, branchId, amount, id, `expense:${requestId}`, account.id, createdAt)); }
    statements.push(activity); try { await runBatch(env, statements); } catch { return error("The expense could not be saved.", 409); }
    return json({ ok: true, duplicate: false, id, createdAt });
  }

  if (path === "cash-register" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "cash_register"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId); if (branch.response) return branch.response;
    const registers = await dbAll(env, "SELECT * FROM owner_cash_registers WHERE branch_id=? ORDER BY opened_at DESC LIMIT 30", branch.branchId);
    const list = [];
    for (const row of registers) { const movements = await dbAll(env, "SELECT direction,amount_iqd,movement_type,created_at FROM owner_cash_movements WHERE register_id=? ORDER BY created_at", row.id); const expected = Number(row.opening_balance_iqd) + movements.reduce((sum, item) => sum + (item.direction === "in" ? 1 : -1) * Number(item.amount_iqd), 0); list.push({ id: row.id, branchId: row.branch_id, openingBalanceIqd: Number(row.opening_balance_iqd), openedAt: row.opened_at, closedAt: row.closed_at, expectedBalanceIqd: row.closed_at ? Number(row.expected_balance_iqd) : expected, closingCountIqd: row.closing_count_iqd == null ? null : Number(row.closing_count_iqd), discrepancyIqd: row.discrepancy_iqd == null ? (row.closed_at ? null : 0) : Number(row.discrepancy_iqd), movements: movements.map(m => ({ direction: m.direction, amountIqd: Number(m.amount_iqd), type: m.movement_type, createdAt: m.created_at })) }); }
    return json({ registers, open: registers.find(row => !row.closedAt) || null });
  }
  if (path === "cash-register/open" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "cash_register"); if (denied) return denied;
    const body = await parseObject(request); const branchId = String(body?.branchId || ""); const opening = safeInt(body?.openingBalanceIqd); const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["branchId", "openingBalanceIqd", "requestId"].includes(key)) || !BRANCHES.has(branchId) || opening === null || !requestOk(requestId)) return error("Enter a branch, opening balance, and unique request.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only open your assigned store register.", 403);
    const prior = await dbFirst(env, "SELECT id,branch_id,opening_balance_iqd FROM owner_cash_registers WHERE open_request_id=?", requestId); if (prior) return prior.branch_id === branchId && Number(prior.opening_balance_iqd) === opening ? json({ ok: true, duplicate: true, registerId: prior.id }) : error("This register request reference was already used.", 409);
    const registerId = uid(), createdAt = stamp();
    try { await runBatch(env, [env.DB.prepare("INSERT INTO owner_cash_registers (id,branch_id,opening_balance_iqd,opened_by,open_request_id,opened_at) VALUES (?,?,?,?,?,?)").bind(registerId, branchId, opening, account.id, requestId, createdAt), env.DB.prepare("INSERT INTO owner_cash_register_open_audit (id,register_id,actor_id,request_id,action,details_json,created_at) VALUES (?,?,?,?,'opened',?,?)").bind(uid(), registerId, account.id, requestId, JSON.stringify({ openingBalanceIqd: opening }), createdAt), audit(env, account, { requestId, action: "cash_register.opened", branchId, details: { registerId, openingBalanceIqd: opening } })]); }
    catch { return error("A register is already open for this branch or the opening could not be saved.", 409); }
    return json({ ok: true, registerId, openedAt: createdAt });
  }
  if (path === "cash-register/movement" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "cash_register"); if (denied) return denied;
    const body = await parseObject(request); const branchId = String(body?.branchId || ""); const direction = String(body?.direction || ""); const amount = safeInt(body?.amountIqd, 1); const type = String(body?.type || ""); const description = String(body?.description || "").slice(0, 160); const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["branchId", "direction", "amountIqd", "type", "description", "requestId"].includes(key)) || !BRANCHES.has(branchId) || !["in", "out"].includes(direction) || amount === null || !["deposit", "withdrawal"].includes(type) || !requestOk(requestId)) return error("Enter a valid cash deposit or withdrawal.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only manage the register in your assigned store.", 403);
    const prior = await dbFirst(env, "SELECT id,branch_id,direction,amount_iqd,movement_type FROM owner_cash_movements WHERE request_id=?", requestId); if (prior) return prior.branch_id === branchId && prior.direction === direction && Number(prior.amount_iqd) === amount ? json({ ok: true, duplicate: true, id: prior.id }) : error("This cash movement request reference was already used.", 409);
    if ((type === "deposit" && direction !== "in") || (type === "withdrawal" && direction !== "out")) return error("Cash movement direction does not match its type.");
    const register = await dbFirst(env, "SELECT id FROM owner_cash_registers WHERE branch_id=? AND closed_at IS NULL", branchId); if (!register) return error("Open the branch register before recording cash movements.", 409);
    const id = uid(), createdAt = stamp();
    try { await runBatch(env, [env.DB.prepare("INSERT INTO owner_cash_movements (id,register_id,branch_id,direction,movement_type,amount_iqd,reference_type,reference_id,request_id,actor_id,created_at) VALUES (?,?,?,?,?,?,NULL,NULL,?,?,?)").bind(id, register.id, branchId, direction, type, amount, requestId, account.id, createdAt), audit(env, account, { requestId, action: `cash_register.${type}`, branchId, details: { movementId: id, amountIqd: amount, description } })]); }
    catch { return error("The cash movement could not be saved.", 409); }
    return json({ ok: true, id, createdAt });
  }
  if (path === "cash-register/close" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "cash_register"); if (denied) return denied;
    const body = await parseObject(request); const branchId = String(body?.branchId || ""); const registerId = String(body?.registerId || ""); const closing = safeInt(body?.closingCountIqd); const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["branchId", "registerId", "closingCountIqd", "requestId"].includes(key)) || !BRANCHES.has(branchId) || !idOk(registerId) || closing === null || !requestOk(requestId)) return error("Enter the counted closing balance for the open register.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only close your assigned store register.", 403);
    const prior = await dbFirst(env, "SELECT id,branch_id,closing_count_iqd,discrepancy_iqd FROM owner_cash_registers WHERE close_request_id=?", requestId); if (prior) return prior.id === registerId && Number(prior.closing_count_iqd) === closing ? json({ ok: true, duplicate: true, discrepancyIqd: Number(prior.discrepancy_iqd) }) : error("This close request reference was already used.", 409);
    const row = await dbFirst(env, "SELECT * FROM owner_cash_registers WHERE id=? AND branch_id=? AND closed_at IS NULL", registerId, branchId); if (!row) return error("Open branch register not found.", 404);
    const createdAt = stamp();
    const movementDelta = "COALESCE((SELECT SUM(CASE direction WHEN 'in' THEN amount_iqd ELSE -amount_iqd END) FROM owner_cash_movements WHERE register_id=owner_cash_registers.id),0)";
    const expectedExpression = `(opening_balance_iqd+${movementDelta})`;
    try { await runBatch(env, [env.DB.prepare(`UPDATE owner_cash_registers SET closing_count_iqd=?,expected_balance_iqd=${expectedExpression},discrepancy_iqd=?-${expectedExpression},closed_by=?,close_request_id=?,closed_at=? WHERE id=? AND branch_id=? AND closed_at IS NULL`).bind(closing, closing, account.id, requestId, createdAt, registerId, branchId)]); }
    catch { return error("The register could not be closed.", 409); }
    const closed = await dbFirst(env, "SELECT expected_balance_iqd,discrepancy_iqd,closing_count_iqd,closed_at FROM owner_cash_registers WHERE id=? AND close_request_id=?", registerId, requestId);
    if (!closed) return error("The register changed before it could be closed. Refresh and try again.", 409);
    return json({ ok: true, expectedBalanceIqd: Number(closed.expected_balance_iqd), closingCountIqd: Number(closed.closing_count_iqd), discrepancyIqd: Number(closed.discrepancy_iqd), closedAt: closed.closed_at });
  }

  if (path === "suppliers" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "suppliers"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId); if (branch.response) return branch.response;
    const rows = await dbAll(env, "SELECT s.*,COALESCE((SELECT SUM(i.ordered_quantity*i.unit_cost_iqd) FROM owner_purchase_invoice_items i JOIN owner_purchase_invoices p ON p.id=i.purchase_id WHERE p.supplier_id=s.id AND p.status<>'cancelled'),0) AS invoiced_iqd,COALESCE((SELECT SUM(x.amount_iqd) FROM owner_purchase_payments x JOIN owner_purchase_invoices p ON p.id=x.purchase_id WHERE p.supplier_id=s.id),0) AS paid_iqd FROM owner_suppliers s WHERE s.branch_id=? ORDER BY s.name", branch.branchId);
    return json({ suppliers: rows.map(row => ({ id: row.id, branchId: row.branch_id, name: row.name, contactName: row.contact_name, phone: row.phone, email: row.email, notes: row.notes, active: !!row.active, invoicedIqd: Number(row.invoiced_iqd), paidIqd: Number(row.paid_iqd), balanceIqd: Number(row.invoiced_iqd) - Number(row.paid_iqd) })) });
  }
  if (path === "suppliers" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "suppliers"); if (denied) return denied;
    const body = await parseObject(request); const branchId = String(body?.branchId || ""); const name = String(body?.name || "").trim(); const contactName = String(body?.contactName || "").trim(); const phone = String(body?.phone || "").trim(); const email = String(body?.email || "").trim(); const notes = String(body?.notes || "").trim(); const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["branchId", "name", "contactName", "phone", "email", "notes", "requestId"].includes(key)) || !BRANCHES.has(branchId) || !name || name.length > 120 || contactName.length > 120 || phone.length > 60 || email.length > 160 || notes.length > 500 || !requestOk(requestId)) return error("Enter valid supplier details.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only manage suppliers for your assigned store.", 403);
    const prior = await dbFirst(env, "SELECT id,name FROM owner_suppliers WHERE branch_id=? AND name=?", branchId, name); if (prior) return prior.name === name ? json({ ok: true, duplicate: true, supplierId: prior.id }) : error("Supplier already exists.", 409);
    const id = uid(), createdAt = stamp();
    try { await runBatch(env, [env.DB.prepare("INSERT INTO owner_suppliers (id,branch_id,name,contact_name,phone,email,notes,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(id, branchId, name, contactName, phone, email, notes, account.id, createdAt, createdAt), audit(env, account, { requestId, action: "supplier.created", branchId, details: { supplierId: id } })]); } catch { return error("Supplier could not be saved. Check for a duplicate name.", 409); }
    return json({ ok: true, supplierId: id });
  }
  if (path === "suppliers" && request.method === "PATCH") {
    const denied = await requirePermission(env, account, isMainOwner, "suppliers"); if (denied) return denied;
    const body = await parseObject(request); const id = String(body?.supplierId || ""); const branchId = String(body?.branchId || ""); const name = String(body?.name || "").trim(); const contactName = String(body?.contactName || "").trim(); const phone = String(body?.phone || "").trim(); const email = String(body?.email || "").trim(); const notes = String(body?.notes || "").trim(); const active = body?.active === false ? 0 : body?.active === true ? 1 : null; const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["supplierId", "branchId", "name", "contactName", "phone", "email", "notes", "active", "requestId"].includes(key)) || !idOk(id) || !BRANCHES.has(branchId) || !name || name.length > 120 || contactName.length > 120 || phone.length > 60 || email.length > 160 || notes.length > 500 || active === null || !requestOk(requestId)) return error("Enter valid supplier details.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only manage suppliers for your assigned store.", 403);
    const result = await dbFirst(env, "SELECT id FROM owner_suppliers WHERE id=? AND branch_id=?", id, branchId); if (!result) return error("Supplier not found.", 404);
    try { await runBatch(env, [env.DB.prepare("UPDATE owner_suppliers SET name=?,contact_name=?,phone=?,email=?,notes=?,active=?,updated_at=? WHERE id=? AND branch_id=?").bind(name, contactName, phone, email, notes, active, stamp(), id, branchId), audit(env, account, { requestId, action: "supplier.updated", branchId, details: { supplierId: id, active: !!active } })]); } catch { return error("Supplier could not be updated.", 409); }
    return json({ ok: true });
  }

  if (path === "purchases" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "purchases"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId); if (branch.response) return branch.response;
    const rows = await dbAll(env, "SELECT p.*,s.name AS supplier_name,(SELECT COALESCE(SUM(ordered_quantity*unit_cost_iqd),0) FROM owner_purchase_invoice_items WHERE purchase_id=p.id) AS total_iqd,(SELECT COALESCE(SUM(amount_iqd),0) FROM owner_purchase_payments WHERE purchase_id=p.id) AS paid_iqd FROM owner_purchase_invoices p JOIN owner_suppliers s ON s.id=p.supplier_id WHERE p.branch_id=? ORDER BY p.created_at DESC LIMIT 100", branch.branchId);
    const purchases = [];
    for (const row of rows) {
      const lines = await dbAll(env, "SELECT id,product_id,variant_qr_id,product_name,color,size,ordered_quantity,received_quantity,unit_cost_iqd FROM owner_purchase_invoice_items WHERE purchase_id=? ORDER BY rowid", row.id);
      purchases.push({ id: row.id, branchId: row.branch_id, supplierId: row.supplier_id, supplierName: row.supplier_name, supplierInvoiceNumber: row.supplier_invoice_number, status: row.status, totalIqd: Number(row.total_iqd), paidIqd: Number(row.paid_iqd), balanceIqd: Number(row.total_iqd) - Number(row.paid_iqd), createdAt: row.created_at, lines: lines.map(line => ({ id: line.id, productId: line.product_id, qrId: line.variant_qr_id, productName: line.product_name, color: line.color, size: line.size, orderedQuantity: Number(line.ordered_quantity), receivedQuantity: Number(line.received_quantity), unitCostIqd: Number(line.unit_cost_iqd) })) });
    }
    return json({ purchases });
  }
  if (path === "purchases/catalog" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "purchases"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId); if (branch.response) return branch.response;
    const saved = await dbFirst(env, "SELECT value FROM shop_state WHERE key='shivan_shop_products'"); const products = parseJson(saved?.value, []);
    return json({ products: (Array.isArray(products) ? products : []).filter(product => published(product) && belongs(product, branch.branchId)).map(product => ({ id: String(product.id), name: String(product.name || product.names?.en || "Product"), image: String(product.image || product.images?.[0] || ""), variants: (Array.isArray(product.variants) ? product.variants : []).map(variant => ({ qrId: String(variant.qrId || "").toLowerCase(), size: String(variant.size || ""), color: String(variant.color || "") })).filter(variant => qrOk(variant.qrId)) })) });
  }
  if (path === "purchases/metadata" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "purchases"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId); if (branch.response) return branch.response;
    const [supplierRows, saved] = await Promise.all([dbAll(env, "SELECT id,name FROM owner_suppliers WHERE branch_id=? AND active=1 ORDER BY name", branch.branchId), dbFirst(env, "SELECT value FROM shop_state WHERE key='shivan_shop_products'")]);
    const products = parseJson(saved?.value, []);
    return json({ suppliers: supplierRows.map(row => ({ id: row.id, name: row.name })), products: (Array.isArray(products) ? products : []).filter(product => published(product) && belongs(product, branch.branchId)).map(product => ({ id: String(product.id), name: String(product.name || product.names?.en || "Product"), variants: (Array.isArray(product.variants) ? product.variants : []).map(variant => ({ qrId: String(variant.qrId || "").toLowerCase(), size: String(variant.size || ""), color: String(variant.color || "") })).filter(variant => qrOk(variant.qrId)) })) });
  }
  if (path === "purchases" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "purchases"); if (denied) return denied;
    const body = await parseObject(request); const branchId = String(body?.branchId || ""); const supplierId = String(body?.supplierId || ""); const supplierInvoiceNumber = String(body?.supplierInvoiceNumber || "").trim(); const lines = body?.lines; const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["branchId", "supplierId", "supplierInvoiceNumber", "lines", "requestId"].includes(key)) || !BRANCHES.has(branchId) || !idOk(supplierId) || !supplierInvoiceNumber || supplierInvoiceNumber.length > 80 || !Array.isArray(lines) || !lines.length || lines.length > 100 || !requestOk(requestId)) return error("Enter a supplier invoice and one or more exact product lines.");
    if (account.role === "staff" && branchId !== staffBranchId) return error("You can only manage purchases for your assigned store.", 403);
    if (!await dbFirst(env, "SELECT id FROM owner_suppliers WHERE id=? AND branch_id=? AND active=1", supplierId, branchId)) return error("Select an active supplier assigned to this branch.", 409);
    const previous = await dbFirst(env, "SELECT id FROM owner_purchase_invoices WHERE request_id=?", requestId); if (previous) return json({ ok: true, duplicate: true, purchaseId: previous.id });
    const catalogRow = await dbFirst(env, "SELECT value FROM shop_state WHERE key='shivan_shop_products'"); const products = parseJson(catalogRow?.value, []); const purchaseId = uid(), createdAt = stamp(); const statements = [env.DB.prepare("INSERT INTO owner_purchase_invoices (id,branch_id,supplier_id,supplier_invoice_number,status,request_id,created_by,created_at,updated_at) VALUES (?,?,?,?,'ordered',?,?,?,?)").bind(purchaseId, branchId, supplierId, supplierInvoiceNumber, requestId, account.id, createdAt, createdAt)];
    for (const line of lines) {
      const productId = String(line?.productId || ""); const qrId = String(line?.qrId || "").toLowerCase(); const qty = safeInt(line?.quantity, 1, 1_000_000); const cost = safeInt(line?.unitCostIqd, 0); const found = Array.isArray(products) ? products.find(product => String(product.id) === productId) : null; const variant = found?.variants?.find(item => String(item.qrId || "").toLowerCase() === qrId);
      if (!found || !published(found) || !belongs(found, branchId) || !variant || !qrOk(qrId) || qty === null || cost === null || !Number.isSafeInteger(qty * cost) || qty * cost > 1_000_000_000_000) return error("Each purchase line must use a published product assigned to this branch, an existing QR variant, a positive quantity, and the supplier invoice's actual unit cost.");
      statements.push(env.DB.prepare("INSERT INTO owner_purchase_invoice_items (id,purchase_id,product_id,variant_qr_id,product_name,color,size,ordered_quantity,unit_cost_iqd) VALUES (?,?,?,?,?,?,?,?,?)").bind(uid(), purchaseId, productId, qrId, String(found.name || found.names?.en || "Product").slice(0, 160), String(variant.color || "").slice(0, 120), String(variant.size || "").slice(0, 80), qty, cost));
    }
    statements.push(audit(env, account, { requestId, action: "purchase.invoice_created", branchId, details: { purchaseId, lines: lines.length } }));
    try { await runBatch(env, statements); } catch { return error("The purchase invoice could not be saved. Check duplicate supplier invoice or QR lines.", 409); }
    return json({ ok: true, purchaseId, status: "ordered" });
  }
  if (path === "purchases/receive" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "purchases"); if (denied) return denied;
    const invDenied = await requirePermission(env, account, isMainOwner, "inventory"); if (invDenied) return invDenied;
    const body = await parseObject(request); const purchaseId = String(body?.purchaseId || ""); const itemId = String(body?.itemId || ""); const quantity = safeInt(body?.quantity, 1, 1_000_000); const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["purchaseId", "itemId", "quantity", "requestId"].includes(key)) || !idOk(purchaseId) || !idOk(itemId) || quantity === null || !requestOk(requestId)) return error("Choose a purchase item and actual received quantity.");
    const prior = await dbFirst(env, "SELECT id,purchase_id,item_id,quantity FROM owner_purchase_receipts WHERE request_id=?", requestId); if (prior) return prior.purchase_id === purchaseId && prior.item_id === itemId && Number(prior.quantity) === quantity ? json({ ok: true, duplicate: true, receiptId: prior.id }) : error("This receipt request reference was already used.", 409);
    const item = await dbFirst(env, "SELECT i.*,p.branch_id,p.status FROM owner_purchase_invoice_items i JOIN owner_purchase_invoices p ON p.id=i.purchase_id WHERE i.id=? AND i.purchase_id=?", itemId, purchaseId); if (!item) return error("Purchase line not found.", 404);
    if (account.role === "staff" && item.branch_id !== staffBranchId) return error("You can only receive goods for your assigned store.", 403);
    const inventory = await branchStock(env, item.product_id, item.variant_qr_id, item.branch_id); if (inventory?.inventory_status !== "confirmed" || inventory.quantity == null || !Number.isSafeInteger(Number(inventory.quantity))) return error("The Main Owner must confirm this branch quantity before goods can be received.", 409);
    const receiptId = uid(), createdAt = stamp();
    try { const results = await runBatch(env, [env.DB.prepare("INSERT INTO owner_purchase_receipts (id,purchase_id,item_id,branch_id,product_id,variant_qr_id,quantity,inventory_before,request_id,actor_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(receiptId, purchaseId, itemId, item.branch_id, item.product_id, item.variant_qr_id, quantity, Number(inventory.quantity), requestId, account.id, createdAt)]); if (Number(results?.[0]?.meta?.changes) !== 1) return error("Goods receipt could not be confirmed.", 409); } catch (exception) { return error(String(exception?.message || "Goods receipt could not be confirmed."), 409); }
    return json({ ok: true, receiptId, branchId: item.branch_id, quantity: Number(inventory.quantity) + quantity });
  }
  if (path === "purchases/pay" && request.method === "POST") {
    const denied = await requirePermission(env, account, isMainOwner, "purchases"); if (denied) return denied;
    const body = await parseObject(request); const purchaseId = String(body?.purchaseId || ""); const amount = safeInt(body?.amountIqd, 1); const method = String(body?.paymentMethod || ""); const requestId = String(body?.requestId || "").toLowerCase();
    if (Object.keys(body || {}).some(key => !["purchaseId", "amountIqd", "paymentMethod", "requestId"].includes(key)) || !idOk(purchaseId) || amount === null || !["cash", "visa", "fib", "bank_transfer"].includes(method) || !requestOk(requestId)) return error("Enter a valid supplier payment.");
    const prior = await dbFirst(env, "SELECT id,purchase_id,amount_iqd FROM owner_purchase_payments WHERE request_id=?", requestId); if (prior) return prior.purchase_id === purchaseId && Number(prior.amount_iqd) === amount ? json({ ok: true, duplicate: true, paymentId: prior.id }) : error("This payment request reference was already used.", 409);
    const purchase = await dbFirst(env, "SELECT p.branch_id,p.supplier_id,(SELECT COALESCE(SUM(ordered_quantity*unit_cost_iqd),0) FROM owner_purchase_invoice_items WHERE purchase_id=p.id) AS total,(SELECT COALESCE(SUM(amount_iqd),0) FROM owner_purchase_payments WHERE purchase_id=p.id) AS paid FROM owner_purchase_invoices p WHERE p.id=?", purchaseId); if (!purchase) return error("Supplier invoice not found.", 404);
    if (account.role === "staff" && purchase.branch_id !== staffBranchId) return error("You can only pay suppliers for your assigned store.", 403);
    if (amount > Number(purchase.total) - Number(purchase.paid)) return error("Supplier payment exceeds the outstanding invoice balance.", 409);
    const id = uid(), createdAt = stamp(); const writes = [env.DB.prepare("INSERT INTO owner_purchase_payments (id,purchase_id,amount_iqd,payment_method,request_id,actor_id,created_at) VALUES (?,?,?,?,?,?,?)").bind(id, purchaseId, amount, method, requestId, account.id, createdAt)];
    if (method === "cash") { const register = await dbFirst(env, "SELECT id FROM owner_cash_registers WHERE branch_id=? AND closed_at IS NULL", purchase.branch_id); if (!register) return error("Open the branch cash register before paying a supplier in cash.", 409); writes.push(env.DB.prepare("INSERT INTO owner_cash_movements (id,register_id,branch_id,direction,movement_type,amount_iqd,reference_type,reference_id,request_id,actor_id,created_at) VALUES (?,?,?,'out','supplier_payment',?,'purchase_payment',?,?,?,?)").bind(uid(), register.id, purchase.branch_id, amount, id, `purchase:${requestId}`, account.id, createdAt)); }
    writes.push(audit(env, account, { requestId, action: "purchase.supplier_payment", branchId: purchase.branch_id, details: { purchaseId, paymentId: id, amountIqd: amount, paymentMethod: method } }));
    try { await runBatch(env, writes); } catch { return error("Supplier payment could not be saved.", 409); }
    return json({ ok: true, paymentId: id });
  }

  if (path === "invoices" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "invoices"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId, false); if (branch.response) return branch.response;
    const rows = await dbAll(env, `SELECT i.*,b.display_name AS branch_name,COALESCE(a.name,st.name,'Account') AS actor_name FROM owner_invoice_records i JOIN store_branches b ON b.id=i.branch_id LEFT JOIN accounts a ON a.id=i.actor_id LEFT JOIN staff_accounts st ON st.id=i.actor_id${branch.branchId ? " WHERE i.branch_id=?" : ""} ORDER BY issued_at DESC LIMIT 200`, ...(branch.branchId ? [branch.branchId] : []));
    return json({ invoices: rows.map(row => ({ id: row.id, invoiceNumber: row.invoice_number, sourceType: row.source_type, sourceId: row.source_id, orderId: row.order_id, branchId: row.branch_id, branchName: row.branch_name || branchName(row.branch_id), actorId: row.actor_id, actorName: row.actor_name, paymentMethod: row.payment_method, items: parseJson(row.items_json, {}), subtotalIqd: Number(row.subtotal_iqd), issuedAt: row.issued_at })) });
  }
  if (path.startsWith("invoices/") && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "invoices"); if (denied) return denied;
    const invoiceId = decodeURIComponent(path.slice("invoices/".length)); if (!idOk(invoiceId)) return error("Invoice not found.", 404);
    const row = await dbFirst(env, "SELECT i.*,b.display_name AS branch_name,COALESCE(a.name,st.name,'Account') AS actor_name FROM owner_invoice_records i JOIN store_branches b ON b.id=i.branch_id LEFT JOIN accounts a ON a.id=i.actor_id LEFT JOIN staff_accounts st ON st.id=i.actor_id WHERE i.id=? OR i.invoice_number=?", invoiceId, invoiceId); if (!row) return error("Invoice not found.", 404);
    if (account.role === "staff" && row.branch_id !== staffBranchId) return error("You can only view invoices for your assigned store.", 403);
    return json({ invoice: { id: row.id, invoiceNumber: row.invoice_number, sourceType: row.source_type, orderId: row.order_id, branchId: row.branch_id, branchName: row.branch_name, actorId: row.actor_id, actorName: row.actor_name, paymentMethod: row.payment_method, items: parseJson(row.items_json, {}), subtotalIqd: Number(row.subtotal_iqd), issuedAt: row.issued_at } });
  }

  if (path === "performance" && request.method === "GET") {
    const denied = await requirePermission(env, account, isMainOwner, "performance"); if (denied) return denied;
    const branch = phase3Branch(url, account, staffBranchId, false); if (branch.response) return branch.response;
    const bounds = reportBounds(url); const branchFilter = branch.branchId ? " AND branch_id=?" : ""; const values = branch.branchId ? [bounds.from, bounds.to, branch.branchId] : [bounds.from, bounds.to];
    const qr = await dbAll(env, `SELECT actor_id AS employee_id,'qr' AS channel,COUNT(*) AS sales,SUM(quantity) AS units,SUM(total_iqd) AS revenue FROM owner_branch_sales WHERE created_at>=? AND created_at<=?${branchFilter} GROUP BY actor_id`, ...values);
    const online = await dbAll(env, `SELECT completed_by AS employee_id,'online' AS channel,COUNT(*) AS sales,SUM(quantity) AS units,SUM(total_iqd) AS revenue FROM owner_order_fulfillments WHERE status='delivered' AND delivered_at>=? AND delivered_at<=?${branchFilter} GROUP BY completed_by`, ...values);
    const ids = [...new Set([...qr, ...online].map(row => row.employee_id).filter(Boolean))]; const result = [];
    for (const id of ids) { const accountRow = await dbFirst(env, "SELECT name FROM accounts WHERE id=? UNION ALL SELECT name FROM staff_accounts WHERE id=? LIMIT 1", id, id); const rows = [...qr, ...online].filter(row => row.employee_id === id); result.push({ employeeId: id, employeeName: accountRow?.name || "Account", qrSales: Number(rows.find(row => row.channel === "qr")?.sales || 0), onlineFulfillments: Number(rows.find(row => row.channel === "online")?.sales || 0), sales: rows.reduce((sum, row) => sum + Number(row.sales || 0), 0), units: rows.reduce((sum, row) => sum + Number(row.units || 0), 0), revenueIqd: rows.reduce((sum, row) => sum + Number(row.revenue || 0), 0) }); }
    return json({ period: bounds, employees: result.sort((a, b) => b.revenueIqd - a.revenueIqd) });
  }

  return error("Phase 3 dashboard route not found.", 404);
}
