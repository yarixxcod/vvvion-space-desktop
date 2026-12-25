"""Starts the installed TUN helper as root, sends traffic through the adapter and stops it.

The helper is the real one from the package, so its own checks of owners, hashes and the
config are part of the test. The traffic goes out directly: no VPN server is involved.
"""
import json, struct, subprocess, time

HELPER = "/usr/lib/VVVion Space/vpn/vvvion-vpn-helper"
CONFIG = {
    "log": {"disabled": True},
    "inbounds": [{"type": "tun", "tag": "tun-in", "interface_name": "VVVion", "address": ["172.19.0.1/30", "fdfe:dcba:9876::1/126"], "mtu": 1500,
                  "auto_route": True, "strict_route": True, "stack": "mixed", "dns_mode": "hijack",
                  "route_exclude_address": ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "168.63.129.16/32"]}],
    "outbounds": [{"type": "direct", "tag": "direct"}],
    "route": {"final": "direct", "auto_detect_interface": True, "default_domain_resolver": "dns-direct"},
    "dns": {"final": "dns-direct", "servers": [{"type": "local", "tag": "dns-direct"}]},
    "experimental": {"clash_api": {"external_controller": "127.0.0.1:19821", "secret": "ci"}},
}


def run(*args):
    return subprocess.run(args, capture_output=True, text=True, timeout=30)


def ask(helper, body):
    raw = json.dumps(body).encode()
    helper.stdin.write(struct.pack("<I", len(raw)) + raw)
    helper.stdin.flush()
    size = struct.unpack("<I", helper.stdout.read(4))[0]
    return json.loads(helper.stdout.read(size))


def adapter():
    return run("ip", "link", "show", "VVVion").returncode == 0


def start():
    return subprocess.Popen(["sudo", HELPER], stdin=subprocess.PIPE, stdout=subprocess.PIPE)


rules = run("ip", "rule").stdout
assert run(HELPER).returncode == 3, "refuses to work without root"

helper = start()
bad = dict(CONFIG, outbounds=[{"type": "socks", "tag": "x"}])
assert ask(helper, {"op": "start", "config": bad})["message"] == "rejected"
answer = ask(helper, {"op": "start", "config": CONFIG})
assert answer["ok"], answer
for _ in range(50):
    if adapter():
        break
    time.sleep(0.2)
assert adapter(), "the adapter did not appear"
time.sleep(1)
page = run("curl", "-sS", "-m", "20", "-o", "/dev/null", "-w", "%{http_code}", "https://github.com")
traffic = run("curl", "-sS", "-m", "5", "-H", "Authorization: Bearer ci", "http://127.0.0.1:19821/connections").stdout
print("page:", page.stdout, page.stderr.strip(), "| core counted:", json.loads(traffic).get("downloadTotal"))
assert page.stdout.startswith(("2", "3")) and json.loads(traffic)["downloadTotal"] > 0
assert ask(helper, {"op": "stop"})["ok"]
assert not adapter(), "the adapter is gone before the answer"
assert run("ip", "rule").stdout == rules, run("ip", "rule").stdout
print("stop: clean")

# The app has crashed: the input ends without a word.
assert ask(helper, {"op": "start", "config": CONFIG})["ok"]
time.sleep(2)
assert adapter()
helper.stdin.close()
helper.wait(15)
assert not adapter()
print("end of input: clean")
