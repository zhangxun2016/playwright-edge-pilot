import { siteAllowed, webUrl } from "./pilot-settings.mjs";

// Only the extension page sees the token. The proof covers the operation,
// relay and exact selector, including the entire URL for a new tab.
export async function verifiedRequest(proof, request) {
  if (typeof proof !== "string") return false;
  const match = /^(\d{13})\.([A-Za-z0-9+/]{43}=)$/.exec(proof);
  if (!match) return false;
  const issuedAt = Number(match[1]);
  const age = Date.now() - issuedAt;
  if (age < 0 || age > 30000) return false;
  try {
    const token = localStorage.getItem("auth-token");
    if (!token) return false;
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoder.encode(token),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const message = JSON.stringify(["edge-pilot-v1", issuedAt, ...request]);
    return await crypto.subtle.verify("HMAC", key, Uint8Array.from(atob(match[2]), c => c.charCodeAt(0)),
      encoder.encode(message));
  } catch {
    return false;
  }
}

export async function approvalFor(tab, proof, request) {
  if (!tab?.url || tab.pendingUrl) throw new Error("目标页不可用或正在跳转。");
  webUrl(tab.url);
  if (!await verifiedRequest(proof, request))
    throw new Error("客户端验证失败或请求已过期。请核对 Pilot 连接令牌并重试。");
  return await siteAllowed(tab.url) ? "automatic" : "remember";
}
