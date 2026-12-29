import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fillFiles, gitOk, unrunnableTestProjects } from "../src/git.js";
import { pickSolution } from "../src/tech.js";

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-dotnet-"));
  for (const [k, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, k)), { recursive: true });
    fs.writeFileSync(path.join(root, k), v);
  }
  return root;
}
const SDK = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>';
const CLASSIC = '<Project ToolsVersion="15.0"><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup></Project>';

test("{{testProject}}: her test projesi için ayrı komut, filtre o projenin test sınıflarından", () => {
  const root = repo({
    "A.Tests/A.Tests.csproj": SDK,
    "A.Tests/Geo/GeocodeTests.cs": "",
    "A.Tests/RouteTests.cs": "",
    "B.Tests/B.Tests.csproj": SDK,
    "B.Tests/SmsTests.cs": "",
    "A/Geo.cs": "",
  });
  const cmd = 'dotnet test {{testProject}} --no-restore --filter "{{testFilter}}"';
  const out = fillFiles(cmd, ["A/Geo.cs", "A.Tests/Geo/GeocodeTests.cs", "A.Tests/RouteTests.cs", "B.Tests/SmsTests.cs"], root);
  assert.equal(
    out,
    `dotnet test 'A.Tests/A.Tests.csproj' --no-restore --filter "FullyQualifiedName~GeocodeTests|FullyQualifiedName~RouteTests" && dotnet test 'B.Tests/B.Tests.csproj' --no-restore --filter "FullyQualifiedName~SmsTests"`,
  );
  assert.equal(fillFiles(cmd, ["A/Geo.cs"], root), "", "test dosyası yoksa komut boş");
  assert.equal(fillFiles("x {{testProjects}}", ["A.Tests/RouteTests.cs", "B.Tests/SmsTests.cs"], root), "x 'A.Tests/A.Tests.csproj' 'B.Tests/B.Tests.csproj'");
});

test(".NET Framework test projeleri Windows dışında çalıştırılmaz ve ayrıca bildirilir", () => {
  const root = repo({ "Old.Test/Old.Test.csproj": CLASSIC, "Old.Test/OldTests.cs": "", "New.Tests/New.Tests.csproj": SDK, "New.Tests/NewTests.cs": "" });
  const files = ["Old.Test/OldTests.cs", "New.Tests/NewTests.cs"];
  if (process.platform !== "win32") {
    assert.equal(fillFiles("dotnet test {{testProject}}", files, root), "dotnet test 'New.Tests/New.Tests.csproj'");
    assert.deepEqual(unrunnableTestProjects(files, root), ["Old.Test/Old.Test.csproj"]);
  }
  // Windows'ta MSBuild/vstest varsa koşturulur, yoksa bildirilir
  const tools = { msbuild: "C:\\VS\\MSBuild\\Current\\Bin\\MSBuild.exe", vstest: "C:\\VS\\TestPlatform\\vstest.console.exe" };
  assert.deepEqual(unrunnableTestProjects(files, root, "win32", () => tools), []);
  assert.deepEqual(unrunnableTestProjects(files, root, "win32", () => undefined), ["Old.Test/Old.Test.csproj"]);
});

test("Windows: .NET Framework testleri MSBuild + vstest ile koşturulur", () => {
  const OLD = '<Project ToolsVersion="15.0"><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion><AssemblyName>YNK.BL.Test</AssemblyName></PropertyGroup>' +
    '<PropertyGroup Condition=" \'$(Configuration)|$(Platform)\' == \'Debug|AnyCPU\' "><OutputPath>bin\\Debug\\</OutputPath></PropertyGroup></Project>';
  const root = repo({ "Old.Test/Old.Test.csproj": OLD, "Old.Test/GsmTests.cs": "", "New.Tests/New.Tests.csproj": SDK, "New.Tests/NewTests.cs": "" });
  const tools = { msbuild: "C:\\VS\\MSBuild.exe", vstest: "C:\\VS\\vstest.console.exe" };
  const out = fillFiles('dotnet test {{testProject}} --filter "{{testFilter}}"', ["Old.Test/GsmTests.cs", "New.Tests/NewTests.cs"], root, { platform: "win32", fx: () => tools });
  assert.equal(
    out,
    "'C:/VS/MSBuild.exe' 'Old.Test/Old.Test.csproj' -restore -p:RestorePackagesConfig=true \"-p:SolutionDir=$(pwd -W)/\" -p:Configuration=Debug -v:q -nologo && " +
      "'C:/VS/vstest.console.exe' 'Old.Test/bin/Debug/YNK.BL.Test.dll' '/TestCaseFilter:FullyQualifiedName~GsmTests' && " +
      "dotnet test 'New.Tests/New.Tests.csproj' --filter \"FullyQualifiedName~NewTests\"",
  );
  // solution alt klasördeyse SolutionDir oraya işaret eder
  const nested = repo({ "src/App.sln": 'Project("{X}") = "Old.Test", "Old.Test\\Old.Test.csproj"', "src/Old.Test/Old.Test.csproj": OLD, "src/Old.Test/GsmTests.cs": "" });
  assert.match(fillFiles("dotnet test {{testProject}}", ["src/Old.Test/GsmTests.cs"], nested, { platform: "win32", fx: () => tools }), /-p:SolutionDir=\$\(pwd -W\)\/src\/"/);
  // araç yoksa eski biçim proje atlanır
  assert.equal(fillFiles("dotnet test {{testProject}}", ["Old.Test/GsmTests.cs"], root, { platform: "win32", fx: () => undefined }), "");
});

test("komut başarılı ama hiç test koşmadıysa yakalanır", async () => {
  const { noTestsRan } = await import("../src/checks.js");
  assert.equal(noTestsRan("dotnet test 'A.csproj'", "  Determining projects to restore...\n  All projects are up-to-date for restore.\n"), true);
  assert.equal(noTestsRan("dotnet test 'A.csproj'", "No test matches the given testcase filter `FullyQualifiedName~X`"), true);
  assert.equal(noTestsRan("dotnet test 'A.csproj'", "Passed!  - Failed:     0, Passed:    21, Skipped:     0, Total:    21"), false);
  assert.equal(noTestsRan("dotnet test 'A.csproj'", "Başarılı!  - Başarısız:     0, Başarılı:    21"), false);
  assert.equal(noTestsRan("'C:/VS/vstest.console.exe' 'a.dll'", "Total tests: 21\n     Passed: 21"), false);
  assert.equal(noTestsRan("npm test -- a.test.ts", "ok"), false, "diğer koşucularda özet aranmaz");
});

test("birden fazla solution: .NET Framework içermeyen, CI'da geçen ve en çok projeli seçilir", () => {
  const root = repo({
    "Old.sln": '"Old\\Old.csproj"\n"Old2\\Old2.csproj"\n"Old3\\Old3.csproj"',
    "New.sln": '"New\\New.csproj"\n"New2\\New2.csproj"',
    "bitbucket-pipelines.yml": "- dotnet build New.sln",
  });
  const r = pickSolution(root, ["New.sln", "Old.sln"], new Set(["Old/Old.csproj"]));
  assert.equal(r.sln, "New.sln");
  assert.match(r.notes[0], /komutlar New\.sln ile çalışır.*Old\.sln \(3 proje, 1 \.NET Framework\)/);
  assert.deepEqual(pickSolution(root, ["Tek.sln"], new Set()), { sln: "Tek.sln", notes: [] });
});

test("tip kontrolü sadece hataları sayar; NuGet uyarıları ve 'Error occurred' metni bloklamaz", async () => {
  const { ScopedChecks } = await import("../src/checks.js");
  const base = "x.cs(1,1): error CS0103: eski hata\nA.csproj : warning NU1900: Error occurred while getting package vulnerability data";
  const after = base + "\nB.csproj : warning NU1903: Package 'Snappier' has a known high severity vulnerability\n    0 Error(s)\ny.cs(5,9): error CS0246: yeni hata";
  const runner = { run: (_c: string, cwd: string) => ({ code: 1, stdout: cwd === "/wt" ? after : base, stderr: "" }) };
  const c = new ScopedChecks({ commands: { typecheck: "dotnet build" } } as any, "/wt", "/base", runner);
  const r = c.typecheck(["y.cs"]);
  assert.equal(r.status, "fail");
  assert.equal(r.summary, "1 YENİ tip hatası");
  assert.match(r.details!, /CS0246/);
});

test("Docker kapalıysa testler ortam hatası olarak raporlanır (developer'a gitmez)", async () => {
  const { ScopedChecks, envFailure } = await import("../src/checks.js");
  assert.match(envFailure("DotNet.Testcontainers.Builders.DockerUnavailableException : Failed to connect to Docker endpoint")!, /Docker çalışmıyor/);
  assert.equal(envFailure("Assert.Equal() Failure"), undefined);
  const runner = { run: () => ({ code: 1, stdout: "Failed X [1 ms]\nFailed to connect to Docker endpoint at 'unix:///var/run/docker.sock'.", stderr: "" }) };
  const c = new ScopedChecks({ commands: { testRelated: "dotnet test {{testFiles}}" } } as any, "/wt", "/base", runner);
  const r = c.tests(["T/XTests.cs"], []);
  assert.equal(r.status, "fail");
  assert.match(r.env!, /Docker/);
});

test("mutant kopyası: kurulum bir kez çalışır, çıktısı korunur; mutasyon ve silinen dosyalar her reset'te temizlenir", async () => {
  const { MutantSandbox } = await import("../src/mutant.js");
  const { gitOk } = await import("../src/git.js");
  const root = repo({ "a.cs": "A", "b.cs": "B" });
  gitOk(["init", "-q"], root);
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"], root);
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "i"], root);
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mut-")), "m");
  const sb = new MutantSandbox(root, dir, () => "true", [], 60, "mkdir -p obj && echo x >> obj/restore.log");
  sb.reset();
  fs.writeFileSync(path.join(dir, "a.cs"), "MUTANT");
  fs.rmSync(path.join(root, "b.cs"));
  sb.reset();
  assert.equal(fs.readFileSync(path.join(dir, "a.cs"), "utf8"), "A", "mutasyon geri alındı");
  assert.equal(fs.existsSync(path.join(dir, "b.cs")), false, "silinen dosya kopyadan da silindi");
  assert.equal(fs.readFileSync(path.join(dir, "obj/restore.log"), "utf8"), "x\n", "kurulum bir kez çalıştı, çıktısı korundu");
});

test("{{files:cs,csproj}} sadece o uzantıları verir; eşleşen yoksa format atlanır", async () => {
  const { ScopedChecks } = await import("../src/checks.js");
  assert.equal(fillFiles("x {{files:cs,csproj}}", ["a.cs", "b.json", "c/D.CSPROJ"], "/"), "x 'a.cs' 'c/D.CSPROJ'");
  const runs: string[] = [];
  const c = new ScopedChecks({ commands: { format: "dotnet csharpier format {{files:cs}}" } } as any, "/wt", "/base", { run: (cmd: string) => (runs.push(cmd), { code: 0, stdout: "", stderr: "" }) });
  assert.equal(c.format(["appsettings.json"]).status, "skip");
  assert.equal(runs.length, 0);
  assert.equal(c.format(["a.cs"]).status, "ok");
  assert.deepEqual(runs, ["dotnet csharpier format 'a.cs'"]);
});

test("kontrol komutları HUSKY=0 ile çalışır (kopyalarda git hook'u kurulmaz)", async () => {
  const { runConfigured } = await import("../src/git.js");
  assert.equal(runConfigured('printf %s "$HUSKY"', os.tmpdir()).stdout, "0");
});

test("CSharpier uzantıları commit hook'unun (Husky.Net) include listesinden gelir; .csproj hook'ta yoksa formatlanmaz", async () => {
  const { csharpierExtensions } = await import("../src/tech.js");
  const runner = `{
    "tasks": [
      { "name": "commit-message", "group": "commit-msg", "command": "dotnet", "args": ["husky", "exec", "x.csx"] },
      { "name": "Run csharpier", "group": "pre-commit", "command": "dotnet", "args": [ "csharpier", "format", "\${staged}" ],
        "include": [ "**/*.cs", "**/*.csx", "**/*.json", "**/*.slnx", "**/*.xml", "**/*.xaml" ] }
      // .NET Core geçişi sonrası
      //{ "name": "format code" }
    ]
  }`;
  assert.deepEqual(csharpierExtensions(runner), ["cs", "csx", "slnx", "xml", "xaml"]);
  assert.deepEqual(csharpierExtensions(""), ["cs", "csx"]);
});

test("test filtresi .csproj ve veri dosyalarından üretilmez; sadece .csproj değiştiyse proje yine koşar", () => {
  const root = repo({ "Test/App.Tests/App.Tests.csproj": "<Project Sdk='x' />", "Test/App.Tests/PriceTests.cs": "" });
  const cmd = 'dotnet test {{testProject}} --filter "{{testFilter}}"';
  assert.equal(fillFiles(cmd, ["Test/App.Tests/App.Tests.csproj", "Test/App.Tests/PriceTests.cs", "Test/App.Tests/data.sql"], root), `dotnet test 'Test/App.Tests/App.Tests.csproj' --filter "FullyQualifiedName~PriceTests"`);
  assert.equal(fillFiles(cmd, ["Test/App.Tests/App.Tests.csproj"], root), `dotnet test 'Test/App.Tests/App.Tests.csproj' --filter "FullyQualifiedName~App.Tests"`);
});

test("etkilenen projeler: değişen dosyanın projesi + ona referans verenlerin kökleri; geniş etkili dosyada hepsi", async () => {
  const { affectedDotnetProjects, fillProject } = await import("../src/git.js");
  const ref = (...r: string[]) => `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>${r.map((x) => `<ProjectReference Include="${x}" />`).join("")}</ItemGroup></Project>`;
  const root = repo({
    "App.sln": '"src\\Core\\Core.csproj"\n"src\\Api\\Api.csproj"\n"src\\Worker\\Worker.csproj"\n"test\\Api.Tests\\Api.Tests.csproj"\n"src\\Tools\\Tools.csproj"',
    "src/Core/Core.csproj": SDK,
    "src/Core/Price.cs": "",
    "src/Api/Api.csproj": ref("..\\Core\\Core.csproj"),
    "src/Api/OrderController.cs": "",
    "src/Worker/Worker.csproj": ref("../Core/Core.csproj"),
    "test/Api.Tests/Api.Tests.csproj": ref("..\\..\\src\\Api\\Api.csproj"),
    "src/Tools/Tools.csproj": SDK,
    "src/Tools/Tool.cs": "",
    "src/Legacy/Legacy.csproj": CLASSIC,
    "src/Legacy/Old.cs": "",
    "README.md": "",
  });
  // Core değişti: Api, Worker ve Api.Tests etkilenir; kökler Api.Tests (Api ve Core'u da derler) ve Worker
  assert.deepEqual(affectedDotnetProjects(["src/Core/Price.cs"], root), ["src/Worker/Worker.csproj", "test/Api.Tests/Api.Tests.csproj"]);
  // Tools'a kimse referans vermiyor: sadece o; belge değişikliği kapsamı genişletmez
  assert.deepEqual(affectedDotnetProjects(["src/Tools/Tool.cs", "README.md"], root), ["src/Tools/Tools.csproj"]);
  // geniş etkili dosya ya da projesiz kaynak: hesaplanmaz
  assert.equal(affectedDotnetProjects(["src/Tools/Tool.cs", "Directory.Build.props"], root), undefined);
  assert.equal(affectedDotnetProjects(["App.sln"], root), undefined);
  assert.equal(affectedDotnetProjects(["Loose.cs"], root), undefined);
  assert.equal(affectedDotnetProjects(["src/Core/Price.cs"], root, { max: 1 }), undefined, "çok kök: hepsi derlenir");
  // solution verilirse dışındaki proje (ör. .NET Framework) derlenmez
  assert.equal(affectedDotnetProjects(["src/Legacy/Old.cs"], root, { solution: "App.sln" }), undefined);

  const cmd = "dotnet build {{project:App.sln}} --no-restore";
  assert.deepEqual(fillProject(cmd, ["src/Tools/Tool.cs"], root, "darwin"), { command: "dotnet build 'src/Tools/Tools.csproj' --no-restore", projects: ["src/Tools/Tools.csproj"] });
  assert.equal(fillProject(cmd, ["src/Core/Price.cs"], root, "darwin").command, "dotnet build 'src/Worker/Worker.csproj' --no-restore ; dotnet build 'test/Api.Tests/Api.Tests.csproj' --no-restore");
  assert.deepEqual(fillProject(cmd, ["Directory.Build.props"], root, "darwin"), { command: "dotnet build App.sln --no-restore" });
  assert.deepEqual(fillProject("dotnet build {{project:}} -nologo", ["x.props"], root, "darwin"), { command: "dotnet build -nologo" });
  assert.deepEqual(fillProject("npx tsc --noEmit", ["a.ts"], root), { command: "npx tsc --noEmit" });
});

test("tip kontrolü etkilenen projelerle: base'de aynı projeler derlenir, özet kaç proje derlendiğini yazar", async () => {
  const { ScopedChecks } = await import("../src/checks.js");
  const root = repo({ "App.sln": '"A\\A.csproj"\n"B\\B.csproj"', "A/A.csproj": SDK, "A/X.cs": "", "B/B.csproj": SDK });
  const seen: string[] = [];
  const runner = { run: (c: string, cwd: string) => (seen.push(`${cwd === root ? "wt" : "base"}: ${c}`), { code: 0, stdout: "", stderr: "" }) };
  const c = new ScopedChecks({ commands: { typecheck: "dotnet build {{project:App.sln}} -nologo" } } as any, root, "/base", runner);
  const r = c.typecheck(["A/X.cs"]);
  assert.equal(r.status, "ok");
  assert.match(r.summary, /sadece etkilenen 1 proje derlendi/);
  assert.deepEqual(seen, ["base: dotnet build 'A/A.csproj' -nologo", "wt: dotnet build 'A/A.csproj' -nologo"]);
  c.typecheck(["A/X.cs"]);
  assert.equal(seen.filter((s) => s.startsWith("base")).length, 1, "aynı komutta base bir kez derlenir");
  c.typecheck(["App.sln"]);
  assert.deepEqual(seen.slice(-2), ["base: dotnet build App.sln -nologo", "wt: dotnet build App.sln -nologo"]);
});

test("mutasyon test sınırı: çalıştırma başına en fazla maxRuns koşu; sınır dolunca test çalışmaz, reviewer'a ne yapacağı söylenir", async () => {
  const { MutantSandbox, mutantRunsFile } = await import("../src/mutant.js");
  const src = repo({ "a.txt": "x" });
  gitOk(["init", "-q"], src);
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-mut-")), "mutant");
  const sb = new MutantSandbox(src, dir, () => "true", [], 30, "", 2);
  sb.reset();
  assert.equal(sb.test().code, 0);
  assert.equal(sb.test().code, 0);
  assert.equal(sb.runsSoFar(), 2);
  const third = sb.test();
  assert.equal(third.code, -1);
  assert.match(third.output, /Mutasyon test sınırı doldu \(bu çalıştırmada 2 koşu; flowloop\.yaml → mutation\.maxRuns\)[\s\S]*FAIL verme/);
  assert.equal(fs.readFileSync(mutantRunsFile(dir), "utf8").trim().split("\n").length, 2, "sınırdan sonra koşu kaydedilmez");
  // 0 = sınırsız
  const free = new MutantSandbox(src, dir, () => "true", [], 30, "", 0);
  assert.equal(free.test().code, 0);
});
