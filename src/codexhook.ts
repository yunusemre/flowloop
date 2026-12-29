#!/usr/bin/env node
/**
 * Codex hook'u: Codex her araç çağrısından önce (PreToolUse) bu betiği çalıştırır.
 * Girdi (stdin) Codex'in hook JSON'u, argüman flowloop'un rol bağlamıdır (Cursor'unkiyle aynı biçim).
 * Karar flowloop'un politikasıyla (evaluate) verilir; bilinmeyen her şey reddedilir.
 *
 * Codex'te ayrı okuma/arama aracı yok: dosyalar kabukla okunur (cat, rg, sed -n…). Bu yüzden salt okuyan
 * bilinen komutlar, rolün okuma yetkisiyle (gizli dosyalar dahil) yol yol denetlenir; geri kalan her komut
 * rolün izinli kabuk komutlarıyla karşılaştırılır. Dosya değişiklikleri `apply_patch` yamasından okunur.
 *
 * Çıktı: red için {"hookSpecificOutput":{"permissionDecision":"deny",…}}; izinde boş çıktı.
 * Hook hata verirse Codex aracı çalıştırır (fail-open): bu yüzden her hata da red olarak yazılır.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import type { HookContext } from "./cursor.js";
import { evaluate, locate, rewriteAliasPaths, type Decision, type PolicyContext } from "./policy.js";
import { readText } from "./platform.js";
import { parseSimpleCommand } from "./shell.js";

type Json = Record<string, unknown>;
interface Check {
  tool: string;
  input: Json;
}
export type CodexMapping = { checks: Check[]; shown: string; search?: string[] } | { deny: string; shown: string } | { allow: string; shown: string };

/** Salt okuyan komutlar; değer alan seçenekleri (yol sanılmasın diye) ve yasak seçenekleri */
const READONLY: Record<string, { valueFlags?: string[]; banned?: RegExp; pattern?: boolean }> = {
  cat: {},
  head: { valueFlags: ["-n", "-c"] },
  tail: { valueFlags: ["-n", "-c"] },
  nl: {},
  wc: {},
  ls: {},
  stat: {},
  file: {},
  tree: { valueFlags: ["-L", "-I", "-P"] },
  // -exec / -delete gibi yazan ya da komut çalıştıran ifadeler yasak
  find: { valueFlags: ["-name", "-iname", "-path", "-ipath", "-type", "-maxdepth", "-mindepth", "-newer", "-size", "-mtime", "-regex", "-not"], banned: /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/ },
  // --pre başka bir program çalıştırır, -z sıkıştırılmış dosyaları açmak için program çalıştırır
  // gizli ve .gitignore'daki dosyaları da okutan seçenekler yasak: rg varsayılan olarak onları atlar (.env gibi)
  rg: { pattern: true, valueFlags: ["-e", "-f", "-g", "--glob", "-t", "--type", "-T", "--type-not", "-m", "--max-count", "-A", "-B", "-C", "-M", "-j", "--max-depth", "-d"], banned: /^(--pre|--pre-glob|-z|--search-zip|--hidden|-\.|-u+|--no-ignore[\w-]*|--unrestricted)(=|$)/ },
  // klasörde özyinelemeli grep gizli dosyaları da okur: rg kullanılır
  grep: { pattern: true, valueFlags: ["-e", "-f", "-m", "-A", "-B", "-C", "--include", "--exclude", "--exclude-dir"], banned: /^(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive|--dereference-recursive|--directories(=recurse)?|-d)$/ },
};

/** Komut salt okuyan bilinen bir komutsa okunan yollar; değilse undefined */
export function readOnlyPaths(command: string): { paths: string[] } | { deny: string } | undefined {
  const p = parseSimpleCommand(command);
  if (!p.ok) return undefined;
  const [cmd, ...args] = p.tokens;
  // sed sadece satır aralığı yazdırma: sed -n '10,40p' dosya (w/e komutları yazar ya da çalıştırır)
  if (cmd === "sed") {
    if (args[0] === "-n" && /^\d+(,\d+)?p$/.test(args[1] ?? "") && args.length >= 3 && args.slice(2).every((a) => !a.startsWith("-"))) return { paths: args.slice(2) };
    return undefined;
  }
  const spec = READONLY[cmd];
  if (!spec) return undefined;
  const paths: string[] = [];
  let patternSeen = !spec.pattern || args.some((a) => a === "-e" || a === "-f" || a.startsWith("--regexp") || a.startsWith("--file"));
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (spec.banned?.test(a)) return { deny: `${cmd} ${a} bu ortamda kullanılamaz (yazar ya da başka program çalıştırır)` };
    if (a === "--") continue;
    if (a.startsWith("-")) {
      if (spec.valueFlags?.includes(a)) {
        // -f dosyası da okunur
        if (a === "-f") paths.push(args[i + 1] ?? "");
        i++;
      }
      continue;
    }
    if (!patternSeen) {
      patternSeen = true;
      continue;
    }
    paths.push(a);
  }
  return { paths };
}

/**
 * rg ile klasörde arama: klasörün altında rg'nin okuyacağı (gizli olmayan, .gitignore'da olmayan) ve readDeny'a uyan
 * dosyalar `-g '!desen'` ile dışarıda bırakılmadıysa arama reddedilir. Aksi hâlde gizli dosyanın içeriği arama
 * sonucuyla okunabilirdi (ör. git'te izlenen appsettings.Production.json).
 */
export function secretsInSearch(command: string, dirs: string[], policy: PolicyContext): string | undefined {
  const p = parseSimpleCommand(command);
  if (!p.ok || p.tokens[0] !== "rg") return undefined;
  const excludes: string[] = [];
  for (let i = 1; i < p.tokens.length; i++) {
    const t = p.tokens[i];
    const v = t === "-g" || t === "--glob" ? p.tokens[++i] : t.startsWith("--glob=") ? t.slice(7) : undefined;
    if (v?.startsWith("!")) excludes.push(v.slice(1));
  }
  const excluded = (rel: string) => excludes.some((g) => picomatch(g, { dot: true, basename: !g.includes("/") })(rel));
  const found: string[] = [];
  for (const d of dirs) {
    const key = locate(policy, d);
    if (key === undefined || key.startsWith("run:")) continue;
    const m = /^@([^:]+):(.*)$/.exec(key);
    const extra = m ? policy.extraRoots?.find((x) => x.name === m[1]) : undefined;
    const root = extra ? extra.root : policy.repoRoot;
    const deny = extra?.readDeny ?? policy.readDeny;
    const sub = (m ? m[2] : key).replace(/^\.$/, "");
    if (!deny.length) continue;
    const ls = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "--", sub || "."], { cwd: root, encoding: "utf8" });
    const files = ls.status === 0 ? ls.stdout.split("\n").filter(Boolean) : [];
    const secret = picomatch(deny, { dot: true });
    for (const f of files) if (!f.split("/").some((seg) => seg.startsWith(".")) && secret(f) && !excluded(f)) found.push(f);
  }
  if (!found.length) return undefined;
  return `arama gizli dosyaları da okur (${found.slice(0, 3).join(", ")}${found.length > 3 ? ` ve ${found.length - 3} dosya daha` : ""}); daha dar bir klasörde ara ya da dışarıda bırak: ${[...new Set(found.map((f) => `-g '!${path.posix.basename(f)}'`))].slice(0, 3).join(" ")}`;
}

/** apply_patch yamasındaki dosyalar ve işlemleri */
export function patchFiles(patch: string): { path: string; op: "add" | "update" | "delete" | "move" }[] {
  const out: { path: string; op: "add" | "update" | "delete" | "move" }[] = [];
  for (const line of patch.replace(/\r/g, "").split("\n")) {
    const m = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line) ?? /^\*\*\* (Move) to: (.+)$/.exec(line);
    if (m) out.push({ path: m[2].trim(), op: m[1].toLowerCase() as "add" | "update" | "delete" | "move" });
  }
  return out;
}

/** Codex PreToolUse olayını flowloop'un denetimlerine çevirir */
export function mapCodexEvent(ev: Json, ctx: Pick<HookContext, "perms">): CodexMapping {
  const cwd = typeof ev.cwd === "string" ? ev.cwd : "";
  const abs = (p: string) => (path.isAbsolute(p) || !cwd ? p : path.join(cwd, p));
  const name = String(ev.tool_name ?? "");
  const input = (ev.tool_input && typeof ev.tool_input === "object" ? ev.tool_input : {}) as Json;
  if (String(ev.hook_event_name ?? "PreToolUse") !== "PreToolUse") return { deny: `beklenmeyen hook olayı: ${String(ev.hook_event_name)}`, shown: "" };

  if (name === "Bash" || name === "exec_command" || name === "shell") {
    const command = String(input.command ?? input.cmd ?? "");
    const ro = ctx.perms.tools.includes("Read") ? readOnlyPaths(command) : undefined;
    // rolün kabuk komutu olarak da izinliyse (ör. git diff) önce o; salt okuma, kabuğu olmayan roller için
    if (ro && !(ctx.perms.tools.includes("Bash") && evaluate(ctx.perms, { repoRoot: cwd, runRoot: cwd, readDeny: [], forbiddenFlags: {} }, "Bash", { command }).allow)) {
      if ("deny" in ro) return { deny: ro.deny, shown: command };
      const targets = ro.paths.length ? ro.paths : ["."];
      return {
        shown: command,
        search: targets.map(abs).filter((p) => !fs.existsSync(p) || fs.statSync(p).isDirectory()),
        checks: targets.map((t) => {
          const p = abs(t);
          const dir = fs.existsSync(p) && fs.statSync(p).isDirectory();
          return dir ? { tool: "Glob", input: { path: p } } : { tool: "Read", input: { file_path: p } };
        }),
      };
    }
    // kabuğu olmayan rol: anlaşılmayan komut için ayrıştırma nedeni daha yol gösterici
    if (!ctx.perms.tools.includes("Bash")) {
      const p = parseSimpleCommand(command);
      return { deny: p.ok ? `bu rol sadece okuyabilir; izinli komutlar: cat, head, tail, sed -n 'A,Bp', rg, grep, ls, find, wc` : `${p.reason}. Tek ve basit bir okuma komutu kullan (cat, rg, sed -n 'A,Bp', ls, find)`, shown: command };
    }
    return { checks: [{ tool: "Bash", input: { command } }], shown: command };
  }
  if (name === "apply_patch" || name === "Edit" || name === "Write") {
    const patch = String(input.command ?? input.patch ?? input.input ?? "");
    const files = patchFiles(patch);
    if (!files.length) return { deny: "apply_patch: yamada dosya bulunamadı", shown: patch.slice(0, 120) };
    const del = files.find((f) => f.op === "delete");
    if (del) return { deny: `dosya silinemez (${del.path}); silinecek dosyanın içeriğini tamamen boşalt, flowloop siler`, shown: del.path };
    return { checks: files.map((f) => ({ tool: "Write", input: { file_path: abs(f.path) } })), shown: files.map((f) => f.path).join(", ") };
  }
  if (name === "view_image") return { checks: [{ tool: "Read", input: { file_path: abs(String(input.path ?? "")) } }], shown: String(input.path ?? "") };
  // çalışan bir komutun çıktısını beklemek serbest; ona girdi yazmak (izin verilmemiş komut çalıştırmanın yolu) değil
  if (name === "write_stdin") return String(input.chars ?? "") ? { deny: "çalışan bir komuta girdi yazılamaz", shown: "" } : { allow: "çıktı bekleme", shown: "" };
  if (name === "update_plan" || name === "tool_search") return { allow: name, shown: "" };
  return { deny: `${name || "(adsız)"} aracı flowloop rollerinde kapalı`, shown: "" };
}

export function decideCodex(ctx: HookContext, ev: Json): { allow: boolean; reason: string; tool: string; input: string } {
  const m = mapCodexEvent(ev, ctx);
  const tool = String(ev.tool_name ?? "?");
  if ("deny" in m) return { allow: false, reason: m.deny, tool, input: m.shown };
  if ("allow" in m) return { allow: true, reason: m.allow, tool, input: m.shown };
  for (const c of m.checks) {
    const input = rewriteAliasPaths(ctx.policy, c.input) ?? c.input;
    // tek yazma aracı var; rolün yazma aracı Edit ise (reviewer, analist) onunla değerlendir
    const t = c.tool === "Write" && !ctx.perms.tools.includes("Write") && ctx.perms.tools.includes("Edit") ? "Edit" : c.tool;
    const d: Decision = evaluate(ctx.perms, ctx.policy, t, input);
    if (!d.allow) return { allow: false, reason: d.reason, tool: t, input: m.shown };
  }
  const leak = m.search?.length ? secretsInSearch(m.shown, m.search, ctx.policy) : undefined;
  if (leak) return { allow: false, reason: leak, tool: "Grep", input: m.shown };
  return { allow: true, reason: "flowloop policy", tool, input: m.shown };
}

function main(): void {
  const ctxFile = process.argv[2];
  let out: { allow: boolean; reason: string; tool: string; input: string };
  let ctx: HookContext | undefined;
  try {
    const ev = JSON.parse(fs.readFileSync(0, "utf8") || "{}") as Json;
    ctx = JSON.parse(readText(ctxFile)) as HookContext;
    out = decideCodex(ctx, ev);
    if (ctx.callsFile) fs.appendFileSync(ctx.callsFile, `${out.allow ? "allow" : "deny"} ${out.tool}\n`);
  } catch (e) {
    out = { allow: false, reason: `flowloop hook hatası: ${(e as Error).message}`, tool: "?", input: "" };
  }
  if (out.allow) return;
  if (ctx) {
    try {
      fs.appendFileSync(ctx.denialsFile, JSON.stringify({ role: ctx.role, tool: out.tool, input: out.input, reason: out.reason }) + "\n");
    } catch {
      /* kayıt yazılamadı; yine de reddet */
    }
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `Reddedildi: ${out.reason}. Başka bir yoldan deneme.` } }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) main();
