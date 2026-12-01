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
/** The call list is on screen (the first render in a file also loads the modules, so it gets longer). */
const listShown = () => screen.findAllByRole("link", { name: /^Priya Sample(, new)?, Hazel answered/ }, { timeout: 4000 });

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
    expect(within(screen.getByRole("region", { name: "Line" })).getByText("n8builds.dev")).toBeInTheDocument();
  });
});

describe("switching screens", () => {
  it("shows a screen opened before at once, with no loading state", async () => {
    const user = userEvent.setup();
    renderApp();
    await listShown();
    await user.click(tabs().getByRole("link", { name: "Voicemail, 2 new" }));
    await screen.findByText("L Demowski");
    await user.click(tabs().getByRole("link", { name: "Calls" }));
    // Synchronously after the tap: the rows are there and nothing says it is loading.
    expect(screen.getAllByRole("link", { name: /Priya Sample/ }).length).toBeGreaterThan(0);
    expect(screen.queryByText("Loading calls")).not.toBeInTheDocument();
  });

  it("opens a call from its row at once, before the details arrive", async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const slowCall: Api["call"] = (id) => new Promise((resolve) => (release = () => resolve(fakeApi.call(id)))).then((p) => p as never);
    renderApp({ ...fakeApi, call: slowCall });
    const row = (await screen.findAllByRole("link", { name: /Tailspin Media/ }))[0] as HTMLElement;
    await user.click(row);
    const article = screen.getByRole("article");
    expect(within(article).getByRole("heading", { name: "Tailspin Media", level: 1 })).toBeInTheDocument();
    expect(within(article).getByRole("status")).toHaveTextContent("Loading the call");
    act(() => release());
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
    expect(screen.getAllByRole("link", { name: /^Marco Example(, new)?, in your contacts/ }).length).toBe(2);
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
    const others = await screen.findByRole("region", { name: "1 other call from this number" });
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

describe("meeting holds", () => {
  it("lists the holds that wait at the top of the calls, and confirms one there", async () => {
    const user = userEvent.setup();
    renderApp();
    const holds = await screen.findByRole("region", { name: /2 meetings to confirm/ });
    expect(within(holds).getByRole("link", { name: "Call with Priya Sample" })).toBeInTheDocument();
    expect(within(holds).getByText("In person with Jordan Placeholder")).toBeInTheDocument();
    await user.click(within(holds).getByRole("button", { name: "Confirm Call with Priya Sample" }));
    expect(await screen.findByText("Confirmed. Google sent Priya Sample the invitation.")).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: /1 meeting to confirm/ })).toBeInTheDocument();
  });

  it("asks before declining a hold on the call, and Keep it changes nothing", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/call/demo-0008-meetup");
    renderApp();
    const card = await screen.findByRole("region", { name: "Meeting Hazel proposed" });
    expect(within(card).getByText(/No email address yet/)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Decline" }));
    await user.click(within(card).getByRole("button", { name: "Keep it" }));
    await user.click(within(card).getByRole("button", { name: "Decline" }));
    await user.click(within(card).getByRole("button", { name: "Decline hold" }));
    expect(await screen.findByText("Declined. The hold for Jordan Placeholder is off your calendar.")).toBeInTheDocument();
    expect(await screen.findByText("Declined")).toBeInTheDocument();
  });

  it("shows a confirmed meeting on its call without actions", async () => {
    window.history.replaceState(null, "", "/call/demo-0006-client");
    renderApp();
    const card = await screen.findByRole("region", { name: "Meeting" });
    expect(within(card).getByText("Call with Marco Example")).toBeInTheDocument();
    expect(within(card).getByText("Confirmed")).toBeInTheDocument();
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
  });

  it("hides the holds when the server has no bookings yet", async () => {
    renderApp({ ...fakeApi, pendingBookings: () => Promise.resolve(null) });
    await listShown();
    expect(screen.queryByRole("region", { name: /to confirm/ })).not.toBeInTheDocument();
  });
});

describe("new calls", () => {
  it("counts new voicemail on the tab and clears a call once it is opened", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findAllByRole("link", { name: /^L Demowski, new/ }, { timeout: 4000 });
    expect(tabs().getByRole("link", { name: "Voicemail, 2 new" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: /^L Demowski, new/ }));
    await screen.findByRole("article");
    expect(await tabs().findByRole("link", { name: "Voicemail, 1 new" })).toBeInTheDocument();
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
  it("shows the voicemail-only list as coming soon until the server has it", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/blocked");
    renderApp();
    await screen.findByRole("heading", { name: "3 numbers" });
    await user.click(screen.getByRole("link", { name: "Voicemail only" }));
    expect(window.location.search).toBe("?list=voicemail");
    expect(await screen.findByText("Coming in a server update")).toBeInTheDocument();
  });
});
