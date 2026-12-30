/** Dashboard static files (plain HTML/CSS/ES modules under ts/static). */
import { join, normalize, resolve, sep } from "node:path";
import { statSync } from "node:fs";
import { err } from "./http.ts";

const STATIC_DIR = resolve(import.meta.dir, "../../static");
const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-cache",
};
const MIME_OVERRIDES: Record<string, string> = {
  ".webmanifest": "application/manifest+json; charset=utf-8",
};
// Directories pass existsSync but cannot be streamed; only regular files are served.
const isRegularFile = (path: string) => { try { return statSync(path).isFile(); } catch { return false; } };

export async function serveStatic(pathname: string): Promise<Response> {
  let rel: string;
  try { rel = normalize(decodeURIComponent(pathname.replace(/^\/dashboard\/?/, ""))) || "index.html"; } catch { return err(404, "not found"); }
  if (rel.endsWith("/") || rel === ".") rel = join(rel, "index.html");
  const file = resolve(STATIC_DIR, rel);
  if (!(file === STATIC_DIR || file.startsWith(STATIC_DIR + sep)) || !isRegularFile(file)) return err(404, "not found");
  const dot = file.lastIndexOf(".");
  const contentType = dot >= 0 ? MIME_OVERRIDES[file.slice(dot)] : undefined;
  const headers = contentType ? { ...SECURITY_HEADERS, "Content-Type": contentType } : SECURITY_HEADERS;
  return new Response(Bun.file(file), { headers });
}
