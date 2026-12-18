#include <gcrypt.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>

static gpgrt_lock_t lock = GPGRT_LOCK_INITIALIZER;
static pthread_mutex_t native_lock = PTHREAD_MUTEX_INITIALIZER;

_Static_assert(sizeof(lock.u._priv) == sizeof(native_lock), "Libgpg-error mutex ABI mismatch");

int main(void) {
    static const unsigned char expected_digest[32] = {
        0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea,
        0x41, 0x41, 0x40, 0xde, 0x5d, 0xae, 0x22, 0x23,
        0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c,
        0xb4, 0x10, 0xff, 0x61, 0xf2, 0x00, 0x15, 0xad,
    };
    unsigned char digest[32];
    unsigned char first[32];
    unsigned char second[32];

    if (memcmp((const void *)lock.u._priv, &native_lock, sizeof(native_lock)) ||
            gpgrt_lock_lock(&lock) || gpgrt_lock_unlock(&lock) || gpgrt_lock_destroy(&lock))
        return 1;
    if (!gcry_check_version(GCRYPT_VERSION) ||
            gcry_control(GCRYCTL_INIT_SECMEM, 16384, 0) ||
            gcry_control(GCRYCTL_INITIALIZATION_FINISHED, 0))
        return 2;
    void *secure = gcry_malloc_secure(sizeof(first));
    if (!secure || !gcry_is_secure(secure))
        return 5;
    gcry_randomize(secure, sizeof(first), GCRY_STRONG_RANDOM);
    gcry_free(secure);
    gcry_md_hash_buffer(GCRY_MD_SHA256, digest, "abc", 3);
    if (memcmp(digest, expected_digest, sizeof(digest)))
        return 3;
    gcry_randomize(first, sizeof(first), GCRY_STRONG_RANDOM);
    gcry_randomize(second, sizeof(second), GCRY_STRONG_RANDOM);
    if (!memcmp(first, second, sizeof(first)))
        return 4;
    puts("WORS_CRYPTO_SMOKE_PASSED");
    return 0;
}
