/*
 * The stage-2 init: PID 1 of the WOrS image that has no Linux distribution.
 *
 * The kernel unpacks the initramfs (everything WOrS needs, in RAM) and runs
 * this. It:
 *   1. mounts /proc, /sys, /dev, /dev/pts, /dev/shm, /run and /tmp,
 *   2. brings up the loopback network (WOrS is served on 127.0.0.1),
 *   3. starts udevd, which loads the drivers for the hardware it finds,
 *   4. starts seatd, so the kiosk can use the screen and input as a normal user,
 *   5. starts the host (wors-qjs running wors-host.js) and waits until it serves,
 *   6. starts the kiosk (cage running Chromium, pointed at WOrS) as `user`,
 * and then restarts the host or the kiosk if either stops.
 *
 * SIGUSR2 powers off and SIGTERM or SIGINT (Ctrl+Alt+Del) reboots, as with
 * busybox init: that's how wors-host asks for it. Kernel command line:
 * wors.fake=1 starts the host in test mode (docs/host-api.md).
 *
 * Progress goes to the console with the time since boot, so CI can read it
 * off the serial port.
 */

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <net/if.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define USER_UID 1000
#define USER_GID 1000

static volatile sig_atomic_t shutdown_how; /* 0, or RB_POWER_OFF / RB_AUTOBOOT */
static char fake[8] = "0";

static double uptime(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_BOOTTIME, &ts);
    return ts.tv_sec + ts.tv_nsec / 1e9;
}

static void say(const char *fmt, ...)
{
    va_list ap;
    printf("wors-init [%7.3f] ", uptime());
    va_start(ap, fmt);
    vprintf(fmt, ap);
    va_end(ap);
    printf("\n");
    fflush(stdout);
}

static void mnt(const char *type, const char *dir, unsigned long flags, const char *opts)
{
    mkdir(dir, 0755);
    if (mount(type, dir, type, flags, opts) < 0 && errno != EBUSY)
        say("mount %s on %s: %s", type, dir, strerror(errno));
}

static void loopback_up(void)
{
    int s = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    struct ifreq ifr;
    struct sockaddr_in *sin = (struct sockaddr_in *)&ifr.ifr_addr;

    memset(&ifr, 0, sizeof(ifr));
    strcpy(ifr.ifr_name, "lo");
    sin->sin_family = AF_INET;
    sin->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (ioctl(s, SIOCSIFADDR, &ifr) < 0)
        say("lo address: %s", strerror(errno));
    sin->sin_addr.s_addr = htonl(0xff000000);
    ioctl(s, SIOCSIFNETMASK, &ifr);
    ioctl(s, SIOCGIFFLAGS, &ifr);
    ifr.ifr_flags |= IFF_UP | IFF_RUNNING;
    if (ioctl(s, SIOCSIFFLAGS, &ifr) < 0)
        say("lo up: %s", strerror(errno));
    close(s);
}

/* Starts a program. as_user: drop to `user`. Returns its pid. */
static pid_t spawn(char *const argv[], char *const envp[], int as_user)
{
    pid_t pid = fork();
    if (pid == 0) {
        sigset_t none;
        sigemptyset(&none);
        sigprocmask(SIG_SETMASK, &none, NULL);
        setsid();
        if (as_user) {
            gid_t groups[] = {44 /* video */, 104 /* input */, 105 /* render */, 29 /* audio */};
            if (setgroups(4, groups) < 0 || setgid(USER_GID) < 0 || setuid(USER_UID) < 0)
                _exit(126);
            if (chdir("/home/user") < 0)
                _exit(126);
        }
        execve(argv[0], argv, envp);
        fprintf(stderr, "wors-init: can't run %s: %s\n", argv[0], strerror(errno));
        _exit(127);
    }
    if (pid < 0)
        say("fork: %s", strerror(errno));
    return pid;
}

/* Runs a program and waits for it. */
static int run(char *const argv[])
{
    char *envp[] = {"PATH=/usr/sbin:/usr/bin", NULL};
    int status = 0;
    pid_t pid = spawn(argv, envp, 0);
    if (pid > 0)
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR)
            ;
    return status;
}

static int port_open(int port)
{
    int s = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0), ok;
    struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    ok = connect(s, (struct sockaddr *)&a, sizeof(a)) == 0;
    close(s);
    return ok;
}

static pid_t start_host(void)
{
    char fake_env[32];
    char *argv[] = {"/usr/bin/wors-qjs", "/opt/wors-host/wors-host.js", NULL};
    snprintf(fake_env, sizeof(fake_env), "WORS_HOST_FAKE=%s", fake);
    char *envp[] = {"WORS_ROOT=/opt/wors", "WORS_PORT=8080", "WORS_STATE=/var/lib/wors", fake_env, NULL};
    return spawn(argv, envp, 0);
}

static pid_t start_session(void)
{
    char *argv[] = {
        "/usr/bin/cage", "-d", "-s", "--",
        "/usr/lib/chromium/chromium", "--kiosk", "--ozone-platform=wayland", "--no-first-run", "--noerrdialogs",
        "--disable-infobars", "--disable-session-crashed-bubble", "--disable-features=Translate,MediaRouter",
        "--check-for-update-interval=31536000", "--password-store=basic", "--autoplay-policy=no-user-gesture-required",
        "--disable-gpu", "--disable-dev-shm-usage", "--no-default-browser-check", "--disable-breakpad",
        "--load-extension=/opt/wors/extension",
        "--user-data-dir=/home/user/.config/wors-chromium", "http://localhost:8080/", NULL};
    char *envp[] = {
        "HOME=/home/user", "USER=user", "LOGNAME=user", "PATH=/usr/bin", "LANG=C.UTF-8", "TZ=UTC",
        "XDG_RUNTIME_DIR=/run/user/1000", "XDG_SESSION_TYPE=wayland", "XDG_CONFIG_HOME=/home/user/.config",
        "LIBSEAT_BACKEND=seatd", "WLR_RENDERER=pixman", "WLR_NO_HARDWARE_CURSORS=1",
        "XKB_DEFAULT_LAYOUT=us", "FONTCONFIG_FILE=/etc/fonts/fonts.conf", NULL};
    return spawn(argv, envp, 1);
}

static void on_signal(int sig)
{
    shutdown_how = sig == SIGUSR2 ? RB_POWER_OFF : RB_AUTOBOOT;
}

static void read_cmdline(void)
{
    char buf[4096] = "";
    int fd = open("/proc/cmdline", O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
        ssize_t n = read(fd, buf, sizeof(buf) - 1);
        buf[n > 0 ? n : 0] = 0;
        close(fd);
    }
    if (strstr(buf, "wors.fake=1"))
        strcpy(fake, "1");
}

static void shut_down(int how)
{
    say(how == RB_POWER_OFF ? "powering off" : "rebooting");
    kill(-1, SIGTERM);
    for (int i = 0; i < 30 && waitpid(-1, NULL, WNOHANG) >= 0; i++)
        usleep(100000);
    kill(-1, SIGKILL);
    sync();
    reboot(how);
    for (;;)
        pause();
}

int main(void)
{
    struct sigaction sa = {.sa_handler = on_signal};
    sigset_t block, empty;

    if (getpid() != 1) {
        fprintf(stderr, "wors-init must be PID 1\n");
        return 1;
    }
    sigaction(SIGUSR2, &sa, NULL);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    reboot(RB_DISABLE_CAD); /* Ctrl+Alt+Del: SIGINT to us, not an instant reset */
    signal(SIGCHLD, SIG_DFL);

    mnt("proc", "/proc", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL);
    mnt("sysfs", "/sys", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL);
    mnt("devtmpfs", "/dev", MS_NOSUID, "mode=0755");
    mnt("devpts", "/dev/pts", MS_NOSUID | MS_NOEXEC, "gid=5,mode=620,ptmxmode=666");
    mnt("tmpfs", "/dev/shm", MS_NOSUID | MS_NODEV, "mode=1777");
    mnt("tmpfs", "/run", MS_NOSUID | MS_NODEV, "mode=0755");
    mnt("tmpfs", "/tmp", MS_NOSUID | MS_NODEV, "mode=1777");
    mkdir("/run/user", 0755);
    mkdir("/run/user/1000", 0700);
    chown("/run/user/1000", USER_UID, USER_GID);
    mkdir("/run/udev", 0755);
    read_cmdline();
    sethostname("wors", 4);
    loopback_up();
    say("mounted; starting udevd");

    {
        char *udevd[] = {"/usr/lib/systemd/systemd-udevd", "--daemon", NULL};
        char *subsystems[] = {"/usr/bin/udevadm", "trigger", "--type=subsystems", "--action=add", NULL};
        char *devices[] = {"/usr/bin/udevadm", "trigger", "--type=devices", "--action=add", NULL};
        char *settle[] = {"/usr/bin/udevadm", "settle", "--timeout=15", NULL};
        run(udevd);
        run(subsystems);
        run(devices);
        run(settle);
    }
    say("devices ready");

    char *seatd_argv[] = {"/usr/sbin/seatd", "-g", "video", "-l", "error", NULL};
    char *seatd_env[] = {NULL};
    spawn(seatd_argv, seatd_env, 0);

    pid_t host = start_host();
    for (int i = 0; i < 200 && !port_open(8080); i++)
        usleep(25000);
    say(port_open(8080) ? "host serving on 127.0.0.1:8080%s" : "host isn't answering yet%s", fake[0] == '1' ? " (test mode)" : "");
    for (int i = 0; i < 100 && access("/run/seatd.sock", F_OK) < 0; i++)
        usleep(20000);
    pid_t session = start_session();
    say("kiosk started");

    sigemptyset(&block);
    sigaddset(&block, SIGCHLD);
    sigemptyset(&empty);
    for (;;) {
        int status;
        pid_t pid;
        if (shutdown_how)
            shut_down(shutdown_how);
        pid = waitpid(-1, &status, 0);
        if (pid < 0) {
            if (errno == ECHILD)
                pause();
            continue;
        }
        if (shutdown_how)
            continue;
        if (pid == host) {
            say("host stopped (status %d); restarting it", status);
            sleep(1);
            host = start_host();
        } else if (pid == session) {
            say("kiosk stopped (status %d); restarting it", status);
            sleep(2);
            session = start_session();
        }
    }
}
