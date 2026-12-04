import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const v2 = await readFile(new URL("../owner-dashboard-v2.js", import.meta.url), "utf8");
const css = await readFile(new URL("../owner-dashboard-v2.css", import.meta.url), "utf8");
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

assert.match(v2, /embeddedHeading\(page === "product-editor" \? \(editingProductId \? "Edit Product" : "Add Product"\)/, "Product Editor has its own in-shell Back heading");
assert.ok(!v2.includes('class="owner-v2-back" onclick="ownerV2HeaderBack()"'), "the root header does not duplicate a page Back button");
assert.match(v2, /async function headerBack\(\)[\s\S]*?return state\.page \? navigateTo\(""\) : exitDashboard\(\)/, "product draft Back uses confirmation and internal history");
assert.match(v2, /host\.querySelector\("\.owner-product-nav"\)\?\.remove\(\)/, "product, category, and discount sub-tabs are removed from the embedded module");
assert.match(v2, /owner-v2-product-editor-page/, "the editor receives an isolated design scope");
assert.match(v2, /ownerV2ProductPhotoPreview|owner-v2-product-photo-preview/, "the editor provides a product photo preview");
assert.match(v2, /text\("Variants"/, "the third product tab is presented as Variants");
assert.match(v2, /text\("Price per piece \(IQD\)"/, "the unit price is labeled in IQD");
assert.match(v2, /text\("Description \(optional\)"/, "the description remains clearly optional");
assert.ok(v2.includes('host.querySelector(".owner-product-editor-head button[type=submit]")?.remove();'), "the form has only one prominent Save Product action");
assert.match(v2, /text\("Save Product"/, "the primary form action is clearly labeled Save Product");
assert.match(css, /\.owner-v2-product-editor-page[^\n]*#1681ff/, "blue editor styling is scoped to the new dashboard product editor");
assert.match(css, /owner-product-save-actions\{position:sticky;bottom:calc\(67px \+ env\(safe-area-inset-bottom/, "the save action stays above the fixed navigation and safe area");
for (const id of ["ownerProductNameEn", "ownerProductNameKu", "ownerProductNameAr", "ownerProductCategory", "ownerProductPrice", "ownerProductDescription", "ownerProductImageFile", "ownerInventoryMatrix"]) {
  assert.ok(html.includes(`id="${id}"`), `existing working product field remains: ${id}`);
}
assert.match(html, /type="file"[^>]*multiple onchange="uploadOwnerProductImages\(this\)"/, "multiple photos retain the existing upload and crop workflow");
assert.match(html, /function saveOwnerProduct\(/, "the existing shared product save path remains in use");
assert.match(v2, /window\.ownerV2RouteModule = routeManagementModule/, "product management remains routed inside the new dashboard");

console.log("PASS New Owner Dashboard product editor has a single shell Back, isolated blue styling, product-only tabs, IQD per-piece price, photo preview, and existing multilingual/photo/variant/save workflows");
