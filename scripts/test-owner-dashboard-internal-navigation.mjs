import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const v2 = await readFile(new URL("../owner-dashboard-v2.js", import.meta.url), "utf8");
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
assert.doesNotMatch(v2, /ownerV2OpenLegacy|openLegacy\s*\(/, "the new dashboard must not expose legacy handoff actions");
assert.match(html, /window\.ownerV2ShellActive&&section!=="phase2"&&typeof window\.ownerV2RouteModule==="function"/, "legacy dispatcher calls are intercepted while the new shell is active");
assert.match(v2, /window\.ownerV2ShellActive = true/);
assert.match(v2, /state\.page === "qr-inventory"\) return renderQrInventory\(content\)/, "QR Inventory renders as a dedicated V2 page");
assert.match(v2, /window\.renderOwnerInventory\(host\)/, "the dedicated page reuses the existing QR inventory implementation");
assert.match(v2, /window\.ownerV2QrInventoryActive = \(\) => window\.ownerV2ShellActive === true && window\.ownerV2CurrentPage === "qr-inventory"/, "legacy QR tooling is scoped to the active in-shell QR page");
assert.ok(v2.includes('<div class="owner-v2-brand"><strong>${safe(text("Shivan Shop"))}</strong>'), "the shell keeps its compact new-dash brand header");
assert.ok(!v2.includes('class="owner-v2-back" onclick="ownerV2HeaderBack()"'), "the shell has no duplicate root Back control");
assert.match(v2, /data-v2-tab="home"[\s\S]*data-v2-tab="orders"[\s\S]*data-v2-tab="scan"[\s\S]*data-v2-tab="alerts"[\s\S]*data-v2-tab="profile"/, "the permanent owner navigation has the five required destinations in order");
assert.ok(v2.includes('class="owner-v2-scan-tab" data-v2-tab="scan"'), "Scan is the emphasized center navigation action");
assert.ok(v2.includes("unreadOrderCount()") && v2.includes("unreadAlertCount()"), "navigation counts come from actual unread alert state");
assert.ok(v2.includes("window.ownerV2Exit = exitDashboard"), "the explicit dashboard exit remains available for non-page navigation");
for (const renderer of ["renderOwnerProducts(host)", "renderOwnerStaffAccounts", "renderOwnerAppearance", "renderOwnerStoreInformation", "renderOwnerNotificationSettings", "renderOwnerCustomerNotifications", "renderOwnerDeliverySettings", "renderOwnerSecuritySettings", "renderOwnerBackupSync"]) {
  assert.ok(v2.includes(renderer), "embedded module renderer is connected: " + renderer);
}
assert.match(v2, /ownerV2Navigate\('settings-delivery'\)/, "courier module opens delivery settings inside the shell");
assert.match(v2, /pageHistory/, "internal Back navigation has its own history stack");
assert.match(v2, /if \(page !== "product-editor"\) ownerDashboardNavKey = page;\s*else if \(ownerDashboardNavKey !== "discounts"\) ownerDashboardNavKey = "products";/, "opening the in-shell editor preserves the originating product or discount list");
assert.match(html, /if\(window\.ownerV2ShellActive&&typeof window\.ownerV2Back==="function"\)return window\.ownerV2Back\(\);/, "saving an embedded product edit returns through the new dashboard Back stack");

const match = v2.match(/  function routeManagementModule\(section, options = \{\}\) \{[\s\S]*?\n  \}\n\n  function exitDashboard/);
assert.ok(match, "internal module router exists");
const handler = match[0].replace(/\n\n  function exitDashboard$/, "");
function makeHarness({ role = "owner", permissions = [], page = "", productMode = "list", nav = "products" } = {}) {
  const state = { page, pageHistory: [], tab: "home" };
  const calls = [];
  const context = {
    window: { ownerV2ShellActive: true },
    state,
    ownerPanel: "phase2",
    ownerProductMode: productMode,
    ownerDashboardNavKey: nav,
    isMainOwner: () => role === "owner",
    can: permission => permissions.includes(permission),
    navigateTo: target => { calls.push(target); state.page = target; return true; },
    renderPage: () => calls.push("render"),
    setTab: tab => { calls.push("tab:" + tab); state.tab = tab; return true; },
    showToast: message => calls.push("toast:" + message),
    text: value => value
  };
  const routeModule = vm.runInNewContext(`${handler}; routeManagementModule`, context);
  return { routeModule, state, calls, context };
}

const ownerRoutes = new Map([
  ["products", "products"], ["categories", "categories"], ["discounts", "discounts"], ["banners", "banners"], ["ads", "banners"],
  ["inventory", "inventory"], ["qr-inventory", "qr-inventory"],
  ["customer-notifications", "customer-notifications"], ["store-settings", "settings"],
  ["settings-staff-accounts", "employees"], ["settings-appearance", "settings-appearance"],
  ["settings-information", "settings-information"], ["settings-notifications", "settings-notifications"],
  ["settings-delivery", "settings-delivery"], ["settings-security", "settings-security"], ["settings-backup", "settings-backup"]
]);
for (const [route, expected] of ownerRoutes) {
  const test = makeHarness();
  assert.equal(test.routeModule(route), true, route + " remains reachable in the new dashboard");
  assert.deepEqual(test.calls, [expected], route + " routes to an in-shell page");
  assert.equal(test.context.ownerPanel, "phase2", "management navigation retains the new dashboard shell");
}
const staff = makeHarness({ role: "employee", permissions: ["products"] });
assert.equal(staff.routeModule("products"), true, "an authorized employee can reach Products in the new shell");
assert.equal(staff.routeModule("categories"), false, "employees cannot manage owner-only Categories");
assert.equal(staff.routeModule("settings-staff-accounts"), false, "employees cannot manage employee accounts");
assert.equal(staff.routeModule("settings-delivery"), false, "employee access cannot open Main Owner settings");
assert.equal(staff.routeModule("banners"), false, "employees cannot open the Main Owner banner editor");
const inventoryStaff = makeHarness({ role: "employee", permissions: ["inventory"] });
assert.equal(inventoryStaff.routeModule("inventory"), true, "an employee with inventory permission can open assigned-branch stock inside the new dashboard");
assert.equal(inventoryStaff.routeModule("qr-inventory"), false, "shared QR preparation remains Main Owner-only as required by its server API");
const noInventoryPermission = makeHarness({ role: "employee" });
assert.equal(noInventoryPermission.routeModule("qr-inventory"), false, "employees without inventory permission cannot open QR Inventory");
const priceStaff = makeHarness({ role: "employee", permissions: ["prices"] });
assert.equal(priceStaff.routeModule("discounts"), true, "price permission grants the in-shell discount module");
const alerts = makeHarness({ role: "employee", permissions: ["notifications"] });
assert.equal(alerts.routeModule("alerts"), true, "authorized alert links stay on the new dashboard Alerts tab");
assert.deepEqual(alerts.calls, ["tab:alerts"]);
const noAlertsPermission = makeHarness({ role: "employee" });
assert.equal(noAlertsPermission.routeModule("alerts"), false, "the in-shell Alerts tab still requires notification permission");
const unknown = makeHarness();
assert.equal(unknown.routeModule("legacy-secret-screen"), false, "unknown legacy routes are rejected");
assert.equal(unknown.state.page, "", "rejected route does not change dashboard state");
const gated = makeHarness();
gated.context.window.ownerV2ShellActive = false;
assert.equal(gated.routeModule("products"), false, "the route bridge is inert outside the new dashboard");
console.log("PASS New Owner Dashboard internal routes, management module coverage, shell retention, Back stack wiring, and role/permission gates");
