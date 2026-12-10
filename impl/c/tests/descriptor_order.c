/* The capability descriptor's key order (contract §7): the C build publishes every object's
 * keys sorted, as the Rust build's serde_json::Value (a BTreeMap) prints them, so the two
 * builds publish the same bytes for the same descriptor. Arrays keep their order. */
#include "../sdk/src/runtime.c"

static int failures;

static void expect(const char *in, const char *want) {
    cJSON *doc = cJSON_Parse(in);
    sort_keys(doc);
    char *got = cJSON_PrintUnformatted(doc);
    if (strcmp(got, want) != 0) {
        fprintf(stderr, "FAIL %s\n  got  %s\n  want %s\n", in, got, want);
        failures++;
    }
    /* The relinked list must still walk backwards from the tail (cJSON keeps
     * head->prev at the tail), which cJSON_AddItemToObject relies on. */
    if (cJSON_IsObject(doc) && doc->child) {
        cJSON_AddNumberToObject(doc, "zz", 1);
        cJSON *last = doc->child->prev;
        if (!last || strcmp(last->string, "zz") != 0) {
            fprintf(stderr, "FAIL %s: tail not kept after sorting\n", in);
            failures++;
        }
    }
    free(got);
    cJSON_Delete(doc);
}

int main(void) {
    expect("{}", "{}");
    expect("{\"b\":1}", "{\"b\":1}");
    expect("{\"protocol\":\"modbus\",\"command_verbs\":[\"write\",\"set-config\"],"
           "\"features\":[\"polling\"],\"endpoints\":[{\"name\":\"e\",\"devices\":[\"d\"]}]}",
           "{\"command_verbs\":[\"write\",\"set-config\"],"
           "\"endpoints\":[{\"devices\":[\"d\"],\"name\":\"e\"}],"
           "\"features\":[\"polling\"],\"protocol\":\"modbus\"}");
    /* Bytewise, like a Rust String key: upper case before lower, `_` between. */
    expect("{\"b\":{\"z\":1,\"a_b\":2,\"aB\":3,\"Z\":4}}",
           "{\"b\":{\"Z\":4,\"aB\":3,\"a_b\":2,\"z\":1}}");
    if (failures)
        fprintf(stderr, "%d failure(s)\n", failures);
    else
        printf("ok\n");
    return failures ? 1 : 0;
}
