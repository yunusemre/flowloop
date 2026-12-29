import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import type { Effort, FlowloopConfig } from "./config.js";
import { FLOWLOOP_DIR, modelFor } from "./config.js";
import type { RolePermissions } from "./policy.js";
import { readText } from "./platform.js";

/** review: döngünün sonundaki (ve PR'lardaki) dil bazlı kod incelemesi; PASS/FAIL vermez, bulgu listeler */
export type RoleName = "analist" | "developer" | "reviewer" | "review" | "committer";
export const ROLE_NAMES: RoleName[] = ["analist", "developer", "reviewer", "review", "committer"];

export const MCP_SERVER = "flowloop";
export const MUTANT_TOOLS = [`mcp__${MCP_SERVER}__mutant_reset`, `mcp__${MCP_SERVER}__mutant_test`];
/** flowloop'un kontrol araçları: komutu flowloop kurar, ajan çağırır (yapılandırılmış olanlar) */
export function checkToolNames(cfg: FlowloopConfig): string[] {
  return [
    "run_tests",
    ...(cfg.commands.typecheck ? ["typecheck"] : []),
    ...(cfg.commands.lint ? ["lint"] : []),
  ].map((t) => `mcp__${MCP_SERVER}__${t}`);
}

export interface RoleSpec {
  name: RoleName;
  persona: string;
  /** Rolün kural seti (system prompt'a eklenir); yoksa "" */
  ruleset: string;
  /** Kural setinin nereden geldiği */
  rulesetSource?: string;
  promptTemplate: string;
  perms: RolePermissions;
  model?: string;
  /** Akıl yürütme seviyesi; boşsa aracın varsayılanı */
  effort?: Effort;
  /** Şablonun nereden geldiği (yerleşik ya da proje override'ı) */
  source: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));
// dist/src/roles.js → paket kökü iki üstte
export const PACKAGE_ROOT = path.resolve(here, "..", "..");
const BUILTIN_ROLES_DIR = path.join(PACKAGE_ROOT, "templates", "roles");
const BUILTIN_RULESETS_DIR = path.join(PACKAGE_ROOT, "templates", "rulesets");

/**
 * Rol kural seti: .flowloop/rulesets/<rol>.md (proje) → templates/rulesets/<rol>.md (yerleşik).
 * Baştaki HTML yorumları (atıf/lisans notu) ajana gönderilmez.
 */
export function loadRuleset(root: string, name: RoleName): { text: string; source?: string } {
  const override = path.join(root, FLOWLOOP_DIR, "rulesets", `${name}.md`);
  const builtin = path.join(BUILTIN_RULESETS_DIR, `${name}.md`);
  const file = fs.existsSync(override) ? override : fs.existsSync(builtin) ? builtin : undefined;
  if (!file) return { text: "" };
  const text = readText(file).replace(/^(\s*<!--[\s\S]*?-->)+\s*/, "").trim();
  return { text, source: file === override ? path.relative(root, override) : "yerleşik" };
}

/**
 * Yapılandırmadaki bir komuttan izinli Bash önekini çıkarır: ilk yer
 * tutucuya kadar olan kısım. "npx jest --findRelatedTests {{files}}" →
 * "npx jest --findRelatedTests" (ajan sadece ilgili testleri koşabilir).
 */
export function commandPrefix(command: string): string {
  const cmd = command.trim();
  if (!cmd) return "";
  const idx = cmd.search(/\{\{/);
  return (idx >= 0 ? cmd.slice(0, idx) : cmd).trim().replace(/['"]$/, "").trim();
}

function prefixes(xs: string[]): string[] {
  return [...new Set(xs.map(commandPrefix).filter(Boolean))];
}

export function mcpToolNames(name: RoleName, cfg: FlowloopConfig): string[] {
  if (!cfg.mcp.roles.includes(name)) return [];
  return cfg.mcp.servers.flatMap((srv) => cfg.mcp.tools.map((t) => `mcp__${srv}__${t}`));
}

export function permissionsFor(name: RoleName, cfg: FlowloopConfig): RolePermissions {
  const p = basePermissions(name, cfg);
  return { ...p, tools: [...p.tools, ...mcpToolNames(name, cfg)] };
}

function basePermissions(name: RoleName, cfg: FlowloopConfig): RolePermissions {
  const c = cfg.commands;
  const extra = cfg.roles[name]?.extraBash ?? [];
  const related = cfg.related ?? [];
  const readAll = ["**", "run:**", ...related.map((r) => `@${r.name}:**`)];
  const relatedEdit = related.flatMap((r) => r.edit.map((e) => `@${r.name}:${e}`));
  const gitRead = ["git status", "git diff", "git log", "git show"];
  switch (name) {
    case "analist":
      return { tools: ["Read", "Glob", "Grep", "Edit", "Write"], read: readAll, edit: ["run:plan.md"], bash: [] };
    case "developer":
      return {
        tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "TodoWrite", ...checkToolNames(cfg)],
        read: readAll,
        // run:scope-request.md: kapsam dışı bir değişiklik gerekirse yazdığı talep (yetki vermez; insan karar verir)
        edit: [...cfg.paths.edit, ...relatedEdit, "run:scope-request.md"],
        // tip kontrolü developer'a açık değil: tüm proje çıktısı çok büyük; flowloop her turdan sonra yeni hataları kendisi raporlar
        bash: prefixes([c.testRelated, c.lint, c.format, "git status", "git diff", ...extra]),
      };
    case "reviewer": {
      const mut = cfg.mutation.enabled;
      return {
        tools: ["Read", "Glob", "Grep", "Bash", ...checkToolNames(cfg), ...(mut ? ["Edit", ...MUTANT_TOOLS] : [])],
        read: readAll,
        edit: mut ? ["run:mutant/**"] : [],
        bash: prefixes([c.testRelated, c.typecheck, c.lint, ...gitRead, ...extra]),
      };
    }
    case "review":
      return { tools: ["Read", "Glob", "Grep"], read: readAll, edit: [], bash: [] };
    case "committer":
      return {
        tools: ["Read", "Glob", "Grep", "Bash", "Write", "Edit"],
        read: readAll,
        // ilgili repoların commit mesajları dosyaya yazılır; commit'i flowloop atar
        edit: ["run:summary.md", ...related.map((r) => `run:commit-msg-${r.name}.txt`)],
        bash: prefixes([...gitRead, "git add", "git commit", ...extra]),
      };
  }
}

function parseRoleFile(file: string): { persona: string; body: string } {
  const text = readText(file);
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: '---' ile başlayan frontmatter bekleniyor`);
  const fm = (parseYaml(m[1]) ?? {}) as { persona?: string };
  if (!fm.persona) throw new Error(`${file}: frontmatter'da 'persona' zorunlu`);
  return { persona: String(fm.persona).trim(), body: m[2].trim() };
}

export function loadRoles(root: string, cfg: FlowloopConfig, o: { home?: string; backend?: string; backends?: Partial<Record<RoleName, string>> } = {}): Record<RoleName, RoleSpec> {
  const out = {} as Record<RoleName, RoleSpec>;
  for (const name of ROLE_NAMES) {
    const override = path.join(root, FLOWLOOP_DIR, "roles", `${name}.md`);
    const file = fs.existsSync(override) ? override : path.join(BUILTIN_ROLES_DIR, `${name}.md`);
    const { persona, body } = parseRoleFile(file);
    const rs = loadRuleset(root, name);
    out[name] = {
      name,
      persona,
      ruleset: rs.text,
      rulesetSource: rs.source,
      promptTemplate: body,
      perms: permissionsFor(name, cfg),
      model: modelFor(cfg, name, { home: o.home, backend: o.backends?.[name] ?? o.backend }).model,
      effort: name === "review" ? cfg.review.effort : undefined,
      source: file === override ? path.relative(root, override) : "yerleşik",
    };
  }
  return out;
}

/**
 * Basit şablon: {{anahtar}} ve {{#anahtar}}...{{/anahtar}} (değer boş değilse göster).
 */
export function render(template: string, vars: Record<string, string | boolean | undefined>): string {
  // {{#x}}…{{/x}}: x doluysa; {{^x}}…{{/x}}: x boşsa. İç içe bloklar için değişmeyene kadar tekrarlanır.
  let s = template;
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(/\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}\n?/g, (_m, kind: string, key: string, inner: string) =>
      (kind === "#") === !!vars[key] ? inner : "",
    );
  }
  s = s.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
    const v = vars[key];
    return v === undefined || v === false ? "" : String(v);
  });
  return s.replace(/\n{3,}/g, "\n\n").trim();
}
