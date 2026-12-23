/** Guards that keep a PR from parking forever: a per-push fix budget, commit-message failures, a fix-only secret scan and the required-check name hint. */
import type { PR } from "../../github/client.ts";
import type { Finding } from "../../utils/secret-scan.ts";
import { buildOriginMetadata } from "../core/utils.ts";

type Commit = { sha?: string; author?: { login?: string } | null; committer?: { login?: string } | null; parents?: unknown[] };
type CommitsGh = { getCommits(repo: string, n: number): Promise<Commit[]> };
type PrRef = PR;

const BOT_RE = /\[bot\]$/i;
/** A commit a person pushed: not a merge (update-branch), not by a bot account, and with a known author. */
export function isHumanCommit(c: Commit | undefined): boolean {
  if (!c) return false;
  if (Array.isArray(c.parents) && c.parents.length > 1) return false;
  const login = c.author?.login ?? c.committer?.login ?? "";
  return login !== "" && !BOT_RE.test(login);
}
const sameSha = (a = "", b = "") => !!a && !!b && (a.startsWith(b) || b.startsWith(a));
/**
 * Attempts that still count against the fix budget. The budget used to be global per PR, so after
 * the last attempt not even a new commit from the owner brought the bot back: the PR stayed parked.
 * A commit pushed by a person after the last attempt marker starts a fresh budget.
 */
export async function attemptsInBudget(gh: CommitsGh, pr: PrRef, last: number, lastSha: string): Promise<number> {
  if (last <= 0 || !lastSha) return last;
  try {
    const commits = await gh.getCommits(pr.base.repo.full_name, pr.number);
    if (!Array.isArray(commits) || !commits.length) return last;
    const i = commits.findIndex((c) => sameSha(c.sha, lastSha));
    // Marker commit gone (history rewritten): judge by who wrote the new head.
    const human = i < 0 ? isHumanCommit(commits[commits.length - 1]) : commits.slice(i + 1).some(isHumanCommit);
    return human ? 0 : last;
  } catch { return last; }
}

const COMMIT_CHECK_RE = /commit-?lint|conventional[ -]?commits?/i;
/** True when every failing check only lints commit messages: no file edit can turn it green. */
export const onlyCommitMessageChecks = (names: string[]) => names.length > 0 && names.every((n) => COMMIT_CHECK_RE.test(n));
const ANSI_RE = /\u001b\[[0-9;]*m/g;
/** The commitlint problem lines (`✖ ...`) from the job logs, without colors or timestamps. */
export function commitLintProblems(logs: string, max = 5): string[] {
  const out: string[] = [];
  for (const raw of logs.split(/\r?\n/)) {
    const line = raw.replace(ANSI_RE, "").replace(/^\S*Z\s+/, "").trim();
    if (!line.startsWith("✖") || /found \d+ problems?/.test(line)) continue;
    const text = line.replace(/^✖\s*/, "");
    if (!out.includes(text)) out.push(text);
    if (out.length >= max) break;
  }
  return out;
}
export const COMMIT_MESSAGE_MARKER = "<!-- pipeline-commit-message -->";
export function commitMessageComment(checks: string[], problems: string[]): string {
  const list = problems.length ? problems.map((p) => `- ${p}`).join("\n") : "- (veja o log do check)";
  return `${COMMIT_MESSAGE_MARKER}\n**Pipeline: só a mensagem de commit está falhando**\n\n` +
    `O(s) check(s) ${checks.map((c) => `\`${c}\``).join(", ")} validam as mensagens de commit, e nenhuma edição de arquivo resolve isso. ` +
    `Por isso não gastei tentativas de correção automática.\n\n**Problemas:**\n${list}\n\n` +
    "**Como destravar:** reescreva as mensagens dos commits do PR (por exemplo `git rebase -i` e `git push --force-with-lease`) " +
    "ou ajuste a regra do commitlint no repositório. Assim que o check ficar verde, eu sigo com a revisão e o merge.\n\n" +
    buildOriginMetadata("pr-assistant", null);
}

/** The push guard only needs the files the fix commits: everything else is already on the remote. */
export const findingsInChanged = (findings: Finding[], changed: string[]) => {
  const set = new Set(changed.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, "")));
  return findings.filter((h) => set.has(String(h.file ?? "").replace(/^\.\//, "")));
};

const REQUIRED_RE = /Required status checks? "([^"]+)" (?:is|are) expected/i;
export const REQUIRED_CHECK_MARKER = "<!-- merge-required-check -->";
/** Explains a 405 "Required status check X is expected": the branch rule names a check this commit never reports. */
export function requiredCheckHint(error: string, presentChecks: string[]): string | null {
  const m = REQUIRED_RE.exec(error);
  if (!m) return null;
  const required = m[1]!;
  const names = [...new Set(presentChecks.filter(Boolean))];
  const likely = names.filter((n) => n.toLowerCase().startsWith(`${required.toLowerCase()} /`) || n.toLowerCase().endsWith(`/ ${required.toLowerCase()}`));
  const seen = names.length ? names.map((n) => `\`${n}\``).join(", ") : "nenhum";
  return `${REQUIRED_CHECK_MARKER}\n**Merge bloqueado pela proteção da branch**\n\n` +
    `A regra da branch exige um check chamado \`${required}\`, mas este commit reporta: ${seen}. ` +
    "Todos os checks que rodaram estão verdes; o GitHub recusa o merge só porque esse nome nunca aparece.\n\n" +
    (likely.length ? `Parece que o workflow mudou de nome (agora \`${likely[0]}\`). ` : "") +
    "**Como destravar:** troque o check obrigatório na proteção da branch (Settings → Branches ou Rulesets) para o nome atual. " +
    "Depois disso eu faço o merge na próxima rodada, sem precisar de nada no PR.\n\n" + buildOriginMetadata("pr-assistant", null);
}
