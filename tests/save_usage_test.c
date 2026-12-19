#include <assert.h>
#include <stdio.h>
#include "CMP/save_usage.h"
int main(void) {
    garlic_save_usage_t usage;
    assert(garlic_save_usage(4, 1, 65536, 8, 2, 6*65536, 8*65536, &usage) == 0);
    assert(usage.blocks == 8 && usage.free_blocks == 2 && usage.size_kib == 384 && usage.system_blocks == 1);
    assert(garlic_save_usage(4, 1, 0, 0, 0, 6*65536, 8*65536, &usage) == 0);
    assert(usage.blocks == 8 && usage.free_blocks == 2 && usage.estimated);
    puts("Save registration allocation tests passed");
    return 0;
}
