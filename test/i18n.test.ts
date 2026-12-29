import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

// dist/test/i18n.test.js → paket kökü
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const html = fs.readFileSync(path.join(ROOT, "templates", "ui", "index.html"), "utf8");
const script = html.split("<script>")[1].split("</script>")[0];
const markup = html.split("<body>")[1].split("<script>")[0];

/** Sayfadaki İngilizce sözlük (anahtar = Türkçe metin) */
function dictionary(): Record<string, string> {
  const m = /const EN = (\{[\s\S]*?\n {2}\});/.exec(script);
  assert.ok(m, "sayfada EN sözlüğü yok");
  return vm.runInNewContext(`(${m[1]})`) as Record<string, string>;
}
const unescape = (s: string) => s.replace(/\\(["\\'n])/g, (_m, c: string) => (c === "n" ? "\n" : c));

test("i18n: koddaki her T(\"…\") metninin İngilizcesi var", () => {
  const EN = dictionary();
  const keys = [...script.matchAll(/\bT\("((?:[^"\\]|\\.)*)"/g)].map((m) => unescape(m[1]));
  assert.ok(keys.length > 150, `beklenenden az çevrilen metin: ${keys.length}`);
  const missing = [...new Set(keys)].filter((k) => !(k in EN));
  assert.deepEqual(missing, []);
});

test("i18n: işaretlemedeki her sabit metin ve title/placeholder çevrilir", () => {
  const EN = dictionary();
  const same = new Set(["flowloop", "Review", "EN", "●", "×", "low", "medium", "high", "xhigh", "max"]);
  const texts = [...markup.replace(/<[^>]*>/g, "\n").split("\n")].map((t) => t.trim()).filter((t) => /\p{L}/u.test(t));
  const attrs = [...markup.matchAll(/\b(?:title|placeholder|aria-label)="([^"]*)"/g)].map((m) => m[1]);
  const missing = [...new Set([...texts, ...attrs])].filter((t) => !same.has(t) && !(t in EN));
  assert.deepEqual(missing, []);
});

test("i18n: İngilizce metinlerde Türkçe karakter ve yer tutucu uyuşmazlığı yok", () => {
  const EN = dictionary();
  for (const [tr, en] of Object.entries(EN)) {
    assert.ok(!/[çğıöşüÇĞİÖŞÜ]/.test(en), `Türkçe karakter: ${en}`);
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    assert.equal(vars(en), vars(tr), `yer tutucular farklı: ${tr}`);
  }
});

test("i18n: dil sırası — seçilen dil > ?lang= > tarayıcı dili; Türkçe dışı İngilizce", () => {
  const block = /const LANG = \(\(\) => \{[\s\S]*?\}\)\(\);/.exec(script)?.[0];
  assert.ok(block);
  const lang = (pref: string | undefined, query: string, nav: string) =>
    vm.runInNewContext(`${block}; LANG`, {
      prefs: { lang: pref },
      location: { search: query },
      navigator: { languages: [nav], language: nav },
      URLSearchParams,
    }) as string;
  assert.equal(lang(undefined, "", "tr-TR"), "tr");
  assert.equal(lang(undefined, "", "en-US"), "en");
  assert.equal(lang(undefined, "", "de-DE"), "en");
  assert.equal(lang(undefined, "?embed=vscode&lang=en", "tr-TR"), "en");
  assert.equal(lang(undefined, "?embed=vscode&lang=tr", "en-US"), "tr");
  assert.equal(lang("tr", "?lang=en", "en-US"), "tr");
  assert.equal(lang("en", "", "tr-TR"), "en");
});

test("örnekler genel: kaynakta, belgelerde ve testlerde şirkete özgü ad ya da anahtar yok", () => {
  // bu dosya hariç (yasak listesi burada yazılı)
  const banned = /YnkDC|GeoCoding|Zoomer|\bIDT-\d|\bKG-\d|kg\.atlassian|\bdesi(yi)?\b|ShipmentService|ShipmentItem|Desktop\/WORK|WORK\/KG|cure-backend/i;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|md|html|json|sh|ps1|ya?ml)$/.test(e.name) && e.name !== "i18n.test.ts") files.push(p);
    }
  };
  for (const d of ["src", "test", "templates", "vscode/src"]) walk(path.join(ROOT, d));
  for (const f of ["README.md", "KULLANIM.md", "CHANGELOG.md", "install.sh", "install.ps1", "vscode/README.md"]) files.push(path.join(ROOT, f));
  const hits = files.flatMap((f) => fs.readFileSync(f, "utf8").split("\n").map((l, i) => (banned.test(l) ? `${path.relative(ROOT, f)}:${i + 1}` : "")).filter(Boolean));
  assert.deepEqual(hits, []);
});
