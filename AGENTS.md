# Guide for agents and contributors

## Version number

The version is in [web/package.json](web/package.json) and is shown in the app's top row. Every push to `main` is published, so **raise the version once in each pull request, or push to `main`, that changes the built site**. Raise it once for the whole change, not in every commit.

Compare with the version on `main`, and pick the highest row that applies:

| Change | Raise | Example |
|---|---|---|
| Saved settings, themes or recordings from the previous version can no longer be read, or a feature is removed | major (minor while the version is 0.x) | 1.4.2 → 2.0.0, or 0.4.2 → 0.5.0 |
| New feature, setting, theme or supported radio | minor | 0.1.3 → 0.2.0 |
| Bug fix, faster code, wording, styling, dependency update | patch | 0.1.0 → 0.1.1 |
| Only documentation, tests, comments or the workflow | none | |

Version 1.0.0 is the maintainer's decision; see the milestones in [PLAN.md](PLAN.md).

Use npm, which changes `package.json` and `package-lock.json` together:

```bash
cd web && npm version minor --no-git-tag-version   # or patch, major
```

Commit both files with the change itself. Do not edit the number by hand, and do not create tags unless asked.

These numbers are separate. Leave them alone unless their own format changes:

- `version` in `crates/*/Cargo.toml`: internal, never published or shown.
- `SETTINGS_VERSION` in [web/src/settings/settings.ts](web/src/settings/settings.ts): raise only when old settings files need conversion. A new setting with a default does not.
- `IQ_VERSION` in [web/src/sources/iq-protocol.ts](web/src/sources/iq-protocol.ts): the USB format shared with the firmware, described in [docs/iq-protocol.md](docs/iq-protocol.md).
- The service worker's version: made from the file contents by the build. Users are offered an update whenever the built files change.

## Before a push to main

```bash
make build test     # must pass, or nothing is published
make test-browser   # run it locally; on GitHub its result does not stop publishing
```

[.github/workflows/pages.yml](.github/workflows/pages.yml) then publishes to <https://llatva.github.io/phasent-web-sdr/>. The site is in a subfolder there, so use relative paths for files.
