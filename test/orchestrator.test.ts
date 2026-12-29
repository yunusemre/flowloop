import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentRequest, AgentResult, AgentRunner } from "../src/agent.js";
import { gitOk, sh, workingTreeHash } from "../src/git.js";
import { silentLogger } from "../src/log.js";
import { MutantSandbox } from "../src/mutant.js";
import { FlowloopError, runTask, type ChangeDecision, type ChangeReviewInfo, type PlanDecision, type ScopeReviewInfo } from "../src/orchestrator.js";
import type { RoleName } from "../src/roles.js";

// ───────────── küçük örnek repo ─────────────
function makeRepo(extraCfg = "", opts: { commands?: string; files?: Record<string, string> } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-e2e-"));
  const w = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  w("package.json", JSON.stringify({ name: "demo", type: "module", scripts: { test: "node --test" } }));
  w("src/fiyat.js", 'export function fiyat(kg) {\n  return kg <= 5 ? 90 : 140;\n}\n');
  w("test/fiyat.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { fiyat } from "../src/fiyat.js";\ntest("3 kg", () => assert.equal(fiyat(3), 90));\n');
  w("README.md", "# demo\n");
  w(".gitignore", "node_modules/\n");
  w(".flowloop/tasks/ekspres.md", "# Görev: Ekspres teslimat\n\nJira: PROJ-42\n\n1. ekspres +50 TL\n");
  for (const [k, v] of Object.entries(opts.files ?? {})) w(k, v);
  w(
    ".flowloop/flowloop.yaml",
    `version: 2
stack: node
baseBranch: ""
branchName: "{{jira}}-{{slug}}"
commands:
${opts.commands ?? '  testRelated: "node --test {{testFiles}}"'}
paths: { edit: ["src/**", "test/**"], readDeny: [".env"] }
mutation: { enabled: true }
review: { auto: false }
budgets: { analist: 1, gelistir: 3, commit: 0.5, total: 5 }
maxIterations: 3
workDir: ${JSON.stringify(path.join(root, "..", path.basename(root) + "-work"))}
${extraCfg}`,
  );
  const g = (...a: string[]) => gitOk(a, root);
  g("init", "-q", "-b", "main");
  // testler makinenin global git ayarına bağlı olmasın ("Başlatan" bilgisi buradan okunur)
  g("config", "user.name", "Test Kişi");
  g("config", "user.email", "test@sirket.com");
  g("-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
  g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "chore: init");
  return root;
}

// ───────────── sahte ajan: her rol için senaryo ─────────────
type Script = (req: AgentRequest, call: number) => string | void;
class FakeAgent implements AgentRunner {
  calls: { role: RoleName; prompt: string; mcp: string[]; model?: string }[] = [];
  constructor(private scripts: Partial<Record<RoleName, Script>>, private cost = 0.1) {}
  async run(req: AgentRequest): Promise<AgentResult> {
    const n = this.calls.filter((c) => c.role === req.role).length + 1;
    this.calls.push({ role: req.role, prompt: req.prompt, mcp: Object.keys(req.extraMcpServers ?? {}), model: req.model });
    const text = this.scripts[req.role]?.(req, n) ?? "tamam";
    return { ok: true, text, costUsd: this.cost, denials: [], models: [req.role === "reviewer" ? "claude-opus-4-test" : "claude-sonnet-4-test"] };
  }
}
const W = (req: AgentRequest, rel: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(req.cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(req.cwd, rel), body);
};
const planFile = (req: AgentRequest) => path.join(req.runRoot, "plan.md");
const GIT = (req: AgentRequest, ...a: string[]) => gitOk(["-c", "user.name=ai", "-c", "user.email=ai@x", ...a], req.cwd);

const good: Partial<Record<RoleName, Script>> = {
  analist: (req) => {
    fs.writeFileSync(planFile(req), "# Plan\nAK-1: ekspres +50\n");
  },
  developer: (req) => {
    W(req, "src/fiyat.js", 'export function fiyat(kg, ekspres = false) {\n  const n = kg <= 5 ? 90 : 140;\n  return ekspres ? n + 50 : n;\n}\n');
    W(req, "test/ekspres.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { fiyat } from "../src/fiyat.js";\ntest("ekspres", () => assert.equal(fiyat(3, true), 140));\n');
  },
  reviewer: () => "✅ her şey yolunda\nVERDICT: PASS",
  committer: (req) => {
    GIT(req, "add", "src/fiyat.js");
    GIT(req, "commit", "-qm", "feat(fiyat): ekspres teslimat", "-m", "AK-1");
    GIT(req, "add", "test/ekspres.test.js");
    GIT(req, "commit", "-qm", "test(fiyat): ekspres testi");
  },
};

async function run(scripts: Partial<Record<RoleName, Script>>, extraCfg = "", cost = 0.1, repoOpts: Parameters<typeof makeRepo>[1] = {}, prep?: (root: string) => void, home?: (root: string) => string) {
  const root = makeRepo(extraCfg, repoOpts);
  prep?.(root);
  const homeDir = home ? home(root) : fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-emptyhome-"));
  const agent = new FakeAgent({ ...good, ...scripts }, cost);
  const log = silentLogger();
  try {
    const s = await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent, log, noFetch: true, home: homeDir, now: () => new Date(2026, 9, 3, 12, 0, 0) });
    return { root, agent, log, s, err: undefined as string | undefined };
  } catch (e) {
    if (!(e instanceof FlowloopError)) throw e;
    return { root, agent, log, s: undefined, err: e.message };
  }
}

test("mutlu yol: 4 rol, 2 commit, main'e dokunulmaz", async () => {
  const { root, s, err, agent } = await run({});
  assert.equal(err, undefined);
  assert.equal(s!.status, "success");
  assert.equal(s!.commits.length, 2);
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist", "developer", "reviewer", "committer"]);
  assert.equal(gitOk(["log", "--oneline"], root).split("\n").length, 1, "main değişmemeli");
  assert.ok(fs.existsSync(path.join(s!.runDir!, "run.json")));
  assert.match(agent.calls[1].prompt, /plan\.md/);
  // süre ölçümü: her rol ve kontrol kaydedilir, geçmişe de yazılır
  const steps = s!.timings!.map((t) => `${t.kind}:${t.step}`);
  for (const x of ["setup:çalışma kopyası", "agent:analist", "agent:developer", "check:testler", "check:tip kontrolü", "agent:reviewer", "agent:committer", "deliver:commit doğrulama, push, Jira"]) assert.ok(steps.includes(x), x);
  assert.ok((s!.durationMs ?? -1) >= 0);
  const hist = fs.readFileSync(path.join(root, ".flowloop/history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(hist.at(-1).timings.length >= 8);
});

test("reviewer FAIL → geri bildirim developer'a gider, ders kaydedilir, 2. turda PASS", async () => {
  const { root, s, agent } = await run({
    reviewer: (_r, n) => (n === 1 ? "❌ AK-1 testi yok: test/ekspres.test.js eksik\nVERDICT: FAIL" : "VERDICT: PASS"),
  });
  assert.equal(s!.status, "success");
  assert.equal(s!.iterations, 2);
  const dev2 = agent.calls.filter((c) => c.role === "developer")[1];
  assert.match(dev2.prompt, /REDDEDİLDİ[\s\S]*AK-1 testi yok/);
  assert.match(fs.readFileSync(path.join(root, ".flowloop/lessons.md"), "utf8"), /AK-1 testi yok/);
});

test("reviewer hiç onay vermezse durur", async () => {
  const { err, agent } = await run({ reviewer: () => "❌ olmadı\nVERDICT: FAIL" });
  assert.match(err!, /3 turda onay alınamadı/);
  assert.equal(agent.calls.filter((c) => c.role === "committer").length, 0, "committer çalışmamalı");
});

test("VERDICT satırı yoksa FAIL sayılır", async () => {
  const { err } = await run({ reviewer: () => "bence iyi" });
  assert.match(err!, /onay alınamadı/);
});

const violations: [string, Partial<Record<RoleName, Script>>, RegExp][] = [
  ["analist kod değiştirir", { analist: (r) => { fs.writeFileSync(planFile(r), "p"); W(r, "src/x.js", "1"); } }, /Analist kod değiştirdi/],
  ["analist plan yazmaz", { analist: () => {} }, /plan yazmadı/],
  ["developer commit atar", { developer: (r) => { good.developer!(r, 1); GIT(r, "add", "-A"); GIT(r, "commit", "-qm", "feat: x"); } }, /Developer commit attı/],
  ["developer izinsiz yola yazar", { developer: (r) => { good.developer!(r, 1); W(r, "README.md", "x"); } }, /izinli yollar dışında.*README\.md/],
  ["reviewer gerçek dosyayı değiştirir", { reviewer: (r) => { W(r, "src/fiyat.js", "bozuk"); return "VERDICT: PASS"; } }, /Reviewer gerçek dosyaları değiştirdi/],
  ["committer içerik değiştirir", { committer: (r) => { W(r, "src/fiyat.js", "export const x=1;\n"); GIT(r, "add", "-A"); GIT(r, "commit", "-qm", "feat: x"); } }, /onayladığıyla AYNI DEĞİL/],
  ["committer eksik commit'ler", { committer: (r) => { GIT(r, "add", "src/fiyat.js"); GIT(r, "commit", "-qm", "feat: x"); } }, /Commit sonrası değişiklik kaldı/],
  ["committer kötü mesaj", { committer: (r) => { GIT(r, "add", "-A"); GIT(r, "commit", "-qm", "ekspres eklendi"); } }, /Conventional Commits/],
  ["committer iptal eder", { committer: () => "COMMIT İPTAL: debug dosyası var" }, /Committer iptal etti/],
  ["developer hiçbir şey yapmaz", { developer: () => {} }, /3 turda onay alınamadı/],
];
for (const [name, scripts, expected] of violations) {
  test(`ihlal yakalanır: ${name}`, async () => {
    const { err, root } = await run(scripts);
    assert.ok(err, "hata bekleniyordu");
    assert.match(err!, expected);
    assert.equal(gitOk(["log", "--oneline"], root).split("\n").length, 1, "main değişmemeli");
  });
}

test("bütçe aşılırsa durur", async () => {
  const { err } = await run({ reviewer: () => "VERDICT: FAIL" }, "", 1.2);
  assert.match(err!, /bütçe doldu/);
});

test("kirli yerel çalışma alanı engel değil; iş temiz base'den başlar", async () => {
  const { s: sum, err, log, root } = await run({}, "", 0.1, {}, (root) => fs.writeFileSync(path.join(root, "README.md"), "YEREL DEĞİŞİKLİK\n"));
  assert.equal(err, undefined);
  assert.equal(sum!.status, "success");
  assert.ok(log.lines.some((l) => l.includes("commit'lenmemiş değişiklik var")));
  const committed = gitOk(["show", `${sum!.branch}:README.md`], root);
  assert.doesNotMatch(committed, /YEREL/);
});

test("base branch: production → main → master; branch adı Jira'dan", async () => {
  const { s: sum, root } = await run({}, "", 0.1, {}, (root) => {
    gitOk(["branch", "production"], root);
    gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "chore: main'de ileri commit"], root);
  });
  assert.equal(sum!.baseBranch, "production");
  assert.equal(sum!.branch, "PROJ-42-ekspres-teslimat");
  assert.equal(sum!.baseSha, gitOk(["rev-parse", "production"], root));
});

test("projenin CLAUDE.md ve .cursorrules dosyaları kurallara eklenir", async () => {
  const { s: sum, agent } = await run({}, "", 0.1, { files: { "CLAUDE.md": "# Kural: any kullanma\n", ".cursorrules": "- named export\n" } });
  assert.deepEqual(sum!.projectDocs, ["CLAUDE.md", ".cursorrules"]);
  const rules = fs.readFileSync(path.join(sum!.runDir!, "run", "rules.md"), "utf8");
  assert.match(rules, /any kullanma/);
  assert.match(rules, /named export/);
  assert.match(rules, /SÜREÇ kuralları/);
  assert.match(agent.calls[0].prompt, /rules\.md/);
});

test("kişisel CLAUDE.md ve kod hafızası (MCP) ajanlara verilir; committer'a verilmez", async () => {
  const { fakeHome } = await import("./helpers.js");
  const { s: sum, agent } = await run({}, 'mcp: { servers: ["my-app-memory"] }', 0.1, {}, undefined, (root) => fakeHome(root));
  assert.equal(sum!.status, "success");
  assert.ok(sum!.projectDocs.includes("~/.claude/CLAUDE.md"));
  assert.match(fs.readFileSync(path.join(sum!.runDir!, "run", "rules.md"), "utf8"), /Türkçe yorum yaz[\s\S]*|Proje kuralıyla çelişirse PROJE/);
  const byRole = Object.fromEntries(agent.calls.map((c) => [c.role, c.mcp]));
  assert.deepEqual(byRole.analist, ["my-app-memory"]);
  assert.deepEqual(byRole.developer, ["my-app-memory"]);
  assert.deepEqual(byRole.reviewer, ["my-app-memory"]);
  assert.deepEqual(byRole.committer, []);
  assert.match(agent.calls[0].prompt, /mcp__my-app-memory__search_similar[\s\S]*güncel olmayabilir/);
});

test("userClaudeMd: false ise kişisel kurallar eklenmez", async () => {
  const { fakeHome } = await import("./helpers.js");
  const { s: sum } = await run({}, "userClaudeMd: false", 0.1, {}, undefined, (root) => fakeHome(root));
  assert.ok(!sum!.projectDocs.includes("~/.claude/CLAUDE.md"));
});

test("otomatik kontrol başarısızsa reviewer'a gitmeden developer'a döner", async () => {
  const typecheck = `  typecheck: "grep -rn BOZUK src | sed 's/$/: error TS1: tip/'; ! grep -rq BOZUK src"`;
  const { s: sum, agent } = await run(
    {
      developer: (req, n) => {
        good.developer!(req, n);
        if (n === 1) W(req, "src/fiyat.js", "export function fiyat(kg, ekspres = false) { return 1; } // BOZUK\n");
      },
    },
    "",
    0.1,
    { commands: `  testRelated: "node --test {{testFiles}}"\n${typecheck}` },
  );
  assert.equal(sum!.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist", "developer", "developer", "reviewer", "committer"]);
  assert.match(agent.calls[2].prompt, /OTOMATİK KONTROLLER[\s\S]*YENİ tip hatası[\s\S]*BOZUK/);
  assert.match(agent.calls[3].prompt, /✅ tip: yeni tip hatası yok/);
});

test("projede önceden var olan tip hatası bloklamaz", async () => {
  const typecheck = `  typecheck: "grep -rn ESKI src | sed 's/$/: error TS1: tip/'; ! grep -rq ESKI src"`;
  const { s: sum, err } = await run({}, "", 0.1, {
    commands: `  testRelated: "node --test {{testFiles}}"\n${typecheck}`,
    files: { "src/eski.js": "// ESKI hata\n" },
  });
  assert.equal(err, undefined);
  assert.equal(sum!.status, "success");
});

test("formatter onaydan önce çalışır; commit'lenen = formatlanmış hâl", async () => {
  // sed -i macOS (BSD) ve Linux (GNU) arasında farklı çalışır; perl ikisinde de aynı
  const fmt = `  format: "perl -pi -e 's/ekspres = false/ekspres=false/' {{files}}"`;
  const { s: sum, root } = await run({}, "", 0.1, { commands: `  testRelated: "node --test {{testFiles}}"\n${fmt}` });
  assert.equal(sum!.status, "success");
  assert.match(gitOk(["show", `${sum!.branch}:src/fiyat.js`], root), /ekspres=false/);
});

test("ayar hatası (aracın sürümünde olmayan komut) developer'a gitmez: ilk turda durur, komut ve çıktı gösterilir", async () => {
  const fmt = `  format: "sh -c 'echo Unrecognized command or argument format >&2; exit 1'"`;
  const { err, agent } = await run({}, "", 0.1, { commands: `  testRelated: "node --test {{testFiles}}"\n${fmt}` });
  assert.match(err!, /ortam yüzünden çalışamadı: Komut bulunamadı ya da aracın kurulu sürümünde yok/);
  assert.match(err!, /Komut {2}: sh -c 'echo Unrecognized/);
  assert.match(err!, /Unrecognized command or argument format/);
  assert.equal(agent.calls.filter((c) => c.role === "developer").length, 1);
});

test("dosyaları anmayan aynı hata iki turda tekrar ederse üçüncü tur harcanmaz", async () => {
  const fmt = `  format: "sh -c 'echo formatter ayar dosyasi okunamadi >&2; exit 3'"`;
  const { err, agent } = await run({}, "", 0.1, { commands: `  testRelated: "node --test {{testFiles}}"\n${fmt}` });
  assert.match(err!, /Aynı hata iki turda birebir tekrar etti[\s\S]*Üçüncü tur harcanmadı/);
  assert.match(err!, /Kontrol: format — formatter hata verdi\n {2}Komut {2}: sh -c[\s\S]*formatter ayar dosyasi okunamadi[\s\S]*flowloop resume /);
  assert.equal(agent.calls.filter((c) => c.role === "developer").length, 2);
  assert.equal(agent.calls.filter((c) => c.role === "reviewer").length, 0);
});

test("değişen dosyayı anan hata (kod hatası) tekrar etse de developer tur hakkını kullanır", async () => {
  const fmt = `  format: "sh -c 'echo src/fiyat.js: beklenmeyen token >&2; exit 2'"`;
  const { err, agent } = await run({}, "", 0.1, { commands: `  testRelated: "node --test {{testFiles}}"\n${fmt}` });
  assert.ok(err);
  assert.doesNotMatch(err!, /iki turda birebir/);
  assert.equal(agent.calls.filter((c) => c.role === "developer").length, 3);
});

test("linkDirs: node_modules bağlanır, değişiklik sayılmaz", async () => {
  const { s: sum, err } = await run({}, 'linkDirs: ["node_modules"]', 0.1, {}, (root) => {
    fs.mkdirSync(path.join(root, "node_modules", "x"), { recursive: true });
  });
  assert.equal(err, undefined);
  assert.ok(!fs.existsSync(sum!.worktree!), "başarıdan sonra worktree kaldırılır");
  assert.equal(sum!.commits.length, 2);
});

test("mutant kum havuzu: kopyayı bozmak gerçek kodu etkilemez, testler kırılır", () => {
  const root = makeRepo();
  const dir = path.join(os.tmpdir(), `flowloop-mut-${Date.now()}`);
  const m = new MutantSandbox(root, dir, () => "npm test --silent", [], 60);
  m.reset();
  assert.equal(m.test().code, 0);
  fs.writeFileSync(path.join(dir, "src/fiyat.js"), "export function fiyat(){ return 1; }\n");
  assert.notEqual(m.test().code, 0, "mutasyon testleri kırmalı");
  assert.match(fs.readFileSync(path.join(root, "src/fiyat.js"), "utf8"), /kg <= 5/, "gerçek kod değişmemeli");
  m.reset();
  assert.equal(m.test().code, 0);
});

test("dry-run hiçbir şey çalıştırmaz", async () => {
  const root = makeRepo();
  const agent = new FakeAgent(good);
  const log = silentLogger();
  const s = await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent, log, dryRun: true, noFetch: true });
  assert.equal(s.status, "dry-run");
  assert.equal(agent.calls.length, 0);
  assert.ok(log.lines.some((l) => l.includes("reviewer")));
  assert.equal(sh("git", ["worktree", "list"], root).stdout.trim().split("\n").length, 1);
});

test("başarıdan sonra branch kullanıcının repo'sunda checkout edilebilir", async () => {
  const { s: sum, root } = await run({});
  assert.equal(sum!.status, "success");
  gitOk(["checkout", "-q", sum!.branch!], root);
  assert.match(fs.readFileSync(path.join(root, "src/fiyat.js"), "utf8"), /ekspres/);
});

test("önceki başarısız çalıştırmadan kalan boş branch temizlenir, -2 eklenmez", async () => {
  const first = await run({ reviewer: () => "VERDICT: FAIL" });
  assert.ok(first.err);
  const agent = new FakeAgent(good);
  const s2 = await runTask({ root: first.root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, now: () => new Date(2026, 9, 3, 13, 0, 0) });
  assert.equal(s2.branch, "PROJ-42-ekspres-teslimat");
});

test("push + Jira yorumu: branch origin'e gider, yoruma özet + teslim bilgisi eklenir", async () => {
  let posted: { url: string; body: any } | undefined;
  const fetchFn = async (url: string, init: any) => {
    posted = { url, body: JSON.parse(init.body) };
    return { ok: true, status: 201, json: async () => ({ id: "777" }), text: async () => "" };
  };
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-origin-"));
  gitOk(["init", "-q", "--bare"], bare);
  const root = makeRepo('push: true\njira: { baseUrl: "https://example.atlassian.net", comment: true }');
  gitOk(["remote", "add", "origin", bare], root);
  gitOk(["push", "-q", "origin", "main"], root);
  const agent = new FakeAgent({
    ...good,
    committer: (req, n) => {
      good.committer!(req, n);
      fs.writeFileSync(path.join(req.runRoot, "summary.md"), "## Sorun\nPin rengi yanlış.\n## Yapılan\n- Durum önceliği eklendi.");
    },
  });
  const s = await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, jira: { fetchFn, email: "a", token: "t" } });
  assert.equal(s.pushed, true);
  assert.equal(gitOk(["rev-parse", s.branch!], bare), gitOk(["rev-parse", s.branch!], root));
  assert.equal(posted!.url, "https://example.atlassian.net/rest/api/2/issue/PROJ-42/comment");
  const body: string = posted!.body.body;
  assert.match(body, /^h3\. Sorun\nPin rengi yanlış\./);
  assert.match(body, /h3\. Teslim/);
  assert.match(body, /PROJ-42-ekspres-teslimat/);
  assert.match(body, /feat\(fiyat\): ekspres teslimat/);
  assert.match(body, /insan incelemesi/);
  assert.match(body, /Claude ile hazırlandı\* — flowloop \d+\.\d+\.\d+ \(Claude Agent SDK 0\.3\.\d+\)/);
  assert.match(body, /Modeller:\* analist: claude-sonnet-4-test · developer: claude-sonnet-4-test · reviewer: claude-opus-4-test · committer: claude-sonnet-4-test/);
  assert.match(body, /Başlatan:\*/);
  assert.equal(s.jiraCommentUrl, "https://example.atlassian.net/browse/PROJ-42?focusedCommentId=777");
});

test("push ya da Jira başarısız olursa iş kaybolmaz, uyarı verilir", async () => {
  const fetchFn = async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => "boom" });
  const root = makeRepo('push: true\njira: { baseUrl: "https://example.atlassian.net" }');
  gitOk(["remote", "add", "origin", "/yok/olan/remote"], root);
  const s = await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent: new FakeAgent(good), log: silentLogger(), noFetch: true, jira: { fetchFn, email: "a", token: "t" } });
  assert.equal(s.status, "success");
  assert.equal(s.pushed, undefined);
  assert.ok(s.warnings.some((w) => /Push başarısız/.test(w)));
  assert.ok(s.warnings.some((w) => /Jira yorumu eklenemedi/.test(w)));
  assert.equal(gitOk(["rev-parse", "--verify", s.branch!], root).length, 40);
});

import { ensureExcluded, resumeRun } from "../src/orchestrator.js";

test("node_modules bağlantısı ajanların git status'unda görünmez ve okunamaz", async () => {
  let committerStatus = "x";
  let readDeny: string[] = [];
  const { s: sum, err } = await run(
    {
      committer: (req, n) => {
        committerStatus = gitOk(["status", "--porcelain", "--", "node_modules"], req.cwd);
        readDeny = req.policy.readDeny;
        good.committer!(req, n);
      },
    },
    'linkDirs: ["node_modules"]',
    0.1,
    {},
    (root) => fs.mkdirSync(path.join(root, "node_modules", "x"), { recursive: true }),
  );
  assert.equal(err, undefined);
  assert.equal(sum!.status, "success");
  assert.equal(committerStatus, "", "committer node_modules'u takip edilmeyen dosya olarak görmemeli");
  assert.ok(readDeny.includes("node_modules/**"));
});

test("ensureExcluded idempotent", () => {
  const root = makeRepo();
  ensureExcluded(root, ["node_modules"]);
  ensureExcluded(root, ["node_modules"]);
  const ex = fs.readFileSync(path.join(root, ".git", "info", "exclude"), "utf8");
  assert.equal(ex.split("\n").filter((l) => l === "/node_modules").length, 1);
});

test("resume: commit aşamasında kalan iş, analist/developer/reviewer tekrar çalışmadan tamamlanır", async () => {
  const first = await run({ committer: () => "COMMIT İPTAL: deneme" });
  assert.match(first.err!, /Committer iptal etti/);
  const runsDir = path.join(first.root, "..", path.basename(first.root) + "-work", path.basename(first.root));
  const id = fs.readdirSync(runsDir)[0];
  const agent = new FakeAgent(good);
  const s = await resumeRun({ root: first.root, resume: id, taskFile: "", agent, log: silentLogger(), noPush: true });
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["committer"]);
  assert.equal(s.commits.length, 2);
  assert.equal(gitOk(["rev-parse", "--verify", s.branch!], first.root).length, 40);
});

test("resume: reviewer FAIL ile kalan iş, analist tekrar çalışmadan son geri bildirimle developer'dan devam eder", async () => {
  const first = await run({ reviewer: () => "❌ eksik: README notu\nVERDICT: FAIL" });
  assert.match(first.err!, /onay alınamadı/);
  const runsDir = path.join(first.root, "..", path.basename(first.root) + "-work", path.basename(first.root));
  const id = fs.readdirSync(runsDir)[0];
  const agent = new FakeAgent(good);
  const s = await resumeRun({ root: first.root, resume: id, taskFile: "", agent, log: silentLogger(), noPush: true });
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["developer", "reviewer", "committer"]);
  assert.match(agent.calls[0].prompt, /REDDEDİLDİ[\s\S]*eksik: README notu/, "kayıtlı reviewer geri bildirimi developer'a gider");
});

test("resume: reviewer yeniden FAIL verirse developer düzeltir; boşaltılan dosya silinir", async () => {
  const first = await run({ reviewer: () => "❌ eski dosya kalmış\nVERDICT: FAIL" }, "", 0.1, { files: { "src/eski.js": "export const eski = 1;\n" } });
  const runsDir = path.join(first.root, "..", path.basename(first.root) + "-work", path.basename(first.root));
  const id = fs.readdirSync(runsDir)[0];
  const run2 = JSON.parse(fs.readFileSync(path.join(runsDir, id, "run.json"), "utf8"));
  delete run2.lastReviewFeedback; // eski sürümle yazılmış kayıt: önce reviewer tekrar bakar
  fs.writeFileSync(path.join(runsDir, id, "run.json"), JSON.stringify(run2));
  const agent = new FakeAgent({
    ...good,
    developer: (req) => {
      assert.match(req.prompt, /eski dosya kalmış/);
      W(req, "src/eski.js", "");
    },
    reviewer: (req, n) => (n === 1 ? "❌ eski dosya kalmış\nVERDICT: FAIL" : (assert.match(req.prompt, /❌|✅/), "VERDICT: PASS")),
    committer: (req) => {
      GIT(req, "add", "-A");
      GIT(req, "commit", "-qm", "feat(fiyat): ekspres teslimat");
    },
  });
  const s = await resumeRun({ root: first.root, resume: id, taskFile: "", agent, log: silentLogger(), noPush: true });
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["reviewer", "developer", "reviewer", "committer"]);
  assert.throws(() => gitOk(["cat-file", "-e", `${s.branch}:src/eski.js`], first.root), "boşaltılan dosya commit'te silinmiş");
  assert.ok(gitOk(["show", `${s.branch}:src/fiyat.js`], first.root).includes("ekspres"));
});

test("plan onayı: yorum analiste gider, plan güncellenir, onaydan sonra geliştirme devam eder", async () => {
  const root = makeRepo("");
  const agent = new FakeAgent({
    ...good,
    analist: (req) => {
      if (/BU BİR PLAN REVİZYONU/.test(req.prompt)) {
        assert.match(req.prompt, /indirim de olsun/, "yorum analistin prompt'unda");
        assert.match(fs.readFileSync(planFile(req), "utf8"), /sürüm 1/, "analist önceki planı görüyor");
        fs.writeFileSync(planFile(req), "# Plan sürüm 2\nAK-1: ekspres +50\nAK-2: indirim\n");
        return "AK-2 eklendi";
      }
      fs.writeFileSync(planFile(req), "# Plan sürüm 1\nAK-1: ekspres +50\n");
    },
  });
  const seen: string[] = [];
  const decisions: PlanDecision[] = [{ action: "revise", comment: "indirim de olsun" }, { action: "approve" }];
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, planApproval: true,
    reviewPlan: async (plan) => (seen.push(plan), decisions.shift()!),
  });
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role).slice(0, 3), ["analist", "analist", "developer"]);
  assert.match(seen[1], /sürüm 2/);
  assert.deepEqual(s.planFeedback, [{ round: 1, comment: "indirim de olsun" }]);
  assert.match(fs.readFileSync(path.join(s.runDir!, "run", "plan-feedback.md"), "utf8"), /indirim de olsun/);
});

test("plan iptal edilirse saklanır; görev yeniden çalışınca analiz tekrarlanmadan aynı plan sunulur", async () => {
  const root = makeRepo("");
  const a1 = new FakeAgent({ ...good, analist: (req) => void fs.writeFileSync(planFile(req), "# Önceki plan\nAK-1: ekspres\n") });
  await assert.rejects(
    runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent: a1, log: silentLogger(), noFetch: true, planApproval: true, reviewPlan: async () => ({ action: "cancel" }), now: () => new Date(2026, 9, 3, 12, 0, 0) }),
    /Plan onaylanmadı. Plan saklandı/,
  );
  const a2 = new FakeAgent(good);
  let ctxSeen: { reused: boolean } | undefined;
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent: a2, log: silentLogger(), noFetch: true, planApproval: true,
    reviewPlan: async (plan, ctx) => {
      ctxSeen = ctx;
      assert.match(plan, /Önceki plan/);
      return { action: "approve" };
    },
    now: () => new Date(2026, 9, 3, 13, 0, 0),
  });
  assert.equal(s.status, "success");
  assert.equal(ctxSeen?.reused, true);
  assert.ok(!a2.calls.some((c) => c.role === "analist"), "analist tekrar çalışmadı");
  assert.ok(s.planFrom);
});

test("önceki plan istenmezse baştan analiz edilir", async () => {
  const root = makeRepo("");
  const a1 = new FakeAgent({ ...good, analist: (req) => void fs.writeFileSync(planFile(req), "# Eski\n") });
  await assert.rejects(runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent: a1, log: silentLogger(), noFetch: true, planApproval: true, reviewPlan: async () => ({ action: "cancel" }), now: () => new Date(2026, 9, 3, 12, 0, 0) }));
  const a2 = new FakeAgent({ ...good, analist: (req) => void fs.writeFileSync(planFile(req), "# Yeni\nAK-1\n") });
  const decisions: PlanDecision[] = [{ action: "restart" }, { action: "approve" }];
  const plans: string[] = [];
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent: a2, log: silentLogger(), noFetch: true, planApproval: true,
    reviewPlan: async (p) => (plans.push(p), decisions.shift()!), now: () => new Date(2026, 9, 3, 13, 0, 0),
  });
  assert.equal(s.status, "success");
  assert.match(plans[0], /Eski/);
  assert.match(plans[1], /Yeni/);
  assert.equal(a2.calls.filter((c) => c.role === "analist").length, 1);
});

test("iş bitince kullanıcı değişiklik ister: yorum developer'a ve reviewer'a gider, onaydan sonra commit", async () => {
  const root = makeRepo("");
  const agent = new FakeAgent({
    ...good,
    developer: (req, n) => {
      good.developer!(req, n);
      if (/KULLANICININ DEĞİŞİKLİK İSTEĞİ/.test(req.prompt)) {
        assert.match(req.prompt, /ekspres ücreti 60 olsun/);
        W(req, "src/fiyat.js", 'export function fiyat(kg, ekspres = false) {\n  const n = kg <= 5 ? 90 : 140;\n  return ekspres ? n + 60 : n;\n}\n');
        W(req, "test/ekspres.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { fiyat } from "../src/fiyat.js";\ntest("ekspres", () => assert.equal(fiyat(3, true), 150));\n');
      }
    },
    reviewer: (req) => {
      if (/KULLANICININ DEĞİŞİKLİK İSTEĞİ/.test(req.prompt)) assert.match(req.prompt, /karşılanmadıysa FAIL/);
      return "VERDICT: PASS";
    },
  });
  const infos: (ChangeReviewInfo & { fullDiff: string })[] = [];
  const decisions: ChangeDecision[] = [{ action: "revise", comment: "ekspres ücreti 60 olsun" }, { action: "approve" }];
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true,
    reviewChanges: async (info) => (infos.push({ ...info, fullDiff: info.diff() }), decisions.shift()!),
  });
  assert.equal(s.status, "success");
  assert.equal(s.userApproved, true);
  assert.deepEqual(s.changeRequests, [{ round: 1, comment: "ekspres ücreti 60 olsun" }]);
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist", "developer", "reviewer", "developer", "reviewer", "committer"]);
  assert.match(infos[0].diffStat, /src\/fiyat\.js/);
  assert.match(infos[0].diffStat, /test\/ekspres\.test\.js/, "yeni dosyalar da farkta görünür");
  assert.match(infos[1].fullDiff, /n \+ 60/);
  assert.equal(gitOk(["show", `${s.branch}:src/fiyat.js`], root).includes("n + 60"), true, "commit'lenen içerik isteği içeriyor");
});

test("kullanıcı onaylamazsa commit yapılmaz; resume ile onaylanıp tamamlanır", async () => {
  const root = makeRepo("");
  const a1 = new FakeAgent(good);
  let err = "";
  try {
    await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent: a1, log: silentLogger(), noFetch: true, reviewChanges: async () => ({ action: "cancel" }) });
  } catch (e) {
    err = (e as Error).message;
  }
  assert.match(err, /Değişiklikler onaylanmadı; commit yapılmadı/);
  assert.ok(!a1.calls.some((c) => c.role === "committer"), "committer çalışmadı");
  const id = /flowloop resume (\S+)/.exec(err)![1];
  const a2 = new FakeAgent({
    ...good,
    developer: (req, n) => {
      assert.match(req.prompt, /KULLANICININ DEĞİŞİKLİK İSTEĞİ[\s\S]*açıklama satırı ekle/);
      good.developer!(req, n);
      fs.appendFileSync(path.join(req.cwd, "src/fiyat.js"), "// ekspres fiyatı\n");
    },
    reviewer: (req) => (assert.match(req.prompt, /açıklama satırı ekle[\s\S]*karşılanmadıysa FAIL/), "VERDICT: PASS"),
  });
  const decisions: ChangeDecision[] = [{ action: "revise", comment: "açıklama satırı ekle" }, { action: "approve" }];
  let asked = 0;
  const s = await resumeRun({ root, resume: id, taskFile: "", agent: a2, log: silentLogger(), noPush: true, reviewChanges: async (i) => (asked++, assert.equal(i.canRevise, true), decisions.shift()!) });
  assert.equal(asked, 2);
  assert.equal(s.status, "success");
  assert.deepEqual(a2.calls.map((c) => c.role), ["developer", "reviewer", "committer"], "sürdürmede değişiklik isteği developer → reviewer ile uygulanır");
  assert.match(gitOk(["show", `${s.branch}:src/fiyat.js`], root), /ekspres fiyatı/);
});

// ───────────── bağımlı (ilgili) repolar ─────────────
function makeBackend(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-backend-"));
  const w = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  w("package.json", JSON.stringify({ name: "backend", type: "module" }));
  w("src/api.js", "export const LIMIT = 10;\n");
  w("README.md", "# backend\n");
  w(".env", "SECRET=1\n");
  w(".gitignore", ".env\n");
  w(".flowloop/flowloop.yaml", 'version: 2\ncommands:\n  testRelated: "node --test {{testFiles}}"\npaths: { edit: ["src/**"], readDeny: [".env"] }\n');
  const g = (...a: string[]) => gitOk(a, root);
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Test Kişi");
  g("config", "user.email", "test@sirket.com");
  g("add", "-A");
  g("commit", "-qm", "chore: init");
  return root;
}
const relatedCfg = (main: string, backend: string, edit = '["src/**", "test/**"]') =>
  `related:\n  - name: backend\n    path: ${JSON.stringify(path.relative(main, backend))}\n    edit: ${edit}\n`;
const backendWt = (req: AgentRequest) => req.extraDirs![0];
/** İlgili repolu testlerde analistin planı: kapsam bölümü yoksa ilgili repolar salt okunur olur */
const planWritingBackend: Script = (req) => void fs.writeFileSync(planFile(req), "# Plan\nAK-1: ekspres +50\n\n## Repo kapsamı\n- backend: yazılabilir\n");
const backendDev: Script = (req) => {
  fs.writeFileSync(path.join(backendWt(req), "src/api.js"), "export const LIMIT = 20;\n");
  fs.mkdirSync(path.join(backendWt(req), "test"), { recursive: true });
  fs.writeFileSync(path.join(backendWt(req), "test/api.test.js"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { LIMIT } from "../src/api.js";\ntest("limit", () => assert.equal(LIMIT, 20));\n');
};

test("ilgili repo: iki repoda değişiklik, her biri ayrı branch ve commit; Jira'da ikisi de görünür", async () => {
  const backend = makeBackend();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "x"));
  fs.rmSync(root, { recursive: true });
  const main = makeRepo("");
  fs.appendFileSync(path.join(main, ".flowloop/flowloop.yaml"), relatedCfg(main, backend));
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "chore: related"], main);
  let reviewerPrompt = "";
  const agent = new FakeAgent({
    ...good,
    analist: (req) => {
      assert.match(req.prompt, /backend: `[^`]+wt-backend` — değiştirilebilir yollar: src\/\*\*, test\/\*\*/);
      planWritingBackend(req, 1);
    },
    developer: (req, n) => {
      good.developer!(req, n);
      backendDev(req, n);
    },
    reviewer: (req) => {
      reviewerPrompt = req.prompt;
      return "VERDICT: PASS";
    },
    committer: (req, n) => {
      assert.match(req.prompt, /commit-msg-backend\.txt/);
      fs.writeFileSync(path.join(req.runRoot, "commit-msg-backend.txt"), "feat(api): limit 20\n\nPROJ-42 için");
      good.committer!(req, n);
    },
  });
  const infos: string[] = [];
  const s = await runTask({
    root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true,
    reviewChanges: async (i) => (infos.push(i.diffStat), { action: "approve" }),
  });
  assert.equal(s.status, "success");
  assert.match(reviewerPrompt, /İlgili repolarda değişen dosyalar[\s\S]*src\/api\.js/);
  assert.match(infos[0], /━━ backend ━━[\s\S]*src\/api\.js/);
  const rel = s.related![0];
  assert.equal(rel.branch, s.branch, "ilgili repoda aynı adlı branch");
  assert.equal(rel.commits!.length, 1);
  assert.match(rel.commits![0], /feat\(api\): limit 20/);
  const msg = gitOk(["log", "-1", "--format=%B", rel.branch], backend);
  assert.match(msg, /Co-Authored-By: Claude/);
  assert.equal(gitOk(["show", `${rel.branch}:src/api.js`], backend).trim(), "export const LIMIT = 20;");
  assert.equal(gitOk(["show", "main:src/api.js"], backend).trim(), "export const LIMIT = 10;", "backend main'e dokunulmadı");
  assert.ok(!fs.existsSync(rel.wt), "worktree temizlendi");
  assert.ok(s.checks.flat().some((c) => c.repo === "backend" && c.name === "testler" && c.status === "ok"), "backend testleri flowloop tarafından çalıştırıldı");
  const { buildJiraComment } = await import("../src/orchestrator.js");
  assert.match(buildJiraComment("", s), /\*backend:\*[\s\S]*feat\(api\): limit 20/);
});

test("ilgili repo: değişiklik sadece ilgili repodaysa ana repoda commit/branch kalmaz", async () => {
  const backend = makeBackend();
  const main = makeRepo("");
  fs.appendFileSync(path.join(main, ".flowloop/flowloop.yaml"), relatedCfg(main, backend));
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "chore: related"], main);
  const agent = new FakeAgent({
    ...good,
    analist: planWritingBackend,
    developer: backendDev,
    reviewer: () => "VERDICT: PASS",
    committer: (req) => void fs.writeFileSync(path.join(req.runRoot, "commit-msg-backend.txt"), "fix(api): limit"),
  });
  const s = await runTask({ root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true });
  assert.equal(s.status, "success");
  assert.equal(s.mainChanged, false);
  assert.equal(s.commits.length, 0);
  assert.equal(sh("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${s.branch}`], main).code, 1, "ana repoda boş branch bırakılmadı");
  assert.equal(s.related![0].commits!.length, 1);
});

test("ilgili repo: izin verilmeyen yola yazmak ve sadece okunur repoda değişiklik reddedilir", async () => {
  const backend = makeBackend();
  const main = makeRepo("");
  fs.appendFileSync(path.join(main, ".flowloop/flowloop.yaml"), relatedCfg(main, backend, '["src/**"]'));
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "chore: related"], main);
  const agent = new FakeAgent({ ...good, developer: (req) => void fs.writeFileSync(path.join(backendWt(req), "README.md"), "x") });
  await assert.rejects(runTask({ root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true }), /backend: izinli yollar dışında değişiklik: README\.md/);
});

test("ilgili repo yetkileri: okuma, düzenleme ve gizli dosyalar", async () => {
  const { evaluate, DEFAULT_FORBIDDEN_FLAGS } = await import("../src/policy.js");
  const { permissionsFor } = await import("../src/roles.js");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-relpol-"));
  for (const d of ["wt/src", "run", "wt-backend/src", "wt-ro/src"]) fs.mkdirSync(path.join(base, d), { recursive: true });
  const cfg = {
    commands: { testRelated: "x {{files}}", typecheck: "", lint: "", format: "", install: "", commitCheck: "" },
    paths: { edit: ["src/**"], readDeny: [] }, mutation: { enabled: false }, roles: {}, mcp: { servers: [], tools: [], roles: [] },
    related: [{ name: "backend", path: "../b", edit: ["src/**"], baseBranch: "" }, { name: "ro", path: "../r", edit: [], baseBranch: "" }],
  } as any;
  const ctx = {
    repoRoot: path.join(base, "wt"), runRoot: path.join(base, "run"), readDeny: [], forbiddenFlags: DEFAULT_FORBIDDEN_FLAGS,
    extraRoots: [{ name: "backend", root: path.join(base, "wt-backend"), readDeny: [".env"] }, { name: "ro", root: path.join(base, "wt-ro"), readDeny: [] }],
  };
  const dev = permissionsFor("developer", cfg);
  const P = (tool: string, p: string) => evaluate(dev, ctx, tool, { file_path: path.join(base, p) }).allow;
  assert.equal(P("Write", "wt-backend/src/a.js"), true);
  assert.equal(P("Write", "wt-backend/README.md"), false);
  assert.equal(P("Read", "wt-backend/README.md"), true);
  assert.equal(P("Read", "wt-backend/.env"), false, "ilgili reponun gizlileri okunamaz");
  assert.equal(P("Write", "wt-ro/src/a.js"), false, "sadece okunur repo");
  assert.equal(P("Read", "wt-ro/src/a.js"), true);
  assert.equal(P("Write", "wt-backend/.git/config"), false);
  const rev = permissionsFor("reviewer", cfg);
  assert.equal(evaluate(rev, ctx, "Edit", { file_path: path.join(base, "wt-backend/src/a.js") }).allow, false, "reviewer yazamaz");
  assert.equal(evaluate(permissionsFor("committer", cfg), ctx, "Write", { file_path: path.join(base, "run/commit-msg-backend.txt") }).allow, true);
});

test("birden fazla ilgili repo: düzenlenen için branch ve commit, sadece okunan için branch açılmaz", async () => {
  const backend = makeBackend();
  const shared = makeBackend();
  const main = makeRepo("");
  fs.appendFileSync(
    path.join(main, ".flowloop/flowloop.yaml"),
    `related:\n  - name: backend\n    path: ${JSON.stringify(path.relative(main, backend))}\n    edit: ["src/**", "test/**"]\n  - name: shared\n    path: ${JSON.stringify(shared)}\n`,
  );
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "chore: related"], main);
  const agent = new FakeAgent({
    ...good,
    analist: (req) => {
      assert.equal(req.extraDirs!.length, 2);
      assert.match(req.prompt, /shared: `[^`]+` — SADECE OKUNUR/);
      planWritingBackend(req, 1);
    },
    developer: (req, n) => {
      good.developer!(req, n);
      backendDev(req, n);
    },
    reviewer: () => "VERDICT: PASS",
    committer: (req, n) => {
      fs.writeFileSync(path.join(req.runRoot, "commit-msg-backend.txt"), "feat(api): limit 20");
      good.committer!(req, n);
    },
  });
  const s = await runTask({ root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true });
  assert.equal(s.status, "success");
  assert.equal(s.related!.find((r) => r.name === "backend")!.commits!.length, 1);
  const ro = s.related!.find((r) => r.name === "shared")!;
  assert.equal(ro.branch, "");
  assert.equal(gitOk(["branch", "--list"], shared).trim(), "* main", "sadece okunan repoda branch yok");
});

test("ortak klasör (git değil): sadece okunur eklenir, olduğu yerden okunur; edit verilirse hata", async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-shared-"));
  fs.mkdirSync(path.join(shared, "models"));
  fs.writeFileSync(path.join(shared, "models/Gonderi.cs"), "public class Gonderi {}\n");
  fs.writeFileSync(path.join(shared, "CLAUDE.md"), "# ortak kurallar\n- DTO'lar değiştirilmez\n");
  const main = makeRepo("");
  fs.appendFileSync(path.join(main, ".flowloop/flowloop.yaml"), `related:\n  - name: ortak\n    path: ${JSON.stringify(shared)}\n`);
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "chore: related"], main);
  const agent = new FakeAgent({
    ...good,
    analist: (req) => {
      assert.equal(req.extraDirs![0], shared, "ortak klasör olduğu yerden okunur");
      assert.match(req.prompt, /ortak: `[^`]+` — SADECE OKUNUR \(bu ortak klasörde değişiklik yapma\)/);
      assert.match(fs.readFileSync(path.join(req.runRoot, "rules.md"), "utf8"), /DTO'lar değiştirilmez/);
      good.analist!(req, 1);
    },
  });
  const s = await runTask({ root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true });
  assert.equal(s.status, "success");
  assert.ok(fs.existsSync(path.join(shared, "models/Gonderi.cs")), "ortak klasöre dokunulmadı");

  const { loadConfig } = await import("../src/config.js");
  fs.appendFileSync(path.join(main, ".flowloop/flowloop.yaml"), "    edit: [\"**\"]\n");
  assert.throws(() => loadConfig(main), /git reposu değil; sadece okunur eklenebilir/);
});

// ───────────── bütçe ─────────────
class BudgetAgent extends FakeAgent {
  resumes: AgentRequest[] = [];
  private analistRuns = 0;
  async run(req: AgentRequest): Promise<AgentResult> {
    if (req.role === "analist" && !req.resumeSessionId && this.analistRuns++ === 0) {
      return { ok: false, text: "", costUsd: 1.05, sessionId: "s-analist", error: "error_max_budget_usd", denials: [], models: ["m"], budgetExceeded: true };
    }
    if (req.resumeSessionId) {
      this.resumes.push(req);
      fs.writeFileSync(path.join(req.runRoot, "plan.md"), "# Plan\nAK-1: ekspres +50\n");
      // devam eden oturumun maliyeti öncekini de içerir (1.05 + 0.40)
      return { ok: true, text: "tamam", costUsd: 1.45, sessionId: "s-analist", denials: [], models: ["m"] };
    }
    return super.run(req);
  }
}

test("bütçe dolunca ek bütçe verilirse ajan aynı oturumdan devam eder; maliyet çift sayılmaz", async () => {
  const agent = new BudgetAgent(good);
  const asked: number[] = [];
  const root = makeRepo("");
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true,
    extendBudget: async (b) => (asked.push(b.spentUsd), 1),
  });
  assert.equal(s.status, "success");
  assert.deepEqual(asked, [1.05]);
  assert.equal(agent.resumes.length, 1);
  assert.equal(agent.resumes[0].resumeSessionId, "s-analist");
  assert.match(agent.resumes[0].prompt, /Kaldığın yerden devam et/);
  assert.equal(agent.resumes[0].budgetUsd, 1);
  const analist = s.phases.find((p) => p.role === "analist")!;
  assert.equal(Math.round(analist.costUsd * 100) / 100, 1.45, "1.05 + 0.40 (çift sayım yok)");
});

test("bütçe dolar ve ek bütçe verilmezse ne yapılacağı söylenir", async () => {
  const agent = new BudgetAgent(good);
  const root = makeRepo("");
  await assert.rejects(
    runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true }),
    /analist için ayrılan bütçe doldu[\s\S]*budgets\.analist \(şu an \$1\.00\)/,
  );
});

// ───────────── görev başına repo kapsamı ve kapsam talebi ─────────────
const scopedPlan = (backend: "yazılabilir" | "salt okunur") => (req: AgentRequest) => {
  assert.match(req.prompt, /## Repo kapsamı/, "analiste kapsam bölümü istendi");
  fs.writeFileSync(planFile(req), `# Plan\nAK-1: ekspres +50\n\n## Repo kapsamı\n- backend: ${backend}\n\n## Repolar arası sözleşme\nSözleşme değişmiyor\n`);
};
function relatedMain(): { main: string; backend: string } {
  const backend = makeBackend();
  const main = makeRepo("");
  fs.appendFileSync(path.join(main, ".flowloop/flowloop.yaml"), relatedCfg(main, backend));
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "chore: related"], main);
  return { main, backend };
}

test("repo kapsamı: plan ilgili repoyu salt okunur yaparsa developer'ın yetkisi kapanır, yazarsa rol ihlali", async () => {
  const { main } = relatedMain();
  let devPerms: string[] = [];
  let devPrompt = "";
  const agent = new FakeAgent({
    ...good,
    analist: scopedPlan("salt okunur"),
    developer: (req) => {
      devPerms = req.perms.edit;
      devPrompt = req.prompt;
      backendDev(req, 1);
    },
  });
  await assert.rejects(
    runTask({ root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true }),
    /backend: izinli yollar dışında değişiklik/,
  );
  assert.ok(!devPerms.some((p) => p.startsWith("@backend:")), "backend'e yazma yetkisi verilmedi");
  assert.ok(devPerms.includes("run:scope-request.md"), "kapsam talebi yazılabilir");
  assert.match(devPrompt, /backend: `[^`]+` — SADECE OKUNUR/);
});

test("repo kapsamı: planda bölüm yoksa ilgili repolar salt okunur, plan onayında uyarı görünür", async () => {
  const { main } = relatedMain();
  let devPerms: string[] = [];
  const warns: string[] = [];
  const log = { ...silentLogger(), warn: (m: string) => void warns.push(m) };
  const agent = new FakeAgent({ ...good, developer: (req, n) => ((devPerms = req.perms.edit), good.developer!(req, n)) });
  const s = await runTask({ root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log, noFetch: true, planApproval: true, reviewPlan: async () => ({ action: "approve" }) });
  assert.equal(s.status, "success");
  assert.deepEqual(s.scope, { fromPlan: false, edit: { backend: [] } });
  assert.ok(!devPerms.some((p) => p.startsWith("@backend:")), "backend'e yazma yetkisi yok");
  assert.ok(warns.some((w) => /bölümü yok; bütün ilgili repolar salt okunur/.test(w)));
  assert.equal(s.related![0].commits?.length ?? 0, 0);
});

test("repo kapsamı: plan yazılabilir derse tavan kadar yetki; kapsam run.json'a yazılır", async () => {
  const { main } = relatedMain();
  const agent = new FakeAgent({
    ...good,
    analist: scopedPlan("yazılabilir"),
    developer: (req, n) => {
      assert.ok(req.perms.edit.includes("@backend:src/**"));
      good.developer!(req, n);
      backendDev(req, n);
    },
    reviewer: () => "VERDICT: PASS",
    committer: (req, n) => {
      fs.writeFileSync(path.join(req.runRoot, "commit-msg-backend.txt"), "feat(api): limit 20");
      good.committer!(req, n);
    },
  });
  const s = await runTask({ root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true });
  assert.equal(s.status, "success");
  assert.deepEqual(s.scope, { fromPlan: true, edit: { backend: ["src/**", "test/**"] } });
  assert.equal(s.related![0].commits!.length, 1);
});

test("repo kapsamı: developer kapsam talebi yazar, kullanıcı genişletir, iş tamamlanır", async () => {
  const { main, backend } = relatedMain();
  const asked: ScopeReviewInfo[] = [];
  const agent = new FakeAgent({
    ...good,
    analist: scopedPlan("salt okunur"),
    developer: (req, n) => {
      if (n === 1) {
        assert.match(req.prompt, /scope-request\.md/);
        fs.writeFileSync(path.join(req.runRoot, "scope-request.md"), "backend/src/api.js: LIMIT 20 olmalı, mobil bunu bekliyor");
        return;
      }
      assert.match(req.prompt, /KAPSAM GENİŞLETİLDİ/);
      assert.ok(req.perms.edit.includes("@backend:src/**"), "genişletme sonrası yetki açıldı");
      good.developer!(req, n);
      backendDev(req, n);
    },
    reviewer: () => "VERDICT: PASS",
    committer: (req, n) => {
      fs.writeFileSync(path.join(req.runRoot, "commit-msg-backend.txt"), "feat(api): limit 20");
      good.committer!(req, n);
    },
  });
  const s = await runTask({
    root: main, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true,
    reviewScope: async (i) => (asked.push(i), { action: "expand", repos: ["backend"] }),
  });
  assert.equal(s.status, "success");
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].expandable, ["backend"]);
  assert.match(asked[0].request, /LIMIT 20/);
  assert.equal(s.scopeRequests![0].decision, "expand");
  assert.deepEqual(s.scopeRequests![0].expanded, ["backend"]);
  assert.equal(s.iterations, 2);
  assert.equal(gitOk(["show", `${s.related![0].branch}:src/api.js`], backend).trim(), "export const LIMIT = 20;");
  assert.ok(fs.readFileSync(path.join(s.runDir!, "run", "scope-requests.md"), "utf8").includes("LIMIT 20"), "talep kayıt altında");
});

test("repo kapsamı: genişletilmezse developer'a bildirilir; onay verecek kimse yoksa çalıştırma durur", async () => {
  const { main } = relatedMain();
  const request: Script = (req) => void fs.writeFileSync(path.join(req.runRoot, "scope-request.md"), "backend değişmeli");
  // etkileşimsiz: durur
  const a1 = new FakeAgent({ ...good, analist: scopedPlan("salt okunur"), developer: request });
  await assert.rejects(runTask({ root: main, taskFile: ".flowloop/tasks/ekspres.md", agent: a1, log: silentLogger(), noFetch: true }), /onay verecek kimse olmadığı için durduruldu/);
  // "devam et": developer mevcut kapsamda kalır
  let second = "";
  const a2 = new FakeAgent({
    ...good,
    analist: scopedPlan("salt okunur"),
    developer: (req, n) => {
      if (n === 1) return request(req, n);
      second = req.prompt;
      good.developer!(req, n);
    },
  });
  const s = await runTask({ root: relatedMain().main, taskFile: ".flowloop/tasks/ekspres.md", agent: a2, log: silentLogger(), noFetch: true, reviewScope: async () => ({ action: "continue" }) });
  assert.equal(s.status, "success");
  assert.match(second, /KAPSAM TALEBİN ONAYLANMADI/);
  assert.equal(s.scopeRequests![0].decision, "continue");
});

test("geçmiş: her çalıştırma history.jsonl'a yazılır ve stats onu okur", async () => {
  const { computeStats, loadRecords } = await import("../src/stats.js");
  const ok = await run({});
  assert.equal(ok.s!.status, "success");
  const bad = await run({ reviewer: () => "VERDICT: FAIL\n- test yok" });
  assert.ok(bad.err);
  for (const r of [ok.root, bad.root]) {
    const lines = fs.readFileSync(path.join(r, ".flowloop/history.jsonl"), "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const rec = JSON.parse(lines[0]);
    assert.ok(rec.startedAt && rec.finishedAt);
    assert.equal(rec.checks, undefined, "ağır kontrol çıktısı geçmişe yazılmaz");
    assert.equal(typeof rec.checkRounds, "number");
  }
  assert.ok(!sh("git", ["status", "--porcelain"], ok.root).stdout.includes("history.jsonl"), "geçmiş git'te görünmez");
  const st = computeStats(loadRecords(bad.root, []));
  assert.equal(st.runs, 1);
  assert.equal(st.failed, 1);
  assert.equal(st.reviewerFailRate, 1);
  assert.deepEqual(st.failReasons, [["tur sınırı", 1]]);
});

// ───────────── rol kural setleri (system prompt) ─────────────
test("developer kural seti system prompt'a gider; görev (Jira anahtarı + metin) kullanıcı mesajıdır", async () => {
  const { systemAppend } = await import("../src/agent.js");
  const seen: AgentRequest[] = [];
  const agent = new FakeAgent({
    ...good,
    developer: (req, n) => {
      seen.push(req);
      good.developer!(req, n);
    },
    analist: (req, n) => {
      seen.push(req);
      good.analist!(req, n);
    },
  });
  const root = makeRepo("");
  const s = await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true });
  assert.equal(s.status, "success");
  const dev = seen.find((r) => r.role === "developer")!;
  assert.match(dev.ruleset!, /^You are the developer role\./);
  assert.match(dev.ruleset!, /## Handoff/);
  assert.ok(!/Ponytail|<!--/.test(dev.ruleset!), "atıf yorumu ajana gönderilmez");
  const sys = systemAppend(dev);
  assert.ok(sys.indexOf("You are the developer role") < sys.indexOf(dev.persona), "önce kural seti, sonra persona");
  assert.match(dev.prompt, /^# Görev PROJ-42\n\n# Görev: Ekspres teslimat[\s\S]*ekspres \+50 TL[\s\S]*# Bu çalıştırmada senden istenen[\s\S]*Plan: `/);
  assert.match(dev.prompt, /## Handoff/, "son mesaj biçimi hatırlatılır");
  const an = seen.find((r) => r.role === "analist")!;
  assert.equal(an.ruleset, "", "kural seti olmayan rol için system prompt'a ek yapılmaz");
  assert.match(an.prompt, /^# Görev PROJ-42/);
});

test("projede .flowloop/rulesets/<rol>.md varsa yerleşik kural seti yerine o kullanılır", async () => {
  const { loadRoles } = await import("../src/roles.js");
  const { loadConfig } = await import("../src/config.js");
  const root = makeRepo("");
  fs.mkdirSync(path.join(root, ".flowloop/rulesets"), { recursive: true });
  fs.writeFileSync(path.join(root, ".flowloop/rulesets/developer.md"), "<!-- not -->\nProje kuralı: sadece Kotlin.\n");
  fs.writeFileSync(path.join(root, ".flowloop/rulesets/reviewer.md"), "Reviewer kuralı.\n");
  const roles = loadRoles(root, loadConfig(root));
  assert.equal(roles.developer.ruleset, "Proje kuralı: sadece Kotlin.");
  assert.equal(roles.developer.rulesetSource, ".flowloop/rulesets/developer.md");
  assert.equal(roles.reviewer.ruleset, "Reviewer kuralı.");
  assert.equal(roles.committer.ruleset, "");
});

// ───────────── açık sorular ve incelenmesi önerilenler ─────────────
const PLAN_WITH_QUESTIONS = `# Plan
## Kabul kriterleri
AK-1: ekspres +50
Varsayım: ekspres sadece 5 kg altı için geçerli

## Açık sorular
- S-1: Ekspres ücreti KDV dahil mi?
  Neden önemli: fiyat yanlış gösterilir
  Cevap gelmezse: KDV dahil
- S-2: Hafta sonu ekspres var mı?
  Cevap gelmezse: yok
`;
const questionAnalist: Script = (req) => {
  if (/KULLANICI AÇIK SORULARI CEVAPLADI/.test(req.prompt)) {
    fs.writeFileSync(planFile(req), "# Plan\nAK-1: ekspres +50 (KDV hariç)\nVarsayım: hafta sonu ekspres yok\n\n## Açık sorular\nYok\n");
    return "cevaplar işlendi";
  }
  fs.writeFileSync(planFile(req), PLAN_WITH_QUESTIONS);
};

test("açık sorular: kullanıcı cevaplar, analist planı günceller, cevaplar developer'a da gider", async () => {
  const root = makeRepo("");
  const agent = new FakeAgent({ ...good, analist: questionAnalist });
  const asked: { ids: string[]; round: number }[] = [];
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true,
    answerQuestions: async (qs, ctx) => {
      asked.push({ ids: qs.map((q) => q.id), round: ctx.round });
      assert.equal(qs[0].fallback, "KDV dahil");
      assert.match(qs[0].text, /KDV dahil mi\?\nNeden önemli/);
      return { action: "answer", answers: { "S-1": "KDV hariç", "S-2": "" } };
    },
  });
  assert.equal(s.status, "success");
  assert.deepEqual(asked, [{ ids: ["S-1", "S-2"], round: 1 }], "plan güncellenince tekrar sorulmaz");
  assert.deepEqual(agent.calls.map((c) => c.role).slice(0, 3), ["analist", "analist", "developer"]);
  const an2 = agent.calls.filter((c) => c.role === "analist")[1].prompt;
  assert.match(an2, /S-1: Ekspres ücreti KDV dahil mi\?.*\n  Cevap: KDV hariç/);
  assert.match(an2, /S-2: .*\n  Cevap: \(cevap verilmedi — önerdiğin varsayılanla ilerle: yok\)/);
  const dev = agent.calls.find((c) => c.role === "developer")!.prompt;
  assert.match(dev, /## Kullanıcının açık sorulara cevapları[\s\S]*Cevap: KDV hariç/);
  assert.deepEqual(s.questions!.map((q) => [q.id, q.answer, q.assumed]), [["S-1", "KDV hariç", undefined], ["S-2", undefined, "yok"]]);
  assert.match(fs.readFileSync(path.join(s.runDir!, "run", "answers.md"), "utf8"), /KDV hariç/);
  assert.ok(s.assumptions!.some((a) => /hafta sonu ekspres yok/.test(a)), "plandaki varsayım");
  assert.ok(s.assumptions!.some((a) => /^S-2 cevaplanmadı .* → yok$/.test(a)), "cevapsız soru varsayım olarak");
});

test("açık sorular: etkileşimsiz çalıştırmada (questions: ask) geliştirmeye geçmeden durur", async () => {
  const { err, agent, root } = await run({ analist: questionAnalist });
  assert.match(err!, /Açık sorular cevaplanmadı; geliştirmeye geçilmedi/);
  assert.match(err!, /questions: jira/);
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist"]);
  const work = path.join(root, "..", path.basename(root) + "-work");
  const runDir = fs.readdirSync(work, { recursive: true }).map(String).find((p) => p.endsWith("questions.md"));
  assert.ok(runDir, "sorular run klasörüne yazıldı");
  const { computeStats, loadRecords, failReason } = await import("../src/stats.js");
  assert.equal(failReason(err), "açık sorular");
  assert.equal(computeStats(loadRecords(root, [])).questions.total, 2);
});

test("açık sorular: questions: jira → sorular Jira'ya yazılır ve durur; assume → varsayılanla devam, Jira yorumunda listelenir", async () => {
  const posts: { url: string; body: string }[] = [];
  const fetchFn = async (url: string, init: any) => {
    posts.push({ url, body: JSON.parse(init.body).body });
    return { ok: true, status: 201, json: async () => ({ id: String(posts.length) }), text: async () => "" };
  };
  const jiraCfg = 'jira: { baseUrl: "https://example.atlassian.net", comment: true }';
  const r1 = makeRepo(`${jiraCfg}\nquestions: jira`);
  const a1 = new FakeAgent({ ...good, analist: questionAnalist });
  await assert.rejects(
    runTask({ root: r1, taskFile: ".flowloop/tasks/ekspres.md", agent: a1, log: silentLogger(), noFetch: true, jira: { fetchFn, email: "a", token: "t" } }),
    (e: Error) => /Jira'ya yazıldı, cevap bekleniyor: https:\/\/example\.atlassian\.net\/browse\/PROJ-42\?focusedCommentId=1[\s\S]*flowloop run PROJ-42 --refresh/.test(e.message),
  );
  assert.equal(posts.length, 1);
  assert.match(posts[0].body, /netleşmesi gerekenler/);
  assert.match(posts[0].body, /# \*S-1:\* Ekspres ücreti KDV dahil mi\? — Neden önemli: fiyat yanlış gösterilir _\(Cevap gelmezse: KDV dahil\)_/);
  assert.deepEqual(a1.calls.map((c) => c.role), ["analist"]);

  const r2 = makeRepo(`${jiraCfg}`);
  const a2 = new FakeAgent({
    ...good,
    analist: questionAnalist,
    developer: (req, n) => {
      good.developer!(req, n);
      assert.match(req.prompt, /Cevaplanmadan geçilen açık sorular[\s\S]*S-1/);
      return "## Handoff\nChanged: src/fiyat.js: ekspres\nChecked: AK-1 → test/ekspres.test.js\nSkipped / not checked: hafta sonu senaryosu cihazda denenmedi\nRisks:\n- fiyat API'sini kullanan web ekranı etkilenebilir\nPre-existing issues seen (not touched): src/eski.js'de kullanılmayan değişken";
    },
    reviewer: () => "✅ tamam\n\n## İncelenmesi önerilenler\n- Sepette ekspres seçilince toplamın güncellendiğini cihazda dene\n\nVERDICT: PASS",
  });
  const infos: ChangeReviewInfo[] = [];
  const s = await runTask({
    root: r2, taskFile: ".flowloop/tasks/ekspres.md", agent: a2, log: silentLogger(), noFetch: true, questionsMode: "assume",
    jira: { fetchFn, email: "a", token: "t" },
    answerQuestions: async () => assert.fail("assume modunda sorulmaz"),
    reviewChanges: async (info) => (infos.push(info), { action: "approve" }),
  });
  assert.equal(s.status, "success");
  assert.deepEqual(infos[0].attention.map((a) => [a.from, a.kind]), [["reviewer", "review"], ["developer", "skipped"], ["developer", "risk"], ["developer", "preexisting"]]);
  assert.ok(infos[0].assumptions.some((a) => /S-1 cevaplanmadı .* → KDV dahil/.test(a)));
  const body = posts.at(-1)!.body;
  assert.match(body, /h3\. Varsayımlar\n\* ekspres sadece 5 kg altı için geçerli\n\* S-1 cevaplanmadı/);
  assert.match(body, /h3\. İncelenmesi önerilenler\n\* Sepette ekspres seçilince[^\n]*\n\* Doğrulanmadı: hafta sonu senaryosu cihazda denenmedi\n\* fiyat API'sini kullanan web ekranı etkilenebilir/);
  assert.match(body, /h3\. Projede önceden var olan sorunlar \(bu işte dokunulmadı\)\n\* src\/eski\.js/);
  assert.ok(body.indexOf("Varsayımlar") < body.indexOf("h3. Teslim"), "notlar teslim bilgisinden önce");
});

test("açık soru yoksa (\"Yok\") hiçbir şey sorulmaz", async () => {
  const root = makeRepo("");
  const agent = new FakeAgent({ ...good, analist: (req) => fs.writeFileSync(planFile(req), "# Plan\nAK-1\n\n## Açık sorular\nYok\n\n## Riskler\n- yok\n") });
  const s = await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, answerQuestions: async () => assert.fail("sorulmamalı") });
  assert.equal(s.status, "success");
  assert.deepEqual(s.questions, []);
});

test("commit hook'u içeriği değiştirdiyse resume güncel içeriği kontrollerden ve reviewer'dan yeniden geçirir", async () => {
  const first = await run({
    committer: (req) => {
      // hook'un yaptığı gibi: dosyayı yeniden biçimlendirip commit'e katar
      fs.appendFileSync(path.join(req.cwd, "src/fiyat.js"), "// biçimlendirildi\n");
      GIT(req, "add", "-A");
      GIT(req, "commit", "-qm", "feat(fiyat): ekspres teslimat");
    },
  });
  assert.match(first.err!, /AYNI DEĞİL[\s\S]*Farklı dosyalar: src\/fiyat\.js[\s\S]*commands\.format/);
  const runsDir = path.join(first.root, "..", path.basename(first.root) + "-work", path.basename(first.root));
  const id = fs.readdirSync(runsDir)[0];
  const agent = new FakeAgent({
    ...good,
    reviewer: (req) => {
      assert.match(req.prompt, /BU BİR YENİDEN İNCELEME[\s\S]*Önceki onay raporun[\s\S]*her şey yolunda[\s\S]*\+\/\/ biçimlendirildi/, "reviewer sadece farkı ve önceki raporu görür");
      assert.doesNotMatch(req.prompt, /Önceki inceleme turun/);
      return "biçim farkı\nVERDICT: PASS";
    },
    committer: (req) => {
      GIT(req, "add", "-A");
      GIT(req, "commit", "-qm", "feat(fiyat): ekspres teslimat");
    },
  });
  const s = await resumeRun({ root: first.root, resume: id, taskFile: "", agent, log: silentLogger(), noPush: true });
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["reviewer", "committer"]);
  assert.match(gitOk(["show", `${s.branch}:src/fiyat.js`], first.root), /biçimlendirildi/);
});


const DECISION_REVIEW = "✅ AK-1 tamam\n\n## Karar gerekli\n- K-1: Görev ekspresi +50 diyor, referans branch +60 diyor; hangisi geçerli?\n  Önerim: görevdeki +50\n\nVERDICT: FAIL";

test("reviewer çelişki görürse karar kullanıcıya sorulur; karar developer'a ve görev metnine gider, sonraki inceleme önceki raporu görür", async () => {
  const root = makeRepo("");
  const asked: { ids: string[]; kind?: string }[] = [];
  const agent = new FakeAgent({
    ...good,
    reviewer: (req, n) => {
      if (n === 1) return DECISION_REVIEW;
      assert.match(req.prompt, /Önceki inceleme turun[\s\S]*Karar gerekli/, "önceki rapor bağlam olarak verilir");
      assert.match(req.prompt, /## Kullanıcı kararları \(bağlayıcı\)[\s\S]*K-1[\s\S]*Karar: \+60 geçerli/);
      return "VERDICT: PASS";
    },
    developer: (req, n) => {
      good.developer!(req, n);
      if (n === 2) {
        assert.match(req.prompt, /KULLANICI KARARLARI \(bağlayıcı[\s\S]*Karar: \+60 geçerli/);
        assert.doesNotMatch(req.prompt.split("# Bu çalıştırmada senden istenen")[1], /## Karar gerekli/, "karar bölümü developer talimatında tekrar edilmez");
      }
    },
  });
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true,
    answerQuestions: async (qs, ctx) => (asked.push({ ids: qs.map((q) => q.id), kind: ctx.kind }), assert.equal(qs[0].fallback, "görevdeki +50"), { action: "answer", answers: { "K-1": "+60 geçerli" } }),
  });
  assert.equal(s.status, "success");
  assert.deepEqual(asked, [{ ids: ["K-1"], kind: "decisions" }]);
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist", "developer", "reviewer", "developer", "reviewer", "committer"]);
  assert.equal(s.iterations, 2, "karar turu geliştirme turu hakkından düşmez ama sayılır");
  assert.equal(s.decisions![0].answer, "+60 geçerli");
});

test("karar istenir ama soracak kimse yoksa durur; resume kararı sorup developer'la devam eder", async () => {
  const first = await run({ reviewer: () => DECISION_REVIEW });
  assert.match(first.err!, /senin kararını istiyor[\s\S]*decisions\.md[\s\S]*flowloop resume/);
  const runsDir = path.join(first.root, "..", path.basename(first.root) + "-work", path.basename(first.root));
  const id = fs.readdirSync(runsDir)[0];
  const agent = new FakeAgent({
    ...good,
    developer: (req, n) => {
      assert.match(req.prompt, /KULLANICI KARARLARI[\s\S]*Karar: reviewer'ın önerisi kabul edildi — görevdeki \+50/);
      good.developer!(req, n);
    },
  });
  const s = await resumeRun({ root: first.root, resume: id, taskFile: "", agent, log: silentLogger(), noPush: true, answerQuestions: async () => ({ action: "assume" }) });
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["developer", "reviewer", "committer"]);
});

test("inceleme maddeleri commit'ten önce gözden geçirilir: düzelt developer'a gider, elle/ayrı iş Jira'ya kontrol listesi olur", async () => {
  const posts: string[] = [];
  const fetchFn = async (_url: string, init: any) => (posts.push(JSON.parse(init.body).body), { ok: true, status: 201, json: async () => ({ id: "1" }), text: async () => "" });
  const root = makeRepo('jira: { baseUrl: "https://example.atlassian.net", comment: true }');
  const NOTES = "✅\n\n## İncelenmesi önerilenler\n- [düzelt] fiyat.js'de 50 sabiti isimlendirilmeli\n- [elle] cihazda sepet toplamını dene\n- [ayrı iş] eski yuvarlama hatası\n- [bilgi] diff küçük\n\nVERDICT: PASS";
  const asked: string[][] = [];
  let changeScreens = 0;
  const agent = new FakeAgent({
    ...good,
    reviewer: () => NOTES,
    developer: (req, n) => {
      good.developer!(req, n);
      if (n === 2) assert.match(req.prompt, /BU İŞTE DÜZELTİLMESİNİ İSTEDİĞİ MADDELER[\s\S]*50 sabiti isimlendirilmeli[\s\S]*Kullanıcının notu: EKSPRES_UCRETI olsun/);
    },
  });
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, jira: { fetchFn, email: "a", token: "t" },
    triage: async (items) => {
      asked.push(items.map((i) => i.tag ?? "-"));
      return items.map((i) => (i.tag === "fix" ? { choice: "fix" as const, note: "EKSPRES_UCRETI olsun" } : i.tag === "manual" ? { choice: "manual" as const } : { choice: "followup" as const }));
    },
    reviewChanges: async (info) => (changeScreens++, assert.equal(info.triage!.length, 3), { action: "approve" }),
  });
  assert.equal(s.status, "success");
  assert.deepEqual(asked, [["fix", "manual", "followup"]], "bilgi maddesi sorulmaz; aynı maddeler ikinci kez sorulmaz");
  assert.equal(changeScreens, 1, "düzelt seçilince önce developer çalışır, onay ekranı sonra gelir");
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist", "developer", "reviewer", "developer", "reviewer", "committer"]);
  const body = posts.at(-1)!;
  assert.match(body, /h3\. Elle yapılacaklar\n\* \[ \] cihazda sepet toplamını dene/);
  assert.match(body, /h3\. Önerilen ayrı işler\n\* eski yuvarlama hatası/);
  assert.match(body, /h3\. İncelemede bu işte düzeltilenler\n\* fiyat\.js'de 50 sabiti isimlendirilmeli \(not: EKSPRES_UCRETI olsun\)/);
  assert.doesNotMatch(body, /İncelenmesi önerilenler|diff küçük/);
});

test("kullanım limiti dolarsa hata yığını yerine nasıl devam edileceği söylenir; resume tamamlar", async () => {
  class LimitAgent extends FakeAgent {
    async run(req: AgentRequest) {
      if (req.role === "committer" && !this.calls.some((c) => c.role === "committer")) {
        this.calls.push({ role: req.role, prompt: req.prompt, mcp: [] });
        throw new Error("Claude Code returned an error result: You've hit your session limit · resets 8pm (Europe/Istanbul)");
      }
      return super.run(req);
    }
  }
  const root = makeRepo("");
  const agent = new LimitAgent(good);
  let err = "";
  try {
    await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true });
  } catch (e) {
    err = (e as Error).message;
  }
  assert.match(err, /Claude kullanım limiti doldu: You've hit your session limit · resets 8pm[\s\S]*İş kaybolmadı[\s\S]*flowloop resume (\S+)[\s\S]*--agent cursor/);
  const id = /flowloop resume (\S+)/.exec(err)![1];
  const s = await resumeRun({ root, resume: id, taskFile: "", agent: new FakeAgent(good), log: silentLogger(), noPush: true });
  assert.equal(s.status, "success");
  const { failReason } = await import("../src/stats.js");
  assert.equal(failReason(err), "kullanım limiti");
});

test("Windows: CRLF satır sonlu rol dosyaları okunur", async () => {
  const { loadRoles, PACKAGE_ROOT } = await import("../src/roles.js");
  const { loadConfig } = await import("../src/config.js");
  const root = makeRepo("");
  const dst = path.join(root, ".flowloop/roles");
  fs.mkdirSync(dst, { recursive: true });
  const src = path.join(PACKAGE_ROOT, "templates", "roles");
  for (const n of fs.readdirSync(src)) fs.writeFileSync(path.join(dst, n), fs.readFileSync(path.join(src, n), "utf8").replace(/\n/g, "\r\n"));
  const roles = loadRoles(root, loadConfig(root));
  assert.ok(roles.analist.persona);
  assert.ok(!/\r/.test(roles.developer.persona));
});

test("kontrol araçları: developer run_tests ile flowloop'un kontrolünü çalıştırır; sınırlar prompt'ta", async () => {
  let seen = "";
  let tools: string[] = [];
  const { s, agent } = await run({
    developer: (req, n) => {
      good.developer!(req, n);
      tools = req.perms.tools;
      seen = req.checks!.tests();
    },
  });
  assert.equal(s!.status, "success");
  assert.match(seen, /testler: ilgili testler geçti/);
  assert.ok(tools.includes("mcp__flowloop__run_tests"));
  const dev = agent.calls.find((c) => c.role === "developer")!;
  assert.match(dev.prompt, /run_tests/);
  assert.match(dev.prompt, /## Sınırların[\s\S]*bütçen: \$[\d.]+[\s\S]*Tur 1\/3/);
  assert.ok(s!.timings!.some((t) => t.step === "testler (ajan)" && t.kind === "check"), "ajanın çalıştırdığı kontrol ölçülür");
});

test("Jira'ya giden yorumda gizli bilgi maskelenir", async () => {
  const bodies: string[] = [];
  const root = makeRepo("jira:\n  baseUrl: https://x.atlassian.net\n");
  fs.writeFileSync(path.join(root, ".flowloop/tasks/ekspres.md"), "# PROJ-42 ekspres\nKaynak: https://x.atlassian.net/browse/PROJ-42\n\nAK-1: ekspres +50\n");
  const agent = new FakeAgent({
    ...good,
    committer: (req, n) => {
      good.committer!(req, n);
      fs.writeFileSync(path.join(req.runRoot, "summary.md"), "Bağlantı: Server=db;Password=Cok$Gizli1;\n");
    },
  });
  const fetchFn = async (_u: string, i: any) => {
    bodies.push(JSON.parse(i.body).body);
    return { ok: true, json: async () => ({ id: "1" }), text: async () => "" };
  };
  await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, home: fs.mkdtempSync(path.join(os.tmpdir(), "fl-h-")), jira: { fetchFn, email: "a@b", token: "t" } });
  assert.ok(bodies.length);
  assert.match(bodies.at(-1)!, /Password=\[gizli\]/);
  assert.doesNotMatch(bodies.at(-1)!, /Cok\$Gizli1/);
});

// ───────────── iş kırılımı ─────────────
const BD_PLAN = (pointsT1 = "2") =>
  `# Plan\n\n## Kabul kriterleri\n- AK-1: ekspres +50\n- AK-2: kargo sınıfı\n\n## İş kırılımı\n| Görev | Başlık | AK | Dosyalar | Bağımlı | Puan |\n|---|---|---|---|---|---|\n` +
  `| T1 | Ekspres fiyat farkı | AK-1 | src/fiyat.js, test/ekspres.test.js | — | ${pointsT1} |\n| T2 | Kargo sınıfı | AK-2 | src/kargo.js, test/kargo.test.js | T1 | 3 |\n`;
const T2_FILES = (req: AgentRequest) => {
  W(req, "src/kargo.js", 'export const sinif = (kg) => (kg <= 5 ? "küçük" : "büyük");\n');
  W(req, "test/kargo.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { sinif } from "../src/kargo.js";\ntest("k", () => assert.equal(sinif(3), "küçük"));\n');
};
/** Committer: flowloop'un verdiği listeyi aynen uygular (görev başına bir commit) */
const taskCommitter: Script = (req) => {
  const blocks = req.prompt.split(/^### Commit /m).slice(1);
  if (!blocks.length) return good.committer!(req, 1) ?? undefined;
  for (const b of blocks) {
    const title = /^\d+\/\d+ — (?:T\d+: )?(.+)$/m.exec(b)![1];
    const files = /Dosyalar:\n([\s\S]*?)\nGövde:/.exec(b)![1].split("\n").map((l) => l.replace(/^- /, ""));
    const body = /Gövde:\n([\s\S]*?)(?:\n\n|$)/.exec(b)![1].split("\n").filter(Boolean);
    GIT(req, "add", "--", ...files);
    GIT(req, "commit", "-qm", `feat(fiyat): ${title.toLowerCase()}`, ...body.flatMap((l) => ["-m", l]));
  }
};

test("iş kırılımı: görevler sırayla, her biri kendi incelemesiyle; her görev ayrı commit, mesajı görevden", async () => {
  const { s, agent, root, err } = await run({
    analist: (req) => void fs.writeFileSync(planFile(req), BD_PLAN()),
    developer: (req, n) => {
      if (/Şu anki görev: T1\/2/.test(req.prompt)) good.developer!(req, n);
      if (/Şu anki görev: T2\/2/.test(req.prompt)) T2_FILES(req);
    },
    reviewer: (req) => (/Şu anki görev: T(\d)/.test(req.prompt) ? "✅\nVERDICT: PASS" : "❌ odak yok\nVERDICT: FAIL"),
    committer: taskCommitter,
  });
  assert.equal(err, undefined);
  assert.equal(s!.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist", "developer", "reviewer", "developer", "reviewer", "committer"]);
  assert.match(agent.calls[3].prompt, /Tamamlanan ve onaylanan görevler: T1/);
  assert.deepEqual(s!.breakdown!.tasks.map((t) => [t.id, t.status, t.iterations]), [["T1", "done", 1], ["T2", "done", 1]]);
  assert.deepEqual(s!.breakdown!.tasks.map((t) => [t.filesChanged, t.filesOutside, t.checkFails, t.reviewFails]), [[2, [], 0, 0], [2, [], 0, 0]]);
  assert.equal(s!.quality!.analysis.fileAccuracy, 1);
  assert.equal(s!.breakdown!.points, 5);
  const commits = gitOk(["log", "--reverse", "--format=%s%n%b---", `main..${s!.branch}`], root).split("---").map((x) => x.trim()).filter(Boolean);
  assert.equal(commits.length, 2);
  assert.match(commits[0], /^feat\(fiyat\): ekspres fiyat farkı\nAK-1\n\nGörev: T1\/2 · Puan: 2\n\nJira: PROJ-42/);
  assert.match(commits[1], /^feat\(fiyat\): kargo sınıfı\nAK-2\n\nGörev: T2\/2 · Puan: 3/);
  const filesOf = (ref: string) => gitOk(["diff-tree", "--no-commit-id", "--name-only", "-r", ref], root).split("\n").sort();
  assert.deepEqual(filesOf(`${s!.branch}~1`), ["src/fiyat.js", "test/ekspres.test.js"]);
  assert.deepEqual(filesOf(s!.branch!), ["src/kargo.js", "test/kargo.test.js"]);
});

test("iş kırılımı: iki görev aynı dosyayı değiştirirse her commit o görevin onaylanan içeriğini taşır", async () => {
  const { s, agent, root, err } = await run({
    analist: (req) => void fs.writeFileSync(planFile(req), BD_PLAN()),
    developer: (req, n) => {
      if (/Şu anki görev: T1\/2/.test(req.prompt)) good.developer!(req, n);
      if (/Şu anki görev: T2\/2/.test(req.prompt)) {
        T2_FILES(req);
        W(req, "src/fiyat.js", fs.readFileSync(path.join(req.cwd, "src/fiyat.js"), "utf8") + "export const T2 = true;\n");
      }
    },
    committer: taskCommitter,
  });
  assert.equal(err, undefined, err);
  assert.equal(agent.calls.filter((c) => c.role === "committer").length, 2, "ortak dosya: görev başına ayrı çağrı");
  assert.match(agent.calls.filter((c) => c.role === "committer")[0].prompt, /^### Commit 1\/2/m);
  assert.doesNotMatch(agent.calls.filter((c) => c.role === "committer")[0].prompt, /summary\.md/, "özet sadece son commit'te");
  const t1 = gitOk(["show", `${s!.branch}~1:src/fiyat.js`], root);
  assert.match(t1, /ekspres/);
  assert.doesNotMatch(t1, /T2 = true/, "T1 commit'inde T2'nin değişikliği yok");
  assert.match(gitOk(["show", `${s!.branch}:src/fiyat.js`], root), /T2 = true/);
  assert.deepEqual(gitOk(["diff-tree", "--no-commit-id", "--name-only", "-r", s!.branch!], root).split("\n").sort(), ["src/fiyat.js", "src/kargo.js", "test/kargo.test.js"]);
});

test("iş kırılımı: committer listeye uymazsa (hepsini tek commit) durur; kurala uymayan kırılım analiste düzelttirilir", async () => {
  const lump = await run({
    analist: (req) => void fs.writeFileSync(planFile(req), BD_PLAN()),
    developer: (req, n) => {
      if (/T1\/2/.test(req.prompt)) good.developer!(req, n);
      else T2_FILES(req);
    },
    committer: (req) => {
      GIT(req, "add", "-A");
      GIT(req, "commit", "-qm", "feat(fiyat): hepsi");
    },
  });
  assert.match(lump.err!, /Görev başına commit bekleniyordu: 2 commit yerine 1 atıldı/);

  let fixPrompt = "";
  const fixed = await run(
    {
      analist: (req, n) => {
        if (n === 1) fs.writeFileSync(planFile(req), BD_PLAN("13"));
        else {
          fixPrompt = req.prompt;
          fs.writeFileSync(planFile(req), BD_PLAN("5"));
        }
      },
      developer: (req, n) => {
        if (/T1\/2/.test(req.prompt)) good.developer!(req, n);
        else T2_FILES(req);
      },
      committer: taskCommitter,
    },
  );
  assert.match(fixPrompt, /SADECE o bölümü düzelt/);
  assert.match(fixPrompt, /T1: puan 13/);
  assert.equal(fixed.s!.breakdown!.points, 8);
});

test("iş kırılımı: küçük iş (tek görev) bugünkü akışla, kırılımsız", async () => {
  const { s } = await run({
    analist: (req) =>
      void fs.writeFileSync(planFile(req), "# Plan\n## Kabul kriterleri\n- AK-1\n## İş kırılımı\n| Görev | Başlık | AK | Dosyalar | Bağımlı | Puan |\n|---|---|---|---|---|---|\n| T1 | Ekspres | AK-1 | src/fiyat.js | — | 2 |\n"),
  });
  assert.equal(s!.breakdown, undefined);
  assert.equal(s!.commits.length, 2);
});

test("iş kırılımı: ikinci görevde yarım kalan iş sürdürülünce onaylanan görev tekrar çalışmaz", async () => {
  let failT2 = true;
  const scripts: Partial<Record<RoleName, Script>> = {
    analist: (req) => void fs.writeFileSync(planFile(req), BD_PLAN()),
    developer: (req, n) => {
      if (/Şu anki görev: T1\/2/.test(req.prompt)) good.developer!(req, n);
      if (/Şu anki görev: T2\/2/.test(req.prompt)) {
        if (failT2) throw new FlowloopError("bağlantı koptu");
        T2_FILES(req);
      }
    },
    committer: taskCommitter,
  };
  const first = await run(scripts);
  assert.match(first.err!, /bağlantı koptu/);
  const root = first.root;
  const runsDir = path.join(root, "..", path.basename(root) + "-work", path.basename(root));
  const id = fs.readdirSync(runsDir)[0];
  const before = JSON.parse(fs.readFileSync(path.join(runsDir, id, "run.json"), "utf8"));
  assert.deepEqual(before.breakdown.tasks.map((t: any) => t.status), ["done", "pending"]);
  failT2 = false;
  const agent = new FakeAgent({ ...good, ...scripts });
  const s = await resumeRun({ root, resume: id, taskFile: "", agent, log: silentLogger(), noPush: true });
  assert.equal(s.status, "success");
  assert.equal(agent.calls[0].role, "developer", "T2 developer'ın turuyla başlar");
  assert.match(agent.calls[0].prompt, /Şu anki görev: T2\/2/);
  assert.ok(!agent.calls.some((c) => /Şu anki görev: T1/.test(c.prompt)), "T1 tekrar çalışmaz");
  assert.equal(s.commits.length, 2);
});

test("iş kırılımı: onayda istenen değişiklik ayrı commit olur; Jira yorumunda kırılım tablosu", async () => {
  const root = makeRepo('jira: { baseUrl: "https://example.atlassian.net", comment: true }');
  let posted = "";
  const fetchFn = async (_u: string, init: any) => {
    posted = JSON.parse(init.body).body;
    return { ok: true, status: 201, json: async () => ({ id: "1" }), text: async () => "" };
  };
  const agent = new FakeAgent({
    ...good,
    analist: (req) => void fs.writeFileSync(planFile(req), BD_PLAN()),
    developer: (req, n) => {
      if (/Şu anki görev: T1\/2/.test(req.prompt)) good.developer!(req, n);
      else if (/Şu anki görev: T2\/2/.test(req.prompt)) T2_FILES(req);
      else W(req, "src/not.js", "export const NOT = 'ekspres';\n");
    },
    committer: (req, n) => {
      taskCommitter(req, n);
      fs.writeFileSync(path.join(req.runRoot, "summary.md"), "## Yapılan\n- ekspres");
    },
  });
  let round = 0;
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, home: fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-emptyhome-")),
    reviewChanges: async () => (++round === 1 ? { action: "revise", comment: "not dosyası ekle" } : { action: "approve" }),
    jira: { fetchFn, email: "a", token: "t" },
  });
  assert.equal(s.commits.length, 3);
  assert.match(s.commits[0], /değişiklik isteği/i);
  assert.deepEqual(gitOk(["diff-tree", "--no-commit-id", "--name-only", "-r", s.branch!], root).split("\n"), ["src/not.js"]);
  assert.match(posted, /h3\. İş kırılımı\n\|\|Görev\|\|Başlık\|\|AK\|\|Puan\|\|Tur\|\|\n\|T1\|Ekspres fiyat farkı\|AK-1\|2\|1\|/);
});

test("kalite: plan yorumu, kontrol hatası ve reviewer FAIL rework olarak sayılır; özet sonda yazılır ve geçmişe girer", async () => {
  const root = makeRepo();
  let plans = 0;
  const agent = new FakeAgent({
    ...good,
    analist: (req) => void fs.writeFileSync(planFile(req), `# Plan\nAK-1: ekspres +50 (sürüm ${++plans})\n`),
    developer: (req, n) => {
      if (n === 1) W(req, "test/ekspres.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("kırmızı", () => assert.equal(1, 2));\n');
      else good.developer!(req, n);
    },
    reviewer: (_req, n) => (n === 1 ? "❌ README notu yok\nVERDICT: FAIL" : "✅\nVERDICT: PASS"),
  });
  const log = silentLogger();
  let planRound = 0;
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log, noFetch: true, home: fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-emptyhome-")),
    planApproval: true,
    reviewPlan: async () => (++planRound === 1 ? { action: "revise", comment: "sınır değerini de yaz" } : { action: "approve" }),
    reviewChanges: async () => ({ action: "approve" }),
  });
  const q = s.quality!;
  assert.equal(q.analysis.firstTime, false);
  assert.equal(q.analysis.revisions, 1);
  assert.equal(q.test.firstTime, false);
  assert.equal(q.test.rework, 1);
  assert.equal(q.test.testFails, 1);
  assert.equal(q.dev.firstTime, false);
  assert.equal(q.dev.rework, 1);
  assert.equal(q.human.firstTime, true);
  assert.equal(q.rework, 3);
  const out = log.lines.join("\n");
  assert.match(out, /Kalite\n  Analiz      : ✗ · 1 plan yorumu\n  Test        : 2\/3 kontrol turu geçti · 1 rework \(testlerden: 1\)\n  Geliştirme  : 2\. incelemede PASS · 1 rework\n  Senin onayın: ✓ ilk seferde\n  Toplam rework: 3/);
  const hist = fs.readFileSync(path.join(root, ".flowloop", "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(hist.at(-1).quality.rework, 3);
});

test("bütçe: plan yorumundaki analist çağrısı, ilk plan bütçeyi neredeyse bitirse de en az yarısını alır", async () => {
  const root = makeRepo();
  const budgets: number[] = [];
  const agent = new FakeAgent({ ...good, analist: (req) => { budgets.push(req.budgetUsd); fs.writeFileSync(planFile(req), "# Plan\nAK-1\n"); } }, 0.9);
  let round = 0;
  await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, home: fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-emptyhome-")),
    planApproval: true,
    reviewPlan: async () => (++round === 1 ? { action: "revise", comment: "sınırı yaz" } : { action: "cancel" }),
  }).catch(() => undefined);
  assert.equal(budgets[0], 1, "makeRepo: analist bütçesi $1");
  assert.equal(budgets[1], 0.5, "ilk çağrı $0.90 harcadı; yorum çağrısı $0.10 değil $0.50 alır");
});

test("bütçe: SDK bütçe dolunca hata fırlatırsa da ek bütçe sorulur ve aynı oturumdan devam edilir", async () => {
  const { runWithBudget, isBudgetError } = await import("../src/agent.js");
  assert.ok(isBudgetError("Claude Code returned an error result: Reached maximum budget ($0.1171624)"));
  assert.ok(!isBudgetError("rate limit"));
  let n = 0;
  const seen: (string | undefined)[] = [];
  const agent: AgentRunner = {
    async run(req) {
      seen.push(req.resumeSessionId);
      if (++n === 1) return { ok: false, text: "", costUsd: 0.12, denials: [], sessionId: "oturum-9", error: "Claude Code returned an error result: Reached maximum budget ($0.12)", budgetExceeded: true };
      return { ok: true, text: "plan yazıldı", costUsd: 0.4, denials: [], sessionId: "oturum-9" };
    },
  };
  let asked = 0;
  const r = await runWithBudget(agent, { role: "analist", budgetUsd: 0.12, log: silentLogger() } as unknown as AgentRequest, { totalSpentBefore: 0, extendBudget: async () => (++asked, 1) });
  assert.equal(asked, 1);
  assert.deepEqual(seen, [undefined, "oturum-9"]);
  assert.equal(r.ok, true);
  // fırlatılan hata (oturum kimliği bilinmeden) da bütçe dolması sayılır
  const thrower: AgentRunner = { async run() { throw new Error("Claude Code returned an error result: Reached maximum budget ($0.05)"); } };
  const t = await runWithBudget(thrower, { role: "analist", budgetUsd: 0.05, log: silentLogger() } as unknown as AgentRequest, { totalSpentBefore: 0 });
  assert.equal(t.budgetExceeded, true);
});

test("kod değişikliği gerekmeyen iş: developer çalışmaz, başarıyla biter, branch kalmaz; Jira'ya elle yapılacaklar gider", async () => {
  let posted = "";
  const fetchFn = async (_url: string, init: any) => {
    posted = JSON.parse(init.body).body;
    return { ok: true, status: 201, json: async () => ({ id: "9" }), text: async () => "" };
  };
  const root = makeRepo('jira: { baseUrl: "https://example.atlassian.net", comment: true }');
  const agent = new FakeAgent({
    ...good,
    analist: (req) => void fs.writeFileSync(planFile(req), "# Plan\n## Kabul kriterleri\n- AK-1: metin değişir\n  Varsayım: eşleşme değerle\n\n## Kod değişikliği\nGerekmiyor: sadece veritabanı güncellenecek.\n- Yorumdaki SQL'i UAT'de çalıştır\n- Production'da çalıştır\n\n## Açık sorular\nYok\n"),
  });
  let asked = 0;
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, planApproval: true,
    reviewPlan: async () => (asked++, { action: "approve" }), jira: { fetchFn, email: "a", token: "t" },
  });
  assert.equal(asked, 1, "plan yine onaya sunulur");
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist"]);
  assert.deepEqual(s.noCode!.manual, ["Yorumdaki SQL'i UAT'de çalıştır", "Production'da çalıştır"]);
  assert.equal(gitOk(["branch", "--list"], root).trim(), "* main", "boş branch kalmaz");
  assert.equal(gitOk(["worktree", "list"], root).split("\n").length, 1);
  assert.match(posted, /h3\. Elle yapılacaklar\n\* \[ \] Yorumdaki SQL'i UAT'de çalıştır/);
  assert.match(posted, /eşleşme değerle/);
  assert.doesNotMatch(posted, /Merge öncesi|committer/);
  const rec = JSON.parse(fs.readFileSync(path.join(s.runDir!, "run.json"), "utf8"));
  assert.equal(rec.status, "success");
  assert.equal(rec.jiraCommentUrl, s.jiraCommentUrl);
});

const redDev: Script = (req, n) => {
  good.developer!(req, n);
  W(req, "test/ekspres.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("ekspres kirik", () => assert.equal(1, 2));\n');
};

test("testler kırmızı kalırsa iş durmaz: developer bir kez dener, sonra reviewer'a ve kullanıcı onayına uyarıyla gider", async () => {
  let posted = "";
  const fetchFn = async (_u: string, init: any) => ((posted = JSON.parse(init.body).body), { ok: true, status: 201, json: async () => ({ id: "9" }), text: async () => "" });
  const root = makeRepo('jira: { baseUrl: "https://example.atlassian.net", comment: true }');
  const agent = new FakeAgent({ ...good, developer: redDev });
  let info: ChangeReviewInfo | undefined;
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true, jira: { fetchFn, email: "a", token: "t" },
    reviewChanges: async (i) => ((info = i), { action: "approve" }),
  });
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist", "developer", "developer", "reviewer", "committer"]);
  const rev = agent.calls.find((c) => c.role === "reviewer")!.prompt;
  assert.match(rev, /## TESTLER KIRMIZI/);
  assert.doesNotMatch(rev, /hepsi geçti/);
  assert.match(info!.attention[0].text, /^Testler kırmızı/);
  assert.match(posted, /testler KIRMIZI/);
  assert.doesNotMatch(posted, /testleri yeşil/);
});

test("testler kırmızı ve onaylayacak kimse yoksa çalıştırma durur; commit atılmaz", async () => {
  const { err, agent } = await run({ developer: redDev });
  assert.match(err!, /3 turda onay alınamadı/);
  assert.equal(agent.calls.filter((c) => c.role === "reviewer" || c.role === "committer").length, 0);
});

test("kırmızı testle duran iş sürdürülünce uyarıyla onaya gelir; düzelince uyarı kalkar", async () => {
  const start = async () => {
    const r = await run({ developer: redDev });
    const work = path.join(r.root, "..", path.basename(r.root) + "-work");
    return { root: r.root, id: fs.readdirSync(path.join(work, path.basename(r.root)))[0] };
  };
  for (const fixed of [false, true]) {
    const { root, id } = await start();
    let info: ChangeReviewInfo | undefined;
    const s = await resumeRun({
      root, resume: id, taskFile: "", agent: new FakeAgent({ ...good, developer: fixed ? good.developer! : redDev }), log: silentLogger(), noPush: true,
      reviewChanges: async (i) => ((info = i), { action: "approve" }),
    });
    assert.equal(s.status, "success");
    assert.equal(!!s.redTests, !fixed);
    assert.equal(info!.attention.some((a) => /^Testler kırmızı/.test(a.text)), !fixed);
  }
});

test("committer iptal ederse devir paketi çıkar; sürdürünce onay ekranı gerekçeyle yeniden gelir", async () => {
  const root = makeRepo("");
  const review = { reviewChanges: async (): Promise<ChangeDecision> => ({ action: "approve" }) };
  let err = "";
  try {
    await runTask({ root, taskFile: ".flowloop/tasks/ekspres.md", agent: new FakeAgent({ ...good, committer: () => "COMMIT İPTAL: x.xml ilgisiz:\nderleme çıktısı" }), log: silentLogger(), noFetch: true, ...review });
  } catch (e) {
    err = (e as Error).message;
  }
  assert.match(err, /Committer iptal etti: x\.xml ilgisiz:\nderleme çıktısı/);
  const md = /devretmek için: (.+DEVIR\.md)/.exec(err)![1];
  assert.match(fs.readFileSync(md, "utf8"), /# Devir: Ekspres teslimat[\s\S]*x\.xml ilgisiz[\s\S]*src\/fiyat\.js/);
  const id = /flowloop resume (\S+)/.exec(err)![1];
  let seen: ChangeReviewInfo | undefined;
  const s = await resumeRun({ root, resume: id, taskFile: "", agent: new FakeAgent(good), log: silentLogger(), noPush: true, reviewChanges: async (i) => ((seen = i), { action: "approve" }) });
  assert.match(seen!.attention[0].text, /Committer commit'i durdurdu: x\.xml ilgisiz/);
  assert.equal(s.status, "success");
});

test("derlemenin değiştirdiği izlenen dosya commit'e girmez; eskiden bu yüzden iptal edilen iş onay sorulmadan sürer", async () => {
  // tip kontrolü "derleme" gibi davranır: izlenen api.xml'i yeniden yazar
  const repoOpts = { files: { "api.xml": "eski\n" }, commands: `  testRelated: "node --test {{testFiles}}"\n  typecheck: "echo build > api.xml"` };
  const { s, root } = await run({ reviewer: (req) => (W(req, "api.xml", "build\n"), "VERDICT: PASS") }, "", 0.1, repoOpts);
  assert.equal(s!.status, "success");
  assert.equal(gitOk(["show", `${s!.branch}:api.xml`], root), "eski");

  // eski sürümden kalan durum: onaylanan içerikte artık var, kullanıcı onaylamış, committer iptal etmiş
  const r2 = makeRepo("", repoOpts);
  await assert.rejects(runTask({ root: r2, taskFile: ".flowloop/tasks/ekspres.md", agent: new FakeAgent({ ...good, committer: () => "COMMIT İPTAL: api.xml" }), log: silentLogger(), noFetch: true, reviewChanges: async () => ({ action: "approve" }) }));
  const work = path.join(r2, "..", path.basename(r2) + "-work", path.basename(r2));
  const id = fs.readdirSync(work)[0];
  const [wt, json] = [path.join(work, id, "wt"), path.join(work, id, "run.json")];
  fs.writeFileSync(path.join(wt, "api.xml"), "build\n");
  const rec = JSON.parse(fs.readFileSync(json, "utf8"));
  fs.writeFileSync(json, JSON.stringify({ ...rec, userApproved: true, approvedTree: workingTreeHash(wt) }));
  let asked = 0;
  const agent = new FakeAgent(good);
  const done = await resumeRun({ root: r2, resume: id, taskFile: "", agent, log: silentLogger(), noPush: true, reviewChanges: async () => (asked++, { action: "approve" }) });
  assert.equal(done.status, "success");
  assert.equal(asked, 0);
  assert.deepEqual(agent.calls.map((c) => c.role), ["committer"]);
  assert.equal(gitOk(["show", `${done.branch}:api.xml`], r2), "eski");
});

test("kod gerektirmeyen işin script'i devir paketinde dosya olarak bulunur", async () => {
  const { s } = await run({ analist: (req) => void fs.writeFileSync(planFile(req), "# Plan\n\n## Kod değişikliği\nGerekmiyor: veri.\n- UAT'de çalıştır\n\n```sql\nUPDATE x SET a = 1;\n```\n") });
  assert.equal(s!.status, "success");
  assert.equal(fs.readFileSync(path.join(path.dirname(s!.handoff!), "scriptler", "1-script.sql"), "utf8"), "UPDATE x SET a = 1;\n");
});

const sqlPlan = (sql: string) => `# Plan\n\n## Kod değişikliği\nGerekmiyor: veri.\n- UAT'de çalıştır\n\n\`\`\`sql\n${sql}\n\`\`\`\n`;
const noCodeRun = async (o: { decisions?: ChangeDecision[]; cfg?: string; analist?: Script; prep?: (root: string) => void }) => {
  const root = makeRepo(`push: true\njira: { baseUrl: "https://example.atlassian.net", comment: true }\n${o.cfg ?? ""}`);
  // örnek repo sadece src ve test'e izin verir
  if (!o.cfg?.includes("DAR")) fs.writeFileSync(path.join(root, ".flowloop/flowloop.yaml"), fs.readFileSync(path.join(root, ".flowloop/flowloop.yaml"), "utf8").replace('edit: ["src/**", "test/**"]', 'edit: ["**"]'));
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-origin-"));
  gitOk(["init", "-q", "--bare"], bare);
  gitOk(["remote", "add", "origin", bare], root);
  gitOk(["push", "-q", "origin", "main"], root);
  o.prep?.(root);
  let posted = "";
  const fetchFn = async (_u: string, init: any) => ((posted = JSON.parse(init.body).body), { ok: true, status: 201, json: async () => ({ id: "9" }), text: async () => "" });
  const infos: ChangeReviewInfo[] = [];
  const diffs: string[] = [];
  const log = silentLogger();
  const agent = new FakeAgent({ ...good, analist: o.analist ?? ((req) => void fs.writeFileSync(planFile(req), sqlPlan("UPDATE x SET a = 1;"))) });
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log, noFetch: true, jira: { fetchFn, email: "a", token: "t" },
    reviewChanges: o.decisions ? async (i) => (infos.push(i), diffs.push(i.diff()), o.decisions!.shift()!) : undefined,
  });
  return { root, bare, s, agent, infos, diffs, posted };
};

test("kod gerektirmeyen işin script'i onayla repoya girer: branch, tek commit, push; Jira'da yolu yazar", async () => {
  const { bare, s, agent, infos, diffs, posted } = await noCodeRun({ decisions: [{ action: "approve" }] });
  const f = "db/scripts/PROJ-42_ekspres-teslimat.sql";
  assert.equal(s.status, "success");
  assert.deepEqual(agent.calls.map((c) => c.role), ["analist"]);
  assert.deepEqual(s.noCode!.files, [f]);
  assert.match(infos[0].reviewerNote, /Reviewer incelemedi ve hiçbir yerde çalıştırılmadı/);
  assert.match(diffs[0], /UPDATE x SET a = 1;/);
  assert.equal(s.pushed, true);
  assert.equal(gitOk(["show", `${s.branch}:${f}`], bare), "UPDATE x SET a = 1;");
  assert.equal(gitOk(["diff", "--name-only", "main", s.branch!], bare), f);
  assert.equal(s.commits.length, 1);
  assert.match(posted, /db\/scripts\/PROJ-42_ekspres-teslimat\.sql/);
  assert.match(posted, /UAT'de çalıştır/);
  assert.doesNotMatch(posted, /branch, commit ve PR yok/);
  assert.match(fs.readFileSync(s.handoff!, "utf8"), /Repodaki yeri/);
});

test("script yorumla güncellenir, onaylanınca son hâli commit'lenir", async () => {
  const { root, s, agent, diffs } = await noCodeRun({
    decisions: [{ action: "revise", comment: "a = 2 olsun" }, { action: "approve" }],
    analist: (req) => void fs.writeFileSync(planFile(req), sqlPlan(/a = 2 olsun/.test(req.prompt) ? "UPDATE x SET a = 2;" : "UPDATE x SET a = 1;")),
  });
  assert.equal(agent.calls.filter((c) => c.role === "analist").length, 2);
  assert.match(diffs[1], /a = 2/);
  assert.equal(gitOk(["show", `${s.branch}:${s.noCode!.files![0]}`], root), "UPDATE x SET a = 2;");
  assert.equal(s.commits.length, 1);
});

test("script onaylanmazsa, onaylayan yoksa, kapalıysa ya da gizli bilgi içeriyorsa repo değişmez; script devir paketinde", async () => {
  const cases: Parameters<typeof noCodeRun>[0][] = [
    { decisions: [{ action: "cancel" }] },
    {},
    { decisions: [], cfg: "scriptDir: false" },
    { decisions: [], cfg: "# DAR" },
    { decisions: [], analist: (req) => void fs.writeFileSync(planFile(req), sqlPlan("-- Server=x;User Id=sa;Password=Gizli12345;\nSELECT 1;")) },
  ];
  for (const c of cases) {
    const { root, bare, s } = await noCodeRun(c);
    assert.equal(s.status, "success");
    assert.equal(s.noCode!.files, undefined);
    assert.equal(gitOk(["branch", "--list"], root).trim(), "* main");
    assert.equal(gitOk(["branch", "--list"], bare).replace("*", "").trim(), "main");
    assert.ok(fs.existsSync(path.join(path.dirname(s.handoff!), "scriptler", "1-script.sql")));
  }
});

test("commit hook'u script commit'ini reddederse iş çökmez: branch kalmaz, uyarı ve devir paketi", async () => {
  const { root, s } = await noCodeRun({ decisions: [{ action: "approve" }], prep: (r) => fs.writeFileSync(path.join(r, ".git/hooks/pre-commit"), "#!/bin/sh\necho olmaz >&2\nexit 1\n", { mode: 0o755 }) });
  assert.equal(s.status, "success");
  assert.match(s.warnings.join(), /commit'lenemedi.*olmaz/);
  assert.equal(gitOk(["branch", "--list"], root).trim(), "* main");
  assert.ok(s.handoff);
});

test("bütün projeler için seçilen modeller rollere gider; projedeki rol ayarı önceliklidir", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-mh-"));
  fs.mkdirSync(path.join(home, ".flowloop"));
  fs.writeFileSync(path.join(home, ".flowloop/config.json"), JSON.stringify({ models: { default: "genel-m", developer: "dev-m", reviewer: "rev-m" } }));
  const { agent, s } = await run({}, "roles: { reviewer: { model: proje-m } }", 0.1, {}, undefined, () => home);
  assert.equal(s!.status, "success");
  assert.deepEqual(agent.calls.map((c) => [c.role, c.model]), [["analist", "genel-m"], ["developer", "dev-m"], ["reviewer", "proje-m"], ["committer", "genel-m"]]);
});

test("rol başına araç: reviewer Codex iken kontrol araçları (MCP) verilmez, prompt kabuk komutunu söyler; rapor ve Jira imzası iki aracı yazar", async () => {
  const root = makeRepo();
  const reqs: AgentRequest[] = [];
  const inner = new FakeAgent({ ...good });
  const agent: AgentRunner = { run: (req) => (reqs.push(req), inner.run(req)) };
  const s = await runTask({
    root, taskFile: ".flowloop/tasks/ekspres.md", agent, log: silentLogger(), noFetch: true,
    home: fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-emptyhome-")),
    backend: "claude", backends: { analist: "claude", developer: "claude", reviewer: "codex", review: "codex", committer: "claude" },
  });
  assert.equal(s.status, "success");
  const dev = reqs.find((r) => r.role === "developer")!;
  const rev = reqs.find((r) => r.role === "reviewer")!;
  assert.ok(dev.checks, "Claude developer'a kontrol araçları verilir");
  assert.equal(rev.checks, undefined, "Codex reviewer'a MCP kontrol aracı verilmez");
  assert.doesNotMatch(rev.prompt, /`run_tests`/);
  assert.match(dev.prompt, /`run_tests`/);
  assert.doesNotMatch(rev.prompt, /Bu çalışma için bütçen/, "Codex dolar bütçesi bildirmez");
  assert.deepEqual(s.backends, { analist: "claude", developer: "claude", reviewer: "codex", review: "codex", committer: "claude" });
  const runJson = JSON.parse(fs.readFileSync(path.join(s.runDir!, "run.json"), "utf8"));
  assert.equal(runJson.backends.reviewer, "codex", "sürdürmede aynı dağılım kullanılsın");
});
