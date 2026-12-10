/* A read that never returns on a worker thread (contract §5.6, §8.1; issue
 * #169). The loop keeps beating while it skips the busy device, so the job's
 * own progress stamp must hold the stall watchdog's progress back, and the
 * device must turn `degraded` once the read is past operation_timeout and half
 * again -- before the watchdog restarts the process. When the read finally
 * returns, its result is published and the link is set from it again. Drives
 * the runtime's own worker pool with MQTT publishes captured instead of sent
 * (no broker needed). */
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

/* The link statuses published, in order. */
static char links[8][16];
static int nlinks;

static int test_publish(struct mosquitto *mosq, int *mid, const char *topic, int len,
                        const void *payload, int qos, bool retain) {
    (void)mosq, (void)mid, (void)qos, (void)retain;
    if (strstr(topic, "/status/link") && nlinks < 8) {
        char buf[512];
        snprintf(buf, sizeof buf, "%.*s", len, (const char *)payload);
        cJSON *obj = cJSON_Parse(buf);
        const cJSON *status = cJSON_GetObjectItem(obj, "status");
        snprintf(links[nlinks++], sizeof links[0], "%s",
                 cJSON_IsString(status) ? status->valuestring : "?");
        cJSON_Delete(obj);
    }
    return MOSQ_ERR_SUCCESS;
}

/* The fake module's read blocks until released. */
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t cv = PTHREAD_COND_INITIALIZER;
static bool released, reading;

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

static int fake_read(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                     tdot_sample_t *out) {
    (void)self, (void)dev, (void)pt;
    pthread_mutex_lock(&mu);
    reading = true;
    pthread_cond_broadcast(&cv);
    while (!released)
        pthread_cond_wait(&cv, &mu);
    pthread_mutex_unlock(&mu);
    out->value.kind = TDOT_VAL_NUM;
    out->value.num = 1;
    return 0;
}

static void sleep_ms(long ms) {
    struct timespec ts = {ms / 1000, (ms % 1000) * 1000000L};
    nanosleep(&ts, NULL);
}

int main(void) {
    char path[] = "/tmp/tdot-stall-worker-XXXXXX";
    int fd = mkstemp(path);
    if (fd < 0) {
        perror("mkstemp");
        return 1;
    }
    FILE *fp = fdopen(fd, "w");
    fputs("[connector]\nprotocol = \"fake\"\npoll_interval = \"60s\"\n"
          "operation_timeout = \"1s\"\n"
          "[[device]]\nname = \"d\"\nprotocol_address = {}\n"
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
                             .read_point = fake_read,
                             .disconnect_device = fake_disconnect,
                             .concurrent_reads = true};
    progress_t slot = {.limit_s = cfg->stall_timeout_s, .name = "stall-worker"};
    rt_t rt = {.cfg = cfg, .conn = &conn, .output = TDOT_OUTPUT_MQTT, .progress = &slot};
    rebuild_concurrency(&rt);
    CHECK(rt.pool && rt.jobs, "concurrent reads must start a pool");
    if (!rt.pool || !rt.jobs)
        return 1;
    tdot_device_t *dev = &cfg->devices[0];
    connect_device(&rt, dev, true);
    nlinks = 0;

    CHECK(submit_due(&rt, 0, tdot_mono()), "the device's read goes to a worker");
    pthread_mutex_lock(&mu);
    while (!reading)
        pthread_cond_wait(&cv, &mu);
    pthread_mutex_unlock(&mu);

    /* The loop ticks on for 1.7 s (past 1.5 x operation_timeout) while the
     * read hangs: it beats, but the job's stamp stays where it was. */
    long long started = atomic_load(&rt.jobs[0]->progress_ms);
    CHECK(started > 0, "a running job has a progress stamp");
    for (int i = 0; i < 17; i++) {
        beat(&rt);
        collect_reads(&rt, false);
        check_jobs(&rt);
        sleep_ms(100);
    }
    beat(&rt);
    check_jobs(&rt);
    long long beat_ms = atomic_load(&slot.beat_ms), work_ms = atomic_load(&slot.work_ms);
    long long now_ms = (long long)(tdot_mono() * 1000.0);
    CHECK(work_ms == started, "work_ms is the stuck job's stamp: %lld vs %lld", work_ms,
          started);
    CHECK(tdot_runtime_stall_idle(beat_ms, now_ms, 1.5) < 0, "the loop itself kept beating");
    CHECK(tdot_runtime_stall_idle(tdot_runtime_progress_ms(beat_ms, work_ms), now_ms, 1.5) >= 1.5,
          "the watchdog sees no progress for the stuck read: %.1fs",
          (double)(now_ms - tdot_runtime_progress_ms(beat_ms, work_ms)) / 1000.0);
    CHECK(nlinks == 1 && !strcmp(links[0], "degraded"),
          "the device turns degraded once: %d link status(es), first %s", nlinks,
          nlinks ? links[0] : "-");

    /* The read returns: its result is published and the link is set from it. */
    pthread_mutex_lock(&mu);
    released = true;
    pthread_cond_broadcast(&cv);
    pthread_mutex_unlock(&mu);
    wait_idle(&rt);
    check_jobs(&rt);
    CHECK(atomic_load(&slot.work_ms) == 0, "no read in flight: work_ms is 0");
    CHECK(nlinks == 2 && !strcmp(links[1], "connected"),
          "a good read reconnects the device: %d link status(es), last %s", nlinks,
          nlinks ? links[nlinks - 1] : "-");

    pool_free(rt.pool);
    tdot_budgets_free(rt.budgets);
    free(rt.busy);
    free(rt.due_at);
    free(rt.jobs);
    tdot_config_free(cfg);
    if (failures) {
        printf("%d failure(s)\n", failures);
        return 1;
    }
    printf("stall-worker: all checks passed\n");
    return 0;
}
