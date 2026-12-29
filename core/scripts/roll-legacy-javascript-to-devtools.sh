#!/usr/bin/env bash

##
# @license Copyright 2026 Google LLC
# SPDX-License-Identifier: Apache-2.0
##

# Rolls core/lib/legacy-javascript into DevTools Frontend.
#
# usage:
#   bash core/scripts/roll-legacy-javascript-to-devtools.sh [path/to/devtools-frontend]

set -euo pipefail

check="\033[96m ✓\033[39m"

dt_dir="${1:-$HOME/src/devtools/devtools-frontend}"

if [[ ! -d "$dt_dir" || ! -a "$dt_dir/front_end/OWNERS" ]]; then
  echo -e "\033[31m✖ Error!\033[39m"
  echo "This script requires a devtools frontend folder. We didn't find one here:"
  echo "    $dt_dir"
  exit 1
fi

fe_legacy_js_dir="$dt_dir/front_end/third_party/legacy-javascript"
mkdir -p "$fe_legacy_js_dir/lib"

yarn build-legacy-javascript

rsync -rlpvhc dist/legacy-javascript/legacy-javascript.js "$fe_legacy_js_dir/lib/legacy-javascript.js"
echo -e "$check legacy-javascript copied."

PKG_VERSION=$(node -e "console.log(require('./package.json').version)")
REVISION=$(git rev-parse HEAD)
cat <<EOF > "$fe_legacy_js_dir/README.chromium"
Name: legacy-javascript
Short Name: legacy-javascript
URL: https://github.com/GoogleChrome/lighthouse/tree/main/core/lib/legacy-javascript
Version: $PKG_VERSION
Revision: $REVISION
Update Mechanism: Manual
License: Apache-2.0
License File: LICENSE
Security Critical: no
Shipped: yes

Description:
Identify legacy polyfills and code transforms.

Built from Lighthouse via \`core/scripts/roll-legacy-javascript-to-devtools.sh\`.
EOF
echo -e "$check legacy-javascript README.chromium updated."
