#!/usr/bin/env python3
"""Offline contract for scripts/check-docs.py on a small repository."""

import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("check_docs", Path(__file__).with_name("check-docs.py"))
check_docs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check_docs)

FILES = {
    "Makefile": "test-docker-pip: build\nALL := test-docker-pip\n$(ALL): test-docker-%: build\nbuild lint:\n\ttrue\n",
    "web/package.json": '{"scripts": {"lint": "eslint ."}}',
    "internal/cache/lru_test.go": "package cache\n\nfunc TestEviction(t *testing.T) {}\n",
    ".gitignore": "internal/local.toml\n",
    "docs/guide.md": "# The guide\n\n## Hit & miss (`LRU`)\n",
    "docs/specs/old.md": "`internal/gone.go`\n",
}
GOOD = """# Readme

`internal/cache/`, `internal/cache/lru_test.go:3`, `internal/<module>/*_test.go`, `internal/local.toml`,
`text/plain`, `TestEviction`, [guide](docs/guide.md#hit--miss-lru), [site](https://example.com/x), `make lint build`,
`make test-docker-<ecosystem>`.

```bash
make build PORT=1   # make sure it runs
npm --prefix web run lint
```
"""
BAD = {
    "`internal/cache/gone.go`": "`internal/cache/gone.go` does not exist",
    "`internal/<module>/none_*.go`": "does not exist",
    "[guide](docs/none.md)": "reaches nothing",
    "[guide](docs/guide.md#none)": "names no heading",
    "`make none`": "`make none` is not a Makefile target",
    "```bash\nmake lint none\n```": "`make none` is not a Makefile target",
    "`npm run none`": "`npm run none` is not a script",
    "`TestNone`": "no Go test is named TestNone",
}


class CheckDocs(unittest.TestCase):
    def problems(self, readme: str) -> list[str]:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, content in {**FILES, "README.md": readme}.items():
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                (root / name).write_text(content, encoding="utf-8")
            subprocess.run(["git", "init", "-q", directory], check=True)
            return check_docs.check(check_docs.Repository(root), "README.md")

    def test_references_that_exist(self) -> None:
        self.assertEqual(self.problems(GOOD), [])

    def test_references_that_do_not(self) -> None:
        for text, message in BAD.items():
            with self.subTest(text):
                problems = self.problems("# Readme\n\n" + text + "\n")
                self.assertEqual(len(problems), 1, problems)
                self.assertIn(message, problems[0])
                line = 4 if text.startswith("```") else 3
                self.assertTrue(problems[0].startswith(f"README.md:{line}: "), problems[0])


if __name__ == "__main__":
    unittest.main()
