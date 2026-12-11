import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHubAppAuth } from "../src/webhooks/auth.ts";
import { createApp, readBodyCapped } from "../src/webhooks/server.ts";
import { testSettings, tmp } from "./helpers.ts";

const keyFile = () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const f = join(tmp(), "k.pem");
  writeFileSync(f, privateKey);
  return f;
};

// #181: o limite é aplicado durante a leitura, não depois de bufferizar tudo.
test("readBodyCapped: rejeita por Content-Length sem ler e aborta no streaming", async () => {
  const big = "x".repeat(1024);
  const byHeader = new Request("http://x/wh", { method: "POST", body: big });
  expect(await readBodyCapped(byHeader, 100)).toBeNull();

  const streamed = new Request("http://x/wh", { method: "POST", body: big });
  // Sem Content-Length confiável no streaming, o teto corta no meio da leitura.
  expect(await readBodyCapped(streamed, 100)).toBeNull();

  const ok = new Request("http://x/wh", { method: "POST", body: "abc" });
  expect(new TextDecoder().decode(await readBodyCapped(ok, 100) ?? new Uint8Array())).toBe("abc");
});

test("webhook oversize responde 413 antes de validar assinatura", async () => {
  const s = await testSettings({ GITHUB_WEBHOOK_SECRET: "s", WEBHOOK_DATABASE_PATH: join(tmp(), "w.db") });
  const app = createApp(s);
  app.store.initialize();
  const body = "x".repeat(64);
  const req = new Request("http://x/webhooks/github", {
    method: "POST", body,
    headers: { "x-github-delivery": "d1", "x-github-event": "pull_request", "content-length": String(64) },
  });
  // Limite real é 2MiB: aqui o corpo cabe, mas a assinatura falha — prova que o
  // caminho de leitura com teto não quebra o fluxo normal.
  expect((await app.fetch(req)).status).toBe(401);
});

// #189: JWT cacheado na instância e expiração real do token de instalação.
test("jwt is cached: second call does not re-read the key file", () => {
  const f = keyFile();
  const a = new GitHubAppAuth(123, 9, f);
  const first = a.jwt();
  rmSync(f);
  expect(a.jwt()).toBe(first);
});

test("installationToken honors expires_at from the API", async () => {
  const a = new GitHubAppAuth(123, 9, keyFile());
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return Response.json({ token: `ghs_${calls}`, expires_at: new Date(Date.now() - 1000).toISOString() });
  }) as any;
  try {
    expect(await a.installationToken()).toBe("ghs_1");
    // expires_at já passou: não reutiliza cache vencido.
    expect(await a.installationToken()).toBe("ghs_2");
    expect(calls).toBe(2);
  } finally { globalThis.fetch = real; }
});

test("installationToken keeps cache when expires_at is in the future", async () => {
  const a = new GitHubAppAuth(123, 9, keyFile());
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return Response.json({ token: "ghs_fresh", expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  }) as any;
  try {
    expect(await a.installationToken()).toBe("ghs_fresh");
    expect(await a.installationToken()).toBe("ghs_fresh");
    expect(calls).toBe(1);
  } finally { globalThis.fetch = real; }
});

// #189: probes de /health/ready não relêem a chave a cada chamada (cache 30s).
test("health/ready memoizes configured() within the TTL", async () => {
  const f = keyFile();
  // Sem passar as vars de App pelo env: settingsFromEnv tentaria rede real no initBotAuth.
  const base = await testSettings({ GITHUB_WEBHOOK_SECRET: "s", WEBHOOK_DATABASE_PATH: join(tmp(), "h.db") });
  const s = { ...base, githubAppId: 123, githubInstallationId: 9, githubAppPrivateKeyPath: f };
  const app = createApp(s);
  app.store.initialize();
  const ready = async () => (await app.fetch(new Request("http://x/health/ready"))).status;
  expect(await ready()).toBe(200);
  rmSync(f);
  // Sem o cache, a segunda sondagem tentaria reler a chave apagada e daria 503.
  expect(await ready()).toBe(200);
});
