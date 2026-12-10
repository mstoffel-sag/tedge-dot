/* After a reconnect, grouped output (contract §5.5) treats the device as stale
 * until it delivers a good reading again, as the Rust runtime does: a
 * `grouping.by = "sample"` device must not republish the values it held from
 * before the link dropped, newly stamped, until its next poll. Drives the
 * runtime's own connect, transport-down and sample paths, with MQTT publishes
 * captured instead of sent (no broker needed). */
#include <stdio.h>
#include <mosquitto.h>

static int test_publish(struct mosquitto *mosq, int *mid, const char *topic, int len,
                        const void *payload, int qos, bool retain);

#define mosquitto_publish test_publish
#include "../sdk/src/runtime.c"
#undef mosquitto_publish

static int failures;

#define CHECK(cond, ...)                                                       \
    do {                                                                       \
        if (!(cond)) {                                                         \
            failures++;                                                        \
            printf("FAIL %s:%d: ", __FILE__, __LINE__);                        \
            printf(__VA_ARGS__);                                               \
            printf("\n");                                                      \
        }                                                                      \
    } while (0)

/* The measurements published since the last reset, and the last one. */
static int measurements;
static char last_measurement[512];

static int test_publish(struct mosquitto *mosq, int *mid, const char *topic, int len,
                        const void *payload, int qos, bool retain) {
    (void)mosq, (void)mid, (void)len, (void)qos;
    if (!retain && strstr(topic, "///m/")) {
        measurements++;
        snprintf(last_measurement, sizeof last_measurement, "%s", (const char *)payload);
    }
    return MOSQ_ERR_SUCCESS;
}

static int fake_configure(tdot_connector_t *self, tdot_config_t *cfg, char *err,
                          size_t len) {
    (void)self, (void)cfg, (void)err, (void)len;
    return 0;
}

static int fake_connect(tdot_connector_t *self, tdot_device_t *dev, char *err, size_t len) {
    (void)self, (void)dev, (void)err, (void)len;
    return 0;
}

static void fake_disconnect(tdot_connector_t *self, tdot_device_t *dev) {
    (void)self, (void)dev;
}

/* A good reading of point `pt` with `value`, through the runtime's sample path. */
static void read_value(rt_t *rt, tdot_device_t *dev, tdot_point_t *pt, double value) {
    tdot_sample_t s;
    tdot_sample_init(&s);
    s.value.kind = TDOT_VAL_NUM;
    s.value.num = value;
    emit_sample(rt, dev, pt, &s, tdot_now_ms());
}

int main(void) {
    char path[] = "/tmp/tdot-stale-reconnect-XXXXXX";
    int fd = mkstemp(path);
    if (fd < 0) {
        perror("mkstemp");
        return 1;
    }
    FILE *fp = fdopen(fd, "w");
    fputs("[connector]\nprotocol = \"fake\"\npoll_interval = \"60s\"\noutput = \"group\"\n"
          "[[device]]\nname = \"d\"\nprotocol_address = {}\n"
          "grouping = { by = \"sample\", every = \"1s\" }\n"
          "  [[device.point]]\n  id = \"a\"\n  datatype = \"float64\"\n  address = {}\n",
          fp);
    fclose(fp);
    char err[256];
    tdot_config_t *cfg = tdot_config_load(path, err, sizeof err);
    unlink(path);
    if (!cfg) {
        fprintf(stderr, "%s\n", err);
        return 1;
    }
    tdot_connector_t conn = {.protocol = "fake",
                             .configure = fake_configure,
                             .connect_device = fake_connect,
                             .disconnect_device = fake_disconnect};
    rt_t rt = {.cfg = cfg, .conn = &conn, .output = TDOT_OUTPUT_MQTT};
    rebuild_batcher(&rt);
    CHECK(rt.batcher != NULL, "grouped output must build a batcher");
    tdot_device_t *dev = &cfg->devices[0];
    tdot_point_t *pt = &dev->points[0];
    long long t = mono_ns();
    const long long second = 1000000000LL;

    connect_device(&rt, dev, true);
    read_value(&rt, dev, pt, 1);
    measurements = 0;
    tdot_batcher_due(rt.batcher, t += 2 * second, tdot_now_ms(), publish_measurement, &rt);
    CHECK(measurements == 1 && strstr(last_measurement, "\"a\":1"),
          "a connected device samples its value: %d measurement(s), last %s", measurements,
          last_measurement);

    /* The link drops and comes back; nothing has been read since. */
    link_lost(&rt, dev);
    CHECK(dev->link == TDOT_LINK_DEGRADED && dev->reconnect_pending,
          "a lost link is degraded and waits for its reconnect");
    connect_device(&rt, dev, false);
    /* §8.1: the reconnect alone does not make it `connected`. */
    CHECK(!dev->reconnect_pending && dev->link == TDOT_LINK_DEGRADED,
          "the device reconnected and waits for a healthy read");
    measurements = 0;
    tdot_batcher_due(rt.batcher, t += 2 * second, tdot_now_ms(), publish_measurement, &rt);
    CHECK(measurements == 0,
          "after a reconnect the value from before the outage must not be sampled again: "
          "%d measurement(s), last %s",
          measurements, last_measurement);

    /* The first good reading vouches for the device again: its pass ends
     * healthy, which publishes `connected`. */
    read_value(&rt, dev, pt, 2);
    poll_pass_t pass = {.polled = 1};
    finish_pass(&rt, dev, &pass, 1, tdot_mono());
    CHECK(dev->link == TDOT_LINK_CONNECTED && !dev->recovering && dev->backoff_s == 0,
          "a healthy read after the reconnect connects the device");
    measurements = 0;
    tdot_batcher_due(rt.batcher, t += 2 * second, tdot_now_ms(), publish_measurement, &rt);
    CHECK(measurements == 1 && strstr(last_measurement, "\"a\":2"),
          "a fresh reading after the reconnect is sampled: %d measurement(s), last %s",
          measurements, last_measurement);

    /* A pass of only bad samples beside live push delivery (a polled node
     * that does not exist next to subscribed ones): `degraded`, but no
     * reconnect, which would tear the push delivery down (§8). Without push
     * it counts as a transport failure. */
    dev->npushed = 1;
    poll_pass_t all_bad = {.polled = 1, .bad = 1};
    finish_pass(&rt, dev, &all_bad, 1, tdot_mono());
    CHECK(dev->link == TDOT_LINK_DEGRADED && !dev->reconnect_pending,
          "bad samples beside live push degrade the link without a reconnect");
    dev->npushed = 0;
    finish_pass(&rt, dev, &(poll_pass_t){.polled = 1}, 1, tdot_mono());
    finish_pass(&rt, dev, &all_bad, 1, tdot_mono());
    CHECK(dev->link == TDOT_LINK_DEGRADED && dev->reconnect_pending,
          "bad samples alone count as a transport failure");

    tdot_batcher_free(rt.batcher);
    tdot_config_free(cfg);
    if (failures) {
        printf("%d failure(s)\n", failures);
        return 1;
    }
    printf("stale-reconnect: all checks passed\n");
    return 0;
}
