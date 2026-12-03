#!/usr/bin/env bash
# Validate every flow with `tedge flows test` (offline: no broker, no device, no cloud).
# Each case pipes a sample/measurement/command into a flow and checks the output topic+payload.
set -uo pipefail

cd "$(dirname "$0")"

pass=0
fail=0

# check <name> <flows-dir> <stdin> <expected-substring>
check() {
  local name="$1" dir="$2" input="$3" expect="$4"
  local out
  out="$(printf '%s\n' "$input" | tedge flows test --flows-dir "$dir" 2>/dev/null)"
  if [[ "$out" == *"$expect"* ]]; then
    echo "ok   - $name"
    pass=$((pass + 1))
  else
    echo "FAIL - $name"
    echo "       expected to contain: $expect"
    echo "       got:                 $out"
    fail=$((fail + 1))
  fi
}

# check_absent <name> <flows-dir> <stdin> <must-be-present> <must-be-absent>
# Asserts suppression: the output contains the first substring but NOT the second.
check_absent() {
  local name="$1" dir="$2" input="$3" present="$4" absent="$5"
  local out
  out="$(printf '%s\n' "$input" | tedge flows test --flows-dir "$dir" 2>/dev/null)"
  if [[ "$out" == *"$present"* && "$out" != *"$absent"* ]]; then
    echo "ok   - $name"
    pass=$((pass + 1))
  else
    echo "FAIL - $name"
    echo "       expected to contain: $present"
    echo "       and NOT contain:     $absent"
    echo "       got:                 $out"
    fail=$((fail + 1))
  fi
}

# check_count <name> <flows-dir> <stdin> <substring> <count>
# Asserts that the output contains the substring exactly <count> times (e.g. "published once").
check_count() {
  local name="$1" dir="$2" input="$3" needle="$4" want="$5"
  local out got
  out="$(printf '%s\n' "$input" | tedge flows test --flows-dir "$dir" 2>/dev/null)"
  got="$(printf '%s\n' "$out" | grep -cF -- "$needle")"
  if [[ "$got" == "$want" ]]; then
    echo "ok   - $name"
    pass=$((pass + 1))
  else
    echo "FAIL - $name (expected $want x, got $got)"
    echo "       substring: $needle"
    echo "       got:       $out"
    fail=$((fail + 1))
  fi
}

# check_empty <name> <flows-dir> <stdin>
check_empty() {
  local name="$1" dir="$2" input="$3"
  local out
  out="$(printf '%s\n' "$input" | tedge flows test --flows-dir "$dir" 2>/dev/null)"
  if [[ -z "$out" ]]; then
    echo "ok   - $name"
    pass=$((pass + 1))
  else
    echo "FAIL - $name (expected no output)"
    echo "       got: $out"
    fail=$((fail + 1))
  fi
}

# Build a temporary copy of a flow with overridden params so non-default config can be tested.
# Starts from the flow's params.toml.template (so every referenced param stays defined) and
# replaces the given "key = value" override lines. Echoes the temp dir; caller must `rm -rf`.
flow_with_params() {
  local src="$1" overrides="$2" tmp key
  tmp="$(mktemp -d)"
  cp "$src"/*.js "$src"/*.toml "$tmp"/
  cp "$src/params.toml.template" "$tmp/params.toml"
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    key="${line%%=*}"
    key="$(printf '%s' "$key" | tr -d '[:space:]')"
    sed -i.bak "/^[[:space:]]*${key}[[:space:]]*=/d" "$tmp/params.toml" && rm -f "$tmp/params.toml.bak"
    printf '%s\n' "$line" >> "$tmp/params.toml"
  done <<< "$overrides"
  printf '%s' "$tmp"
}

# check_params <name> <flow-src> <params> <stdin> <expected-substring> [extra tedge flags...]
check_params() {
  local name="$1" src="$2" params="$3" input="$4" expect="$5"
  shift 5
  local tmp out
  tmp="$(flow_with_params "$src" "$params")"
  out="$(printf '%s\n' "$input" | tedge flows test --flows-dir "$tmp" "$@" 2>/dev/null)"
  rm -rf "$tmp"
  if [[ "$out" == *"$expect"* ]]; then
    echo "ok   - $name"
    pass=$((pass + 1))
  else
    echo "FAIL - $name"
    echo "       expected to contain: $expect"
    echo "       got:                 $out"
    fail=$((fail + 1))
  fi
}

# check_multi <name> <flows (space-separated)> <stdin> <expected-substring> [--absent <substring>]
# Runs several flows together in one mapper-like flows dir (each with its template params), so
# cross-flow state through context.mapper is exercised the way a deployed mapper runs them.
check_multi() {
  local name="$1" flows="$2" input="$3" expect="$4" absent="${6:-}"
  local tmp out f
  tmp="$(mktemp -d)"
  for f in $flows; do
    mkdir -p "$tmp/$f"
    cp "$f"/*.js "$f"/*.toml "$tmp/$f/"
    cp "$f/params.toml.template" "$tmp/$f/params.toml"
  done
  out="$(printf '%s\n' "$input" | tedge flows test --flows-dir "$tmp" 2>/dev/null)"
  rm -rf "$tmp"
  if [[ "$out" == *"$expect"* && ( -z "$absent" || "$out" != *"$absent"* ) ]]; then
    echo "ok   - $name"
    pass=$((pass + 1))
  else
    echo "FAIL - $name"
    echo "       expected to contain: $expect"
    [[ -n "$absent" ]] && echo "       and NOT contain:     $absent"
    echo "       got:                 $out"
    fail=$((fail + 1))
  fi
}

S='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"level_f32","mode":"typed","datatype":"float32","value":404.17,"value_repr":"number","raw":"43ca 15c3","quality":"good","addr":{}}'
SBAD='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"level_f32","mode":"typed","datatype":"float32","quality":"bad","error":"timeout","addr":{}}'
SBOOL='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"coil_rw","mode":"typed","datatype":"bool","value":true,"value_repr":"boolean","raw":"01","quality":"good","addr":{}}'
# Same contract envelope from a different protocol: the type is derived from sample.protocol.
SOPCUA='{"ts":"2026-05-30T10:00:00.000Z","device":"opc1","protocol":"opcua","point":"temperature","mode":"typed","datatype":"float32","value":21.5,"value_repr":"number","raw":"41ac0000","quality":"good","addr":{"node_id":"ns=2;s=Temperature"}}'

# --- ot-measurement (OT sample -> thin-edge measurement) ---
check "measurement: modbus float -> m/modbus" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/level_f32] $S" \
  '[te/device/plc1///m/modbus] {"modbus":{"level_f32":404.17},"time":"2026-05-30T10:00:00.000Z"}'
check "measurement: opcua float -> m/opcua (generic)" ot-measurement \
  "[te/device/opc1/ot/opcua/sample/temperature] $SOPCUA" \
  '[te/device/opc1///m/opcua] {"opcua":{"temperature":21.5},"time":"2026-05-30T10:00:00.000Z"}'
check "measurement: bool coil -> 1" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/coil_rw] $SBOOL" \
  '{"modbus":{"coil_rw":1}'
check_empty "measurement: bad quality dropped" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/level_f32] $SBAD"
# Measurement output (contract §5.5): the connector published the series itself.
check_empty "measurement: a measured sample is not converted again" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/level_f32] ${S%\}},\"measured\":true}"

# --- ot-measurement units (sample.unit -> retained measurement metadata on <topic>/meta) ---
# A sample of point p with unit $2, value $3 and optional extra fields $4 (e.g. a meta table).
unit_sample() {
  printf '{"ts":"2026-05-30T10:00:0%s.000Z","device":"plc1","protocol":"modbus","point":"%s","mode":"typed","datatype":"float32","value":%s,"value_repr":"number","raw":"00","quality":"good","addr":{}%s%s}' \
    "${5:-0}" "$1" "$3" "${2:+,\"unit\":\"$2\"}" "${4:+,$4}"
}
UL1="$(unit_sample level_f32 m 1.5)"
ULSAME="$(unit_sample level_f32 m 1.6 '' 1)"
ULCM="$(unit_sample level_f32 cm 160 '' 2)"
ULNONE="$(unit_sample level_f32 '' 1.7 '' 3)"
UA="$(unit_sample a V 230 '"meta":{"measurement":{"group":"power","series":"a"}}')"
UB="$(unit_sample b A 4.2 '"meta":{"measurement":{"group":"power","series":"b"}}' 1)"
UOPT="$(unit_sample hidden % 50 '"meta":{"measurement":false}')"

check "units: first sample publishes the metadata" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/level_f32] $UL1" \
  '[te/device/plc1///m/modbus/meta] {"modbus.level_f32":{"unit":"m"}}'
check "units: measurement body stays a bare number" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/level_f32] $UL1" \
  '[te/device/plc1///m/modbus] {"modbus":{"level_f32":1.5},"time":"2026-05-30T10:00:00.000Z"}'
check_count "units: an unchanged unit is published once" ot-measurement \
  "$(printf '[te/device/plc1/ot/modbus/sample/level_f32] %s\n[te/device/plc1/ot/modbus/sample/level_f32] %s' "$UL1" "$ULSAME")" \
  '[te/device/plc1///m/modbus/meta]' 1
check "units: a changed unit is published again" ot-measurement \
  "$(printf '[te/device/plc1/ot/modbus/sample/level_f32] %s\n[te/device/plc1/ot/modbus/sample/level_f32] %s' "$UL1" "$ULCM")" \
  '[te/device/plc1///m/modbus/meta] {"modbus.level_f32":{"unit":"cm"}}'
# The clearing message is an empty retained payload: a line holding only the topic. Matched as a
# whole line, since the first metadata message starts with the same text.
uout="$(printf '[te/device/plc1/ot/modbus/sample/level_f32] %s\n[te/device/plc1/ot/modbus/sample/level_f32] %s\n' "$UL1" "$ULNONE" | tedge flows test --flows-dir ot-measurement 2>/dev/null)"
if printf '%s\n' "$uout" | grep -qx '\[te/device/plc1///m/modbus/meta\] '; then
  echo "ok   - units: a removed unit clears the topic when it was the last one"
  pass=$((pass + 1))
else
  echo "FAIL - units: a removed unit clears the topic when it was the last one"
  echo "       got: $uout"
  fail=$((fail + 1))
fi
check "units: two series of one type share one message" ot-measurement \
  "$(printf '[te/device/plc1/ot/modbus/sample/a] %s\n[te/device/plc1/ot/modbus/sample/b] %s' "$UA" "$UB")" \
  '[te/device/plc1///m/power/meta] {"power.a":{"unit":"V"},"power.b":{"unit":"A"}}'
check_empty "units: an opted-out point publishes nothing" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/hidden] $UOPT"
check_empty "units: bad quality publishes no metadata" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/level_f32] $(printf '%s' "$SBAD" | sed 's/}$/,"unit":"m"}/')"
check_empty "units: units-state records metadata and outputs nothing" ot-measurement \
  '[te/device/plc1///m/power/meta] {"power.a":{"unit":"V"}}'
check "units: a new series merges into the units already standing (after a restart)" ot-measurement \
  "$(printf '[te/device/plc1///m/power/meta] {"power.a":{"unit":"V"}}\n[te/device/plc1/ot/modbus/sample/b] %s' "$UB")" \
  '[te/device/plc1///m/power/meta] {"power.a":{"unit":"V"},"power.b":{"unit":"A"}}'
check_params "units: on_change suppresses the value but not a unit change" ot-measurement \
  'on_change = "true"' \
  "$(printf '[te/device/plc1/ot/modbus/sample/level_f32] %s\n[te/device/plc1/ot/modbus/sample/level_f32] %s' "$UL1" "$(unit_sample level_f32 cm 1.5 '' 1)")" \
  '[te/device/plc1///m/modbus/meta] {"modbus.level_f32":{"unit":"cm"}}'
check_params "units: combine mode covers every combined series" ot-measurement \
  'combine = "true"' \
  "$(printf '[te/device/plc1/ot/modbus/sample/x] %s\n[te/device/plc1/ot/modbus/sample/y] %s' "$(unit_sample x V 1)" "$(unit_sample y A 2 '' 1)")" \
  '[te/device/plc1///m/modbus/meta] {"modbus.x":{"unit":"V"},"modbus.y":{"unit":"A"}}'
utmp="$(flow_with_params ot-measurement 'target_topic = "plant/line1/measurements"')"
uout="$(printf '%s\n' "[te/device/plc1/ot/modbus/sample/level_f32] $UL1" | tedge flows test --flows-dir "$utmp" 2>/dev/null)"
rm -rf "$utmp"
if [[ "$uout" == *'[plant/line1/measurements] {"modbus":{"level_f32":1.5}'* && "$uout" != *'/meta]'* ]]; then
  echo "ok   - units: no metadata for a non-measurement target_topic"
  pass=$((pass + 1))
else
  echo "FAIL - units: no metadata for a non-measurement target_topic"
  echo "       got: $uout"
  fail=$((fail + 1))
fi

# --- ot-measurement extended config (on_change / point_separator / combine) ---
# Scaling is applied by the connector (per-point transform), so the sample already carries the
# final value; the flow passes it through unchanged.
SINT='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"temp_u16","mode":"typed","datatype":"uint16","value":17001,"value_repr":"number","raw":"4269","quality":"good","addr":{}}'

check_params "measurement: passes connector-scaled value through" ot-measurement \
  'include_boolean = "true"' \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $SINT" \
  '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":17001},"time":"2026-05-30T10:00:00.000Z"}'

# point_separator: a dotted point id remaps the signal to type/fragment/series without per-point config.
SDOTTED='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"Environment.Temperature","mode":"typed","datatype":"uint16","value":17001,"value_repr":"number","raw":"4269","quality":"good","addr":{}}'
check_params "measurement: point_separator remaps signal to type.series" ot-measurement \
  'point_separator = "."' \
  "[te/device/plc1/ot/modbus/sample/Environment.Temperature] $SDOTTED" \
  '[te/device/plc1///m/Environment] {"Environment":{"Temperature":17001},"time":"2026-05-30T10:00:00.000Z"}'

# LEGACY: the on_change / deadband / min_interval / debounce tests below (flow params and
# meta.*) cover ot-measurement's deprecated flow-level filters. They stay until the settings are
# removed; new configs use the point's `report` table, which the SDK runtime applies and the
# SDK and conformance tests cover (doc/reducing-data-volume.md).
# on_change: same value twice -> only one emission (the first); assert the second is suppressed.
check_params "measurement: on_change suppresses unchanged" ot-measurement \
  'on_change = "true"' \
  "$(printf '[te/device/plc1/ot/modbus/sample/temp_u16] %s\n[te/device/plc1/ot/modbus/sample/temp_u16] %s' "$SINT" "$SINT")" \
  '"temp_u16":17001'

# --- ot-measurement per-signal meta (sample.meta overrides the flow params per point) ---
# The connector runtime echoes the point's `meta` table in every sample envelope; the flow
# applies it without any per-signal flow configuration.

# meta.on_change: identical value twice -> second suppressed (flow-wide on_change stays off).
MC1='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"m1","mode":"typed","datatype":"uint16","value":42,"value_repr":"number","raw":"002a","quality":"good","addr":{},"meta":{"on_change":true}}'
MC2='{"ts":"2026-05-30T10:00:07.000Z","device":"plc1","protocol":"modbus","point":"m1","mode":"typed","datatype":"uint16","value":42,"value_repr":"number","raw":"002a","quality":"good","addr":{},"meta":{"on_change":true}}'
check_absent "measurement: meta.on_change suppresses repeat" ot-measurement \
  "$(printf '[te/device/plc1/ot/modbus/sample/m1] %s\n[te/device/plc1/ot/modbus/sample/m1] %s' "$MC1" "$MC2")" \
  '"time":"2026-05-30T10:00:00.000Z"' '"time":"2026-05-30T10:00:07.000Z"'

# meta.deadband: change below the deadband suppressed, change above it emitted.
DB1='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"d1","mode":"typed","datatype":"float32","value":100.0,"value_repr":"number","raw":"42c80000","quality":"good","addr":{},"meta":{"deadband":0.5}}'
DB2='{"ts":"2026-05-30T10:00:01.000Z","device":"plc1","protocol":"modbus","point":"d1","mode":"typed","datatype":"float32","value":100.4,"value_repr":"number","raw":"42c8cccd","quality":"good","addr":{},"meta":{"deadband":0.5}}'
DB3='{"ts":"2026-05-30T10:00:02.000Z","device":"plc1","protocol":"modbus","point":"d1","mode":"typed","datatype":"float32","value":100.6,"value_repr":"number","raw":"42c93333","quality":"good","addr":{},"meta":{"deadband":0.5}}'
check_absent "measurement: meta.deadband suppresses sub-threshold change" ot-measurement \
  "$(printf '[te/device/plc1/ot/modbus/sample/d1] %s\n[te/device/plc1/ot/modbus/sample/d1] %s\n[te/device/plc1/ot/modbus/sample/d1] %s' "$DB1" "$DB2" "$DB3")" \
  '"time":"2026-05-30T10:00:02.000Z"' '"time":"2026-05-30T10:00:01.000Z"'

# meta.min_interval: reading 5s after the last emit dropped, reading 15s after emitted.
RL1='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"r1","mode":"typed","datatype":"uint16","value":1,"value_repr":"number","raw":"0001","quality":"good","addr":{},"meta":{"min_interval":"10s"}}'
RL2='{"ts":"2026-05-30T10:00:05.000Z","device":"plc1","protocol":"modbus","point":"r1","mode":"typed","datatype":"uint16","value":2,"value_repr":"number","raw":"0002","quality":"good","addr":{},"meta":{"min_interval":"10s"}}'
RL3='{"ts":"2026-05-30T10:00:15.000Z","device":"plc1","protocol":"modbus","point":"r1","mode":"typed","datatype":"uint16","value":3,"value_repr":"number","raw":"0003","quality":"good","addr":{},"meta":{"min_interval":"10s"}}'
check_absent "measurement: meta.min_interval rate-limits" ot-measurement \
  "$(printf '[te/device/plc1/ot/modbus/sample/r1] %s\n[te/device/plc1/ot/modbus/sample/r1] %s\n[te/device/plc1/ot/modbus/sample/r1] %s' "$RL1" "$RL2" "$RL3")" \
  '"time":"2026-05-30T10:00:15.000Z"' '"time":"2026-05-30T10:00:05.000Z"'

# meta.debounce: a new value only passes once it has stayed stable for the period; the first
# observation is the candidate (no emit), the confirmation 3s later is emitted.
DE1='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"b1","mode":"typed","datatype":"uint16","value":7,"value_repr":"number","raw":"0007","quality":"good","addr":{},"meta":{"debounce":"2s"}}'
DE2='{"ts":"2026-05-30T10:00:03.000Z","device":"plc1","protocol":"modbus","point":"b1","mode":"typed","datatype":"uint16","value":7,"value_repr":"number","raw":"0007","quality":"good","addr":{},"meta":{"debounce":"2s"}}'
DE3='{"ts":"2026-05-30T10:00:04.000Z","device":"plc1","protocol":"modbus","point":"b1","mode":"typed","datatype":"uint16","value":9,"value_repr":"number","raw":"0009","quality":"good","addr":{},"meta":{"debounce":"2s"}}'
check_absent "measurement: meta.debounce waits for stability" ot-measurement \
  "$(printf '[te/device/plc1/ot/modbus/sample/b1] %s\n[te/device/plc1/ot/modbus/sample/b1] %s\n[te/device/plc1/ot/modbus/sample/b1] %s' "$DE1" "$DE2" "$DE3")" \
  '"time":"2026-05-30T10:00:03.000Z"' '"time":"2026-05-30T10:00:04.000Z"'

# meta.measurement: per-signal naming echoed from the connector point config
# (e.g. written by the Cloud Fieldbus import shim from a device type's measurementMapping).
MMEAS='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"temperature","mode":"typed","datatype":"uint16","value":17.001,"value_repr":"number","raw":"4269","quality":"good","addr":{},"meta":{"measurement":{"group":"Environment","series":"Temperature"}}}'
check "measurement: the deprecated meta.measurement.group names type and fragment" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/temperature] $MMEAS" \
  '[te/device/plc1///m/Environment] {"Environment":{"Temperature":17.001},"time":"2026-05-30T10:00:00.000Z"}'

# meta.measurement wins over the point_separator convention (per-signal beats flow-wide).
MMDOT='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"Foo.Bar","mode":"typed","datatype":"uint16","value":1,"value_repr":"number","raw":"0001","quality":"good","addr":{},"meta":{"measurement":{"group":"Environment","series":"Temperature"}}}'
mmtmp="$(flow_with_params ot-measurement 'point_separator = "."')"
mmout="$(printf '%s\n' "[te/device/plc1/ot/modbus/sample/Foo.Bar] $MMDOT" | tedge flows test --flows-dir "$mmtmp" 2>/dev/null)"
rm -rf "$mmtmp"
if [[ "$mmout" == *'{"Environment":{"Temperature":1}'* && "$mmout" != *'"Foo"'* ]]; then
  echo "ok   - measurement: meta.measurement wins over point_separator"
  pass=$((pass + 1))
else
  echo "FAIL - measurement: meta.measurement wins over point_separator"
  echo "       got: $mmout"
  fail=$((fail + 1))
fi

# Type and fragment: the type names the topic (the Cumulocity type), the fragment the body key.
MTF='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"bat","mode":"typed","datatype":"uint16","value":85,"value_repr":"number","raw":"0055","quality":"good","addr":{},"meta":{"measurement":{"type":"c8y_CombinedSensorReading","fragment":"c8y_Battery","series":"level"}}}'
check "measurement: meta.measurement names type, fragment and series" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/bat] $MTF" \
  '[te/device/plc1///m/c8y_CombinedSensorReading] {"c8y_Battery":{"level":85},"time":"2026-05-30T10:00:00.000Z"}'
check_params "measurement: the fragment defaults to the type" ot-measurement \
  'type = "c8y_Sensor"' \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $SINT" \
  '[te/device/plc1///m/c8y_Sensor] {"c8y_Sensor":{"temp_u16":17001},"time":"2026-05-30T10:00:00.000Z"}'
check_params "measurement: a fragment param keeps the protocol as the type" ot-measurement \
  'fragment = "c8y_Level"' \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $SINT" \
  '[te/device/plc1///m/modbus] {"c8y_Level":{"temp_u16":17001},"time":"2026-05-30T10:00:00.000Z"}'
# With a type set, the point_separator prefix names the fragment only.
SBATDOT='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"c8y_Battery.level","mode":"typed","datatype":"uint16","value":85,"value_repr":"number","raw":"0055","quality":"good","addr":{}}'
check_params "measurement: point_separator names the fragment under a type" ot-measurement \
  "$(printf 'type = "Combined"\npoint_separator = "."')" \
  "[te/device/plc1/ot/modbus/sample/c8y_Battery.level] $SBATDOT" \
  '[te/device/plc1///m/Combined] {"c8y_Battery":{"level":85},"time":"2026-05-30T10:00:00.000Z"}'
# group is the deprecated name of type + fragment: the output is what it was.
check_params "measurement: the group param still sets type and fragment" ot-measurement \
  'group = "Environment"' \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $SINT" \
  '[te/device/plc1///m/Environment] {"Environment":{"temp_u16":17001},"time":"2026-05-30T10:00:00.000Z"}'
# A point's meta.measurement.group wins over a flow-wide type, as a point-level group always did.
check_params "measurement: meta.measurement.group wins over the type param" ot-measurement \
  'type = "c8y_Sensor"' \
  "[te/device/plc1/ot/modbus/sample/temperature] $MMEAS" \
  '[te/device/plc1///m/Environment] {"Environment":{"Temperature":17.001},"time":"2026-05-30T10:00:00.000Z"}'
# Units of several fragments on one topic: one metadata message keyed <fragment>.<series>.
UTA="$(unit_sample t '°C' 23.4 '"meta":{"measurement":{"type":"c8y_Combined","fragment":"c8y_Environmental","series":"temperature"}}')"
UTB="$(unit_sample b '%' 85 '"meta":{"measurement":{"type":"c8y_Combined","fragment":"c8y_Battery","series":"level"}}' 1)"
check "units: two fragments of one type share one message" ot-measurement \
  "$(printf '[te/device/plc1/ot/modbus/sample/t] %s\n[te/device/plc1/ot/modbus/sample/b] %s' "$UTA" "$UTB")" \
  '[te/device/plc1///m/c8y_Combined/meta] {"c8y_Environmental.temperature":{"unit":"°C"},"c8y_Battery.level":{"unit":"%"}}'

# meta.measurement = false: the signal stays off the measurements entirely — a parameter whose
# value belongs on its twin fragment only. Without it (the default), a parameter is published both
# ways, and a naming table (above) still publishes.
MOFF='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"setpoint","mode":"typed","datatype":"uint16","value":55,"value_repr":"number","raw":"0037","quality":"good","access":"read_write","addr":{},"meta":{"measurement":false}}'
MOFFSTR='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"setpoint","mode":"typed","datatype":"uint16","value":55,"value_repr":"number","raw":"0037","quality":"good","access":"read_write","addr":{},"meta":{"measurement":"false"}}'
MPARAM='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"setpoint","mode":"typed","datatype":"uint16","value":55,"value_repr":"number","raw":"0037","quality":"good","access":"read_write","addr":{}}'
check_empty "measurement: meta.measurement = false keeps the signal off the measurements" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/setpoint] $MOFF"
# Only the boolean opts out, as for meta.parameter = false: a string is not a switch.
check "measurement: meta.measurement = \"false\" (a string) does not opt out" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/setpoint] $MOFFSTR" \
  '[te/device/plc1///m/modbus] {"modbus":{"setpoint":55}'
check "measurement: a parameter is still a measurement by default" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/setpoint] $MPARAM" \
  '[te/device/plc1///m/modbus] {"modbus":{"setpoint":55},"time":"2026-05-30T10:00:00.000Z"}'
# The opt-out is for measurements only: ot-parameter-state still puts the value on the twin.
check_multi "measurement: an opted-out parameter still reaches its twin fragment" \
  "ot-measurement ot-parameter-state" \
  "[te/device/plc1/ot/modbus/sample/setpoint] $MOFF" \
  '[te/device/plc1///twin/modbus_control_parameters] {"setpoint":55}' \
  --absent '///m/'

# Value maps (contract §4.3) are applied by the connector runtime, so a mapped sample reaches the
# flows with the mapped value: a number from a map is a measurement like any other, a label is not
# (its code rides along as source_value), and the parameter twin shows the label.
SMAPNUM='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"level_text","mode":"typed","datatype":"string","value":21.5,"value_repr":"number","source_value":"21.5","source_value_repr":"string","raw":"3231 2e35","quality":"good","addr":{}}'
SMAPSTR='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"state","mode":"typed","datatype":"uint16","value":"running","value_repr":"string","source_value":1,"source_value_repr":"number","raw":"0001","quality":"good","addr":{},"access":"read_write"}'
check "measurement: a number from a value map is a measurement" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/level_text] $SMAPNUM" \
  '[te/device/plc1///m/modbus] {"modbus":{"level_text":21.5},"time":"2026-05-30T10:00:00.000Z"}'
check_empty "measurement: a label from a value map is not a measurement" ot-measurement \
  "[te/device/plc1/ot/modbus/sample/state] $SMAPSTR"
check "parameter-state: a mapped parameter shows its label" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/state] $SMAPSTR" \
  '[te/device/plc1///twin/modbus_control_parameters] {"state":"running"}'

# combine: two series of one device merged into a single measurement, flushed on interval.
SLVL='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"level_f32","mode":"typed","datatype":"float32","value":404.17,"value_repr":"number","raw":"43ca15c3","quality":"good","addr":{}}'
check_params "measurement: combine merges series on interval" ot-measurement \
  "$(printf 'combine = "true"\ncombine_interval = "1s"')" \
  "$(printf '[te/device/plc1/ot/modbus/sample/temp_u16] %s\n[te/device/plc1/ot/modbus/sample/level_f32] %s' "$SINT" "$SLVL")" \
  '[te/device/plc1///m/modbus] {"modbus":{"level_f32":404.17,"temp_u16":17001}' \
  --final-on-interval
# ...and two fragments of one type go into one message, one entry per fragment.
CTEMP='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"t","mode":"typed","datatype":"float32","value":23.4,"value_repr":"number","raw":"00","quality":"good","addr":{},"meta":{"measurement":{"fragment":"c8y_Environmental","series":"temperature"}}}'
CBAT='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"b","mode":"typed","datatype":"uint16","value":85,"value_repr":"number","raw":"0055","quality":"good","addr":{},"meta":{"measurement":{"fragment":"c8y_Battery","series":"level"}}}'
check_params "measurement: combine merges two fragments of one type" ot-measurement \
  "$(printf 'combine = "true"\ncombine_interval = "1s"\ntype = "c8y_CombinedSensorReading"')" \
  "$(printf '[te/device/plc1/ot/modbus/sample/t] %s\n[te/device/plc1/ot/modbus/sample/b] %s' "$CTEMP" "$CBAT")" \
  '[te/device/plc1///m/c8y_CombinedSensorReading] {"c8y_Battery":{"level":85},"c8y_Environmental":{"temperature":23.4},"time":"2026-05-30T10:00:00.000Z"}' \
  --final-on-interval
# ...and an opted-out signal never reaches the combine buffer, so the flush leaves it out.
check_params "measurement: combine leaves an opted-out signal out" ot-measurement \
  "$(printf 'combine = "true"\ncombine_interval = "1s"')" \
  "$(printf '[te/device/plc1/ot/modbus/sample/temp_u16] %s\n[te/device/plc1/ot/modbus/sample/setpoint] %s' "$SINT" "$MOFF")" \
  '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":17001},"time"' \
  --final-on-interval

# check_output <name> <flow-src> <params> <stdin> <expected-output>
# Asserts the flow's WHOLE output, so a message published once too often, or not at all, fails —
# which is what an alarm or event transition needs. <params> are overrides as for check_params
# (empty = the flow's template). An empty retained message (an alarm clear) prints as "[topic] ".
check_output() {
  local name="$1" src="$2" params="$3" input="$4" expect="$5"
  local tmp out
  tmp="$(flow_with_params "$src" "$params")"
  out="$(printf '%s\n' "$input" | tedge flows test --flows-dir "$tmp" 2>/dev/null)"
  rm -rf "$tmp"
  if [[ "$out" == "$expect" ]]; then
    echo "ok   - $name"
    pass=$((pass + 1))
  else
    echo "FAIL - $name"
    echo "       expected: $expect"
    echo "       got:      $out"
    fail=$((fail + 1))
  fi
}

# One message per argument, newline-separated.
lines() { printf '%s\n' "$@"; }

# ot_sample <ts> <point> <value (JSON)> <meta (JSON)>: a good opcua sample of device opc1.
ot_sample() {
  printf '[te/device/opc1/ot/opcua/sample/%s] {"ts":"%s","device":"opc1","protocol":"opcua","point":"%s","quality":"good","access":"read","value":%s,"meta":%s}' \
    "$2" "$1" "$2" "$3" "$4"
}
# ot_bad <ts> <point> <meta (JSON)>: a failed read of the same point (no value).
ot_bad() {
  printf '[te/device/opc1/ot/opcua/sample/%s] {"ts":"%s","device":"opc1","protocol":"opcua","point":"%s","quality":"bad","error":"timeout","access":"read","meta":%s}' \
    "$2" "$1" "$2" "$3"
}

# --- ot-event-series: one measurement series from the params; off without one ---
check_empty "event-series: off without a series" ot-event-series \
  '[te/device/plc1///m/modbus] {"modbus":{"value":5},"time":"2026-05-30T10:00:00.000Z"}'
check_params "event-series: emits on first value" ot-event-series 'series = "value"' \
  '[te/device/plc1///m/modbus] {"modbus":{"value":5},"time":"2026-05-30T10:00:00.000Z"}' \
  '[te/device/plc1///e/ot_event] {"text":"OT value changed","time":"2026-05-30T10:00:00.000Z"}'
check_params "event-series: opcua measurement raises (generic)" ot-event-series 'series = "value"' \
  '[te/device/opc1///m/opcua] {"opcua":{"value":9},"time":"2026-05-30T10:00:00.000Z"}' \
  '[te/device/opc1///e/ot_event]'
# Same value twice -> a single event (the second is suppressed as unchanged).
check_output "event-series: change-detection fires once for repeats" ot-event-series 'series = "value"' \
  "$(lines '[te/device/plc1///m/modbus] {"modbus":{"value":5},"time":"t1"}' \
           '[te/device/plc1///m/modbus] {"modbus":{"value":5},"time":"t2"}')" \
  '[te/device/plc1///e/ot_event] {"text":"OT value changed","time":"t1"}'

# --- ot-event: per-signal events declared on the point (meta.event), from samples ---
FW='{"measurement":false,"event":{"type":"firmware_changed","text":"Firmware changed to {value}"}}'
check_output "event: a changed string raises an event; the first reading is only the baseline" ot-event "" \
  "$(lines "$(ot_sample t1 version '"1.2.0"' "$FW")" \
           "$(ot_sample t2 version '"1.2.0"' "$FW")" \
           "$(ot_sample t3 version '"1.3.0"' "$FW")")" \
  '[te/device/opc1///e/firmware_changed] {"text":"Firmware changed to 1.3.0","time":"t3"}'
check_output "event: default type and text" ot-event "" \
  "$(lines "$(ot_sample t1 count 1 '{"event":{}}')" "$(ot_sample t2 count 2 '{"event":{}}')")" \
  '[te/device/opc1///e/count_event] {"text":"count changed to 2","time":"t2"}'
STOP='{"event":{"type":"pump_stopped","when":{"equals":"STOPPED"}}}'
check_output "event: with when, raised each time the condition starts to hold" ot-event "" \
  "$(lines "$(ot_sample t1 pump '"STOPPED"' "$STOP")" \
           "$(ot_sample t2 pump '"RUNNING"' "$STOP")" \
           "$(ot_sample t3 pump '"STOPPED"' "$STOP")" \
           "$(ot_sample t4 pump '"STOPPED"' "$STOP")" \
           "$(ot_sample t5 pump '"RUNNING"' "$STOP")" \
           "$(ot_sample t6 pump '"STOPPED"' "$STOP")")" \
  "$(lines '[te/device/opc1///e/pump_stopped] {"text":"pump is STOPPED","time":"t3"}' \
           '[te/device/opc1///e/pump_stopped] {"text":"pump is STOPPED","time":"t6"}')"
HOT='{"event":{"type":"hot","when":{"above":70,"hysteresis":5}}}'
check_output "event: hysteresis keeps a value hovering at the limit from raising again" ot-event "" \
  "$(lines "$(ot_sample t1 temp 80 "$HOT")" \
           "$(ot_sample t2 temp 67 "$HOT")" \
           "$(ot_sample t3 temp 72 "$HOT")" \
           "$(ot_sample t4 temp 64 "$HOT")" \
           "$(ot_sample t5 temp 72 "$HOT")")" \
  '[te/device/opc1///e/hot] {"text":"temp is 72","time":"t5"}'
check_output "event: a failed read raises nothing and keeps the baseline" ot-event "" \
  "$(lines "$(ot_sample t1 version '"1.2.0"' "$FW")" \
           "$(ot_bad t2 version "$FW")" \
           "$(ot_sample t3 version '"1.2.0"' "$FW")")" \
  ''
FWS='{"event":[{"type":"a+b"},{"type":"no_condition","when":{}},{"type":"firmware_changed"},{"type":"beta_firmware","when":{"equals":"2.0.0-beta"}}]}'
check_output "event: several events on one point; unusable entries are skipped" ot-event "" \
  "$(lines "$(ot_sample t1 version '"1.2.0"' "$FWS")" "$(ot_sample t2 version '"2.0.0-beta"' "$FWS")")" \
  "$(lines '[te/device/opc1///e/firmware_changed] {"text":"version changed to 2.0.0-beta","time":"t2"}' \
           '[te/device/opc1///e/beta_firmware] {"text":"version is 2.0.0-beta","time":"t2"}')"
# every = true: samples that are occurrences (SNMP traps), not states -- each one is an event.
TRAP='{"measurement":false,"event":{"type":"link_down","text":"Link down","every":true}}'
check_output "event: every raises for each sample, the first and identical repeats included" ot-event "" \
  "$(lines "$(ot_sample t1 link_down '"1.3.6.1.6.3.1.1.5.3"' "$TRAP")" \
           "$(ot_sample t2 link_down '"1.3.6.1.6.3.1.1.5.3"' "$TRAP")")" \
  "$(lines '[te/device/opc1///e/link_down] {"text":"Link down","time":"t1"}' \
           '[te/device/opc1///e/link_down] {"text":"Link down","time":"t2"}')"
EVERY_HOT='{"event":{"type":"hot","every":true,"when":{"above":70}}}'
check_output "event: every with when raises for each sample the condition holds for" ot-event "" \
  "$(lines "$(ot_sample t1 temp 80 "$EVERY_HOT")" \
           "$(ot_sample t2 temp 60 "$EVERY_HOT")" \
           "$(ot_sample t3 temp 81 "$EVERY_HOT")" \
           "$(ot_sample t4 temp 82 "$EVERY_HOT")")" \
  "$(lines '[te/device/opc1///e/hot] {"text":"temp is 80","time":"t1"}' \
           '[te/device/opc1///e/hot] {"text":"temp is 81","time":"t3"}' \
           '[te/device/opc1///e/hot] {"text":"temp is 82","time":"t4"}')"
check_output "event: every still ignores a failed read" ot-event "" \
  "$(ot_bad t1 link_down "$TRAP")" \
  ''

# --- ot-alarm-series: one measurement series from the params, hysteresis; off without one ---
check_empty "alarm-series: off without a series" ot-alarm-series \
  '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":80},"time":"2026-05-30T10:00:00.000Z"}'
check_params "alarm-series: modbus measurement raises" ot-alarm-series 'series = "temp_u16"' \
  '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":80},"time":"2026-05-30T10:00:00.000Z"}' \
  '[te/device/plc1///a/ot_overrange] {"severity":"major"'
check_params "alarm-series: opcua measurement raises (generic)" ot-alarm-series 'series = "temp_u16"' \
  '[te/device/opc1///m/opcua] {"opcua":{"temp_u16":80},"time":"2026-05-30T10:00:00.000Z"}' \
  '[te/device/opc1///a/ot_overrange] {"severity":"major"'
check_output "alarm-series: raised and cleared once each, held inside the band" ot-alarm-series 'series = "temp_u16"' \
  "$(lines '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":80},"time":"t1"}' \
           '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":81},"time":"t2"}' \
           '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":67},"time":"t3"}' \
           '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":60},"time":"t4"}' \
           '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":50},"time":"t5"}')" \
  "$(lines '[te/device/plc1///a/ot_overrange] {"severity":"major","text":"OT value high (80 >= 70)","time":"t1"}' \
           '[te/device/plc1///a/ot_overrange] ')"
# The alarm is retained but the flow's memory is not: after a mapper restart the first reading
# settles the alarm either way, so one whose value recovered in the meantime is cleared.
check_output "alarm-series: below the clear threshold, a fresh state is settled with a clear" ot-alarm-series 'series = "temp_u16"' \
  '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":60},"time":"t1"}' \
  '[te/device/plc1///a/ot_overrange] '

# A connector in measurement output publishes batches on m/+: neither flow wakes on them, whatever
# an old params file still says.
for f in ot-alarm ot-event; do
  ptmp="$(flow_with_params "$f" 'series = "temp_u16"')"
  check_empty "$f: measurements do not wake it, even with a series in its old params" "$ptmp" \
    '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":80},"time":"2026-05-30T10:00:00.000Z"}'
  rm -rf "$ptmp"
done
# The sample a connector in measurement output still publishes for an alarm point drives it.
check "alarm: a measured sample of an alarm point raises the alarm" ot-alarm \
  '[te/device/opc1/ot/opcua/sample/temp] {"ts":"t1","device":"opc1","protocol":"opcua","point":"temp","quality":"good","access":"read","value":90,"measured":true,"meta":{"alarm":{"type":"hot","when":{"above":70}}}}' \
  '[te/device/opc1///a/hot] {"severity":"major","text":"temp is 90","time":"t1"}'

# --- ot-alarm: per-signal alarms declared on the point (meta.alarm), from samples ---
PUMP='{"measurement":false,"alarm":{"type":"pump_fault","severity":"critical","text":"{point} on {device} is {value}","when":{"equals":["FAULT","TRIP"]}}}'
PUMP_RAISED='[te/device/opc1///a/pump_fault] {"severity":"critical","text":"pump_state on opc1 is FAULT","time":"t1"}'
PUMP_CLEARED='[te/device/opc1///a/pump_fault] '
check_output "alarm: a string condition raises a retained alarm, held while the value still matches" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" "$(ot_sample t2 pump_state '"TRIP"' "$PUMP")")" \
  "$PUMP_RAISED"
check_output "alarm: the value leaving the condition clears it, once" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" \
           "$(ot_sample t2 pump_state '"RUNNING"' "$PUMP")" \
           "$(ot_sample t3 pump_state '"RUNNING"' "$PUMP")")" \
  "$(lines "$PUMP_RAISED" "$PUMP_CLEARED")"
check_output "alarm: the first reading after a (re)start clears an alarm left standing" ot-alarm "" \
  "$(ot_sample t1 pump_state '"RUNNING"' "$PUMP")" \
  "$PUMP_CLEARED"
check_output "alarm: a failed read changes no alarm" ot-alarm "" \
  "$(lines "$(ot_bad t0 pump_state "$PUMP")" \
           "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" \
           "$(ot_bad t2 pump_state "$PUMP")")" \
  "$PUMP_RAISED"
TEMP='{"alarm":{"when":{"above":70,"hysteresis":5}}}'
check_output "alarm: above with hysteresis holds inside the band and clears at its edge" ot-alarm "" \
  "$(lines "$(ot_sample t1 temp 72 "$TEMP")" \
           "$(ot_sample t2 temp 66 "$TEMP")" \
           "$(ot_sample t3 temp 65 "$TEMP")" \
           "$(ot_sample t4 temp 64 "$TEMP")")" \
  "$(lines '[te/device/opc1///a/temp_alarm] {"severity":"major","text":"temp is 72","time":"t1"}' \
           '[te/device/opc1///a/temp_alarm] ')"
check_output "alarm: a reading inside the band settles nothing while the state is unknown" ot-alarm "" \
  "$(ot_sample t1 temp 67 "$TEMP")" \
  ''
check_output "alarm: below, with the unit in the text" ot-alarm "" \
  '[te/device/opc1/ot/opcua/sample/pressure] {"ts":"t1","point":"pressure","quality":"good","access":"read","value":0.5,"unit":"bar","meta":{"alarm":{"type":"low_pressure","severity":"minor","text":"Pressure low: {value} {unit}","when":{"below":1}}}}' \
  '[te/device/opc1///a/low_pressure] {"severity":"minor","text":"Pressure low: 0.5 bar","time":"t1"}'
check_output "alarm: without when, it stands while the value is true" ot-alarm "" \
  "$(lines "$(ot_sample t1 door true '{"alarm":{}}')" "$(ot_sample t2 door false '{"alarm":{}}')")" \
  "$(lines '[te/device/opc1///a/door_alarm] {"severity":"major","text":"door is true","time":"t1"}' \
           '[te/device/opc1///a/door_alarm] ')"
NOT_OK='{"alarm":{"type":"pump_state","when":{"not_equals":["RUNNING","IDLE"]}}}'
check_output "alarm: not_equals raises for any value outside the list" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump '"IDLE"' "$NOT_OK")" "$(ot_sample t2 pump '"STOPPED"' "$NOT_OK")")" \
  "$(lines '[te/device/opc1///a/pump_state] ' \
           '[te/device/opc1///a/pump_state] {"severity":"major","text":"pump is STOPPED","time":"t2"}')"
check_output "alarm: a number never matches a string" ot-alarm "" \
  "$(ot_sample t1 mode '"1"' '{"alarm":{"when":{"equals":1}}}')" \
  '[te/device/opc1///a/mode_alarm] '
# A limit given as a string is not a number: that entry names no condition and is skipped.
LEVELS='{"alarm":[{"type":"a/b"},{"type":"bad_severity","severity":"fatal"},{"type":"string_limit","when":{"above":"70"}},{"type":"high","when":{"above":80}},{"type":"high_high","severity":"critical","when":{"above":90}}]}'
check_output "alarm: several alarms on one point; unusable entries are skipped" ot-alarm "" \
  "$(ot_sample t1 temp 95 "$LEVELS")" \
  "$(lines '[te/device/opc1///a/high] {"severity":"major","text":"temp is 95","time":"t1"}' \
           '[te/device/opc1///a/high_high] {"severity":"critical","text":"temp is 95","time":"t1"}')"
check_output "alarm: a point that stops declaring the alarm clears it" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" "$(ot_sample t2 pump_state '"FAULT"' '{"measurement":false}')")" \
  "$(lines "$PUMP_RAISED" "$PUMP_CLEARED")"
# A sample without access or meta comes from a connector outside the SDKs: it says nothing about
# the point's declarations, so they are neither evaluated nor dropped.
check_output "alarm: a sample that does not describe the point keeps its alarms" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" \
           '[te/device/opc1/ot/opcua/sample/pump_state] {"ts":"t2","point":"pump_state","quality":"good","value":"RUNNING"}')" \
  "$PUMP_RAISED"
check_output "alarm: a point removed from the configuration clears its alarms" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" \
           '[te/device/opc1/ot/opcua/status/link] {"status":"connected","points":["temp"]}')" \
  "$(lines "$PUMP_RAISED" "$PUMP_CLEARED")"
check_output "alarm: a link status without a point list, or of another protocol, clears nothing" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" \
           '[te/device/opc1/ot/opcua/status/link] {"status":"connected"}' \
           '[te/device/opc1/ot/modbus/status/link] {"status":"connected","points":[]}')" \
  "$PUMP_RAISED"
# After a restart the broker replays the retained alarms, which the companion flow (alarm-state)
# records: a still-standing alarm is not raised again (Cumulocity would count a new occurrence),
# and one whose condition went away is cleared.
PUMP_RETAINED='[te/device/opc1///a/pump_fault] {"severity":"critical","text":"pump_state on opc1 is FAULT","time":"t0"}'
check_output "alarm: a retained alarm still standing after a restart is not raised again" ot-alarm "" \
  "$(lines "$PUMP_RETAINED" \
           "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" \
           "$(ot_sample t2 pump_state '"RUNNING"' "$PUMP")")" \
  "$PUMP_CLEARED"
check_output "alarm: a retained alarm whose condition went away is cleared by the first reading" ot-alarm "" \
  "$(lines "$PUMP_RETAINED" "$(ot_sample t1 pump_state '"RUNNING"' "$PUMP")")" \
  "$PUMP_CLEARED"
# A first reading that settles nothing (a failed read) may come before the broker's replay: the
# retained record must still count once it arrives.
check_output "alarm: a reading that settles nothing before the retained replay does not re-raise" ot-alarm "" \
  "$(lines "$(ot_bad t0 pump_state "$PUMP")" "$PUMP_RETAINED" "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")")" \
  ''
check_output "alarm: a clear seen on the alarm topic is known, so a normal reading publishes nothing" ot-alarm "" \
  "$(lines '[te/device/opc1///a/pump_fault] ' "$(ot_sample t1 pump_state '"RUNNING"' "$PUMP")")" \
  ''
check_output "alarm-series: a retained alarm still standing is not raised again" ot-alarm-series 'series = "temp_u16"' \
  "$(lines '[te/device/plc1///a/ot_overrange] {"severity":"major","text":"OT value high (80 >= 70)","time":"t0"}' \
           '[te/device/plc1///m/modbus] {"modbus":{"temp_u16":85},"time":"t1"}')" \
  ''
# Raised by the low limit, a value back inside the range clears it even though it is inside the
# high limit's hysteresis band.
RANGE='{"alarm":{"type":"out_of_range","when":{"above":80,"below":20,"hysteresis":5}}}'
check_output "alarm: above and below each keep their own hysteresis band" ot-alarm "" \
  "$(lines "$(ot_sample t1 level 10 "$RANGE")" "$(ot_sample t2 level 78 "$RANGE")" "$(ot_sample t3 level 50 "$RANGE")")" \
  "$(lines '[te/device/opc1///a/out_of_range] {"severity":"major","text":"level is 10","time":"t1"}' \
           '[te/device/opc1///a/out_of_range] ')"
check_output "alarm: when two points declare one type, the first keeps it" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" "$(ot_sample t2 other_pump '"RUNNING"' "$PUMP")")" \
  "$PUMP_RAISED"
# The type passes to the next point from the clear this flow published, not from the retained
# record: that still says "standing" (the raise came back from the broker, the clear has not yet),
# and trusting it would leave the alarm cleared while the new point's condition holds.
PUMP_RAISED_BY_NEW='[te/device/opc1///a/pump_fault] {"severity":"critical","text":"new_pump on opc1 is FAULT","time":"t3"}'
check_output "alarm: a renamed point takes the alarm over from the clear, not a stale retained raise" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" \
           "$PUMP_RETAINED" \
           '[te/device/opc1/ot/opcua/status/link] {"status":"connected","points":["new_pump"]}' \
           "$(ot_sample t3 new_pump '"FAULT"' "$PUMP")")" \
  "$(lines "$PUMP_RAISED" "$PUMP_CLEARED" "$PUMP_RAISED_BY_NEW")"
check_output "alarm: a declaration moved to another point takes the alarm over from the clear" ot-alarm "" \
  "$(lines "$(ot_sample t1 pump_state '"FAULT"' "$PUMP")" \
           "$PUMP_RETAINED" \
           "$(ot_sample t2 pump_state '"FAULT"' '{"measurement":false}')" \
           "$(ot_sample t3 new_pump '"FAULT"' "$PUMP")")" \
  "$(lines "$PUMP_RAISED" "$PUMP_CLEARED" "$PUMP_RAISED_BY_NEW")"

# --- ot-registration (link -> child-device registration; type from the connector, else protocol) ---
check "registration: declared device type becomes the entity type" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2"}' \
  '[te/device/plc1//] {"@type":"child-device","name":"plc1","type":"acme-boiler-v2","ot-protocol":"modbus"}'
check "registration: modbus link -> modbus-device" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected"}' \
  '[te/device/plc1//] {"@type":"child-device","name":"plc1","type":"modbus-device","ot-protocol":"modbus"}'
check "registration: opcua link -> opcua-device (generic)" ot-registration \
  '[te/device/opc1/ot/opcua/status/link] {"status":"connected"}' \
  '[te/device/opc1//] {"@type":"child-device","name":"opc1","type":"opcua-device","ot-protocol":"opcua"}'
check_empty "registration: disconnected ignored" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"disconnected"}'
check_params "registration: publishes twin fragment from info" ot-registration \
  'twin_fragment = "c8y_ModbusDevice"' \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","info":{"protocol":"modbus","transport":"tcp","host":"127.0.0.1","port":502,"unit_id":1}}' \
  '[te/device/plc1///twin/c8y_ModbusDevice] {"protocol":"modbus","transport":"tcp","host":"127.0.0.1","port":502,"unit_id":1}'
check "registration: marks the child as a device (c8y_IsDevice by default)" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected"}' \
  '[te/device/plc1///twin/c8y_IsDevice] {}'
check_params "registration: device_marker names the marker fragment" ot-registration \
  'device_marker = "acme_IsMachine"' \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected"}' \
  '[te/device/plc1///twin/acme_IsMachine] {}'
check_count "registration: the marker is published once per device" ot-registration \
  $'[te/device/plc1/ot/modbus/status/link] {"status":"connected"}\n[te/device/plc1/ot/modbus/status/link] {"status":"connected"}' \
  '[te/device/plc1///twin/c8y_IsDevice]' 1
rtmp="$(flow_with_params ot-registration 'device_marker = ""')"
check_absent "registration: an empty device_marker publishes no marker" "$rtmp" \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected"}' \
  '[te/device/plc1//]' '///twin/'
check_absent "registration: a device's meta device_marker = false publishes no marker" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","meta":{"registration":{"device_marker":false}}}' \
  '[te/device/plc1//]' '///twin/'
check "registration: a device's meta device_marker names its marker" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","meta":{"registration":{"device_marker":"acme_IsMachine"}}}' \
  '[te/device/plc1///twin/acme_IsMachine] {}'
check_absent "registration: a device's meta marker wins over the default" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","meta":{"registration":{"device_marker":"acme_IsMachine"}}}' \
  '[te/device/plc1///twin/acme_IsMachine] {}' 'twin/c8y_IsDevice'
check "registration: a device's meta marker wins over an empty flow param" "$rtmp" \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","meta":{"registration":{"device_marker":"c8y_IsDevice"}}}' \
  '[te/device/plc1///twin/c8y_IsDevice] {}'
check "registration: a device meta without a marker keeps the default" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","meta":{"site":"hall 3"}}' \
  '[te/device/plc1///twin/c8y_IsDevice] {}'
rm -rf "$rtmp"

# --- ot-parameter-state (samples + write results -> twin parameter sets) ---
# Samples echo the point's access; writable points (or meta.parameter opt-ins) are parameters.
ST='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"temp_u16","mode":"typed","datatype":"uint16","value":17001,"value_repr":"number","raw":"4269","quality":"good","addr":{},"access":"read_write"}'
SL='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"level_f32","mode":"typed","datatype":"float32","value":1.5,"value_repr":"number","raw":"3fc0 0000","quality":"good","addr":{},"access":"read"}'
SW='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"status_word","mode":"typed","datatype":"uint16","value":7,"value_repr":"number","raw":"0007","quality":"good","addr":{},"access":"read","meta":{"parameter":true}}'
SP='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"pump_speed","mode":"typed","datatype":"float32","value":10.5,"value_repr":"number","raw":"4128 0000","quality":"good","addr":{},"access":"read_write","meta":{"parameter":"pump"}}'
SH='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"hidden_rw","mode":"typed","datatype":"uint16","value":1,"value_repr":"number","raw":"0001","quality":"good","addr":{},"access":"read_write","meta":{"parameter":false}}'
STBAD='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"temp_u16","mode":"typed","datatype":"uint16","quality":"bad","error":"timeout","addr":{},"access":"read_write"}'
check "parameter-state: writable point sample -> twin set keyed by point id" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $ST" \
  '[te/device/plc1///twin/modbus_control_parameters] {"temp_u16":17001}'
check_empty "parameter-state: read-only point ignored" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/level_f32] $SL"
check_empty "parameter-state: bad-quality sample ignored" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $STBAD"
check_absent "parameter-state: unchanged value republishes nothing (single twin)" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $ST"$'\n'"[te/device/plc1/ot/modbus/sample/temp_u16] $ST" \
  '{"temp_u16":17001}' \
  '{"temp_u16":17001}
[te/device/plc1///twin/modbus_control_parameters] {"temp_u16":17001}'
check "parameter-state: meta.parameter names another set" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/pump_speed] $SP" \
  '[te/device/plc1///twin/pump] {"pump_speed":10.5}'
check "parameter-state: opted-in read-only point is displayed" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/status_word] $SW" \
  '[te/device/plc1///twin/modbus_control_parameters] {"status_word":7}'
check_empty "parameter-state: meta.parameter=false opts a writable point out" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/hidden_rw] $SH"
check "parameter-state: opted-out point stays out after a write" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/hidden_rw] $SH"$'\n'"[te/device/plc1/ot/modbus/sample/temp_u16] $ST"$'\n'"[te/device/plc1/ot/modbus/cmd/write/w1] {\"status\":\"successful\",\"point\":\"hidden_rw\",\"value\":2}" \
  '[te/device/plc1///twin/modbus_control_parameters] {"temp_u16":17001}'
check "parameter-state: write-only point takes the last acknowledged batch write" ot-parameter-state \
  '[te/device/plc1/ot/modbus/cmd/write-batch/ot--1] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":true}]}' \
  '[te/device/plc1///twin/modbus_control_parameters] {"valve_cmd":true}'
check "parameter-state: single write result updates a read/write point optimistically" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $ST"$'\n'"[te/device/plc1/ot/modbus/cmd/write/abc] {\"status\":\"successful\",\"point\":\"temp_u16\",\"value\":4242}" \
  '[te/device/plc1///twin/modbus_control_parameters] {"temp_u16":4242}'
check "parameter-state: written point keeps the set learned from its samples" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/pump_speed] $SP"$'\n'"[te/device/plc1/ot/modbus/cmd/write/abc] {\"status\":\"successful\",\"point\":\"pump_speed\",\"value\":12}" \
  '[te/device/plc1///twin/pump] {"pump_speed":12}'
check_empty "parameter-state: failed write leaves the twin alone" ot-parameter-state \
  '[te/device/plc1/ot/modbus/cmd/write/abc] {"status":"failed","point":"temp_u16","reason":"boom"}'
check_params "parameter-state: default_set param renames the default set" ot-parameter-state \
  'default_set = "plc_settings"' \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $ST" \
  '[te/device/plc1///twin/plc_settings] {"temp_u16":17001}'
check "parameter-state: opcua samples -> opcua_control_parameters (generic)" ot-parameter-state \
  '[te/device/opc1/ot/opcua/sample/setpoint] {"device":"opc1","protocol":"opcua","point":"setpoint","mode":"typed","datatype":"int32","value":42,"value_repr":"number","raw":"0000 002a","quality":"good","addr":{},"access":"read_write"}' \
  '[te/device/opc1///twin/opcua_control_parameters] {"setpoint":42}'
# A DTM identifier is tenant-wide, so the set is named after the *device type* when the
# connector reports one — two modbus device types must not share "modbus_control_parameters".
# The name must match what `tedge-dot describe` renders from the same configuration.
STYPED='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"temp_u16","mode":"typed","datatype":"uint16","value":17001,"value_repr":"number","raw":"4269","quality":"good","addr":{},"access":"read_write"}'
check "parameter-state: device type qualifies the set name" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $STYPED" \
  '[te/device/plc1///twin/acme_boiler_v2_control_parameters] {"temp_u16":17001}'
SGROUP='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"commission_code","mode":"typed","datatype":"uint16","value":3,"value_repr":"number","raw":"0003","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"group":"commissioning"}}}'
check "parameter-state: meta.parameter.group names a second set of the same type" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/commission_code] $SGROUP" \
  '[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"commission_code":3}'
# A write-only point never samples, so the retained link status is the only place its device
# type can come from — otherwise its set would fall back to the protocol name.
check "parameter-state: link status supplies the type for write-only points" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2"}'$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--1] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":true}]}' \
  '[te/device/plc1///twin/acme_boiler_v2_control_parameters] {"valve_cmd":true}'
check_empty "parameter-state: link status alone publishes nothing" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2"}'
# A link status without a type means the type is GONE (a reverted config, a switch to an
# untyped library) — the flow must follow `describe` back to the protocol name instead of
# publishing to a fragment no DTM definition matches any more.
check "parameter-state: a link status without a type clears the learned one" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2"}'$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected"}'$'\n'"[te/device/plc1/ot/modbus/cmd/write-batch/ot--1] {\"status\":\"successful\",\"results\":[{\"point\":\"valve_cmd\",\"status\":\"successful\",\"value\":true}]}" \
  '[te/device/plc1///twin/modbus_control_parameters] {"valve_cmd":true}'
# A write-only point in a non-default group never samples, so the only thing that can say
# which set its value belongs in is the request that wrote it (origin.set, from the
# parameter_update the operator sent). Without this it landed in the *control* set while
# `describe` declared it in the commissioning one.
WBINIT='{"status":"init","writes":[{"point":"valve_cmd","value":true}],"origin":{"command":"parameter_update","set":"acme_boiler_v2_commissioning_parameters","parameters":{"valve_cmd":true}}}'
check "parameter-state: a write-only point lands in the set the request named" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2"}'$'\n'"[te/device/plc1/ot/modbus/cmd/write-batch/ot--2] $WBINIT"$'\n'"[te/device/plc1/ot/modbus/cmd/write-batch/ot--2] {\"status\":\"successful\",\"results\":[{\"point\":\"valve_cmd\",\"status\":\"successful\",\"value\":true}]}" \
  '[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"valve_cmd":true}'
# ...but a set learned from the point's own samples wins: the samples carry its meta, the
# request only carries what the operator's UI happened to edit.
SAMPLED='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"temp_u16","mode":"typed","datatype":"uint16","value":17001,"value_repr":"number","raw":"4269","quality":"good","addr":{},"access":"read_write"}'
RQINIT='{"status":"init","writes":[{"point":"temp_u16","value":4242}],"origin":{"command":"parameter_update","set":"some_other_set","parameters":{"temp_u16":4242}}}'
check "parameter-state: the set learned from samples wins over the request" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $SAMPLED"$'\n'"[te/device/plc1/ot/modbus/cmd/write-batch/ot--3] $RQINIT"$'\n'"[te/device/plc1/ot/modbus/cmd/write-batch/ot--3] {\"status\":\"successful\",\"results\":[{\"point\":\"temp_u16\",\"status\":\"successful\",\"value\":4242}]}" \
  '[te/device/plc1///twin/acme_boiler_v2_control_parameters] {"temp_u16":4242}'

# A point can be in SEVERAL groups: operators group signals by what they are for, and the same
# setpoint belongs on the daily screen and the commissioning one. Its value must reach every
# fragment, or the groups disagree about the device.
SMULTI='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"flow_limit","mode":"typed","datatype":"uint16","value":42,"value_repr":"number","raw":"002a","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"group":["control","commissioning"]}}}'
check "parameter-state: a point in two groups updates both fragments" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/flow_limit] $SMULTI" \
  '[te/device/plc1///twin/acme_boiler_v2_control_parameters] {"flow_limit":42}'
check "parameter-state: ...and the second fragment carries it too" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/flow_limit] $SMULTI" \
  '[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"flow_limit":42}'
# A write to a multi-group point fans out to every one of its fragments.
check "parameter-state: a write to a multi-group point updates every fragment" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/flow_limit] $SMULTI"$'\n'"[te/device/plc1/ot/modbus/cmd/write/w9] {\"status\":\"successful\",\"point\":\"flow_limit\",\"value\":7}" \
  '[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"flow_limit":7}'
# An absolute list works the same way, and wins over any group.
SSETLIST='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"shared","mode":"typed","datatype":"uint16","value":5,"value_repr":"number","raw":"0005","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"set":["plant_a","plant_b"],"group":"ignored"}}}'
check "parameter-state: an absolute set list wins over group" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/shared] $SSETLIST" \
  '[te/device/plc1///twin/plant_b] {"shared":5}'
# The connector echoes `origin` into its results (§6.4), so a mapper that restarts and replays
# ONLY the retained terminal message still attributes a write-only point to the right set. The
# retained request is long gone by then — it was overwritten on the same topic.
RESONLY='{"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":true}],"origin":{"command":"parameter_update","set":"acme_boiler_v2_commissioning_parameters","parameters":{"valve_cmd":true}}}'
check "parameter-state: a replayed result alone still names the set (origin echo)" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2"}'$'\n'"[te/device/plc1/ot/modbus/cmd/write-batch/ot--9] $RESONLY" \
  '[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"valve_cmd":true}'
# A sample that omits the type must NOT clear a type already learned: the runtime omits it for
# a point it has no configuration entry for, which says nothing about the device.
SNOTYPE='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"temp_u16","mode":"typed","datatype":"uint16","value":17001,"value_repr":"number","raw":"4269","quality":"good","addr":{},"access":"read_write"}'
check "parameter-state: a sample without a type keeps the learned one" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2"}'$'\n'"[te/device/plc1/ot/modbus/sample/temp_u16] $SNOTYPE" \
  '[te/device/plc1///twin/acme_boiler_v2_control_parameters] {"temp_u16":17001}'
# An opted-out point stays out even when a request names a set for it.
OPTOUT='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"hidden_rw","mode":"typed","datatype":"uint16","value":1,"value_repr":"number","raw":"0001","quality":"good","addr":{},"access":"read_write","meta":{"parameter":false}}'
check_empty "parameter-state: origin.set cannot resurrect an opted-out point" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/hidden_rw] $OPTOUT"$'\n'"[te/device/plc1/ot/modbus/cmd/write-batch/ot--8] {\"status\":\"successful\",\"results\":[{\"point\":\"hidden_rw\",\"status\":\"successful\",\"value\":2}],\"origin\":{\"command\":\"parameter_update\",\"set\":\"acme_boiler_v2_control_parameters\"}}"

# A set name becomes a twin fragment key AND a topic segment, and `origin.set` comes from the
# cloud (the c8y operation fragment). `#`/`+` would be an illegal PUBLISH topic and a name with
# `/` would publish outside te/<device>///twin/ — so an unusable name falls back to the derived
# set, which is the rule `tedge-dot describe` already refuses to render without.
for BAD_SET in '#' '+' 'a/b' 'evil/../../cmd/software_update/x' 'dotted.name' ''; do
  check "parameter-state: a cloud set name of '$BAD_SET' cannot reach the topic" ot-parameter-state \
    "[te/device/plc1/ot/modbus/cmd/write-batch/ot--9] {\"status\":\"successful\",\"results\":[{\"point\":\"valve_cmd\",\"status\":\"successful\",\"value\":true}],\"origin\":{\"command\":\"parameter_update\",\"set\":\"$BAD_SET\"}}" \
    '[te/device/plc1///twin/modbus_control_parameters] {"valve_cmd":true}'
done
# The same rule applies to a set name the connector echoes from its own configuration.
SBADSET='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"p","mode":"typed","datatype":"uint16","value":1,"value_repr":"number","raw":"0001","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"set":"a/b"}}}'
check "parameter-state: an unusable meta.parameter.set falls back to the derived name" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/p] $SBADSET" \
  '[te/device/plc1///twin/modbus_control_parameters] {"p":1}'

# A point removed from the configuration must leave the twin. Cumulocity sends the WHOLE fragment
# back with an operator's edit, so one stale key fails every update of that set. The link status
# lists the configured points and is republished with every configuration change (§8).
SOLD='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"old_rw","mode":"typed","datatype":"uint16","value":5,"value_repr":"number","raw":"0005","quality":"good","addr":{},"access":"read_write"}'
SNEW='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"new_rw","mode":"typed","datatype":"uint16","value":3,"value_repr":"number","raw":"0003","quality":"good","addr":{},"access":"read_write"}'
# The reported bug: old_rw removed and new_rw added by one reload.
check_absent "parameter-state: a point removed on reload is not published with the one added" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/old_rw] $SOLD"$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["new_rw"]}'$'\n'"[te/device/plc1/ot/modbus/sample/new_rw] $SNEW" \
  '[te/device/plc1///twin/modbus_control_parameters] {"new_rw":3}' \
  '{"old_rw":5,"new_rw":3}'
check "parameter-state: the link status drops a removed point and keeps the rest" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/old_rw] $SOLD"$'\n'"[te/device/plc1/ot/modbus/sample/temp_u16] $ST"$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["temp_u16","level_f32"]}' \
  '[te/device/plc1///twin/modbus_control_parameters] {"temp_u16":17001}'
# An empty retained message removes the fragment; `{}` would keep an empty one in the cloud.
check "parameter-state: a set left with no points is cleared, not published empty" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/old_rw] $SOLD"$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["level_f32"]}'$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["level_f32"]}' \
  '[te/device/plc1///twin/modbus_control_parameters] '
check_absent "parameter-state: ...exactly once, and never as an empty object" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/old_rw] $SOLD"$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["level_f32"]}'$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["level_f32"]}' \
  '{"old_rw":5}' \
  '{}'
# A mapper restart replays the retained result of every command, including a write to a point
# removed since — which would put it straight back.
check_empty "parameter-state: a replayed write to a removed write-only point is ignored" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["temp_u16"]}'$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--1] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":true}]}'
check "parameter-state: a write to a listed write-only point is still taken" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["valve_cmd"]}'$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--1] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":true}]}' \
  '[te/device/plc1///twin/modbus_control_parameters] {"valve_cmd":true}'
# A connector that does not list its points says nothing about them: nothing is dropped or refused.
check "parameter-state: a link status without a point list drops nothing" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $ST"$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected"}'$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--1] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":true}]}' \
  '[te/device/plc1///twin/modbus_control_parameters] {"temp_u16":17001,"valve_cmd":true}'
# A point that stays configured but leaves a set — another group, or no longer writable — is
# dropped from that set by its next sample, which names the sets it is in now.
SREGROUPED='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"temp_u16","mode":"typed","datatype":"uint16","value":17001,"value_repr":"number","raw":"4269","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"group":"commissioning"}}}'
check "parameter-state: a point moved to another group leaves the set it was in" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $STYPED"$'\n'"[te/device/plc1/ot/modbus/sample/temp_u16] $SREGROUPED" \
  $'[te/device/plc1///twin/acme_boiler_v2_control_parameters] \n[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"temp_u16":17001}'
# A device name is unique only within one connector: one served by two protocols gets a point list
# from each, and neither may drop the other's points.
SMB='{"device":"plc1","protocol":"modbus","point":"mb_rw","mode":"typed","datatype":"uint16","value":1,"value_repr":"number","raw":"0001","quality":"good","addr":{},"access":"read_write"}'
SUA='{"device":"plc1","protocol":"opcua","point":"ua_rw","mode":"typed","datatype":"uint16","value":2,"value_repr":"number","raw":"0002","quality":"good","addr":{},"access":"read_write"}'
check_absent "parameter-state: two protocols on one device keep each other's points" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/mb_rw] $SMB"$'\n'"[te/device/plc1/ot/opcua/sample/ua_rw] $SUA"$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected","points":["mb_rw"]}'$'\n''[te/device/plc1/ot/opcua/status/link] {"status":"connected","points":["ua_rw"]}'$'\n''[te/device/plc1/ot/modbus/cmd/write/w1] {"status":"successful","point":"mb_rw","value":7}' \
  '[te/device/plc1///twin/modbus_control_parameters] {"mb_rw":7}' \
  $'] \n'
# A sample without `access` or `meta` (a connector outside the SDKs) says nothing about the sets.
SNOACCESS='{"device":"plc1","protocol":"modbus","point":"temp_u16","mode":"typed","datatype":"uint16","quality":"bad","error":"timeout","addr":{}}'
check_absent "parameter-state: a sample that does not describe its point moves it nowhere" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $ST"$'\n'"[te/device/plc1/ot/modbus/sample/temp_u16] $SNOACCESS"$'\n''[te/device/plc1/ot/modbus/cmd/write/w1] {"status":"successful","point":"temp_u16","value":4242}' \
  '[te/device/plc1///twin/modbus_control_parameters] {"temp_u16":4242}' \
  $'] \n'
SREADONLY='{"ts":"2026-05-30T10:00:00.000Z","device":"plc1","protocol":"modbus","point":"old_rw","mode":"typed","datatype":"uint16","value":5,"value_repr":"number","raw":"0005","quality":"good","addr":{},"access":"read"}'
check "parameter-state: a point made read-only leaves the twin" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/temp_u16] $ST"$'\n'"[te/device/plc1/ot/modbus/sample/old_rw] $SOLD"$'\n'"[te/device/plc1/ot/modbus/sample/old_rw] $SREADONLY" \
  '[te/device/plc1///twin/modbus_control_parameters] {"temp_u16":17001}'

# meta.parameter.key: the key a point has inside its sets, so a point keeps an id that is unique
# on the device (firmwareVersion) and is still `version` in its `firmware` fragment.
SFWNAME='{"ts":"2026-05-30T10:00:00.000Z","device":"opc1","type":"zephyr","protocol":"opcua","point":"firmwareName","mode":"typed","datatype":"string","value":"zephyr-opcua-server","value_repr":"string","quality":"good","addr":{},"access":"read","meta":{"parameter":{"key":"firmware.name"},"measurement":false}}'
SFWVER='{"ts":"2026-05-30T10:00:00.000Z","device":"opc1","type":"zephyr","protocol":"opcua","point":"firmwareVersion","mode":"typed","datatype":"string","value":"0.2.0","value_repr":"string","quality":"good","addr":{},"access":"read","meta":{"parameter":{"key":"firmware.version"},"measurement":false}}'
check "parameter-state: meta.parameter.key names the point's key in its set" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/firmwareName] $SFWNAME"$'\n'"[te/device/opc1/ot/opcua/sample/firmwareVersion] $SFWVER" \
  '[te/device/opc1///twin/firmware] {"name":"zephyr-opcua-server","version":"0.2.0"}'
# A changed key leaves no stale key behind: Cumulocity would send it back with every edit.
SFWRENAMED='{"ts":"2026-05-30T10:00:01.000Z","device":"opc1","type":"zephyr","protocol":"opcua","point":"firmwareName","mode":"typed","datatype":"string","value":"zephyr-opcua-server","value_repr":"string","quality":"good","addr":{},"access":"read","meta":{"parameter":{"key":"firmware.fw_name"}}}'
check "parameter-state: a changed key replaces the old one" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/firmwareName] $SFWNAME"$'\n'"[te/device/opc1/ot/opcua/sample/firmwareVersion] $SFWVER"$'\n'"[te/device/opc1/ot/opcua/sample/firmwareName] $SFWRENAMED" \
  '[te/device/opc1///twin/firmware] {"fw_name":"zephyr-opcua-server","version":"0.2.0"}'
check "parameter-state: a removed point's key leaves the twin" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/firmwareName] $SFWNAME"$'\n'"[te/device/opc1/ot/opcua/sample/firmwareVersion] $SFWVER"$'\n''[te/device/opc1/ot/opcua/status/link] {"status":"connected","type":"zephyr","points":["firmwareVersion"]}' \
  '[te/device/opc1///twin/firmware] {"version":"0.2.0"}'
# Two points of a device sharing a key in a set: `describe` refuses that; the flow keeps the first.
SFWDUP='{"ts":"2026-05-30T10:00:00.000Z","device":"opc1","type":"zephyr","protocol":"opcua","point":"bootName","mode":"typed","datatype":"string","value":"bootloader","value_repr":"string","quality":"good","addr":{},"access":"read","meta":{"parameter":{"key":"firmware.name"}}}'
check_absent "parameter-state: the first point to claim a key keeps it" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/firmwareName] $SFWNAME"$'\n'"[te/device/opc1/ot/opcua/sample/bootName] $SFWDUP" \
  '[te/device/opc1///twin/firmware] {"name":"zephyr-opcua-server"}' \
  'bootloader'
SBADKEY='{"ts":"2026-05-30T10:00:00.000Z","device":"opc1","protocol":"opcua","point":"p","mode":"typed","datatype":"uint16","value":1,"value_repr":"number","raw":"0001","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"key":"a-b"}}}'
check "parameter-state: an unusable key falls back to the point id" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/p] $SBADKEY" \
  '[te/device/opc1///twin/opcua_control_parameters] {"p":1}'
# An edit of the fragment names keys; the forward flow turns them back into the points they belong
# to, and the acknowledged write lands on the twin under the key again.
SKEYED='{"ts":"2026-05-30T10:00:00.000Z","device":"opc1","type":"zephyr","protocol":"opcua","point":"setpointValue","mode":"typed","datatype":"int32","value":0,"value_repr":"number","raw":"0000 0000","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"key":"target"}}}'
KEYCHAIN="[te/device/opc1/ot/opcua/sample/setpointValue] $SKEYED
[te/device/opc1///cmd/parameter_update/k1] {\"status\":\"init\",\"set\":\"zephyr_control_parameters\",\"parameters\":{\"target\":7}}
[te/device/opc1/ot/opcua/cmd/write-batch/ot--k1] {\"status\":\"successful\",\"results\":[{\"point\":\"setpointValue\",\"status\":\"successful\",\"value\":7}]}"
check_multi "parameter key: an edit of the key writes the point it belongs to" \
  "ot-parameter-state ot-command-forward" "$KEYCHAIN" \
  '[te/device/opc1/ot/opcua/cmd/write-batch/ot--k1] {"status":"init","writes":[{"point":"setpointValue","value":7}],"origin":{"command":"parameter_update","set":"zephyr_control_parameters","parameters":{"target":7}}}'
check_multi "parameter key: the acknowledged write lands on the twin under the key" \
  "ot-parameter-state ot-command-forward" "$KEYCHAIN" \
  '[te/device/opc1///twin/zephyr_control_parameters] {"target":7}'
# A key is claimed before the point's first good reading, so a point removed while it still reads
# bad must release it too: otherwise the point that takes the key over is never published, and an
# edit of the key is written to the removed point.
SFWBAD='{"ts":"2026-05-30T10:00:00.000Z","device":"opc1","type":"zephyr","protocol":"opcua","point":"firmwareName","mode":"typed","datatype":"string","quality":"bad","error":"timeout","addr":{},"access":"read_write","meta":{"parameter":{"key":"firmware.name"}}}'
SFWNEW='{"ts":"2026-05-30T10:00:01.000Z","device":"opc1","type":"zephyr","protocol":"opcua","point":"fwName","mode":"typed","datatype":"string","value":"zephyr","value_repr":"string","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"key":"firmware.name"}}}'
RENAMECHAIN="[te/device/opc1/ot/opcua/sample/firmwareName] $SFWBAD
[te/device/opc1/ot/opcua/status/link] {\"status\":\"connected\",\"type\":\"zephyr\",\"points\":[\"fwName\"]}
[te/device/opc1/ot/opcua/sample/fwName] $SFWNEW
[te/device/opc1///cmd/parameter_update/r1] {\"status\":\"init\",\"set\":\"firmware\",\"parameters\":{\"name\":\"y\"}}"
check_multi "parameter key: a point removed before any good reading releases its key" \
  "ot-parameter-state ot-command-forward" "$RENAMECHAIN" \
  '[te/device/opc1///twin/firmware] {"name":"zephyr"}'
check_multi "parameter key: ...so an edit of the key reaches the point that took it over" \
  "ot-parameter-state ot-command-forward" "$RENAMECHAIN" \
  '"writes":[{"point":"fwName","value":"y"}]'
# A key equal to ANOTHER point's id belongs to the point that claimed it first; the other point's
# value does not overwrite it, and an edit of the key is written to the claimant.
SALPHA='{"device":"opc1","type":"zephyr","protocol":"opcua","point":"alpha","mode":"typed","datatype":"int32","value":1,"value_repr":"number","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"key":"beta"}}}'
SBETA='{"device":"opc1","type":"zephyr","protocol":"opcua","point":"beta","mode":"typed","datatype":"int32","value":2,"value_repr":"number","quality":"good","addr":{},"access":"read_write"}'
SHADOWED="[te/device/opc1/ot/opcua/sample/alpha] $SALPHA
[te/device/opc1/ot/opcua/sample/beta] $SBETA
[te/device/opc1///cmd/parameter_update/s1] {\"status\":\"init\",\"set\":\"zephyr_control_parameters\",\"parameters\":{\"beta\":5}}"
check_multi "parameter key: a key equal to another point's id stays with its claimant" \
  "ot-parameter-state ot-command-forward" "$SHADOWED" \
  '[te/device/opc1///twin/zephyr_control_parameters] {"beta":1}' --absent '"beta":2'
check_multi "parameter key: ...and an edit of it is written to the claimant" \
  "ot-parameter-state ot-command-forward" "$SHADOWED" \
  '"writes":[{"point":"alpha","value":5}]'
# Pruning that claimant frees the key for the point whose id it is.
check "parameter-state: a pruned claimant hands a key back to the point of that id" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/alpha] $SALPHA"$'\n'"[te/device/opc1/ot/opcua/sample/beta] $SBETA"$'\n''[te/device/opc1/ot/opcua/status/link] {"status":"connected","type":"zephyr","points":["beta"]}'$'\n'"[te/device/opc1/ot/opcua/sample/beta] $SBETA" \
  '[te/device/opc1///twin/zephyr_control_parameters] {"beta":2}'
# ...and a second claimant of a key takes it over once the first is removed.
check "parameter-state: once the first claimant is removed, the other takes the key over" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/firmwareName] $SFWNAME"$'\n'"[te/device/opc1/ot/opcua/sample/bootName] $SFWDUP"$'\n''[te/device/opc1/ot/opcua/status/link] {"status":"connected","type":"zephyr","points":["bootName"]}'$'\n'"[te/device/opc1/ot/opcua/sample/bootName] $SFWDUP" \
  '[te/device/opc1///twin/firmware] {"name":"bootloader"}'
# A key and a group changed by one reload: the old key leaves the old set, the new key lands in
# the new one.
SKG1='{"device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"limit","mode":"typed","datatype":"uint16","value":3,"value_repr":"number","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"group":"control","key":"k1"}}}'
SKG2='{"device":"plc1","type":"acme-boiler-v2","protocol":"modbus","point":"limit","mode":"typed","datatype":"uint16","value":3,"value_repr":"number","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"group":"commissioning","key":"k2"}}}'
check "parameter-state: a key and a group changed together leave nothing behind" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/limit] $SKG1"$'\n'"[te/device/plc1/ot/modbus/sample/limit] $SKG2" \
  $'[te/device/plc1///twin/acme_boiler_v2_control_parameters] \n[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"k2":3}'
# The connector's retained capability descriptor lists the points that name a key (parameter_keys,
# §7), so a key is known before any sample. After a mapper restart — samples are not retained, and
# a subscribed point may not sample again for a long time — an edit of the key already reaches its
# point, and the replayed result of the last write lands under the key. The descriptor here comes
# before the link status that reports the device type, so the key first lands in the set named
# after the protocol and must move to the one named after the type.
CAPS='{"protocol":"opcua","parameter_keys":[{"device":"opc1","point":"setpointValue","key":"target"}]}'
RESTART="[te/device/main/service/tedge-dot/ot/capabilities] $CAPS
[te/device/opc1/ot/opcua/status/link] {\"status\":\"connected\",\"type\":\"zephyr\",\"points\":[\"setpointValue\"]}
[te/device/opc1///cmd/parameter_update/p1] {\"status\":\"init\",\"set\":\"zephyr_control_parameters\",\"parameters\":{\"target\":1}}
[te/device/opc1/ot/opcua/cmd/write-batch/ot--p0] {\"status\":\"successful\",\"results\":[{\"point\":\"setpointValue\",\"status\":\"successful\",\"value\":7}]}"
check_multi "parameter key: after a restart, the declared key maps an edit before any sample" \
  "ot-parameter-state ot-command-forward" "$RESTART" \
  '"writes":[{"point":"setpointValue","value":1}]'
check_multi "parameter key: ...and a replayed write result lands under the declared key" \
  "ot-parameter-state ot-command-forward" "$RESTART" \
  '[te/device/opc1///twin/zephyr_control_parameters] {"target":7}' --absent '"setpointValue":7'
# A write-only point never samples: its declared key and group are all that place it.
CAPSWO='{"protocol":"modbus","parameter_keys":[{"device":"plc1","point":"valve_cmd","key":"valve","group":"commissioning"}]}'
check "parameter-state: a write-only point takes its declared key and set" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2","points":["valve_cmd"]}'$'\n'"[te/device/main/service/tedge-dot-modbus/ot/capabilities] $CAPSWO"$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--1] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":true}]}' \
  '[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"valve":true}'
# The dotted key: `firmware.version` names the set (absolutely, winning over `set`) and the key; an
# unusable set in it falls back to the point's usual set, and a key with more dots to the point id.
SDOTSET='{"device":"opc1","type":"zephyr","protocol":"opcua","point":"fwVersion","mode":"typed","datatype":"string","value":"0.2.0","value_repr":"string","quality":"good","addr":{},"access":"read","meta":{"parameter":{"set":"other","key":"firmware.version"}}}'
check "parameter-state: a key naming its set wins over set" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/fwVersion] $SDOTSET" \
  '[te/device/opc1///twin/firmware] {"version":"0.2.0"}'
SDOTBADSET='{"device":"opc1","type":"zephyr","protocol":"opcua","point":"fwVersion","mode":"typed","datatype":"string","value":"0.2.0","value_repr":"string","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"key":"firm-ware.version"}}}'
check "parameter-state: an unusable set in a dotted key falls back to the usual set" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/fwVersion] $SDOTBADSET" \
  '[te/device/opc1///twin/zephyr_control_parameters] {"version":"0.2.0"}'
SDOTS='{"device":"opc1","type":"zephyr","protocol":"opcua","point":"fwVersion","mode":"typed","datatype":"string","value":"0.2.0","value_repr":"string","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"key":"a.b.c"}}}'
check "parameter-state: a key with more than one dot falls back to the point id" ot-parameter-state \
  "[te/device/opc1/ot/opcua/sample/fwVersion] $SDOTS" \
  '[te/device/opc1///twin/zephyr_control_parameters] {"fwVersion":"0.2.0"}'
# A dotted key declared in the descriptor maps an edit of its set before any sample.
CAPSDOT='{"protocol":"opcua","parameter_keys":[{"device":"opc1","point":"fwVersion","key":"firmware.version"}]}'
check_multi "parameter key: a declared dotted key maps an edit of its set before any sample" \
  "ot-parameter-state ot-command-forward" \
  "[te/device/main/service/tedge-dot/ot/capabilities] $CAPSDOT
[te/device/opc1///cmd/parameter_update/d1] {\"status\":\"init\",\"set\":\"firmware\",\"parameters\":{\"version\":\"1.0.0\"}}" \
  '"writes":[{"point":"fwVersion","value":"1.0.0"}]'
# The dot moves a point between sets by what reads like a key edit: two points swapping sets under
# the same key name in one reload are both free before either is claimed again, so an edit reaches
# the point that has the set now — without waiting for the next link status.
CAPSSETS1='{"protocol":"opcua","parameter_keys":[{"device":"opc1","point":"a","key":"firmware.version"},{"device":"opc1","point":"b","key":"boot.version"}]}'
CAPSSETS2='{"protocol":"opcua","parameter_keys":[{"device":"opc1","point":"a","key":"boot.version"},{"device":"opc1","point":"b","key":"firmware.version"}]}'
check_multi "parameter key: sets swapped between points under one key name map to their new points" \
  "ot-parameter-state ot-command-forward" \
  "[te/device/opc1/ot/opcua/status/link] {\"status\":\"connected\",\"type\":\"zephyr\",\"points\":[\"a\",\"b\"]}
[te/device/main/service/tedge-dot/ot/capabilities] $CAPSSETS1
[te/device/main/service/tedge-dot/ot/capabilities] $CAPSSETS2
[te/device/opc1///cmd/parameter_update/ss] {\"status\":\"init\",\"set\":\"boot\",\"parameters\":{\"version\":1}}" \
  '"writes":[{"point":"a","value":1}]'
# A plain key made dotted by a reload moves the point to the named set and frees its old one.
CAPSPLAIN='{"protocol":"opcua","parameter_keys":[{"device":"opc1","point":"fw","key":"version"}]}'
CAPSDOTTED='{"protocol":"opcua","parameter_keys":[{"device":"opc1","point":"fw","key":"firmware.version"}]}'
PLAIN2DOT="[te/device/opc1/ot/opcua/status/link] {\"status\":\"connected\",\"type\":\"zephyr\",\"points\":[\"fw\"]}
[te/device/main/service/tedge-dot/ot/capabilities] $CAPSPLAIN
[te/device/main/service/tedge-dot/ot/capabilities] $CAPSDOTTED
[te/device/opc1///cmd/parameter_update/p2d] {\"status\":\"init\",\"set\":\"firmware\",\"parameters\":{\"version\":1}}
[te/device/opc1///cmd/parameter_update/p2d-old] {\"status\":\"init\",\"set\":\"zephyr_control_parameters\",\"parameters\":{\"version\":2}}"
check_multi "parameter key: a plain key made dotted moves the point to the named set" \
  "ot-parameter-state ot-command-forward" "$PLAIN2DOT" \
  '[te/device/opc1/ot/opcua/cmd/write-batch/ot--p2d] {"status":"init","writes":[{"point":"fw","value":1}]'
check_multi "parameter key: ...and its old set no longer maps the key to it" \
  "ot-parameter-state ot-command-forward" "$PLAIN2DOT" \
  '[te/device/opc1/ot/opcua/cmd/write-batch/ot--p2d-old] {"status":"init","writes":[{"point":"version","value":2}]'
check_empty "parameter-state: a descriptor alone publishes nothing" ot-parameter-state \
  "[te/device/main/service/tedge-dot/ot/capabilities] $CAPS"
# A reload that removes the key (here: the device is gone from parameter_keys) must undo it. A
# write-only point never samples, so nothing else would: its value leaves the declared set and its
# next acknowledged write lands under its id, in the default set, as `describe` now renders it.
check "parameter-state: a key the descriptor no longer declares goes back to the point id" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2","points":["valve_cmd"]}'$'\n'"[te/device/main/service/tedge-dot-modbus/ot/capabilities] $CAPSWO"$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--1] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":true}]}'$'\n''[te/device/main/service/tedge-dot-modbus/ot/capabilities] {"protocol":"modbus"}'$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--2] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":false}]}' \
  $'[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] \n[te/device/plc1///twin/acme_boiler_v2_control_parameters] {"valve_cmd":false}'
# The reverse: a key ADDED to a write-only point that was written without origin.set (so it sits
# in the default set under its id, with no recorded sets). What it leaves comes from what it holds,
# so the default set is cleared and the next acknowledged write lands under the key.
check "parameter-state: a key added to a write-only point clears its id from the default set" ot-parameter-state \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-boiler-v2","points":["valve_cmd"]}'$'\n''[te/device/plc1/ot/modbus/cmd/write/w1] {"status":"successful","point":"valve_cmd","value":true}'$'\n'"[te/device/main/service/tedge-dot-modbus/ot/capabilities] $CAPSWO"$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--2] {"status":"successful","results":[{"point":"valve_cmd","status":"successful","value":false}]}' \
  $'[te/device/plc1///twin/acme_boiler_v2_control_parameters] \n[te/device/plc1///twin/acme_boiler_v2_commissioning_parameters] {"valve":false}'
# A readable point released by the descriptor is placed again by its next sample, under its id.
SKEYEDX='{"device":"opc1","type":"zephyr","protocol":"opcua","point":"setpointValue","mode":"typed","datatype":"int32","value":3,"value_repr":"number","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"key":"target"}}}'
SUNKEYED='{"device":"opc1","type":"zephyr","protocol":"opcua","point":"setpointValue","mode":"typed","datatype":"int32","value":3,"value_repr":"number","quality":"good","addr":{},"access":"read_write"}'
# ...but a descriptor that stops declaring a key does not undo a point a newer sample has already
# placed under its id: the value stays.
check_absent "parameter-state: a stale declaration is not released over a newer sample" ot-parameter-state \
  '[te/device/opc1/ot/opcua/status/link] {"status":"connected","type":"zephyr","points":["setpointValue"]}'$'\n'"[te/device/main/service/tedge-dot/ot/capabilities] $CAPS"$'\n'"[te/device/opc1/ot/opcua/sample/setpointValue] $SKEYEDX"$'\n'"[te/device/opc1/ot/opcua/sample/setpointValue] $SUNKEYED"$'\n''[te/device/main/service/tedge-dot/ot/capabilities] {"protocol":"opcua"}' \
  '[te/device/opc1///twin/zephyr_control_parameters] {"setpointValue":3}' \
  $'{"setpointValue":3}\n[te/device/opc1///twin/zephyr_control_parameters] '
check "parameter-state: a released readable point is placed again by its next sample" ot-parameter-state \
  '[te/device/opc1/ot/opcua/status/link] {"status":"connected","type":"zephyr","points":["setpointValue"]}'$'\n'"[te/device/main/service/tedge-dot/ot/capabilities] $CAPS"$'\n'"[te/device/opc1/ot/opcua/sample/setpointValue] $SKEYEDX"$'\n''[te/device/main/service/tedge-dot/ot/capabilities] {"protocol":"opcua"}'$'\n'"[te/device/opc1/ot/opcua/sample/setpointValue] $SUNKEYED" \
  $'[te/device/opc1///twin/zephyr_control_parameters] \n[te/device/opc1///twin/zephyr_control_parameters] {"setpointValue":3}'
# Keys swapped between two points by one reload: both are free before either is claimed again, so
# an edit of a key reaches the point that has it now.
CAPSAB='{"protocol":"opcua","parameter_keys":[{"device":"opc1","point":"a","key":"x"},{"device":"opc1","point":"b","key":"y"}]}'
CAPSBA='{"protocol":"opcua","parameter_keys":[{"device":"opc1","point":"a","key":"y"},{"device":"opc1","point":"b","key":"x"}]}'
SWAP="[te/device/opc1/ot/opcua/status/link] {\"status\":\"connected\",\"type\":\"zephyr\",\"points\":[\"a\",\"b\"]}
[te/device/main/service/tedge-dot/ot/capabilities] $CAPSAB
[te/device/main/service/tedge-dot/ot/capabilities] $CAPSBA
[te/device/opc1///cmd/parameter_update/sw] {\"status\":\"init\",\"set\":\"zephyr_control_parameters\",\"parameters\":{\"x\":1,\"y\":2}}"
check_multi "parameter key: keys swapped between points by one reload map to their new points" \
  "ot-parameter-state ot-command-forward" "$SWAP" \
  '"writes":[{"point":"b","value":1},{"point":"a","value":2}]'

# --- literal parameters: meta.parameter.fragment publishes the point as the fragment itself ---
SLIT='{"device":"plc1","type":"acme-pump","protocol":"modbus","point":"pumpSpeed","mode":"typed","datatype":"uint16","value":42,"value_repr":"number","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"fragment":"pump_speed"}}}'
check "literal: a sample publishes the bare value on the fragment" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLIT" \
  '[te/device/plc1///twin/pump_speed] 42'
SLITSTR='{"device":"plc1","type":"acme-pump","protocol":"modbus","point":"mode","mode":"typed","datatype":"uint16","value":"running","value_repr":"string","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"fragment":"pump_mode"}}}'
check "literal: a string value is published as a JSON string" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/mode] $SLITSTR" \
  '[te/device/plc1///twin/pump_mode] "running"'
SLITBAD='{"device":"plc1","type":"acme-pump","protocol":"modbus","point":"pumpSpeed","mode":"typed","datatype":"uint16","value":42,"value_repr":"number","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"fragment":"pump.speed"}}}'
check "literal: an unusable fragment falls back to the usual set" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLITBAD" \
  '[te/device/plc1///twin/acme_pump_control_parameters] {"pumpSpeed":42}'
# Moving between the shapes leaves nothing behind: the old fragment is cleared.
SLITKEYED='{"device":"plc1","type":"acme-pump","protocol":"modbus","point":"pumpSpeed","mode":"typed","datatype":"uint16","value":42,"value_repr":"number","quality":"good","addr":{},"access":"read_write"}'
check "literal: a point made literal leaves its set" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLITKEYED"$'\n'"[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLIT" \
  $'[te/device/plc1///twin/acme_pump_control_parameters] \n[te/device/plc1///twin/pump_speed] 42'
check "literal: a literal made a key clears its fragment" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLIT"$'\n'"[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLITKEYED" \
  $'[te/device/plc1///twin/pump_speed] \n[te/device/plc1///twin/acme_pump_control_parameters] {"pumpSpeed":42}'
check "literal: a point removed from the configuration clears its fragment" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLIT"$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected","type":"acme-pump","points":["other"]}' \
  '[te/device/plc1///twin/pump_speed] '
# One name cannot be a literal and a set at once: the first to claim it keeps it.
SSETCLASH='{"device":"plc1","type":"acme-pump","protocol":"modbus","point":"other","mode":"typed","datatype":"uint16","value":7,"value_repr":"number","quality":"good","addr":{},"access":"read_write","meta":{"parameter":{"set":"pump_speed"}}}'
check_absent "literal: a set cannot take keys in a literal's fragment" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLIT"$'\n'"[te/device/plc1/ot/modbus/sample/other] $SSETCLASH" \
  '[te/device/plc1///twin/pump_speed] 42' '"other":7'
check_absent "literal: a literal cannot take a set that has keys" ot-parameter-state \
  "[te/device/plc1/ot/modbus/sample/other] $SSETCLASH"$'\n'"[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLIT" \
  '[te/device/plc1///twin/pump_speed] {"other":7}' '[te/device/plc1///twin/pump_speed] 42'
# The descriptor declares the fragment, so it is known before any sample (after a restart) and at
# all for a write-only point, which never samples.
CAPSLIT='{"protocol":"modbus","parameter_keys":[{"device":"plc1","point":"pumpSpeed","fragment":"pump_speed"},{"device":"plc1","point":"reset","fragment":"reset_counter"}]}'
LITRESTART="[te/device/main/service/tedge-dot-modbus/ot/capabilities] $CAPSLIT
[te/device/plc1/ot/modbus/status/link] {\"status\":\"connected\",\"type\":\"acme-pump\",\"points\":[\"pumpSpeed\",\"reset\"]}
[te/device/plc1///cmd/parameter_update/c8y-mapper-l1] {\"status\":\"init\",\"operation\":{\"c8y_ParameterUpdate\":{},\"c8y_ParameterUpdate_pump_speed\":{},\"pump_speed\":1500}}"
check_multi "literal: after a restart, a scalar edit of the fragment is one write to its point" \
  "ot-parameter-state ot-command-forward" "$LITRESTART" \
  '[te/device/plc1/ot/modbus/cmd/write-batch/ot--c8y-mapper-l1] {"status":"init","writes":[{"point":"pumpSpeed","value":1500}],"origin":{"command":"parameter_update","set":"pump_speed","value":1500}}'
check "literal: a write-only literal shows its last acknowledged write" ot-parameter-state \
  "[te/device/main/service/tedge-dot-modbus/ot/capabilities] $CAPSLIT"$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--w1] {"status":"successful","results":[{"point":"reset","status":"successful","value":true}]}' \
  '[te/device/plc1///twin/reset_counter] true'
check "literal: a fragment the descriptor no longer declares is cleared" ot-parameter-state \
  "[te/device/main/service/tedge-dot-modbus/ot/capabilities] $CAPSLIT"$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--w1] {"status":"successful","results":[{"point":"reset","status":"successful","value":true}]}'$'\n''[te/device/main/service/tedge-dot-modbus/ot/capabilities] {"protocol":"modbus"}' \
  '[te/device/plc1///twin/reset_counter] '
check_multi "literal: the direct shape set+value is one write" \
  "ot-parameter-state ot-command-forward" \
  "[te/device/main/service/tedge-dot-modbus/ot/capabilities] $CAPSLIT
[te/device/plc1///cmd/parameter_update/l2] {\"status\":\"init\",\"set\":\"reset_counter\",\"value\":true}" \
  '"writes":[{"point":"reset","value":true}],"origin":{"command":"parameter_update","set":"reset_counter","value":true}'
# The shape sent has to match the shape on the device; anything else fails with no writes.
check "literal: a fragment no point has claimed fails" ot-command-forward \
  '[te/device/plc1///cmd/parameter_update/l3] {"status":"init","operation":{"c8y_ParameterUpdate":{},"c8y_ParameterUpdate_unknown_fragment":{},"unknown_fragment":1}}' \
  '"writes":[],"origin":{"command":"parameter_update","set":"unknown_fragment","value":1,"error":"'"'"'unknown_fragment'"'"' is not a literal parameter of this device"}'
check_multi "literal: an object sent for a literal fails" \
  "ot-parameter-state ot-command-forward" \
  "[te/device/main/service/tedge-dot-modbus/ot/capabilities] $CAPSLIT
[te/device/plc1///cmd/parameter_update/l4] {\"status\":\"init\",\"set\":\"pump_speed\",\"parameters\":{\"pumpSpeed\":1}}" \
  '"writes":[],"origin":{"command":"parameter_update","set":"pump_speed","parameters":{"pumpSpeed":1},"error":"'"'"'pump_speed'"'"' is a literal parameter: send a value, not an object"}'
check_multi "literal: a value sent for a set of keys fails" \
  "ot-parameter-state ot-command-forward" \
  "[te/device/plc1/ot/modbus/sample/pumpSpeed] $SLITKEYED
[te/device/plc1///cmd/parameter_update/l5] {\"status\":\"init\",\"operation\":{\"c8y_ParameterUpdate\":{},\"c8y_ParameterUpdate_acme_pump_control_parameters\":{},\"acme_pump_control_parameters\":5}}" \
  '"writes":[],"origin":{"command":"parameter_update","set":"acme_pump_control_parameters","value":5,"error":'
check "literal: a null value fails" ot-command-forward \
  '[te/device/plc1///cmd/parameter_update/l6] {"status":"init","operation":{"c8y_ParameterUpdate":{},"c8y_ParameterUpdate_pump_speed":{},"pump_speed":null}}' \
  '"writes":[],"origin":{"command":"parameter_update","set":"pump_speed","parameters":null,"error":"operation carries no '"'"'pump_speed'"'"' fragment"}'
check "literal: an array value fails" ot-command-forward \
  '[te/device/plc1///cmd/parameter_update/l7] {"status":"init","set":"pump_speed","value":[1]}' \
  '"writes":[],"origin":{"command":"parameter_update","set":"pump_speed","parameters":null,"error":"'"'"'pump_speed'"'"' must be a number, string or bool"}'

# --- ot-command-forward: parameter_update -> write-batch ---
C8YOP='{"status":"init","operation":{"deviceId":"123","c8y_ParameterUpdate":{},"c8y_ParameterUpdate_acme_boiler_v2_control_parameters":{},"acme_boiler_v2_control_parameters":{"temp_u16":4242,"coil_rw":true}},"c8y-mapper":{"on_fragment":"c8y_ParameterUpdate","output":null}}'
check "command-forward: c8y parameter update -> one write-batch with origin + mapper metadata" ot-command-forward \
  "[te/device/plc1///cmd/parameter_update/c8y-mapper-1] $C8YOP" \
  '[te/device/plc1/ot/modbus/cmd/write-batch/ot--c8y-mapper-1] {"status":"init","writes":[{"point":"temp_u16","value":4242},{"point":"coil_rw","value":true}],"origin":{"command":"parameter_update","set":"acme_boiler_v2_control_parameters","parameters":{"temp_u16":4242,"coil_rw":true}},"c8y-mapper":{"on_fragment":"c8y_ParameterUpdate","output":null}}'
check "command-forward: direct parameter update shape" ot-command-forward \
  '[te/device/plc1///cmd/parameter_update/x1] {"status":"init","set":"pump","parameters":{"pump_speed":12}}' \
  '[te/device/plc1/ot/modbus/cmd/write-batch/ot--x1] {"status":"init","writes":[{"point":"pump_speed","value":12}],"origin":{"command":"parameter_update","set":"pump","parameters":{"pump_speed":12}}}'
# A mapped parameter (§4.3) is written as its label; the connector maps it back to the code.
check "command-forward: a label is forwarded unchanged for the connector to map back" ot-command-forward \
  '[te/device/plc1///cmd/parameter_update/x3] {"status":"init","set":"modbus_control_parameters","parameters":{"state":"idle"}}' \
  '[te/device/plc1/ot/modbus/cmd/write-batch/ot--x3] {"status":"init","writes":[{"point":"state","value":"idle"}]'
check_params "command-forward: protocol recorded by ot-parameter-state wins over params" ot-command-forward '' \
  '[te/device/opc1///cmd/parameter_update/x1] {"status":"init","set":"opcua_control_parameters","parameters":{"setpoint":7}}' \
  '[te/device/opc1/ot/opcua/cmd/write-batch/ot--x1]' \
  --context '{"ot-protocol:opc1":"opcua"}'
check "command-forward: unintelligible parameter update forwarded as an empty batch with the error noted" ot-command-forward \
  '[te/device/plc1///cmd/parameter_update/x2] {"status":"init","operation":{"c8y_ParameterUpdate":{}}}' \
  '"writes":[],"origin":{"command":"parameter_update","set":null,"parameters":null,"error":"c8y_ParameterUpdate operation names no parameter set"}'

# The connector echoes `origin` into its results (§6.4), so a terminal result replayed on its
# own — a mapper restarted between the request and the result, its in-memory cache gone — still
# completes the command type the requester asked for. Without this the result is mirrored onto
# ot_write_batch and the Cumulocity operation waits on parameter_update forever.
check "command-result: a replayed result alone routes by the echoed origin" ot-command-result \
  '[te/device/plc1/ot/modbus/cmd/write-batch/ot--c8y-mapper-7] {"status":"successful","results":[{"point":"temp_u16","status":"successful","value":4242}],"origin":{"command":"parameter_update","set":"acme_boiler_v2_control_parameters"}}' \
  '[te/device/plc1///cmd/parameter_update/c8y-mapper-7] {'

# --- ot-command-result: origin.command routes reshaped commands back ---
BINIT='{"status":"init","writes":[{"point":"temp_u16","value":4242}],"origin":{"command":"parameter_update","set":"acme_boiler_v2_control_parameters","parameters":{"temp_u16":4242}},"c8y-mapper":{"on_fragment":"c8y_ParameterUpdate","output":null}}'
BRESULT="[te/device/plc1/ot/modbus/cmd/write-batch/ot--c8y-mapper-1] $BINIT"$'\n'"[te/device/plc1/ot/modbus/cmd/write-batch/ot--c8y-mapper-1] {\"status\":\"successful\",\"results\":[{\"point\":\"temp_u16\",\"status\":\"successful\",\"value\":4242}]}"
check "command-result: batch result completes the originating command type" ot-command-result "$BRESULT" \
  '[te/device/plc1///cmd/parameter_update/c8y-mapper-1] {'
check "command-result: batch result keeps the c8y-mapper metadata" ot-command-result "$BRESULT" \
  '"c8y-mapper":{"on_fragment":"c8y_ParameterUpdate","output":null}'
check "command-result: batch result carries status + per-point results" ot-command-result "$BRESULT" \
  '"status":"successful","results":[{"point":"temp_u16","status":"successful","value":4242}]}'
check_absent "command-result: batch request body (writes) is not echoed" ot-command-result "$BRESULT" \
  '"status":"successful"' '"writes"'
check "command-result: failed batch combines the origin note and the connector reason" ot-command-result \
  '[te/device/plc1/ot/modbus/cmd/write-batch/ot--x2] {"status":"init","writes":[],"origin":{"command":"parameter_update","error":"no parameter set"}}'$'\n''[te/device/plc1/ot/modbus/cmd/write-batch/ot--x2] {"status":"failed","reason":"write-batch request has no writes","results":[]}' \
  '[te/device/plc1///cmd/parameter_update/x2] {"origin":{"command":"parameter_update","error":"no parameter set"},"status":"failed","reason":"no parameter set; write-batch request has no writes","results":[]}'
check "command-result: batch without origin mirrors as ot_write_batch" ot-command-result \
  '[te/device/plc1/ot/modbus/cmd/write-batch/ot--b1] {"status":"successful","results":[]}' \
  '[te/device/plc1///cmd/ot_write_batch/b1] {"status":"successful","results":[]}'
check "registration: advertises the parameter_update capability" ot-registration \
  '[te/device/plc1/ot/modbus/status/link] {"status":"connected"}' \
  '[te/device/plc1///cmd/parameter_update] {}'

# --- the parameter bridge in one mapper: state records the protocol, forward uses it, result completes, state updates the twin ---
CHAIN="[te/device/opc1/ot/opcua/sample/setpoint] {\"device\":\"opc1\",\"protocol\":\"opcua\",\"point\":\"setpoint\",\"mode\":\"typed\",\"datatype\":\"int32\",\"value\":0,\"value_repr\":\"number\",\"raw\":\"0000 0000\",\"quality\":\"good\",\"addr\":{},\"access\":\"read_write\"}
[te/device/opc1///cmd/parameter_update/c8y-mapper-9] {\"status\":\"init\",\"operation\":{\"c8y_ParameterUpdate\":{},\"c8y_ParameterUpdate_opcua_control_parameters\":{},\"opcua_control_parameters\":{\"setpoint\":42}},\"c8y-mapper\":{\"on_fragment\":\"c8y_ParameterUpdate\",\"output\":null}}
[te/device/opc1/ot/opcua/cmd/write-batch/ot--c8y-mapper-9] {\"status\":\"init\",\"writes\":[{\"point\":\"setpoint\",\"value\":42}],\"origin\":{\"command\":\"parameter_update\",\"set\":\"opcua_control_parameters\",\"parameters\":{\"setpoint\":42}},\"c8y-mapper\":{\"on_fragment\":\"c8y_ParameterUpdate\",\"output\":null}}
[te/device/opc1/ot/opcua/cmd/write-batch/ot--c8y-mapper-9] {\"status\":\"successful\",\"results\":[{\"point\":\"setpoint\",\"status\":\"successful\",\"value\":42}]}"
check_multi "parameter bridge: forward targets the protocol the state flow recorded (no params needed)" \
  "ot-parameter-state ot-command-forward ot-command-result" "$CHAIN" \
  '[te/device/opc1/ot/opcua/cmd/write-batch/ot--c8y-mapper-9] {"status":"init","writes":[{"point":"setpoint","value":42}]'
check_multi "parameter bridge: result completes the cloud-bound command" \
  "ot-parameter-state ot-command-forward ot-command-result" "$CHAIN" \
  '[te/device/opc1///cmd/parameter_update/c8y-mapper-9] {'
check_multi "parameter bridge: completed command keeps the mapper metadata and result" \
  "ot-parameter-state ot-command-forward ot-command-result" "$CHAIN" \
  '"status":"successful","results":[{"point":"setpoint","status":"successful","value":42}]}'
check_multi "parameter bridge: acknowledged write updates the twin, no ot_write_batch echo" \
  "ot-parameter-state ot-command-forward ot-command-result" "$CHAIN" \
  '[te/device/opc1///twin/opcua_control_parameters] {"setpoint":42}' --absent 'ot_write_batch'

# --- ot-command-forward (thin-edge cmd -> connector write) ---
check "command-forward: init forwarded" ot-command-forward \
  '[te/device/plc1///cmd/ot_write/abc] {"status":"init","point":"coil_rw","value":true}' \
  '[te/device/plc1/ot/modbus/cmd/write/ot--abc] {"status":"init","point":"coil_rw","value":true}'
check_empty "command-forward: non-init ignored" ot-command-forward \
  '[te/device/plc1///cmd/ot_write/abc] {"status":"successful","point":"coil_rw"}'
# ot_call_method -> call-method: the arguments pass through, the outputs come back.
check_params "command-forward: ot_call_method -> call-method with its arguments" ot-command-forward 'protocol = "opcua"' \
  '[te/device/Pump01///cmd/ot_call_method/m1] {"status":"init","point":"setOperatingLevel","arguments":[75]}' \
  '[te/device/Pump01/ot/opcua/cmd/call-method/ot--m1] {"status":"init","point":"setOperatingLevel","arguments":[75],"origin":{"request":{"point":"setOperatingLevel","arguments":[75]}}}'
# c8y_CallMethod without `arguments`: the mapper renders the missing field as "".
check_params "command-forward: call-method arguments \"\" (c8y_CallMethod without arguments) become []" ot-command-forward 'protocol = "opcua"' \
  '[te/device/Pump01///cmd/ot_call_method/m3] {"status":"init","point":"startPump","arguments":""}' \
  '{"status":"init","point":"startPump","arguments":[],'
check_params "command-forward: call-method without arguments gets []" ot-command-forward 'protocol = "opcua"' \
  '[te/device/Pump01///cmd/ot_call_method/m4] {"status":"init","point":"startPump"}' \
  '{"status":"init","point":"startPump","arguments":[],'
check_params "command-forward: call-method arguments null become []" ot-command-forward 'protocol = "opcua"' \
  '[te/device/Pump01///cmd/ot_call_method/m5] {"status":"init","point":"startPump","arguments":null}' \
  '{"status":"init","point":"startPump","arguments":[],'
check_params "command-forward: call-method arguments that are not an array reach the connector unchanged" ot-command-forward 'protocol = "opcua"' \
  '[te/device/Pump01///cmd/ot_call_method/m6] {"status":"init","point":"setOperatingLevel","arguments":"60"}' \
  '"arguments":"60"'
check_params "command-forward: call-method keeps an existing origin next to the request copy" ot-command-forward 'protocol = "opcua"' \
  '[te/device/Pump01///cmd/ot_call_method/m7] {"status":"init","point":"startPump","origin":{"trace":"t1"}}' \
  '"origin":{"trace":"t1","request":{"point":"startPump","arguments":[]}}'
# The completed command carries what was called and what came back: the shape a mapper result
# fragment (`c8y_CallMethod.outputs = "${.payload.outputs}"`) reads.
CALL_INIT='[te/device/Pump01/ot/opcua/cmd/call-method/ot--c8y-mapper-9] {"status":"init","point":"setOperatingLevel","arguments":[60],"c8y-mapper":{"on_fragment":"c8y_CallMethod"},"origin":{"request":{"point":"setOperatingLevel","arguments":[60],"c8y-mapper":{"on_fragment":"c8y_CallMethod"}}}}'
CALL_DONE='[te/device/Pump01/ot/opcua/cmd/call-method/ot--c8y-mapper-9] {"status":"successful","point":"setOperatingLevel","outputs":[60],"origin":{"request":{"point":"setOperatingLevel","arguments":[60],"c8y-mapper":{"on_fragment":"c8y_CallMethod"}}}}'
CALL_TOPIC='[te/device/Pump01///cmd/ot_call_method/c8y-mapper-9]'
for field in '"status":"successful"' '"point":"setOperatingLevel"' '"arguments":[60]' \
             '"c8y-mapper":{"on_fragment":"c8y_CallMethod"}' '"outputs":[60]'; do
  check "command-result: completed call-method carries $field" ot-command-result \
    "$CALL_INIT"$'\n'"$CALL_DONE" "$field"
  check "command-result: replayed call-method (no init) restores $field" ot-command-result \
    "$CALL_DONE" "$field"
done
check_absent "command-result: completed call-method drops the origin.request copy" ot-command-result \
  "$CALL_INIT"$'\n'"$CALL_DONE" "$CALL_TOPIC" '"request"'
check_absent "command-result: replayed call-method drops the origin.request copy" ot-command-result \
  "$CALL_DONE" "$CALL_TOPIC" '"request"'
for field in '"status":"failed"' '"arguments":[]' '"reason":"unknown point"'; do
  check "command-result: failed call-method carries $field" ot-command-result \
    '[te/device/Pump01/ot/opcua/cmd/call-method/ot--m8] {"status":"failed","point":"nope","reason":"unknown point","origin":{"request":{"point":"nope","arguments":[]}}}' \
    "$field"
done
check_multi "command-result: call-method outputs complete the ot_call_method command" \
  "ot-command-forward ot-command-result" \
  '[te/device/Pump01///cmd/ot_call_method/m2] {"status":"init","point":"startPump"}
[te/device/Pump01/ot/opcua/cmd/call-method/ot--m2] {"status":"successful","point":"startPump","outputs":[true]}' \
  '[te/device/Pump01///cmd/ot_call_method/m2] {"status":"successful","point":"startPump","outputs":[true]'
# Management verbs change one connector instance's configuration, so they go to its service topic
# (contract §6.3) — the named `service`, else the packaged tedge-dot-<protocol> — with the entity
# the command was issued on recorded in origin.device for ot-command-result.
check "command-forward: set-config init forwarded to the default service" ot-command-forward \
  '[te/device/main///cmd/ot_set_config/cfg1] {"status":"init","target":"connector","config":{"poll_interval":"5s"}}' \
  '[te/device/main/service/tedge-dot-modbus/ot/cmd/set-config/ot--cfg1] {"status":"init","target":"connector","config":{"poll_interval":"5s"},"origin":{"device":"main"}}'
check "command-forward: define-device init forwarded to the service it names" ot-command-forward \
  '[te/device/main///cmd/ot_define_device/d1] {"status":"init","service":"plant-a","device":{"name":"plc-9"}}' \
  '[te/device/main/service/plant-a/ot/cmd/define-device/ot--d1] {"status":"init","device":{"name":"plc-9"},"origin":{"device":"main"}}'
check "command-forward: remove-device keeps the requester's origin and adds the entity" ot-command-forward \
  '[te/device/gw1///cmd/ot_remove_device/r1] {"status":"init","device":"plc-9","origin":{"ticket":7}}' \
  '[te/device/main/service/tedge-dot-modbus/ot/cmd/remove-device/ot--r1] {"status":"init","device":"plc-9","origin":{"ticket":7,"device":"gw1"}}'
check_empty "command-forward: a service that is not a topic level is not forwarded" ot-command-forward \
  '[te/device/main///cmd/ot_define_device/d2] {"status":"init","service":"+","device":{"name":"plc-9"}}'
# The default follows the protocol the command targets: the one ot-parameter-state recorded for
# the entity, else params.protocol.
check_params "command-forward: management command naming no service goes to tedge-dot-<recorded protocol>" ot-command-forward '' \
  '[te/device/gw1///cmd/ot_set_config/cfg2] {"status":"init","target":"connector","config":{"poll_interval":"5s"}}' \
  '[te/device/main/service/tedge-dot-opcua/ot/cmd/set-config/ot--cfg2]' \
  --context '{"ot-protocol:gw1":"opcua"}'
check_empty "command-forward: non-ot command ignored" ot-command-forward \
  '[te/device/plc1///cmd/restart/abc] {"status":"init"}'

# --- ot-command-result (connector result -> thin-edge cmd) ---
check "command-result: successful mirrored" ot-command-result \
  '[te/device/plc1/ot/modbus/cmd/write/abc] {"status":"successful","point":"coil_rw","value":true}' \
  '[te/device/plc1///cmd/ot_write/abc]'
check "command-result: opcua result mirrored (generic)" ot-command-result \
  '[te/device/opc1/ot/opcua/cmd/write/xyz] {"status":"successful","point":"setpoint","value":42}' \
  '[te/device/opc1///cmd/ot_write/xyz]'
check "command-result: set-config result on a service topic mirrored onto main" ot-command-result \
  '[te/device/main/service/tedge-dot-modbus/ot/cmd/set-config/ot--cfg1] {"status":"successful"}' \
  '[te/device/main///cmd/ot_set_config/cfg1]'
check "command-result: management result completes the command on the echoed origin.device" ot-command-result \
  '[te/device/main/service/plant-a/ot/cmd/remove-device/ot--r1] {"status":"successful","origin":{"device":"gw1"}}' \
  '[te/device/gw1///cmd/ot_remove_device/r1]'
check "command-result: an origin.device that is not a topic level falls back to main" ot-command-result \
  '[te/device/main/service/plant-a/ot/cmd/remove-device/ot--r2] {"status":"successful","origin":{"device":"#"}}' \
  '[te/device/main///cmd/ot_remove_device/r2]'
check_empty "command-result: init not mirrored (no loop)" ot-command-result \
  '[te/device/plc1/ot/modbus/cmd/write/ot--abc] {"status":"init","point":"coil_rw","value":true}'
check "command-result: c8y-mapper metadata preserved in result" ot-command-result \
  $'[te/device/plc1/ot/modbus/cmd/write/ot--abc] {"status":"init","point":"coil_rw","value":true,"c8y-mapper":{"on_fragment":"c8y_SetCoil","output":null}}\n[te/device/plc1/ot/modbus/cmd/write/ot--abc] {"status":"successful","point":"coil_rw","value":true}' \
  '"c8y-mapper":{"on_fragment":"c8y_SetCoil","output":null}'

# --- ot-registration: the ot_call_method capability of devices with methods (descriptor `methods`) ---
CAPS='[te/device/main/service/tedge-dot-opcua-pump/ot/capabilities] {"protocol":"opcua","command_verbs":["write","call-method"],"methods":[{"device":"Pump01","point":"startPump","address":{"object_id":"ns=2;i=6","method_id":"ns=2;i=25"}},{"device":"Pump01","point":"setOperatingLevel","name":"Set level","address":{"object_id":"ns=2;i=6","method_id":"ns=2;i=27","inputs":["int64"]}}]}'
CAPS_NONE='[te/device/main/service/tedge-dot-opcua-pump/ot/capabilities] {"protocol":"opcua","command_verbs":["write","call-method"]}'
LINK='[te/device/Pump01/ot/opcua/status/link] {"status":"connected"}'
METHODS='[te/device/Pump01///cmd/ot_call_method] {"methods":[{"point":"startPump","address":{"object_id":"ns=2;i=6","method_id":"ns=2;i=25"}},{"point":"setOperatingLevel","name":"Set level","address":{"object_id":"ns=2;i=6","method_id":"ns=2;i=27","inputs":["int64"]}}]}'
check "registration: methods from the descriptor are advertised once the device registers" ot-registration \
  "$CAPS"$'\n'"$LINK" "$METHODS"
check "registration: a registered device gets its methods when the descriptor arrives" ot-registration \
  "$LINK"$'\n'"$CAPS" "$METHODS"
check_count "registration: an unchanged descriptor republishes nothing" ot-registration \
  "$LINK"$'\n'"$CAPS"$'\n'"$CAPS" '///cmd/ot_call_method]' 1
# One publish with the methods, then one empty retained message clearing them.
check_count "registration: methods removed from the descriptor clear the capability" ot-registration \
  "$LINK"$'\n'"$CAPS"$'\n'"$CAPS_NONE" '[te/device/Pump01///cmd/ot_call_method]' 2
check_absent "registration: a device without methods gets no ot_call_method" ot-registration \
  "$CAPS"$'\n''[te/device/plc1/ot/modbus/status/link] {"status":"connected"}' \
  '[te/device/plc1//]' 'plc1///cmd/ot_call_method'

echo
echo "flows: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
