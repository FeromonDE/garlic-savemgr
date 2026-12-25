#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "CMP/metadata_layout.h"

static void w16(uint8_t *p, uint16_t n) { p[0] = n; p[1] = n >> 8; }
static void w32(uint8_t *p, uint32_t n) { for (unsigned i=0;i<4;i++) p[i] = n >> (i*8); }
static size_t sfo(uint8_t *buf, unsigned width, uint32_t data_blocks, uint32_t system_blocks) {
    static const char *names[] = {"FORMAT","SAVEDATA_BLOCKS","SYSTEM_BLOCKS","TITLE_ID"};
    const uint32_t keys = 20 + 4*16;
    uint32_t data = keys, kp = 0, vp = 0;
    for (unsigned i=0;i<4;i++) data += (uint32_t)strlen(names[i])+1;
    memset(buf,0,256); memcpy(buf,"\0PSF",4); w32(buf+4,0x101);
    w32(buf+8,keys); w32(buf+12,data); w32(buf+16,4);
    for (unsigned i=0;i<4;i++) {
        uint8_t *e = buf+20+i*16;
        uint32_t len = i==0?4:i==3?10:width;
        w16(e,kp); w16(e+2,i==0||i==3?0x0204:width==4?0x0404:0x0004);
        w32(e+4,len); w32(e+8,len); w32(e+12,vp);
        strcpy((char *)buf+keys+kp,names[i]); kp += (uint32_t)strlen(names[i])+1;
        if(i==0) memcpy(buf+data+vp,"ppr",4);
        else if(i==3) memcpy(buf+data+vp,"PPSA12345",10);
        else w32(buf+data+vp,i==1?data_blocks:system_blocks);
        vp += len;
    }
    return data+vp;
}
int main(void) {
    chives_geometry_t g = {.version=2,.block_count=8,.original_image_size_bytes=8*65536,
        .block_size_bytes=65536,.backup_header_count=1,.fs_ext=0,.has_fs_ext=1,.mode_raw=0x000d};
    uint8_t buf[256];
    for (unsigned w=4;w<=8;w+=4) {
        size_t n=sfo(buf,w,8,0);
        assert(garlic_legacy_sfo_matches(&g,buf,n));
        n=sfo(buf,w,6,3);
        assert(!garlic_legacy_sfo_matches_fresh(&g,buf,n));
        assert(garlic_legacy_sfo_normalize(&g,buf,n));
        assert(garlic_legacy_sfo_matches_fresh(&g,buf,n));
        assert(!garlic_legacy_sfo_matches(&g,buf,n));
        uint32_t data=chives_le32(buf+12);
        assert(chives_le32(buf+data+4)==6 && chives_le32(buf+data+4+w)==0);
        g.original_image_size_bytes=7*65536;
        assert(!garlic_legacy_geometry_matches(&g));
        assert(garlic_legacy_sfo_matches_fresh(&g,buf,n));
        g.original_image_size_bytes=8*65536;
        buf[0]=1;
        assert(!garlic_legacy_sfo_normalize(&g,buf,n));
        assert(!garlic_legacy_sfo_matches_fresh(&g,buf,n));
    }
    puts("Physical SFO layout regression tests passed");
    return 0;
}
