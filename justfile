# Build / package recipes for tedge-dot.
#
# Both implementations live under impl/: the Rust workspace in impl/rust/ and the C one in
# impl/c/. Recipes always run from the repository root (where the shared connectors/,
# cloud/, flows/, demo/ and packaging/ trees live), so cargo is pointed at the workspace
# with --manifest-path rather than by changing directory.

set dotenv-load := true

# Default cross-compilation target and matching package architecture.
TARGET := "aarch64-unknown-linux-musl"
PKG_ARCH := "arm64"
VERSION := `awk -F '"' '/^version = /{print $2; exit}' impl/rust/Cargo.toml`

# Points cargo at the Rust workspace without leaving the repository root.
MANIFEST := "--manifest-path impl/rust/Cargo.toml"

# Prebuilt base of the e2e flows runner (`just flows-base`, .github/workflows/flows-base.yaml).
FLOWS_BASE_IMAGE := "ghcr.io/thin-edge/tedge-dot/flows-base"

# --- implementation capabilities ------------------------------------------------------------
#
# The Rust and C implementations run the SAME system tests, which is how parity is proven.
# Where one of them genuinely cannot support a feature, the test that covers it is tagged
# `requires:<capability>` and is SKIPPED for that implementation -- reported as a skip, with a
# reason, rather than quietly dropped or (worse) passing for the wrong reason.
#
# Every capability name a `requires:<capability>` tag may use. Declaring the vocabulary in one
# place is what turns a mistyped tag into an error instead of a test that quietly runs against
# a build that cannot pass it (see `just check-capability-tags`).
KNOWN_CAPABILITIES := "subscribe canbus-fd profibus-serial snmpv3-sha2 opcua-basic128rsa15 opcua-structures"

# This list is the single source of truth for what the C build still lacks. Keep it in sync
# with the parity table in impl/c/README.md. Adding a capability here is a deliberate act:
# prefer implementing the feature.
#
# NOTE: a capability listed here only becomes ENFORCED once a test is tagged with it;
# `just check-capability-tags` reports the ones that are still inert.
C_MISSING_CAPABILITIES := "canbus-fd profibus-serial snmpv3-sha2 opcua-basic128rsa15"

# Create/refresh the single Python virtualenv used by every system test (and by the editor,
# see .vscode/settings.json).
venv:
    #!/usr/bin/env bash
    set -euo pipefail
    # A .venv copied from another checkout keeps that checkout's path in its scripts, so its
    # `pip` would install into the OTHER project. Recreate unless this venv was made here.
    if [ -d .venv ] && ! grep -q "venv $PWD/.venv\$" .venv/pyvenv.cfg 2>/dev/null; then
        echo "recreating ./.venv (it was not created for this checkout)" >&2
        rm -rf .venv
    fi
    [ -d .venv ] || python3 -m venv .venv
    # Always go through `python -m pip`: immune to a stale shebang in .venv/bin/pip.
    ./.venv/bin/python -m pip install -q --upgrade pip
    ./.venv/bin/python -m pip install -q -r requirements-test.txt
    # Fail loudly if anything landed outside this venv.
    ./.venv/bin/python - <<'EOF'
    import pathlib, sys, DeviceLibrary, robot
    here = pathlib.Path(".venv").resolve()
    for mod in (DeviceLibrary, robot):
        path = pathlib.Path(mod.__file__).resolve()
        if here not in path.parents:
            sys.exit(f"{mod.__name__} resolved outside ./.venv: {path}")
    print("venv ready: ./.venv (robot, DeviceLibrary, robotframework-c8y)")
    EOF

# Run the Rust unit + integration tests
test *args="":
    cargo test {{MANIFEST}} --workspace {{args}}

# Lint
lint:
    cargo clippy {{MANIFEST}} --workspace --all-targets -- -D warnings
    ./ci/check-release-features.sh

# Run the SDK property-based tests only (proptest; part of `just test` too).
test-properties:
    cargo test {{MANIFEST}} -p tedge-dot-sdk --test properties

# Run the OT connector conformance suite (layers 1-3; built-in broker + simulator, no
# hardware). Usage: just conformance modbus [extra ot-conformance flags]
conformance protocol="modbus" *args="":
    #!/usr/bin/env bash
    set -euo pipefail
    cargo run {{MANIFEST}} -p ot-conformance -- check --spec connectors/{{protocol}}/conformance.toml {{args}}
    # Protocols with secured channels have a second manifest (a secured simulator).
    if [ -f connectors/{{protocol}}/conformance-secure.toml ]; then
        cargo run {{MANIFEST}} -p ot-conformance -- check --spec connectors/{{protocol}}/conformance-secure.toml {{args}}
    fi

# The same conformance suite against the C build (impl/c/), launched as an external connector
# through the `[harness] command` of connectors/<proto>/conformance-c.toml. Build the C binary
# first: cmake -S impl/c -B impl/c/build && cmake --build impl/c/build
# Usage: just conformance-c modbus
conformance-c protocol="modbus" *args="":
    #!/usr/bin/env bash
    set -euo pipefail
    cargo run {{MANIFEST}} -p ot-conformance -- check --spec connectors/{{protocol}}/conformance-c.toml {{args}}
    if [ -f connectors/{{protocol}}/conformance-secure-c.toml ]; then
        cargo run {{MANIFEST}} -p ot-conformance -- check --spec connectors/{{protocol}}/conformance-secure-c.toml {{args}}
    fi

# Compile-check the Linux-only code paths (SocketCAN connectors are cfg-gated and silently
# skipped by a macOS `cargo build`). profibus is excluded: its serial dependency has a native
# build script that needs Linux headers — it is covered by the Docker e2e build instead.
check-linux target=TARGET:
    cargo check {{MANIFEST}} -p connector-canbus -p connector-canopen --target {{target}}

# Fuzz one SDK target (decode_primitive, config_toml, transform, sample_envelope, value_map).
# Requires: rustup nightly + `cargo install cargo-fuzz`.
# Usage: just fuzz decode_primitive 60
fuzz target="decode_primitive" seconds="60":
    cd impl/rust/crates/sdk && cargo +nightly fuzz run {{target}} -- -max_total_time={{seconds}}

# Fuzz every SDK target briefly, plus the OPC UA structure walker and the AVEVA PI value
# decoder (CI smoke; ~4 min total).
fuzz-all seconds="30":
    cd impl/rust/crates/sdk && for t in decode_primitive config_toml transform sample_envelope value_map; do \
        cargo +nightly fuzz run $t -- -max_total_time={{seconds}} || exit 1; done
    cd impl/rust/crates/connector-opcua && cargo +nightly fuzz run structure_walk -- -max_total_time={{seconds}}
    cd impl/rust/crates/connector-aveva-pi && cargo +nightly fuzz run aveva_pi_value -- -max_total_time={{seconds}}

# Fuzz the C OPC UA structure walker (impl/c/connectors/opcua/structure.c) with libFuzzer, the
# counterpart of the Rust `structure_walk` target. Needs clang with libFuzzer (Linux; Apple's
# clang has none). Without it, ctest runs the same target as a deterministic driver.
fuzz-c-opcua-struct seconds="60":
    cmake -S impl/c -B impl/c/build-fuzz -DCMAKE_C_COMPILER=clang -DTDOT_FUZZ=ON \
        -DTDOT_MODBUS=OFF -DTDOT_SNMP=OFF -DTDOT_PROFIBUS=OFF -DTDOT_AVEVA_PI=OFF
    cmake --build impl/c/build-fuzz --target tedge-dot-fuzz-opcua-struct
    mkdir -p impl/c/build-fuzz/corpus-opcua-struct
    impl/c/build-fuzz/tedge-dot-fuzz-opcua-struct impl/c/build-fuzz/corpus-opcua-struct \
        -max_total_time={{seconds}}

# Cross-check the `requires:<capability>` test tags against the declared capability lists.
check-capability-tags:
    ./connectors/_shared/check-capability-tags.sh

# Cross-check that both packages install the same files: .goreleaser.yaml (tedge-dot-rs) and
# impl/c/packaging/nfpm.yaml (tedge-dot-c) are meant to be interchangeable, and nothing else
# enforces it.
check-manifest-parity:
    ./packaging/check-manifest-parity.sh

# Check that the versions release-please stamps (version.txt, Cargo.toml/Cargo.lock,
# CMakeLists.txt) agree with its manifest, and that its Cargo.lock filter covers every crate.
check-release-versions:
    ./ci/check-release-versions.sh

# Check that every third-party image the Dockerfiles and compose stacks use is listed in
# .github/mirror-images.txt (CI pulls them from the GHCR mirror), and none bypasses BASE_REGISTRY.
check-mirrored-images:
    ./ci/check-mirrored-images.sh

# The AVEVA PI simulator's unit tests and the migration script's tests (no Docker). Uses
# ./.venv (`just venv`), or $PYTHON with connectors/aveva-pi/sim/requirements-test.txt.
test-aveva-pi-python *args="":
    ${PYTHON:-./.venv/bin/python} -m pytest -q -c connectors/aveva-pi/sim/pytest.ini \
        --rootdir connectors/aveva-pi connectors/aveva-pi/sim connectors/aveva-pi/tools {{args}}

# The AVEVA PI C module's unit tests under AddressSanitizer + UndefinedBehaviorSanitizer, then
# ThreadSanitizer (the Channels worker thread and its ring). Builds into impl/c/build-asan and
# impl/c/build-tsan; only the aveva-pi modules are on, so curl and mbedTLS are the only fetches.
c-sanitize-aveva-pi:
    #!/usr/bin/env bash
    set -euo pipefail
    off="-DTDOT_MODBUS=OFF -DTDOT_OPCUA=OFF -DTDOT_PROFIBUS=OFF -DTDOT_SNMP=OFF -DTDOT_CANBUS=OFF -DTDOT_CANOPEN=OFF"
    for san in "address,undefined" thread; do
        dir=impl/c/build-${san%%,*}
        dir=${dir/address/asan}; dir=${dir/thread/tsan}
        cmake -B "$dir" -S impl/c -G Ninja -DCMAKE_BUILD_TYPE=Debug $off \
            -DCMAKE_C_FLAGS="-fsanitize=$san -fno-omit-frame-pointer -fno-sanitize-recover=undefined" \
            -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=$san"
        cmake --build "$dir"
        ASAN_OPTIONS=abort_on_error=1 TSAN_OPTIONS=halt_on_error=1 \
            ctest --test-dir "$dir" --output-on-failure -R aveva-pi
    done

# Validate the thin-edge flows offline with `tedge flows test` (no broker/device/cloud).
test-flows:
    ./flows/test-flows.sh

# Test the c8y_ScanAddressSpace script offline (fake opcua-scan and curl; needs jq and gzip).
test-scan-operation:
    ./operations/tests/test_scan_address_space.sh

# --- All-in-one demo ---------------------------------------------------------
# Start every OT simulator (modbus, opcua, canbus, canopen, profibus) from one
# compose file. Pairs with the connectors installed from the tedge-dot package
# and run by the single tedge-dot.service. See demo/README.md.

# Bring up all simulators (build + start).
demo-sims-up:
    docker compose -f demo/docker-compose.yaml up -d --build
    @echo "All OT simulators are up. Install the tedge-dot package and start tedge-dot.service to run the connectors."

# Tear down all simulators.
demo-sims-down:
    docker compose -f demo/docker-compose.yaml down -v

# Show simulator status / logs.
demo-sims-status:
    docker compose -f demo/docker-compose.yaml ps

demo-sims-logs *args="":
    docker compose -f demo/docker-compose.yaml logs -f {{args}}

# --- Local exploration -------------------------------------------------------
# Spin up a single simulator and poke it with the CLI (no MQTT broker / cloud).
# See demo/README.md and connectors/README.md for the full quickstart.

# Start the protocol simulator in Docker (pairs with demo/config/<proto>.toml), pinning the
# host port the demo configs expect — the e2e stacks leave it ephemeral so they stay
# parallel-safe. Usage: just sim modbus   just sim opcua
sim proto:
    #!/usr/bin/env bash
    set -euo pipefail
    export $(just _sim-port {{proto}})
    # Same pre-pull (mirror, fallback, backoff) the e2e suites use: a bare `compose up` here
    # fails the whole CI job when a registry throttles the shared runner egress.
    just _pull-stack-images connectors/{{proto}}/docker-compose.yaml
    docker compose -p tedge-dot-sim-{{proto}} -f connectors/{{proto}}/docker-compose.yaml up -d --build --wait simulator
    echo "{{proto}} simulator ready — see demo/config/{{proto}}.toml for usage"

# Stop the protocol simulator container.
sim-down proto:
    #!/usr/bin/env bash
    set -euo pipefail
    export $(just _sim-port {{proto}})
    # `down`, not `rm simulator`: the project holds only the simulator and the services it
    # depends on (snmp's `simulator` brings its polled `agent` up with it).
    docker compose -p tedge-dot-sim-{{proto}} -f connectors/{{proto}}/docker-compose.yaml down -v

# The fixed simulator host port a protocol's demo config expects (empty = protocol has none).
_sim-port proto:
    #!/usr/bin/env bash
    case "{{proto}}" in
        modbus)   echo "MODBUS_SIM_PORT=5020" ;;
        opcua)    echo "OPCUA_SIM_PORT=4840" ;;
        profibus) echo "PROFIBUS_SIM_PORT=9200" ;;
        snmp)     echo "SNMP_SIM_PORT=1161" ;;
        *)        echo "UNUSED_SIM_PORT=" ;;
    esac

# Run the MQTT end-to-end suite for a protocol. The Robot suite starts and stops the stack
# itself (DeviceLibrary, see connectors/_shared/stack.resource) — no `docker compose up` first,
# and every run gets its own randomly named compose project.
# Usage: just test-e2e modbus   just test-e2e opcua
test-e2e proto *args="":
    just _e2e {{proto}} rust "{{args}}"

# Same suite, same stack, but the connector is the C implementation (impl/c/): the Rust and
# C connectors are maintained to the same contract, so they get the same e2e coverage.
# Usage: just test-e2e-c modbus
test-e2e-c proto *args="":
    just _e2e {{proto}} c "{{args}}"

# The OPC UA interop suite: the same connector against the OPC Foundation UA-.NETStandard
# reference server (connectors/opcua/interop/). It is kept out of `just test-e2e` because it
# runs five .NET servers; run it explicitly.
# Usage: just test-interop opcua
test-interop proto="opcua" *args="":
    just _interop {{proto}} rust "{{args}}"

# The same interop suite against the C implementation.
# Usage: just test-interop-c opcua
test-interop-c proto="opcua" *args="":
    just _interop {{proto}} c "{{args}}"

# Shared body of test-interop / test-interop-c, mirroring _e2e.
_interop proto impl args:
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{impl}}" in
        rust) outdir=connectors/{{proto}}/interop/output ;;
        c)    outdir=connectors/{{proto}}/interop/output-c
              export CONNECTOR_DOCKERFILE=connectors/_shared/Dockerfile.connector-c ;;
        # Without this the stack would fall through to the Rust Dockerfile and report a
        # fully green run as coverage of the OTHER implementation.
        *)    echo "unknown implementation '{{impl}}' (expected rust or c)" >&2; exit 1 ;;
    esac
    export IMPL={{impl}}
    compose=connectors/{{proto}}/interop/docker-compose.yaml
    [ -f "$compose" ] || { echo "no interop stack for {{proto}} ($compose)" >&2; exit 1; }
    caps=$(just _missing-capabilities {{impl}})
    skips=()
    while read -r cap; do
        [ -n "$cap" ] && skips+=(--skip "requires:$cap")
    done <<< "$caps"
    just venv
    just _pull-stack-images "$compose"
    just _prebuild-stack-images "$compose"
    ./.venv/bin/python -m robot \
        --outputdir "$outdir" --variable IMPL:{{impl}} "${skips[@]+"${skips[@]}"}" {{args}} \
        connectors/{{proto}}/interop/tests/

# Capabilities the named implementation does NOT provide, one per line, so the suite runners
# can turn them into `robot --skip requires:<capability>` arguments. An unknown implementation
# is an error rather than an empty list: a typo must not silently run every test.
_missing-capabilities impl:
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{impl}}" in
        rust) : ;;
        c)    for cap in {{C_MISSING_CAPABILITIES}}; do echo "$cap"; done ;;
        *)    echo "unknown implementation '{{impl}}' (expected rust or c)" >&2; exit 1 ;;
    esac

# Shared body of test-e2e / test-e2e-c. `impl` is "rust" (the stack's own Dockerfile.connector)
# or "c" (connectors/_shared/Dockerfile.connector-c, selected via CONNECTOR_DOCKERFILE).
_e2e proto impl args:
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{impl}}" in
        rust) outdir=connectors/{{proto}}/output ;;
        c)    outdir=connectors/{{proto}}/output-c
              export CONNECTOR_DOCKERFILE=connectors/_shared/Dockerfile.connector-c ;;
        # Without this the stack would fall through to the Rust Dockerfile and report a
        # fully green run as coverage of the OTHER implementation.
        *)    echo "unknown implementation '{{impl}}' (expected rust or c)" >&2; exit 1 ;;
    esac
    export IMPL={{impl}}
    # Tests covering a capability this implementation lacks are skipped, not dropped: they
    # show up in the report as skips so the parity gap stays visible.
    #
    # Assign first, THEN loop: a `while read < <(cmd)` swallows cmd's exit status entirely --
    # neither `set -e` nor `pipefail` sees it -- so a failing lookup would silently produce an
    # empty skip list instead of stopping the run.
    caps=$(just _missing-capabilities {{impl}})
    skips=()
    while read -r cap; do
        [ -n "$cap" ] && skips+=(--skip "requires:$cap")
    done <<< "$caps"
    just venv
    just flows-base
    just _pull-stack-images connectors/{{proto}}/docker-compose.yaml
    just _prebuild-stack-images connectors/{{proto}}/docker-compose.yaml
    ./.venv/bin/python -m robot \
        --outputdir "$outdir" --variable IMPL:{{impl}} "${skips[@]+"${skips[@]}"}" {{args}} \
        connectors/{{proto}}/tests/

# The e2e flows runner's base image (connectors/_shared/Dockerfile.flows-base: Debian and
# thin-edge.io from the `main` channel), which Dockerfile.flows builds FROM. It is published to GHCR, tagged with the git blob hash of its
# Dockerfile, by .github/workflows/flows-base.yaml. Order: a local copy of that tag, a pull of
# it, and only then a local build -- the one path that needs apt and thin-edge.io's repository,
# taken when the Dockerfile changed in this branch or GHCR is unreachable. See issue #158.
# Make the flows runner's base image available as tedge-dot-flows-base:local (pull, else build).
flows-base:
    #!/usr/bin/env bash
    set -uo pipefail
    file=connectors/_shared/Dockerfile.flows-base
    tag=$(git hash-object "$file" | cut -c1-12)
    local_tag=tedge-dot-flows-base:$tag
    remote={{FLOWS_BASE_IMAGE}}:$tag
    if ! docker image inspect "$local_tag" >/dev/null 2>&1; then
        pulled=
        for attempt in 1 2 3; do
            if docker pull -q "$remote" >/dev/null 2>&1; then pulled=1; break; fi
            sleep $((attempt * 5))
        done
        if [ -n "$pulled" ]; then
            docker tag "$remote" "$local_tag"
            echo "pulled flows base $remote"
        else
            echo "flows base $remote not available; building $file locally" >&2
            docker build -q --build-arg BASE_REGISTRY="${BASE_REGISTRY:-public.ecr.aws/docker/library}" \
                -t "$local_tag" - < "$file" >/dev/null || exit 1
        fi
    fi
    docker tag "$local_tag" tedge-dot-flows-base:local

# Pull the stack's registry images -- runtime `image:`s and the `FROM` images of everything it
# builds -- once, before any suite starts, so no suite or build touches a registry for them.
#
# Third-party images resolve under BASE_REGISTRY: CI points it at this repository's GHCR mirror
# (.github/mirror-images.txt), because ECR Public's and Docker Hub's anonymous quotas are per
# egress IP, shared with every other Actions user, and regularly answered whole CI runs with
# `429 toomanyrequests: Data limit exceeded`. A pull falls back mirror -> ECR Public -> Docker Hub
# and is tagged as the reference the stack asked for. Best effort: see ci/pull-stack-images.py.
_pull-stack-images compose_file:
    python3 -I ci/pull-stack-images.py {{compose_file}}

# Build the stack's own images once, under a fixed project, before any suite starts.
#
# A stack where several services share one image (the SNMP one runs ten services on two
# simulator images) must not let the per-suite project build them: compose builds services in
# parallel, so two builds writing one tag fail with `image ... already exists`, while giving
# each service its own tag instead makes BuildKit dedupe the identical builds and leave some
# per-project tags untagged, so creation fails with `No such image`. Building here — once,
# outside the randomly named project — means every referenced tag exists before a container is
# created. Best effort: a failure is left to compose to report in context.
_prebuild-stack-images compose_file:
    #!/usr/bin/env bash
    set -uo pipefail
    if docker compose -p tedge-dot-prebuild -f {{compose_file}} build >/dev/null 2>&1; then
        echo "pre-built the stack's images"
    else
        echo "warning: could not pre-build the stack's images; letting compose try" >&2
    fi

# Bring a stack up manually for inspection, with the host ports pinned (the test stacks use
# ephemeral ones). Tear it down with `just e2e-down <proto> [impl]`.
# Usage: just e2e-up modbus [c]
e2e-up proto impl="rust":
    #!/usr/bin/env bash
    set -euo pipefail
    # Same guard as the suites: an unrecognised impl would otherwise export IMPL=<typo>,
    # leave CONNECTOR_DOCKERFILE unset, and quietly bring up the RUST connector under a
    # tedge-dot-<typo>-<proto>-connector image tag.
    just _missing-capabilities {{impl}} >/dev/null
    export IMPL={{impl}} BROKER_PORT=1884
    export $(just _sim-port {{proto}})
    [ "{{impl}}" = "c" ] && export CONNECTOR_DOCKERFILE=connectors/_shared/Dockerfile.connector-c || true
    just flows-base
    docker compose -p tedge-dot-{{proto}}-manual -f connectors/{{proto}}/docker-compose.yaml up -d --build --wait
    echo "stack up: broker on localhost:1884 (canbus/canopen: see the compose file)"

# Tear down a manually started stack.
e2e-down proto impl="rust":
    #!/usr/bin/env bash
    set -euo pipefail
    export IMPL={{impl}}
    docker compose -p tedge-dot-{{proto}}-manual -f connectors/{{proto}}/docker-compose.yaml down -v

# The C implementation is packaged separately, by `just c-cross-all` + `just c-package`
# (a different toolchain entirely); release.yaml runs both and publishes one release.
# Cross-compile + package the RUST implementation (the `tedge-dot-rs` package).
build:
    goreleaser release --snapshot --clean

# Build the deb fully inside Docker (no host toolchain needed); writes to ../tests/data
test-data-docker pkg_arch=PKG_ARCH:
    @mkdir -p ../tests/data
    docker build -f Dockerfile.package --build-arg PKG_ARCH={{pkg_arch}} --target export --output ../tests/data .

# Start a shell in the tedge container of a manually started cloud stack
# (after `just cloud-up <proto> [impl]`).
shell proto *args='bash':
    docker compose -p tedge-dot-cloud-{{proto}} -f cloud/{{proto}}/docker-compose.yaml exec tedge {{args}}

# Full Cumulocity end-to-end for a protocol. The Robot suite starts the stack, bootstraps a
# freshly named device and deletes it from the tenant again (DeviceLibrary, see
# cloud/_shared/device.resource) — no compose up and no manual cleanup.
# Requires C8Y_BASEURL / C8Y_USER / C8Y_PASSWORD / C8Y_TENANT in the env or .env.
# Run `just build` first so dist/ holds the packages the image installs.
# Usage: just test-cloud modbus
test-cloud proto *args="":
    just _cloud {{proto}} rust "{{args}}"

# The same cloud suites against the C implementation (impl/c/), which the image compiles itself —
# no `just build` needed, since dist/ is not read on this path.
# Usage: just test-cloud-c modbus
test-cloud-c proto *args="":
    just _cloud {{proto}} c "{{args}}"

# Shared body of test-cloud / test-cloud-c. `impl` picks the connector the image installs
# (IMPL, see cloud/<proto>/Dockerfile.tedge); the output directory keeps the runs apart.
_cloud proto impl args:
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{impl}}" in
        rust) outdir=cloud/{{proto}}/output ;;
        c)    outdir=cloud/{{proto}}/output-c ;;
        *)    echo "unknown implementation '{{impl}}' (expected rust or c)" >&2; exit 1 ;;
    esac
    export IMPL={{impl}}
    # Same capability skipping as the connector suites, and the same reason for assigning
    # before looping (see _e2e).
    caps=$(just _missing-capabilities {{impl}})
    skips=()
    while read -r cap; do
        [ -n "$cap" ] && skips+=(--skip "requires:$cap")
    done <<< "$caps"
    just venv
    just _pull-stack-images cloud/{{proto}}/docker-compose.yaml
    ./.venv/bin/python -m robot \
        --outputdir "$outdir" --variable IMPL:{{impl}} "${skips[@]+"${skips[@]}"}" {{args}} \
        cloud/{{proto}}/tests/

# Bring a cloud stack up manually for inspection (fixed project name, DEVICE_ID from the env),
# e.g. to poke at the mapper or run bootstrap.sh by hand. The test suites do NOT need this.
# One project per protocol, so switching `impl` replaces the running container.
# Usage: just cloud-up modbus [c]
cloud-up proto impl="rust":
    #!/usr/bin/env bash
    set -euo pipefail
    export IMPL={{impl}}
    # Only the Rust image installs the packages from dist/; the C image compiles the binary.
    if [ "{{impl}}" = "rust" ]; then just build; fi
    docker compose -p tedge-dot-cloud-{{proto}} -f cloud/{{proto}}/docker-compose.yaml up -d --build --wait
    docker compose -p tedge-dot-cloud-{{proto}} -f cloud/{{proto}}/docker-compose.yaml exec -T tedge bootstrap.sh

# Tear down a manually started cloud stack.
cloud-down proto impl="rust":
    IMPL={{impl}} docker compose -p tedge-dot-cloud-{{proto}} -f cloud/{{proto}}/docker-compose.yaml down -v

# Delete leftover test devices from the tenant. The suites clean up after themselves; this is
# the fallback for runs that crashed before their teardown. Device ids generated by
# DeviceLibrary all start with "TST_".
cleanup PATTERN="TST_*" $CI="true":
    #!/usr/bin/env bash
    set -euo pipefail
    echo "Removing devices matching '{{PATTERN}}' (and their certificates + users)"
    tenant="$(c8y currenttenant get --select name --output csv)"
    c8y devicemanagement certificates list -n --tenant "$tenant" --filter "name like {{PATTERN}}" --pageSize 2000 \
        | c8y devicemanagement certificates delete --tenant "$tenant" --silentStatusCodes 404 || true
    c8y inventory find -n --query "name eq '{{PATTERN}}'" -p 100 | c8y inventory delete --silentStatusCodes 404 || true
    c8y users list -n --tenant "$tenant" --filter "userName like device_{{PATTERN}}" --pageSize 2000 \
        | c8y users delete --tenant "$tenant" --silentStatusCodes 404 || true

# --- C implementation (impl/c/) -----------------------------------------------
#
# The C build is cross-compiled with zig inside a Debian multiarch container
# (impl/c/cross/), so one host builds every architecture and the binaries carry
# a glibc floor we choose (2.17 by default) rather than the build host's.

# Build the C implementation natively and run its unit tests: the golden decode vectors shared with
# the Rust SDK, plus the device-parameter/`describe` checks.
# Usage: just c-test [extra ctest flags]
c-test *args="":
    cmake -B impl/c/build -S impl/c
    cmake --build impl/c/build
    ctest --test-dir impl/c/build --output-on-failure {{args}}

# Check that `tedge-dot describe` renders identical Cumulocity DTM definitions in the Rust
# and C builds. With no argument every connector config in the repo is compared.
# Usage: just c-describe-parity [config.toml ...]
c-describe-parity *configs="":
    ./impl/c/ci/describe-parity.sh {{configs}}

# `tedge-dot pki` must answer the same commands with the same JSON and exit codes in both
# builds (OPC UA PKI directory). Needs impl/c/build and Python with `cryptography`.
c-pki-parity:
    ./impl/c/ci/pki-parity.sh

# Debian architectures the C implementation is built and packaged for.
C_ARCHS := "amd64 arm64 armhf"
C_GLIBC_MIN := "2.17"

# Build the zig cross-compilation image.
c-cross-image:
    docker build -t tedge-dot-cross impl/c/cross

# Cross-build the C implementation for one architecture into impl/c/dist/<arch>/.
# Usage: just c-cross arm64 [extra cmake args]
c-cross arch="arm64" *args="": c-cross-image
    mkdir -p "impl/c/dist/{{arch}}"
    docker run --rm \
        -v "$PWD:/src:ro" -v "$PWD/impl/c/dist/{{arch}}:/out" \
        -e ARCH={{arch}} -e GLIBC_MIN={{C_GLIBC_MIN}} \
        tedge-dot-cross {{args}}

# Cross-build every architecture in C_ARCHS.
c-cross-all: c-cross-image
    #!/usr/bin/env bash
    set -euo pipefail
    for arch in {{C_ARCHS}}; do just c-cross "$arch"; done

# Run the golden decode vectors for a cross-built architecture on an old distro
# (Debian bullseye, glibc 2.31) — checks both the cross build and the glibc floor.
# Non-native architectures need binfmt/qemu:
#   docker run --privileged --rm tonistiigi/binfmt --install all
c-verify arch="arm64":
    docker run --rm --platform linux/{{ if arch == "armhf" { "arm/v7" } else { arch } }} \
        -v "$PWD/impl/c/dist/{{arch}}:/out" \
        -v "$PWD:/src:ro" \
        -v "$PWD/impl/c/cross/verify.sh:/verify.sh:ro" \
        debian:bullseye-slim /verify.sh

# Package one cross-built architecture as deb/rpm/apk into impl/c/dist/packages/.
# Usage: just c-package arm64 0.1.0
c-package arch="arm64" version="0.0.0-dev":
    #!/usr/bin/env bash
    set -euo pipefail
    # nfpm expands env vars in scalar fields but not in contents[].src, so stage
    # the architecture's binary at the fixed path nfpm.yaml points to.
    mkdir -p impl/c/dist/staged impl/c/dist/packages
    cp "impl/c/dist/{{arch}}/tedge-dot" impl/c/dist/staged/tedge-dot
    case "{{arch}}" in
        armhf) nfpm_arch=arm7 ;;
        *)     nfpm_arch="{{arch}}" ;;
    esac
    for format in deb rpm apk; do
        docker run --rm -v "$PWD:/work" -w /work \
            -e ARCH="$nfpm_arch" -e VERSION="{{version}}" \
            ghcr.io/goreleaser/nfpm:latest \
            pkg -f impl/c/packaging/nfpm.yaml -p "$format" -t impl/c/dist/packages/
    done
    ls -l impl/c/dist/packages

# --- Documentation site (site/) ------------------------------------------------
#
# An Astro + Starlight project with its own package.json; Node is needed for the site only.
# Reference pages are generated from the repository's Markdown (site/docs-map.yaml) on every
# run, so edit the file in doc/ (or wherever it lives), not the generated page.

# Serve the documentation site locally with live reload (http://localhost:4321/tedge-dot/).
docs:
    cd site && npm ci --no-audit --no-fund && npm run dev

# Build the documentation site into site/dist and run its checks (sync tests, tool tests,
# link validation).
docs-build:
    cd site && npm ci --no-audit --no-fund && npm test && npm run build

# --- Performance harness (bench/, doc/performance.md) ---------------------------
#
# Measures the real runtimes and the host's real tedge-mapper c8y on a private, offline stack
# (no Cumulocity). Needs tedge, tedge-mapper and mosquitto on the PATH. Results are only
# comparable on one host: read them as ratios.

BENCH := "impl/rust/target/release/tedge-dot-bench"

# Release builds of what the harness drives: both connectors with the bench module, the harness
# and the OPC UA simulator.
# Build the performance harness and both connectors with the bench module.
bench-build:
    cargo build {{MANIFEST}} --release --features bench --bin tedge-dot
    cargo build {{MANIFEST}} --release -p tedge-dot-bench -p ot-conformance
    cmake -S impl/c -B impl/c/build-bench -G Ninja -DCMAKE_BUILD_TYPE=Release -DTDOT_BENCH=ON \
        -DTDOT_MODBUS=ON -DTDOT_OPCUA=ON -DTDOT_SNMP=ON -DTDOT_PROFIBUS=ON
    cmake --build impl/c/build-bench --target tedge-dot

# Both implementations unless IMPL=rust|c is set; results go to bench/results/.
# Usage: just bench samples-noflows [--rate 10000] [--window 30s]
# Run one performance scenario.
bench scenario *args: bench-build
    {{BENCH}} run {{scenario}} {{args}}

# Writes bench/results/baseline-<host>.md (the median of three runs per scenario).
# Run every performance scenario three times per implementation.
bench-baseline: bench-build
    {{BENCH}} run all --repeat 3
    {{BENCH}} summary

# samples-flows and samples-noflows at 1,000 readings/s for 10 s with each implementation.
# Fails on rejected messages, lost samples or a slow drain, never on CPU figures.
# Run the performance harness's CI smoke.
bench-smoke: bench-build
    {{BENCH}} run samples-flows samples-noflows --rate 1000 --window 10s --check --no-record

# Each run otherwise starts and stops the stack itself.
# Start the performance harness's private stack.
bench-stack-up:
    {{BENCH}} stack up

# Stop the performance harness's private stack.
bench-stack-down:
    {{BENCH}} stack down
