import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { loadApiTestSource } from "./load-api-test-source.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON");
const migration = async name => readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8");
db.exec(await migration("0001_shared_store.sql"));
const now = new Date().toISOString();
const qr = webcrypto.randomUUID();
const productId = "phase3-shared-blouse";
const product = { id: productId, name: "Navy blouse", names: { en: "Navy blouse", ku: "بلوزە", ar: "بلوزة" }, price: 12000, discount: 20, stock: 10, storeAvailability: "both", published: true, image: "/product.jpg", variants: [{ qrId: qr, color: "Navy", size: "M", stock: 10 }] };
const productsJson = JSON.stringify([product]);
db.prepare("INSERT INTO accounts (id,identifier,name,role,password_salt,password_hash,created_at) VALUES ('phase3-customer-id','phase3-customer@example.test','Phase 3 Customer','customer','salt','hash',?)").run(now);
db.prepare("INSERT INTO shop_state (key,value,updated_at) VALUES ('shivan_shop_products',?,?)").run(productsJson, now);
const orderId = "phase3-two-branch-order";
const savedLine = { productId, qrId: qr, qty: 3, price: 12000, originalPrice: 15000, discount: 20, size: "M", color: "Navy", name: "Navy blouse", image: "/product.jpg" };
const payload = { id: orderId, userId: "phase3-customer-id", status: "Processing", createdAt: now, name: "Phase 3 Customer", phone: "07500000000", address: "Erbil", deliveryMethod: "Standard", deliveryFee: 0, paymentMethod: "visa", items: [savedLine] };
db.prepare("INSERT INTO orders (id,account_id,payload,created_at,updated_at) VALUES (?,?,?,?,?)").run(orderId, "phase3-customer-id", JSON.stringify(payload), now, now);
for (const name of ["0005_staff_accounts.sql", "0006_pos_sales.sql", "0007_owner_branch_inventory.sql", "0008_owner_dashboard_phase2.sql", "0009_owner_dashboard_phase3.sql"]) db.exec(await migration(name));
assert.equal(db.prepare("SELECT value FROM shop_state WHERE key='shivan_shop_products'").get().value, productsJson, "the Phase 3 migration preserves the catalog JSON exactly");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders").get().n, 1, "the migration preserves the existing online order");
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop1'").get().quantity, null, "unknown inventory remains NULL");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_inventory_cost_states").get().n, 0, "unknown inventory does not receive invented cost state");

class MemoryD1 {
  constructor(database) { this.database = database; }
  prepare(sql) { let values = []; return { bind(...args) { values = args; return this; }, first: () => { const row = this.database.prepare(sql).get(...values); return row ? { ...row } : null; }, all: () => ({ results: this.database.prepare(sql).all(...values).map(row => ({ ...row })) }), run: () => { const result = this.database.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; } }; }
  batch(statements) { this.database.exec("BEGIN"); try { const result = statements.map(statement => statement.run()); this.database.exec("COMMIT"); return result; } catch (exception) { this.database.exec("ROLLBACK"); throw exception; } }
}
const source = await loadApiTestSource();
const { onRequest } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const env = { DB: new MemoryD1(db), OWNER_SETUP_TOKEN: "phase3-isolated-token" };
async function request(path, { method = "GET", body, cookie = "" } = {}) {
  const headers = new Headers(); if (body !== undefined) headers.set("Content-Type", "application/json"); if (cookie) headers.set("Cookie", `shivan_session=${cookie}`);
  const response = await onRequest({ request: new Request(`https://shop.test/api/${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env });
  return { response, data: await response.json().catch(() => ({})) };
}
const uuid = () => webcrypto.randomUUID();
function sessionFrom(response) { const match = String(response.headers.get("Set-Cookie") || "").match(/(?:^|;\s*)shivan_session=([^;]+)/); assert.ok(match, "auth returns a session cookie"); return decodeURIComponent(match[1]); }
const setup = await request("auth/setup-owner", { method: "POST", body: { setupToken: env.OWNER_SETUP_TOKEN, name: "Main Owner", password: "phase3-owner-password-123" } });
assert.equal(setup.response.status, 201); const ownerCookie = sessionFrom(setup.response);
const off = await request("owner-dashboard/v2/flag", { cookie: ownerCookie }); assert.equal(off.response.status, 200); assert.equal(off.data.enabled, false, "the new dashboard remains disabled by default");
assert.equal((await request("owner-dashboard/v2/phase3/orders", { cookie: ownerCookie })).response.status, 403, "Phase 3 routes remain behind the default-off gate");
const customerCookie = sessionFrom((await request("auth/signup", { method: "POST", body: { name: "Customer", identifier: "phase3-isolated-customer@example.test", password: "customer-password-123" } })).response);
assert.equal((await request("owner-dashboard/phase1/flag", { cookie: customerCookie })).response.status, 403, "customers cannot inspect the feature gate");

const flag = await request("owner-dashboard/phase1/flag", { method: "PUT", cookie: ownerCookie, body: { enabled: true } }); assert.equal(flag.response.status, 200, "the feature gate is enabled only in this isolated in-memory database");
const employeeResult = await request("staff-accounts", { method: "POST", cookie: ownerCookie, body: { name: "Shop 1 Employee", identifier: "phase3-staff@example.test", password: "phase3-staff-password-123", branchId: "shop1", permissions: ["inventory", "reports"] } });
assert.equal(employeeResult.response.status, 201); const employeeId = employeeResult.data.account.id;
const login = await request("auth/login", { method: "POST", body: { identifier: "phase3-staff@example.test", password: "phase3-staff-password-123" } }); assert.equal(login.response.status, 200); const staffCookie = sessionFrom(login.response);
const permissions = ["orders", "sales", "reports", "expenses", "cash_register", "suppliers", "purchases", "invoices", "performance"];
assert.equal((await request("owner-dashboard/v2/phase3/permissions", { cookie: customerCookie })).response.status, 403);
assert.equal((await request("owner-dashboard/v2/phase3/permissions", { method: "PUT", cookie: staffCookie, body: { staffId: employeeId, permissions, requestId: uuid() } })).response.status, 403, "only Main Owner can grant employee permissions");
assert.equal((await request("owner-dashboard/v2/phase3/permissions", { method: "PUT", cookie: ownerCookie, body: { staffId: employeeId, permissions, requestId: uuid() } })).response.status, 200);
assert.equal((await request("owner-dashboard/v2/phase3/orders", { cookie: customerCookie })).response.status, 403, "customers cannot access order management even with a valid customer session");

const review = await request("owner-dashboard/v2/review", { cookie: ownerCookie }); assert.equal(review.data.items.length, 2);
for (const branchId of ["shop1", "shop2"]) {
  const row = review.data.items.find(item => item.branchId === branchId); assert.equal(row.quantity, null);
  assert.equal((await request("owner-dashboard/v2/review", { method: "PUT", cookie: ownerCookie, body: { productId, qrId: qr, branchId, quantity: 5, expectedUpdatedAt: row.updatedAt, requestId: uuid() } })).response.status, 200);
}
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_inventory_cost_states WHERE unpriced_quantity=5").get().n, 2, "measured stock starts as unpriced rather than using catalog prices");
const ownerOrders = await request("owner-dashboard/v2/phase3/orders", { cookie: ownerCookie }); assert.equal(ownerOrders.response.status, 200); assert.equal(ownerOrders.data.orders.length, 1);
assert.equal(ownerOrders.data.orders[0].lines[0].remainingQuantity, 3);
assert.equal(ownerOrders.data.orders[0].lines[0].candidates.length, 2, "the order may be split across its saved branch assignments");
const staffOrders = await request("owner-dashboard/v2/phase3/orders", { cookie: staffCookie }); assert.equal(staffOrders.response.status, 200); assert.deepEqual(staffOrders.data.orders[0].lines[0].candidates.map(item => item.branchId), ["shop1"], "employee order data is branch-isolated");
assert.equal((await request("owner-dashboard/v2/phase3/orders?branchId=shop2", { cookie: staffCookie })).response.status, 403);
assert.equal((await request("owner-dashboard/v2/phase3/expenses?branchId=shop2", { cookie: staffCookie })).response.status, 403);
assert.equal((await request("owner-dashboard/v2/phase3/orders/fulfill", { method: "POST", cookie: staffCookie, body: { orderId, lineIndex: 0, branchId: "shop2", quantity: 1, requestId: uuid() } })).response.status, 403, "employee cannot reserve another branch stock");

const reserve1 = { orderId, lineIndex: 0, branchId: "shop1", quantity: 2, requestId: uuid() };
const reserved1 = await request("owner-dashboard/v2/phase3/orders/fulfill", { method: "POST", cookie: staffCookie, body: reserve1 }); assert.equal(reserved1.response.status, 200, JSON.stringify(reserved1.data));
assert.equal((await request("owner-dashboard/v2/phase3/orders/fulfill", { method: "POST", cookie: staffCookie, body: reserve1 })).data.duplicate, true, "reservation retries are idempotent");
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop1'").get().quantity, 3, "reservation deducts stock atomically");
assert.equal((await request("owner-dashboard/v2/phase3/orders/fulfill", { method: "POST", cookie: ownerCookie, body: { ...reserve1, branchId: "shop2", quantity: 2, requestId: uuid() } })).response.status, 409, "cannot reserve more than the saved order line");
const reserve2 = { orderId, lineIndex: 0, branchId: "shop2", quantity: 1, requestId: uuid() };
const reserved2 = await request("owner-dashboard/v2/phase3/orders/fulfill", { method: "POST", cookie: ownerCookie, body: reserve2 }); assert.equal(reserved2.response.status, 200, "Main Owner can allocate the remainder to the second branch");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_order_fulfillments WHERE order_id=? AND status='reserved'").get(orderId).n, 2);
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop2'").get().quantity, 4);

const fulfillment1 = reserved1.data.fulfillmentId;
const processingRequest = uuid();
const processingResult = await request("owner-dashboard/v2/phase3/orders/status", { method: "POST", cookie: staffCookie, body: { fulfillmentId: fulfillment1, expectedStatus: "reserved", status: "processing", requestId: processingRequest } }); assert.equal(processingResult.response.status, 200, JSON.stringify(processingResult.data));
assert.equal((await request("owner-dashboard/v2/phase3/orders/status", { method: "POST", cookie: staffCookie, body: { fulfillmentId: fulfillment1, expectedStatus: "reserved", status: "processing", requestId: processingRequest } })).data.duplicate, true, "status transition retry is idempotent");
assert.equal((await request("owner-dashboard/v2/phase3/orders/status", { method: "POST", cookie: staffCookie, body: { fulfillmentId: fulfillment1, expectedStatus: "processing", status: "shipped", requestId: uuid() } })).response.status, 200);
assert.equal((await request("owner-dashboard/v2/phase3/orders/status", { method: "POST", cookie: staffCookie, body: { fulfillmentId: fulfillment1, expectedStatus: "shipped", status: "delivered", requestId: uuid() } })).response.status, 200);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_invoice_records WHERE source_type='online_fulfillment'").get().n, 1, "delivery issues one branch-specific invoice");
assert.equal((await request("owner-dashboard/v2/phase3/invoices", { cookie: staffCookie })).data.invoices.length, 1);
const invoice = (await request("owner-dashboard/v2/phase3/invoices", { cookie: staffCookie })).data.invoices[0];
assert.equal((await request(`owner-dashboard/v2/phase3/invoices/${invoice.id}`, { cookie: ownerCookie })).response.status, 200);
const fulfillment2 = reserved2.data.fulfillmentId;
for (const [expectedStatus, status] of [["reserved", "processing"], ["processing", "shipped"], ["shipped", "delivered"]]) assert.equal((await request("owner-dashboard/v2/phase3/orders/status", { method: "POST", cookie: ownerCookie, body: { fulfillmentId: fulfillment2, expectedStatus, status, requestId: uuid() } })).response.status, 200);
const shop2Invoice = (await request("owner-dashboard/v2/phase3/invoices?branchId=shop2", { cookie: ownerCookie })).data.invoices[0]; assert.ok(shop2Invoice);
assert.equal((await request(`owner-dashboard/v2/phase3/invoices/${shop2Invoice.id}`, { cookie: staffCookie })).response.status, 403, "employee cannot open an invoice from another branch");

// A cancelled reservation restores exact stock and permits a later reservation.
const cancelOrderId = "phase3-cancel-order";
db.prepare("INSERT INTO orders (id,account_id,payload,created_at,updated_at) VALUES (?,?,?,?,?)").run(cancelOrderId, "phase3-customer-id", JSON.stringify({ id: cancelOrderId, status: "pending", items: [{ ...savedLine, qty: 1 }] }), now, now);
const cancelReserve = await request("owner-dashboard/v2/phase3/orders/fulfill", { method: "POST", cookie: staffCookie, body: { orderId: cancelOrderId, lineIndex: 0, branchId: "shop1", quantity: 1, requestId: uuid() } }); assert.equal(cancelReserve.response.status, 200);
const cancelRequest = uuid();
assert.equal((await request("owner-dashboard/v2/phase3/orders/status", { method: "POST", cookie: staffCookie, body: { fulfillmentId: cancelReserve.data.fulfillmentId, expectedStatus: "reserved", status: "cancelled", requestId: cancelRequest } })).response.status, 200);
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop1'").get().quantity, 3, "cancellation restores reserved stock exactly");
assert.equal((await request("owner-dashboard/v2/phase3/orders/status", { method: "POST", cookie: staffCookie, body: { fulfillmentId: cancelReserve.data.fulfillmentId, expectedStatus: "reserved", status: "cancelled", requestId: cancelRequest } })).data.duplicate, true);

// Cash movements are atomic, branch-local, and the close trigger writes one audit row.
const openRequest = uuid();
const opened = await request("owner-dashboard/v2/phase3/cash-register/open", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", openingBalanceIqd: 10000, requestId: openRequest } }); assert.equal(opened.response.status, 200);
assert.equal((await request("owner-dashboard/v2/phase3/cash-register/open", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", openingBalanceIqd: 10000, requestId: openRequest } })).data.duplicate, true);
const saleId = uuid(); const saleBody = { branchId: "shop1", productId, qrId: qr, quantity: 1, paymentMethod: "cash", operationId: saleId };
const sale = await request("owner-dashboard/v2/sales", { method: "POST", cookie: staffCookie, body: saleBody }); assert.equal(sale.response.status, 200, JSON.stringify(sale.data));
assert.equal((await request("owner-dashboard/v2/sales", { method: "POST", cookie: staffCookie, body: saleBody })).data.duplicate, true, "QR sale retries do not duplicate stock or revenue");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_invoice_records WHERE source_type='qr_sale'").get().n, 1);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_cash_movements WHERE movement_type='sale'").get().n, 1);
assert.equal((await request("owner-dashboard/v2/sales", { method: "POST", cookie: staffCookie, body: { ...saleBody, quantity: 100, operationId: uuid() } })).response.status, 409, "sale cannot drive stock negative");
const expenseRequest = uuid();
assert.equal((await request("owner-dashboard/v2/phase3/expenses", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", category: "electricity", description: "Test meter", amountIqd: 500, paymentMethod: "cash", requestId: expenseRequest } })).response.status, 200);
assert.equal((await request("owner-dashboard/v2/phase3/expenses", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", category: "electricity", description: "Test meter", amountIqd: 500, paymentMethod: "cash", requestId: expenseRequest } })).data.duplicate, true);
const depositRequest = uuid();
assert.equal((await request("owner-dashboard/v2/phase3/cash-register/movement", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", direction: "in", type: "deposit", amountIqd: 250, requestId: depositRequest } })).response.status, 200);
const expectedTill = 10000 + Number(sale.data.sale.total) - 500 + 250;
const closeRequest = uuid();
const closed = await request("owner-dashboard/v2/phase3/cash-register/close", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", registerId: opened.data.registerId, closingCountIqd: expectedTill - 50, requestId: closeRequest } }); assert.equal(closed.response.status, 200, JSON.stringify(closed.data));
assert.equal(closed.data.expectedBalanceIqd, expectedTill, "close computes balance from all committed movements"); assert.equal(closed.data.discrepancyIqd, -50);
assert.equal((await request("owner-dashboard/v2/phase3/cash-register/close", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", registerId: opened.data.registerId, closingCountIqd: expectedTill - 50, requestId: closeRequest } })).data.duplicate, true);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_cash_register_open_audit WHERE request_id=? AND action='closed'").get(closeRequest).n, 1, "a register close creates exactly one trigger audit record");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_activity_log WHERE request_id=? AND action='cash_register.closed'").get(closeRequest).n, 1, "a register close creates exactly one activity record");

const supplier = await request("owner-dashboard/v2/phase3/suppliers", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", name: "Actual Supplier", contactName: "Contact", phone: "07500000000", email: "", notes: "", requestId: uuid() } }); assert.equal(supplier.response.status, 200);
const supplierList = await request("owner-dashboard/v2/phase3/suppliers?branchId=shop1", { cookie: staffCookie }); assert.equal(supplierList.data.suppliers.length, 1);
const purchaseBody = { branchId: "shop1", supplierId: supplier.data.supplierId, supplierInvoiceNumber: "INV-REAL-COST-1", lines: [{ productId, qrId: qr, quantity: 2, unitCostIqd: 4000 }], requestId: uuid() };
const purchase = await request("owner-dashboard/v2/phase3/purchases", { method: "POST", cookie: staffCookie, body: purchaseBody }); assert.equal(purchase.response.status, 200, JSON.stringify(purchase.data));
const beforeReceipt = db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop1'").get().quantity;
const purchaseView = await request("owner-dashboard/v2/phase3/purchases?branchId=shop1", { cookie: staffCookie }); const item = purchaseView.data.purchases[0].lines[0];
const receiptBody = { purchaseId: purchase.data.purchaseId, itemId: item.id, quantity: 2, requestId: uuid() };
assert.equal((await request("owner-dashboard/v2/phase3/purchases/receive", { method: "POST", cookie: staffCookie, body: receiptBody })).response.status, 200);
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop1'").get().quantity, beforeReceipt + 2, "inventory changes only after an explicit receipt");
assert.equal((await request("owner-dashboard/v2/phase3/purchases/receive", { method: "POST", cookie: staffCookie, body: receiptBody })).data.duplicate, true, "receipt retry does not add stock twice");
assert.equal((await request("owner-dashboard/v2/phase3/purchases/pay", { method: "POST", cookie: staffCookie, body: { purchaseId: purchase.data.purchaseId, amountIqd: 3000, paymentMethod: "visa", requestId: uuid() } })).response.status, 200);
assert.equal((await request("owner-dashboard/v2/phase3/purchases/pay", { method: "POST", cookie: staffCookie, body: { purchaseId: purchase.data.purchaseId, amountIqd: 6000, paymentMethod: "visa", requestId: uuid() } })).response.status, 409, "payments cannot exceed actual invoice balances");
const supplierAfter = await request("owner-dashboard/v2/phase3/suppliers?branchId=shop1", { cookie: staffCookie }); assert.equal(supplierAfter.data.suppliers[0].balanceIqd, 5000);
const knownCostOperation = uuid();
const knownCostSale = await request("owner-dashboard/v2/sales", { method: "POST", cookie: staffCookie, body: { ...saleBody, paymentMethod: "visa", operationId: knownCostOperation } }); assert.equal(knownCostSale.response.status, 200, JSON.stringify(knownCostSale.data));
const savedSale = db.prepare("SELECT cost_iqd,cost_unknown_quantity FROM owner_branch_sales WHERE operation_id=?").get(knownCostOperation);
assert.equal(savedSale.cost_iqd, 4000, "a real received purchase invoice supplies the sale's FIFO unit cost"); assert.equal(savedSale.cost_unknown_quantity, 0);
const report = await request("owner-dashboard/v2/phase3/reports?branchId=shop1&period=day", { cookie: staffCookie }); assert.equal(report.response.status, 200);
assert.ok(report.data.costUnknownUnits >= 1, "old inventory costs remain unknown and are not guessed from retail price"); assert.equal(report.data.netProfitIqd, null, "net profit is withheld while any sold unit lacks purchase cost");
assert.ok(report.data.revenueIqd > 0); assert.equal(report.data.expensesIqd, 500);
const sales = await request("owner-dashboard/v2/phase3/sales?branchId=shop1&period=day", { cookie: staffCookie }); assert.equal(sales.response.status, 200); assert.ok(sales.data.sales.some(row => row.channel === "qr")); assert.ok(sales.data.sales.some(row => row.channel === "online"));
const performance = await request("owner-dashboard/v2/phase3/performance?branchId=shop1&period=day", { cookie: staffCookie }); assert.equal(performance.response.status, 200); assert.ok(performance.data.employees.some(row => row.employeeId === employeeId && row.units > 0));
assert.equal((await request("owner-dashboard/v2/phase3/performance?branchId=shop2", { cookie: staffCookie })).response.status, 403);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_branch_sales WHERE sales_channel='qr'").get().n, 2, "QR and online transactions remain separate");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pos_sales").get().n, 0, "the legacy POS table is not repurposed");
assert.equal(db.prepare("SELECT value FROM shop_state WHERE key='shivan_shop_products'").get().value, productsJson, "sales and purchasing do not rewrite the shared product catalog");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders").get().n, 2, "fulfillment does not replace or delete customer orders");
assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
const ui = await readFile(new URL("../owner-dashboard-v2.js", import.meta.url), "utf8");
const css = await readFile(new URL("../owner-dashboard-v2.css", import.meta.url), "utf8");
assert.match(ui, /ownerV2FulfillmentBranchChanged/); assert.match(ui, /line\.fulfillments/); assert.match(ui, /ownerV2CloseCashRegister/);
assert.match(ui, /invoice\.actorName/);
assert.match(css, /owner-v2-p3-reserve/); assert.match(css, /@media print[\s\S]*?owner-v2-p3-invoice/);
console.log("PASS Phase 3 isolated migration, gated APIs, branch permissions, split order fulfillment, status/cancellation idempotency, cash ledger, expenses, suppliers, receipts, payments, invoices, cost-safe reports, employee performance, data preservation, and database integrity");
db.close();
