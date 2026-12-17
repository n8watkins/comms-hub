// Which wrangler configuration the scripts use. The committed wrangler.jsonc is a template with placeholder
// ids; your own values live in wrangler.local.jsonc (gitignored). The local file is used whenever it exists.

import { existsSync } from "node:fs";
import { join } from "node:path";

/** `["--config", "wrangler.local.jsonc"]` when the folder has a local configuration, else `[]`. */
export function configArgs(folder) {
  return existsSync(join(folder, "wrangler.local.jsonc")) ? ["--config", "wrangler.local.jsonc"] : [];
}
