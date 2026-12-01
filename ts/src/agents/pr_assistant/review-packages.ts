/** Split a big PR diff into packages of related files, one review each; per-repo rules via .review/rules.json. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const RULES_FILE = ".review/rules.json";
const MAX_RULES_CHARS = 1500;

export function splitByFile(diff: string): Record<string, string> {
  const sections: Record<string, string> = {};
  let cur = ""; let buf: string[] = [];
  for (const line of diff.split(/(?<=\n)/)) {
    if (line.startsWith("diff --git ")) {
      if (cur) sections[cur] = buf.join("");
      buf = [line];
      cur = line.includes(" b/") ? line.split(" b/").slice(1).join(" b/").trim() : "";
    } else buf.push(line);
  }
  if (cur) sections[cur] = buf.join("");
  return sections;
}
export type Rule = { path: string; rule: string };
export function loadRules(cloneDir: string): Rule[] {
  let data: any;
  try { data = JSON.parse(readFileSync(join(cloneDir, RULES_FILE), "utf8")); } catch { return []; }
  const rules = data && !Array.isArray(data) && typeof data === "object" ? data.rules ?? data : data;
  return Array.isArray(rules)
    ? rules.filter((r) => r && typeof r === "object" && r.path && r.rule).map((r) => ({ path: String(r.path), rule: String(r.rule) })) : [];
}
/** Glob → RegExp (fnmatch: * ? [seq], `*` crosses `/`). */
export function fnmatch(name: string, pat: string): boolean {
  let re = "";
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i]!;
    if (c === "*") re += ".*"; else if (c === "?") re += ".";
    else if (c === "[") { const j = pat.indexOf("]", i + 2); if (j === -1) re += "\\["; else { re += "[" + pat.slice(i + 1, j).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]"; i = j; } }
    else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "s").test(name);
}
export function rulesText(rules: Rule[], files: string[]): string {
  const hits = rules.filter((r) => files.some((f) => fnmatch(f, r.path))).map((r) => `- \`${r.path}\`: ${r.rule}`);
  return hits.length ? ("Regras específicas deste repositório:\n" + hits.join("\n")).slice(0, MAX_RULES_CHARS) + "\n" : "";
}
