import { test } from "node:test";
import assert from "node:assert/strict";
import { parseNoCode } from "../src/nocode.js";

const P = (body: string, extra = "") => `# Plan\n\n## Kabul kriterleri\n- AK-1: x\n\n## Kod değişikliği\n${body}\n\n## Açık sorular\nYok\n${extra}`;

test("kod değişikliği gerekmiyor: neden ve elle yapılacaklar okunur", () => {
  assert.deepEqual(parseNoCode(P("Gerekmiyor: sadece veri güncellenecek.\n- [ ] SQL'i UAT'de çalıştır\n  ve doğrula\n- Production'da çalıştır")), {
    reason: "sadece veri güncellenecek.",
    manual: ["SQL'i UAT'de çalıştır\nve doğrula", "Production'da çalıştır"],
  });
  assert.deepEqual(parseNoCode(P("**Gerekmiyor**")), { reason: "", manual: [] });
});

test("bölüm yoksa, 'gerekiyor' diyorsa ya da plan kendiyle çelişiyorsa normal akış sürer", () => {
  assert.equal(parseNoCode("# Plan\n\nBu iş kod değişikliği gerektirmiyor."), undefined);
  assert.equal(parseNoCode(P("Gerekiyor: src/a.ts")), undefined);
  assert.equal(parseNoCode(P("Gerekmiyor denemez, src/a.ts değişecek")), undefined);
  assert.equal(parseNoCode(P("Gerekmiyor: x\n- y", "\n## Repo kapsamı\n- backend: yazılabilir\n")), undefined);
  assert.ok(parseNoCode(P("Gerekmiyor: x\n- y", "\n## Repo kapsamı\n- backend: salt okunur\n")));
  assert.equal(parseNoCode(P("Gerekmiyor: x\n- y", "\n## İş kırılımı\n| Görev | Başlık | AK | Dosyalar | Bağımlı | Puan |\n|---|---|---|---|---|---|\n| T1 | a | AK-1 | src/a.ts | — | 2 |\n")), undefined);
});
