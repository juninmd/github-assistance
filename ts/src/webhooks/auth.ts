/** GitHub webhook signature check and GitHub App authentication (no JWT dependency). */
import { createHmac, createSign, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

const API = "https://api.github.com";

export function validSignature(body: string | Uint8Array, signature: string | null | undefined, secret: string): boolean {
  if (!signature || !signature.startsWith("sha256=")) return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(body).digest("hex"));
  const got = Buffer.from(signature);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export class GitHubAppAuth {
  private cached: string | null = null;
  private expiresAt = 0;
  private cachedJwt: string | null = null;
  private jwtExpiresAt = 0;
  constructor(public appId: number, public installationId: number, public privateKeyPath: string) {}

  jwt(): string {
    const now = Math.floor(Date.now() / 1000);
    // Cache até perto do exp (#189): probes repetidos não relêem a chave nem reasssinam.
    if (this.cachedJwt && now < this.jwtExpiresAt - 60) return this.cachedJwt;
    const key = readFileSync(this.privateKeyPath, "utf8");
    const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const body = b64u(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(this.appId) }));
    const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key);
    this.cachedJwt = `${head}.${body}.${b64u(sig)}`;
    this.jwtExpiresAt = now + 540;
    return this.cachedJwt;
  }

  async installationToken(force = false): Promise<string> {
    const now = Date.now() / 1000;
    if (!force && this.cached && now < this.expiresAt - 300) return this.cached;
    const res = await fetch(`${API}/app/installations/${this.installationId}/access_tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.jwt()}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`installation token request failed (${res.status})`);
    const data = (await res.json()) as any;
    this.cached = String(data.token);
    // Honra o expires_at da API (#189); fallback de 1h só se ele não vier.
    const exp = Date.parse(data.expires_at ?? "");
    this.expiresAt = Number.isFinite(exp) ? exp / 1000 : now + 3600;
    return this.cached;
  }
}
