/* A pass the link goes down in leaves the device's points in phase: the due
 * points after the one that took the link down move on with it, so after the
 * reconnect they are read in one pass again (one read time, and one grouped
 * measurement, contract §5.5) -- as the Rust runtime does, which moves every
 * due point when it starts the read.
 *
 * The poll interval (3 s) is longer than the reconnect backoff (1 s): a point
 * left due by the lost pass would be read right after the reconnect, alone,
 * and its siblings an interval after the lost pass. Run for each read path:
 * one point at a time, read_points, and both on the read workers.
 */
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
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

#define POINTS 3
/* Read times kept per run: a few passes at most. */
#define MAX_TIMES 16

/* The first read of p0 takes the link down; every later read is good. */
static bool lost;

static int fake_configure(tdot_connector_t *self, tdot_config_t *cfg, char *err,
                          size_t errlen) {
    (void)self, (void)cfg, (void)err, (void)errlen;
    return 0;
}

static int fake_connect(tdot_connector_t *self, tdot_device_t *dev, char *err,
                        size_t errlen) {
    (void)self, (void)dev, (void)err, (void)errlen;
    return 0;
}

static int fake_read(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                     tdot_sample_t *out) {
    (void)self, (void)dev;
    int i = atoi(pt->id + 1);
    if (i == 0 && !lost) {
        lost = true;
        tdot_sample_bad(out, "bad status: BadConnectionClosed");
        return -1;
    }
    out->value.kind = TDOT_VAL_NUM;
    out->value.num = i;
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

/* Run the runtime over a device of POINTS points and check that every good
 * read time after the lost pass holds all of them. */
static void run(const char *name, bool batched, bool workers) {
    char dir[] = "/tmp/tdot-poll-phase-XXXXXX";
    if (!mkdtemp(dir)) {
        perror("mkdtemp");
        failures++;
        return;
    }
    char cfg_path[256], out_path[256];
    snprintf(cfg_path, sizeof cfg_path, "%s/fake.toml", dir);
    snprintf(out_path, sizeof out_path, "%s/out.jsonl", dir);
    FILE *fp = fopen(cfg_path, "w");
    fputs("[connector]\nprotocol = \"fake\"\npoll_interval = \"3s\"\n"
          "[[device]]\nname = \"d\"\nprotocol_address = {}\n",
          fp);
    for (int i = 0; i < POINTS; i++)
        fprintf(fp, "  [[device.point]]\n  id = \"p%d\"\n  datatype = \"uint16\"\n"
                    "  address = {}\n",
                i);
    fclose(fp);

    fflush(stdout); /* or the child writes what is buffered a second time */
    pid_t child = fork();
    if (child == 0) {
        if (!freopen(out_path, "w", stdout))
            _exit(3);
        char err[256];
        tdot_config_t *cfg = tdot_config_load(cfg_path, err, sizeof err);
        if (!cfg)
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
        /* The lost pass, the reconnect a second later, and the next pass two
         * seconds after that. */
        tdot_run_opts_t opts = {.output = TDOT_OUTPUT_STDOUT, .duration_s = 3.8};
        int rc = tdot_runtime_run(conn, cfg, &opts);
        fflush(stdout);
        _exit(rc != 0 ? 5 : 0);
    }
    int status = 0;
    waitpid(child, &status, 0);
    CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 0, "%s: the runtime run failed (exit %d)",
          name, WIFEXITED(status) ? WEXITSTATUS(status) : -1);

    /* The good samples by read time: which points each time holds. */
    double times[MAX_TIMES];
    unsigned held[MAX_TIMES];
    size_t ntimes = 0;
    int bad = 0;
    fp = fopen(out_path, "r");
    char line[4096];
    while (fp && fgets(line, sizeof line, fp)) {
        cJSON *sample = cJSON_Parse(line);
        const cJSON *point = cJSON_GetObjectItem(sample, "point");
        const cJSON *quality = cJSON_GetObjectItem(sample, "quality");
        const cJSON *ts_ms = cJSON_GetObjectItem(sample, "ts_ms");
        if (cJSON_IsString(point) && cJSON_IsNumber(ts_ms)) {
            int i = atoi(point->valuestring + 1);
            if (cJSON_IsString(quality) && strcmp(quality->valuestring, "good") != 0) {
                bad++;
            } else if (i >= 0 && i < POINTS) {
                size_t t = 0;
                while (t < ntimes && times[t] != ts_ms->valuedouble)
                    t++;
                if (t == ntimes && ntimes < MAX_TIMES) {
                    times[ntimes] = ts_ms->valuedouble;
                    held[ntimes++] = 0;
                }
                if (t < ntimes)
                    held[t] |= 1u << i;
            }
        }
        cJSON_Delete(sample);
    }
    if (fp)
        fclose(fp);

    CHECK(bad == 1, "%s: the lost read is published bad, once: %d bad sample(s)", name, bad);
    CHECK(ntimes >= 1, "%s: the points are read again after the reconnect", name);
    for (size_t t = 0; t < ntimes; t++)
        CHECK(held[t] == (1u << POINTS) - 1,
              "%s: a read at %.3f holds points 0x%x, not all %d: the lost pass left them out "
              "of phase",
              name, times[t], held[t], POINTS);
}

int main(void) {
    run("one point at a time", false, false);
    run("read_points", true, false);
    run("workers, one point at a time", false, true);
    run("workers, read_points", true, true);
    if (failures) {
        printf("%d failure(s)\n", failures);
        return 1;
    }
    printf("poll-phase: all checks passed\n");
    return 0;
}
