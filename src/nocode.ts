import { parseBreakdown } from "./breakdown.js";
import { listItems } from "./notes.js";
import { parseRepoScope } from "./scope.js";

export interface Script {
  lang: string;
  body: string;
  /** Görevde (ör. Jira yorumunda) aynı script var mı; görevde hiç kod bloğu yoksa undefined */
  sameAsTask?: boolean;
}

/**
 * Kod değişikliği gerektirmeyen işler (ör. elle çalıştırılacak SQL, panelden yapılacak ayar): analist planda
 * "## Kod değişikliği" altında "Gerekmiyor: <neden>", elle yapılacak adımları ve varsa script'in tam metnini yazar;
 * developer çalıştırılmaz.
 */
export interface NoCode {
  reason: string;
  /** İnsanın elle yapacağı adımlar */
  manual: string[];
  /** Elle çalıştırılacak script'ler (tam metin) */
  scripts?: Script[];
  /** Script'ler repoya commit'lendiyse yolları */
  files?: string[];
}

const HEADING = /^##\s+kod değişikliği\s*$/i;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** Metni kod blokları ve kalan satırlar olarak ayırır; bloklar açılış girintisi kadar sola çekilir */
function splitFences(lines: string[]): { text: string[]; blocks: { lang: string; body: string }[] } {
  const text: string[] = [];
  const blocks: { lang: string; body: string }[] = [];
  let open: { fence: string; indent: number; lang: string; lines: string[] } | undefined;
  for (const l of lines) {
    if (open) {
      if (new RegExp(`^\\s*${open.fence}\\s*$`).test(l)) {
        blocks.push({ lang: open.lang, body: open.lines.join("\n") });
        open = undefined;
      } else open.lines.push(l.slice(0, open.indent).trim() ? l : l.slice(open.indent));
      continue;
    }
    const m = /^(\s*)(`{3,})\s*([\w+-]*)\s*$/.exec(l);
    if (m) open = { fence: m[2], indent: m[1].length, lang: m[3], lines: [] };
    else text.push(l);
  }
  return { text, blocks };
}

/** Son "## Kod değişikliği" bölümü; kod bloğundaki "# ..." satırları başlık sayılmaz */
function section(plan: string): string[] | undefined {
  let out: string[] | undefined;
  let inside = false;
  let fence = "";
  for (const l of plan.replace(/\r/g, "").split("\n")) {
    const f = /^\s*(`{3,})/.exec(l)?.[1];
    if (f && (!fence || (f === fence && /^\s*`+\s*$/.test(l)))) fence = fence ? "" : f;
    else if (!fence && /^#{1,2}\s/.test(l)) {
      inside = HEADING.test(l);
      if (inside) out = [];
      continue;
    }
    if (inside) out!.push(l);
  }
  return out;
}

const norm = (s: string) => s.replace(/\r/g, "").split("\n").map((l) => l.trimEnd()).join("\n").trim();

/**
 * Plan kod değişikliği gerekmediğini açıkça söylüyorsa nedeni, elle yapılacaklar ve script'ler; yoksa undefined.
 * Plan aynı anda iş kırılımı ya da yazılabilir repo da yazdıysa kendiyle çelişiyordur: normal akış sürer.
 */
export function parseNoCode(plan: string, taskText = ""): NoCode | undefined {
  const sec = section(plan);
  if (!sec) return undefined;
  const { text, blocks } = splitFences(sec);
  const lines = text.filter((l) => !/^\s*#{3,6}\s/.test(l));
  const first = lines.findIndex((l) => BULLET.test(l));
  const head = (first < 0 ? lines : lines.slice(0, first)).join(" ").replace(/\s+/g, " ").trim();
  const m = /^\**gerekmiyor\**(?:\s*[:.—–-]\s*\**\s*(.*))?$/i.exec(head);
  if (!m) return undefined;
  if (parseBreakdown(plan)?.length) return undefined;
  if ([...(parseRepoScope(plan)?.values() ?? [])].some(Boolean)) return undefined;
  const manual = first < 0 ? [] : listItems(lines.slice(first)).map((t) => t.replace(/^\[[ x]\]\s*/i, ""));
  const inTask = splitFences(taskText.replace(/\r/g, "").split("\n")).blocks.map((b) => norm(b.body));
  const scripts = blocks.filter((b) => b.body.trim()).map((b) => ({ ...b, ...(inTask.length ? { sameAsTask: inTask.includes(norm(b.body)) } : {}) }));
  return { reason: (m[1] ?? "").trim(), manual, ...(scripts.length ? { scripts } : {}) };
}
