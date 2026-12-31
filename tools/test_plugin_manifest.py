#!/usr/bin/env python3
"""Verify hermes-mobile plugin manifest parity and debug log directory guard.

Runs standalone (`python3 tools/test_plugin_manifest.py`) or via unittest
(`python3 -m unittest tools/test_plugin_manifest.py`).
"""
from __future__ import annotations

import ast
import importlib.util
import os
import re
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PLUGIN_DIR = REPO / "hermes-plugin" / "hermes-mobile"
MANIFEST_PATH = PLUGIN_DIR / "plugin.yaml"
INIT_PATH = PLUGIN_DIR / "__init__.py"


def parse_manifest_hooks(text: str) -> list[str]:
    """Extract the provides_hooks YAML list from plugin.yaml without external deps."""
    hooks: list[str] = []
    in_hooks = False
    for raw in text.splitlines():
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if re.match(r"^provides_hooks\s*:", raw):
            in_hooks = True
            continue
        if in_hooks:
            if not raw.startswith((" ", "\t")):
                break
            m = re.match(r"^\s*-\s*([A-Za-z0-9_]+)\s*(?:#.*)?$", raw)
            if m:
                hooks.append(m.group(1))
    return hooks


def parse_registered_hooks(source: str) -> list[str]:
    """Extract every hook name passed to *.register_hook(<name>, ...) in __init__.py."""
    tree = ast.parse(source, filename=str(INIT_PATH))
    hooks: list[str] = []
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "register_hook"
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and isinstance(node.args[0].value, str)
        ):
            hooks.append(node.args[0].value)
    return hooks


class TestPluginManifest(unittest.TestCase):
    def test_provides_hooks_matches_registered_hooks(self) -> None:
        declared = parse_manifest_hooks(MANIFEST_PATH.read_text(encoding="utf-8"))
        registered = parse_registered_hooks(INIT_PATH.read_text(encoding="utf-8"))

        self.assertTrue(declared, "plugin.yaml provides_hooks must not be empty")
        self.assertEqual(len(declared), len(set(declared)), f"duplicate hooks in plugin.yaml: {declared}")
        self.assertEqual(len(registered), len(set(registered)), f"duplicate register_hook calls: {registered}")
        self.assertEqual(
            set(declared),
            set(registered),
            f"plugin.yaml hooks differ from __init__.py: "
            f"missing={sorted(set(registered) - set(declared))}, "
            f"extra={sorted(set(declared) - set(registered))}",
        )

    def test_dbg_creates_logs_directory_when_missing(self) -> None:
        spec = importlib.util.spec_from_file_location("hm_plugin_manifest_test", INIT_PATH)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        with tempfile.TemporaryDirectory() as tmp:
            old_home = os.environ.get("HOME")
            old_dbg_env = os.environ.get("HERMES_MOBILE_DEBUG")
            try:
                os.environ["HOME"] = tmp
                os.environ["HERMES_MOBILE_DEBUG"] = "1"
                mod._dbg("manifest-test-entry")
                log_file = Path(tmp) / ".hermes" / "logs" / "mobile-status.log"
                self.assertTrue(log_file.is_file(), "expected _dbg to create ~/.hermes/logs/mobile-status.log")
                self.assertIn("manifest-test-entry", log_file.read_text(encoding="utf-8"))
            finally:
                if old_home is None:
                    os.environ.pop("HOME", None)
                else:
                    os.environ["HOME"] = old_home
                if old_dbg_env is None:
                    os.environ.pop("HERMES_MOBILE_DEBUG", None)
                else:
                    os.environ["HERMES_MOBILE_DEBUG"] = old_dbg_env


if __name__ == "__main__":
    unittest.main(verbosity=2)
