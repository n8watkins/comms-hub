// The assistant's name comes from the plain var ASSISTANT_NAME (wrangler.jsonc), never from code, so
// renaming the assistant is a config change. A missing or empty value reads "the assistant".

const FALLBACK = "the assistant";
const MAX_LENGTH = 40;

/** The name to show the owner: the trimmed var, or "the assistant" when it is missing or empty. */
export function assistantName(value: string | null | undefined): string {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_LENGTH).trim() : "";
  return name === "" ? FALLBACK : name;
}

/** The same name with a capital first letter, for the start of a sentence or a label. */
export function assistantNameCapitalized(value: string | null | undefined): string {
  const name = assistantName(value);
  return name.charAt(0).toUpperCase() + name.slice(1);
}
