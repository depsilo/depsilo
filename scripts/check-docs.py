#!/usr/bin/env python3
"""Check what the current guides point at: they are how people and coding
agents find the owner of a behavior, so a name that no longer exists fails.

In every tracked Markdown file, except the historical ones, it checks:

  1. A repository path in backticks (`internal/cache/`, `web/e2e/quickstart-*.spec.ts`)
     names something tracked or something .gitignore covers. `<name>` and `*`
     match anything, and `path:line` drops the line.
  2. A relative link reaches a file, and its #anchor a heading.
  3. `make <target>` and `npm run <script>` in code name a real one.
  4. A Go test named in backticks (`TestSomething`) exists.

Reads the working tree and git's file list only. Run with `make lint-docs`.
"""
from __future__ import annotations

import fnmatch
import json
from pathlib import Path
import re
import subprocess
import sys

# Dated evidence: these describe the repository as it was.
HISTORICAL = ("docs/specs/", "docs/research/", "docs/adr/", "docs/DIRECTION.md", "CHANGELOG.md")

CODE_BLOCK = re.compile(r"^( *)(```+|~~~+)[^\n]*\n(.*?)^ *\2[^\n]*$", re.M | re.S)
CODE_SPAN = re.compile(r"(?<!`)`([^`\n]+(?:\n[^`\n]+)?)`(?!`)")
LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)\)")
HEADING = re.compile(r"^#{1,6} +(.+?) *#*$", re.M)
PATH = re.compile(r"[\w.@-]+(?:/[\w.@*<>-]+)*/?(?::\d+)?")
MAKE = re.compile(r"(?:^|[\s;&|(])make((?: +(?:-[a-z]+|[A-Z_]+=\S+|[a-z][\w-]*|<[a-z]+>))+)", re.M)
NPM_RUN = re.compile(r"\bnpm (?:--prefix web )?run ([\w:-]+)")
GO_TEST = re.compile(r"Test[A-Z]\w+")


def blank(match: re.Match[str]) -> str:
    """Replace a match by its line breaks, so later matches keep their lines."""
    return "\n" * match.group(0).count("\n")


def anchors(text: str) -> set[str]:
    """The anchors GitHub gives the headings of a document."""
    found: dict[str, int] = {}
    result = set(re.findall(r'<a (?:id|name)="([^"]+)"', text))
    for heading in HEADING.findall(CODE_BLOCK.sub(blank, text)):
        heading = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", heading)
        slug = re.sub(r"[^\w\- ]", "", heading.lower()).replace(" ", "-")
        count = found.get(slug, 0)
        found[slug] = count + 1
        result.add(f"{slug}-{count}" if count else slug)
    return result


class Repository:
    def __init__(self, root: Path) -> None:
        self.root = root
        listed = self.git("ls-files", "-z", "--cached", "--others", "--exclude-standard").stdout.split("\0")
        self.files = {name for name in listed if name and (root / name).exists()}
        self.directories = {str(parent) for name in self.files for parent in Path(name).parents} - {"."}
        self.top = {name.split("/", 1)[0] for name in self.files if "/" in name}
        makefile = (root / "Makefile").read_text(encoding="utf-8")
        self.targets = {name for line in re.findall(r"^([\w -]+?) *:(?!=)", makefile, re.M) for name in line.split()}
        # Targets that a variable generates, such as test-docker-<ecosystem>.
        self.generated_targets = re.findall(r"^\$\([A-Z_]+\): ([\w-]+)%:", makefile, re.M)
        self.scripts = set(json.loads((root / "web/package.json").read_text(encoding="utf-8"))["scripts"])
        self.tests = set()
        for name in self.files:
            if name.endswith("_test.go"):
                self.tests.update(re.findall(r"^func (Test\w+)", (root / name).read_text(encoding="utf-8"), re.M))

    def git(self, *arguments: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(["git", "-C", str(self.root), *arguments], capture_output=True, text=True, check=False)

    def has_path(self, path: str) -> bool:
        path = re.sub(r":\d+$", "", path).rstrip("/")
        if path in self.files or path in self.directories:
            return True
        pattern = re.sub(r"<[^>]*>", "*", path)
        if "*" in pattern and any(fnmatch.fnmatch(name, pattern) for name in self.files | self.directories):
            return True
        return self.git("check-ignore", "-q", "--no-index", path).returncode == 0

    def has_target(self, target: str) -> bool:
        return target in self.targets or any(target.startswith(prefix) for prefix in self.generated_targets)


def check(repository: Repository, name: str) -> list[str]:
    text = (repository.root / name).read_text(encoding="utf-8")
    problems: list[str] = []

    def report(position: int, message: str) -> None:
        problems.append(f"{name}:{text.count(chr(10), 0, position) + 1}: {message}")

    def check_commands(code: str, start: int) -> None:
        for match in MAKE.finditer(code):
            for word in match.group(1).split():
                if re.fullmatch(r"[a-z][\w-]*", word) and not repository.has_target(word):
                    report(start + match.start(1), f"`make {word}` is not a Makefile target")
        for match in NPM_RUN.finditer(code):
            if match.group(1) not in repository.scripts:
                report(start + match.start(1), f"`npm run {match.group(1)}` is not a script of web/package.json")

    for block in CODE_BLOCK.finditer(text):
        # A comment beside a command is prose.
        check_commands(re.sub(r"#[^\n]*", lambda comment: " " * len(comment.group(0)), block.group(3)), block.start(3))
    prose = CODE_BLOCK.sub(blank, text)
    # Blanking shortens the text, so positions in prose are turned into lines there.
    text = prose
    for span in CODE_SPAN.finditer(prose):
        code = span.group(1)
        check_commands(code, span.start(1))
        if GO_TEST.fullmatch(code) and code not in repository.tests:
            report(span.start(), f"no Go test is named {code}")
        if "/" in code and PATH.fullmatch(code) and code.split("/", 1)[0] in repository.top and not repository.has_path(code):
            report(span.start(), f"`{code}` does not exist")
    for link in LINK.finditer(CODE_SPAN.sub(lambda span: " " * len(span.group(0).replace("\n", "")) + "\n" * span.group(0).count("\n"), prose)):
        target = link.group(1)
        if re.match(r"[a-z][a-z0-9+.-]*:", target):
            continue
        path, _, anchor = target.partition("#")
        file = (repository.root / name).parent.joinpath(path) if path else repository.root / name
        if not file.exists():
            report(link.start(), f"the link {target} reaches nothing")
        elif anchor and file.suffix == ".md" and anchor not in anchors(file.read_text(encoding="utf-8")):
            report(link.start(), f"the link {target} names no heading")
    return problems


def main(root: Path) -> int:
    repository = Repository(root)
    guides = sorted(name for name in repository.files if name.endswith(".md") and not name.startswith(HISTORICAL))
    problems = [problem for name in guides for problem in check(repository, name)]
    for problem in problems:
        print(problem)
    print(f"docs: {len(guides)} guides, {len(problems)} broken references")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(Path(__file__).resolve().parent.parent))
