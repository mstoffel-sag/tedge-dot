#include "tedge_dot/runtime.h"

#include <errno.h>
#include <math.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include "cjson/cJSON.h"
#include "mosquitto.h"
#include "tedge_dot/concurrency.h"
#include "tedge_dot/health.h"
#include "tedge_dot/log.h"
#include "tedge_dot/measure.h"
#include "tedge_dot/schedule.h"
#include "tedge_dot/watch.h"

#define TICK_MS TDOT_TICK_MAX_MS
#define BACKOFF_INITIAL_S 1.0
#define BACKOFF_MAX_S 60.0
/* Retry interval while the MQTT broker is unreachable (the Rust runtime's too). */
#define MQTT_RETRY_S 1.0

/* ---- liveness ------------------------------------------------------------
 *
 * The runtime bounds protocol calls by pushing connector.operation_timeout down
 * into the protocol library's own response timeout (see each module's
 * configure()). That covers a peer that stops answering, which is the common
 * case, but not a call that wedges INSIDE a library: this runtime is one thread
 * per config and cannot cancel a call in flight the way the Rust runtime's
 * tokio::time::timeout can.
 *
 * connector.stall_timeout closes that gap from the outside. Every poll loop
 * stamps a heartbeat each tick and after each read (beat()); a watchdog thread
 * notices when one stops advancing and exits the process, so the service
 * manager restarts it
 * (packaging/tedge-dot.service sets Restart=always). That is coarser than the
 * Rust behaviour -- which cancels and restarts the one wedged connector while
 * the others keep running -- because a pthread stuck in a blocking library call
 * cannot be safely cancelled. Documented in impl/c/README.md's parity table.
 *
 * With concurrent reads a protocol call runs on a worker, not in the loop, and
 * the loop keeps beating while it skips the busy device. So each read job
 * stamps its own progress after every module call, and the loop publishes the
 * oldest stamp of the jobs in flight as work_ms: the watchdog measures from the
 * older of the two (tdot_runtime_progress_ms), and a read wedged on a worker
 * trips it as one wedged in the loop does. A job in flight past the call bound
 * (operation_timeout) by half again turns its device `degraded` first, so the
 * problem shows before the restart (check_jobs). */
typedef struct {
    /* tdot_mono() in milliseconds at the last loop tick; 0 before the loop
     * starts, which the watchdog treats as "not running yet". */
    _Atomic long long beat_ms;
    /* The oldest progress stamp of the read jobs in flight (same clock), 0
     * when none is running. */
    _Atomic long long work_ms;
    double limit_s; /* connector.stall_timeout; 0 disables this slot */
    const char *name; /* config path, for the log line */
} progress_t;

/* Two flags for two readers, because they have different requirements.
 *
 * g_stop is written by the signal handler and read by the poll loops; sig_atomic_t is exactly
 * what a handler may touch, and each loop runs on the thread whose work it is stopping.
 *
 * g_stop_threads is the same signal for the WATCHDOG thread, which is a genuine cross-thread
 * read and also has a second writer: the supervisor sets it after the workers have joined, to
 * wake the watchdog out of its sleep so shutdown does not wait a whole check period. Both are
 * set together by the handler, so they never disagree about whether a stop was requested. */
static volatile sig_atomic_t g_stop = 0;
static _Atomic int g_stop_threads = 0;

static void on_signal(int sig) {
    (void)sig;
    g_stop = 1;
    atomic_store(&g_stop_threads, 1);
}

/* Bumped by SIGHUP, the conventional "reload your configuration" signal (what
 * `systemctl reload` sends through the unit's ExecReload). A generation rather
 * than a flag, because one signal has several readers that each act on it
 * once: every connector thread re-reads its own file when the generation has
 * moved past the one it last saw, and the supervisor lists the config paths
 * again. A lock-free atomic, so the handler may update it. */
static _Atomic unsigned g_reload_gen = 0;

static void on_hangup(int sig) {
    (void)sig;
    atomic_fetch_add(&g_reload_gen, 1);
}

typedef struct {
    tdot_connector_t *conn;
    tdot_config_t *cfg;
    struct mosquitto *mosq; /* NULL in stdout mode */
    tdot_output_t output;
    progress_t *progress; /* NULL when no watchdog is armed */
    bool mqtt_up;         /* false from a failed loop until the next CONNACK */
    bool mqtt_resume;     /* the next CONNACK is a reconnect: restore the session */
    double mqtt_retry_at; /* tdot_mono() of the next reconnect attempt */
    /* The wait between two passes of the main loop: follows the fastest pushed
     * point (tdot_schedule_tick_ms), so a pushed value does not sit in the
     * protocol socket for a whole 200 ms tick. */
    int tick_ms;
    /* A read_points() call's arguments, TDOT_READ_POINTS_MAX each: allocated
     * at the first one, NULL for a module without the hook. */
    tdot_point_t **batch;
    tdot_sample_t *batch_out;
    int *batch_rc;
    /* Grouped output (contract §5.5): the point tables, NULL in single
     * output and in stdout mode, which prints samples. */
    tdot_batcher_t *batcher;
    /* This pass's wait for the broker: the tick, or less when a frame or a
     * sample is due sooner. */
    int wait_ms;
    /* Concurrent reads (contract §5.6), for a module with concurrent_reads:
     * the worker pool, the budgets of the devices' endpoints, and which
     * devices (by index) have a read in flight. NULL otherwise. */
    struct pool *pool;
    tdot_budgets_t *budgets;
    bool *busy;
    /* When each device next has a point due (monotonic seconds), set when its
     * read returns, so the loop does not scan its points until then. */
    double *due_at;
    /* Each device's read job in flight (by index), NULL when none. */
    struct job **jobs;
} rt_t;

static void wait_idle(rt_t *rt);
static int conn_endpoint(void *ctx, const tdot_device_t *dev, char *buf, size_t len);
static void rebuild_concurrency(rt_t *rt);
static bool is_busy(const rt_t *rt, size_t index);

/* One whole line per call (log.h): every connector logs from its own threads. */
static void logmsg(const char *level, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    tdot_vlog(level, fmt, ap);
    va_end(ap);
}

static void publish(rt_t *rt, const char *topic, const char *payload,
                    bool retained) {
    if (rt->output == TDOT_OUTPUT_STDOUT) {
        /* samples go to stdout; everything else is log-only */
        return;
    }
    /* Retained state (health, link status) at QoS 1, as the Rust runtime
     * publishes it; samples and other live data at QoS 0. */
    mosquitto_publish(rt->mosq, NULL, topic, (int)strlen(payload), payload,
                      retained ? 1 : 0, retained);
}

/* ---- reporting policy (contract §5.3) ----------------------------------------
 * Every sample -- polled, pushed, read for a heartbeat, in MQTT and in stdout
 * mode -- goes through emit_sample, which offers it to the point's policy
 * (report.c) and publishes only what the policy lets through. `seq` is stamped
 * on publish, so a gap still means "published but lost", never "filtered". */

/* The policy's clock: monotonic nanoseconds. */
static int64_t mono_ns(void) { return (int64_t)llround(tdot_mono() * 1e9); }

/* Whether a point is delivered by push: only those are read on demand for their
 * heartbeat, a polled one's next scheduled read is its heartbeat. A link drop
 * clears `subscribed`, so during an outage the point is polled instead, as in
 * Rust the heartbeat read reports the dead source. */
static bool report_pushed(const tdot_point_t *pt) {
    return pt->subscribed && (pt->access & TDOT_ACCESS_READ);
}

/* The reporting state of a point, created on first use -- its origin, the
 * heartbeat's reference before anything is published, is then. NULL for the
 * passthrough policy, which publishes every reading exactly as before. */
static tdot_report_state_t *report_state(tdot_point_t *pt, int64_t now) {
    if (pt->report_state)
        return pt->report_state;
    if (tdot_report_is_passthrough(&pt->report))
        return NULL;
    pt->report_state = malloc(sizeof *pt->report_state);
    if (pt->report_state)
        tdot_report_init(pt->report_state, &pt->report, now);
    return pt->report_state;
}

/* Forget what the policy knows about a device's points, so the next reading
 * of each is published. */
static void reset_device_reports(tdot_device_t *dev) {
    int64_t now = mono_ns();
    for (size_t j = 0; j < dev->npoints; j++)
        if (dev->points[j].report_state)
            tdot_report_reset(dev->points[j].report_state, now);
    dev->report_next = 0; /* every state starts over: look at once */
}

static void reset_all_reports(rt_t *rt) {
    for (size_t i = 0; i < rt->cfg->ndevices; i++)
        reset_device_reports(&rt->cfg->devices[i]);
}

/* A measurement or a topic's units from the batcher: measurements as samples
 * are (QoS 0), units retained at QoS 1 as the other retained state. */
static void publish_measurement(void *ctx, const char *topic, const char *payload,
                                bool retain) {
    rt_t *rt = ctx;
    mosquitto_publish(rt->mosq, NULL, topic, (int)strlen(payload), payload, retain ? 1 : 0,
                      retain);
}

/* The batcher for the running configuration (contract §5.5), or NULL in
 * single output; `previous` hands over the units already published. */
static void rebuild_batcher(rt_t *rt) {
    tdot_batcher_t *previous = rt->batcher;
    rt->batcher = NULL;
    if (rt->output == TDOT_OUTPUT_MQTT && rt->cfg->output_group)
        rt->batcher = tdot_batcher_new(rt->cfg, mono_ns(), previous);
    else
        tdot_batcher_free(previous);
}

/* The end of a pass over a device or a drain: the measurements grouped by
 * time go out. */
static void end_of_pass(rt_t *rt) {
    if (rt->batcher)
        tdot_batcher_end_of_pass(rt->batcher, publish_measurement, rt);
}

/* Publish one reading with the time it was taken: as a sample, or in
 * grouped output into the point table, and a sample only for the points
 * flows read. */
static void publish_item(rt_t *rt, tdot_device_t *dev, tdot_point_t *pt,
                         const tdot_report_item_t *item) {
    bool measured = false;
    if (rt->batcher) {
        /* A good reading from a connected device vouches for it again after a
         * reconnect (connect_device); a poll pass also clears it when it ends
         * healthy, but a push-only device has no poll pass. */
        if (item->sample.quality == TDOT_Q_GOOD && dev->link == TDOT_LINK_CONNECTED)
            tdot_batcher_set_stale(rt->batcher, (size_t)(dev - rt->cfg->devices), false,
                                   mono_ns());
        tdot_routing_t r = tdot_batcher_offer(
            rt->batcher, (size_t)(dev - rt->cfg->devices), (size_t)(pt - dev->points), pt,
            &item->sample, item->ts_ms, mono_ns(), publish_measurement, rt);
        if (!r.sample)
            return;
        measured = r.measured;
    }
    pt->seq++;
    char *json = tdot_envelope_sample_at(rt->cfg, dev, pt, &item->sample, item->ts,
                                         item->ts_ms);
    if (!json)
        return;
    /* A reading that also went into the measurements: ot-measurement skips it. */
    size_t len = strlen(json);
    if (measured && len > 1 && json[len - 1] == '}') {
        char *grown = realloc(json, len + 18);
        if (grown) {
            json = grown;
            memcpy(json + len - 1, ",\"measured\":true}", 18);
        }
    }
    if (rt->output == TDOT_OUTPUT_STDOUT) {
        puts(json);
        fflush(stdout);
    } else {
        char topic[256];
        snprintf(topic, sizeof topic, "te/device/%s/ot/%s/sample/%s",
                 dev->name, rt->cfg->protocol, pt->id);
        mosquitto_publish(rt->mosq, NULL, topic, (int)strlen(json), json, 0,
                          false);
    }
    free(json);
}

/* `read_ms` is the completion time of the read call or the push delivery (Unix
 * milliseconds): the sample's time unless the protocol gave a source time
 * (contract §5). */
static void emit_sample(rt_t *rt, tdot_device_t *dev, tdot_point_t *pt,
                        const tdot_sample_t *s, double read_ms) {
    /* Stamped with when it was read: a reading the policy holds back is
     * published later with this time, not its publish time. */
    tdot_report_item_t item;
    item.sample = *s;
    /* The value map (§4.3), ahead of the reporting policy, so the policy, the
     * topic and every consumer see the mapped value. Applied to the copy: the
     * caller judges the link on the reading as the module returned it, since
     * a mapping failure is not a failed read. */
    tdot_sample_apply_map(pt, &item.sample);
    item.ts_ms = s->source_ts_ms > 0 ? s->source_ts_ms : read_ms;
    tdot_format_rfc3339_ms(item.ts_ms, item.ts, sizeof item.ts);
    int64_t now = mono_ns();
    tdot_report_state_t *st = report_state(pt, now);
    if (st) {
        tdot_report_obs_t obs;
        tdot_report_obs_of(&item.sample, &obs);
        bool publish_now;
        if (s->replayed && s->source_ts_ms <= 0 && !pt->warned_unstamped_replay) {
            pt->warned_unstamped_replay = true;
            logmsg("warn", "%s/%s: a replayed sample has no source time; it is reported as a live one",
                   dev->name, pt->id);
        }
        if (s->replayed && s->source_ts_ms > 0) {
            /* Replayed history: the policy's intervals run on source time
             * (§5.3), and a reading it releases goes out first. */
            tdot_report_item_t released;
            bool has_released = false;
            bool now_too = tdot_report_offer_replayed(st, &item, &obs, item.sample.quality,
                                                      (int64_t)(s->source_ts_ms * 1e6), now,
                                                      &released, &has_released);
            if (has_released) {
                publish_item(rt, dev, pt, &released);
                tdot_report_item_release(&released);
            }
            publish_now = now_too;
        } else {
            publish_now = tdot_report_offer(st, &item, &obs, item.sample.quality, now);
        }
        /* The offer may have held the reading, armed a debounce or started a
         * replay: the device's reporting pass must look no later than this
         * point's next due time. */
        tdot_report_lower_bound(&dev->report_next, st, report_pushed(pt));
        if (!publish_now)
            return;
    }
    publish_item(rt, dev, pt, &item);
}

/* Publish the device's current link status (retained), whether or not it
 * changed: also used to restore it on a broker that lost its retained messages. */
static void publish_link_status(rt_t *rt, tdot_device_t *dev) {
    const char *name = dev->link == TDOT_LINK_CONNECTED   ? "connected"
                       : dev->link == TDOT_LINK_DEGRADED  ? "degraded"
                                                          : "disconnected";
    char ts[40];
    tdot_now_rfc3339(ts, sizeof ts);
    char topic[256];
    snprintf(topic, sizeof topic, "te/device/%s/ot/%s/status/link", dev->name,
             rt->cfg->protocol);

    cJSON *obj = cJSON_CreateObject();
    cJSON_AddStringToObject(obj, "status", name);
    /* The device type (§3.1), so the registration flow can use it as the
     * thin-edge entity type without reading the connector config. */
    if (dev->type)
        cJSON_AddStringToObject(obj, "type", dev->type);
    /* Every point configured on the device, so a consumer keeping per-point
     * state (the parameter twin) can drop the ones a reload removed: a
     * write-only point never samples, so missing samples cannot tell it. */
    cJSON *points = cJSON_AddArrayToObject(obj, "points");
    for (size_t j = 0; points && j < dev->npoints; j++)
        cJSON_AddItemToArray(points, cJSON_CreateString(dev->points[j].id));
    /* The device's free-form meta (§3.1), verbatim, so a flow can read
     * per-device hints such as meta.registration.device_marker. */
    if (dev->meta_json) {
        cJSON *meta = cJSON_Parse(dev->meta_json);
        if (meta && cJSON_IsObject(meta))
            cJSON_AddItemToObject(obj, "meta", meta);
        else
            cJSON_Delete(meta);
    }
    cJSON_AddStringToObject(obj, "since", ts);
    if (dev->link != TDOT_LINK_CONNECTED && dev->link_reason[0])
        cJSON_AddStringToObject(obj, "reason", dev->link_reason);
    /* Optional device descriptor from the module (contract status schema
     * `info`); the registration flow forwards it into a twin fragment. */
    if (rt->conn->device_info) {
        char *info = rt->conn->device_info(rt->conn, dev);
        if (info) {
            cJSON *parsed = cJSON_Parse(info);
            if (parsed && cJSON_IsObject(parsed))
                cJSON_AddItemToObject(obj, "info", parsed);
            else
                cJSON_Delete(parsed);
            free(info);
        }
    }
    char *payload = cJSON_PrintUnformatted(obj);
    publish(rt, topic, payload, true);
    free(payload);
    cJSON_Delete(obj);
}

static void publish_link(rt_t *rt, tdot_device_t *dev, tdot_link_t status) {
    /* A device that is not connected leaves the samples of grouped output
     * (its slots are stale) until it is again. */
    tdot_batcher_set_stale(rt->batcher, (size_t)(dev - rt->cfg->devices),
                           status != TDOT_LINK_CONNECTED, mono_ns());
    if (dev->link == status)
        return;
    dev->link = status;
    logmsg("info", "device %s: link %s", dev->name,
           status == TDOT_LINK_CONNECTED  ? "connected"
           : status == TDOT_LINK_DEGRADED ? "degraded"
                                          : "disconnected");
    publish_link_status(rt, dev);
}

static void publish_health(rt_t *rt, const char *status) {
    char ts[40];
    tdot_now_rfc3339(ts, sizeof ts);
    char topic[256], payload[128];
    snprintf(topic, sizeof topic, "te/device/main/service/%s/status/health",
             rt->cfg->service_name);
    snprintf(payload, sizeof payload, "{\"status\":\"%s\",\"time\":\"%s\"}",
             status, ts);
    publish(rt, topic, payload, true);
}

/* Bring the device's pass lists and the loop's wait up to date after its
 * points' push state changed (schedule.h). */
static void reschedule(rt_t *rt, tdot_device_t *dev) {
    tdot_schedule_rebuild(dev);
    rt->tick_ms = tdot_schedule_tick_ms(rt->cfg);
}

/* Drop every push subscription flag, putting the device's points back on the
 * polling schedule. Called whenever the link goes down: the module's
 * subscription died with the transport, and subscribe_device() will re-arm on
 * the next successful connect. */
static void clear_subscriptions(rt_t *rt, tdot_device_t *dev) {
    for (size_t j = 0; j < dev->npoints; j++)
        dev->points[j].subscribed = false;
    reschedule(rt, dev);
}

/* Ask the module for push delivery on a freshly connected device. Failure is
 * not fatal: the points simply stay on the polling schedule, which is the
 * contract's own fallback (§4.2) and keeps a subscription-hostile server
 * working. */
static void arm_subscriptions(rt_t *rt, tdot_device_t *dev) {
    clear_subscriptions(rt, dev);
    if (!rt->conn->subscribe_device || !rt->conn->drain_subscriptions)
        return;
    char err[TDOT_ERR_MAX];
    if (rt->conn->subscribe_device(rt->conn, dev, err, sizeof err) != 0) {
        logmsg("warn",
               "device %s: push delivery unavailable (%s); polling every point",
               dev->name, err);
        clear_subscriptions(rt, dev);
        return;
    }
    reschedule(rt, dev);
    if (dev->npushed > 0)
        logmsg("info", "device %s: %zu point(s) delivered by subscription",
               dev->name, dev->npushed);
}

/* The next reconnect delay: doubling to the cap, as Rust's next_backoff. */
static double next_backoff(double s) {
    return s <= 0 ? BACKOFF_INITIAL_S : s * 2 > BACKOFF_MAX_S ? BACKOFF_MAX_S : s * 2;
}

/* Put the device on the reconnect schedule (contract §8.1): it is not polled
 * until reconnect_at, and stays `recovering` until a healthy read. A device
 * already recovering keeps the attempt its last reconnect scheduled, as Rust
 * keeps its ReconnectEntry, so failures between attempts do not delay it. */
static void schedule_reconnect(tdot_device_t *dev) {
    dev->reconnect_pending = true;
    if (dev->recovering)
        return;
    dev->recovering = true;
    dev->backoff_s = BACKOFF_INITIAL_S;
    dev->reconnect_at = tdot_mono() + dev->backoff_s;
}

/* The device's transport works again: a healthy read (or, for a push-only
 * device, a live subscription) publishes `connected` and ends the recovery,
 * resetting the backoff. */
static void link_healthy(rt_t *rt, tdot_device_t *dev) {
    dev->recovering = false;
    dev->backoff_s = 0;
    publish_link(rt, dev, TDOT_LINK_CONNECTED);
}

/* Connect a device. `initial` is the connect of a startup or a reload, which
 * publishes `connected` at once; a reconnect (§8.1) does not -- the transport
 * may connect while every read still fails, and only a healthy read publishes
 * `connected`, which is what keeps the link from flapping. A failed attempt
 * publishes `disconnected`: that status means a connect failed. */
static void connect_device(rt_t *rt, tdot_device_t *dev, bool initial) {
    char err[TDOT_REASON_MAX] = "";
    if (initial) {
        /* A new configuration starts the schedule afresh. */
        dev->recovering = false;
        dev->backoff_s = 0;
    }
    if (rt->conn->connect_device(rt->conn, dev, err, sizeof err) == 0) {
        dev->link_reason[0] = '\0';
        dev->reconnect_pending = false;
        dev->resubscribe_at = 0;
        /* What was published before the link dropped may be long stale. */
        reset_device_reports(dev);
        arm_subscriptions(rt, dev);
        if (initial || !dev->recovering) {
            link_healthy(rt, dev);
        } else {
            /* The next attempt, should the reads still fail. */
            dev->backoff_s = next_backoff(dev->backoff_s);
            dev->reconnect_at = tdot_mono() + dev->backoff_s;
        }
        /* What the slots of grouped output hold dates from before the link
         * dropped: the device stays stale (§5.5) until it delivers again, as
         * in Rust, which clears it on the first healthy read, not on connect.
         * Otherwise `by = "sample"` republishes the old values, newly stamped,
         * until the next poll. */
        tdot_batcher_set_stale(rt->batcher, (size_t)(dev - rt->cfg->devices), true,
                               mono_ns());
    } else {
        clear_subscriptions(rt, dev);
        logmsg("warn", "device %s: connect failed: %s", dev->name, err);
        snprintf(dev->link_reason, sizeof dev->link_reason, "%s", err);
        publish_link(rt, dev, TDOT_LINK_DISCONNECTED);
        dev->reconnect_pending = true;
        dev->recovering = true;
        dev->backoff_s = next_backoff(dev->backoff_s);
        dev->reconnect_at = tdot_mono() + dev->backoff_s;
        logmsg("info", "device %s: retrying in %.0fs", dev->name,
               dev->backoff_s);
    }
}

/* A read or a heartbeat failed at the transport, or a whole pass came back
 * bad (contract §8.1): a connected device goes `degraded` (one that is not
 * connected keeps its status), its transport is released, and it is not
 * polled again until it has been reconnected. */
static void link_lost(rt_t *rt, tdot_device_t *dev) {
    clear_subscriptions(rt, dev);
    rt->conn->disconnect_device(rt->conn, dev);
    if (dev->link == TDOT_LINK_CONNECTED)
        publish_link(rt, dev, TDOT_LINK_DEGRADED);
    else
        tdot_batcher_set_stale(rt->batcher, (size_t)(dev - rt->cfg->devices), true,
                               mono_ns());
    schedule_reconnect(dev);
    logmsg("info", "device %s: reconnecting in %.0fs", dev->name,
           dev->reconnect_at - tdot_mono() > 0 ? dev->reconnect_at - tdot_mono() : 0);
}

/* ---- command handling ----------------------------------------------------
 * Inbound: te/device/<dev>/ot/<protocol>/cmd/<verb>/<id>
 * payload {"status":"init","point":...,"value":...}
 * Result published retained on the same topic.
 */

static int json_to_value(const cJSON *jv, tdot_value_t *out) {
    memset(out, 0, sizeof *out);
    if (cJSON_IsBool(jv)) {
        out->kind = TDOT_VAL_BOOL;
        out->b = cJSON_IsTrue(jv);
    } else if (cJSON_IsNumber(jv)) {
        out->kind = TDOT_VAL_NUM;
        out->num = jv->valuedouble;
    } else if (cJSON_IsString(jv)) {
        out->kind = TDOT_VAL_STR;
        snprintf(out->str, sizeof out->str, "%s", jv->valuestring);
    } else {
        return -1;
    }
    return 0;
}

static bool is_management_verb(const char *verb);
static void handle_management(rt_t *rt, const char *topic, const char *verb,
                              const cJSON *req);
static void publish_status(rt_t *rt, const char *topic, const char *status,
                           const char *reason, const cJSON *req);
static char *augmented_capabilities(const char *json, const tdot_config_t *cfg);

/* A command transition (§6): retained, at QoS 1 like the Rust runtime, so a
 * result is not lost on its way to the broker. */
static void publish_retained(rt_t *rt, const char *topic, cJSON *obj) {
    char *payload = cJSON_PrintUnformatted(obj);
    mosquitto_publish(rt->mosq, NULL, topic, (int)strlen(payload), payload, 1,
                      true);
    free(payload);
}

/* Execute one point write; returns 0 on success, else fills `reason`. The
 * requested value is in engineering units; the connector gets the raw one.
 * A request with `raw` (hex) writes those bytes verbatim instead (contract
 * §6.2), whatever `value` says, when the module can write raw bytes. */
static int do_write(rt_t *rt, tdot_device_t *dev, const char *dev_name,
                    const char *point_id, const cJSON *jvalue, const cJSON *jraw,
                    char *reason, size_t reason_len) {
    tdot_point_t *pt = (dev && point_id) ? tdot_device_point(dev, point_id) : NULL;
    tdot_value_t value;
    if (!dev) {
        snprintf(reason, reason_len, "unknown device: %s", dev_name);
    } else if (!pt) {
        /* Rust's wording (ConnectorError::UnknownPoint). */
        snprintf(reason, reason_len, "unknown point %s on device %s",
                 point_id ? point_id : "(missing)", dev->name);
    } else if (!(pt->access & TDOT_ACCESS_WRITE)) {
        snprintf(reason, reason_len, "point %s is not writable", pt->id);
    } else if (cJSON_IsString(jraw) && (rt->conn->write_raw || !jvalue)) {
        /* A module without raw writes still takes `value` when the request
         * has one, as the Rust modules that ignore `raw` do (OPC UA). */
        return tdot_connector_write_raw(rt->conn, dev, pt, jraw->valuestring, reason,
                                        reason_len);
    } else if (json_to_value(jvalue, &value) != 0) {
        snprintf(reason, reason_len, "missing or invalid value");
    } else if (tdot_connector_write(rt->conn, dev, pt, &value, reason,
                                    reason_len) == 0) {
        return 0;
    }
    return -1;
}

/* Echo the request's `origin` (contract §6.4) into a transition published for
 * that command.
 *
 * The command topic is retained and holds exactly ONE message, so `executing`
 * and then the result overwrite the request that carried `origin`. A consumer
 * that starts (or restarts) afterwards replays only the terminal state --
 * carrying the correlation data forward is what lets it still tell which
 * parameter set an acknowledged write belongs to (§5.2), instead of guessing
 * the default one and retaining a fragment no definition matches. */
static void add_origin(cJSON *out, const cJSON *req) {
    /* Case-sensitive, like the Rust runtime's `json.get("origin")`: a request
     * carrying "Origin" must be ignored by both, not echoed by one. */
    const cJSON *origin = cJSON_GetObjectItemCaseSensitive(req, "origin");
    if (origin)
        cJSON_AddItemToObject(out, "origin", cJSON_Duplicate(origin, 1));
}

/* `write`: {"status":"init","point":...,"value":...} -> executing -> successful|failed */
static void handle_write(rt_t *rt, const char *topic, const char *dev_name,
                         tdot_device_t *dev, const cJSON *req) {
    wait_idle(rt); /* a device is never read and written at once (§5.6) */
    const cJSON *jpoint = cJSON_GetObjectItem(req, "point");
    const char *point_id = cJSON_IsString(jpoint) ? jpoint->valuestring : NULL;
    const cJSON *jv = cJSON_GetObjectItem(req, "value");
    const cJSON *jraw = cJSON_GetObjectItem(req, "raw");

    cJSON *exec = cJSON_CreateObject();
    cJSON_AddStringToObject(exec, "status", "executing");
    if (point_id)
        cJSON_AddStringToObject(exec, "point", point_id);
    add_origin(exec, req);
    publish_retained(rt, topic, exec);
    cJSON_Delete(exec);

    char reason[TDOT_ERR_MAX] = "";
    bool ok = do_write(rt, dev, dev_name, point_id, jv, jraw, reason, sizeof reason) == 0;

    cJSON *res = cJSON_CreateObject();
    cJSON_AddStringToObject(res, "status", ok ? "successful" : "failed");
    if (point_id)
        cJSON_AddStringToObject(res, "point", point_id);
    if (ok) {
        if (jv)
            cJSON_AddItemToObject(res, "value", cJSON_Duplicate(jv, 1));
        if (cJSON_IsString(jraw)) /* echoed as the Rust runtime does */
            cJSON_AddStringToObject(res, "raw", jraw->valuestring);
        logmsg("info", "cmd write %s/%s: ok", dev_name,
               point_id ? point_id : "?");
    } else {
        cJSON_AddStringToObject(res, "reason", reason);
        logmsg("warn", "cmd write %s/%s: %s", dev_name,
               point_id ? point_id : "?", reason);
    }
    add_origin(res, req);
    publish_retained(rt, topic, res);
    cJSON_Delete(res);
}

/* `call-method` (contract §6): {"status":"init","point":...,"arguments":[...]}
 * -> executing -> successful {"point","outputs":[...]} | failed. Mirrors
 * handle_write; the method is called once and never retried. Not routed through
 * tdot_connector_write: arguments are positional method inputs, not point
 * values, so no transform or map applies. */
static void handle_call_method(rt_t *rt, const char *topic, const char *dev_name,
                               tdot_device_t *dev, const cJSON *req) {
    wait_idle(rt); /* a device is never read and written at once (§5.6) */
    const cJSON *jpoint = cJSON_GetObjectItem(req, "point");
    const char *point_id = cJSON_IsString(jpoint) ? jpoint->valuestring : NULL;
    const cJSON *args = cJSON_GetObjectItem(req, "arguments");

    cJSON *exec = cJSON_CreateObject();
    cJSON_AddStringToObject(exec, "status", "executing");
    if (point_id)
        cJSON_AddStringToObject(exec, "point", point_id);
    add_origin(exec, req);
    publish_retained(rt, topic, exec);
    cJSON_Delete(exec);

    tdot_point_t *pt = point_id ? tdot_device_point(dev, point_id) : NULL;
    cJSON *empty = NULL;
    cJSON *outputs = NULL;
    /* Room for a namespace translation reason plus an OPC UA status name. */
    char reason[512] = "";
    if (!pt) {
        snprintf(reason, sizeof reason, "unknown point %s on device %s",
                 point_id ? point_id : "(missing)", dev->name);
    } else if (!(pt->access & TDOT_ACCESS_CALL)) {
        snprintf(reason, sizeof reason, "point %s is not a method", pt->id);
    } else if (args && !cJSON_IsArray(args)) {
        snprintf(reason, sizeof reason, "arguments must be an array");
    } else if (!rt->conn->call_method) {
        snprintf(reason, sizeof reason, "unsupported verb: call-method");
    } else {
        if (!args)
            args = empty = cJSON_CreateArray();
        if (rt->conn->call_method(rt->conn, dev, pt, args, &outputs, reason,
                                  sizeof reason) != 0) {
            cJSON_Delete(outputs);
            outputs = NULL;
            if (!reason[0])
                snprintf(reason, sizeof reason, "call failed");
        } else if (!outputs) {
            outputs = cJSON_CreateArray();
        }
    }
    cJSON_Delete(empty);
    bool ok = outputs != NULL;

    cJSON *res = cJSON_CreateObject();
    cJSON_AddStringToObject(res, "status", ok ? "successful" : "failed");
    if (point_id)
        cJSON_AddStringToObject(res, "point", point_id);
    if (ok) {
        cJSON_AddItemToObject(res, "outputs", outputs);
        logmsg("info", "cmd call-method %s/%s: ok", dev_name, point_id);
    } else {
        cJSON_AddStringToObject(res, "reason", reason);
        logmsg("warn", "cmd call-method %s/%s: %s", dev_name,
               point_id ? point_id : "?", reason);
    }
    add_origin(res, req);
    publish_retained(rt, topic, res);
    cJSON_Delete(res);
}

/* `write-batch` (contract §6.4): {"status":"init","writes":[{point,value},...]}.
 * Writes run sequentially in request order and stop at the first failure; the
 * terminal message lists one result per attempted write. Implemented once
 * here on top of the connector's write_point, like the Rust SDK runtime.
 *
 * Every entry is checked before anything is written, as the Rust runtime's
 * parse_batch_writes does, with its wording: an entry without a `point`, or
 * with neither `value` nor `raw`, refuses the whole batch with no write and
 * no `executing`. Otherwise a malformed later entry would fail only after
 * the earlier ones had changed the device. */
static void handle_write_batch(rt_t *rt, const char *topic,
                               const char *dev_name, tdot_device_t *dev,
                               const cJSON *req) {
    wait_idle(rt); /* a device is never read and written at once (§5.6) */
    const cJSON *writes = cJSON_GetObjectItem(req, "writes");
    cJSON *results = cJSON_CreateArray();
    char reason[TDOT_ERR_MAX] = "";
    bool failed = false;

    if (!cJSON_IsArray(writes)) {
        snprintf(reason, sizeof reason,
                 "write-batch request needs a `writes` array");
        failed = true;
    } else if (cJSON_GetArraySize(writes) == 0) {
        snprintf(reason, sizeof reason, "write-batch request has no writes");
        failed = true;
    } else {
        int i = 0;
        const cJSON *w;
        cJSON_ArrayForEach(w, writes) {
            const cJSON *jp = cJSON_GetObjectItem(w, "point");
            const cJSON *jv = cJSON_GetObjectItem(w, "value");
            const cJSON *jr = cJSON_GetObjectItem(w, "raw");
            if (!cJSON_IsString(jp) || jp->valuestring[0] == '\0') {
                snprintf(reason, sizeof reason, "writes[%d] has no `point`", i);
                failed = true;
                break;
            }
            if ((!jv || cJSON_IsNull(jv)) && !cJSON_IsString(jr)) {
                snprintf(reason, sizeof reason,
                         "writes[%d] (%s) has neither `value` nor `raw`", i,
                         jp->valuestring);
                failed = true;
                break;
            }
            i++;
        }
        if (failed)
            logmsg("warn", "write-batch %s refused: %s", dev_name, reason);
    }

    if (!failed) {
        cJSON *exec = cJSON_CreateObject();
        cJSON_AddStringToObject(exec, "status", "executing");
        add_origin(exec, req);
        cJSON *points = cJSON_AddArrayToObject(exec, "points");
        const cJSON *w;
        cJSON_ArrayForEach(w, writes) {
            const cJSON *jp = cJSON_GetObjectItem(w, "point");
            cJSON_AddItemToArray(points, cJSON_CreateString(
                                             cJSON_IsString(jp) ? jp->valuestring
                                                                : ""));
        }
        publish_retained(rt, topic, exec);
        cJSON_Delete(exec);

        cJSON_ArrayForEach(w, writes) {
            const cJSON *jp = cJSON_GetObjectItem(w, "point");
            const char *point_id = cJSON_IsString(jp) ? jp->valuestring : NULL;
            const cJSON *jv = cJSON_GetObjectItem(w, "value");
            const cJSON *jraw = cJSON_GetObjectItem(w, "raw");
            char why[TDOT_ERR_MAX] = "";
            cJSON *r = cJSON_CreateObject();
            cJSON_AddStringToObject(r, "point", point_id ? point_id : "");
            if (do_write(rt, dev, dev_name, point_id, jv, jraw, why, sizeof why) == 0) {
                cJSON_AddStringToObject(r, "status", "successful");
                if (jv)
                    cJSON_AddItemToObject(r, "value", cJSON_Duplicate(jv, 1));
                if (cJSON_IsString(jraw))
                    cJSON_AddStringToObject(r, "raw", jraw->valuestring);
                cJSON_AddItemToArray(results, r);
            } else {
                snprintf(reason, sizeof reason, "write to %s failed: %s",
                         point_id ? point_id : "(missing)", why);
                cJSON_AddStringToObject(r, "status", "failed");
                cJSON_AddStringToObject(r, "reason", reason);
                cJSON_AddItemToArray(results, r);
                failed = true;
                break;
            }
        }
    }

    cJSON *res = cJSON_CreateObject();
    cJSON_AddStringToObject(res, "status", failed ? "failed" : "successful");
    if (failed)
        cJSON_AddStringToObject(res, "reason", reason);
    cJSON_AddItemToObject(res, "results", results);
    add_origin(res, req);
    logmsg(failed ? "warn" : "info", "cmd write-batch %s: %s", dev_name,
           failed ? reason : "ok");
    publish_retained(rt, topic, res);
    cJSON_Delete(res);
}

static void on_message(struct mosquitto *mosq, void *ud,
                       const struct mosquitto_message *msg) {
    (void)mosq;
    rt_t *rt = ud;
    if (!msg->payload || msg->payloadlen == 0)
        return;

    /* Parse topic segments. One more than a command topic has, so a longer
     * topic is told apart from a valid one instead of being truncated into it. */
    char topic[256];
    snprintf(topic, sizeof topic, "%s", msg->topic);
    char *seg[10] = {0};
    int nseg = 0;
    /* strtok_r, never strtok: every connector of the process runs this on its
     * own thread, and all of them receive the same command at once (see
     * below). strtok's one hidden cursor is shared by those threads, so they
     * cut each other's topics short and the command is dropped unanswered. */
    char *save = NULL;
    for (char *p = strtok_r(topic, "/", &save); p && nseg < 10;
         p = strtok_r(NULL, "/", &save))
        seg[nseg++] = p;

    /* Every instance of the protocol on the broker receives every device
     * command, so each message is routed here (mirrors `route_command` in the
     * Rust runtime):
     *   te/device/<dev>/ot/<proto>/cmd/<verb>/<id>        a device THIS config
     *                                                     defines, else ignored
     *   te/device/main/service/<svc>/ot/cmd/<verb>/<id>   this service's own
     *                                                     management commands
     * A command for a device this instance does not own is left unanswered:
     * another instance (or process) may own it, and an "unknown device" failure
     * from here would race that owner's real result. */
    const char *dev_name = NULL, *verb = NULL;
    bool service_cmd = false;
    if (nseg == 8 && !strcmp(seg[0], "te") && !strcmp(seg[1], "device") &&
        !strcmp(seg[3], "ot") && !strcmp(seg[4], rt->cfg->protocol) &&
        !strcmp(seg[5], "cmd")) {
        dev_name = seg[2];
        verb = seg[6];
    } else if (nseg == 9 && !strcmp(seg[0], "te") && !strcmp(seg[1], "device") &&
               !strcmp(seg[2], "main") && !strcmp(seg[3], "service") &&
               !strcmp(seg[4], rt->cfg->service_name) && !strcmp(seg[5], "ot") &&
               !strcmp(seg[6], "cmd")) {
        verb = seg[7];
        service_cmd = true;
    } else {
        return;
    }
    tdot_device_t *dev = dev_name ? tdot_config_device(rt->cfg, dev_name) : NULL;
    if (!service_cmd && !dev)
        return;

    cJSON *req = cJSON_ParseWithLength(msg->payload, (size_t)msg->payloadlen);
    if (!req)
        return;
    const cJSON *status = cJSON_GetObjectItem(req, "status");
    if (!cJSON_IsString(status) || strcmp(status->valuestring, "init") != 0) {
        cJSON_Delete(req); /* our own result echo, or already-processed */
        return;
    }

    if (service_cmd || is_management_verb(verb)) {
        if (service_cmd && is_management_verb(verb)) {
            handle_management(rt, msg->topic, verb, req);
        } else {
            /* A verb on the wrong kind of topic. Refused rather than ignored:
             * the topic already names this instance as the only addressee. */
            char reason[TDOT_ERR_MAX];
            if (service_cmd)
                snprintf(reason, sizeof reason,
                         "'%s' is not a service command: only set-config, "
                         "define-device and remove-device are; device commands "
                         "go to te/device/<device>/ot/%s/cmd/%s/<id>",
                         verb, rt->cfg->protocol, verb);
            else
                snprintf(reason, sizeof reason,
                         "management verb '%s' is addressed to the connector "
                         "service: te/device/main/service/%s/ot/cmd/%s/<id>",
                         verb, rt->cfg->service_name, verb);
            publish_status(rt, msg->topic, "failed", reason, req);
            logmsg("warn", "cmd %s: %s", verb, reason);
        }
        cJSON_Delete(req);
        return;
    }

    if (strcmp(verb, "write") == 0 || strcmp(verb, "write-coil") == 0) {
        /* write-coil is c8y_SetCoil's alias for write (see the Rust module) */
        handle_write(rt, msg->topic, dev_name, dev, req);
        /* Whatever the outcome (§5.3): a write the device rejects or clamps
         * reads back unchanged, and on_change would withhold that reading
         * while the parameter twin already shows the written value. */
        reset_device_reports(dev);
    } else if (strcmp(verb, "write-batch") == 0) {
        handle_write_batch(rt, msg->topic, dev_name, dev, req);
        reset_device_reports(dev);
    } else if (strcmp(verb, "call-method") == 0) {
        handle_call_method(rt, msg->topic, dev_name, dev, req);
        /* A method may change any value of the device, as a write does. */
        reset_device_reports(dev);
    } else if (is_management_verb(verb)) {
        handle_management(rt, msg->topic, verb, req);
    } else {
        cJSON *res = cJSON_CreateObject();
        cJSON_AddStringToObject(res, "status", "failed");
        char reason[TDOT_ERR_MAX];
        snprintf(reason, sizeof reason, "unsupported verb: %s", verb);
        cJSON_AddStringToObject(res, "reason", reason);
        /* The origin echo applies to this refusal too: the requester's
         * correlation data must come back even when the verb was not
         * recognised, so a consumer can still tell which request failed. */
        add_origin(res, req);
        logmsg("warn", "cmd %s %s: unsupported verb", verb, dev_name);
        publish_retained(rt, msg->topic, res);
        cJSON_Delete(res);
    }
    cJSON_Delete(req);
}

/* ---- capability augmentation ---------------------------------------------
 * Like the Rust SDK runtime, the verbs implemented here (management + batch)
 * are added to every module's descriptor at publish time. */
static void add_unique(cJSON *arr, const char *item) {
    const cJSON *x;
    cJSON_ArrayForEach(x, arr) {
        if (cJSON_IsString(x) && strcmp(x->valuestring, item) == 0)
            return;
    }
    cJSON_AddItemToArray(arr, cJSON_CreateString(item));
}

/* `point_labels` of the capability descriptor (contract §7): every configured
 * point that declares a `name` or a `description`, so a consumer can show
 * something friendlier than the point id.
 *
 * Points with neither are omitted -- their id IS their label -- so a
 * configuration using none of this adds nothing to the descriptor. Published
 * once, retained, rather than echoed in every sample: the labels are static and
 * a sample is a time series. Mirrors descriptor.rs `point_labels`. */
static void add_point_labels(cJSON *caps, const tdot_config_t *cfg) {
    cJSON *labels = NULL;
    for (size_t i = 0; i < cfg->ndevices; i++) {
        const tdot_device_t *dev = &cfg->devices[i];
        for (size_t j = 0; j < dev->npoints; j++) {
            const tdot_point_t *pt = &dev->points[j];
            if (!pt->name && !pt->description)
                continue;
            if (!labels)
                labels = cJSON_AddArrayToObject(caps, "point_labels");
            cJSON *entry = cJSON_CreateObject();
            cJSON_AddStringToObject(entry, "device", dev->name);
            cJSON_AddStringToObject(entry, "point", pt->id);
            if (pt->name)
                cJSON_AddStringToObject(entry, "name", pt->name);
            if (pt->description)
                cJSON_AddStringToObject(entry, "description", pt->description);
            cJSON_AddItemToArray(labels, entry);
        }
    }
}

/* `methods` of the capability descriptor (contract §7): every configured
 * `call_method` point, with its `name` / `description` when it declares them and
 * its `address` exactly as configured, so a consumer learns which methods a
 * device has, their arguments and the node each one calls -- methods never
 * sample, so nothing else announces them. A configuration without methods adds
 * nothing. Mirrors descriptor.rs `methods`. */
static void add_methods(cJSON *caps, const tdot_config_t *cfg) {
    cJSON *methods = NULL;
    for (size_t i = 0; i < cfg->ndevices; i++) {
        const tdot_device_t *dev = &cfg->devices[i];
        for (size_t j = 0; j < dev->npoints; j++) {
            const tdot_point_t *pt = &dev->points[j];
            if (!(pt->access & TDOT_ACCESS_CALL))
                continue;
            if (!methods)
                methods = cJSON_AddArrayToObject(caps, "methods");
            cJSON *entry = cJSON_CreateObject();
            cJSON_AddStringToObject(entry, "device", dev->name);
            cJSON_AddStringToObject(entry, "point", pt->id);
            if (pt->name)
                cJSON_AddStringToObject(entry, "name", pt->name);
            if (pt->description)
                cJSON_AddStringToObject(entry, "description", pt->description);
            cJSON_AddItemToObject(entry, "address", tdot_point_address_json(pt));
            cJSON_AddItemToArray(methods, entry);
        }
    }
}

/* `parameter_keys` of the capability descriptor (contract §7): every configured
 * point that names its own key inside its parameter sets (`meta.parameter.key`),
 * with the `set` / `group` that name those sets, exactly as configured -- and
 * every point that is a literal parameter (`meta.parameter.fragment`), with its
 * fragment as configured.
 *
 * A consumer (the ot-parameter-state flow) learns from it which point a key
 * belongs to before the point samples -- right after a restart (samples are not
 * retained), and at all for a write-only point, which never samples. Points
 * without a key are omitted: their key is their id. Mirrors descriptor.rs
 * `parameter_keys`. */
static void add_parameter_keys(cJSON *caps, const tdot_config_t *cfg) {
    cJSON *keys = NULL;
    for (size_t i = 0; i < cfg->ndevices; i++) {
        const tdot_device_t *dev = &cfg->devices[i];
        for (size_t j = 0; j < dev->npoints; j++) {
            const tdot_point_t *pt = &dev->points[j];
            cJSON *meta = pt->meta_json ? cJSON_Parse(pt->meta_json) : NULL;
            const cJSON *param =
                meta ? cJSON_GetObjectItemCaseSensitive(meta, "parameter") : NULL;
            const cJSON *key = cJSON_IsObject(param)
                                   ? cJSON_GetObjectItemCaseSensitive(param, "key")
                                   : NULL;
            const cJSON *fragment =
                cJSON_IsObject(param)
                    ? cJSON_GetObjectItemCaseSensitive(param, "fragment")
                    : NULL;
            /* A literal parameter is its fragment: that is all the flow needs,
             * and it is in no set, so nothing else is listed. */
            if (fragment) {
                if (!keys)
                    keys = cJSON_AddArrayToObject(caps, "parameter_keys");
                cJSON *entry = cJSON_CreateObject();
                cJSON_AddStringToObject(entry, "device", dev->name);
                cJSON_AddStringToObject(entry, "point", pt->id);
                cJSON_AddItemToObject(entry, "fragment", cJSON_Duplicate(fragment, 1));
                cJSON_AddItemToArray(keys, entry);
            } else if (cJSON_IsString(key)) {
                if (!keys)
                    keys = cJSON_AddArrayToObject(caps, "parameter_keys");
                cJSON *entry = cJSON_CreateObject();
                cJSON_AddStringToObject(entry, "device", dev->name);
                cJSON_AddStringToObject(entry, "point", pt->id);
                cJSON_AddStringToObject(entry, "key", key->valuestring);
                static const char *naming[] = {"set", "group"};
                for (size_t k = 0; k < sizeof naming / sizeof *naming; k++) {
                    const cJSON *v = cJSON_GetObjectItemCaseSensitive(param, naming[k]);
                    if (v)
                        cJSON_AddItemToObject(entry, naming[k], cJSON_Duplicate(v, 1));
                }
                cJSON_AddItemToArray(keys, entry);
            }
            cJSON_Delete(meta);
        }
    }
}

static char *augmented_capabilities(const char *json, const tdot_config_t *cfg) {
    cJSON *caps = cJSON_Parse(json);
    if (!caps)
        return NULL;
    cJSON *verbs = cJSON_GetObjectItem(caps, "command_verbs");
    if (!cJSON_IsArray(verbs))
        verbs = cJSON_AddArrayToObject(caps, "command_verbs");
    bool has_write = false;
    const cJSON *v;
    cJSON_ArrayForEach(v, verbs) {
        if (cJSON_IsString(v) && strcmp(v->valuestring, "write") == 0)
            has_write = true;
    }
    if (has_write)
        add_unique(verbs, "write-batch");
    add_unique(verbs, "set-config");
    add_unique(verbs, "define-device");
    add_unique(verbs, "remove-device");
    cJSON *features = cJSON_GetObjectItem(caps, "features");
    if (!cJSON_IsArray(features))
        features = cJSON_AddArrayToObject(caps, "features");
    add_unique(features, "management");
    add_point_labels(caps, cfg);
    add_parameter_keys(caps, cfg);
    add_methods(caps, cfg);
    /* `reports` (§7): the declared reporting policies, so a consumer knows
     * which points are filtered and how often a quiet one still reports. */
    cJSON *reports = tdot_config_reports(cfg);
    if (reports)
        cJSON_AddItemToObject(caps, "reports", reports);
    /* `outputs` (§7): each device's output and grouping policy (§5.5). */
    cJSON *outputs = tdot_config_outputs(cfg);
    if (outputs)
        cJSON_AddItemToObject(caps, "outputs", outputs);
    char *out = cJSON_PrintUnformatted(caps);
    cJSON_Delete(caps);
    return out;
}

/* Order every object's members by key, recursively (bytewise, as a Rust
 * BTreeMap orders String keys). The Rust runtime prints the descriptor from
 * a serde_json::Value, whose objects are sorted maps, so this makes the two
 * builds publish the same bytes -- which matters to a consumer that compares
 * or hashes the retained message. Arrays keep their order. */
static int key_cmp(const void *a, const void *b) {
    const cJSON *x = *(const cJSON *const *)a, *y = *(const cJSON *const *)b;
    return strcmp(x->string, y->string);
}

static void sort_keys(cJSON *node) {
    if (!node)
        return;
    for (cJSON *c = node->child; c; c = c->next)
        sort_keys(c);
    if (!cJSON_IsObject(node) || !node->child)
        return;
    size_t n = 0;
    for (cJSON *c = node->child; c; c = c->next)
        n++;
    cJSON **items = malloc(n * sizeof *items);
    if (!items)
        return; /* unsorted is still valid JSON */
    n = 0;
    for (cJSON *c = node->child; c; c = c->next)
        items[n++] = c;
    qsort(items, n, sizeof *items, key_cmp);
    for (size_t i = 0; i < n; i++) {
        items[i]->prev = i ? items[i - 1] : items[n - 1]; /* cJSON: head->prev is the tail */
        items[i]->next = i + 1 < n ? items[i + 1] : NULL;
    }
    node->child = items[0];
    free(items);
}

/* Publish the retained capability descriptor (contract §7).
 *
 * Called at startup AND after a management command: its `point_labels` come
 * from the CONFIGURATION, unlike everything else in it, and set-config /
 * define-device / remove-device change the configuration. Left unpublished,
 * the retained message would keep describing the configuration as it was at
 * startup -- labels for points that are gone, none for a device just defined. */
static void publish_capabilities(rt_t *rt) {
    if (!rt->mosq || !rt->conn->capabilities_json)
        return;
    char cap_topic[256];
    snprintf(cap_topic, sizeof cap_topic,
             "te/device/main/service/%s/ot/capabilities", rt->cfg->service_name);
    char *caps = augmented_capabilities(rt->conn->capabilities_json, rt->cfg);
    /* Concurrent reads (§5.6): each endpoint with its devices and its budget. */
    cJSON *doc = cJSON_Parse(caps ? caps : rt->conn->capabilities_json);
    tdot_budgets_t *b = tdot_budgets_new(rt->cfg, conn_endpoint, rt->conn);
    if (doc && b) {
        cJSON_AddItemToObject(doc, "endpoints", tdot_budgets_describe(b));
        sort_keys(doc);
        char *with = cJSON_PrintUnformatted(doc);
        if (with) {
            free(caps);
            caps = with;
        }
    }
    tdot_budgets_free(b);
    cJSON_Delete(doc);
    publish(rt, cap_topic, caps ? caps : rt->conn->capabilities_json, true);
    free(caps);
}

/* ---- MQTT session ----------------------------------------------------------
 * The client uses a clean session, so a broker that drops the connection
 * forgets the command subscriptions, and one restarted without persistence
 * forgets every retained message too. Both have to be restored on reconnect:
 * without that, a connector that lost the broker kept polling its devices but
 * never received another command (a cloud parameter update stayed pending for
 * good) and its service health stayed "down". */

static void subscribe_commands(rt_t *rt) {
    /* Device commands for the whole protocol (on_message keeps the ones for
     * devices this config defines), and management commands for this service
     * (contract §6.3, §6.5). */
    char topic[256];
    snprintf(topic, sizeof topic, "te/device/+/ot/%s/cmd/+/+",
             rt->cfg->protocol);
    /* QoS 1, as the Rust runtime subscribes: a command is not dropped on
     * its way from the broker. */
    mosquitto_subscribe(rt->mosq, NULL, topic, 1);
    snprintf(topic, sizeof topic, "te/device/main/service/%s/ot/cmd/+/+",
             rt->cfg->service_name);
    mosquitto_subscribe(rt->mosq, NULL, topic, 1);
}

/* The last will: health "down" (contract §8), retained at QoS 1, with the
 * `time` every health message carries. The broker publishes it only after the
 * connection is lost, so the time is when this session started, as in the
 * Rust runtime -- the best the connector can know in advance. */
static int set_last_will(struct mosquitto *mosq, const char *service_name) {
    char topic[256], ts[40], payload[96];
    snprintf(topic, sizeof topic, "te/device/main/service/%s/status/health",
             service_name);
    tdot_now_rfc3339(ts, sizeof ts);
    snprintf(payload, sizeof payload, "{\"status\":\"down\",\"time\":\"%s\"}", ts);
    return mosquitto_will_set(mosq, topic, (int)strlen(payload), payload, 1, true);
}

static void on_connect(struct mosquitto *mosq, void *ud, int rc) {
    (void)mosq;
    rt_t *rt = ud;
    if (rc != 0)
        return;
    rt->mqtt_up = true;
    /* The first session is set up by run_connector right after connecting,
     * so commands do not wait for every device's initial connect. */
    if (!rt->mqtt_resume)
        return;
    rt->mqtt_resume = false;
    logmsg("info", "reconnected to MQTT broker %s:%d", rt->cfg->mqtt_host,
           rt->cfg->mqtt_port);
    subscribe_commands(rt);
    publish_health(rt, "up");
    publish_capabilities(rt);
    /* A reading published while the broker was away is lost (mosquitto_publish
     * fails silently), and the policy would otherwise keep withholding the
     * value it believes was delivered (§5.3). */
    reset_all_reports(rt);
    for (size_t i = 0; i < rt->cfg->ndevices; i++)
        if (rt->cfg->devices[i].link != TDOT_LINK_UNKNOWN)
            publish_link_status(rt, &rt->cfg->devices[i]);
}

/* Drive the MQTT client for one tick, reconnecting while the broker is gone. */
static void mqtt_service(rt_t *rt) {
    int rc = mosquitto_loop(rt->mosq, rt->wait_ms, 1);
    if (rc == MOSQ_ERR_SUCCESS)
        return;
    if (rt->mqtt_up) {
        rt->mqtt_up = false;
        logmsg("warn", "lost connection to MQTT broker %s:%d (%s); reconnecting",
               rt->cfg->mqtt_host, rt->cfg->mqtt_port, mosquitto_strerror(rc));
    }
    double now = tdot_mono();
    if (now >= rt->mqtt_retry_at) {
        rt->mqtt_retry_at = now + MQTT_RETRY_S;
        rt->mqtt_resume = true;
        /* Asynchronous, so an unreachable broker address cannot hold the poll
         * loop for the OS TCP timeout: the following loops finish the
         * handshake and on_connect restores the session. */
        mosquitto_reconnect_async(rt->mosq);
    }
    /* Without a connection mosquitto_loop returns at once instead of waiting
     * out its timeout, so sleep the tick here: otherwise the poll loop spins a
     * core for as long as the broker is away. */
    struct timespec ts = {.tv_sec = 0, .tv_nsec = rt->tick_ms * 1000000L};
    nanosleep(&ts, NULL);
}

/* ---- TOML emitter (cJSON document -> TOML text) ---------------------------
 * The management verbs patch the configuration as JSON and write it back as
 * TOML. Layout: top-level objects become [sections] (nested objects become
 * [dotted.sections]); arrays of objects become [[array]] entries whose nested
 * objects are inline tables and whose nested arrays of objects become
 * [[array.sub]] entries — i.e. the layout of the shipped config files
 * ([connector], [connection.serial], [[device]] with inline protocol_address,
 * [[device.point]] with inline address/transform/meta). Comments are not
 * preserved (tomlc99 is read-only), unlike the Rust runtime's toml_edit.
 */
typedef struct {
    char *buf;
    size_t len, cap;
} sb_t;

static void sb_put(sb_t *sb, const char *s) {
    size_t n = strlen(s);
    if (sb->len + n + 1 > sb->cap) {
        size_t cap = sb->cap ? sb->cap * 2 : 1024;
        while (cap < sb->len + n + 1)
            cap *= 2;
        sb->buf = realloc(sb->buf, cap);
        sb->cap = cap;
    }
    memcpy(sb->buf + sb->len, s, n + 1);
    sb->len += n;
}

static void sb_putf(sb_t *sb, const char *fmt, ...) {
    char tmp[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(tmp, sizeof tmp, fmt, ap);
    va_end(ap);
    sb_put(sb, tmp);
}

static bool bare_key(const char *k) {
    if (!*k)
        return false;
    for (const char *p = k; *p; p++) {
        if (!((*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z') ||
              (*p >= '0' && *p <= '9') || *p == '_' || *p == '-'))
            return false;
    }
    return true;
}

static void emit_string(sb_t *sb, const char *str) {
    sb_put(sb, "\"");
    for (const char *p = str; *p; p++) {
        switch (*p) {
        case '"': sb_put(sb, "\\\""); break;
        case '\\': sb_put(sb, "\\\\"); break;
        case '\n': sb_put(sb, "\\n"); break;
        case '\r': sb_put(sb, "\\r"); break;
        case '\t': sb_put(sb, "\\t"); break;
        default:
            if ((unsigned char)*p < 0x20)
                sb_putf(sb, "\\u%04x", (unsigned)(unsigned char)*p);
            else {
                char c[2] = {*p, 0};
                sb_put(sb, c);
            }
        }
    }
    sb_put(sb, "\"");
}

static void emit_key(sb_t *sb, const char *k) {
    if (bare_key(k))
        sb_put(sb, k);
    else
        emit_string(sb, k);
}

static bool is_object_array(const cJSON *v) {
    if (!cJSON_IsArray(v) || cJSON_GetArraySize(v) == 0)
        return false;
    const cJSON *x;
    cJSON_ArrayForEach(x, v) {
        if (!cJSON_IsObject(x))
            return false;
    }
    return true;
}

static void emit_inline(sb_t *sb, const cJSON *v) {
    if (cJSON_IsString(v)) {
        emit_string(sb, v->valuestring);
    } else if (cJSON_IsBool(v)) {
        sb_put(sb, cJSON_IsTrue(v) ? "true" : "false");
    } else if (cJSON_IsNumber(v)) {
        double d = v->valuedouble;
        if (d == (double)(long long)d && d < 9.2e18 && d > -9.2e18)
            sb_putf(sb, "%lld", (long long)d);
        else
            sb_putf(sb, "%.17g", d);
    } else if (cJSON_IsArray(v)) {
        sb_put(sb, "[");
        const cJSON *x;
        bool first = true;
        cJSON_ArrayForEach(x, v) {
            if (!first)
                sb_put(sb, ", ");
            first = false;
            emit_inline(sb, x);
        }
        sb_put(sb, "]");
    } else if (cJSON_IsObject(v)) {
        sb_put(sb, "{ ");
        const cJSON *x;
        bool first = true;
        cJSON_ArrayForEach(x, v) {
            if (cJSON_IsNull(x))
                continue;
            if (!first)
                sb_put(sb, ", ");
            first = false;
            emit_key(sb, x->string);
            sb_put(sb, " = ");
            emit_inline(sb, x);
        }
        sb_put(sb, " }");
    } else {
        sb_put(sb, "\"\""); /* null: should have been skipped */
    }
}

static void emit_table(sb_t *sb, const cJSON *obj, const char *path,
                       bool in_array_item);

/* Scalars and inline values first, then the deferred sub-tables. */
static void emit_table_body(sb_t *sb, const cJSON *obj, const char *path,
                            bool in_array_item) {
    const cJSON *x;
    cJSON_ArrayForEach(x, obj) {
        if (cJSON_IsNull(x))
            continue;
        bool deferred = is_object_array(x) || (cJSON_IsObject(x) && !in_array_item);
        if (deferred)
            continue;
        emit_key(sb, x->string);
        sb_put(sb, " = ");
        emit_inline(sb, x);
        sb_put(sb, "\n");
    }
    cJSON_ArrayForEach(x, obj) {
        if (cJSON_IsNull(x))
            continue;
        char sub[512];
        if (*path)
            snprintf(sub, sizeof sub, "%s.%s", path, x->string);
        else
            snprintf(sub, sizeof sub, "%s", x->string);
        if (is_object_array(x)) {
            const cJSON *item;
            cJSON_ArrayForEach(item, x) {
                sb_putf(sb, "\n[[%s]]\n", sub);
                emit_table_body(sb, item, sub, true);
            }
        } else if (cJSON_IsObject(x) && !in_array_item) {
            emit_table(sb, x, sub, false);
        }
    }
}

static void emit_table(sb_t *sb, const cJSON *obj, const char *path,
                       bool in_array_item) {
    if (*path)
        sb_putf(sb, "\n[%s]\n", path);
    emit_table_body(sb, obj, path, in_array_item);
}

static char *toml_emit(const cJSON *doc) {
    sb_t sb = {0};
    sb_put(&sb, "# Written by tedge-dot (management command); comments are not preserved.\n");
    emit_table_body(&sb, doc, "", false);
    return sb.buf;
}

/* ---- management verbs (contract §6.3) -------------------------------------
 * set-config / define-device / remove-device patch the configuration document,
 * validate the result (config loader + connector configure), persist it to
 * the config file, and live-reload the connector — the same behaviour as the
 * Rust SDK runtime. */
static bool is_management_verb(const char *verb) {
    return strcmp(verb, "set-config") == 0 ||
           strcmp(verb, "define-device") == 0 ||
           strcmp(verb, "remove-device") == 0;
}

/* Deep-merge `patch` into `target`: objects merge recursively, everything
 * else replaces. */
static void deep_merge(cJSON *target, const cJSON *patch) {
    const cJSON *x;
    cJSON_ArrayForEach(x, patch) {
        cJSON *existing = cJSON_GetObjectItemCaseSensitive(target, x->string);
        if (existing && cJSON_IsObject(existing) && cJSON_IsObject(x)) {
            deep_merge(existing, x);
        } else if (existing) {
            cJSON_ReplaceItemInObjectCaseSensitive(target, x->string,
                                                   cJSON_Duplicate(x, 1));
        } else {
            cJSON_AddItemToObject(target, x->string, cJSON_Duplicate(x, 1));
        }
    }
}

/* True when `doc` already gives `device` this exact points_from reference. */
static bool has_path_reference(const cJSON *doc, const char *device,
                               const char *reference) {
    const cJSON *devices = cJSON_GetObjectItem(doc, "device");
    if (!cJSON_IsArray(devices))
        return false;
    const cJSON *dev;
    cJSON_ArrayForEach(dev, devices) {
        const cJSON *name = cJSON_GetObjectItem(dev, "name");
        if (!cJSON_IsString(name) || strcmp(name->valuestring, device) != 0)
            continue;
        const cJSON *refs = cJSON_GetObjectItem(dev, "points_from");
        if (!cJSON_IsArray(refs))
            return false;
        const cJSON *ref;
        cJSON_ArrayForEach(ref, refs)
            if (cJSON_IsString(ref) && strcmp(ref->valuestring, reference) == 0)
                return true;
        return false;
    }
    return false;
}

/* A management command may name a point library, never a path (contract §3.4).
 * A config file is edited by root or tedge; a command is a different trust
 * boundary -- anything that can publish on the broker could otherwise name an
 * arbitrary path and read the loader's verdict (does it exist, and through a
 * parse error a line of its contents) out of the retained command result.
 * Names are all a discovery mechanism needs, so only names are accepted.
 *
 * Only what the command CHANGED is judged, against `before`: the path
 * references a device already had stay legal, so an unrelated set-config (or a
 * remove-device) on a configuration that uses the path form still works.
 * Checked before the candidate is written or loaded. */
static int reject_path_references(const cJSON *before, const cJSON *after,
                                  char *reason, size_t rlen) {
    const cJSON *devices = cJSON_GetObjectItem(after, "device");
    if (!cJSON_IsArray(devices))
        return 0;
    const cJSON *dev;
    cJSON_ArrayForEach(dev, devices) {
        const cJSON *name = cJSON_GetObjectItem(dev, "name");
        const cJSON *refs = cJSON_GetObjectItem(dev, "points_from");
        if (!cJSON_IsArray(refs))
            continue;
        const char *device = cJSON_IsString(name) ? name->valuestring : "<unnamed>";
        const cJSON *ref;
        cJSON_ArrayForEach(ref, refs) {
            if (!cJSON_IsString(ref) || !tdot_is_path_reference(ref->valuestring))
                continue;
            if (has_path_reference(before, device, ref->valuestring))
                continue; /* already in the configuration; not this command's doing */
            snprintf(reason, rlen,
                     "device '%s': points_from '%s' is a path; a management command may only "
                     "name a point library, not a path",
                     device, ref->valuestring);
            return -1;
        }
    }
    return 0;
}

static bool listed(const char *const *keys, const char *key) {
    for (; *keys; keys++)
        if (strcmp(*keys, key) == 0)
            return true;
    return false;
}

/* Walk `node` (a table); for each restricted key, require the same value at the
 * same path in `prev`. `path` holds the dotted path so far. */
static int check_local_only(const cJSON *node, const cJSON *prev, const char *const *keys,
                            char *path, size_t plen, const char *place, char *reason,
                            size_t rlen) {
    if (!cJSON_IsObject(node))
        return 0;
    size_t base = strlen(path);
    const cJSON *item;
    cJSON_ArrayForEach(item, node) {
        snprintf(path + base, plen - base, "%s%s", base ? "." : "", item->string);
        const cJSON *old = cJSON_IsObject(prev)
                               ? cJSON_GetObjectItemCaseSensitive(prev, item->string)
                               : NULL;
        if (listed(keys, item->string)) {
            if (!old || !cJSON_Compare(old, item, 1)) {
                snprintf(reason, rlen,
                         "%s%s may only be set in the configuration file, not by a "
                         "management command",
                         place, path);
                path[base] = '\0';
                return -1;
            }
        } else if (check_local_only(item, old, keys, path, plen, place, reason, rlen) != 0) {
            path[base] = '\0';
            return -1;
        }
    }
    path[base] = '\0';
    return 0;
}

/* A restricted key under `prev` that `node` no longer has (at the same path):
 * a removal, which is a change too (a device-level false can be what
 * overrides a [connection] opt-in). */
static int check_removed(const cJSON *prev, const cJSON *node, const char *const *keys,
                         char *path, size_t plen, const char *place, char *reason,
                         size_t rlen) {
    if (!cJSON_IsObject(prev))
        return 0;
    size_t base = strlen(path);
    const cJSON *item;
    cJSON_ArrayForEach(item, prev) {
        snprintf(path + base, plen - base, "%s%s", base ? "." : "", item->string);
        const cJSON *now = cJSON_IsObject(node)
                               ? cJSON_GetObjectItemCaseSensitive(node, item->string)
                               : NULL;
        int rc = 0;
        if (listed(keys, item->string)) {
            if (!now) {
                snprintf(reason, rlen,
                         "%s%s may only be set in the configuration file, not by a "
                         "management command",
                         place, path);
                rc = -1;
            }
        } else {
            rc = check_removed(item, now, keys, path, plen, place, reason, rlen);
        }
        if (rc != 0) {
            path[base] = '\0';
            return -1;
        }
    }
    path[base] = '\0';
    return 0;
}

int tdot_reject_local_only_settings(const cJSON *before, const cJSON *after,
                                    const char *const *keys, char *reason, size_t rlen) {
    if (!keys || !*keys)
        return 0;
    char path[512] = "";
    const cJSON *conn_after = cJSON_GetObjectItemCaseSensitive(after, "connection");
    const cJSON *conn_before = cJSON_GetObjectItemCaseSensitive(before, "connection");
    if (check_local_only(conn_after, conn_before, keys, path, sizeof path, "[connection] ",
                         reason, rlen) != 0 ||
        check_removed(conn_before, conn_after, keys, path, sizeof path, "[connection] ",
                      reason, rlen) != 0)
        return -1;
    const cJSON *devices = cJSON_GetObjectItemCaseSensitive(after, "device");
    const cJSON *old_devices = cJSON_GetObjectItemCaseSensitive(before, "device");
    if (!cJSON_IsArray(devices))
        return 0;
    const cJSON *dev;
    cJSON_ArrayForEach(dev, devices) {
        const cJSON *name = cJSON_GetObjectItemCaseSensitive(dev, "name");
        const char *device = cJSON_IsString(name) ? name->valuestring : "<unnamed>";
        const cJSON *prev = NULL, *d;
        if (cJSON_IsArray(old_devices))
            cJSON_ArrayForEach(d, old_devices) {
                const cJSON *n = cJSON_GetObjectItemCaseSensitive(d, "name");
                if (cJSON_IsString(n) && strcmp(n->valuestring, device) == 0) {
                    prev = cJSON_GetObjectItemCaseSensitive(d, "protocol_address");
                    break;
                }
            }
        char place[300];
        snprintf(place, sizeof place, "device '%s': protocol_address.", device);
        const cJSON *now = cJSON_GetObjectItemCaseSensitive(dev, "protocol_address");
        if (check_local_only(now, prev, keys, path, sizeof path, place, reason, rlen) != 0 ||
            check_removed(prev, now, keys, path, sizeof path, place, reason, rlen) != 0)
            return -1;
    }
    return 0;
}

static cJSON *find_device(cJSON *devices, const char *name, int *index) {
    int i = 0;
    cJSON *d;
    cJSON_ArrayForEach(d, devices) {
        const cJSON *n = cJSON_GetObjectItem(d, "name");
        if (cJSON_IsString(n) && strcmp(n->valuestring, name) == 0) {
            if (index)
                *index = i;
            return d;
        }
        i++;
    }
    return NULL;
}

/* Apply one management verb to the JSON form of the config document.
 * Returns 0, or -1 with `reason` filled. */
static int apply_management(cJSON *doc, const char *verb, const cJSON *req,
                            char *reason, size_t rlen) {
    cJSON *devices = cJSON_GetObjectItem(doc, "device");
    if (!cJSON_IsArray(devices))
        devices = cJSON_AddArrayToObject(doc, "device");

    if (strcmp(verb, "set-config") == 0) {
        const cJSON *target = cJSON_GetObjectItem(req, "target");
        const cJSON *config = cJSON_GetObjectItem(req, "config");
        if (!cJSON_IsString(target) || !cJSON_IsObject(config)) {
            snprintf(reason, rlen, "set-config needs `target` (string) and `config` (object)");
            return -1;
        }
        const char *t = target->valuestring;
        /* The service name addresses this connector's management commands
         * (§6.3) and the protocol selects its module: a running instance cannot
         * take either from a command. Mirrors apply_set_config (Rust). */
        if (strcmp(t, "connector") == 0) {
            const char *key =
                cJSON_GetObjectItemCaseSensitive(config, "service_name") ? "service_name"
                : cJSON_GetObjectItemCaseSensitive(config, "protocol")   ? "protocol"
                                                                          : NULL;
            if (key) {
                snprintf(reason, rlen,
                         "set-config cannot change connector.%s: edit the "
                         "configuration file and restart the connector",
                         key);
                return -1;
            }
        }
        cJSON *section = NULL;
        if (strcmp(t, "connector") == 0 || strcmp(t, "mqtt") == 0 ||
            strcmp(t, "connection") == 0) {
            section = cJSON_GetObjectItem(doc, t);
            if (!cJSON_IsObject(section))
                section = cJSON_AddObjectToObject(doc, t);
        } else if (strncmp(t, "device:", 7) == 0) {
            section = find_device(devices, t + 7, NULL);
            if (!section) {
                snprintf(reason, rlen, "unknown device '%s'", t + 7);
                return -1;
            }
        } else {
            snprintf(reason, rlen,
                     "unknown target '%s' (expected connector|mqtt|connection|device:<name>)", t);
            return -1;
        }
        deep_merge(section, config);
        return 0;
    }
    if (strcmp(verb, "define-device") == 0) {
        const cJSON *device = cJSON_GetObjectItem(req, "device");
        const cJSON *name = cJSON_IsObject(device) ? cJSON_GetObjectItem(device, "name") : NULL;
        if (!cJSON_IsString(name)) {
            snprintf(reason, rlen, "define-device needs a `device` object with a `name`");
            return -1;
        }
        int idx = -1;
        if (find_device(devices, name->valuestring, &idx))
            cJSON_ReplaceItemInArray(devices, idx, cJSON_Duplicate(device, 1));
        else
            cJSON_AddItemToArray(devices, cJSON_Duplicate(device, 1));
        return 0;
    }
    /* remove-device */
    const cJSON *name = cJSON_GetObjectItem(req, "device");
    if (!cJSON_IsString(name)) {
        snprintf(reason, rlen, "remove-device needs `device` (the device name)");
        return -1;
    }
    int idx = -1;
    if (!find_device(devices, name->valuestring, &idx)) {
        snprintf(reason, rlen, "unknown device '%s'", name->valuestring);
        return -1;
    }
    cJSON_DeleteItemFromArray(devices, idx);
    return 0;
}

/* One transition of a command handled by the runtime itself (management verbs,
 * refusals). `req` is the request, for its `origin` echo (§6.4): a requester
 * routing the result back — a bridge flow completing the command on the entity
 * it was issued for — replays only this retained message. */
static void publish_status(rt_t *rt, const char *topic, const char *status,
                           const char *reason, const cJSON *req) {
    cJSON *res = cJSON_CreateObject();
    cJSON_AddStringToObject(res, "status", status);
    if (reason)
        cJSON_AddStringToObject(res, "reason", reason);
    add_origin(res, req);
    publish_retained(rt, topic, res);
    cJSON_Delete(res);
}

/* Try `candidate` on the protocol module in place of the running
 * configuration: release the running transports and connector state, then
 * configure. On failure the candidate is freed, the running configuration is
 * configured and connected again, and `reason` says why. Shared by management
 * commands and reloads. */
static int try_configure(rt_t *rt, tdot_config_t *candidate, char *reason,
                         size_t rlen) {
    tdot_config_t *cfg = rt->cfg;
    for (size_t i = 0; i < cfg->ndevices; i++)
        rt->conn->disconnect_device(rt->conn, &cfg->devices[i]);
    tdot_config_release_protos(cfg);
    char err[256];
    if (tdot_connector_configure(rt->conn, candidate, err, sizeof err) == 0)
        return 0;
    tdot_config_free(candidate);
    snprintf(reason, rlen, "configure failed: %s", err);
    char err2[256];
    if (tdot_connector_configure(rt->conn, cfg, err2, sizeof err2) != 0)
        logmsg("error", "re-configure of the previous config failed: %s", err2);
    for (size_t i = 0; i < cfg->ndevices; i++) {
        cfg->devices[i].link = TDOT_LINK_UNKNOWN;
        connect_device(rt, &cfg->devices[i], true);
    }
    return -1;
}

/* Install a candidate the protocol module accepted (try_configure): replace
 * the running configuration in place (the cfg pointer stays valid), republish
 * the capability descriptor -- its point_labels follow the configuration (§7)
 * -- and connect every device with it. */
static void commit_config(rt_t *rt, tdot_config_t *candidate) {
    if (rt->batcher)
        tdot_batcher_flush_all(rt->batcher, publish_measurement, rt);
    tdot_config_replace(rt->cfg, candidate);
    rebuild_batcher(rt);
    rebuild_concurrency(rt);
    publish_capabilities(rt);
    for (size_t i = 0; i < rt->cfg->ndevices; i++)
        connect_device(rt, &rt->cfg->devices[i], true);
}

/* Validate the candidate config end to end, persist it, and live-reload:
 * disconnect -> configure(new) -> replace in place -> reconnect. On any
 * failure the running configuration is kept (and re-configured). */
static void handle_management(rt_t *rt, const char *topic, const char *verb,
                              const cJSON *req) {
    wait_idle(rt); /* a device is never read and written at once (§5.6) */
    publish_status(rt, topic, "executing", NULL, req);
    char reason[TDOT_ERR_MAX] = "";
    tdot_config_t *cfg = rt->cfg;

    if (!cfg->path) {
        publish_status(rt, topic, "failed", "configuration has no file path to persist to", req);
        return;
    }
    char *json = tdot_config_root_json(cfg);
    cJSON *doc = json ? cJSON_Parse(json) : NULL;
    free(json);
    if (!doc) {
        publish_status(rt, topic, "failed", "cannot read the running configuration document", req);
        return;
    }
    cJSON *before = cJSON_Duplicate(doc, 1); /* apply_management mutates `doc` in place */
    int rc = apply_management(doc, verb, req, reason, sizeof reason);
    if (rc == 0)
        rc = reject_path_references(before, doc, reason, sizeof reason);
    if (rc == 0) /* nor what names local files or relaxes security */
        rc = tdot_reject_local_only_settings(before, doc, rt->conn->local_only_settings,
                                             reason, sizeof reason);
    cJSON_Delete(before);
    if (rc != 0) {
        cJSON_Delete(doc);
        publish_status(rt, topic, "failed", reason, req);
        logmsg("warn", "cmd %s: %s", verb, reason);
        return;
    }
    char *text = toml_emit(doc);
    cJSON_Delete(doc);

    /* Write the candidate next to the config and validate it with the real
     * loader before it replaces anything. */
    char tmp_path[1024];
    snprintf(tmp_path, sizeof tmp_path, "%s.tmp", cfg->path);
    FILE *f = fopen(tmp_path, "w");
    int write_error = f ? 0 : errno;
    if (f) {
        if (fputs(text, f) == EOF)
            write_error = errno;
        if (fclose(f) != 0 && !write_error)
            write_error = errno;
    }
    free(text);
    if (write_error) {
        snprintf(reason, sizeof reason, "cannot write %s: %s", tmp_path,
                 strerror(write_error));
        publish_status(rt, topic, "failed", reason, req);
        return;
    }
    char err[256];
    tdot_config_t *candidate = tdot_config_load(tmp_path, err, sizeof err);
    if (!candidate) {
        unlink(tmp_path);
        snprintf(reason, sizeof reason, "resulting config is invalid: %s", err);
        publish_status(rt, topic, "failed", reason, req);
        logmsg("warn", "cmd %s: %s", verb, reason);
        return;
    }

    if (try_configure(rt, candidate, reason, sizeof reason) != 0) {
        unlink(tmp_path);
        publish_status(rt, topic, "failed", reason, req);
        logmsg("warn", "cmd %s: %s", verb, reason);
        return;
    }
    if (rename(tmp_path, cfg->path) != 0)
        logmsg("warn", "failed to persist config to %s: %s", cfg->path, strerror(errno));
    commit_config(rt, candidate);
    publish_status(rt, topic, "successful", NULL, req);
    logmsg("info", "cmd %s: applied and persisted to %s", verb, cfg->path);
}

/* ---- reload (SIGHUP) ------------------------------------------------------ */

/* What a reload did (mirrors `Reloaded` in the Rust runtime). */
typedef enum {
    RELOAD_UNCHANGED, /* the file is the configuration already running */
    RELOAD_KEPT,      /* the file could not be used; the running one is kept */
    RELOAD_APPLIED,   /* the new configuration was applied in place */
    RELOAD_RESTART,   /* the change needs the connector restarted with it */
} reload_t;

/* A change the running connector cannot adopt in place (mirrors
 * `needs_restart` in the Rust runtime): its MQTT client id, last will and
 * command subscriptions are named after the service and the protocol, the
 * protocol selects the module, the client is connected to one broker, and the
 * stall watchdog takes its limit when the connector starts. */
static bool needs_restart(const tdot_config_t *running,
                          const tdot_config_t *candidate) {
    return strcmp(running->protocol, candidate->protocol) != 0 ||
           strcmp(running->service_name, candidate->service_name) != 0 ||
           strcmp(running->mqtt_host, candidate->mqtt_host) != 0 ||
           running->mqtt_port != candidate->mqtt_port ||
           running->stall_timeout_s != candidate->stall_timeout_s;
}

/* Re-read the connector's config file and apply what changed, keeping the
 * running configuration when the file cannot be used. An unchanged file --
 * same documents, point libraries included -- is left alone entirely, so a
 * reload for another connector's file does not reconnect this one's devices. */
static reload_t reload_from_file(rt_t *rt, bool can_restart) {
    wait_idle(rt); /* a device is never read and written at once (§5.6) */
    tdot_config_t *cfg = rt->cfg;
    if (!cfg->path)
        return RELOAD_UNCHANGED;
    char err[256];
    tdot_config_t *candidate = tdot_config_load(cfg->path, err, sizeof err);
    if (!candidate) {
        logmsg("error", "reload: %s; keeping the running configuration", err);
        return RELOAD_KEPT;
    }
    if (needs_restart(cfg, candidate)) {
        tdot_config_free(candidate);
        if (!can_restart) {
            logmsg("error",
                   "reload: %s changes the service name, protocol, broker or "
                   "stall timeout, which needs a restart; keeping the running "
                   "configuration",
                   cfg->path);
            return RELOAD_KEPT;
        }
        logmsg("info",
               "reload: %s changes the service name, protocol, broker or stall "
               "timeout; restarting the connector",
               cfg->path);
        return RELOAD_RESTART;
    }
    char *before = tdot_config_fingerprint(cfg);
    char *after = tdot_config_fingerprint(candidate);
    bool unchanged = before && after && strcmp(before, after) == 0;
    free(before);
    free(after);
    if (unchanged) {
        logmsg("info", "reload: %s is unchanged", cfg->path);
        tdot_config_free(candidate);
        return RELOAD_UNCHANGED;
    }
    char reason[TDOT_ERR_MAX];
    if (try_configure(rt, candidate, reason, sizeof reason) != 0) {
        logmsg("error", "reload: %s: %s; keeping the running configuration",
               cfg->path, reason);
        return RELOAD_KEPT;
    }
    commit_config(rt, candidate);
    logmsg("info", "reload: applied %s", cfg->path);
    return RELOAD_APPLIED;
}

/* ---- main loop ------------------------------------------------------------ */

/* Context handed to the module's drain_subscriptions() so pushed samples reach
 * the same publishing path as polled ones. */
typedef struct {
    rt_t *rt;
    double read_ms; /* when the drain delivered: the time of samples without one */
} sink_ctx_t;

static void log_point_change(const tdot_device_t *dev, const tdot_point_t *pt,
                             tdot_point_change_t change) {
    if (change == TDOT_POINT_FAILED)
        logmsg("warn", "device %s: point %s unreadable: %s", dev->name, pt->id,
               pt->bad_error);
    else if (change == TDOT_POINT_RECOVERED)
        logmsg("info", "device %s: point %s readable again", dev->name, pt->id);
}

/* Hold a reading of this pass until judge_pass knows whether the pass as a
 * whole failed (health.h). */
static void hold_reading(tdot_point_t *pt, const tdot_sample_t *s) {
    pt->tick_state = s->quality == TDOT_Q_BAD ? 2 : 1;
    snprintf(pt->tick_error, sizeof pt->tick_error, "%s", s->error);
}

/* Log the point health changes of the readings held in a pass over the points
 * `idx` lists (all of them when NULL), or only forget them when `judge` is
 * false: a pass with no readable point is the device failing, which the link
 * status reports. */
static void judge_pass(tdot_device_t *dev, const size_t *idx, size_t n,
                       bool judge) {
    for (size_t k = 0; k < n; k++) {
        tdot_point_t *pt = &dev->points[idx ? idx[k] : k];
        if (!pt->tick_state)
            continue;
        if (judge)
            log_point_change(dev, pt,
                             tdot_point_health(pt->bad_error, pt->tick_state == 2,
                                               pt->tick_error));
        pt->tick_state = 0;
    }
}

static void push_sink(void *ctx, tdot_device_t *dev, tdot_point_t *pt,
                      const tdot_sample_t *s) {
    sink_ctx_t *c = ctx;
    /* Same raw-mode rule as the poll path: a raw point publishes the wire bytes
     * only, never a decoded value. tdot_sample_t is a flat POD, so the copy is
     * cheap and leaves the module's own sample untouched. */
    tdot_sample_t local = *s;
    if (pt->mode == TDOT_MODE_RAW)
        local.value.kind = TDOT_VAL_NONE;
    /* A pushed sample arrives alone and says nothing about the rest of the
     * device, so it is judged on its own. */
    log_point_change(dev, pt,
                     tdot_point_health(pt->bad_error, s->quality == TDOT_Q_BAD,
                                       s->error));
    emit_sample(c->rt, dev, pt, &local, c->read_ms);
}

/* How run_connector ended. */
#define RUN_STOPPED 0  /* asked to stop: a signal, the duration, the supervisor */
#define RUN_FAILED -1  /* could not start: configure or the broker failed */
#define RUN_RESTART 1  /* a reload needs the connector restarted from its file */

/* The supervisor's controls over one running connector. */
typedef struct {
    _Atomic int stop; /* stop this connector: its config file is gone */
    bool can_restart; /* whoever runs it restarts it on RUN_RESTART */
    /* The reload generation current before its config file was read: a SIGHUP
     * that arrives while the connector starts (the broker and device connects
     * can take a while) is newer, so it is still acted on. */
    unsigned start_gen;
} run_ctl_t;

static bool stop_requested(const run_ctl_t *ctl) {
    return g_stop || (ctl && atomic_load(&ctl->stop));
}

/* Heartbeat for the stall watchdog: stamped at the top of every tick and after
 * every read, so it stops advancing exactly when a protocol call does not
 * return -- not when a pass over a large device just takes long. */
static void beat(rt_t *rt) {
    if (rt->progress)
        atomic_store(&rt->progress->beat_ms, (long long)(tdot_mono() * 1000.0));
}

/* A pass of the reporting policy (§5.3) over every point: publish the held
 * readings whose interval ended and the debounced ones that settled, and read
 * a pushed point on demand when its heartbeat is due -- a fresh reading, never
 * a replay. A failed heartbeat read publishes the bad sample and takes the
 * transport down; a good one confirms the link. */
static void report_pass(rt_t *rt, const run_ctl_t *ctl) {
    tdot_connector_t *conn = rt->conn;
    /* One clock read per pass: the policy's intervals are milliseconds and up,
     * a pass over the policy points takes microseconds. */
    int64_t now = mono_ns();
    for (size_t i = 0; i < rt->cfg->ndevices && !stop_requested(ctl); i++) {
        tdot_device_t *dev = &rt->cfg->devices[i];
        if (is_busy(rt, i))
            continue; /* its points are the worker's until the read returns */
        /* Not read while a reconnect is pending (§8.1): its transport is what
         * failed. Its heartbeats are due again once it is back. */
        if (dev->reconnect_pending)
            continue;
        /* Nothing of this device is due yet (report.h, tdot_report_next_due):
         * a pass would visit every point to find that out. */
        if (now < dev->report_next)
            continue;
        /* Readings offered during the pass (a heartbeat read, or a push the
         * module delivers while it reads) lower the bound from here on. */
        dev->report_next = INT64_MAX;
        bool transport_down = false;
        size_t bad = 0, read = 0;
        /* One read time for the pass (contract §5.4), as the poll pass of a
         * module that reads one point per call: timed at its first read's
         * completion, so the heartbeat reads of a device that come due together
         * share one grouped measurement, as Rust's single read_points call does. */
        double read_ms = 0;
        int64_t next = INT64_MAX; /* the earliest due time of the points visited */
        /* Only the points with a policy (schedule.h): the others publish every
         * reading as it comes and have nothing to do here. */
        size_t n = dev->reported ? dev->nreported : dev->npoints;
        size_t k;
        for (k = 0; k < n && !transport_down; k++) {
            tdot_point_t *pt = &dev->points[dev->reported ? dev->reported[k] : k];
            tdot_report_state_t *st = report_state(pt, now);
            if (!st)
                continue;
            bool pushed = report_pushed(pt);
            tdot_report_item_t held;
            bool due_read = false;
            if (tdot_report_due(st, now, pushed, &held, &due_read)) {
                publish_item(rt, dev, pt, &held);
                tdot_report_item_release(&held);
            }
            if (!due_read) {
                tdot_report_lower_bound(&next, st, pushed);
                continue;
            }
            tdot_sample_t s;
            tdot_sample_init(&s);
            int rc = conn->read_point(conn, dev, pt, &s);
            if (read_ms == 0)
                read_ms = tdot_now_ms();
            beat(rt);
            if (rc == TDOT_READ_NO_DATA) {
                /* Cannot be read on demand (a trap, a CAN frame): no heartbeat,
                 * and no retry until the point's next reset. */
                tdot_report_no_data(st);
                tdot_report_lower_bound(&next, st, pushed);
                continue;
            }
            if (pt->mode == TDOT_MODE_RAW)
                s.value.kind = TDOT_VAL_NONE; /* raw: bytes only */
            hold_reading(pt, &s);
            emit_sample(rt, dev, pt, &s, read_ms);
            tdot_report_lower_bound(&next, st, pushed);
            read++;
            if (s.quality == TDOT_Q_BAD)
                bad++;
            if (rc != 0)
                transport_down = true;
        }
        /* The pass saw every point only if it ran to the end; after a transport
         * failure the rest were not looked at, so look at them next time. */
        if (k < n)
            dev->report_next = 0;
        else if (next < dev->report_next)
            dev->report_next = next;
        /* Only a transport failure speaks against the device, as in Rust: a
         * heartbeat pass usually reads one point, and one unreadable node
         * must not degrade a device whose other points deliver. */
        end_of_pass(rt);
        if (read > 0)
            judge_pass(dev, dev->reported, n, !transport_down && read > bad);
        if (transport_down)
            link_lost(rt, dev);
        else if (read > bad)
            link_healthy(rt, dev);
    }
}

/* What a poll pass has seen of a device so far. */
typedef struct {
    size_t polled, bad;
    bool transport_down;
} poll_pass_t;

/* Publish one polled reading -- read_point's or read_points' result for `pt`,
 * returning `rc` -- and count it into the pass. */
/* Move a point read (or due) in the pass at `now` to its next poll: on the
 * interval's grid, so a pass handled a little late does not push every later
 * poll back; a point a whole interval behind starts again. */
static void advance_due(tdot_point_t *pt, double now) {
    pt->next_due += pt->poll_interval_s;
    if (pt->next_due <= now)
        pt->next_due = now + pt->poll_interval_s;
}

static void take_reading(rt_t *rt, tdot_device_t *dev, tdot_point_t *pt,
                         tdot_sample_t *s, int rc, double now, double read_ms,
                         poll_pass_t *pass) {
    advance_due(pt, now);
    /* Nothing new to publish (a CAN frame not received again): not a reading,
     * so it says nothing about the link either. */
    if (rc == TDOT_READ_NO_DATA)
        return;
    if (pt->mode == TDOT_MODE_RAW)
        s->value.kind = TDOT_VAL_NONE; /* raw: bytes only */
    hold_reading(pt, s);
    emit_sample(rt, dev, pt, s, read_ms);
    pass->polled++;
    if (s->quality == TDOT_Q_BAD)
        pass->bad++;
    if (rc != 0)
        pass->transport_down = true;
}

/* Whether a polled point is due for a read now. A subscribed point is
 * delivered by the module's drain; polling it too would double-publish. */
static bool poll_due(const tdot_point_t *pt, double now) {
    return !pt->subscribed && (pt->access & TDOT_ACCESS_READ) && now >= pt->next_due;
}

/* A pass the link went down in stops at the point that took it down: the due
 * points it never reached move on as if read, as the Rust runtime moves every
 * due point when it starts the read. Otherwise they stay due while the points
 * read before them wait an interval, and after the reconnect the device's
 * points are read in separate passes -- and published in separate grouped
 * measurements (§5.5) -- for good. */
static void skip_unread(tdot_device_t *dev, size_t n, double now) {
    for (size_t k = 0; k < n; k++) {
        tdot_point_t *pt = &dev->points[dev->polled ? dev->polled[k] : k];
        if (poll_due(pt, now))
            advance_due(pt, now);
    }
}

/* Poll a device's due points through read_points(), TDOT_READ_POINTS_MAX at a
 * time. False when the call's buffers cannot be allocated. */
static bool poll_batched(rt_t *rt, tdot_device_t *dev, double now, poll_pass_t *pass) {
    tdot_connector_t *conn = rt->conn;
    if (!rt->batch) {
        rt->batch = calloc(TDOT_READ_POINTS_MAX, sizeof *rt->batch);
        rt->batch_out = calloc(TDOT_READ_POINTS_MAX, sizeof *rt->batch_out);
        rt->batch_rc = calloc(TDOT_READ_POINTS_MAX, sizeof *rt->batch_rc);
        if (!rt->batch || !rt->batch_out || !rt->batch_rc) {
            free(rt->batch);
            free(rt->batch_out);
            free(rt->batch_rc);
            rt->batch = NULL;
            rt->batch_out = NULL;
            rt->batch_rc = NULL;
            return false;
        }
    }
    size_t n = dev->polled ? dev->npolled : dev->npoints;
    size_t k = 0;
    /* One read time for the whole pass (contract §5.4), however many calls it
     * takes: the first call's completion, as for a one-point-per-call module.
     * A time per call would split a pass over more than TDOT_READ_POINTS_MAX
     * points into several measurements, where Rust publishes one. */
    double read_ms = 0;
    while (k < n && !pass->transport_down) {
        size_t m = 0;
        for (; k < n && m < TDOT_READ_POINTS_MAX; k++) {
            tdot_point_t *pt = &dev->points[dev->polled ? dev->polled[k] : k];
            if (poll_due(pt, now))
                rt->batch[m++] = pt;
        }
        if (m == 0)
            break;
        for (size_t j = 0; j < m; j++)
            tdot_sample_init(&rt->batch_out[j]);
        size_t got = conn->read_points(conn, dev, rt->batch, m, rt->batch_out,
                                       rt->batch_rc);
        if (read_ms == 0)
            read_ms = tdot_now_ms();
        beat(rt);
        if (got > m)
            got = m;
        for (size_t j = 0; j < got && !pass->transport_down; j++)
            take_reading(rt, dev, rt->batch[j], &rt->batch_out[j], rt->batch_rc[j],
                         now, read_ms, pass);
    }
    return true;
}


/* ---- concurrent reads (contract §5.6) ----------------------------------------
 * A module with concurrent_reads has its device reads run on a pool of worker
 * threads, at most max_inflight_total of them, created on demand. A worker
 * only calls the module's read hook, within the endpoint's budget; the result
 * comes back here and is published from this thread exactly as a read made
 * here would be, so the report policy, the batcher, the link status and MQTT
 * stay on one thread. A device with a read in flight is skipped by the poll
 * loop, its drain and reconnect, and by the heartbeat pass; a command or a
 * reload waits for every read in flight first (wait_idle). */

typedef struct job {
    size_t index; /* the device's */
    double now;   /* the pass's start */
    size_t n, got;
    tdot_point_t **pts;
    tdot_sample_t *out;
    int *rc;
    double *read_ms; /* each point's read time: the job's first call's completion */
    /* tdot_mono() in ms after the worker's last module call for this job (the
     * job's start before the first); 0 until a worker runs it. Written by the
     * worker, read by the loop (check_jobs). */
    _Atomic long long progress_ms;
    bool degraded; /* check_jobs turned the device degraded (loop only) */
    struct job *next;
} job_t;

typedef struct pool {
    pthread_mutex_t mu;
    pthread_cond_t work, done;
    job_t *todo, *todo_tail;
    job_t *finished, *finished_tail;
    size_t inflight; /* submitted, not yet handed back to the loop */
    size_t queued;   /* submitted, not yet taken by a worker */
    size_t threads, idle, max;
    pthread_t *tids;
    bool stop;
    tdot_connector_t *conn;
    tdot_config_t *cfg;
    tdot_budgets_t *budgets;
} pool_t;

static int conn_endpoint(void *ctx, const tdot_device_t *dev, char *buf, size_t len) {
    tdot_connector_t *conn = ctx;
    return conn->endpoint ? conn->endpoint(conn, dev, buf, len) : -1;
}

static void job_free(job_t *j) {
    if (!j)
        return;
    free(j->pts);
    free(j->out);
    free(j->rc);
    free(j->read_ms);
    free(j);
}

/* A job's progress: a module call returned (or the job started). */
static void job_stamp(job_t *j) {
    atomic_store(&j->progress_ms, (long long)(tdot_mono() * 1000.0));
}

/* Read a job's points through the module, on a worker thread. */
static void run_job(pool_t *p, job_t *j) {
    tdot_connector_t *conn = p->conn;
    tdot_device_t *dev = &p->cfg->devices[j->index];
    size_t wanted = conn->read_wanted ? conn->read_wanted(conn, dev, j->n) : 1;
    tdot_inflight_t f;
    tdot_budgets_acquire(p->budgets, j->index, wanted, &f);
    /* From here on the job's time is the device's: waiting for the budget is
     * waiting on another job, which has its own stamp. */
    job_stamp(j);
    for (size_t k = 0; k < j->n; k++)
        tdot_sample_init(&j->out[k]);
    if (conn->read_points_inflight) {
        size_t got = conn->read_points_inflight(conn, dev, j->pts, j->n, j->out, j->rc, &f);
        job_stamp(j);
        j->got = got > j->n ? j->n : got;
        double ms = tdot_now_ms();
        for (size_t k = 0; k < j->got; k++)
            j->read_ms[k] = ms;
    } else if (conn->read_points) {
        /* TDOT_READ_POINTS_MAX at a time, with one read time for the whole
         * job (contract §5.4): the first call's completion, as on the loop. */
        size_t k = 0;
        double ms = 0;
        while (k < j->n) {
            size_t m = j->n - k < TDOT_READ_POINTS_MAX ? j->n - k : TDOT_READ_POINTS_MAX;
            size_t got = conn->read_points(conn, dev, j->pts + k, m, j->out + k, j->rc + k);
            job_stamp(j);
            if (got > m)
                got = m;
            if (ms == 0)
                ms = tdot_now_ms();
            for (size_t i = k; i < k + got; i++)
                j->read_ms[i] = ms;
            j->got = k + got;
            if (got < m || (got > 0 && j->rc[k + got - 1] == -1))
                break;
            k += m;
        }
    } else {
        /* One point per call: the pass is the read call, timed at its first
         * read's completion, as on the loop. */
        double ms = 0;
        for (size_t k = 0; k < j->n; k++) {
            j->rc[k] = conn->read_point(conn, dev, j->pts[k], &j->out[k]);
            job_stamp(j);
            if (ms == 0)
                ms = tdot_now_ms();
            j->read_ms[k] = ms;
            j->got = k + 1;
            if (j->rc[k] == -1)
                break;
        }
    }
    tdot_inflight_release(&f);
}

static void *worker(void *arg) {
    pool_t *p = arg;
    pthread_mutex_lock(&p->mu);
    for (;;) {
        while (!p->stop && !p->todo)
            pthread_cond_wait(&p->work, &p->mu);
        if (p->stop)
            break;
        job_t *j = p->todo;
        p->todo = j->next;
        if (!p->todo)
            p->todo_tail = NULL;
        p->queued--;
        p->idle--;
        pthread_mutex_unlock(&p->mu);
        run_job(p, j);
        pthread_mutex_lock(&p->mu);
        j->next = NULL;
        if (p->finished_tail)
            p->finished_tail->next = j;
        else
            p->finished = j;
        p->finished_tail = j;
        p->idle++;
        pthread_cond_broadcast(&p->done);
    }
    pthread_mutex_unlock(&p->mu);
    return NULL;
}

static pool_t *pool_new(tdot_connector_t *conn, tdot_config_t *cfg, tdot_budgets_t *budgets) {
    pool_t *p = calloc(1, sizeof *p);
    size_t max = cfg->max_inflight_total > 0 ? (size_t)cfg->max_inflight_total
                                             : TDOT_DEFAULT_MAX_INFLIGHT_TOTAL;
    if (!p || !(p->tids = calloc(max, sizeof *p->tids))) {
        free(p);
        return NULL;
    }
    pthread_mutex_init(&p->mu, NULL);
    pthread_cond_init(&p->work, NULL);
    pthread_cond_init(&p->done, NULL);
    p->max = max;
    p->conn = conn;
    p->cfg = cfg;
    p->budgets = budgets;
    return p;
}

/* Stop and join the workers. Every job must have been handed back. */
static void pool_free(pool_t *p) {
    if (!p)
        return;
    pthread_mutex_lock(&p->mu);
    p->stop = true;
    pthread_cond_broadcast(&p->work);
    pthread_mutex_unlock(&p->mu);
    for (size_t i = 0; i < p->threads; i++)
        pthread_join(p->tids[i], NULL);
    pthread_mutex_destroy(&p->mu);
    pthread_cond_destroy(&p->work);
    pthread_cond_destroy(&p->done);
    free(p->tids);
    free(p);
}

static bool pool_submit(pool_t *p, job_t *j) {
    pthread_mutex_lock(&p->mu);
    /* A worker for every job waiting, up to the cap: an idle worker that has
     * not yet taken the job before this one is no worker for this one. */
    if (p->idle <= p->queued && p->threads < p->max) {
        if (pthread_create(&p->tids[p->threads], NULL, worker, p) == 0) {
            p->threads++;
            p->idle++;
        }
    }
    if (p->threads == 0) {
        pthread_mutex_unlock(&p->mu);
        return false;
    }
    j->next = NULL;
    if (p->todo_tail)
        p->todo_tail->next = j;
    else
        p->todo = j;
    p->todo_tail = j;
    p->queued++;
    p->inflight++;
    pthread_cond_signal(&p->work);
    pthread_mutex_unlock(&p->mu);
    return true;
}

/* Hand a device's due points to a worker. False when none is due or the job
 * cannot be made: the loop then reads the device itself. */
static bool submit_due(rt_t *rt, size_t index, double now) {
    tdot_device_t *dev = &rt->cfg->devices[index];
    size_t n = dev->polled ? dev->npolled : dev->npoints, due = 0;
    for (size_t k = 0; k < n; k++)
        if (poll_due(&dev->points[dev->polled ? dev->polled[k] : k], now))
            due++;
    if (due == 0)
        return false;
    job_t *j = calloc(1, sizeof *j);
    if (j) {
        j->pts = calloc(due, sizeof *j->pts);
        j->out = calloc(due, sizeof *j->out);
        j->rc = calloc(due, sizeof *j->rc);
        j->read_ms = calloc(due, sizeof *j->read_ms);
    }
    if (!j || !j->pts || !j->out || !j->rc || !j->read_ms) {
        job_free(j);
        return false;
    }
    j->index = index;
    j->now = now;
    for (size_t k = 0; k < n; k++) {
        tdot_point_t *pt = &dev->points[dev->polled ? dev->polled[k] : k];
        if (poll_due(pt, now))
            j->pts[j->n++] = pt;
    }
    rt->busy[index] = true;
    rt->jobs[index] = j;
    if (!pool_submit(rt->pool, j)) {
        rt->busy[index] = false;
        rt->jobs[index] = NULL;
        job_free(j);
        return false;
    }
    return true;
}

static void finish_pass(rt_t *rt, tdot_device_t *dev, const poll_pass_t *pass, size_t n,
                        double now);

/* Publish a finished read as the loop publishes its own, and free the device. */
static void finish_job(rt_t *rt, job_t *j) {
    tdot_device_t *dev = &rt->cfg->devices[j->index];
    poll_pass_t pass = {0};
    for (size_t k = 0; k < j->got && !pass.transport_down; k++)
        take_reading(rt, dev, j->pts[k], &j->out[k], j->rc[k], j->now, j->read_ms[k], &pass);
    size_t n = dev->polled ? dev->npolled : dev->npoints;
    finish_pass(rt, dev, &pass, n, j->now);
    double due = 0;
    for (size_t k = 0; k < n; k++) {
        const tdot_point_t *pt = &dev->points[dev->polled ? dev->polled[k] : k];
        if (!pt->subscribed && (pt->access & TDOT_ACCESS_READ) && (due == 0 || pt->next_due < due))
            due = pt->next_due;
    }
    rt->due_at[j->index] = due;
    rt->busy[j->index] = false;
    rt->jobs[j->index] = NULL;
    job_free(j);
}

/* Once a tick, from the loop: publish the oldest progress of the jobs in
 * flight for the stall watchdog, and turn a device whose job has made no
 * progress for operation_timeout and half again `degraded`, once per job. The
 * call bound should have ended any call by then; the watchdog restarts the
 * process at stall_timeout (at least twice operation_timeout), so this comes
 * first. The device's link is set again when the job returns (finish_pass). */
static void check_jobs(rt_t *rt) {
    if (!rt->jobs)
        return;
    long long now_ms = (long long)(tdot_mono() * 1000.0);
    long long limit_ms = (long long)(rt->cfg->operation_timeout_s * 1500.0);
    long long oldest = 0;
    for (size_t i = 0; i < rt->cfg->ndevices; i++) {
        job_t *j = rt->jobs[i];
        long long stamp = j ? atomic_load(&j->progress_ms) : 0;
        if (stamp == 0)
            continue; /* none, or still waiting for a worker */
        if (oldest == 0 || stamp < oldest)
            oldest = stamp;
        if (!j->degraded && limit_ms > 0 && now_ms - stamp > limit_ms) {
            tdot_device_t *dev = &rt->cfg->devices[i];
            j->degraded = true;
            logmsg("error",
                   "device %s: a read has not returned for %.1fs (operation_timeout "
                   "%.0fs): the protocol call is stuck",
                   dev->name, (double)(now_ms - stamp) / 1000.0,
                   rt->cfg->operation_timeout_s);
            publish_link(rt, dev, TDOT_LINK_DEGRADED);
        }
    }
    if (rt->progress)
        atomic_store(&rt->progress->work_ms, oldest);
}

/* Publish the reads the workers have finished; with `all`, wait until no read
 * is in flight. */
static void collect_reads(rt_t *rt, bool all) {
    pool_t *p = rt->pool;
    if (!p)
        return;
    for (;;) {
        pthread_mutex_lock(&p->mu);
        while (all && !p->finished && p->inflight > 0)
            pthread_cond_wait(&p->done, &p->mu);
        job_t *done = p->finished;
        p->finished = p->finished_tail = NULL;
        size_t taken = 0;
        for (job_t *j = done; j; j = j->next)
            taken++;
        p->inflight -= taken;
        bool more = all && p->inflight > 0;
        pthread_mutex_unlock(&p->mu);
        while (done) {
            job_t *next = done->next;
            finish_job(rt, done);
            done = next;
        }
        if (!more)
            break;
    }
}

/* Wait up to `ms` for a read in flight to return. True when reads were in
 * flight: the caller then services the broker without waiting. */
static bool pool_wait(pool_t *p, int ms) {
    if (!p)
        return false;
    pthread_mutex_lock(&p->mu);
    bool waiting = p->inflight > 0;
    if (waiting && !p->finished && ms > 0) {
        struct timespec until;
        clock_gettime(CLOCK_REALTIME, &until);
        until.tv_nsec += (long)ms * 1000000L;
        until.tv_sec += until.tv_nsec / 1000000000L;
        until.tv_nsec %= 1000000000L;
        pthread_cond_timedwait(&p->done, &p->mu, &until);
    }
    pthread_mutex_unlock(&p->mu);
    return waiting;
}

/* Wait for every read in flight and publish it: before a command writes to a
 * device, a reload replaces the configuration, or the connector stops. */
static void wait_idle(rt_t *rt) { collect_reads(rt, true); }

/* (Re)build the budgets and the busy flags for the running configuration. No
 * read may be in flight. */
static void rebuild_concurrency(rt_t *rt) {
    if (!rt->conn->concurrent_reads)
        return;
    tdot_budgets_free(rt->budgets);
    free(rt->busy);
    free(rt->due_at);
    free(rt->jobs);
    rt->budgets = tdot_budgets_new(rt->cfg, conn_endpoint, rt->conn);
    rt->busy = calloc(rt->cfg->ndevices ? rt->cfg->ndevices : 1, sizeof *rt->busy);
    rt->due_at = calloc(rt->cfg->ndevices ? rt->cfg->ndevices : 1, sizeof *rt->due_at);
    rt->jobs = calloc(rt->cfg->ndevices ? rt->cfg->ndevices : 1, sizeof *rt->jobs);
    if (rt->pool)
        rt->pool->budgets = rt->budgets;
    if (!rt->budgets || !rt->busy || !rt->due_at || !rt->jobs) {
        logmsg("warn", "out of memory for concurrent reads: devices are read one at a time");
        pool_free(rt->pool);
        rt->pool = NULL;
        tdot_budgets_free(rt->budgets);
        rt->budgets = NULL;
        free(rt->busy);
        rt->busy = NULL;
        free(rt->due_at);
        rt->due_at = NULL;
        free(rt->jobs);
        rt->jobs = NULL;
        return;
    }
    if (!rt->pool) {
        rt->pool = pool_new(rt->conn, rt->cfg, rt->budgets);
        if (!rt->pool)
            logmsg("warn", "cannot start the read workers: devices are read one at a time");
    }
}

/* Whether device `index` has a read in flight. */
static bool is_busy(const rt_t *rt, size_t index) { return rt->busy && rt->busy[index]; }

/* After a device's poll pass: close the measurements, judge the points, and
 * set the link from what the pass saw. */
static void finish_pass(rt_t *rt, tdot_device_t *dev, const poll_pass_t *pass, size_t n,
                        double now) {
    end_of_pass(rt);
    if (pass->polled > 0)
        judge_pass(dev, dev->polled, n, !pass->transport_down && pass->bad < pass->polled);
    if (pass->transport_down) {
        /* Before link_lost puts the pushed points back on the poll. */
        skip_unread(dev, n, now);
        link_lost(rt, dev);
        return;
    }
    if (pass->polled == 0)
        return;
    /* Any good reading is a healthy read (§8). A whole pass of bad samples
     * speaks against the transport as a failure does, as in Rust -- some
     * modules report a dead transport that way -- unless push delivery is
     * live on the device: that proves the transport works, and a reconnect
     * would only tear it down (a polled node that does not exist beside
     * subscribed ones). Then the device is `degraded` and nothing more. */
    if (pass->bad < pass->polled)
        link_healthy(rt, dev);
    else if (dev->npushed == 0)
        link_lost(rt, dev);
    else if (dev->link == TDOT_LINK_CONNECTED)
        publish_link(rt, dev, TDOT_LINK_DEGRADED);
}

/* Run one connector to completion. Assumes the mosquitto library is already
 * initialised and the signal handlers are installed by the caller, so it is
 * safe to call from one of several worker threads (each owns its own
 * connector, config and mosquitto client). A SIGHUP makes it re-read its
 * config file and apply what changed (reload_from_file). */
static int run_connector(tdot_connector_t *conn, tdot_config_t *cfg,
                         const tdot_run_opts_t *opts, progress_t *progress,
                         run_ctl_t *ctl) {
    rt_t rt = {.tick_ms = TICK_MS,
               .wait_ms = TICK_MS,
               .conn = conn,
               .cfg = cfg,
               .output = opts->output,
               .progress = progress};
    char err[256];

    if (tdot_connector_configure(conn, cfg, err, sizeof err) != 0) {
        logmsg("error", "configure failed: %s", err);
        return -1;
    }

    /* Say where a device's points came from when it references point libraries
     * (contract §3.4): with the list in another file, "which points did I
     * actually get" is the first question a misconfiguration raises. */
    for (size_t i = 0; i < cfg->ndevices; i++) {
        const tdot_device_t *dev = &cfg->devices[i];
        if (!dev->npoints_from)
            continue;
        char refs[512] = "";
        size_t used = 0;
        for (size_t j = 0; j < dev->npoints_from && used < sizeof refs - 1; j++)
            used += (size_t)snprintf(refs + used, sizeof refs - used, "%s%s",
                                     used ? ", " : "", dev->points_from[j]);
        logmsg("info", "device %s: %zu point(s) resolved from point librar%s %s",
               dev->name, dev->npoints, dev->npoints_from == 1 ? "y" : "ies", refs);
    }

    if (rt.output == TDOT_OUTPUT_MQTT) {
        char client_id[128];
        snprintf(client_id, sizeof client_id, "%s-%s", cfg->service_name,
                 cfg->protocol);
        rt.mosq = mosquitto_new(client_id, true, &rt);
        mosquitto_message_callback_set(rt.mosq, on_message);
        mosquitto_connect_callback_set(rt.mosq, on_connect);
        set_last_will(rt.mosq, cfg->service_name);
        if (mosquitto_connect(rt.mosq, cfg->mqtt_host, cfg->mqtt_port, 60) !=
            MOSQ_ERR_SUCCESS) {
            logmsg("error", "cannot connect to MQTT broker %s:%d",
                   cfg->mqtt_host, cfg->mqtt_port);
            mosquitto_destroy(rt.mosq);
            return -1;
        }
        rt.mqtt_up = true;
        subscribe_commands(&rt);
        logmsg("info", "connected to MQTT broker %s:%d", cfg->mqtt_host,
               cfg->mqtt_port);

        publish_health(&rt, "up");
        publish_capabilities(&rt);
        rebuild_batcher(&rt);
    }

    /* Arm the watchdog before the first protocol call, not at the top of the
     * loop: the initial connect is itself a protocol call that can wedge (a
     * route that blackholes SYN blocks for the OS TCP timeout, far longer than
     * any response timeout), and a heartbeat left at 0 reads as "not running
     * yet" and would never fire. */
    if (rt.progress)
        atomic_store(&rt.progress->beat_ms, (long long)(tdot_mono() * 1000.0));

    /* Initial connect for all devices. */
    for (size_t i = 0; i < cfg->ndevices; i++)
        connect_device(&rt, &cfg->devices[i], true);
    rebuild_concurrency(&rt);

    double deadline =
        opts->duration_s > 0 ? tdot_mono() + opts->duration_s : 0;
    /* The reload generation this connector has acted on: the one current
     * before its file was read, so a reload requested since is applied now. */
    unsigned seen_gen = ctl ? ctl->start_gen : atomic_load(&g_reload_gen);
    int result = RUN_STOPPED;

    while (!stop_requested(ctl)) {
        double now = tdot_mono();
        if (deadline > 0 && now >= deadline)
            break;

        unsigned gen = atomic_load(&g_reload_gen);
        if (gen != seen_gen) {
            seen_gen = gen;
            if (reload_from_file(&rt, ctl && ctl->can_restart) == RELOAD_RESTART) {
                result = RUN_RESTART;
                break;
            }
            now = tdot_mono(); /* applying a reload reconnects the devices */
        }

        beat(&rt);

        collect_reads(&rt, false);
        check_jobs(&rt);
        for (size_t i = 0; i < cfg->ndevices && !stop_requested(ctl); i++) {
            tdot_device_t *dev = &cfg->devices[i];
            /* A read in flight: its result is published when it returns. */
            if (is_busy(&rt, i))
                continue;
            /* Not polled while a reconnect is pending (§8.1). */
            if (dev->reconnect_pending) {
                if (now < dev->reconnect_at)
                    continue;
                connect_device(&rt, dev, false);
                if (dev->reconnect_pending)
                    continue;
            }
            /* A dead subscription beside polled points is re-armed on the
             * transport the polls keep using; if that fails the points stay
             * on the poll (arm_subscriptions), as in Rust. */
            if (dev->resubscribe_at > 0 && now >= dev->resubscribe_at) {
                dev->resubscribe_at = 0;
                arm_subscriptions(&rt, dev);
            }
            /* A worker reads it (§5.6); its drain waits for the next pass. */
            if (rt.pool && now >= rt.due_at[i] && submit_due(&rt, i, now))
                continue;
            poll_pass_t pass = {0};
            /* Only the polled points (schedule.h), not every point. */
            size_t n = dev->polled ? dev->npolled : dev->npoints;
            if (rt.pool) {
                /* Read by the workers: nothing is due here until due_at. */
            } else if (!conn->read_points || !poll_batched(&rt, dev, now, &pass)) {
                /* A module that reads one point per call: the pass over the device is
                 * its read call (contract §5.4), timed at its first read's completion,
                 * so the pass batches into one measurement as a read_points call does. */
                double read_ms = 0;
                for (size_t k = 0; k < n && !pass.transport_down; k++) {
                    tdot_point_t *pt = &dev->points[dev->polled ? dev->polled[k] : k];
                    if (!poll_due(pt, now))
                        continue;
                    tdot_sample_t s;
                    tdot_sample_init(&s);
                    int rc = conn->read_point(conn, dev, pt, &s);
                    if (read_ms == 0)
                        read_ms = tdot_now_ms();
                    beat(&rt);
                    take_reading(&rt, dev, pt, &s, rc, now, read_ms, &pass);
                }
            }
            finish_pass(&rt, dev, &pass, n, now);
            if (pass.transport_down)
                continue;

            /* Hand over whatever the module received by push since the last
             * tick. Only the drain's transport verdict feeds the link state:
             * pushed samples are value changes, so their absence says nothing
             * about the link (a quiet signal is normal), which is why they do
             * not drive the degraded/connected transitions above. */
            if (rt.conn->drain_subscriptions) {
                if (dev->npushed > 0) {
                    sink_ctx_t sink = {.rt = &rt, .read_ms = tdot_now_ms()};
                    int drained = rt.conn->drain_subscriptions(rt.conn, dev, push_sink, &sink);
                    end_of_pass(&rt);
                    /* A push-only device: the drain is all that judges its
                     * link. One that also has polled points: its reads judge
                     * the link, and a dead subscription is re-armed on its
                     * own (contract §8.1), its points polled meanwhile. */
                    bool polled = dev->polled ? dev->npolled > 0 : dev->npoints > 0;
                    if (drained == 0 && !polled)
                        link_healthy(&rt, dev);
                    else if (drained != 0 && !polled)
                        link_lost(&rt, dev);
                    else if (drained != 0) {
                        logmsg("warn",
                               "device %s: push delivery is down; polling its points "
                               "and re-subscribing in %.0fs",
                               dev->name, BACKOFF_INITIAL_S);
                        clear_subscriptions(&rt, dev);
                        dev->resubscribe_at = tdot_mono() + BACKOFF_INITIAL_S;
                    }
                }
            }
        }

        collect_reads(&rt, false);
        report_pass(&rt, ctl);

        /* Grouped output: the frames that ended and the samples due, and a
         * wait no longer than until the next of them. */
        rt.wait_ms = rt.tick_ms;
        /* With reads in flight, wait for the first of them to return rather
         * than on the broker's socket alone (pool_wait), in slices short
         * enough that a command is still handled promptly. */
        if (pool_wait(rt.pool, rt.wait_ms < 20 ? rt.wait_ms : 20))
            rt.wait_ms = 0;
        if (rt.batcher) {
            tdot_batcher_due(rt.batcher, mono_ns(), tdot_now_ms(), publish_measurement, &rt);
            long long next = tdot_batcher_next_deadline(rt.batcher);
            if (next >= 0) {
                long long ms = (next - mono_ns() + 999999) / 1000000;
                if (ms < rt.wait_ms)
                    rt.wait_ms = ms < 0 ? 0 : (int)ms;
            }
        }

        if (rt.output == TDOT_OUTPUT_MQTT)
            mqtt_service(&rt);
        else {
            struct timespec ts = {.tv_sec = 0, .tv_nsec = rt.tick_ms * 1000000L};
            nanosleep(&ts, NULL);
        }
    }

    logmsg("info", "shutting down");
    wait_idle(&rt);
    pool_free(rt.pool);
    tdot_budgets_free(rt.budgets);
    free(rt.busy);
    free(rt.due_at);
    free(rt.jobs);
    if (rt.batcher)
        tdot_batcher_flush_all(rt.batcher, publish_measurement, &rt);
    for (size_t i = 0; i < cfg->ndevices; i++)
        conn->disconnect_device(conn, &cfg->devices[i]);
    if (rt.output == TDOT_OUTPUT_MQTT) {
        publish_health(&rt, "down");
        mosquitto_loop(rt.mosq, 100, 1); /* flush */
        mosquitto_disconnect(rt.mosq);
        mosquitto_destroy(rt.mosq);
    }
    free(rt.batch);
    free(rt.batch_out);
    free(rt.batch_rc);
    tdot_batcher_free(rt.batcher);
    return result;
}

static void install_signal_handlers(void) {
    struct sigaction sa = {.sa_handler = on_signal};
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGTERM, &sa, NULL);
    struct sigaction hup = {.sa_handler = on_hangup};
    sigaction(SIGHUP, &hup, NULL);
}

/* ---- stall watchdog ------------------------------------------------------- */

/* The watchdog's view of the running connectors: the heartbeat slot of each.
 * Connectors come and go on a reload, so the supervisor adds and removes slots
 * while the watchdog thread reads them, under `lock`. */
typedef struct {
    pthread_mutex_t lock;
    progress_t **slots;
    size_t n, cap;
} watchdog_t;

/* Exit code used when the watchdog fires, so an operator reading `systemctl
 * status` can tell a wedged connector from a config error (which exits 1). */
#define TDOT_EXIT_STALLED 70

static void watchdog_add(watchdog_t *wd, progress_t *slot) {
    pthread_mutex_lock(&wd->lock);
    if (wd->n == wd->cap) {
        wd->cap = wd->cap ? wd->cap * 2 : 8;
        wd->slots = realloc(wd->slots, wd->cap * sizeof *wd->slots);
    }
    wd->slots[wd->n++] = slot;
    pthread_mutex_unlock(&wd->lock);
}

static void watchdog_remove(watchdog_t *wd, progress_t *slot) {
    pthread_mutex_lock(&wd->lock);
    for (size_t i = 0; i < wd->n; i++)
        if (wd->slots[i] == slot) {
            wd->slots[i] = wd->slots[--wd->n];
            break;
        }
    pthread_mutex_unlock(&wd->lock);
}

/* Start a thread with SIGINT, SIGTERM and SIGHUP blocked in it, so those always
 * land on the supervising thread: a signal handled on a connector thread would
 * interrupt the protocol library's I/O there (a reload must not turn into a
 * failed read). */
static int start_thread(pthread_t *thread, void *(*fn)(void *), void *arg) {
    sigset_t block, old;
    sigemptyset(&block);
    sigaddset(&block, SIGINT);
    sigaddset(&block, SIGTERM);
    sigaddset(&block, SIGHUP);
    pthread_sigmask(SIG_BLOCK, &block, &old);
    int rc = pthread_create(thread, NULL, fn, arg);
    pthread_sigmask(SIG_SETMASK, &old, NULL);
    return rc;
}

long long tdot_runtime_progress_ms(long long beat_ms, long long work_ms) {
    if (beat_ms == 0)
        return 0; /* the loop has not started: nothing to measure yet */
    return work_ms > 0 && work_ms < beat_ms ? work_ms : beat_ms;
}

double tdot_runtime_stall_idle(long long beat_ms, long long now_ms,
                               double limit_s) {
    if (limit_s <= 0)
        return -1.0; /* watchdog disabled for this connector */
    if (beat_ms == 0)
        return -1.0; /* loop has not started ticking yet */
    double idle_s = (double)(now_ms - beat_ms) / 1000.0;
    return idle_s >= limit_s ? idle_s : -1.0;
}

double tdot_runtime_watchdog_period(const double *limits, size_t n) {
    /* Check often enough to react within a quarter of the tightest limit, but
     * never busier than twice a second nor lazier than every 10s -- the same
     * shape as the Rust watchdog's period. */
    double tightest = 0;
    for (size_t i = 0; i < n; i++)
        if (limits[i] > 0 && (tightest == 0 || limits[i] < tightest))
            tightest = limits[i];
    if (tightest == 0)
        return 0;
    double period = tightest / 4;
    if (period < 0.5)
        period = 0.5;
    if (period > 10.0)
        period = 10.0;
    return period;
}

static void *watchdog_main(void *arg) {
    watchdog_t *wd = arg;
    double slept = 0;
    while (!atomic_load(&g_stop_threads)) {
        /* Sleep in short slices rather than one long nap: the check only needs
         * to happen every `period`, but shutdown must not wait for it. A single
         * nanosleep(period) would hold the process open for up to 10s after the
         * workers have finished. */
        struct timespec ts = {.tv_sec = 0, .tv_nsec = TICK_MS * 1000000L};
        nanosleep(&ts, NULL);
        slept += TICK_MS / 1000.0;

        pthread_mutex_lock(&wd->lock);
        /* The period follows the connectors running now: a reload starts and
         * stops them. */
        double *limits = calloc(wd->n ? wd->n : 1, sizeof *limits);
        double period = 0;
        if (limits) {
            for (size_t i = 0; i < wd->n; i++)
                limits[i] = wd->slots[i]->limit_s;
            period = tdot_runtime_watchdog_period(limits, wd->n);
            free(limits);
        }
        if (period > 0 && slept >= period) {
            slept = 0;
            long long now_ms = (long long)(tdot_mono() * 1000.0);
            for (size_t i = 0; i < wd->n; i++) {
                progress_t *p = wd->slots[i];
                double idle_s = tdot_runtime_stall_idle(
                    tdot_runtime_progress_ms(atomic_load(&p->beat_ms),
                                             atomic_load(&p->work_ms)),
                    now_ms, p->limit_s);
                if (idle_s < 0)
                    continue;
                logmsg("error",
                       "%s: no progress for %.0fs (connector.stall_timeout "
                       "%.0fs): a protocol call is not returning, restarting "
                       "the process",
                       p->name, idle_s, p->limit_s);
                /* The loop cannot rescue itself -- the hang is inside it -- and
                 * a pthread blocked in a protocol library cannot be safely
                 * cancelled, so the whole process goes down and the service
                 * manager brings it back (Restart=always). Exiting also drops
                 * the MQTT connection, which makes the broker publish the
                 * retained last-will health "down" -- the same observable
                 * outcome as the Rust runtime cancelling the connector. _exit()
                 * rather than exit(): no atexit handler should run while
                 * another thread is wedged. */
                fflush(NULL);
                _exit(TDOT_EXIT_STALLED);
            }
        }
        pthread_mutex_unlock(&wd->lock);
    }
    return NULL;
}

/* Whether the stall watchdog guards the connectors: only the long-running
 * service. A `run --duration` or stdout invocation is a foreground one-shot
 * whose caller is watching it. */
static bool watchdog_wanted(const tdot_run_opts_t *opts) {
    return opts->output == TDOT_OUTPUT_MQTT && opts->duration_s <= 0;
}

int tdot_runtime_run(tdot_connector_t *conn, tdot_config_t *cfg,
                     const tdot_run_opts_t *opts) {
    if (opts->output == TDOT_OUTPUT_MQTT)
        mosquitto_lib_init();
    install_signal_handlers();

    progress_t slot = {.beat_ms = 0,
                       .limit_s = watchdog_wanted(opts) ? cfg->stall_timeout_s : 0,
                       .name = cfg->path ? cfg->path : cfg->protocol};
    watchdog_t wd = {.lock = PTHREAD_MUTEX_INITIALIZER};
    pthread_t wd_thread;
    bool watching = false;
    if (slot.limit_s > 0) {
        watchdog_add(&wd, &slot);
        watching = start_thread(&wd_thread, watchdog_main, &wd) == 0;
    } else {
        logmsg("info", "stall watchdog disabled (connector.stall_timeout = 0)");
    }

    /* The connector runs on this caller's thread, with the connector it was
     * given, so a reload that needs a restart is reported, not applied. */
    run_ctl_t ctl = {.can_restart = false, .start_gen = atomic_load(&g_reload_gen)};
    int rc = run_connector(conn, cfg, opts, &slot, &ctl);

    if (watching) {
        atomic_store(&g_stop_threads, 1); /* wake the watchdog out of its sleep loop */
        pthread_join(wd_thread, NULL);
    }
    free(wd.slots);
    if (opts->output == TDOT_OUTPUT_MQTT)
        mosquitto_lib_cleanup();
    return rc == RUN_FAILED ? -1 : 0;
}

/* ---- multi-connector supervisor ------------------------------------------- */

/* One process runs every connector config found in a directory, each in its
 * own thread (mirrors the Rust runtime's single-service model). The calling
 * thread supervises them: it restarts a connector whose reload needs it, and
 * on a reload stops the connectors of files that are gone, starts one for each
 * new file and tries the configs that could not start again. */

typedef struct {
    char *path;
    const tdot_run_opts_t *opts;
    tdot_connector_t *conn; /* NULL while not running */
    tdot_config_t *cfg;
    /* One watchdog slot per connector, each with its own stall_timeout, so a
     * slow serial bus and a fast TCP one can be bounded differently. */
    progress_t progress;
    run_ctl_t ctl;
    pthread_t thread;
    bool running;     /* a thread was started and has not been joined */
    _Atomic int done; /* set by the thread once run_connector returned */
    int rc;           /* run_connector's result, valid once done */
    double retry_at;  /* when a connector that is not running is tried again; 0: never */
} worker_t;

static void *worker_main(void *arg) {
    worker_t *w = arg;
    w->rc = run_connector(w->conn, w->cfg, w->opts, &w->progress, &w->ctl);
    atomic_store(&w->done, 1);
    return NULL;
}

static worker_t *worker_new(const char *path, const tdot_run_opts_t *opts) {
    worker_t *w = calloc(1, sizeof *w);
    w->path = strdup(path);
    w->opts = opts;
    return w;
}

/* TEDGE_DOT_RESTART_DELAY (whole seconds, default 5): how long a connector
 * that could not start, or failed, waits before it is tried again; a reload
 * tries it at once. Mirrors restart_delay_from_env in the Rust binary. */
static double restart_delay_s(void) {
    const char *v = getenv("TEDGE_DOT_RESTART_DELAY");
    if (v) {
        const char *p = *v == '+' ? v + 1 : v;
        bool digits = *p != '\0';
        for (const char *c = p; *c && digits; c++)
            digits = *c >= '0' && *c <= '9';
        if (digits)
            return strtod(p, NULL);
    }
    return 5;
}

/* Remember that the worker's connector is not running and when to try it
 * again: after the restart delay, or on the next reload. */
static void worker_retry_later(worker_t *w) {
    double delay = restart_delay_s();
    w->retry_at = tdot_mono() + delay;
    logmsg("info", "%s: trying its connector again in %.0fs, or on reload", w->path, delay);
}

/* Load the worker's config and start its connector thread. A config that
 * cannot be used is logged and the worker left stopped, to be tried again
 * (worker_retry_later). */
static bool worker_start(worker_t *w, watchdog_t *wd) {
    /* Before the file is read: see run_ctl_t.start_gen. */
    w->ctl.start_gen = atomic_load(&g_reload_gen);
    char err[256];
    tdot_config_t *cfg = tdot_config_load(w->path, err, sizeof err);
    if (!cfg) {
        logmsg("error", "%s", err);
        worker_retry_later(w);
        return false;
    }
    tdot_connector_t *conn = tdot_connector_factory(cfg->protocol);
    if (!conn) {
        logmsg("error", "%s: unknown protocol '%s'", w->path, cfg->protocol);
        tdot_config_free(cfg);
        worker_retry_later(w);
        return false;
    }
    w->cfg = cfg;
    w->conn = conn;
    w->progress.beat_ms = 0;
    w->progress.work_ms = 0;
    w->progress.limit_s = watchdog_wanted(w->opts) ? cfg->stall_timeout_s : 0;
    w->progress.name = w->path;
    w->ctl.stop = 0;
    w->ctl.can_restart = true;
    w->done = 0;
    if (start_thread(&w->thread, worker_main, w) != 0) {
        logmsg("error", "%s: cannot start a connector thread", w->path);
        conn->destroy(conn);
        tdot_config_free(cfg);
        w->conn = NULL;
        w->cfg = NULL;
        worker_retry_later(w);
        return false;
    }
    w->running = true;
    w->retry_at = 0;
    watchdog_add(wd, &w->progress);
    logmsg("info", "loaded %s (%s)", w->path, cfg->protocol);
    return true;
}

/* Wait for the worker's thread (it has returned, or been asked to stop) and
 * release its connector. */
static void worker_join(worker_t *w, watchdog_t *wd) {
    if (!w->running)
        return;
    pthread_join(w->thread, NULL);
    w->running = false;
    watchdog_remove(wd, &w->progress);
    w->conn->destroy(w->conn);
    tdot_config_free(w->cfg);
    w->conn = NULL;
    w->cfg = NULL;
}

static void worker_free(worker_t *w) {
    free(w->path);
    free(w);
}

typedef struct {
    worker_t **items;
    size_t n, cap;
} workers_t;

static void workers_push(workers_t *ws, worker_t *w) {
    if (ws->n == ws->cap) {
        ws->cap = ws->cap ? ws->cap * 2 : 8;
        ws->items = realloc(ws->items, ws->cap * sizeof *ws->items);
    }
    ws->items[ws->n++] = w;
}

/* Mirrors the Rust supervisor's warnings: instances sharing a service_name
 * take over each other's MQTT session, and two of one protocol defining the
 * same device both own it -- both act on its commands, racing each other's
 * results. Checked over the running connectors, at start and after a reload. */
static void warn_duplicates(const workers_t *ws) {
    for (size_t i = 0; i < ws->n; i++) {
        const worker_t *wi = ws->items[i];
        if (!wi->running)
            continue;
        for (size_t j = i + 1; j < ws->n; j++) {
            const worker_t *wj = ws->items[j];
            if (!wj->running)
                continue;
            tdot_config_t *a = wi->cfg, *b = wj->cfg;
            if (strcmp(a->service_name, b->service_name) == 0)
                logmsg("warn",
                       "configs %s and %s share service_name '%s'; give each "
                       "connector a unique service_name or they will steal "
                       "each other's MQTT session",
                       wi->path, wj->path, a->service_name);
            if (strcmp(a->protocol, b->protocol) != 0)
                continue;
            for (size_t x = 0; x < a->ndevices; x++)
                if (tdot_config_device(b, a->devices[x].name))
                    logmsg("warn",
                           "configs %s and %s both define %s device '%s'; "
                           "define each device in one config only or both "
                           "will answer its commands",
                           wi->path, wj->path, a->protocol, a->devices[x].name);
        }
    }
}

/* A reload (SIGHUP), from the supervisor's side: list the config paths again
 * (when the caller can), stop the connectors whose file is gone, try the
 * configs that could not start again, and start a connector for every new
 * file. The running connectors re-read their own files -- run_connector
 * watches the same generation. */
static void supervise_reload(workers_t *ws, const tdot_run_opts_t *opts,
                             watchdog_t *wd) {
    char **paths = NULL;
    size_t npaths = 0;
    bool listed = false;
    if (opts->discover) {
        if (opts->discover(opts->discover_ctx, &paths, &npaths) == 0)
            listed = true;
        else
            logmsg("error", "reload: cannot list the config paths; the "
                            "running connectors are unchanged");
    }

    if (listed) {
        for (size_t i = 0; i < ws->n;) {
            worker_t *w = ws->items[i];
            bool wanted = false;
            for (size_t j = 0; j < npaths && !wanted; j++)
                wanted = strcmp(paths[j], w->path) == 0;
            if (wanted) {
                i++;
                continue;
            }
            logmsg("info", "%s is gone; stopping its connector", w->path);
            atomic_store(&w->ctl.stop, 1);
            worker_join(w, wd);
            worker_free(w);
            memmove(&ws->items[i], &ws->items[i + 1],
                    (ws->n - i - 1) * sizeof *ws->items);
            ws->n--;
        }
    }

    for (size_t i = 0; i < ws->n; i++)
        if (!ws->items[i]->running)
            worker_start(ws->items[i], wd);

    if (listed) {
        for (size_t j = 0; j < npaths; j++) {
            bool known = false;
            for (size_t i = 0; i < ws->n && !known; i++)
                known = strcmp(ws->items[i]->path, paths[j]) == 0;
            if (!known) {
                logmsg("info", "new config %s; starting its connector", paths[j]);
                worker_t *w = worker_new(paths[j], opts);
                workers_push(ws, w);
                worker_start(w, wd);
            }
        }
        for (size_t j = 0; j < npaths; j++)
            free(paths[j]);
        free(paths);
    }
    warn_duplicates(ws);
}

int tdot_runtime_run_configs(const char *const *paths, size_t npaths,
                             const tdot_run_opts_t *opts) {
    if (npaths == 0 && !opts->discover) {
        logmsg("error", "no connector configs to run");
        return -1;
    }
    /* First of all, so a SIGHUP while starting up is a reload request rather
     * than the signal's default action, which terminates the process. */
    install_signal_handlers();
    /* The reload generation the supervisor has acted on, taken before any
     * config is read, so a reload requested while the connectors start is
     * still acted on once they have. */
    unsigned seen_gen = atomic_load(&g_reload_gen);
    if (opts->output == TDOT_OUTPUT_MQTT)
        mosquitto_lib_init();

    /* With `discover` this is the service, and it runs until it is stopped or
     * --duration elapses, as the Rust build does: a connector that cannot start
     * or fails -- at start-up, or restarting after a reload -- is tried again
     * after the restart delay and on every reload, rather than ending the
     * process when it was the last one running. */
    bool service = opts->discover != NULL;
    double deadline = opts->duration_s > 0 ? tdot_mono() + opts->duration_s : 0;

    watchdog_t wd = {.lock = PTHREAD_MUTEX_INITIALIZER};
    workers_t ws = {0};
    size_t started = 0;
    for (size_t i = 0; i < npaths; i++) {
        worker_t *w = worker_new(paths[i], opts);
        workers_push(&ws, w);
        if (worker_start(w, &wd))
            started++;
    }
    warn_duplicates(&ws);

    int rc = 0;
    pthread_t wd_thread;
    bool watching = false;
    if (started == 0) {
        if (npaths == 0)
            logmsg("warn", "no connector configs found in %s -- idle; add configs, then "
                           "reload (SIGHUP) or let the change be detected",
                   opts->discover_ctx ? (const char *)opts->discover_ctx : "the config path");
        else {
            logmsg("error", "no valid connector configs");
            rc = -1;
        }
        if (!service)
            goto out;
    }
    if (watchdog_wanted(opts))
        watching = start_thread(&wd_thread, watchdog_main, &wd) == 0;

    /* The service also reloads when the files a reload reads change (see
     * watch.h), polled on this loop's tick; the reload itself is the SIGHUP
     * path below. TEDGE_DOT_CONFIG_WATCH_INTERVAL=0 turns it off. */
    tdot_watch_t *files = NULL;
    double watch_s = 0, next_watch = 0;
    if (service && opts->no_watch) {
        logmsg("info", "config file watching is off (--no-watch): changes are applied on "
                       "SIGHUP only");
    } else if (service) {
        char warning[256];
        watch_s = tdot_watch_interval(getenv(TDOT_WATCH_INTERVAL_ENV), warning, sizeof warning);
        if (warning[0])
            logmsg("warn", "%s", warning);
        if (watch_s > 0) {
            files = tdot_watch_new(opts->discover, opts->discover_ctx);
            next_watch = tdot_mono() + watch_s;
        }
    }

    while (!g_stop) {
        struct timespec ts = {.tv_sec = 0, .tv_nsec = TICK_MS * 1000000L};
        nanosleep(&ts, NULL);
        double now = tdot_mono();
        if (service && deadline > 0 && now >= deadline)
            break;

        /* Reap the connectors that returned -- restart one whose reload needs
         * it, remember a failure -- and try again the ones whose retry is due. */
        size_t alive = 0;
        for (size_t i = 0; i < ws.n && !g_stop; i++) {
            worker_t *w = ws.items[i];
            if (w->running && atomic_load(&w->done)) {
                int wrc = w->rc;
                worker_join(w, &wd);
                if (wrc == RUN_RESTART) {
                    logmsg("info", "restarting the connector of %s", w->path);
                    if (!worker_start(w, &wd))
                        rc = -1;
                } else if (wrc == RUN_FAILED) {
                    rc = -1;
                    worker_retry_later(w);
                }
            } else if (service && !w->running && w->retry_at > 0 && now >= w->retry_at) {
                worker_start(w, &wd);
            }
            if (w->running)
                alive++;
        }
        /* Without `discover`, every connector having stopped -- the --duration
         * elapsed, or none could keep running -- leaves nothing to do. */
        if (alive == 0 && !service)
            break;

        if (files && now >= next_watch) {
            next_watch = now + watch_s;
            char changed[1024];
            if (tdot_watch_poll(files, changed, sizeof changed)) {
                logmsg("info", "config change detected (%s): reloading the connector configs",
                       changed);
                /* Exactly what SIGHUP does: the connectors re-read their files. */
                atomic_fetch_add(&g_reload_gen, 1);
            }
        }

        unsigned gen = atomic_load(&g_reload_gen);
        if (gen != seen_gen) {
            seen_gen = gen;
            supervise_reload(&ws, opts, &wd);
            /* The configs may now reference other point libraries. */
            if (files)
                tdot_watch_rebuild(files);
        }
    }
    tdot_watch_free(files);

out:
    /* Stop whatever still runs (a signal already stopped every connector;
     * this covers leaving the loop any other way) and wait for it. */
    for (size_t i = 0; i < ws.n; i++)
        atomic_store(&ws.items[i]->ctl.stop, 1);
    for (size_t i = 0; i < ws.n; i++) {
        worker_t *w = ws.items[i];
        if (w->running) {
            pthread_join(w->thread, NULL);
            if (w->rc == RUN_FAILED)
                rc = -1;
            w->running = false;
            watchdog_remove(&wd, &w->progress);
            w->conn->destroy(w->conn);
            tdot_config_free(w->cfg);
        }
        worker_free(w);
    }
    if (watching) {
        atomic_store(&g_stop_threads, 1); /* wake the watchdog out of its sleep loop */
        pthread_join(wd_thread, NULL);
    }
    free(ws.items);
    free(wd.slots);
    if (opts->output == TDOT_OUTPUT_MQTT)
        mosquitto_lib_cleanup();
    /* The service was stopped as asked (a signal, --duration): a connector
     * that failed on the way was retried and logged, and does not make the stop
     * a failure -- `systemctl stop` would otherwise leave the unit "failed".
     * The Rust build exits 0 the same way. */
    if (service)
        return 0;
    return rc;
}
