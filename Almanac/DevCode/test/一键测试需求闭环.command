#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin:$PATH:/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS"
command -v codex >/dev/null || { echo "需要本机 Codex CLI"; exit 1; }
shasum -a 256 -c checksums.txt
app="../EngDesign.app"
if [[ ! -d "$app" ]]; then
  app="../EngDesign 3.0.8 开发版.app"
fi
codesign --verify --deep --strict "$app"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/数据库"
sqlite3 "$tmp/数据库/业务数据.engsqlite" < fixture.sql
python3 -I mcp_interop.py "${app:A}/Contents/MacOS/almanac-desktop" "$tmp"
echo "需求闭环测试通过，临时库将在退出时清理。"
