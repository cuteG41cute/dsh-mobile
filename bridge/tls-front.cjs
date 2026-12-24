#!/usr/bin/env node
/*
 * tls-front.cjs —— 给「TCP 隧道」套一层 HTTPS 的前置小服务。
 *
 * 背景：frp 的 TCP 隧道只搬字节，不终止 TLS；直接把 8099 挂上去就是明文 HTTP，
 * 接入口令、聊天内容和下载都会在同网络里裸奔。所以本地再起一个 HTTPS 前置：
 *
 *     手机 ──https──► frpc ──tcp──► 节点 ──tcp──► frpc ──► 本机 8443（本服务）──http──► 桥 8099
 *
 * 为什么是「自签证书」：TCP 隧道拿不到 ACME 的 80/443 通道，而自签证书只要
 * 手机 App 记住一次指纹即可（App 1.3.7 的 TOFU）。证书用 tools\make-cert.ps1 生成。
 *
 * 两条不能改的规矩：
 *   ① **Host 原样转发**。桥是用「来源回环 + Host 不是回环」来判断"这是从隧道进来的"，
 *      把 Host 改成 127.0.0.1 会让桥以为请求来自本机 —— 口令闸门直接失效，
 *      而且「本机才能看口令/二维码」的面板也能被外面看到。
 *   ② WebSocket 升级要透传（DSH 的 /api/remote.mux 是长连接），否则页面一直"自动重连中"。
 *
 * 用法：
 *   node tls-front.cjs                       # 默认 127.0.0.1:8443 → 127.0.0.1:8099，证书取 .\certs\
 *   node tls-front.cjs --port 8443 --to 8099 --cert certs\cert.pem --key certs\key.pem
 *   node tls-front.cjs --log tls-front.log   # 追加日志（超过 1MB 自动截断重开）
 */
const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");

function argOf(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const DIR = __dirname;
const cfg = {
  listenHost: argOf("host", "127.0.0.1"),
  listenPort: Number(argOf("port", "8443")),
  targetHost: argOf("target", "127.0.0.1"),
  targetPort: Number(argOf("to", "8099")),
  cert: path.resolve(DIR, argOf("cert", path.join("certs", "cert.pem"))),
  key: path.resolve(DIR, argOf("key", path.join("certs", "key.pem"))),
  log: argOf("log", "")
};
const cfgFile = path.join(DIR, "tls-front.json");
if (fs.existsSync(cfgFile)) {
  try { Object.assign(cfg, JSON.parse(fs.readFileSync(cfgFile, "utf8"))); }
  catch (error) { console.error("[tls-front] tls-front.json 解析失败，忽略：" + error.message); }
}

/* ------------------------------- 日志 ------------------------------- */
const LOG_MAX = 1024 * 1024;
let logStream = null;
function log(message) {
  const line = "[" + new Date().toLocaleString("zh-CN") + "] " + message;
  console.log(line);
  if (!cfg.log) return;
  try {
    if (logStream && logStream.bytesWritten > LOG_MAX) { logStream.end(); logStream = null; }
    if (!logStream) logStream = fs.createWriteStream(path.resolve(DIR, cfg.log), { flags: "a" });
    logStream.write(line + "\n");
  } catch (error) { /* 日志失败不影响服务 */ }
}

/* ----------------------------- 证书加载 ----------------------------- */
function loadCert() {
  if (!fs.existsSync(cfg.cert) || !fs.existsSync(cfg.key)) {
    console.error("[tls-front] 找不到证书：" + cfg.cert + " / " + cfg.key);
    console.error("            先生成一张：powershell -ExecutionPolicy Bypass -File tools\\make-cert.ps1 -Hosts <隧道域名>");
    process.exit(2);
  }
  const cert = fs.readFileSync(cfg.cert);
  const key = fs.readFileSync(cfg.key);
  try {
    const x509 = new (require("crypto").X509Certificate)(cert);
    log("证书主体 " + x509.subject.replace(/\n/g, " ") + "  有效期至 " + x509.validTo);
    log("证书 SHA-256 指纹 " + x509.fingerprint256 + "   ← 手机上弹窗里应是这一串");
  } catch (error) {
    log("证书信息读取失败（不影响使用）：" + error.message);
  }
  return { cert: cert, key: key, minVersion: "TLSv1.2" };
}

/* ------------------------- 逐跳要丢掉的头部 -------------------------
 * 普通请求丢逐跳头；但**升级请求不能丢 connection / upgrade**，否则上游只看到
 * 一个普通 GET，握手直接变成 200（实测：页面卡在"自动重连中"就是这么来的）。
 * -------------------------------------------------------------------- */
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade"];
const UPGRADE_STRIP = ["transfer-encoding"];
function forwardHeaders(raw, keepUpgrade) {
  const strip = keepUpgrade ? UPGRADE_STRIP : HOP_BY_HOP;
  const out = {};
  for (const key of Object.keys(raw)) {
    if (strip.indexOf(key.toLowerCase()) >= 0) continue;
    out[key] = raw[key];       // 注意：host 原样保留（见文件头规矩 ①）
  }
  return out;
}

/* ------------------------------- 代理 ------------------------------- */
function proxyRequest(req, res) {
  const upstream = http.request({
    host: cfg.targetHost, port: cfg.targetPort, method: req.method,
    path: req.url, headers: forwardHeaders(req.headers)
  }, function (up) {
    res.writeHead(up.statusCode, up.statusMessage, up.headers);
    up.pipe(res);
  });
  upstream.on("error", function (error) {
    log("转发失败 " + req.method + " " + req.url + " → " + error.message);
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("tls-front: 桥不可达（" + cfg.targetHost + ":" + cfg.targetPort + "）：" + error.message);
  });
  req.pipe(upstream);
}

/** WebSocket 之类的升级请求：把两端的字节直接对接。 */
function proxyUpgrade(req, clientSocket, head) {
  const upstream = http.request({
    host: cfg.targetHost, port: cfg.targetPort, method: req.method,
    path: req.url, headers: forwardHeaders(req.headers, true)   // 升级头必须保留
  });
  upstream.on("upgrade", function (up, serverSocket, upHead) {
    const lines = ["HTTP/1.1 " + up.statusCode + " " + (up.statusMessage || "Switching Protocols")];
    for (let i = 0; i < up.rawHeaders.length; i += 2) lines.push(up.rawHeaders[i] + ": " + up.rawHeaders[i + 1]);
    clientSocket.write(lines.join("\r\n") + "\r\n\r\n");
    if (upHead && upHead.length) clientSocket.unshift(upHead);
    if (head && head.length) serverSocket.unshift(head);
    serverSocket.on("error", function () { clientSocket.destroy(); });
    clientSocket.on("error", function () { serverSocket.destroy(); });
    serverSocket.pipe(clientSocket);
    clientSocket.pipe(serverSocket);
    log("升级透传 " + req.url + " → 101");
  });
  upstream.on("response", function (up) {          // 桥拒绝了升级：原样回给客户端
    clientSocket.write("HTTP/1.1 " + up.statusCode + " " + (up.statusMessage || "") + "\r\n\r\n");
    up.pipe(clientSocket);
    log("升级被拒 " + req.url + " → " + up.statusCode);
  });
  upstream.on("error", function (error) {
    log("升级转发失败 " + req.url + " → " + error.message);
    clientSocket.destroy();
  });
  upstream.end();
}

/* ------------------------------- 启动 ------------------------------- */
let options;
try { options = loadCert(); } catch (error) { console.error(error.message); process.exit(2); }

const server = https.createServer(options, proxyRequest);
server.on("upgrade", proxyUpgrade);
server.on("clientError", function (error, socket) {
  try { socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"); } catch (ignored) { }
});
server.on("error", function (error) {
  if (error.code === "EADDRINUSE") {
    console.error("[tls-front] 端口 " + cfg.listenPort + " 已被占用，退出");
    process.exit(2);
  }
  console.error("[tls-front] " + error.message);
  process.exit(1);
});
server.listen(cfg.listenPort, cfg.listenHost, function () {
  log("HTTPS 前置已启动 https://" + cfg.listenHost + ":" + cfg.listenPort + "  →  http://" + cfg.targetHost + ":" + cfg.targetPort);
  log("隧道请指向本机 " + cfg.listenHost + ":" + cfg.listenPort + "（TCP 类型）");
});
process.on("SIGINT", function () { server.close(function () { process.exit(0); }); });
process.on("SIGTERM", function () { server.close(function () { process.exit(0); }); });
