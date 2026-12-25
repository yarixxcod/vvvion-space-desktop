async function (challenge) {
  "use strict";
  if (location.origin !== "https://vvvion.space" && location.origin !== "https://www.vvvion.space") return;
  const rpcId = "3b12d5a40329d89e076d9b8889542cf5089490fd39943fb26666f27924464b73";
  // Every failure carries a reason code the shell can show.
  let response = { state: "unavailable", reason: "network" };
  const fail = (reason) => { response = { state: "unavailable", reason }; };
  const bytes = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const read = (plan) => {
    if (!plan || typeof plan.active !== "boolean" || typeof plan.blocked !== "boolean") return fail("bad_payload");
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
    } else {
      fail("bad_payload");
    }
  };
  // The address made for this program. True when it has answered.
  const direct = async () => {
    const answer = await fetch("/api/app/connect-plan", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!(answer.headers.get("content-type") || "").includes("application/json")) return false;
    if (answer.status === 401) response = { state: "guest" };
    else if (answer.ok) read(await answer.json());
    else return false;
    return true;
  };
  try {
    // A site without that address: call its published function, whose file name may change.
    if (!(await direct().catch(() => false))) {
    const links = [...document.querySelectorAll('link[rel="modulepreload"]')];
    const client = links.map((link) => new URL(link.href)).find((url) =>
      url.origin === location.origin && /^\/assets\/createServerFn-[\w-]+\.js$/.test(url.pathname));
    if (!client) {
      fail("no_chunk");
    } else {
      let module = null;
      try {
        module = await import(client.href);
      } catch {
        fail("network");
      }
      const factory = module && (module.createClientRpc ?? module.n);
      if (module && typeof factory !== "function") {
        fail("rpc_mismatch");
      } else if (typeof factory === "function") {
        const rpc = factory(rpcId);
        if (typeof rpc !== "function" || rpc.url !== "/_serverFn/" + rpcId) {
          fail("rpc_mismatch");
        } else {
          let request = null;
          try {
            request = await rpc({ method: "GET", signal: AbortSignal.timeout(12000) });
          } catch (error) {
            const message = String(error && error.message || error);
            fail(message === "Unauthorized" || message.includes("401") ? "unauthorized" : "network");
          }
          if (request) {
            if (request.error && (request.error.message === "Unauthorized" || request.error.status === 401)) {
              response = { state: "guest" };
            } else if (request.error) {
              fail("bad_payload");
            } else {
              read(request.result);
            }
          }
        }
      }
    }
    }
  } catch {
    fail("network");
  }
  try {
    await window.__TAURI_INTERNALS__.invoke("site_bridge", { action: { type: "vpnAccount", challenge, response } });
  } catch {}
}
