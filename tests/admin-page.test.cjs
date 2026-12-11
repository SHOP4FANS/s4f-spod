const assert = require("node:assert/strict");
const { it } = require("node:test");
const path = require("node:path");
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { create } = require("react-test-renderer");
const { act } = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const { fixture } = require("./helpers/plugin.cjs");
// React runs real hooks and updates. Medusa visual components become simple host nodes.
function page(fetch) {
  const toastCalls = [];
  const ui = Object.fromEntries(
    ["Button", "Container", "Heading", "Text", "Badge", "IconButton"].map((name) => [
      name,
      (props) => React.createElement(name, props),
    ]),
  );
  ui.Table = (props) => React.createElement("Table", props);
  for (const name of ["Header", "Row", "HeaderCell", "Body", "Cell"])
    ui.Table[name] = (props) => React.createElement(`Table.${name}`, props);
  ui.toast = {
    success: (...args) => toastCalls.push(["success", ...args]),
    error: (...args) => toastCalls.push(["error", ...args]),
  };
  const filename = path.resolve(__dirname, "../src/admin/routes/spreadconnect/page.tsx");
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const normalRequire = mod.require.bind(mod);
  mod.require = (id) =>
    id === "../../lib/client"
      ? { sdk: { client: { fetch } } }
      : id === "@medusajs/ui"
        ? ui
        : id === "@medusajs/admin-sdk"
          ? { defineRouteConfig: (x) => x }
          : id === "@medusajs/icons"
            ? { ChatBubbleLeftRight: "ChatIcon", Trash: "Trash", Spinner: "Spinner" }
            : normalRequire(id);
  mod._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2021,
      },
    }).outputText,
    filename,
  );
  return { Page: mod.exports.default, config: mod.exports.config, toastCalls };
}
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}
async function mount(t, fetch) {
  const p = page(fetch);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let renderer;
  await act(async () => {
    renderer = create(
      React.createElement(QueryClientProvider, { client }, React.createElement(p.Page)),
    );
  });
  await settle();
  t.after(() => {
    act(() => renderer.unmount());
    client.clear();
  });
  return { ...p, renderer };
}
it("Admin renders captured subscription rows through the SDK", async (t) => {
  const h = await mount(t, async (url) => {
    assert.equal(url, "/admin/spreadconnect/hooks");
    return { subscriptions: fixture("subscriptions.list").data };
  });
  assert.equal(
    h.renderer.root.findAllByType("IconButton").length,
    fixture("subscriptions.list").data.length,
  );
  assert.equal(h.config.label, "Spreadconnect");
});
it("Admin reports query errors with a retry action", async (t) => {
  const h = await mount(t, async () => {
    throw new Error("offline");
  });
  assert.match(JSON.stringify(h.renderer.toJSON()), /Could not load webhooks/);
  assert.equal(h.renderer.root.findAllByType("Button").length, 2);
});
it("Admin reports partial registration failures and refreshes subscriptions", async (t) => {
  const calls = [];
  const h = await mount(t, async (url, options) => {
    calls.push([url, options]);
    return options
      ? { data: [{ event: "Article.added", status: "failed" }] }
      : { subscriptions: [] };
  });
  await act(async () => h.renderer.root.findByType("Button").props.onClick());
  await settle();
  assert.deepEqual(calls[1], ["/admin/spreadconnect/hooks/register", { method: "POST" }]);
  assert.equal(h.toastCalls[0][0], "error");
  assert.match(JSON.stringify(h.renderer.toJSON()), /Registration failed for/);
  assert.equal(calls.length, 3);
});
it("Admin deletion uses the SDK and refreshes the table", async (t) => {
  let deleted = false;
  const h = await mount(t, async (url, options) => {
    if (options) {
      assert.equal(options.method, "DELETE");
      deleted = true;
      return { status: 200 };
    }
    return { subscriptions: deleted ? [] : fixture("subscriptions.list").data.slice(0, 1) };
  });
  await act(async () => h.renderer.root.findByType("IconButton").props.onClick());
  await settle();
  assert.equal(h.toastCalls[0][0], "success");
  assert.match(JSON.stringify(h.renderer.toJSON()), /No webhooks are registered/);
});
