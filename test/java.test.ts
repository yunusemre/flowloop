import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ScopedChecks, envFailure, noTestsRan } from "../src/checks.js";
import { fillFiles, gitOk } from "../src/git.js";
import { detectProject } from "../src/tech.js";

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-java-"));
  for (const [k, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, k)), { recursive: true });
    fs.writeFileSync(path.join(root, k), v);
  }
  gitOk(["init", "-q"], root);
  gitOk(["add", "-A"], root);
  return root;
}

const POM = `<project>
  <parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>3.3.1</version></parent>
  <properties><java.version>21</java.version></properties>
  <dependencies>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-data-jpa</artifactId></dependency>
    <dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId></dependency>
    <dependency><groupId>org.assertj</groupId><artifactId>assertj-core</artifactId></dependency>
    <dependency><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId></dependency>
  </dependencies>
</project>`;

test("Java/Maven: Spring Boot projesi tanınır; komutlar sadece değişen test sınıflarını koşturur", () => {
  const root = repo({ "pom.xml": POM, mvnw: "#!/bin/sh\n", "src/main/java/a/Price.java": "", "src/test/java/a/PriceTest.java": "" });
  const d = detectProject(root);
  assert.equal(d.stack, "java");
  assert.equal(d.tech[0], "Java 21 · Maven");
  assert.ok(d.tech.includes("Spring Boot 3.3.1"));
  assert.ok(d.tech.includes("Test: JUnit 5, AssertJ"));
  assert.ok(d.tech.includes("Veri: JPA/Hibernate") && d.tech.includes("Lombok"));
  assert.equal(d.commands.typecheck, "./mvnw -B -ntp -q test-compile");
  assert.ok(d.readDeny.includes("**/application-*.yml"));
  const cmd = fillFiles(d.commands.testRelated, ["src/main/java/a/Price.java", "src/test/java/a/PriceTest.java", "src/test/java/a/TaxTest.java"], root);
  assert.equal(cmd, "./mvnw -B -ntp test -Dtest='PriceTest,TaxTest' -Dsurefire.failIfNoSpecifiedTests=false -DfailIfNoTests=false");
});

test("Java/Gradle: çok modüllü projede her test kendi modülünün görevinde; Kotlin tanınır", () => {
  const root = repo({
    "settings.gradle.kts": 'include("api", "core:domain")',
    "build.gradle.kts": 'plugins { kotlin("jvm") version "2.0.0"; id("org.springframework.boot") version "3.2.0" }\njava { toolchain { languageVersion.set(JavaLanguageVersion.of(17)) } }\ntasks.test { useJUnitPlatform() }',
    gradlew: "#!/bin/sh\n",
    "api/build.gradle.kts": 'dependencies { testImplementation("io.mockk:mockk:1.13.0") }',
    "core/domain/build.gradle.kts": "",
  });
  const d = detectProject(root);
  assert.equal(d.stack, "java");
  assert.equal(d.tech[0], "Java 17 · Gradle · 3 modül · Kotlin");
  assert.ok(d.tech.includes("Spring Boot 3.2.0"));
  assert.ok(d.tech.includes("Test: JUnit 5, MockK"));
  assert.equal(d.commands.typecheck, "./gradlew testClasses --console=plain -q");
  const cmd = fillFiles(d.commands.testRelated, ["api/src/test/kotlin/OrderTest.kt", "core/domain/src/test/java/x/MoneyTest.java", "core/domain/src/test/java/x/RateTest.java", "src/test/java/RootTest.java", "README.md"], root);
  assert.equal(cmd, "./gradlew ':api:test' --tests '*OrderTest' ':core:domain:test' --tests '*MoneyTest' --tests '*RateTest' ':test' --tests '*RootTest' --console=plain");
});

test("Angular: Karma ile sadece değişen spec'ler; tip kontrolü uygulama ve test tsconfig'iyle", () => {
  const root = repo({
    "package.json": JSON.stringify({ dependencies: { "@angular/core": "^19.2.0", rxjs: "~7.8.0", "@ngrx/store": "^19.0.0" }, devDependencies: { typescript: "~5.6.0", karma: "~6.4.0", "jasmine-core": "~5.1.0", eslint: "^9.0.0" } }),
    "angular.json": "{}",
    "tsconfig.json": "{}",
    "tsconfig.app.json": "{}",
    "tsconfig.spec.json": "{}",
  });
  const d = detectProject(root);
  assert.equal(d.stack, "angular");
  assert.equal(d.tech[0], "Angular 19.2.0 (angular.json)");
  assert.ok(d.tech.includes("Reaktif: RxJS 7.8.0") && d.tech.includes("State: NgRx 19.0.0"));
  assert.equal(d.commands.typecheck, "npx tsc --noEmit -p tsconfig.app.json ; npx tsc --noEmit -p tsconfig.spec.json");
  assert.equal(d.commands.lint, "npx eslint --quiet {{files}}");
  const cmd = fillFiles(d.commands.testRelated, ["src/app/cart/cart.component.ts", "src/app/cart/cart.component.spec.ts", "src/app/a.service.spec.ts"], root);
  assert.equal(cmd, "npx ng test --watch=false --browsers=ChromeHeadless --include 'src/app/cart/cart.component.spec.ts' --include 'src/app/a.service.spec.ts'");
});

test("Angular + Jest: Jest komutu kullanılır", () => {
  const root = repo({ "package.json": JSON.stringify({ dependencies: { "@angular/core": "18.0.0" }, devDependencies: { jest: "29.0.0", "jest-preset-angular": "14.0.0" } }) });
  const d = detectProject(root);
  assert.equal(d.stack, "angular");
  assert.match(d.commands.testRelated, /^npx jest --findRelatedTests/);
});

test("Maven/Gradle çıktıları: derleme hataları base ile karşılaştırılır, satır numarası kayması eski hatayı yeni göstermez", () => {
  const base = "[ERROR] /base/src/main/java/a/Old.java:[10,5] cannot find symbol\n[INFO] BUILD FAILURE";
  const after = "[ERROR] /wt/src/main/java/a/Old.java:[14,5] cannot find symbol\n[ERROR] /wt/src/main/java/a/Price.java:[3,9] incompatible types: String cannot be converted to int\ne: file:///wt/src/main/kotlin/A.kt:7:3 Unresolved reference: foo\n/wt/src/main/java/a/B.java:22: error: ';' expected";
  const runner = { run: (_c: string, cwd: string) => ({ code: 1, stdout: cwd === "/wt" ? after : base, stderr: "" }) };
  const r = new ScopedChecks({ commands: { typecheck: "mvn -q test-compile" } } as any, "/wt", "/base", runner).typecheck(["src/main/java/a/Price.java"]);
  assert.equal(r.status, "fail");
  assert.equal(r.summary, "3 YENİ tip hatası");
  assert.match(r.details!, /Price\.java incompatible types/);
  assert.match(r.details!, /A\.kt Unresolved reference/);
  assert.match(r.details!, /B\.java: error: ';' expected/);
  assert.doesNotMatch(r.details!, /Old\.java/);
});

test("Maven: filtre hiçbir testle eşleşmezse 'hiç test koşmadı'; ortam hataları tanınır", () => {
  const cmd = "mvn -B test -Dtest='PriceTest'";
  assert.equal(noTestsRan(cmd, "[INFO] BUILD SUCCESS"), true);
  assert.equal(noTestsRan(cmd, "[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0\n[INFO] BUILD SUCCESS"), false);
  assert.equal(noTestsRan("./gradlew ':test' --tests '*X'", "BUILD SUCCESSFUL"), false);
  assert.equal(noTestsRan("./gradlew ':test' --tests '*X'", "No tests found for given includes: [*X](--tests filter)"), true);
  assert.match(envFailure("Could not transfer artifact com.acme:lib:pom:1.0 from/to internal (https://repo.example.com): status code: 401, reason phrase: Unauthorized")!, /Maven\/Gradle/);
  assert.match(envFailure("> Could not GET 'https://repo.example.com/x.pom'. Received status code 403 from server: Forbidden")!, /Maven\/Gradle/);
  assert.match(envFailure("ERROR: JAVA_HOME is not set and no 'java' command could be found in your PATH.")!, /Java bulunamadı/);
  assert.equal(envFailure("expected: <401> but was: <200>"), undefined);
});
