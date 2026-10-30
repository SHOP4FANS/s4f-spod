const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");

const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" }),
);
const files = new Set(pack.files.map(({ path }) => path));
for (const file of [
  "README.md",
  "LICENSE",
  ".medusa/server/src/jobs/spreadconnect-stock-sync.js",
  ".medusa/server/src/workflows/hooks/spreadconnect-stock.js",
  ".medusa/server/src/workflows/inventory/sync-stock.js",
  ".medusa/server/src/api/validate-spreadconnect-payment-stock.js",
  ".medusa/server/src/workflows/index.js",
  ".medusa/server/src/workflows/index.d.ts",
  ".medusa/server/src/workflows/hooks/shipping-context.js",
  ".medusa/server/src/modules/spreadconnect/index.js",
  ".medusa/server/src/modules/spreadconnect/index.d.ts",
  ".medusa/server/src/providers/spreadconnect-fulfillment/index.js",
  ".medusa/server/src/admin/index.js",
])
  assert.ok(files.has(file), `Missing package file: ${file}`);
assert.ok(
  [...files].some((file) => /migrations\/Migration.*\.js$/.test(file)),
  "Missing migrations",
);
for (const file of files) {
  assert.ok(!/^(node_modules|tests|src)\//.test(file), `Unexpected package file: ${file}`);
  if (/\.(js|mjs|json|ts)$/.test(file)) {
    assert.ok(
      !/\/Users\/konradholzenbein\//.test(readFileSync(file, "utf8")),
      `Local path in ${file}`,
    );
  }
}
console.log(`Package checked: ${files.size} files, ${pack.size} bytes.`);
