import fs from "node:fs";
import path from "node:path";
import { systemAppend, type AgentRequest, type AgentResult, type AgentRunner, type Denial } from "./agent.js";
import { runStreaming, shellMutant, type HookContext } from "./cursor.js";
import { readText } from "./platform.js";
import { PACKAGE_ROOT } from "./roles.js";

/**
 * OpenAI Codex CLI ile ajan çalıştırıcı (`codex exec`).
 *
 * Yetkiler Claude ve Cursor'daki gibi kodla zorlanır: Codex her araç çağrısından önce (kabuk komutu,
 * apply_patch ile dosya değişikliği, MCP) PreToolUse hook'u olarak `codexhook.js`'i çalıştırır; aynı
 * `evaluate()` politikası karar verir. Hook bu çağrıya özel verilir (`-c hooks…`); kullanıcının
 * ~/.codex/config.toml'u (MCP sunucuları, profiller) yüklenmez, girişi (auth) kullanılır. Çalışma kopyasına
 * hiçbir dosya yazılmaz.
 *
 * Farklar: Codex dolar maliyeti bildirmez (token sayısı kaydedilir; bütçe yerine süre sınırı), web araması
 * ve alt ajanlar kapalıdır, mutasyon araçları kabuk komutu olarak verilir.
 */
export interface CodexOptions {
  bin: string;
  model?: string;
  timeoutMin: number;
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  network: boolean;
  extraArgs: string[];
}

/** TOML dizesi (tek satır, kaçışlı) */
const toml = (s: string) => JSON.stringify(s);

/** codex exec argümanları (test edilebilsin diye ayrı) */
export function codexArgs(o: CodexOptions, req: Pick<AgentRequest, "cwd" | "runRoot" | "extraDirs" | "model" | "resumeSessionId">, hookCommand: string, prompt: string): string[] {
  const model = req.model || o.model;
  const hooks = `hooks.PreToolUse=[{matcher=".*",hooks=[{type="command",command=${toml(hookCommand)},timeout=60}]}]`;
  const common = [
    "--json",
    "--skip-git-repo-check",
    // hook bu çağrı için verildi ve flowloop'un kendi betiği; kalıcı "güven" kaydı gerekmez
    "--dangerously-bypass-hook-trust",
    // kullanıcının config.toml'u (MCP sunucuları, onay ayarları) yüklenmez; giriş bilgisi yine kullanılır
    "--ignore-user-config",
    "--web-search", "disabled",
    "-c", 'approval_policy="never"',
    "-c", hooks,
    ...(o.sandbox === "workspace-write" ? ["-c", `sandbox_workspace_write.network_access=${o.network}`] : []),
    ...(model ? ["-m", model] : []),
    ...o.extraArgs,
  ];
  // exec seçenekleri (kum havuzu, klasörler) resume'dan önce verilir
  // (resume bunları kabul etmez; exec düzeyinde verilir)
  const scope = ["-s", o.sandbox, "-C", req.cwd, ...[req.runRoot, ...(req.extraDirs ?? [])].flatMap((d) => ["--add-dir", d])];
  // hafıza ve alt ajan tercihi yeni oturumda verilir; sürdürülen oturum aynı tercihle devam eder
  const fresh = ["--no-read-memories", "--no-subagents"];
  return req.resumeSessionId ? ["exec", ...scope, "resume", ...common, req.resumeSessionId, prompt] : ["exec", ...scope, ...fresh, ...common, prompt];
}

export class CodexAgentRunner implements AgentRunner {
  constructor(private opts: CodexOptions) {}

  async run(req: AgentRequest): Promise<AgentResult> {
    const ctlDir = path.join(req.runRoot, ".codex-ctl");
    fs.mkdirSync(ctlDir, { recursive: true });
    const denialsFile = path.join(ctlDir, `${req.role}-denials.ndjson`);
    const callsFile = path.join(ctlDir, `${req.role}-calls.log`);
    fs.rmSync(denialsFile, { force: true });
    fs.rmSync(callsFile, { force: true });

    const { perms, prompt: body } = shellMutant(req, ctlDir);
    const hookCtxFile = path.join(ctlDir, `${req.role}-hook.json`);
    const hookCtx: HookContext = { role: req.role, perms, policy: req.policy, denialsFile, callsFile };
    fs.writeFileSync(hookCtxFile, JSON.stringify(hookCtx));
    // hook çökerse Codex aracı çalıştırır (fail-open): kabuk sarmalayıcısı bunu reddine çevirir
    const hookScript = path.join(PACKAGE_ROOT, "dist", "src", "codexhook.js");
    const base = `"${process.execPath}" "${hookScript}" "${hookCtxFile}"`;
    const hookCommand = process.platform === "win32" ? base : `${base} || { echo "flowloop hook çalışamadı" >&2; exit 2; }`;
    // Codex'te ayrı system prompt yok: kurallar mesajın başına konur
    const prompt = req.resumeSessionId ? body : `${systemAppend(req)}\n\n${body}`;
    const args = codexArgs(this.opts, req, hookCommand, prompt);

    let lastAgent = "";
    let sessionId: string | undefined;
    let error: string | undefined;
    let completed = false;
    let toolCalls = 0;
    const usage = { input: 0, cached: 0, output: 0 };
    const r = await runStreaming(
      this.opts.bin,
      args,
      req.cwd,
      this.opts.timeoutMin * 60_000,
      (ev) => {
        const item = ev.item as Record<string, unknown> | undefined;
        switch (ev.type) {
          case "thread.started":
            if (typeof ev.thread_id === "string") sessionId = ev.thread_id;
            break;
          case "item.started":
            if (item?.type === "command_execution") {
              toolCalls++;
              req.log.detail(`  │ → Bash: ${String(item.command ?? "").replace(/^\/bin\/(ba)?sh -lc /, "").slice(0, 160)}`);
            }
            break;
          case "item.completed":
            if (item?.type === "agent_message" && typeof item.text === "string") {
              lastAgent = item.text;
              req.log.detail(`  │ ${item.text.replace(/\n/g, "\n  │ ")}`);
            } else if (item?.type === "file_change") {
              toolCalls++;
              const changes = Array.isArray(item.changes) ? (item.changes as { path?: string }[]) : [];
              req.log.detail(`  │ → Edit: ${changes.map((c) => c.path ?? "").join(", ").slice(0, 160)}`);
            } else if (item?.type === "tool_call") {
              toolCalls++;
            } else if (item?.type === "error" && item.severity !== "warning" && typeof item.message === "string") {
              error = item.message;
            }
            break;
          case "turn.completed": {
            completed = true;
            const u = (ev.usage ?? {}) as Record<string, number>;
            usage.input += u.input_tokens ?? 0;
            usage.cached += u.cached_input_tokens ?? 0;
            usage.output += (u.output_tokens ?? 0) + (u.reasoning_output_tokens ?? 0);
            break;
          }
          case "turn.failed":
            error = String((ev.error as { message?: string } | undefined)?.message ?? "Codex turu başarısız");
            break;
          case "error":
            error = String(ev.message ?? "Codex hata bildirdi");
            break;
        }
      },
      { OPENAI_API_KEY: process.env.OPENAI_API_KEY, CODEX_API_KEY: process.env.CODEX_API_KEY },
    );
    let ok = completed && !error;
    if (r.timedOut) {
      ok = false;
      error = `süre sınırı aşıldı (${this.opts.timeoutMin} dk)`;
    } else if (!ok && !error) {
      error = `Codex CLI çıkış kodu ${r.code}${r.stderr.trim() ? ": " + r.stderr.trim().split("\n").slice(-3).join(" / ") : ""}`;
    }
    // Güvenlik ağı: araç çağrıldı ama hook hiç çalışmadıysa yetkiler zorlanmamış demektir
    const hookCalls = fs.existsSync(callsFile) ? readText(callsFile).split("\n").filter(Boolean).length : 0;
    if (toolCalls > 0 && hookCalls === 0) {
      ok = false;
      error = "Codex hook'ları çalışmadı; rol yetkileri zorlanamadığı için sonuç kabul edilmedi (Codex CLI'yi güncelle: codex update)";
    }
    if (usage.input + usage.output) req.log.info(`  ${req.role}: Codex ${usage.input} girdi (${usage.cached} önbellekten) + ${usage.output} çıktı token`);
    const denials = readDenials(denialsFile);
    for (const d of denials) req.log.warn(`[${req.role}] reddedildi → ${d.tool}: ${d.input} (${d.reason})`);
    const model = req.model || this.opts.model;
    return { ok, text: lastAgent, costUsd: 0, sessionId, error, denials, models: [`codex:${model || "varsayılan"}`] };
  }
}

function readDenials(file: string): Denial[] {
  if (!fs.existsSync(file)) return [];
  return readText(file)
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Denial];
      } catch {
        return [];
      }
    });
}
