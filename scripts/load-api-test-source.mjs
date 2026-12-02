import { readFile } from "node:fs/promises";

// The Cloudflare API is loaded from a data URL by isolated regression tests.
// Bundle its sibling Phase 3 handler into a closure so those tests exercise the
// same production code without requiring network services or a live database.
export async function loadApiTestSource() {
  const [api, phase3, phase4] = await Promise.all([
    readFile(new URL("../functions/api/[[path]].js", import.meta.url), "utf8"),
    readFile(new URL("../functions/owner-dashboard-phase3.js", import.meta.url), "utf8"),
    readFile(new URL("../functions/owner-dashboard-phase4.js", import.meta.url), "utf8"),
  ]);
  const withoutExport = phase3.replace(/^export async function handleOwnerDashboardPhase3/m, "async function handleOwnerDashboardPhase3");
  const bundledHandler = `const handleOwnerDashboardPhase3 = (() => {\n${withoutExport}\nreturn handleOwnerDashboardPhase3;\n})();\n`;
  const phase4Source = phase4.replace(/^export async function handleOwnerDashboardPhase4/m, "async function handleOwnerDashboardPhase4").replace(/^export async function handleCustomerPhase4/m, "async function handleCustomerPhase4").replace(/^export async function preparePhase4OrderTerms/m, "async function preparePhase4OrderTerms");
  const bundledPhase4 = `const {handleOwnerDashboardPhase4,handleCustomerPhase4,preparePhase4OrderTerms} = (() => {\n${phase4Source}\nreturn {handleOwnerDashboardPhase4,handleCustomerPhase4,preparePhase4OrderTerms};\n})();\n`;
  const withoutImports = api.replace(/^import \{ handleOwnerDashboardPhase3 \} from "\.\.\/owner-dashboard-phase3\.js";\r?\n/m, "").replace(/^import \{ handleOwnerDashboardPhase4, handleCustomerPhase4, preparePhase4OrderTerms \} from "\.\.\/owner-dashboard-phase4\.js";\r?\n/m, "");
  if (withoutImports === api) throw new Error("Expected Phase 3 and Phase 4 API module imports to be present.");
  return bundledHandler + bundledPhase4 + withoutImports + "\nexport { preparePhase4OrderTerms };\n";
}
