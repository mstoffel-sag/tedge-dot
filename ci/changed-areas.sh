#!/usr/bin/env bash
# Decide which of CI's expensive, narrowly scoped jobs a pull request needs, from the paths it
# changes (one per line on stdin). Prints `<area>=true|false` lines for $GITHUB_OUTPUT.
#
#   c        C build & conformance, C sanitizers: the C tree, and everything the C build is
#            checked against (the Rust build for describe/PKI parity and the conformance
#            harness, the shared connector stacks and configs, the contract vectors)
#   e2e_c    e2e suites against the C connector: the C tree and the stacks it runs in, but not
#            the Rust implementation, which those suites do not exercise
#   fuzz     fuzz smoke: the crates with fuzz targets it runs
#   interop  OPC UA interop: both OPC UA implementations and the interop stack
#
# Changes to CI itself (this script, ci/, the justfile, ci.yaml) select every area, and so does
# `--all` (pushes to main, manual runs) and an empty list, which is never a real pull request.
# When unsure, a path belongs in an area: a skipped job is the failure mode to avoid.
set -euo pipefail

areas=(c e2e_c fuzz interop)

all() { for a in "${areas[@]}"; do echo "$a=true"; done; }

if [ "${1:-}" = --all ]; then all; exit 0; fi

changed=$(cat)
if [ -z "$changed" ]; then all; exit 0; fi

ci='^(ci/|justfile$|\.github/workflows/ci\.yaml$)'
# A function, not an associative array: macOS still ships bash 3.2.
pattern() {
    case "$1" in
        c)       echo "$ci|^impl/c/|^impl/rust/|^connectors/|^flows/|^doc/contract/|^demo/|^packaging/config/" ;;
        e2e_c)   echo "$ci|^impl/c/|^impl/rust/crates/sdk/conformance/|^connectors/|^flows/|^doc/contract/" ;;
        fuzz)    echo "$ci|^impl/rust/crates/(sdk|connector-snmp|connector-aveva-pi)/|^impl/rust/Cargo\.(toml|lock)$|^impl/rust/vendor/" ;;
        interop) echo "$ci|^impl/c/|^impl/rust/crates/(sdk|connector-opcua)/|^impl/rust/Cargo\.(toml|lock)$|^impl/rust/vendor/|^connectors/(_shared|opcua)/" ;;
    esac
}

for a in "${areas[@]}"; do
    if grep -qE "$(pattern "$a")" <<< "$changed"; then echo "$a=true"; else echo "$a=false"; fi
done
