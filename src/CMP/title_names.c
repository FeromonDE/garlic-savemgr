#include "title_names.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "sqlite3.h"

typedef struct {
    char id[32];
    char name[256];
} title_name_entry_t;

struct garlic_title_names {
    sqlite3 *app_db;
    sqlite3 *appinfo_db;
    sqlite3 *json_db;
    sqlite3_stmt *sources[4];
    sqlite3_stmt *manifest;
    const char *root;
    title_name_entry_t *entries;
    size_t count;
    size_t capacity;
};

static const char appinfo_query[] =
    "SELECT val FROM tbl_appinfo WHERE titleId=?1 "
    "AND (key='TITLE' OR key GLOB 'TITLE_[0-9][0-9]') "
    "ORDER BY (key='TITLE') DESC, (key='TITLE_01') DESC, key";

static const char *const manifest_paths[] = {
    "/user/appmeta/%s/param.json",
    "/system_data/priv/appmeta/%s/param.json",
    "/system_data/priv/appmeta/external/%s/param.json",
    "/user/app/%s/sce_sys/param.json",
    "/system_ex/app/%s/sce_sys/param.json",
    "/mnt/ext0/user/app/%s/sce_sys/param.json",
};

static sqlite3 *open_app_db(const char *root, const char *name) {
    char path[1024];
    int written = snprintf(path, sizeof(path), "%s/system_data/priv/mms/%s", root, name);
    if (written < 0 || (size_t)written >= sizeof(path)) return NULL;
    sqlite3 *db = NULL;
    if (sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY, NULL) == SQLITE_OK) return db;
    sqlite3_close(db);
    return NULL;
}

garlic_title_names_t *garlic_title_names_open(const char *root) {
    garlic_title_names_t *names = calloc(1, sizeof(*names));
    if (!names) return NULL;
    names->root = root;
    names->app_db = open_app_db(root, "app.db");
    if (names->app_db) {
        sqlite3_prepare_v2(names->app_db, "SELECT titleName FROM tbl_appbrowse WHERE titleId=?1",
                           -1, &names->sources[0], NULL);
        sqlite3_prepare_v2(names->app_db, "SELECT titleName FROM tbl_contentinfo WHERE titleId=?1",
                           -1, &names->sources[1], NULL);
        sqlite3_prepare_v2(names->app_db, appinfo_query, -1, &names->sources[2], NULL);
    }
    names->appinfo_db = open_app_db(root, "appinfo.db");
    if (names->appinfo_db)
        sqlite3_prepare_v2(names->appinfo_db, appinfo_query, -1, &names->sources[3], NULL);
    if (sqlite3_open(":memory:", &names->json_db) == SQLITE_OK) {
        /* param.json stores defaultLanguage alongside the language objects. */
        static const char sql[] =
            "WITH doc(j) AS (SELECT CASE WHEN json_valid(?1) THEN ?1 ELSE '{}' END) "
            "SELECT CASE WHEN item.type='object' THEN json_extract(item.value,'$.titleName') END "
            "FROM doc, json_each(j,'$.localizedParameters') AS item WHERE item.type='object' "
            "ORDER BY (item.key=coalesce(json_extract(j,'$.localizedParameters.defaultLanguage'), "
            "json_extract(j,'$.defaultLanguage'))) DESC, (item.key='en-US') DESC";
        sqlite3_prepare_v2(names->json_db, sql, -1, &names->manifest, NULL);
    }
    return names;
}

void garlic_title_names_close(garlic_title_names_t *names) {
    if (!names) return;
    for (size_t i = 0; i < sizeof(names->sources) / sizeof(*names->sources); i++)
        sqlite3_finalize(names->sources[i]);
    sqlite3_finalize(names->manifest);
    sqlite3_close(names->app_db);
    sqlite3_close(names->appinfo_db);
    sqlite3_close(names->json_db);
    free(names->entries);
    free(names);
}

static size_t utf8_width(const unsigned char *p, size_t remaining) {
    if (*p < 0x80) return 1;
    size_t width;
    if (*p >= 0xc2 && *p <= 0xdf) width = 2;
    else if (*p >= 0xe0 && *p <= 0xef) width = 3;
    else if (*p >= 0xf0 && *p <= 0xf4) width = 4;
    else return 0;
    if (remaining < width) return 0;
    for (size_t i = 1; i < width; i++)
        if ((p[i] & 0xc0) != 0x80) return 0;
    if ((*p == 0xe0 && p[1] < 0xa0) || (*p == 0xed && p[1] >= 0xa0) ||
        (*p == 0xf0 && p[1] < 0x90) || (*p == 0xf4 && p[1] >= 0x90))
        return 0;
    return width;
}

static int copy_title(char *out, size_t cap, const char *name, const char *title_id) {
    if (!name) return 0;
    while (*name && isspace((unsigned char)*name)) name++;
    size_t len = strlen(name);
    while (len && isspace((unsigned char)name[len - 1])) len--;
    if (!len || (len == strlen(title_id) && !strncasecmp(name, title_id, len))) return 0;

    size_t written = 0;
    int has_text = 0;
    for (size_t i = 0; i < len;) {
        const unsigned char *p = (const unsigned char *)name + i;
        size_t width = utf8_width(p, len - i);
        if (!width || *p < 0x20 || *p == 0x7f) return 0;
        if (i + width < cap) {
            written = i + width;
            /* Do not accept punctuation-only placeholders such as "." or "…". */
            if (isalnum(*p) || (width > 1 && !(width == 3 && !memcmp(p, "\xe2\x80\xa6", 3))))
                has_text = 1;
        }
        i += width;
    }
    if (!has_text) return 0;
    memcpy(out, name, written);
    out[written] = 0;
    return 1;
}

static int name_from_query(sqlite3_stmt *stmt, const char *input, const char *title_id,
                           char *out, size_t cap) {
    if (!stmt) return 0;
    int found = 0;
    sqlite3_bind_text(stmt, 1, input, -1, SQLITE_TRANSIENT);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        if (sqlite3_column_type(stmt, 0) != SQLITE_TEXT) continue;
        const char *name = (const char *)sqlite3_column_text(stmt, 0);
        if ((found = copy_title(out, cap, name, title_id))) break;
    }
    sqlite3_reset(stmt);
    sqlite3_clear_bindings(stmt);
    return found;
}

static void resolve_title(garlic_title_names_t *names, title_name_entry_t *entry) {
    const char *id = entry->id;
    for (size_t i = 0; i < sizeof(names->sources) / sizeof(*names->sources); i++)
        if (name_from_query(names->sources[i], id, id, entry->name, sizeof(entry->name))) return;

    if (names->manifest) {
        char *json = malloc(64 * 1024 + 1);
        if (json) {
            for (size_t i = 0; i < sizeof(manifest_paths) / sizeof(*manifest_paths); i++) {
                char relative[256], path[1024];
                snprintf(relative, sizeof(relative), manifest_paths[i], id);
                int written = snprintf(path, sizeof(path), "%s%s", names->root, relative);
                if (written < 0 || (size_t)written >= sizeof(path)) continue;
                FILE *file = fopen(path, "rb");
                if (!file) continue;
                size_t len = fread(json, 1, 64 * 1024 + 1, file);
                int complete = feof(file) && !ferror(file);
                fclose(file);
                if (!complete) continue;
                json[len] = 0;
                if (name_from_query(names->manifest, json, id, entry->name, sizeof(entry->name))) break;
            }
            free(json);
            if (entry->name[0]) return;
        }
    }

    /* Offline fallback for these verified editions when the application metadata is absent. */
    static const char *const known[][2] = {
        {"PPSA02225", "Ghost of Tsushima: Director's Cut"},
        {"PPSA11386", "007 First Light"},
        {"PPSA13198", "Stellar Blade"},
        {"PPSA28180", "Days Gone Remastered"},
    };
    for (size_t i = 0; i < sizeof(known) / sizeof(*known); i++) {
        if (strcmp(known[i][0], id) != 0) continue;
        snprintf(entry->name, sizeof(entry->name), "%s", known[i][1]);
        break;
    }
}

const char *garlic_title_name(garlic_title_names_t *names, const char *title_id) {
    size_t len = strlen(title_id);
    if (!names || !len || len >= sizeof(((title_name_entry_t *)0)->id) ||
        strspn(title_id, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-") != len)
        return title_id;
    for (size_t i = 0; i < names->count; i++)
        if (!strcmp(names->entries[i].id, title_id))
            return names->entries[i].name[0] ? names->entries[i].name : title_id;

    if (names->count == names->capacity) {
        size_t capacity = names->capacity ? names->capacity * 2 : 16;
        title_name_entry_t *entries = realloc(names->entries, capacity * sizeof(*entries));
        if (!entries) return title_id;
        names->entries = entries;
        names->capacity = capacity;
    }
    title_name_entry_t *entry = &names->entries[names->count++];
    *entry = (title_name_entry_t){0};
    memcpy(entry->id, title_id, len + 1);
    resolve_title(names, entry);
    return entry->name[0] ? entry->name : title_id;
}
