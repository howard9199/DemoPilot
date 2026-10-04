// Loads DemoPilot's own .env (repo root) once.
import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

let loaded = false;
export function loadEnv(): void {
  if (loaded) return;
  config({ path: path.join(REPO_ROOT, ".env"), quiet: true });
  loaded = true;
}
