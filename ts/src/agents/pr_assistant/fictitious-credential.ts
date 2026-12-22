/**
 * Owner rule (2026-12-22): an obviously made-up credential in a TEST file is a warning, not a block. Everything else keeps
 * blocking, so any doubt (unknown value, real-looking token beside the fake one, private key) answers false.
 */
import { SECRET_PATTERNS } from "../../utils/secret-scan.ts";

const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|__mocks__|fixtures?|testdata)\/|(^|\/)[^/]+[._-](test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$/i;
/** `environments/test/values.yaml` configures a real environment that happens to be called test. */
const DEPLOYED = /(^|\/)(environments?|envs?|deploy(ments?)?|infra|k8s|kubernetes|helm|charts?|terraform|overlays|config)\/|(^|\/)\.env[^/]*$/i;
export const isTestFile = (path: string) => TEST_FILE.test(path) && !DEPLOYED.test(path);

/** SAST rules (`tool:rule`) that report a secret; the others report code flaws, which a fake URL on the line must not hide. */
export const SECRET_RULE = /^(gitleaks|trufflehog):|^trivy:.*(secret|key|token)/i;
/** Rules whose match is a whole block, or a value the bot itself holds: the line alone cannot prove it is fake. */
const NEVER = /private-?key|known-secret|unscan|forbidden/i;
const excusable = (rule: string) => !NEVER.test(rule) && (!rule.includes(":") || SECRET_RULE.test(rule));

const FAKE_WORD = /fake|dummy|placeholder|fictici|notreal|not[-_]a[-_]real/i;
const MIN_RUN = 6;
/** Characters inside runs like `000000` or `abcdef`: a random key has almost none. */
function patterned(value: string): number {
  const v = value.toLowerCase();
  let total = 0;
  for (let i = 0; i < v.length;) {
    let longest = 1;
    for (const step of [0, 1]) { let n = 1; while (/[a-z0-9]/.test(v[i]!) && i + n < v.length && v.charCodeAt(i + n) - v.charCodeAt(i + n - 1) === step) n++; longest = Math.max(longest, n); }
    if (longest >= MIN_RUN) total += longest;
    i += longest >= MIN_RUN ? longest : 1;
  }
  return total;
}
/** Half the value must be patterned: some real tokens merely start with a long run of `A`. */
const madeUp = (value: string) => FAKE_WORD.test(value) || /EXAMPLE/.test(value) || patterned(value) * 2 >= value.length;

const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@'"`]*):([^/\s@'"`]+)@([^/\s:@'"`?#;,&)]+)(@?)((?:\/[a-z][a-z-]*\d{0,2}(?:\.[a-z]{1,5})?(?![\w-]))*)/gi;
const USER_WORD = /^(user(name)?|usuario|foo|test|u)$/i;
const PASSWORD_WORD = /^(pass(word|wd)?|pwd?|senha|secret|token|foo|bar|test|p|0{3,})$/i;
const RESERVED_HOST = /^(localhost|127\.0\.0\.1|(.+\.)?example\.(com|org|net)|.+\.(example|test|invalid))$/i;
const ASSIGNED = /(?:password|passwd|pwd|senha|secret|token|key)\w*["'`]?\s*[:=]\s*["'`]?([^\s"'`,;)}]{6,})/gi;
const NAME_PREFIX = /^["'`]?[\w-]+["'`]?\s*[:=]\s*["'`]?/;
const TOKEN_LIKE = /[A-Za-z0-9+/_=-]{16,}/g;
const CAMEL_WORDS = /^[A-Za-z]?[a-z]{2,}(?:[A-Z][a-z]{2,}|[A-Z]\d)+$/;

/** True when every credential-like value on `line` of the test file `path` is plainly made up. */
export function isFictitiousCredential(path: string, line: string | undefined, rule = ""): boolean {
  if (!line || !isTestFile(path) || !excusable(rule) || /PRIVATE KEY/.test(line)) return false;
  let found = 0, real = false;
  const judge = (fake: boolean) => { found++; if (!fake) real = true; };
  // Only what was judged leaves the line: a token used as the URL user, or after the URL, is still checked below.
  const rest = line.replace(URL_CREDENTIALS, (_all, scheme: string, user: string, password: string, host: string, at: string) => {
    judge(!at && (madeUp(password) || (PASSWORD_WORD.test(password) && (USER_WORD.test(user) || RESERVED_HOST.test(host)))));
    return `${scheme} ${user} ${host} `;
  });
  for (const [, re] of SECRET_PATTERNS) for (const m of rest.matchAll(new RegExp(re.source, "g"))) judge(madeUp(m[0].replace(NAME_PREFIX, "")));
  for (const m of rest.matchAll(ASSIGNED)) if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(m[1]!)) judge(PASSWORD_WORD.test(m[1]!) || madeUp(m[1]!));
  for (const [token] of rest.matchAll(TOKEN_LIKE)) if (/\d/.test(token) && /[A-Za-z]/.test(token) && !CAMEL_WORDS.test(token)) judge(madeUp(token.replace(/^[A-Z_]+=/i, "")));
  return found > 0 && !real;
}
export const FICTITIOUS_ISSUE = (rule: string) => `Credencial fictícia em teste (${rule}): não bloqueia. Se o valor for real, remova-o e revogue-o no provedor.`;
