import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import { runWithBudget, type AgentRequest, type AgentResult, type AgentRunner, type BudgetRequest, type Denial } from "./agent.js";
import { ScopedChecks, failureDigest, failureSignature, onlyTestsRed, redTestsText, renderReport, type CheckResult, type CheckRunner } from "./checks.js";
import { FLOWLOOP_DIR, jiraBaseUrl, loadConfig, mergeRelated, workDirFor, workDirsFor, type ExtraRelated } from "./config.js";
import { changedExisting, changedPaths, diffAgainst, ensureHookHelpers, failureLines, fillFiles, git, gitOk, headSha, runConfigured, statusPorcelain, workingTreeHash } from "./git.js";
import type { Logger } from "./log.js";
import { MutantSandbox } from "./mutant.js";
import { DEFAULT_FORBIDDEN_FLAGS, type PolicyContext } from "./policy.js";
import { composeRules } from "./projectdocs.js";
import { PACKAGE_ROOT, ROLE_NAMES, loadRoles, permissionsFor, render, type RoleName, type RoleSpec } from "./roles.js";
import type { Backend } from "./backend.js";
import { SCOPE_REQUEST_FILE, describeScope, expandableRepos, resolveScope, takeScopeRequest, type ScopeRepo, type ScopeRequest } from "./scope.js";
import { detectBaseBranch } from "./tech.js";
import { expandServerNames, loadMcpServers } from "./usermcp.js";
import os from "node:os";
import { extractLessons, parseVerdict } from "./verdict.js";
import { postComment } from "./jira.js";
import { parseNoCode, type NoCode } from "./nocode.js";
import { buildArtifacts, scriptExt, writeHandoff, type HandoffInput } from "./handoff.js";
import { redact } from "./redact.js";
import { remoteLinks, type RemoteLinks } from "./remote.js";
import { RelatedRepo, type RelatedSummary } from "./related.js";
import { findProjectDocs } from "./projectdocs.js";
import { CURSOR_CO_AUTHOR } from "./cursor.js";
import { createHash } from "node:crypto";
import { DECISIONS_SECTION, attentionKey, collectAttention, extractAssumptions, parseDecisions, removeSection, type AttentionItem, type AttentionTag, type OpenQuestion } from "./notes.js";
import { questionsMarkdown as qMarkdown, resolveQuestions as questionLoop, type AskQuestions, type QuestionDecision, type QuestionRecord, type QuestionsMode } from "./questions.js";
import { isWindows, linkDir, readText } from "./platform.js";
import { Stopwatch, readMutantRuns, timingReport, type TimingEntry } from "./timing.js";
import { mutantRunsFile, type CheckTools } from "./mutant.js";
import { computeQuality, qualityReport, type RunQuality } from "./quality.js";
import { breakdownTable, filesOutside, focusNote, orderTasks, parseBreakdown, planAks, pointBudget, totalPoints, usesBreakdown, validateBreakdown, type BreakdownState } from "./breakdown.js";
import { isReviewItem, languageRules, parseDiff, parseFindings, reportMarkdown, reviewItems, reviewable, selectFindings, writeDiffFile, type DiffFile, type ReviewRecord } from "./review.js";
export { MAX_QUESTION_ROUNDS, questionsComment, questionsMarkdown, type QuestionDecision } from "./questions.js";

/** Jira yorumu ve özet için: varsayımlar ve insanın bakması gerekenler */
export function noteSections(s: Pick<RunSummary, "assumptions" | "attention" | "triage">): string[] {
  const out: string[] = [];
  const list = (title: string, items: string[]) => {
    if (!items.length) return;
    const shown = items.slice(0, 8).map((t) => `- ${t.replace(/\s*\n\s*/g, " ")}`);
    out.push("", `## ${title}`, ...shown, ...(items.length > 8 ? [`- … ve ${items.length - 8} madde daha`] : []));
  };
  list("Varsayımlar", s.assumptions ?? []);
  const triaged = s.triage ?? [];
  const seen = new Set(triaged.map((t) => attentionKey(t.text)));
  if (triaged.length) {
    const pick = (c: TriageChoice) => triaged.filter((t) => t.choice === c).map((t) => `${t.text}${t.note ? ` (not: ${t.note.replace(/\s*\n\s*/g, " ")})` : ""}`);
    list("Elle yapılacaklar", pick("manual").map((t) => `[ ] ${t}`));
    list("Önerilen ayrı işler", pick("followup"));
    list("İncelemede bu işte düzeltilenler", pick("fix"));
  }
  // gözden geçirilmemiş maddeler (etkileşimsiz çalıştırma ya da sonradan çıkanlar) eski biçimde
  const att = (s.attention ?? []).filter((a) => !seen.has(attentionKey(a.text)) && !(triaged.length && a.tag === "info"));
  list("İncelenmesi önerilenler", att.filter((a) => a.kind !== "preexisting").map((a) => (a.kind === "skipped" ? `Doğrulanmadı: ${a.text}` : a.text)));
  list("Projede önceden var olan sorunlar (bu işte dokunulmadı)", att.filter((a) => a.kind === "preexisting").map((a) => a.text));
  return out;
}

/** Jira yorumu: committer'ın özeti + flowloop'in eklediği kesin bilgiler */
export function buildJiraComment(aiSummary: string, s: RunSummary, links?: RemoteLinks): string {
  const facts = [
    s.mainChanged === false ? "" : `- *Branch:* ${s.pushed ? (s.branchUrl ? `[${s.branch}](${s.branchUrl})` : `\`${s.branch}\` (origin'e push edildi)`) : `\`${s.branch}\` (henüz push edilmedi)`}`,
    s.pushed && s.prUrl ? `- *PR aç:* [${s.baseBranch} hedefli PR](${s.prUrl})` : "",
    s.commits.length ? `- *Commit'ler:*` : "",
    ...s.commits.map((c) => {
      const i = c.indexOf(" ");
      return `  - \`${c.slice(0, i)}\` ${c.slice(i + 1)}`;
    }),
    ...(s.related ?? []).filter((r) => r.commits?.length).flatMap((r) => [
      `- *${r.name}:* ${r.pushed ? (r.branchUrl ? `[${r.branch}](${r.branchUrl})` : `\`${r.branch}\` (push edildi)`) : `\`${r.branch}\` (henüz push edilmedi)`}${r.pushed && r.prUrl ? ` · [PR aç](${r.prUrl})` : ""}`,
      ...r.commits!.map((c) => {
        const i = c.indexOf(" ");
        return `  - \`${c.slice(0, i)}\` ${c.slice(i + 1)}`;
      }),
    ]),
    s.breakdown ? `- *İş kırılımı:* ${s.breakdown.tasks.length} görev · ${s.breakdown.points} puan, her görev ayrı commit` : "",
    s.batch ? `- *Toplu çalışma:* ${s.batch.index}/${s.batch.total} — aynı branch'te sırayla: ${s.batch.keys.join(", ")}` : "",
    `- *Kontroller:* ${s.redTests ? `⚠️ testler KIRMIZI (${s.redTests.replace(/\s*\n\s*/g, " ")})` : "bu işin testleri yeşil"}, yeni tip/lint hatası yok, reviewer onayı ${s.iterations}. turda`,
  ].filter(Boolean);
  void links;
  return [
    aiSummary.trim() || "## Yapılan\n(özet üretilemedi; commit mesajlarına bakın)",
    ...noteSections(s),
    ...(s.breakdown ? ["", "## İş kırılımı", breakdownTable(s.breakdown.tasks)] : []),
    "",
    "## Teslim",
    ...facts,
    "",
    "---",
    ...provenance(s),
  ].join("\n");
}

const branchFacts = (s: RunSummary) => [
  `- *Branch:* ${s.pushed ? (s.branchUrl ? `[${s.branch}](${s.branchUrl})` : `\`${s.branch}\` (origin'e push edildi)`) : `\`${s.branch}\` (henüz push edilmedi)`}`,
  ...(s.pushed && s.prUrl ? [`- *PR aç:* [${s.baseBranch} hedefli PR](${s.prUrl})`] : []),
];

/** Kod değişikliği gerektirmeyen işin Jira yorumu */
export function buildNoCodeComment(s: RunSummary): string {
  const nc = s.noCode!;
  return [
    "## Kod değişikliği gerekmiyor",
    nc.reason || "Analist bu iş için repoda değişecek bir dosya bulmadı.",
    ...(nc.manual.length ? ["", "## Elle yapılacaklar", ...nc.manual.map((t) => `- [ ] ${t.replace(/\s*\n\s*/g, " ")}`)] : []),
    ...(nc.files?.length ? ["", "## Çalıştırılacak script", ...nc.files.map((f) => `- \`${f}\``), ...branchFacts(s)] : []),
    ...(nc.files?.length ? [] : nc.scripts ?? []).flatMap((x) => ["", "## Çalıştırılacak script", ...(x.sameAsTask ? ["Bu kayıttaki script ile birebir aynı."] : ["```" + x.lang, x.body.trimEnd(), "```"])]),
    ...noteSections(s),
    "",
    nc.files?.length ? "_Script'i flowloop çalıştırmadı; sadece repoya ekledi._" : "_Bu adımları flowloop yapmadı; branch, commit ve PR yok._",
    "",
    "---",
    ...provenance(s),
  ].join("\n");
}

/** Kod değişikliği gerektirmeyen işi bitirir: özet dosyası, Jira yorumu ve ekrana elle yapılacaklar */
export async function deliverNoCode(
  s: RunSummary,
  nc: NoCode,
  o: { root: string; title: string; plan: string; planFile?: string; summaryFile: string; jira?: string; jiraBase: string; comment: boolean; personal?: boolean; jiraOpts?: RunOptions["jira"]; log: Logger },
): Promise<void> {
  s.noCode = nc;
  s.mainChanged = !!nc.files?.length;
  s.assumptions = [
    ...extractAssumptions(o.plan),
    ...(s.questions ?? []).filter((q) => q.assumed).map((q) => `${q.id} cevaplanmadı (${q.text.replace(/\s*\n\s*/g, " ")}) → ${q.assumed}`),
  ];
  const body = buildNoCodeComment(s);
  fs.writeFileSync(o.summaryFile, body);
  o.log.ok(`Kod değişikliği gerekmiyor; developer çalıştırılmadı.${nc.reason ? ` ${nc.reason}` : ""}`);
  if (nc.manual.length) o.log.info("Elle yapılacaklar:\n" + nc.manual.map((t) => `  [ ] ${t.replace(/\n/g, "\n      ")}`).join("\n"));
  else o.log.warn("Plan elle yapılacak bir adım yazmadı; planı kontrol et.");
  if (nc.scripts?.some((x) => x.sameAsTask === false)) o.log.warn("Plandaki script görevdeki (ör. Jira yorumundaki) script ile aynı değil; çalıştırmadan önce karşılaştır.");
  handoff(s, o.log, { root: o.root, title: o.title, repos: [], noCode: nc, planFile: o.planFile });
  if (!o.jira || !o.comment || !o.jiraBase) return;
  try {
    s.jiraCommentUrl = await postComment(o.jira, o.jiraBase, body, { ...o.jiraOpts, personal: o.personal });
    o.log.ok(`Jira'ya yorum eklendi: ${o.jira}`);
  } catch (e) {
    const w = `Jira yorumu eklenemedi: ${(e as Error).message}`;
    s.warnings.push(w);
    o.log.warn(w);
  }
}

/** Elle yapılacak olarak ayrılan inceleme maddeleri */
function manualItems(s: RunSummary): string[] {
  const triaged = (s.triage ?? []).filter((t) => t.choice === "manual").map((t) => `${t.text}${t.note ? ` (not: ${t.note})` : ""}`);
  const seen = new Set((s.triage ?? []).map((t) => attentionKey(t.text)));
  return [...triaged, ...(s.attention ?? []).filter((a) => a.tag === "manual" && !seen.has(attentionKey(a.text))).map((a) => a.text)];
}

/**
 * Kod gerektirmeyen işin script'lerini repoya ekler: dosyaya yazar, kullanıcıya gösterir, onaylanırsa tek commit atar.
 * Onaylayacak kimse yoksa ya da onaylanmazsa repo değişmez (script'ler devir paketinde kalır). Yorum verilirse onu döner.
 */
async function commitScripts(nc: NoCode, c: { cfg: ReturnType<typeof loadConfig>; root: string; wt: string; baseSha: string; X: string[]; name: string; jira: string; round: number; summary: RunSummary; review?: RunOptions["reviewChanges"]; assumptions: string[]; log: Logger }): Promise<string | undefined> {
  const { cfg, wt, baseSha, X, log, summary } = c;
  if (!nc.scripts?.length || !cfg.scriptDir) return undefined;
  if (!c.review) return void log.info("Script'ler repoya eklenmedi (onaylayacak kimse yok); devir paketinde.");
  if (nc.scripts.some((s) => redact(s.body) !== s.body)) return void log.warn("Script'te gizli bilgiye benzeyen bir değer var; repoya eklenmedi, devir paketinde.");
  const dir = cfg.scriptDir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const files = nc.scripts.map((s, i) => ({ rel: `${dir}/${c.name}${i ? `_${i + 1}` : ""}.${scriptExt(s)}`, body: s.body.trimEnd() + "\n" }));
  const may = picomatch(cfg.paths.edit, { dot: true });
  const deny = cfg.paths.readDeny.length ? picomatch(cfg.paths.readDeny, { dot: true }) : () => false;
  const bad = files.find((f) => !may(f.rel) || deny(f.rel));
  if (bad) return void log.warn(`${bad.rel} paths.edit dışında; script repoya eklenmedi, devir paketinde.`);
  const undo = () => {
    git(["reset", "-q", "--hard", baseSha], wt);
    for (const f of files) if (git(["ls-files", "--error-unmatch", "--", f.rel], wt).code !== 0) fs.rmSync(path.join(wt, f.rel), { force: true });
  };
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(wt, f.rel)), { recursive: true });
    fs.writeFileSync(path.join(wt, f.rel), f.body);
  }
  const rels = files.map((f) => f.rel);
  if (!diffAgainst(wt, baseSha, X).trim()) return void log.info(`Script'ler repoda zaten var: ${rels.join(", ")}`);
  const origin = nc.scripts.every((s) => s.sameAsTask) ? "Görevdeki script ile birebir aynı." : nc.scripts.some((s) => s.sameAsTask === false) ? "Görevdeki script'ten FARKLI; satır satır karşılaştır." : "Script'i analist yazdı.";
  const d = await c.review({
    round: c.round, diffStat: diffAgainst(wt, baseSha, X, { stat: true }), diff: () => diffAgainst(wt, baseSha, X, { color: true }),
    reviewerNote: `Bu iş kod gerektirmiyor; elle çalıştırılacak script repoya eklenecek. ${origin} Reviewer incelemedi ve hiçbir yerde çalıştırılmadı.`,
    attention: [], assumptions: c.assumptions, worktree: wt, canRevise: true,
  });
  if (d.action !== "approve") {
    undo();
    if (d.action === "revise" && d.comment.trim()) return d.comment.trim();
    log.info("Script'ler repoya eklenmedi; devir paketinde.");
    return undefined;
  }
  ensureHookHelpers(c.root, wt);
  const trailer = coAuthor(summary.backends?.committer ?? summary.backend);
  const msg = ["chore(db): elle çalıştırılacak script eklendi", "", ...rels.map((r) => `- ${r}`), ...(c.jira ? ["", `Jira: ${c.jira}`] : []), ...(trailer ? ["", trailer] : [])].join("\n");
  const steps = [git(["add", "--", ...rels], wt), git(["commit", "-q", "-m", msg], wt)];
  const failed = steps.find((s) => s.code !== 0);
  const chk = !failed && cfg.commands.commitCheck ? runConfigured(cfg.commands.commitCheck.replace(/\{\{base\}\}/g, baseSha), wt) : undefined;
  const same = !failed && files.every((f) => git(["show", `HEAD:${f.rel}`], wt).stdout.replace(/\r/g, "").trim() === f.body.replace(/\r/g, "").trim());
  if (failed || (chk && chk.code !== 0) || !same) {
    const why = failed ? failed.stderr.trim() : !same ? "commit hook'u script'i değiştirdi" : `commit kontrolü: ${(chk!.stdout + chk!.stderr).trim()}`;
    undo();
    const w = `Script repoya commit'lenemedi (${why.split("\n").slice(-2).join(" / ")}); devir paketinde.`;
    summary.warnings.push(w);
    return void log.warn(w);
  }
  nc.files = rels;
  summary.userApproved = true;
  summary.commits = gitOk(["log", "--format=%h %s", `${baseSha}..HEAD`], wt).split("\n").filter(Boolean);
  log.ok(`Script repoya eklendi: ${rels.join(", ")}`);
  return undefined;
}

/** Ana branch'i origin'e gönderir; sonucu ve uyarıyı özete yazar */
function pushMain(root: string, branch: string, baseBranch: string, s: RunSummary, log: Logger): void {
  const links = remoteLinks(root);
  const p = git(["push", "-u", "origin", `refs/heads/${branch}:refs/heads/${branch}`], root);
  if (p.code === 0) {
    s.pushed = true;
    s.branchUrl = links?.branch(branch);
    s.prUrl = links?.pr(branch, baseBranch);
    log.ok(`Push edildi: origin/${branch}`);
    return;
  }
  const w = `Push başarısız: ${p.stderr.trim().split("\n").slice(-2).join(" / ")}`;
  s.warnings.push(w);
  log.warn(w);
}

/** Devir paketini yazar; yazılamazsa işin sonucunu etkilemez */
function handoff(s: RunSummary, log: Logger, h: Pick<HandoffInput, "root" | "title" | "repos"> & Partial<HandoffInput>): void {
  const last = s.checks.at(-1) ?? [];
  const verdict = s.phases.filter((p) => p.role === "reviewer" && p.verdict).at(-1)?.verdict;
  try {
    s.handoff = writeHandoff({
      id: s.id, jiraKey: s.jiraKey, branch: s.branch, manual: manualItems(s),
      state: [...last.map((c) => `${c.repo ? `[${c.repo}] ` : ""}${c.name}: ${c.status === "ok" ? "geçti" : c.status === "fail" ? "KIRMIZI" : "atlandı"} — ${c.summary}`), ...(verdict ? [`reviewer: ${verdict}`] : [])],
      ...h,
    });
    log.ok(`Devir paketi: ${s.handoff}`);
  } catch (e) {
    log.warn(`Devir paketi yazılamadı: ${(e as Error).message}`);
  }
}

/** İş durdu (developer en az bir kez çalıştı): o ana kadarki her şey devredilebilir hâle getirilir. Hata mesajına eklenecek satırı döner. */
function handoffOnFail(s: RunSummary, log: Logger, reason: string, h: { root: string; wt: string; baseSha: string; X: string[]; related: RelatedRepo[]; taskFile: string; planFile: string; summaryFile: string }): string {
  s.handoff = undefined;
  handoff(s, log, {
    root: h.root, title: taskTitle(h.taskFile, s.id), reason, resumable: true, planFile: h.planFile, summaryFile: h.summaryFile,
    repos: [{ name: path.basename(h.root), wt: h.wt, baseSha: h.baseSha, exclude: h.X }, ...relatedForHandoff(h.related)],
  });
  return s.handoff ? `\n  Elle devam etmek ya da devretmek için: ${s.handoff}` : "";
}

const relatedForHandoff = (related: RelatedRepo[]) => related.filter((r) => r.editable && r.hasChanges() && r.s.baseSha).map((r) => ({ name: r.name, wt: r.s.wt, baseSha: r.s.baseSha!, exclude: r.s.linkDirs }));

function taskTitle(taskFile: string, fallback: string): string {
  const l = fs.existsSync(taskFile) ? readText(taskFile).split("\n").find((x) => x.startsWith("# ")) : undefined;
  return l ? l.replace(/^#\s+(Görev:\s*)?/i, "").trim() : fallback;
}

/** Derlemenin değiştirdiği, bu işle ilgisi olmayan dosyaları geri alır (bkz. buildArtifacts) */
export function dropBuildArtifacts(wt: string, baseWt: string, X: string[], log?: Logger): string[] {
  const files = buildArtifacts(wt, baseWt, X);
  for (const f of files) {
    if (git(["ls-files", "--error-unmatch", "--", f], wt).code === 0) git(["checkout", "HEAD", "--", f], wt);
    else fs.rmSync(path.join(wt, f), { force: true });
  }
  if (files.length) log?.info(`  Derlemenin ürettiği ${files.length} dosya geri alındı (bu işle ilgisi yok): ${files.slice(0, 5).join(", ")}${files.length > 5 ? " …" : ""}`);
  return files;
}

/** Yorumun altına: kim başlattı, hangi araç ve hangi modellerle yapıldı */
export function provenance(s: RunSummary): string[] {
  const byRole = new Map<string, Set<string>>();
  for (const p of s.phases) {
    if (!p.models?.length) continue;
    const set = byRole.get(p.role) ?? new Set<string>();
    p.models.forEach((m) => set.add(m));
    byRole.set(p.role, set);
  }
  const roles = ["analist", "developer", "reviewer", "committer"]
    .filter((r) => byRole.has(r))
    .map((r) => `${r}: ${[...byRole.get(r)!].join(" + ")}`);
  const versions = toolVersions();
  return [
    preparedBy(s, versions),
    `- *Modeller:* ${roles.length ? roles.join(" · ") : "bilinmiyor"}`,
    s.initiator ? `- *Başlatan:* ${s.initiator}` : "",
    s.noCode ? "- *Akış:* analist (kod değişikliği gerekmedi)" : `- *Akış:* analist → developer ⇄ reviewer (${s.iterations} tur) → committer`,
    s.noCode ? "" : "_Merge öncesi insan incelemesi (PR) gereklidir._",
  ].filter(Boolean);
}

let cachedVersions: { flowloop: string; sdk: string } | undefined;
export function toolVersions(): { flowloop: string; sdk: string } {
  if (cachedVersions) return cachedVersions;
  const read = (f: string) => {
    try {
      return JSON.parse(readText(f)).version as string;
    } catch {
      return "?";
    }
  };
  cachedVersions = {
    flowloop: read(path.join(PACKAGE_ROOT, "package.json")),
    sdk: read(path.join(PACKAGE_ROOT, "node_modules", "@anthropic-ai", "claude-agent-sdk", "package.json")),
  };
  return cachedVersions;
}

export class FlowloopError extends Error {}

export interface RunOptions {
  root: string;
  taskFile: string;
  planApproval?: boolean;
  dryRun?: boolean;
  agent: AgentRunner;
  /** Ajanları çalıştıran araç (Jira imzası ve rapor için) */
  backend?: Backend;
  /** Rol başına araç (ör. reviewer Codex); yoksa hepsi `backend` */
  backends?: Partial<Record<RoleName, Backend>>;
  log: Logger;
  confirm?: (question: string) => Promise<boolean>;
  /**
   * Plan onayı: onayla / yorum yaz (analist planı yorumla günceller) / iptal.
   * Yoksa confirm ile evet-hayır sorulur. reused=true ise plan önceki bir çalıştırmadan gelmiştir
   * ve "baştan analiz" seçeneği de sunulabilir.
   */
  reviewPlan?: (plan: string, ctx: { round: number; reused: boolean }) => Promise<PlanDecision>;
  /**
   * İş bitince (reviewer PASS, commit'ten ÖNCE) kullanıcıya sorulur: onayla / değişiklik iste / iptal.
   * Verilmezse onay beklenmeden commit'e geçilir (etkileşimsiz kullanım).
   */
  reviewChanges?: (info: ChangeReviewInfo) => Promise<ChangeDecision>;
  /**
   * Commit onayından ÖNCE inceleme maddeleri (reviewer notları, riskler, doğrulanamayanlar) kullanıcıyla tek tek
   * gözden geçirilir: bu işte düzelt (developer'a gider) / elle yapacağım / ayrı iş / geç. Verilmezse maddeler
   * olduğu gibi Jira yorumuna "İncelenmesi önerilenler" olarak yazılır.
   */
  triage?: TriageFn;
  /**
   * Bir rolün bütçesi dolduğunda sorulur; dönen tutar (USD) kadar ek bütçeyle ajan kaldığı yerden
   * devam eder. 0 = durdur. Verilmezse bütçe dolunca çalıştırma durur.
   */
  extendBudget?: (b: BudgetRequest) => Promise<number>;
  /**
   * Developer kapsam dışı bir değişiklik talep ettiğinde sorulur: tavan içinde genişlet / genişletmeden
   * devam et / durdur. Verilmezse çalıştırma durur (yetki ajan isteğiyle asla kendiliğinden açılmaz).
   */
  reviewScope?: (info: ScopeReviewInfo) => Promise<ScopeDecision>;
  /**
   * Analist planına açık soru yazdığında sorulur: cevapla / varsayılanlarla devam / Jira'ya yaz ve dur / iptal.
   * Verilmezse flowloop.yaml → questions ayarına göre davranılır (ask: durur, jira: Jira'ya yazar ve durur, assume: devam).
   */
  answerQuestions?: AskQuestions;
  /**
   * Toplu çalışma: görevler aynı branch'te sırayla yapılır. Branch varsa yenisi açılmaz; iş önceki
   * görevlerin commit'lerinin üzerinden başlar ve "sadece yeni hatalar" o noktaya göre sayılır.
   */
  batch?: BatchRef;
  /** flowloop.yaml → questions ayarını bu çalıştırma için ezer (--questions) */
  questionsMode?: QuestionsMode;
  /** Bu çalıştırmaya eklenen ilgili repolar (sohbet arayüzünde seçilen diğer projeler) */
  extraRelated?: ExtraRelated[];
  /** Çalıştırma klasörü açılınca kimliği bildirilir (sohbet arayüzü yarım kalan işi bununla sürdürür) */
  onRunStarted?: (id: string) => void;
  /**
   * Workspace'te analiz edilip onaylanmış plan: analist, açık sorular ve plan onayı bu çalıştırmada tekrar edilmez.
   * Plandaki dosya yolları repo adıyla başlar ("<repo>/src/a.ts").
   */
  presetPlan?: { plan: string; reviewed: boolean; feedback?: { round: number; comment: string }[]; questions?: QuestionRecord[]; answers?: string; workspace?: { dir: string; runId: string } };
  now?: () => Date;
  /** Testlerde kontrol komutlarını taklit etmek için */
  checkRunner?: CheckRunner;
  /** Testlerde fetch'i kapatmak için */
  noFetch?: boolean;
  /** Testlerde ~/.claude ve ~/.claude.json yerine */
  home?: string;
  /** Push'u kapat (testler / --no-push) */
  noPush?: boolean;
  /** Testlerde Jira'yı taklit etmek için */
  jira?: { fetchFn?: (url: string, init: any) => Promise<any>; email?: string; token?: string };
}

interface PhaseCost {
  phase: string;
  role: RoleName | "kontroller";
  iteration?: number;
  costUsd: number;
  sessionId?: string;
  verdict?: string;
  models?: string[];
}

/** İnceleme maddeleri için kullanıcının seçimi: bu işte düzelt / elle yapacağım / ayrı iş / geç */
export type TriageChoice = "fix" | "manual" | "followup" | "skip";
export interface TriageEntry {
  text: string;
  from: string;
  kind: string;
  tag?: AttentionTag;
  choice: TriageChoice;
  /** "düzelt" ya da karar maddelerinde kullanıcının notu */
  note?: string;
}
export type TriageFn = (items: AttentionItem[]) => Promise<{ choice: TriageChoice; note?: string }[]>;

/** İş bittikten sonra (reviewer PASS) kullanıcının kararı */
export type ChangeDecision = { action: "approve" } | { action: "revise"; comment: string } | { action: "cancel" };
export interface ChangeReviewInfo {
  round: number;
  /** git diff --stat */
  diffStat: string;
  /** Farkın tamamı (renkli) */
  diff: () => string;
  /** Reviewer'ın son değerlendirmesi */
  reviewerNote: string;
  /** İnsanın bakması önerilenler (reviewer notları, developer'ın riskleri ve doğrulayamadıkları) */
  attention: AttentionItem[];
  /** Plandaki varsayımlar ve cevaplanmadan geçilen sorular */
  assumptions: string[];
  /** İnceleme maddeleri için verilen kararlar (triyaj yapıldıysa) */
  triage?: TriageEntry[];
  worktree: string;
  /** false ise sadece onay/iptal sunulur (ör. resume'da) */
  canRevise: boolean;
}

/** Developer'ın kapsam talebi karşısında kullanıcının kararı */
export type ScopeDecision = { action: "expand"; repos: string[] } | { action: "continue" } | { action: "cancel" };
export interface ScopeReviewInfo {
  turn: number;
  request: string;
  /** flowloop.yaml'ın izin verdiği ama bu görevde kapalı olan repolar */
  expandable: string[];
}

/** Bir çalıştırmada reviewer en fazla kaç kez kullanıcı kararı isteyebilir */
export const MAX_DECISION_ROUNDS = 3;

/**
 * Reviewer'ın "Karar gerekli" maddelerini kullanıcıya sorar. Kararların metnini döner; soracak kimse yoksa
 * ya da kullanıcı durdurursa undefined (çağıran durur; ajanlar ürün kararı vermez).
 */
async function askDecisions(items: OpenQuestion[], ask: AskQuestions | undefined, records: QuestionRecord[], round: number, log: Logger): Promise<string | undefined> {
  log.warn(`Reviewer ${items.length} konuda senin kararını istiyor (görev, plan, cevaplar ya da referanslar çelişiyor):`);
  log.info(qMarkdown(items).replace(/Cevap gelmezse:/g, "Önerisi:").split("\n").map((l) => "  " + l).join("\n"));
  if (!ask) return undefined;
  const d = await ask(items, { round, canPostToJira: false, kind: "decisions" });
  if (d.action !== "answer" && d.action !== "assume") return undefined;
  return items
    .map((q) => {
      const a = d.action === "answer" ? (d.answers[q.id] ?? "").trim() : "";
      records.push({ round, id: q.id, text: q.text, answer: a || undefined, assumed: a ? undefined : q.fallback ?? "(karar verilmedi)" });
      const final = a || (q.fallback ? `reviewer'ın önerisi kabul edildi — ${q.fallback}` : "(karar verilmedi; mevcut hâli koru)");
      return `- ${q.id}: ${q.text.replace(/\s*\n\s*/g, " ")}\n  Karar: ${final.replace(/\n/g, "\n  ")}`;
    })
    .join("\n");
}

/** Kararlardan sonra developer'a gidecek geri bildirim (Karar gerekli bölümü çıkarılmış reviewer notlarıyla) */
function decisionFeedback(block: string, reviewerFeedback: string): string {
  const rest = removeSection(reviewerFeedback, DECISIONS_SECTION);
  return (
    `KULLANICI KARARLARI (bağlayıcı; bu konularda reviewer'ın ya da senin tercihin değil, bunlar geçerli):\n${block}\n\n` +
    `Kodu ve testleri bu kararlara göre uyumla; kararla çelişen önceki değişiklikleri geri al.` +
    (rest ? `\n\nReviewer'ın diğer notları:\n${rest}` : "")
  );
}

/**
 * İnceleme maddelerini kullanıcıyla gözden geçirir (daha önce bakılanlar ve "bilgi" maddeleri sorulmaz).
 * "Bu işte düzelt" seçilenler varsa developer'a gidecek değişiklik isteğini döner.
 */
export async function triageAttention(s: RunSummary, triage: TriageFn | undefined): Promise<string | undefined> {
  if (!triage) return undefined;
  const done = new Set((s.triage ?? []).map((t) => attentionKey(t.text)));
  const pending = (s.attention ?? []).filter((a) => a.tag !== "info" && !done.has(attentionKey(a.text)));
  if (!pending.length) return undefined;
  const answers = await triage(pending);
  const entries: TriageEntry[] = pending.map((a, i) => ({ text: a.text, from: a.from, kind: a.kind, tag: a.tag, choice: answers[i]?.choice ?? "skip", note: answers[i]?.note?.trim() || undefined }));
  s.triage = [...(s.triage ?? []), ...entries];
  const fixes = entries.filter((e) => e.choice === "fix");
  if (!fixes.length) return undefined;
  return (
    "İNCELEME SONRASI KULLANICININ BU İŞTE DÜZELTİLMESİNİ İSTEDİĞİ MADDELER:\n" +
    fixes.map((f) => `- ${f.text.replace(/\s*\n\s*/g, " ")}${f.note ? `\n  Kullanıcının notu: ${f.note.replace(/\n/g, "\n  ")}` : ""}`).join("\n")
  );
}

/** Kullanım limiti dolunca: iş kaybolmadı, nasıl devam edileceği */
/** Claude/Cursor girişi düşmüşse ne yapılacağı (hata metninden) */
export function authHint(error: string | undefined): string {
  if (!error || !/authenticat|oauth|401|invalid api key|not logged in|login/i.test(error)) return "";
  return (
    "\n  Claude girişi geçersiz ya da süresi dolmuş. Yenile: terminalde `claude` → `/login` (ya da `flowloop setup --force`)." +
    "\n  Sonra komutu tekrar çalıştır."
  );
}

/** Commit'teki ortak yazar satırı: commit'i hazırlayan rolün aracı (Codex'in yerleşik bir satırı yok) */
function coAuthor(b: string | undefined): string {
  return b === "cursor" ? CURSOR_CO_AUTHOR : b === "codex" ? "" : "Co-Authored-By: Claude <noreply@anthropic.com>";
}

/** Jira imzası: hangi araç(lar)la hazırlandı */
function preparedBy(s: Pick<RunSummary, "backend" | "backends">, v: { flowloop: string; sdk: string }): string {
  const used = [...new Set(s.backends ? Object.values(s.backends) : [s.backend ?? "claude"])];
  const name = { claude: "Claude", cursor: "Cursor", codex: "Codex" } as const;
  const tool = { claude: `Claude Agent SDK ${v.sdk}`, cursor: "Cursor CLI", codex: "Codex CLI" } as const;
  return `🤖 *${used.map((b) => name[b]).join(" + ")} ile hazırlandı* — flowloop ${v.flowloop} (${used.map((b) => tool[b]).join(", ")})`;
}

/** Rapordaki maliyet: Cursor ve Codex dolar bildirmez; karışık çalıştırmada dolar sadece Claude rollerinindir */
export function costText(s: Pick<RunSummary, "backend" | "backends" | "totalCostUsd">): string {
  const used = new Set(s.backends ? Object.values(s.backends) : [s.backend ?? "claude"]);
  if (!used.has("claude")) return used.size === 1 && used.has("cursor") ? "Cursor aboneliği (maliyet bildirilmez)" : `${[...used].map((b) => (b === "cursor" ? "Cursor" : "Codex")).join(" + ")} (dolar maliyeti bildirilmez)`;
  return `$${s.totalCostUsd.toFixed(2)}${used.size > 1 ? " (sadece Claude rolleri)" : ""}`;
}

export function limitFailMessage(limit: string, id: string, backend?: string): string {
  return (
    `${backend === "cursor" ? "Cursor" : backend === "codex" ? "Codex" : "Claude"} kullanım limiti doldu: ${limit}\n` +
    `  İş kaybolmadı; çalışma kopyası ve kayıtlar duruyor. Limit sıfırlanınca kaldığı yerden devam et: flowloop resume ${id}\n` +
    `  Beklemeden başka bir araçla devam etmek için: flowloop resume ${id} --agent ${backend === "claude" || !backend ? "cursor" : "claude"}`
  );
}

/** Önceki reviewer raporu (bir sonraki incelemeye bağlam): çok uzunsa sonu korunur */
function clipReport(t: string, max = 8000): string {
  return t.length > max ? "…\n" + t.slice(-max) : t;
}

/** Bir çalıştırmada en fazla kaç kapsam talebi değerlendirilir */
export const MAX_SCOPE_REQUESTS = 3;

export type PlanDecision = { action: "approve" } | { action: "revise"; comment: string } | { action: "cancel" } | { action: "restart" };

/** Testler kaç turda kırmızı kalırsa iş durmak yerine uyarıyla kullanıcı onayına gider */
export const RED_TEST_ROUNDS = 2;
/** Aynı kontrol hatası (bu işin dosyalarını anmayan) iki turda birebir tekrar ederse üçüncü tur harcanmaz */
const stuckMessage = (results: CheckResult[], id: string) =>
  `Aynı hata iki turda birebir tekrar etti ve çıktısı bu işte değişen dosyaları anmıyor: developer bunu kodla düzeltemiyor gibi görünüyor (ayar ya da ortam sorunu olabilir). Üçüncü tur harcanmadı.\n${failureDigest(results)}\n  Komutu ya da ortamı düzeltip devam etmek için: flowloop resume ${id}`;

/** Kırmızı testler onay ekranında ve Jira yorumunda madde olarak görünür */
const redTestItems = (s: RunSummary): AttentionItem[] =>
  s.redTests ? [{ from: "reviewer", kind: "skipped", text: `Testler kırmızı, iş bu hâliyle onayına geldi: ${s.redTests}` }] : [];

/** Plan onayında: onaylanırsa developer çalışmayacak */
export const NO_CODE_NOTICE = "Plana göre bu iş kod değişikliği gerektirmiyor. Onaylarsan developer çalışmaz; varsa script repoya eklenmek üzere sana gösterilir, iş elle yapılacaklar listesiyle biter. Kod gerekiyorsa yorum yaz.";

/** Plan turunda en fazla kaç kez yorumla yenileme yapılır */
export const MAX_PLAN_ROUNDS = 5;

/** Toplu çalışmanın bir görevi */
export interface BatchRef {
  id: string;
  /** 1'den başlar */
  index: number;
  total: number;
  keys: string[];
  branch: string;
  /** Görev metnine eklenen bağlam: toplu plan, cevaplar, tamamlanan görevler */
  context?: string;
  /** Bu görev başladığında branch zaten vardı (önceki görevlerin commit'leri) */
  continued?: boolean;
}

export interface RunSummary {
  status: "success" | "failed" | "dry-run";
  id: string;
  /** Görevin kimliği (Jira anahtarı ya da görev adı): aynı görevin önceki planını bulmak için */
  taskKey?: string;
  /** Plan onayında verilen yorumlar */
  planFeedback?: { round: number; comment: string }[];
  /** Plan önceki bir çalıştırmadan alındıysa onun kimliği */
  planFrom?: string;
  /** İş bittikten sonra kullanıcının istediği değişiklikler */
  changeRequests?: { round: number; comment: string }[];
  /** Kullanıcı değişiklikleri inceleyip onayladı mı (reviewChanges kullanıldıysa) */
  userApproved?: boolean;
  /** Bağımlı repolar (related) */
  related?: RelatedSummary[];
  /** Ana repoda değişiklik var mı (sadece ilgili repoda değişiklik olabilir) */
  mainChanged?: boolean;
  /** Devir paketi (DEVIR.md): iş yarıda kaldıysa ya da elle yapılacak adım varsa */
  handoff?: string;
  /** Testler kırmızıyken onaya gelen iş: hangi testler (yeşile dönünce silinir) */
  redTests?: string;
  /** İş kod değişikliği gerektirmiyor (plan böyle diyor): developer çalışmadı, adımlar elle yapılacak */
  noCode?: NoCode;
  backend?: Backend;
  /** Rol başına araç (karışıksa) */
  backends?: Partial<Record<RoleName, Backend>>;
  baseBranch?: string;
  baseRef?: string;
  branch?: string;
  worktree?: string;
  runDir?: string;
  baseSha?: string;
  projectDocs: string[];
  commits: string[];
  totalCostUsd: number;
  iterations: number;
  phases: PhaseCost[];
  checks: CheckResult[][];
  denials: Denial[];
  error?: string;
  jiraKey?: string;
  pushed?: boolean;
  branchUrl?: string;
  prUrl?: string;
  jiraCommentUrl?: string;
  warnings: string[];
  /** Reviewer'ın son FAIL geri bildirimi (resume developer'la buradan devam eder) */
  lastReviewFeedback?: string;
  /** Reviewer'ın son PASS raporu (içerik sonradan değişirse yeniden inceleme sadece farka bakar) */
  lastPassReport?: string;
  /** Reviewer'ın istediği ve kullanıcının verdiği kararlar */
  decisions?: QuestionRecord[];
  /** İnceleme maddeleri için kullanıcının seçimleri */
  triage?: TriageEntry[];
  /** Reviewer'ın onayladığı içeriğin tree hash'i (resume için) */
  approvedTree?: string;
  /** İşi başlatan kişi (git user.name / user.email) */
  initiator?: string;
  /** Bu görevde geçerli repo kapsamı (plandan ya da flowloop.yaml'dan) */
  scope?: { fromPlan: boolean; edit: Record<string, string[]> };
  /** Developer'ın kapsam dışı talepleri ve verilen kararlar */
  scopeRequests?: ScopeRequest[];
  /** Analistin açık soruları ve verilen cevaplar (assumed: cevapsız geçildi, varsayılan) */
  questions?: QuestionRecord[];
  /** Sorular Jira'ya yazıldıysa yorumun bağlantısı */
  questionsUrl?: string;
  /** Plandaki varsayımlar + cevaplanmadan geçilen sorular (Jira yorumunda listelenir) */
  assumptions?: string[];
  /** İnsanın bakması önerilenler */
  attention?: AttentionItem[];
  /** Döngünün sonundaki dil bazlı kod incelemesi */
  review?: ReviewRecord;
  /** Workspace çalıştırması ise: workspace klasörü ve oradaki kaydın kimliği */
  workspace?: { dir: string; runId: string };
  /** Plan kullanıcıya onaya sunuldu mu; baştan analiz sayısı; analistin kırılımı kendiliğinden düzeltme sayısı */
  planReviewed?: boolean;
  planRestarts?: number;
  breakdownFixes?: number;
  /** Değişiklikler commit'ten önce kullanıcıya sunuldu mu */
  changesReviewed?: boolean;
  /** Aşama başarısı ve rework (geçmişe yazılırken hesaplanır) */
  quality?: RunQuality;
  /** İş kırılımı: görevler sırayla geliştirilir, her biri ayrı commit olur */
  breakdown?: { tasks: BreakdownState[]; points: number };
  /** Toplu çalışmanın parçasıysa */
  batch?: BatchRef;
  /** Görev metninin özeti: görev değiştiyse (ör. Jira'dan cevaplarla yeniden çekildi) eski plan kullanılmaz */
  taskHash?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Adım adım süreler (ajan, kontrol, hazırlık, kullanıcı bekleme, teslim) */
  timings?: TimingEntry[];
  /** Toplam süre (ms); sürdürmelerde eklenerek */
  durationMs?: number;
}

/**
 * Ajanın çağırdığı kontrol araçları (run_tests, typecheck, lint): flowloop'un her turdan sonra çalıştırdığı
 * kontrollerin aynısı, değişen dosyaların o anki hâline göre. Cursor'da yok (araçlar MCP ile verilir).
 */
function makeCheckTools(sw: Stopwatch, checks: ScopedChecks, changed: () => string[], atBase: (f: string[]) => string[], cfg: ReturnType<typeof loadConfig>, clean: () => void = () => {}): CheckTools {
  const personal = cfg.redact.personal;
  const out = (r: CheckResult) => (clean(), renderReport([r], { personal })) + (r.status === "ok" ? "" : "\n(Bu sonuç flowloop'un tur sonundaki kontrolüyle aynıdır.)");
  return {
    tests: () => out(sw.time("testler (ajan)", "check", () => checks.tests(changed(), atBase(changed())))),
    typecheck: cfg.commands.typecheck ? () => out(sw.time("tip kontrolü (ajan)", "check", () => checks.typecheck(changed()))) : undefined,
    lint: cfg.commands.lint ? () => out(sw.time("lint (ajan)", "check", () => checks.lint(changed(), atBase(changed())))) : undefined,
  };
}

/** Ajana kalan sınırlarını söyler: bütçe ve tur (ajan keşfini buna göre ayarlar) */
export function limitsNote(role: RoleName, budgetUsd: number, iteration: number | undefined, maxIterations: number, backend?: string): string {
  const lines = [
    backend === "cursor" || backend === "codex"
      ? undefined
      : `- Bu çalışma için bütçen: $${budgetUsd.toFixed(2)}. Dolarsa durursun ve iş yarım kalır: gereksiz keşiften kaçın, ihtiyacın olanı oku.`,
    (role === "developer" || role === "reviewer") && iteration
      ? `- Tur ${Math.min(iteration, maxIterations)}/${maxIterations}.${iteration >= maxIterations ? " Son tur: bu turda onaylanmazsa çalıştırma durur." : ""}`
      : undefined,
  ].filter(Boolean);
  return lines.length ? `\n\n## Sınırların\n${lines.join("\n")}` : "";
}

/** Test, tip ve lint kontrolleri; her biri ayrı ölçülür */
function timedChecks(sw: Stopwatch, iteration: number | undefined, checks: ScopedChecks, after: string[], base: string[]): CheckResult[] {
  return [
    sw.time("testler", "check", () => checks.tests(after, base), { iteration }),
    sw.time("tip kontrolü", "check", () => checks.typecheck(after), { iteration }),
    sw.time("lint", "check", () => checks.lint(after, base), { iteration }),
  ];
}

/**
 * Ajan çalışmasını ölçer. Reviewer'ın mutasyon test koşuları ajan süresinden ayrılıp "mutasyon testleri"
 * olarak yazılır (kontrol süresidir, model süresi değil).
 */
async function timedAgent<T>(sw: Stopwatch, role: string, iteration: number | undefined, mutant: MutantSandbox | undefined, fn: () => Promise<T>): Promise<T> {
  const since = Date.now();
  const res = await sw.timeAsync(role, "agent", fn, { iteration });
  if (role === "reviewer" && mutant) {
    const m = readMutantRuns(mutantRunsFile(mutant.dir), since);
    if (m.runs) sw.carve(sw.entries.length - 1, { step: "mutasyon testleri", kind: "check", ms: m.ms, iteration, note: `${m.runs} test koşusu` });
  }
  return res;
}

/** Kullanıcıya soru soran geri çağırmalar: bekleme süresi "senin cevabın" olarak ölçülür */
function timedOptions<T extends RunOptions>(o: T, sw: Stopwatch): T {
  return {
    ...o,
    confirm: sw.human("onay", o.confirm),
    reviewPlan: sw.human("plan onayı", o.reviewPlan),
    reviewChanges: sw.human("değişiklik onayı", o.reviewChanges),
    triage: sw.human("inceleme maddeleri", o.triage),
    extendBudget: sw.human("ek bütçe", o.extendBudget),
    reviewScope: sw.human("kapsam talebi", o.reviewScope),
    answerQuestions: sw.human("açık sorular", o.answerQuestions),
  };
}

const HISTORY_FILE = path.join(FLOWLOOP_DIR, "history.jsonl");

/**
 * Çalıştırma bitince (başarılı ya da başarısız) özeti kalıcı geçmişe ekler. Çalışma klasörleri
 * `flowloop clean` ile silinse de `flowloop stats` bu dosyadan beslenir. Yerel olarak yok sayılır.
 */
export function appendHistory(root: string, s: RunSummary, now: Date): void {
  try {
    s.finishedAt = now.toISOString();
    s.quality = computeQuality(s);
    const { checks, ...rest } = s;
    const rec = { ...rest, checkRounds: checks.length, failedCheckRounds: checks.filter((r) => r.some((c) => c.status === "fail")).length };
    const f = path.join(root, HISTORY_FILE);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify(rec) + "\n");
    if (git(["rev-parse", "--git-dir"], root).code === 0) ensureExcluded(root, [HISTORY_FILE]);
  } catch {
    /* geçmiş yazılamadı; çalıştırmanın sonucunu etkilemez */
  }
}

const CONVENTIONAL = /^(feat|fix|test|refactor|docs|chore|perf|style|build|ci)(\([a-zA-Z0-9._/-]+\))?!?: .+/;
const PLAN_SMELLS = /git (commit|push)|sub-?skill|superpowers|subagent/i;
const LESSONS_FILE = path.join(FLOWLOOP_DIR, "lessons.md");

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/ı/g, "i").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ş/g, "s").replace(/ö/g, "o").replace(/ç/g, "c")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .split("-")
      // kelime ortasından kesme: 50 karakteri aşmayan kadar kelime
      .reduce((acc, w) => (acc && (acc + "-" + w).length > 50 ? acc : acc ? acc + "-" + w : w.slice(0, 50)), "")
      .replace(/-$/, "") || "gorev"
  );
}

/**
 * Önceki başarısız çalıştırmadan kalan, hiç commit'i olmayan branch'i ve
 * worktree'lerini temizler (kaybedilecek iş yok). Commit'i olan branch'e dokunmaz.
 */
export function cleanupStaleBranch(root: string, branch: string, baseSha: string, log: Logger): boolean {
  const tip = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], root);
  if (tip.code !== 0) return true; // yok, kullanılabilir
  if (git(["rev-list", "--count", `${baseSha}..${branch}`], root).stdout.trim() !== "0") return false;
  const list = git(["worktree", "list", "--porcelain"], root).stdout.split("\n\n");
  for (const entry of list) {
    if (!entry.includes(`branch refs/heads/${branch}`)) continue;
    const wtPath = /^worktree (.+)$/m.exec(entry)?.[1];
    if (!wtPath) continue;
    if (statusPorcelain(wtPath, ["node_modules"]).length) {
      // commit'lenmemiş iş var: silme, arşiv adıyla sakla ve ismi boşalt
      const archived = `flowloop-arsiv/${branch}-${Date.now().toString(36)}`;
      if (git(["branch", "-m", branch, archived], root).code === 0) {
        log.info(`Önceki başarısız çalıştırmanın branch'i arşivlendi: ${archived} (worktree: ${wtPath})`);
        return true;
      }
      return false;
    }
    git(["worktree", "remove", "--force", wtPath], root);
    git(["worktree", "remove", "--force", path.join(path.dirname(wtPath), "base")], root);
  }
  git(["worktree", "prune"], root);
  const del = git(["branch", "-D", branch], root);
  if (del.code === 0) log.info(`Önceki başarısız çalıştırmadan kalan boş branch temizlendi: ${branch}`);
  return del.code === 0;
}

export function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Görev dosyasından Jira anahtarı: "Jira: PROJ-1234" satırı ya da başlıktaki ilk anahtar */
export function jiraKey(task: string): string {
  const explicit = /^\s*(?:<!--\s*)?jira\s*:\s*([A-Z][A-Z0-9]+-\d+)/im.exec(task);
  if (explicit) return explicit[1];
  const title = task.split("\n").find((l) => l.startsWith("#")) ?? "";
  return /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(title)?.[1] ?? "";
}

/** Görev başlığından slug (dosya adı yerine) */
export function taskSlug(task: string, fallback: string): string {
  const title = (task.split("\n").find((l) => l.startsWith("#")) ?? "").replace(/^#+\s*/, "").replace(/^görev\s*:\s*/i, "");
  const cleaned = title.replace(/\b[A-Z][A-Z0-9]+-\d+\b/g, "").trim();
  return slugify(cleaned || fallback);
}

export function branchNameFor(pattern: string, vars: { jira: string; slug: string; date: string }): string {
  const p = !vars.jira && pattern.includes("{{jira}}") ? "flowloop/{{slug}}-{{date}}" : pattern;
  return p.replace(/\{\{jira\}\}/g, vars.jira).replace(/\{\{slug\}\}/g, vars.slug).replace(/\{\{date\}\}/g, vars.date);
}

function readLessons(root: string): string {
  const f = path.join(root, LESSONS_FILE);
  if (!fs.existsSync(f)) return "";
  const t = readText(f).trim();
  return t.length > 3000 ? "…\n" + t.slice(-3000) : t;
}

function appendLessons(root: string, task: string, lessons: string[], date: Date): void {
  if (lessons.length === 0) return;
  const f = path.join(root, LESSONS_FILE);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const head = fs.existsSync(f)
    ? ""
    : "# flowloop dersleri\n\nReviewer'ın ve otomatik kontrollerin reddettiği konular. Developer ve reviewer bu dosyayı her çalıştırmada görür. Ekiple paylaşmak için commit'leyebilirsin.\n";
  fs.appendFileSync(f, `${head}\n## ${date.toISOString().slice(0, 10)} · ${task}\n${lessons.map((l) => `- ${l}`).join("\n")}\n`);
}

function linkInto(srcRoot: string, dstRoot: string, dirs: string[]): string[] {
  const linked: string[] = [];
  for (const d of dirs) {
    const src = path.join(srcRoot, d);
    const dst = path.join(dstRoot, d);
    if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
    linkDir(fs.realpathSync.native(src), dst);
    linked.push(d);
  }
  return linked;
}

const LOCKFILES = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"];

/**
 * Worktree'ye bağlanan klasörler (ör. node_modules symlink'i) .gitignore'daki "node_modules/"
 * desenine uymaz (symlink klasör değildir) ve ajanlara "takip edilmeyen dosya" gibi görünür.
 * Bunları deponun ortak .git/info/exclude dosyasına kök-çapalı ekler ("/node_modules").
 * Ana çalışma klasöründe zaten yok sayılan klasörler olduğu için davranış değişmez.
 */
export function ensureExcluded(root: string, dirs: string[]): void {
  if (!dirs.length) return;
  const common = path.resolve(root, gitOk(["rev-parse", "--git-common-dir"], root));
  const file = path.join(common, "info", "exclude");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const current = fs.existsSync(file) ? readText(file) : "";
  const lines = new Set(current.split("\n").map((l) => l.trim()));
  const add = dirs.map((d) => `/${d.replace(/^\/+|\/+$/g, "")}`).filter((l) => !lines.has(l));
  if (!add.length) return;
  fs.appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}# flowloop: yok sayılan yollar\n${add.join("\n")}\n`);
}

/** Aynı görevin (Jira anahtarı ya da görev adı) en son yazılmış ama geliştirmeye geçmemiş planı */
export function findPreviousPlan(cfg: ReturnType<typeof loadConfig>, root: string, taskKey: string, currentId: string, taskHash?: string): { id: string; plan: string; baseSha?: string } | undefined {
  const found: { id: string; plan: string; baseSha?: string; mtime: number }[] = [];
  for (const base of workDirsFor(cfg, root)) {
    for (const id of fs.readdirSync(base)) {
      if (id === currentId) continue;
      const plan = path.join(base, id, "run", "plan.md");
      const json = path.join(base, id, "run.json");
      if (!fs.existsSync(plan) || !fs.existsSync(json)) continue;
      try {
        const s = JSON.parse(readText(json)) as RunSummary;
        const key = s.taskKey ?? s.jiraKey;
        // sadece plan aşamasında kalmış çalıştırmalar: geliştirmeye geçmiş olanın planı onaylanmış ve kullanılmıştır
        const developed = s.phases?.some((p) => p.role === "developer");
        // görev metni değiştiyse (ör. sorulara Jira'da cevap verildi, --refresh ile çekildi) eski plan geçersizdir
        const sameTask = !taskHash || !s.taskHash || s.taskHash === taskHash;
        if (key === taskKey && s.status === "failed" && !developed && sameTask && readText(plan).trim()) {
          found.push({ id, plan, baseSha: s.baseSha, mtime: fs.statSync(plan).mtimeMs });
        }
      } catch {
        /* bozuk kayıt */
      }
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime)[0];
}

/**
 * İlgili repoları ajan bağlamına ekler: yetki kökleri, prompt'taki açıklama, kurallar ve
 * committer'ın yazacağı commit mesajı dosyaları.
 */
function attachRelated(related: RelatedRepo[], policy: PolicyContext, vars: Record<string, string | boolean>, rulesFile: string | undefined, runRoot: string): void {
  policy.extraRoots = related.map((r) => ({ name: r.name, root: r.s.wt, readDeny: [...r.readDeny, ...r.s.linkDirs.flatMap((d) => [d, `${d}/**`])], aliasRoot: r.s.root }));
  vars.related = related.length
    ? "İlgili repolar (bu işin parçası olabilir):\n" + related.map((r) => r.describe()).join("\n") +
      "\nBu repolardaki dosyalar mutlak yollarıyla okunur/düzenlenir. Bu repolarda komut çalıştırma; testlerini flowloop çalıştırır."
    : "";
  const editable = related.filter((r) => r.editable);
  if (editable.length && typeof vars.editPaths === "string" && !vars.editPaths.includes("@")) {
    vars.editPaths += "; ilgili repolarda: " + editable.map((r) => `${r.name} → ${r.s.edit.join(", ")} (${r.s.wt})`).join("; ");
  }
  vars.relatedCommit = editable.length
    ? "İlgili repolar için commit'i flowloop atar; SEN sadece mesajı yazarsın. Değişiklik olan her repo için\n" +
      editable.map((r) => `- ${r.name}: \`${path.join(runRoot, `commit-msg-${r.name}.txt`)}\` (repo: \`${r.s.wt}\`, değişiklikleri \`git -C ${r.s.wt} diff\` yerine dosyaları okuyarak incele)`).join("\n") +
      "\nMesaj Conventional Commits biçiminde olmalı (ilk satır: tip(kapsam): özet). O repoda değişiklik yoksa dosyayı yazma." +
      "\nAna repoda (çalışma klasörün) hiç değişiklik yoksa orada commit ATMA."
    : "";
  // ilgili repoların kural dosyaları da ajanlara verilir
  const parts: string[] = [];
  for (const r of related) {
    const docs = r.s.git === false
      ? ["CLAUDE.md", "AGENTS.md", ".cursorrules"].filter((f) => fs.existsSync(path.join(r.s.baseWt, f)))
      : findProjectDocs(r.s.baseWt, ["CLAUDE.md", "AGENTS.md", ".cursorrules", ".cursor/rules/*.mdc"]);
    if (!docs.length) continue;
    parts.push(`# İlgili repo kuralları: ${r.name}`);
    for (const d of docs) parts.push(`## ${r.name}/${d}\n\n${readText(path.join(r.s.baseWt, d)).trim()}`);
  }
  if (parts.length && rulesFile) fs.appendFileSync(rulesFile, "\n\n---\n\n" + parts.join("\n\n"));
}

/** İlgili repolarda değişen dosyalar (reviewer ve committer'a verilir) */
function relatedChanges(related: RelatedRepo[]): string {
  const lines = related.filter((r) => r.hasChanges()).map((r) => `- ${r.name}:\n${r.changed().map((f) => `  - ${path.join(r.s.wt, f)}`).join("\n") || "  - (silinen dosyalar)"}`);
  return lines.length ? `İlgili repolarda değişen dosyalar (Read ile incele):\n${lines.join("\n")}` : "";
}

/** Ana repo + değişen ilgili repoların farkı (kullanıcı onayı için) */
function combinedDiff(wt: string, baseSha: string, X: string[], related: RelatedRepo[], stat: boolean): string {
  const main = diffAgainst(wt, baseSha, X, stat ? { stat: true } : { color: true });
  const rest = related.filter((r) => r.hasChanges()).map((r) => `\n━━ ${r.name} ━━\n${stat ? r.diffStat() : r.diff(true)}`);
  if (!rest.length) return main;
  return `━━ ana proje ━━\n${main.trim() ? main : "(değişiklik yok)\n"}${rest.join("")}`;
}

const PHASE_BUDGET: Record<string, "analist" | "gelistir" | "commit"> = { analist: "analist", gelistir: "gelistir", commit: "commit" };

/** Kullanıcı ek bütçe verdi: o aşamanın ve toplamın sınırı yükselir (sadece bu çalıştırma için) */
function raiseBudget(cfg: ReturnType<typeof loadConfig>, phase: string, extra: number): void {
  const k = PHASE_BUDGET[phase];
  if (k) cfg.budgets[k] += extra;
  cfg.budgets.total += extra;
}

/** Bütçe dolunca ne yapılacağını anlatan mesaj */
function budgetMessage(cfg: ReturnType<typeof loadConfig>, phase: string, spent: number, role?: string): string {
  const k = PHASE_BUDGET[phase] ?? "total";
  return (
    `${role ? `${role} için ayrılan` : "Toplam"} bütçe doldu (bu çalıştırmada harcanan: $${spent.toFixed(2)}, tahmini).\n` +
    `  Artırmak için .flowloop/flowloop.yaml → budgets.${k} (şu an $${cfg.budgets[k].toFixed(2)}) ve budgets.total (şu an $${cfg.budgets.total.toFixed(2)}).\n` +
    `  Etkileşimli terminalde çalıştırırsan bütçe dolduğunda flowloop ek bütçe sorar ve ajan kaldığı yerden devam eder.`
  );
}

/**
 * Kullanıcı mesajı: önce görev (Jira anahtarı + metin), sonra bu rolün bu çalıştırmadaki
 * talimatları (plan dosyası, izinli yollar, geri bildirim). Rol kuralları system prompt'tadır.
 */
export function taskMessage(taskText: string, jira: string, instructions: string): string {
  const head = `# Görev${jira ? ` ${jira}` : ""}\n\n${taskText.trim()}`;
  return `${head}\n\n---\n\n# Bu çalıştırmada senden istenen\n\n${instructions}`;
}

export async function runTask(opts: RunOptions): Promise<RunSummary> {
  const { root, log, agent } = opts;
  const now = opts.now ?? (() => new Date());
  const cfg = loadConfig(root);
  mergeRelated(cfg, root, opts.extraRelated);
  const home = opts.home ?? os.homedir();
  cfg.mcp.servers = expandServerNames(cfg.mcp.servers, root, home);
  const roles = loadRoles(root, cfg, { home, backend: opts.backend, backends: opts.backends });
  const beOf = (r: RoleName): Backend => opts.backends?.[r] ?? opts.backend ?? "claude";

  const taskPath = path.resolve(root, opts.taskFile);
  if (!fs.existsSync(taskPath)) throw new FlowloopError(`Görev dosyası yok: ${opts.taskFile}`);
  let taskText = readText(taskPath);
  const slug = taskSlug(taskText, path.basename(taskPath, path.extname(taskPath)));
  const jira = jiraKey(taskText);
  const date = stamp(now());
  // Windows: yol uzunluğu sınırı (260) yüzünden çalışma klasörü adı kısa tutulur (başlık özeti yok)
  const id = (isWindows() && jira ? `${slugify(jira)}-${date}` : `${slugify(jira || "gorev")}-${slug}-${date}`).replace(/^gorev-/, "");
  const summary: RunSummary = { status: "failed", id, projectDocs: [], commits: [], totalCostUsd: 0, iterations: 0, phases: [], checks: [], denials: [], warnings: [], jiraKey: jira || undefined, startedAt: now().toISOString() };
  const sw = new Stopwatch((summary.timings = []));
  const t0 = Date.now();
  const stampDuration = () => {
    summary.durationMs = Date.now() - t0;
  };
  opts = timedOptions(opts, sw);

  // ───────────── base branch ─────────────
  if (git(["rev-parse", "--is-inside-work-tree"], root).code !== 0) throw new FlowloopError("Bu klasör bir git deposu değil.");
  const baseBranch = cfg.baseBranch || detectBaseBranch(root);
  if (!baseBranch) throw new FlowloopError("Base branch bulunamadı (production/main/master yok). flowloop.yaml'da baseBranch belirt.");
  if (cfg.fetch && !opts.noFetch && !opts.dryRun && git(["remote"], root).stdout.includes("origin")) {
    const f = git(["fetch", "--quiet", "origin", baseBranch], root);
    if (f.code !== 0) log.warn(`origin/${baseBranch} çekilemedi (${f.stderr.trim().split("\n")[0]}); yerel kopya kullanılacak.`);
  }
  const remoteRef = `refs/remotes/origin/${baseBranch}`;
  const baseRef = git(["rev-parse", "--verify", "--quiet", remoteRef], root).code === 0 ? `origin/${baseBranch}` : baseBranch;
  if (git(["rev-parse", "--verify", "--quiet", baseRef], root).code !== 0) throw new FlowloopError(`Base branch yok: ${baseRef}`);
  const baseShaFromRef = gitOk(["rev-parse", baseRef], root);
  const wanted = opts.batch?.branch ?? branchNameFor(cfg.branchName, { jira, slug, date });
  let branch = wanted;
  let baseSha = baseShaFromRef;
  const branchExists = (b: string) => git(["rev-parse", "--verify", "--quiet", `refs/heads/${b}`], root).code === 0;
  const continued = !!opts.batch && branchExists(wanted);
  if (continued) {
    // toplu çalışma: önceki görevlerin commit'lerinin üzerinden devam
    baseSha = gitOk(["rev-parse", `refs/heads/${wanted}`], root);
    log.info(`Toplu çalışma ${opts.batch!.index}/${opts.batch!.total}: ${wanted} branch'inden devam (${baseSha.slice(0, 7)})`);
  } else if (!opts.batch) {
    if (!opts.dryRun) cleanupStaleBranch(root, wanted, baseSha, log);
    for (let n = 2; branchExists(branch); n++) branch = `${wanted}-${n}`;
    if (branch !== wanted) log.warn(`${wanted} zaten var ve içinde commit'ler var; yeni branch: ${branch}`);
  }
  if (opts.batch) summary.batch = { ...opts.batch, context: undefined, continued };
  Object.assign(summary, { baseBranch, baseRef, baseSha, branch });
  const who = [git(["config", "user.name"], root).stdout.trim(), git(["config", "user.email"], root).stdout.trim()].filter(Boolean);
  summary.initiator = who.length === 2 ? `${who[0]} <${who[1]}>` : who[0];
  summary.backend = opts.backend ?? "claude";
  if (opts.backends && new Set(Object.values(opts.backends)).size > 1) summary.backends = { ...opts.backends };
  summary.taskKey = jira || slug;
  summary.taskHash = createHash("sha256").update(taskText).digest("hex").slice(0, 16);
  const jiraBase = cfg.jira.baseUrl || jiraBaseFromTask(taskText) || jiraBaseUrl(cfg);

  const workBase = workDirFor(cfg, root);
  const runDir = path.join(workBase, id);
  const wt = path.join(runDir, "wt");
  const baseWt = path.join(runDir, "base");
  const runRoot = path.join(runDir, "run");
  const files = { task: path.join(runRoot, "task.md"), plan: path.join(runRoot, "plan.md"), rules: path.join(runRoot, "rules.md"), mutant: path.join(runRoot, "mutant"), summary: path.join(runRoot, "summary.md") };
  const vars: Record<string, string | boolean> = {
    taskFile: files.task,
    planFile: files.plan,
    scopeRequestFile: path.join(runRoot, SCOPE_REQUEST_FILE),
    rulesFile: files.rules,
    mutantDir: files.mutant,
    summaryFile: files.summary,
    testCmd: cfg.commands.testRelated,
    typecheckCmd: cfg.commands.typecheck,
    lintCmd: cfg.commands.lint,
    editPaths: cfg.paths.edit.join(", "),
    mutation: cfg.mutation.enabled,
    lessons: readLessons(root),
    baseBranch: baseRef,
    memory: "",
  };
  const { servers: userMcp, missing: missingMcp } = loadMcpServers(cfg.mcp.servers, root, home);
  if (Object.keys(userMcp).length) {
    const tools = Object.keys(userMcp).flatMap((srv) => cfg.mcp.tools.map((t) => `mcp__${srv}__${t}`));
    vars.memory = `Kod hafızası araçları kullanılabilir: ${tools.join(", ")}. Hafıza, geliştiricinin yerel kopyasından ` +
      `indekslenmiştir ve güncel olmayabilir; ilgili kodu hızlı bulmak için kullan, ama kararını her zaman çalışma ` +
      `kopyasındaki dosyayı okuyarak ver. Hafızanın döndürdüğü ${root} yolları otomatik olarak çalışma kopyasına çevrilir.`;
  }

  log.info(`Base: ${baseRef} (${baseSha.slice(0, 7)}) → yeni branch: ${branch}`);
  if (Object.values(roles).some((r) => r.model)) log.info(`Modeller: ${Object.values(roles).map((r) => `${r.name} ${r.model ?? "varsayılan"}`).join(" · ")}`);
  if (opts.dryRun) {
    log.step("DRY RUN — ajan çalıştırılmaz");
    const { text, docs } = composeRules(cfg, root, root, home);
    if (cfg.mcp.servers.length) log.info(`MCP: ${Object.keys(userMcp).join(", ") || "—"}${missingMcp.length ? ` (bulunamadı: ${missingMcp.join(", ")})` : ""}`);
    log.info(`Proje kural dosyaları: ${docs.join(", ") || "yok"}`);
    for (const r of Object.values(roles)) {
      log.info(`\n[${r.name}] kaynak: ${r.source}${r.model ? ` · model: ${r.model}` : ""}`);
      log.info(`  araçlar  : ${r.perms.tools.join(", ")}`);
      log.info(`  yazabilir: ${r.perms.edit.join(", ") || "—"}`);
      log.info(`  bash     : ${r.perms.bash.join(" | ") || "—"}`);
      log.detail(render(r.promptTemplate, { ...vars, feedback: "", checks: "(otomatik kontrol sonuçları)" }));
    }
    for (const r of cfg.related) log.info(`İlgili repo: ${r.name} (${r.path}) — ${r.edit.length ? `değiştirilebilir: ${r.edit.join(", ")}` : "sadece okunur"}`);
    log.detail("\n──── rules.md ────\n" + text);
    summary.status = "dry-run";
    summary.projectDocs = docs;
    return summary;
  }

  const dirty = statusPorcelain(root, cfg.linkDirs).filter((l) => !l.slice(3).startsWith(LESSONS_FILE) && !l.slice(3).startsWith(HISTORY_FILE));
  if (dirty.length) log.warn(`Yerel çalışma alanında ${dirty.length} commit'lenmemiş değişiklik var; bu çalışma onları İÇERMEZ (temiz ${baseRef} üzerinden başlar).`);

  // ───────────── temiz çalışma alanı ─────────────
  fs.mkdirSync(runRoot, { recursive: true });
  const wtAdd = sw.time("çalışma kopyası", "setup", () => git(["worktree", "add", "-q", wt, ...(continued ? [branch] : ["-b", branch, baseSha])], root));
  if (wtAdd.code !== 0) {
    throw new FlowloopError(
      `Çalışma kopyası açılamadı: ${wtAdd.stderr.trim().split("\n")[0]}` +
        (continued ? `\n  ${branch} branch'i başka bir klasörde açık olabilir (ör. kendi repon). Orada başka bir branch'e geç ve tekrar çalıştır.` : ""),
    );
  }
  sw.time("base kopya", "setup", () => gitOk(["worktree", "add", "-q", "--detach", baseWt, baseSha], root));
  summary.worktree = wt;
  summary.runDir = runDir;
  opts.onRunStarted?.(id);
  fs.copyFileSync(taskPath, files.task);
  if (opts.batch?.context) {
    taskText = `${taskText.trimEnd()}\n\n${opts.batch.context.trim()}\n`;
    fs.writeFileSync(files.task, taskText);
  }
  log.ok(`Temiz çalışma alanı: ${wt}`);

  const saveSummary = () => {
    stampDuration();
    fs.writeFileSync(path.join(runDir, "run.json"), JSON.stringify(summary, null, 2));
  };
  const fail = (msg: string): never => {
    summary.status = "failed";
    summary.error = msg;
    const handed = !summary.phases.some((p) => p.role === "developer") ? "" : handoffOnFail(summary, log, msg, { root, wt, baseSha, X: cfg.linkDirs, related, taskFile: files.task, planFile: files.plan, summaryFile: files.summary });
    stampDuration();
    const rep = timingReport(summary.timings ?? [], summary.durationMs ?? 0);
    if (rep) log.info("\n" + rep);
    appendHistory(root, summary, now());
    log.info("\n" + qualityReport(computeQuality(summary)));
    saveSummary();
    throw new FlowloopError(`${msg}${handed}\n  Çalışma alanı incelemen için bırakıldı: ${wt}`);
  };

  // bağımlılıklar: lock dosyası base ile aynıysa repodakini bağla, değilse kur
  const lockSame = LOCKFILES.every((lf) => {
    const local = path.join(root, lf);
    const atBase = git(["show", `${baseSha}:${lf}`], root);
    if (!fs.existsSync(local)) return atBase.code !== 0;
    return atBase.code === 0 && atBase.stdout === fs.readFileSync(local, "utf8");
  });
  if (cfg.linkDirs.length && lockSame && cfg.linkDirs.every((d) => fs.existsSync(path.join(root, d)))) {
    const l = linkInto(root, wt, cfg.linkDirs);
    linkInto(root, baseWt, cfg.linkDirs);
    log.ok(`Bağımlılıklar repodan bağlandı: ${l.join(", ")}`);
  } else if (cfg.commands.install) {
    log.info(`Bağımlılık kurulumu: ${cfg.commands.install}${lockSame ? "" : " (lock dosyası base'den farklı)"}`);
    const s = sw.time("bağımlılık kurulumu", "setup", () => runConfigured(cfg.commands.install, wt, undefined, { fullEnv: true })); // özel npm registry token'ı gerekebilir
    if (s.code !== 0) {
      // dotnet, npm gibi araçlar hatayı stdout'a da yazar
      const out = failureLines(s.stdout + "\n" + s.stderr).join("\n    ");
      fail(`Kurulum başarısız (${cfg.commands.install}, çıkış kodu ${s.code}):\n    ${out || "(çıktı yok)"}\n  Komutu .flowloop/flowloop.yaml → commands.install'dan düzeltebilirsin.`);
    }
    linkInto(wt, baseWt, cfg.linkDirs);
    if (!cfg.linkDirs.length) {
      // base kopya da kurulmalı: "sadece yeni hatalar" karşılaştırması derlenebilir bir base ister (ör. dotnet obj/)
      const b = sw.time("bağımlılık kurulumu (base)", "setup", () => runConfigured(cfg.commands.install, baseWt, undefined, { fullEnv: true }));
      if (b.code !== 0) log.warn("Base kopyada kurulum başarısız; tip ve test karşılaştırması güvenilir olmayabilir.");
    }
  }
  const X = cfg.linkDirs; // git işlemlerinde hariç tutulacak symlink'ler
  ensureExcluded(root, X);
  if (ROLE_NAMES.some((r) => beOf(r) === "cursor")) ensureExcluded(root, [".cursor/hooks.json", ".cursor/cli.json"]); // flowloop'un geçici yetki dosyaları
  if (statusPorcelain(wt, X).length) fail("Kurulum izlenen dosyaları değiştirdi (ör. lock dosyası).");

  const { text: rulesText, docs } = composeRules(cfg, root, baseWt, home);
  if (missingMcp.length) log.warn(`MCP sunucusu bulunamadı (~/.claude.json): ${missingMcp.join(", ")} — onsuz devam ediliyor.`);
  if (Object.keys(userMcp).length) log.info(`Ajanlara açılan MCP: ${Object.keys(userMcp).join(", ")} (araçlar: ${cfg.mcp.tools.join(", ")}; roller: ${cfg.mcp.roles.join(", ")})`);
  fs.writeFileSync(files.rules, rulesText);
  summary.projectDocs = docs;
  log.info(`Proje kuralları: ${docs.length ? docs.join(", ") : "bulunamadı"}${cfg.rules.length ? " + " + cfg.rules.join(", ") : ""}`);

  // bağlanan bağımlılık klasörleri (node_modules vb.) ajanların inceleme alanı değil
  const policy: PolicyContext = { repoRoot: wt, runRoot, readDeny: [...cfg.paths.readDeny, ...X.flatMap((d) => [d, `${d}/**`])], forbiddenFlags: DEFAULT_FORBIDDEN_FLAGS, aliasRoot: root };
  const checks = new ScopedChecks(cfg, wt, baseWt, opts.checkRunner);
  const changed = () => changedExisting(wt, X);
  const atBase = (fs_: string[]) => fs_.filter((f) => fs.existsSync(path.join(baseWt, f)));
  // flowloop'un kontrol araçları (run_tests…) Claude'a MCP ile verilir; Cursor ve Codex izinli kabuk komutlarını kullanır
  const checkTools = makeCheckTools(sw, checks, changed, atBase, cfg, () => void dropBuildArtifacts(wt, baseWt, X));

  // ───────────── bağımlı repolar ─────────────
  const related: RelatedRepo[] = [];
  for (const r of cfg.related) {
    try {
      related.push(sw.time(`ilgili repo: ${r.name}`, "setup", () => RelatedRepo.prepare({ ...r, mainRoot: root, runDir, wantedBranch: branch, fetch: cfg.fetch && !opts.noFetch, log, runner: opts.checkRunner, continueBranch: !!opts.batch })));
    } catch (e) {
      summary.related = related.map((x) => x.s);
      fail(`İlgili repo hazırlanamadı (${r.name}): ${(e as Error).message}`);
    }
  }
  attachRelated(related, policy, vars, files.rules, runRoot);
  summary.related = related.map((x) => x.s);
  saveSummary();
  // flowloop.yaml'daki yazma yolları tavandır; görevin kapsamı plan onayından sonra belirlenir
  const ceilings: ScopeRepo[] = cfg.related.map((r) => ({ name: r.name, ceiling: [...r.edit], requested: !!opts.extraRelated?.some((e) => e.name === r.name && e.edit.length) }));
  const applyScope = (edit: Record<string, string[]>) => {
    for (const r of related) r.setEdit(edit[r.name] ?? []);
    for (const r of cfg.related) r.edit = [...(edit[r.name] ?? [])];
    roles.developer.perms = permissionsFor("developer", cfg);
    roles.committer.perms = permissionsFor("committer", cfg);
    vars.editPaths = cfg.paths.edit.join(", ");
    attachRelated(related, policy, vars, undefined, runRoot); // kurallar dosyası zaten yazılı
    summary.related = related.map((x) => x.s);
  };
  const mutant = cfg.mutation.enabled
    ? new MutantSandbox(wt, files.mutant, () => fillFiles(cfg.commands.testRelated, changed(), wt), X, cfg.mutation.testTimeoutSec, X.length ? "" : cfg.commands.install, cfg.mutation.maxRuns)
    : undefined;

  const budgetLeft = () => cfg.budgets.total - summary.totalCostUsd;
  /** İş kırılımında developer ve reviewer'ın o an odaklandığı görev */
  let focus: BreakdownState | undefined;
  const call = async (role: RoleSpec, phase: string, phaseBudgetLeft: number, extraVars: Record<string, string> = {}, iteration?: number): Promise<AgentResult> => {
    let budget = Math.min(phaseBudgetLeft, budgetLeft());
    if (budget <= 0.01) {
      const extra = opts.extendBudget ? await opts.extendBudget({ role: role.name, budgetUsd: 0, spentUsd: 0, totalSpentUsd: summary.totalCostUsd }) : 0;
      if (!(extra > 0)) fail(budgetMessage(cfg, phase, summary.totalCostUsd));
      raiseBudget(cfg, phase, extra);
      budget = extra;
    }
    const req: AgentRequest = {
      role: role.name,
      persona: role.persona,
      ruleset: role.ruleset,
      prompt:
        taskMessage(taskText, jira, render(role.promptTemplate, { ...vars, checkTools: beOf(role.name) === "claude", ...extraVars })) +
        limitsNote(role.name, budget, iteration, cfg.maxIterations, beOf(role.name)) +
        (focus && summary.breakdown && (role.name === "developer" || role.name === "reviewer") ? focusNote(focus, summary.breakdown.tasks, role.name) : ""),
      cwd: wt,
      runRoot,
      perms: role.perms,
      policy,
      model: role.model,
      effort: role.effort,
      budgetUsd: budget,
      isolation: cfg.isolation,
      claudeMd: false,
      mutant: role.name === "reviewer" ? mutant : undefined,
      checks: (role.name === "developer" || role.name === "reviewer") && beOf(role.name) === "claude" ? checkTools : undefined,
      extraMcpServers: cfg.mcp.roles.includes(role.name) ? userMcp : undefined,
      extraDirs: related.map((r) => r.s.wt),
      log,
    };
    const res = await timedAgent(sw, role.name, iteration, mutant, () => runWithBudget(agent, req, { extendBudget: opts.extendBudget, totalSpentBefore: summary.totalCostUsd, onExtend: (x) => raiseBudget(cfg, phase, x) }));
    summary.totalCostUsd += res.costUsd;
    summary.denials.push(...res.denials);
    summary.phases.push({ phase, role: role.name, iteration, costUsd: res.costUsd, sessionId: res.sessionId, models: res.models });
    log.info(`  ${role.name}: $${res.costUsd.toFixed(2)}${res.sessionId ? ` · oturum: ${res.sessionId}` : ""}${res.denials.length ? ` · ${res.denials.length} reddedilen işlem` : ""}`);
    if (!res.ok && role.name === "review") return res; // review isteğe bağlı: işi durdurmaz
    if (!res.ok && res.budgetExceeded) fail(budgetMessage(cfg, phase, summary.totalCostUsd, role.name));
    if (!res.ok && res.limitReached) fail(limitFailMessage(res.limitReached, summary.id, beOf(role.name)));
    if (!res.ok) fail(`${role.name} hata ile bitti: ${res.error ?? "bilinmiyor"}${authHint(res.error)}`);
    saveSummary();
    return res;
  };

  // ───────────── 1) ANALİST ─────────────
  log.step("1/3 ANALİST  (okur, plan yazar — kod değiştiremez)");
  summary.planFeedback = [];
  let analistBudget = cfg.budgets.analist;
  // her analist çağrısı (plan yorumu, açık sorular, kırılım düzeltmesi) en az bütçenin yarısını alır:
  // ilk plan bütçenin çoğunu harcadıysa sonraki çağrı birkaç sentle başlayıp yarıda kalmasın (toplam bütçe yine sınırdır)
  const analistCallBudget = () => Math.max(analistBudget, cfg.budgets.analist / 2);
  const runAnalist = async (feedback = "") => {
    const h0 = workingTreeHash(wt, X);
    const before = fs.existsSync(files.plan) ? readText(files.plan) : "";
    const res = await call(roles.analist, "analist", analistCallBudget(), { planFeedback: feedback });
    analistBudget = Math.max(0.05, analistBudget - res.costUsd);
    if (workingTreeHash(wt, X) !== h0) fail("Analist kod değiştirdi! Rol ihlali.");
    if (!fs.existsSync(files.plan) || !readText(files.plan).trim()) fail("Analist plan yazmadı.");
    if (feedback && readText(files.plan) === before) log.warn("Analist planı değiştirmedi; gerekçesi aşağıda.");
    // iş kırılımı kurallara uymuyorsa analist sadece o bölümü düzeltir (en çok iki kez; olmazsa kırılımsız sürer)
    for (let k = 0; k < 2; k++) {
      const errs = breakdownErrors();
      if (!errs.length) break;
      log.warn(`İş kırılımı kurallara uymuyor, analist düzeltiyor:\n${errs.map((e) => `  - ${e}`).join("\n")}`);
      const fix = await call(roles.analist, "analist", analistCallBudget(), {
        planFeedback: `Plandaki "## İş kırılımı" bölümü kurallara uymuyor. SADECE o bölümü düzelt, planın geri kalanına dokunma:\n${errs.map((e) => `- ${e}`).join("\n")}`,
      });
      analistBudget = Math.max(0.05, analistBudget - fix.costUsd);
      summary.breakdownFixes = (summary.breakdownFixes ?? 0) + 1;
      if (workingTreeHash(wt, X) !== h0) fail("Analist kod değiştirdi! Rol ihlali.");
    }
    return res;
  };
  /**
   * Kırılımdaki dosya yolları: ana reponunkiler "<ana-repo>/" öneki olmadan, ilgili repolarınkiler "<repo>/" önekiyle
   * (workspace planı bütün yolları repo adıyla yazar; çalışma kopyası adıyla "wt-<repo>/" yazılanlar da düzeltilir).
   */
  const selfName = path.basename(root);
  const localizeTasks = <T extends { files: string[] }>(ts: T[]): T[] =>
    ts.map((t) => ({ ...t, files: t.files.map((f) => f.replace(/^wt-([\w.-]+)\//, "$1/").replace(new RegExp(`^${selfName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`), "")) }));
  /** Kırılımın doğrulamasında yazılabilir yollar: ana repo + ilgili repoların "<repo>/" önekli tavanları */
  const breakdownEditPaths = () => [...cfg.paths.edit, ...cfg.related.flatMap((r) => (r.edit.length ? r.edit : ["**"]).map((e) => `${r.name}/${e}`))];
  /** Plandaki kırılımın hataları (kırılım yoksa ya da tek görevse boş) */
  const breakdownErrors = (): string[] => {
    const plan = fs.existsSync(files.plan) ? readText(files.plan) : "";
    const tasks = parseBreakdown(plan);
    if (!tasks || tasks.length < 2) return [];
    return validateBreakdown(localizeTasks(tasks), planAks(plan), breakdownEditPaths());
  };

  // Aynı görevin önceki bir çalıştırmasında yazılmış plan varsa analizi boşa harcama
  /** Görev metnine (ve görev dosyasının kopyasına) ek: sonraki roller de görür */
  const appendTask = (block: string) => {
    taskText = `${taskText.trimEnd()}\n\n${block.trim()}\n`;
    fs.writeFileSync(files.task, taskText);
  };

  // ───────────── açık sorular ─────────────
  summary.questions = [];
  const resolveQuestions = () =>
    questionLoop({
      planFile: files.plan,
      runRoot,
      mode: opts.questionsMode ?? cfg.questions,
      ask: opts.answerQuestions,
      jiraKeys: jira && jiraBase ? [jira] : [],
      postToJira: (key, body) => postComment(key, jiraBase, body, { ...opts.jira, personal: cfg.redact.personal }),
      footer: `🤖 flowloop ${toolVersions().flowloop}${summary.initiator ? ` · Başlatan: ${summary.initiator}` : ""}`,
      records: summary.questions!,
      log,
      reanalyze: async (fb) => void (await runAnalist(fb)),
      appendContext: appendTask,
      save: saveSummary,
      fail,
      rerun: `flowloop run ${jira || opts.taskFile}${opts.planApproval ? " --approve-plan" : ""}`,
      onPosted: (urls) => void (summary.questionsUrl = urls[0]),
    });

  const preset = opts.presetPlan;
  const prev = !preset && opts.planApproval && (opts.reviewPlan || opts.confirm) ? findPreviousPlan(cfg, root, summary.taskKey!, id, summary.taskHash) : undefined;
  let reused = false;
  if (preset) {
    // workspace'te analiz edildi, sorular cevaplandı ve plan onaylandı
    fs.writeFileSync(files.plan, preset.plan);
    if (preset.answers) fs.writeFileSync(path.join(runRoot, "answers.md"), preset.answers);
    summary.planReviewed = preset.reviewed;
    summary.planFeedback = preset.feedback ?? [];
    summary.questions = preset.questions ?? [];
    summary.workspace = preset.workspace;
    log.ok(`Plan workspace'te onaylandı${preset.workspace ? ` (${path.basename(preset.workspace.dir)} · ${preset.workspace.runId})` : ""}; analiz tekrarlanmıyor.`);
  } else if (prev) {
    fs.copyFileSync(prev.plan, files.plan);
    // önceki çalıştırmada açık sorulara verilen cevaplar da taşınır
    const prevAnswers = path.join(path.dirname(prev.plan), "answers.md");
    if (fs.existsSync(prevAnswers)) {
      fs.copyFileSync(prevAnswers, path.join(runRoot, "answers.md"));
      appendTask(`## Kullanıcının açık sorulara cevapları (önceki çalıştırmadan)\n\n${readText(prevAnswers).replace(/^## \d+\. tur\n/gm, "")}`);
    }
    summary.planFrom = prev.id;
    reused = true;
    log.ok(`Önceki çalıştırmanın planı kullanılıyor: ${prev.id}${prev.baseSha && prev.baseSha !== baseSha ? ` (o zamanki base ${prev.baseSha.slice(0, 7)}, şimdiki ${baseSha.slice(0, 7)})` : ""}`);
  } else {
    await runAnalist();
    log.ok("Plan hazır, kod değişmedi.");
  }
  if (!preset) await resolveQuestions();

  if (opts.planApproval && !preset) {
    summary.planReviewed = true;
    for (let round = 1; ; round++) {
      const planText = readText(files.plan);
      if (PLAN_SMELLS.test(planText)) log.warn("Plan rollerle çelişen talimat içeriyor (commit/push ya da dış skill). Developer bunları uygulayamaz.");
      log.info("\n──── PLAN" + (round > 1 ? ` (${round}. sürüm)` : reused ? " (önceki çalıştırmadan)" : "") + " ────\n" + planText + "\n──────────────");
      if (ceilings.length) {
        const sc = resolveScope(planText, ceilings, [selfName]);
        log.info(describeScope(sc, ceilings));
        for (const w of sc.warnings) log.warn(w);
      }
      if (parseNoCode(planText)) log.warn(NO_CODE_NOTICE);
      const d: PlanDecision = opts.reviewPlan
        ? await opts.reviewPlan(planText, { round, reused })
        : (await opts.confirm?.("Plan uygun mu, geliştirmeye geçilsin mi?")) ? { action: "approve" } : { action: "cancel" };
      if (d.action === "approve") break;
      if (d.action === "cancel") {
        saveSummary();
        fail(`Plan onaylanmadı. Plan saklandı; aynı görevi yeniden çalıştırınca bu plandan devam edilir.\n  Plan: ${files.plan}`);
      }
      if (d.action === "restart") {
        reused = false;
        summary.planFrom = undefined;
        summary.planRestarts = (summary.planRestarts ?? 0) + 1;
        fs.rmSync(files.plan, { force: true });
        log.step("ANALİST  (baştan analiz)");
        await runAnalist();
        await resolveQuestions();
        continue;
      }
      if (d.action !== "revise") continue;
      // yorum: analist planı yorumla birlikte yeniden değerlendirir
      if (round >= MAX_PLAN_ROUNDS) fail(`Plan ${MAX_PLAN_ROUNDS} kez yenilendi ama onaylanmadı. Plan: ${files.plan}`);
      const comment = d.comment.trim();
      if (!comment) continue;
      summary.planFeedback.push({ round, comment });
      fs.appendFileSync(path.join(runRoot, "plan-feedback.md"), `## ${round}. tur yorumu\n${comment}\n\n`);
      saveSummary();
      log.step(`ANALİST  (yorumunla planı güncelliyor — ${round}. tur)`);
      const history = summary.planFeedback.length > 1
        ? "Önceki turlardaki yorumlar (hâlâ geçerli):\n" + summary.planFeedback.slice(0, -1).map((f) => `- ${f.comment.replace(/\n/g, "\n  ")}`).join("\n") + "\n\nSon yorum:\n"
        : "";
      const res = await runAnalist(history + comment);
      if (res.text.trim()) log.info("\nAnalist: " + res.text.trim().split("\n").slice(-8).join("\n"));
      await resolveQuestions();
    }
  }

  // ───────────── kod değişikliği gerekmeyen iş ─────────────
  let noCode = parseNoCode(readText(files.plan), taskText);
  for (let round = 1; noCode; round++) {
    // script'ler önce repoya önerilir; yorum gelirse analist planı günceller
    const comment = await commitScripts(noCode, {
      cfg, root, wt, baseSha, X, name: `${jira ? `${jira}_` : ""}${slug}`, jira, round, summary, review: opts.reviewChanges, assumptions: extractAssumptions(readText(files.plan)), log,
    });
    if (comment && round < MAX_PLAN_ROUNDS) {
      summary.planFeedback.push({ round, comment });
      log.step(`ANALİST  (yorumunla script'i güncelliyor — ${round}. tur)`);
      await runAnalist(comment);
      await resolveQuestions();
      noCode = parseNoCode(readText(files.plan), taskText);
      continue;
    }
    const tDeliver = Date.now();
    summary.status = "success";
    git(["worktree", "remove", "--force", baseWt], root);
    git(["worktree", "remove", "--force", wt], root);
    // boş branch bırakma (toplu çalışmada önceki görevlerin branch'i silinmez)
    if (!noCode.files) {
      if (!summary.batch?.continued) git(["branch", "-D", branch], root);
      if (!summary.batch) summary.branch = undefined;
    }
    for (const r of related) r.removeWorktrees();
    saveSummary();
    if (noCode.files && cfg.push && !opts.noPush) {
      if (git(["remote", "get-url", "origin"], root).code === 0) pushMain(root, branch, baseBranch, summary, log);
      else summary.warnings.push("push atlandı: origin remote'u yok");
    }
    await deliverNoCode(summary, noCode, {
      root, title: taskTitle(files.task, summary.id), planFile: files.plan, plan: readText(files.plan), summaryFile: files.summary, jira, jiraBase, comment: cfg.jira.comment, personal: cfg.redact.personal, jiraOpts: opts.jira, log,
    });
    sw.add({ step: "elle yapılacaklar, Jira", kind: "deliver", ms: Date.now() - tDeliver });
    saveSummary();
    appendHistory(root, summary, now());
    saveSummary();
    return summary;
  }

  // ───────────── görevin repo kapsamı ─────────────
  if (ceilings.length) {
    const sc = resolveScope(readText(files.plan), ceilings, [selfName]);
    applyScope(sc.edit);
    summary.scope = { fromPlan: sc.fromPlan, edit: sc.edit };
    if (!opts.planApproval) for (const w of sc.warnings) log.warn(w);
    log.ok(describeScope(sc, ceilings));
    saveSummary();
  }
  summary.scopeRequests = [];

  // ───────────── iş kırılımı ─────────────
  {
    const plan = readText(files.plan);
    const parsed = parseBreakdown(plan);
    const tasks = parsed && localizeTasks(parsed);
    if (usesBreakdown(tasks)) {
      const errs = validateBreakdown(tasks, planAks(plan), breakdownEditPaths());
      if (errs.length) log.warn(`İş kırılımı kurallara uymadığı için kullanılmıyor; iş tek parça geliştirilecek:\n${errs.map((e) => `  - ${e}`).join("\n")}`);
      else {
        summary.breakdown = { tasks: orderTasks(tasks).map((t) => ({ ...t, status: "pending" as const })), points: totalPoints(tasks) };
        log.ok(`İş kırılımı: ${tasks.length} görev · ${summary.breakdown.points} puan · sıra ${summary.breakdown.tasks.map((t) => t.id).join(" → ")}`);
        saveSummary();
      }
    }
  }

  /** Developer kapsam dışı bir değişiklik istediyse: insan karar verir. Developer'a gidecek geri bildirimi döner. */
  const handleScopeRequest = async (req: ScopeRequest, userRequests: string): Promise<string> => {
    summary.scopeRequests!.push(req);
    log.warn(`Developer kapsam dışı bir değişiklik talep etti (tur ${req.turn}):`);
    log.info(req.text.split("\n").map((l) => "  │ " + l).join("\n"));
    const current = Object.fromEntries(related.map((r) => [r.name, r.s.edit]));
    const expandable = expandableRepos(current, ceilings);
    const where = path.join(runRoot, "scope-requests.md");
    if (!opts.reviewScope) {
      req.decision = "cancel";
      fail(`Developer kapsam genişletme talep etti; onay verecek kimse olmadığı için durduruldu (yetki kendiliğinden açılmaz).\n  Talep: ${where}`);
    }
    if (summary.scopeRequests!.length > MAX_SCOPE_REQUESTS) {
      req.decision = "cancel";
      fail(`${MAX_SCOPE_REQUESTS}'ten fazla kapsam talebi geldi; görev muhtemelen bölünmeli. Talepler: ${where}`);
    }
    const d = await opts.reviewScope!({ turn: req.turn, request: req.text, expandable });
    if (d.action === "cancel") {
      req.decision = "cancel";
      fail(`Kapsam talebi kabul edilmedi, çalıştırma durduruldu. Bu değişiklik için ayrı bir görev açabilirsin.\n  Talep: ${where}`);
    }
    const tail = userRequests ? `\n\n${userRequests}` : "";
    const names = d.action === "expand" ? d.repos.filter((n) => expandable.includes(n)) : [];
    if (names.length) {
      const next: Record<string, string[]> = { ...current };
      for (const n of names) next[n] = [...ceilings.find((c) => c.name === n)!.ceiling];
      applyScope(next);
      summary.scope = { fromPlan: summary.scope?.fromPlan ?? false, edit: next };
      req.decision = "expand";
      req.expanded = names;
      log.ok(describeScope({ fromPlan: false, edit: next, warnings: [] }, ceilings, "kullanıcı genişletti"));
      saveSummary();
      return `KAPSAM GENİŞLETİLDİ (kullanıcı onayladı): ${names.join(", ")} artık yazılabilir.\n${vars.related}\nTalebindeki değişikliği yap ve göreve devam et.${tail}`;
    }
    req.decision = "continue";
    saveSummary();
    return `KAPSAM TALEBİN ONAYLANMADI: kapsam değişmedi. Mevcut kapsamda kal; workaround yazma. Görevin mevcut kapsamda yapılabilen kısmını tamamla, yapılamayan kısmı özetinde açıkça belirt.${tail}`;
  };

  // ───────────── 2) DEVELOPER ⇄ (KONTROLLER) ⇄ REVIEWER ─────────────
  log.step("2/3 DEVELOPER ⇄ REVIEWER  (geliştirir/inceler — commit atamaz)");
  const editMatch = picomatch(cfg.paths.edit, { dot: true });
  const assertDevScope = (who: string) => {
    dropBuildArtifacts(wt, baseWt, X); // derlemenin yazdığı dosya kapsam ihlali sayılmaz
    if (headSha(wt) !== baseSha) fail(`${who} commit attı! Rol ihlali.`);
    const outside = changedPaths(wt, X).filter((p) => !editMatch(p));
    if (outside.length) fail(`${who} izinli yollar dışında değişiklik yaptı: ${outside.join(", ")}`);
    for (const r of related) {
      const v = r.scopeViolation();
      if (v) fail(`${who}: ${v}. Rol ihlali.`);
    }
  };
  summary.changeRequests = [];
  let lastReviewerNote = "";
  let lastDevText = "";
  /** Bir önceki reviewer raporu: sonraki inceleme önceki onayları yeniden açmasın */
  let prevReview = "";
  let decisionRounds = 0;
  summary.decisions = summary.decisions ?? [];
  let turn = 0;
  /** Onay ekranı ve Jira için: varsayımlar ve insanın bakması gerekenler */
  /** Kırılımda önceki görevlerin inceleme maddeleri (son görevinkiyle birlikte gösterilir) */
  const earlierAttention: AttentionItem[] = [];
  const refreshNotes = () => {
    const cur = collectAttention(lastDevText, lastReviewerNote);
    summary.attention = [...redTestItems(summary), ...reviewItems(summary.review), ...earlierAttention.filter((a) => !cur.some((c) => c.text === a.text)), ...cur];
    summary.assumptions = [
      ...extractAssumptions(readText(files.plan)),
      ...(summary.questions ?? []).filter((q) => q.assumed).map((q) => `${q.id} cevaplanmadı (${q.text.replace(/\s*\n\s*/g, " ")}) → ${q.assumed}`),
    ];
  };
  /** developer ⇄ kontroller ⇄ reviewer; reviewer PASS verince true */
  const developLoop = async (initialFeedback: string, userRequests: string, budget = cfg.budgets.gelistir, since?: string): Promise<boolean> => {
    let feedback = initialFeedback;
    let gelistirSpent = 0;
    let noChangeWarned = false;
    let redRounds = 0;
    let lastFailSig: string | undefined;
    for (let i = 1; i <= cfg.maxIterations; i++) {
      turn++;
      summary.iterations = turn;
      log.info(`\n· Tur ${i}/${cfg.maxIterations}${summary.changeRequests!.length ? ` (${summary.changeRequests!.length}. değişiklik isteği)` : ""}`);
      const d = await call(roles.developer, "gelistir", budget - gelistirSpent, { feedback }, turn);
      gelistirSpent += d.costUsd;
      if (d.text.trim()) lastDevText = d.text;
      applyEmptiedDeletions(wt, baseWt, X, log);
      assertDevScope("Developer");
      const scopeReq = takeScopeRequest(runRoot, turn);
      if (scopeReq) {
        feedback = await handleScopeRequest(scopeReq, userRequests);
        i--; // kapsam kararı bir geliştirme turu sayılmaz (talep sayısı ayrıca sınırlı)
        continue;
      }

      // Deterministik, işe odaklı kontroller
      const files_ = changed();
      // kırılımda: görev için hiç değişiklik yoksa bir kez uyarılır; ikincisinde reviewer karar verir (önceki görev karşılamış olabilir)
      const unchangedTask = !!since && workingTreeHash(wt, X) === since && !related.some((r) => r.hasChanges());
      if (unchangedTask && !noChangeWarned) {
        noChangeWarned = true;
        feedback = "Bu görev için hiçbir dosya değişmedi. Görevi uygula; önceki görevler bu görevin kriterlerini zaten karşılıyorsa hiçbir şey değiştirme ve bunu gerekçesiyle yaz.";
        log.warn("Developer bu görev için hiçbir şey değiştirmedi.");
        continue;
      }
      if (files_.length === 0 && !related.some((r) => r.hasChanges())) {
        feedback = "Hiçbir dosya değişmedi. Görevi uygula.";
        log.warn("Developer hiçbir şey değiştirmedi.");
        continue;
      }
      const results: CheckResult[] = [];
      if (files_.length) {
        results.push(sw.time("format", "check", () => checks.format(files_), { iteration: turn }));
        assertDevScope("Formatter");
        const after = changed();
        results.push(...timedChecks(sw, turn, checks, after, atBase(after)));
      }
      for (const r of related) results.push(...sw.time(`kontroller: ${r.name}`, "check", () => r.runChecks(), { iteration: turn }));
      assertDevScope("Formatter");
      summary.checks.push(results);
      const report = renderReport(results, { personal: cfg.redact.personal });
      for (const r of results) (r.status === "fail" ? log.warn : log.info)(`  kontrol · ${r.repo ? `[${r.repo}] ` : ""}${r.name}: ${r.summary}`);
      // ortam sorunu (Docker kapalı vb.) kodla çözülmez: developer'a gönderip tur harcama, dur
      const envFail = results.find((r) => r.env);
      if (envFail) fail(`Kontroller ortam yüzünden çalışamadı: ${envFail.env}\n${failureDigest(results.filter((r) => r.env))}\n  Kod değişiklikleri çalışma alanında duruyor; ortamı düzeltip devam etmek için: flowloop resume ${summary.id}`);
      // kırmızı test işi öldürmez: developer bir kez düzeltmeyi dener, olmazsa kullanıcı onayında uyarı olur (onaylayacak kimse yoksa durur)
      const red = onlyTestsRed(results);
      if (red) redRounds++;
      const passRed = red && !!opts.reviewChanges && (redRounds >= RED_TEST_ROUNDS || i === cfg.maxIterations);
      summary.redTests = passRed ? redTestsText(results) : undefined;
      if (passRed) log.warn(`Testler hâlâ kırmızı; iş durdurulmuyor, commit'ten önce sana sorulacak: ${summary.redTests}`);
      if (!passRed && results.some((r) => r.status === "fail")) {
        const sig = red ? undefined : failureSignature(results, files_);
        if (sig && sig === lastFailSig) fail(stuckMessage(results, summary.id));
        lastFailSig = sig;
        feedback = `OTOMATİK KONTROLLER başarısız (reviewer'a gidilmedi). Sadece bu işle gelen sorunlar:\n${report}` + (userRequests ? `\n\n${userRequests}` : "");
        appendLessons(root, slug, results.filter((r) => r.status === "fail").map((r) => `❌ ${r.name}: ${r.summary}`), now());
        saveSummary();
        continue;
      }

      if (dropBuildArtifacts(wt, baseWt, X, log).length && !changed().length && !related.some((r) => r.hasChanges())) {
        feedback = "Hiçbir dosya değişmedi (tek fark derlemenin ürettiği dosyalardı, geri alındı). Görevi uygula.";
        continue;
      }
      const beforeReview = workingTreeHash(wt, X);
      const relatedBefore = related.map((r) => r.treeHash());
      const r = await call(roles.reviewer, "gelistir", budget - gelistirSpent, { checks: report, redTests: summary.redTests ?? "", userRequests, relatedChanges: relatedChanges(related), previousReview: prevReview ? clipReport(prevReview) : "" }, turn);
      gelistirSpent += r.costUsd;
      dropBuildArtifacts(wt, baseWt, X); // reviewer testleri koştururken derleme yine üretmiş olabilir
      if (workingTreeHash(wt, X) !== beforeReview) fail("Reviewer gerçek dosyaları değiştirdi! Rol ihlali.");
      if (related.some((x, k) => x.treeHash() !== relatedBefore[k])) fail("Reviewer ilgili repodaki dosyaları değiştirdi! Rol ihlali.");
      if (headSha(wt) !== baseSha) fail("Reviewer commit attı! Rol ihlali.");

      const v = parseVerdict(r.text);
      summary.phases[summary.phases.length - 1].verdict = v.verdict;
      prevReview = r.text;
      // ürün kararı gerektiren çelişki: ajanlar seçmez, kullanıcı karar verir
      const decisions = parseDecisions(r.text);
      if (decisions.length) {
        summary.lastReviewFeedback = v.feedback;
        if (++decisionRounds > MAX_DECISION_ROUNDS) fail(`Reviewer ${MAX_DECISION_ROUNDS} kereden fazla karar istedi; görev muhtemelen netleştirilmeli. Son istek run.json'da.`);
        const block = await askDecisions(decisions, opts.answerQuestions, summary.decisions!, decisionRounds, log);
        if (!block) {
          fs.writeFileSync(path.join(runRoot, "decisions.md"), qMarkdown(decisions) + "\n");
          return fail(`Reviewer senin kararını istiyor; karar verilmeden devam edilmedi. Konular: ${path.join(runRoot, "decisions.md")}\n  Etkileşimli terminalde devam et: flowloop resume ${summary.id}`);
        }
        appendTask(`## Kullanıcı kararları (bağlayıcı)\n\n${block}`);
        fs.appendFileSync(path.join(runRoot, "decisions.md"), `## ${decisionRounds}. karar\n${block}\n\n`);
        feedback = decisionFeedback(block, v.feedback) + (userRequests ? `\n\n${userRequests}` : "");
        summary.lastReviewFeedback = feedback;
        saveSummary();
        i--; // karar turu geliştirme turu sayılmaz (sayısı ayrıca sınırlı)
        continue;
      }
      if (v.verdict === "PASS") {
        lastReviewerNote = r.text;
        summary.lastPassReport = r.text;
        log.ok(`Reviewer PASS (tur ${i})`);
        return true;
      }
      log.warn(`Reviewer FAIL (tur ${i})${v.explicit ? "" : " — VERDICT satırı yok"}`);
      log.detail(v.feedback);
      feedback = v.feedback + (userRequests ? `\n\n${userRequests}` : "");
      summary.lastReviewFeedback = v.feedback;
      appendLessons(root, slug, extractLessons(v.feedback), now());
    }
    return false;
  };

  if (summary.breakdown) {
    // görevler sırayla; her biri kendi kontrol + reviewer kapısından geçer, onaylanan hâl commit noktası olur
    const all = summary.breakdown.tasks;
    for (const [k, t] of all.entries()) {
      log.step(`GÖREV ${k + 1}/${all.length} · ${t.id} — ${t.title}  (puan ${t.points}, ${t.ak.join(", ")})`);
      focus = t;
      prevReview = "";
      const t0 = Date.now();
      const turn0 = turn;
      const cost0 = summary.totalCostUsd;
      const since = k ? all[k - 1].tree : undefined;
      const checks0 = summary.checks.length;
      const phases0 = summary.phases.length;
      if (!(await developLoop("", "", pointBudget(t.points, cfg.budgets.gelistir), since))) {
        fail(`${t.id} (${t.title}) ${cfg.maxIterations} turda onay alınamadı. Onaylanan görevler: ${all.filter((x) => x.status === "done").map((x) => x.id).join(", ") || "yok"}.\n  Son geri bildirim run.json ve ${LESSONS_FILE} içinde. Sürdürmek için: flowloop resume ${summary.id}`);
      }
      const tree = workingTreeHash(wt, X);
      const taskFiles = treeDiff(wt, since ?? gitOk(["rev-parse", `${baseSha}^{tree}`], wt), tree);
      Object.assign(t, {
        status: "done", tree, iterations: turn - turn0, costUsd: summary.totalCostUsd - cost0, durationMs: Date.now() - t0,
        ...taskQuality(summary, checks0, phases0), filesChanged: taskFiles.length, filesOutside: filesOutside(t, taskFiles),
      });
      if (k < all.length - 1) earlierAttention.push(...collectAttention(lastDevText, lastReviewerNote));
      log.ok(`${t.id} onaylandı (${t.iterations} tur · $${t.costUsd!.toFixed(2)})`);
      saveSummary();
    }
    focus = undefined;
    log.info("\n" + breakdownTable(all));
  } else if (!(await developLoop("", ""))) fail(`${cfg.maxIterations} turda onay alınamadı. Son geri bildirim run.json ve ${LESSONS_FILE} içinde.`);
  if (statusPorcelain(wt, X).length === 0 && !related.some((r) => r.hasChanges())) fail("Onay geldi ama hiçbir değişiklik yok.");
  const finalReview = () => runFinalReview({ cfg, root, wt, baseSha, X, related, runRoot, rulesFile: files.rules, summary, log, call, budgetLeft, role: roles.review });
  if (!opts.reviewChanges) await finalReview();

  // ───────────── KULLANICI ONAYI (commit'ten önce) ─────────────
  if (opts.reviewChanges) {
    summary.changesReviewed = true;
    for (let round = 1; ; round++) {
      await finalReview();
      summary.approvedTree = workingTreeHash(wt, X); // iptal edilirse resume bu içerikten devam eder
      for (const r of related) r.s.approvedTree = r.treeHash();
      refreshNotes();
      saveSummary();
      // önce inceleme maddeleri birlikte gözden geçirilir; "bu işte düzelt" seçilenler değişiklik isteği olur
      const fixRequest = await triageAttention(summary, opts.triage);
      saveSummary();
      const d: ChangeDecision = fixRequest
        ? { action: "revise", comment: fixRequest }
        : await opts.reviewChanges({
            round,
            diffStat: combinedDiff(wt, baseSha, X, related, true),
            diff: () => combinedDiff(wt, baseSha, X, related, false),
            reviewerNote: lastReviewerNote,
            attention: summary.attention ?? [],
            assumptions: summary.assumptions ?? [],
            triage: summary.triage,
            worktree: wt,
            canRevise: true,
          });
      if (d.action === "approve") {
        summary.userApproved = true;
        break;
      }
      if (d.action === "cancel") {
        fail(`Değişiklikler onaylanmadı; commit yapılmadı. Çalışma alanını inceleyebilir ya da sonra onaylayıp tamamlayabilirsin:\n  flowloop resume ${summary.id}`);
      }
      if (d.action !== "revise") continue;
      const comment = d.comment.trim();
      if (!comment) continue;
      summary.changeRequests.push({ round, comment });
      fs.appendFileSync(path.join(runRoot, "change-requests.md"), `## ${round}. değişiklik isteği\n${comment}\n\n`);
      saveSummary();
      const earlier = summary.changeRequests.slice(0, -1).map((c) => `- ${c.comment.replace(/\n/g, "\n  ")}`);
      const userRequests =
        "KULLANICININ DEĞİŞİKLİK İSTEĞİ (kullanıcı çalışmayı inceledi; bu istek önceliklidir):\n" +
        comment +
        (earlier.length ? `\n\nÖnceki istekler (hâlâ geçerli):\n${earlier.join("\n")}` : "");
      log.step(`DEVELOPER ⇄ REVIEWER  (değişiklik isteğin uygulanıyor — ${round}. istek)`);
      const instruction = `${userRequests}\n\nBu isteği mevcut çalışmanın üzerine uygula. Plandaki kabul kriterlerini ve mevcut testleri koru; gerekiyorsa test ekle.`;
      if (!(await developLoop(instruction, userRequests))) fail(`Değişiklik isteği ${cfg.maxIterations} turda tamamlanamadı. Çalışma alanı: ${wt}`);
    }
  }
  const approved = workingTreeHash(wt, X);
  for (const r of related) r.s.approvedTree = r.treeHash();
  log.ok(`Onaylanan içerik: ${approved.slice(0, 12)}${related.filter((r) => r.hasChanges()).map((r) => ` · ${r.name} ${r.s.approvedTree!.slice(0, 12)}`).join("")}`);

  summary.approvedTree = approved;
  refreshNotes();
  saveSummary();
  vars.relatedChanges = relatedChanges(related);
  return commitAndDeliver({ cfg, root, wt, baseWt, baseSha, baseBranch, branch, jira, X, approved, summary, saveSummary, fail, call, committer: roles.committer, log, opts, files, taskText, related, runRoot, sw });
}

/** Değişiklik isteğinden sonra review en fazla bu kadar kez çalışır (her turda yeni bulgu açıp işi uzatmasın) */
const MAX_REVIEW_ROUNDS = 2;

/**
 * Döngünün sonunda dil bazlı kod incelemesi: reviewer PASS verdikten sonra, kullanıcının onayından önce.
 * Bulgular inceleme maddesi olur; hangisinin düzeltileceğine kullanıcı karar verir. Review'un kendisi
 * başarısız olursa (bütçe, limit, okunamayan çıktı) iş durmaz, uyarı yazılır.
 */
async function runFinalReview(c: {
  cfg: ReturnType<typeof loadConfig>;
  root: string;
  wt: string;
  baseSha: string;
  X: string[];
  related: RelatedRepo[];
  runRoot: string;
  rulesFile: string;
  summary: RunSummary;
  log: Logger;
  call: (role: RoleSpec, phase: string, budget: number, extraVars?: Record<string, string>) => Promise<AgentResult>;
  budgetLeft: () => number;
  role: RoleSpec;
}): Promise<void> {
  const { cfg, summary: s, log } = c;
  if (!cfg.review.auto) return;
  const changedRepos = c.related.filter((r) => r.hasChanges());
  const tree = [workingTreeHash(c.wt, c.X), ...changedRepos.map((r) => r.treeHash())].join(" ");
  const prev = s.review;
  if (prev?.tree === tree) return;
  if (prev && prev.rounds >= MAX_REVIEW_ROUNDS) {
    s.review = { ...prev, tree, findings: [] }; // eski bulguların satırları artık geçerli değil; kararlar s.triage'da
    return;
  }
  const skip = (why: string) => {
    log.warn(`Review tamamlanamadı, iş onsuz devam ediyor: ${why}`);
    s.warnings.push(`Döngü sonu review çalışmadı: ${why}`);
    s.review = { tree, rounds: (prev?.rounds ?? 0) + 1, findings: [] };
  };
  /** Kullanıcı bu bulguyu "bu işte düzelt" diye mi işaretledi */
  const wanted = (r: ReviewRecord, i: number) => (s.triage ?? []).some((t) => t.choice === "fix" && t.text === reviewItems(r)[i].text);
  const files: DiffFile[] = [
    ...reviewable(parseDiff(diffAgainst(c.wt, c.baseSha, c.X)), cfg.paths.readDeny).files,
    // ilgili repodaki dosyalar "@ad/yol" diye görünür
    ...changedRepos.flatMap((r) => reviewable(parseDiff(r.diff(false)), r.readDeny).files.map((f) => ({ ...f, path: `@${r.name}/${f.path}` }))),
  ];
  if (!files.length) return;
  log.step(`REVIEW  (dil bazlı kod incelemesi${prev ? " — düzeltmelerden sonra" : ""})`);
  // commit için ayrılan bütçeye dokunma
  const budget = Math.min(cfg.review.budget, c.budgetLeft() - cfg.budgets.commit);
  if (budget < 0.05) return skip("çalıştırmanın toplam bütçesinde review'a yer kalmadı");
  const res = await c.call(c.role, "review", budget, {
    diffFile: writeDiffFile(c.runRoot, files),
    rulesFile: c.rulesFile,
    languageRules: languageRules(c.root, files.map((f) => f.path)),
    maxFindings: String(cfg.review.maxComments),
    relatedRepos: changedRepos.length ? `Farkta "@ad/" ile başlayan yollar ilgili repolardadır: ${changedRepos.map((r) => `@${r.name}/ → ${r.s.wt}`).join(", ")}. Repolar arası sözleşme (alan adları, tipler, zorunluluk) iki tarafta da uyuşuyor mu, ona da bak.` : "",
    previousFindings: prev?.findings.length
      ? prev.findings.map((f, i) => `- ${f.file}:${f.line} — ${f.title}: ${f.fix}${wanted(prev, i) ? "" : " (kullanıcı bu işte düzeltilmesini istemedi: yeniden yazma)"}`).join("\n")
      : "",
  });
  if (!res.ok) return skip(res.limitReached ?? res.error ?? "bilinmiyor");
  const parsed = parseFindings(res.text);
  if (!parsed) return skip("çıktı okunamadı");
  const { findings, dropped } = selectFindings(parsed, files, cfg.review.maxComments);
  s.review = { tree, rounds: (prev?.rounds ?? 0) + 1, findings };
  if (dropped.length) log.detail(`Gösterilmeyen bulgular:\n${dropped.join("\n")}`);
  if (!findings.length) return log.ok(prev ? "Review: açık bulgu kalmadı" : "Review: bulgu yok");
  const report = reportMarkdown(findings);
  fs.writeFileSync(path.join(c.runRoot, "review.md"), report + "\n");
  log.info(`Review: ${findings.length} bulgu\n\n${report}`);
}

interface CommitCtx {
  cfg: ReturnType<typeof loadConfig>;
  root: string;
  wt: string;
  baseWt: string;
  baseSha: string;
  baseBranch: string;
  branch: string;
  jira: string;
  X: string[];
  approved: string;
  summary: RunSummary;
  saveSummary: () => void;
  fail: (msg: string) => never;
  call: (role: RoleSpec, phase: string, budget: number, extraVars?: Record<string, string>) => Promise<AgentResult>;
  committer: RoleSpec;
  log: Logger;
  opts: RunOptions;
  files: { summary: string; task: string; plan: string };
  taskText?: string;
  related?: RelatedRepo[];
  runRoot?: string;
  sw?: Stopwatch;
}

/**
 * Developer'ın dosya silme yolu yok (rm izinli değil, SDK'da silme aracı yok); bir dosyayı silmek için
 * içeriğini tamamen boşaltır. Base'de dolu olup çalışma kopyasında 0 bayt kalan izlenen dosyalar silinir.
 */
export function applyEmptiedDeletions(wt: string, baseWt: string, exclude: string[], log: Logger): string[] {
  const removed: string[] = [];
  for (const line of statusPorcelain(wt, exclude)) {
    if (line.startsWith("??")) continue; // yeni dosya: silinecek bir şey yok
    const rel = line.slice(3).replace(/^"|"$/g, "");
    const abs = path.join(wt, rel);
    const base = path.join(baseWt, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile() || fs.statSync(abs).size !== 0) continue;
    if (!fs.existsSync(base) || fs.statSync(base).size === 0) continue;
    fs.unlinkSync(abs);
    removed.push(rel);
  }
  if (removed.length) log.info(`  Boşaltılan ${removed.length} dosya silindi: ${removed.join(", ")}`);
  return removed;
}

/** Jira'dan üretilmiş görev dosyasındaki "Kaynak: https://x.atlassian.net/browse/KEY" satırından adres */
export function jiraBaseFromTask(task: string): string {
  return /^Kaynak:\s*(https:\/\/[^/\s]+)\/browse\//m.exec(task)?.[1] ?? "";
}

/** Görev başına commit grubu: görevin onaylandığı andaki ağaç ve bir önceki noktaya göre değişen dosyalar */
export interface CommitGroup {
  task?: BreakdownState;
  tree: string;
  files: string[];
}

/** Bir görevin süresinde: kontrol hatasıyla ve reviewer FAIL ile developer'a dönüş sayısı */
const taskQuality = (s: RunSummary, checks0: number, phases0: number) => ({
  checkFails: s.checks.slice(checks0).filter((r) => r.some((c) => c.status === "fail")).length,
  reviewFails: s.phases.slice(phases0).filter((p) => p.role === "reviewer" && p.verdict && p.verdict !== "PASS").length,
});

const treeDiff = (wt: string, a: string, b: string) => gitOk(["diff", "--name-only", "--no-renames", a, b], wt).split("\n").filter(Boolean);

/**
 * Kırılımın commit grupları: her görev, kendinden önceki onay noktasına göre değiştirdiği dosyalar.
 * Görevlerden sonra gelen değişiklikler (kullanıcının değişiklik isteği) ayrı bir grup olur.
 */
export function commitGroups(wt: string, baseSha: string, tasks: BreakdownState[], approved: string): CommitGroup[] {
  const out: CommitGroup[] = [];
  let prev = gitOk(["rev-parse", `${baseSha}^{tree}`], wt);
  for (const t of tasks) {
    if (!t.tree) continue;
    const files = treeDiff(wt, prev, t.tree);
    if (files.length) out.push({ task: t, tree: t.tree, files });
    prev = t.tree;
  }
  if (approved !== prev) {
    const files = treeDiff(wt, prev, approved);
    if (files.length) out.push({ tree: approved, files });
  }
  return out;
}

/** Grubun dosyalarını o grubun içeriğine getirir (index'e dokunmadan bırakır) */
function materialize(wt: string, g: CommitGroup): void {
  const present = g.files.filter((f) => git(["cat-file", "-e", `${g.tree}:${f}`], wt).code === 0);
  for (let i = 0; i < present.length; i += 100) gitOk(["checkout", g.tree, "--", ...present.slice(i, i + 100)], wt);
  for (const f of g.files.filter((x) => !present.includes(x))) fs.rmSync(path.join(wt, f), { force: true });
  for (let i = 0; i < g.files.length; i += 100) git(["reset", "-q", "--", ...g.files.slice(i, i + 100)], wt);
}

/**
 * Görev başına commit. Dosyaları görevler arasında ayrıksa committer hepsini tek çağrıda sırayla atar;
 * bir dosyayı birden fazla görev değiştirdiyse her görev için o görevin içeriği hazırlanıp ayrı çağrılır.
 * Her commit'in dosyaları ve içeriği görevin onaylanan hâliyle birebir aynı olmalı.
 */
async function commitByTask(o: {
  wt: string;
  groups: CommitGroup[];
  total: number;
  jira: string;
  fail: (m: string) => never;
  hooks: string;
  log: Logger;
  cancelled: (text: string) => void;
  run: (extra: Record<string, string>) => Promise<AgentResult>;
}): Promise<void> {
  const { wt, groups, fail } = o;
  const label = (g: CommitGroup) => (g.task ? `${g.task.id} (${g.task.title})` : "değişiklik isteği");
  const describe = (g: CommitGroup, k: number) =>
    [
      `### Commit ${k + 1}/${groups.length} — ${g.task ? `${g.task.id}: ${g.task.title}` : "kullanıcının onay sırasındaki değişiklik isteği"}`,
      "Dosyalar:",
      ...g.files.map((f) => `- ${f}`),
      "Gövde:",
      ...(g.task ? [g.task.ak.join(", "), `Görev: ${g.task.id}/${o.total} · Puan: ${g.task.points}`] : ["Kullanıcının değişiklik isteği"]),
      ...(o.jira ? [`Jira: ${o.jira}`] : []),
    ].join("\n");
  const disjoint = groups.every((g, i) => groups.every((h, j) => i === j || !g.files.some((f) => h.files.includes(f))));
  const batches = disjoint ? [groups.map((_, k) => k)] : groups.map((_, k) => [k]);
  o.log.info(`  Görev başına ${groups.length} commit${disjoint ? "" : " (ortak dosya var: görevler tek tek commit'lenir)"}`);
  for (const [b, idx] of batches.entries()) {
    if (!disjoint) materialize(wt, groups[idx[0]]);
    const before = headSha(wt);
    const c = await o.run({ taskCommits: idx.map((k) => describe(groups[k], k)).join("\n\n"), skipSummary: b < batches.length - 1 ? "1" : "" });
    o.cancelled(c.text);
    const made = gitOk(["rev-list", "--reverse", `${before}..HEAD`], wt).split("\n").filter(Boolean);
    if (made.length !== idx.length) fail(`Görev başına commit bekleniyordu: ${idx.length} commit yerine ${made.length} atıldı (${idx.map((k) => label(groups[k])).join(", ")}).`);
    made.forEach((sha, n) => {
      const g = groups[idx[n]];
      const got = gitOk(["diff-tree", "--no-commit-id", "--name-only", "-r", "--no-renames", sha], wt).split("\n").filter(Boolean).sort();
      const want = [...g.files].sort();
      if (got.join("\n") !== want.join("\n")) {
        fail(`${label(g)} commit'i başka dosyalar içeriyor.\n  Beklenen: ${want.join(", ")}\n  Commit'te: ${got.join(", ")}`);
      }
      if (gitOk(["rev-parse", `${sha}^{tree}`], wt) !== g.tree) fail(`${label(g)} commit'inin içeriği görevin onaylanan hâliyle aynı değil.${o.hooks}`);
    });
  }
}

async function commitAndDeliver(ctx: CommitCtx): Promise<RunSummary> {
  const { cfg, root, wt, baseWt, baseSha, baseBranch, branch, jira, X, approved, summary, saveSummary, fail, call, log, opts, files } = ctx;
  // ───────────── 3) COMMITTER ─────────────
  log.step("3/3 COMMITTER  (sadece git add/commit — kod değiştiremez)");
  const related = ctx.related ?? [];
  // commit hook'unun yardımcı dosyaları worktree'de yoksa hook düşer ve hiç commit atılamaz
  for (const [main, w] of [[root, wt], ...related.filter((r) => r.s.git !== false).map((r) => [r.s.root, r.s.wt])]) {
    if (ensureHookHelpers(main, w).length) log.info(`  Commit hook'u için yardımcı dosyalar hazırlandı: ${path.basename(main)}/.husky/_`);
  }
  const mainChanged = gitOk(["rev-parse", "HEAD^{tree}"], wt) !== approved || statusPorcelain(wt, X).length > 0;
  summary.mainChanged = mainChanged;
  const hooks = fs.existsSync(path.join(wt, ".husky")) ? " Commit hook'u (husky/lint-staged) dosya değiştirmiş olabilir." : "";
  const cancelled = (text: string) => {
    const at = text.search(/COMMIT İPTAL/i);
    if (at < 0) return;
    const why = text.slice(at).replace(/^COMMIT İPTAL\s*:?\s*/i, "").trim().slice(0, 1200);
    // sürdürünce aynı yerde takılmasın: onay ekranı bu nedenle birlikte yeniden gelir
    summary.userApproved = false;
    summary.attention = [{ from: "reviewer", kind: "review", tag: "fix", text: `Committer commit'i durdurdu: ${why}` }, ...(summary.attention ?? []).filter((a) => !a.text.startsWith("Committer commit'i durdurdu"))];
    fail(`Committer iptal etti: ${why}\n  Sürdürünce onay ekranı bu notla yeniden gelir; düzelttirebilir ya da onaylayabilirsin: flowloop resume ${summary.id}`);
  };
  // iş kırılımı: her görev ayrı commit (görevin onaylandığı andaki içerikle)
  const groups = mainChanged && summary.breakdown ? commitGroups(wt, baseSha, summary.breakdown.tasks, approved) : [];
  if (groups.length > 1) {
    await commitByTask({ wt, groups, total: summary.breakdown!.tasks.length, jira, fail, hooks, log, cancelled, run: (extra) => call(ctx.committer, "commit", cfg.budgets.commit, extra) });
  } else {
    const c = await call(ctx.committer, "commit", cfg.budgets.commit);
    cancelled(c.text);
  }
  const tDeliver = Date.now();
  if (mainChanged && headSha(wt) === baseSha) fail("Committer hiç commit atmadı.");
  if (!mainChanged && headSha(wt) !== baseSha) fail("Ana repoda değişiklik yokken commit atıldı.");
  dropBuildArtifacts(wt, baseWt, X); // commit hook'u derleme çalıştırmış olabilir
  const leftover = statusPorcelain(wt, X);
  if (leftover.length) fail(`Commit sonrası değişiklik kaldı: ${leftover.map((l) => l.slice(3)).slice(0, 10).join(", ")}.${hooks}`);
  if (gitOk(["rev-parse", "HEAD^{tree}"], wt) !== approved) {
    const differ = gitOk(["diff", "--name-only", approved, "HEAD^{tree}"], wt).split("\n").filter(Boolean);
    fail(
      `Commit'lenen içerik reviewer'ın onayladığıyla AYNI DEĞİL!${hooks}\n` +
        `  Farklı dosyalar: ${differ.slice(0, 10).join(", ")}${differ.length > 10 ? ` (+${differ.length - 10})` : ""}\n` +
        `  Commit hook'u bir formatter çalıştırıyorsa .flowloop/flowloop.yaml → commands.format'ı aynı formatter yap; hook ile flowloop aynı biçimi üretir.\n` +
        `  Sonra: flowloop resume ${summary.id} (güncel içerik kontrollerden ve reviewer'dan yeniden geçer)`,
    );
  }
  if (gitOk(["rev-list", "--merges", `${baseSha}..HEAD`], wt)) fail("Merge commit oluşmuş; beklenmiyor.");
  const subjects = gitOk(["log", "--format=%s", `${baseSha}..HEAD`], wt).split("\n").filter(Boolean);
  if (!mainChanged) {
    /* ana repoda commit yok; kontrol edilecek mesaj da yok */
  } else if (cfg.commands.commitCheck) {
    const chk = runConfigured(cfg.commands.commitCheck.replace(/\{\{base\}\}/g, baseSha), wt);
    if (chk.code !== 0) fail(`Commit kontrolü başarısız (${cfg.commands.commitCheck}):\n${(chk.stdout + chk.stderr).trim()}`);
  } else {
    const bad = subjects.filter((s) => !CONVENTIONAL.test(s));
    if (bad.length) fail(`Conventional Commits'e uymayan mesaj: ${bad.join(" | ")}`);
  }
  log.ok("Commit'ler onaylanan içerikle birebir aynı.");

  summary.commits = gitOk(["log", "--format=%h %s", `${baseSha}..HEAD`], wt).split("\n").filter(Boolean);

  // ilgili repolar: committer'ın yazdığı mesajla flowloop commit'ler (hook'lar çalışır)
  const trailer = coAuthor(summary.backends?.committer ?? summary.backend);
  for (const r of related.filter((x) => x.editable && x.hasChanges())) {
    const err = r.commit(path.join(ctx.runRoot ?? path.dirname(files.summary), `commit-msg-${r.name}.txt`), trailer, CONVENTIONAL);
    if (err) fail(err);
    log.ok(`${r.name}: ${r.s.commits!.length} commit, onaylanan içerikle aynı.`);
  }
  summary.related = related.map((x) => x.s);

  summary.status = "success";
  // elle yapılacak adım kaldıysa çalışma kopyası silinmeden devir paketi çıkarılır
  if (manualItems(summary).length) {
    handoff(summary, log, {
      root, title: taskTitle(files.task, summary.id), committed: true, planFile: files.plan, summaryFile: files.summary,
      repos: [{ name: path.basename(root), wt, baseSha, exclude: X }, ...related.filter((r) => r.s.commits?.length && r.s.baseSha).map((r) => ({ name: r.name, wt: r.s.wt, baseSha: r.s.baseSha!, exclude: r.s.linkDirs }))],
    });
  }
  // Başarılı: branch kalır, worktree'ler kaldırılır → kullanıcı branch'e kendi repo'sunda geçebilir
  git(["worktree", "remove", "--force", baseWt], root);
  git(["worktree", "remove", "--force", wt], root);
  // ana repoda iş yoksa boş branch bırakma (toplu çalışmada önceki görevlerin branch'i silinmez)
  if (!mainChanged && !summary.batch?.continued) git(["branch", "-D", branch], root);
  for (const r of related) r.removeWorktrees();
  saveSummary();

  // ───────────── gönder ve bildir ─────────────
  const links = remoteLinks(root);
  const hasOrigin = git(["remote", "get-url", "origin"], root).code === 0;
  if (cfg.push && !opts.noPush) {
    for (const r of related) {
      const w = r.push(log);
      if (w) {
        summary.warnings.push(w);
        log.warn(w);
      }
    }
    summary.related = related.map((x) => x.s);
  }
  if (cfg.push && hasOrigin && !opts.noPush && mainChanged) {
    pushMain(root, branch, baseBranch, summary, log);
  } else if (cfg.push && !hasOrigin) {
    summary.warnings.push("push atlandı: origin remote'u yok");
  }

  const jiraBase = cfg.jira.baseUrl || jiraBaseFromTask(ctx.taskText ?? "") || jiraBaseUrl(cfg);
  if (jira && cfg.jira.comment && jiraBase) {
    const body = buildJiraComment(fs.existsSync(files.summary) ? readText(files.summary) : "", summary, links);
    try {
      summary.jiraCommentUrl = await postComment(jira, jiraBase, body, { ...opts.jira, personal: cfg.redact.personal });
      log.ok(`Jira'ya yorum eklendi: ${jira}`);
    } catch (e) {
      const w = `Jira yorumu eklenemedi: ${(e as Error).message}`;
      summary.warnings.push(w);
      log.warn(w);
    }
  }
  ctx.sw?.add({ step: "commit doğrulama, push, Jira", kind: "deliver", ms: Date.now() - tDeliver });
  saveSummary(); // süreyi günceller
  const rep = timingReport(summary.timings ?? [], summary.durationMs ?? 0);
  if (rep) log.info("\n" + rep);
  appendHistory(root, summary, opts.now?.() ?? new Date());
  log.info("\n" + qualityReport(computeQuality(summary)));
  saveSummary();
  return summary;
}

/**
 * Onaylanmış ama commit aşamasında yarım kalmış bir çalıştırmayı sürdürür:
 * analist/developer/reviewer tekrar çalışmaz; sadece committer + push + Jira.
 */
export async function resumeRun(opts: RunOptions & { resume: string }): Promise<RunSummary> {
  const { root, log, agent } = opts;
  const cfg = loadConfig(root);
  const home = opts.home ?? os.homedir();
  cfg.mcp.servers = expandServerNames(cfg.mcp.servers, root, home);
  const runDir = fs.existsSync(path.join(opts.resume, "run.json"))
    ? opts.resume
    : [...workDirsFor(cfg, root), workDirFor(cfg, root)].map((d) => path.join(d, opts.resume)).find((d) => fs.existsSync(path.join(d, "run.json"))) ?? path.join(workDirFor(cfg, root), opts.resume);
  const jsonPath = path.join(runDir, "run.json");
  if (!fs.existsSync(jsonPath)) throw new FlowloopError(`Çalıştırma bulunamadı: ${opts.resume} (flowloop runs ile listele)`);
  const summary = JSON.parse(readText(jsonPath)) as RunSummary;
  summary.warnings = summary.warnings ?? [];
  if (opts.backend) summary.backend = opts.backend;
  // --agent verildiyse bütün roller onunla; yoksa ilk çalıştırmanın rol dağılımı
  if (opts.backend) summary.backends = opts.backends && new Set(Object.values(opts.backends)).size > 1 ? { ...opts.backends } : undefined;
  const beOf = (r: RoleName): Backend => summary.backends?.[r] ?? summary.backend ?? "claude";
  if (summary.status === "success") throw new FlowloopError("Bu çalıştırma zaten başarıyla bitmiş.");
  const sw = new Stopwatch((summary.timings ??= []));
  const t0 = Date.now();
  const d0 = summary.durationMs ?? 0;
  const stampDuration = () => {
    summary.durationMs = d0 + (Date.now() - t0);
  };
  opts = timedOptions(opts, sw);
  // arayüzden bu çalıştırmaya eklenen repolar yaml'da yok: kayıttan geri kurulur
  for (const r of summary.related ?? []) {
    if (r.git !== false && !cfg.related.some((x) => x.name === r.name)) cfg.related.push({ name: r.name, path: r.root, edit: [...r.edit], baseBranch: r.baseBranch });
  }
  // görevin kaydedilen kapsamı geçerlidir; tavan (flowloop.yaml) o arada daraldıysa dar olan kazanır
  for (const r of cfg.related) {
    const recorded = summary.related?.find((x) => x.name === r.name);
    if (recorded && !recorded.edit.length) r.edit = [];
  }
  const roles = loadRoles(root, cfg, { home, backend: summary.backend, backends: summary.backends });
  const wt = path.join(runDir, "wt");
  const baseWt = path.join(runDir, "base");
  const runRoot = path.join(runDir, "run");
  if (!fs.existsSync(wt)) throw new FlowloopError(`Çalışma klasörü yok: ${wt}`);
  const { baseSha, baseBranch, branch } = summary as Required<Pick<RunSummary, "baseSha" | "baseBranch" | "branch">>;
  const lastReview = [...summary.phases].reverse().find((p) => p.role === "reviewer");
  const lastDev = [...summary.phases].reverse().find((p) => p.role === "developer");
  // Reviewer onayı yoksa: developer'ın son hâli üzerinden kontroller + reviewer tekrar çalışır
  let needsReview = lastReview?.verdict !== "PASS" || !!(lastDev && summary.phases.lastIndexOf(lastDev) > summary.phases.lastIndexOf(lastReview!));
  if (needsReview && !lastDev) throw new FlowloopError("Bu çalıştırmada henüz kod yazılmamış; baştan çalıştır: flowloop run ...");

  const X = cfg.linkDirs;
  ensureExcluded(root, X);
  if (ROLE_NAMES.some((r) => beOf(r) === "cursor")) ensureExcluded(root, [".cursor/hooks.json", ".cursor/cli.json"]); // flowloop'un geçici yetki dosyaları
  if (headSha(wt) !== baseSha) gitOk(["reset", "-q", "--soft", baseSha], wt); // yarım kalmış commit'leri geri al, dosyalar aynen kalır
  gitOk(["reset", "-q"], wt); // stage'i temizle
  const related = (summary.related ?? []).filter((r) => fs.existsSync(r.wt)).map((r) => RelatedRepo.fromSummary(r, opts.checkRunner));
  for (const r of related) r.softReset();
  // onaylanmış içerikte derleme artığı kaldıysa (committer bu yüzden iptal etmiş olabilir) onay düşmeden çıkarılır
  if (summary.approvedTree && !summary.breakdown && workingTreeHash(wt, X) === summary.approvedTree && dropBuildArtifacts(wt, baseWt, X, log).length) {
    summary.approvedTree = workingTreeHash(wt, X);
  }
  const current = workingTreeHash(wt, X);
  /** İçerik onaydan sonra değiştiyse reviewer'a verilecek fark (tam inceleme yerine) */
  let deltaReview = "";
  if (!needsReview) {
    if (!summary.approvedTree) log.warn("Eski sürümle başlatılmış çalıştırma: onaylanan içerik olarak mevcut çalışma kopyası kabul edildi.");
    const changedRepos = [
      ...(current !== (summary.approvedTree ?? current) ? ["ana repo"] : []),
      ...related.filter((r) => r.s.approvedTree && r.treeHash() !== r.s.approvedTree).map((r) => r.name),
    ];
    if (changedRepos.length) {
      // ör. commit hook'u (csharpier, prettier) dosyaları yeniden biçimlendirdi: içerik onaylanandan farklı.
      // Sessizce commit'lemek yerine güncel içerik kontrollerden geçer; reviewer SADECE farkı inceler, onay tekrar sorulur.
      log.warn(`Çalışma kopyası onaylanan içerikten farklı (${changedRepos.join(", ")}); kontroller tekrar çalışacak, reviewer sadece farkı inceleyecek.`);
      if (summary.approvedTree && current !== summary.approvedTree) {
        const diff = git(["diff", summary.approvedTree, current], wt).stdout;
        deltaReview =
          (summary.lastPassReport ? `Önceki onay raporun:\n<önceki-rapor>\n${clipReport(summary.lastPassReport, 6000)}\n</önceki-rapor>\n\n` : "") +
          `Onaydan sonra değişen kısım (onaylanan → şimdiki):\n\`\`\`diff\n${diff.length > 20000 ? diff.slice(0, 20000) + "\n…(kısaltıldı)" : diff}\n\`\`\``;
      }
      needsReview = true;
      summary.userApproved = false;
      summary.lastReviewFeedback = undefined;
    }
  }

  const files = { task: path.join(runRoot, "task.md"), plan: path.join(runRoot, "plan.md"), summary: path.join(runRoot, "summary.md"), mutant: path.join(runRoot, "mutant"), rules: path.join(runRoot, "rules.md") };
  let resumeTaskText = fs.existsSync(files.task) ? readText(files.task) : "";
  const appendResumeTask = (block: string) => {
    resumeTaskText = `${resumeTaskText.trimEnd()}\n\n${block.trim()}\n`;
    fs.writeFileSync(files.task, resumeTaskText);
  };
  const vars: Record<string, string | boolean> = {
    taskFile: files.task, planFile: files.plan, scopeRequestFile: path.join(runRoot, SCOPE_REQUEST_FILE), summaryFile: files.summary, rulesFile: files.rules, mutantDir: files.mutant,
    testCmd: cfg.commands.testRelated, typecheckCmd: cfg.commands.typecheck, lintCmd: cfg.commands.lint, editPaths: cfg.paths.edit.join(", "),
    mutation: cfg.mutation.enabled, lessons: readLessons(root), baseBranch: summary.baseRef ?? baseBranch, memory: "",
  };
  const { servers: userMcp } = loadMcpServers(cfg.mcp.servers, root, home);
  if (Object.keys(userMcp).length) {
    const tools = Object.keys(userMcp).flatMap((srv) => cfg.mcp.tools.map((t) => `mcp__${srv}__${t}`));
    vars.memory = `Kod hafızası araçları kullanılabilir: ${tools.join(", ")}. Hafıza güncel olmayabilir; kararını her zaman çalışma kopyasındaki dosyayı okuyarak ver.`;
  }
  const policy: PolicyContext = { repoRoot: wt, runRoot, readDeny: [...cfg.paths.readDeny, ...X.flatMap((d) => [d, `${d}/**`])], forbiddenFlags: DEFAULT_FORBIDDEN_FLAGS, aliasRoot: root };
  attachRelated(related, policy, vars, undefined, runRoot); // kurallar dosyası zaten yazılı; tekrar eklenmez
  const saveSummary = () => {
    stampDuration();
    fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2));
  };
  const fail = (msg: string): never => {
    summary.status = "failed";
    summary.error = msg;
    const handed = !summary.phases.some((p) => p.role === "developer") ? "" : handoffOnFail(summary, log, msg, { root, wt, baseSha, X: cfg.linkDirs, related, taskFile: files.task, planFile: files.plan, summaryFile: files.summary });
    stampDuration();
    const rep = timingReport(summary.timings ?? [], summary.durationMs ?? 0);
    if (rep) log.info("\n" + rep);
    appendHistory(root, summary, opts.now?.() ?? new Date());
    log.info("\n" + qualityReport(computeQuality(summary)));
    saveSummary();
    throw new FlowloopError(`${msg}${handed}\n  Çalışma alanı incelemen için bırakıldı: ${wt}`);
  };
  summary.error = undefined;
  const changed = () => changedExisting(wt, X);
  const resumeChecks = new ScopedChecks(cfg, wt, baseWt, opts.checkRunner);
  const checkTools = makeCheckTools(sw, resumeChecks, changed, (l) => l.filter((f) => fs.existsSync(path.join(baseWt, f))), cfg, () => void dropBuildArtifacts(wt, baseWt, X));
  const mutant = cfg.mutation.enabled
    ? new MutantSandbox(wt, files.mutant, () => fillFiles(cfg.commands.testRelated, changed(), wt), X, cfg.mutation.testTimeoutSec, X.length ? "" : cfg.commands.install, cfg.mutation.maxRuns)
    : undefined;
  let focus: BreakdownState | undefined;
  const call = async (role: RoleSpec, phase: string, budget: number, extraVars: Record<string, string> = {}): Promise<AgentResult> => {
    const res = await timedAgent(sw, role.name, summary.iterations, mutant, () => runWithBudget(agent, {
      role: role.name, persona: role.persona, ruleset: role.ruleset,
      prompt:
        taskMessage(resumeTaskText, summary.jiraKey ?? "", render(role.promptTemplate, { ...vars, checkTools: beOf(role.name) === "claude", ...extraVars })) +
        limitsNote(role.name, budget, summary.iterations, cfg.maxIterations, beOf(role.name)) +
        (focus && summary.breakdown && (role.name === "developer" || role.name === "reviewer") ? focusNote(focus, summary.breakdown.tasks, role.name) : ""),
      cwd: wt, runRoot, perms: role.perms, policy,
      model: role.model, effort: role.effort, budgetUsd: budget, isolation: cfg.isolation, claudeMd: false, log,
      mutant: role.name === "reviewer" ? mutant : undefined,
      checks: (role.name === "developer" || role.name === "reviewer") && beOf(role.name) === "claude" ? checkTools : undefined,
      extraMcpServers: cfg.mcp.roles.includes(role.name) && Object.keys(userMcp).length ? userMcp : undefined,
      extraDirs: related.map((r) => r.s.wt),
    }, { extendBudget: opts.extendBudget, totalSpentBefore: summary.totalCostUsd, onExtend: (x) => raiseBudget(cfg, phase, x) }));
    summary.totalCostUsd += res.costUsd;
    summary.denials.push(...res.denials);
    summary.phases.push({ phase, role: role.name, costUsd: res.costUsd, sessionId: res.sessionId, models: res.models });
    log.info(`  ${role.name}: $${res.costUsd.toFixed(2)}${res.denials.length ? ` · ${res.denials.length} reddedilen işlem` : ""}`);
    if (!res.ok && role.name === "review") return res; // review isteğe bağlı: işi durdurmaz
    if (!res.ok && res.budgetExceeded) fail(budgetMessage(cfg, phase, summary.totalCostUsd, role.name));
    if (!res.ok && res.limitReached) fail(limitFailMessage(res.limitReached, summary.id, beOf(role.name)));
    if (!res.ok) fail(`${role.name} hata ile bitti: ${res.error ?? "bilinmiyor"}${authHint(res.error)}`);
    saveSummary();
    return res;
  };

  let approved = summary.approvedTree ?? current;
  /** kontroller → reviewer (→ ret olursa developer) döngüsü; PASS olunca onaylanan içerik güncellenir */
  const reviewLoop = async (initialFeedback = "", userRequests = "", o: { fresh?: boolean; since?: string } = {}): Promise<void> => {
    // Developer'ın son hâli: güncel flowloop.yaml ile otomatik kontroller, sonra reviewer.
    // Kontroller ya da reviewer reddederse developer geri bildirimle devam eder (tur sınırı içinde).
    log.step("SÜRDÜR · otomatik kontroller + reviewer (analist tekrar çalışmaz; ret olursa developer düzeltir)");
    if (!fs.existsSync(baseWt)) throw new FlowloopError(`Base kopya yok: ${baseWt}`);
    const editMatch = picomatch(cfg.paths.edit, { dot: true });
    const assertScope = (who: string) => {
    dropBuildArtifacts(wt, baseWt, X); // derlemenin yazdığı dosya kapsam ihlali sayılmaz
      if (headSha(wt) !== baseSha) fail(`${who} commit attı! Rol ihlali.`);
      const outside = changedPaths(wt, X).filter((p) => !editMatch(p));
      if (outside.length) fail(`${who}: izinli yollar dışında değişiklik var: ${outside.join(", ")}`);
      for (const r of related) {
        const v = r.scopeViolation();
        if (v) fail(`${who}: ${v}`);
      }
    };
    const atBase = (l: string[]) => l.filter((f) => fs.existsSync(path.join(baseWt, f)));
    const checks = resumeChecks;
    // önceki reviewer FAIL'i bu sürdürmede developer'ın ilk geri bildirimi olur
    const lastFail = !o.fresh && lastReview?.verdict === "FAIL" && !(lastDev && summary.phases.lastIndexOf(lastDev) > summary.phases.lastIndexOf(lastReview));
    // son karar FAIL ise ve geri bildirimi kayıtlıysa reviewer'ı boşuna tekrar çalıştırma: developer başlar
    let feedback = initialFeedback || (lastFail && summary.lastReviewFeedback ? summary.lastReviewFeedback : "");
    summary.decisions = summary.decisions ?? [];
    let decisionRounds = 0;
    // reviewer'ın önceki raporu bağlam olur: önceki onaylar ve kararlar yeniden açılmasın
    let prevReview = o.fresh ? "" : summary.lastReviewFeedback || summary.lastPassReport || "";
    /** Reviewer kullanıcı kararı istediyse sorar; developer'a gidecek geri bildirimi döner */
    const handleDecisions = async (reviewText: string): Promise<string | undefined> => {
      const items = parseDecisions(reviewText);
      if (!items.length) return undefined;
      if (++decisionRounds > MAX_DECISION_ROUNDS) fail(`Reviewer ${MAX_DECISION_ROUNDS} kereden fazla karar istedi; görev muhtemelen netleştirilmeli.`);
      const block = await askDecisions(items, opts.answerQuestions, summary.decisions!, decisionRounds, log);
      if (!block) {
        fs.writeFileSync(path.join(runRoot, "decisions.md"), qMarkdown(items) + "\n");
        return fail(`Reviewer senin kararını istiyor; karar verilmeden devam edilmedi. Konular: ${path.join(runRoot, "decisions.md")}\n  Etkileşimli terminalde devam et: flowloop resume ${summary.id}`);
      }
      appendResumeTask(`## Kullanıcı kararları (bağlayıcı)\n\n${block}`);
      fs.appendFileSync(path.join(runRoot, "decisions.md"), `## ${decisionRounds}. karar\n${block}\n\n`);
      const fb = decisionFeedback(block, reviewText);
      summary.lastReviewFeedback = fb;
      saveSummary();
      return fb;
    };
    // önceki turda karar istenip cevaplanmadan kaldıysa önce o sorulur
    if (feedback && parseDecisions(feedback).length) feedback = (await handleDecisions(feedback))!;
    if (feedback) log.info("Son reviewer geri bildirimi developer'a gidiyor.");
    let devText = "";
    let devRounds = 0;
    let redRounds = 0;
    let resumeFailSig: string | undefined;
    assertScope("Developer");
    for (let round = 0; ; round++) {
      // developer hiçbir şey yazamadan yarıda kaldıysa (ör. bağlantı koptu) sürdürme onun turuyla başlar
      const unfinishedDev = round === 0 && !feedback && (o.since ? workingTreeHash(wt, X) === o.since : !changed().length) && !related.some((r) => r.hasChanges());
      if (unfinishedDev) log.info("Developer'ın önceki turu değişiklik bırakmadan yarıda kalmış; geliştirme baştan yapılıyor.");
      if (feedback || unfinishedDev) {
        if (devRounds >= cfg.maxIterations) fail(`Sürdürmede ${cfg.maxIterations} geliştirme turunda onay alınamadı. Son geri bildirim run.json'da.`);
        devRounds++;
        summary.iterations = (summary.iterations ?? 0) + 1;
        log.info(`\n· Sürdürme turu ${devRounds}/${cfg.maxIterations}: developer geri bildirimi uyguluyor`);
        const d = await call(roles.developer, "gelistir", Math.min(cfg.budgets.gelistir, cfg.budgets.total), { feedback: feedback + (userRequests && !feedback.includes(userRequests) ? `\n\n${userRequests}` : "") });
        if (d.text.trim()) devText = d.text;
        applyEmptiedDeletions(wt, baseWt, X, log);
        assertScope("Developer");
        if (takeScopeRequest(runRoot, summary.iterations)) fail(`Developer kapsam dışı bir değişiklik talep etti; sürdürmede kapsam kararı verilemez. Görevi yeniden çalıştır: flowloop run ${summary.jiraKey ?? "<görev>"}`);
      }
      const fs_ = changed();
      if (!fs_.length && !related.some((r) => r.hasChanges())) fail("Çalışma kopyasında değişiklik yok.");
      const results: CheckResult[] = [];
      if (fs_.length) {
        results.push(sw.time("format", "check", () => checks.format(fs_), { iteration: summary.iterations }));
        const after = changed();
        results.push(...timedChecks(sw, summary.iterations, checks, after, atBase(after)));
      }
      for (const r of related) results.push(...sw.time(`kontroller: ${r.name}`, "check", () => r.runChecks(), { iteration: summary.iterations }));
      summary.checks.push(results);
      saveSummary();
      for (const r of results) (r.status === "fail" ? log.warn : log.info)(`  kontrol · ${r.repo ? `[${r.repo}] ` : ""}${r.name}: ${r.summary}`);
      const report = renderReport(results, { personal: cfg.redact.personal });
      const envFail = results.find((r) => r.env);
      if (envFail) fail(`Kontroller ortam yüzünden çalışamadı: ${envFail.env}\n${failureDigest(results.filter((r) => r.env))}\n  Ortamı düzeltip tekrar: flowloop resume ${summary.id}`);
      const red = onlyTestsRed(results);
      if (red) redRounds++;
      const passRed = red && !!opts.reviewChanges && (redRounds >= RED_TEST_ROUNDS || devRounds >= cfg.maxIterations);
      summary.redTests = passRed ? redTestsText(results) : undefined;
      if (passRed) log.warn(`Testler hâlâ kırmızı; iş durdurulmuyor, commit'ten önce sana sorulacak: ${summary.redTests}`);
      if (!passRed && results.some((r) => r.status === "fail")) {
        const sig = red ? undefined : failureSignature(results, fs_);
        if (sig && sig === resumeFailSig) fail(stuckMessage(results, summary.id));
        resumeFailSig = sig;
        feedback = `OTOMATİK KONTROLLER başarısız (reviewer'a gidilmedi). Sadece bu işle gelen sorunlar:\n${report}`;
        continue;
      }
      dropBuildArtifacts(wt, baseWt, X, log);
      const before = workingTreeHash(wt, X);
      const relatedBefore = related.map((x) => x.treeHash());
      // içerik onaydan sonra değiştiyse ve developer henüz bir şey değiştirmediyse: sadece fark incelenir
      const delta = deltaReview && devRounds === 0 ? deltaReview : "";
      const r = await call(roles.reviewer, "gelistir", Math.min(cfg.budgets.gelistir, cfg.budgets.total), {
        checks: report,
        redTests: summary.redTests ?? "",
        relatedChanges: relatedChanges(related),
        delta,
        previousReview: !delta && prevReview ? clipReport(prevReview) : "",
        userRequests,
      });
      dropBuildArtifacts(wt, baseWt, X);
      if (workingTreeHash(wt, X) !== before) fail("Reviewer gerçek dosyaları değiştirdi! Rol ihlali.");
      if (related.some((x, k) => x.treeHash() !== relatedBefore[k])) fail("Reviewer ilgili repodaki dosyaları değiştirdi! Rol ihlali.");
      if (headSha(wt) !== baseSha) fail("Reviewer commit attı! Rol ihlali.");
      const v = parseVerdict(r.text);
      summary.phases[summary.phases.length - 1].verdict = v.verdict;
      prevReview = r.text;
      saveSummary();
      const decided = await handleDecisions(r.text);
      if (decided) {
        feedback = decided;
        continue;
      }
      if (v.verdict !== "PASS") {
        log.warn(`Reviewer FAIL${v.explicit ? "" : " — VERDICT satırı yok"}`);
        log.detail(v.feedback);
        appendLessons(root, summary.id, extractLessons(v.feedback), (opts.now ?? (() => new Date()))());
        feedback = v.feedback;
        summary.lastReviewFeedback = v.feedback;
        saveSummary();
        continue;
      }
      log.ok("Reviewer PASS");
      summary.lastPassReport = r.text;
      summary.attention = devText
        ? [...redTestItems(summary), ...collectAttention(devText, r.text)]
        : [...redTestItems(summary), ...collectAttention("", r.text), ...(summary.attention ?? []).filter((a) => a.from === "developer")];
      break;
    }
    approved = workingTreeHash(wt, X);
    summary.approvedTree = approved;
    for (const x of related) x.s.approvedTree = x.treeHash();
    saveSummary();
  };
  // iş kırılımı: onaylanmamış görevler sırayla, kaldığı yerden
  const pending = summary.breakdown?.tasks.filter((t) => t.status !== "done") ?? [];
  if (pending.length) {
    const all = summary.breakdown!.tasks;
    for (const [k, t] of pending.entries()) {
      const idx = all.indexOf(t);
      log.step(`GÖREV ${idx + 1}/${all.length} · ${t.id} — ${t.title}  (puan ${t.points})`);
      focus = t;
      const t0 = Date.now();
      const it0 = summary.iterations ?? 0;
      const cost0 = summary.totalCostUsd;
      const checks0 = summary.checks.length;
      const phases0 = summary.phases.length;
      const since = idx ? all[idx - 1].tree : undefined;
      await reviewLoop("", "", { fresh: k > 0, since });
      const tree = workingTreeHash(wt, X);
      const taskFiles = treeDiff(wt, since ?? gitOk(["rev-parse", `${baseSha}^{tree}`], wt), tree);
      const tq = taskQuality(summary, checks0, phases0);
      Object.assign(t, {
        checkFails: (t.checkFails ?? 0) + tq.checkFails, reviewFails: (t.reviewFails ?? 0) + tq.reviewFails, filesChanged: taskFiles.length, filesOutside: filesOutside(t, taskFiles),
      });
      Object.assign(t, { status: "done", tree, iterations: (t.iterations ?? 0) + (summary.iterations ?? 0) - it0, costUsd: (t.costUsd ?? 0) + summary.totalCostUsd - cost0, durationMs: (t.durationMs ?? 0) + Date.now() - t0 });
      log.ok(`${t.id} onaylandı`);
      saveSummary();
    }
    focus = undefined;
  } else if (needsReview) await reviewLoop();
  log.ok(`Sürdürülüyor: ${summary.id} · branch ${branch} · onaylanan içerik ${approved.slice(0, 12)}`);
  const finalReview = async () => {
    await runFinalReview({ cfg, root, wt, baseSha, X, related, runRoot, rulesFile: files.rules, summary, log, call, budgetLeft: () => cfg.budgets.total - summary.totalCostUsd, role: roles.review });
    summary.attention = [...reviewItems(summary.review), ...(summary.attention ?? []).filter((a) => !isReviewItem(a))];
  };
  if (!opts.reviewChanges && !summary.userApproved) await finalReview();
  if (opts.reviewChanges && !summary.userApproved) {
    summary.changesReviewed = true;
    summary.changeRequests = summary.changeRequests ?? [];
    for (;;) {
      await finalReview();
      const round = summary.changeRequests.length + 1;
      const fixRequest = await triageAttention(summary, opts.triage);
      saveSummary();
      const d: ChangeDecision = fixRequest
        ? { action: "revise", comment: fixRequest }
        : await opts.reviewChanges({
            round,
            diffStat: combinedDiff(wt, baseSha, X, related, true),
            diff: () => combinedDiff(wt, baseSha, X, related, false),
            reviewerNote: summary.lastPassReport ?? "",
            attention: summary.attention ?? [],
            assumptions: summary.assumptions ?? [],
            triage: summary.triage,
            worktree: wt,
            canRevise: true,
          });
      if (d.action === "approve") break;
      if (d.action === "cancel") fail(`Değişiklikler onaylanmadı; commit yapılmadı. Sonra tekrar: flowloop resume ${summary.id}`);
      if (d.action !== "revise" || !d.comment.trim()) continue;
      // değişiklik isteği: developer uygular, kontroller ve reviewer (isteği de kontrol ederek) tekrar çalışır
      const comment = d.comment.trim();
      summary.changeRequests.push({ round, comment });
      fs.appendFileSync(path.join(runRoot, "change-requests.md"), `## ${round}. değişiklik isteği\n${comment}\n\n`);
      saveSummary();
      const earlier = summary.changeRequests.slice(0, -1).map((c) => `- ${c.comment.replace(/\n/g, "\n  ")}`);
      const userRequests =
        "KULLANICININ DEĞİŞİKLİK İSTEĞİ (kullanıcı çalışmayı inceledi; bu istek önceliklidir):\n" + comment +
        (earlier.length ? `\n\nÖnceki istekler (hâlâ geçerli):\n${earlier.join("\n")}` : "");
      log.step(`DEVELOPER ⇄ REVIEWER  (değişiklik isteğin uygulanıyor — ${round}. istek)`);
      await reviewLoop(`${userRequests}\n\nBu isteği mevcut çalışmanın üzerine uygula. Plandaki kabul kriterlerini ve mevcut testleri koru; gerekiyorsa test ekle.`, userRequests);
    }
    summary.userApproved = true;
    saveSummary();
  }
  const taskFile = path.join(runRoot, "task.md");
  const taskText = fs.existsSync(taskFile) ? readText(taskFile) : "";
  vars.relatedChanges = relatedChanges(related);
  return commitAndDeliver({ cfg, root, wt, baseWt, baseSha, baseBranch, branch, jira: summary.jiraKey ?? "", X, approved, summary, saveSummary, fail, call, committer: roles.committer, log, opts, files, taskText, related, runRoot, sw });
}
