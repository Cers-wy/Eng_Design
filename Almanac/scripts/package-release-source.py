#!/usr/bin/env python3
"""Package the sources required to build a release; never archive a Git checkout wholesale."""
import argparse
import hashlib
import re
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = """
.gitignore
Markdown语法测试.md Markdown全元素编辑测试.md Markdown渲染回归测试.md templates/会议纪要模版.md
index/app.js index/index.html index/styles.css
scripts/package-release-source.py
DevCode/.gitignore DevCode/README.md DevCode/index.html DevCode/editor.html DevCode/package.json DevCode/package-lock.json DevCode/vite.config.js
DevCode/src-tauri/Cargo.toml DevCode/src-tauri/Cargo.lock DevCode/src-tauri/build.rs DevCode/src-tauri/Info.plist
DevCode/src-tauri/tauri.conf.json DevCode/src-tauri/tauri.macos.conf.json DevCode/src-tauri/tauri.windows.conf.json
""".split()
DIRS = (
    "DevCode/src", "DevCode/test", "DevCode/public", "DevCode/src-tauri/src",
    "DevCode/src-tauri/icons", "DevCode/src-tauri/capabilities", "DevCode/src-tauri/locales",
)
EXTENSIONS = {".command", ".css", ".icns", ".ico", ".js", ".json", ".m", ".png", ".py", ".rs", ".sql", ".strings", ".svg", ".txt", ".woff2"}
TEXT_EXTENSIONS = {".command", ".css", ".js", ".json", ".m", ".rs", ".sql", ".strings", ".svg", ".txt", ".md", ".html", ".toml", ".lock", ".plist", ".py"}
SENSITIVE = re.compile(
    r"(?:gh[pousr]_[A-Za-z0-9_]{25,}|github_pat_[A-Za-z0-9_]{25,}|"
    r"-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|https?://[^\s/@]+:[^\s/@]+@)"
)

# Disallow known synthetic-only instrumentation in the shipping source.
# The scanner file itself is exempt from this marker check.
DIAGNOSTIC = re.compile(
    r"qaScopeReads|__qaRouteLifecycle|__qaResources|__testAttachmentLifecycle|__nativeQAScenario|__almanac_(?:memory_qa|route_qa)|"
    r"\bqa_(?:webview_counter|memory_report|native_memory)\b|\bALMANAC_NATIVE_QA\b"
)
DIAGNOSTIC_FILES = {"memory-qa.js", "qa-native-memory.js", "qa_native_memory.rs", "module-scope-qa.js"}

def sources():
    paths = {ROOT / name for name in FILES}
    for directory in DIRS:
        root = ROOT / directory
        for path in root.rglob("*"):
            if path.is_symlink():
                raise ValueError(f"Symlink in source directory: {path.relative_to(ROOT)}")
            if path.is_file() and path.suffix in EXTENSIONS and not any(p.startswith(".") for p in path.relative_to(root).parts):
                paths.add(path)
    return sorted(paths)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Path to the new source ZIP")
    output = parser.parse_args().output
    entries = {}
    for path in sources():
        name = path.relative_to(ROOT).as_posix()
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Missing or unsafe source entry: {name}")
        if path.name == "git-credentials.json":
            raise ValueError(f"Local Git token file must never be packaged: {name}")
        data = path.read_bytes()
        # Check actual content as well as filenames. Print paths only, never the matching values.
        scan = data.decode("utf-8") if path.suffix in TEXT_EXTENSIONS else ""
        if name == "DevCode/src-tauri/src/git_sync.rs":
            scan = scan.replace('"https://' + 'name:secret@' + 'example.org/repo"', '"synthetic validation case"')
        if data.startswith(b"SQLite format 3\x00") or SENSITIVE.search(scan):
            raise ValueError(f"Sensitive material detected: {name}")
        if name != "scripts/package-release-source.py" and (
            path.name in DIAGNOSTIC_FILES or DIAGNOSTIC.search(scan)
        ):
            raise ValueError(f"Synthetic-only diagnostics detected: {name}")
        entries[name] = data
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in entries.items():
            entry = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = (0o100755 if name.endswith(".command") else 0o100644) << 16
            archive.writestr(entry, data, compresslevel=9)
    print(f"Verified and packed {len(entries)} source entries.")
    print(f"SHA-256 {hashlib.sha256(output.read_bytes()).hexdigest()}")

if __name__ == "__main__":
    main()
