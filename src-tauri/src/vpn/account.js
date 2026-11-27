async function (challenge) {
  "use strict";
  if (location.origin !== "https://vvvion.space" && location.origin !== "https://www.vvvion.space") return;
  const rpcId = "3b12d5a40329d89e076d9b8889542cf5089490fd39943fb26666f27924464b73";
  let response = { state: "unavailable" };
  try {
    // The published app already exposes this read-only TanStack server function.
    // Use its own client transport to decode the response and reuse the WebView session.
    const links = [...document.querySelectorAll('link[rel="modulepreload"]')];
    const client = links.map((link) => new URL(link.href)).find((url) =>
      url.origin === location.origin && /^\/assets\/createServerFn-[\w-]+\.js$/.test(url.pathname));
    if (!client) throw new Error("VPN client module unavailable");
    const module = await import(client.href);
    const factory = module.createClientRpc ?? module.n;
    if (typeof factory !== "function") throw new Error("VPN client transport unavailable");
    const rpc = factory(rpcId);
    if (typeof rpc !== "function" || rpc.url !== "/_serverFn/" + rpcId) throw new Error("Unexpected VPN RPC");
    const request = await rpc({ method: "GET", signal: AbortSignal.timeout(12000) });
    if (request?.error?.message === "Unauthorized") {
      response = { state: "guest" };
    } else if (request?.error) {
      response = { state: "unavailable" };
    } else {
      const plan = request?.result;
      if (plan && typeof plan.active === "boolean" && typeof plan.blocked === "boolean") {
        const bytes = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
        const expires = typeof plan.until === "string" ? Date.parse(plan.until) : NaN;
        if (plan.token === null && !plan.active && !plan.blocked && plan.until === null) {
          response = { state: "none" };
        } else if ((plan.token === null && !plan.active) ||
            (typeof plan.token === "string" && /^[A-Za-z0-9_-]{20,80}$/.test(plan.token))) {
          response = {
            state: "plan", token: plan.token, active: plan.active, blocked: plan.blocked,
            quota: { upload: bytes(plan.uploadBytes), download: bytes(plan.downloadBytes),
              total: bytes(plan.trafficBytes), expire: Number.isFinite(expires) && expires > 0 ? Math.floor(expires / 1000) : null },
          };
        }
      }
    }
  } catch (error) {
    if (error?.message === "Unauthorized") response = { state: "guest" };
  }
  try {
    await window.__TAURI_INTERNALS__.invoke("site_bridge", { action: { type: "vpnAccount", challenge, response } });
  } catch {}
}
