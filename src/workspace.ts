/**
 * Workspace: projelerin durduğu üst klasör (ör. ~/projeler). İçindeki flowloop kurulu repolar workspace'in parçasıdır.
 *
 * Akış:
 *   1. Görev workspace'e verilir (proje seçilmez).
 *   2. Analist workspace'teki bütün repoları SADECE OKUYARAK plan yazar; "## Repo kapsamı"nda hangi repoların
 *      değişeceğini belirler. Açık sorular cevaplanır, plan onaylanır (workspace'te).
 *   3. Kapsamın ilk yazılabilir reposu işin ana reposu olur, diğer yazılabilir repolar ilgili repo olarak eklenir;
 *      geliştirme, kontroller, inceleme, commit bildiğimiz akışla (her repo kendi flowloop.yaml'ıyla) yürür.
 *
 * Workspace kaydı: <workspace>/.flowloop/ — workspace.yaml (isteğe bağlı ayarlar), tasks/, runs/<id>/ (görev, plan,
 * cevaplar, kayıt). Yetki sınırı her reponun kendi flowloop.yaml'ıdır (paths.edit, readDeny).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { runWithBudget, type AgentRequest, type AgentRunner, type BudgetRequest } from "./agent.js";
import { CONFIG_FILE, FLOWLOOP_DIR, jiraBaseUrl, loadConfig, parseJiraLink, type ExtraRelated } from "./config.js";
import { postComment, JIRA_KEY } from "./jira.js";
import type { Logger } from "./log.js";
import { parseNoCode } from "./nocode.js";
import { parseBreakdown, planAks, validateBreakdown } from "./breakdown.js";
import {
  FlowloopError,
  MAX_PLAN_ROUNDS,
  NO_CODE_NOTICE,
  deliverNoCode,
  jiraKey,
  runTask,
  slugify,
  stamp,
  taskMessage,
  taskSlug,
  toolVersions,
  type PlanDecision,
  type RunOptions,
  type RunSummary,
} from "./orchestrator.js";
import { composeRules } from "./projectdocs.js";
import { loadRoles, render } from "./roles.js";
import { readText } from "./platform.js";
import { resolveQuestions, type QuestionRecord } from "./questions.js";
import { parseRepoScope } from "./scope.js";
import { ensureJiraTask, type Say } from "./tasks.js";

export interface WorkspaceRepo {
  /** Klasör adı (planda bu adla geçer) */
  name: string;
  root: string;
}

const SKIP = new Set(["node_modules", ".git", "bin", "obj", "dist", "build", "vendor", ".venv", "venv"]);

/** Workspace'teki flowloop kurulu repolar (iki seviyeye kadar); adlar çakışırsa göreli yol kullanılır */
export function workspaceRepos(dir: string): WorkspaceRepo[] {
  const root = path.resolve(dir);
  const found: string[] = [];
  const walk = (d: string, depth: number) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.startsWith(".") || SKIP.has(e.name)) continue;
      const sub = path.join(d, e.name);
      if (fs.existsSync(path.join(sub, ".git")) && fs.existsSync(path.join(sub, CONFIG_FILE))) found.push(sub);
      else if (depth < 2 && !fs.existsSync(path.join(sub, ".git"))) walk(sub, depth + 1);
    }
  };
  walk(root, 1);
  const base = found.map((f) => path.basename(f));
  return found.map((f, i) => ({ name: base.filter((b) => b === base[i]).length > 1 ? path.relative(root, f).replace(/[\\/]/g, "-") : base[i], root: f }));
}

/** Klasör bir workspace mi: kendisi flowloop kurulu bir repo değil ve altında en az bir flowloop kurulu repo var */
export function isWorkspace(dir: string): boolean {
  const d = path.resolve(dir);
  if (fs.existsSync(path.join(d, CONFIG_FILE))) return false;
  return fs.existsSync(path.join(d, FLOWLOOP_DIR, "workspace.yaml")) || workspaceRepos(d).length > 0;
}

export const workspaceDir = (dir: string) => path.join(path.resolve(dir), FLOWLOOP_DIR);

const WorkspaceConfig = z
  .object({
    /** Workspace analizinde analistin bütçesi (USD) */
    budgets: z.object({ analist: z.number().positive().default(2) }).default({ analist: 2 }),
    questions: z.enum(["ask", "jira", "assume"]).default("ask"),
    jira: z.object({ baseUrl: z.string().default("") }).default({ baseUrl: "" }),
    /** Analistin modeli (boş = ilk reponun ayarı) */
    model: z.string().default(""),
  })
  .default({ budgets: { analist: 2 }, questions: "ask", jira: { baseUrl: "" }, model: "" });
export type WorkspaceConfig = z.infer<typeof WorkspaceConfig>;

export function loadWorkspaceConfig(dir: string): WorkspaceConfig {
  const f = path.join(workspaceDir(dir), "workspace.yaml");
  if (!fs.existsSync(f)) return WorkspaceConfig.parse(undefined);
  const r = WorkspaceConfig.safeParse(YAML.parse(readText(f)) ?? undefined);
  if (!r.success) throw new FlowloopError(`${f} doğrulanamadı:\n${r.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  return r.data;
}

/** Workspace'in Jira adresi: workspace.yaml, yoksa ilk reponun ayarı */
export function workspaceJiraBase(dir: string, repos = workspaceRepos(dir)): string {
  const w = loadWorkspaceConfig(dir).jira.baseUrl;
  if (w) return w.replace(/\/+$/, "");
  for (const r of repos) {
    try {
      const b = jiraBaseUrl(loadConfig(r.root));
      if (b) return b;
    } catch {
      /* sıradaki */
    }
  }
  return "";
}

/** "PROJ-1", Jira bağlantısı ya da görev dosyası → workspace'teki görev dosyasının mutlak yolu */
export async function resolveWorkspaceTask(dir: string, input: string, say: Say, refresh = false): Promise<string> {
  const link = parseJiraLink(input);
  if (link) return path.join(dir, await ensureJiraTask(dir, link.key, say, refresh, link.base));
  if (JIRA_KEY.test(input)) return path.join(dir, await ensureJiraTask(dir, input, say, refresh, workspaceJiraBase(dir)));
  const abs = path.resolve(dir, input);
  if (!fs.existsSync(abs)) throw new FlowloopError(`Görev dosyası yok: ${input}`);
  return abs;
}

/** Workspace kaydı (runs/<id>/run.json) */
export interface WorkspaceRun {
  id: string;
  status: "analiz" | "onaylandı" | "success" | "failed";
  task: string;
  jiraKey?: string;
  startedAt: string;
  repos: string[];
  /** Planın yazılabilir dediği repolar (ilk = ana repo) */
  scope?: string[];
  primary?: string;
  /** Ana repodaki çalıştırmanın kimliği (resume bununla) */
  primaryRunId?: string;
  costUsd: number;
  error?: string;
}

export interface WorkspaceRunOptions extends Omit<RunOptions, "root" | "taskFile" | "presetPlan" | "extraRelated"> {
  dir: string;
  /** Görev dosyasının mutlak yolu (resolveWorkspaceTask) */
  taskFile: string;
  agent: AgentRunner;
  /** Plan onaylanınca: değişecek repolar (ilk = ana repo). Hata fırlatırsa çalıştırma durur (ör. repo başka işte meşgul). */
  onScope?: (repos: WorkspaceRepo[]) => void;
}

/** Analistin göreceği workspace tanımı ve kapsam kuralları */
function describeWorkspace(repos: WorkspaceRepo[]): string {
  const lines = repos.map((r) => {
    let edit = "—";
    let test = "—";
    try {
      const c = loadConfig(r.root);
      edit = c.paths.edit.join(", ") || "yok (salt okunur)";
      test = c.commands.testRelated || "—";
    } catch (e) {
      edit = `flowloop.yaml okunamadı: ${(e as Error).message.split("\n")[0]}`;
    }
    return `- ${r.name} (\`${r.name}/\`) — yazılabilir yollar: ${edit} · test: ${test}`;
  });
  return [
    "## Workspace",
    "Bu görev bir workspace'te çalışıyor: aşağıdaki repoların hepsini okuyabilirsin (çalışma klasörün workspace'in kendisi).",
    ...lines,
    "",
    "Plandaki BÜTÜN dosya yollarını repo adıyla başlat: `<repo>/<yol>` (ör. `" + (repos[0]?.name ?? "repo") + "/src/a.ts`). Bu, Etkilenen dosyalar ve İş kırılımı için de geçerli.",
    "Repo kapsamında görevin gerçekten DEĞİŞTİRMESİ gereken repoları yazılabilir yap; en az bir repo yazılabilir olmalı.",
    "Birden fazla repo değişecekse ilk yazacağın yazılabilir repo işin ana reposu olur: önce sağlayan taraf (ör. backend), sonra tüketen taraf.",
  ].join("\n");
}

/** Bütün repoların gizli dosya kuralları workspace'e göre: her reponun kuralı hem kendi klasöründe hem her yerde */
export function workspaceReadDeny(repos: WorkspaceRepo[]): string[] {
  const out = new Set<string>(["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/secrets/**"]);
  for (const r of repos) {
    let deny: string[] = [];
    try {
      deny = loadConfig(r.root).paths.readDeny;
    } catch {
      /* ayar okunamadı: varsayılanlar */
    }
    for (const p of deny) {
      out.add(`${r.name}/${p}`);
      out.add(p.startsWith("**/") ? p : `**/${p}`);
    }
  }
  return [...out];
}

/**
 * Workspace görevi: analiz ve plan onayı workspace'te, geliştirme kapsamın ana reposunda (diğer yazılabilir
 * repolar ilgili repo). Dönen özet ana repodaki çalıştırmanınkidir.
 */
export async function runWorkspaceTask(opts: WorkspaceRunOptions): Promise<RunSummary> {
  const dir = path.resolve(opts.dir);
  const log: Logger = opts.log;
  const repos = workspaceRepos(dir);
  if (!repos.length) throw new FlowloopError(`${dir} altında flowloop kurulu repo yok (her repoda flowloop init gerekir).`);
  const wcfg = loadWorkspaceConfig(dir);
  const now = opts.now ?? (() => new Date());

  let taskText = readText(opts.taskFile);
  const jira = jiraKey(taskText);
  const id = `${slugify(jira || "gorev")}-${taskSlug(taskText, path.basename(opts.taskFile, path.extname(opts.taskFile)))}-${stamp(now())}`.replace(/^gorev-/, "");
  const runRoot = path.join(workspaceDir(dir), "runs", id);
  fs.mkdirSync(runRoot, { recursive: true });
  const files = { task: path.join(runRoot, "task.md"), plan: path.join(runRoot, "plan.md"), rules: path.join(runRoot, "rules.md") };
  fs.writeFileSync(files.task, taskText);
  const rec: WorkspaceRun = { id, status: "analiz", task: path.relative(dir, opts.taskFile), jiraKey: jira || undefined, startedAt: now().toISOString(), repos: repos.map((r) => r.name), costUsd: 0 };
  const save = () => fs.writeFileSync(path.join(runRoot, "run.json"), JSON.stringify(rec, null, 2));
  save();
  const fail = (msg: string): never => {
    rec.status = "failed";
    rec.error = msg;
    save();
    throw new FlowloopError(`${msg}\n  Workspace kaydı: ${runRoot}`);
  };
  const appendTask = (block: string) => {
    taskText = `${taskText.trimEnd()}\n\n${block.trim()}\n`;
    fs.writeFileSync(files.task, taskText);
  };

  log.step(`WORKSPACE · ${path.basename(dir)} · ${repos.length} repo: ${repos.map((r) => r.name).join(", ")}`);

  // kurallar: her reponun kuralları ayrı başlık altında
  const first = loadConfig(repos[0].root);
  const rules = repos
    .map((r) => {
      try {
        return `# ${r.name}\n\n${composeRules(loadConfig(r.root), r.root, r.root, opts.home ?? os.homedir()).text}`;
      } catch {
        return `# ${r.name}\n\n(flowloop.yaml okunamadı)`;
      }
    })
    .join("\n\n");
  fs.writeFileSync(files.rules, rules);

  const roles = loadRoles(repos[0].root, first, { home: opts.home, backend: opts.backend, backends: opts.backends });
  const analist = roles.analist;
  let analistBudget = wcfg.budgets.analist;
  const editPaths = repos.flatMap((r) => {
    try {
      return loadConfig(r.root).paths.edit.map((e) => `${r.name}/${e}`);
    } catch {
      return [];
    }
  });
  const vars = {
    taskFile: files.task,
    planFile: files.plan,
    rulesFile: files.rules,
    editPaths: "her repoda o reponun flowloop.yaml'ındaki yollar (aşağıda)",
    testCmd: "her reponun kendi test komutu (aşağıda)",
    related: describeWorkspace(repos),
    memory: "",
    lessons: "",
  };
  const readDeny = workspaceReadDeny(repos);

  const models = new Set<string>();
  const analistOnce = async (feedback = "") => {
    const before = fs.existsSync(files.plan) ? readText(files.plan) : "";
    const budget = Math.max(analistBudget, wcfg.budgets.analist / 2);
    const req: AgentRequest = {
      role: "analist",
      persona: analist.persona,
      ruleset: analist.ruleset,
      prompt: taskMessage(taskText, jira, render(analist.promptTemplate, { ...vars, planFeedback: feedback })),
      cwd: dir,
      runRoot,
      perms: { tools: ["Read", "Glob", "Grep", "Edit", "Write"], read: ["**", "run:**"], edit: ["run:plan.md"], bash: [] },
      policy: { repoRoot: dir, runRoot, readDeny, forbiddenFlags: {}, extraRoots: [] },
      model: wcfg.model || analist.model || first.model || undefined,
      budgetUsd: budget,
      isolation: first.isolation,
      claudeMd: false,
      log,
    };
    const res = await runWithBudget(opts.agent, req, { extendBudget: opts.extendBudget as ((b: BudgetRequest) => Promise<number>) | undefined, totalSpentBefore: rec.costUsd });
    rec.costUsd += res.costUsd;
    res.models?.forEach((m) => models.add(m));
    analistBudget = Math.max(0.05, analistBudget - res.costUsd);
    log.info(`  analist: $${res.costUsd.toFixed(2)}`);
    if (!res.ok) fail(`analist hata ile bitti: ${res.error ?? "bilinmiyor"}`);
    if (!fs.existsSync(files.plan) || !readText(files.plan).trim()) fail("Analist plan yazmadı.");
    if (feedback && readText(files.plan) === before) log.warn("Analist planı değiştirmedi; gerekçesi aşağıda.");
    return res;
  };
  const callAnalist = async (feedback = "") => {
    const res = await analistOnce(feedback);
    // kırılım kurallara uymuyorsa sadece o bölüm düzeltilir (en çok iki kez)
    for (let k = 0; k < 2; k++) {
      const plan = readText(files.plan);
      const tasks = parseBreakdown(plan);
      const errs = tasks && tasks.length >= 2 ? validateBreakdown(tasks, planAks(plan), editPaths) : [];
      if (!errs.length) break;
      log.warn(`İş kırılımı kurallara uymuyor, analist düzeltiyor:\n${errs.map((e) => `  - ${e}`).join("\n")}`);
      await analistOnce(`Plandaki "## İş kırılımı" bölümü kurallara uymuyor. SADECE o bölümü düzelt, planın geri kalanına dokunma:\n${errs.map((e) => `- ${e}`).join("\n")}`);
    }
    save();
    return res;
  };

  log.step("ANALİST  (workspace'teki repoları okur, plan yazar, değişecek repoları seçer — kod değiştiremez)");
  await callAnalist();
  log.ok("Plan hazır, kod değişmedi.");

  const questions: QuestionRecord[] = [];
  const jiraBase = workspaceJiraBase(dir, repos);
  const resolveQs = () =>
    resolveQuestions({
      planFile: files.plan,
      runRoot,
      mode: opts.questionsMode ?? wcfg.questions,
      ask: opts.answerQuestions,
      jiraKeys: jira && jiraBase ? [jira] : [],
      postToJira: (key, body) => postComment(key, jiraBase, body, opts.jira),
      footer: `🤖 flowloop ${toolVersions().flowloop}`,
      records: questions,
      log,
      reanalyze: async (fb) => void (await callAnalist(fb)),
      appendContext: appendTask,
      save,
      fail,
      rerun: `flowloop run ${jira || path.relative(dir, opts.taskFile)} (workspace: ${dir})`,
    });
  await resolveQs();

  // plan onayı (workspace'te)
  const feedback: { round: number; comment: string }[] = [];
  let reviewed = false;
  if (opts.planApproval && (opts.reviewPlan || opts.confirm)) {
    reviewed = true;
    for (let round = 1; ; round++) {
      const planText = readText(files.plan);
      log.info("\n──── PLAN" + (round > 1 ? ` (${round}. sürüm)` : "") + " ────\n" + planText + "\n──────────────");
      log.info(describePlanScope(planText, repos));
      if (parseNoCode(planText)) log.warn(NO_CODE_NOTICE);
      const d: PlanDecision = opts.reviewPlan
        ? await opts.reviewPlan(planText, { round, reused: false })
        : (await opts.confirm?.("Plan uygun mu, geliştirmeye geçilsin mi?")) ? { action: "approve" } : { action: "cancel" };
      if (d.action === "approve") break;
      if (d.action === "cancel") fail(`Plan onaylanmadı. Plan: ${files.plan}`);
      if (d.action === "restart") {
        fs.rmSync(files.plan, { force: true });
        log.step("ANALİST  (baştan analiz)");
        await callAnalist();
        await resolveQs();
        continue;
      }
      if (d.action !== "revise") continue;
      if (round >= MAX_PLAN_ROUNDS) fail(`Plan ${MAX_PLAN_ROUNDS} kez yenilendi ama onaylanmadı. Plan: ${files.plan}`);
      const comment = d.comment.trim();
      if (!comment) continue;
      feedback.push({ round, comment });
      log.step(`ANALİST  (yorumunla planı güncelliyor — ${round}. tur)`);
      await callAnalist(comment);
      await resolveQs();
    }
  }

  // kapsam: planın yazılabilir dediği repolar (plandaki sırayla); ilki ana repo
  const plan = readText(files.plan);

  // kod değişikliği gerekmiyorsa hiçbir repoda çalışma açılmaz; iş elle yapılacaklar listesiyle biter
  const noCode = parseNoCode(plan, taskText);
  if (noCode) {
    const s: RunSummary = {
      status: "success", id, projectDocs: [], commits: [], totalCostUsd: rec.costUsd, iterations: 0, checks: [], denials: [], warnings: [],
      phases: [{ phase: "analist", role: "analist", costUsd: rec.costUsd, models: [...models] }],
      jiraKey: jira || undefined, backend: opts.backend ?? "claude", runDir: runRoot, planReviewed: reviewed, planFeedback: feedback, questions,
      workspace: { dir, runId: id }, startedAt: rec.startedAt,
    };
    await deliverNoCode(s, noCode, {
      root: dir, title: taskText.split("\n").find((l) => l.startsWith("# "))?.replace(/^#\s+(Görev:\s*)?/i, "").trim() ?? id, planFile: files.plan, plan, summaryFile: path.join(runRoot, "summary.md"), jira, jiraBase, comment: first.jira.comment, personal: first.redact.personal, jiraOpts: opts.jira, log,
    });
    s.finishedAt = now().toISOString();
    rec.status = "success";
    save();
    return s;
  }

  const scope = [...(parseRepoScope(plan) ?? new Map<string, boolean>())].filter(([, w]) => w).map(([n]) => n);
  const writable = scope.map((n) => repos.find((r) => r.name === n)).filter((r): r is WorkspaceRepo => !!r);
  if (!writable.length) fail(`Plan hiçbir repoyu yazılabilir yapmadı ("## Repo kapsamı" bölümünde en az bir repo "yazılabilir" olmalı). Plan: ${files.plan}`);
  const [primary, ...others] = writable;
  rec.status = "onaylandı";
  rec.scope = writable.map((r) => r.name);
  rec.primary = primary.name;
  save();
  log.ok(`Kapsam: ${writable.map((r, i) => `${r.name}${i === 0 ? " (ana repo)" : ""}`).join(" · ")}`);
  try {
    opts.onScope?.(writable);
  } catch (e) {
    fail((e as Error).message);
  }

  const extraRelated: ExtraRelated[] = others.map((r) => ({ name: r.name, path: r.root, edit: loadConfig(r.root).paths.edit }));
  const answersFile = path.join(runRoot, "answers.md");
  try {
    const { onScope: _onScope, dir: _dir, ...rest } = opts;
    const s = await runTask({
      ...rest,
      root: primary.root,
      taskFile: files.task,
      extraRelated,
      planApproval: false,
      presetPlan: { plan, reviewed, feedback, questions, answers: fs.existsSync(answersFile) ? readText(answersFile) : undefined, workspace: { dir, runId: id } },
      onRunStarted: (rid) => {
        rec.primaryRunId = rid;
        save();
        opts.onRunStarted?.(rid);
      },
    });
    rec.status = s.status === "success" ? "success" : "failed";
    rec.costUsd += s.totalCostUsd;
    save();
    return s;
  } catch (e) {
    rec.status = "failed";
    rec.error = (e as Error).message.split("\n")[0];
    save();
    throw e;
  }
}

/** Plan onayında: hangi repolar değişecek */
export function describePlanScope(plan: string, repos: WorkspaceRepo[]): string {
  const m = parseRepoScope(plan);
  if (!m) return `Repo kapsamı: planda "## Repo kapsamı" bölümü yok; hiçbir repo yazılabilir değil.`;
  const w = [...m].filter(([, v]) => v).map(([n]) => n);
  const unknown = w.filter((n) => !repos.some((r) => r.name === n));
  return `Değişecek repolar: ${w.length ? w.map((n, i) => `${n}${i === 0 ? " (ana)" : ""}`).join(", ") : "yok"}${unknown.length ? ` · workspace'te olmayan: ${unknown.join(", ")}` : ""}`;
}

/** Workspace kayıtları (en yeni önce) */
export function workspaceRuns(dir: string): WorkspaceRun[] {
  const d = path.join(workspaceDir(dir), "runs");
  if (!fs.existsSync(d)) return [];
  const out: WorkspaceRun[] = [];
  for (const id of fs.readdirSync(d)) {
    try {
      out.push(JSON.parse(readText(path.join(d, id, "run.json"))));
    } catch {
      /* bozuk kayıt */
    }
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

