import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// The fake API answers after 260 ms, several screens chain two answers, and the first render in a file also loads the
// modules. On a busy computer the default one-second wait for findBy queries ran out, and so did a four-second one.
// A wait ends as soon as the screen is there, so a long limit costs nothing while the tests pass.
configure({ asyncUtilTimeout: 10_000 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

// jsdom does not scroll; the app's scroll memory only needs the call to exist.
window.scrollTo = () => undefined;
Element.prototype.scrollTo = () => undefined;
Element.prototype.scrollIntoView = () => undefined;
