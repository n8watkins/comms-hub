// Fills the <<NAME>> placeholders in the files under assistant/ from environment variables, so the repository
// holds no one's name, address or Worker URL. The double angle brackets are used because Telnyx's own
// variables are written {{like_this}} and must reach Telnyx unchanged.
//
// The values are plain settings, not secrets. Set them in the shell, or put them in a file that is not
// committed and run the script with `node --env-file=.env scripts/<script>.mjs` (see .env.example).

export const PLACEHOLDERS = {
  WORKER_URL: "the call Worker's https address, for example https://comms-hub-calls.your-subdomain.workers.dev",
  OWNER_NAME: "your full name, as the receptionist says it in the greeting",
  OWNER_FIRST_NAME: "the name the receptionist uses for you when it talks about you",
  OWNER_DESCRIPTION: 'a short description of you, for example "a freelance photographer"',
  PUBLIC_CONTACT_EMAIL: "the public address callers may write to, for example contact@example.com",
  PUBLIC_FACTS: "what the receptionist may say is public about you, as a short phrase",
};

/**
 * The prefix of the names of the Telnyx resources the scripts create and look up by name ("Comms Hub Calls",
 * "Comms Hub Receptionist", ...). Set RESOURCE_PREFIX to keep the names of resources made earlier under another prefix.
 */
export function resourcePrefix(env) {
  return (env.RESOURCE_PREFIX ?? "").trim() || "Comms Hub";
}

/** "contact@example.com" ->"contact at example dot com", the way a voice reads an address. */
export function speakEmail(address) {
  const [user, host] = String(address).split("@");
  if (!user || !host) return String(address);
  return `${user} at ${host.split(".").join(" dot ")}`;
}

/** The names of the placeholders a text uses. */
export function placeholdersIn(text) {
  return [...new Set([...text.matchAll(/<<([A-Z][A-Z0-9_]*)>>/g)].map((m) => m[1]))];
}

/**
 * Replaces every <<NAME>> in the text with its value. `env` supplies WORKER_URL, OWNER_NAME, OWNER_FIRST_NAME,
 * OWNER_DESCRIPTION, PUBLIC_CONTACT_EMAIL and PUBLIC_FACTS; PUBLIC_CONTACT_EMAIL_SPOKEN is derived from the
 * address, and RESOURCE_PREFIX defaults to "Comms Hub". Returns { text, missing }: `missing` names the placeholders that have no value, and the text is
 * only usable when it is empty.
 */
export function fillTemplate(text, env) {
  const values = {
    WORKER_URL: (env.WORKER_URL ?? "").trim().replace(/\/+$/, ""),
    OWNER_NAME: (env.OWNER_NAME ?? "").trim(),
    OWNER_FIRST_NAME: (env.OWNER_FIRST_NAME ?? "").trim(),
    OWNER_DESCRIPTION: (env.OWNER_DESCRIPTION ?? "").trim(),
    PUBLIC_CONTACT_EMAIL: (env.PUBLIC_CONTACT_EMAIL ?? "").trim(),
    PUBLIC_FACTS: (env.PUBLIC_FACTS ?? "").trim(),
    RESOURCE_PREFIX: resourcePrefix(env),
  };
  values.PUBLIC_CONTACT_EMAIL_SPOKEN = values.PUBLIC_CONTACT_EMAIL ? speakEmail(values.PUBLIC_CONTACT_EMAIL) : "";
  const missing = [];
  const filled = text.replace(/<<([A-Z][A-Z0-9_]*)>>/g, (whole, name) => {
    const value = values[name];
    if (value === undefined || value === "") {
      // The spoken address comes from PUBLIC_CONTACT_EMAIL, so that is the setting to name.
      const setting = name === "PUBLIC_CONTACT_EMAIL_SPOKEN" ? "PUBLIC_CONTACT_EMAIL" : name;
      if (!missing.includes(setting)) missing.push(setting);
      return whole;
    }
    return value;
  });
  if (values.WORKER_URL && !/^https:\/\/[^/\s]+$/.test(values.WORKER_URL)) missing.push("WORKER_URL (must be https://host, no path)");
  return { text: filled, missing };
}

/** A message that names each missing value and what it should hold. */
export function missingMessage(missing) {
  const lines = missing.map((name) => {
    const base = name.replace(/ \(.*$/, "");
    const what = PLACEHOLDERS[base] ?? "";
    return `  ${name}${what ? `: ${what}` : ""}`;
  });
  return `These settings are missing or not usable:\n${lines.join("\n")}\nSee .env.example.`;
}
