"""Build docs/assets/readme/banner.svg from the mascot art: python3 scripts/readme-banner.py docs/assets/readme/art.webp docs/assets/readme/banner.svg"""

import base64
import sys
from pathlib import Path

W, H = 1200, 420
art = base64.b64encode(Path(sys.argv[1]).read_bytes()).decode()
out = Path(sys.argv[2])

FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei','Noto Sans SC','Noto Sans CJK SC',sans-serif"
MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace"

pills = [
    ("~121 MB", "常驻内存", "pk"),
    ("~0.3%", "空闲 CPU", "pu"),
    ("一键", "Docker 部署", "cy"),
]
boot = ["proxy", "db", "api", "web", "worker"]


def pill_row():
    x, parts = 0, []
    for num, label, c in pills:
        w = (
            38
            + sum(14.5 if ord(ch) > 255 else 10 for ch in num)
            + sum(14 if ord(ch) > 255 else 8 for ch in label)
        )
        parts.append(
            f'<g transform="translate({x:.0f},0)"><rect width="{w:.0f}" height="32" rx="16" class="node"/>'
            f'<text x="16" y="21" class="ct"><tspan class="t-{c}" font-weight="800">{num}</tspan>'
            f'<tspan dx="6" class="mt">{label}</tspan></text></g>'
        )
        x += w + 10
    return "".join(parts)


def boot_row():
    parts, n, cyc = [], len(boot), 7.0
    for i, name in enumerate(boot):
        x = i * 92
        on = 0.08 + i * 0.1
        kt = f"0;{on:.2f};0.92;1"
        parts.append(
            f'<g transform="translate({x},0)"><rect width="82" height="30" rx="9" class="cap"/>'
            f'<circle cx="15" cy="15" r="4.5" class="off"/>'
            f'<circle cx="15" cy="15" r="4.5" class="f-gr" opacity="0"><animate attributeName="opacity" values="0;1;1;0" keyTimes="{kt}" dur="{cyc}s" calcMode="discrete" repeatCount="indefinite"/></circle>'
            f'<text x="27" y="20" class="u">{name}</text></g>'
        )
        if i < n - 1:
            parts.append(f'<path d="M{x + 82} 15h10" class="link"/>')
    return "".join(parts)


svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-label="HX-Webx: 单机本地服务部署监控平台">
<style>
text{{font-family:{FONT}}}
.t1{{font-size:78px;font-weight:800;letter-spacing:-1px}} .t2{{font-size:27px;font-weight:700;fill:#e6edf3}} .t3{{font-size:16px;fill:#9198a1}}
.eb{{font:600 12.5px {MONO};fill:#bc8cff;letter-spacing:2px}} .u{{font:12.5px {MONO};fill:#c9d1d9}} .bt{{font-size:12.5px;fill:#9198a1}}
.ct{{font-size:14px;font-weight:600}} .mt{{fill:#9198a1}} .node{{fill:#161b22;fill-opacity:.85;stroke:#30363d}}
.cap{{fill:#161b22;fill-opacity:.9;stroke:#30363d}} .off{{fill:#30363d}} .link{{stroke:#30363d;stroke-width:1.5;stroke-dasharray:2 3}}
.t-pk{{fill:#ff88ff}} .t-pu{{fill:#bc8cff}} .t-cy{{fill:#58c4ff}} .f-gr{{fill:#3fb950}}
.sw{{animation:sw 9s ease-in-out 1s infinite}} @keyframes sw{{0%{{transform:translateX(-300px) skewX(-20deg)}}35%,100%{{transform:translateX(1500px) skewX(-20deg)}}}}
.beat{{stroke-dasharray:640;stroke-dashoffset:640;animation:beat 3.2s linear infinite}} @keyframes beat{{to{{stroke-dashoffset:-640}}}}
@media (prefers-reduced-motion:reduce){{*{{animation:none!important}} .beat{{stroke-dashoffset:0}}}}
</style>
<defs>
<linearGradient id="tt" x1="0" x2="1"><stop offset="0" stop-color="#ff88ff"/><stop offset=".5" stop-color="#bc8cff"/><stop offset="1" stop-color="#58c4ff"/></linearGradient>
<linearGradient id="shade" x1="0" x2="1"><stop offset="0" stop-color="#0d1117"/><stop offset=".42" stop-color="#0d1117" stop-opacity=".9"/><stop offset=".62" stop-color="#0d1117" stop-opacity="0"/></linearGradient>
<linearGradient id="fadeb" x1="0" y1="0" x2="0" y2="1"><stop offset=".78" stop-color="#0d1117" stop-opacity="0"/><stop offset="1" stop-color="#0d1117" stop-opacity=".85"/></linearGradient>
<linearGradient id="swg" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#bc8cff" stop-opacity=".12"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<radialGradient id="glow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#bc8cff" stop-opacity=".22"/><stop offset="1" stop-color="#bc8cff" stop-opacity="0"/></radialGradient>
<pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#30363d" opacity=".55"/></pattern>
<clipPath id="card"><rect width="{W}" height="{H}" rx="28"/></clipPath>
</defs>
<g clip-path="url(#card)">
<rect width="{W}" height="{H}" fill="#0d1117"/>
<image href="data:image/webp;base64,{art}" x="290" y="-20" width="920" height="460" preserveAspectRatio="xMidYMid slice"/>
<rect width="{W}" height="{H}" fill="url(#shade)"/>
<rect width="{W}" height="{H}" fill="url(#fadeb)"/>
<rect width="620" height="{H}" fill="url(#dots)"/>
<circle cx="230" cy="150" r="240" fill="url(#glow)"/>
<g transform="translate(64,0)">
<text x="0" y="74" class="eb">LOCAL · DEPLOY · MONITOR</text>
<text x="-3" y="152" class="t1" fill="url(#tt)">HX-Webx</text>
<text x="0" y="196" class="t2">单机本地服务部署监控平台</text>
<text x="0" y="226" class="t3">部署 · 监控 · 开机自启 · 通知, 一个低占用的面板管住整台机器</text>
<g transform="translate(0,248)">{pill_row()}</g>
<text x="0" y="326" class="bt">开机自启 · 按顺序等就绪</text>
<path d="M150 321h40l8-12 10 22 9-16 6 6h300" fill="none" stroke="url(#tt)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".9" class="beat"/>
<g transform="translate(0,342)">{boot_row()}</g>
</g>
<rect x="0" y="0" width="160" height="{H}" fill="url(#swg)" class="sw"/>
<rect width="{W}" height="{H}" rx="28" fill="none" stroke="#30363d"/>
</g>
</svg>
"""
out.write_text(svg, encoding="utf-8")
print(out, len(svg.encode()))
