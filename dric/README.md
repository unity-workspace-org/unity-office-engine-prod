# Unity Office Engine — build guide

This directory contains the Unity Office customization layer for a **fully
self-built** Collabora Online + LibreOffice engine image.

The repository is a fork of the Collabora Online monorepo:

- `engine/` — LibreOffice/Collabora Office core (document rendering, native dialogs)
- `wsd/`, `kit/`, `common/`, `net/` — `coolwsd` and the document kit
- `browser/` — the web editor UI
- `docker/from-source/` — upstream packaging scripts

We build it with the engine product name **Office Engine** and our own browser
branding, instead of layering files on top of the `collabora/code` image.

## Status

- Source fork created under `unity-workspace-org/unity-office-engine`.
- Build configuration, branding, and fonts are in `dric/`.
- Writer context menu Move Up/Down is implemented in source (engine popup menu +
  browser allowlist), not in the overlay.
- No source-built `uoffice-engine` image is confirmed in GHCR yet. The build
  requires a native **Linux x86_64** builder with Docker; this was not available
  when the repo was created. macOS/arm64 builds are not supported for the
  production image.

## Why build from source

The legacy deployment starts from `collabora/code:26.04.3.2.1` and only overlays
runtime files. That kept upgrades easy, but the engine keeps the compile-time
name “Collabora Office” in native dialogs and About/version text.

A source build lets us set the engine product name at build time:

```sh
--with-product-name="Office Engine"
```

It also lets us own the browser theme, fonts, image contents and security
patches.

## Build requirements

- Native Linux **x86_64** (Ubuntu/Debian recommended)
- Docker with BuildKit
- 16+ vCPU and 32–64 GB RAM recommended
- 100 GB free disk (the build tree can exceed 30 GB)
- Engine build dependencies (LibreOffice build dependencies)
- `ccache` strongly recommended for repeat builds
- `git`, `make`, `autoconf`, `automake`, `libtool`, `pkg-config`, `python3`,
  `node`, `npm`

The first build takes hours. Incremental builds with ccache are much faster.

## Build

On the Linux builder, clone the full source (the build needs `engine/` and the
online tree):

```sh
git clone https://github.com/unity-workspace-org/unity-office-engine-prod.git
cd unity-office-engine
./dric/build.sh
```

For a partial clone on the builder:

```sh
git clone --depth=1 --filter=blob:none --sparse \
  https://github.com/unity-workspace-org/unity-office-engine-prod.git
cd unity-office-engine
git sparse-checkout set engine browser docker/from-source dric common kit net wsd test tools config.d etc man scripts
# If the build complains about a missing top-level directory, fetch the rest:
# git sparse-checkout disable
```

A full clone is simpler and recommended for the build host.

Use `DISTRO=CPLinux-LOKit-Dev` for pre-production validation. Use
`DISTRO=CPLinux-LOKit` for the production profile (translations and merged
libraries).

Useful switches:

```sh
PRODUCT_NAME="Office Engine" ./dric/build.sh
SKIP_ENGINE=1 ./dric/build.sh       # reuse engine/instdir
SKIP_ONLINE=1 ./dric/build.sh       # reuse the online build
SKIP_IMAGE=1 ./dric/build.sh        # stage only
IMAGE_REPO=ghcr.io/unity-workspace-org/uoffice-engine \
IMAGE_TAG=dev PUSH_IMAGE=1 ./dric/build.sh
```

### Production profile

Use the production wrapper for the real image:

```sh
IMAGE_TAG=<sha> ./dric/build-production.sh
```

It sets `DISTRO=CPLinux-LOKit` (translations, merged libraries, no debug),
pushes `uoffice-engine:<sha>`, and runs `dric/verify-production.sh`.

`CPLinux-LOKit-Dev` is for validation only.

The script:

1. Configures the engine with `--with-distro="$DISTRO"` and
   `--with-product-name="Office Engine"`.
2. Builds the engine and `coolwsd`/browser.
3. Stages the install tree in `docker/from-source/instdir`.
4. Copies our browser branding and Khmer Digital fonts.
5. Builds a `linux/amd64` image using `docker/from-source/<distro>`.

## Fonts

All font files live in the repo-root `fonts/` directory, not under `dric/`.
`dric/build.sh` copies every `.ttf`/`.ttc` file into
`/opt/collaboraoffice/share/fonts/truetype`, so an engine image build always
contains the full set.

- `KhmerDigital-*.ttf` — the nine-weight MPTC fallback family used for
  unmatched Khmer text and generic sans-serif/serif/monospace.
- `Battambang`, `Kantumruy Pro`, `Khmer MN`, `Khmer Sangam MN`,
  `Khmer OS Muol Light`, `Khmer OS Siemreap`, `Moul`, `Siemreap`, `Tacteing` —
  the engine fallback set.
- 37 Khmer display/legacy families (Khmer OS Freehand, NiDA Chenla,
  Mondulkiri, Kh Muol/Koulen/Battambang, CLP, MEF, ...) — the source-controlled
  pack, so images do not depend on the WOPI fonts volume.

`dric/verify.sh` fails the build if any of the 37 pack files is missing.

## Branding

- `branding/branding.js` — product name, logo, editor behavior and the
  dialog-name fallback.
- `branding/branding.css` — theme overrides.
- `branding/images/` — DRIC logo, icon and Khmer toolbar icons.

The compiled engine product name is set at configure time (`PRODUCT_NAME`,
default **Office Engine**). The web portal passes the deployment's
`OFFICE_EDITOR_PRODUCT_NAME` (falling back to `OFFICE_PRODUCT_NAME`) to the
editor as `?unity_product_name=...`; `branding.js` uses that value for the
editor header and native dialog text. The compiled name is the fallback when
the editor is opened directly without the parameter.

This means one engine image can serve several environment names without a
rebuild. If you need engine-internal metadata (not just visible UI) to change
per deployment, that still requires a compile-time build with a different
`PRODUCT_NAME`.

## Editor patches

- Writer context menu: `engine/sw/uiconfig/swriter/popupmenu/text.xml` adds
  `.uno:MoveUp` / `.uno:MoveDown`.
- Browser allowlist: `browser/src/control/jsdialog/Definitions.MenuCommands.ts`
  adds `MoveUp` / `MoveDown` under Writer (`text`).
- The menu is engine-driven; `Control.ContextMenu.ts` already handles labels,
  icons, shortcuts, and `.uno` dispatch. No overlay files are involved.

## CI

`.woodpecker.yaml` builds the engine image on the dedicated Unity builder and
is allowed to update the Unity pre-production chart only.

- Trigger: push to `main`, or a manual run.
- Agent label: `office-engine-builder=true`.
- Image: `ghcr.io/unity-workspace-org/uoffice-engine:<sha>`.
- GitOps: `unity-office-chart-prod/values-prod.yaml` only.
- Never deploy to DRIC production from this pipeline.
- The old `unity-office-chart` / `unity-office-server` non-production clones are
  archived; do not recreate them locally.

The runner must have:

- native Linux x86_64
- Docker socket mounted into the build step
- the LibreOffice engine build dependencies
- 16+ vCPU, 32–64 GB RAM, 100 GB+ free disk
- `ccache` enabled through the `office_engine_ccache` volume
- a Woodpecker pipeline timeout above the default (the first build takes hours)

See [`builder/README.md`](builder/README.md) for the dedicated host and
agent setup.

Do not register a production Kubernetes node as this runner. The build is
heavy and must not compete with live document traffic.

## Verify

After staging:

```sh
./dric/verify.sh
```

This checks:

- `engine/config_host.mk` contains `PRODUCTNAME="Office Engine"`.
- The installed engine binary contains the product name.
- The browser `branding.js` resolves `unity_product_name` and falls back to
  `Office Engine`.

Then open a document and check Help → About and a corrupt-document/repair
dialog. Both should say **Office Engine**, not Collabora Office.

## Upstream updates

Keep our changes thin and in `dric/` plus a small set of source patches. To
inspect an upstream release:

```sh
git remote add upstream https://github.com/CollaboraOnline/online.mirror
git fetch upstream
git switch -c vendor/26.04.x upstream/<release-tag>
```

Pick a release branch/tag rather than tracking `main` blindly. Do not rewrite
the stable build branch during an upgrade. Rebuild and run the
document/font/WOPI regression checks before promoting an image, and keep the web
shell hash compatible.

## Not included

- Collabora’s private `online-branding` repository (customer brands).
- Collabora commercial support, SLAs or enterprise-only features.
- Desktop/mobile application builds. This tree targets the web editor image.

## Licensing and trademark

The engine and Online are primarily MPL 2.0; upstream branding assets are
Apache 2.0. Unity Office branding assets are Unity Office property. If the image
is distributed outside the organisation, source for MPL-covered modifications
must be made available. Do not imply Collabora endorsement, and take legal advice
before distributing a rebranded build.
