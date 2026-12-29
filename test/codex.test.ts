import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { decideCodex, patchFiles, readOnlyPaths } from "../src/codexhook.js";
import { CodexAgentRunner, codexArgs, type CodexOptions } from "../src/codex.js";
import type { HookContext } from "../src/cursor.js";
import { backendsFor, RoutingRunner } from "../src/backend.js";
import { configSchema, modelFor, parseModelPref } from "../src/config.js";
import { DEFAULT_FORBIDDEN_FLAGS } from "../src/policy.js";
import { silentLogger } from "../src/log.js";
import type { AgentRequest, AgentResult, AgentRunner } from "../src/agent.js";

function sandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-codex-"));
  const wt = path.join(base, "wt");
  const run = path.join(base, "run");
  fs.mkdirSync(path.join(wt, "src"), { recursive: true });
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(wt, "src/a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(wt, ".env"), "SECRET=1\n");
  return { base, wt, run };
}
const devPerms = { tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash"], read: ["**", "run:**"], edit: ["src/**"], bash: ["npx jest --findRelatedTests", "git status"] };
const analistPerms = { tools: ["Read", "Glob", "Grep", "Edit", "Write"], read: ["**", "run:**"], edit: ["run:plan.md"], bash: [] };
const ctxFor = (wt: string, run: string, perms: HookContext["perms"], role: HookContext["role"] = "developer"): HookContext => ({
  role,
  perms,
  policy: { repoRoot: wt, runRoot: run, readDeny: [".env"], forbiddenFlags: DEFAULT_FORBIDDEN_FLAGS },
  denialsFile: path.join(run, "d.ndjson"),
});
const bash = (cwd: string, command: string) => ({ hook_event_name: "PreToolUse", cwd, tool_name: "Bash", tool_input: { command } });
const patch = (cwd: string, body: string) => ({ hook_event_name: "PreToolUse", cwd, tool_name: "apply_patch", tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch\n` } });

test("codex hook: kabuğu olmayan analist dosyaları salt okuyan komutlarla okur; gizli dosya ve yazan seçenekler reddedilir", () => {
  const { wt, run } = sandbox();
  const c = ctxFor(wt, run, analistPerms, "analist");
  const ok = (cmd: string) => assert.equal(decideCodex(c, bash(wt, cmd)).allow, true, cmd);
  const no = (cmd: string, why?: RegExp) => {
    const d = decideCodex(c, bash(wt, cmd));
    assert.equal(d.allow, false, cmd);
    if (why) assert.match(d.reason, why);
  };
  ok("cat src/a.ts");
  ok("sed -n '1,40p' src/a.ts");
  ok("rg -n 'export const' src");
  ok("rg TODO");
  ok("ls -la");
  ok("find src -name '*.ts' -type f");
  ok("head -n 20 src/a.ts");
  no("cat .env", /gizli|readDeny|okun/i);
  no("rg SECRET .env");
  no("sed -i 's/a/b/' src/a.ts");
  no("sed -n '1p;w out.txt' src/a.ts");
  no("find . -name x -delete", /yazar/);
  no("rg --pre ./x.sh foo", /başka program/);
  no("cat src/a.ts | head", /kabuk karakteri/);
  no("npm test", /sadece okuyabilir/);
  no("echo hi > src/b.ts");
});

test("codex hook: developer'ın izinli komutları ve apply_patch yolları; silme ve izin dışı yol reddedilir", () => {
  const { wt, run } = sandbox();
  const c = ctxFor(wt, run, devPerms);
  assert.equal(decideCodex(c, bash(wt, "npx jest --findRelatedTests src/a.ts")).allow, true);
  assert.equal(decideCodex(c, bash(wt, "git status")).allow, true);
  assert.equal(decideCodex(c, bash(wt, "git push origin x")).allow, false);
  assert.equal(decideCodex(c, bash(wt, "cat src/a.ts")).allow, true, "kabuğu olan rol de okuyabilir");
  assert.equal(decideCodex(c, patch(wt, "*** Update File: src/a.ts\n@@\n-export const a = 1;\n+export const a = 2;")).allow, true);
  assert.equal(decideCodex(c, patch(wt, "*** Add File: src/new.ts\n+x")).allow, true);
  const outside = decideCodex(c, patch(wt, "*** Add File: package.json\n+{}"));
  assert.equal(outside.allow, false);
  const del = decideCodex(c, patch(wt, "*** Delete File: src/a.ts"));
  assert.equal(del.allow, false);
  assert.match(del.reason, /silinemez[\s\S]*boşalt/);
  const move = decideCodex(c, patch(wt, "*** Update File: src/a.ts\n*** Move to: ../x.ts\n@@\n+x"));
  assert.equal(move.allow, false, "taşıma hedefi de denetlenir");
  assert.equal(decideCodex(c, { hook_event_name: "PreToolUse", cwd: wt, tool_name: "write_stdin", tool_input: { session_id: 1, chars: "" } }).allow, true);
  assert.equal(decideCodex(c, { hook_event_name: "PreToolUse", cwd: wt, tool_name: "write_stdin", tool_input: { session_id: 1, chars: "rm -rf /\n" } }).allow, false);
  assert.equal(decideCodex(c, { hook_event_name: "PreToolUse", cwd: wt, tool_name: "mcp__x__y", tool_input: {} }).allow, false);
  assert.equal(decideCodex(c, { hook_event_name: "PreToolUse", cwd: wt, tool_name: "view_image", tool_input: { path: ".env" } }).allow, false);
});

test("codex hook: yardımcılar — yama dosyaları ve salt okunan yollar", () => {
  assert.deepEqual(patchFiles("*** Begin Patch\n*** Add File: a.ts\n+x\n*** Update File: b.ts\n*** Move to: c.ts\n@@\n*** Delete File: d.ts\n*** End Patch"), [
    { path: "a.ts", op: "add" },
    { path: "b.ts", op: "update" },
    { path: "c.ts", op: "move" },
    { path: "d.ts", op: "delete" },
  ]);
  assert.deepEqual(readOnlyPaths("rg -n -g '*.ts' foo src lib"), { paths: ["src", "lib"] });
  assert.deepEqual(readOnlyPaths("grep -e foo src/a.ts"), { paths: ["src/a.ts"] });
  assert.ok("deny" in (readOnlyPaths("grep -e foo -r src") ?? {}));
  assert.deepEqual(readOnlyPaths("rg -f patterns.txt src"), { paths: ["patterns.txt", "src"] });
  assert.equal(readOnlyPaths("python3 -c x"), undefined);
});

test("codex: exec argümanları — hook bu çağrıya özel, kullanıcı ayarı yüklenmez, web ve alt ajan kapalı; resume sırası", () => {
  const o: CodexOptions = { bin: "codex", model: "", timeoutMin: 30, sandbox: "workspace-write", network: true, extraArgs: [] };
  const a = codexArgs(o, { cwd: "/wt", runRoot: "/run", extraDirs: ["/rel"], model: "gpt-x" }, 'node "h.js" "c.json"', "görev");
  assert.deepEqual(a.slice(0, 9), ["exec", "-s", "workspace-write", "-C", "/wt", "--add-dir", "/run", "--add-dir", "/rel"]);
  for (const f of ["--json", "--ignore-user-config", "--dangerously-bypass-hook-trust", "--no-subagents"]) assert.ok(a.includes(f), f);
  assert.equal(a[a.indexOf("--web-search") + 1], "disabled");
  assert.ok(a.includes('approval_policy="never"'));
  assert.ok(a.includes("sandbox_workspace_write.network_access=true"));
  assert.ok(a.some((x) => x.startsWith("hooks.PreToolUse=") && x.includes('"node \\"h.js\\" \\"c.json\\""')));
  assert.deepEqual(a.slice(a.indexOf("-m"), a.indexOf("-m") + 2), ["-m", "gpt-x"]);
  assert.equal(a.at(-1), "görev");
  const r = codexArgs(o, { cwd: "/wt", runRoot: "/run", resumeSessionId: "th-1" }, "h", "devam");
  assert.equal(r[r.indexOf("resume") - 1], "/run", "kum havuzu ve klasörler resume'dan önce");
  assert.deepEqual(r.slice(-2), ["th-1", "devam"]);
});

test("rol başına araç: proje rol ayarı > genel rol tercihi (codex:…) > proje agent > genel tercih; model de araca göre", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-home-"));
  fs.mkdirSync(path.join(home, ".flowloop"));
  fs.writeFileSync(path.join(home, ".flowloop", "config.json"), JSON.stringify({ models: { default: "claude-opus-5-6", reviewer: "codex:gpt-5.5-codex", review: "codex" } }));
  const cfg = configSchema.parse({ version: 2, commands: { testRelated: "x {{files}}" }, paths: { edit: ["src/**"] }, roles: { committer: { agent: "cursor" } } });
  const b = backendsFor(cfg, "claude", undefined, home);
  assert.deepEqual(b, { analist: "claude", developer: "claude", reviewer: "codex", review: "codex", committer: "cursor" });
  assert.deepEqual(backendsFor(cfg, "claude", "claude", home).reviewer, "claude", "--agent hepsini değiştirir");
  assert.deepEqual(modelFor(cfg, "reviewer", { home, backend: "codex" }), { model: "gpt-5.5-codex", from: "genel ayar" });
  assert.deepEqual(modelFor(cfg, "review", { home, backend: "codex" }), { from: "varsayılan" }, "codex tek başına = Codex'in varsayılanı");
  assert.deepEqual(modelFor(cfg, "developer", { home, backend: "claude" }), { model: "claude-opus-5-6", from: "genel ayar" });
  assert.deepEqual(modelFor(cfg, "reviewer", { home, backend: "claude" }), { model: "claude-opus-5-6", from: "genel ayar" }, "--agent claude ile codex tercihi atlanır");
  // projede genel model Claude adıdır; Codex rolüne geçmez
  const withModel = configSchema.parse({ version: 2, commands: { testRelated: "x {{files}}" }, paths: { edit: ["src/**"] }, model: "claude-sonnet-5-6" });
  assert.deepEqual(modelFor(withModel, "reviewer", { home, backend: "codex" }), { model: "gpt-5.5-codex", from: "genel ayar" });
  // genel=codex: projede agent seçilmemişse bütün roller
  fs.writeFileSync(path.join(home, ".flowloop", "config.json"), JSON.stringify({ models: { default: "codex", developer: "claude-opus-5-6" } }));
  assert.deepEqual(Object.values(backendsFor(cfg, "claude", undefined, home)), ["codex", "claude", "codex", "codex", "cursor"]);
  assert.deepEqual(parseModelPref("cursor:gpt-5"), { agent: "cursor", model: "gpt-5" });
  assert.deepEqual(parseModelPref("claude-opus-5-6"), { model: "claude-opus-5-6" });
});

test("RoutingRunner: her istek rolünün aracına gider", async () => {
  const seen: string[] = [];
  const fake = (name: string): AgentRunner => ({ run: async (req: AgentRequest): Promise<AgentResult> => (seen.push(`${req.role}@${name}`), { ok: true, text: "", costUsd: 0, denials: [] }) });
  const r = new RoutingRunner({ claude: fake("claude"), codex: fake("codex") }, { analist: "claude", developer: "claude", reviewer: "codex", review: "codex", committer: "claude" });
  for (const role of ["developer", "reviewer"] as const) await r.run({ role } as AgentRequest);
  assert.deepEqual(seen, ["developer@claude", "reviewer@codex"]);
});

// ───────────── gerçek Codex CLI, sahte model sunucusuyla (FLOWLOOP_TEST_CODEX=<codex yolu> verilirse) ─────────────
const CODEX = process.env.FLOWLOOP_TEST_CODEX;

/** Responses API'yi taklit eder: sırayla verilen adımları (araç çağrısı ya da mesaj) döner, istekleri kaydeder */
function mockModel(steps: ({ call: string; args: unknown } | { custom: string; input: string } | { message: string })[]) {
  const requests: { input: unknown[] }[] = [];
  let n = 0;
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (!req.url?.includes("/responses")) return res.writeHead(404).end("{}");
      requests.push(JSON.parse(body));
      const step = steps[n++] ?? { message: "bitti" };
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const id = `resp_${n}`;
      send("response.created", { response: { id } });
      const item =
        "call" in step
          ? { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: step.call, arguments: JSON.stringify(step.args) }
          : "custom" in step
            ? { type: "custom_tool_call", id: `ct_${n}`, call_id: `call_${n}`, name: step.custom, input: step.input }
            : { type: "message", role: "assistant", id: `msg_${n}`, content: [{ type: "output_text", text: step.message }] };
      send("response.output_item.done", { output_index: 0, item });
      send("response.completed", { response: { id, usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 10 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 120 } } });
      res.end();
    });
  });
  return new Promise<{ url: string; requests: typeof requests; close: () => void }>((resolve) =>
    srv.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/v1`, requests, close: () => srv.close() })),
  );
}

test("codex (gerçek CLI): hook her araç çağrısında çalışır; izin dışı komut ve yazma engellenir, gerekçe modele döner", { skip: !CODEX }, async () => {
  const { wt, run } = sandbox();
  spawnSync("git", ["init", "-q"], { cwd: wt });
  const model = await mockModel([
    { call: "exec_command", args: { cmd: "cat src/a.ts" } },
    { call: "exec_command", args: { cmd: "cat .env" } },
    { custom: "apply_patch", input: "*** Begin Patch\n*** Add File: package.json\n+{}\n*** End Patch\n" },
    { custom: "apply_patch", input: "*** Begin Patch\n*** Add File: src/b.ts\n+export const b = 1;\n*** End Patch\n" },
    { message: "tamam" },
  ]);
  // kullanıcının ~/.codex'ine dokunmamak için ayrı CODEX_HOME; model sağlayıcısı sahte sunucu
  const home = fs.mkdtempSync(path.join(os.homedir(), ".flowloop-codex-test-"));
  const env = { CODEX_HOME: home, MOCK_KEY: "x", NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    const runner = new CodexAgentRunner({
      bin: CODEX!,
      model: "gpt-5.5-codex",
      timeoutMin: 2,
      sandbox: "workspace-write",
      network: false,
      extraArgs: ["-c", "model_provider=\"mock\"", "-c", `model_providers.mock={name="mock",base_url="${model.url}",env_key="MOCK_KEY",wire_api="responses"}`],
    });
    const res = await runner.run({
      role: "developer", persona: "dev", prompt: "görev", cwd: wt, runRoot: run, perms: devPerms,
      policy: { repoRoot: wt, runRoot: run, readDeny: [".env"], forbiddenFlags: DEFAULT_FORBIDDEN_FLAGS },
      budgetUsd: 1, isolation: true, claudeMd: false, log: silentLogger(),
    } as AgentRequest);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.text, "tamam");
    assert.ok(res.sessionId);
    const outputs = model.requests.slice(1).map((r) => JSON.stringify(r.input.at(-1)));
    assert.match(outputs[0], /export const a = 1/, "izinli okuma çalıştı");
    assert.match(outputs[1], /blocked by PreToolUse hook[\s\S]*Reddedildi/, "gizli dosya okunmadı");
    assert.match(outputs[2], /blocked by PreToolUse hook/, "izin dışı yola yazılmadı");
    assert.ok(!fs.existsSync(path.join(wt, "package.json")));
    assert.equal(fs.readFileSync(path.join(wt, "src/b.ts"), "utf8"), "export const b = 1;\n", "izinli yazma çalıştı");
    assert.deepEqual(res.denials.map((d) => d.tool), ["Read", "Write"]);
    assert.equal(fs.readFileSync(path.join(run, ".codex-ctl", "developer-calls.log"), "utf8").trim().split("\n").length, 4, "her çağrıda hook çalıştı");
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    model.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});


test("maliyet metni: Codex/Cursor dolar bildirmez; karışıkta dolar sadece Claude rollerinin", async () => {
  const { costText } = await import("../src/orchestrator.js");
  assert.equal(costText({ backend: "claude", totalCostUsd: 1.5 }), "$1.50");
  assert.equal(costText({ backend: "cursor", totalCostUsd: 0 }), "Cursor aboneliği (maliyet bildirilmez)");
  assert.equal(costText({ backend: "codex", totalCostUsd: 0 }), "Codex (dolar maliyeti bildirilmez)");
  assert.equal(costText({ backend: "claude", backends: { analist: "claude", developer: "claude", reviewer: "codex", review: "codex", committer: "claude" }, totalCostUsd: 2 }), "$2.00 (sadece Claude rolleri)");
});

test("codex hook: rg klasörde aranırken git'teki gizli dosyayı okuyacaksa reddedilir, -g '!desen' ile dışarıda bırakılınca izin; grep -r ve gizlileri açan rg seçenekleri yasak", () => {
  const { wt, run } = sandbox();
  fs.writeFileSync(path.join(wt, "src/appsettings.Production.json"), '{"Password":"x"}');
  spawnSync("git", ["init", "-q"], { cwd: wt });
  spawnSync("git", ["add", "-A"], { cwd: wt });
  const c = ctxFor(wt, run, analistPerms, "analist");
  c.policy.readDeny = [".env", "**/appsettings.*.json"];
  const d = decideCodex(c, bash(wt, "rg Password src"));
  assert.equal(d.allow, false);
  assert.match(d.reason, /gizli dosyaları da okur \(src\/appsettings\.Production\.json\)[\s\S]*-g '!appsettings\.Production\.json'/);
  assert.equal(decideCodex(c, bash(wt, "rg Password src -g '!appsettings.*.json'")).allow, true);
  assert.equal(decideCodex(c, bash(wt, "rg Password src/a.ts")).allow, true, "tek dosya araması etkilenmez");
  assert.equal(decideCodex(c, bash(wt, "rg --hidden SECRET")).allow, false);
  assert.equal(decideCodex(c, bash(wt, "rg -uu SECRET")).allow, false);
  assert.equal(decideCodex(c, bash(wt, "grep -rn SECRET .")).allow, false);
  assert.equal(decideCodex(c, bash(wt, "grep -n export src/a.ts")).allow, true);
});
