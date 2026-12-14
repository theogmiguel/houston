#!/usr/bin/env python3
"""Focused tests for scripts/gen-update-manifest.py.

Run with `python3 scripts/test-update-manifest.py`; nothing here needs network
or a checkout beyond the script beside it. The minisign CLI must be installed.
"""

import base64
import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
# Importing the generator by path would otherwise drop a __pycache__ beside it.
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location(
    "gen_update_manifest", HERE / "gen-update-manifest.py"
)
manifest = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(manifest)

PUBLIC_KEY = base64.b64encode(
    b"untrusted comment: minisign public key 163D6660A00CD6E9\n"
    b"RWTp1gygYGY9FrCEomarAF0QZzyf+/UIFeM18tHB8QbJF1oMi71wesd/\n"
).decode()
SIGNATURE = base64.b64encode(
    b"untrusted comment: signature from minisign secret key\n"
    b"RUTp1gygYGY9FncRtliDAekKBeQn6Xyy1pvJk+pPQUOTrKditT41fsFUm1+nAP/VHNJjJVrFM0Szl7AXt3U5GJel+HVPFOvc+w0=\n"
    b"trusted comment: release fixture\n"
    b"RqJGYVLAdVtGHy65Z8GQh9dUhOHUv9/6a08RrSUAGH9VWFm/glXwtJODIgCpw9B6xQqEgpW1roPnRR2Tf9b3Dg==\n"
).decode()


class ReleaseFixture:
    """A throwaway artifacts directory shaped like a real publish download."""

    def __init__(self, version="1.2.3", tag="v1.2.3"):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.version = version
        self.tag = tag
        self.public_key = self.root / "updater-pubkey.txt"
        self.public_key.write_text(PUBLIC_KEY + "\n")
        self.artifacts = self.root / "artifacts"
        self.artifacts.mkdir()
        self.notes = self.root / "notes.md"
        self.notes.write_text("What changed, in the reader's voice.")

    def close(self):
        self._tmp.cleanup()

    def add_bundle(self, name, signature=SIGNATURE):
        (self.artifacts / name).write_bytes(b"bundle")
        if signature is not None:
            (self.artifacts / f"{name}.sig").write_text(signature)
        return self

    def add_file(self, name, content="x"):
        (self.artifacts / name).write_text(content)
        return self

    def add_server_archives(self):
        base = self.version.split("+", 1)[0]
        for platform in ("linux", "darwin"):
            for arch in ("x64", "arm64"):
                self.add_file(f"houston-{base}-{platform}-{arch}.tar.gz", "archive")
        self.add_file("SHA256SUMS", "checksums\n")
        return self

    def add_all_bundles(self):
        base = self.version.split("+", 1)[0]
        for name in (
            "Houston-x86_64.AppImage",
            f"Houston-{base}-amd64.deb",
            "Houston-arm64.AppImage",
            f"Houston-{base}-arm64.deb",
            f"Houston-{base}-x64-setup.exe",
            f"Houston-{base}-x64.app.tar.gz",
            f"Houston-{base}-x64.dmg",
            f"Houston-{base}-arm64.app.tar.gz",
            f"Houston-{base}-arm64.dmg",
        ):
            self.add_bundle(name)
        return self

    def add_linux_bundles(self):
        base = self.version.split("+", 1)[0]
        for name in (
            "Houston-x86_64.AppImage",
            f"Houston-{base}-amd64.deb",
            "Houston-arm64.AppImage",
            f"Houston-{base}-arm64.deb",
        ):
            self.add_bundle(name)
        return self

    def generate(self, **overrides):
        kwargs = {
            "artifacts_dir": self.artifacts,
            "public_key_file": self.public_key,
            "notes_file": self.notes,
            "version": self.version,
            "tag": self.tag,
            "repository": "theogmiguel/houston",
            "pub_date": "2026-09-16T00:00:00Z",
        }
        kwargs.update(overrides)
        return manifest.assemble(**kwargs)


class AssembleTests(unittest.TestCase):
    def setUp(self):
        self.release = ReleaseFixture()
        self.addCleanup(self.release.close)

    def refuse(self, **overrides):
        with self.assertRaises(manifest.Refused) as caught:
            self.release.generate(**overrides)
        return str(caught.exception)

    def test_modified_bundle_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-amd64.deb").write_bytes(b"tampered bundle")

        self.assertIn("Houston-1.2.3-amd64.deb: signature does not verify", self.refuse())

    def test_wrong_public_key_with_matching_key_id_is_refused(self):
        self.release.add_all_bundles()
        lines = base64.b64decode(PUBLIC_KEY).splitlines()
        key = bytearray(base64.b64decode(lines[1]))
        key[-1] ^= 1
        lines[1] = base64.b64encode(key)
        wrong_key = base64.b64encode(b"\n".join(lines) + b"\n").decode()
        self.release.public_key.write_text(wrong_key)

        self.assertIn("signature does not verify", self.refuse())

    def test_modified_trusted_comment_is_refused(self):
        self.release.add_all_bundles()
        signature = base64.b64decode(SIGNATURE).replace(b"release fixture", b"changed comment")
        (self.release.artifacts / "Houston-1.2.3-x64-setup.exe.sig").write_text(
            base64.b64encode(signature).decode()
        )

        self.assertIn("Houston-1.2.3-x64-setup.exe: signature does not verify", self.refuse())

    def test_invalid_signature_body_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-arm64.deb.sig").write_text(
            base64.b64encode(b"untrusted comment: signature\nnot a signature\n").decode()
        )

        self.assertIn("Houston-1.2.3-arm64.deb: signature does not verify", self.refuse())

    def test_missing_minisign_is_refused(self):
        self.release.add_all_bundles()
        with patch.object(manifest.subprocess, "run", side_effect=FileNotFoundError("minisign")):
            self.assertIn("minisign must be installed", self.refuse())

    def test_missing_public_key_is_refused(self):
        self.release.add_all_bundles()
        self.release.public_key.write_text("{}")

        self.assertIn("expected the base64 Minisign public key", self.refuse())

    def test_happy_path_uses_bundle_specific_keys_and_sig_contents(self):
        self.release.add_all_bundles()
        built = self.release.generate()

        self.assertEqual(built["version"], "1.2.3")
        self.assertEqual(built["notes"], "What changed, in the reader's voice.")
        self.assertEqual(built["pub_date"], "2026-09-16T00:00:00Z")
        self.assertEqual(
            list(built["platforms"]),
            [
                "linux-aarch64",
                "linux-aarch64-appimage",
                "linux-aarch64-deb",
                "linux-x86_64",
                "linux-x86_64-appimage",
                "linux-x86_64-deb",
                "windows-x86_64",
                "windows-x86_64-nsis",
                "darwin-aarch64",
                "darwin-aarch64-app",
                "darwin-x86_64",
                "darwin-x86_64-app",
            ],
        )
        appimage = built["platforms"]["linux-x86_64-appimage"]
        self.assertEqual(
            appimage["url"],
            "https://github.com/theogmiguel/houston/releases/download/v1.2.3/"
            "Houston-x86_64.AppImage",
        )
        self.assertEqual(appimage["signature"], SIGNATURE)
        self.assertEqual(
            built["platforms"]["linux-x86_64"]["signature"], SIGNATURE
        )
        self.assertEqual(
            built["platforms"]["linux-aarch64-appimage"]["url"],
            "https://github.com/theogmiguel/houston/releases/download/v1.2.3/"
            "Houston-arm64.AppImage",
        )
        self.assertEqual(
            built["platforms"]["linux-aarch64-deb"]["url"],
            "https://github.com/theogmiguel/houston/releases/download/v1.2.3/"
            "Houston-1.2.3-arm64.deb",
        )
        self.assertEqual(
            built["platforms"]["linux-x86_64-deb"]["url"],
            "https://github.com/theogmiguel/houston/releases/download/v1.2.3/"
            "Houston-1.2.3-amd64.deb",
        )
        self.assertEqual(
            built["platforms"]["windows-x86_64-nsis"]["url"],
            "https://github.com/theogmiguel/houston/releases/download/v1.2.3/"
            "Houston-1.2.3-x64-setup.exe",
        )
        self.assertEqual(
            built["platforms"]["windows-x86_64"],
            built["platforms"]["windows-x86_64-nsis"],
        )
        app = built["platforms"]["darwin-aarch64-app"]
        self.assertEqual(
            app["url"],
            "https://github.com/theogmiguel/houston/releases/download/v1.2.3/"
            "Houston-1.2.3-arm64.app.tar.gz",
        )
        self.assertEqual(app["signature"], SIGNATURE)
        self.assertEqual(built["platforms"]["darwin-aarch64"], app)
        self.assertEqual(
            built["platforms"]["darwin-x86_64-app"]["url"],
            "https://github.com/theogmiguel/houston/releases/download/v1.2.3/"
            "Houston-1.2.3-x64.app.tar.gz",
        )

    def test_the_raw_appimage_serves_both_appimage_keys_in_v2_mode(self):
        self.release.add_all_bundles()

        built = self.release.generate()
        appimage = built["platforms"]["linux-x86_64-appimage"]
        self.assertTrue(
            appimage["url"].endswith("Houston-x86_64.AppImage"), appimage["url"]
        )
        self.assertEqual(appimage["url"], built["platforms"]["linux-x86_64"]["url"])
        self.assertEqual(
            appimage["signature"], built["platforms"]["linux-x86_64"]["signature"]
        )

    def test_a_missing_linux_architecture_is_refused(self):
        base = "1.2.3"
        self.release.add_bundle("Houston-x86_64.AppImage")
        self.release.add_bundle(f"Houston-{base}-amd64.deb")
        self.release.add_bundle(f"Houston-{base}-x64-setup.exe")

        message = self.refuse()
        self.assertIn("Linux bundles for aarch64", message)

    def test_an_unsupported_linux_architecture_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_bundle("Houston-i386.AppImage")
        self.release.add_bundle("Houston-1.2.3-i386.deb")

        message = self.refuse()
        self.assertIn("unsupported Linux architecture(s) i686", message)

    def test_an_unsupported_windows_architecture_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_bundle("Houston-1.2.3-arm64-setup.exe")

        message = self.refuse()
        self.assertIn("unsupported Windows architecture(s) aarch64", message)

    def test_release_candidate_keeps_its_suffix_in_filenames(self):
        self.release = ReleaseFixture(version="0.11.0-rc.1", tag="v0.11.0-rc.1")
        self.addCleanup(self.release.close)
        self.release.add_all_bundles()

        built = self.release.generate()
        self.assertEqual(built["version"], "0.11.0-rc.1")
        self.assertIn("Houston-x86_64.AppImage", built["platforms"]["linux-x86_64"]["url"])
        self.assertIn("Houston-0.11.0-rc.1-amd64.deb", built["platforms"]["linux-x86_64-deb"]["url"])

    def test_a_manifest_version_with_stable_filenames_is_refused(self):
        self.release.add_all_bundles()

        message = self.refuse(version="1.2.3-rc.1")
        self.assertIn("carries version 1.2.3", message)
        self.assertIn("1.2.3-rc.1", message)

    def test_a_signature_with_trailing_whitespace_is_accepted(self):
        base = "1.2.3"
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-x86_64.AppImage.sig").write_text(
            SIGNATURE + "\n"
        )

        built = self.release.generate()
        self.assertEqual(built["platforms"]["linux-x86_64"]["signature"], SIGNATURE)

    def test_missing_signature_is_refused_by_name(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-amd64.deb.sig").unlink()

        message = self.refuse()
        self.assertIn("Houston-1.2.3-amd64.deb", message)
        self.assertIn(".sig", message)

    def test_version_mismatch_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-amd64.deb").rename(
            self.release.artifacts / "Houston-1.1.0-amd64.deb"
        )
        (self.release.artifacts / "Houston-1.2.3-amd64.deb.sig").rename(
            self.release.artifacts / "Houston-1.1.0-amd64.deb.sig"
        )

        message = self.refuse()
        self.assertIn("1.1.0", message)
        self.assertIn("1.2.3", message)

    def test_a_missing_deb_for_one_architecture_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-arm64.deb").unlink()
        (self.release.artifacts / "Houston-1.2.3-arm64.deb.sig").unlink()

        message = self.refuse()
        self.assertIn("Linux .deb for aarch64", message)

    def test_a_missing_appimage_for_one_architecture_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-arm64.AppImage").unlink()
        (self.release.artifacts / "Houston-arm64.AppImage.sig").unlink()

        message = self.refuse()
        self.assertIn("Linux AppImage for aarch64", message)

    def test_a_missing_windows_installer_is_refused(self):
        base = "1.2.3"
        self.release.add_bundle("Houston-x86_64.AppImage")
        self.release.add_bundle(f"Houston-{base}-amd64.deb")
        self.release.add_bundle("Houston-arm64.AppImage")
        self.release.add_bundle(f"Houston-{base}-arm64.deb")

        message = self.refuse()
        self.assertIn("Windows NSIS", message)

    def test_linux_bundles_alone_are_refused(self):
        base = "1.2.3"
        self.release.add_bundle("Houston-x86_64.AppImage")
        self.release.add_bundle(f"Houston-{base}-amd64.deb")

        message = self.refuse()
        self.assertIn("Windows NSIS", message)

    def test_linux_only_release_accepts_both_official_architectures(self):
        self.release.add_linux_bundles()

        built = self.release.generate(include_windows=False, include_macos=False)

        self.assertEqual(
            list(built["platforms"]),
            [
                "linux-aarch64",
                "linux-aarch64-appimage",
                "linux-aarch64-deb",
                "linux-x86_64",
                "linux-x86_64-appimage",
                "linux-x86_64-deb",
            ],
        )

    def test_linux_only_release_refuses_a_windows_artifact(self):
        self.release.add_all_bundles()

        message = self.refuse(include_windows=False, include_macos=False)

        self.assertIn("Windows artifacts", message)

    def test_a_missing_macos_architecture_is_refused(self):
        self.release.add_all_bundles()
        for suffix in (".app.tar.gz", ".dmg"):
            (self.release.artifacts / f"Houston-1.2.3-x64{suffix}").unlink()
            (self.release.artifacts / f"Houston-1.2.3-x64{suffix}.sig").unlink()

        message = self.refuse()
        self.assertIn("macOS bundles for x86_64", message)

    def test_a_macos_release_without_the_updater_archive_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-arm64.app.tar.gz").unlink()
        (self.release.artifacts / "Houston-1.2.3-arm64.app.tar.gz.sig").unlink()

        message = self.refuse()
        self.assertIn("macOS updater .app.tar.gz for aarch64", message)

    def test_macos_artifacts_are_refused_when_macos_is_excluded(self):
        self.release.add_all_bundles()

        message = self.refuse(include_windows=True, include_macos=False)

        self.assertIn("macOS artifacts", message)

    def test_orphan_signature_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_file("Houston-1.2.3-x86_64.rpm.sig", SIGNATURE)

        message = self.refuse()
        self.assertIn("Houston-1.2.3-x86_64.rpm.sig", message)

    def test_server_archives_ride_along_without_entering_the_manifest(self):
        self.release.add_all_bundles()
        self.release.add_server_archives()
        with patch.object(manifest, "verify_signatures", return_value=None):
            built = self.release.generate()

        self.assertNotIn("linux-x64", built["platforms"])
        self.assertNotIn("linux-arm64", built["platforms"])
        self.assertNotIn("darwin-arm64", built["platforms"])
        self.assertNotIn("darwin-x64", built["platforms"])

    def test_a_server_archive_from_another_version_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_file("houston-9.9.9-linux-x64.tar.gz", "archive")

        message = self.refuse()
        self.assertIn("houston-9.9.9-linux-x64.tar.gz", message)

    def test_unrecognised_artifact_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_file("Houston.AppImage")

        message = self.refuse()
        self.assertIn("Houston.AppImage", message)

    def test_a_pre_existing_latest_json_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_file("latest.json", "{}")

        message = self.refuse()
        self.assertIn("latest.json", message)

    def test_a_wrong_product_name_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-amd64.deb").rename(
            self.release.artifacts / "Other_1.2.3_amd64.deb"
        )
        (self.release.artifacts / "Houston-1.2.3-amd64.deb.sig").rename(
            self.release.artifacts / "Other_1.2.3_amd64.deb.sig"
        )

        message = self.refuse()
        self.assertIn("Other_1.2.3_amd64.deb", message)

    def test_empty_signature_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-amd64.deb.sig").write_text("")

        message = self.refuse()
        self.assertIn("Houston-1.2.3-amd64.deb.sig", message)

    def test_a_non_minisign_signature_is_refused(self):
        self.release.add_all_bundles()
        (self.release.artifacts / "Houston-1.2.3-amd64.deb.sig").write_text(
            base64.b64encode(b"404: Not Found\n").decode()
        )

        message = self.refuse()
        self.assertIn("Minisign", message)

    def test_empty_notes_are_refused(self):
        self.release.add_all_bundles()
        self.release.notes.write_text("\n")

        message = self.refuse()
        self.assertIn("notes.md", message)

    def test_a_non_semver_version_is_refused(self):
        self.release.add_all_bundles()
        message = self.refuse(version="nightly")
        self.assertIn("semver", message)

    def test_a_tag_that_cannot_sit_in_a_url_is_refused(self):
        self.release.add_all_bundles()
        message = self.refuse(tag="v1.2.3 beta")
        self.assertIn("tag", message)

    def test_an_appimage_tarball_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_bundle("Houston-1.2.3-x86_64.AppImage.tar.gz")

        message = self.refuse()
        self.assertIn("Houston-1.2.3-x86_64.AppImage.tar.gz", message)

    def test_electron_updater_metadata_is_ignored(self):
        self.release.add_all_bundles()
        self.release.add_file("latest.yml", "version: 1.2.3\n")
        self.release.add_file("latest-linux.yml", "version: 1.2.3\n")
        self.release.add_file("latest-linux-arm64.yml", "version: 1.2.3\n")
        self.add_macos_updater()

        built = self.release.generate()
        self.assertEqual(built["version"], "1.2.3")


    def add_macos_updater(self):
        for arch in ("x64", "arm64"):
            self.release.add_file(f"Houston-1.2.3-{arch}.zip", "zip")
            self.release.add_file(f"Houston-1.2.3-{arch}.zip.blockmap", "blockmap")
        self.release.add_file("latest-mac.yml", "version: 1.2.3\n")

    def test_a_signed_macos_build_ships_its_zips_and_feed_outside_latest_json(self):
        self.release.add_all_bundles()
        self.add_macos_updater()
        with patch.object(manifest, "verify_signatures", return_value=None):
            built = self.release.generate()

        urls = [entry["url"] for entry in built["platforms"].values()]
        self.assertFalse(any(url.endswith(".zip") for url in urls), urls)
        self.assertTrue(built["platforms"]["darwin-aarch64"]["url"].endswith("arm64.app.tar.gz"))

    def test_a_macos_feed_missing_one_architecture_zip_is_refused(self):
        self.release.add_all_bundles()
        self.add_macos_updater()
        (self.release.artifacts / "Houston-1.2.3-arm64.zip").unlink()

        message = self.refuse()
        self.assertIn("missing the macOS updater .zip for aarch64 that latest-mac.yml needs", message)

    def test_macos_zips_without_their_feed_are_refused(self):
        self.release.add_all_bundles()
        self.add_macos_updater()
        (self.release.artifacts / "latest-mac.yml").unlink()

        message = self.refuse()
        self.assertIn("arrived without latest-mac.yml", message)

    def test_an_unmerged_macos_feed_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_file("latest-mac-arm64.partial.yml", "version: 1.2.3\n")

        message = self.refuse()
        self.assertIn("scripts/merge-update-manifests.mjs", message)

    def test_a_macos_zip_from_another_version_is_refused(self):
        self.release.add_all_bundles()
        self.release.add_file("Houston-9.9.9-x64.zip", "zip")

        message = self.refuse()
        self.assertIn("Houston-9.9.9-x64.zip carries version 9.9.9", message)

    def test_macos_zips_are_refused_when_macos_is_excluded(self):
        self.release.add_linux_bundles()
        self.release.add_bundle("Houston-1.2.3-x64-setup.exe")
        self.add_macos_updater()

        message = self.refuse(include_windows=True, include_macos=False)
        self.assertIn("macOS artifacts", message)


class CommandLineTests(unittest.TestCase):
    def test_cli_does_not_write_manifest_for_invalid_signature(self):
        release = ReleaseFixture()
        self.addCleanup(release.close)
        release.add_all_bundles()
        (release.artifacts / "Houston-x86_64.AppImage").write_bytes(b"changed")
        output = release.root / "latest.json"

        with contextlib.redirect_stderr(io.StringIO()) as stderr:
            status = manifest.main([
                "--public-key", str(release.public_key),
                "--artifacts-dir", str(release.artifacts),
                "--notes-file", str(release.notes),
                "--output", str(output),
                "--version", release.version, "--tag", release.tag,
                "--repository", "theogmiguel/houston",
            ])

        self.assertEqual(status, 1)
        self.assertIn("signature does not verify", stderr.getvalue())
        self.assertFalse(output.exists())

    def test_cli_writes_the_manifest_and_reports_refusals(self):
        with tempfile.TemporaryDirectory() as tmp:
            release = ReleaseFixture()
            self.addCleanup(release.close)
            release.add_all_bundles()
            output = Path(tmp) / "latest.json"

            status = manifest.main(
                [
                    "--public-key",
                    str(release.public_key),
                    "--artifacts-dir",
                    str(release.artifacts),
                    "--notes-file",
                    str(release.notes),
                    "--output",
                    str(output),
                    "--version",
                    release.version,
                    "--tag",
                    release.tag,
                    "--repository",
                    "theogmiguel/houston",
                    "--pub-date",
                    "2026-09-16T00:00:00Z",
                ]
            )
            self.assertEqual(status, 0)
            written = json.loads(output.read_text())
            self.assertEqual(written["version"], "1.2.3")
            self.assertEqual(written["platforms"]["linux-x86_64"]["signature"], SIGNATURE)

            (release.artifacts / "Houston-1.2.3-amd64.deb.sig").unlink()
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                status = manifest.main(
                    [
                        "--public-key",
                        str(release.public_key),
                        "--artifacts-dir",
                        str(release.artifacts),
                        "--notes-file",
                        str(release.notes),
                        "--output",
                        str(output),
                        "--version",
                        release.version,
                        "--tag",
                        release.tag,
                        "--repository",
                        "theogmiguel/houston",
                    ]
                )
            self.assertEqual(status, 1)
            self.assertIn("Houston-1.2.3-amd64.deb", stderr.getvalue())

    def test_cli_writes_a_linux_only_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            release = ReleaseFixture()
            self.addCleanup(release.close)
            release.add_linux_bundles()
            output = Path(tmp) / "latest.json"

            status = manifest.main(
                [
                    "--public-key",
                    str(release.public_key),
                    "--artifacts-dir",
                    str(release.artifacts),
                    "--notes-file",
                    str(release.notes),
                    "--output",
                    str(output),
                    "--version",
                    release.version,
                    "--tag",
                    release.tag,
                    "--repository",
                    "theogmiguel/houston",
                    "--linux-only",
                ]
            )

            self.assertEqual(status, 0)
            written = json.loads(output.read_text())
            self.assertTrue(written["platforms"])
            self.assertTrue(
                all(key.startswith("linux-") for key in written["platforms"])
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
