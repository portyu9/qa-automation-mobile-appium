# Patched parser compatibility

The committed npm graph uses genuine registry releases `domutils 4.1.2` and `parse5 8.1.1`. The lockfile retains their registry URLs and integrity hashes. No advisory is suppressed, no package version is fabricated, and no vulnerable DOM algorithm is copied or retained.

Cheerio 1.2.0 and its selector stack still consume six deprecated predicates that domutils 4 removed from its public entrypoint. `scripts/prepare-parser-compat.mjs` restores only those re-exports from the installed domhandler package. The patched upstream querying and feed algorithms remain unchanged.

## Installation and execution

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run dependencies:prepare
npm run quality
```

Preparation is an explicit repository-owned operation, not a third-party install lifecycle script. `build` and `test:dependencies` also perform it automatically; device smoke runs build first. After any clean install, run preparation before invoking WebdriverIO/Cheerio directly outside these commands.

Preparation checks every locked domutils instance, the selected patched stable version, canonical npm registry identity, regular checkout-local files, installed entrypoints, and the exact upstream export-only surface before writing anything. It is idempotent and refuses unknown layouts, symlink substitutions, unpatched versions, or unexpected source. It neither regenerates the lock nor changes scanner policy.

## Regression and retirement contract

Tests exercise the actual WebdriverIO-resolved Cheerio stack: selectors, cloning, traversal, removal, XML mode, serialization, low-surrogate handling, nested feeds, and deep DOM queries. Adversarial preparation tests preserve fail-closed behavior. The full normal quality and security gates remain required.

Remove this adapter only when the upstream consumer graph natively supports the patched domutils API. Qualify that change with the same consumer and vulnerability regressions; do not simply delete the preparation call or relax its source checks.
