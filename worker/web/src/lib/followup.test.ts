// Preview routing by plain hash names, the caller-type wording, the clipboard fallback and the preview
// fragment's shape.

import { afterEach, describe, expect, it, vi } from "vitest";
import { toFragment } from "../../scripts/fragment.mjs";
import { copyText, selectText } from "./copy";
import { hashNameFor, parseHashName, type View } from "./router";
import { kindWithType } from "./words";

afterEach(() => vi.unstubAllGlobals());

describe("preview hash names", () => {
  it("uses only letters, digits and hyphens, and reads back the same view", () => {
    const views: View[] = [
      { name: "calls", filter: "all" },
      { name: "calls", filter: "flagged" },
      { name: "call", id: "demo-0001-recruiter" },
      { name: "voicemail" },
      { name: "blocked", list: "blocked" },
      { name: "blocked", list: "voicemail" },
      { name: "keypad", number: "" },
      { name: "settings", section: null },
      { name: "settings", section: "google" },
    ];
    for (const view of views) {
      const hash = hashNameFor(view);
      expect(hash).toMatch(/^#[A-Za-z0-9-]+$/);
      expect(parseHashName(hash)).toEqual(view);
    }
  });

  it("never produces names the host reserves", () => {
    const views: View[] = [
      { name: "calls", filter: "missed" },
      { name: "call", id: "x" },
      { name: "voicemail" },
      { name: "blocked", list: "voicemail" },
      { name: "keypad", number: "" },
      { name: "settings", section: null },
      { name: "settings", section: "line" },
    ];
    for (const view of views) {
      expect(hashNameFor(view)).not.toMatch(/^#(settings|sidebar|customize|upgrade|downloads|comment-)/);
    }
  });

  it("treats an empty hash as Calls and anything unknown as not found", () => {
    expect(parseHashName("")).toEqual({ name: "calls", filter: "all" });
    expect(parseHashName("#")).toEqual({ name: "calls", filter: "all" });
    expect(parseHashName("#/voicemail")).toEqual({ name: "notFound" });
    expect(parseHashName("#calls-bogus")).toEqual({ name: "notFound" });
    expect(parseHashName("#settings")).toEqual({ name: "notFound" });
  });
});

describe("caller type wording", () => {
  it("adds a meaningful type and drops the catch-all one", () => {
    expect(kindWithType({ kind: "assistant", callerType: "recruiter", callerTypeLabel: "Recruiter" }, "hazel")).toBe("Hazel answered, recruiter");
    expect(kindWithType({ kind: "assistant", callerType: "other", callerTypeLabel: "Call" }, "hazel")).toBe("Hazel answered");
    expect(kindWithType({ kind: "voicemail", callerType: "client", callerTypeLabel: "Client" }, "hazel")).toBe("Voicemail");
  });
});

describe("clipboard", () => {
  it("reports a refused write instead of throwing", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new Error("NotAllowedError")) } });
    await expect(copyText("x")).resolves.toBe(false);
  });

  it("reports a missing clipboard", async () => {
    vi.stubGlobal("navigator", {});
    await expect(copyText("x")).resolves.toBe(false);
  });

  it("succeeds when the write works", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await expect(copyText("abc")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("abc");
  });

  it("selects the text of an element for copying by hand", () => {
    const code = document.createElement("code");
    code.textContent = "chd_token";
    document.body.appendChild(code);
    selectText(code);
    expect(window.getSelection()?.toString()).toBe("chd_token");
    code.remove();
  });
});

describe("preview fragment", () => {
  const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width" />
<meta name="color-scheme" content="light dark" /><title>Comms Hub</title>
<script>theme()</script><script type="module" crossorigin>app()</script><style>body{}</style></head>
<body><div id="root"></div></body></html>`;

  it("drops the document wrapper, charset and viewport, puts title and meta first and the app last", () => {
    const out = toFragment(page, { title: "Comms Hub Preview", metas: ['<meta name="claude:viewport-fit-sides" content="cover">'] });
    expect(out).toBe(
      [
        "<title>Comms Hub Preview</title>",
        '<meta name="claude:viewport-fit-sides" content="cover">',
        '<meta name="color-scheme" content="light dark" />',
        "<script>theme()</script>",
        "<style>body{}</style>",
        '<div id="root"></div>',
        '<script type="module" crossorigin>app()</script>',
        "",
      ].join("\n"),
    );
  });
});
