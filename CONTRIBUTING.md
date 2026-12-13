# Contributing to linnkit

Thank you for your interest in contributing to linnkit.

linnkit is an open-source project licensed under MIT. Contributions of all kinds are welcome — bug reports, documentation improvements, and code changes.

---

## Development setup

**Requirements**

- Node.js `24` for development and release builds (runtime bundles still target Node.js 20)
- npm `>=9`

**Getting started**

```bash
# Clone the repo (or your fork)
git clone https://github.com/linnlabs/linnkit.git
cd linnkit

# Install dependencies
npm ci --no-audit --no-fund

# Verify the setup
npm run test:smoke
```

---

## Pre-release checklist

Use Node.js 24 and the dependencies from `package-lock.json`. Run all seven checks
in [CI order](.github/workflows/ci.yml) before tagging a release. Build before
running tests so the suite exercises the current `dist/`.

| Command | What to verify |
|---------|----------------|
| `npm run typecheck` | Strict TypeScript checks pass for production sources, tests and fixtures under `src/` and `__tests__/`, and build scripts. |
| `npm run check:docs` | Local Markdown links resolve to files and headings inside the repository. |
| `npm run build` | The ESM and CommonJS bundles and their TypeScript declarations build successfully. |
| `npm test` | The full Vitest suite passes, including public export and Host boundary checks. |
| `npm run test:smoke` | The package manifest, exports and declared dependencies match the source. |
| `npm run test:smoke:dist` | Runtime imports, the browser-safe events entry and strict consumer type checks pass against `dist/`. |
| `npm pack --dry-run` | Review the version and file list for the package that would ship. |

This repository has no `npm run lint` script. Type checking, Markdown link checks
and focused tests cover the checks above. Code style is reviewed separately under
[Code style](#code-style).

The [release workflow](.github/workflows/release.yml) repeats the build, type,
test and packaging checks. The Markdown link check runs in CI. The `prepublishOnly`
hook runs a clean build and both smoke suites, so it covers only part of this list.

### Declaration build and release boundary

`build/packageEntries.ts` owns the entry map used by both JavaScript and declaration builds.
tsup only builds JavaScript; `build/declarations.ts` uses the pinned `rollup-plugin-dts`
with `preserveModules` to keep one declaration module graph. Do not merge declarations
back into shared chunks: cross-chunk namespace re-exports can lose type members, while
independently bundling each entry can duplicate class and branded-type identities.
Do not repair generated declarations with text replacements or consumer-side assertions.

`__tests__/fixtures/package-consumer/tsconfig.json` deliberately does not inherit source
aliases. It resolves the package's public `exports` to `dist`, checks every public entry
with `skipLibCheck: false`, and exercises nested namespaces, class identity, generic
child-run contracts and invalid Host input in Bundler and NodeNext modes. Source-only
typechecks and JavaScript import tests cannot replace this release gate.

Commit `package-lock.json` with build dependency changes; CI and release use `npm ci`.
After verification, a version-matching `v*` tag triggers the existing npm Trusted
Publishing workflow. Fixes that restore existing declarations without adding exports
or changing contracts use a patch version; new public contracts still require a minor.

---

## Opening a pull request

**Checklist before marking PR ready for review**

- [ ] `npm run typecheck` passes
- [ ] `npm run build` succeeds
- [ ] `npm run test` passes (all suites green)
- [ ] `npm run check:docs` passes: repository links in Markdown stay inside the repository and point at existing files and headings. `docs/integration` ships in the npm package while `src/` does not, so integration guides link to source code with absolute GitHub URLs
- [ ] New public exports are documented in the relevant `docs/integration/` guide
- [ ] If you modified a public sub-entrypoint, check the snapshot test in `src/runtime-kernel/__tests__/__snapshots__/` and `src/testkit/__tests__/__snapshots__/` — update snapshots intentionally, not blindly

**Scope guidance**

- linnkit is intentionally thin — it does not include built-in LLM providers, RAG, memory systems, or UI. Please don't open PRs adding these.
- Bug fixes and protocol-level improvements are always welcome.
- Larger features or API surface changes: open an issue first to discuss design intent.

### Host-neutral source and fixtures

Framework changes must express a reusable runtime, context or port invariant. Product
document formats, layout rules, named agents, tool implementations and scientific-data
checks belong to the consuming Host or its plugins, including their regression fixtures.
Reduce a product-discovered failure to a neutral tool, opaque payload or injected fence
before adding its regression here. Do not add product message types or compatibility
branches to the framework; breaking contract cleanup requires a minor release and an
explicit Host migration note.

`src/__tests__/no-host-leakage.test.ts` scans this standalone repository's source, build
entrypoints and test fixtures. Missing or empty targets fail; the rejection vocabulary
is confined to the guard itself, and legacy-input rejection tests do not authorize
legacy production contracts. Run it with `npx vitest run src/__tests__/no-host-leakage.test.ts`.
This literal guard supplements semantic code review; it cannot prove every business
boundary by itself. Hosts consume a published package version, never a sibling checkout.

---

## Commit message convention

linnkit uses [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <short summary>

[optional body]

[optional footer]
```

Common types: `feat` / `fix` / `refactor` / `test` / `docs` / `chore`

Examples:

```
feat(ports): add TokenizerPort interface
fix(context-manager): correct fence lifetime pruning on multi-turn runs
docs(integration): simplify agent-registration-guide examples
```

---

## Code style

- TypeScript strict mode. No `any` casts — read the type definition before casting.
- Comments in code should explain *why*, not *what*. No redundant comments like `// increment counter`.
- New files: `.ts`. High cohesion, low coupling.
- No defensive or patch-style fixes. Trace bugs to their root cause.

---

## No CLA required

linnkit is MIT-licensed. No Contributor License Agreement is required. By submitting a pull request, you agree that your contribution will be licensed under MIT.

---

## Questions?

Open a [GitHub Discussion](https://github.com/linnlabs/linnkit/discussions) for questions about usage or design. Use [GitHub Issues](https://github.com/linnlabs/linnkit/issues) for bug reports and feature requests.
