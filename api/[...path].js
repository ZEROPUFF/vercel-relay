// 172号卡 API 转发（Vercel 函数，固定跑在香港 hkg1，能直连号卡 API）
//
// 路由：/<任意前缀>/api/<SECRET>/api/HaoKa/H5Dns
//   即 /api/<SECRET>/api/...  →  https://haokaapi.lot-ml.com/api/...
// 环境变量：
//   RELAY_SECRET  必填，路径里的密钥；不设则拒绝所有请求
//   RELAY_TARGET  可选，默认 https://haokaapi.lot-ml.com

const TARGET = (process.env.RELAY_TARGET || "https://haokaapi.lot-ml.com").replace(/\/+$/, "");
const SECRET = process.env.RELAY_SECRET || "";

export const config = { regions: ["hkg1"] };

async function readBody(req) {
  if (req.body !== undefined) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return req.body;
    return JSON.stringify(req.body);
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (!SECRET) {
    res.status(500).json({ error: "RELAY_SECRET not set" });
    return;
  }
  const raw = req.query.path;
  const parts = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(String);
  if (parts[0] !== SECRET) {
    res.status(404).json({ error: "not found" });
    return;
  }
  parts.shift();
  if (!parts.length) {
    res.status(404).json({ error: "not found" });
    return;
  }

  const reqUrl = new URL(req.url || "/", "http://relay.local");
  const target = TARGET + "/" + parts.map(encodeURIComponent).join("/") + reqUrl.search;

  const headers = {};
  for (const h of ["authorization", "content-type", "user-agent", "origin", "referer", "accept"]) {
    const v = req.headers[h];
    if (v) headers[h] = Array.isArray(v) ? v.join(", ") : v;
  }
  const method = (req.method || "GET").toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);

  try {
    const r = await fetch(target, { method, headers, body, redirect: "manual" });
    const buf = Buffer.from(await r.arrayBuffer());
    const ct = r.headers.get("content-type");
    res.status(r.status);
    if (ct) res.setHeader("content-type", ct);
    for (const h of ["location", "set-cookie"]) {
      const v = r.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.send(buf);
  } catch (e) {
    res.status(502).json({ error: "upstream fetch failed: " + String(e) });
  }
}
