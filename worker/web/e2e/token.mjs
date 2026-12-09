// Prints a local Access-shaped token for the end-to-end Worker (for manual checks with curl).
import { accessToken } from "./keys.mjs";

process.stdout.write(accessToken(Number(process.argv[2] ?? "12"), process.argv[3]));
