// Jotter: a dependency-free note-taking app with sign-up and sign-in.
// All data lives in memory.
const http = require("node:http");
const crypto = require("node:crypto");

const users = new Map(); // email -> { name, email, salt, hash }
const sessions = new Map(); // token -> email
const notes = new Map(); // email -> [{ id, title, body, pinned, createdAt }]

const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString("hex");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const CSS = `
*{box-sizing:border-box}body{margin:0;font-family:Inter,"Segoe UI",Helvetica,Arial,sans-serif;background:#f4f1ea;color:#1f2328}
a{color:#b4532a}header{display:flex;align-items:center;justify-content:space-between;padding:18px 40px;background:#fff;border-bottom:1px solid #e6e0d4}
.brand{font-weight:800;font-size:26px;letter-spacing:-.5px}.brand span{color:#b4532a}
main{max-width:1100px;margin:36px auto;padding:0 24px}.card{background:#fff;border:1px solid #e6e0d4;border-radius:14px;padding:28px}
.auth{max-width:440px;margin:90px auto}h1{margin:0 0 18px;font-size:30px}label{display:block;font-weight:600;margin:14px 0 6px}
input,textarea{width:100%;padding:12px 14px;font:inherit;font-size:17px;border:1px solid #d4ccbd;border-radius:10px;background:#fffdf8}
textarea{min-height:96px;resize:vertical}button{font:inherit;font-weight:700;font-size:16px;padding:11px 20px;border:0;border-radius:10px;background:#b4532a;color:#fff;cursor:pointer}
button.ghost{background:#f1ebe0;color:#1f2328}.row{display:flex;gap:10px;align-items:center}.grid{display:grid;grid-template-columns:380px 1fr;gap:28px}
.notes{display:grid;grid-template-columns:repeat(2,1fr);gap:16px;margin-top:16px}.note{background:#fffdf8;border:1px solid #e6e0d4;border-radius:12px;padding:18px}
.note.pinned{border-color:#b4532a;box-shadow:0 0 0 2px #f3d9cc}.note h3{margin:0 0 6px;font-size:19px}.note p{margin:0 0 12px;color:#4a4f57;white-space:pre-wrap}
.tag{font-size:12px;font-weight:700;color:#b4532a;text-transform:uppercase;letter-spacing:.6px}.muted{color:#6b7078}.err{color:#b42318;font-weight:600}
`;

function page(title, body, user) {
  const nav = user
    ? `<div class="row"><span class="muted">Signed in as ${esc(user.name)}</span><form method="post" action="/logout"><button class="ghost">Sign out</button></form></div>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} · Jotter</title><style>${CSS}</style></head>
<body><header><div class="brand">Jot<span>ter</span></div>${nav}</header><main>${body}</main></body></html>`;
}

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((p) => p[0]));
}
function currentUser(req) {
  const email = sessions.get(parseCookies(req).session);
  return email ? users.get(email) : null;
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (d) => (data += d));
    req.on("end", () => resolve(Object.fromEntries(new URLSearchParams(data))));
  });
}
function send(res, status, html, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...headers });
  res.end(html);
}
const redirect = (res, to, headers = {}) => send(res, 303, "", { Location: to, ...headers });
function startSession(res, email, to = "/") {
  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, email);
  redirect(res, to, { "Set-Cookie": `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400` });
}

function loginPage(error) {
  return page("Sign in", `<div class="card auth"><h1>Sign in</h1>${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/login"><label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="password">Password</label><input id="password" name="password" type="password" required>
<p><button type="submit">Sign in</button></p></form><p class="muted">New here? <a href="/signup">Create account</a></p></div>`);
}
function signupPage(error) {
  return page("Create account", `<div class="card auth"><h1>Create account</h1>${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/signup"><label for="name">Name</label><input id="name" name="name" required>
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="password">Password</label><input id="password" name="password" type="password" minlength="8" required>
<p><button type="submit">Create account</button></p></form><p class="muted">Already have an account? <a href="/login">Sign in</a></p></div>`);
}

function notesPage(user, q) {
  const list = (notes.get(user.email) || [])
    .filter((n) => !q || (n.title + " " + n.body).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt);
  const cards = list
    .map(
      (n) => `<article class="note${n.pinned ? " pinned" : ""}" aria-label="Note: ${esc(n.title)}">${n.pinned ? '<div class="tag">Pinned</div>' : ""}
<h3>${esc(n.title)}</h3><p>${esc(n.body)}</p><div class="row">
<form method="post" action="/notes/${n.id}/pin"><button class="ghost" aria-label="${n.pinned ? "Unpin" : "Pin"} ${esc(n.title)}">${n.pinned ? "Unpin" : "Pin"}</button></form>
<form method="post" action="/notes/${n.id}/delete"><button class="ghost" aria-label="Delete ${esc(n.title)}">Delete</button></form></div></article>`,
    )
    .join("");
  const empty = q ? `<p class="muted">No notes match “${esc(q)}”.</p>` : `<p class="muted">No notes yet. Write your first one.</p>`;
  return page(
    "My notes",
    `<div class="grid"><section class="card"><h1>New note</h1><form method="post" action="/notes">
<label for="title">Title</label><input id="title" name="title" required>
<label for="body">Note</label><textarea id="body" name="body"></textarea>
<p><button type="submit">Add note</button></p></form></section>
<section><div class="row" style="justify-content:space-between"><h1 style="margin:0">My notes</h1>
<form method="get" action="/" role="search" style="width:340px" onsubmit="return false"><input name="q" aria-label="Search notes" placeholder="Search notes" value="${esc(q || "")}" oninput="filterNotes(this.value)"></form></div>
<div class="notes">${cards || empty}</div><p id="no-match" class="muted" hidden></p></section></div>
<script>
function filterNotes(q) {
  q = q.trim().toLowerCase();
  let shown = 0;
  for (const n of document.querySelectorAll(".note")) {
    const hit = !q || n.textContent.toLowerCase().includes(q);
    n.hidden = !hit;
    if (hit) shown++;
  }
  const p = document.getElementById("no-match");
  p.hidden = shown > 0 || !q;
  p.textContent = "No notes match \u201c" + q + "\u201d.";
}
</script>`,
    user,
  );
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const user = currentUser(req);
  try {
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, "ok", { "Content-Type": "text/plain" });
    if (req.method === "GET" && url.pathname === "/login") return send(res, 200, loginPage());
    if (req.method === "GET" && url.pathname === "/signup") return send(res, 200, signupPage());
    if (req.method === "POST" && url.pathname === "/signup") {
      const b = await readBody(req);
      const email = (b.email || "").trim().toLowerCase();
      if (!b.name || !email || (b.password || "").length < 8) return send(res, 400, signupPage("Please fill in every field (password: 8+ characters)."));
      if (users.has(email)) return send(res, 409, signupPage("An account with this email already exists."));
      const salt = crypto.randomBytes(8).toString("hex");
      users.set(email, { name: b.name.trim(), email, salt, hash: hash(b.password, salt) });
      notes.set(email, []);
      return startSession(res, email);
    }
    if (req.method === "POST" && url.pathname === "/login") {
      const b = await readBody(req);
      const u = users.get((b.email || "").trim().toLowerCase());
      if (!u || hash(b.password || "", u.salt) !== u.hash) return send(res, 401, loginPage("Wrong email or password."));
      return startSession(res, u.email);
    }
    if (req.method === "POST" && url.pathname === "/logout") {
      sessions.delete(parseCookies(req).session);
      return redirect(res, "/login", { "Set-Cookie": "session=; Path=/; Max-Age=0" });
    }
    if (!user) return redirect(res, "/login");
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, notesPage(user, url.searchParams.get("q")));
    if (req.method === "POST" && url.pathname === "/notes") {
      const b = await readBody(req);
      if (b.title && b.title.trim()) {
        notes.get(user.email).push({ id: crypto.randomBytes(6).toString("hex"), title: b.title.trim(), body: (b.body || "").trim(), pinned: false, createdAt: Date.now() });
      }
      return redirect(res, "/");
    }
    const m = url.pathname.match(/^\/notes\/([a-f0-9]+)\/(pin|delete)$/);
    if (req.method === "POST" && m) {
      const list = notes.get(user.email);
      const n = list.find((x) => x.id === m[1]);
      if (n && m[2] === "pin") n.pinned = !n.pinned;
      if (n && m[2] === "delete") list.splice(list.indexOf(n), 1);
      return redirect(res, "/");
    }
    send(res, 404, page("Not found", `<div class="card"><h1>Not found</h1></div>`, user));
  } catch (e) {
    send(res, 500, page("Error", `<div class="card"><h1>Something went wrong</h1></div>`, user));
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, process.env.HOST || "127.0.0.1", () => console.log(`Jotter listening on http://localhost:${port}/`));
