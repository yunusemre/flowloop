import { test } from "node:test";
import assert from "node:assert/strict";
import { ScopedChecks, envFailure, failureDigest, failureSignature, newLines, normalize, type CheckRunner, onlyTestsRed, redTestsText } from "../src/checks.js";
import { configSchema } from "../src/config.js";

const cfg = configSchema.parse({
  version: 2,
  commands: { testRelated: "jest --findRelatedTests {{files}}", typecheck: "tsc", lint: "eslint {{files}}", format: "prettier --write {{files}}" },
  paths: { edit: ["src/**"] },
});

/** cwd + komut önekine göre sahte çıktı döndüren koşucu */
function fake(map: Record<string, { code: number; out: string }>): CheckRunner & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    run(cmd, cwd) {
      calls.push(`${cwd}$ ${cmd}`);
      const key = Object.keys(map).find((k) => `${cwd}$ ${cmd}`.startsWith(k));
      const r = key ? map[key] : { code: 0, out: "" };
      return { code: r.code, stdout: r.out, stderr: "" };
    },
  };
}

test("normalize: satır/sütun ve kök klasör silinir", () => {
  const a = normalize("/w/wt/src/a.tsx(12,5): error TS2322: x\n/w/wt/src/a.tsx:3:1: error bad [rule]", ["/w/wt", "/w/base"]);
  assert.deepEqual(a, ["src/a.tsx: error TS2322: x", "src/a.tsx: error bad [rule]"]);
  assert.deepEqual(newLines(["a", "a", "b"], ["a"]), ["a", "b"]);
});

const many = (n: number, file = "src/old.tsx") => Array.from({ length: n }, (_, i) => `${file}(${i + 1},1): error TS2322: eski hata ${i}`).join("\n");

test("tip: projede var olan 200 hata bloklamaz, kod kaysa bile", () => {
  const shifted = Array.from({ length: 200 }, (_, i) => `src/old.tsx(${i + 40},1): error TS2322: eski hata ${i}`).join("\n");
  const r = new ScopedChecks(cfg, "/w/wt", "/w/base", fake({ "/w/base$ tsc": { code: 2, out: many(200) }, "/w/wt$ tsc": { code: 2, out: shifted } })).typecheck(["src/a.tsx"]);
  assert.equal(r.status, "ok");
  assert.match(r.summary, /200 hata kapsam dışı/);
});

test("tip: bu işle gelen hata (başka dosyada bile) bloklar", () => {
  const after = many(200) + "\nsrc/consumer.tsx(3,1): error TS2345: imza değişti";
  const r = new ScopedChecks(cfg, "/w/wt", "/w/base", fake({ "/w/base$ tsc": { code: 2, out: many(200) }, "/w/wt$ tsc": { code: 2, out: after } })).typecheck(["src/a.tsx"]);
  assert.equal(r.status, "fail");
  assert.match(r.details!, /consumer\.tsx: error TS2345/);
});

test("lint: sadece değişen dosyalar ve sadece yeni bulgular", () => {
  const base = "/w/base/src/a.tsx\n  3:1  error  eski  rule-a";
  const after = "/w/wt/src/a.tsx\n  9:1  error  eski  rule-a\n  10:2  error  yeni  rule-b";
  const runner = fake({ "/w/base$ eslint": { code: 1, out: base }, "/w/wt$ eslint": { code: 1, out: after } });
  const r = new ScopedChecks(cfg, "/w/wt", "/w/base", runner).lint(["src/a.tsx", "src/new.tsx"], ["src/a.tsx"]);
  assert.equal(r.status, "fail");
  assert.equal(r.details, "error yeni rule-b");
  assert.ok(runner.calls.some((c) => c === "/w/wt$ eslint 'src/a.tsx' 'src/new.tsx'"));
  assert.ok(runner.calls.some((c) => c === "/w/base$ eslint 'src/a.tsx'"));
});

test("lint: uyarılar bloklamaz, sadece yeni HATALAR sayılır", () => {
  const after = "/w/wt/src/a.tsx\n  9:1  warning  Missing trailing comma  comma-dangle\n\n✖ 1 problem (0 errors, 1 warning)";
  const runner = fake({ "/w/base$ eslint": { code: 0, out: "" }, "/w/wt$ eslint": { code: 0, out: after } });
  const r = new ScopedChecks(cfg, "/w/wt", "/w/base", runner).lint(["src/a.tsx"], ["src/a.tsx"]);
  assert.equal(r.status, "ok");
});

test("testler: sadece ilgili testler; base'de de aynı kırmızıysa bloklamaz", () => {
  const out = "FAIL src/old.test.ts\n  ✕ eski kırık test (5 ms)";
  const r = new ScopedChecks(cfg, "/w/wt", "/w/base", fake({ "/w/wt$ jest": { code: 1, out }, "/w/base$ jest": { code: 1, out: out.replace("5 ms", "9 ms") } })).tests(["src/a.ts"], ["src/a.ts"]);
  assert.equal(r.status, "ok");
  const r2 = new ScopedChecks(cfg, "/w/wt", "/w/base", fake({ "/w/wt$ jest": { code: 1, out: out + "\n  ✕ yeni test" }, "/w/base$ jest": { code: 1, out } })).tests(["src/a.ts"], ["src/a.ts"]);
  assert.equal(r2.status, "fail");
  assert.match(r2.details!, /yeni test/);
});

test("testFiles kullanan komutta test dosyası yoksa başarısız", () => {
  const c2 = configSchema.parse({ version: 2, commands: { testRelated: "node --test {{testFiles}}" }, paths: { edit: ["src/**"] } });
  const r = new ScopedChecks(c2, "/w/wt", "/w/base", fake({})).tests(["src/a.js"], []);
  assert.equal(r.status, "fail");
});

test("dotnet: süreler ve toplam satırı değişse de önceden kırmızı test bloklamaz; yeni kırmızı ve yarıda kesilen koşu bloklar", () => {
  const c = configSchema.parse({ version: 2, commands: { testRelated: "dotnet test" }, paths: { edit: ["src/**"] } });
  const out = (ms: string, sec: string, total: number, extra = "") =>
    `[xUnit.net 00:00:0${sec}]     App.Tests.MaskTests.Pads [FAIL]\n  Failed App.Tests.MaskTests.Pads [${ms}]\n${extra}Failed!  - Failed:     1, Passed:   ${total}, Skipped:     0, Total:   ${total + 1}, Duration: ${sec[0]} s - App.Tests.dll (net8.0)`;
  const check = (after: string) =>
    new ScopedChecks(c, "/w/wt", "/w/base", fake({ "/w/wt$ dotnet": { code: 1, out: after }, "/w/base$ dotnet": { code: 1, out: out("< 1 ms", "2.10", 652) } })).tests(["T/ATests.cs"], ["T/ATests.cs"]);
  assert.equal(check(out("1 s 20 ms", "0.81", 653)).status, "ok");
  const r = check(out("7 ms", "0.81", 653, "  Failed App.Tests.NewTests.Breaks [3 ms]\n"));
  assert.equal(r.status, "fail");
  assert.equal(r.details, "Failed App.Tests.NewTests.Breaks");
  assert.equal(redTestsText([r]), "App.Tests.NewTests.Breaks");
  assert.equal(check(out("7 ms", "0.81", 3) + "\nThe active test run was aborted. Reason: Test host process crashed").status, "fail");
});

test("sadece testler kırmızı mı", () => {
  const t = { name: "testler", status: "fail", summary: "x" } as const;
  assert.equal(onlyTestsRed([t, { name: "tip", status: "ok", summary: "" }]), true);
  assert.equal(onlyTestsRed([t, { name: "tip", status: "fail", summary: "" }]), false);
  assert.equal(onlyTestsRed([{ ...t, env: "Docker" }]), false);
  assert.equal(onlyTestsRed([]), false);
});

test("dotnet: yeni test sınıfının filtresi eski kırık sınıfla eşleşse de, base'de olmayan dosya için aynı filtre base'de koşar", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-filter-"));
  fs.mkdirSync(path.join(wt, "App.Tests"));
  fs.writeFileSync(path.join(wt, "App.Tests/App.Tests.csproj"), "<Project Sdk='x' />");
  const c = configSchema.parse({ version: 2, commands: { testRelated: 'dotnet test {{testProject}} --filter "{{testFilter}}"' }, paths: { edit: ["**"] } });
  const old = "  Failed App.Tests.LegacyOrderTests.Old [5 ms]";
  const run = (after: string, base: string) => new ScopedChecks(c, wt, "/w/base", fake({ [`${wt}$ dotnet`]: { code: 1, out: after }, "/w/base$ dotnet": { code: 1, out: base } })).tests(["App.Tests/OrderTests.cs"], []);
  assert.equal(run(old, old.replace("5 ms", "8 ms")).status, "ok");
  assert.equal(run(old + "\n  Failed App.Tests.OrderTests.New [1 ms]", old).details, "Failed App.Tests.OrderTests.New");
  // test projesi önceden de derlenmiyorsa bloklamaz; bu işle gelen derleme hatası bloklar
  const err = "App.Tests/Old.cs(3,1): error CS0103: eski";
  const skip = run(err, err.replace("3,1", "9,1"));
  assert.equal(skip.status, "skip");
  assert.match(skip.summary, /doğrulanmadı/);
  assert.equal(run(err + "\nApp.Tests/OrderTests.cs(1,1): error CS0246: yeni", err).status, "fail");
  assert.equal(run(err, "").status, "fail");
});

test("ortam/ayar hataları tanınır; sıradan hata ortam sayılmaz", () => {
  assert.match(envFailure("error NU1301: Unable to load the service index for source https://pkgs.example.com/nuget/v3/index.json.")!, /NuGet/);
  assert.match(envFailure("Response status code does not indicate success: 401 (Unauthorized).")!, /Paket deposuna/);
  assert.match(envFailure("npm ERR! code E401\nnpm ERR! Unable to authenticate")!, /npm/);
  assert.match(envFailure("sh: 1: csharpier: command not found")!, /Komut bulunamadı/);
  assert.match(envFailure("'npx' is not recognized as an internal or external command,")!, /Komut bulunamadı/);
  assert.match(envFailure("Could not execute because the specified command or file was not found.")!, /Komut bulunamadı/);
  assert.match(envFailure("Unrecognized command or argument 'format'")!, /Komut bulunamadı/);
  assert.equal(envFailure("error TS2322: Type 'string' is not assignable to type 'number'."), undefined);
  assert.equal(envFailure("AssertionError: expected 401 to equal 200"), undefined);
});

test("failureSignature: değişen dosyayı anan hata imzasız (kod hatası); anmayan hata aynı çıktıda aynı imza", () => {
  const fail = (details: string) => [{ name: "format" as const, status: "fail" as const, summary: "formatter hata verdi", details, command: "fmt" }];
  assert.equal(failureSignature(fail("src/a.ts(3,1): error"), ["src/a.ts"]), undefined);
  const a = failureSignature(fail("config okunamadi [12 ms]"), ["src/a.ts"]);
  assert.ok(a);
  assert.equal(failureSignature(fail("config okunamadi [40 ms]"), ["src/a.ts"]), a, "süre farkı imzayı değiştirmez");
  assert.notEqual(failureSignature(fail("baska hata"), ["src/a.ts"]), a);
  assert.equal(failureSignature([{ name: "lint", status: "ok", summary: "" }], []), undefined);
  assert.match(failureDigest(fail("satir1\nsatir2")), /Kontrol: format — formatter hata verdi\n {2}Komut {2}: fmt\n {2}Çıktı:\n {4}satir1\n {4}satir2/);
});
