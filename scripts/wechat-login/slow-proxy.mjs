// A deliberately slow local HTTP proxy: it emulates a user machine whose
// system proxy is ON, on a link where the proxy hop costs real time.
//
//   node scripts/wechat-login/slow-proxy.mjs [port] [delayMs]
//
// Every CONNECT tunnel waits `delayMs` before the upstream socket is opened,
// so the client sees a slow connect. Point Chromium at it with
//   session.setProxy({ mode: "fixed_servers", proxyRules: "127.0.0.1:<port>" })
// — note the bare host:port: a scheme-qualified rule ("http=host:port") does
// NOT apply to https requests.
import http from "node:http";
import net from "node:net";

const port = Number(process.argv[2] ?? 7898);
const delayMs = Number(process.argv[3] ?? 1200);

const server = http.createServer((req, res) => {
  console.log(`[proxy] ${req.method} ${req.url}`);
  const target = new URL(req.url);
  const upstream = http.request(
    {
      host: target.hostname,
      port: target.port || 80,
      path: target.pathname + target.search,
      method: req.method,
      headers: req.headers,
    },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    res.writeHead(502);
    res.end("proxy upstream error");
  });
  req.pipe(upstream);
});

server.on("connect", (req, clientSocket, head) => {
  console.log(`[proxy] CONNECT ${req.url}`);
  const [host, rawPort] = req.url.split(":");
  const targetPort = Number(rawPort ?? 443);
  const timer = setTimeout(() => {
    const upstream = net.connect(targetPort, host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
  }, delayMs);
  clientSocket.on("close", () => clearTimeout(timer));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[proxy] listening on 127.0.0.1:${port} delay=${delayMs}ms`);
});
