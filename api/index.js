// 172号卡 API 转发（Vercel Serverless Function，部署区域 hkg1 香港）
//
// 客户端访问：https://<domain>/api/<RELAY_SECRET>/api/HaoKa/H5Dns
// 实际转发：  https://<RELAY_TARGET>/api/HaoKa/H5Dns
//
// 路由依赖 vercel.json 里的 rewrite：所有路径 -> /api（即本函数）。
// 本函数不依赖 req.query 的路径参数，直接从 req.url（或原路径头）里解析，
// 兼容 rewrite 前后各种 req.url 形态。
//
// 环境变量：
//   RELAY_SECRET  必填，路径第一段密钥；未设置时拒绝所有请求
//   RELAY_TARGET  可选，默认 https://haokaapi.lot-ml.com

const TARGET = (process.env.RELAY_TARGET || "https://haokaapi.lot-ml.com").replace(/\/+$/, "");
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

  const target = TARGET + "/" + rest.map(encodeURIComponent).join("/") + queryOf(req);

  const headers = {};
  for (const h of ["authorization", "content-type", "user-agent", "origin", "referer", "accept"]) {
    const v = req.headers ? req.headers[h] : undefined;
    if (v) headers[h] = Array.isArray(v) ? v.join(", ") : v;
  }
  if (!headers["user-agent"]) headers["user-agent"] = "Mozilla/5.0 vercel-relay";

  const method = (req.method || "GET").toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);

  try {
    const r = await fetch(target, { method, headers, body, redirect: "manual" });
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
    res.status(502).json({ error: "upstream fetch failed: " + String(e), target });
  }
}
