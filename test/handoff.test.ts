import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, gitOk } from "../src/git.js";
import { writeHandoff } from "../src/handoff.js";
import { dropBuildArtifacts } from "../src/orchestrator.js";

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-devir-"));
  for (const [k, v] of Object.entries(files)) W(root, k, v);
  gitOk(["init", "-q", "-b", "main"], root);
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"], root);
  gitOk(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "i"], root);
  return root;
}
const W = (root: string, rel: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body);
};

test("devir paketi: patch temiz kopyaya uygulanır; script'ler ve dosyalar tam", () => {
  const wt = repo({ "src/a.js": "1\n", "sil.txt": "x\n" });
  const baseSha = gitOk(["rev-parse", "HEAD"], wt);
  W(wt, "src/a.js", "2\n");
  W(wt, "db/scripts/güncelle 1.sql", "UPDATE x SET a = 1;\n");
  fs.rmSync(path.join(wt, "sil.txt"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flowloop-proje-"));
  const md = writeHandoff({ root, id: "is-1", title: "Başlık", reason: "Committer iptal etti", branch: "PROJ-1-x", resumable: true, manual: ["UAT'de çalıştır"], state: ["testler: geçti"], repos: [{ name: "p", wt, baseSha, exclude: [] }] });
  const dir = path.dirname(md);
  assert.equal(dir, path.join(root, ".flowloop", "teslim", "is-1"));
  const text = fs.readFileSync(md, "utf8");
  for (const x of [/iş tamamlanmadı/, /Committer iptal etti/, /- \[ \] UAT'de çalıştır/, /git apply --index/, /flowloop resume is-1/, /güncelle 1\.sql/]) assert.match(text, x);
  assert.equal(fs.readFileSync(path.join(dir, "scriptler", "db__scripts__güncelle 1.sql"), "utf8"), "UPDATE x SET a = 1;\n");
  assert.equal(fs.readFileSync(path.join(dir, "dosyalar", "src/a.js"), "utf8"), "2\n");
  // temiz kopya
  const clean = path.join(root, "clone");
  gitOk(["clone", "-q", wt, clean], root);
  assert.equal(git(["apply", "--index", path.join(dir, "degisiklikler.patch")], clean).code, 0);
  assert.equal(fs.readFileSync(path.join(clean, "src/a.js"), "utf8"), "2\n");
  assert.equal(fs.existsSync(path.join(clean, "sil.txt")), false);
});

test("derleme artığı: base'de de birebir aynı değişen dosya geri alınır; işin kendi değişikliği kalır", () => {
  const files = { "api.xml": "eski\n", "b.xml": "eski\n", "src/a.js": "1\n" };
  const [wt, base] = [repo(files), repo(files)];
  for (const r of [wt, base]) {
    W(r, "api.xml", "build\n");
    W(r, "uretilen.txt", "build\n");
  }
  W(wt, "b.xml", "build + iş\n");
  W(base, "b.xml", "build\n");
  W(wt, "src/a.js", "2\n");
  assert.deepEqual(dropBuildArtifacts(wt, base, []).sort(), ["api.xml", "uretilen.txt"]);
  assert.equal(fs.readFileSync(path.join(wt, "api.xml"), "utf8"), "eski\n");
  assert.equal(fs.existsSync(path.join(wt, "uretilen.txt")), false);
  assert.equal(fs.readFileSync(path.join(wt, "b.xml"), "utf8"), "build + iş\n");
  assert.equal(fs.readFileSync(path.join(wt, "src/a.js"), "utf8"), "2\n");
});
