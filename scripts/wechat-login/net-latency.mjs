// Layered latency probe for the WeChat login path.
//
//   node scripts/wechat-login/net-latency.mjs [backendBase] [rounds]
//
// Answers four questions that decide where the login time goes:
//   1. how expensive is a COLD TLS handshake to the backend (and to WeChat)?
//   2. how cheap is a warm request on the same connection?
//   3. what does the backend login page cost the SSO host (P1)?
//   4. does the Dashboard SPA download slow the WeChat page down (P2)?
//
// Everything uses Node's fetch (undici). Undici ignores the system proxy,
// which matches the SSO host (it runs WebView2 with --no-proxy-server) and the
// desktop shell's direct backend session.
const base = (process.argv[2] ?? "https://ocbot.aixifs.com/videogen").replace(/\/+$/, "");
const rounds = Number(process.argv[3] ?? 3);

const ms = (v) => `${v.toFixed(0)}ms`;

async function timedFetch(url, init) {
  const t0 = performance.now();
  const res = await fetch(url, init);
  const ttfb = performance.now() - t0;
  const body = await res.text();
  return { ttfb, total: performance.now() - t0, status: res.status, bytes: body.length, body };
}

console.log(`backend=${base}\n`);

// 1 + 2 — cold vs warm.
const cold = await timedFetch(`${base}/api/setup/status`);
console.log(`cold  /api/setup/status      ttfb=${ms(cold.ttfb)} total=${ms(cold.total)}`);
for (let i = 0; i < 2; i += 1) {
  const warm = await timedFetch(`${base}/api/setup/status`);
  console.log(`warm  /api/setup/status      ttfb=${ms(warm.ttfb)} total=${ms(warm.total)}`);
}

// 3 — what the host pays for the backend page.
const page = await timedFetch(`${base}/login?desktop=1`);
const scripts = [...page.body.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1]);
const t0 = performance.now();
const chunkBytes = (
  await Promise.all(
    scripts.map(async (src) => {
      const r = await fetch(new URL(src, `${base}/login?desktop=1`).toString());
      return (await r.arrayBuffer()).byteLength;
    }),
  )
).reduce((a, b) => a + b, 0);
console.log(
  `\nbackend page ${page.bytes}B ttfb=${ms(page.ttfb)} | ` +
    `spa chunks=${scripts.length} ${(chunkBytes / 1e6).toFixed(2)}MB in ${ms(performance.now() - t0)}`,
);

// 4 — does the SPA download steal bandwidth from the WeChat page?
const startRes = await fetch(`${base}/api/auth/oauth/start`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ kind: "wechat_open", redirect_after: "/chat" }),
});
if (!startRes.ok) {
  console.log(`\noauth/start failed: ${startRes.status} — skipping the WeChat comparison`);
  process.exit(0);
}
const { authorization_url } = await startRes.json();

async function loadWeChat() {
  const t = performance.now();
  const res = await fetch(authorization_url, { redirect: "follow" });
  const ttfb = performance.now() - t;
  const html = await res.text();
  const chunkStart = performance.now();
  const wxScripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1]);
  await Promise.all(
    wxScripts.map(async (src) => {
      const r = await fetch(new URL(src, authorization_url).toString());
      await r.arrayBuffer();
    }),
  );
  return { ttfb, chunk: performance.now() - chunkStart, total: performance.now() - t };
}

function downloadSpa() {
  return Promise.all(
    scripts.map(async (src) => {
      const r = await fetch(new URL(src, `${base}/login?desktop=1`).toString());
      await r.arrayBuffer();
    }),
  );
}

console.log("\nwechat page load (connection already warm in both columns):");
for (let r = 1; r <= rounds; r += 1) {
  await loadWeChat();
  const alone = await loadWeChat();
  await loadWeChat();
  const spa = downloadSpa();
  const competing = await loadWeChat();
  await spa;
  console.log(
    `  round ${r}: alone ttfb=${ms(alone.ttfb)} chunk=${ms(alone.chunk)} total=${ms(alone.total)}` +
      ` | with-spa ttfb=${ms(competing.ttfb)} chunk=${ms(competing.chunk)} total=${ms(competing.total)}`,
  );
}
