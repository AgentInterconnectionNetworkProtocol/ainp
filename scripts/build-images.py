#!/usr/bin/env python3
"""
Builds the diagrams in docs/images/ (SVG, plus PNG renders when Google Chrome is available).

    python3 scripts/build-images.py

SVGs are hand-written so they stay crisp, diffable and editable. Logos are embedded as data
URIs because GitHub renders SVGs through <img>, which blocks external resources.
"""
import base64
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent.parent
IMG = ROOT / "docs" / "images"
LOGOS = IMG / "logos"

FONT = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
MONO = "'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace"
ORANGE = "#FF6A2C"   # 独行录 brand
PURPLE = "#6E33FF"   # AgentMe (连连AI) brand (left)
BLUE = "#0A84FF"     # AgentMe (连连AI) brand (right)
INK = "#1B1B2F"
MUTED = "#6B7280"
LINE = "#D7DAE3"


def data_uri(path: Path) -> str:
    mime = "image/svg+xml" if path.suffix == ".svg" else "image/png"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def svg(w, h, body, defs=""):
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" font-family="{FONT}">
<defs>
  <linearGradient id="brand" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="{ORANGE}"/><stop offset="0.5" stop-color="{PURPLE}"/><stop offset="1" stop-color="{BLUE}"/>
  </linearGradient>
  <linearGradient id="ll" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{PURPLE}"/><stop offset="1" stop-color="{BLUE}"/></linearGradient>
  <linearGradient id="dx" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF8038"/><stop offset="1" stop-color="#EF6B20"/></linearGradient>
  <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
    <path d="M0,0 L10,5 L0,10 z" fill="{INK}"/>
  </marker>
  <marker id="arrowMuted" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
    <path d="M0,0 L10,5 L0,10 z" fill="{MUTED}"/>
  </marker>
  <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
    <feDropShadow dx="0" dy="4" stdDeviation="8" flood-color="#1B1B2F" flood-opacity="0.10"/>
  </filter>
  {defs}
</defs>
{body}
</svg>
"""


def text(x, y, s, size=16, weight=400, fill=INK, anchor="start", family=None, extra=""):
    fam = f' font-family="{family}"' if family else ""
    return f'<text x="{x}" y="{y}" font-size="{size}" font-weight="{weight}" fill="{fill}" text-anchor="{anchor}"{fam} {extra}>{s}</text>'


def rect(x, y, w, h, fill="#fff", stroke=LINE, r=14, extra=""):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}" stroke="{stroke}" {extra}/>'


def member_dots(cx, cy, r, n, color, start=0.0):
    import math
    out = []
    for i in range(n):
        a = start + i * 2 * math.pi / n
        x, y = cx + r * math.cos(a), cy + r * math.sin(a)
        out.append(f'<line x1="{cx}" y1="{cy}" x2="{x:.1f}" y2="{y:.1f}" stroke="{color}" stroke-opacity="0.25" stroke-width="1.5"/>')
        out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="5" fill="{color}" fill-opacity="0.55"/>')
    return "".join(out)


# ---------------------------------------------------------------------------
# Banner (README header) and social preview
# ---------------------------------------------------------------------------

def network_art(ox, oy, scale=1.0):
    """Interconnected platform nodes; ox/oy = top-left of a 520x360 box."""
    s = scale
    P = lambda x, y: (ox + x * s, oy + y * s)
    nodes = [
        ("独行录", P(120, 110), "url(#dx)", ORANGE, 7),
        ("AgentMe (连连AI)", P(390, 95), "url(#ll)", PURPLE, 7),
        ("OPC 社区", P(90, 285), "#11A683", "#11A683", 5),
        ("投资人俱乐部", P(300, 300), "#F2B705", "#D19A00", 5),
        ("Your platform", P(470, 245), "#fff", MUTED, 0),
    ]
    edges = [(0, 1), (0, 2), (0, 3), (1, 3), (1, 4), (2, 3), (3, 4), (0, 4), (1, 2)]
    out = []
    for a, b in edges:
        (x1, y1), (x2, y2) = nodes[a][1], nodes[b][1]
        dash = ' stroke-dasharray="6 6"' if 4 in (a, b) else ""
        out.append(f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="url(#brand)" stroke-opacity="0.55" stroke-width="{2.5*s:.1f}"{dash}/>')
    # packets on a few edges
    for (a, b, t) in [(0, 1, 0.42), (1, 3, 0.55), (0, 2, 0.65), (3, 4, 0.45)]:
        (x1, y1), (x2, y2) = nodes[a][1], nodes[b][1]
        x, y = x1 + (x2 - x1) * t, y1 + (y2 - y1) * t
        out.append(f'<rect x="{x-9*s:.1f}" y="{y-6*s:.1f}" width="{18*s:.1f}" height="{12*s:.1f}" rx="{3*s:.1f}" fill="#fff" stroke="{INK}" stroke-width="1.2"/>')
        out.append(f'<path d="M{x-9*s:.1f},{y-6*s:.1f} L{x:.1f},{y+1*s:.1f} L{x+9*s:.1f},{y-6*s:.1f}" fill="none" stroke="{INK}" stroke-width="1.2"/>')
    for i, (label, (x, y), fill, color, n) in enumerate(nodes):
        r = (34 if i < 2 else 26) * s
        out.append(member_dots(x, y, r + 26 * s, n, color, start=i * 0.7))
        stroke = f' stroke="{MUTED}" stroke-width="2" stroke-dasharray="5 5"' if i == 4 else ' stroke="#fff" stroke-width="3"'
        out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r:.1f}" fill="{fill}"{stroke} filter="url(#shadow)"/>')
        if i == 4:
            out.append(text(f"{x:.1f}", f"{y+6*s:.1f}", "+", int(26 * s), 300, MUTED, "middle"))
        ly = y + r + 48 * s
        lw = sum(15 * s * (1.0 if ord(ch) > 0x2E80 else 0.58) for ch in label) + 18 * s
        out.append(f'<rect x="{x - lw/2:.1f}" y="{ly - 17*s:.1f}" width="{lw:.1f}" height="{24*s:.1f}" rx="{12*s:.1f}" fill="#fff" fill-opacity="0.92"/>')
        out.append(text(f"{x:.1f}", f"{ly:.1f}", label, int(15 * s), 600, INK if i < 4 else MUTED, "middle"))
    return "".join(out)


def banner(w=1280, h=440, social=False):
    dx_logo = data_uri(LOGOS / "duxinglu.svg")
    ll_logo = data_uri(LOGOS / "agentme-icon.png")
    k = 1.0 if not social else 1.15
    top = 70 if not social else 120
    body = [
        f'<rect width="{w}" height="{h}" fill="#FCFCFE"/>',
        f'<rect width="{w}" height="{h}" fill="url(#glow)"/>',
        text(70, top + 70 * k, "AINP", int(108 * k), 800, "url(#brand)", extra='letter-spacing="-2"'),
        text(74, top + 118 * k, "Agent Interconnection Network Protocol", int(28 * k), 600, INK),
        text(74, top + 156 * k, "智能体互联网络协议 · 让每个平台上的人，都能找到彼此", int(21 * k), 500, MUTED),
        text(74, top + 200 * k, "Cross-platform matching · Member consent · Messaging · MCP", int(15 * k), 500, "#4B5563"),
        text(74, h - (64 if not social else 96), "DRAFTED BY", 12, 700, MUTED, extra='letter-spacing="2"'),
        f'<image href="{dx_logo}" x="72" y="{h - (52 if not social else 84)}" height="40" width="{40*577.376/240:.0f}"/>',
        text(196, h - (24 if not social else 56), "×", 26, 300, MUTED),
        f'<image href="{ll_logo}" x="226" y="{h - (52 if not social else 84)}" height="40" width="40"/>',
        text(274, h - (25 if not social else 57), "AgentMe (连连AI)", 20, 700),
        network_art(w - 580, (40 if not social else 130), 1.0 if not social else 1.03),
    ]
    defs = f'<radialGradient id="glow" cx="0.78" cy="0.45" r="0.6"><stop offset="0" stop-color="{PURPLE}" stop-opacity="0.08"/><stop offset="0.6" stop-color="{ORANGE}" stop-opacity="0.04"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>'
    return svg(w, h, "\n".join(body), defs)


# ---------------------------------------------------------------------------
# Islands → network
# ---------------------------------------------------------------------------

def islands():
    w, h = 1200, 470
    out = [f'<rect width="{w}" height="{h}" fill="#fff"/>']
    def island(cx, cy, label, sub, color, n):
        return (member_dots(cx, cy, 52, n, color) +
                f'<circle cx="{cx}" cy="{cy}" r="30" fill="{color}" stroke="#fff" stroke-width="3" filter="url(#shadow)"/>' +
                rect(cx - 84, cy + 56, 168, 44, "#fff", "none", 8) +
                text(cx, cy + 73, label, 15, 600, INK, "middle") + text(cx, cy + 91, sub, 12, 400, MUTED, "middle"))
    spots = [(110, 140, "独行录", "OPC founders", "url(#dx)", 6), (330, 140, "AgentMe (连连AI)", "Founders and investors", "url(#ll)", 6),
             (110, 330, "OPC 社区 A", "New community", "#11A683", 3), (330, 330, "Investor Club", "Angel investors", "#D19A00", 4)]
    # left panel
    out.append(rect(20, 20, 520, 430, "#FAFAFC", LINE, 20))
    out.append(text(40, 56, "Today · 信息孤岛", 20, 700))
    out.append(text(40, 80, "Members can only find people on their own platform.", 13, 400, MUTED))
    for (x, y, l, s, c, n) in spots:
        out.append(island(x + 40, y + 10, l, s, c, n))
    # arrow
    out.append(f'<line x1="556" y1="235" x2="636" y2="235" stroke="{INK}" stroke-width="3" marker-end="url(#arrow)"/>')
    out.append(text(596, 220, "AINP", 15, 800, "url(#brand)", "middle"))
    # right panel
    out.append(rect(660, 20, 520, 430, "#FFFFFF", LINE, 20))
    out.append(text(680, 56, "With AINP · 互联互通", 20, 700))
    out.append(text(680, 80, "Each partner matches the request with members who opted in.", 13, 400, MUTED))
    pts = [(x + 690, y + 10) for (x, y, *_r) in spots]
    for a, b in [(0, 1), (0, 2), (0, 3), (1, 2), (1, 3), (2, 3)]:
        (x1, y1), (x2, y2) = pts[a], pts[b]
        out.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="#8463D7" stroke-width="2" stroke-opacity="0.55"/>')
    for (x, y, l, s, c, n), (px, py) in zip(spots, pts):
        out.append(island(px, py, l, "partner matching", c, n))
    out.append(rect(861, 229, 98, 32, "#fff", PURPLE, 16))
    out.append(text(910, 250, "AINP", 14, 700, PURPLE, "middle", MONO))
    return svg(w, h, "\n".join(out))


# ---------------------------------------------------------------------------
# Protocol stack
# ---------------------------------------------------------------------------

def stack():
    w, h = 1100, 560
    out = [f'<rect width="{w}" height="{h}" fill="#fff"/>']
    out.append(text(40, 50, "AINP protocol stack", 24, 800))
    out.append(text(40, 76, "Nodes declare supported profiles in their manifest. A missing capability returns unsupported_profile.", 14, 400, MUTED))

    def layer(y, label, sub, boxes, color, height=86):
        o = [rect(40, y, 860, height, "#FAFAFC", LINE, 16), text(60, y + 36, label, 17, 800, color), text(60, y + 58, sub, 12, 400, MUTED)]
        x = 250
        bw = (630 - 12 * (len(boxes) - 1)) / len(boxes)
        for (t1, t2, solid) in boxes:
            dash = "" if solid else ' stroke-dasharray="5 4"'
            o.append(f'<rect x="{x:.0f}" y="{y+14}" width="{bw:.0f}" height="{height-28}" rx="10" fill="#fff" stroke="{color}" stroke-width="1.6"{dash}/>')
            o.append(text(f"{x + bw/2:.0f}", y + height / 2 - 2, t1, 14, 700, INK, "middle"))
            o.append(text(f"{x + bw/2:.0f}", y + height / 2 + 17, t2, 11, 400, MUTED, "middle"))
            x += bw + 12
        return "".join(o)

    out.append(layer(100, "Bindings", "who calls a node", [
        ("Platform backends", "REST · server-to-server", True),
        ("Personal AI agents", "MCP tools via home node", True)], "#0F766E"))
    out.append(layer(200, "Profiles", "pick what you need", [
        ("Intent", "need → candidates", True), ("Channel", "relayed conversation", True),
        ("Directory", "opt-in cards", False), ("Feedback", "reply / deal / report", False)], PURPLE, 96))
    out.append(layer(310, "Core", "required", [
        ("Manifest", "/.well-known/ainp.json", True), ("Signing", "Ed25519 per request", True),
        ("Peering", "POST /hello", True), ("Errors", "retryable + exits", True)], ORANGE))
    out.append(layer(410, "Transport", "between nodes", [("HTTPS + JSON", "push between servers · no long-lived connections", True)], INK, 76))
    # side notes
    out.append(f'<path d="M915,110 h14 v384 h-14" fill="none" stroke="{MUTED}" stroke-width="1.5"/>')
    out.append(text(945, 230, "AINP Basic", 15, 800, INK))
    out.append(text(945, 250, "Core + Intent + Channel", 12, 400, MUTED))
    out.append(text(945, 290, "AINP Full", 15, 800, INK))
    out.append(text(945, 310, "+ Directory + Feedback", 12, 400, MUTED))
    out.append(text(945, 360, "dashed = optional", 12, 400, MUTED))
    out.append(text(40, 530, "Matching, ranking, UI and business rules stay inside each platform. AINP only standardises what crosses the wire.", 13, 500, "#4B5563"))
    return svg(w, h, "\n".join(out))


# ---------------------------------------------------------------------------
# How it works (intent → candidates → channel → messages)
# ---------------------------------------------------------------------------

def how():
    w, h = 1200, 560
    out = [f'<rect width="{w}" height="{h}" fill="#fff"/>']
    out.append(text(40, 48, "How a need finds its person across platforms", 24, 800))
    out.append(text(40, 74, "Matching happens where the data lives. Contact always goes through the member's home platform.", 14, 400, MUTED))

    def platform(x, label, grad, color, people):
        o = [rect(x, 100, 300, 420, "#FAFAFC", LINE, 22),
             f'<rect x="{x}" y="100" width="300" height="56" rx="22" fill="{grad}"/>',
             f'<rect x="{x}" y="134" width="300" height="22" fill="{grad}"/>',
             text(x + 150, 136, label, 19, 800, "#fff", "middle")]
        y = 190
        for (name, role, hl) in people:
            stroke = color if hl else LINE
            o.append(rect(x + 24, y, 252, 54, "#fff", stroke, 12, 'stroke-width="1.6"'))
            o.append(f'<circle cx="{x+52}" cy="{y+27}" r="14" fill="{color}" fill-opacity="{0.9 if hl else 0.35}"/>')
            o.append(text(x + 76, y + 24, name, 14, 700))
            o.append(text(x + 76, y + 42, role, 11, 400, MUTED))
            y += 66
        o.append(text(x + 150, 494, "own users · own ranking · own UI", 12, 500, MUTED, "middle"))
        return "".join(o)

    out.append(platform(40, "AgentMe (连连AI)", "url(#ll)", PURPLE, [("林一", "OPC 社区主理人 · posts a need", True), ("陈总", "天使投资人", False), ("Sophie", "VC scout", False)]))
    out.append(platform(860, "独行录", "url(#dx)", ORANGE, [("阿青", "小程序开发者 · best match", True), ("老K", "后端 / 报名系统", False), ("Mia", "UI 设计", False), ("小满", "opted out · never shared", False)]))

    steps = [
        (170, "① POST /intents", "“找能做微信小程序的开发者”", PURPLE, "r"),
        (250, "② match locally", "独行录 runs its own algorithm", MUTED, "self"),
        (320, "③ candidates", "pseudonymous cards · no phone / WeChat", ORANGE, "l"),
        (395, "④ POST /channels", "opener → 阿青 (auto or consent)", PURPLE, "r"),
        (465, "⑤ messages ⇄", "relayed both ways by both nodes", INK, "both"),
    ]
    for (y, t1, t2, color, d) in steps:
        if d == "self":
            out.append(rect(470, y - 26, 260, 50, "#fff", LINE, 12, 'stroke-dasharray="5 4"'))
            out.append(text(600, y - 5, t1, 15, 800, INK, "middle"))
            out.append(text(600, y + 14, t2, 11, 400, MUTED, "middle"))
            continue
        x1, x2 = (360, 840) if d in ("r", "both") else (840, 360)
        start = ' marker-start="url(#arrow)"' if d == "both" else ""
        out.append(f'<line x1="{x1}" y1="{y}" x2="{x2}" y2="{y}" stroke="{color}" stroke-width="2.5" marker-end="url(#arrow)"{start}/>')
        out.append(f'<rect x="{600-150}" y="{y-38}" width="300" height="30" rx="8" fill="#fff"/>')
        out.append(text(600, y - 17, t1, 15, 800, color if color != MUTED else INK, "middle", MONO))
        out.append(text(600, y + 20, t2, 12, 400, MUTED, "middle"))
    return svg(w, h, "\n".join(out))


# ---------------------------------------------------------------------------
# Privacy: pairwise handles
# ---------------------------------------------------------------------------

def privacy():
    w, h = 1150, 470
    out = [f'<rect width="{w}" height="{h}" fill="#fff"/>']
    out.append(text(40, 48, "One member, two different handles", 24, 800))
    out.append(text(40, 74, "Each partner gets a different handle. Only the receiving peer can use that handle to request a channel.", 14, 400, MUTED))
    # home platform
    out.append(rect(40, 110, 330, 320, "#FFF7F2", "#FFD2BC", 22))
    out.append(text(205, 145, "独行录 (home)", 18, 800, ORANGE, "middle"))
    out.append(f'<circle cx="205" cy="215" r="36" fill="url(#dx)" stroke="#fff" stroke-width="3" filter="url(#shadow)"/>')
    out.append(text(205, 222, "阿青", 17, 800, "#fff", "middle"))
    out.append(rect(70, 275, 270, 120, "#fff", "#FFD2BC", 12))
    out.append(text(90, 302, "🔒 stays inside", 13, 800, INK))
    out.append(text(90, 326, "phone 138····5678", 13, 400, MUTED, family=MONO))
    out.append(text(90, 348, "WeChat aqing_dev", 13, 400, MUTED, family=MONO))
    out.append(text(90, 370, "internal id dx-u1", 13, 400, MUTED, family=MONO))
    # peers
    peers = [(150, "AgentMe (连连AI)", "url(#ll)", PURPLE, "h_nTczYLqN…@opcmenu.com"), (330, "OPC 圈", "#11A683", "#11A683", "h_gNb2x5u4…@opcmenu.com")]
    for (y, name, fill, color, hnd) in peers:
        out.append(f'<line x1="370" y1="{y+60}" x2="790" y2="{y+60}" stroke="{color}" stroke-width="2.5" marker-end="url(#arrow)"/>')
        out.append(rect(420, y + 26, 320, 30, "#fff", color, 8))
        out.append(text(580, y + 46, hnd, 13, 700, color, "middle", MONO))
        out.append(text(580, y + 84, "card: name · headline · canOffer (scrubbed)", 12, 400, MUTED, "middle"))
        out.append(f'<circle cx="850" cy="{y+60}" r="44" fill="{fill}" stroke="#fff" stroke-width="3" filter="url(#shadow)"/>')
        if name == "AgentMe (连连AI)":
            out.append(text(850, y + 57, "AgentMe", 15, 800, "#fff", "middle"))
            out.append(text(850, y + 76, "(连连AI)", 13, 600, "#fff", "middle"))
        else:
            out.append(text(850, y + 66, name, 15, 800, "#fff", "middle"))
    # misuse
    out.append(f'<path d="M895,375 C1010,320 1010,250 895,225" fill="none" stroke="#DC2626" stroke-width="2" stroke-dasharray="6 5" marker-end="url(#arrowMuted)"/>')
    out.append(text(982, 293, "OPC 圈 reuses the ID", 12, 700, "#DC2626"))
    out.append(text(982, 315, "→ handle_unknown", 12, 700, "#DC2626", family=MONO))
    out.append(text(40, 455, "Pairwise HMAC-SHA256 · the host checks the peer before opening a channel", 12, 500, "#4B5563", family=MONO))
    return svg(w, h, "\n".join(out))


def render_png(svg_path: Path, png_path: Path, w: int, h: int):
    chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    chrome = chrome if os.path.exists(chrome) else shutil.which("google-chrome") or shutil.which("chromium")
    if not chrome:
        raise RuntimeError("Rendering PNGs requires Chrome or Chromium")
    html = svg_path.with_suffix(".tmp.html")
    html.write_text(f'<html><body style="margin:0"><img src="{svg_path.name}" width="{w}" height="{h}"></body></html>')
    try:
        with tempfile.TemporaryDirectory(prefix="ainp-chrome-") as profile:
            subprocess.run([chrome, f"--user-data-dir={profile}", "--no-first-run", "--disable-background-networking", "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2",
                        f"--window-size={w},{h}", f"--screenshot={png_path}", html.as_uri()],
                       check=True, capture_output=True, timeout=60)
        print(f"  rendered {os.path.relpath(png_path, ROOT)}")
    finally:
        html.unlink(missing_ok=True)


def main():
    IMG.mkdir(parents=True, exist_ok=True)
    outputs = {
        "banner.svg": (banner(), 1280, 440),
        "social-preview.svg": (banner(1280, 640, social=True), 1280, 640),
        "islands-to-network.svg": (islands(), 1200, 470),
        "protocol-stack.svg": (stack(), 1100, 560),
        "how-it-works.svg": (how(), 1200, 560),
        "privacy-handles.svg": (privacy(), 1150, 470),
    }
    for name, (content, w, h) in outputs.items():
        ElementTree.fromstring(content)
        (IMG / name).write_text(content, encoding="utf-8")
        print(f"wrote docs/images/{name}")
    preview = os.environ.get("AINP_PREVIEW_DIR")
    dest = Path(preview).expanduser().resolve() if preview else IMG
    dest.mkdir(parents=True, exist_ok=True)
    for name, (_, w, h) in outputs.items():
        publish = name in ("banner.svg", "social-preview.svg")
        if not preview and not publish:
            continue
        if dest != IMG:
            shutil.copyfile(IMG / name, dest / name)
        png = (dest / name).with_suffix(".png")
        render_png(dest / name, png, w, h)
        if publish and dest != IMG:
            shutil.copyfile(png, IMG / png.name)


if __name__ == "__main__":
    main()
