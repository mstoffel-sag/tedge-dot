/* tedge-dot C SDK — TOML config model.
 *
 * Mirrors impl/rust/crates/sdk/src/config.rs: [connector], [mqtt], [connection] (opaque,
 * protocol-specific), [[device]] with opaque protocol_address, and
 * [[device.point]] with opaque address. Protocol-specific tables are kept as
 * borrowed toml_table_t pointers for the connector to interpret in
 * configure().
 */
#ifndef TDOT_CONFIG_H
#define TDOT_CONFIG_H

#include <stddef.h>
#include <stdint.h>

#include "model.h"
#include "report.h"

struct cJSON;
#include "toml.h"

#ifdef __cplusplus
extern "C" {
#endif

#define TDOT_ACCESS_READ 0x1
#define TDOT_ACCESS_WRITE 0x2
/* `access = "call_method"` (contract §3.1): the point is a method, called with
 * the `call-method` verb. Never combined with READ or WRITE, so a method point
 * is neither read, written nor a parameter. */
#define TDOT_ACCESS_CALL 0x4

/* Per-point output mode (contract §3.1): typed decodes a primitive, raw
 * publishes the wire bytes only. */
typedef enum {
    TDOT_MODE_TYPED = 0,
    TDOT_MODE_RAW,
} tdot_mode_t;

/* Bits of tdot_point_t.own_fields. */
#define TDOT_FIELD_DATATYPE 0x001
#define TDOT_FIELD_MODE 0x002
#define TDOT_FIELD_ENDIANNESS 0x004
#define TDOT_FIELD_WORD_ORDER 0x008
#define TDOT_FIELD_TRANSFORM 0x010
#define TDOT_FIELD_MAP 0x020
#define TDOT_FIELD_POLL_INTERVAL 0x040
#define TDOT_FIELD_SAMPLING_INTERVAL 0x080
#define TDOT_FIELD_SUBSCRIBE 0x100
#define TDOT_FIELD_REPORT 0x200
#define TDOT_FIELD_GROUPING 0x400
#define TDOT_FIELD_SAMPLE 0x800

/* When a point's readings are published in grouped output, and with which
 * time (contract §5.5, `grouping.by`): grouped by exact time, by a frame of
 * `ms` milliseconds, or sampled every `ms` milliseconds. */
typedef enum {
    TDOT_GROUP_TIME = 0,
    TDOT_GROUP_FRAME,
    TDOT_GROUP_SAMPLE,
} tdot_group_kind_t;

typedef struct {
    tdot_group_kind_t kind;
    long long ms; /* the frame's window or the sample period; 0 for time */
} tdot_group_by_t;

/* The names one level gives a series (contract §5.5): a point's
 * meta.measurement, a device's or [connector]'s `measurement` table. `group`
 * fills the type and the fragment of a level that does not name them itself.
 * Each NULL when the level does not name it (empty strings count as unset). */
typedef struct {
    char *type;
    char *fragment;
    char *series;
} tdot_naming_t;

/* What a `"sample"` point publishes for each period (`grouping.aggregate`). */
typedef enum {
    TDOT_AGG_MEAN = 0,
    TDOT_AGG_MIN,
    TDOT_AGG_MAX,
    TDOT_AGG_LAST,
} tdot_aggregate_t;

#define TDOT_MAX_AGGREGATES 4

/* "mean", "min", "max" or "last". */
const char *tdot_aggregate_name(tdot_aggregate_t a);

typedef struct tdot_point {
    char *id;
    tdot_datatype_t datatype;
    tdot_order_t endianness; /* default big */
    tdot_order_t word_order; /* default big */
    int access;              /* TDOT_ACCESS_* bits; default read */
    /* The value fields some definition of the point declares itself
     * (TDOT_FIELD_* bits), not inherited from the device or connector. Only
     * the loader uses it: a call_method point must declare none (§3.3). */
    unsigned own_fields;
    tdot_mode_t mode;        /* point.mode ?? device.default_mode ?? typed */
    char *unit;              /* optional */
    /* Human-readable labels (contract §3.1). `name` is a short display label,
     * `description` a longer explanation; the `id` stays a plain identifier
     * because it is a topic segment and a fragment key. They feed a
     * parameter's DTM title/description and the capability descriptor's
     * `point_labels` (§7) -- never a sample, since they are static. */
    char *name;              /* optional */
    char *description;       /* optional */
    tdot_transform_t transform;
    bool has_transform;
    char *meta_json; /* free-form [device.point.meta], serialized to JSON */
    bool subscribe;  /* default true: deliver by push when the module supports it */
    /* Default true. Only meaningful while the loader merges a point's
     * definitions (contract §3.4): a point that resolves to false is dropped
     * before the config is returned (§3.3), so every loaded point has it set. */
    bool enabled;
    /* Resolved: point ?? device ?? connector. Drives the polling schedule. */
    double poll_interval_s;
    /* The sampling interval of a pushed point (contract §3.1): how often the
     * source samples it, e.g. an OPC UA monitored item's samplingInterval.
     * While the loader merges definitions it holds the point's own setting
     * (negative: unset); once loaded it is resolved: the first
     * sampling_interval of point, device and connector, else poll_interval_s.
     * 0 asks for the source's fastest rate. The Rust runtime resolves
     * PointRef::interval the same way (ConnectorConfig::sampling_interval), so
     * the same config samples at the same rate in both builds. */
    double sampling_interval_s;
    toml_table_t *address;  /* protocol-specific, borrowed from the doc */
    /* The [library] table of the point library that supplied `address`, NULL
     * when the address is the device's own (contract §3.4). Protocol-specific
     * library settings that describe addresses (OPC UA's `namespaces`) are
     * read from here. Borrowed from the library document. Mirrors
     * PointConfig::library in the Rust SDK. */
    toml_table_t *library;
    /* The point's own `report` table (contract §5.3) as a cJSON object, every
     * definition merged key by key (a library's, then the site's), numbers
     * kept as the text they were written as (cJSON raw items). NULL when no
     * definition declares one. */
    struct cJSON *report_table;
    /* The point's value map (contract §4.3, map.h): the last definition that
     * declares one replaces it whole; NULL for none (or `map = {}`). Owned. */
    struct tdot_map *map;
    /* Effective policy: [connector] report, then the device's, then the
     * point's, merged key by key (tdot_config_report_table). */
    tdot_report_policy_t report;
    /* The point's own `grouping` table (§5.5) as written (a deprecated `batch`
     * read as `grouping`, group_by as by), merged with a library's like
     * report_table; NULL when none. */
    struct cJSON *grouping_table;
    /* Effective grouping policy in grouped output: [connector] grouping, then
     * the device's, then the point's (tdot_config_grouping_table). */
    tdot_group_by_t group_by;
    /* Under by = "sample": the aggregates of `grouping.aggregate`, in order
     * (naggregates 0 without one), and whether a list named them, so their
     * series are suffixed `_<aggregate>`. */
    tdot_aggregate_t aggregates[TDOT_MAX_AGGREGATES];
    size_t naggregates;
    bool aggregate_suffixed;
    /* `sample` (§5.5): 1 true, 0 false, -1 unset (the runtime decides). */
    int sample;

    /* Filled by the connector during configure(): */
    char *addr_json; /* address echo for the sample envelope ("addr") */
    void *proto;     /* connector's parsed address struct */

    /* Runtime state: */
    uint64_t seq;
    double next_due; /* monotonic seconds */
    /* Set by the runtime when the module accepted this point for push delivery
     * (contract §4.2). A subscribed point is off the polling schedule; it is
     * cleared whenever the device link drops, so the point falls back to
     * polling until the subscription is re-established on reconnect. */
    bool subscribed;
    /* The reporting policy's state (report.h), allocated by the runtime for a
     * point whose policy is not the passthrough; NULL otherwise. Freed with
     * the point, so a replaced configuration starts from a clean state. */
    tdot_report_state_t *report_state;
    /* A replayed sample without a source time was reported once for this
     * point (it is then handled as a live one). */
    bool warned_unstamped_replay;
    /* Point health logging (health.h): the error last logged, "" while the
     * point reads fine, and this pass's reading, held until the runtime knows
     * whether the whole pass failed (tick_state 0 = not read, 1 = good, 2 =
     * bad). */
    char bad_error[TDOT_ERR_MAX];
    char tick_error[TDOT_ERR_MAX];
    unsigned char tick_state;
} tdot_point_t;

typedef enum {
    TDOT_LINK_UNKNOWN = 0,
    TDOT_LINK_CONNECTED,
    TDOT_LINK_DISCONNECTED,
    TDOT_LINK_DEGRADED,
} tdot_link_t;

typedef struct tdot_device {
    char *name;
    /* The device *type* this instance is one of (contract §3.1): what its point
     * list describes, not where it is. Declared on the device, or inherited
     * from the first point library it references (§3.4) -- a library is the
     * point list of one device type, so it is the natural place to name it.
     *
     * It qualifies the device's parameter set names (§5.2), which are
     * tenant-wide identifiers in the cloud, and is echoed in samples and link
     * status so the registration flow can use it as the entity type. NULL when
     * nothing declares one. */
    char *type;
    /* Free-form [device.meta] serialized to JSON, NULL when absent. Echoed as
     * `meta` on the link status for the flows (e.g. meta.registration);
     * never interpreted by the runtime or the connector. */
    char *meta_json;
    toml_table_t *protocol_address; /* protocol-specific, borrowed */
    double poll_interval_s;
    double sampling_interval_s; /* as written; negative: unset */
    tdot_point_t *points;
    size_t npoints;
    /* Point libraries this device inherited its points from, in order
     * (contract §3.4, `points_from`). Resolved by the loader, so `points`
     * already holds the fully-merged list; kept only as a record of where it
     * came from. */
    char **points_from;
    size_t npoints_from;
    /* The device's `report` table (§5.3) as written, as a cJSON object (see
     * tdot_point_t.report_table); NULL when none. */
    struct cJSON *report_table;
    /* The device's `grouping` table (§5.5) as written (or its deprecated
     * `batch`, group_by as by); NULL when none. */
    struct cJSON *grouping_table;
    /* The device's `measurement` table (§5.5): the names of its points between
     * their meta.measurement and [connector] measurement. */
    tdot_naming_t measurement;
    /* Concurrent reads (§5.6): the device's max_inflight; 0 when unset. */
    long max_inflight;

    void *proto; /* connector per-device state (e.g. modbus_t*, UA_Client*) */

    /* Runtime state: */
    tdot_link_t link;
    /* Why the last connect failed (contract §8 `reason`), published with a
     * disconnected link status and cleared on connect. */
    char link_reason[TDOT_REASON_MAX];
    double backoff_s;     /* current reconnect backoff */
    double reconnect_at;  /* monotonic deadline for next reconnect attempt */
    /* The link model (contract §8.1): a transport failure leaves the device
     * `degraded` and unpolled until reconnect_at (reconnect_pending); a
     * reconnect that succeeds clears that but not `recovering`, which only a
     * healthy read ends -- the read that publishes `connected` and resets the
     * backoff. */
    bool reconnect_pending;
    bool recovering;
    /* A dead push subscription on a device that also has polled points is
     * re-armed at this monotonic time (0: none due) while its polls go on. */
    double resubscribe_at;
    /* Which points a pass of the main loop visits (schedule.h), rebuilt by the
     * runtime whenever a point's push state changes. NULL lists: walk every
     * point. */
    size_t *polled;   /* readable points not delivered by push */
    size_t npolled;
    size_t *reported; /* points with a non-passthrough report policy */
    size_t nreported;
    size_t npushed;        /* points delivered by push */
    double fastest_push_s; /* their fastest sampling interval; <0: none */
    /* The runtime's bound for the reporting pass: no reported point has
     * anything due before this monotonic time (report.h, tdot_report_next_due),
     * so the pass skips the device until then. 0 -- the initial value, and what
     * a reset, a rebuild of the lists or an unfinished pass leave -- means "look
     * now". It only ever has to be a lower bound. */
    int64_t report_next;
} tdot_device_t;

typedef struct tdot_config {
    char *path;
    char *protocol;
    char *service_name; /* default "tedge-dot-<protocol>" */
    char *log_level;    /* default "info" */
    double poll_interval_s; /* default 2.0 */
    double sampling_interval_s; /* as written; negative: unset */

    /* Liveness bounds (contract §8.1), mirroring the Rust runtime's
     * [connector] operation_timeout / stall_timeout.
     *
     * operation_timeout is the upper bound on ONE protocol-module call. The C
     * runtime cannot cancel a call in flight (a blocking libmodbus/open62541
     * call owns the thread), so instead of wrapping the call it pushes this
     * value down into the protocol library's own response timeout during
     * configure() — which is what actually makes a hung peer return.
     *
     * stall_timeout arms a watchdog over the poll loop's progress heartbeat:
     * if a loop stops making progress for this long, a protocol call is stuck
     * somewhere the response timeout does not cover and the process exits so
     * the service manager restarts it (see tdot_runtime_run_configs).
     * 0 disables the watchdog. Raised to 2x operation_timeout when set lower,
     * so one slow-but-legitimate call cannot cause a restart loop. */
    double operation_timeout_s; /* default 30.0 */
    double stall_timeout_s;     /* default 120.0; 0 disables */

    char *mqtt_host; /* default "127.0.0.1" */
    int mqtt_port;   /* default 1883 */

    toml_table_t *connection; /* protocol-specific, borrowed; may be NULL */

    /* [connector] report (§5.3), the default policy of every point, as written,
     * as a cJSON object (see tdot_point_t.report_table); NULL when none. */
    struct cJSON *report_table;

    /* Grouped output (contract §5.5): [connector] output = "group" (or its
     * deprecated name "measurements"). */
    bool output_group;
    /* [connector] measurement: the naming settings, as the ot-measurement
     * flow's parameters of the same names. NULL strings for unset. */
    tdot_naming_t measurement;
    char *measurement_separator;
    bool include_boolean; /* default true */
    /* [connector] grouping (§5.5) as written (or its deprecated `batch`,
     * group_by as by); NULL when none. */
    struct cJSON *grouping_table;
    /* Concurrent reads (§5.6): [connector] max_inflight and max_inflight_total;
     * 0 when unset (the runtime's defaults apply, concurrency.h). */
    long max_inflight;
    long max_inflight_total;

    tdot_device_t *devices;
    size_t ndevices;

    toml_table_t *root; /* owns all borrowed tables above */

    /* Parsed point-library documents (contract §3.4). A point's `address` is
     * borrowed from the document it was declared in, so every library a device
     * referenced must stay alive for as long as the config does. Libraries are
     * parsed once each and shared between the devices that reference them. */
    toml_table_t **libs;
    char **lib_paths; /* resolved path of libs[i], the cache key */
    size_t nlibs;
} tdot_config_t;

/* Load and validate one connector config, resolving the point libraries its
 * devices reference (contract §3.4, `points_from`). Returns NULL and fills err
 * on failure.
 *
 * Only the in-memory device/point lists are expanded: `cfg->root` keeps the
 * document exactly as it was written, references and all, so the management
 * verbs (§6.3) patch and persist a reference rather than baking a library's
 * points into the user's file. */
tdot_config_t *tdot_config_load(const char *path, char *err, size_t errlen);
void tdot_config_free(tdot_config_t *cfg);

/* Parse durations like "500ms", "2s", "5m", "2h" (also bare seconds).
 * Returns seconds, or -1.0 on parse failure. */
double tdot_duration_parse(const char *s);

/* True when a `points_from` entry names a path rather than a point library
 * (contract §3.4). The runtime uses it to refuse path references arriving
 * through a management command, which is a different trust boundary from a
 * config file: see tdot_runtime's handling of set-config/define-device. */
bool tdot_is_path_reference(const char *ref);
/* The point-library files a config file references (points_from), resolved as
 * tdot_config_load resolves them, sorted, without duplicates; for a reference
 * that does not resolve, every path it was looked for at. Empty when the file
 * cannot be read or parsed. Free each path and the array. */
void tdot_config_referenced_libraries(const char *path, char ***out, size_t *nout);

/* Refuse local-only settings that a management command (contract §6.3) added
 * or changed: keys (NULL-terminated list, matched at any depth of [connection]
 * and every device's protocol_address) that name files on the gateway or relax
 * security. `before`/`after` are the JSON forms of the configuration document.
 * A value the configuration already has (same device, key and value) stays
 * legal; removing one is a change too, removing a whole device is not.
 * Returns 0, or -1 with `reason` filled (the
 * key's path, never its value). Mirrors reject_local_only_settings (Rust). */
struct cJSON;
int tdot_reject_local_only_settings(const struct cJSON *before, const struct cJSON *after,
                                    const char *const *keys, char *reason, size_t rlen);

/* The merged `report` table of one point (contract §5.3): [connector], then its
 * device, then the point, key by key. An object, possibly empty; caller
 * cJSON_Delete()s. Mirrors ConnectorConfig::report_table (Rust). */
struct cJSON *tdot_config_report_table(const tdot_config_t *cfg, const tdot_device_t *dev,
                                       const tdot_point_t *pt);

/* The merged `grouping` table of one point (contract §5.5), merged like
 * tdot_config_report_table. Caller cJSON_Delete()s. Mirrors
 * ConnectorConfig::grouping_table (Rust). */
struct cJSON *tdot_config_grouping_table(const tdot_config_t *cfg, const tdot_device_t *dev,
                                         const tdot_point_t *pt);

/* The capability descriptor's `outputs` array (contract §7): each device's
 * output ("single" or "group") and its merged `grouping` table ([connector],
 * then the device), with the default `by` filled in. NULL for a connector in
 * single output that sets no grouping (or batch) anywhere. Caller cJSON_Delete()s. Mirrors measure::describe (Rust). */
struct cJSON *tdot_config_outputs(const tdot_config_t *cfg);

/* The capability descriptor's `reports` object (contract §7): `default` (the
 * [connector] report as written), `devices` (each device's report as written)
 * and `points` (the merged table of each point whose policy differs from its
 * device's merged one). Each table's keys in the canonical order. NULL when no
 * report is configured anywhere. Caller cJSON_Delete()s. */
struct cJSON *tdot_config_reports(const tdot_config_t *cfg);

tdot_device_t *tdot_config_device(tdot_config_t *cfg, const char *name);
tdot_point_t *tdot_device_point(tdot_device_t *dev, const char *id);

/* The whole configuration document as a JSON string (tables -> objects,
 * arrays-of-tables -> arrays). Used by the management verbs, which patch the
 * document and write it back as TOML. Caller frees. */
char *tdot_config_root_json(const tdot_config_t *cfg);

/* A point's `address` table exactly as configured, as a JSON object (an empty
 * one when it has none). For the capability descriptor's `methods` (contract
 * §7), which copies it without interpreting it. Caller frees (cJSON_Delete). */
struct cJSON *tdot_point_address_json(const tdot_point_t *pt);

/* What a configuration was loaded from, as one JSON string: its document and
 * every point library it resolved, in load order. Two configurations with the
 * same fingerprint resolve to the same devices and points, which is how a
 * reload (SIGHUP) tells an unchanged file -- a comment edit, say -- from one
 * that has to be applied. Caller frees. */
char *tdot_config_fingerprint(const tdot_config_t *cfg);

/* Free the connector-owned per-device/per-point state (dev->proto, pt->proto)
 * so the connector can be re-configured against the same config. Transports
 * must have been released with disconnect_device() first. */
void tdot_config_release_protos(tdot_config_t *cfg);

/* Move the contents of `src` into `dst` (freeing dst's previous contents and
 * the src struct), so every pointer to dst stays valid across a live reload.
 * dst keeps its own `path`. */
void tdot_config_replace(tdot_config_t *dst, tdot_config_t *src);

#ifdef __cplusplus
}
#endif

#endif /* TDOT_CONFIG_H */
