#!/usr/bin/env python3
"""The engine of calls against a real Chrome and against itself: both ways of ringing, voice and picture. No microphone is needed."""
import json, os, queue, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PROGRAM = sys.argv[1]
ENV = {**os.environ, "VVVION_CALL_TEST": "1", "GST_DEBUG": "2", "GST_DEBUG_NO_COLOR": "1"}

class Engine:
    def __init__(self):
        self.child = subprocess.Popen([PROGRAM], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=ENV)
        self.said, self.errors, self.states = queue.Queue(), [], []
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=lambda: self.errors.extend(self.child.stderr), daemon=True).start()
    def _read(self):
        for line in self.child.stdout:
            word = json.loads(line)
            if word["type"] == "state": self.states.append(word["state"])
            self.said.put(word)
    def tell(self, **op):
        self.child.stdin.write(json.dumps(op) + "\n"); self.child.stdin.flush()
    def until(self, kind, on_ice, seconds=15):
        end = time.time() + seconds
        while time.time() < end:
            try: word = self.said.get(timeout=0.5)
            except queue.Empty: continue
            if word["type"] == "ice": on_ice(word)
            if word["type"] == "error": raise SystemExit(f"error: {word} {''.join(self.errors)}")
            if word["type"] == kind: return word
        raise SystemExit(f"no {kind}: {''.join(self.errors)[-2000:]}")
    def end(self):
        self.tell(op="close"); self.child.wait(10); time.sleep(0.2)
        tail = "".join(self.errors)
        line = [row for row in tail.splitlines() if row.startswith("HEARD")]
        assert line, tail[-2000:]
        _, heard, _, seen = line[-1].split()
        return int(heard), int(seen)

def pair():
    """Two engines call each other."""
    a, b = Engine(), Engine()
    to = lambda other: lambda word: other.tell(op="ice", candidate=word["candidate"], index=word["index"])
    for one in (a, b):
        one.tell(op="open", video=False); one.until("ready", lambda _: None); one.tell(op="servers", ice=[])
    a.tell(op="offer")
    offer = a.until("offer", to(b)); b.tell(op="remote", type="offer", sdp=offer["sdp"])
    answer = b.until("answer", to(a)); a.tell(op="remote", type="answer", sdp=answer["sdp"])
    end = time.time() + 15
    while time.time() < end and not ("connected" in a.states and "connected" in b.states):
        for one, other in ((a, b), (b, a)):
            try: word = one.said.get(timeout=0.1)
            except queue.Empty: continue
            if word["type"] == "ice": to(other)(word)
    assert "connected" in a.states and "connected" in b.states, (a.states, b.states, "".join(a.errors + b.errors)[-3000:])
    a.tell(op="camera", on=True); assert a.until("camera", to(b))["on"] is True
    time.sleep(4)
    a.tell(op="camera", on=False); assert a.until("camera", to(b))["on"] is False
    heard = a.end(), b.end()
    assert heard[0][0] > 5 and heard[1][0] > 5 and heard[1][1] > 20, (heard, [row for row in offer["sdp"].splitlines() + answer["sdp"].splitlines() if row.startswith(("m=", "a=send", "a=recv", "a=inact", "a=rtpmap", "a=mid"))], "".join(a.errors)[-900:], "".join(b.errors)[-900:])
    print("two engines:", heard, flush=True)

PAGE = """<!doctype html><script>
const tell = (word) => fetch("/in", { method: "POST", body: JSON.stringify(word) });
const pc = new RTCPeerConnection({ bundlePolicy: "max-bundle" });
pc.onicecandidate = (event) => { if (event.candidate?.candidate) tell({ op: "ice", candidate: event.candidate.candidate, index: event.candidate.sdpMLineIndex }); };
const there = new MediaStream(), film = document.createElement("video");
film.muted = true; film.autoplay = true; document.documentElement.append(film);
pc.ontrack = (event) => { there.addTrack(event.track); film.srcObject = there; };
(async () => {
  const own = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
  const calls = location.hash === "#calls";
  if (calls) {
    pc.addTransceiver(own.getAudioTracks()[0]); pc.addTransceiver(own.getVideoTracks()[0]);
    await pc.setLocalDescription(await pc.createOffer()); tell({ op: "remote", type: "offer", sdp: pc.localDescription.sdp });
  }
  const early = [];
  for (;;) {
    const word = await (await fetch("/out")).json();
    if (word.type === "offer" || word.type === "answer") {
      await pc.setRemoteDescription({ type: word.type, sdp: word.sdp });
      for (const item of early.splice(0)) await pc.addIceCandidate(item);
      if (word.type === "offer") {
        for (const line of pc.getTransceivers()) { line.direction = "sendrecv"; await line.sender.replaceTrack(line.receiver.track.kind === "audio" ? own.getAudioTracks()[0] : own.getVideoTracks()[0]); }
        await pc.setLocalDescription(await pc.createAnswer()); tell({ op: "remote", type: "answer", sdp: pc.localDescription.sdp });
      }
    } else if (word.type === "ice") { const item = { candidate: word.candidate, sdpMLineIndex: word.index }; if (pc.remoteDescription) await pc.addIceCandidate(item).catch(() => {}); else early.push(item); }
    else if (word.type === "report") {
      let sound = 0, picture = 0, wide = film.videoWidth;
      (await pc.getStats()).forEach((row) => { if (row.type === "inbound-rtp" && row.kind === "audio") sound = row.totalAudioEnergy; if (row.type === "inbound-rtp" && row.kind === "video") picture = row.framesDecoded; });
      tell({ op: "report", state: pc.connectionState, sound, picture, wide });
    }
  }
})().catch((error) => tell({ op: "report", state: String(error) }));
</script>"""

def chrome(calls):
    """The browser of the other person: it calls, or it is called."""
    engine, out, report = Engine(), queue.Queue(), queue.Queue()
    class Door(BaseHTTPRequestHandler):
        def log_message(self, *_): pass
        def do_GET(self):
            if self.path == "/out":
                try: body = json.dumps(out.get(timeout=20)).encode()
                except queue.Empty: body = b'{"type":"none"}'
            else: body = PAGE.encode()
            self.send_response(200); self.send_header("content-type", "application/json" if self.path == "/out" else "text/html"); self.end_headers(); self.wfile.write(body)
        def do_POST(self):
            word = json.loads(self.rfile.read(int(self.headers["content-length"])))
            if word["op"] == "report": report.put(word)
            else: engine.tell(**word)
            self.send_response(204); self.end_headers()
    door = ThreadingHTTPServer(("127.0.0.1", 0), Door)
    threading.Thread(target=door.serve_forever, daemon=True).start()
    engine.tell(op="open", video=True); engine.until("ready", lambda _: None); engine.tell(op="servers", ice=[])
    home = tempfile.mkdtemp()
    browser = subprocess.Popen(["google-chrome", "--headless=new", "--no-sandbox", f"--user-data-dir={home}", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required",
        f"http://127.0.0.1:{door.server_port}/{'#calls' if calls else ''}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        began = time.time()
        if not calls: engine.tell(op="offer")
        out.put(engine.until("answer" if calls else "offer", out.put, 30))
        while time.time() - began < 40 and "connected" not in engine.states:
            try: word = engine.said.get(timeout=0.2)
            except queue.Empty: continue
            if word["type"] == "ice": out.put(word)
        assert "connected" in engine.states, (engine.states, "".join(engine.errors)[-3000:])
        time.sleep(6)
        out.put({"type": "report"})
        seen = report.get(timeout=25)
    finally: browser.kill()
    heard = engine.end()
    print("Chrome calls:" if calls else "Chrome is called:", seen, "engine:", heard, flush=True)
    assert seen["state"] == "connected" and seen["sound"] > 0 and seen["picture"] > 20 and seen["wide"] == 960, seen
    assert heard[0] > 5 and heard[1] > 20, heard

if __name__ == "__main__":
    pair()
    chrome(calls=True)
    chrome(calls=False)
    print("::notice title=Calls on Linux::the engine talks to itself and to Chrome both ways")
