// Chromium proxy matrix: what a session proxy config does to a request, and
// whether a bypass rule keeps one origin out of the proxy.
//
//   node scripts/wechat-login/slow-proxy.mjs 7898 1200        # terminal 1
//   desktop/src/node_modules/electron/dist/electron.exe \
//     scripts/wechat-login/electron-proxy-matrix.cjs          # terminal 2
//
// The proxy log is the ground truth: a "CONNECT <host>" line means that host
// went through the proxy.
const { app, net, session } = require("electron");

const BACKEND = "https://ocbot.aixifs.com/videogen";
const API = `${BACKEND}/api/setup/status`;
const OTHER = "https://open.weixin.qq.com/";
const PROXY = process.env.PROBE_PROXY ?? "127.0.0.1:7898";
const BACKEND_HOST = "ocbot.aixifs.com";

app.disableHardwareAcceleration();

async function timed(label, url) {
  const t0 = Date.now();
  try {
    const res = await net.fetch(url);
    await res.text();
    console.log(`  ${label} status=${res.status} ms=${Date.now() - t0}`);
  } catch (err) {
    console.log(`  ${label} ERROR ms=${Date.now() - t0} ${String(err).slice(0, 100)}`);
  }
}

app.whenReady().then(async () => {
  const ses = session.defaultSession;
  console.log(`proxy=${PROXY}`);
  console.log(`resolveProxy(backend) initial = ${await ses.resolveProxy(API)}`);

  console.log("--- case 1: no session proxy config");
  await timed("net.fetch backend  ", API);

  await ses.setProxy({ mode: "fixed_servers", proxyRules: PROXY });
  console.log(`resolveProxy(backend) after setProxy = ${await ses.resolveProxy(API)}`);
  console.log(`resolveProxy(other)   after setProxy = ${await ses.resolveProxy(OTHER)}`);
  console.log("--- case 2: session proxy = slow proxy (emulates system proxy ON)");
  await timed("net.fetch backend  ", API);

  await ses.setProxy({
    mode: "fixed_servers",
    proxyRules: PROXY,
    proxyBypassRules: BACKEND_HOST,
  });
  console.log(`resolveProxy(backend) after bypass = ${await ses.resolveProxy(API)}`);
  console.log(`resolveProxy(other)   after bypass = ${await ses.resolveProxy(OTHER)}`);
  console.log("--- case 3: session proxy + backend bypass");
  await timed("net.fetch backend  ", API);
  await timed("net.fetch other    ", OTHER);

  app.quit();
});
