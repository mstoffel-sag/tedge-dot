/* The link model of contract §8.1, through the runtime's own loop (as the Rust
 * runtime's `transport_failures_follow_the_link_model` checks it): a read that
 * fails at the transport publishes a bad sample and takes a connected device
 * to `degraded` -- never `disconnected`, which means a connect failed -- and
 * the device is not read again until its reconnect is due. A reconnect that
 * succeeds does not publish `connected`: only a healthy read does, and until
 * then the backoff keeps doubling, so a device whose connects succeed but
 * whose reads fail does not flap.
 *
 * Reads 2 and 3 fail at the transport, every connect succeeds, and the poll
 * interval (0.5 s) is shorter than any backoff:
 *
 *   0.0  read 1 good                 connected (the initial connect)
 *   0.5  read 2 fails                degraded, reconnect due at 1.5
 *   1.5  reconnect, read 3 fails     still degraded, next attempt at 3.5
 *   3.5  reconnect, read 4 good      connected
 *
 * Run for each read path: one point at a time, read_points, and on the read
 * workers. */
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "cjson/cJSON.h"
#include "tedge_dot/connector.h"
#include "tedge_dot/runtime.h"

static int failures = 0;

#define CHECK(cond, ...)                                                       \
    do {                                                                       \
        if (!(cond)) {                                                         \
            failures++;                                                        \
            printf("FAIL %s:%d: ", __FILE__, __LINE__);                        \
            printf(__VA_ARGS__);                                               \
            printf("\n");                                                      \
        }                                                                      \
    } while (0)

/* Written by the child: one line per read ("read <n> <seconds>") and per
 * connect ("connect <seconds>"), the seconds since the run started. */
static FILE *events;
static double started;
static int reads;

static double mono(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static int fake_configure(tdot_connector_t *self, tdot_config_t *cfg, char *err,
                          size_t errlen) {
    (void)self, (void)cfg, (void)err, (void)errlen;
    return 0;
}

static int fake_connect(tdot_connector_t *self, tdot_device_t *dev, char *err,
                        size_t errlen) {
    (void)self, (void)dev, (void)err, (void)errlen;
    fprintf(events, "connect %.3f\n", mono() - started);
    fflush(events);
    return 0;
}

static int fake_read(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                     tdot_sample_t *out) {
    (void)self, (void)dev, (void)pt;
    int n = ++reads;
    fprintf(events, "read %d %.3f\n", n, mono() - started);
    fflush(events);
    if (n == 2 || n == 3) {
        tdot_sample_bad(out, "connection reset");
        return -1;
    }
    out->value.kind = TDOT_VAL_NUM;
    out->value.num = n;
    return 0;
}

static size_t fake_read_points(tdot_connector_t *self, tdot_device_t *dev,
                               tdot_point_t *const *pts, size_t n, tdot_sample_t *out,
                               int *rc) {
    for (size_t k = 0; k < n; k++) {
        rc[k] = fake_read(self, dev, pts[k], &out[k]);
        if (rc[k] == -1)
            return k + 1;
    }
    return n;
}

static int fake_write(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                      const tdot_value_t *value, char *err, size_t errlen) {
    (void)self, (void)dev, (void)pt, (void)value;
    snprintf(err, errlen, "read-only");
    return -1;
}

static void fake_disconnect(tdot_connector_t *self, tdot_device_t *dev) {
    (void)self, (void)dev;
}

static void fake_destroy(tdot_connector_t *self) { free(self); }

static void run(const char *name, bool batched, bool workers) {
    char dir[] = "/tmp/tdot-link-model-XXXXXX";
    if (!mkdtemp(dir)) {
        perror("mkdtemp");
        failures++;
        return;
    }
    char cfg_path[256], out_path[256], log_path[256], ev_path[256];
    snprintf(cfg_path, sizeof cfg_path, "%s/fake.toml", dir);
    snprintf(out_path, sizeof out_path, "%s/out.jsonl", dir);
    snprintf(log_path, sizeof log_path, "%s/log.txt", dir);
    snprintf(ev_path, sizeof ev_path, "%s/events.txt", dir);
    FILE *fp = fopen(cfg_path, "w");
    fputs("[connector]\nprotocol = \"fake\"\npoll_interval = \"500ms\"\n"
          "[[device]]\nname = \"d\"\nprotocol_address = {}\n"
          "  [[device.point]]\n  id = \"p\"\n  datatype = \"uint16\"\n  address = {}\n",
          fp);
    fclose(fp);

    fflush(stdout);
    fflush(stderr);
    pid_t child = fork();
    if (child == 0) {
        if (!freopen(out_path, "w", stdout) || !freopen(log_path, "w", stderr))
            _exit(3);
        events = fopen(ev_path, "w");
        started = mono();
        char err[256];
        tdot_config_t *cfg = tdot_config_load(cfg_path, err, sizeof err);
        if (!cfg || !events)
            _exit(4);
        tdot_connector_t *conn = calloc(1, sizeof *conn);
        conn->protocol = "fake";
        conn->configure = fake_configure;
        conn->connect_device = fake_connect;
        conn->read_point = fake_read;
        if (batched)
            conn->read_points = fake_read_points;
        conn->write_point = fake_write;
        conn->disconnect_device = fake_disconnect;
        conn->destroy = fake_destroy;
        conn->concurrent_reads = workers;
        tdot_run_opts_t opts = {.output = TDOT_OUTPUT_STDOUT, .duration_s = 4.5};
        int rc = tdot_runtime_run(conn, cfg, &opts);
        fflush(stdout);
        fflush(stderr);
        _exit(rc != 0 ? 5 : 0);
    }
    int status = 0;
    waitpid(child, &status, 0);
    CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 0, "%s: the runtime run failed (exit %d)",
          name, WIFEXITED(status) ? WEXITSTATUS(status) : -1);

    /* The link statuses, in the order they were published. */
    char links[256] = "";
    fp = fopen(log_path, "r");
    char line[4096];
    while (fp && fgets(line, sizeof line, fp)) {
        const char *at = strstr(line, "device d: link ");
        if (!at)
            continue;
        char status_word[32] = "";
        sscanf(at + strlen("device d: link "), "%31s", status_word);
        if (links[0])
            strncat(links, " ", sizeof links - strlen(links) - 1);
        strncat(links, status_word, sizeof links - strlen(links) - 1);
    }
    if (fp)
        fclose(fp);
    CHECK(strcmp(links, "connected degraded connected") == 0,
          "%s: the link goes connected, degraded, connected (no `disconnected`, no "
          "`connected` before a healthy read): got '%s'",
          name, links);

    /* When each read and connect happened. */
    double read_at[16] = {0}, connect_at[8] = {0};
    int nreads = 0, nconnects = 0;
    fp = fopen(ev_path, "r");
    while (fp && fgets(line, sizeof line, fp)) {
        int n;
        double t;
        if (sscanf(line, "read %d %lf", &n, &t) == 2 && n >= 1 && n <= 16) {
            read_at[n - 1] = t;
            if (n > nreads)
                nreads = n;
        } else if (sscanf(line, "connect %lf", &t) == 1 && nconnects < 8) {
            connect_at[nconnects++] = t;
        }
    }
    if (fp)
        fclose(fp);
    CHECK(nreads >= 4, "%s: read 4, after the second reconnect, happens: %d read(s)", name,
          nreads);
    CHECK(nconnects == 3, "%s: the initial connect and two reconnects: %d connect(s)", name,
          nconnects);
    if (nreads >= 4 && nconnects == 3) {
        /* Not read while the reconnect is pending: each read after a failure
         * comes after the reconnect, a backoff after the failure. */
        CHECK(read_at[2] - read_at[1] >= 0.9 && connect_at[1] <= read_at[2],
              "%s: the first reconnect (1 s) precedes read 3: failed at %.2f, reconnected "
              "at %.2f, read at %.2f",
              name, read_at[1], connect_at[1], read_at[2]);
        CHECK(read_at[3] - read_at[2] >= 1.9 && connect_at[2] <= read_at[3],
              "%s: the backoff doubled (2 s) after a reconnect whose read failed: failed at "
              "%.2f, reconnected at %.2f, read at %.2f",
              name, read_at[2], connect_at[2], read_at[3]);
    }

    /* Each failed read published one bad sample (§5.1). */
    int bad = 0;
    fp = fopen(out_path, "r");
    while (fp && fgets(line, sizeof line, fp)) {
        cJSON *sample = cJSON_Parse(line);
        const cJSON *quality = cJSON_GetObjectItem(sample, "quality");
        if (cJSON_IsString(quality) && strcmp(quality->valuestring, "good") != 0)
            bad++;
        cJSON_Delete(sample);
    }
    if (fp)
        fclose(fp);
    CHECK(bad == 2, "%s: the two failed reads are published bad: %d bad sample(s)", name, bad);

    if (getenv("LINK_MODEL_KEEP"))
        printf("%s: kept %s\n", name, dir);
    else {
    unlink(cfg_path);
    unlink(out_path);
    unlink(log_path);
    unlink(ev_path);
    rmdir(dir);
    }
}

int main(void) {
    run("read_point", false, false);
    run("read_points", true, false);
    run("read_point on workers", false, true);
    run("read_points on workers", true, true);
    if (failures) {
        printf("%d failure(s)\n", failures);
        return 1;
    }
    printf("link-model: all checks passed\n");
    return 0;
}
