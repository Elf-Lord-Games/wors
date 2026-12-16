#include <cstdio>
#include <ft2build.h>
#include FT_FREETYPE_H
#include <hb-icu.h>
#include <unicode/ucol.h>
#include <unicode/ustring.h>

int main() {
    UErrorCode status = U_ZERO_ERROR;
    UChar input[16];
    int32_t length = 0;
    u_strFromUTF8(input, 16, &length, "stra\xc3\x9f" "e", -1, &status);
    UChar upper[16];
    u_strToUpper(upper, 16, input, length, "de", &status);
    if (U_FAILURE(status) || u_strcmp(upper, u"STRASSE"))
        return 1;

    UCollator *collator = ucol_open("sv", &status);
    if (U_FAILURE(status) || !collator)
        return 2;
    auto order = ucol_strcollUTF8(collator, "\xc3\xa4", -1, "z", -1, &status);
    ucol_close(collator);
    if (U_FAILURE(status) || order != UCOL_GREATER)
        return 3;

    if (hb_unicode_general_category(hb_icu_get_unicode_funcs(), 0x00e4) != HB_UNICODE_GENERAL_CATEGORY_LOWERCASE_LETTER)
        return 4;
    FT_Library freetype;
    if (FT_Init_FreeType(&freetype) || FT_Done_FreeType(freetype))
        return 5;

    std::puts("WORS_TEXT_SMOKE_PASSED");
    return 0;
}
