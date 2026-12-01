/**
 * GitHub "Apply suggestion" blocks for inline review comments. A suggestion replaces exactly the commented line, so it is
 * only offered when that line is the one the finding quoted; anything else would apply the fix to the wrong code.
 */
import { enabled } from "./review-flags.ts";
import type { Finding } from "./review-verdict.ts";

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const MAX_LINES = 20;
export const suggestionsEnabled = () => enabled("REVIEW_SUGGESTIONS_ENABLED", true);
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** New-side line → raw text (indentation intact) for the added and context lines of one file patch. */
export function rawLines(patch: string): Map<number, string> {
  const out = new Map<number, string>(); let cur = 0;
  for (const raw of (patch || "").split(/\r?\n/)) {
    const m = HUNK.exec(raw);
    if (m) { cur = parseInt(m[1]!, 10); continue; }
    if (!cur || raw.startsWith("\\") || raw.startsWith("-")) continue;
    out.set(cur++, raw.slice(1));
  }
  return out;
}
export type Source = Map<string, Map<number, string>>;
export const sourceFromFiles = (files: any[]): Source => new Map(files.map((f) => [f.filename, rawLines(f.patch ?? "")]));

const COMMENT = /^\s*(\/\/|\/\*|\*|#|--|<!--|;)/;
const PROSE = /^\s*[\p{Lu}][^=(){}[\];<>`]*\s\S+\s\S+\s[^=(){}[\];<>`]*[.:!?]\s*$/u;
const PROSE_LINE = /^\s*[A-Z][^=(){}[\];<>`]*[.!?:]\s*$/u;
const LABEL_PROSE = /^\s*[A-Z][A-Za-z ]{2,}:\s+\S/u;
/** True when every line is a comment or plain prose: pasting that over code would break the file. */
function notCode(code: string, original: string): boolean {
  const lines = code.split("\n").filter((l) => l.trim());
  const origIsText = COMMENT.test(original) || PROSE.test(original);
  return !origIsText && lines.every((l) => COMMENT.test(l) || PROSE.test(l));
}
/** A prose sentence or "Label: code" line mixed into a fix: applying it verbatim would paste text into the file. */
const hasProseLine = (code: string) => code.split("\n").some((l) => l.trim() && !COMMENT.test(l) && (PROSE_LINE.test(l) || LABEL_PROSE.test(l)));

const VERSION = /[\^~>=<]*\d+\.\d+\.\d+(?:[-+][\w.]+)?/g;
/** Models often describe a version bump in prose; rebuild the commented line with that version instead of dropping it. */
function versionFix(prose: string, original: string): string {
  const cur = original.match(VERSION), next = [...new Set(prose.match(VERSION) ?? [])];
  if (cur?.length !== 1 || next.length !== 1 || next[0] === cur[0]) return "";
  return original.replace(cur[0], next[0]!);
}

/** Replacement code as the model wrote it: a fenced block anywhere wins, surrounding prose is discarded. */
function replacement(f: Finding): string {
  let s = String(f.suggestion ?? "").replace(/\r\n/g, "\n");
  const fence = /```[\w+-]*\n([\s\S]*?)\n?```/.exec(s);
  if (fence) s = fence[1]!;
  return s.replace(/\s+$/, "");
}
/**
 * The ```suggestion block for a finding, or "" when applying it could not be trusted: no quote, a multi-line quote
 * (the block would replace only one of the lines), a quote that is not the commented line, a no-op/oversized fix, or a "fix" that is only a comment or explanation (a prose version bump is rebuilt as code).
 */
export function suggestionBlock(f: Finding, original: string | undefined): string {
  const quote = squash(String(f.evidence ?? "").replace(/^\s*[+-](?![+-])/, ""));
  if (!suggestionsEnabled() || original === undefined || !quote || /\n/.test(String(f.evidence ?? "").trim())) return "";
  const line = squash(original);
  if (!line || !(line.includes(quote) || quote.includes(line))) return "";
  let code = replacement(f);
  if (notCode(code, original)) code = versionFix(code, original);
  if (hasProseLine(code)) return "";
  if (!code.trim() || squash(code) === line || code.split("\n").length > MAX_LINES || /^(<{7}|>{7}|={7}|\|{7})( |$)/m.test(code) || notCode(code, original)) return "";
  // Models often drop the indentation; a suggestion is applied verbatim, so restore the commented line's.
  const indent = /^[ \t]*/.exec(original)![0];
  if (indent && !/^[ \t]/.test(code)) code = code.split("\n").map((l) => (l ? indent + l : l)).join("\n");
  const ticks = "`".repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}suggestion\n${code}\n${ticks}`;
}
