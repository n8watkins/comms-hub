import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// The fake API answers after 260 ms and several screens chain two answers; on a loaded machine (six test
// files in parallel beside a browser run) the default one-second wait for findBy queries ran out.
configure({ asyncUtilTimeout: 4000 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

// jsdom does not scroll; the app's scroll memory only needs the call to exist.
window.scrollTo = () => undefined;
Element.prototype.scrollTo = () => undefined;
Element.prototype.scrollIntoView = () => undefined;
