#!/usr/bin/env python3
"""Prepare a new Day Rating version before committing and pushing a release.

Run: python3 release.py            # bump the patch number by one
     python3 release.py 1.3.0      # specify a new, higher version
This updates the version metadata, asset cache-busting URLs, and file hashes.
It never touches journal data.
"""
import argparse
from pathlib import Path
import hashlib
import json
import re
import sys

FILES = ["index.html", "style.css", "app.js", "updates.js", "manifest.json",
         "accounts.js", "cloud.js", "transfer.js", "firebase-config.js", "firebase-app-compat.js",
         "firebase-auth-compat.js", "firebase-firestore-compat.js",
         "icon-180.png", "icon-192.png", "icon-512.png"]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("version", nargs="?")
args = parser.parse_args()

def parts(value):
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", value):
        raise ValueError("Use a version such as 1.2.1.")
    return tuple(map(int, value.split(".")))

try:
    current = json.loads(Path("version.json").read_text(encoding="utf-8"))["version"]
    major, minor, patch = parts(current)
    version = args.version or f"{major}.{minor}.{patch + 1}"
    if parts(version) <= parts(current):
        raise ValueError("The new version must be higher than " + current)
    html = Path("index.html").read_text(encoding="utf-8")
    sw = Path("sw.js").read_text(encoding="utf-8")
    html, count = re.subn(r'(<meta name="app-version" content=")[^"]+(">)',
                         lambda m: m[1] + version + m[2], html)
    if count != 1:
        raise ValueError("Missing app-version meta tag.")
    html = re.sub(r'(<span class="muted" id="app-version">)[^<]+', lambda m: m[1] + version, html)
    for name in ("style.css", "app.js", "updates.js"):
        html, count = re.subn(r'(' + re.escape(name) + r'\?v=)[^"]+(")',
                             lambda m: m[1] + version + m[2], html)
        if count != 1:
            raise ValueError("Missing versioned HTML URL for " + name)
    sw, count = re.subn(r'(const VERSION = ")[^"]+(";)',
                        lambda m: m[1] + version + m[2], sw)
    if count != 1:
        raise ValueError("Missing service worker version.")
    # Read and hash every asset before writing any changes.
    assets = {name: Path(name).read_bytes() for name in FILES}
    for name in FILES:
        if not name.endswith((".png", "-compat.js")):
            assets[name] = assets[name].replace(b"\r\n", b"\n")
            if assets[name] != Path(name).read_bytes():
                Path(name).write_bytes(assets[name])
    assets["index.html"] = html.encode("utf-8")
    manifest = {"version": version,
                "sha256": {name: hashlib.sha256(data).hexdigest() for name, data in assets.items()}}
    Path("index.html").write_bytes(assets["index.html"])
    Path("sw.js").write_text(sw, encoding="utf-8")
    Path("version.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print("Prepared version " + version + ". Stage, commit, and push all changes.")
except (OSError, ValueError, KeyError, TypeError) as error:
    sys.exit("Release preparation stopped: " + str(error))
