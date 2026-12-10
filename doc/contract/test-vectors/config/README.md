# Configuration loader vectors

`vectors.json` holds connector configurations that the C loader (`impl/c/sdk/src/config.c`) and
the Rust loader (`impl/rust/crates/sdk/src/library.rs`) must accept or refuse alike, with the
same message (contract §3.3). Each case is a whole configuration, an optional point library
written as `lib.toml` beside it, and the text the refusal must contain, or `null` when the
configuration loads.

Both builds run every case: `impl/c/tests/config_vectors.c` (ctest `config-vectors`) and the
`shared_config_vectors` test in `library.rs`. Add a case here, not to one build's tests, when a
loader rule changes.
