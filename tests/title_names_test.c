#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "CMP/title_names.h"
#include "json_escape.h"
#include "sqlite3.h"

int main(void) {
    char root[] = "/tmp/garlic-title-names-XXXXXX";
    assert(mkdtemp(root));
    char path[512];
    snprintf(path, sizeof(path), "%s/system_data", root);
    assert(mkdir(path, 0700) == 0);
    snprintf(path, sizeof(path), "%s/system_data/priv", root);
    assert(mkdir(path, 0700) == 0);
    snprintf(path, sizeof(path), "%s/system_data/priv/mms", root);
    assert(mkdir(path, 0700) == 0);
    snprintf(path, sizeof(path), "%s/system_data/priv/mms/app.db", root);
    sqlite3 *db = NULL;
    assert(sqlite3_open(path, &db) == SQLITE_OK);
    assert(sqlite3_exec(db,
        "CREATE TABLE tbl_appbrowse(titleId TEXT, titleName TEXT);"
        "INSERT INTO tbl_appbrowse VALUES('PPSA28180',' . ');"
        "INSERT INTO tbl_appbrowse VALUES('PPSA11111','Жизнь после.');"
        "CREATE TABLE tbl_contentinfo(titleId TEXT, titleName TEXT);"
        "INSERT INTO tbl_contentinfo VALUES('PPSA02225','PPSA02225');"
        "INSERT INTO tbl_contentinfo VALUES('PPSA22222','');"
        "CREATE TABLE tbl_appinfo(titleId TEXT, key TEXT, val TEXT);"
        "INSERT INTO tbl_appinfo VALUES('PPSA22222','TITLE','Disc game');",
        NULL, NULL, NULL) == SQLITE_OK);
    assert(sqlite3_close(db) == SQLITE_OK);

    snprintf(path, sizeof(path), "%s/user", root);
    assert(mkdir(path, 0700) == 0);
    snprintf(path, sizeof(path), "%s/user/appmeta", root);
    assert(mkdir(path, 0700) == 0);
    snprintf(path, sizeof(path), "%s/user/appmeta/PPSA33333", root);
    assert(mkdir(path, 0700) == 0);
    snprintf(path, sizeof(path), "%s/user/appmeta/PPSA33333/param.json", root);
    FILE *manifest = fopen(path, "w");
    assert(manifest);
    fputs("{\"localizedParameters\":{\"en-US\":{\"titleName\":\"English\"},"
          "\"defaultLanguage\":\"ru-RU\",\"ru-RU\":{\"titleName\":\"\\u0418гра\"}}}", manifest);
    assert(fclose(manifest) == 0);

    garlic_title_names_t *names = garlic_title_names_open(root);
    assert(names);
    assert(!strcmp(garlic_title_name(names, "PPSA02225"), "Ghost of Tsushima: Director's Cut"));
    assert(!strcmp(garlic_title_name(names, "PPSA11386"), "007 First Light"));
    assert(!strcmp(garlic_title_name(names, "PPSA13198"), "Stellar Blade"));
    assert(!strcmp(garlic_title_name(names, "PPSA28180"), "Days Gone Remastered"));
    assert(!strcmp(garlic_title_name(names, "PPSA22222"), "Disc game"));
    assert(!strcmp(garlic_title_name(names, "PPSA33333"), "Игра"));
    assert(!strcmp(garlic_title_name(names, "PPSA44444"), "PPSA44444"));

    char escaped[64];
    json_escape(garlic_title_name(names, "PPSA11111"), escaped, sizeof(escaped));
    assert(!strcmp(escaped, "Жизнь после."));
    garlic_title_names_close(names);

    assert(unlink(path) == 0);
    snprintf(path, sizeof(path), "%s/user/appmeta/PPSA33333", root);
    assert(rmdir(path) == 0);
    snprintf(path, sizeof(path), "%s/user/appmeta", root);
    assert(rmdir(path) == 0);
    snprintf(path, sizeof(path), "%s/user", root);
    assert(rmdir(path) == 0);
    snprintf(path, sizeof(path), "%s/system_data/priv/mms/app.db", root);
    assert(unlink(path) == 0);
    snprintf(path, sizeof(path), "%s/system_data/priv/mms", root);
    assert(rmdir(path) == 0);
    snprintf(path, sizeof(path), "%s/system_data/priv", root);
    assert(rmdir(path) == 0);
    snprintf(path, sizeof(path), "%s/system_data", root);
    assert(rmdir(path) == 0);
    assert(rmdir(root) == 0);
    return 0;
}
