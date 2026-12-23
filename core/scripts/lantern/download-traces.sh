#!/bin/bash

# Downloads the latest golden lantern data from GitHub Releases.

set -e

VERSION="2026-10-21"

DIRNAME="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
LH_ROOT_PATH="$DIRNAME/../../.."
cd $LH_ROOT_PATH

if ! [[ -f lantern-data/version ]] || [[ "$VERSION" != "$(cat lantern-data/version)" ]]; then
  if ! [[ "$CI" ]]; then
    echo "Version out of date. About to delete ./lantern-data..."
    echo "Press Space to continue, Ctrl+C to exit"
    read -n 1 -r unused_variable
  fi
  echo "Deleting old lantern data."
  rm -rf lantern-data/
fi

if [[ -f lantern-data/site-index-plus-golden-expectations.json ]] && ! [[ "$FORCE" ]] && (! [[ "$FULL" ]] || [[ -f lantern-data/full ]]); then
  echo "Lantern data already detected, done."
  exit 0
fi

rm -rf lantern-data/
mkdir -p lantern-data/ && cd lantern-data

curl -f -L -o golden-lantern-traces.zip https://github.com/GoogleChrome/lighthouse/releases/download/lantern-test-data/golden-lantern-traces-$VERSION.zip

if [[ "$FULL" ]]; then
  unzip -q golden-lantern-traces.zip
  touch full
else
  # Only extract files read by run-on-all-assets.js and debug-url.js (~2.7 GB vs ~8.2 GB).
  unzip -q golden-lantern-traces.zip \
    'site-index-plus-golden-expectations.json' \
    '*-unthrottled-trace.json' \
    '*-unthrottled-devtoolsLog.json'
fi
rm golden-lantern-traces.zip
echo $VERSION > version
