// 172号卡 API 转发（Vercel Serverless Function，部署区域 hkg1 香港）
//
// 客户端访问：https://<domain>/api/<RELAY_SECRET>/api/HaoKa/H5Dns
// 实际转发：  https://<RELAY_TARGET>/api/HaoKa/H5Dns
// 诊断入口：  https://<domain>/api/<RELAY_SECRET>/__diag
//
// 路由依赖 vercel.json 的 rewrite：所有路径 -> /api（即本函数）。
// 不依赖 req.query 路径参数，直接从 req.url（或原路径头）解析。
//
// 环境变量：
//   RELAY_SECRET  必填，路径第一段密钥；未设置时拒绝所有请求
//   RELAY_TARGET  可选，默认 https://haokaapi.lot-ml.com

import net from "node:net";
import tls from "node:tls";
import https from "node:https";
import dns from "node:dns/promises";

const TARGET = (process.env.RELAY_TARGET || "https://haokaapi.lot-ml.com").replace(/\/+$/, "");
const TARGET_H5 = (process.env.RELAY_TARGET_H5 || "https://h5api.lot-ml.com").replace(/\/+$/, "");
const SECRET = process.env.RELAY_SECRET || "";

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return req.body;
    if (typeof req.body === "object" && Object.keys(req.body).length === 0) return undefined;
    return JSON.stringify(req.body);
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

function normPath(value) {
  let s = String(value || "");
  const q = s.indexOf("?");
  if (q >= 0) s = s.slice(0, q);
  s = s.replace(/^https?:\/\/[^/]+/i, "");
  if (!s.startsWith("/")) s = "/" + s;
  return s;
}

function candidates(req) {
  const h = req.headers || {};
  const out = [];
  for (const k of ["x-vercel-original-path", "x-rewrite-url", "x-original-url", "x-forwarded-uri", "x-invoke-path"]) {
    if (h[k]) out.push(h[k]);
  }
  out.push(req.url || "/");
  return out;
}

function queryOf(req) {
  const u = String(req.url || "");
  const q = u.indexOf("?");
  return q >= 0 ? u.slice(q) : "";
}

function errInfo(e) {
  if (!e) return null;
  const c = e.cause;
  return {
    name: e.name,
    message: String(e.message || e),
    code: e.code,
    errno: e.errno,
    syscall: e.syscall,
    cause: c ? { name: c.name, message: String(c.message || c), code: c.code, errno: c.errno, syscall: c.syscall } : undefined,
  };
}

// 逐层诊断：DNS -> TCP -> TLS -> https.get -> fetch，定位到底卡在哪一层
async function runDiag() {
  const host = TARGET.replace(/^https?:\/\//, "").split("/")[0];
  const info = { target: TARGET, host, region: process.env.VERCEL_REGION || "", time: new Date().toISOString() };

  try {
    info.dns = await dns.lookup(host, { all: true });
  } catch (e) {
    info.dns = { error: e.code || e.message };
  }
  const ip = Array.isArray(info.dns) && info.dns[0] ? info.dns[0].address : "110.42.49.104";

  info.tcp = await new Promise((resolve) => {
    const t0 = Date.now();
    const s = net.connect({ host: ip, port: 443 });
    s.setTimeout(6000);
    let done = false;
    const fin = (o) => { if (done) return; done = true; o.ms = Date.now() - t0; try { s.destroy(); } catch (_) {} resolve(o); };
    s.on("connect", () => fin({ ok: true, ip }));
    s.on("timeout", () => fin({ ok: false, error: "TCP_TIMEOUT" }));
    s.on("error", (e) => fin({ ok: false, error: e.code || e.message, message: String(e.message) }));
  });

  info.tls = await new Promise((resolve) => {
    const t0 = Date.now();
    const s = tls.connect({ host: ip, port: 443, servername: host });
    s.setTimeout(6000);
    let done = false;
    const fin = (o) => { if (done) return; done = true; o.ms = Date.now() - t0; try { s.destroy(); } catch (_) {} resolve(o); };
    s.on("secureConnect", () => fin({ ok: true, authorized: s.authorized, protocol: s.getProtocol && s.getProtocol(), cipher: s.getCipher && s.getCipher() ? s.getCipher().name : "" }));
    s.on("timeout", () => fin({ ok: false, error: "TLS_TIMEOUT" }));
    s.on("error", (e) => fin({ ok: false, error: e.code || e.message, message: String(e.message) }));
  });

  info.httpsGet = await new Promise((resolve) => {
    const t0 = Date.now();
    const req = https.get(TARGET + "/api/HaoKa/H5Dns", { timeout: 8000, family: 4 }, (r) => {
      let b = "";
      r.on("data", (c) => (b += c));
      r.on("end", () => resolve({ ok: true, status: r.statusCode, ms: Date.now() - t0, body: b.slice(0, 160) }));
    });
    req.on("timeout", () => req.destroy(new Error("HTTPS_TIMEOUT")));
    req.on("error", (e) => resolve(Object.assign({ ok: false, ms: Date.now() - t0 }, errInfo(e))));
  });

  const t0 = Date.now();
  try {
    const r = await fetch(TARGET + "/api/HaoKa/H5Dns", { redirect: "manual", signal: AbortSignal.timeout(8000) });
    const b = await r.text();
    info.fetch = { ok: true, status: r.status, ms: Date.now() - t0, body: b.slice(0, 160) };
  } catch (e) {
    info.fetch = Object.assign({ ok: false, ms: Date.now() - t0 }, errInfo(e));
  }

  info.h5Get = await new Promise((resolve) => {
    const t0 = Date.now();
    const req = https.get(TARGET_H5 + "/api/PackInfo/Detail", { timeout: 8000, family: 4 }, (r) => {
      let b = "";
      r.on("data", (c) => (b += c));
      r.on("end", () => resolve({ ok: true, status: r.statusCode, ms: Date.now() - t0, body: b.slice(0, 120) }));
    });
    req.on("timeout", () => req.destroy(new Error("HTTPS_TIMEOUT")));
    req.on("error", (e) => resolve(Object.assign({ ok: false, ms: Date.now() - t0 }, errInfo(e))));
  });

  // 再试备用 IP（同域名第二个 A 记录）
  if (Array.isArray(info.dns) && info.dns[1]) {
    const ip2 = info.dns[1].address;
    info.tcp2 = await new Promise((resolve) => {
      const t0 = Date.now();
      const s = net.connect({ host: ip2, port: 443 });
      s.setTimeout(6000);
      let done = false;
      const fin = (o) => { if (done) return; done = true; o.ms = Date.now() - t0; try { s.destroy(); } catch (_) {} resolve(o); };
      s.on("connect", () => fin({ ok: true, ip: ip2 }));
      s.on("timeout", () => fin({ ok: false, error: "TCP_TIMEOUT" }));
      s.on("error", (e) => fin({ ok: false, error: e.code || e.message }));
    });
  }
  return info;
}

export default async function handler(req, res) {
  if (!SECRET) {
    res.status(500).json({ error: "RELAY_SECRET not set" });
    return;
  }

  const tried = [];
  let rest = null;
  for (const c of candidates(req)) {
    const p = normPath(c);
    tried.push(p);
    const segs = p.split("/").filter(Boolean).map((x) => {
      try { return decodeURIComponent(x); } catch (e) { return x; }
    });
    const first = segs[0] === "api" ? 1 : 0;
    if (segs[first] === SECRET && segs.length > first + 1) {
      rest = segs.slice(first + 1);
      break;
    }
  }

  if (!rest) {
    res.status(404).json({ error: "not found", tried, url: req.url || "" });
    return;
  }

  if (rest.length === 1 && rest[0] === "__diag") {
    res.status(200).json(await runDiag());
    return;
  }

  // 详情接口在另一台虚拟主机 h5api.lot-ml.com：客户端用 .../<SECRET>/_h5/api/... 指定
  let base = TARGET;
  if (rest[0] === "_h5") {
    rest.shift();
    base = TARGET_H5;
  }
  if (!rest.length) {
    res.status(404).json({ error: "not found", reason: "empty upstream path" });
    return;
  }
  const target = base + "/" + rest.map(encodeURIComponent).join("/") + queryOf(req);

  const headers = {};
  for (const h of ["authorization", "content-type", "user-agent", "origin", "referer", "accept"]) {
    const v = req.headers ? req.headers[h] : undefined;
    if (v) headers[h] = Array.isArray(v) ? v.join(", ") : v;
  }
  if (!headers["user-agent"]) headers["user-agent"] = "Mozilla/5.0 vercel-relay";

  const method = (req.method || "GET").toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);

  try {
    const r = await fetch(target, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(15000) });
    const buf = Buffer.from(await r.arrayBuffer());
    res.status(r.status);
    const ct = r.headers.get("content-type");
    if (ct) res.setHeader("content-type", ct);
    for (const h of ["location", "set-cookie"]) {
      const v = r.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.send(buf);
  } catch (e) {
    res.status(502).json(Object.assign({ error: "upstream fetch failed", target, region: process.env.VERCEL_REGION || "" }, errInfo(e)));
  }
}
