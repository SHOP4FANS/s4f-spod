const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const root = path.resolve(__dirname, "../../.medusa/server/src");
const fixture = (name) =>
  JSON.parse(
    fs.readFileSync(path.join(__dirname, "../fixtures/spreadconnect", `${name}.json`), "utf8"),
  );
const articlePayload = (eventType = "Article.added", article = fixture("articles.get").data) => ({
  eventType,
  data: { pointOfSaleId: 900000001, article },
});
// Each test gets a separate logger and container. Unknown dependencies fail immediately.
function makeLogger() {
  const calls = [];
  return {
    calls,
    ...Object.fromEntries(
      ["info", "warn", "error", "debug"].map((name) => [
        name,
        (...args) => calls.push([name, ...args]),
      ]),
    ),
  };
}
const container = (services) => ({
  resolve(name) {
    if (!(name in services)) throw new Error(`Unexpected dependency: ${name}`);
    return services[name];
  },
});
// Load compiled plugin modules with local dependency doubles. Never change the global require cache.
function load(relative, overrides = {}) {
  const cache = new Map();
  function visit(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = new Module(filename, module);
    mod.filename = filename;
    mod.paths = Module._nodeModulePaths(path.dirname(filename));
    cache.set(filename, mod);
    const normalRequire = mod.require.bind(mod);
    mod.require = (id) => {
      if (Object.hasOwn(overrides, id)) return overrides[id];
      if (Object.hasOwn(overrides, id + ".js")) return overrides[id + ".js"];
      const resolved = Module._resolveFilename(id, mod);
      if (Object.hasOwn(overrides, resolved)) return overrides[resolved];
      return resolved.startsWith(root + path.sep) ? visit(resolved) : normalRequire(id);
    };
    mod._compile(fs.readFileSync(filename, "utf8"), filename);
    return mod.exports;
  }
  return visit(path.join(root, relative));
}
// These doubles expose step handlers. They do not simulate Medusa transactions or rollback.
const workflowSdk = {
  createStep: (name, invoke, compensate) => Object.assign(() => {}, { invoke, compensate }),
  createWorkflow: (name, compose) => ({ name, compose }),
  StepResponse: class {
    constructor(result) {
      this.result = result;
    }
  },
  WorkflowResponse: class {
    constructor(result) {
      this.result = result;
    }
  },
};
module.exports = { root, fixture, articlePayload, makeLogger, container, load, workflowSdk };
