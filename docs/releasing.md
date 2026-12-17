### Release guide for maintainers

This doc is only relevant to core members.

## Release Policy

### Cadence

We aim to release major version bumps no more than once a year.

### Versioning

We follow [semver](https://semver.org/) versioning semantics (`vMajor.Minor.Patch`). Breaking changes will bump the major version. New features or bug fixes will bump the minor version. If a release contains no new features, then we'll only bump the patch version.

## Release Process

### Update various dependencies

In general, Lighthouse should be using the latest version of its critical dependencies. These are listed in the following script. It's ok to not be on the very latest, use your judgement.

```sh
bash core/scripts/upgrade-deps.sh
```

Follow the instructions printed to stdout re: testing in LR.

### On the scheduled release date

Before starting, you should announce to the LH eng channel that you are releasing,
and that no new PRs should be merged until you are done.

### Lightrider

Before starting a release, trigger a manual roll of `origin/main` to google3 via the internal roller and validate Lightrider tests continue to pass (or at least fail in expected ways).

For more, see the internal README for the Lighthouse roller: go/lighthouse-roll-builder

### Open the PR

Now that the integrations are confirmed to work, go back to `lighthouse` folder, branch off `origin/main`, and prepare the version bump commit (replacing `x.x.x` with the desired version):

```sh
git fetch origin main
git checkout -b bump_x.x.x origin/main
yarn install
yarn build-report
node core/scripts/release/bump-versions.js x.x.x
yarn update:sample-json
yarn changelog
node core/scripts/print-contributors.js v<prev> HEAD
```

1. Edit `changelog.md` (set the target Chrome milestone, add new contributors, and fill in `## Notable Changes`)
1. Commit with message `vx.x.x` and open a PR with title `vx.x.x`
1. Hold until approved and merged

### Cut the release

After the PR merges, tag the merge commit on `main` and push the tag:

```sh
git checkout main
git pull --ff-only origin main
git tag -a vx.x.x -m vx.x.x
git push origin vx.x.x

# Publishing to npm and creating the GitHub Release happen automatically in GitHub CI
# on tag push — see .github/workflows/publish.yml.
# No need to wait before doing the next step.

# Publish viewer and treemap.
yarn deploy-viewer
yarn deploy-treemap
```

### Extensions

The extensions rarely change. Run `git log clients/extension` to see the latest changes,
and re-publish them to the Chrome and Firefox extension stores if necessary.

To test:

- run `yarn build-extension`
- go to chrome://extensions/
- click "load packed", select `dist/extension-chrome-package`
- manually test it

To publish:

```sh
# Publish the extensions (if it changed).
open https://chrome.google.com/webstore/developer/edit/blipmdconlkpinefehnmjammfjpmpbjk
cd dist/extension-package/
echo "Upload the package zip to CWS dev dashboard..."
# Be in lighthouse-extension-owners group
# Open <https://chrome.google.com/webstore/developer/dashboard>
# Click _Edit_ on lighthouse
# _Upload Updated Package_
# Select `lighthouse-X.X.X.X.zip`
# _Publish_ at the bottom

# For Firefox: https://addons.mozilla.org/en-US/developers/addon/google-lighthouse/versions/submit/
```

### Chromium CL

```sh
git checkout vx.x.x # Checkout the specific version.
yarn devtools ~/src/devtools/devtools-frontend

cd ~/src/devtools/devtools-frontend
git new-branch rls
git commit -am "[Lighthouse] Roll Lighthouse x.x.x"
git cl upload -b 40543651
```

### Lightrider

Pushing the `vx.x.x` tag automatically triggers a google3 roll CL via the internal roller (or can be triggered manually). See go/lighthouse-roll-builder for details.

### Done

Yay!
