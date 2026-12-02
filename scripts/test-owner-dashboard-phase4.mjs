import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { loadApiTestSource } from "./load-api-test-source.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON");
const migration = name => readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8");
db.exec(await migration("0001_shared_store.sql"));

const uuid = () => webcrypto.randomUUID();
const now = new Date().toISOString();
const oldTime = new Date(Date.now() - 60 * 86400000).toISOString();
const baselineCustomerId = "phase4-existing-customer";
const baselineQr = uuid();
const baselineProduct = { id: "phase4-existing-product", name: "Saved blouse", price: 9000, stock: 7, category: "tops", storeAvailability: "both", variants: [{ qrId: baselineQr, color: "Navy", size: "M", stock: 7 }] };
const baselineProducts = JSON.stringify([baselineProduct]);
const baselineOrder = { id: "phase4-existing-order", userId: baselineCustomerId, status: "Processing", name: "Saved customer", items: [{ productId: baselineProduct.id, qrId: baselineQr, qty: 1, price: 9000 }], total: 9000 };
db.prepare("INSERT INTO accounts (id,identifier,name,role,password_salt,password_hash,created_at) VALUES (?,?,?,'customer','salt','hash',?)").run(baselineCustomerId, "phase4-existing@example.test", "Saved customer", now);
db.prepare("INSERT INTO shop_state (key,value,updated_at) VALUES ('shivan_shop_products',?,?)").run(baselineProducts, now);
db.prepare("INSERT INTO orders (id,account_id,payload,created_at,updated_at) VALUES (?,?,?,?,?)").run(baselineOrder.id, baselineCustomerId, JSON.stringify(baselineOrder), now, now);
for (const name of ["0002_fib_payments.sql", "0003_owner_push_subscriptions.sql", "0004_customer_push_subscriptions.sql", "0005_staff_accounts.sql", "0006_pos_sales.sql", "0007_owner_branch_inventory.sql", "0008_owner_dashboard_phase2.sql", "0009_owner_dashboard_phase3.sql", "0010_owner_dashboard_phase4.sql"]) db.exec(await migration(name));
assert.equal(db.prepare("SELECT value FROM shop_state WHERE key='shivan_shop_products'").get().value, baselineProducts, "the full additive migration chain leaves existing product data byte-for-byte intact");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders WHERE id=?").get(baselineOrder.id).n, 1, "the migration preserves existing customer orders");
assert.equal(db.prepare("SELECT role FROM accounts WHERE id=?").get(baselineCustomerId).role, "customer", "the migration preserves customer roles");
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE product_id=? AND variant_qr_id=? AND branch_id='shop1'").get(baselineProduct.id, baselineQr).quantity, null, "legacy branch stock remains unknown rather than being guessed");
assert.equal(db.prepare("SELECT enabled FROM owner_dashboard_flags WHERE flag='phase1'").get().enabled, 0, "the new Owner Dashboard remains off by default");
assert.equal(db.prepare("SELECT rewards_enabled,earning_points,earning_spend_iqd,point_value_iqd,minimum_redeem_points,points_expire_days,exchange_enabled,exchange_period_days FROM owner_phase4_settings WHERE singleton=1").get().rewards_enabled, 0, "rewards are disabled without invented rates");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_promo_codes").get().n, 0);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer_loyalty_ledger").get().n, 0);
assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);

class MemoryD1 {
  constructor(database) { this.database = database; }
  prepare(sql) { let values = []; return { bind(...args) { values = args; return this; }, first: () => { const row = this.database.prepare(sql).get(...values); return row ? { ...row } : null; }, all: () => ({ results: this.database.prepare(sql).all(...values).map(row => ({ ...row })) }), run: () => { const result = this.database.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; } }; }
  batch(statements) { this.database.exec("BEGIN"); try { const results = statements.map(statement => statement.run()); this.database.exec("COMMIT"); return results; } catch (error) { this.database.exec("ROLLBACK"); throw error; } }
}
const source = await loadApiTestSource();
const apiUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const { onRequest, preparePhase4OrderTerms } = await import(apiUrl);
const env = { DB: new MemoryD1(db), OWNER_SETUP_TOKEN: "phase4-isolated-owner-token" };
async function request(path, { method = "GET", body, cookie = "" } = {}) {
  const headers = new Headers(); if (body !== undefined) headers.set("Content-Type", "application/json"); if (cookie) headers.set("Cookie", `shivan_session=${cookie}`);
  const response = await onRequest({ request: new Request(`https://phase4.test/api/${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env });
  return { response, data: await response.json().catch(() => ({})) };
}
function sessionFrom(response) { const match = String(response.headers.get("Set-Cookie") || "").match(/(?:^|;\s*)shivan_session=([^;]+)/); assert.ok(match, "authentication returns a session cookie"); return decodeURIComponent(match[1]); }
const setup = await request("auth/setup-owner", { method: "POST", body: { setupToken: env.OWNER_SETUP_TOKEN, name: "Phase 4 Main Owner", password: "phase4-owner-password-123" } });
assert.equal(setup.response.status, 201); const ownerCookie = sessionFrom(setup.response); const ownerId = setup.data.account.id;
assert.equal((await request("owner-dashboard/v2/phase4/config", { cookie: ownerCookie })).response.status, 403, "Phase 4 owner screens remain gated while the new dashboard flag is off");
const flag = await request("owner-dashboard/phase1/flag", { method: "PUT", cookie: ownerCookie, body: { enabled: true } }); assert.equal(flag.response.status, 200, "only the isolated test database enables the existing feature flag");
const defaultConfig = await request("owner-dashboard/v2/phase4/config", { cookie: ownerCookie }); assert.equal(defaultConfig.response.status, 200);
assert.equal(defaultConfig.data.config.rewards_enabled, 0); assert.equal(defaultConfig.data.config.earning_points, null); assert.equal(defaultConfig.data.config.point_value_iqd, null); assert.equal(defaultConfig.data.config.exchange_enabled, 0);
const blankEnable = await request("owner-dashboard/v2/phase4/config", { method: "PUT", cookie: ownerCookie, body: { rewardsEnabled: true, exchangeEnabled: false, requestId: uuid() } }); assert.equal(blankEnable.response.status, 400, "rewards cannot be enabled with implicit or missing rates");
assert.equal((await request("phase4/rewards")).response.status, 401, "reward history requires an authenticated customer session");

const product1Qr = uuid(), product2Qr = uuid();
const products = [
  { id: "phase4-tops", name: "Saved Top", price: 10000, stock: 100, category: "tops", storeAvailability: "both", published: true, variants: [{ qrId: product1Qr, color: "Navy", size: "M", stock: 100 }] },
  { id: "phase4-jacket", name: "Saved Jacket", price: 12000, stock: 100, category: "jackets", storeAvailability: "both", published: true, variants: [{ qrId: product2Qr, color: "Black", size: "L", stock: 100 }] },
];
db.prepare("INSERT INTO shop_state (key,value,updated_at) VALUES ('shivan_shop_products',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run(JSON.stringify(products), now);
for (const product of products) for (const branchId of ["shop1", "shop2"]) db.prepare("UPDATE product_branch_inventory SET quantity=100,inventory_status='confirmed',updated_at=? WHERE product_id=? AND variant_qr_id=? AND branch_id=?").run(now, product.id, product.variants[0].qrId, branchId);

const customerAResponse = await request("auth/signup", { method: "POST", body: { name: "Phase 4 Customer A", identifier: "phase4-customer-a@example.test", password: "phase4-customer-password-123" } }); assert.equal(customerAResponse.response.status, 201); const customerACookie = sessionFrom(customerAResponse.response); const customerAId = customerAResponse.data.account.id;
const customerBResponse = await request("auth/signup", { method: "POST", body: { name: "Phase 4 Customer B", identifier: "phase4-customer-b@example.test", password: "phase4-customer-password-123" } }); assert.equal(customerBResponse.response.status, 201); const customerBCookie = sessionFrom(customerBResponse.response); const customerBId = customerBResponse.data.account.id;
assert.equal((await request("owner-dashboard/v2/phase4/config", { cookie: customerACookie })).response.status, 403, "customers cannot access Phase 4 Owner settings");
assert.equal((await request("owner-dashboard/v2/phase4/promos", { method: "POST", cookie: customerACookie, body: { code: "FORGED", discountType: "fixed", amount: 1000, startsAt: now, expiresAt: new Date(Date.now() + 3600000).toISOString(), requestId: uuid() } })).response.status, 403, "customers cannot create promotions");

const rewardsConfig = { rewardsEnabled: true, earningPoints: 1, earningSpendIqd: 1000, pointValueIqd: 100, minimumRedeemPoints: 5, pointsExpireDays: 30, combineProductDiscounts: true, combinePromotions: true, combinePoints: true, exchangeEnabled: false, exchangePeriodDays: "", requestId: uuid() };
assert.equal((await request("owner-dashboard/v2/phase4/config", { method: "PUT", cookie: ownerCookie, body: rewardsConfig })).response.status, 200, "Main Owner can explicitly configure rewards and combination rules");
const savedConfig = await request("owner-dashboard/v2/phase4/config", { cookie: ownerCookie }); assert.equal(savedConfig.data.config.rewards_enabled, 1); assert.equal(savedConfig.data.config.points_expire_days, 30); assert.equal(savedConfig.data.config.exchange_enabled, 0, "exchanges remain off until separately configured and activated");
assert.equal((await request("owner-dashboard/v2/phase4/config", { method: "PUT", cookie: customerACookie, body: { ...rewardsConfig, requestId: uuid() } })).response.status, 403, "a customer cannot change rewards or exchange settings");
assert.equal((await request("owner-dashboard/v2/phase4/exchanges", { cookie: ownerCookie })).data.enabled, false, "the exchange API enforces the default-off setting");

function createPromo(code, extra = {}) {
  return request("owner-dashboard/v2/phase4/promos", { method: "POST", cookie: ownerCookie, body: { code, discountType: "percent", amount: 10, minimumOrderIqd: 0, targetType: "customer", targetId: customerAId, branchScope: "shop1", startsAt: new Date(Date.now() - 60000).toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(), maxUses: 1, combineProductDiscounts: true, combinePoints: true, requestId: uuid(), ...extra } });
}
const promoCreated = await createPromo("PHASE4A"); assert.equal(promoCreated.response.status, 201, JSON.stringify(promoCreated.data));
const promoList = await request("owner-dashboard/v2/phase4/promos", { cookie: ownerCookie }); const promoRow = promoList.data.promos.find(item => item.code === "PHASE4A"); assert.ok(promoRow); assert.equal(promoRow.maxUsesPerCustomer, null, "blank per-customer use limit remains unlimited rather than inventing a default");
const otherCustomerPromo = await request("phase4/quote", { method: "POST", cookie: customerBCookie, body: { items: [{ productId: products[0].id, qty: 1 }], promoCode: "PHASE4A" } }); assert.equal(otherCustomerPromo.response.status, 403, `customer-targeted promo codes are account-specific: ${JSON.stringify(otherCustomerPromo.data)}`);

function insertOrder({ id, accountId, payload, createdAt = now, updatedAt = now }) {
  db.prepare("INSERT INTO orders (id,account_id,payload,created_at,updated_at) VALUES (?,?,?,?,?)").run(id, accountId, JSON.stringify(payload), createdAt, updatedAt);
}
const earnOrderId = "phase4-earned-order";
insertOrder({ id: earnOrderId, accountId: customerAId, payload: { id: earnOrderId, userId: customerAId, status: "Processing", paymentStatus: "", subtotal: 25000, rewardsEligibleSubtotal: 25000, items: [{ productId: products[0].id, qrId: product1Qr, qty: 1, price: 25000 }] } });
assert.equal(db.prepare("SELECT event_type,points_delta FROM customer_loyalty_ledger WHERE source_order_id=?").get(earnOrderId).event_type, "pending", "eligible application orders create pending points only");
assert.equal((await request("phase4/rewards", { cookie: customerACookie })).data.balance, 0, "pending points are not spendable");
db.prepare("INSERT INTO pos_sales (id,operation_id,owner_id,product_id,product_name,variant_qr_id,quantity,unit_price_iqd,original_unit_price_iqd,discount_percent,total_iqd,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(uuid(), uuid(), ownerId, products[0].id, products[0].name, product1Qr, 1, 10000, 10000, 0, 10000, now);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer_loyalty_ledger WHERE source_type='online_order' AND account_id=?").get(customerAId).n, 1, "physical POS sales do not create customer points");
let earnPayload = { ...JSON.parse(db.prepare("SELECT payload FROM orders WHERE id=?").get(earnOrderId).payload), paymentStatus: "PAID", status: "Processing" };
db.prepare("UPDATE orders SET payload=?,updated_at=? WHERE id=?").run(JSON.stringify(earnPayload), now, earnOrderId);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer_loyalty_ledger WHERE source_order_id=? AND event_type='earned'").get(earnOrderId).n, 0, "paid orders still earn no points before completion");
earnPayload = { ...earnPayload, status: "Delivered" };
db.prepare("UPDATE orders SET payload=?,updated_at=? WHERE id=?").run(JSON.stringify(earnPayload), now, earnOrderId);
db.prepare("UPDATE orders SET payload=?,updated_at=? WHERE id=?").run(JSON.stringify({ ...earnPayload, receiptImage: "" }), now, earnOrderId);
assert.equal(db.prepare("SELECT points_delta FROM customer_loyalty_ledger WHERE source_order_id=? AND event_type='earned'").get(earnOrderId).points_delta, 25, "only a paid, completed online order earns the configured points");
assert.equal((await request("phase4/rewards", { cookie: customerACookie })).data.balance, 25);

const quote = await request("phase4/quote", { method: "POST", cookie: customerACookie, body: { items: [{ productId: products[0].id, qty: 1 }], promoCode: "PHASE4A", loyaltyRedemptionPoints: 10 } });
assert.equal(quote.response.status, 200, JSON.stringify(quote.data)); assert.equal(quote.data.promo.promoDiscountIqd, 1000); assert.equal(quote.data.loyalty.pointValueIqd, 1000); assert.equal(quote.data.itemsAfterDiscountsIqd, 8000);
const priceDetails = async product => ({ finalPrice: Number(product.price), originalPrice: Number(product.price), discountPercent: 0 });
const failedGateKey = `phase4-cas-fail:${uuid()}`, pendingToken = `pending:${uuid()}`;
const gateTerms = await preparePhase4OrderTerms({ env, accountId: customerAId, orderId: "phase4-gate-failed-order", items: [{ productId: products[0].id, qty: 1 }], catalog: products, priceDetails, subtotal: 10000, promoCode: "PHASE4A", requestedPoints: 10, deliveryFee: 0, transactionGate: { accountId: customerAId, operationKey: failedGateKey, pendingToken } });
env.DB.batch(gateTerms.statements);
assert.equal(db.prepare("SELECT uses FROM owner_promo_codes WHERE id=?").get(promoCreated.data.id).uses, 0, "a failed inventory compare gate cannot consume a coupon");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer_loyalty_ledger WHERE source_order_id='phase4-gate-failed-order' AND event_type='redeemed'").get().n, 0, "a failed inventory compare gate cannot consume points");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders WHERE id='phase4-gate-failed-order'").get().n, 0);

const committedOrderId = "phase4-valid-redemption-order", operationKey = `phase4-cas-ok:${uuid()}`, commitToken = `pending:${uuid()}`;
const committedTerms = await preparePhase4OrderTerms({ env, accountId: customerAId, orderId: committedOrderId, items: [{ productId: products[0].id, qty: 1 }], catalog: products, priceDetails, subtotal: 10000, promoCode: "PHASE4A", requestedPoints: 10, deliveryFee: 1000, transactionGate: { accountId: customerAId, operationKey, pendingToken: commitToken } });
const orderPayload = { id: committedOrderId, userId: customerAId, status: "Processing", paymentStatus: "", subtotal: 10000, promoCodeId: committedTerms.promoCodeId, promoCode: committedTerms.promoCode, promoDiscountIqd: committedTerms.promoDiscountIqd, loyaltyRedemptionPoints: committedTerms.loyaltyRedemptionPoints, loyaltyDiscountIqd: committedTerms.loyaltyDiscountIqd, rewardsEligibleSubtotal: committedTerms.rewardsEligibleSubtotal, total: committedTerms.total, items: [{ productId: products[0].id, qty: 1, price: 10000 }] };
const marker = env.DB.prepare("INSERT INTO user_state (account_id,key,value,updated_at) VALUES (?,?,?,?)").bind(customerAId, operationKey, commitToken, now);
const orderInsert = env.DB.prepare("INSERT INTO orders (id,account_id,payload,created_at,updated_at) VALUES (?,?,?,?,?)").bind(committedOrderId, customerAId, JSON.stringify(orderPayload), now, now);
env.DB.batch([marker, ...committedTerms.statements, orderInsert]);
assert.equal(db.prepare("SELECT uses FROM owner_promo_codes WHERE id=?").get(promoCreated.data.id).uses, 1, "a confirmed order redeems a promotion once");
assert.equal(db.prepare("SELECT points_delta FROM customer_loyalty_ledger WHERE source_order_id=? AND event_type='redeemed'").get(committedOrderId).points_delta, -10, "a confirmed order redeems the requested points once");
assert.equal((await request("phase4/quote", { method: "POST", cookie: customerACookie, body: { items: [{ productId: products[0].id, qty: 1 }], promoCode: "PHASE4A" } })).response.status, 409, "maximum promotion use count is enforced");
const afterRedemption = await request("phase4/rewards", { cookie: customerACookie }); assert.equal(afterRedemption.data.balance, 15);

const expiredOrderId = "phase4-expiring-earned-order";
insertOrder({ id: expiredOrderId, accountId: customerAId, createdAt: oldTime, updatedAt: oldTime, payload: { id: expiredOrderId, userId: customerAId, status: "Processing", paymentStatus: "PAID", subtotal: 25000, rewardsEligibleSubtotal: 25000, items: [{ productId: products[0].id, qrId: product1Qr, qty: 1, price: 25000 }] } });
const expiredPayload = JSON.parse(db.prepare("SELECT payload FROM orders WHERE id=?").get(expiredOrderId).payload);
db.prepare("UPDATE orders SET payload=?,updated_at=? WHERE id=?").run(JSON.stringify({ ...expiredPayload, status: "Delivered" }), oldTime, expiredOrderId);
const expiredSummary = await request("phase4/rewards", { cookie: customerACookie }); assert.ok(expiredSummary.data.history.some(row => row.type === "expired" && row.orderId === expiredOrderId), "expired unspent points are recorded in the customer history"); assert.equal(expiredSummary.data.balance, 15);
db.prepare("UPDATE orders SET payload=?,updated_at=? WHERE id=?").run(JSON.stringify({ ...JSON.parse(db.prepare("SELECT payload FROM orders WHERE id=?").get(expiredOrderId).payload), status: "Cancelled" }), now, expiredOrderId);
const reversedAfterExpiry = await request("phase4/rewards", { cookie: customerACookie }); assert.equal(reversedAfterExpiry.data.balance, 15, "canceling an already expired earned order does not subtract the same points twice");
assert.ok(reversedAfterExpiry.data.history.some(row => row.type === "reversed" && row.orderId === expiredOrderId));
db.prepare("UPDATE orders SET payload=?,updated_at=? WHERE id=?").run(JSON.stringify({ ...orderPayload, status: "Cancelled" }), now, committedOrderId);
assert.equal((await request("phase4/rewards", { cookie: customerACookie })).data.balance, 25, "canceling a redemption restores the customer's points without deleting history");
assert.equal((await request("phase4/rewards", { cookie: customerBCookie })).data.balance, 0, "another customer's balance remains isolated");
assert.equal((await request("phase4/rewards", { cookie: customerBCookie })).data.history.length, 0, "another customer's reward history remains isolated");

const customerInfoStaff = await request("staff-accounts", { method: "POST", cookie: ownerCookie, body: { name: "Phase 4 Shop 1 Staff", identifier: "phase4-staff@example.test", password: "phase4-staff-password-123", branchId: "shop1", permissions: ["customer_information", "notifications", "inventory"] } }); assert.equal(customerInfoStaff.response.status, 201, JSON.stringify(customerInfoStaff.data)); const staffId = customerInfoStaff.data.account.id;
assert.equal((await request("owner-dashboard/v2/phase3/permissions", { method: "PUT", cookie: ownerCookie, body: { staffId, permissions: ["orders"], requestId: uuid() } })).response.status, 200, "Main Owner grants isolated order permission to the test employee");
const staffLogin = await request("auth/login", { method: "POST", body: { identifier: "phase4-staff@example.test", password: "phase4-staff-password-123" } }); assert.equal(staffLogin.response.status, 200); const staffCookie = sessionFrom(staffLogin.response);

function setInventory(product, branchId, quantity = 100) { db.prepare("INSERT INTO product_branch_inventory (product_id,branch_id,variant_qr_id,color,size,quantity,inventory_status,created_at,updated_at) VALUES (?,?,?,?,?,?, 'confirmed',?,?) ON CONFLICT(product_id,variant_qr_id,branch_id) DO UPDATE SET quantity=excluded.quantity,inventory_status='confirmed',updated_at=excluded.updated_at").run(product.id, branchId, product.variants[0].qrId.toLowerCase(), product.variants[0].color, product.variants[0].size, quantity, now, now); }
function insertFulfillment({ id = uuid(), orderId, lineIndex, branchId, product, quantity = 1, status = "shipped", unitPrice = Number(product.price), inventoryBefore }) {
  const stock = inventoryBefore ?? db.prepare("SELECT quantity FROM product_branch_inventory WHERE product_id=? AND variant_qr_id=? AND branch_id=?").get(product.id, product.variants[0].qrId, branchId)?.quantity;
  const payload = db.prepare("INSERT INTO owner_order_fulfillments (id,order_id,line_index,branch_id,product_id,variant_qr_id,product_name,image_url,color,size,quantity,unit_price_iqd,original_unit_price_iqd,discount_percent,total_iqd,payment_method,status,inventory_before,cost_iqd,cost_unknown_quantity,cost_allocation_json,invoice_number,request_id,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  payload.run(id, orderId, lineIndex, branchId, product.id, product.variants[0].qrId, product.name, "", product.variants[0].color, product.variants[0].size, quantity, unitPrice, unitPrice, 0, unitPrice * quantity, "visa", status, stock, null, quantity, "[]", `INVOICE-${id.slice(0,10)}`, uuid(), ownerId, now, now);
  return id;
}
const branchOrderId = "phase4-branch-specific-order";
insertOrder({ id: branchOrderId, accountId: customerAId, payload: { id: branchOrderId, userId: customerAId, status: "Processing", paymentStatus: "PAID", subtotal: 22000, total: 22000, items: [{ productId: products[0].id, qrId: product1Qr, qty: 1, price: 10000 }, { productId: products[1].id, qrId: product2Qr, qty: 1, price: 12000 }], name: "Private order name", phone: "07501111111", address: "Private address" } });
setInventory(products[0], "shop1"); setInventory(products[1], "shop2");
const branch1Fulfillment = insertFulfillment({ orderId: branchOrderId, lineIndex: 0, branchId: "shop1", product: products[0], inventoryBefore: 100 });
insertFulfillment({ orderId: branchOrderId, lineIndex: 1, branchId: "shop2", product: products[1], inventoryBefore: 100 });
const shop2OrderId = "phase4-shop2-only-order";
insertOrder({ id: shop2OrderId, accountId: customerBId, payload: { id: shop2OrderId, userId: customerBId, status: "Processing", paymentStatus: "PAID", subtotal: 12000, total: 12000, items: [{ productId: products[1].id, qrId: product2Qr, qty: 1, price: 12000 }] } });
setInventory(products[1], "shop2", 99); insertFulfillment({ orderId: shop2OrderId, lineIndex: 0, branchId: "shop2", product: products[1], inventoryBefore: 99 });
const staffCustomers = await request("owner-dashboard/v2/phase4/customers", { cookie: staffCookie }); assert.equal(staffCustomers.response.status, 200, JSON.stringify(staffCustomers.data));
assert.deepEqual(staffCustomers.data.customers.map(row => row.id), [customerAId], "employees see only customers with orders fulfilled in their assigned branch");
assert.equal((await request(`owner-dashboard/v2/phase4/customers/${customerBId}`, { cookie: staffCookie })).response.status, 404, "employees cannot read a customer belonging only to another store");
const staffCustomerDetail = await request(`owner-dashboard/v2/phase4/customers/${customerAId}`, { cookie: staffCookie }); assert.equal(staffCustomerDetail.response.status, 200); assert.equal(staffCustomerDetail.data.customer.pointsBalance, null, "employees do not receive shared customer points balances");
assert.deepEqual(staffCustomerDetail.data.customer.orders[0].items.map(item => item.productId), [products[0].id], "employee order history contains only fulfillment lines for the employee's store");
assert.equal(staffCustomerDetail.data.customer.orders[0].total, 10000, "employees do not receive combined totals from another store");
assert.equal((await request("owner-dashboard/v2/phase4/config", { method: "PUT", cookie: staffCookie, body: { ...rewardsConfig, requestId: uuid() } })).response.status, 403, "employees cannot change Main Owner reward rules");
assert.equal((await request("owner-dashboard/v2/phase4/promos", { method: "POST", cookie: staffCookie, body: { code: "STAFFX", discountType: "fixed", amount: 1000, targetType: "all", branchScope: "both", startsAt: now, expiresAt: new Date(Date.now() + 3600000).toISOString(), requestId: uuid() } })).response.status, 403, "employees cannot create or manage promotions");
const staffAlerts = await request("owner-dashboard/v2/phase4/notifications", { cookie: staffCookie }); assert.equal(staffAlerts.response.status, 200); assert.ok(staffAlerts.data.alerts.every(alert => !alert.branchId || alert.branchId === "shop1"), "employee alerts are scoped to the assigned branch");
assert.equal((await request("owner-dashboard/v2/phase4/notifications?branchId=shop2", { cookie: staffCookie })).response.status, 403, "employees cannot request notifications from the other store");
const ownerAlerts = await request("owner-dashboard/v2/phase4/notifications", { cookie: ownerCookie }); assert.equal(ownerAlerts.response.status, 200); assert.ok(ownerAlerts.data.alerts.some(alert => alert.branchId === "shop1") && ownerAlerts.data.alerts.some(alert => alert.branchId === "shop2"), "Main Owner alerts include authorized activity from both stores");

const courierCreated = await request("owner-dashboard/v2/phase4/couriers", { method: "POST", cookie: ownerCookie, body: { branchId: "shop1", name: "Phase 4 Courier", phone: "07500000000", requestId: uuid() } }); assert.equal(courierCreated.response.status, 201, JSON.stringify(courierCreated.data));
const courierId = courierCreated.data.courierId;
assert.equal((await request("owner-dashboard/v2/phase4/couriers", { cookie: staffCookie })).data.couriers.every(row => row.branchId === "shop1"), true, "staff courier lists are branch-isolated");
const assignRequest = uuid();
assert.equal((await request("owner-dashboard/v2/phase4/couriers/assign", { method: "POST", cookie: ownerCookie, body: { fulfillmentId: branch1Fulfillment, courierId, requestId: assignRequest } })).response.status, 200);
assert.equal((await request("owner-dashboard/v2/phase4/couriers/assign", { method: "POST", cookie: ownerCookie, body: { fulfillmentId: branch1Fulfillment, courierId, requestId: assignRequest } })).data.duplicate, true, "courier assignment retries are idempotent");
assert.equal((await request("owner-dashboard/v2/phase4/couriers", { cookie: staffCookie })).data.assignments.find(row => row.fulfillmentId === branch1Fulfillment).courierId, courierId);
const shop2Fulfillment = db.prepare("SELECT id FROM owner_order_fulfillments WHERE order_id=? AND branch_id='shop2'").get(branchOrderId).id;
assert.equal((await request("owner-dashboard/v2/phase4/couriers/assign", { method: "POST", cookie: staffCookie, body: { fulfillmentId: shop2Fulfillment, courierId, requestId: uuid() } })).response.status, 403, "employees cannot assign deliveries in another store");
assert.equal((await request("owner-dashboard/v2/phase4/couriers", { method: "PATCH", cookie: staffCookie, body: { active: false, requestId: uuid() } })).response.status, 404, "a staff account cannot manage Main Owner courier records");
assert.equal((await request(`owner-dashboard/v2/phase4/couriers/${courierId}`, { method: "PATCH", cookie: ownerCookie, body: { active: false, requestId: uuid() } })).response.status, 409, "a courier with an active delivery cannot be deactivated");
assert.equal((await request("owner-dashboard/v2/phase4/couriers/assign", { method: "POST", cookie: staffCookie, body: { fulfillmentId: branch1Fulfillment, courierId: "", requestId: uuid() } })).response.status, 200, "authorized staff can clear an assignment in their own branch");
assert.equal((await request(`owner-dashboard/v2/phase4/couriers/${courierId}`, { method: "PATCH", cookie: ownerCookie, body: { name: "Updated Phase 4 Courier", phone: "07500000001", active: false, requestId: uuid() } })).response.status, 200, "Main Owner can edit and deactivate an unassigned courier");

const disabledExchange = await request("owner-dashboard/v2/phase4/exchanges", { method: "POST", cookie: ownerCookie, body: { requestId: uuid() } }); assert.equal(disabledExchange.response.status, 403, "the server rejects exchanges while disabled");
const exchangeConfig = { ...rewardsConfig, exchangeEnabled: true, exchangePeriodDays: 30, requestId: uuid() }; assert.equal((await request("owner-dashboard/v2/phase4/config", { method: "PUT", cookie: ownerCookie, body: exchangeConfig })).response.status, 200);
const exchangeOrderId = "phase4-exchange-order";
insertOrder({ id: exchangeOrderId, accountId: customerAId, payload: { id: exchangeOrderId, userId: customerAId, status: "Processing", paymentStatus: "PAID", subtotal: 10000, total: 10000, items: [{ productId: products[0].id, qrId: product1Qr, qty: 1, price: 10000 }] } });
setInventory(products[0], "shop1", 50); setInventory(products[1], "shop1", 50);
const exchangeFulfillmentId = insertFulfillment({ orderId: exchangeOrderId, lineIndex: 0, branchId: "shop1", product: products[0], inventoryBefore: 50, unitPrice: 10000 });
db.prepare("UPDATE owner_order_fulfillments SET status='delivered',invoice_number='INVOICE-P4-EXCHANGE',completed_by=?,delivered_at=?,updated_at=? WHERE id=?").run(ownerId, now, now, exchangeFulfillmentId);
const exchangeBody = { orderId: exchangeOrderId, fulfillmentId: exchangeFulfillmentId, branchId: "shop1", sourceProductId: products[0].id, sourceQrId: product1Qr, sourceQuantity: 1, replacementProductId: products[1].id, replacementQrId: product2Qr, replacementQuantity: 1, requestId: uuid() };
const missingPayMethod = await request("owner-dashboard/v2/phase4/exchanges", { method: "POST", cookie: ownerCookie, body: exchangeBody }); assert.equal(missingPayMethod.response.status, 409, "positive price differences require a recorded payment method");
const beforeExchangeStock = db.prepare("SELECT quantity FROM product_branch_inventory WHERE product_id=? AND branch_id='shop1' AND variant_qr_id=?").get(products[0].id, product1Qr).quantity;
const exchangeRequest = uuid();
const exchangeSaved = await request("owner-dashboard/v2/phase4/exchanges", { method: "POST", cookie: ownerCookie, body: { ...exchangeBody, priceDifferencePaymentMethod: "cash", requestId: exchangeRequest } }); assert.equal(exchangeSaved.response.status, 200, JSON.stringify(exchangeSaved.data)); assert.equal(exchangeSaved.data.priceDifferenceIqd, 2000);
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE product_id=? AND branch_id='shop1' AND variant_qr_id=?").get(products[0].id, product1Qr).quantity, beforeExchangeStock + 1, "a confirmed exchange restores only the returned branch quantity");
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE product_id=? AND branch_id='shop1' AND variant_qr_id=?").get(products[1].id, product2Qr).quantity, 49, "a confirmed exchange deducts the replacement branch quantity atomically");
assert.equal((await request("owner-dashboard/v2/phase4/exchanges", { cookie: ownerCookie })).data.exchanges[0].priceDifferencePaymentMethod, "cash");
assert.equal((await request("owner-dashboard/v2/phase4/exchanges", { method: "POST", cookie: ownerCookie, body: { ...exchangeBody, priceDifferencePaymentMethod: "cash", requestId: exchangeRequest } })).data.duplicate, true, "exchange retries do not update stock twice");
assert.equal(db.prepare("SELECT quantity FROM product_branch_inventory WHERE product_id=? AND branch_id='shop1' AND variant_qr_id=?").get(products[0].id, product1Qr).quantity, beforeExchangeStock + 1);
assert.equal((await request("owner-dashboard/v2/phase4/exchanges", { method: "POST", cookie: customerACookie, body: { ...exchangeBody, priceDifferencePaymentMethod: "cash", requestId: uuid() } })).response.status, 403, "customers cannot create exchanges through the Owner API");

assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_activity_log WHERE action LIKE 'phase4.%'").get().n > 0, true, "Phase 4 owner mutations are audited");
assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
console.log("Phase 4 isolated migration, rewards, promos, account/branch isolation, notifications, courier assignment, exchange, audit, and inventory checks passed.");
