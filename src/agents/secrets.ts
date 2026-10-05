// Secret files are never readable by agents, whatever directory they sit in.
// Claude agents: enforced with a PreToolUse hook on Read/Grep/Glob (claude.ts).
// OpenAI agents: enforced inside DemoPilot's own Read/Grep/Glob (localTools.ts).
import path from "node:path";

const SECRET_NAME = /^(\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?|.*\.pem|.*\.key|id_rsa.*|id_ed25519.*|credentials(\.json)?)$/i;

export function isSecretPath(p: string | undefined): boolean {
  if (!p) return false;
  return SECRET_NAME.test(path.basename(p.replace(/[\\/]+$/, "")));
}

// ripgrep glob that excludes secret files from directory-wide searches.
export const GREP_EXCLUDE_SECRETS = "!{.env,.env.*,*.pem,*.key,id_rsa*}";

// Decides whether a Read/Grep/Glob call could expose a secret file.
export function secretAccessReason(toolName: string, input: Record<string, unknown>): string | null {
  const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : undefined);
  if (toolName === "Read" && isSecretPath(str("file_path"))) return "Reading secret files (.env, keys) is not allowed. Use the env_names tool to see variable names.";
  if (toolName === "Grep") {
    if (isSecretPath(str("path"))) return "Searching secret files is not allowed.";
    const glob = str("glob") ?? "";
    if (/(^|[/{,])\.env/.test(glob) || /\.(pem|key)\b/.test(glob)) return "Searching secret files is not allowed.";
  }
  if (toolName === "Glob" && /(^|\/)\.env/.test(str("pattern") ?? "")) return null; // listing names is harmless
  return null;
}
