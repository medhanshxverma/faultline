"""Build a self-contained, read-only HTML recording from the Vite production output."""
import argparse
from html import escape
from pathlib import Path
import re

root=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument("output",type=Path)
args=parser.parse_args()
dist=root/"frontend/dist"
page=(dist/"index.html").read_text()
def inline_script(match):
    data=(dist/match.group(1)).read_text().replace("</script","<\\/script")
    return "<script type=\"module\">"+data+"</script>"
def inline_css(match):
    return "<style>"+(dist/match.group(1)).read_text()+"</style>"
page,n=re.subn(r'<script[^>]*src="([^"]+)"[^>]*></script>',inline_script,page)
if n!=1:raise ValueError(f"Expected one Vite entry, found {n}.")
page,n=re.subn(r'<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>',inline_css,page)
if n!=1:raise ValueError("Missing compiled stylesheet.")
# Inline a CSP in the archive. Replay is offline even when the file is served on localhost.
page=page.replace("<head>","<head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; object-src 'none'\"><script>window.FAULTLINE_RECORDED_ONLY=true</script>",1)
notices=escape((root/"THIRD_PARTY_NOTICES.md").read_text())
page=page.replace("</body>","<details style=\"margin:1rem 5%;font:13px system-ui\"><summary>Attribution and software licenses</summary><pre style=\"white-space:pre-wrap\">"+notices+"</pre></details></body>")
args.output.parent.mkdir(parents=True,exist_ok=True)
args.output.write_text(page)
print(f"Wrote {args.output} ({len(page.encode()):,} bytes)")
