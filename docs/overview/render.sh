#!/usr/bin/env bash
# alc-overview.html 을 alc-overview.pdf 로 다시 만든다(Chrome·Edge·Chromium headless).
# 사용: bash docs/overview/render.sh   (브라우저 경로를 바꾸려면 CHROME=/path/to/chrome)
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
chrome="${CHROME:-}"
if [ -z "$chrome" ]; then
  for c in \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
    "$(command -v google-chrome || true)" \
    "$(command -v chromium || true)" \
    "$(command -v chromium-browser || true)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then chrome="$c"; break; fi
  done
fi
if [ -z "$chrome" ]; then echo "오류: Chrome/Edge/Chromium 을 찾지 못함. CHROME=<경로> 로 지정" >&2; exit 1; fi
"$chrome" --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf="$dir/alc-overview.pdf" "file://$dir/alc-overview.html" 2>/dev/null
echo "만듦: $dir/alc-overview.pdf"
