import type { FlowloopConfig } from "./config.js";
import { redact } from "./redact.js";
import { TEST_PLACEHOLDER, fillFiles, runConfigured, unrunnableTestProjects, type ExecResult } from "./git.js";

/**
 * Deterministik, İŞE ODAKLI kontroller.
 *
 * - Testler: sadece değişen dosyalarla ilgili testler çalışır.
 * - Tip kontrolü ve lint: projede zaten var olan hatalar sayılmaz. Base
 *   (dokunulmamış) kopyada aynı komut çalıştırılır; sadece bu işle GELEN
 *   hatalar bloklar.
 *
 * Satır/sütun numaraları ve klasör yolları normalize edilir; böylece kod
 * kaydığında eski hatalar "yeni" görünmez.
 */
export interface CheckResult {
  /** İlgili repo kontrolü ise reponun adı */
  repo?: string;
  name: "format" | "testler" | "tip" | "lint";
  status: "ok" | "fail" | "skip";
  summary: string;
  details?: string;
  /** Kontrol kodla değil ortamla ilgili bir nedenle çalışamadı (ör. Docker kapalı): developer'a gitmez, çalıştırma durur */
  env?: string;
}

export interface CheckRunner {
  run(command: string, cwd: string): ExecResult;
}
export const shellRunner: CheckRunner = { run: (c, cwd) => runConfigured(c, cwd) };

/**
 * Tip kontrolünde sadece HATA satırları sayılır ("error CS0103:", "error TS2322:", "error NETSDK1004:").
 * Uyarılar (ör. NuGet güvenlik uyarıları, ağ erişimine göre değişen NU1900) bloklamaz.
 */
const ISSUE = /\berror\s+[A-Z]{1,8}\d+\s*:|:\s*error\s*:/i;

/** Test ortamı hataları: kod değil makine sorunu (Docker kapalı vb.) */
const ENV_FAILURES: [RegExp, string][] = [
  [/DockerUnavailableException|Failed to connect to Docker endpoint|Cannot connect to the Docker daemon|docker\.sock.*(refused|no such file)/i, "Docker çalışmıyor (testler Docker/Testcontainers kullanıyor). Docker Desktop'ı başlatıp tekrar çalıştır."],
];
/** Test koşucusunun "hiç test bulunamadı/koşmadı" çıktıları */
const NO_TESTS = /No test is available|No test matches the given testcase filter|Total tests:\s*0\b|\b0 tests? (ran|passed|found)\b|No tests (were )?(found|ran)|Kullanılabilir test yok|Verilen test durumu filtresiyle eşleşen test yok/i;
/** dotnet test / vstest'in test koştuğunu gösteren özet satırları (İngilizce ve Türkçe) */
const RAN_TESTS = /Passed!|Failed!|Total tests:\s*[1-9]|Passed:\s*[1-9]|Failed:\s*[1-9]|Başarılı!|Başarısız!|Toplam test( sayısı)?:\s*[1-9]|Başarılı:\s*[1-9]/i;

/** Komut başarılı döndü ama hiç test koşmadı mı? (dotnet test eski biçim projelerde sessizce 0 test koşar) */
export function noTestsRan(command: string, output: string): boolean {
  if (NO_TESTS.test(output)) return true;
  if (/\bdotnet\s+test\b|vstest\.console/i.test(command)) return !RAN_TESTS.test(output);
  return false;
}

export function envFailure(output: string): string | undefined {
  return ENV_FAILURES.find(([re]) => re.test(output))?.[1];
}
/** Lint'te sadece HATA sayılır; uyarılar (ör. Prettier ile çakışan stil kuralları) bloklamaz. */
const LINT_ERROR = /\berror\b/i;
const LINT_SUMMARY = /^(✖|\d+ problems?\b)/;
const lintErrors = (lines: string[]) => lines.filter((l) => LINT_ERROR.test(l) && !LINT_SUMMARY.test(l));
/** Koşucunun toplam satırı ("Failed! - Failed: 3, Passed: 653 …"): sayılar ve süre her koşuda değişir, tek tek testlere bakılır */
const TEST_SUMMARY = /^(Failed!|Başarısız!)\s*-/;
/** Koşu yarıda kesildi: eksik liste base ile karşılaştırılamaz */
const TEST_ABORTED = /test run (was )?aborted|host process crashed|aborting test run/i;
const testFailures = (lines: string[]) => lines.filter((l) => TEST_FAIL.test(l) && !TEST_SUMMARY.test(l));
const TEST_FAIL = /(✕|✗|×|●\s|\bFAIL\b|\bnot ok\b|\bFailed\b)/;

export function normalize(output: string, roots: string[]): string[] {
  let s = output.replace(/\x1b\[[0-9;]*m/g, "");
  for (const r of roots) s = s.split(r + "/").join("").split(r).join("");
  return s
    .split("\n")
    .map((l) =>
      l
        .replace(/\[xUnit\.net [\d:.]+\]/g, "")
        .replace(/\[(<\s*)?\d+([.,]\d+)?\s*(ms|s|m|h)(\s+\d+\s*(ms|s|m))*\]/g, "")
        .replace(/\(\d+,\d+\)/g, "")
        .replace(/:\d+:\d+/g, "")
        .replace(/^\s*\d+:\d+\s+/, "")
        .replace(/\s+/g, " ")
        .replace(/\(\d+(\.\d+)?\s*m?s\)/g, "")
        .trim(),
    )
    .filter(Boolean);
}

/** after − base (çoklu küme farkı) */
export function newLines(after: string[], base: string[]): string[] {
  const counts = new Map<string, number>();
  for (const l of base) counts.set(l, (counts.get(l) ?? 0) + 1);
  const out: string[] = [];
  for (const l of after) {
    const c = counts.get(l) ?? 0;
    if (c > 0) counts.set(l, c - 1);
    else out.push(l);
  }
  return out;
}

const clip = (lines: string[], n = 40) => (lines.length > n ? [...lines.slice(0, n), `… (+${lines.length - n} satır)`] : lines).join("\n");

export class ScopedChecks {
  private typecheckBase?: string[];

  constructor(
    private cfg: FlowloopConfig,
    /** developer'ın çalıştığı kopya */
    private wt: string,
    /** dokunulmamış base kopya */
    private baseWt: string,
    private runner: CheckRunner = shellRunner,
  ) {}

  private roots() {
    return [this.wt, this.baseWt];
  }

  /** Developer turundan sonra formatter'ı sadece değişen dosyalarda çalıştırır. */
  format(files: string[]): CheckResult {
    const cmd = this.cfg.commands.format;
    if (!cmd || files.length === 0) return { name: "format", status: "skip", summary: "formatter yok" };
    const only = /\{\{files:[a-z0-9,]+\}\}/i.exec(cmd);
    if (only && !fillFiles(only[0], files, this.wt).trim()) return { name: "format", status: "skip", summary: "formatlanacak dosya türü değişmedi" };
    const r = this.runner.run(fillFiles(cmd, files, this.wt), this.wt);
    return r.code === 0
      ? { name: "format", status: "ok", summary: `${files.length} dosya formatlandı` }
      : { name: "format", status: "fail", summary: "formatter hata verdi", details: clip((r.stdout + r.stderr).split("\n")) };
  }

  tests(files: string[], baseFiles: string[]): CheckResult {
    const cmd = this.cfg.commands.testRelated;
    if (!cmd.trim()) return { name: "testler", status: "skip", summary: "test komutu tanımlı değil" };
    if (files.length === 0) return { name: "testler", status: "skip", summary: "değişen dosya yok" };
    if (TEST_PLACEHOLDER.test(cmd) && fillFiles("{{testFiles}}", files) === "") {
      return { name: "testler", status: "fail", summary: "bu işte hiç test dosyası değişmedi/eklenmedi" };
    }
    const filled = fillFiles(cmd, files, this.wt);
    const envCheck = (out: string): CheckResult | undefined => {
      const env = envFailure(out);
      return env ? { name: "testler", status: "fail", summary: `testler ortam yüzünden çalışmadı: ${env}`, env } : undefined;
    };
    if (!filled.trim()) {
      const classic = unrunnableTestProjects(files, this.wt);
      if (classic.length) {
        const why =
          process.platform === "win32"
            ? ".NET Framework projesi; MSBuild ya da vstest.console.exe bulunamadı (Visual Studio ya da Build Tools kur, veya FLOWLOOP_MSBUILD / FLOWLOOP_VSTEST ver)"
            : ".NET Framework, sadece Windows";
        return { name: "testler", status: "skip", summary: `testler bu makinede çalıştırılamıyor (${why}): ${classic.join(", ")} — doğrulanmadı, CI'da ya da elle doğrulanmalı` };
      }
      return { name: "testler", status: "fail", summary: "değişen test dosyalarının ait olduğu test projesi (.csproj) bulunamadı" };
    }
    const r = this.runner.run(filled, this.wt);
    if (r.code === 0) {
      if (noTestsRan(filled, r.stdout + "\n" + r.stderr)) {
        return {
          name: "testler",
          status: "fail",
          summary: `komut başarılı döndü ama HİÇ TEST KOŞMADI (${filled})`,
          details: "Filtre test sınıflarıyla eşleşmiyor olabilir (filtre test dosyasının adından üretilir: dosya adı = sınıf adı olmalı) ya da proje test koşucusu tarafından tanınmıyor.\n" + clip((r.stdout + "\n" + r.stderr).trim().split("\n").slice(-15)),
        };
      }
      return { name: "testler", status: "ok", summary: `ilgili testler geçti (${filled})` };
    }
    const env = envCheck(r.stdout + "\n" + r.stderr);
    if (env) return env;
    // Base'de de aynı testler kırmızı mıydı?
    const all = normalize(r.stdout + "\n" + r.stderr, this.roots());
    const after = testFailures(all);
    let base: string[] = [];
    let baseErrors: string[] = [];
    // .NET filtresi ad parçasıyla eşleşir: yeni OrderTests, eski LegacyOrderTests'i de koşturur. Bu yüzden base'de aynı
    // filtre çalışır (dosya base'de olmasa da); diğer koşucular olmayan dosyayı kabul etmediği için var olanlarla.
    const bf = /\{\{testFilter\}\}/.test(cmd) ? filled : baseFiles.length ? fillFiles(cmd, baseFiles, this.baseWt) : "";
    if (bf.trim()) {
      const b = this.runner.run(bf, this.baseWt);
      if (b.code !== 0) {
        const out = normalize(b.stdout + "\n" + b.stderr, this.roots());
        base = testFailures(out);
        baseErrors = out.filter((l) => ISSUE.test(l));
      }
    }
    // test projesi bu işten önce de derlenmiyordu: eski hata bu işi bloklamaz, ama test koşmadığı açıkça yazılır
    const errors = all.filter((l) => ISSUE.test(l));
    if (!after.length && errors.length && !newLines([...new Set(errors)], [...new Set(baseErrors)]).length) {
      return { name: "testler", status: "skip", summary: "test projesi bu işten önce de derlenmiyor; bu işin testleri koşturulamadı — doğrulanmadı", details: clip([...new Set(errors)], 10) };
    }
    const fresh = newLines(after, base);
    if (fresh.length === 0 && after.length > 0 && !TEST_ABORTED.test(r.stdout + "\n" + r.stderr)) {
      return { name: "testler", status: "ok", summary: "kırmızı testler base'de de aynı şekilde kırmızı (bu işle gelmedi)" };
    }
    const tail = (r.stdout + "\n" + r.stderr).trim().split("\n").slice(-60);
    return { name: "testler", status: "fail", summary: `ilgili testler kırmızı (${filled})`, details: clip(fresh.length ? fresh : tail, 60) };
  }

  typecheck(files: string[]): CheckResult {
    const cmd = this.cfg.commands.typecheck;
    if (!cmd) return { name: "tip", status: "skip", summary: "tip kontrolü yok" };
    if (!this.typecheckBase) {
      const b = this.runner.run(cmd, this.baseWt);
      this.typecheckBase = normalize(b.stdout + "\n" + b.stderr, this.roots()).filter((l) => ISSUE.test(l));
    }
    const a = this.runner.run(cmd, this.wt);
    const after = normalize(a.stdout + "\n" + a.stderr, this.roots()).filter((l) => ISSUE.test(l));
    const fresh = newLines(after, this.typecheckBase);
    // Base'de olmayan her hata bu işle gelmiştir; değişen dosyanın kullanıldığı başka
    // dosyalarda çıkan kırılmalar da dahil (ör. bir tip imzası değiştiyse).
    const inScope = fresh;
    void files;
    const baseCount = this.typecheckBase.length;
    if (inScope.length === 0) {
      return { name: "tip", status: "ok", summary: `yeni tip hatası yok (projede önceden var olan ${baseCount} hata kapsam dışı)` };
    }
    return { name: "tip", status: "fail", summary: `${inScope.length} YENİ tip hatası`, details: clip(inScope) };
  }

  lint(files: string[], baseFiles: string[]): CheckResult {
    const cmd = this.cfg.commands.lint;
    if (!cmd || files.length === 0) return { name: "lint", status: "skip", summary: "lint yok" };
    const a = this.runner.run(fillFiles(cmd, files, this.wt), this.wt);
    const after = lintErrors(normalize(a.stdout + "\n" + a.stderr, this.roots()));
    let base: string[] = [];
    if (baseFiles.length) {
      const b = this.runner.run(fillFiles(cmd, baseFiles, this.baseWt), this.baseWt);
      base = lintErrors(normalize(b.stdout + "\n" + b.stderr, this.roots()));
    }
    const fresh = newLines(after, base);
    if (fresh.length === 0) return { name: "lint", status: "ok", summary: `yeni lint hatası yok (değişen ${files.length} dosyada)` };
    return { name: "lint", status: "fail", summary: `${fresh.length} YENİ lint hatası`, details: clip(fresh) };
  }
}

/** Bloklayan tek şey kırmızı testler mi (tip, lint, format temiz; ortam sorunu yok) */
export function onlyTestsRed(results: CheckResult[]): boolean {
  const failed = results.filter((r) => r.status === "fail");
  return failed.length > 0 && failed.every((r) => r.name === "testler" && !r.env);
}

/** Kırmızı testlerin kısa anlatımı (onay ekranı ve Jira): test adları, yoksa kontrolün özeti */
export function redTestsText(results: CheckResult[]): string {
  return results
    .filter((r) => r.name === "testler" && r.status === "fail")
    .map((r) => {
      const names = [...new Set((r.details ?? "").split("\n").map((l) => /^(?:Failed|Başarısız|✕|✗|×|●|not ok \d+ -)\s+(.+)$/.exec(l.trim())?.[1]?.trim()).filter((x): x is string => !!x))];
      const what = names.length ? `${names.slice(0, 5).join(", ")}${names.length > 5 ? ` ve ${names.length - 5} test daha` : ""}` : r.summary;
      return `${r.repo ? `[${r.repo}] ` : ""}${what}`;
    })
    .join("; ");
}

/** Kontrol raporu (ajana ve Jira'ya gider): gizli bilgiler maskelenir */
export function renderReport(results: CheckResult[], opts: { personal?: boolean } = {}): string {
  const icon = { ok: "✅", fail: "❌", skip: "➖" } as const;
  return redact(results
    .map((r) => `${icon[r.status]} ${r.repo ? `[${r.repo}] ` : ""}${r.name}: ${r.summary}${r.details ? "\n```\n" + r.details + "\n```" : ""}`)
    .join("\n"), opts);
}
