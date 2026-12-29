#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { parseArgs } from "node:util";
import { SdkAgentRunner, type AgentRunner, type BudgetRequest } from "./agent.js";
import { costText } from "./orchestrator.js";
import type { RoleName } from "./roles.js";
import { BACKEND_LABEL, BackendError, backendsFor, chooseBackend, codexLoggedIn, createRunner, findCodexBin, reportsCost, type Backend } from "./backend.js";
import type { MutantContext } from "./cursor.js";
import { MutantSandbox } from "./mutant.js";
import { RelatedRepo } from "./related.js";
import { currentVersion, readInstallInfo, runUpdate, updateNotice } from "./update.js";
import { printStatus, runSetup, setupPrAccess, systemDeps, terminalIO } from "./setup.js";
import { ReviewError, resolvePrRef } from "./prhost.js";
import { reportMarkdown, reviewPr, type Finding } from "./review.js";
import { redact } from "./redact.js";
import { EFFORTS, MODEL_KEYS, MODEL_SUGGESTIONS, REVIEW_MODEL, isEffort, type Effort, cleanModels, modelFor, readUserConfig, writeUserConfig, type ModelPrefs } from "./config.js";
import { CONFIG_FILE, ConfigError, DEFAULT_PROJECT_DOCS, FLOWLOOP_DIR, jiraBaseUrl, ensureGitignore, loadConfig, migrateLegacyProject, workDirFor, workDirsFor , globalJiraBase, parseJiraLink, relatedPath, isGitRepo } from "./config.js";
import { findProjectDocs } from "./projectdocs.js";
import { mergeConfig } from "./configmerge.js";
import { detectBaseBranch, detectProject, renderConfig } from "./tech.js";
import { detectMemoryServers, expandServerNames, loadMcpServers, userClaudeMdPath } from "./usermcp.js";

import { git } from "./git.js";
import { color, consoleLogger } from "./log.js";
import { FlowloopError, ensureExcluded, resumeRun, runTask, type ChangeDecision, type ChangeReviewInfo, type PlanDecision, type QuestionDecision, type RunSummary, type ScopeDecision, type ScopeReviewInfo, type TriageChoice, type TriageEntry } from "./orchestrator.js";
import { attentionLabel, needsDecision, suggestTriage, type AttentionItem, type OpenQuestion } from "./notes.js";
import { computeStats, loadRecords, parseSince, renderStats } from "./stats.js";
import { PACKAGE_ROOT, loadRoles } from "./roles.js";
import { JIRA_KEY, JiraError, epicChildren, fetchIssue, issueToTask } from "./jira.js";
import { BATCH_FILE, BATCH_PREFIX, runBatch, type BatchState } from "./batch.js";
import { openerCommand, readText } from "./platform.js";
import { isWorkspace, resolveWorkspaceTask, runWorkspaceTask, workspaceRepos } from "./workspace.js";
import { addProject, readUiState, startUi, uiAlive, uiStateFile, uiToken, uiUrl, writeUiState, type UiState } from "./ui.js";
import { ensureJiraTask as ensureJiraTaskFor, type Say } from "./tasks.js";

const HELP = `flowloop — rol bazlı AI geliştirme ekibi (analist → developer ⇄ reviewer → committer)

Kullanım:
  flowloop init [--force]            Projenin teknolojilerini algılar, .flowloop/flowloop.yaml oluşturur
  flowloop check                     Yapılandırmayı doğrular, rollerin yetkilerini gösterir
  flowloop task <JIRA-123>           Jira kaydından .flowloop/tasks/JIRA-123.md görev dosyasını üretir
  flowloop run <görev.md | JIRA-123 | Jira bağlantısı> [seçenek]  Görevi ekiple çalıştırır (Jira anahtarı verilirse önce görevi çeker)
  flowloop run JIRA-1 JIRA-2 … [seçenek]   Birbirine bağlı görevler: toplu plan (sıra, bağımlılık, bütün sorular bir kez),
                                   sonra görevler sırayla AYNI branch'te; her biri ayrı commit ve Jira yorumu, tek PR
      --epic JIRA-100            Görevleri epic'in bitmemiş alt işlerinden al
      --branch <ad>              Toplu çalışmanın branch adı (varsayılan: ilk görevden)
      --approve-each-plan        Toplu planın yanında her görevin kendi planını da onaya sun
      --restart                  Yarım kalan aynı toplu çalışmayı sürdürme, baştan başla
      --refresh                  Görev dosyası varsa bile Jira'dan yeniden çek
      --no-push                  Bu çalıştırmada push yapma (flowloop.yaml'daki push: true'yu ezer)
      --approve-plan             Plan yazıldıktan sonra onay ister
      --questions ask|jira|assume
                                 Analistin açık soruları: terminalde sor | Jira'ya yaz ve dur | varsayılanla devam
                                 (varsayılan: flowloop.yaml → questions: ask)
      --agent claude|cursor      Ajan aracını seç (varsayılan: flowloop.yaml → agent: auto)
      --skip-review              İş bitince değişiklikleri sormadan commit/push et
      --dry-run                  Ajan çalıştırmadan prompt ve yetkileri gösterir
      -v, --verbose              Ajanların çıktısını canlı gösterir
  flowloop review <PR bağlantısı | numara> [--effort low|medium|high|xhigh|max] [--agent claude|cursor] [-v]
                                   Açık bir PR'ı (Bitbucket Cloud ya da GitHub) dil kurallarıyla inceler; seçtiğin
                                   bulguları PR'a satır yorumu olarak yazar. Sormadan hiçbir şey yazmaz
  flowloop resume <id> [-v] [--agent claude|cursor] [--skip-review]
                                   Yarım kalan çalıştırmayı sürdürür (kontroller → reviewer → commit → push → Jira)
  flowloop ui [--background] [--port 4317] [--awake] [--no-open]
                                   Yerel sohbet arayüzü (tarayıcıda): projeler, görev başlatma, plan onayı, sorular,
                                   inceleme maddeleri ve değişiklik onayı kart olarak; sadece bu bilgisayardan erişilir.
                                   --background: arka planda, sen durdurana kadar çalışır (terminal kapansa da)
                                   --awake: (macOS) arayüz çalışırken bilgisayar uykuya geçmesin
  flowloop ui status | open | stop   Arka plandaki arayüzün durumu / tarayıcıda aç / durdur
  flowloop runs                      Bu repo için yapılan çalıştırmaları listeler
  flowloop stats [--since 30d] [--json]
                                   Çalıştırmaların ölçüm özeti: başarı, ilk incelemede PASS, tur, insan
                                   müdahalesi, kapsam talepleri, reddedilen işlemler, maliyet ve süre
  flowloop models [rol=model …]      Bütün projelerde geçerli modeller, ör. flowloop models genel=claude-fable-5-2 developer=claude-sonnet-5-6
  flowloop setup [--force]           Hesap bilgilerini (Claude/Cursor, Jira, git, Bitbucket) adım adım kurar
  flowloop setup bitbucket | github  PR review için erişim (PR'lara yorum yazacaksan)
  flowloop setup --check             Hesapların durumunu gösterir (soru sormaz)
  flowloop update                    flowloop'u kurulduğu kaynaktan günceller
  flowloop --version                 Sürümü ve kurulum kaynağını gösterir
  flowloop clean [--all]             Merge edilmiş (ya da --all ile tüm) çalıştırmaların worktree'lerini siler
`;

/**
 * flowloop ui: yerel sohbet arayüzü. İçinde çalıştırılan proje kayda eklenir.
 *   flowloop ui              ön planda çalışır (Ctrl+C ile durur)
 *   flowloop ui --background arka planda çalışır; terminal kapansa da sen durdurana kadar sürer
 *   flowloop ui status|open|stop
 * Anahtar ~/.flowloop/ui.json'da saklanır: adres yeniden başlatmada değişmez (yer imi çalışır).
 */
async function cmdUi(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      port: { type: "string" },
      "no-open": { type: "boolean", default: false },
      background: { type: "boolean", short: "d", default: false },
      awake: { type: "boolean", default: false },
      "new-token": { type: "boolean", default: false },
    },
  });
  const action = positionals[0] ?? "start";
  if (!["start", "status", "open", "stop"].includes(action)) throw new FlowloopError("Kullanım: flowloop ui [--background] [--port N] [--awake] [--new-token] | flowloop ui status | open | stop");
  const port = values.port ? Number(values.port) : undefined;
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new FlowloopError("--port 1-65535 arasında olmalı.");
  const open = (url: string) => {
    if (values["no-open"]) return;
    const [c, a] = openerCommand(url);
    spawnSync(c, a, { stdio: "ignore", windowsHide: true });
  };
  const st = readUiState();
  const alive = await uiAlive(st);

  if (action === "status") {
    console.log(alive ? `${color.green("Çalışıyor")} (pid ${st!.pid}, ${st!.startedAt ?? "?"} itibarıyla)\n  ${uiUrl(st!.port!, st!.token)}` : "Çalışmıyor. Başlatmak için: flowloop ui --background");
    return alive ? 0 : 1;
  }
  if (action === "stop") {
    if (!alive) {
      console.log("Çalışan arayüz yok.");
      return 0;
    }
    process.kill(st!.pid!, "SIGTERM");
    for (let i = 0; i < 50 && (await uiAlive(st)); i++) await new Promise((r) => setTimeout(r, 100));
    writeUiState({ token: st!.token, port: st!.port });
    console.log(color.green("Durduruldu.") + color.dim(" Süren çalıştırma varsa o da durdu; çalışma kopyası kalır, Devam ile sürdürülür."));
    return 0;
  }
  // zaten çalışıyorsa ikincisi açılmaz: adresi göster ve tarayıcıyı aç
  if (alive && !values["new-token"]) {
    const url = uiUrl(st!.port!, st!.token);
    console.log(`flowloop arayüzü zaten çalışıyor (pid ${st!.pid}):\n  ${url}`);
    open(url);
    return 0;
  }
  if (action === "open") {
    console.log("Çalışan arayüz yok. Başlatmak için: flowloop ui --background");
    return 1;
  }
  const top = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (top.code === 0 && fs.existsSync(path.join(top.stdout.trim(), CONFIG_FILE))) {
    const p = addProject(top.stdout.trim());
    console.log(color.dim(`Proje: ${p.name} (${p.root})`));
  }
  const token = uiToken(undefined, values["new-token"]);

  if (values.background) {
    // kendini ayrı bir süreç olarak başlat; terminal kapansa da çalışır
    const log = path.join(path.dirname(uiStateFile()), "ui.log");
    const out = fs.openSync(log, "a");
    const child = spawn(process.execPath, [process.argv[1], "ui", "--no-open", ...(port ? ["--port", String(port)] : [])], {
      detached: true,
      stdio: ["ignore", out, out],
      windowsHide: true,
      env: { ...process.env, FLOWLOOP_NO_UPDATE_CHECK: "1" },
    });
    child.unref();
    let now: UiState | undefined;
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 100));
      now = readUiState();
      if (now?.pid === child.pid && (await uiAlive(now))) break;
    }
    if (!now?.port || now.pid !== child.pid) throw new FlowloopError(`Arayüz arka planda başlatılamadı. Ayrıntı: ${log}`);
    if (values.awake && process.platform === "darwin") spawn("caffeinate", ["-i", "-w", String(child.pid)], { detached: true, stdio: "ignore" }).unref();
    const url = uiUrl(now.port, token);
    console.log(color.bold("flowloop arayüzü arka planda çalışıyor:") + `\n  ${url}`);
    console.log(color.dim(`Durdurmak için: flowloop ui stop · durum: flowloop ui status · kayıt: ${log}${values.awake && process.platform === "darwin" ? " · Mac çalışırken uykuya geçmez" : ""}`));
    open(url);
    return 0;
  }

  // uzun süre açık kalan bir sunucu: beklenmedik bir hata yazılır, süreç (ve süren çalıştırmalar) düşmez
  process.on("uncaughtException", (e) => console.error(`[${new Date().toISOString()}] beklenmedik hata (arayüz çalışmaya devam ediyor):`, e));
  process.on("unhandledRejection", (e) => console.error(`[${new Date().toISOString()}] beklenmedik hata (arayüz çalışmaya devam ediyor):`, e));
  // terminal kapanınca gelen SIGHUP arayüzü kapatmasın (arka planda zaten ayrı oturumda çalışır)
  process.on("SIGHUP", () => {});
  // ön plan: son portu tercih et (yer imi çalışsın); doluysa başka port seçilir
  const ui = await startUi({ port: port ?? st?.port, token });
  writeUiState({ token, port: ui.port, pid: process.pid, startedAt: new Date().toISOString() });
  console.log(color.bold("flowloop arayüzü hazır:") + "\n  " + ui.url);
  console.log(color.dim("Bu adres sadece bu bilgisayardan açılır; içindeki anahtarı paylaşma. Kapatmak için Ctrl+C ya da flowloop ui stop (süren çalıştırmalar da durur)."));
  open(ui.url);
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });
  await ui.close();
  const cur = readUiState();
  if (cur?.pid === process.pid) writeUiState({ token, port: ui.port });
  return 0;
}

function repoRoot(): string {
  const r = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (r.code !== 0) throw new FlowloopError("Bir git deposunun içinde çalıştır.");
  return r.stdout.trim();
}

function cmdInit(root: string, force: boolean): void {
  const cfgPath = path.join(root, CONFIG_FILE);
  if (fs.existsSync(cfgPath) && !force) throw new FlowloopError(`${CONFIG_FILE} zaten var. Yeniden oluşturmak için: flowloop init --force`);
  const d = detectProject(root);
  const base = detectBaseBranch(root);
  const branchName = guessBranchPattern(root);
  fs.mkdirSync(path.join(root, FLOWLOOP_DIR, "tasks"), { recursive: true });
  const memory = detectMemoryServers(root);
  let text = renderConfig(d, base, branchName, memory, guessJiraBase(root) || globalJiraBase());
  let kept: string[] = [];
  if (fs.existsSync(cfgPath)) ({ text, kept } = mergeConfig(text, fs.readFileSync(cfgPath, "utf8")));
  fs.writeFileSync(cfgPath, text);
  const gi = ensureGitignore(root);
  const tpl = path.join(root, FLOWLOOP_DIR, "tasks", "_sablon.md");
  if (!fs.existsSync(tpl)) fs.copyFileSync(path.join(PACKAGE_ROOT, "templates", "task-template.md"), tpl);
  const docs = findProjectDocs(root, DEFAULT_PROJECT_DOCS);
  console.log(color.green(`✓ ${CONFIG_FILE} ${force ? "yeniden " : ""}oluşturuldu`));
  if (kept.length) console.log(color.dim(`  korunan ayarlar: ${kept.join(", ")}`));
  const giMsg = { created: ".gitignore oluşturuldu, .flowloop/ eklendi", added: ".flowloop/ .gitignore'a eklendi", renamed: ".gitignore'daki eski satır (.kgflow/.ekip) .flowloop/ olarak güncellendi", exists: "" }[gi];
  if (giMsg) console.log(color.green(`✓ ${giMsg} (commit'lemeyi unutma)`));
  console.log(`  stack      : ${d.stack}`);
  for (const t of d.tech) console.log(`  teknoloji  : ${t}`);
  console.log(`  base       : ${base || color.yellow("bulunamadı — baseBranch'i elle yaz")}`);
  console.log(`  branch adı : ${branchName}`);
  console.log(`  proje kuralları: ${docs.length ? docs.join(", ") : "bulunamadı"} (otomatik dahil edilir)`);
  console.log(`  kişisel kurallar: ${fs.existsSync(userClaudeMdPath()) ? "~/.claude/CLAUDE.md (dahil edilir)" : "yok"}`);
  console.log(`  kod hafızası (MCP): ${memory.length ? memory.join(", ") + " (salt okuma araçlarıyla açılır)" : "bulunamadı"}`);
  for (const n of d.notes) console.log(color.yellow(`  ! ${n}`));
  console.log(`\nKomutları kontrol et: ${CONFIG_FILE}  →  flowloop check  →  flowloop run .flowloop/tasks/<görev>.md`);
}

/** Daha önce Jira'dan çekilmiş görev dosyalarından Jira adresini bulur */
function guessJiraBase(root: string): string {
  const dir = path.join(root, FLOWLOOP_DIR, "tasks");
  if (!fs.existsSync(dir)) return "";
  for (const f of fs.readdirSync(dir)) {
    const m = /^Kaynak:\s*(https:\/\/[^/\s]+)\/browse\//m.exec(readText(path.join(dir, f)));
    if (m) return m[1];
  }
  return "";
}

/** Repodaki branch isimlerinden Jira kalıbını tahmin eder (ör. PROJ-1234-...) */
function guessBranchPattern(root: string): string {
  const r = git(["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"], root);
  const jiraLike = r.stdout.split("\n").filter((b) => /(^|\/)[A-Z][A-Z0-9]+-\d+([-_]|$)/.test(b)).length;
  return jiraLike >= 3 ? "{{jira}}-{{slug}}" : "flowloop/{{slug}}-{{date}}";
}

/** .flowloop/tasks/<KEY>.md yoksa (ya da --refresh) Jira'dan üretir; varsa olduğu gibi kullanır (elle düzenlenmiş olabilir). */
const termSay: Say = { info: (m) => console.log(color.dim(m)), ok: (m) => console.log(color.green(`✓ ${m}`)), warn: (m) => console.log(color.yellow(`  ! ${m}`)) };
const ensureJiraTask = (root: string, key: string, refresh = false, baseOverride?: string) => ensureJiraTaskFor(root, key, termSay, refresh, baseOverride);

/** Claude, Cursor ya da Codex (rol başına da): ayara, --agent'a ve erişime göre seçer */
function pickRunner(root: string, override: string | undefined, dryRun = false): { runner: AgentRunner; backend: Backend; backends?: Partial<Record<RoleName, Backend>> } {
  if (override && !["auto", "claude", "cursor", "codex"].includes(override)) throw new FlowloopError(`--agent claude | cursor | codex | auto olmalı (verilen: ${override})`);
  try {
    const r = createRunner(loadConfig(root), override);
    console.log(color.dim(`Ajan: ${BACKEND_LABEL[r.backend]} — ${r.reason}`));
    return r;
  } catch (e) {
    if (dryRun && e instanceof BackendError) return { runner: new SdkAgentRunner(), backend: "claude" };
    if (e instanceof BackendError) throw new FlowloopError(e.message);
    throw e;
  }
}

/** Etkileşimli sorular (plan onayı, değişiklik onayı) */
const ask = async (q: string) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(q);
  rl.close();
  return a;
};
const readComment = async (hint = "Yorumunu yaz"): Promise<string> => {
  console.log(color.dim(`${hint}. Birden fazla satır olabilir; bitirmek için boş bir satırda Enter'a bas.`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
  const lines: string[] = [];
  rl.prompt();
  for await (const line of rl) {
    if (!line.trim()) break;
    lines.push(line);
    rl.prompt();
  }
  rl.close();
  return lines.join("\n");
};

/** Bir rolün bütçesi dolunca: ek bütçe ver ve kaldığı yerden devam et ya da durdur */
async function extendBudgetPrompt(b: BudgetRequest): Promise<number> {
  const step = b.budgetUsd > 0 ? Math.max(0.5, Math.round(b.budgetUsd * 100) / 100) : 1;
  console.log(
    "\n" + color.yellow(`! ${b.role} için ayrılan bütçe doldu`) +
      color.dim(` (bu rolde $${b.spentUsd.toFixed(2)}, çalıştırmada toplam $${b.totalSpentUsd.toFixed(2)} — SDK'nın tahmini)`),
  );
  console.log(`  [e] +$${step.toFixed(2)} ile kaldığı yerden devam et\n  [t] Tutar gir\n  [h] Durdur (sonra .flowloop/flowloop.yaml → budgets ile artırabilirsin)`);
  for (;;) {
    const a = (await ask("Seçimin [e/t/h]: ")).trim().toLowerCase();
    if (a === "e" || a === "evet") return step;
    if (a === "h" || a === "hayır" || a === "hayir") return 0;
    if (a === "t") {
      const n = Number((await ask("Ek bütçe (USD): ")).trim().replace(",", "."));
      if (n > 0 && n <= 100) return n;
      console.log(color.yellow("0 ile 100 arasında bir tutar yaz."));
    }
  }
}

/** Analistin açık soruları: cevapla / varsayılanla devam / Jira'ya yaz / durdur */
async function answerQuestionsPrompt(qs: OpenQuestion[], ctx: { round: number; canPostToJira: boolean; kind?: "questions" | "decisions" }): Promise<QuestionDecision> {
  const decisions = ctx.kind === "decisions";
  console.log(
    "\n" +
      color.bold(
        decisions
          ? `━━ KARAR GEREKLİ — reviewer görev, plan ya da referanslar arasında çelişki buldu; seçimi sen yap ━━`
          : `━━ AÇIK SORULAR${ctx.round > 1 ? ` (${ctx.round}. tur)` : ""} — geliştirmeye geçmeden önce cevabın gerekiyor ━━`,
      ),
  );
  for (const q of qs) {
    console.log(`\n${color.bold(q.id)}  ${q.text.replace(/\n/g, "\n      ")}`);
    if (q.fallback) console.log(color.dim(`      ${decisions ? "Reviewer'ın önerisi" : "Cevap gelmezse"}: ${q.fallback}`));
  }
  const options = [
    decisions
      ? "  [c] Karar ver — konular sırayla sorulur; boş bırakırsan reviewer'ın önerisi kabul edilir"
      : "  [c] Cevapla — sorular sırayla sorulur; boş bırakırsan analistin önerdiği varsayılan kullanılır",
    decisions
      ? "  [v] Reviewer'ın önerileriyle devam et"
      : "  [v] Varsayılanlarla devam et — Jira yorumunda \"Varsayımlar\" olarak listelenir",
    ...(ctx.canPostToJira ? ["  [j] Soruları Jira'ya yorum olarak yaz ve dur — cevaplar gelince: flowloop run <KEY> --refresh"] : []),
    "  [h] Durdur — plan saklanır",
  ];
  for (;;) {
    console.log(color.bold("\nNe yapalım?") + "\n" + options.join("\n"));
    const a = (await ask(`Seçimin [c/v${ctx.canPostToJira ? "/j" : ""}/h]: `)).trim().toLowerCase();
    if (a === "c" || a === "cevapla") {
      const answers: Record<string, string> = {};
      for (const q of qs) {
        console.log(`\n${color.bold(q.id)}  ${q.text.split("\n")[0]}`);
        answers[q.id] = await readComment(decisions ? `Kararın${q.fallback ? " (boş = reviewer'ın önerisi)" : ""}` : `Cevabın${q.fallback ? " (boş = varsayılan)" : ""}`);
      }
      return { action: "answer", answers };
    }
    if (a === "v") return { action: "assume" };
    if (a === "j" && ctx.canPostToJira) return { action: "jira" };
    if (a === "h" || a === "hayır" || a === "hayir" || a === "iptal") return { action: "cancel" };
  }
}

/** Varsayımlar ve incelenmesi önerilenler (onay ekranı ve bitiş özeti) */
/** İnceleme maddelerini commit'ten önce tek tek gözden geçir */
const TRIAGE_KEYS =
  "  [d] Bu işte düzelt    → developer şimdi düzeltir; testler ve reviewer tekrar çalışır\n" +
  "  [e] Elle yapacağım    → kod değişmez; Jira'ya kontrol listesi maddesi olarak yazılır\n" +
  "  [a] Ayrı iş           → kod değişmez; Jira'ya \"önerilen ayrı işler\" altına yazılır\n" +
  "  [g] Geç               → hiçbir yere yazılmaz\n" +
  "  [t] Kalanların hepsine önerileni uygula · Enter = bu madde için öneri";
const CHOICE_TEXT: Record<TriageChoice, string> = { fix: "bu işte düzelt", manual: "elle yapacağım", followup: "ayrı iş", skip: "geç" };

async function triagePrompt(items: AttentionItem[]): Promise<{ choice: TriageChoice; note?: string }[]> {
  console.log("\n" + color.bold(`━━ İNCELENMESİ ÖNERİLENLER — commit'ten önce (${items.length} madde) ━━`));
  const out: ({ choice: TriageChoice; note?: string } | undefined)[] = items.map(() => undefined);
  // ajanın yapabileceği bir şey olmayan maddeler sorulmadan önerilen yere kaydedilir
  const autoIdx = items.map((a, i) => (needsDecision(a) ? -1 : i)).filter((i) => i >= 0);
  let askIdx = items.map((a, i) => (needsDecision(a) ? i : -1)).filter((i) => i >= 0);
  if (autoIdx.length) {
    console.log(color.dim("\nSorulmadan kaydedilenler (Jira yorumuna yazılır):"));
    for (const i of autoIdx) console.log(`  ${color.yellow(`[${attentionLabel(items[i])}]`)} → ${CHOICE_TEXT[suggestTriage(items[i])]}: ${items[i].text.replace(/\s*\n\s*/g, " ")}`);
    const a = (await ask(color.dim("Enter = böyle kalsın · [h] bunları da tek tek sor: "))).trim().toLowerCase();
    if (a === "h") askIdx = items.map((_, i) => i);
    else for (const i of autoIdx) out[i] = { choice: suggestTriage(items[i]) };
  }
  if (askIdx.length) {
    console.log("\n" + color.bold(`Kararını gerektiren ${askIdx.length} madde.`) + " Her biri için:\n" + color.dim(TRIAGE_KEYS));
  }
  const keyOf: Record<TriageChoice, string> = { fix: "d", manual: "e", followup: "a", skip: "g" };
  let auto = false;
  for (const [n, i] of askIdx.entries()) {
    const a = items[i];
    const sug = suggestTriage(a);
    if (auto) {
      out[i] = { choice: sug };
      continue;
    }
    console.log(`\n${color.bold(`(${n + 1}/${askIdx.length})`)} ${color.yellow(`[${attentionLabel(a)}]`)} ${a.text.replace(/\n/g, "\n      ")}`);
    for (;;) {
      const ans = (await ask(`Seçimin [d/e/a/g/t] (Enter = ${keyOf[sug]}: ${CHOICE_TEXT[sug]}, ? = açıklama): `)).trim().toLowerCase();
      if (ans === "?") {
        console.log(color.dim(TRIAGE_KEYS));
        continue;
      }
      const pick = ans === "" ? sug : ans === "d" ? "fix" : ans === "e" ? "manual" : ans === "a" ? "followup" : ans === "g" ? "skip" : ans === "t" ? "auto" : undefined;
      if (!pick) {
        console.log(color.dim(TRIAGE_KEYS));
        continue;
      }
      if (pick === "auto") {
        auto = true;
        out[i] = { choice: sug };
        break;
      }
      const note = pick === "fix" || a.tag === "decision" ? await readComment(a.tag === "decision" ? "Kararın / notun (boş = reviewer'ın önerisi)" : "Developer'a not (isteğe bağlı)") : undefined;
      out[i] = { choice: pick, note };
      break;
    }
  }
  const res = out.map((o, i) => o ?? { choice: suggestTriage(items[i]) });
  const c = (x: TriageChoice) => res.filter((o) => o.choice === x).length;
  console.log(color.dim(`\nÖzet: ${c("fix")} düzeltilecek · ${c("manual")} elle · ${c("followup")} ayrı iş · ${c("skip")} geçildi`));
  return res;
}

function printTriage(entries: TriageEntry[]): void {
  const group = (c: TriageChoice, title: string) => {
    const xs = entries.filter((e) => e.choice === c);
    if (xs.length) console.log("\n" + color.bold(title) + "\n" + xs.map((e) => `  - ${e.text.replace(/\s*\n\s*/g, " ")}`).join("\n"));
  };
  group("manual", "Elle yapılacaklar (PR açıklamasına ve Jira'ya kontrol listesi olarak gider):");
  group("followup", "Önerilen ayrı işler:");
  group("fix", "İncelemede bu işte düzeltilenler:");
}

function printNotes(assumptions: string[], attention: AttentionItem[], max = 10): void {
  const list = (items: string[]) => items.slice(0, max).map((t) => `  - ${t.replace(/\s*\n\s*/g, " ")}`).join("\n") + (items.length > max ? `\n  … ve ${items.length - max} madde daha (run.json)` : "");
  if (assumptions.length) console.log("\n" + color.yellow("Varsayımlar") + color.dim(" (doğru değilse değişiklik iste):") + "\n" + list(assumptions));
  const look = attention.filter((a) => a.kind !== "preexisting").map((a) => `${a.kind === "skipped" ? "[doğrulanmadı] " : a.from === "reviewer" ? "" : "[risk] "}${a.text}`);
  if (look.length) console.log("\n" + color.bold("İncelenmesi önerilenler:") + "\n" + list(look));
  const pre = attention.filter((a) => a.kind === "preexisting").map((a) => a.text);
  if (pre.length) console.log(color.dim("\nProjede önceden var olan sorunlar (bu işte dokunulmadı):\n" + list(pre)));
}

/** İş bitince, commit'ten önce: değişiklikleri göster ve kullanıcıya sor */
async function reviewChangesPrompt(info: ChangeReviewInfo): Promise<ChangeDecision> {
  console.log("\n" + color.bold("━━ İŞ TAMAMLANDI — commit'ten önce senin onayın gerekiyor ━━"));
  if (info.reviewerNote.trim()) {
    const note = info.reviewerNote.trim().split("\n").filter((l) => !/^VERDICT:/i.test(l.trim())).slice(0, 15).join("\n");
    if (note) console.log(color.dim("Reviewer:\n" + note));
  }
  if (info.triage?.length) {
    if (info.assumptions.length) printNotes(info.assumptions, []);
    printTriage(info.triage);
  } else printNotes(info.assumptions, info.attention);
  console.log("\nDeğişen dosyalar:\n" + (info.diffStat.trim() || "(fark yok)"));
  console.log(color.dim(`\nKodu editöründe de açabilirsin: ${info.worktree}`));
  const options = [
    "  [e] Onayla — commit, push ve Jira yorumu",
    "  [d] Farkın tamamını göster",
    ...(info.canRevise ? ["  [y] Değişiklik iste — yorumun developer'a gider, testler ve reviewer tekrar çalışır"] : []),
    "  [h] Şimdilik onaylama — commit yapılmaz, sonra: flowloop resume",
  ];
  for (;;) {
    console.log(color.bold("\nDeğişiklikler uygun mu?") + "\n" + options.join("\n"));
    const a = (await ask(`Seçimin [e/d${info.canRevise ? "/y" : ""}/h]: `)).trim().toLowerCase();
    if (a === "e" || a === "evet") return { action: "approve" };
    if (a === "d") {
      const diff = info.diff();
      // uzun farklar için sayfalayıcı (less) varsa onu kullan
      const pager = spawnSync("less", ["-R", "-F", "-X"], { input: diff, stdio: ["pipe", "inherit", "inherit"] });
      if (pager.status !== 0) console.log(diff);
      continue;
    }
    if ((a === "y" || a === "yorum") && info.canRevise) {
      const comment = await readComment();
      if (comment.trim()) return { action: "revise", comment };
      console.log(color.yellow("Yorum boş; tekrar seç."));
      continue;
    }
    if (a === "h" || a === "hayır" || a === "hayir" || a === "iptal") return { action: "cancel" };
  }
}

/** Developer kapsam dışı bir değişiklik istediğinde: kararı kullanıcı verir */
async function reviewScopePrompt(info: ScopeReviewInfo): Promise<ScopeDecision> {
  console.log("\n" + color.bold(`━━ KAPSAM TALEBİ (tur ${info.turn}) — senin kararın gerekiyor ━━`));
  console.log(info.request);
  const options = [
    ...(info.expandable.length ? [`  [g] Kapsamı genişlet — yazılabilir yapılabilecek repolar: ${info.expandable.join(", ")} (flowloop.yaml sınırları içinde)`] : []),
    "  [d] Genişletmeden devam et — developer mevcut kapsamda kalır, yapamadığını özetler",
    "  [h] Durdur — bu değişiklik için ayrı bir görev açarsın (talep run klasöründe saklanır)",
  ];
  if (!info.expandable.length) console.log(color.dim("\nflowloop.yaml'ın izin verdiği kapalı repo yok; kapsam genişletilemez (tavanı değiştirmek senin kararın: flowloop.yaml → related[].edit)."));
  for (;;) {
    console.log(color.bold("\nNe yapalım?") + "\n" + options.join("\n"));
    const a = (await ask(`Seçimin [${info.expandable.length ? "g/" : ""}d/h]: `)).trim().toLowerCase();
    if (a === "g" && info.expandable.length) {
      if (info.expandable.length === 1) return { action: "expand", repos: info.expandable };
      const picked = (await ask(`Hangi repolar? (virgülle; boş = hepsi: ${info.expandable.join(", ")}): `)).split(",").map((x) => x.trim()).filter(Boolean);
      const repos = picked.length ? picked.filter((x) => info.expandable.includes(x)) : info.expandable;
      if (repos.length) return { action: "expand", repos };
      console.log(color.yellow("Geçerli repo adı yok; tekrar seç."));
      continue;
    }
    if (a === "d") return { action: "continue" };
    if (a === "h" || a === "iptal") return { action: "cancel" };
  }
}

/** flowloop review: açık bir PR'ı inceler; yorumlar ancak seçilirse yazılır */
async function cmdReview(root: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { effort: { type: "string" }, agent: { type: "string" }, verbose: { type: "boolean", short: "v", default: false } } });
  if (positionals.length !== 1) throw new FlowloopError("Kullanım: flowloop review <PR bağlantısı | numara> [--effort medium] [-v]");
  if (values.effort && !isEffort(values.effort)) throw new FlowloopError(`--effort ${EFFORTS.join(" | ")} olmalı (verilen: ${values.effort})`);
  const ref = resolvePrRef(positionals[0], root);
  const r = pickRunner(root, values.agent);
  const show = (fs_: Finding[]) => console.log("\n" + redact(reportMarkdown(fs_)));
  const tty = process.stdin.isTTY;
  const res = await reviewPr({
    root, ref, agent: r.runner, backend: r.backends?.review ?? r.backend, log: consoleLogger(values.verbose), effort: values.effort as Effort | undefined,
    extendBudget: tty ? extendBudgetPrompt : undefined,
    choose: async (_pr, findings) => {
      show(findings);
      if (!tty) return [];
      for (;;) {
        const a = (await ask(`\nPR'a hangileri yazılsın? [h]epsi · numaralar (ör. 1,3) · Enter = hiçbiri: `)).trim().toLowerCase();
        if (!a) return [];
        if (a === "h" || a === "hepsi") return findings.map((_, i) => i);
        const n = a.split(/[\s,]+/).map(Number);
        if (n.every((x) => Number.isInteger(x) && x >= 1 && x <= findings.length)) return n.map((x) => x - 1);
        console.log(color.yellow(`1-${findings.length} arasında numara yaz.`));
      }
    },
  });
  console.log(color.dim(`\n${res.findings.length} bulgu · ${res.posted} yorum yazıldı · ${reportsCost(r.backends?.review ?? r.backend) ? `$${res.costUsd.toFixed(2)}` : "abonelik (maliyet bildirilmez)"}`));
  return 0;
}

function cmdStats(root: string, args: string[]): void {
  const { values } = parseArgs({ args, options: { since: { type: "string" }, json: { type: "boolean", default: false } } });
  let since: Date | undefined;
  try {
    since = values.since ? parseSince(values.since) : undefined;
  } catch (e) {
    throw new FlowloopError((e as Error).message);
  }
  const cfg = loadConfig(root);
  const stats = computeStats(loadRecords(root, workDirsFor(cfg, root), since));
  if (values.json) console.log(JSON.stringify(stats, null, 2));
  else console.log(renderStats(stats, values.since ? `Son ${values.since}` : "Tüm kayıtlar"));
}

/** Eski Türkçe bayraklar (--plan-onayi, --onaysiz) uyarıyla yeni adlarına çevrilir */
const LEGACY_FLAGS: Record<string, string> = { "--plan-onayi": "--approve-plan", "--onaysiz": "--skip-review" };
function mapLegacyFlags(args: string[]): string[] {
  return args.map((a) => {
    const n = LEGACY_FLAGS[a];
    if (!n) return a;
    console.error(color.yellow(`! ${a} yerine artık ${n} kullanılıyor (eski bayrak bir süre daha çalışır).`));
    return n;
  });
}

async function cmdRun(root: string, args: string[], mode: { workspace?: boolean } = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args: mapLegacyFlags(args),
    allowPositionals: true,
    options: {
      "approve-plan": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      verbose: { type: "boolean", short: "v", default: false },
      refresh: { type: "boolean", default: false },
      "no-push": { type: "boolean", default: false },
      agent: { type: "string" },
      "skip-review": { type: "boolean", default: false },
      questions: { type: "string" },
      epic: { type: "string" },
      branch: { type: "string" },
      "approve-each-plan": { type: "boolean", default: false },
      restart: { type: "boolean", default: false },
    },
  });
  const qm = values.questions;
  if (qm !== undefined && !["ask", "jira", "assume"].includes(qm)) throw new FlowloopError(`--questions ask | jira | assume olmalı (verilen: ${qm})`);
  const inputs = [...positionals];
  let epicFile: string | undefined;
  if (values.epic) {
    const epicLink = parseJiraLink(values.epic);
    const epicKey = epicLink?.key ?? values.epic;
    const base = epicLink?.base || jiraBaseUrl(loadConfig(root));
    epicFile = await ensureJiraTask(root, epicKey, values.refresh, epicLink?.base);
    const kids = await epicChildren(epicKey, base);
    if (!kids.length) throw new FlowloopError(`${epicKey} altında bitmemiş iş yok.`);
    console.log(`${epicKey} altındaki bitmemiş işler (${kids.length}):`);
    for (const k of kids) console.log(color.dim(`  - ${k.key}  ${k.summary}  [${k.status}]`));
    for (const k of kids) if (!inputs.includes(k.key)) inputs.push(k.key);
  }
  if (!inputs.length) throw new FlowloopError("Kullanım: flowloop run <görev.md | JIRA-123> [JIRA-124 …]  ya da  flowloop run --epic JIRA-100");
  if (mode.workspace) return runInWorkspace(root, inputs, values, qm);
  const files: string[] = [];
  for (const arg of inputs) {
    const link = parseJiraLink(arg); // https://sirket.atlassian.net/browse/PROJ-1234 de verilebilir
    if (link) files.push(await ensureJiraTask(root, link.key, values.refresh, link.base));
    else if (JIRA_KEY.test(arg)) files.push(await ensureJiraTask(root, arg, values.refresh));
    else files.push(arg);
  }
  const taskFile = files[0];
  const log = consoleLogger(values.verbose || values["dry-run"]);
  const confirm = async (q: string) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = await rl.question(`${q} [e/H] `);
    rl.close();
    return /^[eEyY]$/.test(a.trim());
  };
  if (values["approve-plan"] && !values["dry-run"] && !process.stdin.isTTY) throw new FlowloopError("--approve-plan etkileşimli bir terminal ister.");
  const reviewPlan = reviewPlanPrompt;
  const r = pickRunner(root, values.agent, values["dry-run"]);
  if (files.length > 1) {
    const st = await runBatch({
      root,
      taskFiles: files,
      epicFile,
      branch: values.branch,
      restart: values.restart,
      planApproval: values["approve-plan"],
      approveEachPlan: values["approve-each-plan"],
      rerun: `flowloop run ${values.epic ? `--epic ${values.epic}` : inputs.join(" ")}${values["approve-plan"] ? " --approve-plan" : ""}`,
      noPush: values["no-push"],
      dryRun: values["dry-run"],
      agent: r.runner,
      backend: r.backend,
      backends: r.backends,
      log,
      confirm,
      reviewPlan,
      answerQuestions: process.stdin.isTTY && !values["dry-run"] ? answerQuestionsPrompt : undefined,
      questionsMode: qm as "ask" | "jira" | "assume" | undefined,
      reviewScope: process.stdin.isTTY ? reviewScopePrompt : undefined,
      reviewChanges: !values["dry-run"] && !values["skip-review"] && process.stdin.isTTY ? reviewChangesPrompt : undefined,
      triage: !values["dry-run"] && !values["skip-review"] && process.stdin.isTTY ? triagePrompt : undefined,
      extendBudget: process.stdin.isTTY ? extendBudgetPrompt : undefined,
    });
    if (values["dry-run"]) {
      console.log(color.dim("\nDRY RUN — ajan çalıştırılmadı. Toplu çalışma: önce toplu plan, sonra görevler bu branch'te sırayla."));
      return 0;
    }
    printBatchDone(st, log);
    return 0;
  }
  const s = await runTask({
    root,
    taskFile,
    planApproval: values["approve-plan"],
    noPush: values["no-push"],
    dryRun: values["dry-run"],
    agent: r.runner,
    backend: r.backend,
    backends: r.backends,
    log,
    confirm,
    reviewPlan,
    // açık sorular: etkileşimli terminalde sorulur (questions: assume değilse); değilse flowloop.yaml → questions
    answerQuestions: process.stdin.isTTY && !values["dry-run"] ? answerQuestionsPrompt : undefined,
    questionsMode: qm as "ask" | "jira" | "assume" | undefined,
    // etkileşimsiz çalıştırmada kapsam talebi gelirse çalıştırma durur (yetki kendiliğinden açılmaz)
    reviewScope: process.stdin.isTTY ? reviewScopePrompt : undefined,
    // etkileşimli terminalde iş bitince commit'ten önce sorulur; --skip-review ile atlanır
    reviewChanges: !values["dry-run"] && !values["skip-review"] && process.stdin.isTTY ? reviewChangesPrompt : undefined,
    triage: !values["dry-run"] && !values["skip-review"] && process.stdin.isTTY ? triagePrompt : undefined,
    extendBudget: process.stdin.isTTY ? extendBudgetPrompt : undefined,
  });
  if (s.status === "dry-run") return 0;
  printDone(root, s, log);
  return 0;
}

/** flowloop models: bütün projelerde geçerli modelleri gösterir ya da değiştirir (rol=model …) */
function cmdModels(args: string[]): number {
  const usage = "Kullanım: flowloop models [genel=<model>] [analist=<model>] [developer=<model>] [reviewer=<model>] [review=<model>] [committer=<model>]  (boş değer siler, ör. developer=) | flowloop models --reset\nAraç da seçilir: reviewer=codex (Codex'in varsayılan modeli) · reviewer=codex:<model> · cursor:<model>; sadece model adı Claude demektir.";
  const label = (k: string) => (k === "default" ? "genel" : k);
  let models: ModelPrefs = { ...(readUserConfig().models ?? {}) };
  if (args.includes("--reset")) models = {};
  for (const a of args.filter((x) => x !== "--reset")) {
    const m = /^([a-zçğıöşü]+)=(.*)$/i.exec(a);
    const key = m && MODEL_KEYS.find((k) => k === m[1].toLowerCase() || label(k) === m[1].toLowerCase());
    if (!m || !key) throw new FlowloopError(usage);
    models[key] = m[2];
  }
  if (args.length) {
    writeUserConfig({ models: cleanModels(models) });
    console.log(color.green("✓ Kaydedildi; bir sonraki çalıştırmada geçerli olur."));
  }
  const now = readUserConfig().models ?? {};
  console.log("Bütün projelerde geçerli modeller (araç belirtilmemişse Claude):");
  for (const k of MODEL_KEYS) console.log(`  ${label(k).padEnd(10)} ${now[k] ?? color.dim(k === "default" ? "Claude Code varsayılanı" : k === "review" ? `${REVIEW_MODEL} (varsayılan)` : "genel ile aynı")}`);
  console.log(color.dim(`Örnek modeller: ${MODEL_SUGGESTIONS.join(", ")}\nProjenin flowloop.yaml'ında model varsa o önceliklidir (flowloop check gösterir). ${usage}`));
  return 0;
}

/** Terminalde plan onayı */
async function reviewPlanPrompt(_plan: string, ctx: { round: number; reused: boolean }): Promise<PlanDecision> {
  const options = [
    "  [e] Onayla, geliştirmeye geç",
    "  [y] Yorum yaz — analist yorumunu değerlendirip planı güncellesin",
    ...(ctx.reused ? ["  [b] Bu planı kullanma, baştan analiz et"] : []),
    "  [h] İptal (plan saklanır; görevi yeniden çalıştırınca bu plandan devam edilir)",
  ];
  for (;;) {
    console.log(color.bold("\nPlan uygun mu?") + "\n" + options.join("\n"));
    const a = (await ask(`Seçimin [e/y${ctx.reused ? "/b" : ""}/h]: `)).trim().toLowerCase();
    if (a === "e" || a === "evet") return { action: "approve" };
    if (a === "y" || a === "yorum") {
      const comment = await readComment();
      if (comment.trim()) return { action: "revise", comment };
      console.log(color.yellow("Yorum boş; tekrar seç."));
      continue;
    }
    if (a === "b" && ctx.reused) return { action: "restart" };
    if (a === "h" || a === "hayır" || a === "hayir" || a === "iptal") return { action: "cancel" };
  }
}

/** Workspace'te tek görev: analiz ve plan onayı workspace'te, geliştirme planın seçtiği repolarda */
async function runInWorkspace(dir: string, inputs: string[], values: Record<string, unknown>, qm: string | undefined): Promise<number> {
  if (inputs.length > 1 || values.epic) throw new FlowloopError("Workspace'te şimdilik tek görev çalıştırılır (toplu çalışma ve --epic bir proje klasöründe).");
  const repos = workspaceRepos(dir);
  console.log(color.dim(`Workspace: ${path.basename(dir)} · ${repos.map((r) => r.name).join(", ")}`));
  const say = { info: (m: string) => console.log(color.dim(m)), ok: (m: string) => console.log(color.green(m)), warn: (m: string) => console.log(color.yellow(m)) };
  const taskFile = await resolveWorkspaceTask(dir, inputs[0], say, values.refresh === true);
  const log = consoleLogger(values.verbose === true);
  const r = pickRunner(repos[0].root, values.agent as string | undefined, false);
  const tty = process.stdin.isTTY;
  if (values["approve-plan"] && !tty) throw new FlowloopError("--approve-plan etkileşimli bir terminal ister.");
  const s = await runWorkspaceTask({
    dir,
    taskFile,
    planApproval: values["approve-plan"] === true,
    noPush: values["no-push"] === true,
    agent: r.runner,
    backend: r.backend,
    backends: r.backends,
    log,
    reviewPlan: tty ? reviewPlanPrompt : undefined,
    answerQuestions: tty ? answerQuestionsPrompt : undefined,
    questionsMode: qm as "ask" | "jira" | "assume" | undefined,
    reviewScope: tty ? reviewScopePrompt : undefined,
    reviewChanges: !values["skip-review"] && tty ? reviewChangesPrompt : undefined,
    triage: !values["skip-review"] && tty ? triagePrompt : undefined,
    extendBudget: tty ? extendBudgetPrompt : undefined,
  });
  printDone(s.runDir ? path.dirname(s.runDir) : dir, s, log);
  return 0;
}

function printDone(root: string, s: RunSummary, log: ReturnType<typeof consoleLogger>): void {
  log.step("BİTTİ");
  if (s.noCode) {
    console.log(`
  ${s.noCode.files?.length ? `Uygulama kodu değişmedi; script repoya eklendi (flowloop çalıştırmadı):\n${s.noCode.files.map((f) => `    ${f}`).join("\n")}\n  Branch  : ${s.branch}${s.pushed ? " (push edildi)" : ` (push edilmedi → git push -u origin ${s.branch})`}${s.prUrl ? `\n  PR aç   : ${s.prUrl}` : ""}` : "Kod değişikliği gerekmedi; branch ve commit yok."}${s.noCode.reason ? `\n  Neden   : ${s.noCode.reason}` : ""}
  Maliyet : ${costText(s)}
  Kayıt   : ${path.join(s.runDir!, "run.json")}${s.jiraCommentUrl ? `\n  Jira    : ${s.jiraCommentUrl}` : ""}`);
    if (s.noCode.manual.length) console.log(color.bold("\n  Elle yapılacaklar:") + "\n" + s.noCode.manual.map((t) => `    [ ] ${t.replace(/\n/g, "\n        ")}`).join("\n"));
    if (s.handoff) console.log(`\n  Devir paketi${s.noCode.scripts?.length ? " (script'ler içinde)" : ""}: ${s.handoff}`);
    for (const w of s.warnings) console.log(color.yellow(`  ! ${w}`));
    return;
  }
  for (const c of s.commits) console.log(`  ${c}`);
  console.log(`
  Branch  : ${s.branch}
  Maliyet : ${costText(s)} · ${s.iterations} tur · ${s.denials.length} reddedilen işlem
  Kayıt   : ${path.join(s.runDir!, "run.json")}

  Push    : ${s.pushed ? `origin/${s.branch} ✓` : `yapılmadı → git push -u origin ${s.branch}`}${s.prUrl ? `\n  PR aç   : ${s.prUrl}` : ""}${s.jiraCommentUrl ? `\n  Jira    : ${s.jiraCommentUrl}` : ""}

${s.handoff ? `  Elle yapılacaklar ve devir paketi: ${s.handoff}\n` : ""}  İncele  : git checkout ${s.branch}   ya da   git diff ${s.baseSha!.slice(0, 7)}..${s.branch}
  Temizle : flowloop clean   (merge edildikten sonra)`);
  for (const w of s.warnings) console.log(color.yellow(`  ! ${w}`));
  if (s.triage?.length) {
    printTriage(s.triage);
    if (s.jiraCommentUrl) console.log(color.dim("  (bunlar Jira yorumuna da eklendi)"));
  } else if (s.assumptions?.length || s.attention?.some((a) => a.kind !== "preexisting")) {
    printNotes(s.assumptions ?? [], (s.attention ?? []).filter((a) => a.kind !== "preexisting"), 6);
    if (s.jiraCommentUrl) console.log(color.dim("  (bunlar Jira yorumuna da eklendi)"));
  }
  // yerel base, origin'den farklıysa uyar (ör. yerelde push'lanmamış commit)
  const local = git(["rev-parse", "--verify", "--quiet", `refs/heads/${s.baseBranch}`], root).stdout.trim();
  if (local && s.baseRef !== s.baseBranch && local !== s.baseSha) {
    const ahead = git(["rev-list", "--count", `${s.baseSha}..${local}`], root).stdout.trim();
    if (ahead !== "0") console.log(color.yellow(`\n  ! Yerel ${s.baseBranch} branch'inde origin'de olmayan ${ahead} commit var; bu iş onları içermez (temiz ${s.baseRef} üzerinden yapıldı). Yerelde birleştirmek yerine PR ile ilerle.`));
  }
  if (s.denials.length) {
    const groups = new Map<string, number>();
    for (const d of s.denials) groups.set(`${d.role} · ${d.tool}: ${d.input.slice(0, 90)}`, (groups.get(`${d.role} · ${d.tool}: ${d.input.slice(0, 90)}`) ?? 0) + 1);
    console.log(color.dim(`\n  Reddedilen işlemler (yetki dışı denemeler; hepsi engellendi):`));
    for (const [k, n] of groups) console.log(color.dim(`    - ${k}${n > 1 ? `  ×${n}` : ""}`));
  }
}

function printBatchDone(st: BatchState, log: ReturnType<typeof consoleLogger>): void {
  log.step("TOPLU ÇALIŞMA BİTTİ");
  for (const k of st.order) {
    const t = st.tasks.find((x) => x.key === k)!;
    console.log(`  ${color.green("✓")} ${t.key}  ${t.title}  ${color.dim(`(${t.commits?.length ?? 0} commit)`)}`);
    for (const c of t.commits ?? []) console.log(color.dim(`      ${c}`));
    if (t.jiraCommentUrl) console.log(color.dim(`      Jira: ${t.jiraCommentUrl}`));
  }
  console.log(`
  Branch  : ${st.branch}  (bütün görevler bu branch'te)
  Maliyet : $${st.totalCostUsd.toFixed(2)} (tahmini)${st.prUrl ? `\n  PR aç   : ${st.prUrl}` : ""}
  Kayıt   : ${path.join(st.dir, BATCH_FILE)}

  İncele  : git log --oneline ${st.baseSha.slice(0, 7)}..${st.branch}`);
  for (const w of st.warnings) console.log(color.yellow(`  ! ${w}`));
}

function listBatches(root: string): BatchState[] {
  return workDirsFor(loadConfig(root), root).flatMap((base) =>
    fs.readdirSync(base).filter((id) => id.startsWith(BATCH_PREFIX) && fs.existsSync(path.join(base, id, BATCH_FILE))).sort().map((id) => {
      try {
        return JSON.parse(readText(path.join(base, id, BATCH_FILE))) as BatchState;
      } catch {
        return undefined;
      }
    }).filter((x): x is BatchState => !!x),
  );
}

function listRuns(root: string): { id: string; dir: string; status: string; branch?: string; cost?: number }[] {
  return workDirsFor(loadConfig(root), root).flatMap((base) => fs.readdirSync(base).filter((id) => !id.startsWith(BATCH_PREFIX)).sort().map((id) => {
    const f = path.join(base, id, "run.json");
    const j = fs.existsSync(f) ? JSON.parse(readText(f)) : {};
    return { id, dir: path.join(base, id), status: j.status ?? "yarım", branch: j.branch, cost: j.totalCostUsd };
  }));
}

function cmdClean(root: string, all: boolean): void {
  const cfg = loadConfig(root);
  for (const r of listRuns(root)) {
    const branch = r.branch ?? `flowloop/${r.id}`;
    const base = cfg.baseBranch || detectBaseBranch(root);
    const merged = [base, `origin/${base}`].some((b) => git(["merge-base", "--is-ancestor", branch, b], root).code === 0);
    if (!all && !merged) {
      console.log(color.dim(`  atlandı (merge edilmemiş): ${r.id}`));
      continue;
    }
    git(["worktree", "remove", "--force", path.join(r.dir, "wt")], root);
    git(["worktree", "remove", "--force", path.join(r.dir, "base")], root);
    git(["branch", merged ? "-d" : "-D", branch], root);
    fs.rmSync(r.dir, { recursive: true, force: true });
    console.log(color.green(`  silindi: ${r.id}`));
  }
  // toplu çalışma kayıtları: bitmiş olanlar (ya da --all ile hepsi)
  for (const b of listBatches(root)) {
    if (!all && b.status !== "success") continue;
    git(["worktree", "remove", "--force", path.join(b.dir, "plan-wt")], root);
    fs.rmSync(b.dir, { recursive: true, force: true });
    console.log(color.green(`  silindi: ${b.id}`));
  }
  git(["worktree", "prune"], root);
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (/(^|\/)kgflow$/.test(process.argv[1] ?? "")) console.error(color.yellow("! kgflow komutunun adı flowloop oldu; bundan sonra flowloop yaz (kgflow bir süre daha çalışır)."));
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(HELP);
    return 0;
  }
  if (cmd === "--version" || cmd === "-V" || cmd === "version") {
    const i = readInstallInfo();
    console.log(`flowloop ${currentVersion()}${i ? color.dim(`  (${i.mode === "local" ? "yerel repo" : "kaynak"}: ${i.source}${i.commit ? " @ " + i.commit.slice(0, 7) : ""})`) : ""}`);
    return 0;
  }
  if (cmd === "update") return runUpdate();
  if (cmd === "ui") return cmdUi(rest);
  if (cmd === "models") return cmdModels(rest);
  if (cmd === "setup") {
    const deps = systemDeps();
    if (rest[0] === "bitbucket" || rest[0] === "github") {
      if (!process.stdin.isTTY) throw new FlowloopError("flowloop setup etkileşimli bir terminal ister.");
      return (await setupPrAccess(rest[0], terminalIO(), deps)) ? 0 : 1;
    }
    if (rest.includes("--check")) return (await printStatus(deps, { log: console.log }, { network: true })) ? 0 : 1;
    if (!process.stdin.isTTY) throw new FlowloopError("flowloop setup etkileşimli bir terminal ister (durum için: flowloop setup --check)");
    await runSetup(terminalIO(), deps, { force: rest.includes("--force") });
    return 0;
  }
  if (cmd === "run" || cmd === "check" || cmd === "init") {
    const notice = updateNotice();
    if (notice) console.log(color.yellow(`! ${notice}`));
  }
  // workspace: projelerin durduğu üst klasörde (kendisi git deposu değil) "flowloop run" → proje seçmeden
  if (cmd === "run" && git(["rev-parse", "--is-inside-work-tree"], process.cwd()).code !== 0 && isWorkspace(process.cwd())) {
    return cmdRun(process.cwd(), rest, { workspace: true });
  }
  const root = repoRoot();
  const migrated = migrateLegacyProject(root);
  if (migrated) console.log(color.yellow(`Eski .${migrated} klasörü ${FLOWLOOP_DIR}/ olarak taşındı (${migrated}.yaml → flowloop.yaml).`));
  if (git(["rev-parse", "--git-dir"], root).code === 0) ensureExcluded(root, [FLOWLOOP_DIR]); // .gitignore'a dokunmadan yerel olarak yok say
  switch (cmd) {
    case "init":
      cmdInit(root, rest.includes("--force"));
      return 0;
    case "check": {
      const cfg = loadConfig(root);
      cfg.mcp.servers = expandServerNames(cfg.mcp.servers, root);
      console.log(color.green(`✓ ${CONFIG_FILE} geçerli`) + color.dim(`  (stack: ${cfg.stack}, izolasyon: ${cfg.isolation ? "açık" : "KAPALI"})`));
      if (cfg.tech.trim()) console.log(color.dim(cfg.tech.trim()));
      let backend: Backend | undefined;
      let backends: Record<RoleName, Backend> | undefined;
      try {
        const b = chooseBackend(cfg);
        backend = b.backend;
        backends = backendsFor(cfg, b.backend);
        console.log(`  ajan     : ${b.backend === "cursor" ? `Cursor CLI (${b.cursorBin})` : BACKEND_LABEL[b.backend]} — ${b.reason}`);
        const other = Object.entries(backends).filter(([, v]) => v !== b.backend);
        if (other.length) console.log(`  rol başına: ${other.map(([k, v]) => `${k} → ${BACKEND_LABEL[v]}`).join(", ")}`);
        if (Object.values(backends).includes("codex")) {
          const bin = findCodexBin(cfg.codex.bin);
          console.log(bin ? `  codex    : ${bin}${codexLoggedIn() ? "" : color.yellow(" — giriş yok: codex login")}` : color.yellow("  codex    : bulunamadı — npm i -g @openai/codex, sonra codex login"));
        }
      } catch (e) {
        console.log(color.yellow(`  ajan     : ${(e as Error).message}`));
      }
      for (const r of cfg.related) {
        const p = relatedPath(root, r.path);
        const st = RelatedRepo.projectSettings(p);
        const gitRepo = isGitRepo(p);
        console.log(`  ilgili   : ${r.name} → ${p} · ${r.edit.length ? `değiştirilebilir: ${r.edit.join(", ")}` : "sadece okunur"}${gitRepo ? ` · test: ${st.commands.testRelated || "—"} (${st.source})` : " · git değil (ortak klasör)"}`);
      }
      await printStatus(systemDeps(jiraBaseUrl(cfg)), { log: console.log });
      const roles = loadRoles(root, cfg, { backend, backends });
      for (const r of Object.values(roles)) {
        const rb = backends?.[r.name] ?? backend;
        console.log(`\n${color.bold(r.name)} ${color.dim(`(${r.source}${rb && rb !== backend ? `, araç: ${BACKEND_LABEL[rb]}` : ""}, model: ${r.model ? `${r.model} — ${modelFor(cfg, r.name, { backend: rb }).from}` : "varsayılan"})`)}`);
        console.log(`  araçlar  : ${r.perms.tools.join(", ")}`);
        console.log(`  yazabilir: ${r.perms.edit.join(", ") || "—"}`);
        console.log(`  bash     : ${r.perms.bash.join(" | ") || "—"}`);
      }
      console.log(`\n  okunamaz : ${cfg.paths.readDeny.join(", ") || "—"}`);
      console.log(`  base     : ${cfg.baseBranch || detectBaseBranch(root) || "BULUNAMADI"} · branch adı: ${cfg.branchName}`);
      console.log(`  testler  : ${cfg.commands.testRelated}`);
      console.log(`  tip      : ${cfg.commands.typecheck || "—"}  (sadece yeni hatalar)`);
      console.log(`  lint     : ${cfg.commands.lint || "—"}  (sadece yeni hatalar)`);
      console.log(`  format   : ${cfg.commands.format || "—"}`);
      const docs = findProjectDocs(root, cfg.projectDocs);
      console.log(`  proje kuralları: ${docs.join(", ") || "—"}`);
      console.log(`  kişisel kurallar: ${cfg.userClaudeMd && fs.existsSync(userClaudeMdPath()) ? "~/.claude/CLAUDE.md" : "—"}`);
      const { servers, missing } = loadMcpServers(cfg.mcp.servers, root);
      console.log(`  MCP      : ${Object.keys(servers).join(", ") || "—"}${missing.length ? color.yellow(` (bulunamadı: ${missing.join(", ")})`) : ""}${Object.keys(servers).length ? ` · araçlar: ${cfg.mcp.tools.join(", ")} · roller: ${cfg.mcp.roles.join(", ")}` : ""}`);
      const found = detectMemoryServers(root).filter((n) => !cfg.mcp.servers.includes(n));
      if (found.length) console.log(color.dim(`             (tanımlı ama açılmamış hafıza sunucuları: ${found.join(", ")} → flowloop.yaml mcp.servers)`));
      console.log(`  çalışma  : ${workDirFor(cfg, root)}`);
      return 0;
    }
    case "task": {
      const arg = rest.find((a) => !a.startsWith("-"));
      const link = arg ? parseJiraLink(arg) : undefined;
      const key = link?.key ?? arg;
      if (!key || !JIRA_KEY.test(key)) throw new FlowloopError("Kullanım: flowloop task <JIRA-123 | Jira bağlantısı> [--refresh]");
      const rel = await ensureJiraTask(root, key, rest.includes("--refresh"), link?.base);
      console.log(`İncele/düzenle: ${rel}  →  flowloop run ${key} --approve-plan -v`);
      return 0;
    }
    case "run":
      return cmdRun(root, rest);
    case "review":
      return cmdReview(root, rest);
    case "__mutant": {
      // Cursor reviewer'ının mutasyon komutu (iç kullanım)
      const [action, ctxFile] = rest;
      const ctx = JSON.parse(readText(ctxFile)) as MutantContext;
      const sb = new MutantSandbox(ctx.repoRoot, ctx.dir, () => ctx.testCmd, ctx.linkDirs, ctx.timeoutSec, ctx.installCmd ?? "", ctx.maxRuns ?? 0);
      if (action === "reset") {
        const r = sb.reset();
        console.log(`Kopya hazır: ${ctx.dir} (${r.files} dosya)${r.installError ? `\n${r.installError}` : ""}`);
        return 0;
      }
      if (action === "test") {
        const r = sb.test();
        console.log(`exit=${r.code}\n${r.output}`);
        return 0;
      }
      throw new FlowloopError("Kullanım: mutant reset | test");
    }
    case "resume": {
      const id = rest.find((a, i) => !a.startsWith("-") && rest[i - 1] !== "--agent");
      if (!id) throw new FlowloopError("Kullanım: flowloop resume <çalıştırma-id>  (flowloop runs ile listele)");
      const log = consoleLogger(rest.includes("-v") || rest.includes("--verbose"));
      const ai = rest.findIndex((a) => a === "--agent" || a.startsWith("--agent="));
      const agentOpt = ai < 0 ? undefined : rest[ai].includes("=") ? rest[ai].split("=")[1] : rest[ai + 1];
      const r = pickRunner(root, agentOpt);
      const s = await resumeRun({
        root, resume: id, taskFile: "", agent: r.runner, backend: r.backend, backends: r.backends, log, noPush: rest.includes("--no-push"),
        reviewChanges: !mapLegacyFlags(rest).includes("--skip-review") && process.stdin.isTTY ? reviewChangesPrompt : undefined,
        triage: !mapLegacyFlags(rest).includes("--skip-review") && process.stdin.isTTY ? triagePrompt : undefined,
        answerQuestions: process.stdin.isTTY ? answerQuestionsPrompt : undefined,
        extendBudget: process.stdin.isTTY ? extendBudgetPrompt : undefined,
      });
      printDone(root, s, log);
      return 0;
    }
    case "runs":
      for (const b of listBatches(root)) {
        const done = b.tasks.filter((t) => t.status === "success").length;
        console.log(`${b.status.padEnd(8)} ${b.id}  ${done}/${b.tasks.length} görev · ${b.branch}  $${b.totalCostUsd.toFixed(2)}`);
      }
      for (const r of listRuns(root)) console.log(`${r.status.padEnd(8)} ${r.id}  ${r.cost !== undefined ? "$" + r.cost.toFixed(2) : ""}`);
      return 0;
    case "clean":
      cmdClean(root, rest.includes("--all"));
      return 0;
    case "stats":
      cmdStats(root, rest);
      return 0;
    default:
      console.log(HELP);
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    if (e instanceof FlowloopError || e instanceof ConfigError || e instanceof JiraError || e instanceof ReviewError) {
      console.error(color.red("✗ " + e.message));
      process.exit(1);
    }
    if (typeof e?.code === "string" && e.code.startsWith("ERR_PARSE_ARGS")) {
      console.error(color.red("✗ " + e.message) + color.dim("\n  Seçenekler için: flowloop --help"));
      process.exit(2);
    }
    console.error(e);
    process.exit(1);
  },
);
