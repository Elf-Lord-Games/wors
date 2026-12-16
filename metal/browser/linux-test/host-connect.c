// Linux stand-in for the WOrS libc: TCP connections are opened by the host
// process and reach this one as a local stream. No AF_INET socket is created here.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#define REAL(name) __typeof__(name) *real = (__typeof__(name) *)dlsym(RTLD_NEXT, #name)
static struct sockaddr_in peer[1024];
static int ours(int fd) { return fd >= 0 && fd < 1024 && peer[fd].sin_family; }

int socket(int domain, int type, int protocol)
{
    REAL(socket);
    if (domain != AF_INET) return domain == AF_INET6 ? (errno = EAFNOSUPPORT, -1) : real(domain, type, protocol);
    if ((type & 0xf) != SOCK_STREAM) { errno = EPROTONOSUPPORT; return -1; }
    const int fd = real(AF_UNIX, type, 0);
    if (fd >= 0 && fd < 1024) peer[fd] = (struct sockaddr_in){ .sin_family = AF_INET };
    return fd;
}
int close(int fd) { REAL(close); if (ours(fd)) peer[fd].sin_family = 0; return real(fd); }
int connect(int fd, const struct sockaddr *address, socklen_t length)
{
    REAL(connect);
    if (!ours(fd) || address->sa_family != AF_INET) return real(fd, address, length);
    memcpy(&peer[fd], address, sizeof peer[fd]);
    struct sockaddr_un host = { .sun_family = AF_UNIX };
    strncpy(host.sun_path, getenv("WORS_HOST_SOCKET"), sizeof host.sun_path - 1);
    char text[INET_ADDRSTRLEN], line[64];
    inet_ntop(AF_INET, &peer[fd].sin_addr, text, sizeof text);
    const int size = snprintf(line, sizeof line, "CONNECT %s:%u\n", text, ntohs(peer[fd].sin_port));
    if (real(fd, (struct sockaddr *)&host, sizeof host)) return -1;
    return send(fd, line, (size_t)size, MSG_NOSIGNAL) == size ? 0 : -1;
}
static int name(int which, int fd, struct sockaddr *address, socklen_t *length)
{
    struct sockaddr_in value = peer[fd];
    if (!which) { value.sin_port = htons(40000 + fd); value.sin_addr.s_addr = htonl(INADDR_LOOPBACK); }
    memcpy(address, &value, *length < sizeof value ? *length : sizeof value);
    *length = sizeof value;
    return 0;
}
int getsockname(int fd, struct sockaddr *a, socklen_t *l) { REAL(getsockname); return ours(fd) ? name(0, fd, a, l) : real(fd, a, l); }
int getpeername(int fd, struct sockaddr *a, socklen_t *l) { REAL(getpeername); return ours(fd) ? name(1, fd, a, l) : real(fd, a, l); }
int setsockopt(int fd, int level, int option, const void *value, socklen_t size) { REAL(setsockopt); return ours(fd) && level == IPPROTO_TCP ? 0 : real(fd, level, option, value, size); }
