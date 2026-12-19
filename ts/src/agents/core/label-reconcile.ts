/**
 * Desired-state label reconciliation for PRs. The caller describes the complete desired label set for an owned group
 * (for example the `review/*` group); we diff it against the last known state once, write only real deltas and keep
 * per-client shadow state so repeated or concurrent evaluations converge with zero flip-flops.
 */
import type { GithubClient, PR } from "../../github/client.ts";
import { labelNames, withPrLabelLock } from "./pr-options.ts";

type Log = (m: string, level?: string) => void;
type LabelGh = {
  getLabels?: (repo: string) => Promise<any[]>;
  createLabel?: (repo: string, o: { name: string; color: string; description?: string }) => Promise<any>;
  addLabelToPr?: (pr: PR, label: string) => Promise<any>;
  addLabelsToPr?: (pr: PR, labels: string[]) => Promise<any>;
  removeLabel?: (pr: PR, label: string) => Promise<void>;
};

const norm = (s: string) => String(s).trim().toLowerCase();
const unique = (xs: Iterable<string>) => [...new Set([...xs].map((x) => String(x).trim()).filter(Boolean))];
const states = new WeakMap<object, Map<string, Set<string>>>();
const repoLabels = new WeakMap<object, Map<string, Set<string> | null>>();
const keyOf = (pr: any) => `${pr.base?.repo?.full_name ?? ""}#${pr.number ?? ""}`;

function stateFor(gh: LabelGh, pr: PR): Set<string> {
  const key = keyOf(pr);
  let byKey = states.get(gh as object);
  if (!byKey) states.set(gh as object, (byKey = new Map()));
  let state = byKey.get(key);
  if (!state) byKey.set(key, (state = new Set(labelNames(pr))));
  return state;
}
function rememberPrLabels(pr: any, add: string[], remove: string[]) {
  if (!Array.isArray(pr.labels)) return;
  const remL = new Set(remove.map(norm));
  pr.labels = pr.labels.filter((l: any) => !remL.has(norm(typeof l === "string" ? l : l?.name ?? "")));
  for (const name of add) if (!pr.labels.some((l: any) => norm(typeof l === "string" ? l : l?.name ?? "") === norm(name))) pr.labels.push({ name });
}
async function ensureLabel(gh: LabelGh, repo: string, label: string, colors: Record<string, string>) {
  if (typeof gh.createLabel !== "function") return;
  let byRepo = repoLabels.get(gh as object);
  if (!byRepo) repoLabels.set(gh as object, (byRepo = new Map()));
  let known = byRepo.get(repo);
  if (known === undefined) {
    try { known = typeof gh.getLabels === "function" ? new Set((await gh.getLabels(repo)).map((l: any) => norm(l.name ?? ""))) : null; }
    catch { known = null; }
    byRepo.set(repo, known);
  }
  if (!known || known.has(norm(label))) return;
  try {
    await gh.createLabel(repo, { name: label, color: colors[label] ?? "ededed" });
    known.add(norm(label));
  } catch { /* label creation is best-effort; the write below still tries */ }
}
const okResult = (r: any) => (Array.isArray(r) ? r[0] !== false : r !== false);

export type ReconcileResult = { added: string[]; removed: string[] };

/**
 * Converge `owned` labels on `pr` to `desired`: add only missing desired labels, remove only stale owned labels.
 * Labels in `owned` that are not mentioned in `desired` are removed; labels outside `owned` are never touched.
 */
export async function reconcileLabels(
  gh: LabelGh, pr: PR, desired: string[], owned: string[], colors: Record<string, string> = {}, log?: Log,
): Promise<ReconcileResult> {
  return withPrLabelLock(pr, async () => {
    const want = unique(desired);
    const wantLower = new Set(want.map(norm));
    const ownedLower = new Set(unique(owned).map(norm));
    const state = stateFor(gh, pr);
    const added: string[] = [], removed: string[] = [];
    const toAdd = want.filter((l) => !state.has(norm(l)));
    const toRemove = [...state].filter((l) => ownedLower.has(l) && !wantLower.has(l));
    if (!toAdd.length && !toRemove.length) return { added, removed };
    const repo = pr.base.repo.full_name;
    try {
      if (toAdd.length) {
        for (const l of toAdd) await ensureLabel(gh, repo, l, colors);
        if (typeof gh.addLabelsToPr === "function") {
          const r = await gh.addLabelsToPr(pr, toAdd);
          if (okResult(r)) for (const l of toAdd) { state.add(norm(l)); added.push(l); }
        } else if (typeof gh.addLabelToPr === "function") {
          for (const l of toAdd) {
            const r = await gh.addLabelToPr(pr, l);
            if (okResult(r)) { state.add(norm(l)); added.push(l); }
          }
        }
      }
      for (const l of toRemove) {
        if (typeof gh.removeLabel !== "function") continue;
        try { await gh.removeLabel(pr, l); state.delete(norm(l)); removed.push(l); }
        catch (e) { log?.(`Could not remove label '${l}' from PR #${pr.number}: ${e}`, "WARNING"); }
      }
      rememberPrLabels(pr, added, removed);
    } catch (e) {
      log?.(`Could not reconcile labels on PR #${pr.number}: ${e}`, "WARNING");
      rememberPrLabels(pr, added, removed);
    }
    return { added, removed };
  });
}

/** Derive the full desired `review/*` label set for a verdict (single source of truth; never two competing states). */
export function desiredReviewLabels(approved: boolean, critical: boolean, labels: { approved: string; changes: string; critical: string }): string[] {
  if (approved) return [labels.approved];
  return critical ? [labels.changes, labels.critical] : [labels.changes];
}

export type { LabelGh };
