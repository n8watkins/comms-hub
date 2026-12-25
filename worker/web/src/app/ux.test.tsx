// The round 4 behavior: Settings is a page, screens show at once from what is kept, callers in the
// contacts are named and marked, Save contact, meeting holds with Confirm and Decline, new-call marks,
// search, and the screening lists. Runs against the preview's API (its own module state per test file).

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Api } from "../api/client";
import { DemoEngine } from "../calling/demo";
import { fakeApi } from "../preview/fake";
import { App } from "./App";
import { HubProvider } from "./hub";

function renderApp(api: Api = fakeApi) {
  return render(
    <HubProvider api={api} engine={new DemoEngine()}>
      <App />
    </HubProvider>,
  );
}

const tabs = () => within(screen.getAllByRole("navigation", { name: "Main" })[1] as HTMLElement);
/** The call list is on screen. */
const listShown = () => screen.findAllByRole("link", { name: /^Priya Sample(, new)?, Hazel answered/ });

describe("Settings", () => {
  it("is a page reached from the tab bar, with no dialog anywhere", async () => {
    const user = userEvent.setup();
    renderApp();
    await listShown();
    await user.click(tabs().getByRole("link", { name: "Settings" }));
    expect(window.location.pathname).toBe("/settings");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const list = screen.getByRole("navigation", { name: "Settings sections" });
    await user.click(within(list).getByRole("link", { name: /Contacts and calendar/ }));
    expect(window.location.pathname).toBe("/settings/google");
    const section = await screen.findByRole("region", { name: "Contacts and calendar" });
    expect(await within(section).findByText("Connected")).toBeInTheDocument();
    expect(within(section).getByText("214")).toBeInTheDocument();
    expect(within(section).getAllByText(/Mon to Fri/)[0]).toHaveTextContent("Mon to Fri, 9 AM to 5 PM");
    // Back returns to the list of sections.
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(window.location.pathname).toBe("/settings"));
  });

  it("states the assistant's rate in dollars, never in cents", async () => {
    window.history.replaceState(null, "", "/settings/line");
    renderApp();
    expect(await screen.findByText(/Hazel costs about \$0\.057 a minute/)).toBeInTheDocument();
    expect(screen.queryByText(/cents/)).not.toBeInTheDocument();
  });

  it("names the account's own businesses, not the app", async () => {
    window.history.replaceState(null, "", "/settings/line");
    renderApp();
    const section = await screen.findByRole("region", { name: "Line" });
    expect(await within(section).findByText("Businesses")).toBeInTheDocument();
    expect(within(section).getByText("My line")).toBeInTheDocument();
    expect(within(section).getByText("Second line")).toBeInTheDocument();
    expect(within(section).queryByText("Comms Hub")).not.toBeInTheDocument();
  });
});

describe("switching screens", () => {
  it("shows a screen opened before at once, with no loading state", async () => {
    const user = userEvent.setup();
    renderApp();
    await listShown();
    await user.click(tabs().getByRole("link", { name: /^Voicemail, \d new$/ }));
    await screen.findByText("L Demowski");
    await user.click(tabs().getByRole("link", { name: "Calls" }));
    // Synchronously after the tap: the rows are there and nothing says it is loading.
    expect(screen.getAllByRole("link", { name: /Priya Sample/ }).length).toBeGreaterThan(0);
    expect(screen.queryByText("Loading calls")).not.toBeInTheDocument();
  });

  it("opens a call from its row at once, before the details arrive", async () => {
    const user = userEvent.setup();
    // Every request waits for its own answer: the app fetches other calls ahead by itself, before or after the click.
    const waiting: Array<() => void> = [];
    const slowCall: Api["call"] = (id) => new Promise((resolve) => waiting.push(() => resolve(fakeApi.call(id))));
    renderApp({ ...fakeApi, call: slowCall });
    const row = (await screen.findAllByRole("link", { name: /Tailspin Media/ }))[0] as HTMLElement;
    await user.click(row);
    const article = screen.getByRole("article");
    expect(within(article).getByRole("heading", { name: "Tailspin Media", level: 1 })).toBeInTheDocument();
    expect(within(article).getByRole("status")).toHaveTextContent("Loading the call");
    act(() => waiting.forEach((answer) => answer()));
    expect(await within(article).findByText(/Cold pitch for paid directory listings/)).toBeInTheDocument();
  });

  it("shows a filter at once from the full list while the server answers", async () => {
    const user = userEvent.setup();
    renderApp({ ...fakeApi, calls: (f, c) => (f === "flagged" ? new Promise(() => undefined) : fakeApi.calls(f, c)) });
    await listShown();
    await user.click(screen.getByRole("link", { name: "Flagged" }));
    expect(screen.getAllByRole("link", { name: /Tailspin Media/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: /Marco Example/ })).not.toBeInTheDocument();
  });
});

describe("contacts", () => {
  it("names a caller from the contacts and marks them", async () => {
    renderApp();
    // The caller id said "S TESTWELL"; the contacts say Sam Testwell.
    const rows = await screen.findAllByRole("link", { name: /^Sam Testwell(, new)?, in your contacts/ });
    expect(rows.length).toBe(2);
    // Two calls and a voicemail from Marco, all named from the contacts.
    expect(screen.getAllByRole("link", { name: /^Marco Example(, new)?, in your contacts/ }).length).toBe(3);
    expect(screen.getAllByRole("link", { name: /^Priya Sample(, new)?, Hazel answered/ }).length).toBe(1);
  });

  it("shows the contact on the call and what the caller said", async () => {
    window.history.replaceState(null, "", "/call/demo-h002-answered");
    renderApp();
    const article = await screen.findByRole("article");
    expect(within(article).getByRole("heading", { name: "Sam Testwell", level: 1 })).toBeInTheDocument();
    expect(within(article).getByText(/In your contacts/)).toHaveTextContent("In your contacts, said they were S Testwell");
    expect(within(article).queryByRole("button", { name: "Save contact" })).not.toBeInTheDocument();
  });

  it("lists a repeat caller's other calls on the call", async () => {
    const user = userEvent.setup();
    renderApp();
    await listShown();
    await user.click(screen.getAllByRole("link", { name: /Marco Example, in your contacts, You answered/ })[0] as HTMLElement);
    const others = await screen.findByRole("region", { name: "2 other calls from this number" });
    expect(within(others).getByRole("link", { name: /Dental office wants their booking site rebuilt/ })).toBeInTheDocument();
  });

  it("saves an unknown caller to the contacts from the call", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/call/demo-0008-meetup");
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Save contact" }));
    const panel = screen.getByRole("group", { name: "Save to Google Contacts" });
    expect(within(panel).getByText("Jordan Placeholder")).toBeInTheDocument();
    expect(within(panel).getByText("(714) 555-0176")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Save contact" }));
    expect(await screen.findByText("Saved Jordan Placeholder to your Google contacts.")).toBeInTheDocument();
    expect(screen.getByText("In your contacts")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Save to Google Contacts" })).not.toBeInTheDocument();
  });
});

describe("meetings", () => {
  it("keeps meetings out of the call list and on their own page, reached from a mark with the count", async () => {
    const user = userEvent.setup();
    renderApp();
    await listShown();
    expect(screen.queryByText(/meetings? to confirm/i)).not.toBeInTheDocument();
    // The top bar's mark on a phone, the rail link on a desktop: both say how many wait.
    const marks = await screen.findAllByRole("link", { name: "Meetings, 2 to confirm" });
    expect(marks).toHaveLength(2);
    await user.click(marks[1] as HTMLElement);
    expect(window.location.pathname).toBe("/meetings");
    const waiting = screen.getByRole("region", { name: /^To confirm/ });
    expect(waiting).toHaveTextContent(/The first hold ends in \d+ h/);
    const coming = screen.getByRole("region", { name: "Coming up" });
    expect(within(waiting).getByText("Call with Priya Sample")).toBeInTheDocument();
    expect(within(waiting).getByText("In person with Jordan Placeholder")).toBeInTheDocument();
    expect(within(coming).getByText("Call with Marco Example")).toBeInTheDocument();
    // Each meeting says where it stands, in the Worker's terms.
    expect(within(waiting).getAllByText("Not confirmed: a hold on your calendar")).toHaveLength(2);
    expect(within(waiting).getByText(/Priya has not been told it is confirmed\./)).toBeInTheDocument();
    expect(within(coming).getByText("Confirmed: on your calendar")).toBeInTheDocument();
    expect(within(coming).getByText("Google sent Marco the invitation with a Meet link.")).toBeInTheDocument();
    await user.click(within(waiting).getByRole("button", { name: "Confirm and invite: Call with Priya Sample" }));
    expect(await screen.findByText("Confirmed. Google sent Priya Sample the invitation.")).toBeInTheDocument();
    expect(await within(screen.getByRole("region", { name: "Coming up" })).findByText("Call with Priya Sample")).toBeInTheDocument();
    expect((await screen.findAllByRole("link", { name: "Meetings, 1 to confirm" })).length).toBe(2);
    await user.click(within(screen.getByRole("region", { name: "Coming up" })).getAllByRole("link", { name: "Open the call" })[0] as HTMLElement);
    expect(window.location.pathname).toMatch(/^\/call\//);
  });

  it("asks before declining a hold on the call, and Keep it changes nothing", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/call/demo-0008-meetup");
    renderApp();
    const card = await screen.findByRole("region", { name: "Meeting Hazel proposed" });
    // No email address: the Worker cannot invite, so there is no Confirm, only Decline.
    expect(within(card).getByText(/There is no email to invite Jordan, so arrange it with them\./)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /Confirm/ })).not.toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: /^Decline:/ }));
    await user.click(within(card).getByRole("button", { name: "Keep it" }));
    await user.click(within(card).getByRole("button", { name: /^Decline:/ }));
    await user.click(within(card).getByRole("button", { name: "Remove hold" }));
    expect(await screen.findByText("Declined. The hold for Jordan Placeholder is off your calendar.")).toBeInTheDocument();
    expect(await within(card).findByText("The hold was removed from your calendar; Jordan was not told.")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "All meetings" })).toBeInTheDocument();
  });

  it("shows a confirmed meeting on its call without actions", async () => {
    window.history.replaceState(null, "", "/call/demo-0006-client");
    renderApp();
    const card = await screen.findByRole("region", { name: "Meeting" });
    expect(within(card).getByText("Call with Marco Example")).toBeInTheDocument();
    expect(within(card).getByText("Confirmed: on your calendar")).toBeInTheDocument();
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
  });

  it("says an expired hold was removed", async () => {
    window.history.replaceState(null, "", "/call/demo-0011-collab");
    renderApp();
    const card = await screen.findByRole("region", { name: "Meeting" });
    expect(within(card).getByText("Hold expired")).toBeInTheDocument();
    expect(within(card).getByText("It was not decided in time, so the hold was removed from your calendar.")).toBeInTheDocument();
  });

  it("keeps meetings out of the call rows", async () => {
    renderApp();
    await listShown();
    expect(document.querySelector(".pane-list")?.textContent).not.toMatch(/To confirm|Meeting:/);
  });

  it("hides the meetings mark when the server reports no meetings", async () => {
    renderApp({ ...fakeApi, bookings: () => Promise.resolve(null) });
    await listShown();
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("link", { name: /^Meetings/ })).not.toBeInTheDocument();
  });
});

describe("every call is complete", () => {
  it("shows a voicemail's number, contact, verification, flags, reason, recording and transcript", async () => {
    window.history.replaceState(null, "", "/voicemail");
    renderApp();
    const dana = await screen.findByRole("article", { name: /Dana Fictive/ });
    expect(within(dana).getByText("(310) 555-0117")).toBeInTheDocument();
    expect(within(dana).getByText("Partly verified")).toBeInTheDocument();
    expect(within(dana).getByText(/daily spending limit was reached/)).toBeInTheDocument();
    expect(within(dana).getByRole("button", { name: /Play voicemail from Dana Fictive/ })).toBeInTheDocument();
    expect(within(dana).getByText(/calling about the quote you sent last week/)).toBeInTheDocument();
    // A spam caller still shows who it is: the number, the carrier's spam label and the words.
    const spam = screen.getByRole("article", { name: /Spam Likely/ });
    expect(within(spam).getByText("(702) 555-0188")).toBeInTheDocument();
    expect(within(spam).getByText("Suspected spam")).toBeInTheDocument();
    expect(within(spam).getByText("No verification sent")).toBeInTheDocument();
    expect(within(spam).getByText(/Press one now/)).toBeInTheDocument();
    // A message not transcribed yet says so plainly.
    const other = screen.getByRole("article", { name: /L Demowski/ });
    expect(within(other).getByText("Transcript not available yet.")).toBeInTheDocument();
    // A voicemail from someone in the contacts: named from them, marked, with the number too.
    const marco = screen.getByRole("article", { name: /Marco Example/ });
    expect(within(marco).getByText("in your contacts")).toBeInTheDocument();
    expect(within(marco).getByText("(949) 555-0121")).toBeInTheDocument();
    expect(within(marco).getByText(/following up on the booking site/)).toBeInTheDocument();
  });

  it("sends a caller straight to voicemail from the call, and lets Hazel answer again", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/call/demo-0014-personal");
    renderApp();
    const article = await screen.findByRole("article");
    await user.click(await within(article).findByRole("button", { name: "Send to voicemail" }));
    expect(await within(article).findByText(/This number goes straight to voicemail/)).toBeInTheDocument();
    await user.click(within(article).getByRole("button", { name: "Let Hazel answer" }));
    expect(await within(article).findByRole("button", { name: "Send to voicemail" })).toBeInTheDocument();
  });

  it("shows the carrier's verification and the spam label on a call", async () => {
    window.history.replaceState(null, "", "/call/demo-0003-sales");
    renderApp();
    const article = await screen.findByRole("article");
    expect(await within(article).findByText("Not verified")).toBeInTheDocument();
    expect(within(article).getByText("Suspected spam")).toBeInTheDocument();
  });

  it("gives each kind of call its own icon color, and only the icon", async () => {
    renderApp();
    await listShown();
    const glyph = (name: RegExp) => (screen.getAllByRole("link", { name })[0] as HTMLElement).querySelector(".kind-glyph") as HTMLElement;
    expect(glyph(/^Priya Sample/)).toHaveClass("kind-assistant");
    expect(glyph(/^Marco Example, in your contacts, You answered/)).toHaveClass("kind-human");
    expect(glyph(/^Dana Fictive/)).toHaveClass("kind-voicemail");
    expect(glyph(/^\(619\) 555-0108/)).toHaveClass("kind-missed");
    expect(glyph(/^Spam Likely, Blocked/)).toHaveClass("kind-blocked");
    expect(glyph(/^\(323\) 555-0127/)).toHaveClass("kind-silent");
    expect(screen.getAllByRole("link", { name: /^\(323\) 555-0127/ })[0]).toHaveTextContent("Hazel answered, nobody spoke");
  });
});

describe("new calls", () => {
  it("counts new voicemail on the tab and clears a call once it is opened", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findAllByRole("link", { name: /^L Demowski, new/ });
    expect(tabs().getByRole("link", { name: "Voicemail, 3 new" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: /^L Demowski, new/ }));
    await screen.findByRole("article");
    expect(await tabs().findByRole("link", { name: "Voicemail, 2 new" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^L Demowski, Voicemail/ })).toBeInTheDocument();
  });
});

describe("search", () => {
  it("finds calls by company and by digits, and says when nothing matches", async () => {
    const user = userEvent.setup();
    renderApp();
    await listShown();
    const box = screen.getByRole("searchbox", { name: "Search calls" });
    await user.type(box, "contoso");
    expect(await screen.findByText("1 call matches")).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "555-0163");
    expect(await screen.findByText("1 call matches")).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "zebra");
    expect(await screen.findByText(/Nothing matches "zebra"/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear the search" }));
    expect(box).toHaveValue("");
  });
});

describe("screening", () => {
  it("keeps a voicemail list beside the block list, and undoes a removal in place", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/blocked");
    renderApp();
    await screen.findByRole("heading", { name: "3 numbers" });
    await user.click(screen.getByRole("link", { name: "Voicemail only" }));
    expect(window.location.search).toBe("?list=voicemail");
    expect(await screen.findByRole("heading", { name: "2 numbers" })).toBeInTheDocument();
    expect(screen.getByText(/Leaves the same message every week/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Let Hazel answer, (702) 555-0188" }));
    expect(await screen.findByText("Hazel answers this number again.")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "1 number" })).toBeInTheDocument();
    const row = screen.getByText("Hazel answers this number again.").closest("li") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Send to voicemail" }));
    await screen.findByRole("heading", { name: "2 numbers" });
    expect(screen.queryByText("Hazel answers this number again.")).not.toBeInTheDocument();
  });

  it("moves a blocked number to the voicemail list, off the block list", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/blocked?list=voicemail");
    renderApp();
    await screen.findByRole("heading", { name: /^\d+ numbers?$/ });
    await user.type(screen.getByLabelText("Number"), "(888) 555-0134");
    await user.click(screen.getByRole("button", { name: "Send to voicemail" }));
    await screen.findByText("(888) 555-0134");
    await user.click(within(screen.getByRole("navigation", { name: "Number lists" })).getByRole("link", { name: "Blocked" }));
    await screen.findByRole("heading", { name: /^\d+ numbers?$/ });
    await waitFor(() => expect(screen.queryByText("(888) 555-0134")).not.toBeInTheDocument());
  });

  it("shows only the block list when the server has no voicemail list", async () => {
    window.history.replaceState(null, "", "/blocked?list=voicemail");
    renderApp({ ...fakeApi, voicemailList: () => Promise.resolve(null) });
    expect(await screen.findByRole("heading", { name: "Blocked numbers", level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Voicemail only" })).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: /^\d+ numbers?$/ })).toBeInTheDocument();
  });
});

describe("nothing floats over the page", () => {
  it("shows a failure as a banner in the flow of the screen it happened on", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/call/demo-0003-sales");
    renderApp({ ...fakeApi, block: () => Promise.reject(new Error("The server could not be reached.")) });
    await user.click(await screen.findByRole("button", { name: "Block this number" }));
    const alert = (await screen.findAllByRole("alert")).find((a) => a.classList.contains("toast")) as HTMLElement;
    expect(alert).toHaveTextContent("Could not block (800) 555-0163");
    expect(alert.closest(".pane-detail")).not.toBeNull();
    expect(document.querySelector(".toasts")?.closest(".app > .main, .pane-detail, .pane-list")).not.toBeNull();
  });
});

describe("no loading state after the first list", () => {
  it("has every call's details and every Settings section ready once the app is idle", async () => {
    const user = userEvent.setup();
    renderApp();
    await listShown();
    // The idle prefetch fetches all 18 calls three at a time (260 ms each in the fake API).
    await waitFor(() => expect(document.querySelectorAll(".call-row").length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 2800));
    await user.click(screen.getAllByRole("link", { name: /^Records Office/ })[0] as HTMLElement);
    expect(screen.getByRole("article")).not.toHaveAttribute("aria-busy");
    expect(screen.queryByText("Loading the call")).not.toBeInTheDocument();
    await user.click(tabs().getByRole("link", { name: "Settings" }));
    await user.click(within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("link", { name: /Devices/ }));
    expect(screen.queryByText("Loading devices")).not.toBeInTheDocument();
    expect(screen.getByText("Pixel 9")).toBeInTheDocument();
  });
});

describe("Get the app", () => {
  it("shows the newest version, its size and notes, and one download link", async () => {
    const user = userEvent.setup();
    renderApp({ ...fakeApi, appDownloadUrl: (code) => `/api/app/download/${code}` });
    await listShown();
    await user.click(tabs().getByRole("link", { name: "Settings" }));
    await user.click(within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("link", { name: /Get the app/ }));
    expect(window.location.pathname).toBe("/settings/app");
    const section = await screen.findByRole("region", { name: "Get the app" });
    expect(await within(section).findByText("0.1.2")).toBeInTheDocument();
    expect(within(section).getByText("98.4 MB")).toBeInTheDocument();
    expect(within(section).getByText("Rings faster when the app is closed.")).toBeInTheDocument();
    const download = within(section).getByRole("link", { name: /Download 0\.1\.2/ });
    expect(download).toHaveAttribute("href", "/api/app/download/3");
    expect(download).toHaveAttribute("download");
  });

  it("says so when no build is published", async () => {
    const user = userEvent.setup();
    renderApp({ ...fakeApi, latestBuild: () => Promise.resolve(null) });
    await listShown();
    await user.click(tabs().getByRole("link", { name: "Settings" }));
    await user.click(within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("link", { name: /Get the app/ }));
    expect(await screen.findByText("No build is published yet.")).toBeInTheDocument();
  });
});
