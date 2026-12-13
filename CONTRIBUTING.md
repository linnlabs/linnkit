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

## Running tests

| Command | What it runs |
|---------|-------------|
| `npm run test:smoke` | Package shell smoke test — verifies exports and sub-entrypoints resolve correctly |
| `npm run test:smoke:dist` | Runtime import, browser-safe events seam and strict package-consumer declaration tests against built dist |
| `npm run test` | Full vitest suite |
| `npm run typecheck` | Check production sources, tests and fixtures under `src/` and `__tests__/`, and build scripts without emitting files |
| `npm run build` | Build dist (required before `test:smoke:dist`) |

Before opening a PR, run locally:

```bash
npm run typecheck && npm run build && npm run test
```

All three must pass.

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
