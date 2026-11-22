# OpenPencil design engine

The Design artifact's `.fig` documents are opened, edited, rendered and migrated by the headless
engine of the [`tanntnny/open-pencil`](https://github.com/tanntnny/open-pencil) fork (`xingular`
branch), pinned at `58c20c5720f5063324f994af167705944ef0e4af`. The installable package is
[`xingular-open-pencil-headless-0.17.0-xingular.2.tgz`](xingular-open-pencil-headless-0.17.0-xingular.2.tgz),
the `@xingular/open-pencil-headless` dependency.

`src/artifacts/design/engine.ts` is its only user. It runs `worker.mjs` once per operation in a
child process: Node's permission model reading only the package's folder, an empty environment,
a heap cap and a time limit, with the worker's own lockdown of network and process modules for
scripts. The package's `README.md` describes the protocol.

## Rebuild

With Bun 1.4 and Node on `PATH`, a checkout of the fork at the pin whose packages are built
(`bun install --ignore-scripts`, then each package's `build`; `html-engine` takes the prebuilt
npm package of the same version, as its WebAssembly link needs more memory than a laptop has):

```bash
OPEN_PENCIL_SOURCE=/path/to/open-pencil bash vendor/open-pencil/build.sh
```

It builds `dist-headless/`, runs the fork's smoke test (every operation, and the lockdown), packs
it, checks the files and licences with `verify.mjs`, and replaces the tarball. Update the pin here
and in `build.sh` together.
