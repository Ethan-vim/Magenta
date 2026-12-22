# Rules
These rules apply to every change.

## PRs
### Requirements
- All tests must pass (Include if tests pass in PR description): `npm test` and `npm run test:e2e`
- Proper naming convention
### Naming Conventions
Use naming conventions like:
- docs
- feat
- fix
- hotfix
- chore
use google to find out what these names mean. 
Branch names could be like:
- category/description
- category-description

Naming conventions will also be used for <strong>commits</strong>

## Releases
1. Raise the version with `npm version 0.2.0 --no-git-tag-version` and merge that to `main`.
2. On GitHub, open **Actions > Release > Run workflow** on `main`. It runs the unit tests on a Mac and on Windows, builds both installers and puts them in a draft release.
3. Try both installers, then publish the draft from the Releases page.
