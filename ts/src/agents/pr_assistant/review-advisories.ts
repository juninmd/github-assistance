/** Compact, non-blocking review rules: outdated stack/libs and README drift. */
import { enabled } from "./review-flags.ts";

export const STACK_RULE =
  "Stack: só se o diff tocar stack/dependências, sugira (severity `nit`, não bloqueante) " +
  "troca de tecnologia obsoleta/depreciada ou de lib antiga por alternativa moderna, " +
  "com o motivo em uma frase (ex.: Node.js→Bun, JavaScript→TypeScript, " +
  "moment→date-fns/Temporal, requests→httpx, setup.py→pyproject.toml, " +
  "CommonJS→ESM, pacote sem manutenção→fork/substituto ativo). " +
  "Sem evidência no diff, não sugira.";
export const README_RULE =
  "README: se a mudança altera uso, comandos, configuração, variáveis de ambiente, " +
  "dependências ou comportamento documentado e o README não acompanha (ou ficou " +
  "desatualizado), aponte (severity `nit`) o trecho a corrigir e o que escrever.";
export const RULES = `${STACK_RULE}\n${README_RULE}`;
export const advisoriesEnabled = () => enabled("REVIEW_ADVISORIES", true);
export const rulesBlock = () => (advisoriesEnabled() ? RULES : "");
