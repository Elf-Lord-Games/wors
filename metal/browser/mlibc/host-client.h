/* The engine's side of the host API (docs/host-api.md, "The engine's network"
 * and "The engine's files"): plain C over a stream to the host, so sysdeps.cpp
 * can turn a connect(), getaddrinfo() or a file under the engine's folder into
 * a request. On the kernel the stream comes from WORS_HOST_CONNECT; the tests
 * use a TCP connection to a host that treats it as a guest.
 *
 * Every function returns 0 or a positive errno (getaddrinfo's EAI_* for
 * wors_host_resolve). HTTP statuses become errno values here and nowhere else.
 */
#ifndef WORS_HOST_CLIENT_H
#define WORS_HOST_CLIENT_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Opens a new stream to the host: a file descriptor, or a negative errno. */
typedef int (*wors_host_connect_fn)(void);
void wors_host_set_connect(wors_host_connect_fn connect);

/* One request. On success *status is the HTTP status and *body (malloc'd, NUL
 * terminated, or NULL when empty) holds *length bytes; free it. */
int wors_host_request(const char *method, const char *path, const char *headers,
                      const void *body, size_t body_length,
                      int *status, uint8_t **response, size_t *length);

/* CONNECT host:port on a new stream. On success *fd carries bytes both ways. */
int wors_host_tunnel(const char *host, unsigned port, int *fd);
/* The errno a CONNECT status means: 200 -> 0. */
int wors_host_tunnel_errno(int status);

/* GET /_host/dns. Fills up to max addresses (each up to 46 bytes with its NUL),
 * IPv4 first; returns 0 or an EAI_* code. */
int wors_host_resolve(const char *name, char (*addresses)[46], int max, int *count);

/* A file under /_host/state/, kept whole in memory while it's open. */
struct wors_state_file {
    char *path;          /* the request path, /_host/state/... */
    uint8_t *data;
    size_t length, capacity;
    int dirty;
};

/* path is relative to the engine's folder, such as "WebKit/Cookies.db".
 * create: make it if missing; truncate: start empty. */
int wors_state_open(const char *path, int create, int truncate, struct wors_state_file **out);
int wors_state_pread(struct wors_state_file *file, void *buffer, size_t size, uint64_t offset, size_t *read);
int wors_state_pwrite(struct wors_state_file *file, const void *buffer, size_t size, uint64_t offset);
int wors_state_truncate(struct wors_state_file *file, uint64_t length);
int wors_state_sync(struct wors_state_file *file);   /* PUT if changed */
int wors_state_close(struct wors_state_file *file);  /* sync, then free */

int wors_state_mkdir(const char *path);
int wors_state_unlink(const char *path);             /* a file or a folder */
int wors_state_rename(const char *from, const char *to);
/* type: 0 none, 1 file, 2 folder. */
int wors_state_stat(const char *path, int *type, uint64_t *size);
/* The folder's listing as JSON {"entries": [...]}, malloc'd; free it. */
int wors_state_list(const char *path, char **json);

#ifdef __cplusplus
}
#endif

#endif
