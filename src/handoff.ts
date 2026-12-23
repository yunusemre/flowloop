import fs from "node:fs";
import path from "node:path";
import { FLOWLOOP_DIR } from "./config.js";
import { changedPaths, diffAgainst } from "./git.js";
import type { NoCode, Script } from "./nocode.js";

/**
 * Devir paketi: iş yarıda kalsa da elle yapılacak adım bıraksa da, bir insanın flowloop olmadan devam edebilmesi için
 * gereken her şey tek klasörde: <proje>/.flowloop/teslim/<çalıştırma>/ (git'e girmez, "clean" silmez).
 */
export interface HandoffRepo {
  name: string;
  wt: string;
  baseSha: string;
  exclude: string[];
}
export interface HandoffInput {
  /** Proje (ya da workspace) klasörü */
  root: string;
  id: string;
  title: string;
  jiraKey?: string;
  /** İş bitmediyse neden durduğu */
  reason?: string;
  branch?: string;
  /** Branch commit'lendi: patch uygulamak gerekmez */
  committed?: boolean;
  resumable?: boolean;
  repos: HandoffRepo[];
  noCode?: NoCode;
  manual: string[];
  /** Son kontrollerin ve reviewer'ın durumu */
  state: string[];
  planFile?: string;
  summaryFile?: string;
}

export const HANDOFF_DIR = path.join(FLOWLOOP_DIR, "teslim");
const MAX_FILE = 2_000_000;
const RUNNABLE = /\.(sql|sh|ps1|bat|cmd)$/i;
const EXT: Record<string, string> = { sql: "sql", tsql: "sql", plsql: "sql", bash: "sh", sh: "sh", shell: "sh", zsh: "sh", powershell: "ps1", ps1: "ps1", python: "py", py: "py", js: "js", javascript: "js", json: "json", yaml: "yaml", yml: "yaml", http: "http", xml: "xml" };

export const scriptExt = (s: Script) => EXT[s.lang.toLowerCase()] ?? "txt";
export function scriptName(s: Script, i: number): string {
  return `${i + 1}-script.${scriptExt(s)}`;
}

const sh = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/** Paketi yazar (varsa yeniler); DEVIR.md'nin yolunu döner */
export function writeHandoff(h: HandoffInput): string {
  const dir = path.join(h.root, HANDOFF_DIR, h.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const put = (rel: string, body: string | Buffer) => {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
    return rel;
  };

  const scripts: string[] = (h.noCode?.scripts ?? []).map((s, i) => put(path.join("scriptler", scriptName(s, i)), s.body.trimEnd() + "\n"));
  const changes: { repo: HandoffRepo; patch: string; files: string[] }[] = [];
  const many = h.repos.length > 1;
  for (const r of h.repos) {
    if (!fs.existsSync(r.wt)) continue;
    const patch = diffAgainst(r.wt, r.baseSha, r.exclude, { binary: true });
    if (!patch.trim()) continue;
    const files = diffAgainst(r.wt, r.baseSha, r.exclude, { names: true }).split("\0").filter(Boolean);
    for (const f of files) {
      const abs = path.join(r.wt, f);
      if (!fs.existsSync(abs) || !fs.lstatSync(abs).isFile() || fs.statSync(abs).size > MAX_FILE) continue;
      const body = fs.readFileSync(abs);
      put(path.join("dosyalar", many ? r.name : "", f), body);
      if (RUNNABLE.test(f)) scripts.push(put(path.join("scriptler", many ? r.name : "", f.replace(/\//g, "__")), body));
    }
    changes.push({ repo: r, patch: put(many ? `${r.name}.patch` : "degisiklikler.patch", patch), files });
  }
  if (h.planFile && fs.existsSync(h.planFile)) put("plan.md", fs.readFileSync(h.planFile));
  if (h.summaryFile && fs.existsSync(h.summaryFile)) put("ozet.md", fs.readFileSync(h.summaryFile));

  const manual = [...new Set([...(h.noCode?.manual ?? []), ...h.manual])];
  const target = `${h.branch ?? "devir"}-devir`;
  const L: string[] = [
    `# Devir: ${h.title}`,
    "",
    h.reason ? "**Durum: iş tamamlanmadı.** Aşağıdakilerle flowloop olmadan elle tamamlanabilir." : "**Durum: flowloop'un yapacağı kısım bitti.** Kalan adımlar elle yapılacak.",
    "",
    ...(h.jiraKey ? [`- Jira: ${h.jiraKey}`] : []),
    `- Çalıştırma: \`${h.id}\``,
    ...(h.committed && h.branch ? [`- Branch: \`${h.branch}\``] : []),
    ...(h.reason ? ["", "## Neden durdu", "", h.reason.trim()] : []),
    ...(h.noCode?.reason ? ["", "## Neden kod değişikliği yok", "", h.noCode.reason] : []),
    ...(manual.length ? ["", "## Elle yapılacaklar", "", ...manual.map((m) => `- [ ] ${m.replace(/\n/g, "\n  ")}`)] : []),
    ...(scripts.length
      ? ["", "## Çalıştırılacak script'ler", "", "flowloop bunları **çalıştırmadı**. Önce test ortamında dene.", "", ...scripts.map((s) => `- [${path.basename(s)}](${encodeURI(s.split(path.sep).join("/"))})`), ...(h.noCode?.files?.length ? ["", `Repodaki yeri (\`${h.branch}\` branch'inde): ${h.noCode.files.map((f) => `\`${f}\``).join(", ")}`] : [])]
      : []),
  ];
  if (changes.length) {
    L.push("", "## Kod değişiklikleri", "", "Değişen dosyaların son hâli `dosyalar/` klasöründe.");
    for (const c of changes) {
      L.push("", ...(many ? [`### ${c.repo.name}`, ""] : []), ...c.files.map((f) => `- \`${f}\``));
      if (h.committed) continue;
      L.push("", `Uygulamak için projenin kendi klasöründe${many ? ` (${c.repo.name})` : ""}:`, "", "```bash", "git fetch origin", `git switch -c ${sh(target)} ${c.repo.baseSha}`, `git apply --index ${sh(path.join(dir, c.patch))}`, "git commit", `git push -u origin ${sh(target)}`, "```");
    }
    if (h.committed) L.push("", "Bunlar branch'te commit'li; patch sadece yedek.");
  }
  if (h.state.length) L.push("", "## Kontrollerin durumu", "", ...h.state.map((s) => `- ${s.replace(/\s*\n\s*/g, " ")}`));
  if (h.reason && h.resumable) L.push("", "## flowloop ile sürdürmek istersen", "", "```bash", `flowloop resume ${h.id} -v`, "```", "", "Arayüzde aynı sohbette **Kaldığı yerden devam et**.");
  L.push("", "---", "Bu klasör sadece bu bilgisayardadır. Başkasına vermek için klasörü sıkıştırıp gönder.");
  return path.join(dir, put("DEVIR.md", L.join("\n") + "\n"));
}

/**
 * Derlemenin kendiliğinden değiştirdiği dosyaları (ör. repoda izlenen, build'in yeniden ürettiği XML) çalışma
 * kopyasından geri alır. Ölçüt: dosya, dokunulmamış base kopyada da değişmiş ve içeriği birebir aynı; yani farkı
 * bu iş değil derleme üretmiş.
 */
export function buildArtifacts(wt: string, baseWt: string, exclude: string[]): string[] {
  if (!fs.existsSync(baseWt)) return [];
  const inBase = new Set(changedPaths(baseWt, exclude));
  if (!inBase.size) return [];
  return changedPaths(wt, exclude).filter((p) => {
    if (!inBase.has(p)) return false;
    const [a, b] = [path.join(wt, p), path.join(baseWt, p)];
    if (!fs.existsSync(a) || !fs.existsSync(b) || !fs.lstatSync(a).isFile() || !fs.lstatSync(b).isFile()) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  });
}
