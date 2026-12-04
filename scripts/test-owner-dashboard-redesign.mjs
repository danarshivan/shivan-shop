import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../owner-dashboard-v2.js", import.meta.url), "utf8");
const style = await readFile(new URL("../owner-dashboard-v2.css", import.meta.url), "utf8");

assert.equal((source.match(/data-v2-tab="(?:home|orders|scan|alerts|profile)"/g) || []).length, 5, "the Owner shell renders exactly five bottom navigation actions");
assert.match(source, /data-v2-tab="home"[\s\S]*data-v2-tab="orders"[\s\S]*data-v2-tab="scan"[\s\S]*data-v2-tab="alerts"[\s\S]*data-v2-tab="profile"/, "the five actions stay in the approved order");
assert.match(source, /class="owner-v2-scan-tab" data-v2-tab="scan"/, "Scan occupies the prominent center position");
assert.match(source, /readOwnerSmartAlertState\(\).*filter\(alert => alert\.type === "new_order" && !alert\.readAt\)/, "order badge is based only on actual unread new-order alerts");
assert.match(source, /ownerSmartAlertUnreadCount\(\)/, "alert badge uses the existing unread alert count");
assert.match(source, /function renderPhase3OrderDetail\(content\)/, "orders open a dedicated internal detail page");
assert.match(source, /function phase3OpenOrder\(orderId\)[\s\S]*navigateTo\("phase3-order-detail"\)/, "order selection uses the in-shell route");
assert.match(source, /function phase3SetOrderFilter\(filter\)/, "order status filters are interactive");
assert.match(source, /scroll: \{ windowY: window\.scrollY \|\| 0, appY: document\.getElementById\("mainApp"\)\?\.scrollTop \|\| 0, contentY:/, "internal routes save window, app, and content scroll positions");
assert.match(source, /if \(restorePosition\)[\s\S]*restorePosition\.contentY[\s\S]*restorePosition\.windowY/, "internal Back restores scroll position");
assert.match(source, /if \(app\) app\.scrollTop = restorePosition\.appY \|\| 0/, "Back restores the outer app scroll container");
assert.match(source, /if \(enteringShell\)[\s\S]*app\.scrollTop = 0/, "entering the new dashboard resets the legacy app scroll position");
assert.match(source, /banners: renderOwnerAds/, "the existing Owner banner manager is embedded in its own V2 route");
assert.match(source, /if \(page === "banners" && !isMainOwner\(\)\)/, "banner management retains its Main Owner UI gate");
assert.match(source, /if \(target === "banners" && !isMainOwner\(\)\)/, "banner management retains its Main Owner route gate");
assert.match(source, /ownerV2Navigate\('banners'\)/, "the dashboard exposes the in-shell Banners screen");
assert.match(source, /phase3OrderAmount\(order\)/, "order totals are calculated from saved line price and quantity data");
assert.match(source, /state\.phase3OrderFilter === "history"/, "history filtering uses saved order statuses");
assert.match(source, /ownerV2Navigate\(''\)/, "internal page Back uses the dashboard history stack");
assert.equal(ownerFlag(source), true, "the production dashboard feature flag remains disabled in source");
assert.match(style, /grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/, "the bottom bar fits five equal navigation targets");
assert.match(style, /env\(safe-area-inset-bottom,0px\)/, "the bottom navigation reserves the iPhone safe area");
assert.match(style, /@media\(max-width:350px\)/, "narrow iPhone widths receive a compact layout");
assert.match(style, /#05080e/, "the dashboard uses the reference navy background");
assert.match(style, /#1682f5/, "the dashboard uses blue accents rather than gold");
assert.match(style, /\.owner-v2-order-summary/, "order list cards use the dedicated responsive summary layout");

function ownerFlag(value) { return /var ownerV2FeatureEnabled = false;/.test(value); }
console.log("PASS Owner Dashboard reference redesign structure, five-tab navigation, internal orders, unread badges, permissions, safe-area, and responsive styles");
