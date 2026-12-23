import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanModels, modelFor, readUserConfig, writeUserConfig } from "../src/config.js";
import { startUi } from "../src/ui.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-model-"));
const cfg = (model = "", roles = {}) => ({ model, roles });

test("model önceliği: proje rol → proje genel → bütün projeler rol → bütün projeler genel → varsayılan", () => {
  const home = tmp();
  assert.deepEqual(modelFor(cfg(), "developer", { home }), { from: "varsayılan" });
  writeUserConfig({ jiraBaseUrl: "https://a.atlassian.net", models: { default: "g", developer: "d" } }, home);
  assert.deepEqual(modelFor(cfg(), "reviewer", { home }), { model: "g", from: "genel ayar" });
  assert.deepEqual(modelFor(cfg(), "developer", { home }), { model: "d", from: "genel ayar" });
  assert.deepEqual(modelFor(cfg("p"), "developer", { home }), { model: "p", from: "proje" });
  assert.deepEqual(modelFor(cfg("p", { developer: { model: "pd" } }), "developer", { home }), { model: "pd", from: "proje" });
  // Claude model adları Cursor'a verilmez
  assert.deepEqual(modelFor(cfg(), "developer", { home, backend: "cursor" }), { from: "varsayılan" });
  assert.equal(modelFor(cfg("p"), "developer", { home, backend: "cursor" }).model, "p");
});

test("model ayarı temizlenir; bayrak gibi görünen ad reddedilir", () => {
  assert.deepEqual(cleanModels({ default: " claude-fable-5-2 ", developer: "", baska: "x" }), { default: "claude-fable-5-2" });
  assert.throws(() => cleanModels({ analist: "--dangerously" }), /Geçersiz model/);
  assert.throws(() => cleanModels({ analist: "a b" }), /Geçersiz model/);
});

test("ui: modeller okunur ve kaydedilir; diğer genel ayarlar korunur", async () => {
  const home = tmp();
  writeUserConfig({ jiraBaseUrl: "https://a.atlassian.net" }, home);
  const ui = await startUi({ home, port: 0, token: "t".repeat(32) });
  try {
    const call = async (method: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${ui.port}/api/models`, { method, headers: { "x-flowloop-token": "t".repeat(32), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: (await r.json()) as any };
    };
    assert.deepEqual((await call("GET")).json.models, {});
    assert.equal((await call("POST", { models: { default: "claude-fable-5-2", committer: "" } })).status, 200);
    assert.deepEqual(readUserConfig(home), { jiraBaseUrl: "https://a.atlassian.net", models: { default: "claude-fable-5-2" } });
    assert.notEqual((await call("POST", { models: { default: "--x" } })).status, 200);
    assert.deepEqual((await call("GET")).json.models, { default: "claude-fable-5-2" });
  } finally {
    await ui.close();
  }
});
