import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SdkAgentRunner, type AgentRunner } from "./agent.js";
import type { FlowloopConfig } from "./config.js";
import { CodexAgentRunner } from "./codex.js";
import { CursorAgentRunner } from "./cursor.js";
import { parseModelPref, readUserConfig, type AgentKind } from "./config.js";
import { ROLE_NAMES, type RoleName } from "./roles.js";
import { readText, which } from "./platform.js";
import { getCredential } from "./secrets.js";

export type Backend = AgentKind;

/** Dolar maliyeti bildirmeyen araçlar (abonelik / token): bütçe yerine süre sınırı */
export const reportsCost = (b: string | undefined) => !b || b === "claude";
export const BACKEND_LABEL: Record<Backend, string> = { claude: "Claude (Agent SDK)", cursor: "Cursor CLI", codex: "Codex CLI" };

function onPath(bin: string): string | undefined {
  return which(bin);
}

/** Claude Agent SDK'nın kullanabileceği bir kimlik var mı (API anahtarı ya da Claude Code girişi)? */
export function claudeAvailable(home = os.homedir(), env = process.env): boolean {
  if (env.ANTHROPIC_API_KEY || env.CLAUDE_CODE_OAUTH_TOKEN || env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX) return true;
  if (fs.existsSync(path.join(home, ".claude", ".credentials.json"))) return true;
  // macOS'ta Claude Code girişi anahtar zincirinde durur; ~/.claude.json girişin yapıldığını gösterir
  const cfg = path.join(home, ".claude.json");
  if (fs.existsSync(cfg)) {
    try {
      const j = JSON.parse(readText(cfg)) as { oauthAccount?: unknown; primaryApiKey?: unknown };
      if (j.oauthAccount || j.primaryApiKey) return true;
    } catch {
      /* okunamadı */
    }
  }
  return false;
}

/** Cursor CLI'nin yolu: ayardaki bin → cursor-agent → agent (Cursor'a ait olduğu doğrulanır) */
export function findCursorBin(cfgBin = ""): string | undefined {
  if (cfgBin) return onPath(cfgBin) ?? (fs.existsSync(cfgBin) ? cfgBin : undefined);
  const ca = onPath("cursor-agent");
  if (ca) return ca;
  const a = onPath("agent");
  if (!a) return undefined;
  const h = spawnSync(a, ["--help"], { encoding: "utf8", timeout: 10_000 });
  return /cursor/i.test((h.stdout ?? "") + (h.stderr ?? "")) ? a : undefined;
}

/** Codex CLI'nin yolu: ayardaki bin → PATH'teki codex */
export function findCodexBin(cfgBin = ""): string | undefined {
  if (cfgBin) return onPath(cfgBin) ?? (fs.existsSync(cfgBin) ? cfgBin : undefined);
  return onPath("codex");
}

/** Codex girişi var mı: ChatGPT/API girişi (~/.codex/auth.json ya da CODEX_HOME) ya da API anahtarı */
export function codexLoggedIn(home = os.homedir(), env = process.env): boolean {
  if (env.OPENAI_API_KEY || env.CODEX_API_KEY) return true;
  return fs.existsSync(path.join(env.CODEX_HOME || path.join(home, ".codex"), "auth.json"));
}

export class BackendError extends Error {}

export function chooseBackend(cfg: FlowloopConfig, override?: string, home = os.homedir()): { backend: Backend; cursorBin?: string; reason: string } {
  const want = (override || cfg.agent) as "auto" | Backend;
  if (want === "claude") return { backend: "claude", reason: override ? "--agent claude" : "flowloop.yaml: agent: claude" };
  const cursorBin = findCursorBin(cfg.cursor.bin);
  if (want === "cursor") {
    if (!cursorBin) throw new BackendError("Cursor CLI bulunamadı. Kur: curl https://cursor.com/install -fsS | bash  (sonra: cursor-agent login)");
    return { backend: "cursor", cursorBin, reason: override ? "--agent cursor" : "flowloop.yaml: agent: cursor" };
  }
  if (want === "codex") {
    if (!findCodexBin(cfg.codex.bin)) throw new BackendError(CODEX_MISSING);
    return { backend: "codex", reason: override ? "--agent codex" : "flowloop.yaml: agent: codex" };
  }
  if (claudeAvailable(home) || getCredential("ANTHROPIC_API_KEY") || getCredential("CLAUDE_CODE_OAUTH_TOKEN")) return { backend: "claude", reason: "Claude erişimi bulundu" };
  if (cursorBin) return { backend: "cursor", cursorBin, reason: "Claude erişimi yok, Cursor CLI bulundu" };
  if (findCodexBin(cfg.codex.bin) && codexLoggedIn(home)) return { backend: "codex", reason: "Claude ve Cursor erişimi yok, Codex CLI bulundu" };
  throw new BackendError(
    "Ne Claude, ne Cursor, ne Codex erişimi bulundu. Kurmak için: flowloop setup (Codex için: npm i -g @openai/codex, sonra codex login)",
  );
}

const CODEX_MISSING = "Codex CLI bulunamadı. Kur: npm i -g @openai/codex  (sonra: codex login — ChatGPT hesabı ya da API anahtarı)";

/**
 * Rol başına araç: --agent (hepsi) → projede roles.<rol>.agent → bütün projeler için rol tercihi ("codex:…")
 * → projenin `agent`'ı (auto değilse) → bütün projeler için genel tercih → otomatik seçilen.
 * Örnek: developer Claude, reviewer Codex.
 */
export function backendsFor(cfg: FlowloopConfig, primary: Backend, override?: string, home = os.homedir()): Record<RoleName, Backend> {
  const user = readUserConfig(home).models ?? {};
  // genel tercih (ör. genel=codex) sadece projede `agent` seçilmemişse (auto) geçerli
  const userDefault = cfg.agent === "auto" ? parseModelPref(user.default).agent : undefined;
  // genel tercih başka bir araçsa, rol için yazılan düz model adı Claude demektir (genel=codex, developer=claude-opus-…)
  const roleAgent = (r: RoleName) => parseModelPref(user[r]).agent ?? (userDefault && user[r] ? "claude" : undefined);
  return Object.fromEntries(ROLE_NAMES.map((r) => [r, override ? primary : (cfg.roles[r]?.agent ?? roleAgent(r) ?? userDefault ?? primary)])) as Record<RoleName, Backend>;
}

/** Her isteği rolünün aracına yönlendirir */
export class RoutingRunner implements AgentRunner {
  constructor(private runners: Partial<Record<Backend, AgentRunner>>, readonly backends: Record<RoleName, Backend>) {}
  run(req: Parameters<AgentRunner["run"]>[0]) {
    const r = this.runners[this.backends[req.role]];
    if (!r) throw new BackendError(`${req.role} için araç hazır değil: ${this.backends[req.role]}`);
    return r.run(req);
  }
}

export function makeRunner(cfg: FlowloopConfig, b: Backend, cursorBin?: string): AgentRunner {
  if (b === "claude") return new SdkAgentRunner();
  if (b === "cursor") {
    const bin = cursorBin ?? findCursorBin(cfg.cursor.bin);
    if (!bin) throw new BackendError("Cursor CLI bulunamadı. Kur: curl https://cursor.com/install -fsS | bash  (sonra: cursor-agent login)");
    return new CursorAgentRunner({ bin, model: cfg.cursor.model, timeoutMin: cfg.cursor.timeoutMin, extraArgs: cfg.cursor.extraArgs });
  }
  const bin = findCodexBin(cfg.codex.bin);
  if (!bin) throw new BackendError(CODEX_MISSING);
  return new CodexAgentRunner({ bin, model: cfg.codex.model, timeoutMin: cfg.codex.timeoutMin, sandbox: cfg.codex.sandbox, network: cfg.codex.network, extraArgs: cfg.codex.extraArgs });
}

export function createRunner(cfg: FlowloopConfig, override?: string, home = os.homedir()): { runner: AgentRunner; backend: Backend; backends: Record<RoleName, Backend>; reason: string } {
  const c = chooseBackend(cfg, override, home);
  const backends = backendsFor(cfg, c.backend, override, home);
  const used = [...new Set(Object.values(backends))];
  const runners = Object.fromEntries(used.map((b) => [b, makeRunner(cfg, b, b === c.backend ? c.cursorBin : undefined)])) as Partial<Record<Backend, AgentRunner>>;
  const mixed = used.length > 1 || used[0] !== c.backend;
  const reason = mixed ? `${c.reason}; rol başına: ${ROLE_NAMES.filter((r) => backends[r] !== c.backend).map((r) => `${r} → ${backends[r]}`).join(", ")}` : c.reason;
  // bütün roller tek bir araçtaysa (ör. genel=codex) ana araç odur
  return { runner: used.length === 1 ? runners[used[0]]! : new RoutingRunner(runners, backends), backend: used.length === 1 ? used[0] : c.backend, backends, reason };
}
