#ifndef GARLIC_TITLE_NAMES_H
#define GARLIC_TITLE_NAMES_H

typedef struct garlic_title_names garlic_title_names_t;

garlic_title_names_t *garlic_title_names_open(const char *root);
const char *garlic_title_name(garlic_title_names_t *names, const char *title_id);
void garlic_title_names_close(garlic_title_names_t *names);

#endif
