/* See host-client.h. One request per stream, as the host answers with
 * Connection: close. */
#include "host-client.h"

#include <errno.h>
#include <netdb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

#define MAX_HEAD 16384
#define MAX_PATH_BYTES 4096
#define STATE_PREFIX "/_host/state/"

static wors_host_connect_fn connect_host;

void wors_host_set_connect(wors_host_connect_fn connect) { connect_host = connect; }

static int open_stream(int *fd) {
    if (!connect_host) return ENETUNREACH;
    int result = connect_host();
    if (result < 0) return -result;
    *fd = result;
    return 0;
}

static int write_all(int fd, const void *data, size_t size) {
    const uint8_t *p = (const uint8_t *)data;
    while (size) {
        ssize_t n = write(fd, p, size);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return n < 0 ? errno : EPIPE;
        p += n;
        size -= (size_t)n;
    }
    return 0;
}

/* Reads the status line and headers one byte at a time, so no byte after the
 * blank line is taken from a tunnel. */
static int read_head(int fd, char *head, size_t capacity, int *status) {
    size_t used = 0;
    while (used < 4 || memcmp(head + used - 4, "\r\n\r\n", 4) != 0) {
        if (used + 1 >= capacity) return EPROTO;
        ssize_t n = read(fd, head + used, 1);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return n < 0 ? errno : ECONNRESET;
        used++;
    }
    head[used] = '\0';
    if (strncmp(head, "HTTP/1.", 7) != 0 || head[8] != ' ') return EPROTO;
    *status = atoi(head + 9);
    return *status >= 100 && *status <= 599 ? 0 : EPROTO;
}

/* A header's value from a head read by read_head, or NULL. */
static const char *header_value(const char *head, const char *name) {
    size_t length = strlen(name);
    for (const char *line = strstr(head, "\r\n"); line && line[2] != '\r'; line = strstr(line + 2, "\r\n")) {
        if (strncasecmp(line + 2, name, length) == 0 && line[2 + length] == ':') {
            const char *value = line + 3 + length;
            while (*value == ' ') value++;
            return value;
        }
    }
    return NULL;
}

int wors_host_request(const char *method, const char *path, const char *headers,
                      const void *body, size_t body_length,
                      int *status, uint8_t **response, size_t *length) {
    int fd, error = open_stream(&fd);
    if (error) return error;
    *response = NULL;
    *length = 0;
    char head[MAX_HEAD];
    int n = snprintf(head, sizeof head, "%s %s HTTP/1.1\r\nHost: wors-host\r\nContent-Length: %zu\r\n%s\r\n",
                     method, path, body_length, headers ? headers : "");
    if (n < 0 || (size_t)n >= sizeof head) error = ENAMETOOLONG;
    if (!error) error = write_all(fd, head, (size_t)n);
    if (!error && body_length) error = write_all(fd, body, body_length);
    if (!error) error = read_head(fd, head, sizeof head, status);
    const char *declared = error ? NULL : header_value(head, "Content-Length");
    size_t want = declared ? strtoull(declared, NULL, 10) : 0;
    if (!error && strcmp(method, "HEAD") == 0) {
        *length = want; /* HEAD tells the size without the bytes */
        close(fd);
        return 0;
    }
    uint8_t *data = NULL;
    if (!error) {
        data = (uint8_t *)malloc(want + 1);
        if (!data) error = ENOMEM;
    }
    size_t got = 0;
    while (!error && got < want) {
        ssize_t r = read(fd, data + got, want - got);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) error = r < 0 ? errno : ECONNRESET;
        else got += (size_t)r;
    }
    close(fd);
    if (error) {
        free(data);
        return error;
    }
    data[got] = '\0';
    *response = data;
    *length = got;
    return 0;
}

int wors_host_tunnel_errno(int status) {
    switch (status) {
    case 200: return 0;
    case 400: return EINVAL;
    case 403: return EACCES;
    case 502: return ECONNREFUSED;
    case 503: return ENETUNREACH;
    case 504: return ETIMEDOUT;
    default: return EIO;
    }
}

int wors_host_tunnel(const char *host, unsigned port, int *out) {
    if (!host || !*host || strlen(host) > 253 || port == 0 || port > 65535 || strpbrk(host, " \r\n")) return EINVAL;
    int fd, error = open_stream(&fd);
    if (error) return error;
    char head[MAX_HEAD];
    int v6 = strchr(host, ':') != NULL;
    int n = snprintf(head, sizeof head, "CONNECT %s%s%s:%u HTTP/1.1\r\nHost: %s%s%s:%u\r\n\r\n",
                     v6 ? "[" : "", host, v6 ? "]" : "", port, v6 ? "[" : "", host, v6 ? "]" : "", port);
    int status = 0;
    error = write_all(fd, head, (size_t)n);
    if (!error) error = read_head(fd, head, sizeof head, &status);
    if (!error) error = wors_host_tunnel_errno(status);
    if (error) {
        close(fd);
        return error;
    }
    *out = fd;
    return 0;
}

/* Percent-encodes a name for a query or a path, keeping '/' when asked. */
static int encode(const char *in, char *out, size_t capacity, int keep_slash) {
    static const char hex[] = "0123456789ABCDEF";
    size_t used = 0;
    for (const unsigned char *p = (const unsigned char *)in; *p; p++) {
        int plain = (*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') || (*p >= '0' && *p <= '9') ||
                    *p == '-' || *p == '.' || *p == '_' || *p == '~' || (keep_slash && *p == '/');
        if (used + (plain ? 1 : 3) >= capacity) return ENAMETOOLONG;
        if (plain) {
            out[used++] = (char)*p;
        } else {
            out[used++] = '%';
            out[used++] = hex[*p >> 4];
            out[used++] = hex[*p & 15];
        }
    }
    out[used] = '\0';
    return 0;
}

int wors_host_resolve(const char *name, char (*addresses)[46], int max, int *count) {
    *count = 0;
    char path[600] = "/_host/dns?name=";
    if (!name || !*name || encode(name, path + strlen(path), sizeof path - strlen(path), 0)) return EAI_NONAME;
    int status;
    uint8_t *body;
    size_t length;
    if (wors_host_request("GET", path, NULL, NULL, 0, &status, &body, &length)) return EAI_AGAIN;
    int result = status == 200 ? 0 : status == 404 || status == 400 ? EAI_NONAME : status == 503 || status == 504 ? EAI_AGAIN : EAI_FAIL;
    const char *list = body ? strstr((const char *)body, "\"addresses\"") : NULL;
    if (!result && !(list = list ? strchr(list, '[') : NULL)) result = EAI_FAIL;
    /* The host sends only plain addresses: no escapes inside the strings. */
    for (const char *p = result ? NULL : list + 1; p && *p && *p != ']' && *count < max;) {
        const char *start = strchr(p, '"');
        const char *end = start ? strchr(start + 1, '"') : NULL;
        if (!end || end - start - 1 >= 46) break;
        memcpy(addresses[*count], start + 1, (size_t)(end - start - 1));
        addresses[(*count)++][end - start - 1] = '\0';
        p = end + 1;
        while (*p == ',' || *p == ' ') p++;
    }
    if (!result && !*count) result = EAI_NONAME;
    free(body);
    return result;
}

/* ------------------------------------------------------------ files */

static int state_path(const char *path, int folder, char *out, size_t capacity) {
    while (*path == '/') path++;
    strcpy(out, STATE_PREFIX);
    int error = encode(path, out + strlen(out), capacity - strlen(out) - 1, 1);
    if (error) return error;
    size_t n = strlen(out);
    if (folder && out[n - 1] != '/') strcpy(out + n, "/");
    if (!folder && out[n - 1] == '/' && n > strlen(STATE_PREFIX)) out[n - 1] = '\0';
    return 0;
}

static int state_errno(int status, int conflict) {
    switch (status) {
    case 200: case 201: return 0;
    case 400: return EINVAL;
    case 403: return EACCES;
    case 404: return ENOENT;
    case 409: return conflict;
    case 413: return EFBIG;
    case 507: return ENOSPC;
    default: return EIO;
    }
}

static int simple(const char *method, const char *path, const char *headers, const void *body, size_t size, int conflict) {
    int status;
    uint8_t *response;
    size_t length;
    int error = wors_host_request(method, path, headers, body, size, &status, &response, &length);
    free(response);
    return error ? error : state_errno(status, conflict);
}

int wors_state_stat(const char *path, int *type, uint64_t *size) {
    char url[MAX_PATH_BYTES];
    *type = 0;
    *size = 0;
    int error = state_path(path, 0, url, sizeof url);
    if (error) return error;
    for (int folder = 0; folder < 2; folder++) {
        if (folder && (error = state_path(path, 1, url, sizeof url))) return error;
        int status;
        uint8_t *response;
        size_t length;
        if ((error = wors_host_request("HEAD", url, NULL, NULL, 0, &status, &response, &length))) return error;
        free(response);
        if (status == 200) {
            *type = folder ? 2 : 1;
            *size = folder ? 0 : length;
            return 0;
        }
        if (status != 404) return state_errno(status, EEXIST);
    }
    return ENOENT;
}

int wors_state_open(const char *path, int create, int truncate, struct wors_state_file **out) {
    char url[MAX_PATH_BYTES];
    int error = state_path(path, 0, url, sizeof url);
    if (error) return error;
    struct wors_state_file *file = (struct wors_state_file *)calloc(1, sizeof *file);
    if (!file || !(file->path = strdup(url))) {
        free(file);
        return ENOMEM;
    }
    int status = 404;
    uint8_t *data = NULL;
    size_t length = 0;
    if (!truncate) error = wors_host_request("GET", url, NULL, NULL, 0, &status, &data, &length);
    if (!error && status == 200) {
        file->data = data;
        file->length = file->capacity = length;
    } else if (!error && status == 404 && (create || truncate)) {
        free(data);
        file->dirty = 1; /* a new file exists once it's synced, as an empty one */
        if (truncate && !create) {
            int type;
            uint64_t size;
            error = wors_state_stat(path, &type, &size);
            if (!error && type != 1) error = type ? EISDIR : ENOENT;
        }
    } else {
        free(data);
        if (!error) error = state_errno(status, EISDIR);
    }
    if (!error && file->dirty) error = wors_state_sync(file);
    if (error) {
        free(file->data);
        free(file->path);
        free(file);
        return error;
    }
    *out = file;
    return 0;
}

int wors_state_pread(struct wors_state_file *file, void *buffer, size_t size, uint64_t offset, size_t *read) {
    *read = 0;
    if (offset >= file->length) return 0;
    size_t n = file->length - (size_t)offset < size ? file->length - (size_t)offset : size;
    memcpy(buffer, file->data + offset, n);
    *read = n;
    return 0;
}

static int reserve(struct wors_state_file *file, size_t length) {
    if (length <= file->capacity) return 0;
    size_t capacity = file->capacity ? file->capacity : 4096;
    while (capacity < length) capacity *= 2;
    uint8_t *data = (uint8_t *)realloc(file->data, capacity);
    if (!data) return ENOMEM;
    file->data = data;
    file->capacity = capacity;
    return 0;
}

int wors_state_pwrite(struct wors_state_file *file, const void *buffer, size_t size, uint64_t offset) {
    if (offset + size > 32u * 1024 * 1024) return EFBIG; /* the host's limit for one file */
    int error = reserve(file, (size_t)offset + size);
    if (error) return error;
    if (offset > file->length) memset(file->data + file->length, 0, (size_t)offset - file->length);
    memcpy(file->data + offset, buffer, size);
    if (offset + size > file->length) file->length = (size_t)offset + size;
    file->dirty = 1;
    return 0;
}

int wors_state_truncate(struct wors_state_file *file, uint64_t length) {
    if (length > 32u * 1024 * 1024) return EFBIG;
    int error = reserve(file, (size_t)length);
    if (error) return error;
    if (length > file->length) memset(file->data + file->length, 0, (size_t)length - file->length);
    file->length = (size_t)length;
    file->dirty = 1;
    return 0;
}

int wors_state_sync(struct wors_state_file *file) {
    if (!file->dirty) return 0;
    int error = simple("PUT", file->path, NULL, file->data, file->length, EISDIR);
    if (!error) file->dirty = 0;
    return error;
}

int wors_state_close(struct wors_state_file *file) {
    int error = wors_state_sync(file);
    free(file->data);
    free(file->path);
    free(file);
    return error;
}

int wors_state_mkdir(const char *path) {
    char url[MAX_PATH_BYTES];
    int type;
    uint64_t size;
    int error = wors_state_stat(path, &type, &size);
    if (!error) return EEXIST; /* mkdir() fails on anything already there */
    if (error != ENOENT) return error;
    if ((error = state_path(path, 1, url, sizeof url))) return error;
    return simple("PUT", url, NULL, NULL, 0, EEXIST);
}

int wors_state_unlink(const char *path) {
    char url[MAX_PATH_BYTES];
    int error = state_path(path, 0, url, sizeof url);
    return error ? error : simple("DELETE", url, NULL, NULL, 0, EBUSY);
}

int wors_state_rename(const char *from, const char *to) {
    char a[MAX_PATH_BYTES], b[MAX_PATH_BYTES], header[MAX_PATH_BYTES + 32];
    int error = state_path(from, 0, a, sizeof a);
    if (!error) error = state_path(to, 0, b, sizeof b);
    if (error) return error;
    snprintf(header, sizeof header, "Destination: %s\r\n", b);
    return simple("MOVE", a, header, NULL, 0, ENOTEMPTY);
}

int wors_state_list(const char *path, char **json) {
    char url[MAX_PATH_BYTES];
    int error = state_path(path, 1, url, sizeof url);
    if (error) return error;
    int status;
    uint8_t *body;
    size_t length;
    if ((error = wors_host_request("GET", url, NULL, NULL, 0, &status, &body, &length))) return error;
    if (status != 200) {
        free(body);
        return state_errno(status, ENOTDIR);
    }
    *json = (char *)body;
    return 0;
}
