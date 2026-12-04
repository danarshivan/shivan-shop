import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { loadApiTestSource } from "./load-api-test-source.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const migration = async name => readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8");
const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON");
db.exec(await migration("0001_shared_store.sql"));
const now = new Date().toISOString();
const qr = webcrypto.randomUUID();
const customerId = "existing-customer-phase2";
const product = { id: "phase2-shared-product", name: "Reviewable blouse", names: { en: "Reviewable blouse", ku: "بلوزە", ar: "بلوزة" }, price: 48000, discount: 10, stock: 9, storeAvailability: "both", published: true, image: "/assets/branding/shivan-shop-launch.jpg", variants: [{ qrId: qr, color: "#101010", size: "M", stock: 9 }] };
const productValue = JSON.stringify([product]);
const onlineOrderId = "existing-online-order-phase2";
db.prepare("INSERT INTO accounts (id, identifier, name, role, password_salt, password_hash, created_at) VALUES (?, ?, ?, 'customer', ?, ?, ?)").run(customerId, "customer-phase2@example.test", "Existing Customer", "salt", "hash", now);
db.prepare("INSERT INTO shop_state (key,value,updated_at) VALUES ('shivan_shop_products',?,?)").run(productValue, now);
db.prepare("INSERT INTO orders (id,account_id,payload,created_at,updated_at) VALUES (?,?,?,?,?)").run(onlineOrderId, customerId, JSON.stringify({ id: onlineOrderId, userId: customerId, status: "pending", items: [{ productId: product.id, qty: 1 }] }), now, now);
for (const name of ["0005_staff_accounts.sql", "0006_pos_sales.sql", "0007_owner_branch_inventory.sql"]) db.exec(await migration(name));
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM product_branch_inventory").get().count, 2);
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM product_branch_inventory WHERE quantity IS NULL AND inventory_status='needs_review'").get().count, 2, "both starting branch rows remain unknown instead of being derived from shared stock");
db.exec(await migration("0008_owner_dashboard_phase2.sql"));
db.exec(await migration("0009_owner_dashboard_phase3.sql"));
assert.equal(db.prepare("SELECT value FROM shop_state WHERE key='shivan_shop_products'").get().value, productValue, "the additive migration leaves the shared product record byte-for-byte unchanged");
assert.equal(db.prepare("SELECT role FROM accounts WHERE id=?").get(customerId).role, "customer", "existing customer roles are preserved");
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders WHERE id=?").get(onlineOrderId).count, 1, "existing online orders are preserved");
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM pos_sales").get().count, 0, "Phase 2 uses separate in-store sales records");
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM owner_branch_thresholds").get().count, 2, "new thresholds are additive per store");
assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);

class MemoryD1 {
  constructor(database) { this.database = database; }
  prepare(sql) {
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      first: () => { const row = this.database.prepare(sql).get(...values); return row ? { ...row } : null; },
      all: () => ({ results: this.database.prepare(sql).all(...values).map(row => ({ ...row })) }),
      run: () => { const result = this.database.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
    };
  }
  batch(statements) {
    this.database.exec("BEGIN");
    try { const result = statements.map(statement => statement.run()); this.database.exec("COMMIT"); return result; }
    catch (exception) { this.database.exec("ROLLBACK"); throw exception; }
  }
}

const source = await loadApiTestSource();
const { onRequest } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const env = { DB: new MemoryD1(db), OWNER_SETUP_TOKEN: "phase2-isolated-test-token" };
async function request(path, { method = "GET", body, cookie = "" } = {}) {
  const headers = new Headers();
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (cookie) headers.set("Cookie", `shivan_session=${cookie}`);
  const response = await onRequest({ request: new Request(`https://shop.test/api/${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env });
  return { response, data: await response.json().catch(() => ({})) };
}
function sessionFrom(response) {
  const match = String(response.headers.get("Set-Cookie") || "").match(/(?:^|;\s*)shivan_session=([^;]+)/);
  assert.ok(match, "authenticated account receives a cookie session"); return decodeURIComponent(match[1]);
}
const setup = await request("auth/setup-owner", { method: "POST", body: { setupToken: env.OWNER_SETUP_TOKEN, name: "Main Owner", password: "phase2-owner-password-123" } });
assert.equal(setup.response.status, 201);
const ownerCookie = sessionFrom(setup.response);
const owner = await request("auth/me", { cookie: ownerCookie });
assert.equal(owner.data.account.role, "owner");
const customerSignup = await request("auth/signup", { method: "POST", body: { name: "Phase 2 Test Customer", identifier: "phase2-test-customer@example.test", password: "customer-password-123" } });
assert.equal(customerSignup.response.status, 201, "customer signup continues to work alongside the new dashboard");
const customerCookie = sessionFrom(customerSignup.response);
assert.equal((await request("owner-dashboard/v2/flag", { cookie: customerCookie })).response.status, 403, "customers cannot inspect the Phase 2 gate");
assert.equal((await request("owner-dashboard/v2/bootstrap", { cookie: customerCookie })).response.status, 403, "customers cannot enter the new dashboard");

const flagOff = await request("owner-dashboard/v2/flag", { cookie: ownerCookie });
assert.equal(flagOff.response.status, 200); assert.equal(flagOff.data.enabled, false, "Phase 2 shares the existing default-off flag");
assert.equal((await request("owner-dashboard/v2/bootstrap", { cookie: ownerCookie })).response.status, 403, "dashboard APIs stay gated while the flag is off");
const flagOn = await request("owner-dashboard/phase1/flag", { method: "PUT", cookie: ownerCookie, body: { enabled: true } });
assert.equal(flagOn.response.status, 200, "the test enables the existing gate only inside isolated memory D1");
db.prepare("DELETE FROM shop_state WHERE key='shivan_shop_products'").run();
const emptyCatalogBootstrap = await request("owner-dashboard/v2/bootstrap", { cookie: ownerCookie });
assert.equal(emptyCatalogBootstrap.response.status, 200, "a fresh isolated database without a catalog row opens the authorized dashboard");
assert.equal(emptyCatalogBootstrap.data.productCount, 0); assert.equal(emptyCatalogBootstrap.data.reviewCount, 0);
db.prepare("INSERT INTO shop_state (key,value,updated_at) VALUES ('shivan_shop_products',?,?)").run(productValue, now);
db.prepare("UPDATE shop_state SET value='invalid-json' WHERE key='shivan_shop_products'").run();
assert.equal((await request("owner-dashboard/v2/bootstrap", { cookie: ownerCookie })).response.status, 503, "a malformed saved catalog is still rejected rather than treated as an empty store");
db.prepare("UPDATE shop_state SET value=? WHERE key='shivan_shop_products'").run(productValue);

const createdStaff = await request("staff-accounts", { method: "POST", cookie: ownerCookie, body: { name: "Shop 1 Employee", identifier: "staff-phase2@example.test", password: "phase2-staff-password-123", branchId: "shop1", permissions: ["inventory", "reports"] } });
assert.equal(createdStaff.response.status, 201, "Main Owner can create a branch-assigned employee with scoped permissions");
const staffLogin = await request("auth/login", { method: "POST", body: { identifier: "staff-phase2@example.test", password: "phase2-staff-password-123" } });
assert.equal(staffLogin.response.status, 200); const staffCookie = sessionFrom(staffLogin.response);
const ownerBootstrap = await request("owner-dashboard/v2/bootstrap", { cookie: ownerCookie });
assert.equal(ownerBootstrap.response.status, 200); assert.deepEqual(ownerBootstrap.data.branches.map(x => x.id), ["shop1", "shop2"]);
assert.equal(ownerBootstrap.data.reviewCount, 2, "review count comes from actual catalog variants and unconfirmed branch rows");
const staffBootstrap = await request("owner-dashboard/v2/bootstrap", { cookie: staffCookie });
assert.equal(staffBootstrap.response.status, 200); assert.deepEqual(staffBootstrap.data.branches.map(x => x.id), ["shop1"], "employee dashboard returns only the assigned branch");
assert.equal(staffBootstrap.data.reviewCount, 1, "employee dashboard counts review work only for its assigned store");
assert.equal((await request("owner-dashboard/v2/inventory?branchId=shop2", { cookie: staffCookie })).response.status, 403, "employees cannot switch to another branch");
assert.equal((await request("owner-dashboard/v2/review", { cookie: staffCookie })).response.status, 403, "only the Main Owner can review unknown branch inventory");
assert.equal((await request("owner-dashboard/v2/transfers", { method: "POST", cookie: staffCookie, body: {} })).response.status, 403, "employees cannot transfer stock between branches");

const initialReview = await request("owner-dashboard/v2/review", { cookie: ownerCookie });
assert.equal(initialReview.data.needsReview, 2);
const unknownProducts = await request("owner-dashboard/v2/products?branchId=shop1", { cookie: ownerCookie });
assert.equal(unknownProducts.data.products[0].price, 48000);
assert.equal(unknownProducts.data.products[0].stock, null, "unknown stock is not rendered as zero before review");
assert.equal(unknownProducts.data.products[0].ownerV2BranchStock.shop1.inventoryStatus, "needs_review");
assert.equal(unknownProducts.data.products[0].ownerV2BranchStock.shop1.quantity, null);
assert.ok(initialReview.data.items.every(item => item.quantity === null && item.inventoryStatus === "needs_review"), "NULL review rows remain unknown");
const unknownScan = await request(`owner-dashboard/v2/scan?qr=${encodeURIComponent(qr)}`, { cookie: ownerCookie });
assert.equal(unknownScan.response.status, 200, JSON.stringify(unknownScan.data)); assert.equal(unknownScan.data.branches.shop1.quantity, null); assert.equal(unknownScan.data.branches.shop1.inventoryStatus, "needs_review");
const unreviewedSale = await request("owner-dashboard/v2/sales", { method: "POST", cookie: ownerCookie, body: { branchId: "shop1", productId: product.id, qrId: qr, quantity: 1, operationId: webcrypto.randomUUID() } });
assert.equal(unreviewedSale.response.status, 409, "unknown branch stock cannot be sold");
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM owner_branch_sales").get().count, 0);

for (const [branchId, quantity] of [["shop1", 6], ["shop2", 4]]) {
  const item = initialReview.data.items.find(row => row.branchId === branchId);
  const saved = await request("owner-dashboard/v2/review", { method: "PUT", cookie: ownerCookie, body: { productId: product.id, qrId: qr, branchId, quantity, expectedUpdatedAt: item.updatedAt, requestId: webcrypto.randomUUID() } });
  assert.equal(saved.response.status, 200, `Main Owner can explicitly confirm ${branchId}: ${JSON.stringify(saved.data)}`);
}
assert.equal((await request("owner-dashboard/v2/bootstrap", { cookie: ownerCookie })).data.reviewCount, 0);

// A malformed/legacy row that says confirmed but has NULL must still require review.
db.prepare("UPDATE product_branch_inventory SET quantity=NULL,inventory_status='confirmed' WHERE branch_id='shop2'").run();
const malformed = await request(`owner-dashboard/v2/scan?qr=${encodeURIComponent(qr)}`, { cookie: ownerCookie });
assert.equal(malformed.data.branches.shop2.quantity, null); assert.equal(malformed.data.branches.shop2.inventoryStatus, "needs_review", "confirmed NULL is never coerced to zero");
const reviewAgain = await request("owner-dashboard/v2/review", { cookie: ownerCookie });
const shop2Item = reviewAgain.data.items.find(row => row.branchId === "shop2");
const reConfirm = await request("owner-dashboard/v2/review", { method: "PUT", cookie: ownerCookie, body: { productId: product.id, qrId: qr, branchId: "shop2", quantity: 4, expectedUpdatedAt: shop2Item.updatedAt, requestId: webcrypto.randomUUID() } });
assert.equal(reConfirm.response.status, 200);

const ownerProductsBoth = await request("owner-dashboard/v2/products", { cookie: ownerCookie });
assert.equal(ownerProductsBoth.response.status, 200);
assert.equal(ownerProductsBoth.data.branchId, null);
assert.equal(ownerProductsBoth.data.products[0].price, 48000, "authorized product list includes the exact saved IQD price used by QR Inventory");
assert.deepEqual(ownerProductsBoth.data.products[0].ownerV2BranchStock.shop1, { inventoryStatus: "confirmed", quantity: 6, confirmedVariantCount: 1, totalVariants: 1 });
assert.deepEqual(ownerProductsBoth.data.products[0].ownerV2BranchStock.shop2, { inventoryStatus: "confirmed", quantity: 4, confirmedVariantCount: 1, totalVariants: 1 });
assert.equal(ownerProductsBoth.data.products[0].stock, null, "combined store view never substitutes shared legacy stock for branch totals");
const ownerProductsShop2 = await request("owner-dashboard/v2/products?branchId=shop2", { cookie: ownerCookie });
assert.equal(ownerProductsShop2.data.products[0].stock, 4, "selected store stock uses confirmed branch inventory, not the shared catalog stock of 9");
assert.deepEqual(ownerProductsShop2.data.products[0].ownerV2BranchIds, ["shop2"]);
const employeeProducts = await request("owner-dashboard/v2/products", { cookie: staffCookie });
assert.equal(employeeProducts.response.status, 200);
assert.equal(Object.hasOwn(employeeProducts.data.products[0], "price"), false, "employees without price permission do not receive prices");
assert.deepEqual(employeeProducts.data.products[0].ownerV2BranchIds, ["shop1"], "employee product data is scoped to its assigned branch");
assert.equal(employeeProducts.data.products[0].stock, 6);
assert.equal((await request("owner-dashboard/v2/products?branchId=shop2", { cookie: staffCookie })).response.status, 403, "employee product data cannot be switched to another branch");

const staffInventory = await request("owner-dashboard/v2/inventory?branchId=shop1", { cookie: staffCookie });
assert.equal(staffInventory.response.status, 200); assert.equal(staffInventory.data.items[0].quantity, 6);
assert.equal((await request(`owner-dashboard/v2/scan?qr=${encodeURIComponent(qr)}&branchId=shop2`, { cookie: staffCookie })).response.status, 403, "employees cannot spoof a scan branch");
const adjustId = webcrypto.randomUUID();
const adjusted = await request("owner-dashboard/v2/inventory/adjust", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", productId: product.id, qrId: qr, delta: -2, requestId: adjustId } });
assert.equal(adjusted.response.status, 200); assert.equal(adjusted.data.quantity, 4);
const replayAdjust = await request("owner-dashboard/v2/inventory/adjust", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", productId: product.id, qrId: qr, delta: -2, requestId: adjustId } });
assert.equal(replayAdjust.response.status, 200); assert.equal(replayAdjust.data.duplicate, true); assert.equal(replayAdjust.data.quantity, 4);
assert.equal((await request("owner-dashboard/v2/inventory/adjust", { method: "POST", cookie: staffCookie, body: { branchId: "shop2", productId: product.id, qrId: qr, delta: -1, requestId: webcrypto.randomUUID() } })).response.status, 403);
assert.equal((await request("owner-dashboard/v2/inventory/adjust", { method: "POST", cookie: staffCookie, body: { branchId: "shop1", productId: product.id, qrId: qr, delta: -9, requestId: webcrypto.randomUUID() } })).response.status, 409, "stock cannot go negative");

const transferId = webcrypto.randomUUID();
const transferBody = { productId: product.id, qrId: qr, fromBranchId: "shop1", toBranchId: "shop2", quantity: 3, operationId: transferId };
const transfer = await request("owner-dashboard/v2/transfers", { method: "POST", cookie: ownerCookie, body: transferBody });
assert.equal(transfer.response.status, 200); assert.equal(transfer.data.duplicate, false);
const replayTransfer = await request("owner-dashboard/v2/transfers", { method: "POST", cookie: ownerCookie, body: transferBody });
assert.equal(replayTransfer.response.status, 200); assert.equal(replayTransfer.data.duplicate, true);
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop1'").get().quantity, 1);
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop2'").get().quantity, 7);
const unsafeTransfer = await request("owner-dashboard/v2/transfers", { method: "POST", cookie: ownerCookie, body: { ...transferBody, operationId: webcrypto.randomUUID(), quantity: 2 } });
assert.equal(unsafeTransfer.response.status, 409, "an overdrawn transfer is rejected atomically");
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE branch_id='shop1'").get().quantity, 1);

const saleId = webcrypto.randomUUID();
const saleBody = { branchId: "shop1", productId: product.id, qrId: qr, quantity: 1, operationId: saleId };
const sale = await request("owner-dashboard/v2/sales", { method: "POST", cookie: staffCookie, body: saleBody });
assert.equal(sale.response.status, 200); assert.equal(sale.data.confirmed, true); assert.equal(sale.data.remainingStock, 0);
const replaySale = await request("owner-dashboard/v2/sales", { method: "POST", cookie: staffCookie, body: saleBody });
assert.equal(replaySale.response.status, 200); assert.equal(replaySale.data.duplicate, true);
assert.equal((await request("owner-dashboard/v2/sales", { method: "POST", cookie: staffCookie, body: { ...saleBody, operationId: webcrypto.randomUUID() } })).response.status, 409, "an out-of-stock sale is rejected");
assert.equal((await request("owner-dashboard/v2/sales", { method: "POST", cookie: ownerCookie, body: { ...saleBody, operationId: webcrypto.randomUUID(), branchId: undefined } })).response.status, 400, "Main Owner sale requires an explicit branch choice");
const employeeSales = await request("owner-dashboard/v2/sales", { cookie: staffCookie });
assert.equal(employeeSales.response.status, 200); assert.equal(employeeSales.data.sales.length, 1); assert.ok(employeeSales.data.sales.every(row => row.branchId === "shop1"), "employee sales report is branch-isolated");
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM owner_branch_sales").get().count, 1);
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM pos_sales").get().count, 0, "branch POS remains separate from the legacy POS table");
assert.equal(db.prepare("SELECT value FROM shop_state WHERE key='shivan_shop_products'").get().value, productValue, "branch adjustments, transfers, and sales do not rewrite the shared catalog or QR records");
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders WHERE id=?").get(onlineOrderId).count, 1, "online order records remain unchanged");
assert.ok(db.prepare("SELECT COUNT(*) AS count FROM owner_activity_log WHERE actor_id=?").get(createdStaff.data.account.id).count >= 2, "employee stock changes are audited");
assert.ok(db.prepare("SELECT COUNT(*) AS count FROM owner_activity_log WHERE action LIKE 'branch_inventory.transfer_%'").get().count >= 2, "both transfer legs are audited");
assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const ui = await readFile(new URL("../owner-dashboard-v2.js", import.meta.url), "utf8");
const css = await readFile(new URL("../owner-dashboard-v2.css", import.meta.url), "utf8");
const build = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
assert.match(html, /owner-dashboard-v2\.js/); assert.match(html, /owner-dashboard-v2\.css/);
assert.match(html, /item.ownerV2InventoryVisible===true[\s\S]*?item.ownerV2BranchStock/, "new dashboard product cards read branch-specific inventory and preserve unknown states");
assert.match(html, /section==="phase2"/); assert.match(ui, /ownerV2FeatureEnabled/); assert.match(ui, /getUserMedia\(\{ video: \{ facingMode: \{ ideal: "environment" \}/);
assert.match(ui, /setTab\("scan"\); return true/); assert.match(ui, /ownerV2SaveReview/);
assert.match(ui, /state.productsLoading || state.productsBranchId !== selectedBranch()/, "Products never show totals cached for the previously selected store"); assert.match(ui, /ownerV2SubmitTransfer/);
assert.match(css, /grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/); assert.match(css, /safe-area-inset-bottom/); assert.match(build, /owner-dashboard-v2\.js/);
assert.match(css, /@media\(max-width:350px\)[\s\S]*?white-space:nowrap/, "the centered dashboard wordmark stays on one line at the 320px breakpoint");
assert.match(css, /@media\(min-width:700px\)[\s\S]*?\.app\.owner-v2-active\{max-width:1100px/, "the Owner shell expands cleanly for desktop dashboard layouts");
console.log("PASS Phase 2 migration preservation, default-off server gate, Main Owner review, NULL safety, branch isolation, atomic adjustments/transfers/sales, duplicate protection, audit history, and dashboard asset wiring");
db.close();
