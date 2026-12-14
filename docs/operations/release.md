# Releasing

## Cut, review and publish

1. Wait for **CI** on the current `main` commit to pass. Run **Actions → Cut release** on `main`
   with `kind` `patch`, `minor`, `major` or `rc`, `include_windows` checked, `resume_tag` empty and
   `preview_only` unchecked. Check `preview_only` first to review the proposed version and notes;
   a preview does not reserve its version.
2. Review and edit the draft's notes. Download and test the installers on real desktops
   ([smoke test](#3-smoke-test-the-bundle)). Do not click GitHub's **Publish release** button: it
   bypasses manifest synchronization and checks.
3. Run **Actions → Promote draft to public** on `main` with the exact draft tag and `smoke_tested`
   checked, then approve the `stable-release` environment under **Review deployments**.
4. The same run publishes the `houston-app` npm launcher after the release is public.

A manually pushed `v*` tag starts no workflow.

## Desktop targets

`.github/release-targets.json` lists every desktop package a release builds: a platform, an
architecture, the runner that builds it natively and the electron-builder target. **Cut
release** and **Build installers** call `.github/workflows/release-desktop.yml` once per row,
so a new target is a row there. `include_windows` and the **Build installers** `platform`
choice filter the list; both read it from the workflow branch, so a resumed older tag builds
today's targets.

## Recover a failed attempt

- A bundle job failed after `prepare` succeeded: **Re-run failed jobs**. Avoid **Re-run all
  jobs**: it repeats version allocation and can allocate another version.
- The tag was pushed but `prepare` failed afterwards, or a fresh run is needed: run **Cut release**
  with `resume_tag` set to that tag and the original `include_windows`. It rebuilds the tag and
  creates or updates its draft, never moves a tag or allocates a version, and refuses a public
  release.
- A resume rebuilds the packages, so packaging fixes must be on the workflow branch. Source fixes
  need a new release, because the tag is immutable.
- Publication failed: leave the draft and rerun **Promote draft to public** after fixing the
  cause; edited notes are read again.
- The release is public but the npm launcher step failed: rerun **Promote draft to public** with
  the same tag and `launcher_only` checked.
- Do not edit a release manually while a cut or promotion runs.

## Release notes

At draft creation the release page and `latest.json` receive the same notes. Promotion
synchronizes the manifest again from the final draft description. Editing a release after
publication does not synchronize the manifest; finish editorial review before promoting.

## Windows signing

The updater signature (Minisign) is mandatory for every Windows cut; Authenticode is optional.
Authenticode signing rewrites the installer's bytes, so it runs first, then the Tauri CLI signer; a
Minisign signature over the earlier bytes would never verify. It also invalidates electron-builder's
sha512 and size in `latest.yml`, which `scripts/refresh-updater-metadata.mjs` recomputes. NSIS
differential packages are disabled because their block map is built before signing, so Windows
updates are full downloads.

The maintainer's decision is whether to buy Azure Trusted Signing. It is the cheaper way to get a
signature a fresh Windows install trusts (an EV certificate costs several times more, needs an
organisation and arrives on a hardware token a CI runner cannot hold), and it is billed monthly
whether or not a release is cut. Turning it on is setting the six `AZURE_*` secrets; no file
changes. The unsigned installer is the state in force.

## macOS signing

Developer ID signing and notarization are optional, like Authenticode: with all five secrets
set, the macOS packages are signed, notarized and stapled, and each architecture also ships the
zip and `latest-mac-<arch>.partial.yml` electron-updater installs from. The publish job merges
those into `latest-mac.yml` with `scripts/merge-update-manifests.mjs`. With none set, the
release ships each `.dmg` and `.app.tar.gz` unsigned and no feed, and the app reports that
updates need a signed build. A partial set fails the build and names what is missing. The
unsigned build is the state in force.

Turning it on needs an Apple Developer Program membership, then these Actions secrets:

1. `CSC_LINK`: the base64 of a **Developer ID Application** certificate exported as `.p12`
   (`base64 -i cert.p12 | pbcopy`), and `CSC_KEY_PASSWORD`, its export password.
2. `APPLE_API_KEY`: the contents of an App Store Connect API key (`AuthKey_<id>.p8`) with the
   Developer role, `APPLE_API_KEY_ID`, its key ID, and `APPLE_API_ISSUER`, the issuer ID shown
   above the key list.

The first signed release cannot update an earlier unsigned install, because macOS refuses an
update whose signature differs; those installs move to it by downloading the `.dmg`.

## Update bridge

`latest.json` is the update bridge for installed copies of the earlier Tauri-based application.
They verify its Minisign signature against `scripts/updater-pubkey.txt`.

Getting the keypair in place is one maintainer sitting, and releases do not run without it:

1. `cargo tauri signer generate -w ~/.houston-updater.key`, with a passphrase. The private key never
   enters the repository and never leaves the maintainer's keychain or password manager.
2. Add the Actions secrets `TAURI_SIGNING_PRIVATE_KEY` (the file's contents) and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (the passphrase).
3. Paste the **public** key into `scripts/updater-pubkey.txt`.

Keep the private key backed up securely. Installed copies trust the public key embedded when they
were built: replacing it in the repository does not change their trust. If signatures fail, first
recover the matching private key and correct the signing secrets. Rotating keys requires an update
signed by the old key that embeds the new public key; without the old key, users must reinstall
manually to trust a new pair.

## Repository settings a maintainer sets by hand

None of these live in the tree; a fresh clone does not carry them.

- **Branch protection on `main`**: require a pull request and the single status check `ci-gate`
  (jobs skipped by the path filter count as a pass). Give deploy keys the ruleset bypass; do not
  give users one. **Cut release** authenticates with the sole write-enabled deploy key and is the
  only path around the PR rule. CI also triggers on `merge_group` (`checks_requested`), so once a
  merge queue is enabled on `main`, `ci-gate` reports on queue runs, keyed by their merge commit
  SHA and never cancelled.
- **The `stable-release` environment**: create it under Settings ▸ Environments with a required
  reviewer. Until it exists the promote workflow runs unprotected; the reviewer is the only thing
  between a smoke-tested draft and the public.
- **npm trusted publisher for `houston-app`**: on npmjs.com, under the package's Settings ▸ Trusted
  Publisher, add GitHub Actions with repository `theogmiguel/houston`, workflow
  `publish-draft.yml` and environment `stable-release`. Without it the publish step fails after the
  GitHub release is already public. Publish by hand from the tag:
  `node scripts/build-npm-launcher.mjs --version <X.Y.Z> --output-dir npm-packages`, then
  `npm publish --access public --tag latest ./npm-packages/houston-app.tgz` (`--tag preview` for an
  RC). The leading `./` matters: npm reads a bare `directory/file` as a GitHub repository.
- **Discussions**: on, with an **Ideas** category that `.github/ISSUE_TEMPLATE/config.yml` points at.
- **Private vulnerability reporting**: on; `SECURITY.md` sends reporters to its advisory form.
- **Description, homepage and topics**: set all three.
- **Release push key**: generate a dedicated Ed25519 key with no passphrase, add its public half as
  the write-enabled deploy key `Houston Cut release`, and store its private half as the Actions
  secret `RELEASE_PUSH_SSH_KEY`. Remove both halves together when rotating it.

## Fallback: cut locally

When hosted release automation is unavailable, build and publish locally. The tag keeps the `v*`
shape, so the workflows above can resume or promote the same release.

### 1. Gate it

Run `./scripts/linux-vm.sh gate` (from a Windows host) or the Linux commands natively, plus the
safety scripts of `.github/workflows/ci.yml`'s `static` job, which `gate` omits. On Windows, run
the same commands natively.

### 2. Build artifacts

Use `scripts/build-desktop-artifact.ts`, the packaging script the release workflows call.

The packages carry only files a runtime path loads. Windows runs the server from `server.asar`, so
`app.asar` leaves out the server and every package only the server reaches; `server.asar` keeps the
Linux `node-pty` prebuilds and sources the WSL server loads or builds. A runtime change that reads
a newly excluded file must narrow the exclusion in `scripts/build-desktop-artifact.ts`; run
**Build installers** for Windows before merging such a change.

The build host's distro is the artifact's glibc floor: building on Ubuntu 24.04 needs glibc 2.38 or
newer, AppImage included, which breaks the 22.04 promise. Build on 22.04 (or the
`LINUX_VM_DISTRO=Ubuntu-22.04` testbed) and run `./scripts/check-linux-abi.sh <deb> x86_64`.

On macOS, repack `release/mac-arm64/Houston.app` as `Houston-<version>-arm64.app.tar.gz` for the
Tauri bridge, as `release-desktop.yml` does. With the five signing variables of
[macOS signing](#macos-signing) in the environment (`APPLE_API_KEY` as the `.p8` path), the build
signs and notarizes; publish its zip, `.zip.blockmap` and `latest-mac.yml` too, merging the two
architectures' feeds with `scripts/merge-update-manifests.mjs`.

Without `TAURI_SIGNING_PRIVATE_KEY` the build works, but no installed copy can verify its
artifacts.

### 3. Smoke-test the bundle

CI proves the built x86_64 AppImage loads and answers on Ubuntu 22.04, Ubuntu 24.04, Debian 12 and
Fedora, but not that the window opens: runners are headless, so no webview ever initializes there.
A manual smoke test of every platform in the draft on a real desktop is a hard requirement before
promoting or handing anything out, local release or not.

For Windows, install the NSIS artifact on Windows 10 or 11 and launch it on an isolated test
channel. Start a thread with each installed agent CLI, close and reopen the window, and confirm
that the server and its agent runs remain available.

### 4. Publish

Put `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in the environment, and
install the `minisign` CLI.

```bash
release_tag=v0.10.0
release_version=${release_tag#v}

for artifact in <artifacts-dir>/*.AppImage <artifacts-dir>/*.deb \
                <artifacts-dir>/*-setup.exe <artifacts-dir>/*.app.tar.gz \
                <artifacts-dir>/*.dmg; do
  cargo tauri signer sign "$artifact"
done
node scripts/refresh-updater-metadata.mjs <artifacts-dir>

python3 scripts/release-helper.py notes \
  --repo theogmiguel/houston --source "$release_tag" --tag "$release_tag" \
  --output /tmp/houston-notes.md --metadata /tmp/houston-notes.json
# Review /tmp/houston-notes.md before filing the draft.

python3 scripts/gen-update-manifest.py \
  --repository theogmiguel/houston --tag "$release_tag" \
  --version "$release_version" \
  --notes-file /tmp/houston-notes.md \
  --artifacts-dir <artifacts-dir> --output <artifacts-dir>/latest.json

gh release create "$release_tag" --draft --verify-tag \
  --notes-file /tmp/houston-notes.md <artifacts-dir>/*
```

Add `--prerelease` for an `rc`, or publishing the draft would offer a candidate through
`releases/latest`. This path ends at a draft too; **Promote draft to public** publishes it.
