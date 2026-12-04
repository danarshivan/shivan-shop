import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../owner-dashboard-v2.js", import.meta.url), "utf8");
const match = source.match(/  function setBranch\(branchId\) \{[\s\S]*?\n  \}\n\n  function navigate\(/);
assert.ok(match, "the dashboard must expose its production branch-change handler");
const handler = match[0].replace(/\n\n  function navigate\($/, "");

function harness(overrides = {}) {
  const calls = [];
  const picker = { value: "shop1" };
  const state = {
    role: "owner",
    branches: [{ id: "shop1" }, { id: "shop2" }],
    selectedBranchId: "shop1",
    page: "",
    tab: "home",
    inventory: {},
    activity: {},
    alerts: {},
    transfers: {},
    sales: {},
    productsBranchId: null,
    productsLoading: false,
    ...overrides,
  };
  let renderedBranch = "";
  const context = {
    state,
    document: { querySelector: selector => selector === ".owner-v2-store-picker select" ? picker : null },
    renderPage: () => { renderedBranch = state.selectedBranchId; },
    loadProducts: () => calls.push("products"),
    loadInventory: () => calls.push("inventory"),
    loadActivity: () => calls.push("history"),
    loadAlerts: () => calls.push("alerts"),
    loadTransfers: () => calls.push("transfers"),
    loadSales: () => calls.push("sales"),
    loadPhase3: page => calls.push(page),
    loadPhase4: page => calls.push(page),
  };
  const setBranch = vm.runInNewContext(`${handler}; setBranch`, context);
  return { setBranch, state, picker, calls, get renderedBranch() { return renderedBranch; } };
}

for (const [page, tab, expectedCall] of [
  ["", "home", null],
  ["inventory", "home", "inventory"],
  ["history", "home", "history"],
  ["transfers", "home", "transfers"],
  ["sales", "home", "sales"],
  ["products", "home", "products"],
  ["", "alerts", "alerts"],
  ["phase3-orders", "home", "phase3-orders"],
  ["phase4-promos", "home", "phase4-promos"],
]) {
  const test = harness({ page, tab });
  assert.equal(test.setBranch("shop2"), true, `${page || tab}: owner can switch to Shop 2`);
  assert.equal(test.state.selectedBranchId, "shop2");
  if (page === "products") { assert.equal(test.state.productsBranchId, null); assert.equal(test.state.productsLoading, true); }
  assert.equal(test.picker.value, "shop2", `${page || tab}: header picker follows card selection`);
  assert.equal(test.renderedBranch, "shop2", `${page || tab}: rendered page uses selected branch`);
  assert.deepEqual(test.calls, expectedCall ? [expectedCall] : []);
  test.calls.length = 0;
  assert.equal(test.setBranch("shop1"), true, `${page || tab}: owner can switch back to Shop 1`);
  assert.equal(test.picker.value, "shop1", `${page || tab}: picker follows reverse switch`);
  if (page === "products") { assert.equal(test.state.productsBranchId, null); assert.equal(test.state.productsLoading, true); }
  assert.equal(test.renderedBranch, "shop1");
  assert.deepEqual(test.calls, expectedCall ? [expectedCall] : []);
}

const employee = harness({ role: "employee", selectedBranchId: "shop1" });
assert.equal(employee.setBranch("shop2"), false, "employees cannot switch outside their assigned branch");
assert.equal(employee.state.selectedBranchId, "shop1");
assert.equal(employee.picker.value, "shop1");
const invalid = harness();
assert.equal(invalid.setBranch("unknown"), false, "unknown branches are rejected");
assert.equal(invalid.state.selectedBranchId, "shop1");
console.log("PASS Owner Dashboard store selection stays synchronized in both directions, refreshes branch-scoped modules, and preserves employee branch isolation");
