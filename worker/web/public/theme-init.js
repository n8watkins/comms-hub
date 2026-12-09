// Applies the saved theme before the first paint, so a dark-mode visit never flashes light.
(function () {
  try {
    var saved = localStorage.getItem("hub.theme");
    if (saved === "light" || saved === "dark") document.documentElement.setAttribute("data-theme", saved);
  } catch {
    // Storage blocked: the system theme applies.
  }
})();
