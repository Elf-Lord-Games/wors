/*
 * wors-qjs: QuickJS-ng, plus the few things a web server needs that QuickJS
 * doesn't have. This is all the native code in the stage-2 host.
 *
 *   wors-qjs script.js [args...]
 *
 * Runs script.js as a module with these imports:
 *   'std', 'os'      QuickJS-ng's own (files, timers, processes, signals)
 *   'wors:native'    listen(host, port) -> fd     a TCP socket, listening
 *                    accept(fd) -> fd or -errno    one connection, non-blocking
 *                    uname() -> {sysname, nodename, release, machine}
 *                    EAGAIN, EINTR                 errno values os.write can return
 *
 * Sockets are plain file descriptors, so os.read, os.write, os.close,
 * os.setReadHandler and os.setWriteHandler work on them as they are.
 */

#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/utsname.h>
#include <unistd.h>

#include "quickjs.h"
#include "quickjs-libc.h"

#define countof(x) (sizeof(x) / sizeof((x)[0]))

static JSValue js_listen(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    const char *host = JS_ToCString(ctx, argv[0]);
    int port, fd, one = 1;
    struct sockaddr_in addr;

    if (!host)
        return JS_EXCEPTION;
    if (JS_ToInt32(ctx, &port, argv[1])) {
        JS_FreeCString(ctx, host);
        return JS_EXCEPTION;
    }
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((unsigned short)port);
    if (inet_pton(AF_INET, host, &addr.sin_addr) != 1) {
        JS_FreeCString(ctx, host);
        return JS_ThrowTypeError(ctx, "listen: not an IPv4 address");
    }
    JS_FreeCString(ctx, host);
    fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0)
        return JS_ThrowInternalError(ctx, "socket: %s", strerror(errno));
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0 || listen(fd, 128) < 0) {
        int err = errno;
        close(fd);
        return JS_ThrowInternalError(ctx, "listen on port %d: %s", port, strerror(err));
    }
    return JS_NewInt32(ctx, fd);
}

static JSValue js_accept(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    int fd, c;

    if (JS_ToInt32(ctx, &fd, argv[0]))
        return JS_EXCEPTION;
    c = accept4(fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
    return JS_NewInt32(ctx, c < 0 ? -errno : c);
}

static JSValue js_uname(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    struct utsname u;
    JSValue obj;

    if (uname(&u) < 0)
        return JS_ThrowInternalError(ctx, "uname: %s", strerror(errno));
    obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "sysname", JS_NewString(ctx, u.sysname));
    JS_SetPropertyStr(ctx, obj, "nodename", JS_NewString(ctx, u.nodename));
    JS_SetPropertyStr(ctx, obj, "release", JS_NewString(ctx, u.release));
    JS_SetPropertyStr(ctx, obj, "machine", JS_NewString(ctx, u.machine));
    return obj;
}

static const JSCFunctionListEntry native_funcs[] = {
    JS_CFUNC_DEF("listen", 2, js_listen),
    JS_CFUNC_DEF("accept", 1, js_accept),
    JS_CFUNC_DEF("uname", 0, js_uname),
    JS_PROP_INT32_DEF("EAGAIN", EAGAIN, 0),
    JS_PROP_INT32_DEF("EINTR", EINTR, 0),
};

static int native_init(JSContext *ctx, JSModuleDef *m)
{
    return JS_SetModuleExportList(ctx, m, native_funcs, countof(native_funcs));
}

static JSContext *new_context(JSRuntime *rt)
{
    JSContext *ctx = JS_NewContext(rt);
    JSModuleDef *m;

    if (!ctx)
        return NULL;
    js_init_module_std(ctx, "std");
    js_init_module_os(ctx, "os");
    m = JS_NewCModule(ctx, "wors:native", native_init);
    if (!m || JS_AddModuleExportList(ctx, m, native_funcs, countof(native_funcs)) < 0)
        return NULL;
    return ctx;
}

int main(int argc, char **argv)
{
    JSRuntime *rt;
    JSContext *ctx;
    JSValue val;
    uint8_t *buf;
    size_t len;

    if (argc < 2) {
        fprintf(stderr, "usage: %s script.js [args...]\n", argv[0]);
        return 2;
    }
    signal(SIGPIPE, SIG_IGN); /* a client that hangs up mid-answer is not fatal */

    rt = JS_NewRuntime();
    if (!rt)
        return 2;
    js_std_set_worker_new_context_func(new_context);
    js_std_init_handlers(rt);
    ctx = new_context(rt);
    if (!ctx)
        return 2;
    JS_SetModuleLoaderFunc2(rt, NULL, js_module_loader, js_module_check_attributes, NULL);
    JS_SetHostPromiseRejectionTracker(rt, js_std_promise_rejection_tracker, NULL);
    js_std_add_helpers(ctx, argc - 1, argv + 1);

    buf = js_load_file(ctx, &len, argv[1]);
    if (!buf) {
        fprintf(stderr, "%s: can't read %s: %s\n", argv[0], argv[1], strerror(errno));
        return 2;
    }
    val = JS_Eval(ctx, (const char *)buf, len, argv[1], JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    js_free(ctx, buf);
    if (!JS_IsException(val)) {
        js_module_set_import_meta(ctx, val, true, true);
        val = JS_EvalFunction(ctx, val);
    }
    val = js_std_await(ctx, val);
    if (JS_IsException(val)) {
        js_std_dump_error(ctx);
        return 1;
    }
    JS_FreeValue(ctx, val);
    if (js_std_loop(ctx)) {
        js_std_dump_error(ctx);
        return 1;
    }
    js_std_free_handlers(rt);
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    return 0;
}
