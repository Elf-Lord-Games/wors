/* host-client.c against the real host core (guest-host.mjs), over TCP.
 * Run by test-host-client.sh. */
#include "../host-client.h"

#include <arpa/inet.h>
#include <errno.h>
#include <netdb.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int port, echo_port, failures;

#define CHECK(cond) do { if (!(cond)) { printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); failures++; } } while (0)

static int tcp(void) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in a = {0};
    a.sin_family = AF_INET;
    a.sin_port = htons((unsigned short)port);
    a.sin_addr.s_addr = htonl(0x7f000001);
    if (fd < 0 || connect(fd, (struct sockaddr *)&a, sizeof a) < 0) return -errno;
    return fd;
}

static void network(void) {
    char addresses[4][46];
    int count;
    CHECK(wors_host_resolve("echo.test", addresses, 4, &count) == 0 && count == 1 && !strcmp(addresses[0], "127.0.0.1"));
    CHECK(wors_host_resolve("ECHO.test.", addresses, 4, &count) == 0 && count == 1);
    CHECK(wors_host_resolve("nope.test", addresses, 4, &count) == EAI_NONAME && count == 0);
    CHECK(wors_host_resolve("bad name", addresses, 4, &count) == EAI_NONAME);

    int fd = -1;
    CHECK(wors_host_tunnel("127.0.0.1", (unsigned)echo_port, &fd) == 0);
    char buffer[16] = {0};
    CHECK(write(fd, "ping", 4) == 4);
    size_t got = 0;
    while (got < 4) {
        ssize_t n = read(fd, buffer + got, sizeof buffer - got);
        if (n <= 0) break;
        got += (size_t)n;
    }
    CHECK(got == 4 && !memcmp(buffer, "ping", 4));
    close(fd);
    CHECK(wors_host_tunnel("127.0.0.1", 1, &fd) == ECONNREFUSED);
    CHECK(wors_host_tunnel("a b", 80, &fd) == EINVAL);
    CHECK(wors_host_tunnel("example.org", 0, &fd) == EINVAL);
    CHECK(wors_host_tunnel_errno(503) == ENETUNREACH && wors_host_tunnel_errno(504) == ETIMEDOUT && wors_host_tunnel_errno(403) == EACCES);
}

static void state(void) {
    struct wors_state_file *f;
    int type;
    uint64_t size;
    CHECK(wors_state_open("WebKit/Cookies.db", 0, 0, &f) == ENOENT);
    CHECK(wors_state_open("WebKit/Cookies.db", 1, 0, &f) == 0);
    CHECK(wors_state_stat("WebKit/Cookies.db", &type, &size) == 0 && type == 1 && size == 0);
    CHECK(wors_state_stat("WebKit", &type, &size) == 0 && type == 2);
    CHECK(wors_state_pwrite(f, "hello", 5, 0) == 0);
    CHECK(wors_state_pwrite(f, "!", 1, 9) == 0); /* a hole reads as zeros */
    CHECK(wors_state_sync(f) == 0);
    CHECK(wors_state_close(f) == 0);

    CHECK(wors_state_open("WebKit/Cookies.db", 0, 0, &f) == 0);
    char buffer[16];
    size_t n;
    CHECK(wors_state_pread(f, buffer, sizeof buffer, 0, &n) == 0 && n == 10 && !memcmp(buffer, "hello\0\0\0\0!", 10));
    CHECK(wors_state_pread(f, buffer, 4, 3, &n) == 0 && n == 4 && !memcmp(buffer, "lo\0\0", 4));
    CHECK(wors_state_pread(f, buffer, 4, 50, &n) == 0 && n == 0);
    CHECK(wors_state_truncate(f, 2) == 0);
    CHECK(wors_state_close(f) == 0);
    CHECK(wors_state_stat("WebKit/Cookies.db", &type, &size) == 0 && type == 1 && size == 2);

    CHECK(wors_state_open("WebKit/Cookies.db", 1, 1, &f) == 0 && f->length == 0);
    CHECK(wors_state_close(f) == 0);
    CHECK(wors_state_stat("WebKit/Cookies.db", &type, &size) == 0 && size == 0);
    CHECK(wors_state_open("missing", 0, 1, &f) == ENOENT);

    CHECK(wors_state_mkdir("WebKit/IndexedDB/v1") == 0);
    CHECK(wors_state_mkdir("WebKit/IndexedDB/v1") == EEXIST);
    CHECK(wors_state_mkdir("WebKit/Cookies.db") == EEXIST);
    CHECK(wors_state_open("WebKit/IndexedDB/v1/https_example.org 0 ünï.sqlite3", 1, 0, &f) == 0);
    CHECK(wors_state_pwrite(f, "db", 2, 0) == 0);
    CHECK(wors_state_close(f) == 0);
    char *json;
    CHECK(wors_state_list("WebKit/IndexedDB/v1", &json) == 0 && strstr(json, "https_example.org 0 ünï.sqlite3"));
    free(json);
    CHECK(wors_state_list("nope", &json) == ENOENT);

    CHECK(wors_state_rename("WebKit/IndexedDB/v1/https_example.org 0 ünï.sqlite3", "WebKit/moved.sqlite3") == 0);
    CHECK(wors_state_stat("WebKit/moved.sqlite3", &type, &size) == 0 && size == 2);
    CHECK(wors_state_rename("missing", "x") == ENOENT);
    CHECK(wors_state_unlink("WebKit/moved.sqlite3") == 0);
    CHECK(wors_state_unlink("WebKit/moved.sqlite3") == ENOENT);
    CHECK(wors_state_stat("WebKit/moved.sqlite3", &type, &size) == ENOENT && type == 0);
    CHECK(wors_state_open("../escape", 1, 0, &f) == EINVAL);

    /* Bigger than one read from the socket. */
    CHECK(wors_state_open("big", 1, 1, &f) == 0);
    static char big[3 * 1024 * 1024];
    for (size_t i = 0; i < sizeof big; i++) big[i] = (char)(i * 7);
    CHECK(wors_state_pwrite(f, big, sizeof big, 0) == 0);
    CHECK(wors_state_close(f) == 0);
    CHECK(wors_state_open("big", 0, 0, &f) == 0 && f->length == sizeof big && !memcmp(f->data, big, sizeof big));
    CHECK(wors_state_pwrite(f, big, 1, 33u * 1024 * 1024) == EFBIG);
    CHECK(wors_state_close(f) == 0);
}

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    port = atoi(argv[1]);
    echo_port = atoi(argv[2]);
    char addresses[1][46];
    int count;
    CHECK(wors_host_resolve("echo.test", addresses, 1, &count) == EAI_AGAIN); /* no stream yet */
    wors_host_set_connect(tcp);
    network();
    state();
    printf(failures ? "%d failed\n" : "host client: all checks passed\n", failures);
    return failures != 0;
}
