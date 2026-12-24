// Phone lines in the Hub: with one line nothing changes; with two, every call shows its line, the list can show
// one line, Settings has each line's own settings, and the keypad says which line a call goes out on.
// Runs against the preview's API, which has two made-up lines (preview/lines.ts).

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Api } from "../api/client";
import { DemoEngine } from "../calling/demo";
import { fakeApi } from "../preview/fake";
import { PREVIEW_LINES } from "../preview/lines";
import { App } from "./App";
import { HubProvider } from "./hub";

class RecordingEngine extends DemoEngine {
  readonly dialed: Array<{ number: string; line: string | null }> = [];
  override dial(number: string, opts: { line?: string | null } = {}): Promise<void> {
    this.dialed.push({ number, line: opts.line ?? null });
    return super.dial(number);
  }
}

function renderApp(api: Api = fakeApi, engine = new RecordingEngine()) {
  render(
    <HubProvider api={api} engine={engine}>
      <App />
    </HubProvider>,
  );
  return engine;
}

const oneLine: Api = { ...fakeApi, lines: () => Promise.resolve([PREVIEW_LINES[0]!]) };
const rows = () => screen.findAllByRole("link", { name: /, (Hazel answered|Voicemail|Missed|You answered|Blocked)/ }, { timeout: 4000 });

describe("with one line", () => {
  it("shows no line marks and no line filter", async () => {
    renderApp(oneLine);
    await rows();
    // Let the lines answer arrive, then check nothing appeared.
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Show calls on" })).not.toBeInTheDocument());
    for (const row of await rows()) expect(row.getAttribute("aria-label")).not.toMatch(/, on /);
  });

  it("names the one business in Settings", async () => {
    window.history.replaceState(null, "", "/settings/line");
    renderApp(oneLine);
    const section = await screen.findByRole("region", { name: "Line" });
    expect(await within(section).findByText("Business")).toBeInTheDocument();
    expect(within(section).getByText("My line")).toBeInTheDocument();
    expect(within(section).queryByText("Second line")).not.toBeInTheDocument();
  });
});

describe("with two lines", () => {
  it("marks every call with its line and shows one line on request", async () => {
    const user = userEvent.setup();
    renderApp();
    const filter = await screen.findByRole("navigation", { name: "Show calls on" });
    await waitFor(async () => expect((await rows()).some((r) => /, on Second line/.test(r.getAttribute("aria-label") ?? ""))).toBe(true));
    expect((await rows()).some((r) => /, on My line/.test(r.getAttribute("aria-label") ?? ""))).toBe(true);
    expect(within(filter).getByRole("link", { name: "All lines" })).toHaveAttribute("aria-current", "true");

    await user.click(within(filter).getByRole("link", { name: /Second line/ }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("line")).toBe("second"));
    await waitFor(async () => {
      const shown = await rows();
      expect(shown.length).toBeGreaterThan(0);
      for (const r of shown) expect(r.getAttribute("aria-label")).toMatch(/, on Second line/);
    });
    // The kind filters keep the line.
    await user.click(within(screen.getByRole("navigation", { name: "Filter calls" })).getByRole("link", { name: "Assistant" }));
    await waitFor(() => expect(window.location.search).toBe("?filter=assistant&line=second"));
  });

  it("lets each line follow the shared setting or have its own", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/settings/lines");
    renderApp();
    const section = await screen.findByRole("region", { name: "Phone lines" });
    await within(section).findAllByText(/ending 0188/);
    // Each line's settings load on their own.
    await waitFor(() => expect(within(section).getAllByRole("group", { name: "Hazel takes" })).toHaveLength(2));
    const groups = within(section).getAllByRole("group", { name: "Hazel takes" });
    const second = groups[1]!;
    expect(within(second).getByRole("button", { name: "Same as all" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(second).getByRole("button", { name: "Every call" }));
    await waitFor(() => expect(within(second).getByRole("button", { name: "Every call" })).toHaveAttribute("aria-pressed", "true"));
    expect(await within(section).findByText(/Hazel answers every call on this line/)).toBeInTheDocument();
    // The other line is unchanged.
    expect(within(groups[0]!).getByRole("button", { name: "Same as all" })).toHaveAttribute("aria-pressed", "true");

    const length = within(section).getByLabelText("Meeting length", { selector: "#length-second" });
    await user.selectOptions(length, "45");
    expect(await within(section).findByText(/Meetings now: 45 minutes/)).toBeInTheDocument();
  });

  it("places a call from the line picked on the keypad, the main line at first", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/keypad?number=2125550123");
    const engine = renderApp();
    const from = await screen.findByRole("group", { name: "Call from" });
    expect(within(from).getByRole("button", { name: /My line/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(from).getByRole("button", { name: /Second line/ }));
    const call = await screen.findByRole("button", { name: /^Call .* from Second line$/ });
    await waitFor(() => expect(call).toBeEnabled());
    await user.click(call);
    await waitFor(() => expect(engine.dialed).toEqual([{ number: "+12125550123", line: "second" }]));
  });
});
