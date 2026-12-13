// Creates the Android app's release signing key, once, outside the repository.
// Run (from the repo root) with: pass-env run -- node scripts/android-release-key.mjs
//
// The keystore password comes from pass as ANDROID_RELEASE_STORE_PASSWORD (listed in .env.pass; create the
// entry first with `pass-env generate comms-hub/ANDROID_RELEASE_STORE_PASSWORD`). It reaches keytool through
// the environment (keytool's ":env" form of its password options names the variable to read), never on a
// command line, and is never printed.
//
// What it does:
//   1. Refuses to run if the keystore already exists: a new key could never update the installed app.
//   2. Makes a PKCS12 keystore with one 4096-bit RSA key, valid for 30 years, with keytool from the JDK at
//      ~/.local/share/android/jdk (or JAVA_HOME). The file is readable by this user only.
//   3. Prints the certificate's SHA-1 and SHA-256 fingerprints and nothing else. They are public: the SHA-1
//      goes into the Google sign-in Android client (android/README.md, "Release build and signing").
//
// The keystore is the only copy until the owner backs it up; this script copies it nowhere.

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const KEYSTORE = join(homedir(), ".local/share/comms-hub-android/release.keystore");
const ALIAS = "commshub";
const PASSWORD_VAR = "ANDROID_RELEASE_STORE_PASSWORD";
const VALIDITY_DAYS = String(30 * 365);
// Public: the certificate's subject. No person, email or place in it.
const SUBJECT = "CN=Comms Hub, O=n8builds";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function keytoolPath() {
  const jdk = process.env.JAVA_HOME || join(homedir(), ".local/share/android/jdk");
  const tool = join(jdk, "bin", "keytool");
  if (!existsSync(tool)) fail(`keytool was not found at ${tool}. Set JAVA_HOME to a JDK 17.`);
  return tool;
}

/** Runs keytool with the password only in its environment; its own output is captured, not shown. */
function keytool(args) {
  try {
    return execFileSync(keytoolPath(), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    // keytool's messages name files and options, never the password; show only the first line.
    const detail = String(error?.stderr || error?.stdout || error?.message || error).trim().split("\n")[0];
    return fail(`keytool failed: ${detail}`);
  }
}

if (existsSync(KEYSTORE)) {
  fail(
    `${KEYSTORE} already exists, so nothing was changed. The app can only be updated with the key it was ` +
      "installed with: never replace this file. To see its fingerprints: keytool -list -v -keystore <path>.",
  );
}
const password = process.env[PASSWORD_VAR] ?? "";
if (password.length < 24) {
  fail(
    `${PASSWORD_VAR} is not set or too short. Create it with \`pass-env generate comms-hub/${PASSWORD_VAR}\` ` +
      "and run this script with `pass-env run -- node scripts/android-release-key.mjs`.",
  );
}

/**
 * keytool's option that reads the store or key password from the environment variable named after it
 * (for example the ":env" form of the store password option). The second element is the variable's NAME,
 * never its value.
 */
const passwordFromEnvironment = (which) => [`-${which}pass:env`, PASSWORD_VAR];

mkdirSync(dirname(KEYSTORE), { recursive: true, mode: 0o700 });
keytool([
  "-genkeypair",
  "-keystore", KEYSTORE,
  "-storetype", "PKCS12",
  "-alias", ALIAS,
  "-keyalg", "RSA",
  "-keysize", "4096",
  "-validity", VALIDITY_DAYS,
  "-dname", SUBJECT,
  ...passwordFromEnvironment("store"),
  ...passwordFromEnvironment("key"),
]);
chmodSync(KEYSTORE, 0o600);

const listing = keytool([
  "-list", "-v", "-keystore", KEYSTORE, "-storetype", "PKCS12", "-alias", ALIAS, ...passwordFromEnvironment("store"),
]);
const fingerprint = (name) => new RegExp(`^\\s*${name}:\\s*([0-9A-F:]+)\\s*$`, "m").exec(listing)?.[1];
const sha1 = fingerprint("SHA1");
const sha256 = fingerprint("SHA256");
if (!sha1 || !sha256) fail(`The keystore was made at ${KEYSTORE}, but its fingerprints could not be read.`);

console.log(`Created ${KEYSTORE} (alias ${ALIAS}). It is the only copy: back it up.`);
console.log(`SHA-1:   ${sha1}`);
console.log(`SHA-256: ${sha256}`);
