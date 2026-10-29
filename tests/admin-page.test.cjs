const assert = require("node:assert/strict");
const { it } = require("node:test");
const path = require("node:path");
const Module = require("node:module");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { create, act } = require("react-test-renderer");
const { fixture } = require("./helpers/plugin.cjs");
// React runs real hooks and updates. Medusa visual components become simple host nodes.
function page() {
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
    id === "@medusajs/ui"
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
const response = (data, ok = true) => ({ ok, json: async () => data });
async function mount(t, fetch) {
  t.mock.method(globalThis, "fetch", fetch);
  t.mock.method(console, "error", () => {});
  const p = page();
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(p.Page));
  });
  t.after(() => act(() => renderer.unmount()));
  return { ...p, renderer };
}
it("admin page shows loading before the request resolves and renders captured subscription rows", async (t) => {
  let finish;
  const promise = new Promise((resolve) => {
    finish = resolve;
  });
  const h = await mount(t, async (url) => {
    assert.equal(url, "/admin/spreadconnect/hooks");
    return promise;
  });
  assert.match(JSON.stringify(h.renderer.toJSON()), /Loading webhooks/);
  await act(async () => finish(response({ subscriptions: fixture("subscriptions.list").data })));
  assert.equal(
    h.renderer.root.findAllByType("IconButton").length,
    fixture("subscriptions.list").data.length,
  );
  assert.match(JSON.stringify(h.renderer.toJSON()), /Article.added/);
  assert.equal(h.config.label, "Spreadconnect");
});
it("admin page shows an empty state when the response has no subscriptions", async (t) => {
  const h = await mount(t, async () => response({}));
  assert.match(JSON.stringify(h.renderer.toJSON()), /No active webhooks/);
});
for (const mode of ["http", "network", "json"])
  it(`admin page reports ${mode} loading errors and ends the loading state`, async (t) => {
    const h = await mount(t, async () => {
      if (mode === "network") throw new Error("offline");
      return mode === "json"
        ? {
            ok: true,
            json: async () => {
              throw new Error("invalid JSON");
            },
          }
        : response({}, false);
    });
    assert.equal(h.toastCalls[0][0], "error");
    assert.doesNotMatch(JSON.stringify(h.renderer.toJSON()), /Loading webhooks/);
  });
it("admin registration sends POST, disables its loading state afterward, and refreshes subscriptions", async (t) => {
  const calls = [];
  const h = await mount(t, async (url, options) => {
    calls.push([url, options]);
    return response({ subscriptions: [] });
  });
  await act(async () => h.renderer.root.findByType("Button").props.onClick());
  assert.deepEqual(calls, [
    ["/admin/spreadconnect/hooks", undefined],
    ["/admin/spreadconnect/hooks/register", { method: "POST" }],
    ["/admin/spreadconnect/hooks", undefined],
  ]);
  assert.equal(h.toastCalls[0][0], "success");
  assert.equal(h.renderer.root.findByType("Button").props.isLoading, false);
});
it("admin registration reports request failures and clears its loading state", async (t) => {
  const h = await mount(t, async (url, options) => response({ subscriptions: [] }, !options));
  await act(async () => h.renderer.root.findByType("Button").props.onClick());
  assert.equal(h.toastCalls[0][0], "error");
  assert.equal(h.renderer.root.findByType("Button").props.isLoading, false);
});
it("admin deletion disables all delete buttons until completion and refreshes the table", async (t) => {
  const subscriptions = fixture("subscriptions.list").data.slice(0, 2),
    calls = [];
  let finish;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const h = await mount(t, async (url, options) => {
    calls.push([url, options]);
    return options ? pending : response({ subscriptions: calls.length > 1 ? [] : subscriptions });
  });
  let action;
  await act(async () => {
    action = h.renderer.root.findAllByType("IconButton")[0].props.onClick();
  });
  assert.ok(h.renderer.root.findAllByType("IconButton").every((x) => x.props.disabled));
  assert.equal(h.renderer.root.findAllByType("IconButton")[0].props.isLoading, true);
  await act(async () => {
    finish(response({ status: 200 }));
    await action;
  });
  assert.deepEqual(calls[1], [
    `/admin/spreadconnect/hooks/${subscriptions[0].id}`,
    { method: "DELETE" },
  ]);
  assert.equal(calls.length, 3);
  assert.equal(h.toastCalls[0][0], "success");
  assert.match(JSON.stringify(h.renderer.toJSON()), /No active webhooks/);
});
it("admin deletion reports failure, retains rows, and enables delete buttons again", async (t) => {
  const h = await mount(t, async (url, options) =>
    response({ subscriptions: fixture("subscriptions.list").data.slice(0, 2) }, !options),
  );
  await act(async () => h.renderer.root.findAllByType("IconButton")[0].props.onClick());
  assert.equal(h.toastCalls[0][0], "error");
  assert.ok(
    h.renderer.root
      .findAllByType("IconButton")
      .every((x) => !x.props.disabled && !x.props.isLoading),
  );
});
