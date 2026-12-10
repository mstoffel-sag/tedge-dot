#include "tedge_dot/config.h"
#include <stdbool.h>

#include <ctype.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "cjson/cJSON.h"
#include "tedge_dot/map.h"
#include "tedge_dot/measure.h"
#include "tedge_dot/schedule.h"

/* ---- known keys (contract §3.3) -------------------------------------------
 * The keys a contract-level table may carry. Anything else is refused, with the
 * nearest known key suggested, so a misspelt setting -- `polling_interval` for
 * `poll_interval` -- is reported instead of silently doing nothing. The
 * protocol-specific objects (`connection`, `protocol_address`, `address`) and
 * `meta` are free-form and not checked. The Rust loader
 * (impl/rust/crates/sdk/src/library.rs `check_keys`) refuses the same keys with
 * the same message. */
static const char *const TOP_KEYS[] = {"connector", "mqtt", "connection", "device", NULL};
static const char *const CONNECTOR_KEYS[] = {
    "protocol",          "service_name",  "poll_interval",      "sampling_interval",
    "log_level",         "operation_timeout", "stall_timeout",  "point_library_path",
    "report",            "output",        "measurement",        "grouping",
    "batch",             "max_inflight",  "max_inflight_total",
    NULL};
static const char *const MQTT_KEYS[] = {"host", "port", NULL};
static const char *const DEVICE_KEYS[] = {
    "name",         "type",        "protocol_address", "poll_interval",
    "sampling_interval", "default_mode", "points_from", "point",
    "enabled",      "report",      "measurement",      "grouping",
    "batch",        "max_inflight", "meta", NULL};
static const char *const POINT_KEYS[] = {
    "id",      "mode",   "datatype", "endianness",  "word_order",
    "poll_interval", "sampling_interval", "address", "access", "unit", "name",
    "description",
    "transform", "meta", "subscribe", "enabled", "report", "map", "grouping", "batch",
    "sample", NULL};
static const char *const MAP_KEYS[] = {"cases", "default", "as", NULL};
/* Grouped output (contract §5.5), as measure.rs lists them. `batch` is the
 * deprecated name of `grouping`, and its `group_by` of `by`. */
static const char *const GROUPING_KEYS[] = {"by", "window", "every", "aggregate", NULL};
static const char *const BATCH_KEYS[] = {"group_by", "window", "every", "aggregate", NULL};
static const char BATCH_AND_GROUPING[] =
    "batch and grouping cannot both be set (batch is the deprecated name of grouping)";
static const char BATCH_DEPRECATED[] = "batch is deprecated: use grouping (group_by is now by)";
static const char *const AGGREGATES[] = {"mean", "min", "max", "last"};

const char *tdot_aggregate_name(tdot_aggregate_t a) {
    return (unsigned)a < 4 ? AGGREGATES[a] : "";
}

/* The aggregate named `s`, or -1. */
static int aggregate_of(const char *s) {
    for (int i = 0; i < 4; i++)
        if (strcmp(s, AGGREGATES[i]) == 0)
            return i;
    return -1;
}
static const char *const MEASUREMENT_KEYS[] = {"type",  "fragment",        "series",
                                               "group", "point_separator", "include_boolean",
                                               NULL};
static const char *const DEVICE_MEASUREMENT_KEYS[] = {"type", "fragment", "series", "group",
                                                      NULL};
/* The two modes, then their deprecated names ("samples" is "single",
 * "measurements" is "group"). */
static const char *const OUTPUTS[] = {"single", "group", "samples", "measurements", NULL};
static const char *const CASE_KEYS[] = {"eq", "min", "max", "to", "write", NULL};
static const char *const TRANSFORM_KEYS[] = {"multiplier", "divisor",
                                             "decimal_shift", "offset", NULL};
static const char *const LIBRARY_TOP_KEYS[] = {"library", "point", NULL};
/* `namespaces` is OPC UA's namespace table (its connector spec §3.4): it
 * describes the library's addresses, so it travels with them (point->library).
 * The loader does not interpret it. */
static const char *const LIBRARY_KEYS[] = {"protocol", "type", "description",
                                           "version", "namespaces", NULL};

/* Levenshtein distance over bytes (as the Rust loader computes it). */
static size_t edit_distance(const char *a, const char *b) {
    size_t la = strlen(a), lb = strlen(b);
    size_t *prev = malloc((lb + 1) * sizeof *prev);
    size_t *cur = malloc((lb + 1) * sizeof *cur);
    if (!prev || !cur) {
        free(prev);
        free(cur);
        return (size_t)-1;
    }
    for (size_t j = 0; j <= lb; j++)
        prev[j] = j;
    for (size_t i = 1; i <= la; i++) {
        cur[0] = i;
        for (size_t j = 1; j <= lb; j++) {
            size_t best = prev[j - 1] + (a[i - 1] != b[j - 1]);
            if (prev[j] + 1 < best)
                best = prev[j] + 1;
            if (cur[j - 1] + 1 < best)
                best = cur[j - 1] + 1;
            cur[j] = best;
        }
        size_t *swap = prev;
        prev = cur;
        cur = swap;
    }
    size_t distance = prev[lb];
    free(prev);
    free(cur);
    return distance;
}

/* The known key an unknown one most resembles, when it is close enough to be
 * what was meant: within an edit distance of a third of the key's length, and
 * at least 2. Ties go to the first known key. NULL when none is. */
static const char *nearest_key(const char *key, const char *const *known) {
    const char *nearest = NULL;
    size_t nearest_distance = 0;
    for (const char *const *k = known; *k; k++) {
        size_t distance = edit_distance(key, *k);
        if (!nearest || distance < nearest_distance) {
            nearest = *k;
            nearest_distance = distance;
        }
    }
    size_t limit = strlen(key) / 3 < 2 ? 2 : strlen(key) / 3;
    return nearest && nearest_distance <= limit ? nearest : NULL;
}

static int compare_keys(const void *a, const void *b) {
    return strcmp(*(const char *const *)a, *(const char *const *)b);
}

/* Append to `err` as snprintf would, never past `errlen`. */
static void append(char *err, size_t errlen, size_t *used, const char *fmt, ...) {
    if (*used >= errlen)
        return;
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(err + *used, errlen - *used, fmt, ap);
    va_end(ap);
    *used = n < 0 ? errlen : *used + (size_t)n;
}

/* Refuse the keys of `tbl` that are not in `known` (NULL-terminated), naming
 * the table (`place`) and, for each, the known key it most resembles (see
 * nearest_key). Every unknown key is listed, in byte order, as the Rust loader
 * lists them: tomlc99 keeps file order, the Rust parser sorts. Returns 0, or -1
 * with `err` filled. */
static int check_keys(toml_table_t *tbl, const char *const *known,
                      const char *place, char *err, size_t errlen) {
    int nkeys = 0;
    while (toml_key_in(tbl, nkeys))
        nkeys++;
    const char **unknown = malloc((size_t)(nkeys ? nkeys : 1) * sizeof *unknown);
    if (!unknown) {
        snprintf(err, errlen, "out of memory checking the keys of %s", place);
        return -1;
    }
    size_t n = 0;
    for (int i = 0; i < nkeys; i++) {
        const char *key = toml_key_in(tbl, i);
        bool is_known = false;
        for (const char *const *k = known; *k && !is_known; k++)
            is_known = strcmp(*k, key) == 0;
        if (!is_known)
            unknown[n++] = key;
    }
    if (n == 0) {
        free(unknown);
        return 0;
    }
    qsort(unknown, n, sizeof *unknown, compare_keys);
    size_t used = 0;
    if (n == 1)
        append(err, errlen, &used, "unknown key '%s' in %s", unknown[0], place);
    else
        append(err, errlen, &used, "unknown keys in %s: ", place);
    for (size_t i = 0; i < n; i++) {
        const char *nearest = nearest_key(unknown[i], known);
        if (n > 1)
            append(err, errlen, &used, "%s'%s'", i ? ", " : "", unknown[i]);
        if (nearest)
            append(err, errlen, &used, " (did you mean '%s'?)", nearest);
    }
    free(unknown);
    return -1;
}

/* The keys of one point definition, inline or in a point library, and of its
 * transform. */
static int check_point_keys(toml_table_t *pt, char *err, size_t errlen) {
    toml_datum_t id = toml_string_in(pt, "id");
    char place[256];
    snprintf(place, sizeof place, "point '%s'", id.ok ? id.u.s : "<unnamed>");
    int rc = check_keys(pt, POINT_KEYS, place, err, errlen);
    toml_table_t *transform = toml_table_in(pt, "transform");
    if (rc == 0 && transform) {
        snprintf(place, sizeof place, "the transform of point '%s'",
                 id.ok ? id.u.s : "<unnamed>");
        rc = check_keys(transform, TRANSFORM_KEYS, place, err, errlen);
    }
    toml_table_t *report = toml_table_in(pt, "report");
    if (rc == 0 && report) {
        snprintf(place, sizeof place, "the report of point '%s'",
                 id.ok ? id.u.s : "<unnamed>");
        rc = check_keys(report, TDOT_REPORT_KEYS, place, err, errlen);
    }
    toml_table_t *grouping = toml_table_in(pt, "grouping");
    if (rc == 0 && grouping) {
        snprintf(place, sizeof place, "the grouping of point '%s'",
                 id.ok ? id.u.s : "<unnamed>");
        rc = check_keys(grouping, GROUPING_KEYS, place, err, errlen);
    }
    toml_table_t *batch = toml_table_in(pt, "batch");
    if (rc == 0 && batch) {
        snprintf(place, sizeof place, "the batch of point '%s'",
                 id.ok ? id.u.s : "<unnamed>");
        rc = check_keys(batch, BATCH_KEYS, place, err, errlen);
    }
    toml_table_t *map = toml_table_in(pt, "map");
    if (rc == 0 && map) {
        snprintf(place, sizeof place, "the map of point '%s'", id.ok ? id.u.s : "<unnamed>");
        rc = check_keys(map, MAP_KEYS, place, err, errlen);
        toml_array_t *cases = toml_array_in(map, "cases");
        for (int i = 0; rc == 0 && cases && i < toml_array_nelem(cases); i++) {
            toml_table_t *c = toml_table_at(cases, i);
            if (!c)
                continue;
            snprintf(place, sizeof place, "map.cases[%d] of point '%s'", i,
                     id.ok ? id.u.s : "<unnamed>");
            rc = check_keys(c, CASE_KEYS, place, err, errlen);
        }
    }
    if (id.ok)
        free(id.u.s);
    return rc;
}

/* The keys of a connector configuration, table by table (§3.3): the top level,
 * [connector], [mqtt], every device -- a disabled one included, since a
 * misspelt key is a mistake whether or not the device is switched on -- and
 * its inline points. Mirrors `check_document` in the Rust loader. */
static int check_document_keys(toml_table_t *root, char *err, size_t errlen) {
    if (check_keys(root, TOP_KEYS, "the top level", err, errlen) != 0)
        return -1;
    toml_table_t *conn = toml_table_in(root, "connector");
    if (conn && check_keys(conn, CONNECTOR_KEYS, "[connector]", err, errlen) != 0)
        return -1;
    toml_table_t *conn_report = conn ? toml_table_in(conn, "report") : NULL;
    if (conn_report && check_keys(conn_report, TDOT_REPORT_KEYS, "the report of [connector]",
                                  err, errlen) != 0)
        return -1;
    toml_table_t *conn_grouping = conn ? toml_table_in(conn, "grouping") : NULL;
    if (conn_grouping && check_keys(conn_grouping, GROUPING_KEYS, "the grouping of [connector]",
                                    err, errlen) != 0)
        return -1;
    toml_table_t *conn_batch = conn ? toml_table_in(conn, "batch") : NULL;
    if (conn_batch &&
        check_keys(conn_batch, BATCH_KEYS, "the batch of [connector]", err, errlen) != 0)
        return -1;
    toml_table_t *conn_meas = conn ? toml_table_in(conn, "measurement") : NULL;
    if (conn_meas && check_keys(conn_meas, MEASUREMENT_KEYS, "the measurement of [connector]",
                                err, errlen) != 0)
        return -1;
    toml_table_t *mqtt = toml_table_in(root, "mqtt");
    if (mqtt && check_keys(mqtt, MQTT_KEYS, "[mqtt]", err, errlen) != 0)
        return -1;
    toml_array_t *devices = toml_array_in(root, "device");
    int ndevices = devices ? toml_array_nelem(devices) : 0;
    for (int i = 0; i < ndevices; i++) {
        toml_table_t *dt = toml_table_at(devices, i);
        if (!dt)
            continue;
        toml_datum_t name = toml_string_in(dt, "name");
        char place[256];
        snprintf(place, sizeof place, "device '%s'", name.ok ? name.u.s : "<unnamed>");
        char report_place[300], measurement_place[300], grouping_place[300], batch_place[300];
        snprintf(report_place, sizeof report_place, "the report of device '%s'",
                 name.ok ? name.u.s : "<unnamed>");
        snprintf(measurement_place, sizeof measurement_place, "the measurement of device '%s'",
                 name.ok ? name.u.s : "<unnamed>");
        snprintf(grouping_place, sizeof grouping_place, "the grouping of device '%s'",
                 name.ok ? name.u.s : "<unnamed>");
        snprintf(batch_place, sizeof batch_place, "the batch of device '%s'",
                 name.ok ? name.u.s : "<unnamed>");
        if (name.ok)
            free(name.u.s);
        if (check_keys(dt, DEVICE_KEYS, place, err, errlen) != 0)
            return -1;
        toml_table_t *dev_report = toml_table_in(dt, "report");
        if (dev_report &&
            check_keys(dev_report, TDOT_REPORT_KEYS, report_place, err, errlen) != 0)
            return -1;
        toml_table_t *dev_meas = toml_table_in(dt, "measurement");
        if (dev_meas &&
            check_keys(dev_meas, DEVICE_MEASUREMENT_KEYS, measurement_place, err, errlen) != 0)
            return -1;
        toml_table_t *dev_grouping = toml_table_in(dt, "grouping");
        if (dev_grouping &&
            check_keys(dev_grouping, GROUPING_KEYS, grouping_place, err, errlen) != 0)
            return -1;
        toml_table_t *dev_batch = toml_table_in(dt, "batch");
        if (dev_batch && check_keys(dev_batch, BATCH_KEYS, batch_place, err, errlen) != 0)
            return -1;
        toml_array_t *points = toml_array_in(dt, "point");
        int npoints = points ? toml_array_nelem(points) : 0;
        for (int j = 0; j < npoints; j++) {
            toml_table_t *pt = toml_table_at(points, j);
            if (pt && check_point_keys(pt, err, errlen) != 0)
                return -1;
        }
    }
    return 0;
}

static bool key_present(toml_table_t *tbl, const char *key);

/* A table level that sets `batch` reads it as `grouping` (§5.5); one that sets
 * both is refused. Sets *deprecated when it has a `batch`. As measure.rs
 * rewrite_batch, without the rewrite: tomlc99 tables are read-only, so the
 * readers (grouping_of) take either name. */
static int batch_and_grouping(toml_table_t *t, bool *deprecated, char *err, size_t errlen) {
    if (!t || !key_present(t, "batch"))
        return 0;
    *deprecated = true;
    if (key_present(t, "grouping")) {
        snprintf(err, errlen, "%s", BATCH_AND_GROUPING);
        return -1;
    }
    return 0;
}

/* Every table level of a configuration that may set `batch`: [connector], each
 * device (disabled ones included) and each inline point, right after the keys
 * were checked as written and before any value is. Mirrors rewrite_batches in
 * the Rust loader, place prefixes included. */
static int check_batches(toml_table_t *root, bool *deprecated, char *err, size_t errlen) {
    char why[256];
    toml_table_t *conn = toml_table_in(root, "connector");
    if (batch_and_grouping(conn, deprecated, why, sizeof why) != 0) {
        snprintf(err, errlen, "[connector] %s", why);
        return -1;
    }
    toml_array_t *devices = toml_array_in(root, "device");
    int ndevices = devices ? toml_array_nelem(devices) : 0;
    for (int i = 0; i < ndevices; i++) {
        toml_table_t *dt = toml_table_at(devices, i);
        if (!dt)
            continue;
        toml_datum_t name = toml_string_in(dt, "name");
        const char *dname = name.ok ? name.u.s : "<unnamed>";
        int rc = 0;
        if (batch_and_grouping(dt, deprecated, why, sizeof why) != 0) {
            snprintf(err, errlen, "device '%s': %s", dname, why);
            rc = -1;
        }
        toml_array_t *points = toml_array_in(dt, "point");
        int npoints = points ? toml_array_nelem(points) : 0;
        for (int j = 0; rc == 0 && j < npoints; j++) {
            toml_table_t *pt = toml_table_at(points, j);
            if (batch_and_grouping(pt, deprecated, why, sizeof why) != 0) {
                toml_datum_t id = toml_string_in(pt, "id");
                snprintf(err, errlen, "device '%s': point '%s': %s", dname,
                         id.ok ? id.u.s : "<unnamed>", why);
                if (id.ok)
                    free(id.u.s);
                rc = -1;
            }
        }
        if (name.ok)
            free(name.u.s);
        if (rc != 0)
            return -1;
    }
    return 0;
}

static char *dup_or(const char *s, const char *dflt) {
    return strdup(s ? s : dflt);
}

/* A thin-edge duration string ("500ms", "2s", "1.5m", "2h") in seconds: a
 * decimal number (digits, optionally '.' and more digits) followed by an
 * optional unit, where no unit means seconds and "ms" takes whole milliseconds
 * only. isspace() whitespace may surround the number and the unit. Anything
 * else is -1: signs, exponents, inf/nan, and 2^64 seconds or more (what the
 * Rust SDK's Duration cannot hold). The Rust `parse_duration` accepts exactly
 * the same strings, because both loaders refuse a poll_interval this rejects
 * and must refuse the same files. */
double tdot_duration_parse(const char *s) {
    if (!s)
        return -1.0;
    while (isspace((unsigned char)*s))
        s++;
    const char *number = s;
    while (isdigit((unsigned char)*s))
        s++;
    if (s == number)
        return -1.0;
    bool fraction = *s == '.';
    if (fraction) {
        const char *digits = ++s;
        while (isdigit((unsigned char)*s))
            s++;
        if (s == digits)
            return -1.0;
    }
    while (isspace((unsigned char)*s))
        s++;
    size_t unit = strlen(s);
    while (unit && isspace((unsigned char)s[unit - 1]))
        unit--;
    double scale;
    if (unit == 2 && strncmp(s, "ms", 2) == 0) {
        if (fraction)
            return -1.0;
        errno = 0;
        unsigned long long ms = strtoull(number, NULL, 10);
        return errno == ERANGE ? -1.0 : (double)ms / 1000.0;
    } else if (unit == 0 || (unit == 1 && *s == 's')) {
        scale = 1.0;
    } else if (unit == 1 && *s == 'm') {
        scale = 60.0;
    } else if (unit == 1 && *s == 'h') {
        scale = 3600.0;
    } else {
        return -1.0;
    }
    double secs = strtod(number, NULL) * scale;
    return secs < 18446744073709551616.0 ? secs : -1.0;
}

/* Convert an arbitrary toml value/table/array to a cJSON node (for the
 * free-form point `meta` echo). */
static cJSON *toml_to_json_table(toml_table_t *t);

static cJSON *toml_to_json_array(toml_array_t *a) {
    cJSON *arr = cJSON_CreateArray();
    for (int i = 0; i < toml_array_nelem(a); i++) {
        toml_datum_t d;
        toml_table_t *tt;
        toml_array_t *ta;
        if ((tt = toml_table_at(a, i)))
            cJSON_AddItemToArray(arr, toml_to_json_table(tt));
        else if ((ta = toml_array_at(a, i)))
            cJSON_AddItemToArray(arr, toml_to_json_array(ta));
        else if ((d = toml_string_at(a, i)).ok) {
            cJSON_AddItemToArray(arr, cJSON_CreateString(d.u.s));
            free(d.u.s);
        } else if ((d = toml_bool_at(a, i)).ok)
            cJSON_AddItemToArray(arr, cJSON_CreateBool(d.u.b));
        else if ((d = toml_int_at(a, i)).ok)
            cJSON_AddItemToArray(arr, cJSON_CreateNumber((double)d.u.i));
        else if ((d = toml_double_at(a, i)).ok)
            cJSON_AddItemToArray(arr, cJSON_CreateNumber(d.u.d));
    }
    return arr;
}

static cJSON *toml_to_json_table(toml_table_t *t) {
    cJSON *obj = cJSON_CreateObject();
    for (int i = 0;; i++) {
        const char *key = toml_key_in(t, i);
        if (!key)
            break;
        toml_datum_t d;
        toml_table_t *tt;
        toml_array_t *ta;
        if ((tt = toml_table_in(t, key)))
            cJSON_AddItemToObject(obj, key, toml_to_json_table(tt));
        else if ((ta = toml_array_in(t, key)))
            cJSON_AddItemToObject(obj, key, toml_to_json_array(ta));
        else if ((d = toml_string_in(t, key)).ok) {
            cJSON_AddItemToObject(obj, key, cJSON_CreateString(d.u.s));
            free(d.u.s);
        } else if ((d = toml_bool_in(t, key)).ok)
            cJSON_AddItemToObject(obj, key, cJSON_CreateBool(d.u.b));
        else if ((d = toml_int_in(t, key)).ok)
            cJSON_AddItemToObject(obj, key, cJSON_CreateNumber((double)d.u.i));
        else if ((d = toml_double_in(t, key)).ok)
            cJSON_AddItemToObject(obj, key, cJSON_CreateNumber(d.u.d));
    }
    return obj;
}

static char *toml_table_to_json_string(toml_table_t *t) {
    cJSON *obj = toml_to_json_table(t);
    char *s = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    return s;
}

/* Byte/word order, assigned only when the table declares it so an overriding
 * definition cannot silently reset an inherited "little". */
static void apply_order(toml_table_t *t, const char *key, tdot_order_t *out) {
    toml_datum_t d = toml_string_in(t, key);
    if (!d.ok)
        return;
    *out = strcmp(d.u.s, "little") == 0 ? TDOT_ORDER_LITTLE : TDOT_ORDER_BIG;
    free(d.u.s);
}

static int parse_mode(toml_table_t *t, const char *key, tdot_mode_t *out) {
    toml_datum_t d = toml_string_in(t, key);
    if (!d.ok)
        return 1; /* absent */
    int rc = 0;
    if (strcmp(d.u.s, "raw") == 0)
        *out = TDOT_MODE_RAW;
    else if (strcmp(d.u.s, "typed") == 0)
        *out = TDOT_MODE_TYPED;
    else
        rc = -1;
    free(d.u.s);
    return rc;
}

/* ---- point parsing -------------------------------------------------------
 * Split in three so a point can be built from several definitions (contract
 * §3.4): a device's point libraries in order, then its own inline points, with
 * a repeated id patching the definition inherited so far. `apply_point_table`
 * therefore touches ONLY the keys the table actually declares, which is also
 * exactly what a single inline definition needs. */

/* Deep-merge `patch` into `target`: objects merge recursively, everything else
 * replaces. Mirrors the Rust resolver's rule for `meta`. */
static void json_deep_merge(cJSON *target, const cJSON *patch) {
    const cJSON *x;
    cJSON_ArrayForEach(x, patch) {
        cJSON *existing = cJSON_GetObjectItemCaseSensitive(target, x->string);
        if (existing && cJSON_IsObject(existing) && cJSON_IsObject(x))
            json_deep_merge(existing, x);
        else if (existing)
            cJSON_ReplaceItemInObjectCaseSensitive(target, x->string,
                                                   cJSON_Duplicate(x, 1));
        else
            cJSON_AddItemToObject(target, x->string, cJSON_Duplicate(x, 1));
    }
}

/* `meta` is merged key by key rather than replaced, so an override can add
 * meta.parameter.title without restating the rest of the point's meta. */
static void merge_meta(char **dst_json, toml_table_t *meta) {
    char *incoming = toml_table_to_json_string(meta);
    if (!*dst_json) {
        *dst_json = incoming;
        return;
    }
    cJSON *base = cJSON_Parse(*dst_json);
    cJSON *patch = cJSON_Parse(incoming);
    free(incoming);
    if (base && patch) {
        json_deep_merge(base, patch);
        char *merged = cJSON_PrintUnformatted(base);
        if (merged) {
            free(*dst_json);
            *dst_json = merged;
        }
    }
    cJSON_Delete(base);
    cJSON_Delete(patch);
}

static bool key_present(toml_table_t *tbl, const char *key);

/* ---- report tables (contract §5.3) -----------------------------------------
 * Kept as cJSON objects whose numbers are raw text, exactly as written: the
 * capability descriptor echoes them (§7), and an integer must stay an integer
 * and a float a float there, as the Rust build (serde_json) prints them. */

/* The shortest text that reads back as the same double, with ".0" on a whole
 * number so it stays a float, and a bare exponent ("1e-7", not "1e-07"). */
static void format_float(double d, char *buf, size_t len) {
    for (int prec = 1; prec <= 17; prec++) {
        snprintf(buf, len, "%.*g", prec, d);
        if (strtod(buf, NULL) == d)
            break;
    }
    char *e = strchr(buf, 'e');
    if (e) {
        char *digits = e + 1;
        if (*digits == '+')
            memmove(digits, digits + 1, strlen(digits));
        if (*digits == '-')
            digits++;
        while (digits[0] == '0' && digits[1])
            memmove(digits, digits + 1, strlen(digits));
    } else if (!strchr(buf, '.') && isfinite(d)) {
        size_t n = strlen(buf);
        snprintf(buf + n, len - n, ".0");
    }
}

static cJSON *report_to_json(toml_table_t *t) {
    cJSON *obj = cJSON_CreateObject();
    for (int i = 0;; i++) {
        const char *key = toml_key_in(t, i);
        if (!key)
            break;
        toml_datum_t d;
        char num[64];
        if ((d = toml_string_in(t, key)).ok) {
            cJSON_AddItemToObject(obj, key, cJSON_CreateString(d.u.s));
            free(d.u.s);
        } else if ((d = toml_bool_in(t, key)).ok) {
            cJSON_AddItemToObject(obj, key, cJSON_CreateBool(d.u.b));
        } else if ((d = toml_int_in(t, key)).ok) {
            snprintf(num, sizeof num, "%lld", (long long)d.u.i);
            cJSON_AddItemToObject(obj, key, cJSON_CreateRaw(num));
        } else if ((d = toml_double_in(t, key)).ok) {
            format_float(d.u.d, num, sizeof num);
            cJSON_AddItemToObject(obj, key, cJSON_CreateRaw(num));
        } else if (toml_array_in(t, key)) {
            /* grouping.aggregate's list of names (check_grouping_values). */
            toml_array_t *list = toml_array_in(t, key);
            cJSON *arr = cJSON_CreateArray();
            for (int j = 0; j < toml_array_nelem(list); j++)
                if ((d = toml_string_at(list, j)).ok) {
                    cJSON_AddItemToArray(arr, cJSON_CreateString(d.u.s));
                    free(d.u.s);
                }
            cJSON_AddItemToObject(obj, key, arr);
        }
        /* Nothing else survives check_report_values and check_grouping_values. */
    }
    return obj;
}

/* Merge `over` into `*base` key by key (creating it), as a later definition
 * of a point patches a library's `report`: DEEP_MERGED_KEYS in the Rust
 * resolver, with `meta` and `transform`. */
static void merge_report_json(cJSON **base, const cJSON *over) {
    if (!over)
        return;
    if (!*base)
        *base = cJSON_CreateObject();
    const cJSON *x;
    cJSON_ArrayForEach(x, over) {
        if (cJSON_GetObjectItemCaseSensitive(*base, x->string))
            cJSON_ReplaceItemInObjectCaseSensitive(*base, x->string, cJSON_Duplicate(x, 1));
        else
            cJSON_AddItemToObject(*base, x->string, cJSON_Duplicate(x, 1));
    }
}

/* Merge one level's `grouping` table over `base`. A table that sets
 * `aggregate` without `by` chooses "sample" (§5.5), at its own level. As
 * measure.rs merge_grouping_level. */
static void merge_grouping_json(cJSON **base, const cJSON *level) {
    merge_report_json(base, level);
    if (level && cJSON_GetObjectItemCaseSensitive(level, "aggregate") &&
        !cJSON_GetObjectItemCaseSensitive(level, "by")) {
        cJSON_DeleteItemFromObjectCaseSensitive(*base, "by");
        cJSON_AddStringToObject(*base, "by", "sample");
    }
}

/* The name under which `owner` sets its grouping table: "grouping", or the
 * deprecated "batch" (whose policy key is `group_by` rather than `by`); NULL
 * when it sets none. check_batches refused a level that sets both. */
static const char *grouping_of(toml_table_t *owner, const char **by_key) {
    *by_key = "by";
    if (key_present(owner, "grouping"))
        return "grouping";
    if (key_present(owner, "batch")) {
        *by_key = "group_by";
        return "batch";
    }
    return NULL;
}

/* `owner`'s grouping table as a cJSON object, a deprecated `batch` read as
 * `grouping` (group_by renamed by); NULL when it has none. */
static cJSON *grouping_to_json(toml_table_t *owner) {
    const char *by_key;
    const char *name = grouping_of(owner, &by_key);
    toml_table_t *t = name ? toml_table_in(owner, name) : NULL;
    if (!t)
        return NULL;
    cJSON *obj = report_to_json(t);
    if (strcmp(by_key, "by") != 0) {
        cJSON *by = cJSON_DetachItemFromObjectCaseSensitive(obj, by_key);
        if (by)
            cJSON_AddItemToObject(obj, "by", by);
    }
    return obj;
}

static void merge_report(cJSON **base, toml_table_t *report) {
    cJSON *incoming = report_to_json(report);
    merge_report_json(base, incoming);
    cJSON_Delete(incoming);
}

/* Defaults for a point that has no definition yet. */
static void init_point(tdot_point_t *point, double device_interval,
                       tdot_mode_t device_mode) {
    memset(point, 0, sizeof *point);
    point->mode = device_mode;
    point->endianness = TDOT_ORDER_BIG;
    point->word_order = TDOT_ORDER_BIG;
    point->access = TDOT_ACCESS_READ;
    point->subscribe = true;
    point->enabled = true;
    point->poll_interval_s = device_interval;
    point->sampling_interval_s = -1.0; /* unset until a definition sets it */
    point->sample = -1;
    tdot_transform_init(&point->transform);
}

/* ---- field values (contract §3.3) ----------------------------------------
 * The values a contract-level field may take, as config.schema.json enumerates
 * them. The Rust loader (impl/rust/crates/sdk/src/library.rs
 * `check_point_fields`) checks the same fields, in the same order, with the
 * same messages: the two must reject exactly the same files. */
static const char *const MODES[] = {"raw", "typed", NULL};
static const char *const DATATYPES[] = {
    "bool",   "int8",   "uint8",   "int16",   "uint16", "int32", "uint32",
    "int64",  "uint64", "float32", "float64", "string", "bytes", NULL};
static const char *const ORDERS[] = {"big", "little", NULL};
static const char *const ACCESSES[] = {"read", "write", "read_write", "call_method",
                                        NULL};
#define DURATION_EXPECTED "a duration such as \"500ms\", \"2s\" or \"5m\""

/* `key` of `tbl`, when present, must be one of `allowed` (NULL-terminated),
 * spelt exactly. Returns 0, or -1 with `err` filled. */
static int check_one_of(toml_table_t *tbl, const char *key,
                        const char *const *allowed, char *err, size_t errlen) {
    if (!key_present(tbl, key))
        return 0;
    toml_datum_t d = toml_string_in(tbl, key);
    for (const char *const *a = allowed; d.ok && *a; a++)
        if (strcmp(*a, d.u.s) == 0) {
            free(d.u.s);
            return 0;
        }
    size_t used = 0;
    append(err, errlen, &used, "%s must be one of ", key);
    for (const char *const *a = allowed; *a; a++)
        append(err, errlen, &used, "%s\"%s\"", a == allowed ? "" : ", ", *a);
    if (d.ok) {
        append(err, errlen, &used, " (got '%s')", d.u.s);
        free(d.u.s);
    }
    return -1;
}

/* `key` of `tbl`, when present, must be a duration tdot_duration_parse accepts. */
static int check_duration(toml_table_t *tbl, const char *key, char *err,
                          size_t errlen) {
    if (!key_present(tbl, key))
        return 0;
    toml_datum_t d = toml_string_in(tbl, key);
    if (!d.ok) {
        snprintf(err, errlen, "%s must be " DURATION_EXPECTED, key);
        return -1;
    }
    bool ok = tdot_duration_parse(d.u.s) >= 0;
    if (!ok)
        snprintf(err, errlen, "%s must be " DURATION_EXPECTED " (got '%s')", key, d.u.s);
    free(d.u.s);
    return ok ? 0 : -1;
}

typedef enum { SHAPE_STRING, SHAPE_BOOL, SHAPE_TABLE, SHAPE_NUMBER, SHAPE_INT32 } shape_t;

/* `key` of `tbl`, when present, must have `shape`; `prefix` qualifies the key
 * in the message ("transform."). */
static int check_shape(toml_table_t *tbl, const char *key, shape_t shape,
                       const char *prefix, char *err, size_t errlen) {
    if (!key_present(tbl, key))
        return 0;
    toml_datum_t d;
    bool ok = false;
    const char *expected = "";
    switch (shape) {
    case SHAPE_STRING:
        d = toml_string_in(tbl, key);
        ok = d.ok;
        if (d.ok)
            free(d.u.s);
        expected = "a string";
        break;
    case SHAPE_BOOL:
        ok = toml_bool_in(tbl, key).ok;
        expected = "true or false";
        break;
    case SHAPE_TABLE:
        ok = toml_table_in(tbl, key) != NULL;
        expected = "a table";
        break;
    case SHAPE_NUMBER:
        ok = toml_int_in(tbl, key).ok || toml_double_in(tbl, key).ok;
        expected = "a number";
        break;
    case SHAPE_INT32:
        d = toml_int_in(tbl, key);
        ok = d.ok && d.u.i >= INT32_MIN && d.u.i <= INT32_MAX;
        expected = "an integer between -2147483648 and 2147483647";
        break;
    }
    if (ok)
        return 0;
    snprintf(err, errlen, "%s%s must be %s", prefix, key, expected);
    return -1;
}

/* The types of the document's top-level settings (§3.3), checked as the Rust
 * loader checks them (library.rs `check_settings`), with the same messages.
 * Everything here used to fall back to its default when mistyped. */
static int check_settings(toml_table_t *root, toml_table_t *conn, char *err, size_t errlen) {
    char why[256];
    if (check_shape(conn, "protocol", SHAPE_STRING, "", why, sizeof why) ||
        check_shape(conn, "service_name", SHAPE_STRING, "", why, sizeof why) ||
        check_shape(conn, "log_level", SHAPE_STRING, "", why, sizeof why) ||
        check_shape(conn, "operation_timeout", SHAPE_STRING, "", why, sizeof why) ||
        check_shape(conn, "stall_timeout", SHAPE_STRING, "", why, sizeof why)) {
        snprintf(err, errlen, "[connector] %s", why);
        return -1;
    }
    /* The bound on every call (§8.1): zero would bound nothing, and the
     * stall timeout derived from it would be shorter than the calls. A string
     * that is no duration still only warns (tdot_config_load), as it always
     * has in both runtimes: a typo must not take a gateway's connectors
     * offline. */
    toml_datum_t d = toml_string_in(conn, "operation_timeout");
    if (d.ok) {
        bool zero = tdot_duration_parse(d.u.s) == 0;
        if (zero)
            snprintf(err, errlen,
                     "[connector] operation_timeout must be greater than zero (got '%s')",
                     d.u.s);
        free(d.u.s);
        if (zero)
            return -1;
    }
    toml_table_t *mqtt = toml_table_in(root, "mqtt");
    if (mqtt) {
        if (check_shape(mqtt, "host", SHAPE_STRING, "", why, sizeof why)) {
            snprintf(err, errlen, "[mqtt] %s", why);
            return -1;
        }
        if (key_present(mqtt, "port")) {
            d = toml_int_in(mqtt, "port");
            if (!d.ok || d.u.i < 1 || d.u.i > 65535) {
                snprintf(err, errlen, "[mqtt] port must be an integer between 1 and 65535");
                return -1;
            }
        }
    }
    return 0;
}

#define REPORT_DURATION_EXPECTED                                                         \
    "a duration such as \"500ms\", \"2s\" or \"5m\" (\"0\" switches it off)"

/* A `report` duration of `tbl`, when present: -1 with `err` filled when it is
 * not one, else 0 with `*ns` set (0 when absent or off). */
static int report_duration(toml_table_t *tbl, const char *key, double *secs, char *err,
                           size_t errlen) {
    *secs = 0;
    if (!key_present(tbl, key))
        return 0;
    toml_datum_t d = toml_string_in(tbl, key);
    *secs = d.ok ? tdot_duration_parse(d.u.s) : -1.0;
    if (d.ok)
        free(d.u.s);
    if (*secs < 0) {
        snprintf(err, errlen, "report.%s must be " REPORT_DURATION_EXPECTED, key);
        return -1;
    }
    return 0;
}

/* The values of the `report` table of `owner` (a connector, device or point
 * table), when it has one; the caller prefixes the place. Same rules and
 * messages as report.rs `check_values`: a heartbeat at or under the rate limit
 * is refused within ONE table, while one that arises through inheritance is
 * the loader's to raise (tdot_report_effective). */
static int check_report_values(toml_table_t *owner, char *err, size_t errlen) {
    if (!key_present(owner, "report"))
        return 0;
    toml_table_t *report = toml_table_in(owner, "report");
    if (!report) {
        snprintf(err, errlen, "report must be a table");
        return -1;
    }
    if (key_present(report, "on_change") && !toml_bool_in(report, "on_change").ok) {
        snprintf(err, errlen, "report.on_change must be true or false");
        return -1;
    }
    if (key_present(report, "deadband")) {
        bool ok = false;
        toml_datum_t d;
        if ((d = toml_int_in(report, "deadband")).ok) {
            ok = d.u.i >= 0;
        } else if ((d = toml_double_in(report, "deadband")).ok) {
            ok = isfinite(d.u.d) && d.u.d >= 0;
        } else if ((d = toml_string_in(report, "deadband")).ok) {
            ok = tdot_report_parse_percent(d.u.s, NULL);
            free(d.u.s);
        }
        if (!ok) {
            snprintf(err, errlen,
                     "report.deadband must be a number >= 0 or a percentage such as \"2%%\"");
            return -1;
        }
    }
    double min, max, debounce;
    if (report_duration(report, "min_interval", &min, err, errlen) ||
        report_duration(report, "max_interval", &max, err, errlen) ||
        report_duration(report, "debounce", &debounce, err, errlen))
        return -1;
    /* Compared as whole nanoseconds, as the Rust build compares Durations. */
    long long min_ns = llround(min * 1e9), max_ns = llround(max * 1e9);
    if (min_ns > 0 && max_ns > 0 && max_ns <= min_ns) {
        snprintf(err, errlen, "report.max_interval must be longer than report.min_interval");
        return -1;
    }
    return 0;
}

/* `key` of a `grouping` table, when present: a duration within [min_ms,
 * max_ms], compared in whole nanoseconds as the Rust build compares Durations. */
static int grouping_duration(toml_table_t *grouping, const char *key, long long min_ms,
                             long long max_ms, const char *range, char *err, size_t errlen) {
    if (!key_present(grouping, key))
        return 0;
    toml_datum_t d = toml_string_in(grouping, key);
    double secs = d.ok ? tdot_duration_parse(d.u.s) : -1.0;
    if (d.ok)
        free(d.u.s);
    long long ns = secs < 0 ? -1 : llround(secs * 1e9);
    if (ns < min_ms * 1000000LL || ns > max_ms * 1000000LL) {
        snprintf(err, errlen, "grouping.%s must be a duration from %s", key, range);
        return -1;
    }
    return 0;
}

/* The values of the `grouping` table of `owner` (a connector, device or point
 * table), when it has one -- a deprecated `batch` checked as the `grouping` it
 * is read as; the caller prefixes the place. Same rules and messages as
 * measure.rs `check_values`: a table that chooses its `by` may only set that
 * policy's duration. */
static int check_grouping_values(toml_table_t *owner, char *err, size_t errlen) {
    const char *by_key;
    const char *name = grouping_of(owner, &by_key);
    if (!name)
        return 0;
    toml_table_t *grouping = toml_table_in(owner, name);
    if (!grouping) {
        snprintf(err, errlen, "grouping must be a table");
        return -1;
    }
    if (key_present(grouping, by_key)) {
        toml_datum_t g = toml_string_in(grouping, by_key);
        const char *by = NULL;
        static const char *const POLICIES[] = {"time", "frame", "sample"};
        for (size_t i = 0; g.ok && i < 3; i++)
            if (strcmp(g.u.s, POLICIES[i]) == 0)
                by = POLICIES[i];
        if (g.ok)
            free(g.u.s);
        if (!by) {
            snprintf(err, errlen, "grouping.by must be \"time\", \"frame\" or \"sample\"");
            return -1;
        }
        static const char *const OWN[][2] = {
            {"window", "frame"}, {"every", "sample"}, {"aggregate", "sample"}};
        for (size_t i = 0; i < 3; i++)
            if (key_present(grouping, OWN[i][0]) && strcmp(by, OWN[i][1]) != 0) {
                snprintf(err, errlen, "grouping.%s does not apply to by = \"%s\"", OWN[i][0],
                         by);
                return -1;
            }
    }
    if (grouping_duration(grouping, "window", 1, 60000, "1ms to 60s", err, errlen) ||
        grouping_duration(grouping, "every", 100, 3600000, "100ms to 1h", err, errlen))
        return -1;
    if (key_present(grouping, "aggregate")) {
        bool ok = false;
        toml_datum_t one = toml_string_in(grouping, "aggregate");
        toml_array_t *list = one.ok ? NULL : toml_array_in(grouping, "aggregate");
        if (one.ok) {
            ok = aggregate_of(one.u.s) >= 0;
            free(one.u.s);
        } else if (list && toml_array_nelem(list) > 0 && toml_array_nelem(list) <= 4) {
            int seen[4] = {0};
            ok = true;
            for (int i = 0; ok && i < toml_array_nelem(list); i++) {
                toml_datum_t d = toml_string_at(list, i);
                int a = d.ok ? aggregate_of(d.u.s) : -1;
                ok = a >= 0 && !seen[a];
                if (a >= 0)
                    seen[a] = 1;
                if (d.ok)
                    free(d.u.s);
            }
        }
        if (!ok) {
            snprintf(err, errlen,
                     "grouping.aggregate must be \"mean\", \"min\", \"max\" or \"last\", or a "
                     "list of them without repeats");
            return -1;
        }
    }
    return 0;
}

/* `key` of `t`, when present, must be a positive integer, stored in `*out`
 * (0 when absent). As concurrency.rs check_positive. */
static int positive_int(toml_table_t *t, const char *key, long *out, char *err, size_t errlen) {
    *out = 0;
    if (!key_present(t, key))
        return 0;
    toml_datum_t d = toml_int_in(t, key);
    if (!d.ok || d.u.i <= 0) {
        snprintf(err, errlen, "%s must be a positive integer", key);
        return -1;
    }
    *out = (long)d.u.i;
    return 0;
}

/* A `measurement` table's values: `[connector]`'s (`connector` true) or a
 * device's. The caller prefixes the place. As measure.rs check_measurement. */
static int check_measurement_values(toml_table_t *owner, bool connector, char *err,
                                    size_t errlen) {
    if (!key_present(owner, "measurement"))
        return 0;
    toml_table_t *m = toml_table_in(owner, "measurement");
    if (!m) {
        snprintf(err, errlen, "measurement must be a table");
        return -1;
    }
    static const char *const STRINGS[] = {"type", "fragment", "series", "group",
                                          "point_separator"};
    for (size_t i = 0; i < (connector ? 5 : 4); i++)
        if (check_shape(m, STRINGS[i], SHAPE_STRING, "measurement.", err, errlen) != 0)
            return -1;
    if (connector &&
        check_shape(m, "include_boolean", SHAPE_BOOL, "measurement.", err, errlen) != 0)
        return -1;
    return 0;
}

/* A non-empty string `key` of `t`, or NULL. Caller frees. */
static char *nonempty_in(toml_table_t *t, const char *key) {
    toml_datum_t d = toml_string_in(t, key);
    if (!d.ok)
        return NULL;
    if (!d.u.s[0]) {
        free(d.u.s);
        return NULL;
    }
    return d.u.s;
}

/* The names a `measurement` table gives (§5.5): `group` fills the type and the
 * fragment it does not name itself. */
static void naming_of(toml_table_t *m, tdot_naming_t *out) {
    if (!m)
        return;
    char *group = nonempty_in(m, "group");
    out->type = nonempty_in(m, "type");
    if (!out->type && group)
        out->type = strdup(group);
    out->fragment = nonempty_in(m, "fragment");
    if (!out->fragment && group)
        out->fragment = strdup(group);
    out->series = nonempty_in(m, "series");
    free(group);
}

static void naming_free(tdot_naming_t *n) {
    free(n->type);
    free(n->fragment);
    free(n->series);
}

/* The `map` table of a point definition (§4.3), when present: its shape and
 * output types, with the messages of map.rs. The checks that need the
 * resolved datatype run once the point is merged (resolve_device_points). */
static int check_map_values(toml_table_t *pt, char *err, size_t errlen) {
    if (!key_present(pt, "map"))
        return 0;
    toml_table_t *table = toml_table_in(pt, "map");
    if (!table) {
        snprintf(err, errlen, "map must be a table");
        return -1;
    }
    tdot_map_t *map = NULL;
    int rc = tdot_map_parse(table, &map, err, errlen);
    tdot_map_free(map);
    return rc;
}

static int check_point_values(toml_table_t *pt, char *err, size_t errlen) {
    if (check_one_of(pt, "mode", MODES, err, errlen) ||
        check_one_of(pt, "datatype", DATATYPES, err, errlen) ||
        check_one_of(pt, "endianness", ORDERS, err, errlen) ||
        check_one_of(pt, "word_order", ORDERS, err, errlen) ||
        check_duration(pt, "poll_interval", err, errlen) ||
        check_duration(pt, "sampling_interval", err, errlen) ||
        check_shape(pt, "address", SHAPE_TABLE, "", err, errlen) ||
        check_one_of(pt, "access", ACCESSES, err, errlen) ||
        check_shape(pt, "unit", SHAPE_STRING, "", err, errlen) ||
        check_shape(pt, "name", SHAPE_STRING, "", err, errlen) ||
        check_shape(pt, "description", SHAPE_STRING, "", err, errlen) ||
        check_shape(pt, "transform", SHAPE_TABLE, "", err, errlen))
        return -1;
    toml_table_t *tr = toml_table_in(pt, "transform");
    if (tr && (check_shape(tr, "multiplier", SHAPE_NUMBER, "transform.", err, errlen) ||
               check_shape(tr, "divisor", SHAPE_NUMBER, "transform.", err, errlen) ||
               check_shape(tr, "offset", SHAPE_NUMBER, "transform.", err, errlen) ||
               check_shape(tr, "decimal_shift", SHAPE_INT32, "transform.", err, errlen)))
        return -1;
    if (check_shape(pt, "meta", SHAPE_TABLE, "", err, errlen) ||
        check_shape(pt, "subscribe", SHAPE_BOOL, "", err, errlen) ||
        check_shape(pt, "enabled", SHAPE_BOOL, "", err, errlen) ||
        check_shape(pt, "sample", SHAPE_BOOL, "", err, errlen))
        return -1;
    if (check_report_values(pt, err, errlen) != 0 || check_grouping_values(pt, err, errlen) != 0)
        return -1;
    return check_map_values(pt, err, errlen);
}

/* The values of one point definition's contract fields. Checked on each
 * definition as written -- inline, or in a point library -- so a wrong value
 * is reported where it is, even when a later definition replaces it, and
 * whether or not the point is disabled. Every definition passes through here
 * before apply_point_table sees it. */
static int check_point_fields(toml_table_t *pt, char *err, size_t errlen) {
    char why[512];
    if (check_point_values(pt, why, sizeof why) == 0)
        return 0;
    toml_datum_t id = toml_string_in(pt, "id");
    snprintf(err, errlen, "point '%s': %s", id.ok ? id.u.s : "<unnamed>", why);
    if (id.ok)
        free(id.u.s);
    return -1;
}

/* Apply one point definition onto `point`, leaving fields it does not declare
 * as they were. `meta` and `transform` merge key by key; everything else
 * (`address` included) replaces — a half-inherited protocol address is not a
 * meaningful thing, so an override that changes the address states all of it.
 * `pt` has been through check_point_fields, so every value it declares is
 * valid. */
/* `library` is the [library] table of the library `pt` comes from, NULL for the
 * device's own definitions. */
static void apply_point_table(toml_table_t *pt, tdot_point_t *point,
                              toml_table_t *library) {
    toml_datum_t d = toml_string_in(pt, "id");
    if (d.ok) {
        free(point->id);
        point->id = d.u.s;
    }

    /* The value fields this definition declares itself, for the call_method
     * check in validate_point. */
    static const struct {
        const char *key;
        unsigned bit;
    } own[] = {
        {"datatype", TDOT_FIELD_DATATYPE},
        {"mode", TDOT_FIELD_MODE},
        {"endianness", TDOT_FIELD_ENDIANNESS},
        {"word_order", TDOT_FIELD_WORD_ORDER},
        {"transform", TDOT_FIELD_TRANSFORM},
        {"map", TDOT_FIELD_MAP},
        {"poll_interval", TDOT_FIELD_POLL_INTERVAL},
        {"sampling_interval", TDOT_FIELD_SAMPLING_INTERVAL},
        {"subscribe", TDOT_FIELD_SUBSCRIBE},
        {"report", TDOT_FIELD_REPORT},
        {"grouping", TDOT_FIELD_GROUPING},
        {"batch", TDOT_FIELD_GROUPING},
        {"sample", TDOT_FIELD_SAMPLE},
    };
    for (size_t i = 0; i < sizeof own / sizeof own[0]; i++)
        if (key_present(pt, own[i].key))
            point->own_fields |= own[i].bit;

    /* parse_mode leaves the mode untouched when the key is absent. */
    parse_mode(pt, "mode", &point->mode);

    d = toml_string_in(pt, "datatype");
    if (d.ok) {
        point->datatype = tdot_datatype_parse(d.u.s);
        free(d.u.s);
    }

    apply_order(pt, "endianness", &point->endianness);
    apply_order(pt, "word_order", &point->word_order);

    d = toml_string_in(pt, "access");
    if (d.ok) {
        if (strcmp(d.u.s, "write") == 0)
            point->access = TDOT_ACCESS_WRITE;
        else if (strcmp(d.u.s, "read_write") == 0)
            point->access = TDOT_ACCESS_READ | TDOT_ACCESS_WRITE;
        else if (strcmp(d.u.s, "call_method") == 0)
            point->access = TDOT_ACCESS_CALL;
        else
            point->access = TDOT_ACCESS_READ;
        free(d.u.s);
    }

    d = toml_string_in(pt, "unit");
    if (d.ok) {
        free(point->unit);
        point->unit = d.u.s;
    }

    d = toml_string_in(pt, "name");
    if (d.ok) {
        free(point->name);
        point->name = d.u.s;
    }

    d = toml_string_in(pt, "description");
    if (d.ok) {
        free(point->description);
        point->description = d.u.s;
    }

    toml_table_t *tr = toml_table_in(pt, "transform");
    if (tr) {
        point->has_transform = true;
        toml_datum_t td;
        if ((td = toml_double_in(tr, "multiplier")).ok)
            point->transform.multiplier = td.u.d;
        else if ((td = toml_int_in(tr, "multiplier")).ok)
            point->transform.multiplier = (double)td.u.i;
        if ((td = toml_double_in(tr, "divisor")).ok)
            point->transform.divisor = td.u.d;
        else if ((td = toml_int_in(tr, "divisor")).ok)
            point->transform.divisor = (double)td.u.i;
        if ((td = toml_int_in(tr, "decimal_shift")).ok)
            point->transform.decimal_shift = (int)td.u.i;
        if ((td = toml_double_in(tr, "offset")).ok)
            point->transform.offset = td.u.d;
        else if ((td = toml_int_in(tr, "offset")).ok)
            point->transform.offset = (double)td.u.i;
    }

    toml_table_t *meta = toml_table_in(pt, "meta");
    if (meta)
        merge_meta(&point->meta_json, meta);

    /* `report` merges key by key too (§5.3): a site's `deadband` on a library
     * point keeps the library's `min_interval`. */
    toml_table_t *report = toml_table_in(pt, "report");
    if (report)
        merge_report(&point->report_table, report);
    /* `grouping` merges key by key like `report` (§5.5); a deprecated `batch`
     * is read as `grouping` before the merge, so the two names merge too. */
    cJSON *grouping = grouping_to_json(pt);
    if (grouping) {
        merge_report_json(&point->grouping_table, grouping);
        cJSON_Delete(grouping);
    }
    d = toml_bool_in(pt, "sample");
    if (d.ok)
        point->sample = d.u.b ? 1 : 0;

    /* `map` replaces as a whole (§4.3): its cases are an ordered list, so
     * merging them would mean nothing; `map = {}` removes an inherited one.
     * Validated by check_map_values, so the parse succeeds. */
    toml_table_t *map = toml_table_in(pt, "map");
    if (map) {
        char why[256];
        tdot_map_free(point->map);
        point->map = NULL;
        tdot_map_parse(map, &point->map, why, sizeof why);
    }

    d = toml_bool_in(pt, "subscribe");
    if (d.ok)
        point->subscribe = d.u.b;

    /* §3.3: a replaced scalar like any other, so a later definition can switch
     * a point back on; the point leaves the list only once every definition
     * has been applied (resolve_device_points). */
    d = toml_bool_in(pt, "enabled");
    if (d.ok)
        point->enabled = d.u.b;

    d = toml_string_in(pt, "poll_interval");
    if (d.ok) {
        point->poll_interval_s = tdot_duration_parse(d.u.s);
        free(d.u.s);
    }
    d = toml_string_in(pt, "sampling_interval");
    if (d.ok) {
        point->sampling_interval_s = tdot_duration_parse(d.u.s);
        free(d.u.s);
    }

    /* An address is replaced wholesale, and with it goes the library it
     * belonged to: an inline address is the device's own (point->library). */
    toml_table_t *address = toml_table_in(pt, "address");
    if (address) {
        point->address = address;
        point->library = library;
    }
}

/* A call_method point is not a value (contract §3.3): a value field it
 * declares itself -- inline or in a library -- would load and do nothing, so
 * it is refused. Inherited poll_interval/report are not the point's own.
 * Mirrors the Rust loader's check, field order and message included. */
static int validate_method_point(const tdot_device_t *dev, const tdot_point_t *point,
                                 char *err, size_t errlen) {
    static const struct {
        unsigned bit;
        const char *key;
    } refused[] = {
        {TDOT_FIELD_MODE, "mode"},
        {TDOT_FIELD_DATATYPE, "datatype"},
        {TDOT_FIELD_ENDIANNESS, "endianness"},
        {TDOT_FIELD_WORD_ORDER, "word_order"},
        {TDOT_FIELD_TRANSFORM, "transform"},
        {TDOT_FIELD_MAP, "map"},
        {TDOT_FIELD_POLL_INTERVAL, "poll_interval"},
        {TDOT_FIELD_SAMPLING_INTERVAL, "sampling_interval"},
        {TDOT_FIELD_SUBSCRIBE, "subscribe"},
        {TDOT_FIELD_REPORT, "report"},
        {TDOT_FIELD_GROUPING, "grouping"},
        {TDOT_FIELD_SAMPLE, "sample"},
    };
    const char *bad = NULL;
    for (size_t i = 0; !bad && i < sizeof refused / sizeof refused[0]; i++)
        if (point->own_fields & refused[i].bit)
            bad = refused[i].key;
    if (!bad && point->meta_json) {
        cJSON *meta = cJSON_Parse(point->meta_json);
        if (cJSON_GetObjectItemCaseSensitive(meta, "parameter"))
            bad = "meta.parameter";
        cJSON_Delete(meta);
    }
    if (bad) {
        snprintf(err, errlen, "device '%s': point '%s': %s does not apply to a call_method point",
                 dev->name, point->id, bad);
        return -1;
    }
    return 0;
}

/* Checks that only make sense once every definition of a point has been
 * applied. */
/* Contract §3.3: a typed point declares its datatype, unless its connector
 * implies one from the address. These are the cases the Rust modules accept
 * in their configure(): a Modbus coil or discrete input is a bool, and a
 * PROFIBUS bit field (address.bit_offset) is read as a bool, or a number when
 * bit_count is above 1, by the module. The Modbus case is resolved to bool
 * here, which is the datatype the Rust module samples it with. */
static bool datatype_implied(const char *protocol, tdot_point_t *point) {
    if (!protocol || !point->address)
        return false;
    if (strcmp(protocol, "modbus") == 0) {
        toml_datum_t table = toml_string_in(point->address, "table");
        bool bit = table.ok && (strcmp(table.u.s, "coil") == 0 ||
                                strcmp(table.u.s, "discrete_input") == 0);
        if (table.ok)
            free(table.u.s);
        if (bit)
            point->datatype = TDOT_DT_BOOL;
        return bit;
    }
    if (strcmp(protocol, "profibus") == 0)
        return key_present(point->address, "bit_offset");
    return false;
}

static int validate_point(const char *protocol, tdot_point_t *point, char *err,
                          size_t errlen) {
    if (!point->id) {
        snprintf(err, errlen, "point missing required field: id");
        return -1;
    }
    /* A disabled point is dropped once resolved (§3.3), so it need not be
     * complete: a bare `{ id, enabled = false }` is how a site switches off a
     * point a library supplies. */
    if (!point->enabled)
        return 0;
    /* A method point has no value, so no datatype (validate_method_point). */
    if (point->access != TDOT_ACCESS_CALL && point->mode == TDOT_MODE_TYPED &&
        point->datatype == TDOT_DT_NONE && !datatype_implied(protocol, point)) {
        snprintf(err, errlen, "point %s: typed point requires a datatype", point->id);
        return -1;
    }
    if (!point->address) {
        snprintf(err, errlen, "point %s: missing required field: address", point->id);
        return -1;
    }
    return 0;
}

/* ---- point libraries (contract §3.4) -------------------------------------
 * A point library is a protocol-scoped point list in its own file, with no
 * connection information:
 *
 *   [library]
 *   protocol = "modbus"
 *
 *   [[point]]
 *   id = "boiler_temp"
 *   ...
 *
 * and a device references it by name (resolved under the search path, in the
 * connector's protocol subdirectory) or by path:
 *
 *   points_from = ["acme-meter-v2", "./site-extras.toml"]
 *
 * Mirrors impl/rust/crates/sdk/src/library.rs; the two must agree on
 * resolution order and on the merge rules, so the same config yields the same
 * points in both implementations. */

#define TDOT_SITE_LIBRARY_DIR "/etc/tedge/plugins/ot/points.d"
#define TDOT_PACKAGED_LIBRARY_DIR "/usr/share/tedge-dot/points.d"
#define TDOT_LIBRARY_PATH_ENV "TEDGE_DOT_POINT_LIBRARY_PATH"

/* Keys a point library must not carry: their presence means the file is a
 * connector configuration, which is the mistake worth naming. */
static const char *const connector_only_keys[] = {"connector", "mqtt",
                                                  "connection", "device"};

typedef struct {
    char **dirs;
    size_t ndirs;
} search_path_t;

static void search_path_free(search_path_t *sp) {
    for (size_t i = 0; i < sp->ndirs; i++)
        free(sp->dirs[i]);
    free(sp->dirs);
    sp->dirs = NULL;
    sp->ndirs = 0;
}

static void search_path_push(search_path_t *sp, const char *dir,
                             const char *base_dir) {
    char *entry;
    if (dir[0] == '/') {
        entry = strdup(dir);
    } else {
        size_t n = strlen(base_dir) + 1 + strlen(dir) + 1;
        entry = malloc(n);
        snprintf(entry, n, "%s/%s", base_dir, dir);
    }
    sp->dirs = realloc(sp->dirs, (sp->ndirs + 1) * sizeof *sp->dirs);
    sp->dirs[sp->ndirs++] = entry;
}

/* The directories a bare library name is looked up in, most specific first:
 * [connector] point_library_path, else $TEDGE_DOT_POINT_LIBRARY_PATH (colon
 * separated), else the site directory then the packaged one. */
static int library_search_path(toml_table_t *connector, const char *base_dir,
                               search_path_t *out, char *err, size_t errlen) {
    search_path_t sp = {0};
    toml_array_t *configured =
        connector ? toml_array_in(connector, "point_library_path") : NULL;
    if (connector && !configured && key_present(connector, "point_library_path")) {
        /* Present but not an array: a string, a number, a table. */
        snprintf(err, errlen, "[connector] point_library_path must be an array of directories");
        return -1;
    }
    if (configured) {
        int n = toml_array_nelem(configured);
        if (n == 0) {
            snprintf(err, errlen,
                     "[connector] point_library_path is empty; name at least one directory "
                     "or remove it to use the default path");
            return -1;
        }
        for (int i = 0; i < n; i++) {
            toml_datum_t d = toml_string_at(configured, i);
            if (!d.ok) {
                snprintf(err, errlen,
                         "[connector] point_library_path entries must be directory strings");
                search_path_free(&sp);
                return -1;
            }
            search_path_push(&sp, d.u.s, base_dir);
            free(d.u.s);
        }
        *out = sp;
        return 0;
    }
    const char *env = getenv(TDOT_LIBRARY_PATH_ENV);
    if (env && *env) {
        char *copy = strdup(env);
        char *save = NULL; /* strtok_r: connectors load configs on their own threads */
        for (char *tok = strtok_r(copy, ":", &save); tok;
             tok = strtok_r(NULL, ":", &save))
            if (*tok)
                search_path_push(&sp, tok, base_dir);
        free(copy);
        if (sp.ndirs) {
            *out = sp;
            return 0;
        }
    }
    search_path_push(&sp, TDOT_SITE_LIBRARY_DIR, base_dir);
    search_path_push(&sp, TDOT_PACKAGED_LIBRARY_DIR, base_dir);
    *out = sp;
    return 0;
}

static bool is_file(const char *path) {
    struct stat st;
    return stat(path, &st) == 0 && S_ISREG(st.st_mode);
}

/* True when a points_from entry is a path rather than a library name. */
bool tdot_is_path_reference(const char *ref) {
    size_t n = strlen(ref);
    /* >= 5, not > 5: ".toml" is itself a path, which is how the Rust
     * `ends_with(".toml")` classifies it. The two must agree, because this also
     * decides what a management command is allowed to name. */
    return strchr(ref, '/') != NULL || (n >= 5 && strcmp(ref + n - 5, ".toml") == 0);
}

static bool is_path_reference(const char *ref) { return tdot_is_path_reference(ref); }

/* Resolve one points_from entry to the file it names. Returns a malloc'd path,
 * or NULL with err filled. */
static char *locate_library(const char *ref, const char *protocol,
                            const char *base_dir, const search_path_t *sp,
                            char *err, size_t errlen) {
    char path[PATH_MAX];
    if (is_path_reference(ref)) {
        if (ref[0] == '/')
            snprintf(path, sizeof path, "%s", ref);
        else
            snprintf(path, sizeof path, "%s/%s", base_dir, ref);
        if (!is_file(path)) {
            snprintf(err, errlen, "point library '%s' not found at %s", ref, path);
            return NULL;
        }
        return strdup(path);
    }
    /* A bare name is protocol-scoped: libraries carry protocol-specific
     * addressing, so each protocol gets its own subdirectory. */
    size_t used = 0;
    char tried[512] = ""; /* only ever quoted into a 256-byte error message */
    for (size_t i = 0; i < sp->ndirs; i++) {
        snprintf(path, sizeof path, "%s/%s/%s.toml", sp->dirs[i], protocol, ref);
        if (is_file(path))
            return strdup(path);
        if (used < sizeof tried - 1)
            used += (size_t)snprintf(tried + used, sizeof tried - used, "%s%s",
                                     used ? ", " : "", path);
    }
    if (!used)
        snprintf(err, errlen,
                 "cannot resolve point library '%s': the library search path is empty", ref);
    else
        snprintf(err, errlen,
                 "unknown point library '%s' for protocol '%s' (looked for %s)", ref,
                 protocol, tried);
    return NULL;
}

static void paths_push(char ***paths, size_t *n, char *path) {
    for (size_t i = 0; i < *n; i++)
        if (strcmp((*paths)[i], path) == 0) {
            free(path);
            return;
        }
    *paths = realloc(*paths, (*n + 1) * sizeof **paths);
    (*paths)[(*n)++] = path;
}

static int path_cmp(const void *a, const void *b) {
    return strcmp(*(char *const *)a, *(char *const *)b);
}

/* The point-library files a configuration file's devices reference
 * (points_from), looked up as tdot_config_load looks them up. A reference that
 * does not resolve contributes every file it was looked for at, so creating the
 * library is noticed too. The run service watches these next to the config
 * (mirrors library::referenced_library_files in the Rust SDK). A file that
 * cannot be read or parsed gives none: the config itself is watched anyway. */
void tdot_config_referenced_libraries(const char *path, char ***out, size_t *nout) {
    *out = NULL;
    *nout = 0;
    FILE *fp = fopen(path, "r");
    if (!fp)
        return;
    char tomlerr[256];
    toml_table_t *root = toml_parse_file(fp, tomlerr, sizeof tomlerr);
    fclose(fp);
    if (!root)
        return;
    toml_table_t *conn = toml_table_in(root, "connector");
    toml_datum_t protocol = conn ? toml_string_in(conn, "protocol") : (toml_datum_t){0};
    char base_dir[PATH_MAX];
    snprintf(base_dir, sizeof base_dir, "%s", path);
    char *slash = strrchr(base_dir, '/');
    if (slash)
        *slash = '\0';
    else
        snprintf(base_dir, sizeof base_dir, ".");
    search_path_t sp = {0};
    char err[512];
    if (!protocol.ok || library_search_path(conn, base_dir, &sp, err, sizeof err) != 0)
        goto done;
    toml_array_t *devices = toml_array_in(root, "device");
    for (int i = 0; devices && i < toml_array_nelem(devices); i++) {
        toml_table_t *dt = toml_table_at(devices, i);
        toml_array_t *refs = dt ? toml_array_in(dt, "points_from") : NULL;
        for (int j = 0; refs && j < toml_array_nelem(refs); j++) {
            toml_datum_t ref = toml_string_at(refs, j);
            if (!ref.ok)
                continue;
            if (*ref.u.s) {
                char *found = locate_library(ref.u.s, protocol.u.s, base_dir, &sp, err, sizeof err);
                char candidate[PATH_MAX];
                if (found) {
                    paths_push(out, nout, found);
                } else if (is_path_reference(ref.u.s)) {
                    if (ref.u.s[0] == '/')
                        snprintf(candidate, sizeof candidate, "%s", ref.u.s);
                    else
                        snprintf(candidate, sizeof candidate, "%s/%s", base_dir, ref.u.s);
                    paths_push(out, nout, strdup(candidate));
                } else {
                    for (size_t k = 0; k < sp.ndirs; k++) {
                        snprintf(candidate, sizeof candidate, "%s/%s/%s.toml", sp.dirs[k],
                                 protocol.u.s, ref.u.s);
                        paths_push(out, nout, strdup(candidate));
                    }
                }
            }
            free(ref.u.s);
        }
    }
    if (*nout > 1)
        qsort(*out, *nout, sizeof **out, path_cmp);
done:
    search_path_free(&sp);
    if (protocol.ok)
        free(protocol.u.s);
    toml_free(root);
}

/* An index from id to position, so an id is found in constant time: a device
 * of 30,000 points is merged in one pass, not in 30,000 searches. Open
 * addressing; a slot holds the position + 1, 0 is empty. The keys stay in the
 * caller's array (`key` reads one), so the table never owns a string and
 * survives the array being reallocated. */
typedef const char *(*idx_key_fn)(const void *base, size_t i);
typedef struct {
    size_t *slot;
    size_t cap, n;
} idx_t;

static size_t idx_hash(const char *s) {
    uint64_t h = 14695981039346656037ULL; /* FNV-1a, 64 bit on every target */
    for (; *s; s++)
        h = (h ^ (unsigned char)*s) * 1099511628211ULL;
    return (size_t)h;
}

/* The position of `id`, or SIZE_MAX. */
static size_t idx_find(const idx_t *ix, idx_key_fn key, const void *base, const char *id) {
    if (!ix->cap)
        return SIZE_MAX;
    for (size_t h = idx_hash(id) & (ix->cap - 1); ix->slot[h]; h = (h + 1) & (ix->cap - 1))
        if (strcmp(key(base, ix->slot[h] - 1), id) == 0)
            return ix->slot[h] - 1;
    return SIZE_MAX;
}

static void idx_put(idx_t *ix, idx_key_fn key, const void *base, size_t at) {
    size_t h = idx_hash(key(base, at)) & (ix->cap - 1);
    while (ix->slot[h])
        h = (h + 1) & (ix->cap - 1);
    ix->slot[h] = at + 1;
    ix->n++;
}

/* Record the key at position `at` (not yet in the index). A position without a
 * key is not indexed. Returns -1 when out of memory. */
static int idx_add(idx_t *ix, idx_key_fn key, const void *base, size_t at) {
    if (!key(base, at))
        return 0;
    if ((ix->n + 1) * 2 > ix->cap) {
        idx_t grown = {.cap = ix->cap ? ix->cap * 2 : 64};
        grown.slot = calloc(grown.cap, sizeof *grown.slot);
        if (!grown.slot)
            return -1;
        for (size_t h = 0; h < ix->cap; h++)
            if (ix->slot[h])
                idx_put(&grown, key, base, ix->slot[h] - 1);
        free(ix->slot);
        *ix = grown;
    }
    idx_put(ix, key, base, at);
    return 0;
}

static void idx_free(idx_t *ix) {
    free(ix->slot);
    *ix = (idx_t){0};
}

static const char *ids_key(const void *base, size_t i) {
    return ((char *const *)base)[i];
}

static const char *point_key(const void *base, size_t i) {
    return ((const tdot_point_t *)base)[i].id;
}

/* Validate a parsed library document and return its [[point]] array. */
static toml_array_t *library_points(toml_table_t *root, const char *path,
                                    const char *protocol, char *err,
                                    size_t errlen) {
    for (size_t i = 0; i < sizeof connector_only_keys / sizeof *connector_only_keys; i++) {
        const char *key = connector_only_keys[i];
        if (toml_table_in(root, key) || toml_array_in(root, key)) {
            snprintf(err, errlen,
                     "'%s' is a connector configuration, not a point library (it has a "
                     "[%s] section); a point library holds only [library] and [[point]]",
                     path, key);
            return NULL;
        }
    }
    /* The known keys (§3.3), after the check above: a connector configuration
     * pointed at by mistake deserves that message rather than "unknown key
     * 'connector'". */
    char place[PATH_MAX + 64];
    snprintf(place, sizeof place, "point library '%s'", path);
    if (check_keys(root, LIBRARY_TOP_KEYS, place, err, errlen) != 0)
        return NULL;
    toml_table_t *library = toml_table_in(root, "library");
    snprintf(place, sizeof place, "[library] of point library '%s'", path);
    if (library && check_keys(library, LIBRARY_KEYS, place, err, errlen) != 0)
        return NULL;
    toml_datum_t d = library ? toml_string_in(library, "protocol")
                             : (toml_datum_t){.ok = 0};
    if (!d.ok) {
        snprintf(err, errlen,
                 "point library '%s' is missing [library] protocol = \"<protocol>\"", path);
        return NULL;
    }
    bool matches = strcmp(d.u.s, protocol) == 0;
    if (!matches)
        snprintf(err, errlen, "point library '%s' is for protocol '%s', not '%s'", path,
                 d.u.s, protocol);
    free(d.u.s);
    if (!matches)
        return NULL;

    /* An empty list is as unusable as a missing one, and far more dangerous: the
     * device would resolve to zero points, come up healthy and publish nothing
     * (§3.4). This is what a generated library that found nothing looks like. */
    toml_array_t *points = toml_array_in(root, "point");
    if (!points || toml_array_nelem(points) == 0) {
        snprintf(err, errlen, "point library '%s' declares no [[point]] entries", path);
        return NULL;
    }
    /* Within one library a repeated id is a mistake, not an override: there is
     * no order to apply it in and the second definition would silently win. */
    int n = toml_array_nelem(points);
    char **ids = calloc(n ? (size_t)n : 1, sizeof *ids);
    idx_t seen = {0};
    const char *dup = NULL;
    bool missing_id = false, bad_key = false, deprecated = false;
    for (int i = 0; i < n && !dup && !missing_id && !bad_key; i++) {
        toml_table_t *pt = toml_table_at(points, i);
        char why[512];
        if (pt && check_point_keys(pt, why, sizeof why) != 0) {
            snprintf(err, errlen, "point library '%s': %s", path, why);
            bad_key = true;
            break;
        }
        /* A deprecated `batch` is read as `grouping` from here on, its values
         * and the merge with another definition included (§5.5). */
        if (pt && batch_and_grouping(pt, &deprecated, why, sizeof why) != 0) {
            toml_datum_t pid = toml_string_in(pt, "id");
            snprintf(err, errlen, "point library '%s': point '%s': %s", path,
                     pid.ok ? pid.u.s : "<unnamed>", why);
            if (pid.ok)
                free(pid.u.s);
            bad_key = true;
            break;
        }
        if (pt && check_point_fields(pt, why, sizeof why) != 0) {
            snprintf(err, errlen, "point library '%s': %s", path, why);
            bad_key = true;
            break;
        }
        toml_datum_t id = pt ? toml_string_in(pt, "id") : (toml_datum_t){.ok = 0};
        if (!id.ok) {
            missing_id = true;
            break;
        }
        ids[i] = id.u.s;
        if (idx_find(&seen, ids_key, ids, id.u.s) != SIZE_MAX) {
            dup = id.u.s;
            break;
        }
        if (idx_add(&seen, ids_key, ids, (size_t)i) != 0) {
            snprintf(err, errlen, "point library '%s': out of memory", path);
            bad_key = true;
            break;
        }
    }
    idx_free(&seen);
    if (deprecated && !bad_key)
        fprintf(stderr, "warn  point library '%s': %s\n", path, BATCH_DEPRECATED);
    if (dup)
        snprintf(err, errlen, "point library '%s' declares point '%s' twice", path, dup);
    else if (missing_id)
        snprintf(err, errlen, "point library '%s': a point is missing its id", path);
    for (int i = 0; i < n; i++)
        free(ids[i]);
    free(ids);
    return (dup || missing_id || bad_key) ? NULL : points;
}

/* True when `key` is present in `tbl` under any TOML type. `toml_raw_in` only
 * sees scalars, so a key whose value is a table or an array would otherwise
 * look absent -- and `type = ["acme-meter-v2"]` would be silently dropped here
 * while the Rust loader rejects it. */
static bool key_present(toml_table_t *tbl, const char *key) {
    return toml_raw_in(tbl, key) || toml_table_in(tbl, key) ||
           toml_array_in(tbl, key);
}

/* True when `s` is empty or nothing but whitespace -- what neither a device type
 * nor a library type may be. The Rust loader rejects exactly the same values,
 * which is what keeps the two accepting the same files. */
static bool blank(const char *s) {
    for (; *s; s++)
        if (!isspace((unsigned char)*s))
            return false;
    return true;
}

/* Strip surrounding whitespace from `s` in place. A device type is rendered in
 * three places -- the parameter set names, the sample envelope and the link
 * status -- which must agree on its exact spelling, so it is normalised once
 * here, at load, exactly as the Rust loader does. */
static char *trim_in_place(char *s) {
    size_t end = strlen(s);
    while (end && isspace((unsigned char)s[end - 1]))
        s[--end] = '\0';
    size_t start = 0;
    while (s[start] && isspace((unsigned char)s[start]))
        start++;
    if (start)
        memmove(s, s + start, end - start + 1);
    return s;
}

/* The device type a library names ([library] type, §3.4), or NULL when it names
 * none -- the file name is deliberately not used instead, because this ends up
 * as a tenant-wide identifier in the cloud (§5.2). Caller frees. */
static int library_type(toml_table_t *root, const char *path, char **out,
                        char *err, size_t errlen) {
    *out = NULL;
    toml_table_t *library = toml_table_in(root, "library");
    if (!library || !key_present(library, "type"))
        return 0;
    toml_datum_t d = toml_string_in(library, "type");
    if (!d.ok || blank(d.u.s)) {
        if (d.ok)
            free(d.u.s);
        snprintf(err, errlen,
                 "point library '%s': [library] type must be a non-empty string", path);
        return -1;
    }
    *out = trim_in_place(d.u.s);
    return 0;
}

/* Parse a library once and keep it alive on the config: a point's `address` is
 * borrowed from the document it was declared in. Returns its point array, and
 * through `root_out` the document it came from (for [library] type). */
static toml_array_t *load_library(tdot_config_t *cfg, const char *path,
                                  const char *protocol, toml_table_t **root_out,
                                  char *err, size_t errlen) {
    for (size_t i = 0; i < cfg->nlibs; i++)
        if (strcmp(cfg->lib_paths[i], path) == 0) {
            *root_out = cfg->libs[i];
            return toml_array_in(cfg->libs[i], "point");
        }

    FILE *fp = fopen(path, "r");
    if (!fp) {
        snprintf(err, errlen, "cannot open point library %s", path);
        return NULL;
    }
    char tomlerr[200];
    toml_table_t *root = toml_parse_file(fp, tomlerr, sizeof tomlerr);
    fclose(fp);
    if (!root) {
        snprintf(err, errlen, "failed to parse point library '%s': %s", path, tomlerr);
        return NULL;
    }
    /* Owned from here on, so a validation failure below still frees the doc
     * when the config is freed. */
    cfg->libs = realloc(cfg->libs, (cfg->nlibs + 1) * sizeof *cfg->libs);
    cfg->lib_paths = realloc(cfg->lib_paths, (cfg->nlibs + 1) * sizeof *cfg->lib_paths);
    cfg->libs[cfg->nlibs] = root;
    cfg->lib_paths[cfg->nlibs] = strdup(path);
    cfg->nlibs++;

    *root_out = root;
    return library_points(root, path, protocol, err, errlen);
}

/* Add one point definition to a device's growing point list: a definition
 * whose id is already present patches it, a new id is appended. */
static int merge_point(tdot_device_t *dev, idx_t *ix, toml_table_t *pt,
                       toml_table_t *library, tdot_mode_t device_mode, char *err,
                       size_t errlen) {
    toml_datum_t id = toml_string_in(pt, "id");
    tdot_point_t *existing = NULL;
    if (id.ok) {
        size_t at = idx_find(ix, point_key, dev->points, id.u.s);
        existing = at == SIZE_MAX ? NULL : &dev->points[at];
        free(id.u.s);
    }
    if (existing) {
        apply_point_table(pt, existing, library);
        return 0;
    }

    tdot_point_t *grown =
        realloc(dev->points, (dev->npoints + 1) * sizeof *dev->points);
    if (!grown) {
        snprintf(err, errlen, "out of memory");
        return -1;
    }
    dev->points = grown;
    tdot_point_t *point = &dev->points[dev->npoints++];
    init_point(point, dev->poll_interval_s, device_mode);
    apply_point_table(pt, point, library);
    if (idx_add(ix, point_key, dev->points, dev->npoints - 1) != 0) {
        snprintf(err, errlen, "out of memory");
        return -1;
    }
    return 0;
}

/* Free what one point owns; its address is borrowed from a document. */
static void free_point(tdot_point_t *p) {
    free(p->id);
    free(p->unit);
    free(p->name);
    free(p->description);
    free(p->meta_json);
    free(p->addr_json);
    free(p->proto);
    cJSON_Delete(p->report_table);
    cJSON_Delete(p->grouping_table);
    tdot_map_free(p->map);
    if (p->report_state) {
        tdot_report_free(p->report_state);
        free(p->report_state);
    }
}

/* Resolve `points_from` for one device: every library in order, then the
 * device's own inline points, which therefore win. That ordering is what lets
 * a site extend a packaged list without editing the packaged file. */
static int resolve_device_points_in(tdot_config_t *cfg, tdot_device_t *dev, idx_t *ix,
                                    toml_table_t *dt, toml_table_t *connector,
                                    tdot_mode_t device_mode, const char *base_dir,
                                    char *err, size_t errlen) {
    /* The device's own definitions are checked before anything is resolved,
     * as the Rust loader checks them; a library's are checked as it loads. */
    toml_array_t *own = toml_array_in(dt, "point");
    for (int j = 0; own && j < toml_array_nelem(own); j++) {
        toml_table_t *pt = toml_table_at(own, j);
        char why[768];
        if (pt && check_point_fields(pt, why, sizeof why) != 0) {
            snprintf(err, errlen, "device '%s': %s", dev->name, why);
            return -1;
        }
    }

    toml_array_t *refs = toml_array_in(dt, "points_from");
    if (!refs && key_present(dt, "points_from")) {
        /* A non-array points_from (a string, a number, a table) is a mistake
         * worth naming rather than silently ignoring. */
        snprintf(err, errlen,
                 "device '%s': points_from must be an array of point-library names or paths",
                 dev->name);
        return -1;
    }
    int nrefs = refs ? toml_array_nelem(refs) : 0;
    if (nrefs > 0) {
        search_path_t sp = {0};
        if (library_search_path(connector, base_dir, &sp, err, errlen) != 0)
            return -1;
        dev->points_from = calloc((size_t)nrefs, sizeof *dev->points_from);
        for (int i = 0; i < nrefs; i++) {
            toml_datum_t ref = toml_string_at(refs, i);
            if (!ref.ok || blank(ref.u.s)) {
                if (ref.ok)
                    free(ref.u.s);
                snprintf(err, errlen,
                         "device '%s': points_from entries must be non-empty strings "
                         "(point-library names or paths)",
                         dev->name);
                search_path_free(&sp);
                return -1;
            }
            dev->points_from[dev->npoints_from++] = ref.u.s;

            char *path = locate_library(ref.u.s, cfg->protocol, base_dir, &sp, err, errlen);
            if (!path) {
                search_path_free(&sp);
                return -1;
            }
            toml_table_t *lib_root = NULL;
            toml_array_t *points =
                load_library(cfg, path, cfg->protocol, &lib_root, err, errlen);
            if (points) {
                /* The device type comes from the *first* library that names
                 * one: later references extend a type rather than redefine it
                 * (["acme-meter-v2", "site-extras"]). A type on the device
                 * itself wins over both. */
                char *type = NULL;
                if (library_type(lib_root, path, &type, err, errlen) != 0)
                    points = NULL;
                else if (type && !dev->type)
                    dev->type = type;
                else
                    free(type);
            }
            free(path);
            if (!points) {
                search_path_free(&sp);
                return -1;
            }
            for (int j = 0; j < toml_array_nelem(points); j++) {
                toml_table_t *pt = toml_table_at(points, j);
                if (pt && merge_point(dev, ix, pt, toml_table_in(lib_root, "library"),
                                      device_mode, err, errlen) != 0) {
                    search_path_free(&sp);
                    return -1;
                }
            }
        }
        search_path_free(&sp);
    }

    toml_array_t *inline_points = toml_array_in(dt, "point");
    if (!inline_points && (toml_raw_in(dt, "point") || toml_table_in(dt, "point"))) {
        snprintf(err, errlen,
                 "device %s: point must be an array of tables ([[device.point]])", dev->name);
        return -1;
    }
    int ninline = inline_points ? toml_array_nelem(inline_points) : 0;
    /* §3.3: an id appears once within one source. A library is checked as it
     * is read (library_points); the device's own list here, as the Rust loader
     * checks it (library.rs `check_unique_ids`). Merging the repeat would let
     * the second silently override the first. */
    if (ninline > 1) {
        char **ids = calloc((size_t)ninline, sizeof *ids);
        idx_t seen = {0};
        const char *dup = NULL;
        bool oom = !ids;
        for (int j = 0; ids && j < ninline && !dup && !oom; j++) {
            toml_table_t *pt = toml_table_at(inline_points, j);
            toml_datum_t id = pt ? toml_string_in(pt, "id") : (toml_datum_t){.ok = 0};
            if (!id.ok)
                continue; /* a missing id is validate_point's to report */
            ids[j] = id.u.s;
            if (idx_find(&seen, ids_key, ids, id.u.s) != SIZE_MAX)
                dup = id.u.s;
            else if (idx_add(&seen, ids_key, ids, (size_t)j) != 0)
                oom = true;
        }
        if (dup)
            snprintf(err, errlen, "device '%s' declares point '%s' twice", dev->name, dup);
        else if (oom)
            snprintf(err, errlen, "out of memory");
        idx_free(&seen);
        for (int j = 0; ids && j < ninline; j++)
            free(ids[j]);
        free(ids);
        if (dup || oom)
            return -1;
    }
    for (int j = 0; j < ninline; j++) {
        toml_table_t *pt = toml_table_at(inline_points, j);
        if (pt && merge_point(dev, ix, pt, NULL, device_mode, err, errlen) != 0)
            return -1;
    }

    for (size_t j = 0; j < dev->npoints; j++)
        if (validate_point(cfg->protocol, &dev->points[j], err, errlen) != 0)
            return -1;
    for (size_t j = 0; j < dev->npoints; j++)
        if (dev->points[j].enabled && dev->points[j].access == TDOT_ACCESS_CALL &&
            validate_method_point(dev, &dev->points[j], err, errlen) != 0)
            return -1;

    /* The map checks that need the resolved mode and datatype (§4.3): a
     * library may declare the map and the site the datatype. */
    for (size_t j = 0; j < dev->npoints; j++) {
        const tdot_point_t *p = &dev->points[j];
        char why[256];
        if (p->enabled && p->map &&
            tdot_map_check_point(p->map, p->mode == TDOT_MODE_RAW,
                                 p->datatype == TDOT_DT_NONE ? NULL
                                                             : tdot_datatype_str(p->datatype),
                                 why, sizeof why) != 0) {
            snprintf(err, errlen, "device '%s': point '%s': %s", dev->name, p->id, why);
            return -1;
        }
    }

    /* Points switched off with `enabled = false` (§3.3) leave the list only
     * now, once every definition has been applied, so that nothing downstream
     * -- the runtime, the protocol module, describe, the capability
     * descriptor -- ever sees them. Mirrors `drop_disabled_points` in the Rust
     * loader. */
    size_t kept = 0;
    for (size_t j = 0; j < dev->npoints; j++) {
        if (dev->points[j].enabled)
            dev->points[kept++] = dev->points[j];
        else
            free_point(&dev->points[j]);
    }
    dev->npoints = kept;

    /* Keep the pre-existing invariant that `points` is always allocated, so a
     * device with no points at all stays indistinguishable from before. */
    if (!dev->points)
        dev->points = calloc(1, sizeof *dev->points);

    return 0;
}

/* Resolve `points_from` and the inline points of one device; see
 * resolve_device_points_in. The id index lives for this call only. */
static int resolve_device_points(tdot_config_t *cfg, tdot_device_t *dev,
                                 toml_table_t *dt, toml_table_t *connector,
                                 tdot_mode_t device_mode, const char *base_dir,
                                 char *err, size_t errlen) {
    idx_t ix = {0};
    int rc = resolve_device_points_in(cfg, dev, &ix, dt, connector, device_mode,
                                      base_dir, err, errlen);
    idx_free(&ix);
    return rc;
}

/* True when the point's `meta.event.every` is true: an event per reading. */
static bool raises_event_per_reading(const tdot_point_t *pt) {
    cJSON *meta = pt->meta_json ? cJSON_Parse(pt->meta_json) : NULL;
    const cJSON *event = cJSON_GetObjectItemCaseSensitive(meta, "event");
    bool every = cJSON_IsObject(event) &&
                 cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(event, "every"));
    cJSON_Delete(meta);
    return every;
}

/* Each point's effective reporting policy (§5.3): [connector], then the
 * device, then the point, merged key by key. A single table cannot put its
 * heartbeat at or under its rate limit (check_report_values), but inheritance
 * can -- a point's `min_interval = "1h"` under a connector-wide
 * `max_interval = "30m"` -- and that config is not refused: the heartbeat is
 * raised, with a warning naming the point. */
/* Each point's effective sampling interval (contract §3.1): the first
 * sampling_interval of point, device and connector, else its effective poll
 * interval. An explicit sampling_interval at any level wins over every
 * poll_interval; 0 is kept. Same rule as the Rust loader's
 * ConnectorConfig::sampling_interval. */
static void resolve_sampling_intervals(const tdot_config_t *cfg, tdot_device_t *dev) {
    for (size_t j = 0; j < dev->npoints; j++) {
        tdot_point_t *pt = &dev->points[j];
        if (pt->sampling_interval_s >= 0)
            continue;
        if (dev->sampling_interval_s >= 0)
            pt->sampling_interval_s = dev->sampling_interval_s;
        else if (cfg->sampling_interval_s >= 0)
            pt->sampling_interval_s = cfg->sampling_interval_s;
        else
            pt->sampling_interval_s = pt->poll_interval_s;
    }
}

/* The grouping policy of a merged `grouping` table (§5.5): what only the merge
 * decides is checked here -- the duration the policy needs is there. A key of
 * another policy is inherited from a level that chose it, and is ignored.
 * Mirrors GroupBy::from_table (Rust). */
static int group_by_of(const cJSON *table, tdot_group_by_t *out, char *err, size_t errlen) {
    const cJSON *g = cJSON_GetObjectItemCaseSensitive(table, "by");
    const char *group_by = cJSON_IsString(g) ? g->valuestring : "time";
    out->kind = TDOT_GROUP_TIME;
    out->ms = 0;
    const char *needs = NULL;
    if (strcmp(group_by, "frame") == 0) {
        out->kind = TDOT_GROUP_FRAME;
        needs = "window";
    } else if (strcmp(group_by, "sample") == 0) {
        out->kind = TDOT_GROUP_SAMPLE;
        needs = "every";
    }
    if (!needs)
        return 0;
    const cJSON *d = cJSON_GetObjectItemCaseSensitive(table, needs);
    double secs = cJSON_IsString(d) ? tdot_duration_parse(d->valuestring) : -1.0;
    if (secs < 0) {
        snprintf(err, errlen, "grouping.%s is required with by = \"%s\"", needs, group_by);
        return -1;
    }
    out->ms = llround(secs * 1000.0);
    return 0;
}

/* Each point's effective grouping policy (§5.5): [connector], then the device,
 * then the point, merged key by key. */
static int resolve_point_groupings(const tdot_config_t *cfg, tdot_device_t *dev, char *err,
                                   size_t errlen) {
    for (size_t j = 0; j < dev->npoints; j++) {
        tdot_point_t *pt = &dev->points[j];
        cJSON *merged = tdot_config_grouping_table(cfg, dev, pt);
        char why[256];
        int rc = group_by_of(merged, &pt->group_by, why, sizeof why);
        pt->naggregates = 0;
        pt->aggregate_suffixed = false;
        const cJSON *agg = cJSON_GetObjectItemCaseSensitive(merged, "aggregate");
        if (rc == 0 && agg && pt->group_by.kind == TDOT_GROUP_SAMPLE &&
            !raises_event_per_reading(pt)) {
            const cJSON *x;
            if (cJSON_IsString(agg)) {
                pt->aggregates[pt->naggregates++] = (tdot_aggregate_t)aggregate_of(agg->valuestring);
            } else {
                pt->aggregate_suffixed = true;
                cJSON_ArrayForEach(x, agg) if (cJSON_IsString(x) &&
                                               pt->naggregates < TDOT_MAX_AGGREGATES &&
                                               aggregate_of(x->valuestring) >= 0)
                    pt->aggregates[pt->naggregates++] =
                        (tdot_aggregate_t)aggregate_of(x->valuestring);
            }
        }
        cJSON_Delete(merged);
        if (rc != 0) {
            snprintf(err, errlen, "device '%s': point '%s': %s", dev->name, pt->id, why);
            return -1;
        }
        if (pt->naggregates > 0 && !tdot_report_is_passthrough(&pt->report)) {
            snprintf(err, errlen,
                     "device '%s': point '%s': grouping.aggregate cannot be combined with report: "
                     "an aggregate uses every reading",
                     dev->name, pt->id);
            return -1;
        }
    }
    return 0;
}

static void resolve_point_reports(const tdot_config_t *cfg, tdot_device_t *dev) {
    for (size_t j = 0; j < dev->npoints; j++) {
        tdot_point_t *pt = &dev->points[j];
        cJSON *merged = tdot_config_report_table(cfg, dev, pt);
        char warning[256];
        if (tdot_report_effective(merged, &pt->report, warning, sizeof warning))
            fprintf(stderr, "warn  point '%s' of device '%s': %s\n", pt->id, dev->name,
                    warning);
        cJSON_Delete(merged);
        /* A lint on free-form metadata only; it never changes behaviour. */
        if (tdot_report_filters_changes(&pt->report) && raises_event_per_reading(pt))
            fprintf(stderr,
                    "warn  point '%s' of device '%s' raises an event for every reading "
                    "(meta.event.every) but its report filters changes; readings it "
                    "withholds raise no event\n",
                    pt->id, dev->name);
    }
}

tdot_config_t *tdot_config_load(const char *path, char *err, size_t errlen) {
    FILE *fp = fopen(path, "r");
    if (!fp) {
        snprintf(err, errlen, "cannot open %s", path);
        return NULL;
    }
    char tomlerr[200];
    toml_table_t *root = toml_parse_file(fp, tomlerr, sizeof tomlerr);
    fclose(fp);
    if (!root) {
        snprintf(err, errlen, "%s: %s", path, tomlerr);
        return NULL;
    }

    tdot_config_t *cfg = calloc(1, sizeof *cfg);
    cfg->root = root;
    cfg->path = strdup(path);

    /* The known keys (§3.3), on the document as written and before anything is
     * read from it, in the order the Rust loader checks them. */
    char why[512];
    if (check_document_keys(root, why, sizeof why) != 0) {
        snprintf(err, errlen, "%s: %s", path, why);
        goto fail;
    }
    /* The deprecated `batch` is read as `grouping` (§5.5) from here on. */
    bool deprecated_batch = false;
    if (check_batches(root, &deprecated_batch, why, sizeof why) != 0) {
        snprintf(err, errlen, "%s: %s", path, why);
        goto fail;
    }
    if (deprecated_batch)
        fprintf(stderr, "warn  %s\n", BATCH_DEPRECATED);

    toml_table_t *conn = toml_table_in(root, "connector");
    if (!conn) {
        snprintf(err, errlen, "%s: missing [connector] section", path);
        goto fail;
    }
    /* A setting of the wrong type is refused rather than replaced by its
     * default (§3.3), as the Rust loader refuses it: `log_level = 3` must not
     * quietly log at info. */
    if (check_settings(root, conn, why, sizeof why) != 0) {
        snprintf(err, errlen, "%s: %s", path, why);
        goto fail;
    }
    toml_datum_t d = toml_string_in(conn, "protocol");
    if (!d.ok) {
        snprintf(err, errlen, "%s: [connector] missing protocol", path);
        goto fail;
    }
    cfg->protocol = d.u.s;

    d = toml_string_in(conn, "service_name");
    if (d.ok) {
        cfg->service_name = d.u.s;
    } else {
        /* tedge-dot-<protocol>, like the Rust SDK: connectors of different
         * protocols run from one directory by default and must not share a
         * service, and the name addresses their management commands (§6.3). */
        size_t n = strlen(cfg->protocol) + sizeof "tedge-dot-";
        cfg->service_name = malloc(n);
        snprintf(cfg->service_name, n, "tedge-dot-%s", cfg->protocol);
    }
    d = toml_string_in(conn, "log_level");
    cfg->log_level = d.ok ? d.u.s : strdup("info");

    cfg->poll_interval_s = 2.0;
    if (check_duration(conn, "poll_interval", why, sizeof why) != 0) {
        snprintf(err, errlen, "%s: [connector] %s", path, why);
        goto fail;
    }
    d = toml_string_in(conn, "poll_interval");
    if (d.ok) {
        cfg->poll_interval_s = tdot_duration_parse(d.u.s);
        free(d.u.s);
    }
    cfg->sampling_interval_s = -1.0;
    if (check_duration(conn, "sampling_interval", why, sizeof why) != 0) {
        snprintf(err, errlen, "%s: [connector] %s", path, why);
        goto fail;
    }
    d = toml_string_in(conn, "sampling_interval");
    if (d.ok) {
        cfg->sampling_interval_s = tdot_duration_parse(d.u.s);
        free(d.u.s);
    }
    /* Before the devices, as the Rust loader checks it. */
    if (check_report_values(conn, why, sizeof why) != 0) {
        snprintf(err, errlen, "%s: [connector] %s", path, why);
        goto fail;
    }
    toml_table_t *conn_report = toml_table_in(conn, "report");
    if (conn_report)
        cfg->report_table = report_to_json(conn_report);
    /* Grouped output (§5.5), in the Rust loader's order. */
    if (check_one_of(conn, "output", OUTPUTS, why, sizeof why) != 0 ||
        check_measurement_values(conn, true, why, sizeof why) != 0 ||
        check_grouping_values(conn, why, sizeof why) != 0 ||
        positive_int(conn, "max_inflight", &cfg->max_inflight, why, sizeof why) != 0 ||
        positive_int(conn, "max_inflight_total", &cfg->max_inflight_total, why, sizeof why) != 0) {
        snprintf(err, errlen, "%s: [connector] %s", path, why);
        goto fail;
    }
    /* A deprecated output name, warned about once the load succeeded. */
    const char *deprecated_output = NULL, *output_now = NULL;
    d = toml_string_in(conn, "output");
    if (d.ok) {
        cfg->output_group = strcmp(d.u.s, "group") == 0 || strcmp(d.u.s, "measurements") == 0;
        if (strcmp(d.u.s, "samples") == 0) {
            deprecated_output = "samples";
            output_now = "single";
        } else if (strcmp(d.u.s, "measurements") == 0) {
            deprecated_output = "measurements";
            output_now = "group";
        }
        free(d.u.s);
    }
    cfg->include_boolean = true;
    toml_table_t *meas = toml_table_in(conn, "measurement");
    if (meas) {
        naming_of(meas, &cfg->measurement);
        if ((d = toml_string_in(meas, "point_separator")).ok)
            cfg->measurement_separator = d.u.s;
        if ((d = toml_bool_in(meas, "include_boolean")).ok)
            cfg->include_boolean = d.u.b;
    }
    cfg->grouping_table = grouping_to_json(conn);

    /* Liveness bounds (contract §8.1). Both are optional; check_settings has
     * refused a non-string and an operation_timeout of 0. A string that does
     * not parse falls back to the default with a warning rather than failing
     * the load, matching the Rust runtime. */
    cfg->operation_timeout_s = 30.0;
    d = toml_string_in(conn, "operation_timeout");
    if (d.ok) {
        double v = tdot_duration_parse(d.u.s);
        if (v < 0)
            fprintf(stderr,
                    "warn  invalid connector.operation_timeout '%s'; using 30s\n",
                    d.u.s);
        else
            cfg->operation_timeout_s = v;
        free(d.u.s);
    }

    cfg->stall_timeout_s = 120.0;
    d = toml_string_in(conn, "stall_timeout");
    if (d.ok) {
        double v = tdot_duration_parse(d.u.s);
        if (v < 0)
            fprintf(stderr,
                    "warn  invalid connector.stall_timeout '%s'; using 120s\n",
                    d.u.s);
        else
            cfg->stall_timeout_s = v;
        free(d.u.s);
    }
    if (cfg->stall_timeout_s > 0) {
        /* Must outlast a single legitimate slow call, or a large batch on a
         * slow serial line would look like a hang and restart in a loop. */
        double floor_s = cfg->operation_timeout_s * 2;
        if (cfg->stall_timeout_s < floor_s) {
            fprintf(stderr,
                    "warn  connector.stall_timeout (%.0fs) is not longer than "
                    "operation_timeout (%.0fs); using %.0fs\n",
                    cfg->stall_timeout_s, cfg->operation_timeout_s, floor_s);
            cfg->stall_timeout_s = floor_s;
        }
    }

    toml_table_t *mqtt = toml_table_in(root, "mqtt");
    cfg->mqtt_host = dup_or(NULL, "127.0.0.1");
    cfg->mqtt_port = 1883;
    if (mqtt) {
        d = toml_string_in(mqtt, "host");
        if (d.ok) {
            free(cfg->mqtt_host);
            cfg->mqtt_host = d.u.s;
        }
        d = toml_int_in(mqtt, "port");
        if (d.ok)
            cfg->mqtt_port = (int)d.u.i;
    }

    cfg->connection = toml_table_in(root, "connection"); /* may be NULL */

    /* Relative point-library references resolve against the config file's own
     * directory, so a config and the lists next to it move together. */
    char base_dir[PATH_MAX];
    snprintf(base_dir, sizeof base_dir, "%s", path);
    char *slash = strrchr(base_dir, '/');
    if (slash)
        *slash = '\0';
    else
        snprintf(base_dir, sizeof base_dir, ".");

    /* Validate the library search path even when nothing references a library, so a
     * typo in the field is reported at load instead of waiting for the first device
     * that needs it. The Rust loader validates at the same point, which is what keeps
     * the two from accepting different files. */
    search_path_t probe = {0};
    if (library_search_path(conn, base_dir, &probe, err, errlen) != 0)
        goto fail;
    search_path_free(&probe);

    toml_array_t *devices = toml_array_in(root, "device");
    size_t ndeclared = devices ? (size_t)toml_array_nelem(devices) : 0;
    cfg->ndevices = 0; /* counts the enabled devices as they are loaded */
    cfg->devices = calloc(ndeclared ? ndeclared : 1, sizeof(tdot_device_t));
    for (size_t i = 0; i < ndeclared; i++) {
        toml_table_t *dt = toml_table_at(devices, (int)i);
        d = toml_string_in(dt, "name");
        if (!d.ok) {
            snprintf(err, errlen, "%s: device #%zu missing name", path, i + 1);
            goto fail;
        }
        /* §3.3: unique within a connector. Two same-named devices publish over
         * each other on one entity's topics, and they make "was this reference
         * already here" ambiguous for the management guard's before-lookup.
         * Checked against every declared device, disabled ones included:
         * switching one on must not produce a duplicate. */
        for (size_t k = 0; k < i; k++) {
            toml_datum_t other = toml_string_in(toml_table_at(devices, (int)k), "name");
            bool same = other.ok && strcmp(other.u.s, d.u.s) == 0;
            if (other.ok)
                free(other.u.s);
            if (same) {
                snprintf(err, errlen, "%s: device '%s' is defined more than once", path,
                         d.u.s);
                free(d.u.s);
                goto fail;
            }
        }
        /* `enabled = false` (§3.3) takes the device out of the configuration
         * before anything else about it is read -- its type, its address, its
         * point libraries -- so a config can carry a ready-made device switched
         * off, even one naming a library that is not installed yet. */
        if (key_present(dt, "enabled")) {
            toml_datum_t enabled = toml_bool_in(dt, "enabled");
            if (!enabled.ok) {
                snprintf(err, errlen, "%s: device %s: enabled must be true or false",
                         path, d.u.s);
                free(d.u.s);
                goto fail;
            }
            if (!enabled.u.b) {
                free(d.u.s);
                continue;
            }
        }
        tdot_device_t *dev = &cfg->devices[cfg->ndevices++];
        dev->name = d.u.s;
        if (check_one_of(dt, "default_mode", MODES, why, sizeof why) != 0 ||
            check_duration(dt, "poll_interval", why, sizeof why) != 0 ||
            check_duration(dt, "sampling_interval", why, sizeof why) != 0 ||
            check_report_values(dt, why, sizeof why) != 0 ||
            check_grouping_values(dt, why, sizeof why) != 0 ||
            check_measurement_values(dt, false, why, sizeof why) != 0 ||
            positive_int(dt, "max_inflight", &dev->max_inflight, why, sizeof why) != 0) {
            snprintf(err, errlen, "%s: device '%s': %s", path, dev->name, why);
            goto fail;
        }
        /* The device type (§3.1). Parsed before the libraries are resolved, so a
         * device's own declaration wins over the one its library names. A
         * present-but-unusable value is an error rather than an absent type:
         * the Rust loader rejects the same files, and an empty string would
         * otherwise behave like no type at all. */
        if (key_present(dt, "type")) {
            d = toml_string_in(dt, "type");
            if (!d.ok || blank(d.u.s)) {
                if (d.ok)
                    free(d.u.s);
                snprintf(err, errlen, "%s: device %s: type must be a non-empty string",
                         path, dev->name);
                goto fail;
            }
            dev->type = trim_in_place(d.u.s);
        }
        /* Free-form device metadata (§3.1), echoed on the link status for the
         * flows; never interpreted here. */
        if (check_shape(dt, "meta", SHAPE_TABLE, "", why, sizeof why) != 0) {
            snprintf(err, errlen, "%s: device '%s': %s", path, dev->name, why);
            goto fail;
        }
        toml_table_t *dmeta = toml_table_in(dt, "meta");
        if (dmeta)
            dev->meta_json = toml_table_to_json_string(dmeta);
        dev->protocol_address = toml_table_in(dt, "protocol_address");
        if (!dev->protocol_address) {
            snprintf(err, errlen, "%s: device %s missing protocol_address",
                     path, dev->name);
            goto fail;
        }
        /* Both checked above, with the device's other values. */
        tdot_mode_t device_mode = TDOT_MODE_TYPED;
        parse_mode(dt, "default_mode", &device_mode);

        dev->poll_interval_s = cfg->poll_interval_s;
        d = toml_string_in(dt, "poll_interval");
        if (d.ok) {
            dev->poll_interval_s = tdot_duration_parse(d.u.s);
            free(d.u.s);
        }
        dev->sampling_interval_s = -1.0;
        d = toml_string_in(dt, "sampling_interval");
        if (d.ok) {
            dev->sampling_interval_s = tdot_duration_parse(d.u.s);
            free(d.u.s);
        }

        /* Point libraries first (contract §3.4), then the device's own inline
         * points; a repeated id patches what came before. */
        if (resolve_device_points(cfg, dev, dt, conn, device_mode, base_dir, err,
                                  errlen) != 0)
            goto fail;
        toml_table_t *dev_report = toml_table_in(dt, "report");
        if (dev_report)
            dev->report_table = report_to_json(dev_report);
        resolve_point_reports(cfg, dev);
        resolve_sampling_intervals(cfg, dev);
        dev->grouping_table = grouping_to_json(dt);
        naming_of(toml_table_in(dt, "measurement"), &dev->measurement);
        if (resolve_point_groupings(cfg, dev, why, sizeof why) != 0 ||
            (cfg->output_group && tdot_measure_check_series(cfg, dev, why, sizeof why) != 0)) {
            snprintf(err, errlen, "%s: %s", path, why);
            goto fail;
        }
    }
    if (deprecated_output)
        fprintf(stderr, "warn  output = \"%s\" is deprecated: use \"%s\"\n", deprecated_output,
                output_now);
    return cfg;

fail:
    tdot_config_free(cfg);
    return NULL;
}

static void free_contents(tdot_config_t *cfg, bool keep_path);

void tdot_config_release_protos(tdot_config_t *cfg) {
    for (size_t i = 0; i < cfg->ndevices; i++) {
        tdot_device_t *dev = &cfg->devices[i];
        for (size_t j = 0; j < dev->npoints; j++) {
            free(dev->points[j].proto);
            dev->points[j].proto = NULL;
            free(dev->points[j].addr_json);
            dev->points[j].addr_json = NULL;
        }
        free(dev->proto);
        dev->proto = NULL;
    }
}

void tdot_config_replace(tdot_config_t *dst, tdot_config_t *src) {
    char *path = dst->path;
    free_contents(dst, true);
    *dst = *src;
    dst->path = path;
    free(src->path);
    free(src);
}

cJSON *tdot_point_address_json(const tdot_point_t *pt) {
    return pt->address ? toml_to_json_table(pt->address) : cJSON_CreateObject();
}

char *tdot_config_root_json(const tdot_config_t *cfg) {
    if (!cfg->root)
        return strdup("{}");
    return toml_table_to_json_string(cfg->root);
}

char *tdot_config_fingerprint(const tdot_config_t *cfg) {
    cJSON *all = cJSON_CreateArray();
    cJSON_AddItemToArray(all, cfg->root ? toml_to_json_table(cfg->root)
                                        : cJSON_CreateObject());
    for (size_t i = 0; i < cfg->nlibs; i++)
        cJSON_AddItemToArray(all, toml_to_json_table(cfg->libs[i]));
    char *text = cJSON_PrintUnformatted(all);
    cJSON_Delete(all);
    return text;
}

void tdot_config_free(tdot_config_t *cfg) {
    if (!cfg)
        return;
    free_contents(cfg, false);
    free(cfg);
}

static void free_contents(tdot_config_t *cfg, bool keep_path) {
    for (size_t i = 0; i < cfg->ndevices; i++) {
        tdot_device_t *dev = &cfg->devices[i];
        for (size_t j = 0; j < dev->npoints; j++)
            free_point(&dev->points[j]);
        free(dev->points);
        for (size_t j = 0; j < dev->npoints_from; j++)
            free(dev->points_from[j]);
        free(dev->points_from);
        free(dev->name);
        free(dev->type);
        free(dev->meta_json);
        cJSON_Delete(dev->report_table);
        cJSON_Delete(dev->grouping_table);
        naming_free(&dev->measurement);
        tdot_schedule_free(dev);
        free(dev->proto); /* connectors keep flat per-device state here and
                             release transports in disconnect_device() */
    }
    free(cfg->devices);
    if (!keep_path)
        free(cfg->path);
    free(cfg->protocol);
    free(cfg->service_name);
    free(cfg->log_level);
    free(cfg->mqtt_host);
    cJSON_Delete(cfg->report_table);
    cJSON_Delete(cfg->grouping_table);
    naming_free(&cfg->measurement);
    free(cfg->measurement_separator);
    if (cfg->root)
        toml_free(cfg->root);
    /* The point tables borrowed by dev->points[].address live in these. */
    for (size_t i = 0; i < cfg->nlibs; i++) {
        toml_free(cfg->libs[i]);
        free(cfg->lib_paths[i]);
    }
    free(cfg->libs);
    free(cfg->lib_paths);
}

tdot_device_t *tdot_config_device(tdot_config_t *cfg, const char *name) {
    for (size_t i = 0; i < cfg->ndevices; i++)
        if (strcmp(cfg->devices[i].name, name) == 0)
            return &cfg->devices[i];
    return NULL;
}

tdot_point_t *tdot_device_point(tdot_device_t *dev, const char *id) {
    for (size_t j = 0; j < dev->npoints; j++)
        if (strcmp(dev->points[j].id, id) == 0)
            return &dev->points[j];
    return NULL;
}

cJSON *tdot_config_report_table(const tdot_config_t *cfg, const tdot_device_t *dev,
                                const tdot_point_t *pt) {
    cJSON *table = cJSON_CreateObject();
    merge_report_json(&table, cfg ? cfg->report_table : NULL);
    merge_report_json(&table, dev ? dev->report_table : NULL);
    merge_report_json(&table, pt ? pt->report_table : NULL);
    return table;
}

cJSON *tdot_config_grouping_table(const tdot_config_t *cfg, const tdot_device_t *dev,
                                  const tdot_point_t *pt) {
    cJSON *table = cJSON_CreateObject();
    merge_grouping_json(&table, cfg ? cfg->grouping_table : NULL);
    merge_grouping_json(&table, dev ? dev->grouping_table : NULL);
    merge_grouping_json(&table, pt ? pt->grouping_table : NULL);
    return table;
}

cJSON *tdot_config_outputs(const tdot_config_t *cfg) {
    bool any_grouping = cfg->grouping_table != NULL;
    for (size_t i = 0; i < cfg->ndevices && !any_grouping; i++)
        any_grouping = cfg->devices[i].grouping_table != NULL;
    if (!cfg->output_group && !any_grouping)
        return NULL;
    cJSON *out = cJSON_CreateArray();
    for (size_t i = 0; i < cfg->ndevices; i++) {
        const tdot_device_t *dev = &cfg->devices[i];
        cJSON *grouping = NULL;
        merge_grouping_json(&grouping, cfg->grouping_table);
        merge_grouping_json(&grouping, dev->grouping_table);
        if (!grouping)
            grouping = cJSON_CreateObject();
        /* The default first. The published descriptor is key-sorted
         * (runtime.c sort_keys), as the Rust build's is. */
        cJSON *ordered = cJSON_CreateObject();
        const cJSON *g = cJSON_GetObjectItemCaseSensitive(grouping, "by");
        cJSON_AddItemToObject(ordered, "by",
                              g ? cJSON_Duplicate(g, 1) : cJSON_CreateString("time"));
        for (const char *const *k = GROUPING_KEYS + 1; *k; k++) {
            const cJSON *v = cJSON_GetObjectItemCaseSensitive(grouping, *k);
            if (v)
                cJSON_AddItemToObject(ordered, *k, cJSON_Duplicate(v, 1));
        }
        cJSON_Delete(grouping);
        cJSON *entry = cJSON_CreateObject();
        cJSON_AddStringToObject(entry, "device", dev->name);
        cJSON_AddStringToObject(entry, "output", cfg->output_group ? "group" : "single");
        cJSON_AddItemToObject(entry, "grouping", ordered);
        cJSON_AddItemToArray(out, entry);
    }
    return out;
}

/* `table` with its keys in the canonical order (TDOT_REPORT_KEYS), values as
 * written, so the two builds print the same descriptor. */
static cJSON *canonical_report(const cJSON *table) {
    cJSON *out = cJSON_CreateObject();
    for (const char *const *k = TDOT_REPORT_KEYS; *k; k++) {
        const cJSON *v = cJSON_GetObjectItemCaseSensitive(table, *k);
        if (v)
            cJSON_AddItemToObject(out, *k, cJSON_Duplicate(v, 1));
    }
    return out;
}

static bool same_report(const cJSON *a, const cJSON *b) {
    cJSON *ca = canonical_report(a), *cb = canonical_report(b);
    char *ta = cJSON_PrintUnformatted(ca), *tb = cJSON_PrintUnformatted(cb);
    bool same = ta && tb && strcmp(ta, tb) == 0;
    free(ta);
    free(tb);
    cJSON_Delete(ca);
    cJSON_Delete(cb);
    return same;
}

cJSON *tdot_config_reports(const tdot_config_t *cfg) {
    cJSON *reports = cJSON_CreateObject();
    /* An empty table (`report = {}`) declares nothing, and is left out as the
     * Rust build leaves it out. */
    if (cfg->report_table && cfg->report_table->child)
        cJSON_AddItemToObject(reports, "default", canonical_report(cfg->report_table));
    cJSON *devices = NULL, *points = NULL;
    for (size_t i = 0; i < cfg->ndevices; i++) {
        const tdot_device_t *dev = &cfg->devices[i];
        if (dev->report_table && dev->report_table->child) {
            if (!devices)
                devices = cJSON_CreateArray();
            cJSON *entry = cJSON_CreateObject();
            cJSON_AddStringToObject(entry, "device", dev->name);
            cJSON_AddItemToObject(entry, "report", canonical_report(dev->report_table));
            cJSON_AddItemToArray(devices, entry);
        }
        /* A point is listed only when its own table changes what its device
         * gives it, which keeps the retained descriptor small. */
        cJSON *device_table = tdot_config_report_table(cfg, dev, NULL);
        for (size_t j = 0; j < dev->npoints; j++) {
            const tdot_point_t *pt = &dev->points[j];
            if (!pt->report_table)
                continue;
            cJSON *merged = tdot_config_report_table(cfg, dev, pt);
            if (!same_report(merged, device_table)) {
                if (!points)
                    points = cJSON_CreateArray();
                cJSON *entry = cJSON_CreateObject();
                cJSON_AddStringToObject(entry, "device", dev->name);
                cJSON_AddStringToObject(entry, "point", pt->id);
                cJSON_AddItemToObject(entry, "report", canonical_report(merged));
                cJSON_AddItemToArray(points, entry);
            }
            cJSON_Delete(merged);
        }
        cJSON_Delete(device_table);
    }
    if (devices)
        cJSON_AddItemToObject(reports, "devices", devices);
    if (points)
        cJSON_AddItemToObject(reports, "points", points);
    if (!reports->child) {
        cJSON_Delete(reports);
        return NULL;
    }
    return reports;
}
