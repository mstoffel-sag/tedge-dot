# The OT Connector Contract

| Field | Value |
| --- | --- |
| Status | **Normative draft** |
| Version | 0.6.0 |
| Date | 2026-12-17 |
| Schemas | [schemas/](schemas/) · [asyncapi.yaml](asyncapi.yaml) |

This document defines the **OT Connector Contract**: the protocol-neutral interface every
connector exposes to the rest of thin-edge.io. It is the single source of truth that the
[SDK](../sdk/connector-sdk.md), the [connector specs](../connectors/), the
[flows](../flows/), and the [conformance suite](../conformance/conformance-suite.md) all
build on.

The keywords **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** are used as in
RFC 2119.

> **This contract is protocol-agnostic.** A protocol defines only the shape of three configuration
> objects: `connection`, `device.protocol_address` and `point.address` (§3.2). Modbus is used
> throughout as a running example; read *register*, *coil* or *unit id* as "this protocol's
> equivalent".

This document holds the rules. How to use a feature is in the guides it links to, and why it works
that way is in the [RFCs](../rfc/).

---

## 1. Concepts and terminology

| Term | Meaning |
| --- | --- |
| **Connector** | A running instance of `tedge-dot` using one protocol module. |
| **Protocol module** | The protocol-specific code (e.g. Modbus) implementing the `Connector` trait. |
| **Device** | A physical/logical field device the connector talks to (a PLC, a meter, an OPC-UA server). Maps to a thin-edge entity. |
| **Point** | A single readable/writable datum on a device (a register, a coil, an OPC-UA node, a CAN signal). |
| **Sample** | The result of reading a point once, published as a *sample envelope*. |
| **Mode** | Per-point output selection: `raw` (bytes) or `typed` (decoded primitive). |
| **Capability** | A declared feature a connector supports (a point kind, a mode, a command verb). |

A connector manages **one or more devices**; each device has **one or more points**. The
connector reads points (by polling and/or subscription), publishes **samples**, accepts
**commands** (e.g. writes), and reports **status**.

## 2. Topic conventions

All topics live under the thin-edge.io entity tree so the local mapper and flows pick them
up naturally. `<device>` is the thin-edge entity id segment for the device
(e.g. `plc-1`); `<protocol>` is the protocol module id (e.g. `modbus`).

| Purpose | Direction | Topic | Retained |
| --- | --- | --- | --- |
| Sample (read result) | connector → broker | `te/device/<device>/ot/<protocol>/sample/<point>` | no |
| Measurement (grouped output only, §5.5) | connector → broker | `te/device/<device>///m/<type>` | no |
| Measurement units (grouped output only, §5.5) | connector → broker | `te/device/<device>///m/<type>/meta` | yes |
| Connector status | connector → broker | `te/device/main/service/<service>/status/health` | yes |
| Device link status | connector → broker | `te/device/<device>/ot/<protocol>/status/link` | yes |
| Capability descriptor | connector → broker | `te/device/main/service/<service>/ot/capabilities` | yes |
| Command request | requester → broker | `te/device/<device>/ot/<protocol>/cmd/<verb>/<id>` | yes |
| Command result | connector → broker | `te/device/<device>/ot/<protocol>/cmd/<verb>/<id>` | yes |
| Management command request | requester → broker | `te/device/main/service/<service>/ot/cmd/<verb>/<id>` | yes |
| Management command result | connector → broker | `te/device/main/service/<service>/ot/cmd/<verb>/<id>` | yes |

Notes:

- `<service>` is the connector service name (`[connector] service_name`, default
  `tedge-dot-<protocol>`). It addresses the connector's management commands (§6.3), so it
  must be unique on the broker and cannot be changed by `set-config`.
- Samples MUST NOT be retained; they are time series.
- Status, capability, and command messages MUST be retained so late subscribers and the
  command state machine observe the latest state.
- Command request and result share a topic; the **payload `status` field** carries the
  state-machine transitions defined in §6.

> Flows are responsible for re-publishing samples into the standard
> `te/device/<device>///m|e|a/...` topics. The connector itself MUST NOT publish to the `e/` or
> `a/` channels, and publishes to `m/` only in grouped output (§5.5), where the SDK runtime does
> it; a protocol module never does.

## 3. Configuration model

Configuration is TOML: a **connector** section, a **connection** section, and a list of
**devices**, each with a list of **points**. Only the objects marked *protocol-specific* change
shape from one protocol to the next (§3.2).

```toml
# /etc/tedge/plugins/ot/<protocol>.toml   (protocol-neutral skeleton)

[connector]
protocol      = "<protocol>"    # protocol module id (MUST match a compiled-in module)
service_name  = "tedge-dot-modbus"
poll_interval = "2s"            # default poll interval (duration string); per-point override allowed
sampling_interval = "500ms"     # optional: default sampling interval of pushed points (§3.1); else poll_interval
log_level     = "info"
operation_timeout = "30s"       # optional: upper bound on one protocol-module call (§8.1)
stall_timeout     = "120s"      # optional: restart the connector if its loop stops moving (§8.1)
# optional: where bare point-library names are looked up (§3.4); shown with its default
point_library_path = ["/etc/tedge/plugins/ot/points.d", "/usr/share/tedge-dot/points.d"]
report        = { max_interval = "30m" }  # optional: default reporting policy for every point (§5.3)
output        = "single"        # optional: "single" (default) or "group" (§5.5)
measurement   = { type = "c8y_Sensor", point_separator = "." }  # optional: measurement naming in grouped output (§5.5)
grouping      = { by = "time" }            # optional: default grouping policy in grouped output (§5.5)
max_inflight  = 4               # optional: requests in flight to one endpoint (§5.6)
max_inflight_total = 32         # optional: requests in flight across all endpoints (§5.6)

[mqtt]
host = "127.0.0.1"
port = 1883

# Protocol-specific shared connection defaults. Shape defined by each connector spec.
[connection]
# ...

[[device]]
name     = "<device-name>"      # -> te/device/<device-name>
type     = "<device-type>"      # optional; what this device IS (§3.1), else from its library
protocol_address = { } # protocol-specific: how to reach this device. Shape per connector spec.
poll_interval = "2s"            # optional per-device override
sampling_interval = "500ms"     # optional per-device override (pushed points only)
default_mode  = "typed"         # optional; default output mode for this device's points
points_from   = []              # optional; point libraries to inherit points from, in order (§3.4)
enabled       = true            # optional; false keeps the definition but leaves the device out (§3.3)
report        = { on_change = true }  # optional: default reporting policy for this device's points (§5.3)
measurement   = { type = "c8y_Sensor" }   # optional: this device's measurement naming (§5.5)
grouping      = { by = "frame", window = "500ms" }  # optional: this device's grouping policy (§5.5)
max_inflight  = 2               # optional: requests in flight to this device's endpoint (§5.6)
meta          = { registration = { device_marker = false } }  # optional, free-form: echoed on the link status for flows (§8)

  [[device.point]]
  id       = "<point-id>"       # unique within the device; appears in topics
  mode     = "typed"            # "raw" | "typed" (inherits device.default_mode if omitted)
  datatype = "float32"          # required when mode = "typed"; see §4
  endianness    = "big"         # byte order: "big" | "little" (typed only)
  word_order    = "big"         # multi-word order: "big" | "little" (typed only)
  poll_interval = "1s"          # optional per-point override
  sampling_interval = "200ms"   # optional: how often the source samples this point when pushed (§3.1)
  address  = { } # protocol-specific: how to address this point. Shape per connector spec.
  access   = "read"             # "read" | "write" | "read_write" | "call_method" (default "read")
  unit     = "raw"              # optional free-form hint passed through in the sample
  name     = "<short label>"    # optional human-readable label (§3.1); the id stays an identifier
  description = "<what this signal is>"  # optional longer explanation (§3.1)
  transform = { multiplier = 1, divisor = 1, decimal_shift = 0, offset = 0 } # optional linear scale
  # map = { cases = [{ eq = 0, to = "stopped" }, { eq = 1, to = "running" }], default = "unknown" } # optional (§4.3)
  report   = { deadband = 0.5, min_interval = "10s" }  # optional reporting policy (§5.3)
  grouping = { by = "time" }    # optional grouping policy in grouped output (§5.5)
  sample   = true               # optional: in grouped output, still publish samples (§5.5)
  enabled  = true               # optional; false keeps the definition but leaves the point out (§3.3)
```

The [connector specs](../connectors/) have complete examples.

**Reloading.** The long-running service applies changed configuration without a restart: on SIGHUP,
and on its own when a config file or a point library it references changes. Changes are polled
every `TEDGE_DOT_CONFIG_WATCH_INTERVAL` (default `2s`) and applied once they have settled;
`run --no-watch` (or the variable set to `0`) leaves SIGHUP as the only trigger. Both triggers run the same reload. A new file starts a connector
and a removed one stops it. Every other connector re-reads its file and applies what changed,
keeping the configuration it has when the file cannot be used.

### 3.1 Common (protocol-neutral) point fields

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | yes | Unique within the device; used in `sample/<point>` and `cmd` topics. |
| `mode` | `"raw"` \| `"typed"` | no | Inherits `device.default_mode`, else `"typed"`. |
| `datatype` | string | when `typed` | One of §4's primitive types. |
| `endianness` | `"big"` \| `"little"` | no | Byte order for `typed`; default `"big"`. |
| `word_order` | `"big"` \| `"little"` | no | Word order for multi-word `typed`; default `"big"`. |
| `poll_interval` | duration string | no | Overrides the device/connector default. |
| `sampling_interval` | duration string | no | How often the *source* samples a point delivered by push. See *Sampling interval* below. |
| `access` | `"read"` \| `"write"` \| `"read_write"` \| `"call_method"` | no | Default `"read"`. See *Access* below. |
| `unit` | string | no | Opaque hint echoed into the sample for flows. |
| `name` | string | no | Short human-readable label; the `id` stays an identifier. Feeds a parameter's title (§5.2) and `point_labels` (§7). |
| `description` | string | no | Longer explanation of the signal. Feeds a parameter's description and `point_labels` (§7). |
| `transform` | object | no | Linear scale; see §4.2. |
| `map` | object | no | Value map: codes to labels, ranges to bands, text to numbers; see §4.3. |
| `report` | object | no | Reporting policy (report by exception); see §5.3. |
| `meta` | object | no | Free-form signal metadata, echoed verbatim in every sample and not interpreted by the protocol module. Read for the measurement name (`meta.measurement`, or `false` for none, §5.5), alarms and events (`meta.alarm`, `meta.event`) and parameters (`meta.parameter`, §5.2). |
| `subscribe` | boolean | no | Default `true`. `false` keeps the point polled even when the connector supports push delivery. |
| `grouping` | object | no | Grouping policy in grouped output; see §5.5. |
| `sample` | boolean | no | In grouped output, whether the point publishes samples; unset, the runtime decides. See §5.5. |
| `enabled` | boolean | no | Default `true`. `false` keeps the definition but leaves the point out of the device (§3.3). |
| `address` | object | yes | **Protocol-specific**; shape defined by the connector spec. |

**Access.** `access` states what the connector may do with the point:

| `access` | Read (poll, subscribe, heartbeat) | `write`, `write-batch` | `call-method` |
| --- | --- | --- | --- |
| `"read"` (default) | yes | no | no |
| `"write"` | no | yes | no |
| `"read_write"` | yes | yes | no |
| `"call_method"` | no | no | yes |

A point that cannot be read is never polled, subscribed or read for a heartbeat, so it never
publishes a sample. A `"call_method"` point is a protocol operation, such as an OPC UA method,
and not a value: it is never a parameter (§5.2) and declares none of the value fields (§3.3).
Only a connector listing `call-method` in its capability descriptor (§7) accepts such points.

`name` and `description` are published once, in the capability descriptor (§7), and not in
samples. `meta.parameter.title` and `meta.parameter.description` override them for a parameter.

**Sampling interval.** A point delivered by push is not polled, but its source may sample it on a
timer, as an OPC UA server does for a monitored item. The runtime takes the first
`sampling_interval` set on the point, its device or `[connector]`, and otherwise the point's
effective `poll_interval`; a `sampling_interval` at any level wins over every `poll_interval`.
`"0"` asks the source for its fastest rate and is never a default. The value reaches the module as
`PointRef::interval`. A source without a sampling timer (an SNMP trap, a CAN frame) ignores it, and
it never changes the polling schedule. To limit how often a point is *published*, use
`report.min_interval` (§5.3).

#### The device `type`

`[[device]] type` names the **device type**: what the device's point list describes, as opposed to
where to reach it. It is optional; a device without one inherits it from its point libraries
(§3.4). It names the device's parameter sets (§5.2), which are tenant-wide identifiers in the
cloud, and the entity type a registration flow assigns. A connector MUST therefore echo it in every
sample (§5) and on the link status (§8). Nothing else in the runtime interprets it.

### 3.2 Protocol-specific fields

`device.protocol_address`, `connection`, and `point.address` are **opaque to the contract**:
their shape is defined by each [connector spec](../connectors/). The contract only requires
that they are objects and that each connector documents and schema-validates them. A point
library's `namespaces` (§3.4) is the one protocol-specific key outside them.

### 3.3 Validation rules

The rules apply to the **resolved** point, after every `points_from` reference has been merged
(§3.4), unless they say otherwise. The vectors in [test-vectors/config](test-vectors/config/) pin
them; every implementation runs them.

**Points and names**

- A point with `mode = "typed"` MUST declare a `datatype`, unless its connector spec says its
  address implies one (a Modbus coil or discrete input is a `bool`; a PROFIBUS bit field is read as a
  `bool`, or a number for more than one bit). Every implementation of that connector MUST then accept
  the point without one.
- A point with `mode = "raw"` MUST NOT be rejected for missing `datatype`; decoding fields
  are ignored.
- `id` MUST be unique within a device. Across the sources a device collects its points from (§3.4)
  a repeated `id` is an override; within one source (one point library, or the device's own
  `[[device.point]]` list) it is an error.
- A device `name` MUST be unique within a connector, and a connector MUST reject a repeated one.
- A device `type`, where present, MUST be a non-empty string; a blank one MUST be rejected.

**Values**

- A setting of the wrong type is an error, never read as its default: a non-string
  `protocol`, `service_name`, `log_level`, `operation_timeout` or `stall_timeout`, an
  `[mqtt] port` that is not an integer from 1 to 65535, and a `point_library_path` or
  `points_from` that is not an array. An `operation_timeout` of `"0"` is an error. A timeout string
  that is not a duration only warns and uses the default.
- A field's value MUST be valid wherever the definition is written (inline, as a patch of a library
  point, in a library, on a disabled point). An invalid one MUST be rejected at load, naming the
  point (or device, or `[connector]`) and the field:
  - `mode`, `datatype`, `endianness`, `word_order`, `access` and `default_mode` spelt exactly as
    listed;
  - `poll_interval` a duration, and `unit`, `name` and `description` strings;
  - `address`, `transform` and `meta` tables, with numbers in `transform` (`decimal_shift` a 32-bit
    integer);
  - `subscribe` and `enabled` booleans;
  - a `map` table of valid shape and output types (§4.3). Its checks against the point's `mode` and
    `datatype` apply to the resolved point.
- Duration strings follow the thin-edge convention (`"500ms"`, `"2s"`, `"5m"`): a decimal
  number and an optional unit (`ms` in whole milliseconds, `s`, `m` or `h`; none means seconds),
  optionally surrounded by whitespace. Signs, exponents and `inf`/`nan` are not durations.
- A key the contract does not define MUST be rejected, naming the key, its table and the closest
  known key when there is one. This covers the top level, `[connector]`, `[mqtt]`, every
  `[[device]]` (a disabled one included), a point (inline or in a library), its `transform`, its
  `map` and the map's `cases`, and `[library]`. The protocol-specific objects (§3.2) are checked by
  the connector's own schema, and `meta` is free-form.

**Disabled devices and points**

- `enabled` MUST be a boolean in every definition that carries it (default `true`).
- A device with `enabled = false` is **not loaded**: the connector MUST NOT connect to, poll,
  describe or answer commands for it, and MUST NOT read anything else about it, its point libraries
  included; only the names of its keys are checked. Its `name` still counts towards uniqueness, and
  `set-config` (§6.3, target `device:<name>`) can switch it on again. A device switched off by
  a reload or a restart is left like a removed one: no longer polled or answered for, with its retained
  link status (§8) not cleared.
- A point with `enabled = false` is **left out of its device**, as if it were not configured: the
  connector MUST NOT read, subscribe to, write or describe it, and it appears in nothing the
  connector publishes. A later definition can switch a point back on, and
  `{ id = "<point-id>", enabled = false }` switches off a point a library supplies (§3.4). A
  disabled point is exempt from the completeness rules (an `address`, a `datatype` when typed), but
  what it declares MUST still be valid.

**Method points**

- A `"call_method"` point (§3.1) MUST NOT declare `mode`, `datatype`, `endianness`,
  `word_order`, `transform`, `map`, `poll_interval`, `sampling_interval`, `subscribe`, `report`
  or `meta.parameter`. Settings it only inherits from its device or `[connector]` are allowed.
- A configuration with a `"call_method"` point MUST be rejected when the connector does not list
  `call-method` in its `command_verbs` (§7).

### 3.4 Point libraries

A **point library** is the point list of one device type in its own file, without connection
information. [RFC 0004](../rfc/0004-point-libraries.md) explains the design.

```toml
# /usr/share/tedge-dot/points.d/modbus/acme-meter-v2.toml
[library]
protocol    = "modbus"          # MUST match the referencing connector's protocol
type        = "acme-meter-v2"   # optional; the device type these points describe (§3.1)
description = "ACME meter, firmware 2.x"   # optional, informational
version     = "2.1"                        # optional, informational
# namespaces = [...]            # optional, protocol-specific: see "Library address settings"

[[point]]                       # exactly the point fields of §3.1/§3.2
id       = "boiler_temp"
datatype = "float32"
address  = { table = "holding", address = 7, count = 2 }
```

A device references one or more, in order, and declares only what is per-instance:

```toml
[[device]]
name             = "plc-1"
protocol_address = { transport = "tcp", host = "192.168.0.10", port = 502, unit_id = 1 }
points_from      = ["acme-meter-v2", "site-extras"]
```

A library holds **only** `[library]` and `[[point]]`. A file that also carries `connector`,
`mqtt`, `connection` or `device` MUST be rejected as a library.

#### Resolution

A `points_from` entry is either a **name** or a **path**; an entry containing `/`, or ending
in `.toml`, is a path, and a relative path resolves against the directory of the referencing
configuration file. A name is resolved as `<dir>/<protocol>/<name>.toml` in each directory
of the **library search path**, first match winning:

| Precedence | Directory | For |
| --- | --- | --- |
| 1 | `/etc/tedge/plugins/ot/points.d` | a site's own libraries; shadow packaged ones of the same name |
| 2 | `/usr/share/tedge-dot/points.d` | libraries shipped by a package |

`[connector] point_library_path` (an array of directories, relative ones resolved against the
configuration file's directory) **replaces** that default path. It MUST name at least one
directory; an empty or unusable list is a configuration error and MUST NOT be read as if the key
were absent. Where the key *is* absent, the `TEDGE_DOT_POINT_LIBRARY_PATH` environment variable
(colon-separated) replaces the default path instead.

#### Ordering and overrides

Points are collected in order, each library as listed and then the device's own inline points. A
definition whose `id` already exists **patches** the one collected so far:

- `meta`, `transform`, `report` and `grouping` are merged key by key (recursively for `meta`);
- `map` (§4.3) is **replaced** whole, and `map = {}` removes an inherited map;
- every other field, `address` included, is **replaced** when the overriding definition
  declares it;
- a field the override does not mention keeps its inherited value.

A definition that only ever appears as a patch, with no library supplying the rest, is rejected for
the fields it is missing.

#### The device type a library declares

A device that does not declare its own `type` inherits it from the **first** library in
`points_from` that declares one. A library that declares no `type` contributes none; its file name
is not used instead.

#### Library address settings

`[library] namespaces` is the one protocol-specific library key today: OPC UA's namespace table
(OPC UA connector spec §3.9). The loader does not interpret it. Every resolved point remembers the
`[library]` table of the library its `address` came from, and a connector reads its protocol's
settings from there. A definition that replaces the address also replaces that origin, so an inline
address counts as the device's own. The origin is never written back to a persisted configuration
and never appears in a sample.

#### Relationship to the rest of the contract

Resolution happens when the configuration is **loaded**, so modules, flows, the descriptor and
samples see no difference between an inherited point and an inline one. The configuration document
the runtime keeps for the management verbs (§6.3) retains the `points_from` reference, so persisting
it never writes a library's points into the operator's file. `define-device` MAY define a device from
connection information and a reference alone.

A connector MUST report an unresolvable reference as a configuration error naming what it
looked for; it MUST NOT silently resolve a device to zero points. A library with an empty or missing
`point` list is rejected.

**Trust boundary.** A configuration file is written by whoever administers the device; a command
comes from the broker. Therefore:

- A library reference *introduced* by a management command (§6.3) MUST be a name, never a path, and
  MUST be refused before the path is opened.
- **Local-only settings** are protocol settings that name files on the gateway (a password file, a
  PKI directory, a client certificate) or relax security. A module declares them by key. A
  management command that adds, changes or removes one, anywhere in `[connection]` or in a device's
  `protocol_address`, MUST be refused before anything is written, with a reason naming the key but
  not its value. Removing a whole device is allowed. The OPC UA and SNMP connectors declare theirs
  in their specifications.
- Only what the command changes is judged: path references and local-only values the configuration
  already has stay valid. A connector MUST therefore compare the patched document against the one it
  held.

## 4. Datatypes (typed mode)

In `typed` mode the module applies **only** primitive decoding, to this closed set of datatypes:

| `datatype` | Meaning | JSON `value` type |
| --- | --- | --- |
| `bool` | single boolean (e.g. a Modbus coil/discrete input, a digital signal) | boolean |
| `int8` / `uint8` | 8-bit integer | number |
| `int16` / `uint16` | 16-bit integer | number |
| `int32` / `uint32` | 32-bit integer | number |
| `int64` / `uint64` | 64-bit integer | number (see §4.1) |
| `float32` | IEEE-754 single | number |
| `float64` | IEEE-754 double | number |
| `string` | fixed-length text (encoding declared per connector) | string |
| `bytes` | opaque byte run (always emitted as hex) | string (hex) |

- **Endianness** (`endianness`) selects byte order within the smallest addressable unit.
- **Word order** (`word_order`) selects the order of multi-word reads when a value spans more
  than one of the protocol's native words, such as two 16-bit registers. Protocols whose values are
  not word-addressed ignore it.
- A module MUST NOT apply renaming, unit conversion, thresholding, rounding or thin-edge JSON
  shaping, and MUST NOT filter samples. Scaling and mapping are declared per point (`transform`,
  §4.2; `map`, §4.3), as is the reporting policy (§5.3), and their rules are owned by the SDK.
- A connector MAY support two refinements, and MUST then declare them in its spec: **bit-field
  extraction** (start bit and bit count within a word), and selecting **one primitive out of a
  structured value** (a structure's field or an array's element, for OPC UA `address.field` and
  `address.index`). The selected primitive is published like any other typed value. A structured
  value is never published whole in `typed` mode, and no other refinement is allowed.

### 4.1 64-bit integers

`int64`/`uint64` values that exceed JavaScript's safe integer range (`2^53 - 1`) MUST be
emitted as a JSON **string** in `value`, and the connector MUST set `value_repr: "string"`
in the sample (see §5). Flows can then parse with `BigInt`. Values within the safe range
MAY be emitted as numbers with `value_repr: "number"`.

### 4.2 Per-point linear transform

A point MAY declare a `transform`. On reads the module calls the SDK's helper on the decoded
**numeric** value, immediately after primitive decode and bit-field extraction, and MUST NOT apply
any other scaling, offset or rounding:

```
out = (value * multiplier * 10^decimal_shift / divisor) + offset
```

| Field | Default | Notes |
| --- | --- | --- |
| `multiplier` | `1` | |
| `divisor` | `1` | A `0` divisor is treated as `1`, on reads and writes. |
| `decimal_shift` | `0` | Power-of-ten shift (e.g. `-3` divides by 1000). |
| `offset` | `0` | Added last. |

It applies **only** to `number` values, and is a no-op in `raw` mode. The scaled value is what the
sample's `value` carries; `raw` remains the unmodified wire bytes.

**Writes** run the transform in reverse. A write carries engineering units (§6.2), and the SDK
converts it once, on every write path (`write`, each entry of `write-batch`, the CLI `write`);
connectors never do. A value map (§4.3) is reversed first.

```
raw = (value - offset) * divisor / (multiplier * 10^decimal_shift)
```

- Only `number` values of `typed` points are inverted; `bool` and `string` values, and `raw`
  writes, pass through unchanged.
- For an integer `datatype`, bit-field points included, the result is rounded to the nearest
  integer, ties away from zero: `21.5` with `multiplier = 0.1` writes `215`. Float datatypes are not
  rounded, so a writable point whose device value is an integer must declare that integer
  `datatype`.
- A result outside the `datatype`'s range fails the write rather than wrapping.
- A scale `multiplier * 10^decimal_shift` of `0`, or a result that is not finite, fails the write
  with a reason, and nothing is sent to the device.

### 4.3 Value mapping

A point MAY declare a `map` that converts its value between the device's representation and
the one its samples carry. The **SDK runtime** applies it to every connector alike; a module never
sees it. [Mapping values](../mapping-values.md) has recipes.

```toml
[[device.point]]
id       = "op_state"
datatype = "uint16"
access   = "read_write"
map.cases = [
  { eq = 0,             to = "stopped" },
  { eq = [1, 5],        to = "running" },              # several codes, one label
  { min = 10, max = 19, to = "warning" },              # inclusive range: read-only
  { min = 20,           to = "fault", write = 20 },    # open range with a write value
]
map.default = "unknown"                                 # catch-all

[[device.point]]
id       = "level_text"
datatype = "string"
map      = { as = "number" }                            # "21.5" <-> 21.5
```

| Key | Type | Meaning |
| --- | --- | --- |
| `cases` | array of tables | Evaluated in order; the **first** matching case gives the output. |
| `cases[].eq` | number, string, bool, or a non-empty list of them | Match a value equal to this one (or to any entry of the list). |
| `cases[].min` / `cases[].max` | number | A numeric range, both bounds **inclusive**, either one omitted for an open range. A case has `eq` or a range, not both. |
| `cases[].to` | number, string or bool | The output. |
| `cases[].write` | number | Range cases only: the device value a write of `to` sends. It MUST lie within the range. |
| `default` | number, string or bool | The output for a value no case matches. |
| `as` | `"number"`, `"string"` or `"bool"` | Convert a value no case matches to this type. Cannot be combined with `default`. |

**Reads.** The map applies after `transform`, so range bounds are in engineering units, and before
the reporting policy (§5.3), which compares the mapped value.

- Numbers compare numerically, a 64-bit integer carried as a string (§4.1) exactly as that integer.
  Strings compare exactly and case-sensitively; a bool matches only a bool. There is no coercion: a
  numeric `eq` never matches the text `"1"`. `NaN` matches no case.
- A value no case matches takes `default`, else the `as` conversion, else the sample is
  published `quality = "bad"` with no `value` and
  `error = "point <id>: no mapping for value <v>"`. That is not a failed read: it does not affect
  the link status (§8), reconnects or liveness.
- `as` conversions (a value already of the type is unchanged; one that cannot be converted makes the
  sample bad, as above):
  - **number**: a string is parsed as a decimal
    (`[+-]?(digits[.digits?] | .digits)([eE][+-]?digits)?`, surrounding whitespace ignored, finite;
    no hexadecimal, `inf` or `nan`); a bool is `1`/`0`.
  - **string**: a number becomes the shortest decimal digits that read back as the same number, in
    positional notation (`0.1`, `12`, `1000000000000000000000`, never an exponent; `-0` is `0`); a
    bool is `"true"`/`"false"`.
  - **bool**: a number is `true` unless it is `0`; a string is `true` for `true`/`1`/`on`/`yes` and
    `false` for `false`/`0`/`off`/`no` (any case, whitespace trimmed).
- A mapped sample carries `source_value` and `source_value_repr` (§5): the value after `transform`
  and before the map.

**Writes.** A write carries the **mapped** value (§6.2), which the SDK maps back before the inverse
transform (§4.2). It takes the first case whose `to` equals the written value (compared as for
reads) and that can be written, and writes that case's `eq` (the first entry of a list) or its
range's `write`; a range without `write` is read-only. With no such case and an `as`, it writes the reverse conversion into
the point's own type. The write is `failed`, and nothing is sent to the device, when the written
value's type is not the map's output type, when it matches only `default` or nothing, or when the
reverse conversion fails; the reason lists the accepted values. A `raw` write (§6.2) bypasses the
map.

**Validation** (at load and on reload, naming the device, the point and the key or case) refuses:

- `default` and `as` together, and outputs (`to`, `default`, the `as` type) of more than one type;
- a case without `to`, with both `eq` and a range, with neither, with an empty `eq` list or with
  `min > max`;
- `write` outside its range or on an `eq` case;
- a range on a `string` or `bool` point, and an `eq` of a type the point's value can never be;
- a map on a `raw`-mode or `bytes` point;
- a map with none of `cases`, `default` and `as`, except the empty table, which means no map.

Test vectors both SDKs run are in [test-vectors/map/](test-vectors/map/).

## 5. The sample envelope

Every successful or failed read produces one **sample** message on
`te/device/<device>/ot/<protocol>/sample/<point>`, unless the point's reporting policy withholds
it (§5.3) or the point publishes no samples in grouped output (§5.5). JSON Schema:
[schemas/sample.schema.json](schemas/sample.schema.json).

The envelope is protocol-neutral; only the `addr` object is protocol-specific (it echoes the
native address so flows can route or debug). The example below uses Modbus to make it concrete:

```json
{
  "ts": "2026-05-30T10:00:00.000Z",
  "ts_ms": 1780221600000.0,
  "device": "plc-1",
  "type": "acme-meter-v2",
  "protocol": "modbus",
  "point": "boiler_temp",
  "mode": "typed",
  "datatype": "float32",
  "value": 42.5,
  "value_repr": "number",
  "raw": "422a 0000",
  "quality": "good",
  "unit": "raw",
  "addr": { "table": "holding", "address": 7, "unit_id": 1 },
  "seq": 12407
}
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `ts` | string (RFC 3339, ms, UTC `Z`) | yes | The reading's time: the source time when the protocol gives one (an OPC UA source timestamp), else the completion time of the read call, shared by every sample of the call (§5.4). |
| `ts_ms` | number | no | The same instant as Unix epoch milliseconds (float); the numeric companion to `ts` for consumers doing time arithmetic. |
| `device` | string | yes | thin-edge device entity id segment. |
| `type` | string | no | Echo of the device's declared `type` (§3.1), when it has one. Lets consumers name the point's parameter set (§5.2) without the configuration file. |
| `protocol` | string | yes | Protocol module id. |
| `point` | string | yes | Point `id`. |
| `mode` | `"raw"` \| `"typed"` | yes | Echoes the point mode. |
| `datatype` | string | when `typed` | The primitive type decoded. |
| `value` | number \| boolean \| string | when `quality = good` | Decoded value (`typed`) — absent for `raw`. |
| `value_repr` | `"number"` \| `"boolean"` \| `"string"` | when `value` present | Tells flows how to interpret `value`. For a mapped point (§4.3) it is the map's output type, while `datatype` still names the device primitive. |
| `raw` | string (hex, space-grouped per word) | yes | The bytes read; always present in both modes, and an empty string when the read returned none, as a failed read does. For a structured value read in `raw` mode it is the encoded body, and the connector's spec says how `addr` identifies its type. |
| `quality` | `"good"` \| `"bad"` \| `"stale"` | yes | See §5.1. |
| `unit` | string | no | Echo of the point's `unit` hint. |
| `access` | `"read"` \| `"write"` \| `"read_write"` | no | Echo of the point's declared `access` (SDK runtimes always set it). Lets consumers tell writable points apart without the configuration file (§5.2). |
| `addr` | object | yes | Protocol-specific address echo (for flow routing/debug). |
| `seq` | integer | no | Monotonic per-point counter of **published** samples; helps detect drops. Readings withheld by the reporting policy (§5.3) do not consume a number, so a gap always means a published sample was lost. |
| `error` | string | when `quality = bad` | Human-readable failure reason. |
| `source_value` | number \| boolean \| string | no | Mapped points only (§4.3): the value before the point's `map`, after `transform` — the code behind a label. Present whenever the read produced a value, including when the map has no output for it. |
| `source_value_repr` | `"number"` \| `"boolean"` \| `"string"` | with `source_value` | Tells flows how to interpret `source_value`. |
| `meta` | object | no | The point's `meta` table echoed verbatim by the runtime (§3.1); carries per-signal hints for flows. |
| `measured` | boolean | no | `true` when the connector, in grouped output (§5.5), also published this reading as a series. A flow converting samples into measurements MUST skip it. Absent otherwise. |

### 5.1 Quality semantics

| `quality` | Meaning | `value` present? |
| --- | --- | --- |
| `good` | Read succeeded; value is current. | yes (typed) / `raw` only (raw mode) |
| `bad` | Read failed (timeout, exception, CRC). `error` set. | no |
| `stale` | Last good value re-emitted because a refresh failed but cached data exists. | yes |

- In `raw` mode there is no `value`; the payload is the `raw` hex. `quality` still applies
  (a failed raw read is `bad` with an empty `raw`).
- A connector MUST publish `bad` samples for failed reads rather than silently dropping
  them, so flows and operators can react. The reporting policy (§5.3) applies to them too: the
  change to `bad` is always published, repeats as the policy says. A connector MAY rate-limit
  repeated `bad` samples. In grouped output, a failed read of a point that publishes no samples
  (§5.5) only leaves its series out.

### 5.2 Parameters (writable points as device state)

A point whose `access` permits writes is, to an operator, a *parameter*: a setting with a
current value and a control to change it. The connector only echoes `access`, `meta` and the device
`type` in samples. The `ot-parameter-state` flow derives one retained twin fragment per *parameter
set* from samples and acknowledged writes, and `tedge-dot describe` renders the same sets as
cloud-side definitions. [RFC 0003](../rfc/0003-parameter-writes.md) and
[RFC 0005](../rfc/0005-device-types-and-parameter-sets.md) explain the design, and the
[flows README](../../flows/README.md) shows how to use it.

`meta.parameter = true` makes a read-only point a parameter, and `meta.parameter = false` keeps a
writable one from being one. As a table it takes these keys, besides the presentation options
(`title`, `description`, `min`, `max`, `enum`, `default`):

| Key | Meaning |
| --- | --- |
| `key` | The parameter's key inside its fragment, else the point id. `<set>.<key>` names an absolute set too, and cannot be combined with `set` or `group`; a key without a dot cannot be combined with `set`. Keys SHOULD be plain identifiers (`[A-Za-z0-9_]`), unique per set on a device. |
| `group` | A second set *of the same device type* (`commissioning` → `acme_meter_v2_commissioning_parameters`). |
| `set` | An absolute set name, used verbatim. A bare string (`meta.parameter = "pump"`) is this form. It wins over `group`. |
| `fragment` | Makes the point a **literal parameter**: its value is the whole fragment of this name (`"pump_speed": 42`), and it is in no set. Cannot be combined with `set`, `group` or `key`. The name is used verbatim and SHOULD be a plain identifier. One name is either a literal fragment or a set, never both, on any device of the tenant. |

**Naming a set.** A set name is a tenant-wide identifier in the cloud, so it is qualified by the
*device type* (§3.1):

```text
<device type, else the protocol>_<group, default "control">_parameters
```

Every *run* of characters outside `[A-Za-z0-9]` folds to a single `_`, so `acme-meter-v2` with the
default group gives `acme_meter_v2_control_parameters`. Device types that declare no `type` share
one name per protocol; `tedge-dot describe` warns about it.

`group` and `set` MAY each be a **list**: the point then belongs to every set it names, and its value
is published to each of their fragments. Non-string entries are ignored, a list that names nothing
usable counts as no list, and names that fold to the same set are not repeated.

**Keeping a set current.** A fragment must hold exactly the parameters the device has now, because
Cumulocity sends the whole fragment back with an operator's edit and a key without a point fails the
update. The flow therefore drops a point from every set when the link status (§8) no longer lists it,
and from a set its latest sample no longer names. A set left with no points is cleared with an empty
retained message. A fragment published before the mapper restarted, for a set with no configured
point left, is not seen and is cleared by hand.

**Mapped points.** The fragment of a mapped point (§4.3) holds the mapped value, and an operator's
edit is written as that value. `tedge-dot describe` renders the property with the map's output type
and, when its writable values form a closed set (no `as`), lists them as its `enum`. The datatype's
range does not apply; `meta.parameter.enum`, `min` and `max` still win.

### 5.3 Reporting policy (report by exception)

By default every reading is published. A point MAY declare a **reporting policy** that
publishes it only on a change, beyond a deadband, at most so often or once settled, and a
**heartbeat** that still publishes it when nothing changes. The **SDK runtime** applies it in front
of the sample topic, so every consumer sees the reduced stream.
[Reducing data volume](../reducing-data-volume.md) has examples and advice.

```toml
[connector]
report = { max_interval = "30m" }                  # heartbeat for every point

[[device]]
name   = "plc-1"
report = { on_change = true }                      # this device's points: only on change

  [[device.point]]
  id     = "boiler_temp"
  report = { deadband = 0.5, min_interval = "10s" } # ...and this one beyond 0.5, at most every 10 s
```

| Key | Type | Meaning |
| --- | --- | --- |
| `on_change` | boolean | Publish only when the value differs from the **last published** one. |
| `deadband` | number, or string `"<p>%"` | Publish only when the value moved at least this much from the last published one: an absolute amount in the point's (transformed) units, or `p` percent of the last published value's magnitude. Implies `on_change`. Numeric values only. |
| `min_interval` | duration | Publish at most once per interval. A change arriving sooner is **held and published when the interval ends** (with its own `ts`), never dropped. |
| `max_interval` | duration | Heartbeat: publish the point's next **fresh reading** once this long has passed since its last publish, even if unchanged. |
| `debounce` | duration | Publish a changed value only once it has stayed the same (within the deadband, if one is set) for this long. Implies `on_change`. |

A duration of `"0"`, `on_change = false` and `deadband = 0` switch off a setting, an inherited one
included.

**Inheritance.** The effective policy of a point merges, key by key and each winning over the
ones before it: `[connector] report`, the device's `report`, the point's `report` in a point
library (§3.4), and the point's `report` in the configuration. A single `report` table that
sets `max_interval` not greater than `min_interval` is refused; when that only arises through
inheritance, the effective heartbeat is raised to twice `min_interval` and a warning names the
point.

**Rules** (per device and point):

1. **Always published**, whatever the policy: any reading whose `quality` differs from the last
   published one, and the first reading after
   - the connector starts, or applies a reload or a management command (§6.3);
   - the device reconnects;
   - a `write`, `write-batch` or other write command to the device, since a rejected or clamped
     write reads back unchanged;
   - the connection to the broker is restored.

   Publishing a quality change discards a held reading, so an older good value never follows a newer
   bad one.
2. **Change.** Numbers (`value_repr = "number"`) compare numerically after `transform`: any
   difference above 1e-9 with `on_change` alone, at least the deadband when one is set (with a
   percent deadband and a last value of 0, any change). `NaN` equals only `NaN`. Everything
   else (booleans, strings, 64-bit integers carried as strings (§4.1), raw points) compares by
   exact equality of `value_repr` and `value` (or `raw` when there is no value), without the
   deadband. A mapped point (§4.3) is compared by its **mapped** value.
3. **Deadband drift.** Differences are measured from the last *published* value, so a slow
   drift is reported once it adds up to the deadband.
4. **Heartbeat.** A heartbeat never re-publishes an old reading. A polled point's next poll is
   published; a pushed (subscribed) point is **read on demand**, at most once per
   `max_interval`. A failed or timed-out read publishes a `bad` sample and affects the link
   status like a failed poll. A point the module cannot read on demand (an SNMP trap, a CAN frame)
   gets no heartbeat.
5. **Timing.** Held and debounced readings are published on the first pass of the runtime's
   loop after their interval ends, keeping the `ts` of the reading.
6. **`seq`** counts published samples only (§5).
7. **Replayed readings.** A module that delivers history after the fact (an archive read after
   an outage) marks those pushed samples as **replayed** (`replayed` in both SDKs) and gives
   each its source time. For a replayed reading, `min_interval`, `debounce` and `max_interval`
   are measured on **source time**, and a held or settled reading whose interval ends within the
   replay is published as the replay reaches that time. The replay ends at the point's first live
   reading, or 2 s after its last replayed one; a reading still held or settling then waits on the
   runtime clock from that moment. No heartbeat read is made for a point while it replays. A
   replayed sample without a source time is handled as a live one, with a warning.

The one-shot CLI `read` is not subject to the policy. The effective policies are in the capability
descriptor (`reports`, §7). The runtime logs a warning for a change filter on a point whose every
reading is an occurrence (`meta.event.every`). Keep a
deadband smaller than the hysteresis of any alarm threshold on the same signal.

Test vectors both SDKs run are in [test-vectors/report/](test-vectors/report/).

### 5.4 The time of a reading

A sample's `ts` is the time the reading belongs to:

- **The source time**, when the protocol gives the value one: an OPC UA data value's source
  timestamp, else its server timestamp. A module sets it on the sample (`source_ts` in the Rust
  SDK, `source_ts_ms` in the C SDK). Only pushed values carry one; a polled read requests none.
- **Else the read time**: the completion time of the module call that returned it. Every sample
  of one `read_points` call shares that time, and so does every sample of one push delivery. For
  a module that reads one point per call, the poll pass over a device counts as one call, timed
  at its first read's completion. A polled pass over a device therefore has one timestamp and
  batches into one measurement (§5.5). The runtime sets it; a module does not.

A reading held back by the reporting policy (§5.3) keeps its time. A replayed reading (§5.3
rule 7) always carries its source time. The time has the precision
§9 sets, milliseconds.

### 5.5 Grouped output

By default (`[connector] output = "single"`) a connector publishes one sample per reading, and the
`ot-measurement` flow turns each one into a thin-edge measurement. With `output = "group"` the
**SDK runtime** publishes the measurements itself, with many series per message, and samples only
for the points a flow reads. `"samples"` is a deprecated name of `"single"` and `"measurements"` of
`"group"`; the runtime logs a warning for either. Any other value is refused.
[Grouped output](../measurement-output.md) has examples and advice.

**Measurements.** A reading the reporting policy publishes becomes a series in a measurement on
`te/device/<device>///m/<type>`, inside a **fragment**:

```json
{"time": "<ts>", "<fragment>": {"<series>": <value>, ...}, "<fragment>": {...}}
```

thin-edge maps the topic's type to the Cumulocity measurement `type` and each fragment to a
Cumulocity fragment. The type, the fragment and the series are resolved key by key, the first
level that names one winning:

1. the point's `meta.measurement`: `type`, `fragment`, `series`
2. the device's `measurement` table: `type`, `fragment`, `series`
3. `[connector] measurement`: `type`, `fragment`, `series`
4. a split of the point id at `measurement.point_separator`, when one is set and the id contains it
   with characters on both sides: the part before it for the type and the fragment, the part
   after it for the series
5. the protocol id for the type, the **type** for the fragment, and the point id for the series

At each level, `group` is the deprecated name of the type and the fragment together: it names both
unless the level names them itself.

| Configuration | Topic | Body |
| --- | --- | --- |
| nothing | `m/opcua` | `{"opcua": {"flow": …}}` |
| `[connector] measurement = { type = "c8y_Sensor" }` | `m/c8y_Sensor` | `{"c8y_Sensor": {"flow": …}}` |
| the same, and the point's `meta.measurement = { fragment = "c8y_Battery", series = "level" }` | `m/c8y_Sensor` | `{"c8y_Battery": {"level": …}}` |
| `[connector] measurement = { type = "Combined", point_separator = "." }`, point `c8y_Battery.level` | `m/Combined` | `{"c8y_Battery": {"level": …}}` |

Only a `good` reading of a typed point with a number or a boolean becomes a series: a boolean as
1 or 0, unless `measurement.include_boolean = false`. A point with `meta.measurement = false`, a
string, a 64-bit integer carried as a string (§4.1) and a `raw` point never does.

**Messages.** Every series that shares a device, a type and a message time goes into one message,
with one entry per fragment. A point appears at most once in a message: a second reading of
it starts a new one. Fragments appear in the order their first point is configured on the device,
and each fragment's series in the order they were added. A message is split before its estimated
Cumulocity size passes 15,000 bytes: its thin-edge size, every fragment included, plus 12 bytes per
series. That keeps it under the c8y mapper's 16,184-byte limit.

**Grouping policies.** `grouping.by` decides the message time, per point, merged key by key from
`[connector]`, the device and the point like `report`:

| `by` | Message time | Published | Loss |
| --- | --- | --- | --- |
| `"time"` (default) | The readings' own time, at millisecond precision. | When a reading with another time arrives for the type, a point repeats, or the runtime's pass ends. | None. No time is moved. |
| `"frame"`, with `window` (1 ms to 60 s) | Per layer: its first reading's time, moved to 1 ms after the previous layer's time when it is not later. | When the window ends, layer by layer. | None. A time moves by less than `window`, plus the 1 ms steps that keep it in order. |
| `"sample"`, with `every` (100 ms to 1 h) | The sample time. | Every `every`: one series per point holding a good value, changed or not; with `aggregate`, one per aggregate over the period. | By design: readings superseded between two samples, unless an aggregate accounts for them. |

- Under `"frame"`, a point's first value in the window goes into the frame's layer 0, its second
  into layer 1, and so on. Layer times of one topic and policy strictly increase, across frames too.
  A reading that would open a 65th layer publishes the frame's layers at once and starts a new frame
  in the same window. A reading that arrives after the window ended opens a new frame.
- Under `"sample"` a point is left out while it is stale: its device link is not `connected`, its
  push delivery failed its check, or its last reading was not `good`. A point raising an event per
  reading (`meta.event.every`) is published as under `"time"`.
- A `grouping` table that sets `by` and the other policy's duration is refused; a duration
  inherited from a level that chose another policy is ignored.
- `batch`, with `group_by` in place of `by`, is the deprecated name of `grouping`, at every level
  and in point libraries. The runtime logs a warning for it; a level that sets both is refused.

**Aggregates.** Under `"sample"`, `grouping.aggregate` names what each period publishes instead of
the last value: one of `"mean"`, `"min"`, `"max"` or `"last"`, or a non-empty list of them without
repeats.

- A table that sets `aggregate` without `by` chooses `"sample"` at its own level. A table that sets
  `by = "time"` or `"frame"` with `aggregate` is refused, and an inherited `aggregate` the
  effective policy does not use is ignored.
- Aggregates are computed over the values the point held during the period, on the device clock,
  counting the value held when the period started from its start; a boolean counts as 1 or 0.
  `"mean"` is time-weighted, `"min"` and `"max"` are the smallest and largest value held, and
  `"last"` is the value held at the sample time. Stale time does not count, and a point with no good
  time in the period is left out.
- A single name keeps the point's series name; a list publishes each aggregate as
  `<series>_<aggregate>`, each with the point's unit in the units message.
- A point whose effective policy has both `aggregate` and a `report` policy is refused, as is a
  configuration in which a series of an aggregated point has the name of another series of its
  device, type and fragment.

**Units.** The runtime publishes a measurement topic's units as a retained message on
`<topic>/meta`, holding `{"<fragment>.<series>": {"unit": "<unit>"}}` for every series of the
topic, in every fragment, with a `unit`, before the topic's first measurement and again only when
a unit appears, changes or goes away. An emptied map clears the topic with an empty retained
message.

**Samples.** In grouped output a point publishes samples only when a flow reads them: it has
`meta.alarm`, `meta.event` or `meta.parameter` (each unless `false`), or `write` or `read_write`
access. `sample = true` publishes them for any consumer, and `sample = false` publishes none. A
sample of a reading that also became a series carries `"measured": true` (§5), which
`ot-measurement` skips. Link status, the capability descriptor and commands are unchanged.

**Flows.** `ot-alarm` and `ot-event` do not subscribe to measurements. Their measurement-series
modes are the separate flows `ot-alarm-series` and `ot-event-series`.

Each device's effective output and grouping policy is in the capability descriptor (`outputs`, §7).
Test vectors both SDKs run are in [test-vectors/measurements/](test-vectors/measurements/).

### 5.6 Concurrent reads

A connector reads its devices concurrently when its module allows it, and may send several
requests to one device at once when the protocol allows it (OPC UA Reads). Writes, commands and
method calls are not concurrent. [Concurrent reads](../concurrent-reads.md) has advice on budgets.

**One read per device.** A device never has more than one read in flight. Its writes,
commands and reconnects wait for its read in flight. The report policy (§5.3), measurement
output (§5.5), the link status and publishing are applied in the order each device's results
arrive. The results of one read call keep the order of the points requested, and the call's
read time is stamped when it completes (§5.4).

**Endpoints and budgets.** Every device has an **endpoint**, named by its module: the host and
port it talks to (OPC UA, Modbus TCP, SNMP), the serial port (Modbus RTU), the CAN interface
(CAN, CANopen) or the bus (PROFIBUS). Without one, the device is its own endpoint.

| Key | Where | Type | Default | Meaning |
| --- | --- | --- | --- | --- |
| `max_inflight` | `[connector]`, `[[device]]` | positive integer | 4 | Requests in flight to one endpoint, counting every device on it and every pipelined request. Devices sharing an endpoint use the smallest value among them. |
| `max_inflight_total` | `[connector]` | positive integer | 32 | Requests in flight across all endpoints. |

A module caps an endpoint whatever the configuration says: a serial bus and a CAN interface
carry 1. A read takes one request of its endpoint's budget, waiting if none is free, then as
many more as are free, up to what it can use; every device on an endpoint therefore makes
progress.

**Backoff.** An endpoint's budget in effect halves, to at least 1, when a request is answered
with OPC UA `BadServerTooBusy` or `BadResourceUnavailable`, or times out while another request
to the endpoint is in flight. After 20 successful requests at a reduced budget it grows by one,
up to the configured budget. Each change is logged at `info`. A request refused as busy is
sent again within the same call, at most 8 times and within `operation_timeout`; only then do
its points fail. `BadTooManyOperations` is not a busy answer. A timeout with no other request in
flight is a link failure.

The capability descriptor lists each endpoint with its devices and its budget (`endpoints`, §7).

## 6. Command protocol

Commands let external actors (cloud operations, other flows, operators) act on a connector —
primarily **writing** points. Commands use a request/result state machine on
`te/device/<device>/ot/<protocol>/cmd/<verb>/<id>` (retained). JSON Schema:
[schemas/command.schema.json](schemas/command.schema.json).

### 6.1 State machine

```text
init ──▶ executing ──▶ successful
                   └──▶ failed
```

| `status` | Set by | Meaning |
| --- | --- | --- |
| `init` | requester | New command request, payload includes inputs. |
| `executing` | connector | Connector accepted it and is acting. |
| `successful` | connector | Completed; `result` may carry output. |
| `failed` | connector | Failed; `reason` set. |

The requester publishes the `init` message; the connector transitions it through the
remaining states on the **same topic** (retained). A clearing (empty retained) message ends
the command lifecycle.

A request the connector refuses before acting on it goes straight from `init` to `failed`, with
no `executing`: a verb the connector does not support (`"reason": "unsupported verb: <verb>"`), or
a malformed `write-batch` (§6.4). Such a refusal changes nothing on the device, so it does not
reset the reporting state of §5.3 either.

`reason` is text for people. Its wording may differ between runtimes and releases; a consumer
MUST NOT parse it or match on more than a short substring.

### 6.2 The `write` verb (standard)

Request (`status: "init"`):

```json
{
  "status": "init",
  "point": "setpoint",
  "value": 21.5,
  "value_repr": "number"
}
```

- For a `typed`-writable point, `value` is the logical value in **engineering units** — the same
  units as the sample's `value`, i.e. after the point's `transform` and `map`. The SDK maps it
  back through the value map (§4.3) and then to the raw value (§4.2), and the connector encodes
  that per the point's `datatype`/`endianness`/`word_order`. A mapped point is written with its
  mapped value (`"running"`, not `1`); a value with no inverse fails the write.
- For a `raw`-writable point, the request MUST instead provide `raw` (hex) and the connector
  writes those bytes verbatim. A typed point MAY take `raw` too. A connector that writes raw
  bytes uses `raw` over `value` when both are given: the bytes are written as given, and no
  value map or transform applies. Hex that is odd in length, not hex, or empty fails the
  write, as does `raw` alone to a connector that cannot write raw bytes. The result echoes
  `raw`.
- `value_repr` in a request is informational: no runtime or module interprets it.
- The connector MUST reject (`failed`) a write to a point whose `access` does not permit it.

Result (`status: "successful"`):

```json
{ "status": "successful", "point": "setpoint", "value": 21.5 }
```

The result echoes `value` as requested (engineering units), not the raw value written.

Result (`status: "failed"`) — `reason` is free text; the Modbus wording here is illustrative:

```json
{ "status": "failed", "point": "setpoint", "reason": "modbus exception: illegal data address" }
```

### 6.3 Management verbs (standard, SDK-provided)

Three **protocol-neutral management verbs** reconfigure a connector at runtime. The SDK runtime
implements them, so every module has them without extra code. A connector that uses the SDK runtime
MUST advertise these verbs and the `management` feature in its capability descriptor (§7). They
follow the state machine of §6.1, on the connector's **service** command topic:

```text
te/device/main/service/<service>/ot/cmd/<verb>/<id>
```

A management command changes one connector instance's configuration file, so it is addressed to
that instance by its `service_name`, and the payload names the affected device. A connector:

- MUST act on management verbs only on its own service command topic;
- MUST reject (`failed`, naming the service topic in `reason`) a management verb received on the
  topic of a device it owns, and any other verb received on its service command topic;
- MUST echo the request's `origin` (§6.4) into every transition.

After a successful management command the runtime persists the updated configuration to disk and
live-reloads the connector (re-validate, reconnect, reschedule); no service restart is required.
The [migration guide](../migration/migration-guide.md) maps the legacy Modbus operations to these
verbs.

#### `set-config` — patch connector configuration

Applies a deep-merged patch to one section of the configuration document.

Request (`status: "init"`):

```json
{
  "status": "init",
  "target": "connector",
  "config": { "poll_interval": "5s", "log_level": "debug" }
}
```

- `target` selects the section to patch: `"connector"`, `"mqtt"`, `"connection"` (shared
  protocol defaults, e.g. `{ "serial": { "baudrate": 19200 } }`), or `"device:<name>"` to patch a
  single device's fields (its `point` list is left untouched unless included).
- `config` is deep-merged into the target section (objects merge recursively; scalars and arrays
  replace).
- The runtime rejects (`failed`) a patch that produces an invalid configuration, and a `connector`
  patch that sets `service_name` or `protocol`. Those change only by editing the configuration file
  and restarting the connector.

#### `define-device` — add or replace a device

Inserts a device into the configuration, or replaces the whole entry of an existing device with the
same `name`.

Request (`status: "init"`):

```json
{
  "status": "init",
  "device": {
    "name": "plc-9",
    "protocol_address": { "transport": "tcp", "host": "10.0.0.9", "port": 502, "unit_id": 1 },
    "default_mode": "typed",
    "point": [
      { "id": "temp", "datatype": "float32", "access": "read_write",
        "address": { "table": "holding", "address": 7, "count": 2 } }
    ]
  }
}
```

The `device` object has the shape of a `[[device]]` entry in the configuration file, with the point
list under `point`. Replacing a device switched off with `enabled = false` (§3.3) switches it back
on unless the new entry sets `enabled = false` as well.

#### `remove-device` — delete a device

Removes the named device (and its points) from the configuration and disconnects it.

```json
{ "status": "init", "device": "plc-9" }
```

### 6.4 The `write-batch` verb (standard, SDK-provided)

`write-batch` updates several points of a device with one request. The SDK runtime implements it on
top of the module's `write` and advertises it for every module that implements `write`. The writes
are executed **sequentially, in request order**, and the batch **stops at the first failure**.

Request (`status: "init"`):

```json
{
  "status": "init",
  "writes": [
    { "point": "setpoint", "value": 21.5 },
    { "point": "run_command", "value": true },
    { "point": "mask", "raw": "00ff" }
  ]
}
```

Each entry follows the `write` request rules (§6.2). The runtime checks the whole batch **before
writing anything**: an empty `writes` array is rejected (`failed`), and an entry without a `point`,
or with neither `value` nor `raw`, refuses the batch (`failed`, `"results": []`, no `executing`)
with a reason naming the entry, for example ``writes[1] has no `point` ``.

A request MAY carry an `origin` object: opaque correlation data. The connector MUST NOT interpret
it, and MUST echo it verbatim into every transition it publishes for that command, whatever the
verb. The result overwrites the request on the retained topic, so a consumer that starts afterwards
knows what was asked only from the echo.

Transitions: `executing` carries `points` (the ids about to be written); the terminal message
carries `results`, one entry per *attempted* write in order:

```json
{ "status": "successful",
  "results": [ { "point": "setpoint", "status": "successful", "value": 21.5 },
               { "point": "run_command", "status": "successful", "value": true } ] }
```

```json
{ "status": "failed",
  "reason": "write to run_command failed: access denied: point run_command is not writable",
  "results": [ { "point": "setpoint", "status": "successful", "value": 21.5 },
               { "point": "run_command", "status": "failed",
                 "reason": "write to run_command failed: access denied: point run_command is not writable" } ] }
```

The batch is **not atomic**: a failed batch may have applied the writes listed as `successful`.
A connector MAY implement `write-batch` natively (e.g. one Modbus FC16 for contiguous registers) as
long as it keeps these semantics.

### 6.5 Command ownership

Several connector instances may share a broker, and every instance of a protocol subscribes to the
device command topics of the whole protocol (`te/device/+/ot/<protocol>/cmd/+/+`). Each command must
be acted on by exactly one of them, because a second responder would overwrite the first's result on
the retained topic.

- A connector MUST act on a device command only when `<device>` is a device its current
  configuration defines, and MUST NOT publish anything for a command addressed to any other
  device, not even `failed`. A command for a device no connector owns therefore stays at `init`; a
  requester needs its own timeout for that case.
- Ownership follows the live configuration: a device added or removed by a management verb
  (§6.3) is answered, or no longer answered, as soon as the change is applied.
- A device MUST be defined by at most one instance per protocol on a broker, and every instance
  MUST have a unique `service_name`. An SDK runtime starting a directory of configurations warns
  about both.

#### Other verbs

`write` is the only point-I/O verb a conformant connector MUST support (for writable points);
SDK-based connectors add `write-batch` and the management verbs. Connectors MAY support
`call-method` (§6.6) and further verbs (e.g. `read-now`, `rescan`). Any such verb MUST be declared in
the capability descriptor (§7) and documented in the connector spec.

### 6.6 The `call-method` verb (standard, optional)

Calls a `"call_method"` point (§3.1), such as an OPC UA method. Request (`status: "init"`):

```json
{ "status": "init", "point": "multiply", "arguments": [6, 7] }
```

- `arguments` is the list of input arguments, in order; omitted, it is empty. The connector
  converts them as its spec defines (OPC UA: to the point's declared `inputs`). No `transform` or
  `map` applies: arguments are not point values.
- The command MUST fail when `arguments` is not an array, and when the point's `access` is not
  `"call_method"`. `write` and `write-batch` MUST fail for a `"call_method"` point.
- A method call MUST NOT be retried, whatever the failure: the operation may have taken effect
  even when no answer came back, so a `failed` result after a timeout does not prove it did not.
- As after a write, the SDK runtimes reset the device's reporting state (§5.3) after the command,
  so the next reading of every point is published.

Result (`status: "successful"`) — `outputs` lists the output arguments, in order:

```json
{ "status": "successful", "point": "multiply", "outputs": [42] }
```

Result (`status: "failed"`):

```json
{ "status": "failed", "point": "fail", "reason": "call rejected: BadInvalidState" }
```

Like every command, the transitions echo the request's `origin` (§6.4).

The descriptor's `methods` (§7) lists the methods a connector can call, for instance:

```json
"methods": [
  { "device": "Pump01", "point": "setOperatingLevel", "name": "Set operating level",
    "address": { "object_id": "ns=2;i=6", "method_id": "ns=2;i=27", "inputs": ["int64"] } }
]
```

The `ot-registration` flow turns it into the retained `ot_call_method` command capability of each
device that has methods, `{"methods":[...]}` on `te/device/<device>///cmd/ot_call_method`, with the
same entries without `device`. The command flows forward `ot_call_method` to `call-method`.

## 7. Capability model

On startup a connector MUST publish a retained **capability descriptor** to
`te/device/main/service/<service>/ot/capabilities`. JSON Schema:
[schemas/status.schema.json](schemas/status.schema.json) (`capabilities` definition).

Every object in the published descriptor has its keys in sorted (bytewise) order, at every
depth, so two implementations publish the same bytes for the same descriptor and a consumer
can compare or hash the retained message. Arrays keep their order. (The example below is
written in reading order.)

The fields are protocol-neutral; the **values** describe what a given connector supports. The
example below is the Modbus connector's descriptor — a CAN or OPC-UA connector publishes the
same fields with its own values (and typically `"subscribe": true`):

```json
{
  "protocol": "modbus",
  "version": "0.1.0",
  "modes": ["raw", "typed"],
  "datatypes": ["bool", "int16", "uint16", "int32", "uint32", "float32", "float64"],
  "point_kinds": ["coil", "discrete_input", "holding_register", "input_register"],
  "command_verbs": ["write", "write-batch", "set-config", "define-device", "remove-device"],
  "features": ["polling", "bitfield", "management"],
  "subscribe": false,
  "point_labels": [
    { "device": "plc-1", "point": "boiler_temp",
      "name": "Boiler temp", "description": "Outlet temperature after the heat exchanger" }
  ],
  "parameter_keys": [
    { "device": "plc-1", "point": "boiler_setpoint", "key": "setpoint", "group": "control" },
    { "device": "plc-1", "point": "pump_speed_sp", "fragment": "pump_speed" }
  ],
  "reports": {
    "default": { "max_interval": "30m" },
    "devices": [ { "device": "plc-1", "report": { "on_change": true } } ],
    "points": [
      { "device": "plc-1", "point": "boiler_temp",
        "report": { "on_change": true, "deadband": 0.5, "min_interval": "10s", "max_interval": "30m" } }
    ]
  }
}
```

| Field | Meaning |
| --- | --- |
| `version` | The connector's own release version, not the contract version (§10). |
| `modes` | Output modes supported. MUST include at least one of `raw`/`typed`. |
| `datatypes` | Subset of §4 the connector can decode in `typed` mode. |
| `point_kinds` | Protocol-specific kinds the connector understands (free strings, documented per spec). |
| `command_verbs` | Verbs accepted on `cmd/<verb>`. MUST include `write` if any point is writable; SDK-based connectors also list `write-batch` (§6.4) and the management verbs (§6.3), and a connector that calls methods lists `call-method` (§6.6). |
| `features` | Optional capability tags: `polling`, `subscribe`, `bitfield`, `string`, `bulk_read`, … |
| `subscribe` | Whether the connector supports event-driven (push) reads in addition to polling. |

The other fields describe the *configuration* rather than the connector build:

| Field | Meaning |
| --- | --- |
| `point_labels` | The `name`/`description` (§3.1) of the points declaring one of them, each entry with only the fields it declares. No entry means the id is the label. |
| `parameter_keys` | The points naming their own key (`meta.parameter.key`, §5.2), with the key and any `set` / `group` exactly as configured, and every literal parameter, as `{ device, point, fragment }`. A consumer learns from it which point a key or fragment belongs to before the point samples, and for a write-only point, which never does. Lists only points naming a key or a fragment. |
| `methods` | Every `"call_method"` point (§3.1), with its `name` / `description` when declared and its `address` exactly as configured. Methods never sample, so nothing else announces them. Absent when no point is a method. |
| `reports` | The reporting policies (§5.3): `default` is `[connector] report`, `devices` lists each device declaring a `report`, and `points` lists the **effective** (merged) policy of each point whose policy differs from its device's. A point's policy is its `points` entry if it has one, otherwise its device's entry merged over `default`. Absent when no `report` is configured. |
| `outputs` | Grouped output (§5.5): one entry per device, `{ device, output, grouping }`, with the `output` (`"single"` or `"group"`, also for a configuration that uses a deprecated name) and the device's merged `grouping` table, `by` filled in. A point's own `grouping` is in the configuration only. Absent for a connector in single output that sets no `grouping`. |
| `endpoints` | Concurrent reads (§5.6): one entry per endpoint, `{ endpoint, devices, max_inflight }`, with its budget after the module's cap. The budget in effect after a backoff is logged, not listed here. |

Tooling and the conformance suite use the descriptor to decide which tests apply.

The descriptor is retained, so it MUST be republished whenever something it reports changes. The
fields of the first table are published once at startup; those of the second follow the
configuration, so a connector MUST republish the descriptor after a management command (§6.3)
changes them.

## 8. Status and health

- The connector MUST publish a retained service health message to
  `te/device/main/service/<service>/status/health` with at least
  `{"status":"up"|"down","time":"<rfc3339>"}` on startup and on health changes, following
  the thin-edge service health convention, at QoS 1. The MQTT last will is the same `down` message;
  its `time` is when the session started.
- For each device, the connector SHOULD publish a retained link-status message to
  `te/device/<device>/ot/<protocol>/status/link`:

  ```json
  { "status": "connected", "type": "acme-meter-v2", "points": ["boiler_temp", "setpoint"],
    "since": "2026-05-30T09:59:00.000Z" }
  ```

| Field | Meaning |
| --- | --- |
| `status` | `connected`, `degraded` or `disconnected`, as defined below. |
| `type` | The device's type (§3.1), when it has one. Published before any sample, so a consumer can name the parameter sets (§5.2) of a device that never samples. |
| `points` | The id of every configured point, in configuration order. A consumer keeping state per point learns from it that a point was *removed*. SDK runtimes always include it; a consumer MUST read a status without it as saying nothing about the points. Device names are unique only within one connector, so a consumer keeps the list per device *and* protocol. |
| `meta` | The device's free-form `meta` table, verbatim, when configured. The connector never interprets it. The registration flow reads `meta.registration.device_marker`: a fragment name to mark the device with instead of the flow's default (`c8y_IsDevice`), or `false` for no marker. The alarm flow reads `meta.alarm`: an alarm on the device's connection, declared like a point's and evaluated on `status`. |
| `since` | When the device entered that status; always present. Publishing the same status again keeps it. A restart of the connector starts a new one. |
| `reason` | Why the device is not `connected`: the error of the failed connect or read. Always present with `degraded` and `disconnected`, absent with `connected`. Its wording depends on the protocol library, so a consumer MUST NOT match on it. |

The link status is republished whenever the configuration changes (a management command, a reload, a
restart) and to a broker that lost its retained messages.

The message grows with the point list (a few hundred points pass 10 KiB), so an MQTT client with a
small default packet limit must have it raised.

#### Link status on a lost connection

Every implementation follows one model, so the same outage publishes the same statuses and
samples whichever runtime a gateway runs:

1. **A transport failure** (a read, heartbeat read or push check that fails at the transport)
   takes a `connected` device to `degraded`, and puts it on the reconnect schedule: first after
   1 s, doubling to 60 s. `disconnected` means only that a connect or reconnect attempt failed,
   one that `operation_timeout` (§8.1) cut off included. Only the runtime reconnects: a protocol
   library's own reconnect is switched off.
   A poll pass in which every point comes back `bad` counts as a transport failure too, unless the
   device has live push delivery, which shows the transport works: such a device is `degraded` and
   is not reconnected.
2. **While a reconnect is pending** the device is not polled and gets no heartbeat reads. Its due
   points are read once the reconnect succeeds.
3. **Bad samples:** a read that failed at the transport still publishes its points `bad`
   (§5.1). After a link lost part-way through a pass, the points not yet read publish nothing,
   and the points read before do not keep the device `connected`. A request that gets no answer
   is such a failure; an error the device answers with (a Modbus exception, an OPC UA status of
   one node) is not, and costs only its own point.
4. **After a reconnect** the device keeps its status, `degraded` or `disconnected`, until a healthy
   read (one good sample, or for a push-only device a live subscription). That read publishes
   `connected` and resets the backoff. A reconnect whose next read fails again waits for the next
   attempt, a doubled backoff later.
5. **A dead subscription** on a device that also has polled points does not change the link,
   which the polls judge: the device keeps being polled and is re-subscribed. A push-only
   device's link is judged by its subscription, as rule 1 says. Where an open transport says
   nothing about the other side but traffic is expected (a CAN socket opens on a dead bus), the
   module counts the subscription as live once it has delivered something: a device that stays
   silent after it was first connected is `degraded` after a short grace period. Where silence
   is normal (a device with only SNMP traps), it is live while the module's listener runs. The
   connector spec says which applies. If the connection went with the subscription, rule 1 applies.
6. **A device with nothing to read** (only write-only points and methods, §3.1) has no read to
   wait for: a reconnect that succeeds publishes `connected`. A module whose library knows that the
   connection is gone (OPC UA) is asked on every tick, and a lost connection follows rule 1. With
   any other module its status stays as it was, and only its writes fail.
7. **Each device on its own.** A device's status, backoff and `operation_timeout` are its own,
   at startup and after a reload too. Devices are connected one after another, so one that does not
   answer delays those after it by at most its connect timeout. A module whose devices share one bus
   (CANopen, PROFIBUS) may connect them with one call; its failure then counts for each.

The C and Rust runtimes pin this with the same sequences (impl/c/tests/link_model.c,
impl/rust/crates/ot-conformance/tests/link_model.rs), and the OPC UA end-to-end suite times it
against a stopped server.

### 8.1 Liveness

A protocol call that never returns would silence samples, health and link status with nothing
logged. An SDK-based connector is therefore bounded on two levels, both configured in `[connector]`:

| Setting | Default | Effect |
| --- | --- | --- |
| `operation_timeout` | `30s` | Upper bound on one protocol-module call (read batch, write, connect, subscribe). Exceeding it is an ordinary transport error, handled as in §8; a connect or reconnect it cuts off is a failed attempt, so it publishes `disconnected`. Must be greater than zero. |
| `stall_timeout` | `120s` | How long the loop may make no progress before the connector is cancelled and restarted. The MQTT last will then marks the service `down`. Must exceed `operation_timeout`; `0` disables it. |

A connector SHOULD additionally bound its own protocol requests (the Modbus and OPC UA modules'
`connection.request_timeout_s`), which keeps the poll cycle on schedule where the runtime's bound
fails the whole batch. The conformance suite checks this with a peer that accepts the connection and
answers nothing (check B5, silent peer).

## 9. Timestamps, encoding and ordering

- All timestamps MUST be RFC 3339 / ISO 8601, millisecond precision, UTC with a `Z` suffix.
- All payloads MUST be UTF-8 JSON.
- `raw` hex MUST be lowercase or uppercase consistently within a connector; words SHOULD be
  space-separated in protocol-natural width (e.g. per 16-bit register for Modbus).
- Samples for a single point SHOULD be published in read order; the optional `seq` field lets
  consumers detect reordering or loss.

## 10. Versioning

- This contract is versioned (`Version` header). The capability descriptor's `version` (§7) is
  the connector's own release version, not the contract's; a connector SHOULD document the
  contract version it implements in its spec.
- Backward-incompatible changes to topics, required fields, or the command state machine
  require a new contract major version and an [RFC](../community/community-model.md).

## 11. Conformance

A connector is **contract-conformant** when it:

1. publishes valid samples (§5), or in grouped output series (§5.5), for every configured
   readable point in its declared modes,
2. publishes a valid capability descriptor (§7) and health/status (§8),
3. implements the `write` verb (§6) for all writable points (SDK-based connectors get
   `write-batch` for free),
4. validates its configuration (§3) and protocol-specific schemas,
5. passes the shared [conformance suite](../conformance/conformance-suite.md), including the
   golden decode vectors for every `typed` datatype it advertises.

See the conformance document for the executable definition of these requirements.
