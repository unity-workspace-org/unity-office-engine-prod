# Contributing to Unity Office Engine

Unity Office Engine is maintained by Unity Workspace. Development and review
happen in this GitHub repository. Do **not** use Collabora's Gerrit instance or
open pull requests against the upstream Collabora mirror.

## Before you start

- Read [`README.md`](README.md) and [`dric/README.md`](dric/README.md).
- Follow the Unity Office policy: the engine is source-built from this repo;
  runtime overlays are emergency-only, not a feature path.
- Do not deploy to DRIC production from this repository.

## Issues and pull requests

- Search existing issues before opening a new one.
- Open pull requests against the current build branch
  (`preprod/stable-26.04.3.2.1`) unless the change targets a dedicated feature
  branch.
- Keep changes small and focused. Include the problem, the fix, and the tests
  or checks you ran.
- For security issues, do not open a public issue. Contact the Unity Workspace
  maintainers privately.

## Source changes

- Branch from the build branch, for example
  `feat/writer-move-up-down`.
- Keep upstream license and copyright headers. New Unity Office files should use
  the notice in [`README.FILENOTICES.md`](README.FILENOTICES.md).
- Avoid broad rebases, generated-file churn, and unrelated formatting changes.
- Put Unity build configuration, branding, and fonts in `dric/`.
- Rebuild only what the change requires during development, but run the relevant
  regression checks before proposing an image build.

## Commit messages

Use a short imperative subject and explain the user-visible effect in the body.
Examples:

```text
writer: add Move Up/Down to context menu
dric: install Khmer Digital fallback fonts
ci: target Unity preprod values file
```

## Testing

At minimum, run the checks relevant to your change from
[`dric/README.md`](dric/README.md). For editor changes, test in a real browser
with a source-built image; for build changes, run `./dric/build.sh` and
`./dric/verify.sh` on the Linux x86_64 builder.

Thank you for contributing.
