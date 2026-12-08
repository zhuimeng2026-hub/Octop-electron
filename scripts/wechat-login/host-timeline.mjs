// Run the WebView2 SSO host and print a timestamped timeline.
//
//   node scripts/wechat-login/host-timeline.mjs [--exe <path>] [--base <url>] [--rounds N]
//
// Stage markers come from the host's own diagnostics (stderr):
//   bridge_14013=UP             the local WeChat bridge answered
//   navigation -> backend …     the host started navigating to the backend
//   navigation <host>/login     the backend document was created
//   stage oauth-start           the injected script fired /api/auth/oauth/start
//   stage navigate-authorize    the authorization URL came back
//   navigation open.weixin…     the WeChat page started loading
//   quick-login button visible  the button the user has to click is there
//
// The last line of every round carries the two segments worth comparing:
//   blank-window = backend document − bridge   (what the user stares at)
//   login->btn   = button − backend document   (WeChat side, not ours)
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const exe = arg("exe", resolve(here, "../../desktop/sso-host/build/octop-sso-host.exe"));
const base = arg("base", "https://ocbot.aixifs.com/videogen");
const rounds = Number(arg("rounds", "1"));
const timeoutSeconds = Number(arg("timeout", "25"));

const fmt = (v) => (v === undefined ? "-" : `${v.toFixed(2)}s`);

function runOnce(round) {
  return new Promise((resolveRound) => {
    const child = spawn(
      exe,
      ["--backend-base", base, "--timeout-seconds", String(timeoutSeconds)],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    const t0 = Date.now();
    const marks = {};
    let stdout = "";
    child.stdout.on("data", (c) => {
      stdout += c.toString();
    });
    const rl = createInterface({ input: child.stderr, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line) return;
      const at = (Date.now() - t0) / 1000;
      console.log(`  [${at.toFixed(3)}] ${line}`);
      if (line.includes("bridge_14013=UP")) marks.bridge = at;
      else if (line.startsWith("navigation -> backend")) marks.navStart = at;
      else if (line.startsWith("navigation ") && line.includes("/login")) marks.login = at;
      else if (line.includes("stage oauth-start")) marks.oauthStart = at;
      else if (line.includes("stage navigate-authorize")) marks.authorize = at;
      else if (line.includes("open.weixin.qq.com")) marks.wx = at;
      else if (line.includes("quick-login button visible")) marks.btn = at;
    });
    const kill = setTimeout(() => child.kill(), (timeoutSeconds + 5) * 1000);
    child.on("close", (code) => {
      clearTimeout(kill);
      console.log(
        `  => round ${round}: bridge=${fmt(marks.bridge)} nav->login=${fmt(marks.login)} ` +
          `oauth=${fmt(marks.oauthStart)} wx=${fmt(marks.wx)} btn=${fmt(marks.btn)}` +
          (marks.login !== undefined && marks.bridge !== undefined
            ? ` | blank-window=${(marks.login - marks.bridge).toFixed(2)}s`
            : "") +
          (marks.btn !== undefined && marks.login !== undefined
            ? ` | login->btn=${(marks.btn - marks.login).toFixed(2)}s`
            : "") +
          ` | stdout=${stdout.trim() ? "code" : "none"} exit=${code}`,
      );
      resolveRound(marks);
    });
  });
}

for (let r = 1; r <= rounds; r += 1) {
  console.log(`--- round ${r}`);
  await runOnce(r);
}
