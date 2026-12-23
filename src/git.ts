import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isWindows, readText, shellCommand, slashPath } from "./platform.js";
import { scrubEnv } from "./secrets.js";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function sh(cmd: string, args: string[], cwd: string, opts: { input?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): ExecResult {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    input: opts.input,
    env: opts.env ?? process.env,
    timeout: opts.timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? "", stderr: (r.stderr ?? "") + (r.error ? String(r.error) : "") };
}

/**
 * Yapılandırmadaki bir komut satırını (ör. "npm test") kabukta çalıştırır. Komut insan tarafından
 * yazıldı ama çalıştırdığı kod (testler) ajanın yazdığı kod olabilir; bu yüzden gizli bilgiler
 * varsayılan olarak ortamdan çıkarılır. Sadece bağımlılık kurulumu tam ortamla çalışır.
 */
export function runConfigured(command: string, cwd: string, timeoutMs = 15 * 60_000, opts: { fullEnv?: boolean } = {}): ExecResult {
  const env = opts.fullEnv ? { ...process.env } : scrubEnv(process.env);
  delete env.NODE_TEST_CONTEXT; // node --test içinden çağrıldığında iç içe test raporlamasını kapat
  // kontroller ve kurulum git hook'u kurmasın/çalıştırmasın (husky, Husky.Net): kopyalar git reposu olmayabilir
  env.HUSKY = "0";
  let shell: [string, string[]];
  try {
    shell = shellCommand(command);
  } catch (e) {
    return { code: 127, stdout: "", stderr: (e as Error).message };
  }
  return sh(shell[0], shell[1], cwd, { timeoutMs, env });
}

export function git(args: string[], cwd: string): ExecResult {
  return sh("git", args, cwd);
}

export function gitOk(args: string[], cwd: string): string {
  const r = git(args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} başarısız: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

export function headSha(cwd: string): string {
  return gitOk(["rev-parse", "HEAD"], cwd);
}

/** linkDirs gibi symlink'leri git işlemlerinin dışında tutmak için pathspec */
export function excludeSpec(exclude: string[] = []): string[] {
  return exclude.length ? ["--", ".", ...exclude.map((e) => `:(exclude)${e}`)] : [];
}

export function statusPorcelain(cwd: string, exclude: string[] = []): string[] {
  const r = git(["status", "--porcelain", "--untracked-files=all", ...excludeSpec(exclude)], cwd);
  if (r.code !== 0) throw new Error(`git status başarısız: ${r.stderr.trim()}`);
  return r.stdout
    .split("\n")
    .filter(Boolean);
}

/** Durum satırlarından dosya yollarını çıkarır (rename'de hedef yol). */
export function changedPaths(cwd: string, exclude: string[] = []): string[] {
  return statusPorcelain(cwd, exclude).map((l) => {
    const p = l.slice(3);
    const arrow = p.indexOf(" -> ");
    return (arrow >= 0 ? p.slice(arrow + 4) : p).replace(/^"|"$/g, "");
  });
}

/**
 * Index'i geçici dosyaya kopyalar ve DEĞİŞTİRİLME ZAMANINI KORUR. Git, index'le aynı saniyede
 * değişen dosyaları ("racy") içeriğine bakarak kontrol eder; kopyanın zamanı yeni olursa bu
 * kontrol atlanır ve aynı boyutta değişen bir dosya (ör. 10 → 20) değişmemiş sanılır.
 */
function copyIndex(src: string, dst: string): void {
  fs.copyFileSync(src, dst);
  const st = fs.statSync(src);
  fs.utimesSync(dst, st.atime, st.mtime);
}

/**
 * Çalışma ağacının (gitignore hariç, untracked dahil) içerik hash'i.
 * Gerçek index'e dokunmadan geçici bir index ile hesaplanır.
 */
export function workingTreeHash(cwd: string, exclude: string[] = []): string {
  const gitDir = gitOk(["rev-parse", "--absolute-git-dir"], cwd);
  const tmp = path.join(os.tmpdir(), `flowloop-index-${process.pid}-${Date.now()}`);
  try {
    const realIndex = path.join(gitDir, "index");
    if (fs.existsSync(realIndex)) copyIndex(realIndex, tmp);
    const env = { ...process.env, GIT_INDEX_FILE: tmp };
    // zaten yok sayılan yollar pathspec'te adlandırılırsa "git add" hata verir; onları çıkar
    const ex = exclude.filter((d) => git(["check-ignore", "-q", d], cwd).code !== 0);
    const add = sh("git", ["add", "-A", ...excludeSpec(ex)], cwd, { env });
    if (add.code !== 0) throw new Error(`tree hash: ${add.stderr}`);
    const w = sh("git", ["write-tree"], cwd, { env });
    if (w.code !== 0) throw new Error(`tree hash: ${w.stderr}`);
    return w.stdout.trim();
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Çalışma ağacının (untracked dahil) base'e göre farkı; gerçek index'e dokunmadan.
 * stat=true → dosya bazlı özet (git diff --stat)
 */
export function diffAgainst(cwd: string, base: string, exclude: string[] = [], opts: { stat?: boolean; color?: boolean; binary?: boolean; names?: boolean } = {}): string {
  const gitDir = gitOk(["rev-parse", "--absolute-git-dir"], cwd);
  const tmp = path.join(os.tmpdir(), `flowloop-diff-${process.pid}-${Date.now()}`);
  try {
    const realIndex = path.join(gitDir, "index");
    if (fs.existsSync(realIndex)) copyIndex(realIndex, tmp);
    const env = { ...process.env, GIT_INDEX_FILE: tmp };
    const ex = exclude.filter((d) => git(["check-ignore", "-q", d], cwd).code !== 0);
    sh("git", ["add", "-A", ...excludeSpec(ex)], cwd, { env });
    const args = ["diff", "--cached", ...(opts.color ? ["--color=always"] : ["--no-color"]), ...(opts.stat ? ["--stat=100"] : []), ...(opts.binary ? ["--binary", "--full-index", "--src-prefix=a/", "--dst-prefix=b/"] : []), ...(opts.names ? ["--name-only", "-z", "--no-renames"] : []), base];
    return sh("git", args, cwd, { env }).stdout;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function isIgnored(cwd: string, rel: string): boolean {
  return git(["check-ignore", "-q", rel], cwd).code === 0;
}

/** Değişen ve hâlâ var olan dosyalar (silinenler hariç). */
export function changedExisting(cwd: string, exclude: string[] = []): string[] {
  return changedPaths(cwd, exclude).filter((p) => fs.existsSync(path.join(cwd, p)));
}

/** Komuttaki {{files}} / {{testFiles}} yer tutucularını tek tırnaklı dosya listesiyle doldurur. */
export const TEST_FILE = /(^|\/)(__tests__|tests?)\/|[._-](test|spec)s?\.[cm]?[jt]sx?$|Tests?\.cs$/i;
/** Komutun sadece bu işin testlerini çalıştırdığını gösteren yer tutucular */
export const TEST_PLACEHOLDER = /\{\{(testFiles|testProject|testProjects|testFilter)\}\}/;

/** Bir dosyanın ait olduğu proje dosyası (.csproj vb.): en yakın üst klasördeki */
export function nearestProject(file: string, cwd: string, ext = [".csproj", ".fsproj", ".vbproj"]): string | undefined {
  let dir = path.dirname(file);
  for (;;) {
    const abs = path.join(cwd, dir);
    if (fs.existsSync(abs)) {
      const p = fs.readdirSync(abs).find((f) => ext.some((e) => f.endsWith(e)));
      if (p) return dir === "." ? p : path.join(dir, p);
    }
    if (dir === "." || dir === "/" || !dir) return undefined;
    dir = path.dirname(dir);
  }
}

/** .NET Framework (eski biçim) projesi mi: sadece Windows'ta derlenir/test edilir */
export function isClassicDotnetProject(project: string, cwd: string): boolean {
  try {
    return /<TargetFrameworkVersion>/.test(readText(path.join(cwd, project)));
  } catch {
    return false;
  }
}

/** .NET Framework testlerini Windows'ta koşturan araçlar (Visual Studio / Build Tools) */
export interface DotnetFxTools {
  msbuild: string;
  vstest: string;
}

let cachedFx: DotnetFxTools | null | undefined;
/**
 * MSBuild.exe ve vstest.console.exe: önce FLOWLOOP_MSBUILD / FLOWLOOP_VSTEST, yoksa vswhere ile
 * kurulu Visual Studio ya da Build Tools içinde aranır. Bulunamazsa undefined.
 */
export function findDotnetFxTools(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): DotnetFxTools | undefined {
  if (!isWindows(platform)) return undefined;
  if (cachedFx !== undefined) return cachedFx ?? undefined;
  const vswhere = path.win32.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const find = (pattern: string, extra: string[] = []) => {
    if (!fs.existsSync(vswhere)) return undefined;
    const r = sh(vswhere, ["-latest", "-products", "*", ...extra, "-find", pattern], os.homedir());
    return r.code === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) : undefined;
  };
  const msbuild = env.FLOWLOOP_MSBUILD || find("MSBuild\\**\\Bin\\MSBuild.exe", ["-requires", "Microsoft.Component.MSBuild"]);
  const vstest = env.FLOWLOOP_VSTEST || find("**\\TestPlatform\\vstest.console.exe");
  cachedFx = msbuild && vstest ? { msbuild, vstest } : null;
  return cachedFx ?? undefined;
}

/** Eski biçim projenin Debug çıktısındaki test DLL'i (repo-göreli, düz bölülü) */
export function classicTestDll(project: string, cwd: string): string {
  const xml = readText(path.join(cwd, project));
  const name = /<AssemblyName>([^<]+)<\/AssemblyName>/.exec(xml)?.[1]?.trim() || path.basename(project).replace(/\.[^.]+$/, "");
  // Debug koşullu PropertyGroup'taki OutputPath; yoksa bin/Debug/
  const debugGroup = /<PropertyGroup[^>]*Condition="[^"]*Debug[^"]*"[^>]*>([\s\S]*?)<\/PropertyGroup>/i.exec(xml)?.[1] ?? "";
  const out = (/<OutputPath>([^<]+)<\/OutputPath>/.exec(debugGroup)?.[1] ?? "bin\\Debug\\").trim();
  return slashPath(path.posix.join(slashPath(path.dirname(project)), slashPath(out), `${name}.dll`));
}

/**
 * Projeyi içeren solution'ın klasörü (repo-göreli, "" = kök). packages.config restore'u
 * paketleri solution'ın packages/ klasörüne kurar ve SolutionDir ister.
 */
export function solutionDirFor(project: string, cwd: string): string {
  const name = path.basename(project).toLowerCase();
  let dir = path.dirname(project);
  let fallback: string | undefined;
  for (;;) {
    const abs = path.join(cwd, dir);
    const slns = fs.existsSync(abs) ? fs.readdirSync(abs).filter((f) => /\.slnx?$/i.test(f)) : [];
    if (slns.some((f) => readText(path.join(abs, f)).toLowerCase().includes(name))) return dir === "." ? "" : slashPath(dir);
    if (slns.length && fallback === undefined) fallback = dir === "." ? "" : slashPath(dir);
    if (dir === "." || !dir || dir === path.dirname(dir)) break;
    dir = path.dirname(dir);
  }
  return fallback ?? "";
}

/**
 * .NET Framework test projesi için komut: MSBuild ile derle (packages.config dahil restore), vstest ile koştur.
 * `dotnet test` bu projelerde hiçbir test koşmadan başarılı döner.
 */
export function classicTestCommand(project: string, filter: string, cwd: string, tools: DotnetFxTools): string {
  const q = (f: string) => `'${slashPath(f).replace(/'/g, "'\\''")}'`;
  // SolutionDir çalışma anında kopyanın kendi yolundan hesaplanır (Git Bash: pwd -W → C:/...);
  // böylece komut mutasyon kopyasında da o kopyanın packages/ klasörünü kullanır
  const slnDir = solutionDirFor(project, cwd);
  const solutionDir = `"-p:SolutionDir=$(pwd -W)/${slnDir ? `${slnDir}/` : ""}"`;
  const build = `${q(tools.msbuild)} ${q(project)} -restore -p:RestorePackagesConfig=true ${solutionDir} -p:Configuration=Debug -v:q -nologo`;
  const run = `${q(tools.vstest)} ${q(classicTestDll(project, cwd))}${filter ? ` ${q(`/TestCaseFilter:${filter}`)}` : ""}`;
  return `${build} && ${run}`;
}

/**
 * Bu makinede çalıştırılamayan test projeleri: Windows dışında .NET Framework projeleri;
 * Windows'ta da MSBuild/vstest bulunamazsa.
 */
export function unrunnableTestProjects(files: string[], cwd: string, platform = process.platform, fx: () => DotnetFxTools | undefined = () => findDotnetFxTools(process.env, platform)): string[] {
  if (platform === "win32" && fx()) return [];
  const ps = new Set(files.filter((f) => TEST_FILE.test(f)).map((t) => nearestProject(t, cwd)).filter((p): p is string => !!p));
  return [...ps].filter((p) => isClassicDotnetProject(p, cwd));
}

/**
 * Komuttaki yer tutucuları doldurur:
 *   {{files}}        değişen dosyalar
 *   {{testFiles}}    bunlardan test olanlar
 *   {{testProjects}} test dosyalarının projeleri (.csproj), boşlukla
 *   {{testProject}}  komut her test projesi için ayrı çalışır (&& ile); {{testFilter}} o projedeki
 *                    test sınıflarına göre dotnet --filter ifadesi olur
 */
export function fillFiles(
  command: string,
  files: string[],
  cwd = process.cwd(),
  opts: { platform?: NodeJS.Platform; fx?: () => DotnetFxTools | undefined } = {},
): string {
  const platform = opts.platform ?? process.platform;
  const fx = opts.fx ?? (() => findDotnetFxTools(process.env, platform));
  const quote = (f: string) => `'${f.replace(/'/g, "'\\''")}'`;
  const tests = files.filter((f) => TEST_FILE.test(f));
  const byProject = new Map<string, string[]>();
  if (/\{\{test(Project|Projects|Filter)\}\}/.test(command)) {
    for (const t of tests) {
      const p = nearestProject(t, cwd);
      // .NET Framework projeleri Windows dışında (ya da Windows'ta MSBuild/vstest yoksa) çalıştırılamaz
      if (p && isClassicDotnetProject(p, cwd) && (platform !== "win32" || !fx())) continue;
      if (p) byProject.set(p, [...(byProject.get(p) ?? []), t]);
    }
  }
  // proje dosyası ya da test verisi (Test/ altındaki .csproj, .sql, .json) sınıf adı değildir: "X.Tests.csproj" bütün
  // projeyi koşturur. Kaynak dosya varsa filtre sadece onlardan üretilir.
  const sources = (fs_: string[]) => (fs_.some((f) => /\.(cs|fs|vb)$/i.test(f)) ? fs_.filter((f) => /\.(cs|fs|vb)$/i.test(f)) : fs_);
  const filter = (fs_: string[]) => [...new Set(sources(fs_).map((f) => path.basename(f).replace(/\.[^.]+$/, "")))].map((c) => `FullyQualifiedName~${c}`).join("|");
  const base = (cmd: string) =>
    cmd
      // {{files:cs,csproj}} → sadece bu uzantılardaki değişen dosyalar
      .replace(/\{\{files:([a-z0-9,]+)\}\}/gi, (_m, exts: string) => {
        const set = new Set(exts.toLowerCase().split(",").filter(Boolean));
        return files.filter((f) => set.has(path.extname(f).slice(1).toLowerCase())).map(quote).join(" ");
      })
      .replace(/\{\{files\}\}/g, files.map(quote).join(" "))
      .replace(/\{\{testFiles\}\}/g, tests.map(quote).join(" "))
      .replace(/\{\{testProjects\}\}/g, [...byProject.keys()].map(quote).join(" "));
  if (!/\{\{testProject\}\}/.test(command)) return base(command).replace(/\{\{testFilter\}\}/g, filter(tests));
  if (!byProject.size) return "";
  return [...byProject]
    .map(([p, fs_]) => {
      const tools = platform === "win32" && isClassicDotnetProject(p, cwd) ? fx() : undefined;
      if (tools) return classicTestCommand(p, filter(fs_), cwd, tools);
      return base(command).replace(/\{\{testProject\}\}/g, quote(p)).replace(/\{\{testFilter\}\}/g, filter(fs_));
    })
    .join(" && ");
}

/**
 * Başarısız bir komutun çıktısından gösterilecek satırlar: önce hata satırları (uyarılar değil),
 * sonra son birkaç satır. dotnet/npm yüzlerce uyarı basıp asıl hatayı arada bırakabiliyor.
 */
export function failureLines(output: string, max = 12): string[] {
  const lines = output.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  const isErr = (l: string) => /\berror\b|\bhata\b|ERR!|failed|fatal|too long|exception/i.test(l) && !/\bwarning\b|\bwarn\b/i.test(l);
  const errs = [...new Set(lines.filter(isErr))];
  const tail = lines.slice(-3).filter((l) => !errs.includes(l));
  if (!errs.length) return lines.slice(-max);
  const warns = lines.length - errs.length - tail.length;
  return [...errs.slice(0, max), ...(errs.length > max ? [`… ${errs.length - max} hata satırı daha`] : []), ...(warns > 0 ? [`(${warns} uyarı/bilgi satırı gizlendi)`] : []), ...tail];
}

/**
 * Commit hook'larının yardımcı dosyaları (husky / Husky.Net: .husky/_/husky.sh) git'te izlenmez; kurulum
 * komutuyla sadece asıl repo klasöründe oluşur. Worktree'de olmadıkları için hook "husky.sh: No such file"
 * diye düşer ve hiç commit atılamaz. Asıl repoda varsa kopyalanır, yoksa boş bir yardımcı yazılır (hook'un
 * kendi komutları yine çalışır). Dönen: hazırlanan klasörler.
 */
export function ensureHookHelpers(mainRoot: string, wt: string): string[] {
  const hooksDir = path.join(wt, ".husky");
  if (!fs.existsSync(hooksDir) || !fs.statSync(hooksDir).isDirectory()) return [];
  const refs = fs
    .readdirSync(hooksDir)
    .filter((f) => fs.statSync(path.join(hooksDir, f)).isFile())
    .some((f) => /_\/husky\.sh/.test(readText(path.join(hooksDir, f))));
  const helperDir = path.join(hooksDir, "_");
  if (!refs || fs.existsSync(path.join(helperDir, "husky.sh"))) return [];
  const fromMain = path.join(mainRoot, ".husky", "_");
  if (fs.existsSync(path.join(fromMain, "husky.sh"))) {
    fs.cpSync(fromMain, helperDir, { recursive: true });
  } else {
    fs.mkdirSync(helperDir, { recursive: true });
    fs.writeFileSync(path.join(helperDir, "husky.sh"), "#!/usr/bin/env sh\n# flowloop: husky kurulu değildi; hook'un kendi komutları çalışır\n", { mode: 0o755 });
  }
  // husky'nin kendi yaptığı gibi: klasör git'te görünmesin
  if (!fs.existsSync(path.join(helperDir, ".gitignore"))) fs.writeFileSync(path.join(helperDir, ".gitignore"), "*\n");
  return [path.relative(wt, helperDir) || helperDir];
}
