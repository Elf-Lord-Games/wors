#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <unistd.h>
#include <wors/process.h>
#include <wors/shared.h>

static int verify_local_socket(void) {
    int fds[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_NONBLOCK | SOCK_CLOEXEC, 0, fds))
        return 1;
    int type;
    socklen_t length = sizeof(type);
    struct sockaddr address;
    socklen_t address_length = sizeof(address);
    if (getsockopt(fds[0], SOL_SOCKET, SO_TYPE, &type, &length) || length != sizeof(type) || type != SOCK_SEQPACKET ||
            getsockname(fds[0], &address, &address_length) || address.sa_family != AF_UNIX ||
            getpeername(fds[0], &address, &address_length) || address.sa_family != AF_UNIX)
        return 6;
    char data[2];
    if (fcntl(fds[0], F_GETFD) != FD_CLOEXEC || !(fcntl(fds[0], F_GETFL) & O_NONBLOCK) ||
            recv(fds[0], data, sizeof(data), 0) != -1 || errno != EAGAIN)
        return 2;
    int duplicate = dup(fds[1]);
    if (duplicate < 0 || close(fds[1]) || send(duplicate, "hello", 5, 0) != 5)
        return 3;
    struct iovec part = {data, sizeof(data)};
    struct msghdr message = {.msg_iov = &part, .msg_iovlen = 1};
    if (recvmsg(fds[0], &message, 0) != sizeof(data) || memcmp(data, "he", sizeof(data)) ||
            !(message.msg_flags & MSG_TRUNC) || recv(fds[0], data, sizeof(data), 0) != -1 || errno != EAGAIN)
        return 4;
    if (close(duplicate) || recv(fds[0], data, sizeof(data), 0) != 0 || close(fds[0]))
        return 5;
    return 0;
}

int main(void) {
    int error = verify_local_socket();
    if (error)
        return error;
    int fds[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, fds))
        return 10;
    const char *args[] = {"socket-child", NULL};
    pid_t child;
    if (wors_spawn_program_with_fd("/EFI/WORS/socket-child.elf", args, fds[1], 7, &child) || close(fds[1]))
        return 11;
    int shared = wors_shared_memory_create(8192);
    if (shared < 0 || ftruncate(shared, 8192))
        return 20;
    char *pixels = mmap(NULL, 8192, PROT_READ | PROT_WRITE, MAP_SHARED, shared, 0);
    if (pixels == MAP_FAILED)
        return 21;
    pixels[0] = 'W';
    pixels[4096] = 'R';
    int extra[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET, 0, extra))
        return 22;
    char first[] = "browser";
    char second[] = "-ipc";
    struct iovec parts[] = {{first, sizeof(first) - 1}, {second, sizeof(second) - 1}};
    union { struct cmsghdr align; unsigned char bytes[CMSG_SPACE(2 * sizeof(int))]; } control = {0};
    struct msghdr message = {.msg_iov = parts, .msg_iovlen = 2,
        .msg_control = control.bytes, .msg_controllen = sizeof(control.bytes)};
    struct cmsghdr *header = CMSG_FIRSTHDR(&message);
    header->cmsg_len = CMSG_LEN(2 * sizeof(int));
    header->cmsg_level = SOL_SOCKET;
    header->cmsg_type = SCM_RIGHTS;
    int attachments[] = {shared, extra[1]};
    memcpy(CMSG_DATA(header), attachments, sizeof(attachments));
    if (sendmsg(fds[0], &message, MSG_NOSIGNAL) != 11 || close(shared) || close(extra[1]))
        return 12;
    struct pollfd ready = {.fd = fds[0], .events = POLLIN};
    char response[11];
    if (poll(&ready, 1, 1500) != 1 || !(ready.revents & POLLIN) ||
            recv(fds[0], response, sizeof(response), 0) != sizeof(response) || memcmp(response, "child-reply", sizeof(response)))
        return 13;
    char transferred[10];
    if (recv(extra[0], transferred, sizeof(transferred), 0) != sizeof(transferred) || memcmp(transferred, "attachment", sizeof(transferred)) ||
            pixels[0] != 'W' || pixels[4096] != 'C' || close(extra[0]) || munmap(pixels, 8192))
        return 23;
    int status;
    if (wors_wait_program(child, &status) || status != 17 || poll(&ready, 1, 0) != 1 ||
            !(ready.revents & POLLHUP) || recv(fds[0], response, sizeof(response), 0) != 0 || close(fds[0]))
        return 14;
    puts("WORS_PROCESS_SOCKET_PASSED");
    return 0;
}
