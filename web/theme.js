// Runs before the first paint, so the page never flashes the wrong theme or the wrong room. Day by day, night by night, unless a theme was chosen.
(() => {
  let theme = null;
  try { theme = localStorage.getItem("qd-theme"); } catch {}
  const room = location.hash.slice(1), rooms = "time market journal research pipeline floor performance strategies orders limits system graveyard".split(" ");
  document.documentElement.dataset.room = rooms.includes(room) ? room : "overview";
  const hour = new Date().getHours();
  document.documentElement.dataset.theme = theme === "light" || theme === "dark" ? theme : hour >= 7 && hour < 19 ? "light" : "dark";
})();
