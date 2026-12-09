// Copying to the clipboard, with a fallback. Some browsers and embedded app views refuse clipboard
// writes (the promise rejects, or there is no clipboard at all); then the text is selected on screen so
// the person can copy it with the device's own copy command, and the caller shows a short message.

/** Writes `text` to the clipboard. True when it worked; never throws. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Selects the whole text of an element (an input, or any element with text) so it can be copied by hand. */
export function selectText(el: HTMLElement | null): void {
  if (!el) return;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.focus();
    el.select();
    return;
  }
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);
}

export const COPY_BLOCKED = "Copying is blocked here. The text is selected; use your device's copy command.";
