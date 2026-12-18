cmake_minimum_required(VERSION 3.16)
# The product version. Both implementations publish it as the `version` of their capability
# descriptor (the connector's own version, contract §7) -- the e2e suites rely on the two
# reporting the same one, telling them apart by LINKAGE (connectors/_shared/stack.resource).
#
# release-please bumps it together with impl/rust/Cargo.toml (release-please-config.json);
# `just check-release-versions` fails CI when they drift. The conformance suite compares
# protocol/modes/datatypes/verbs/features/subscribe, not the version string.
project(tedge-dot VERSION 0.1.1 LANGUAGES C) # x-release-please-version

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE MinSizeRel) # the point of this build: small binaries
endif()

# Protocol feature flags (mirror the Rust cargo features). The SocketCAN
# connectors are Linux-only, like their Rust counterparts.
option(TDOT_MODBUS "Build the Modbus connector (libmodbus, LGPL-2.1+)" ON)
option(TDOT_OPCUA "Build the OPC UA connector (open62541, MPL-2.0)" ON)
option(TDOT_PROFIBUS "Build the PROFIBUS-DP connector (built-in DP master)" ON)
option(TDOT_SNMP "Build the SNMP trap receiver (POSIX sockets, built-in decoder)" ON)
option(TDOT_AVEVA_PI "Build the AVEVA PI Web API connector (libcurl, curl license)" ON)
# The synthetic module the performance harness drives (bench/, doc/performance.md). Never in
# a release: cross/build.sh passes -DTDOT_BENCH=OFF explicitly, and
# ci/check-release-features.sh fails the lint if that changes.
# A libFuzzer build of the C fuzz targets (clang): `-DTDOT_FUZZ=ON`. Without it the same
# sources build as deterministic drivers that ctest runs.
option(TDOT_FUZZ "Build the C fuzz targets for libFuzzer (clang -fsanitize=fuzzer)" OFF)
option(TDOT_BENCH "Build the synthetic bench module (performance harness only)" OFF)
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  option(TDOT_CANBUS "Build the CAN bus connector (SocketCAN + DBC)" ON)
  option(TDOT_CANOPEN "Build the CANopen connector (SDO over SocketCAN)" ON)
else()
  set(TDOT_CANBUS OFF)
  set(TDOT_CANOPEN OFF)
endif()

list(APPEND CMAKE_MODULE_PATH ${CMAKE_CURRENT_SOURCE_DIR}/cmake)
include(mbedtls)
include(curl)

find_package(PkgConfig REQUIRED)
find_package(Threads REQUIRED)
pkg_check_modules(MOSQUITTO REQUIRED IMPORTED_TARGET libmosquitto)
pkg_check_modules(CJSON REQUIRED IMPORTED_TARGET libcjson)

# --- vendored tomlc99 (MIT) --------------------------------------------------
add_library(tomlc99 STATIC third_party/tomlc99/toml.c)
target_include_directories(tomlc99 PUBLIC third_party/tomlc99)

# --- SDK ----------------------------------------------------------------------
add_library(tedge_dot_sdk STATIC
  sdk/src/model.c
  sdk/src/decode.c
  sdk/src/config.c
  sdk/src/descriptor.c
  sdk/src/envelope.c
  sdk/src/log.c
  sdk/src/report.c
  sdk/src/map.c
  sdk/src/measure.c
  sdk/src/concurrency.c
  sdk/src/runtime.c
  sdk/src/schedule.c
  sdk/src/watch.c
  sdk/src/factory.c
)
target_include_directories(tedge_dot_sdk PUBLIC sdk/include)
# The version every module reports in its capability descriptor (contract §7).
target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_VERSION="${PROJECT_VERSION}")
# The release version `tedge-dot --version` reports. The release build stamps it from the tag
# (cross/build.sh, VERSION); it is independent of the contract version above.
set(TDOT_BUILD_VERSION "${PROJECT_VERSION}" CACHE STRING "Version reported by --version")
target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_BUILD_VERSION="${TDOT_BUILD_VERSION}")
target_link_libraries(tedge_dot_sdk PUBLIC tomlc99 PkgConfig::CJSON
                      PkgConfig::MOSQUITTO m Threads::Threads)

# --- connectors ----------------------------------------------------------------
if(TDOT_MODBUS)
  pkg_check_modules(MODBUS REQUIRED IMPORTED_TARGET libmodbus)
  target_sources(tedge_dot_sdk PRIVATE connectors/modbus/connector_modbus.c)
  target_link_libraries(tedge_dot_sdk PUBLIC PkgConfig::MODBUS)
  target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_FEATURE_MODBUS)
endif()

if(TDOT_OPCUA)
  # Prefer an installed open62541; fall back to building v1.5.5 from source
  # (client-only, reduced feature set) so CI needs no distro package.
  #
  # Cross builds must skip the lookup entirely: find_package() searches the
  # *host* and would hand a host library to the target linker. The cross
  # toolchain (cross/toolchain.cmake) also sets CMAKE_FIND_ROOT_PATH_MODE_PACKAGE,
  # but this option makes the intent explicit and independent of that.
  option(TDOT_OPCUA_VENDORED
         "Always build open62541 from source, never look for an installed one" OFF)
  if(NOT TDOT_OPCUA_VENDORED)
    find_package(open62541 QUIET)
  endif()
  # Secured sessions (policies other than None, certificates, X.509 user identities) need an
  # open62541 built with mbedTLS: the connector's own PKI code (connectors/opcua/ua_pki.c)
  # uses mbedTLS directly, and one crypto library is enough. Distro and Homebrew packages are
  # often built without encryption (or with OpenSSL), so an installed library is checked and,
  # unless it uses mbedTLS and the mbedTLS development files are there, ignored in favour of
  # the source build.
  set(_tdot_ua_lib open62541::open62541)
  if(open62541_FOUND)
    get_target_property(_tdot_ua_inc open62541::open62541 INTERFACE_INCLUDE_DIRECTORIES)
    set(_tdot_ua_crypto "")
    foreach(_dir ${_tdot_ua_inc})
      if(EXISTS "${_dir}/open62541/config.h")
        file(STRINGS "${_dir}/open62541/config.h" _tdot_ua_crypto
             REGEX "^#define UA_ENABLE_ENCRYPTION_MBEDTLS")
        break()
      endif()
    endforeach()
    if(_tdot_ua_crypto)
      find_path(TDOT_MBEDTLS_INCLUDE mbedtls/x509_crt.h)
      find_library(TDOT_MBEDX509 mbedx509)
      find_library(TDOT_MBEDCRYPTO mbedcrypto)
    endif()
    if(NOT _tdot_ua_crypto OR NOT TDOT_MBEDTLS_INCLUDE OR NOT TDOT_MBEDX509
       OR NOT TDOT_MBEDCRYPTO)
      message(STATUS "The installed open62541 (${open62541_DIR}) is not built with mbedTLS "
                     "encryption (or the mbedTLS development files are missing), which secured "
                     "OPC UA sessions need: building v1.5.5 from source.")
      set(open62541_FOUND FALSE)
    else()
      set(_tdot_mbedtls_link ${TDOT_MBEDX509} ${TDOT_MBEDCRYPTO})
      set(_tdot_mbedtls_inc ${TDOT_MBEDTLS_INCLUDE})
      set(_tdot_mbedtls_system TRUE)
    endif()
  endif()
  if(NOT open62541_FOUND)
    # The rejected package already defined the imported open62541::open62541, which shadows
    # the source build's alias of the same name: link the source build's own target.
    set(_tdot_ua_lib open62541)
    include(FetchContent)
    # mbedTLS 3.6 LTS from source (cmake/mbedtls.cmake), shared with the AVEVA PI connector's
    # libcurl. open62541 locates it with find_path/find_library, which the macro pre-seeds.
    tdot_fetch_mbedtls()

    set(UA_ENABLE_SUBSCRIPTIONS ON CACHE BOOL "" FORCE)
    # Server-side method nodes only: the client's Call service, which the call-method verb
    # uses (openspec change opcua-method-calls), is compiled in regardless.
    set(UA_ENABLE_METHODCALLS OFF CACHE BOOL "" FORCE)
    # PubSub (on by default) needs method calls; its server code only links in optimised
    # builds, where nothing pulls it in. The connector is a client and needs neither.
    set(UA_ENABLE_PUBSUB OFF CACHE BOOL "" FORCE)
    set(UA_ENABLE_NODEMANAGEMENT OFF CACHE BOOL "" FORCE)
    set(UA_ENABLE_AMALGAMATION OFF CACHE BOOL "" FORCE)
    set(UA_ENABLE_ENCRYPTION MBEDTLS CACHE STRING "" FORCE)
    # open62541 compiles itself with ASan/UBSan in Debug builds, which our targets (built
    # without the sanitizer runtime) then fail to link against.
    set(UA_ENABLE_DEBUG_SANITIZER OFF CACHE BOOL "" FORCE)
    set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
    FetchContent_Declare(open62541
      GIT_REPOSITORY https://github.com/open62541/open62541.git
      GIT_TAG v1.5.5
      GIT_SHALLOW TRUE)
    FetchContent_MakeAvailable(open62541)
    # open62541 builds itself with -Werror, and clang (which is what `zig cc`
    # is) rejects the __DATE__/__TIME__ expansion in ua_config_default.c that
    # gcc lets through. Disable just that warning, per target.
    #
    # Do NOT do this by saving/restoring CMAKE_C_FLAGS around the call:
    # open62541 appends its own required flags to that variable and caches it,
    # so restoring the old value silently drops them and the build fails to
    # link (undefined setMethodNode_callback).
    foreach(_tdot_ua_target open62541 open62541-object open62541-plugins)
      if(TARGET ${_tdot_ua_target})
        target_compile_options(${_tdot_ua_target} PRIVATE -Wno-date-time)
        # Basic128Rsa15 and Basic256 are compiled into the library but left out of the
        # default policy set behind this macro, which open62541 exposes as no CMake option
        # (it appears only in plugins/ua_config_default.c). Without it the C client cannot
        # offer them at all and a device configured for one fails with BadInternalError,
        # while the Rust build connects -- the two would disagree about which servers are
        # reachable. They stay refused unless a device sets `allow_deprecated_security`;
        # that opt-in, not the absence of the code, is what keeps them out of use.
        target_compile_definitions(${_tdot_ua_target} PRIVATE UA_INCLUDE_INSECURE_POLICIES)
        add_dependencies(${_tdot_ua_target} mbedtls mbedx509 mbedcrypto)
      endif()
    endforeach()
  endif()
  target_sources(tedge_dot_sdk PRIVATE connectors/opcua/connector_opcua.c
                                       connectors/opcua/structure.c
                                       connectors/opcua/ua_pki.c
                                       connectors/opcua/pki_cli.c)
  target_include_directories(tedge_dot_sdk PRIVATE ${_tdot_mbedtls_inc})
  # open62541 first: it needs mbedTLS itself, and static archives resolve left to right.
  target_link_libraries(tedge_dot_sdk PUBLIC ${_tdot_ua_lib} ${_tdot_mbedtls_link})
  target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_FEATURE_OPCUA)
endif()

if(TDOT_CANBUS)
  target_sources(tedge_dot_sdk PRIVATE connectors/canbus/connector_canbus.c
                                       connectors/canbus/dbc.c)
  target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_FEATURE_CANBUS)
endif()

if(TDOT_CANOPEN)
  target_sources(tedge_dot_sdk PRIVATE connectors/canopen/connector_canopen.c)
  target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_FEATURE_CANOPEN)
endif()

if(TDOT_PROFIBUS)
  target_sources(tedge_dot_sdk PRIVATE
                 connectors/profibus/connector_profibus.c)
  target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_FEATURE_PROFIBUS)
endif()

if(TDOT_SNMP)
  # net-snmp's libnetsnmp (BSD-style), built from the pinned release tarball as a minimal
  # static library: no agent, applications, MIBs or system OpenSSL -- the `internal` crypto
  # copy gives USM MD5/SHA-1 authentication and DES/AES-128 privacy, and the binary gains
  # no runtime dependency beyond libc. Same recipe for native, zig cross (cross/build.sh
  # sets TDOT_NETSNMP_HOST) and the e2e image (connectors/_shared/Dockerfile.connector-c).
  #
  # third_party/net-snmp/tedge-dot.patch makes the decoder as strict as the shared golden
  # vectors require; the file lists each change and why.
  include(ExternalProject)
  include(ProcessorCount)
  ProcessorCount(TDOT_NPROC)
  if(TDOT_NPROC EQUAL 0)
    set(TDOT_NPROC 2)
  endif()
  set(TDOT_NETSNMP_URL
      "https://sourceforge.net/projects/net-snmp/files/net-snmp/5.9.4/net-snmp-5.9.4.tar.gz/download"
      CACHE STRING "net-snmp 5.9.4 release tarball (a URL or a local path)")
  set(TDOT_NETSNMP_SHA256 8b4de01391e74e3c7014beb43961a2d6d6fa03acc34280b9585f4930745b0544)
  set(TDOT_NETSNMP_HOST "" CACHE STRING
      "configure --host triplet for a cross build, e.g. aarch64-linux-gnu (empty: native)")

  set(_tdot_ns_dir ${CMAKE_BINARY_DIR}/_deps/net-snmp)
  string(TOUPPER "${CMAKE_BUILD_TYPE}" _tdot_bt)
  # OPENSSL_NO_ASM: the internal MD5/SHA-1 copy's x86 inline-asm ROTATE feeds a 64-bit
  # operand (from `L`-suffixed constants) to a 32-bit register, which gcc accepts but
  # clang (zig cc) rejects; the portable C rotate compiles to the same `rol` anyway.
  set(_tdot_ns_env CC=${CMAKE_C_COMPILER}
                   "CFLAGS=${CMAKE_C_FLAGS} ${CMAKE_C_FLAGS_${_tdot_bt}} -DOPENSSL_NO_ASM")
  set(_tdot_ns_args
      --with-defaults --disable-agent --disable-applications --disable-manuals
      --disable-scripts --disable-mibs --disable-mib-loading --with-mib-modules=
      --without-perl-modules --disable-embedded-perl --with-openssl=internal
      --without-pcre --without-rpm --disable-shared --enable-static
      "--with-transports=UDP UDPIPv6" --with-security-modules=usm)
  if(TDOT_NETSNMP_HOST)
    # libtool insists on a real `ld`, so the target binutils come along with zig cc.
    list(APPEND _tdot_ns_args --host=${TDOT_NETSNMP_HOST} --with-endianness=little)
    list(APPEND _tdot_ns_env AR=${TDOT_NETSNMP_HOST}-ar RANLIB=${TDOT_NETSNMP_HOST}-ranlib
                             LD=${TDOT_NETSNMP_HOST}-ld NM=${TDOT_NETSNMP_HOST}-nm)
  endif()

  ExternalProject_Add(netsnmp_build
    URL ${TDOT_NETSNMP_URL}
    URL_HASH SHA256=${TDOT_NETSNMP_SHA256}
    DOWNLOAD_NAME net-snmp-5.9.4.tar.gz
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
    SOURCE_DIR ${_tdot_ns_dir}
    BUILD_IN_SOURCE TRUE
    PATCH_COMMAND patch -p1 -i ${CMAKE_CURRENT_SOURCE_DIR}/third_party/net-snmp/tedge-dot.patch
    CONFIGURE_COMMAND ${CMAKE_COMMAND} -E env ${_tdot_ns_env} ./configure ${_tdot_ns_args}
    # Only the library: the rest of the tree (agent libraries included) is not needed.
    BUILD_COMMAND make -C snmplib -j${TDOT_NPROC}
    INSTALL_COMMAND ""
    BUILD_BYPRODUCTS ${_tdot_ns_dir}/snmplib/.libs/libnetsnmp.a
    LOG_CONFIGURE TRUE
    LOG_BUILD TRUE
    LOG_OUTPUT_ON_FAILURE TRUE)

  # An imported target's include directory must exist when CMake generates.
  file(MAKE_DIRECTORY ${_tdot_ns_dir}/include)
  add_library(tdot_netsnmp STATIC IMPORTED GLOBAL)
  set_target_properties(tdot_netsnmp PROPERTIES
    IMPORTED_LOCATION ${_tdot_ns_dir}/snmplib/.libs/libnetsnmp.a
    INTERFACE_INCLUDE_DIRECTORIES ${_tdot_ns_dir}/include)
  add_dependencies(tdot_netsnmp netsnmp_build)

  target_sources(tedge_dot_sdk PRIVATE connectors/snmp/connector_snmp.c
                                       connectors/snmp/snmp_netsnmp.c
                                       connectors/snmp/snmp_value.c)
  target_link_libraries(tedge_dot_sdk PUBLIC tdot_netsnmp)
  add_dependencies(tedge_dot_sdk netsnmp_build)
  target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_FEATURE_SNMP)
endif()

if(TDOT_AVEVA_PI)
  if(_tdot_mbedtls_system)
    # The installed mbedTLS the OPC UA block chose (see cmake/curl.cmake).
    find_library(TDOT_MBEDTLS_TLS mbedtls)
    set(MBEDTLS_INCLUDE_DIR ${TDOT_MBEDTLS_INCLUDE} CACHE PATH "" FORCE)
    set(MBEDTLS_LIBRARY ${TDOT_MBEDTLS_TLS} CACHE FILEPATH "" FORCE)
    set(MBEDX509_LIBRARY ${TDOT_MBEDX509} CACHE FILEPATH "" FORCE)
    set(MBEDCRYPTO_LIBRARY ${TDOT_MBEDCRYPTO} CACHE FILEPATH "" FORCE)
  endif()
  tdot_fetch_curl()
  target_sources(tedge_dot_sdk PRIVATE connectors/aveva-pi/connector_aveva_pi.c
                                       connectors/aveva-pi/pi_cursor.c
                                       connectors/aveva-pi/pi_http.c
                                       connectors/aveva-pi/pi_push.c
                                       connectors/aveva-pi/pi_ring.c
                                       connectors/aveva-pi/pi_value.c)
  target_link_libraries(tedge_dot_sdk PUBLIC CURL::libcurl)
  # pi_http.c wraps curl's mbedTLS verify callback (a certificate without a SAN is refused).
  set_source_files_properties(connectors/aveva-pi/pi_http.c PROPERTIES
                              INCLUDE_DIRECTORIES "${_tdot_mbedtls_inc}")
  target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_FEATURE_AVEVA_PI)
endif()

if(TDOT_BENCH)
  target_sources(tedge_dot_sdk PRIVATE connectors/bench/connector_bench.c)
  # The value streams must match the Rust build bit for bit: no fused multiply-add.
  set_source_files_properties(connectors/bench/connector_bench.c tests/bench.c
                              PROPERTIES COMPILE_OPTIONS "-ffp-contract=off")
  target_compile_definitions(tedge_dot_sdk PUBLIC TDOT_FEATURE_BENCH)
endif()

# --- binary ---------------------------------------------------------------------
add_executable(tedge-dot src/main.c)
target_link_libraries(tedge-dot PRIVATE tedge_dot_sdk)

# --- tests -----------------------------------------------------------------------
enable_testing()
add_executable(tedge-dot-golden tests/golden.c)
target_link_libraries(tedge-dot-golden PRIVATE tedge_dot_sdk)
add_test(NAME golden-vectors
         COMMAND tedge-dot-golden
                 ${CMAKE_CURRENT_SOURCE_DIR}/../rust/crates/sdk/conformance/vectors.json)

# The configuration loader (contract §3.3): the shared vectors library.rs runs too.
add_executable(tedge-dot-config-vectors tests/config_vectors.c)
target_link_libraries(tedge-dot-config-vectors PRIVATE tedge_dot_sdk)
add_test(NAME config-vectors
         COMMAND tedge-dot-config-vectors
                 ${CMAKE_CURRENT_SOURCE_DIR}/../../doc/contract/test-vectors/config/vectors.json)

# The reporting policy (contract §5.3): the shared vectors the Rust SDK's report.rs runs too.
add_executable(tedge-dot-report tests/report.c)
target_link_libraries(tedge-dot-report PRIVATE tedge_dot_sdk)
add_test(NAME report-vectors
         COMMAND tedge-dot-report
                 ${CMAKE_CURRENT_SOURCE_DIR}/../../doc/contract/test-vectors/report/vectors.json)

# Concurrent reads (contract §5.6): the budgets, as concurrency.rs's tests.
add_executable(tedge-dot-concurrency tests/concurrency.c)
target_link_libraries(tedge-dot-concurrency PRIVATE tedge_dot_sdk)
add_test(NAME concurrency COMMAND tedge-dot-concurrency)
add_executable(tedge-dot-concurrent-reads tests/concurrent_reads.c)
target_link_libraries(tedge-dot-concurrent-reads PRIVATE tedge_dot_sdk)
add_test(NAME concurrent-reads COMMAND tedge-dot-concurrent-reads)

# Measurement output (contract §5.5): the shared vectors the Rust SDK's measure.rs runs too.
add_executable(tedge-dot-measure tests/measure.c)
target_link_libraries(tedge-dot-measure PRIVATE tedge_dot_sdk)
add_test(NAME measure-vectors
         COMMAND tedge-dot-measure
                 ${CMAKE_CURRENT_SOURCE_DIR}/../../doc/contract/test-vectors/measurements/vectors.json)

# Polling through a module's read_points: calls of at most TDOT_READ_POINTS_MAX,
# per-point samples, and a lost link that ends the pass as read_point's does.
add_executable(tedge-dot-poll-batch tests/poll_batch.c)
target_link_libraries(tedge-dot-poll-batch PRIVATE tedge_dot_sdk)
add_test(NAME poll-batch COMMAND tedge-dot-poll-batch)

# A pass the link goes down in leaves the device's points in phase, so after the
# reconnect they are read, and grouped, together again (every read path).
add_executable(tedge-dot-poll-phase tests/poll_phase.c)
target_link_libraries(tedge-dot-poll-phase PRIVATE tedge_dot_sdk)
add_test(NAME poll-phase COMMAND tedge-dot-poll-phase)

# The link model on a lost connection (contract §8.1), as the Rust runtime has it.
add_executable(tedge-dot-link-model tests/link_model.c)
target_link_libraries(tedge-dot-link-model PRIVATE tedge_dot_sdk)
add_test(NAME link-model COMMAND tedge-dot-link-model)

# The reporting pass skips a device until its next due time: skipping must be invisible
# (a random script run with and without the bound publishes the same readings).
add_executable(tedge-dot-report-next-due tests/report_next_due.c)
target_link_libraries(tedge-dot-report-next-due PRIVATE tedge_dot_sdk)
add_test(NAME report-next-due COMMAND tedge-dot-report-next-due)

# Value mapping (contract §4.3): the shared vectors the Rust SDK's map.rs runs too.
add_executable(tedge-dot-map tests/map.c)
target_link_libraries(tedge-dot-map PRIVATE tedge_dot_sdk)
add_test(NAME map-vectors
         COMMAND tedge-dot-map
                 ${CMAKE_CURRENT_SOURCE_DIR}/../../doc/contract/test-vectors/map/vectors.json)

# Device parameters / `describe`: the same assertions as the Rust SDK's
# descriptor tests (impl/rust/crates/sdk/src/descriptor.rs), over the same fixture config.
add_executable(tedge-dot-describe tests/describe.c)
target_link_libraries(tedge-dot-describe PRIVATE tedge_dot_sdk)
add_test(NAME describe COMMAND tedge-dot-describe)

# Config-loader semantics the runtime relies on: the liveness bounds (§8.1) and the
# per-point sampling hint that keeps push delivery off the polling schedule.
add_executable(tedge-dot-config tests/config.c)
target_link_libraries(tedge-dot-config PRIVATE tedge_dot_sdk)
add_test(NAME config COMMAND tedge-dot-config)

# Config file watching (watch.h): the same cases as impl/rust/src/watch.rs.
add_executable(tedge-dot-watch tests/watch.c)
target_link_libraries(tedge-dot-watch PRIVATE tedge_dot_sdk)
add_test(NAME watch COMMAND tedge-dot-watch)

# Which points a pass of the main loop visits, and how long it waits (schedule.h).
add_executable(tedge-dot-schedule tests/schedule.c)
target_link_libraries(tedge-dot-schedule PRIVATE tedge_dot_sdk)
add_test(NAME schedule COMMAND tedge-dot-schedule)

# When an unreadable point is logged (health.h): the same cases as the Rust runtime's PointHealth.
add_executable(tedge-dot-health tests/health.c)
target_link_libraries(tedge-dot-health PRIVATE tedge_dot_sdk)
add_test(NAME health COMMAND tedge-dot-health)

# The write direction of the per-point transform (contract §4.2): the inverse math and the
# one write path every command and the CLI take.
add_executable(tedge-dot-write tests/write.c)
target_link_libraries(tedge-dot-write PRIVATE tedge_dot_sdk)
add_test(NAME write COMMAND tedge-dot-write)

# Log lines are written whole (log.h): several threads log at once and every line comes out
# complete, exactly once.
add_executable(tedge-dot-log tests/log.c)
target_link_libraries(tedge-dot-log PRIVATE tedge_dot_sdk Threads::Threads)
add_test(NAME log COMMAND tedge-dot-log)

# AVEVA PI: the static libcurl has what the connector needs (TLS on mbedTLS, WebSockets) and
# nothing it does not, and mbedTLS is thread-safe.
if(TDOT_AVEVA_PI)
  add_executable(tedge-dot-aveva-pi-curl tests/aveva_pi_curl.c)
  target_include_directories(tedge-dot-aveva-pi-curl PRIVATE ${_tdot_mbedtls_inc})
  target_link_libraries(tedge-dot-aveva-pi-curl PRIVATE CURL::libcurl ${_tdot_mbedtls_link}
                                                        Threads::Threads)
  add_test(NAME aveva-pi-curl COMMAND tedge-dot-aveva-pi-curl)

  # The decoder over the shared golden vectors (the Rust crate reads the same file), with the
  # canonical number text and the write encoding.
  add_executable(tedge-dot-aveva-pi-vectors tests/aveva_pi_vectors.c)
  target_include_directories(tedge-dot-aveva-pi-vectors PRIVATE connectors/aveva-pi)
  target_link_libraries(tedge-dot-aveva-pi-vectors PRIVATE tedge_dot_sdk)
  add_test(NAME aveva-pi-vectors
           COMMAND tedge-dot-aveva-pi-vectors
                   ${CMAKE_CURRENT_SOURCE_DIR}/../../connectors/aveva-pi/conformance/decode-vectors.json)

  # The configuration errors of impl/rust/crates/connector-aveva-pi/tests/config.rs.
  add_executable(tedge-dot-aveva-pi-config tests/aveva_pi_config.c)
  target_include_directories(tedge-dot-aveva-pi-config PRIVATE connectors/aveva-pi)
  target_link_libraries(tedge-dot-aveva-pi-config PRIVATE tedge_dot_sdk)
  add_test(NAME aveva-pi-config COMMAND tedge-dot-aveva-pi-config)

  # Delivery cursors (cursor.rs tests) and the push ring: a producer far past the ring's bound
  # and a slow consumer lose nothing.
  add_executable(tedge-dot-aveva-pi-push tests/aveva_pi_push.c)
  target_include_directories(tedge-dot-aveva-pi-push PRIVATE connectors/aveva-pi)
  target_link_libraries(tedge-dot-aveva-pi-push PRIVATE tedge_dot_sdk)
  add_test(NAME aveva-pi-push COMMAND tedge-dot-aveva-pi-push)
endif()

add_executable(tedge-dot-cli-cleanup tests/cli_cleanup.c)
target_link_libraries(tedge-dot-cli-cleanup PRIVATE tedge_dot_sdk)
add_test(NAME cli-cleanup COMMAND tedge-dot-cli-cleanup)

add_executable(tedge-dot-management-cleanup tests/management_cleanup.c)
target_link_libraries(tedge-dot-management-cleanup PRIVATE tedge_dot_sdk)
add_test(NAME management-cleanup COMMAND tedge-dot-management-cleanup)

# The published capability descriptor is key-sorted, as the Rust build prints it (§7).
add_executable(tedge-dot-descriptor-order tests/descriptor_order.c)
target_link_libraries(tedge-dot-descriptor-order PRIVATE tedge_dot_sdk)
add_test(NAME descriptor-order COMMAND tedge-dot-descriptor-order)

# Grouped output keeps a reconnected device stale until it delivers again, so
# `by = "sample"` does not republish values from before the link dropped.
add_executable(tedge-dot-stale-reconnect tests/stale_reconnect.c)
target_link_libraries(tedge-dot-stale-reconnect PRIVATE tedge_dot_sdk)
add_test(NAME stale-reconnect COMMAND tedge-dot-stale-reconnect)

# The link status message and its `since` and `reason` (contract §8).
add_executable(tedge-dot-link-status tests/link_status.c)
target_link_libraries(tedge-dot-link-status PRIVATE tedge_dot_sdk)
add_test(NAME link-status COMMAND tedge-dot-link-status)

# Command handling shared with the Rust runtime (#170): write-batch is checked
# before any write, an unsupported verb fails without executing, transitions
# and the last will are retained at QoS 1, and the will carries a time.
add_executable(tedge-dot-commands tests/commands.c)
target_link_libraries(tedge-dot-commands PRIVATE tedge_dot_sdk)
add_test(NAME commands COMMAND tedge-dot-commands)

# A read stuck on a worker holds the stall watchdog's progress back and turns
# its device degraded before the watchdog fires (#169).
add_executable(tedge-dot-stall-worker tests/stall_worker.c)
target_link_libraries(tedge-dot-stall-worker PRIVATE tedge_dot_sdk)
add_test(NAME stall-worker COMMAND tedge-dot-stall-worker)

# OPC UA: the PKI directory and certificate trust over the PKI vectors the Rust build
# validates too (connectors/opcua/conformance/tools/genpki.py; needs Python + cryptography).
if(TDOT_OPCUA)
  add_executable(tedge-dot-opcua-sampling tests/opcua_sampling.c)
  target_include_directories(tedge-dot-opcua-sampling PRIVATE connectors/opcua)
  target_link_libraries(tedge-dot-opcua-sampling PRIVATE tedge_dot_sdk)
  add_test(NAME opcua-sampling COMMAND tedge-dot-opcua-sampling)

  add_executable(tedge-dot-opcua-ring tests/opcua_ring.c)
  target_include_directories(tedge-dot-opcua-ring PRIVATE connectors/opcua)
  target_link_libraries(tedge-dot-opcua-ring PRIVATE tedge_dot_sdk)
  add_test(NAME opcua-ring COMMAND tedge-dot-opcua-ring)

  # Namespace tables (openspec opcua-namespace-table): the configuration errors.
  add_executable(tedge-dot-opcua-namespaces tests/opcua_namespaces.c)
  target_link_libraries(tedge-dot-opcua-namespaces PRIVATE tedge_dot_sdk)
  add_test(NAME opcua-namespaces COMMAND tedge-dot-opcua-namespaces)

  add_executable(tedge-dot-opcua-blocks tests/opcua_blocks.c)
  target_include_directories(tedge-dot-opcua-blocks PRIVATE connectors/opcua)
  target_link_libraries(tedge-dot-opcua-blocks PRIVATE tedge_dot_sdk ${_tdot_ua_lib})
  add_test(NAME opcua-blocks COMMAND tedge-dot-opcua-blocks)

  # Structured values (openspec opcua-structures-c): the walker over the vectors the Rust
  # connector runs too, and its fuzz target.
  set(_tdot_struct_vectors
      ${CMAKE_CURRENT_SOURCE_DIR}/../../doc/contract/test-vectors/opcua-struct/vectors.json)
  add_executable(tedge-dot-opcua-struct tests/opcua_struct.c)
  target_include_directories(tedge-dot-opcua-struct PRIVATE connectors/opcua)
  target_link_libraries(tedge-dot-opcua-struct PRIVATE tedge_dot_sdk ${_tdot_ua_lib})
  add_test(NAME opcua-struct COMMAND tedge-dot-opcua-struct ${_tdot_struct_vectors})

  add_executable(tedge-dot-fuzz-opcua-struct tests/fuzz_opcua_struct.c)
  target_include_directories(tedge-dot-fuzz-opcua-struct PRIVATE connectors/opcua)
  target_link_libraries(tedge-dot-fuzz-opcua-struct PRIVATE tedge_dot_sdk ${_tdot_ua_lib})
  target_compile_definitions(tedge-dot-fuzz-opcua-struct
                             PRIVATE TDOT_STRUCT_VECTORS="${_tdot_struct_vectors}")
  if(TDOT_FUZZ)
    # The walker compiled into the target itself, so libFuzzer sees its coverage; the
    # SDK archive's copy is then never pulled in.
    target_sources(tedge-dot-fuzz-opcua-struct PRIVATE connectors/opcua/structure.c)
    target_compile_definitions(tedge-dot-fuzz-opcua-struct PRIVATE TDOT_LIBFUZZER)
    target_compile_options(tedge-dot-fuzz-opcua-struct PRIVATE -fsanitize=fuzzer,address -g)
    target_link_options(tedge-dot-fuzz-opcua-struct PRIVATE -fsanitize=fuzzer,address)
  else()
    add_test(NAME opcua-struct-fuzz-smoke
             COMMAND tedge-dot-fuzz-opcua-struct ${_tdot_struct_vectors} 20000)
  endif()

  add_executable(tedge-dot-opcua-pki tests/opcua_pki.c)
  target_include_directories(tedge-dot-opcua-pki PRIVATE connectors/opcua)
  target_link_libraries(tedge-dot-opcua-pki PRIVATE tedge_dot_sdk)
  add_test(NAME opcua-pki-vectors
           COMMAND sh ${CMAKE_CURRENT_SOURCE_DIR}/tests/opcua_pki.sh
                   $<TARGET_FILE:tedge-dot-opcua-pki> ${CMAKE_CURRENT_SOURCE_DIR}/../..)
  # `tedge-dot pki`, the scenarios of impl/rust/tests/pki_cli.rs.
  add_test(NAME opcua-pki-cli
           COMMAND sh ${CMAKE_CURRENT_SOURCE_DIR}/tests/opcua_pki_cli.sh
                   $<TARGET_FILE:tedge-dot> ${CMAKE_CURRENT_SOURCE_DIR}/../..)
endif()

# SNMP: the decoder and conversions over the shared golden vectors (the Rust crate reads
# the same file), the configuration rules of spec §3, and an in-process loopback receive.
if(TDOT_SNMP)
  add_executable(tedge-dot-snmp tests/snmp.c)
  target_include_directories(tedge-dot-snmp PRIVATE connectors/snmp)
  target_link_libraries(tedge-dot-snmp PRIVATE tedge_dot_sdk)
  add_test(NAME snmp-vectors
           COMMAND tedge-dot-snmp
                   ${CMAKE_CURRENT_SOURCE_DIR}/../../connectors/snmp/conformance/trap-vectors.json)
endif()

# Strip in release-style builds for a honest size comparison
if(CMAKE_BUILD_TYPE STREQUAL "MinSizeRel" AND NOT APPLE)
  target_link_options(tedge-dot PRIVATE -s)
endif()

# The bench module: the shared value vectors and config errors the Rust module runs too, the
# read latency and the push rate.
if(TDOT_BENCH)
  add_executable(tedge-dot-bench-module tests/bench.c)
  target_include_directories(tedge-dot-bench-module PRIVATE connectors/bench)
  target_link_libraries(tedge-dot-bench-module PRIVATE tedge_dot_sdk)
  add_test(NAME bench-module
           COMMAND tedge-dot-bench-module
                   ${CMAKE_CURRENT_SOURCE_DIR}/../../doc/contract/test-vectors/bench)
endif()
