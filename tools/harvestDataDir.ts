/** Both local tools must read the same dataset, including after a rename. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function defaultDataDir(): string {
  const configured = process.env.PSST_DATA ?? process.env.PLACEMARKS_DATA;
  if (configured) return configured;
  const current = join(homedir(), "psst-data");
  const legacy = join(homedir(), "placemarks-data");
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}
