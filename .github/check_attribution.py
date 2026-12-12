# SPDX-License-Identifier: MIT
"""Verify staged files, including partial commits, without executing project code."""

import hashlib
import subprocess
import sys


def git(*args):
    return subprocess.check_output(["git", *args])


def staged(path):
    mode = git("ls-files", "--stage", "--", path).split(b" ", 1)[0]
    if mode not in (b"100644", b"100755"):
        sys.exit(f"{path} is missing or is not a regular file")
    return git("show", ":" + path).decode("utf-8").replace("\r\n", "\n")


def require(condition, path):
    if not condition:
        sys.exit(f"{path} must retain the original developer attribution")


# Preserve the complete MIT notice, including its original spelling.
require(
    hashlib.sha256(staged("LICENSE").encode()).hexdigest()
    == "0e4d9b052484128da7436da864eb4711db62bfabce06db489df20f8e6fdec161",
    "LICENSE",
)

credits = {
    "README.md": "**Original developer** · [jaeyong-planner](https://github.com/jaeyong-planner)",
    "README.ko.md": "**원개발자** · [jaeyong-planner](https://github.com/jaeyong-planner)",
}
for filename, credit in credits.items():
    readme = staged(filename)
    paragraphs = readme.split("\n\n")
    require(credit in paragraphs[:5] and readme.count(credit) == 1, filename)
    heading = readme.partition(credit)[0]
    require("<!--" not in heading and "<details" not in heading.lower(), filename)
    require(heading.count("```") % 2 == 0 and heading.count("~~~") % 2 == 0, filename)
    bylines = ("**Original developer**", "**원개발자**", "**엔진 원개발자**")
    require(sum(readme.count(line) for line in bylines) == 1, filename)
    notice = (
        "[MIT](LICENSE) © 2026 [jaeyong-planner](https://github.com/jaeyong-planner)"
    )
    require(notice in readme.splitlines(), filename)

print("Original developer attribution verified")
