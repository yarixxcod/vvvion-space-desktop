// VVVion Space Desktop — injected into https://vvvion.space (main frame only).
// It does not read cookies, storage or page content. It only forwards a few user
// gestures to the desktop shell through the single allowed command `site_bridge`.
(function () {
  "use strict";
  if (location.origin !== "https://vvvion.space" && location.origin !== "https://www.vvvion.space") return;
  if (window.__vvDesktopInit) return;
  Object.defineProperty(window, "__vvDesktopInit", { value: true });

  function send(action) {
    try {
      var ipc = window.__TAURI_INTERNALS__;
      if (ipc && typeof ipc.invoke === "function") return ipc.invoke("site_bridge", { action: action }).catch(function () {});
    } catch (e) {}
  }

  // Public, versioned API for the site (see docs/SITE-BRIDGE-RU.md). Every method is
  // fire-and-forget and returns a Promise<boolean> (true = accepted by the app).
  var FEATURES = ["notify", "torrent", "media", "downloads", "shortcuts", "vpn", "notifyUrl", "badge", "ask", "checkUpdates", "bars", "call"];
  if ("__VV_DESKTOP_PEER__") FEATURES.push("peer");
  function call(action) {
    try {
      var ipc = window.__TAURI_INTERNALS__;
      if (ipc && typeof ipc.invoke === "function")
        return ipc.invoke("site_bridge", { action: action }).then(function () { return true; }, function () { return false; });
    } catch (e) {}
    return Promise.resolve(false);
  }
  function str(v, n) { return typeof v === "string" ? v.slice(0, n) : ""; }
  try {
    Object.defineProperty(window, "VvvionDesktop", {
      value: Object.freeze({
        isDesktop: true,
        platform: "__VV_DESKTOP_PLATFORM__",
        version: "__VV_DESKTOP_VERSION__",
        apiVersion: 1,
        features: Object.freeze(FEATURES.slice()),
        has: function (f) { return FEATURES.indexOf(f) !== -1; },
        notify: function (p) {
          if (!p || typeof p.title !== "string") return Promise.resolve(false);
          return call({ type: "notify", id: str(p.id, 80), title: str(p.title, 80), body: str(p.body, 180), onlyWhenBackground: p.onlyWhenBackground !== false, url: str(p.url, 300) });
        },
        // Unread messages on the taskbar button; 0 removes the counter.
        badge: function (n) {
          var count = Math.floor(Number(n));
          return call({ type: "badge", count: count > 0 ? Math.min(count, 100000) : 0 });
        },
        // What the header and the side menu show; null on pages without sections.
        bars: function (state) { return call({ type: "bars", state: state || null }); },
        // A call between people; null when there is none.
        call: function (state) { return call({ type: "call", state: state || null }); },
        // Linux only: letters for the engine of calls inside the program. Its answers come as "vv-peer" events.
        peer: function (op) { return op && typeof op.op === "string" ? call({ type: "peer", op: op }) : Promise.resolve(false); },
        checkUpdates: function () { return call({ type: "checkUpdates" }); },
        importVpn: function (url, name) {
          if (typeof url !== "string" || url.length > 200) return Promise.resolve(false);
          return call({ type: "vpnImport", url: url, name: str(name, 100) });
        },
        openTorrent: function (uri) {
          if (typeof uri !== "string" || !/^magnet:\?xt=urn:btih:/i.test(uri)) return Promise.resolve(false);
          return call({ type: "magnet", uri: uri.slice(0, 8192) });
        },
      }),
      enumerable: false,
    });
  } catch (e) {}
  // Tells the app that the site answers, so it stops retrying the first page.
  send({ type: "ready" });
  try { window.dispatchEvent(new Event("vvvion-desktop-ready")); } catch (e) {}
  document.addEventListener("DOMContentLoaded", function () {
    var root = document.documentElement;
    root.classList.add("vv-desktop");
    var theme;
    function reportTheme() {
      var appearance = root.classList.contains("light") ? "light" : "dark";
      if (appearance !== theme) {
        theme = appearance;
        send({ type: "appearance", theme: appearance });
      }
    }
    new MutationObserver(reportTheme).observe(root, { attributes: true, attributeFilter: ["class"] });
    reportTheme();
  });

  // App shortcuts work even when the site has focus.
  window.addEventListener(
    "keydown",
    function (e) {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      var key = null;
      if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) key = "Ctrl+" + e.code.slice(5);
      else if (e.shiftKey && e.code === "KeyT") key = "Ctrl+Shift+T";
      else if (e.shiftKey && e.code === "KeyV") {
        if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches("input, textarea"))) return;
        key = "Ctrl+Shift+V";
      }
      else if (e.shiftKey && e.code === "KeyD") key = "Ctrl+Shift+D";
      else if (!e.shiftKey && e.code === "Comma") key = "Ctrl+,";
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      send({ type: "shortcut", key: key });
    },
    true
  );

  // F11 toggles the app's fullscreen (unless a video is in HTML fullscreen); Esc leaves
  // it, but only when the page itself did not use Esc (dialogs, players, menus).
  window.addEventListener(
    "keydown",
    function (e) {
      if (e.code !== "F11" || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (document.fullscreenElement) return;
      e.preventDefault();
      send({ type: "shortcut", key: "F11" });
    },
    true
  );
  window.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || e.defaultPrevented || document.fullscreenElement) return;
    send({ type: "shortcut", key: "Escape" });
  });

  // A dropped .torrent goes to VVVion Torrents instead of being uploaded.
  window.addEventListener(
    "drop",
    function (e) {
      // An upload zone of the site (Disk, attachments) can opt out: data-vv-upload.
      var t = e.target;
      if (t && t.closest && t.closest("[data-vv-upload]")) return;
      var files = (e.dataTransfer && e.dataTransfer.files) || [];
      var f = null;
      for (var i = 0; i < files.length; i++) if (/\.torrent$/i.test(files[i].name)) f = files[i];
      if (!f || f.size > 16 * 1024 * 1024) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      f.arrayBuffer().then(function (buf) {
        var bytes = new Uint8Array(buf), bin = "";
        for (var j = 0; j < bytes.length; j += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(j, j + 0x8000));
        send({ type: "torrentFile", name: f.name.slice(0, 200), data: btoa(bin) });
      });
    },
    true
  );

  // Remember the current section so the app reopens where the user left off.
  var lastPath = "";
  function reportPath() {
    var p = location.pathname + location.search;
    if (p !== lastPath && p.length < 400) {
      lastPath = p;
      send({ type: "path", path: p });
    }
  }
  ["pushState", "replaceState"].forEach(function (m) {
    var orig = history[m];
    history[m] = function () {
      var r = orig.apply(this, arguments);
      setTimeout(reportPath, 0);
      return r;
    };
  });
  window.addEventListener("popstate", reportPath);
  setTimeout(reportPath, 1500);

  // Media session: remember the site's handlers so the tray menu / media keys can
  // drive the player, and report what is playing for the tray tooltip.
  var ms = navigator.mediaSession;
  if (ms && typeof ms.setActionHandler === "function") {
    var handlers = {};
    var orig = ms.setActionHandler.bind(ms);
    ms.setActionHandler = function (action, handler) {
      handlers[action] = handler;
      return orig(action, handler);
    };
    Object.defineProperty(window, "__vvDesktopMedia", {
      value: function (action) {
        if (action === "toggle") action = ms.playbackState === "playing" ? "pause" : "play";
        var h = handlers[action];
        if (typeof h === "function") {
          try { h({ action: action }); } catch (e) {}
          setTimeout(reportMedia, 0);
        }
      },
    });
    var last = "";
    function reportMedia() {
      var m = ms.metadata;
      var st = { type: "media", playing: ms.playbackState === "playing", title: (m && m.title) || "", artist: (m && m.artist) || "" };
      st.title = String(st.title).slice(0, 200);
      st.artist = String(st.artist).slice(0, 200);
      var key = JSON.stringify(st);
      if (key !== last) {
        last = key;
        send(st);
      }
    }
    reportMedia();
    setInterval(reportMedia, 750);
  }
})();
