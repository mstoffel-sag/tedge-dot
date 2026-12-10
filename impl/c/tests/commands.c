/* Command handling the C and Rust runtimes must agree on (contract §6, §8;
 * issue #170): a malformed write-batch is refused before anything is written,
 * an unsupported verb fails with no `executing`, an unknown point is named as
 * Rust names it, command transitions are retained at QoS 1, and the last will
 * carries the `time` every health message has. Drives the runtime's own
 * on_message with MQTT publishes captured instead of sent (no broker needed). */
#include <stdio.h>
#include <mosquitto.h>

static int test_publish(struct mosquitto *mosq, int *mid, const char *topic, int len,
                        const void *payload, int qos, bool retain);
static int test_will_set(struct mosquitto *mosq, const char *topic, int len,
                         const void *payload, int qos, bool retain);

#define mosquitto_publish test_publish
#define mosquitto_will_set test_will_set
#include "../sdk/src/runtime.c"
#undef mosquitto_publish
#undef mosquitto_will_set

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

/* The retained publishes since the last reset, in order. */
#define MAX_PUBLISHES 8
static struct {
    char payload[1024];
    int qos;
} published[MAX_PUBLISHES];
static int npublished;

/* The points the fake module was asked to write, in order. */
static char written[8][32];
static int nwritten;

static struct {
    char topic[256];
    char payload[256];
    int qos;
    bool retain;
} will;

static int test_publish(struct mosquitto *mosq, int *mid, const char *topic, int len,
                        const void *payload, int qos, bool retain) {
    (void)mosq, (void)mid, (void)topic;
    if (retain && npublished < MAX_PUBLISHES) {
        snprintf(published[npublished].payload, sizeof published[npublished].payload, "%.*s",
                 len, (const char *)payload);
        published[npublished].qos = qos;
        npublished++;
    }
    return MOSQ_ERR_SUCCESS;
}

static int test_will_set(struct mosquitto *mosq, const char *topic, int len,
                         const void *payload, int qos, bool retain) {
    (void)mosq;
    snprintf(will.topic, sizeof will.topic, "%s", topic);
    snprintf(will.payload, sizeof will.payload, "%.*s", len, (const char *)payload);
    will.qos = qos;
    will.retain = retain;
    return MOSQ_ERR_SUCCESS;
}

static int fake_configure(tdot_connector_t *self, tdot_config_t *cfg, char *err,
                          size_t len) {
    (void)self, (void)cfg, (void)err, (void)len;
    return 0;
}

static int fake_write(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                      const tdot_value_t *value, char *err, size_t len) {
    (void)self, (void)dev, (void)value, (void)err, (void)len;
    if (nwritten < 8)
        snprintf(written[nwritten++], sizeof written[0], "%s", pt->id);
    return 0;
}

/* The bytes of the last raw write, as hex. */
static char raw_written[2 * TDOT_RAW_MAX + 1];

static int fake_write_raw(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                          const uint8_t *bytes, size_t n, char *err, size_t len) {
    (void)self, (void)dev, (void)err, (void)len;
    if (nwritten < 8)
        snprintf(written[nwritten++], sizeof written[0], "%s", pt->id);
    for (size_t i = 0; i < n; i++)
        snprintf(raw_written + 2 * i, 3, "%02x", bytes[i]);
    return 0;
}

/* Deliver a command request to the runtime as the broker would. */
static void command(rt_t *rt, const char *topic, const char *payload) {
    npublished = 0;
    nwritten = 0;
    struct mosquitto_message msg = {.topic = (char *)topic,
                                    .payload = (void *)payload,
                                    .payloadlen = (int)strlen(payload)};
    on_message(NULL, rt, &msg);
}

static const char *json_string(const char *json, const char *key, char *buf, size_t len) {
    cJSON *obj = cJSON_Parse(json);
    const cJSON *v = cJSON_GetObjectItem(obj, key);
    snprintf(buf, len, "%s", cJSON_IsString(v) ? v->valuestring : "");
    cJSON_Delete(obj);
    return buf;
}

static void check_malformed_batches(rt_t *rt) {
    const char *topic = "te/device/d/ot/fake/cmd/write-batch/1";
    char reason[256];

    /* The first entry is fine, the second has no point: nothing is written. */
    command(rt, topic,
            "{\"status\":\"init\",\"writes\":[{\"point\":\"a\",\"value\":1},{\"value\":2}]}");
    CHECK(nwritten == 0, "a batch with a malformed entry must write nothing: wrote %d", nwritten);
    CHECK(npublished == 1 && strstr(published[0].payload, "\"status\":\"failed\""),
          "a malformed batch fails with no executing: %d publish(es), first %s", npublished,
          published[0].payload);
    CHECK(strcmp(json_string(published[0].payload, "reason", reason, sizeof reason),
                 "writes[1] has no `point`") == 0,
          "the reason names the entry as Rust does: %s", reason);
    CHECK(strstr(published[0].payload, "\"results\":[]") != NULL,
          "a refused batch lists no results: %s", published[0].payload);

    command(rt, topic, "{\"status\":\"init\",\"writes\":[{\"point\":\"a\"}]}");
    CHECK(nwritten == 0 && npublished == 1, "an entry with no value: %d write(s), %d publish(es)",
          nwritten, npublished);
    CHECK(strcmp(json_string(published[0].payload, "reason", reason, sizeof reason),
                 "writes[0] (a) has neither `value` nor `raw`") == 0,
          "reason: %s", reason);

    command(rt, topic, "{\"status\":\"init\",\"writes\":[{\"point\":\"\",\"value\":1}]}");
    CHECK(nwritten == 0 && strstr(published[0].payload, "writes[0] has no `point`"),
          "an empty point id is no point: %s", published[0].payload);

    /* A well-formed batch still runs: executing, then successful. */
    command(rt, topic,
            "{\"status\":\"init\",\"writes\":[{\"point\":\"a\",\"value\":1},"
            "{\"point\":\"b\",\"value\":2}]}");
    CHECK(nwritten == 2 && !strcmp(written[0], "a") && !strcmp(written[1], "b"),
          "a valid batch writes a then b: %d write(s)", nwritten);
    CHECK(npublished == 2 && strstr(published[0].payload, "\"status\":\"executing\"") &&
              strstr(published[1].payload, "\"status\":\"successful\""),
          "a valid batch goes executing, successful: %d publish(es)", npublished);

    /* An unknown point is still found only when its turn comes: the writes
     * before it are applied and reported (contract §6.4: not atomic). */
    command(rt, topic,
            "{\"status\":\"init\",\"writes\":[{\"point\":\"a\",\"value\":1},"
            "{\"point\":\"nope\",\"value\":2}]}");
    CHECK(nwritten == 1, "the write before the unknown point is applied: %d", nwritten);
    CHECK(npublished == 2 &&
              strstr(published[1].payload, "unknown point nope on device d") != NULL,
          "the unknown point is named as Rust names it: %s", published[1].payload);
}

static void check_unsupported_verb(rt_t *rt) {
    tdot_device_t *dev = &rt->cfg->devices[0];
    dev->report_next = 12345;
    command(rt, "te/device/d/ot/fake/cmd/rescan/1",
            "{\"status\":\"init\",\"origin\":{\"id\":7}}");
    char reason[256];
    CHECK(npublished == 1 && strstr(published[0].payload, "\"status\":\"failed\""),
          "an unsupported verb fails straight from init: %d publish(es), first %s", npublished,
          published[0].payload);
    CHECK(strcmp(json_string(published[0].payload, "reason", reason, sizeof reason),
                 "unsupported verb: rescan") == 0,
          "reason: %s", reason);
    CHECK(strstr(published[0].payload, "\"origin\":{\"id\":7}") != NULL,
          "the refusal echoes the origin: %s", published[0].payload);
    CHECK(dev->report_next == 12345, "a refused verb leaves the reporting state alone");
}

static void check_write_reasons(rt_t *rt) {
    command(rt, "te/device/d/ot/fake/cmd/write/1",
            "{\"status\":\"init\",\"point\":\"nope\",\"value\":1}");
    CHECK(npublished == 2 && strstr(published[1].payload, "unknown point nope on device d"),
          "write to an unknown point: %s", npublished ? published[npublished - 1].payload : "");
}

static void check_qos(rt_t *rt) {
    command(rt, "te/device/d/ot/fake/cmd/write/1",
            "{\"status\":\"init\",\"point\":\"a\",\"value\":1}");
    CHECK(npublished == 2, "write publishes executing and a result: %d", npublished);
    for (int i = 0; i < npublished; i++)
        CHECK(published[i].qos == 1, "command transition %d at QoS 1, not %d", i,
              published[i].qos);
}

/* `raw` (contract §6.2): hex written verbatim through write_raw, winning over
 * `value`, echoed in the result; refused when malformed or when the module
 * cannot write raw bytes (#168). */
static void check_raw_writes(rt_t *rt) {
    const char *topic = "te/device/d/ot/fake/cmd/write/1";
    char reason[256];
    raw_written[0] = '\0';
    command(rt, topic, "{\"status\":\"init\",\"point\":\"a\",\"raw\":\"00 ff\",\"value\":3}");
    CHECK(nwritten == 1 && !strcmp(raw_written, "00ff"), "raw 00ff is written: %d write(s), %s",
          nwritten, raw_written);
    CHECK(npublished == 2 && strstr(published[1].payload, "\"status\":\"successful\"") &&
              strstr(published[1].payload, "\"raw\":\"00 ff\""),
          "the result echoes raw: %s", published[npublished - 1].payload);

    command(rt, topic, "{\"status\":\"init\",\"point\":\"a\",\"raw\":\"0f0\"}");
    CHECK(nwritten == 0 && strstr(published[1].payload, "raw is not hex"),
          "odd-length hex is refused: %s", published[1].payload);
    command(rt, topic, "{\"status\":\"init\",\"point\":\"a\",\"raw\":\"zz\"}");
    CHECK(nwritten == 0 && strstr(published[1].payload, "raw is not hex"),
          "non-hex is refused: %s", published[1].payload);
    command(rt, topic, "{\"status\":\"init\",\"point\":\"a\",\"raw\":\"\"}");
    CHECK(nwritten == 0 && strstr(published[1].payload, "raw is empty"), "empty raw: %s",
          published[1].payload);
    char big[2 * TDOT_RAW_MAX + 80];
    int o = snprintf(big, sizeof big, "{\"status\":\"init\",\"point\":\"a\",\"raw\":\"");
    for (int i = 0; i < TDOT_RAW_MAX + 1; i++)
        o += snprintf(big + o, sizeof big - (size_t)o, "00");
    snprintf(big + o, sizeof big - (size_t)o, "\"}");
    command(rt, topic, big);
    CHECK(nwritten == 0 && strstr(published[1].payload, "raw is longer than"),
          "raw over TDOT_RAW_MAX is refused: %.120s", published[1].payload);

    /* A batch entry with raw goes the same way. */
    command(rt, "te/device/d/ot/fake/cmd/write-batch/1",
            "{\"status\":\"init\",\"writes\":[{\"point\":\"b\",\"raw\":\"0102\"}]}");
    CHECK(nwritten == 1 && !strcmp(raw_written, "0102") &&
              strstr(published[1].payload, "\"raw\":\"0102\""),
          "a batch raw write: %s", published[1].payload);

    /* A module without write_raw refuses, naming itself. */
    rt->conn->write_raw = NULL;
    command(rt, topic, "{\"status\":\"init\",\"point\":\"a\",\"raw\":\"00ff\"}");
    CHECK(nwritten == 0 && strcmp(json_string(published[1].payload, "reason", reason,
                                              sizeof reason),
                                  "the fake connector cannot write raw bytes") == 0,
          "no write_raw: %s", reason);
    /* ...but with a value too, it writes the value, as Rust's OPC UA does. */
    command(rt, topic, "{\"status\":\"init\",\"point\":\"a\",\"raw\":\"00ff\",\"value\":5}");
    CHECK(nwritten == 1 && strstr(published[1].payload, "\"status\":\"successful\""),
          "no write_raw, with a value: %s", published[1].payload);
    rt->conn->write_raw = fake_write_raw;
}

static void check_last_will(void) {
    memset(&will, 0, sizeof will);
    set_last_will(NULL, "tedge-dot-fake");
    CHECK(!strcmp(will.topic, "te/device/main/service/tedge-dot-fake/status/health"),
          "will topic: %s", will.topic);
    CHECK(will.qos == 1 && will.retain, "the will is retained at QoS 1: qos %d retain %d",
          will.qos, will.retain);
    char status[32], time[64];
    json_string(will.payload, "status", status, sizeof status);
    json_string(will.payload, "time", time, sizeof time);
    CHECK(!strcmp(status, "down"), "the will says down: %s", will.payload);
    CHECK(strlen(time) >= 20 && time[4] == '-' && time[10] == 'T',
          "the will carries an RFC 3339 time (contract §8): %s", will.payload);
}

int main(void) {
    char path[] = "/tmp/tdot-commands-XXXXXX";
    int fd = mkstemp(path);
    if (fd < 0) {
        perror("mkstemp");
        return 1;
    }
    FILE *fp = fdopen(fd, "w");
    fputs("[connector]\nprotocol = \"fake\"\npoll_interval = \"60s\"\n"
          "[[device]]\nname = \"d\"\nprotocol_address = {}\n"
          "  [[device.point]]\n  id = \"a\"\n  datatype = \"int32\"\n"
          "  access = \"read_write\"\n  address = {}\n"
          "  [[device.point]]\n  id = \"b\"\n  datatype = \"int32\"\n"
          "  access = \"read_write\"\n  address = {}\n",
          fp);
    fclose(fp);
    char err[256];
    tdot_config_t *cfg = tdot_config_load(path, err, sizeof err);
    unlink(path);
    if (!cfg) {
        fprintf(stderr, "%s\n", err);
        return 1;
    }
    tdot_connector_t conn = {
        .protocol = "fake", .configure = fake_configure, .write_point = fake_write,
        .write_raw = fake_write_raw};
    rt_t rt = {.cfg = cfg, .conn = &conn, .output = TDOT_OUTPUT_MQTT};

    check_malformed_batches(&rt);
    check_unsupported_verb(&rt);
    check_write_reasons(&rt);
    check_qos(&rt);
    check_raw_writes(&rt);
    check_last_will();

    tdot_config_free(cfg);
    if (failures) {
        printf("%d failure(s)\n", failures);
        return 1;
    }
    printf("commands: all checks passed\n");
    return 0;
}
