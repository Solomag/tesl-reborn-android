import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]


class SelectChannelTest(unittest.TestCase):
    def test_only_main_of_the_main_repository_builds_stable(self):
        spec = importlib.util.spec_from_file_location("select_channel", ROOT / "tools/select_channel.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual(module.channel_for("Solomag/tesl-reborn-android", "refs/heads/main"), "stable")
        for repository, ref in [
            ("Solomag/tesl-reborn-android", "refs/heads/android-ui-and-update-loader"),
            ("Solomag/tesl-reborn-android", "refs/pull/3/merge"),
            ("someone/tesl-reborn-android", "refs/heads/main"),
        ]:
            self.assertEqual(module.channel_for(repository, ref), "test")
        channels = json.loads((ROOT / "runtime/channel.json").read_text(encoding="utf-8"))
        # CI rewrites the working copy before the tests run (stable on main),
        # so the default is checked in the committed file.
        self.assertIn(channels["feedUrl"], channels["channels"].values())
        import subprocess
        committed = subprocess.run(["git", "show", "HEAD:runtime/channel.json"], cwd=ROOT, capture_output=True, text=True)
        if committed.returncode == 0:
            self.assertEqual(json.loads(committed.stdout)["feedUrl"], channels["channels"]["test"],
                             "builds outside CI default to test")
        for url in channels["channels"].values():
            self.assertTrue(url.startswith("https://raw.githubusercontent.com/Solomag/tesl-reborn-android/"))
        # The Game Data fallback for setups without hookChannels must not drift.
        java = (ROOT / "android-setup/src/org/teslreborn/setup/ResourceActivity.java").read_text(encoding="utf-8")
        self.assertIn('"' + channels["channels"]["stable"] + '"', java)
        self.assertIn('"' + channels["channels"]["test"] + '"', java)



class AllowedFeedsTest(unittest.TestCase):
    def test_java_launcher_allows_the_same_feeds_as_the_loader(self):
        """UpdateConfig.java cannot read channel.json at run time; its two
        prefixes must be the loader's allowedFeeds, or ensure() would reset
        honest phones to no feed."""
        import re
        channels = json.loads((ROOT / "runtime/channel.json").read_text(encoding="utf-8"))
        java = (ROOT / "android-setup/src/org/teslreborn/setup/UpdateConfig.java").read_text(encoding="utf-8")
        repository = re.search(r'static final String REPOSITORY = "([^"]+)";', java).group(1)
        feeds = re.search(r'static final String\[\] FEEDS = \{(.*?)\};', java, re.S).group(1)
        prefixes = [repository + path for path in re.findall(r'REPOSITORY \+ "([^"]+)"', feeds)]
        self.assertEqual(sorted(prefixes), sorted(channels["allowedFeeds"]))
        for url in channels["channels"].values():
            self.assertTrue(any(url.startswith(p) for p in channels["allowedFeeds"]), url)


if __name__ == "__main__":
    unittest.main()
