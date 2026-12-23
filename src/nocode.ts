import { parseBreakdown } from "./breakdown.js";
import { listItems, sectionLines } from "./notes.js";
import { parseRepoScope } from "./scope.js";

/**
 * Kod değişikliği gerektirmeyen işler (ör. elle çalıştırılacak SQL, panelden yapılacak ayar): analist planda
 * "## Kod değişikliği" altında "Gerekmiyor: <neden>" ve elle yapılacak adımları yazar; developer çalıştırılmaz.
 */
export interface NoCode {
  reason: string;
  /** İnsanın elle yapacağı adımlar */
  manual: string[];
}

const HEADING = /^kod değişikliği$/i;

/**
 * Plan kod değişikliği gerekmediğini açıkça söylüyorsa nedeni ve elle yapılacaklar; yoksa undefined.
 * Plan aynı anda iş kırılımı ya da yazılabilir repo da yazdıysa kendiyle çelişiyordur: normal akış sürer.
 */
export function parseNoCode(plan: string): NoCode | undefined {
  const lines = sectionLines(plan, HEADING);
  if (!lines) return undefined;
  const first = lines.findIndex((l) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(l));
  const head = (first < 0 ? lines : lines.slice(0, first)).join(" ").replace(/\s+/g, " ").trim();
  const m = /^\**gerekmiyor\**(?:\s*[:.—–-]\s*\**\s*(.*))?$/i.exec(head);
  if (!m) return undefined;
  if (parseBreakdown(plan)?.length) return undefined;
  if ([...(parseRepoScope(plan)?.values() ?? [])].some(Boolean)) return undefined;
  const manual = first < 0 ? [] : listItems(lines.slice(first)).map((t) => t.replace(/^\[[ x]\]\s*/i, ""));
  return { reason: (m[1] ?? "").trim(), manual };
}
