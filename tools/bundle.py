"""Packs index.html, the styles, fonts and scripts into one file, LiteBench.html.  Run with:  python tools/bundle.py"""
import base64, pathlib, re

root = pathlib.Path(__file__).resolve().parent.parent
read = lambda path: (root / path).read_text(encoding="utf-8")

def font(match):
    data = (root / "css" / match[1]).resolve().read_bytes()
    return "url(data:font/woff2;base64," + base64.b64encode(data).decode() + ")"

css = re.sub(r"url\((\.\./fonts/[^)]+)\)", font, read("css/style.css"))
page = read("index.html")
page = page.replace('<link rel="stylesheet" href="css/style.css">', "<style>\n" + css + "</style>")
# "</script" inside a script would end it early, "<\/script" means the same to JavaScript
page = re.sub(r'<script src="([^"]+)"></script>',
              lambda m: "<script>\n" + re.sub(r"</(script)", r"<\\/\1", read(m[1]), flags=re.I) + "\n</script>", page)
(root / "LiteBench.html").write_text(page, encoding="utf-8")
