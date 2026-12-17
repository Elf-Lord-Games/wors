#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

int main(void) {
    const int fd = 7;
    struct stat info;
    if (fstat(fd, &info) || !S_ISSOCK(info.st_mode) || fcntl(fd, F_GETFD) ||
            (fcntl(fd, F_GETFL) & O_ACCMODE) != O_RDWR)
        return 1;
    char first[7];
    char second[4];
    struct iovec parts[] = {{first, sizeof(first)}, {second, sizeof(second)}};
    union { struct cmsghdr align; unsigned char bytes[CMSG_SPACE(2 * sizeof(int))]; } control = {0};
    struct msghdr message = {.msg_iov = parts, .msg_iovlen = 2,
        .msg_control = control.bytes, .msg_controllen = sizeof(control.bytes)};
    if (recvmsg(fd, &message, MSG_CMSG_CLOEXEC) != 11 || memcmp(first, "browser", sizeof(first)) ||
            memcmp(second, "-ipc", sizeof(second)) || message.msg_flags)
        return 2;
    struct cmsghdr *header = CMSG_FIRSTHDR(&message);
    if (!header || header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS ||
            header->cmsg_len != CMSG_LEN(2 * sizeof(int)))
        return 4;
    int attachments[2];
    memcpy(attachments, CMSG_DATA(header), sizeof(attachments));
    if (fcntl(attachments[0], F_GETFD) != FD_CLOEXEC || fcntl(attachments[1], F_GETFD) != FD_CLOEXEC ||
            fstat(attachments[0], &info) || info.st_size != 8192 || !S_ISREG(info.st_mode))
        return 5;
    char *pixels = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, attachments[0], 4096);
    if (pixels == MAP_FAILED || pixels[0] != 'R' || close(attachments[0]))
        return 6;
    pixels[0] = 'C';
    if (munmap(pixels, 4096) || send(attachments[1], "attachment", 10, MSG_NOSIGNAL) != 10 || close(attachments[1]))
        return 7;
    if (send(fd, "child-reply", 11, MSG_NOSIGNAL) != 11 || close(fd))
        return 3;
    puts("WORS_CHILD_SOCKET_VERIFIED");
    return 17;
}
