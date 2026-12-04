/** Creates a missing README.md / AGENTS.md in one repository; I/O is injected so it can be tested without network. */
export interface DocsRepo { full_name: string; name: string; description: string | null; default_branch: string; size?: number }
export interface DocsDeps {
  getContents(repo: string, path: string): Promise<unknown>;
  listContents(repo: string, path: string): Promise<any[] | null>;
  put(path: string, body: Record<string, unknown>): Promise<unknown>;
  generate(prompt: string): Promise<string>;
  log(message: string): void;
}

export const readmePrompt = (name: string, desc: string | null, files: string) =>
  `Generate a concise, professional README.md for a repository named '${name}' with the following description: '${desc || "A standard software project."}'.\n` +
  `Here is a list of existing files in the root of the repository to help you understand the project structure:\n${files}\n\n` +
  "Include a short description, an installation section, and a usage section based on the files you see. Only return the raw markdown content, no conversational text.";
export const AGENTS_PROMPT = "You are an AI assistant generating guidelines for an AGENTS.md file. The file acts as instructions for AI coding agents working on this repository. " +
  "Generate the guidelines strictly in English. You MUST include the following principles and explicit rules:\n- DRY (Don't Repeat Yourself)\n- KISS (Keep It Simple, Stupid)\n- SOLID principles\n- YAGNI (You Aren't Gonna Need It)\n" +
  "- All development must be productive. Do not use mocks or fake implementations. Use mocks ONLY for tests.\n- Each file must have a maximum of 180 lines of code.\n- Ensure at least 80% test coverage.\n\n" +
  "Return ONLY the raw markdown content without any conversational filler.";

export async function documentRepo(repo: DocsRepo, deps: DocsDeps): Promise<void> {
  const create = async (path: string, content: string, message: string) => {
    try { await deps.put(`/repos/${repo.full_name}/contents/${path}`, { message, content: Buffer.from(content, "utf8").toString("base64"), branch: repo.default_branch }); deps.log(`  -> Successfully created ${path}`); }
    catch (e) { deps.log(`  -> Failed to create ${path}: ${e}`); }
  };
  if (repo.size === 0) { deps.log("  -> Repository is empty, skipping."); return; }
  if (!(await deps.getContents(repo.full_name, "README.md"))) {
    deps.log("  -> README.md is missing. Generating...");
    let files = "No files found.";
    try { files = ((await deps.listContents(repo.full_name, "")) ?? []).map((c: any) => `- ${c.path}`).join("\n") || files; } catch (e) { deps.log(`  -> Warning: failed to fetch repository contents: ${e}`); }
    const content = await deps.generate(readmePrompt(repo.name, repo.description, files));
    if (content) await create("README.md", content, "docs: create README.md via AI"); else deps.log("  -> Ollama returned empty content for README.md.");
  }
  if (!(await deps.getContents(repo.full_name, "AGENTS.md").catch(() => null))) {
    deps.log("  -> AGENTS.md is missing. Generating...");
    const content = await deps.generate(AGENTS_PROMPT);
    if (content) await create("AGENTS.md", content, "docs: create AGENTS.md via AI"); else deps.log("  -> Ollama returned empty content for AGENTS.md.");
  }
}
