/* The JavaScript system: ES modules packed into the kernel image, a job
 * queue, and `wors:metal`, the few native calls JavaScript can't make
 * itself (frames, a clock, the serial log, the boot settings). The event
 * loop is JavaScript too: the kernel calls step(), the main module's export,
 * whenever it is idle, and sleeps for as long as step() says. */
#include <string.h>
#include "wors_runtime.h"

static JSRuntime *runtime;
static JSContext *context;
static JSValue step_function;

static void log_text(const char *text)
{
    wors_host->log(text, strlen(text));
}

static void report(JSContext *ctx, const char *what, JSValueConst error)
{
    log_text("wors: ");
    log_text(what);
    log_text(": ");
    const char *message = JS_ToCString(ctx, error);
    log_text(message ? message : "(no message)");
    JS_FreeCString(ctx, message);
    if (JS_IsObject(error)) {
        JSValue stack = JS_GetPropertyStr(ctx, error, "stack");
        const char *trace = JS_IsString(stack) ? JS_ToCString(ctx, stack) : NULL;
        if (trace) {
            log_text("\r\n");
            log_text(trace);
            JS_FreeCString(ctx, trace);
        }
        JS_FreeValue(ctx, stack);
    }
    log_text("\r\n");
}

static void report_exception(JSContext *ctx, const char *what)
{
    JSValue error = JS_GetException(ctx);
    report(ctx, what, error);
    JS_FreeValue(ctx, error);
}

static void track_rejection(JSContext *ctx, JSValueConst promise, JSValueConst reason,
                            bool is_handled, void *opaque)
{
    (void)promise;
    (void)opaque;
    if (!is_handled)
        report(ctx, "unhandled rejection", reason);
}

static void run_jobs(void)
{
    JSContext *job_context;
    int status;
    while ((status = JS_ExecutePendingJob(runtime, &job_context)) != 0) {
        if (status < 0)
            report_exception(job_context, "job failed");
    }
}

/* ------------------------------------------------------------- wors:metal */

static JSValue metal_log(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    size_t length;
    const char *text = JS_ToCStringLen(ctx, &length, argv[0]);
    if (!text)
        return JS_EXCEPTION;
    wors_host->log(text, length);
    wors_host->log("\r\n", 2);
    JS_FreeCString(ctx, text);
    return JS_UNDEFINED;
}

static JSValue metal_now(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    return JS_NewFloat64(ctx, (double)wors_host->monotonic_micros() / 1000.0);
}

static JSValue metal_config(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    static char text[16384];
    size_t length = wors_host->config(text, sizeof text);
    return length ? JS_NewStringLen(ctx, text, length) : JS_NULL;
}

static JSValue metal_net_mac(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    uint8_t mac[6];
    if (!wors_host->net_mac(mac))
        return JS_NULL;
    return JS_NewUint8ArrayCopy(ctx, mac, sizeof mac);
}

static JSValue metal_net_send(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    size_t length;
    uint8_t *frame = JS_GetUint8Array(ctx, &length, argv[0]);
    if (!frame)
        return JS_EXCEPTION;
    return JS_NewBool(ctx, wors_host->net_send(frame, length) == 0);
}

static JSValue metal_net_receive(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv)
{
    size_t capacity;
    uint8_t *out = JS_GetUint8Array(ctx, &capacity, argv[0]);
    if (!out)
        return JS_EXCEPTION;
    return JS_NewInt32(ctx, (int32_t)wors_host->net_receive(out, capacity));
}

static const JSCFunctionListEntry metal_functions[] = {
    JS_CFUNC_DEF("log", 1, metal_log),
    JS_CFUNC_DEF("now", 0, metal_now),
    JS_CFUNC_DEF("config", 0, metal_config),
    JS_CFUNC_DEF("netMac", 0, metal_net_mac),
    JS_CFUNC_DEF("netSend", 1, metal_net_send),
    JS_CFUNC_DEF("netReceive", 1, metal_net_receive),
};

static int metal_init(JSContext *ctx, JSModuleDef *m)
{
    return JS_SetModuleExportList(ctx, m, metal_functions,
                                  sizeof metal_functions / sizeof metal_functions[0]);
}

/* ------------------------------------------------------------ modules */

/* The archive is a list of: name, NUL, 32-bit little-endian size, source,
 * NUL; an empty name ends it. The NUL after each source is what JS_Eval
 * requires. */
static const char *find_module(const char *name, size_t *size)
{
    const uint8_t *at = wors_host->modules;
    const uint8_t *end = at + wors_host->modules_size;
    while (at < end && *at) {
        size_t name_length = strnlen((const char *)at, end - at);
        if (at + name_length + 5 > end)
            break;
        const uint8_t *header = at + name_length + 1;
        size_t length = header[0] | header[1] << 8 | header[2] << 16 | (size_t)header[3] << 24;
        const char *source = (const char *)header + 4;
        if ((const uint8_t *)source + length + 1 > end)
            break;
        if (strcmp((const char *)at, name) == 0) {
            *size = length;
            return source;
        }
        at = (const uint8_t *)source + length + 1;
    }
    return NULL;
}

static JSModuleDef *compile(JSContext *ctx, const char *name, const char *source, size_t size)
{
    JSValue module = JS_Eval(ctx, source, size, name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(module))
        return NULL;
    JSModuleDef *definition = JS_VALUE_GET_PTR(module);
    JS_FreeValue(ctx, module);
    return definition;
}

static JSModuleDef *load_module(JSContext *ctx, const char *name, void *opaque)
{
    (void)opaque;
    if (strcmp(name, "wors:metal") == 0) {
        JSModuleDef *m = JS_NewCModule(ctx, name, metal_init);
        if (m)
            JS_AddModuleExportList(ctx, m, metal_functions,
                                   sizeof metal_functions / sizeof metal_functions[0]);
        return m;
    }
    size_t size;
    const char *source = find_module(name, &size);
    if (!source) {
        JS_ThrowReferenceError(ctx, "404 no module named '%s' in the kernel image", name);
        return NULL;
    }
    return compile(ctx, name, source, size);
}

/* ------------------------------------------------------------- the loop */

int wors_system_start(void)
{
    static const char main_name[] = "metal/system/main.js";
    runtime = JS_NewRuntime2(&wors_host->system_allocator, wors_host->system_heap);
    if (!runtime)
        return 1;
    JS_SetMemoryLimit(runtime, wors_host->system_heap_size - 512 * 1024);
    JS_SetMaxStackSize(runtime, 160 * 1024);
    JS_SetModuleLoaderFunc(runtime, NULL, load_module, NULL);
    JS_SetHostPromiseRejectionTracker(runtime, track_rejection, NULL);
    context = JS_NewContext(runtime);
    if (!context)
        return 1;

    size_t size;
    const char *source = find_module(main_name, &size);
    if (!source) {
        log_text("wors: the kernel image has no metal/system/main.js\r\n");
        return 2;
    }
    JSValue compiled = JS_Eval(context, source, size, main_name,
                               JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(compiled)) {
        report_exception(context, "main.js didn't compile");
        return 2;
    }
    JSModuleDef *main_module = JS_VALUE_GET_PTR(compiled);
    JSValue evaluated = JS_EvalFunction(context, compiled); /* takes the module value */
    if (JS_IsException(evaluated)) {
        report_exception(context, "main.js failed");
        return 2;
    }
    run_jobs();
    if (JS_PromiseState(context, evaluated) == JS_PROMISE_REJECTED) {
        JSValue reason = JS_PromiseResult(context, evaluated);
        report(context, "main.js failed", reason);
        JS_FreeValue(context, reason);
        JS_FreeValue(context, evaluated);
        return 2;
    }
    JS_FreeValue(context, evaluated);

    JSValue exports = JS_GetModuleNamespace(context, main_module);
    step_function = JS_GetPropertyStr(context, exports, "step");
    JS_FreeValue(context, exports);
    if (!JS_IsFunction(context, step_function)) {
        log_text("wors: main.js exports no step()\r\n");
        return 3;
    }
    return 0;
}

int64_t wors_system_step(void)
{
    JS_UpdateStackTop(runtime);
    run_jobs();
    JSValue result = JS_Call(context, step_function, JS_UNDEFINED, 0, NULL);
    int64_t delay = 10;
    if (JS_IsException(result)) {
        report_exception(context, "step failed");
    } else {
        double ms;
        if (JS_ToFloat64(context, &ms, result) == 0)
            delay = ms < 0 ? -1 : (int64_t)ms;
    }
    JS_FreeValue(context, result);
    run_jobs();
    return delay;
}
