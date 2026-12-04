import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const v2 = await readFile(new URL("../owner-dashboard-v2.js", import.meta.url), "utf8");
const css = await readFile(new URL("../owner-dashboard-v2.css", import.meta.url), "utf8");
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

assert.match(v2, /var ownerV2FeatureEnabled = false;/, "the new dashboard remains disabled by default in production");
assert.match(v2, /ownerV2Navigate\('qr-inventory'\)/, "Dashboard provides a distinct QR Inventory action");
assert.match(v2, /state\.page === "qr-inventory"\) return renderQrInventory\(content\)/, "QR Inventory has its own page route");
assert.match(v2, /function renderQrInventory\(content\)[\s\S]*?window\.renderOwnerInventory\(host\)/, "the page reuses the established product and QR workflow");
assert.match(v2, /function renderQrInventory\(content\)\s*\{\s*if \(!isMainOwner\(\)\)/, "QR generation stays Main Owner-only like the existing server endpoint");
assert.match(v2, /if \(page === "qr-inventory" && !isMainOwner\(\)\)/, "direct internal navigation cannot bypass the QR permission boundary");
assert.match(v2, /\["inventory", "qr-inventory", "review", "transfers", "history"\][\s\S]*can\("inventory"\)/, "QR and stock routes are gated by inventory permission");
assert.match(v2, /window\.ownerV2QrInventoryActive = \(\) => window\.ownerV2ShellActive === true && window\.ownerV2CurrentPage === "qr-inventory"/, "the legacy renderer is activated only within its V2 route");
assert.match(html, /function ownerInventoryIsCurrentPanel\(\)\{\s*return ownerPanel==="inventory"\|\|Boolean\(window\.ownerV2QrInventoryActive\?\.\(\)\);\s*\}/, "shared QR actions accept the active V2 route without changing legacy routing");
assert.match(html, /function renderNextOwnerQrBatch\(\)\{\s*if\(!ownerInventoryIsCurrentPanel\(\)\|\|!ownerQrRenderQueue\.length\)return;/, "variant QR generation stops when the dedicated page is left");
assert.match(css, /\.owner-v2-qr-inventory \.owner-qr-product-grid/, "QR Inventory has scoped styling within the new dashboard");
assert.match(css, /\.owner-v2-qr-inventory \.owner-qr-art\{[^}]*background:#fff/, "generated QR images retain a high-contrast white print surface");
assert.doesNotMatch(v2, /ownerV2OpenLegacy|openLegacy\s*\(/, "QR Inventory does not add a legacy dashboard handoff");
const api = await readFile(new URL("../functions/api/[[path]].js", import.meta.url), "utf8");
assert.match(api, /route === "inventory\/qr\/ensure"[\s\S]*?if \(!isMainOwnerAccount\(account\)\) return error\("Only the Main Owner can prepare QR codes/, "the implementation follows the existing server-side Main Owner rule");

console.log("PASS Dedicated Owner Dashboard QR Inventory route, inventory permission gates, renderer lifecycle, variant QR actions, and scoped styling");
