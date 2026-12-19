(async () => {
// os/os/oauth.html.js
var qs = new URLSearchParams(location.search);
var redirect = qs.get("redirect_uri");
var client = { "wors-desktop": "WOrS Desktop", "wors-chat": "Chat" }[qs.get("client_id")] || (qs.get("client_id") || "An unknown app");
document.getElementById("client").textContent = client;
document.getElementById("client2").textContent = client;
var SCOPES = {
  fs: ["Read, write and delete all your files", "Including the kernel. Especially the kernel."],
  proc: ["Start and kill processes", "Every window you open, and init."],
  install: [`Install ${qs.get("package") || "nothing"}`, `A package from ${qs.get("from") || "nowhere"}: ${qs.get("size") || "of unknown size"}. It can read all your files, like everything installed in WOrS.`],
  chat: ["Send and receive messages", `It will connect to ${qs.getAll("server").join(", ") || "no servers"}, and to the relays of people you write to. It stays connected while WOrS is open.`],
  soul: ["Access your soul", "Optional. Required."]
};
var ul = document.getElementById("scopes");
for (const s of (qs.get("scope") || "fs proc soul").split(/\s+/)) {
  const [title, sub] = SCOPES[s] || [s, "An unrecognised scope. Sounds important."];
  const li = document.createElement("li");
  li.innerHTML = "<div>\u2714\uFE0F</div><div><b></b><span></span></div>";
  li.querySelector("b").textContent = title;
  li.querySelector("span").textContent = sub;
  ul.append(li);
}
function back(params) {
  let u;
  try {
    u = new URL(redirect);
  } catch {
    u = new URL("../index.html", location.href);
  }
  if (u.origin !== location.origin) u = new URL("../index.html", location.href);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  location.href = u.href;
}
document.getElementById("allow").onclick = () => back({ code: Math.random().toString(36).slice(2), state: qs.get("state") || "" });
document.getElementById("deny").onclick = () => {
  if (qs.get("client_id") !== "wors-desktop" && redirect) {
    back({ error: "access_denied", state: qs.get("state") || "" });
    return;
  }
  document.getElementById("card").style.display = "none";
  document.getElementById("denied").style.display = "block";
};
document.getElementById("retry").onclick = () => location.reload();
document.getElementById("allow").disabled = document.getElementById("deny").disabled = false;

})().catch(error => console.error('WOrS application failed', error));
