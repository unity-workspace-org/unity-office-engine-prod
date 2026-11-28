# Unity Office Engine

Unity Office Engine is the source-built document engine behind **Unity Office**.
It builds Collabora Online and LibreOffice from source with Unity's product
name, branding, Khmer fonts, and editor patches. It is **not** a runtime overlay
on the `collabora/code` image.

| | |
|---|---|
| Portal | https://office.unity-workspace.com |
| Editor | https://uoffice.unity-workspace.com |
| Repository | https://github.com/unity-workspace-org/unity-office-engine-prod |
| Image | `ghcr.io/unity-workspace-org/uoffice-engine` |
| Deployment | `unity-office-chart-prod/values-prod.yaml` |
| Pinned upstream source | `cc5614c67e8de6450d98a0e125814305df650b64` (26.04.3.2.1) |
| CI / deploy branch | `main` |
| Pinned source branch | `preprod/stable-26.04.3.2.1` |

## What this repo ships

- Writer, Calc, Impress, and Draw editing through `coolwsd` and the LibreOffice kit.
- Build-time product name **Office Engine** (`--with-product-name`).
- Unity Office branding, dynamic editor name, and Khmer Digital font fallback.
- Writer context menu entries **Move Up** / **Move Down** for paragraphs and list
  items, using `.uno:MoveUp` / `.uno:MoveDown`.
- A `linux/amd64` container image for the Unity pre-production chart.

## Repository layout

| Path | Purpose |
|---|---|
| `engine/` | LibreOffice / Collabora Office core |
| `wsd/`, `kit/`, `common/`, `net/` | `coolwsd` and the document kit |
| `browser/` | Web editor UI |
| `dric/` | Unity build script, branding, fonts, verification |
| `docker/from-source/` | Image staging and packaging |

See [`dric/README.md`](dric/README.md) for the full build and branding guide.

## Branch and version policy

- CI builds from `main`; the pinned source is also kept on
  `preprod/stable-26.04.3.2.1`.
- Keep the pinned upstream commit `cc5614c67e8de6450d98a0e125814305df650b64`.
  Its shell hash is `cc5614c67e`.
- The web image must stay on `282b2df1` while the shell hash is `cc5614c67e`.
- Do not move to `main` or 26.04.7.0 without rebuilding the web portal against
  the new shell and re-testing DOCX image handling.
- Production promotion is a separate step and requires explicit approval.

## Build

The source build requires a native Linux **x86_64** builder:

- 16+ vCPU, 32–64 GB RAM, 100 GB+ free disk
- Docker with BuildKit
- LibreOffice build dependencies, `ccache`, Node.js, and npm
- Woodpecker agent label `office-engine-builder=true`

Pre-production build:

```sh
PRODUCT_NAME="Office Engine" \
DISTRO=CPLinux-LOKit-Dev \
IMAGE_REPO=ghcr.io/unity-workspace-org/uoffice-engine \
IMAGE_TAG=<sha> \
PUSH_IMAGE=1 \
./dric/build.sh
```

Use `DISTRO=CPLinux-LOKit` for the production profile (translations and merged
libraries). macOS/arm64 with QEMU is for validation only, never for a production
image. A dedicated builder is required for the real image; see
[`dric/builder/README.md`](dric/builder/README.md).

Verify the staged build:

```sh
./dric/verify.sh
```

Then confirm inside the image:

- `/opt/collaboraoffice/program/versionrc` build ID starts with `cc5614c…`
- `PRODUCTNAME` is `Office Engine`
- the browser shell hash is `cc5614c67e`
- `branding.js`, Khmer fonts, and the Writer context menu are present
- the image platform is `linux/amd64`

## Deployment boundary

- **Unity pre-production** is the Unity Office environment and this chart.
- **DRIC production** (`office.dric.gov.kh`) is a separate Docker stack. This
  repo and its pipeline do not deploy to it.
- **No overlay engine.** `unity-office-server-prod/overlay` is emergency-only:
  port any hotfix into this source tree, then remove the overlay change.
- Record the previous image tags before every deploy so rollback is immediate.

## Testing before promotion

- Open and save DOCX, XLSX, PPTX, ODT, ODS, and ODP.
- Verify Khmer fonts, RTL text, and the Khmer Digital fallback.
- Verify WOPI open, save, rename, download, and public share.
- Verify concurrent editing and the single-engine-replica/sticky-cookie setup.
- Verify Writer Move Up/Down, undo/redo, lists, and read-only behavior.
- Verify Calc and Impress do not show the Writer-only menu entries.

## Upstream, license, and trademarks

This repository is a fork of the [Collabora Online](https://github.com/CollaboraOnline/online)
monorepo, which embeds LibreOffice. Upstream copyright, license, and attribution
notices are retained in the source files and `COPYING` files.

The project is primarily licensed under the **Mozilla Public License 2.0**.
Some components use other open-source licenses; see `COPYING`, `browser/LICENSE`,
and `engine/COPYING*`. If a build is distributed, source for MPL-covered
modifications must remain available.

Collabora, Collabora Online, Collabora Office, and LibreOffice are trademarks of
their respective owners. Unity Office is not affiliated with, sponsored by, or
endorsed by Collabora. Do not use upstream logos or marks in Unity builds.

See [`NOTICE`](NOTICE) and [`AUTHORS`](AUTHORS) for attribution.
