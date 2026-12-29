import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { readText } from "./platform.js";

export const FLOWLOOP_DIR = ".flowloop";

/** Kullanıcı ayarları (tüm projeler için): ~/.flowloop/config.json — flowloop setup yazar */
export interface UserConfig {
  jiraBaseUrl?: string;
  /** Bütün projelerde geçerli Claude modelleri; projenin flowloop.yaml'ındaki model ayarı önceliklidir */
  models?: ModelPrefs;
}
export const AGENT_KINDS = ["claude", "cursor", "codex"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export const MODEL_KEYS = ["default", "analist", "developer", "reviewer", "review", "committer"] as const;
export type ModelKey = (typeof MODEL_KEYS)[number];
export type ModelPrefs = Partial<Record<ModelKey, string>>;
/** Arayüzde ve terminalde önerilen modeller; başka bir model adı da yazılabilir */
// "codex" / "cursor": o aracın varsayılan modeli; belirli model için "codex:<model>"
export const MODEL_SUGGESTIONS = ["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "codex", "cursor"];

/** Geçerli model ayarları; tanınmayan anahtar ve boş değer atılır, geçersiz ad hata verir */
export function cleanModels(v: unknown): ModelPrefs {
  const out: ModelPrefs = {};
  if (!v || typeof v !== "object") return out;
  for (const k of MODEL_KEYS) {
    const m = String((v as Record<string, unknown>)[k] ?? "").trim();
    if (!m) continue;
    if (!/^[A-Za-z0-9][\w.:/@[\]-]{0,119}$/.test(m)) throw new ConfigError(`Geçersiz model adı (${k}): ${m}`);
    if (/^(claude|cursor|codex):$/.test(m)) throw new ConfigError(`Model adı eksik (${k}): ${m} — sadece "${m.slice(0, -1)}" yaz`);
    out[k] = m;
  }
  return out;
}

/** Review kendi modeliyle çalışır: genel model ayarı onu değiştirmez, sadece review için yapılan seçim değiştirir */
export const REVIEW_MODEL = "claude-opus-5-6";

/** Review'un akıl yürütme seviyeleri */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export const isEffort = (v: unknown): v is Effort => (EFFORTS as readonly unknown[]).includes(v);

export interface ResolvedModel {
  model?: string;
  from: "proje" | "genel ayar" | "varsayılan";
}
/**
 * Rolün modeli: projede rol → projede genel → bütün projeler için rol → bütün projeler için genel → aracın varsayılanı.
 * Bütün projeler için olanlar Claude model adlarıdır; Cursor ile çalışırken kullanılmaz.
 */
/**
 * Model tercihinde araç da yazılabilir: "codex" (Codex'in varsayılanı), "codex:gpt-5.5", "cursor:gpt-5";
 * sadece model adı Claude demektir. Rol başına araç seçimi de buradan gelir (projede roles.<rol>.agent önceliklidir).
 */
export function parseModelPref(v: string | undefined): { agent?: AgentKind; model?: string } {
  if (!v) return {};
  const m = /^(claude|cursor|codex)(?::(.+))?$/.exec(v.trim());
  return m ? { agent: m[1] as AgentKind, model: m[2] } : { model: v.trim() };
}

export function modelFor(cfg: { model: string; roles: Partial<Record<Exclude<ModelKey, "default">, { model?: string }>> }, role: Exclude<ModelKey, "default">, o: { home?: string; backend?: string } = {}): ResolvedModel {
  const be = o.backend ?? "claude";
  // projenin genel `model`'i Claude/Cursor içindir; Codex'te sadece o role açıkça yazılan model
  const own = be === "codex" ? cfg.roles[role]?.model : cfg.roles[role]?.model || (role === "review" ? "" : cfg.model);
  if (own) return { model: own, from: "proje" };
  const u = readUserConfig(o.home).models ?? {};
  // genel ayardaki tercih sadece rolün çalıştığı araç içinse kullanılır
  const mine = (v: string | undefined) => {
    const p = parseModelPref(v);
    return (p.agent ?? "claude") === be ? p.model : undefined;
  };
  if (role === "review") {
    const r = mine(u.review);
    return r ? { model: r, from: "genel ayar" } : be === "claude" ? { model: REVIEW_MODEL, from: "varsayılan" } : { from: "varsayılan" };
  }
  const m = mine(u[role]) ?? mine(u.default);
  return m ? { model: m, from: "genel ayar" } : { from: "varsayılan" };
}
export function userConfigFile(home = os.homedir()): string {
  return path.join(home, ".flowloop", "config.json");
}
export function readUserConfig(home = os.homedir()): UserConfig {
  // eski adla (kgflow) yazılmış ayar da okunur
  for (const f of [userConfigFile(home), path.join(home, ".kgflow", "config.json")]) {
    try {
      return JSON.parse(readText(f)) as UserConfig;
    } catch {
      /* sıradaki */
    }
  }
  return {};
}
export function writeUserConfig(patch: UserConfig, home = os.homedir()): void {
  const f = userConfigFile(home);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ ...readUserConfig(home), ...patch }, null, 2) + "\n");
}

/**
 * Kullanıcının yazdığını Jira adresine çevirir:
 *   "sirket"                                   → https://sirket.atlassian.net
 *   "sirket.atlassian.net"                     → https://sirket.atlassian.net
 *   "https://sirket.atlassian.net/browse/X-1"  → https://sirket.atlassian.net
 * Geçersizse "" döner.
 */
export function normalizeJiraBase(input: string): string {
  let s = input.trim();
  if (!s) return "";
  if (/^[a-z0-9][a-z0-9-]*$/i.test(s)) s = `${s}.atlassian.net`;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    return u.hostname.includes(".") ? `${u.protocol}//${u.host}` : "";
  } catch {
    return "";
  }
}

/** Jira kayıt bağlantısından adres ve anahtar: .../browse/PROJ-1, ...?selectedIssue=PROJ-1 */
export function parseJiraLink(s: string): { base: string; key: string } | undefined {
  if (!/^https?:\/\//i.test(s.trim())) return undefined;
  let u: URL;
  try {
    u = new URL(s.trim());
  } catch {
    return undefined;
  }
  const key = /\/browse\/([A-Z][A-Z0-9]+-\d+)/.exec(u.pathname)?.[1] ?? u.searchParams.get("selectedIssue") ?? /\/issues\/([A-Z][A-Z0-9]+-\d+)/.exec(u.pathname)?.[1];
  if (!key || !/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return undefined;
  return { base: `${u.protocol}//${u.host}`, key };
}

/**
 * Kullanılacak Jira adresi: flowloop.yaml (jira.baseUrl) → JIRA_BASE_URL → flowloop setup'ta girilen adres.
 * Hiçbiri yoksa "" (flowloop setup ile girilmesi istenir).
 */
export function jiraBaseUrl(cfg: { jira: { baseUrl: string } }, home = os.homedir()): string {
  const v = cfg.jira.baseUrl || process.env.JIRA_BASE_URL || readUserConfig(home).jiraBaseUrl || "";
  return normalizeJiraBase(v) || v.trim().replace(/\/+$/, "");
}

/** Projeden bağımsız Jira adresi (setup için): JIRA_BASE_URL → kullanıcı ayarı */
export function globalJiraBase(home = os.homedir()): string {
  return normalizeJiraBase(process.env.JIRA_BASE_URL || readUserConfig(home).jiraBaseUrl || "");
}
export const DEFAULT_PROJECT_DOCS = ["CLAUDE.md", "AGENTS.md", ".cursorrules", ".cursor/rules/*.mdc", ".github/copilot-instructions.md", ".windsurfrules"];
export const CONFIG_FILE = path.join(FLOWLOOP_DIR, "flowloop.yaml");

const roleOverride = z
  .object({
    model: z.string().optional(),
    /** Bu rolü çalıştıran araç (ör. reviewer'ı Codex yapsın); boş = genel ayar ya da `agent` */
    agent: z.enum(["claude", "cursor", "codex"]).optional(),
    /** Ek bash komut önekleri (ör. developer için "npx expo-doctor") */
    extraBash: z.array(z.string()).default([]),
  })
  .strict();

/**
 * Komutlarda kullanılabilen yer tutucular:
 *   {{files}}     → bu işte değişen (silinmemiş) dosyalar
 *   {{testFiles}} → değişen dosyalardan test olanlar
 * Typecheck ve lint için SADECE bu işin getirdiği YENİ hatalar sayılır; projede
 * zaten var olan hatalar kimseyi bloklamaz.
 */
export const configSchema = z
  .object({
    version: z.literal(2),
    /** Bilgi amaçlı; teknoloji özeti `tech` alanındadır. */
    stack: z.string().default("other"),
    /** Boş = otomatik: production → main → master (önce origin/...) */
    baseBranch: z.string().default(""),
    /** {{jira}}, {{slug}}, {{date}}. {{jira}} bulunamazsa "flowloop/{{slug}}-{{date}}" kullanılır. */
    branchName: z.string().default("flowloop/{{slug}}-{{date}}"),
    /** Jira entegrasyonu: `flowloop run PROJ-1234` görev dosyasını Jira'dan üretir. */
    jira: z
      .object({
        /** Boş = JIRA_BASE_URL, o da yoksa flowloop setup'ta girilen adres (~/.flowloop/config.json) */
        baseUrl: z.string().default(""),
        /** İş bitince Jira kaydına kısa özet yorumu ekle (sorun / yapılan / neden + branch, commit, PR). */
        comment: z.boolean().default(true),
      })
      .strict()
      .default({ baseUrl: "", comment: true }),
    /** İş bitince branch'i origin'e push'la (asla force push yapılmaz). */
    push: z.boolean().default(false),
    /** Başlamadan önce origin'den base branch'i çek. */
    fetch: z.boolean().default(true),
    /**
     * Analist planına "## Açık sorular" yazarsa (cevapsız ilerlenmemesi gereken sorular):
     *   ask    → etkileşimli terminalde sorar; etkileşimsiz çalıştırmada durur
     *   jira   → etkileşimsiz çalıştırmada soruları Jira kaydına yorum olarak yazar ve durur
     *            (etkileşimli terminalde yine sorar; Jira'ya yazma seçeneği de sunulur)
     *   assume → sormaz; analistin önerdiği varsayılanlarla devam eder, Jira yorumunda listelenir
     */
    questions: z.enum(["ask", "jira", "assume"]).default("ask"),
    /**
     * Kod gerektirmeyen işlerde elle çalıştırılacak script'lerin (SQL vb.) repoda duracağı klasör: onaydan sonra branch'e
     * commit'lenir. false = repoya koyma, sadece devir paketinde ver.
     */
    scriptDir: z.preprocess(
      (v) => (v === false || v === null ? "" : v),
      z.string().default("db/scripts").refine((v) => !path.isAbsolute(v) && !v.split(/[\\/]/).includes(".."), "repo içinde göreli bir klasör olmalı"),
    ),
    commands: z
      .object({
        /** Worktree'de bağımlılık kurulumu. Boşsa linkDirs ile repodaki klasörler bağlanır. */
        install: z.preprocess((v) => (v === false || v === null ? "" : v), z.string().default("")),
        /** Bu işin testleri. {{files}} ya da {{testFiles}} içermeli. */
        testRelated: z.string().min(1, "commands.testRelated zorunlu"),
        /** Tüm projenin tip kontrolü; sadece yeni hatalar sayılır. */
        typecheck: z.preprocess((v) => (v === false || v === null ? "" : v), z.string().default("")),
        /** {{files}} ile; sadece yeni hatalar sayılır. false = kapalı (flowloop init --force da geri açmaz) */
        lint: z.preprocess((v) => (v === false || v === null ? "" : v), z.string().default("")),
        /** {{files}} ile; her developer turundan sonra otomatik çalışır. */
        format: z.preprocess((v) => (v === false || v === null ? "" : v), z.string().default("")),
        /** Boşsa yerleşik Conventional Commits kontrolü. {{base}} desteklenir. */
        commitCheck: z.string().default(""),
      })
      .strict(),
    /** Repodan worktree'lere symlink ile bağlanan (gitignore'daki) klasörler. */
    linkDirs: z.array(z.string()).default([]),
    paths: z
      .object({
        // boş bırakılırsa (YAML'da null) anlaşılır bir mesaj ver
        edit: z.preprocess(
          (v) => v ?? [],
          z.array(z.string()).min(1, `boş olamaz. Developer'ın değiştirebileceği yolları yaz, ör:\n      edit:\n        - "src/**"\n    (ya da "flowloop init --force" ile yeniden algılat)`),
        ),
        readDeny: z.array(z.string()).default([]),
      })
      .strict(),
    /** Projenin mevcut AI/kodlama kuralları; bulunanlar otomatik dahil edilir. */
    projectDocs: z
      .array(z.string())
      .default(DEFAULT_PROJECT_DOCS),
    /** Kişisel ~/.claude/CLAUDE.md dosyası da kurallara eklensin mi (proje kuralı önceliklidir). */
    userClaudeMd: z.boolean().default(true),
    /**
     * Kullanıcının Claude Code'da tanımlı MCP sunucularından ajanlara açılacaklar
     * (ör. claude-code-memory). Sadece `tools` listesindeki araçlar ve `roles` için.
     */
    mcp: z
      .object({
        /** Sunucu adları; "auto" = ~/.claude.json'da bu repo için tanımlı kod hafızası sunucuları */
        servers: z.array(z.string()).default(["auto"]),
        tools: z.array(z.string()).default(["search_similar", "read_graph", "get_implementation"]),
        roles: z.array(z.enum(["analist", "developer", "reviewer", "review", "committer"])).default(["analist", "developer", "reviewer"]),
      })
      .strict()
      .default({ servers: ["auto"], tools: ["search_similar", "read_graph", "get_implementation"], roles: ["analist", "developer", "reviewer"] }),
    /**
     * Bu projenin bağımlı olduğu diğer repolar (ör. backend). Ajanlar hepsini okuyabilir;
     * edit verilen yollar developer tarafından değiştirilebilir. Değişiklik olursa o repoda da
     * aynı adla branch açılır, commit'lenir, push'lanır ve PR bağlantısı verilir.
     */
    related: z
      .array(
        z
          .object({
            /** Kısa ad (ör. backend); yollarda "@ad:" olarak görünür */
            name: z.string().regex(/^[A-Za-z0-9._-]+$/, "sadece harf, rakam, . _ -"),
            /** Bilgisayardaki repo yolu; bu projeye göre göreli olabilir (ör. ../backend) */
            path: z.string().min(1),
            /** Developer'ın değiştirebileceği yollar; boş = sadece okunur */
            edit: z.array(z.string()).default([]),
            /** Boş = o reponun flowloop.yaml'ı, o da yoksa production → main → master */
            baseBranch: z.string().default(""),
          })
          .strict(),
      )
      .default([]),
    /** flowloop'e özel ek kurallar (opsiyonel). */
    rules: z.array(z.string()).default([]),
    /** Teknoloji özeti; init tarafından üretilir, düzenlenebilir. Tüm rollere verilir. */
    tech: z.string().default(""),
    mutation: z
      .object({
        enabled: z.boolean().default(true),
        testTimeoutSec: z.number().int().positive().default(300),
        /** Çalıştırma boyunca en fazla mutasyon test koşusu (reviewer turları dahil); 0 = sınırsız */
        maxRuns: z.number().int().min(0).default(8),
      })
      .strict()
      .default({ enabled: true, testTimeoutSec: 300, maxRuns: 8 }),
    /**
     * Ajana dönen çıktılarda ve Jira'ya yazılanlarda gizli bilgiler (parola, token, anahtar) her zaman maskelenir.
     * personal: true → e-posta adresleri ve cep telefonları da (test verisi değil gerçek veri geçiyorsa).
     */
    redact: z.object({ personal: z.boolean().default(false) }).strict().default({ personal: false }),
    budgets: z
      .object({
        analist: z.number().positive().default(2),
        gelistir: z.number().positive().default(6),
        commit: z.number().positive().default(1),
        total: z.number().positive().default(15),
      })
      .strict()
      .default({ analist: 2, gelistir: 6, commit: 1, total: 15 }),
    /** Dil bazlı kod incelemesi: görev döngüsünün sonunda ve PR'larda (flowloop review). Modeli: roles.review.model */
    review: z
      .object({
        /** Görev döngüsünün sonunda kendiliğinden çalışsın mı */
        auto: z.boolean().default(true),
        /** Akıl yürütme seviyesi (Claude) */
        effort: z.enum(EFFORTS).default("medium"),
        /** Bir incelemede en fazla bulgu / PR yorumu */
        maxComments: z.number().int().min(1).max(30).default(7),
        budget: z.number().positive().default(2),
      })
      .strict()
      .default({ auto: true, effort: "medium", maxComments: 7, budget: 2 }),
    maxIterations: z.number().int().min(1).max(10).default(3),
    model: z.string().default(""),
    roles: z
      .object({
        analist: roleOverride.optional(),
        developer: roleOverride.optional(),
        reviewer: roleOverride.optional(),
        review: roleOverride.optional(),
        committer: roleOverride.optional(),
      })
      .strict()
      .default({}),
    /** true: kullanıcının Claude ayarları, plugin, skill ve MCP'leri yüklenmez (önerilen). */
    isolation: z.boolean().default(true),
    /**
     * Ajanları çalıştıran araç:
     *   auto   → Claude erişimi varsa Claude (Agent SDK), yoksa Cursor CLI
     *   claude → Claude Agent SDK
     *   cursor → Cursor CLI (agent / cursor-agent)
     *   codex  → OpenAI Codex CLI (ChatGPT hesabı ya da OpenAI API anahtarı)
     * Rol başına farklı araç: roles.<rol>.agent (ör. developer Claude, reviewer Codex).
     */
    agent: z.enum(["auto", "claude", "cursor", "codex"]).default("auto"),
    codex: z
      .object({
        /** Boş = PATH'teki codex */
        bin: z.string().default(""),
        /** Boş = Codex'in varsayılan modeli. roles.<rol>.model de kullanılabilir. */
        model: z.string().default(""),
        /** Rol başına süre sınırı (Codex dolar maliyeti bildirmez; token sayısı kaydedilir) */
        timeoutMin: z.number().positive().default(30),
        /** Codex'in kendi kum havuzu (flowloop'un yetki denetimine ek): workspace-write önerilir */
        sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).default("workspace-write"),
        /** Kum havuzunda ağ erişimi (bağımlılık indiren testler için) */
        network: z.boolean().default(true),
        extraArgs: z.array(z.string()).default([]),
      })
      .strict()
      .default({ bin: "", model: "", timeoutMin: 30, sandbox: "workspace-write", network: true, extraArgs: [] }),
    cursor: z
      .object({
        /** Boş = PATH'te cursor-agent, yoksa agent */
        bin: z.string().default(""),
        /** Boş = Cursor'un varsayılan modeli. roles.<rol>.model de kullanılabilir. */
        model: z.string().default(""),
        /** Rol başına süre sınırı (Cursor maliyet bildirmediği için bütçe yerine süre sınırlanır) */
        timeoutMin: z.number().positive().default(30),
        /** Cursor CLI'ye eklenecek ek argümanlar */
        extraArgs: z.array(z.string()).default([]),
      })
      .strict()
      .default({ bin: "", model: "", timeoutMin: 30, extraArgs: [] }),
    /** Worktree ve çalıştırma dosyalarının yeri. Boş = ~/.flowloop/work */
    workDir: z.string().default(""),
  })
  .strict();

export type FlowloopConfig = z.infer<typeof configSchema>;

export class ConfigError extends Error {}

export function loadConfig(root: string): FlowloopConfig {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) throw new ConfigError(`${CONFIG_FILE} bulunamadı. Önce: flowloop init`);
  let raw: unknown;
  try {
    raw = parseYaml(readText(file));
  } catch (e) {
    throw new ConfigError(`${CONFIG_FILE} geçerli YAML değil: ${(e as Error).message}`);
  }
  if (raw && typeof raw === "object" && (raw as { version?: unknown }).version === 1) {
    throw new ConfigError(`${CONFIG_FILE} eski sürüm (version: 1). Yeniden oluştur: flowloop init --force`);
  }
  const r = configSchema.safeParse(raw);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `  - ${i.path.join(".") || "(kök)"}: ${i.message}`).join("\n");
    throw new ConfigError(`${CONFIG_FILE} doğrulanamadı:\n${msg}`);
  }
  if (!/\{\{(files|testFiles|testProject|testProjects|testFilter)\}\}/.test(r.data.commands.testRelated)) {
    throw new ConfigError("commands.testRelated {{files}}, {{testFiles}} ya da {{testProject}} içermeli (sadece bu işin testleri çalışsın).");
  }
  const names = new Set<string>();
  for (const rel of r.data.related) {
    if (names.has(rel.name)) throw new ConfigError(`related: "${rel.name}" adı birden fazla kez kullanılmış`);
    names.add(rel.name);
    const p = path.resolve(root, rel.path.replace(/^~(?=\/|$)/, os.homedir()));
    if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new ConfigError(`related.${rel.name}: ${rel.path} klasörü bulunamadı (${p})`);
    // git reposu olmayan klasörler (ortak dosyalar) sadece okunur eklenebilir: branch/commit açılamaz
    if (rel.edit.length && !isGitRepo(p)) {
      throw new ConfigError(`related.${rel.name}: ${rel.path} bir git reposu değil; sadece okunur eklenebilir (edit satırını kaldır)`);
    }
  }
  for (const rf of r.data.rules) {
    if (!fs.existsSync(path.join(root, rf))) throw new ConfigError(`rules: ${rf} bulunamadı`);
  }
  return r.data;
}

/** Klasör bir git çalışma kopyası mı (alt klasör de olabilir) */
export function isGitRepo(dir: string): boolean {
  return spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir, encoding: "utf8" }).stdout.trim() === "true";
}

/** related.path'i mutlak yola çevirir (~ ve göreli yollar desteklenir) */
/** Çalıştırma başına eklenen ilgili repo (ör. sohbet arayüzünde seçilen diğer proje) */
export interface ExtraRelated {
  name: string;
  /** Mutlak yol */
  path: string;
  /** Developer'ın yazabileceği yollar; boş = sadece okunur */
  edit: string[];
}

/**
 * Çalıştırma başına seçilen ilgili repoları ayara ekler. flowloop.yaml'da aynı repo (ad ya da yol) zaten
 * tanımlıysa yaml'daki tanım geçerlidir. Ana repo kendisi eklenmez.
 */
export function mergeRelated(cfg: FlowloopConfig, root: string, extra: ExtraRelated[] = []): void {
  const self = path.resolve(root);
  for (const e of extra) {
    const p = path.resolve(e.path);
    if (p === self) continue;
    if (cfg.related.some((r) => r.name === e.name || relatedPath(root, r.path) === p)) continue;
    cfg.related.push({ name: e.name, path: p, edit: [...e.edit], baseBranch: "" });
  }
}

export function relatedPath(root: string, p: string): string {
  return path.resolve(root, p.replace(/^~(?=\/|$)/, os.homedir()));
}

export function workDirFor(cfg: FlowloopConfig, root: string): string {
  const base = cfg.workDir ? path.resolve(root, cfg.workDir) : path.join(os.homedir(), ".flowloop", "work");
  return path.join(base, path.basename(root));
}

/** Eski adlarla (kgflow, ekip) kullanılan klasör adları; eski kayıtlar bulunmaya devam eder. */
export const LEGACY_NAMES = ["kgflow", "ekip"] as const;

/** Eski adlarla yapılmış çalıştırmaların yerleri; resume/runs/clean onları da bulur. */
export function legacyWorkDirsFor(cfg: FlowloopConfig, root: string): string[] {
  return cfg.workDir ? [] : LEGACY_NAMES.map((n) => path.join(os.homedir(), `.${n}`, "work", path.basename(root)));
}

export function workDirsFor(cfg: FlowloopConfig, root: string): string[] {
  return [workDirFor(cfg, root), ...legacyWorkDirsFor(cfg, root)].filter((d) => fs.existsSync(d));
}

/**
 * .flowloop/ klasörünü projenin .gitignore'una ekler (dosya yoksa oluşturur).
 * Eski ".kgflow" / ".ekip" satırı varsa yerinde ".flowloop/" olarak değiştirir.
 * Dönüş: "created" | "added" | "renamed" | "exists"
 */
export function ensureGitignore(root: string): "created" | "added" | "renamed" | "exists" {
  const file = path.join(root, ".gitignore");
  const entry = `${FLOWLOOP_DIR}/`;
  const matches = (l: string, dir: string) => new RegExp(`^/?${dir.replace(".", "\\.")}/?(\\*\\*)?$`).test(l.trim());
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, `# flowloop (AI geliştirme akışı) yerel dosyaları\n${entry}\n`);
    return "created";
  }
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split("\n");
  if (lines.some((l) => matches(l, FLOWLOOP_DIR))) return "exists";
  const legacy = lines.findIndex((l) => LEGACY_NAMES.some((n) => matches(l, `.${n}`)));
  if (legacy >= 0) {
    lines[legacy] = entry;
    fs.writeFileSync(file, lines.join("\n"));
    return "renamed";
  }
  fs.writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}\n# flowloop (AI geliştirme akışı) yerel dosyaları\n${entry}\n`);
  return "added";
}

/**
 * Proje eski adla (.kgflow/kgflow.yaml ya da .ekip/ekip.yaml) kurulmuşsa .flowloop/flowloop.yaml'a taşır.
 * Sadece flowloop'un kendi klasörüne dokunur. Taşındıysa eski adı döner.
 */
export function migrateLegacyProject(root: string): string | undefined {
  const dir = path.join(root, FLOWLOOP_DIR);
  if (fs.existsSync(dir)) return undefined;
  for (const n of LEGACY_NAMES) {
    const legacy = path.join(root, `.${n}`);
    if (!fs.existsSync(legacy)) continue;
    fs.renameSync(legacy, dir);
    const oldYaml = path.join(dir, `${n}.yaml`);
    if (fs.existsSync(oldYaml) && !fs.existsSync(path.join(root, CONFIG_FILE))) fs.renameSync(oldYaml, path.join(root, CONFIG_FILE));
    return n;
  }
  return undefined;
}
