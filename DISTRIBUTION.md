# Distribution

How to build and check a portable Agent Room package. Nothing here publishes anything.

## Prerequisites

- Node.js 22 and npm on the build machine.
- A clean checkout of this repository.
- For installation: a Paseo 0.14 or later daemon with plugins enabled, and `paseo` on the command path. See `README.md`.

The package has no runtime `dependencies`. Paseo supplies `react`, `react-native`, `zod`, `@tanstack/react-query` and the public `@getpaseo/plugin` entry points, and compiles the TypeScript itself, so there is no build step and no manifest `build` command.

## Build the tarball

From the repository root:

```bash
npm ci --ignore-scripts             # only needed for typecheck and tests
npm run typecheck
npm test
npm pack --dry-run --ignore-scripts # review the file list
out=$(mktemp -d)
npm pack --ignore-scripts --pack-destination "$out"
shasum -a 256 "$out"/paseo-agent-room-*.tgz
```

`package.json` `files` is an explicit allowlist:

- `paseo-plugin.json`, `OVERVIEW.md`, `README.md`, `DISTRIBUTION.md`, `LICENSE`
- runtime entries `index.client.tsx` and `index.server.ts`
- `client/`, `server/`, `shared/`

npm adds `package.json` itself. Tests, tooling configuration, `package-lock.json` and local state are not packed.

## Check a clean extraction

Extract into a new, empty folder and inspect it there, without running anything from inside it:

```bash
room_extract=$(mktemp -d)
tar -xzf "$out"/paseo-agent-room-*.tgz -C "$room_extract"
find "$room_extract/package" -type f | sort
```

Confirm that:

- every relative import (`./` or `../`) in the `.ts` and `.tsx` files resolves to a file inside `package/`;
- the only bare imports are `react`, `react-native`, `zod`, `@tanstack/react-query`, the public `@getpaseo/plugin` entry points and `node:*`;
- `paseo-plugin.json` references no missing icon or media file;
- no `test/`, lockfile, `node_modules/` or local state is present.

## Install the extracted package

On the daemon machine, after inspecting the contents:

```bash
paseo plugin install /absolute/path/to/extract/package
paseo plugin ls
```

`paseo-agent-room` should show `running` with no error.

## Before publishing to npm or the plugin registry

- Remove `"private": true` from `package.json` (and use a scoped `name` if publishing under an npm scope).
- Registry listings read the manifest `description` and, for a visual plugin, expect at least one screenshot: add it to `media` in `paseo-plugin.json` and to `files`, or supply a public image URL.
- Re-test on the newest Paseo release before announcing support for it.
