import { readFile } from "node:fs/promises";

// The Cloudflare API is loaded from a data URL by isolated regression tests.
// Bundle its sibling Phase 3 handler into a closure so those tests exercise the
// same production code without requiring network services or a live database.
export async function loadApiTestSource() {
  const [api, phase3] = await Promise.all([
    readFile(new URL("../functions/api/[[path]].js", import.meta.url), "utf8"),
    readFile(new URL("../functions/owner-dashboard-phase3.js", import.meta.url), "utf8"),
  ]);
  const withoutExport = phase3.replace(/^export async function handleOwnerDashboardPhase3/m, "async function handleOwnerDashboardPhase3");
  const bundledHandler = `const handleOwnerDashboardPhase3 = (() => {\n${withoutExport}\nreturn handleOwnerDashboardPhase3;\n})();\n`;
  const withoutImport = api.replace(/^import \{ handleOwnerDashboardPhase3 \} from "\.\.\/owner-dashboard-phase3\.js";\r?\n/m, "");
  if (withoutImport === api) throw new Error("Expected the Phase 3 API module import to be present.");
  return bundledHandler + withoutImport;
}
