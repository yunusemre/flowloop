import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentRequest, AgentResult, AgentRunner } from "../src/agent.js";
import { gitOk } from "../src/git.js";
import { silentLogger } from "../src/log.js";
import type { RoleName } from "../src/roles.js";
import { isWorkspace, resolveWorkspaceTask, runWorkspaceTask, workspaceRepos, workspaceRuns } from "../src/workspace.js";
import { addProjectsFrom, readProjects, workspaceRunList } from "../src/ui.js";

/** İki repolu workspace: backend (src/**) ve mobile (app/**); KG/ altında */
function makeWorkspace(): string {
  const ws = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-ws-")), "ekip");
  const repo = (name: string, srcDir: string) => {
    const root = path.join(ws, name);
    const w = (rel: string, body: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), body);
    };
    w("package.json", JSON.stringify({ name, type: "module" }));
    w(`${srcDir}/a.js`, "export const a = 1;\n");
    w(".gitignore", "node_modules/\n");
    w(
      ".flowloop/flowloop.yaml",
      `version: 2\nstack: node\nbaseBranch: ""\nbranchName: "{{jira}}-{{slug}}"\ncommands:\n  testRelated: "node --test {{testFiles}}"\npaths: { edit: ["${srcDir}/**", "test/**"], readDeny: [".env", "**/gizli.json"] }\nmutation: { enabled: false }\nreview: { auto: false }\nworkDir: ${JSON.stringify(path.join(ws, "..", "work"))}\n`,
    );
    const g = (...a: string[]) => gitOk(["-c", "user.name=t", "-c", "user.email=t@t", ...a], root);
    g("init", "-q", "-b", "main");
    g("add", "-A");
    g("commit", "-qm", "chore: init");
  };
  repo("backend", "src");
  repo("mobile", "app");
  fs.mkdirSync(path.join(ws, "notlar")); // git olmayan klasör: workspace reposu sayılmaz
  fs.mkdirSync(path.join(ws, ".flowloop", "tasks"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".flowloop", "tasks", "PROJ-7.md"), "# Görev: Teslimat notu\n\nJira: PROJ-7\n\n1. Backend not alanı döner, mobil gösterir\n");
  return ws;
}

type Script = (req: AgentRequest, n: number) => string | void;
class FakeAgent implements AgentRunner {
  calls: AgentRequest[] = [];
  constructor(private s: Partial<Record<RoleName, Script>>) {}
  async run(req: AgentRequest): Promise<AgentResult> {
    const n = this.calls.filter((c) => c.role === req.role).length + 1;
    this.calls.push(req);
    const text = this.s[req.role]?.(req, n) ?? (req.role === "reviewer" ? "✅\nVERDICT: PASS" : "tamam");
    return { ok: true, text, costUsd: 0.1, denials: [], models: [] };
  }
}
const W = (dir: string, rel: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};
const commitAll = (req: AgentRequest, msg: string) => {
  gitOk(["-c", "user.name=ai", "-c", "user.email=ai@x", "add", "-A"], req.cwd);
  gitOk(["-c", "user.name=ai", "-c", "user.email=ai@x", "commit", "-qm", msg], req.cwd);
};
const PLAN = (scope: string) => `# Plan\n\n## Kabul kriterleri\n- AK-1: not alanı\n\n## Etkilenen dosyalar\n- backend/src/a.js\n\n## Açık sorular\nYok\n\n## Repo kapsamı\n${scope}\n`;

test("workspace: klasör tanınır, repolar bulunur; analist workspace'i okur, kapsamı seçer; geliştirme seçilen repoda", async () => {
  const ws = makeWorkspace();
  assert.equal(isWorkspace(ws), true);
  assert.equal(isWorkspace(path.join(ws, "backend")), false, "repo klasörü workspace değil");
  assert.deepEqual(workspaceRepos(ws).map((r) => r.name), ["backend", "mobile"]);

  const agent = new FakeAgent({
    analist: (req) => void fs.writeFileSync(path.join(req.runRoot, "plan.md"), PLAN("- mobile: yazılabilir\n- backend: salt okunur")),
    developer: (req) => {
      W(req.cwd, "app/a.js", "export const a = 2; // not\n");
      W(req.cwd, "test/not.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { a } from "../app/a.js";\ntest("not", () => assert.ok(a > 1));\n');
    },
    committer: (req) => commitAll(req, "feat(mobil): teslimat notu"),
  });
  let scope: string[] = [];
  const taskFile = await resolveWorkspaceTask(ws, ".flowloop/tasks/PROJ-7.md", { info() {}, ok() {}, warn() {} });
  const s = await runWorkspaceTask({ dir: ws, taskFile, agent, log: silentLogger(), noFetch: true, home: fs.mkdtempSync(path.join(os.tmpdir(), "h-")), onScope: (r) => void (scope = r.map((x) => x.name)) });

  const an = agent.calls[0];
  assert.equal(an.role, "analist");
  assert.equal(an.cwd, ws, "analist workspace'in kendisinde");
  assert.deepEqual(an.perms.edit, ["run:plan.md"]);
  assert.ok(an.policy.readDeny.includes("backend/**/gizli.json") && an.policy.readDeny.includes("**/gizli.json"), "repoların gizli dosya kuralları workspace'e taşınır");
  assert.match(an.prompt, /- backend \(`backend\/`\) — yazılabilir yollar: src\/\*\*, test\/\*\*/);
  assert.match(an.prompt, /BÜTÜN dosya yollarını repo adıyla başlat/);
  assert.deepEqual(scope, ["mobile"]);
  assert.equal(agent.calls.filter((c) => c.role === "analist").length, 1, "geliştirme repoda analiz tekrarlanmaz");
  assert.equal(s.status, "success");
  assert.match(gitOk(["log", "-1", "--format=%s", s.branch!], path.join(ws, "mobile")), /teslimat notu/);
  assert.equal(gitOk(["branch", "--list", s.branch!], path.join(ws, "backend")), "", "salt okunur repoda branch açılmaz");
  assert.deepEqual(s.workspace?.dir, ws);
  const rec = workspaceRuns(ws)[0];
  assert.equal(rec.status, "success");
  assert.equal(rec.primary, "mobile");
  assert.equal(rec.primaryRunId, s.id);
  assert.ok(fs.existsSync(path.join(ws, ".flowloop", "runs", rec.id, "plan.md")));
});

test("workspace: iki repo yazılabilirse ilki ana repo, diğeri ilgili repo; ikisinde de commit", async () => {
  const ws = makeWorkspace();
  const agent = new FakeAgent({
    analist: (req) => void fs.writeFileSync(path.join(req.runRoot, "plan.md"), PLAN("- backend: yazılabilir\n- mobile: yazılabilir")),
    developer: (req) => {
      W(req.cwd, "src/a.js", "export const a = 2; // not\n");
      W(req.cwd, "test/not.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { a } from "../src/a.js";\ntest("not", () => assert.ok(a > 1));\n');
      const m = req.extraDirs!.find((d) => d.includes("wt-mobile"))!;
      W(m, "app/a.js", "export const a = 3; // not\n");
      W(m, "test/not.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { a } from "../app/a.js";\ntest("not", () => assert.ok(a > 1));\n');
    },
    committer: (req) => {
      commitAll(req, "feat(api): not alanı");
      fs.writeFileSync(path.join(req.runRoot, "commit-msg-mobile.txt"), "feat(mobil): not gösterimi");
    },
  });
  const taskFile = await resolveWorkspaceTask(ws, ".flowloop/tasks/PROJ-7.md", { info() {}, ok() {}, warn() {} });
  const s = await runWorkspaceTask({ dir: ws, taskFile, agent, log: silentLogger(), noFetch: true, home: fs.mkdtempSync(path.join(os.tmpdir(), "h-")) });
  assert.equal(s.status, "success");
  assert.match(s.runDir!, /work[\\/]backend[\\/]/, "ana repo backend");
  assert.match(gitOk(["log", "-1", "--format=%s", s.branch!], path.join(ws, "backend")), /not alanı/);
  assert.match(gitOk(["log", "-1", "--format=%s", s.branch!], path.join(ws, "mobile")), /not gösterimi/);
});

test("workspace: plan hiçbir repoyu yazılabilir yapmazsa durur; arayüzde workspace olarak eklenir ve geçmişi listelenir", async () => {
  const ws = makeWorkspace();
  const agent = new FakeAgent({ analist: (req) => void fs.writeFileSync(path.join(req.runRoot, "plan.md"), PLAN("- backend: salt okunur")) });
  const taskFile = await resolveWorkspaceTask(ws, ".flowloop/tasks/PROJ-7.md", { info() {}, ok() {}, warn() {} });
  await assert.rejects(runWorkspaceTask({ dir: ws, taskFile, agent, log: silentLogger(), noFetch: true }), /hiçbir repoyu yazılabilir yapmadı/);
  assert.equal(workspaceRuns(ws)[0].status, "failed");

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "h-"));
  const r = addProjectsFrom(ws, home);
  assert.deepEqual(r.added.map((p) => [p.name, !!p.workspace]), [["ekip", true], ["backend", false], ["mobile", false]]);
  assert.equal(readProjects(home)[0].workspace, true);
  const list = workspaceRunList(ws);
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "failed");
  assert.equal(list[0].batch, true, "analizde kalan iş sürdürülemez");
});

test("workspace: panelden proje seçmeden görev; değişecek repo meşgul sayılır; sohbet ana repoyu bilir; soru modu workspace'i okur", async () => {
  const { startUi } = await import("../src/ui.js");
  const ws = makeWorkspace();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "h-"));
  addProjectsFrom(ws, home);
  const agent = new FakeAgent({
    analist: (req) => {
      if (!fs.existsSync(path.join(req.runRoot, "plan.md")) && req.perms.edit.length) fs.writeFileSync(path.join(req.runRoot, "plan.md"), PLAN("- mobile: yazılabilir"));
      return req.perms.edit.length ? undefined : "Not alanı `mobile/app/a.js:1` içinde.";
    },
    developer: (req) => {
      W(req.cwd, "app/a.js", "export const a = 2; // not\n");
      W(req.cwd, "test/not.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { a } from "../app/a.js";\ntest("not", () => assert.ok(a > 1));\n');
    },
    committer: (req) => commitAll(req, "feat(mobil): teslimat notu"),
  });
  const ui = await startUi({ port: 0, home, createAgent: () => ({ runner: agent, backend: "claude", reason: "test" }), runExtras: { noFetch: true, home } });
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${ui.port}${url}`, { method, headers: { "x-flowloop-token": ui.token, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j;
  };
  const waitFor = async (id: string, pred: (s: any) => boolean) => {
    for (const t0 = Date.now(); Date.now() - t0 < 30_000; await new Promise((r) => setTimeout(r, 50))) {
      const s = (await call("GET", "/api/state")).sessions.find((x: any) => x.id === id);
      if (s && pred(s)) return s;
    }
    throw new Error("zaman aşımı");
  };
  try {
    const { session } = await call("POST", "/api/run", { project: "ekip", task: ".flowloop/tasks/PROJ-7.md", approvePlan: false });
    let s = await waitFor(session, (x) => x.prompt?.kind === "changes" || x.status === "failed");
    assert.equal(s.status, "waiting", JSON.stringify(s.messages.slice(-4)));
    assert.ok(s.messages.some((m: any) => /Değişecek repolar: mobile \(ana\)/.test(m.text)));
    const st = await call("GET", "/api/state");
    assert.equal(st.projects.find((p: any) => p.name === "mobile").busy, true, "değişen repo meşgul");
    assert.equal(st.projects.find((p: any) => p.name === "backend").busy, false, "dokunulmayan repo serbest");
    assert.ok(s.worktree?.includes(`${path.sep}mobile${path.sep}`), "dosya bağlantıları ana reponun çalışma kopyasından");
    await call("POST", `/api/sessions/${session}/answer`, { prompt: s.prompt.id, value: { action: "approve" } });
    s = await waitFor(session, (x) => x.status === "done" || x.status === "failed");
    assert.equal(s.status, "done", JSON.stringify(s.messages.slice(-4)));
    const runs = await call("GET", "/api/projects/ekip/runs");
    assert.equal(runs[0].status, "success");
    assert.match(runs[0].jiraKey, /PROJ-7 \(mobile\)/);

    const { session: q } = await call("POST", "/api/ask", { project: "ekip", question: "Not alanı nerede?" });
    const a = await waitFor(q, (x) => x.status === "done" || x.status === "failed");
    assert.equal(a.status, "done", JSON.stringify(a.messages.slice(-3)));
    const ask = agent.calls.at(-1)!;
    assert.equal(ask.cwd, ws);
    assert.ok(ask.policy.readDeny.includes("mobile/**/gizli.json"));
  } finally {
    await ui.close();
  }
});

test("workspace: kod değişikliği gerekmiyorsa hiçbir repoda çalışma açılmadan başarıyla biter", async () => {
  const ws = makeWorkspace();
  const agent = new FakeAgent({
    analist: (req) => void fs.writeFileSync(path.join(req.runRoot, "plan.md"), PLAN("- backend: salt okunur") + "\n## Kod değişikliği\nGerekmiyor: veri işi.\n- SQL'i çalıştır\n"),
  });
  const taskFile = await resolveWorkspaceTask(ws, ".flowloop/tasks/PROJ-7.md", { info() {}, ok() {}, warn() {} });
  const s = await runWorkspaceTask({ dir: ws, taskFile, agent, log: silentLogger(), noFetch: true });
  assert.equal(s.status, "success");
  assert.deepEqual(s.noCode, { reason: "veri işi.", manual: ["SQL'i çalıştır"] });
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist"]);
  assert.equal(workspaceRuns(ws)[0].status, "success");
  assert.equal(workspaceRunList(ws)[0].status, "success");
  assert.equal(gitOk(["branch", "--list"], path.join(ws, "backend")).trim(), "* main");
});
