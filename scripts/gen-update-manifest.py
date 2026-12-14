#!/usr/bin/env python3
"""Write latest.json for one release, or refuse the artifact set it was given.

The publish stage runs this after both bundle workflows have uploaded: every
bundle must arrive with a Minisign .sig that verifies against the app's public key, every
filename must carry the release's version, and anything unrecognised is a
refusal rather than a silent omission. The release notes come from the same
file the same run filed on the GitHub Release, so body and manifest agree.
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

# Debian bundle arch names differ from the platform key's (amd64 -> x86_64).
ARCHES = {
    "amd64": "x86_64",
    "x86_64": "x86_64",
    "x64": "x86_64",
    "aarch64": "aarch64",
    "arm64": "aarch64",
    "armv7": "armv7",
    "armv7l": "armv7",
    "armhf": "armv7",
    "i686": "i686",
    "i386": "i686",
}
EXPECTED_LINUX_ARCHES = {"x86_64", "aarch64"}
EXPECTED_WINDOWS_ARCHES = {"x86_64"}
EXPECTED_MACOS_ARCHES = {"x86_64", "aarch64"}

# The desktop package names its artifacts Houston-<version>-<arch>.<ext>, except
# the Linux AppImage: electron-updater replaces that one in place only when the
# name carries no version, so it is Houston-<arch>.AppImage. The arch token is
# electron-builder's: x86_64 for AppImage and Windows x64, amd64 for deb, and
# x64/arm64 for NSIS and macOS.
VERSION_PATTERN = r"\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.]*)?"
BUNDLES = (
    (
        "appimage",
        re.compile(r"^Houston-(?P<arch>x86_64|arm64|armv7l|i386)\.AppImage$"),
    ),
    (
        "deb",
        re.compile(
            rf"^Houston-(?P<version>{VERSION_PATTERN})-(?P<arch>amd64|arm64|i386|armhf)\.deb$"
        ),
    ),
    (
        "nsis",
        re.compile(
            rf"^Houston-(?P<version>{VERSION_PATTERN})-(?P<arch>x64|arm64)-setup\.exe$"
        ),
    ),
    # The bridge has no Tauri .app.tar.gz to reuse: the macOS build repacks the
    # packaged .app under this name so installed Tauri copies can update.
    (
        "macos_app",
        re.compile(
            rf"^Houston-(?P<version>{VERSION_PATTERN})-(?P<arch>x64|arm64)\.app\.tar\.gz$"
        ),
    ),
    (
        "dmg",
        re.compile(
            rf"^Houston-(?P<version>{VERSION_PATTERN})-(?P<arch>x64|arm64)\.dmg$"
        ),
    ),
)

SERVER_ARCHIVE = re.compile(
    r"^houston-(?P<version>[^/]+)-(?:linux|darwin)-(?:x64|arm64)\.tar\.gz$"
)
# electron-updater's own feed files ride along in the same release; they carry
# sha512 rather than Minisign signatures and are not part of latest.json.
ELECTRON_UPDATER_METADATA = re.compile(r"^latest(?:-[A-Za-z0-9]+)*\.ya?ml$")
# A Developer ID macOS build ships the zip electron-updater installs and one feed per
# arch, which the publish job merges into latest-mac.yml before this script runs.
MACOS_UPDATER_ZIP = re.compile(
    rf"^Houston-(?P<version>{VERSION_PATTERN})-(?P<arch>x64|arm64)\.zip(?P<blockmap>\.blockmap)?$"
)
MACOS_FEED = "latest-mac.yml"
UNMERGED_MACOS_FEED = re.compile(r"^latest-mac-(?:x64|arm64)\.partial\.yml$")
VERSION_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$")
REPOSITORY_RE = re.compile(r"^[^/\s]+/[^/\s]+$")
TAG_RE = re.compile(r"^[0-9A-Za-z._+-]+$")
PUBLIC_KEY = Path(__file__).resolve().parent / "updater-pubkey.txt"


class Refused(Exception):
    """The artifact set or an argument cannot describe a publishable release."""


class Bundle:
    def __init__(self, kind: str, path: Path, version: str, arch: str):
        self.kind = kind
        self.path = path
        self.version = version
        self.arch = arch

    @property
    def name(self) -> str:
        return self.path.name


def match_bundle(name: str):
    for kind, pattern in BUNDLES:
        found = pattern.match(name)
        if found:
            return kind, found.groupdict().get("version"), ARCHES[found.group("arch")]
    return None


def read_signature(path: Path) -> str:
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        raise Refused(
            f"{path.name} is empty; expected the Minisign signature the bundle build writes beside its bundle"
        )
    try:
        decoded = base64.b64decode("".join(text.split()), validate=True)
    except Exception:
        raise Refused(
            f"{path.name} is not base64; expected the content of the .sig file Tauri's signer writes"
        ) from None
    if not decoded.startswith(b"untrusted comment:"):
        raise Refused(
            f"{path.name} is not a Minisign signature (decoded to {decoded[:24]!r}); expected an `untrusted comment:` header"
        )
    return text


def verify_signatures(artifacts: Path, signatures: dict[str, str], public_key_file: Path):
    try:
        encoded_key = public_key_file.read_text(encoding="utf-8").strip()
        public_key = base64.b64decode(encoded_key, validate=True)
    except (OSError, ValueError, TypeError) as error:
        raise Refused(
            f"{public_key_file}: expected the base64 Minisign public key installed copies trust: {error}"
        ) from error
    if not public_key.startswith(b"untrusted comment:"):
        raise Refused(
            f"{public_key_file}: decoded to {public_key[:24]!r}; expected a Minisign public key beginning with `untrusted comment:`"
        )

    with tempfile.TemporaryDirectory(prefix="houston-signatures-") as tmp:
        key_path = Path(tmp) / "updater.pub"
        signature_path = Path(tmp) / "artifact.minisig"
        key_path.write_bytes(public_key)
        for name, signature in signatures.items():
            signature_path.write_bytes(base64.b64decode("".join(signature.split()), validate=True))
            try:
                result = subprocess.run(
                    [
                        "minisign", "-Vm", str(artifacts / name),
                        "-p", str(key_path), "-x", str(signature_path),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
            except (OSError, subprocess.TimeoutExpired) as error:
                raise Refused(
                    f"{name}: cannot verify signature; minisign must be installed and complete successfully: {error}"
                ) from error
            if result.returncode:
                reason = result.stderr.strip() or result.stdout.strip()
                raise Refused(
                    f"{name}: signature does not verify against {public_key_file}: {reason}"
                )


def collect(
    artifacts: Path,
    version: str,
    signatures: dict[str, str],
    *,
    include_windows: bool,
    include_macos: bool,
) -> tuple[dict[str, dict[str, Bundle]], dict[str, Bundle], dict[str, dict[str, Bundle]]]:
    artifact_version = version.split("+", 1)[0]
    linux: dict[str, dict[str, Bundle]] = {}
    windows: dict[str, Bundle] = {}
    darwin: dict[str, dict[str, Bundle]] = {}
    darwin_zips: dict[str, str] = {}
    has_macos_feed = False
    sig_names: set[str] = set()

    for path in sorted(artifacts.iterdir()):
        if not path.is_file():
            continue
        if path.name == "latest.json":
            raise Refused(
                f"{path.name} is already in the artifact set; the publish stage generates it and will not ship a second copy"
            )
        # Server archives, their checksums and electron-updater's own feed files
        # ride along in the same release, but latest.json describes only the
        # Minisign-signed bundles installed Tauri copies consume.
        if path.name == "SHA256SUMS":
            continue
        if UNMERGED_MACOS_FEED.match(path.name):
            raise Refused(
                f"{path.name} is a per-architecture macOS feed; run scripts/merge-update-manifests.mjs "
                f"on the artifacts directory first so electron-updater finds {MACOS_FEED}"
            )
        if ELECTRON_UPDATER_METADATA.match(path.name):
            has_macos_feed = has_macos_feed or path.name == MACOS_FEED
            continue
        macos_zip = MACOS_UPDATER_ZIP.match(path.name)
        if macos_zip:
            if macos_zip.group("version") != artifact_version:
                raise Refused(
                    f"{path.name} carries version {macos_zip.group('version')}, but this release is {version}"
                )
            # The block map lets electron-updater download only the changed blocks.
            if macos_zip.group("blockmap") is None:
                darwin_zips[ARCHES[macos_zip.group("arch")]] = path.name
            continue
        server_archive = SERVER_ARCHIVE.match(path.name)
        if server_archive:
            if server_archive.group("version") != artifact_version:
                raise Refused(
                    f"{path.name} carries version {server_archive.group('version')}, but this release is {version}"
                )
            continue
        if path.name.endswith(".sig"):
            sig_names.add(path.name[: -len(".sig")])
            signatures[path.name[: -len(".sig")]] = read_signature(path)
            continue
        found = match_bundle(path.name)
        if found is None:
            raise Refused(
                f"unrecognised artifact {path.name}; expected only Houston-<arch>.AppImage, "
                f"Houston-<version>-<arch>.deb, Houston-<version>-<arch>-setup.exe, "
                f"Houston-<version>-<arch>.app.tar.gz, Houston-<version>-<arch>.dmg, their .sig files, "
                f"Houston-<version>-<arch>.zip and its .blockmap, "
                f"and electron-updater's latest*.yml"
            )
        kind, file_version, arch = found
        # The AppImage is versionless so it can be replaced in place; every other
        # filename carries the release's version.
        if kind != "appimage" and file_version != artifact_version:
            raise Refused(
                f"{path.name} carries version {file_version}, but this release is {version}; "
                f"every filename except the versionless AppImage must carry {artifact_version}"
            )
        bundle = Bundle(kind, path, artifact_version, arch)
        if kind == "nsis":
            if arch in windows:
                raise Refused(
                    f"two Windows NSIS installers for {arch}: {windows[arch].name} and {path.name}; expected one"
                )
            windows[arch] = bundle
        elif kind in ("macos_app", "dmg"):
            by_kind = darwin.setdefault(arch, {})
            if kind in by_kind:
                raise Refused(
                    f"two {kind} bundles for {arch}: {by_kind[kind].name} and {path.name}; expected one"
                )
            by_kind[kind] = bundle
        else:
            by_kind = linux.setdefault(arch, {})
            if kind in by_kind:
                raise Refused(
                    f"two {kind} bundles for {arch}: {by_kind[kind].name} and {path.name}; expected one"
                )
            by_kind[kind] = bundle

    every = (
        [b for by_kind in linux.values() for b in by_kind.values()]
        + list(windows.values())
        + [b for by_kind in darwin.values() for b in by_kind.values()]
    )
    missing_sigs = sorted(b.name for b in every if b.name not in sig_names)
    if missing_sigs:
        raise Refused(
            f"no signature for {', '.join(missing_sigs)}; expected <bundle>.sig beside each bundle, written by a build with the updater key"
        )
    orphan_sigs = sorted(sig_names - {b.name for b in every})
    if orphan_sigs:
        raise Refused(
            f"signature without a bundle: {', '.join(orphan_sigs)}.sig; the artifact set is incomplete"
        )

    problems = []
    for arch in sorted(EXPECTED_LINUX_ARCHES - linux.keys()):
        problems.append(f"missing the Linux bundles for {arch}")
    for arch in sorted(EXPECTED_LINUX_ARCHES & linux.keys()):
        by_kind = linux[arch]
        if "appimage" not in by_kind:
            problems.append(f"missing the Linux AppImage for {arch}")
        if "deb" not in by_kind:
            problems.append(f"missing the Linux .deb for {arch}")
    if include_windows:
        for arch in sorted(EXPECTED_WINDOWS_ARCHES - windows.keys()):
            problems.append(f"missing the Windows NSIS setup .exe for {arch}")
    elif windows:
        problems.append("Windows artifacts were provided for a Linux-only release")
    if include_macos:
        for arch in sorted(EXPECTED_MACOS_ARCHES - darwin.keys()):
            problems.append(f"missing the macOS bundles for {arch}")
        for arch in sorted(EXPECTED_MACOS_ARCHES & darwin.keys()):
            by_kind = darwin[arch]
            if "macos_app" not in by_kind:
                problems.append(f"missing the macOS updater .app.tar.gz for {arch}")
            if "dmg" not in by_kind:
                problems.append(f"missing the macOS .dmg for {arch}")
        # The zips and their feed come as a set: a Developer ID build ships both arches'
        # zips and the merged feed, an unsigned one ships neither.
        if darwin_zips or has_macos_feed:
            for arch in sorted(EXPECTED_MACOS_ARCHES - darwin_zips.keys()):
                problems.append(f"missing the macOS updater .zip for {arch} that {MACOS_FEED} needs")
            if not has_macos_feed:
                problems.append(
                    f"macOS updater zips ({', '.join(sorted(darwin_zips.values()))}) arrived without {MACOS_FEED}"
                )
    elif darwin or darwin_zips:
        problems.append("macOS artifacts were provided for a release that excludes macOS")
    unexpected_linux = sorted(linux.keys() - EXPECTED_LINUX_ARCHES)
    unexpected_windows = sorted(windows.keys() - EXPECTED_WINDOWS_ARCHES)
    unexpected_darwin = sorted(darwin.keys() - EXPECTED_MACOS_ARCHES)
    if unexpected_linux:
        problems.append(f"unsupported Linux architecture(s) {', '.join(unexpected_linux)}")
    if unexpected_windows:
        problems.append(f"unsupported Windows architecture(s) {', '.join(unexpected_windows)}")
    if unexpected_darwin:
        problems.append(f"unsupported macOS architecture(s) {', '.join(unexpected_darwin)}")
    if problems:
        raise Refused(
            f"invalid artifact set: {', '.join(problems)}; a release carries every official platform's bundle"
        )
    return linux, windows, darwin


def assemble(
    *,
    artifacts_dir: Path,
    notes_file: Path,
    version: str,
    tag: str,
    repository: str,
    pub_date: str | None = None,
    include_windows: bool = True,
    include_macos: bool = True,
    public_key_file: Path = PUBLIC_KEY,
) -> dict:
    if not VERSION_RE.match(version):
        raise Refused(f"version {version!r} is not semver; expected MAJOR.MINOR.PATCH with optional -rc.N or +build metadata")
    if not REPOSITORY_RE.match(repository):
        raise Refused(f"repository {repository!r} is not owner/name; expected e.g. theogmiguel/houston")
    if not TAG_RE.match(tag):
        raise Refused(f"tag {tag!r} is not a URL-safe git tag; expected e.g. v0.11.0 or v0.12.0-rc.1")

    signatures: dict[str, str] = {}
    linux, windows, darwin = collect(
        artifacts_dir,
        version,
        signatures,
        include_windows=include_windows,
        include_macos=include_macos,
    )
    verify_signatures(artifacts_dir, signatures, public_key_file)

    notes = notes_file.read_text(encoding="utf-8").strip()
    if not notes:
        raise Refused(
            f"{notes_file.name} is empty; expected the generated release notes the release body carries"
        )

    def entry(bundle: Bundle) -> dict:
        return {
            "signature": signatures[bundle.name],
            "url": f"https://github.com/{repository}/releases/download/{tag}/{quote(bundle.name, safe='')}",
        }

    platforms: dict[str, dict] = {}
    for arch in sorted(linux):
        by_kind = linux[arch]
        appimage = by_kind["appimage"]
        platforms[f"linux-{arch}"] = entry(appimage)
        platforms[f"linux-{arch}-appimage"] = entry(appimage)
        platforms[f"linux-{arch}-deb"] = entry(by_kind["deb"])
    for arch in sorted(windows):
        platforms[f"windows-{arch}"] = entry(windows[arch])
        platforms[f"windows-{arch}-nsis"] = entry(windows[arch])
    for arch in sorted(darwin):
        app = darwin[arch]["macos_app"]
        platforms[f"darwin-{arch}"] = entry(app)
        # The host names the running bundle type, which is always App on macOS.
        platforms[f"darwin-{arch}-app"] = entry(app)

    if pub_date is None:
        pub_date = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "version": version,
        "notes": notes,
        "pub_date": pub_date,
        "platforms": platforms,
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts-dir", type=Path, required=True)
    parser.add_argument("--notes-file", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--pub-date", default=None)
    parser.add_argument(
        "--public-key", type=Path, default=PUBLIC_KEY,
        help="File containing the base64 Minisign public key installed copies trust",
    )
    parser.add_argument(
        "--linux-only",
        action="store_true",
        help="accept and publish the complete Linux artifact set without Windows or macOS",
    )
    parser.add_argument(
        "--no-windows",
        action="store_true",
        help="accept and publish Linux and macOS without Windows installers",
    )
    parser.add_argument(
        "--no-macos",
        action="store_true",
        help="accept and publish Linux and Windows without macOS bundles",
    )
    args = parser.parse_args(argv)

    try:
        manifest = assemble(
            artifacts_dir=args.artifacts_dir,
            notes_file=args.notes_file,
            version=args.version,
            tag=args.tag,
            repository=args.repository,
            pub_date=args.pub_date,
            include_windows=not args.linux_only and not args.no_windows,
            include_macos=not args.linux_only and not args.no_macos,
            public_key_file=args.public_key,
        )
    except Refused as refused:
        print(f"error: {refused}", file=sys.stderr)
        return 1

    args.output.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(
        f"{args.output}: {manifest['version']} for {len(manifest['platforms'])} platform keys "
        f"({', '.join(manifest['platforms'])})"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
