# DZR contribution rules

- PRs must originate from a branch in their target repository (checked by CI).
- Zwift event links must omit the literal `/eu` path segment. Remove only that
  segment; preserve everything else. Run `npm run check:zwift-links`. Only
  parser-test input lines may use `// zwift-link-check: allow-input`.
- After editing `packages/shared/`, run `npm run sync:shared` from the repo
  root and include the regenerated copies in the same commit. Run
  `npm run check:shared` before pushing to verify the copies are in sync.
