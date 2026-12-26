// The app against the recorded API (preview/fake.ts, a recording of the real Worker) and simulated
// calling: the screens a person uses, end to end inside the browser.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Api } from "../api/client";
import { ApiError } from "../api/types";
import { DemoEngine } from "../calling/demo";
import { fakeApi } from "../preview/fake";
import { App } from "./App";
import { HubProvider } from "./hub";

function renderApp(api: Api = fakeApi, engine = new DemoEngine()) {
  const utils = render(
    <HubProvider api={api} engine={engine}>
      <App />
    </HubProvider>,
  );
  return { ...utils, engine };
}

describe("the Hub", () => {
  it("lists calls newest first, grouped by day, with kinds and flags", async () => {
    renderApp();
    await screen.findAllByRole("link", { name: /^Priya Sample/ });
    const rows = screen.getAllByRole("link", { name: /, (Hazel answered|You answered|Voicemail|Missed|Blocked),/ });
    // The 18 recorded calls, and the preview's silent call and voicemail from a contact.
    expect(rows).toHaveLength(20);
    expect(rows[0]).toHaveAccessibleName(/^Priya Sample(, new)?, Hazel answered/);
    expect(rows[2]).toHaveAccessibleName(/^Dana Fictive(, new)?, Voicemail/);
    expect(screen.getByRole("heading", { name: "Today", level: 2 })).toBeInTheDocument();
    expect(screen.getAllByText("Sales pitch").length).toBeGreaterThan(0);
  });

  it("filters, and says what a filter will show when it is empty", async () => {
    const user = userEvent.setup();
    renderApp({ ...fakeApi, calls: (filter) => (filter === "flagged" ? Promise.resolve({ calls: [], nextCursor: null }) : fakeApi.calls(filter)) });
    // A call, not "answered": the filter "You answered" has that word too, and is there before any call.
    await screen.findAllByRole("link", { name: /^Priya Sample/ });
    await user.click(screen.getByRole("link", { name: "Flagged" }));
    expect(await screen.findByText("Nothing flagged")).toBeInTheDocument();
    expect(window.location.search).toBe("?filter=flagged");
  });

  it("opens a call with its summary, transcript and route, and Back returns", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click((await screen.findAllByRole("link", { name: /Priya Sample/ }))[0] as HTMLElement);
    const detail = await screen.findByRole("article");
    expect(within(detail).getByRole("heading", { name: "Priya Sample", level: 1 })).toBeInTheDocument();
    // The header comes from the list at once; the summary arrives with the details.
    expect(await within(detail).findByText(/the job description is coming by email/)).toBeInTheDocument();
    expect(within(detail).getByText("$85 to $95 an hour")).toBeInTheDocument();
    // The whole conversation, from the greeting to the goodbye, with the caller by first name.
    expect(within(detail).getAllByText(/Hi Hazel, this is Priya Sample/).length).toBe(1);
    expect(within(detail).getByText(/Thanks, Priya\. I'll make sure Alex gets your message\. Goodbye\./)).toBeInTheDocument();
    expect(detail.querySelectorAll(".transcript .bubble").length).toBeGreaterThanOrEqual(25);
    expect(within(detail).getAllByText("Priya", { exact: false, selector: ".meta" }).length).toBeGreaterThan(0);
    expect(within(detail).getByLabelText("How the call went")).toHaveTextContent(/Rang.*Hazel/);
    expect(window.location.pathname).toBe("/call/demo-0001-recruiter");
  });

  it("blocks from a call, says so in place, then undoes it with Unblock", async () => {
    const user = userEvent.setup();
    const block = vi.spyOn(fakeApi, "block");
    const unblock = vi.spyOn(fakeApi, "unblock");
    window.history.replaceState(null, "", "/call/demo-0003-sales");
    renderApp();
    const button = await screen.findByRole("button", { name: "Block this number" });
    await user.click(button);
    expect(block).toHaveBeenCalledWith("+18005550163", "Tailspin Media");
    // Announced, and shown where it happened: no message floats over the page.
    expect(await screen.findByText(/Blocked \(800\) 555-0163/)).toBeInTheDocument();
    expect(await screen.findByText(/This number is blocked/)).toBeInTheDocument();
    expect(document.querySelector(".toast")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Unblock" }));
    await waitFor(() => expect(unblock).toHaveBeenCalledWith("+18005550163"));
    expect(await screen.findByRole("button", { name: "Block this number" })).toBeInTheDocument();
  });

  it("refuses a malformed number on the block list with a reason next to the field", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/blocked");
    renderApp();
    await screen.findByRole("heading", { name: "3 numbers" });
    await user.type(screen.getByLabelText("Number"), "555-01");
    await user.click(screen.getByRole("button", { name: "Block number" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a full number with its area code");
    expect(screen.getByLabelText("Number")).toHaveAttribute("aria-invalid", "true");
  });

  it("shows an incoming call with Answer and Decline, explains silent sound, and keeps the call bar", async () => {
    const user = userEvent.setup();
    const { engine } = renderApp();
    // The first screen is drawn a moment before the app listens for calls; the line says "Ready" once it does.
    await screen.findAllByRole("link", { name: /^Browser calling: Ready/ });
    act(() => engine.simulateIncoming("+12135550142", "Priya Sample"));
    const sheet = screen.getByRole("alertdialog");
    expect(within(sheet).getByText("Priya Sample")).toBeInTheDocument();
    expect(within(sheet).getByRole("note")).toHaveTextContent(/silent until you tap/);
    await user.click(within(sheet).getByRole("button", { name: "Answer" }));
    const bar = screen.getByRole("region", { name: "Current call" });
    expect(bar).toHaveTextContent("Priya Sample");
    await user.click(within(bar).getByRole("button", { name: "Mute" }));
    expect(within(bar).getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true");
    // The bar stays while moving around the app. The link is "Voicemail" until the count is in, then "Voicemail, 3 new".
    await user.click(screen.getAllByRole("link", { name: /^Voicemail/ })[0] as HTMLElement);
    expect(screen.getByRole("region", { name: "Current call" })).toBeInTheDocument();
    await user.click(within(screen.getByRole("region", { name: "Current call" })).getByRole("button", { name: "Hang up" }));
    expect(screen.getByRole("region", { name: "Current call" })).toHaveTextContent("Call ended");
  });

  it("says calling is not set up yet, while everything else works", async () => {
    window.history.replaceState(null, "", "/keypad");
    const engine = new DemoEngine();
    vi.spyOn(engine, "start").mockImplementation(() => {
      (engine as unknown as { update: (p: object) => void }).update({ line: "not_configured", simulated: false });
      return Promise.resolve();
    });
    renderApp(fakeApi, engine);
    expect(await screen.findByText(/Calling from the browser is not set up yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Call" })).toBeDisabled();
  });

  it("shows a friendly signed-out screen when the session is gone", async () => {
    renderApp({ ...fakeApi, session: () => Promise.reject(new ApiError(401, "signed_out", "Your sign-in has ended.")) });
    expect(await screen.findByRole("heading", { name: "Your sign-in has ended" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent(/^Comms Hub(?!.*Comms Hub)/);
  });

  it("says the app's name once in the side rail", async () => {
    renderApp();
    const rail = (await screen.findAllByRole("navigation", { name: "Main" }))[0] as HTMLElement;
    expect(within(rail).getAllByRole("link")[0]).toHaveTextContent(/^Comms Hub$/);
  });

  it("creates a device token and shows it once", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?settings=devices");
    renderApp();
    await user.type(await screen.findByLabelText("Device name"), "Test phone");
    await user.click(screen.getByRole("button", { name: "Create token" }));
    const box = await screen.findByText(/Token for Test phone/);
    // The test data comes from the preview's fake API, whose tokens say they are fake.
    expect(box.closest(".token-box")?.querySelector("code")?.textContent).toMatch(/^chd_PREVIEW_FAKE_[A-Za-z0-9_-]{27}$/);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText(/Token for Test phone/)).not.toBeInTheDocument();
  });

  it("falls back to selecting the number when the clipboard refuses", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("NotAllowedError")) }, configurable: true });
    window.history.replaceState(null, "", "/call/demo-0001-recruiter");
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Copy number" }));
    expect(await screen.findByText(/Copying is blocked here/)).toBeInTheDocument();
    const input = screen.getByLabelText("Number");
    expect(input).toHaveValue("(213) 555-0142");
    expect(input).toHaveFocus();
  });

  it("does not add the catch-all caller type to a row", async () => {
    renderApp();
    const row = await screen.findByRole("link", { name: /^Records Office/ });
    expect(within(row).getByText("Hazel answered")).toBeInTheDocument();
    expect(within(row).queryByText(/answered, call/)).not.toBeInTheDocument();
  });

  it("shows a not-found screen for an unknown address", async () => {
    window.history.replaceState(null, "", "/nowhere");
    renderApp();
    expect(await screen.findByText("There is nothing at this address")).toBeInTheDocument();
  });
});
