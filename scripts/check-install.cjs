const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const root = process.cwd();
const manifest = require(path.join(root, "package.json"));
const host = mkdtempSync(path.join(tmpdir(), "spreadconnect-install-"));
try {
  const [pack] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", host], {
      encoding: "utf8",
    }),
  );
  writeFileSync(
    path.join(host, "package.json"),
    JSON.stringify({
      name: "spreadconnect-install-check",
      version: "1.0.0",
      private: true,
      dependencies: {
        ...manifest.peerDependencies,
        [manifest.name]: `file:${pack.filename}`,
      },
    }),
  );
  execFileSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: host, stdio: "inherit" });
  const script = `
const assert = require("node:assert/strict");
const { getResolvedPlugins, createMedusaContainer } = require("@medusajs/framework/utils");
const { WorkflowLoader } = require("@medusajs/framework/workflows");
(async () => {
  const options = { token: "installation-check", defaultStockLocationId: "sloc_test" };
  const [plugin] = await getResolvedPlugins(process.cwd(), { plugins: [{ resolve: "${manifest.name}", options }] });
  assert.equal(plugin.version, "${manifest.version}");
  assert.equal(plugin.admin.resolve, "${manifest.name}/admin");
  assert.equal(plugin.modules.length, 1);
  assert.deepEqual(plugin.modules[0].options, options);
  const module = require(plugin.modules[0].resolve).default;
  assert.equal(typeof module.service, "function");
  const provider = require("${manifest.name}/providers/spreadconnect-fulfillment").default;
  assert.ok(provider.services.length);
  require.resolve("${manifest.name}/admin");
  const workflows = require("${manifest.name}/workflows");
  assert.equal(typeof workflows.receiveSpreadconnectWebhookWorkflow, "function");
  const container = createMedusaContainer();
  container.register("logger", { resolve: () => ({ debug() {}, info() {}, warn() {}, error() {} }) });
  await new WorkflowLoader(plugin.resolve + "/workflows", container).load();
  const stockJob = require(plugin.resolve + "/jobs/spreadconnect-stock-sync.js");
  assert.equal(stockJob.config.schedule, "0 3 * * *");
  const middlewares = require(plugin.resolve + "/api/middlewares.js").default;
  assert.ok(middlewares);
  console.log("Installed tarball: module, provider, Admin entry, workflow hooks, jobs, and middleware loaded.");
})().catch(error => { console.error(error); process.exitCode = 1; });
`;
  writeFileSync(path.join(host, "check.cjs"), script);
  execFileSync(process.execPath, ["check.cjs"], { cwd: host, stdio: "inherit" });
  assert.ok(pack.files.length);
} finally {
  rmSync(host, { recursive: true, force: true });
}
