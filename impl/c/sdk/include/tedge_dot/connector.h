/* tedge-dot C SDK — connector interface (C rendering of the Rust
 * `Connector` trait, impl/rust/crates/sdk/src/connector.rs).
 *
 * A connector is a vtable of function pointers plus opaque state. Protocol
 * modules provide a factory returning a heap-allocated tdot_connector_t;
 * tdot_connector_factory() selects one by protocol name (compile-time
 * feature-gated, like the Rust cargo features).
 */
#ifndef TDOT_CONNECTOR_H
#define TDOT_CONNECTOR_H

#include "concurrency.h"
#include "config.h"
#include "model.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct tdot_connector tdot_connector_t;

/* read_point's third outcome, besides 0 and -1: the point has nothing to read
 * on demand (an SNMP trap or varbind point), or no new data since its previous
 * read (a CAN frame not received again); *out is ignored. On a poll the
 * runtime publishes nothing and leaves the link alone; on a heartbeat read
 * (contract §5.3) the point gets no heartbeat until its next reset. */
#define TDOT_READ_NO_DATA 1

/* The most points the runtime hands to one read_points() call. */
#define TDOT_READ_POINTS_MAX 500

/* Sink a module hands pushed samples to, one call per sample. Supplied by the
 * runtime to drain_subscriptions() and only valid for the duration of that
 * call; the sample is borrowed and must not be retained past it. */
typedef void (*tdot_sample_sink_t)(void *ctx, tdot_device_t *dev,
                                   tdot_point_t *pt, const tdot_sample_t *s);

struct tdot_connector {
    const char *protocol;
    /* JSON capability descriptor published retained on startup. */
    const char *capabilities_json;
    /* Optional NULL-terminated list of [connection] / device.protocol_address
     * keys (any depth) a management command may not add or change, because
     * they name local files or relax security. See
     * tdot_reject_local_only_settings(). */
    const char *const *local_only_settings;
    void *state;
    /* Set by the caller before any connect_device() when nothing will
     * subscribe: a one-shot CLI read or write. The module must then not open
     * anything only push delivery needs -- above all a listening socket, which
     * the running service on the same host already holds (SNMP's notification
     * port). Zero (the calloc default) for the runtime. */
    bool no_push;

    /* Parse protocol-specific config ([connection], device.protocol_address,
     * point.address). Must fill point->proto and point->addr_json.
     * Returns 0 on success, -1 with err filled on invalid config. */
    int (*configure)(tdot_connector_t *self, tdot_config_t *cfg, char *err,
                     size_t errlen);

    /* Establish transport for one device (fills device->proto).
     * Returns 0 on success, -1 with err filled. Also used for reconnect. */
    int (*connect_device)(tdot_connector_t *self, tdot_device_t *dev,
                          char *err, size_t errlen);

    /* Read one point. Fills *out (bad samples carry an error reason) and
     * returns 0 when the transport is healthy, or -1 when the failure
     * indicates the device link is down (triggers the runtime's reconnect
     * backoff). Returns TDOT_READ_NO_DATA, leaving *out unused, when the point
     * has nothing to read on demand or no new data since its previous read. */
    int (*read_point)(tdot_connector_t *self, tdot_device_t *dev,
                      tdot_point_t *pt, tdot_sample_t *out);

    /* Optional: read the due points pts[0..n) of one device together, the C
     * rendering of the Rust trait's `read_points`, for a protocol that can
     * read many points in one request (OPC UA). n is at most
     * TDOT_READ_POINTS_MAX. For each point k it fills out[k] and rc[k] exactly
     * as read_point() would, in order, and stops after the first point whose
     * rc is -1: the runtime takes the link down there, as it does on a
     * read_point() returning -1. Returns how many points it filled. The
     * samples arrive initialised (tdot_sample_init). NULL means the runtime
     * polls through read_point(), one point at a time. */
    size_t (*read_points)(tdot_connector_t *self, tdot_device_t *dev,
                          tdot_point_t *const *pts, size_t n, tdot_sample_t *out,
                          int *rc);

    /* Concurrent reads (contract §5.6). Set concurrent_reads when read_point,
     * read_points and read_points_inflight are safe to call at the same time
     * for DIFFERENT devices, from the runtime's worker threads: each device's
     * transport state is its own (dev->proto), and nothing they share is
     * written without a lock. The runtime never reads one device twice at
     * once, and waits for a device's read before writing to it, reconnecting
     * it or draining its subscriptions. Zero (the default) keeps every read on
     * the runtime's own thread, one device after another. */
    bool concurrent_reads;

    /* Optional: name dev's endpoint into buf (the host and port it talks to, a
     * serial port, a CAN interface) and return the most requests it may have
     * in flight whatever the configuration says (0: no cap; 1 for a bus).
     * Return -1 to make the device its own endpoint (the default when NULL).
     * Devices on one endpoint share its budget. Must be cheap and pure. */
    int (*endpoint)(tdot_connector_t *self, const tdot_device_t *dev, char *buf, size_t len);

    /* Optional, with concurrent_reads: how many requests a read of n points of
     * dev could have in flight at once (its blocks). NULL means 1. */
    size_t (*read_wanted)(tdot_connector_t *self, tdot_device_t *dev, size_t n);

    /* Optional, with concurrent_reads: read_points for a read on a worker
     * thread, with every due point of the device (no TDOT_READ_POINTS_MAX
     * bound) and at most tdot_inflight_current(inflight) requests in flight at
     * once. Report each request's outcome to `inflight` (ok, busy, timed out)
     * and send a request refused as busy again once the budget allows. Same
     * outcomes as read_points. NULL: the worker reads through read_points, or
     * read_point. */
    size_t (*read_points_inflight)(tdot_connector_t *self, tdot_device_t *dev,
                                   tdot_point_t *const *pts, size_t n, tdot_sample_t *out,
                                   int *rc, tdot_inflight_t *inflight);

    /* Execute a typed "write" command. Returns 0 on success, -1 with err. */
    int (*write_point)(tdot_connector_t *self, tdot_device_t *dev,
                       tdot_point_t *pt, const tdot_value_t *value, char *err,
                       size_t errlen);

    /* Optional: execute a raw write (contract §6.2): the request's `raw` hex,
     * decoded by the runtime (at most TDOT_RAW_MAX bytes, at least one), to be
     * written verbatim -- no value map, no transform, no datatype encoding.
     * Any writable point may take one, typed or raw mode, as with the Rust
     * modules, where `raw` wins over `value`. NULL: raw writes are refused
     * (tdot_connector_write_raw). Returns 0 on success, -1 with err. */
    int (*write_raw)(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                     const uint8_t *bytes, size_t len, char *err, size_t errlen);

    /* Optional: push delivery (contract §4.2), the C rendering of the Rust
     * trait's `subscribe`.
     *
     * Rust returns a stream the runtime selects on; the C runtime is one
     * thread per config with no async machinery, so the same job is split in
     * two: subscribe_device() arms the subscription, and drain_subscriptions()
     * is called from the poll loop to hand over whatever arrived since the
     * last tick. Keeping the handover on the runtime thread is what makes this
     * safe -- samples are published from the loop, and the module never
     * touches MQTT or the mosquitto handle.
     *
     * subscribe_device() must set pt->subscribed on every point it accepted
     * (and leave it false on the rest, which stay on the polling schedule).
     * It is called after each successful connect, so a reconnect re-arms the
     * subscription. Returns 0 when the device is armed -- including when it
     * accepted no points at all -- and -1 with err filled when the attempt
     * failed, in which case the runtime polls every point of the device.
     *
     * A module providing subscribe_device MUST also provide
     * drain_subscriptions. NULL hooks mean poll-only, which is the default. */
    int (*subscribe_device)(tdot_connector_t *self, tdot_device_t *dev,
                            char *err, size_t errlen);

    /* Optional: hand the runtime every sample received since the last call,
     * via sink(). Called once per loop tick for each connected device that was
     * subscribed. Must not block for longer than one tick. Returns 0 when the
     * transport is healthy, -1 when the link is down (triggers the runtime's
     * reconnect backoff, exactly as read_point does). */
    int (*drain_subscriptions)(tdot_connector_t *self, tdot_device_t *dev,
                               tdot_sample_sink_t sink, void *sink_ctx);

    /* Optional: call the method a `call_method` point names (contract §6,
     * the `call-method` verb). `arguments` is the request's JSON array, as
     * sent. Returns 0 with *outputs a JSON array of the output arguments,
     * owned by the caller, or -1 with err filled. Never retried. NULL means the
     * connector cannot call methods: a configuration with a call_method point
     * is then refused (tdot_connector_configure). */
    int (*call_method)(tdot_connector_t *self, tdot_device_t *dev,
                       tdot_point_t *pt, const struct cJSON *arguments,
                       struct cJSON **outputs, char *err, size_t errlen);

    /* Close one device's transport (frees device->proto). */
    void (*disconnect_device)(tdot_connector_t *self, tdot_device_t *dev);

    /* Optional: a device descriptor (transport/address details) as a JSON
     * OBJECT string, published as the link status `info` (contract status
     * schema) so flows can forward it into a digital-twin fragment — this is
     * what the c8y harness turns into c8y_ModbusDevice. Derived from the
     * configured address, so it is also available while the link is down.
     * Caller frees the string. NULL (or a NULL hook) means no descriptor. */
    char *(*device_info)(tdot_connector_t *self, const tdot_device_t *dev);

    /* Free the connector itself (per-point proto state included). */
    void (*destroy)(tdot_connector_t *self);
};

/* Protocol module factories (feature-gated at compile time). */
#ifdef TDOT_FEATURE_MODBUS
tdot_connector_t *tdot_connector_modbus_new(void);
#endif
#ifdef TDOT_FEATURE_OPCUA
tdot_connector_t *tdot_connector_opcua_new(void);
#endif
#ifdef TDOT_FEATURE_CANBUS
tdot_connector_t *tdot_connector_canbus_new(void);
#endif
#ifdef TDOT_FEATURE_CANOPEN
tdot_connector_t *tdot_connector_canopen_new(void);
#endif
#ifdef TDOT_FEATURE_PROFIBUS
tdot_connector_t *tdot_connector_profibus_new(void);
#endif
#ifdef TDOT_FEATURE_SNMP
tdot_connector_t *tdot_connector_snmp_new(void);
#endif
#ifdef TDOT_FEATURE_AVEVA_PI
tdot_connector_t *tdot_connector_aveva_pi_new(void);
#endif
#ifdef TDOT_FEATURE_BENCH
tdot_connector_t *tdot_connector_bench_new(void);
#endif

/* Returns NULL when the protocol is unknown or compiled out. */
tdot_connector_t *tdot_connector_factory(const char *protocol);

/* Configure `conn` with `cfg` through conn->configure, the one way every
 * caller does it. Refuses first a configuration with a `call_method` point
 * when the connector has no call_method hook (contract §3.3). Returns 0, or
 * -1 with err filled. */
int tdot_connector_configure(tdot_connector_t *conn, tdot_config_t *cfg, char *err,
                             size_t errlen);

/* Write a requested value to a point through conn->write_point: the one path
 * every write takes (the `write` and `write-batch` verbs, the CLI `write`).
 *
 * A request carries engineering units -- the units of the sample value
 * (contract §4.2, §6.2) -- so for a typed point a numeric value is mapped back
 * through the inverse of the point's transform, and rounded to the nearest
 * integer (ties away from zero) when the datatype is an integer. bool/string
 * values and raw-mode points pass through unchanged, and connectors never see
 * the transform on write. A point with a value map (contract §4.3) has the
 * requested value mapped back to the device value first. Returns 0, or -1
 * with err filled -- including when the map or the transform has no inverse,
 * in which case nothing is written. */
int tdot_connector_write(tdot_connector_t *conn, tdot_device_t *dev,
                         tdot_point_t *pt, const tdot_value_t *value, char *err,
                         size_t errlen);

/* Write `hex` (contract §6.2's `raw`, spaces allowed) to a point verbatim
 * through the connector's write_raw: no map and no transform apply. Refuses
 * hex that is odd in length, not hex, empty or longer than TDOT_RAW_MAX
 * bytes, and a connector without write_raw. Returns 0, or -1 with err
 * filled, in which case nothing is written. */
int tdot_connector_write_raw(tdot_connector_t *conn, tdot_device_t *dev,
                             tdot_point_t *pt, const char *hex, char *err,
                             size_t errlen);

#ifdef __cplusplus
}
#endif

#endif /* TDOT_CONNECTOR_H */
