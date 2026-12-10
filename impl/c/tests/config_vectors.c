/* The shared configuration loader vectors (doc/contract/test-vectors/config/vectors.json),
 * which the Rust loader runs too (library.rs `shared_config_vectors`): every case must load,
 * or be refused with the same message, in both builds. */
#include <cjson/cJSON.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "tedge_dot/config.h"

static int failures = 0;
#define CHECK(cond, ...)                                                       \
    do {                                                                       \
        if (!(cond)) {                                                         \
            fprintf(stderr, "FAIL %s:%d: ", __FILE__, __LINE__);               \
            fprintf(stderr, __VA_ARGS__);                                      \
            fputc('\n', stderr);                                               \
            failures++;                                                        \
        }                                                                      \
    } while (0)

static char *slurp(const char *path) {
    FILE *fp = fopen(path, "rb");
    if (!fp)
        return NULL;
    fseek(fp, 0, SEEK_END);
    long n = ftell(fp);
    rewind(fp);
    char *buf = malloc((size_t)n + 1);
    size_t got = fread(buf, 1, (size_t)n, fp);
    buf[got] = '\0';
    fclose(fp);
    return buf;
}

static void write_file(const char *path, const char *text) {
    FILE *fp = fopen(path, "w");
    if (!fp) {
        perror(path);
        exit(2);
    }
    fputs(text, fp);
    fclose(fp);
}

int main(int argc, char **argv) {
    if (argc != 2) {
        fprintf(stderr, "usage: %s vectors.json\n", argv[0]);
        return 2;
    }
    char *text = slurp(argv[1]);
    cJSON *doc = text ? cJSON_Parse(text) : NULL;
    if (!doc) {
        fprintf(stderr, "cannot read %s\n", argv[1]);
        return 2;
    }
    int ncases = 0;
    const cJSON *c;
    cJSON_ArrayForEach(c, cJSON_GetObjectItem(doc, "cases")) {
        const char *name = cJSON_GetObjectItem(c, "name")->valuestring;
        const cJSON *lib = cJSON_GetObjectItem(c, "library");
        const cJSON *error = cJSON_GetObjectItem(c, "error");
        char tmpl[] = "/tmp/tdot-cfgvec-XXXXXX";
        char *dir = mkdtemp(tmpl);
        if (!dir) {
            perror("mkdtemp");
            return 2;
        }
        char path[256], lib_path[256];
        snprintf(path, sizeof path, "%s/modbus.toml", dir);
        snprintf(lib_path, sizeof lib_path, "%s/lib.toml", dir);
        write_file(path, cJSON_GetObjectItem(c, "config")->valuestring);
        if (cJSON_IsString(lib))
            write_file(lib_path, lib->valuestring);
        char err[1024] = "";
        tdot_config_t *cfg = tdot_config_load(path, err, sizeof err);
        if (cJSON_IsString(error))
            CHECK(!cfg && strstr(err, error->valuestring), "%s: want '%s', got %s", name,
                  error->valuestring, cfg ? "a loaded config" : err);
        else
            CHECK(cfg, "%s: want it to load, got: %s", name, err);
        tdot_config_free(cfg);
        unlink(path);
        unlink(lib_path);
        rmdir(dir);
        ncases++;
    }
    CHECK(ncases > 0, "no cases in %s", argv[1]);
    cJSON_Delete(doc);
    free(text);
    if (failures)
        fprintf(stderr, "%d failure(s)\n", failures);
    else
        printf("ok: %d config vectors\n", ncases);
    return failures ? 1 : 0;
}
