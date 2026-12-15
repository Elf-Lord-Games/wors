#include "quickjs_embed.h"

struct wors_session {
    JSRuntime *runtime;
    JSContext *context;
    JSValue namespace;
    JSMallocFunctions allocator;
    void *opaque;
};

static JSModuleDef *load_module(JSContext *context, const char *name, void *opaque)
{
    const struct wors_modules *modules = opaque;
    for (size_t i = 0; i < modules->count; ++i) {
        const struct wors_module *module = &modules->entries[i];
        if (strcmp(module->name, name) != 0)
            continue;
        JSValue compiled = JS_Eval(context, module->source, module->length, name,
                                   JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
        if (JS_IsException(compiled))
            return NULL;
        JSModuleDef *definition = JS_VALUE_GET_PTR(compiled);
        JS_FreeValue(context, compiled);
        return definition;
    }
    JS_ThrowReferenceError(context, "module not found: %s", name);
    return NULL;
}

/* Consumes the supplied value, including when draining the queue fails. */
static JSValue settle(JSContext *context, JSValue value)
{
    JSRuntime *runtime = JS_GetRuntime(context);
    unsigned jobs = 0;
    while (JS_PromiseState(context, value) == JS_PROMISE_PENDING) {
        if (jobs++ == 4096) {
            JS_FreeValue(context, value);
            return JS_ThrowInternalError(context, "microtask budget exhausted");
        }
        JSContext *job_context = NULL;
        int status = JS_ExecutePendingJob(runtime, &job_context);
        if (status < 0) {
            JS_FreeValue(context, value);
            return JS_Throw(context, JS_GetException(job_context));
        }
        if (status == 0) {
            JS_FreeValue(context, value);
            return JS_ThrowInternalError(context, "JavaScript is waiting for a host event");
        }
    }
    JSPromiseStateEnum state = JS_PromiseState(context, value);
    if (state == JS_PROMISE_NOT_A_PROMISE)
        return value;
    JSValue result = JS_PromiseResult(context, value);
    JS_FreeValue(context, value);
    return state == JS_PROMISE_REJECTED ? JS_Throw(context, result) : result;
}

static JSValue load_namespace(JSContext *context, const char *source, size_t length)
{
    JSValue compiled = JS_Eval(context, source, length, "wors-bootstrap.js",
                               JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(compiled))
        return compiled;
    JSModuleDef *definition = JS_VALUE_GET_PTR(compiled);
    JSValue completion = settle(context, JS_EvalFunction(context, compiled));
    if (JS_IsException(completion))
        return completion;
    JS_FreeValue(context, completion);
    return JS_GetModuleNamespace(context, definition);
}

static void capture_exception(JSContext *context, char *diagnostic, size_t diagnostic_size)
{
    JSValue exception = JS_GetException(context);
    if (diagnostic_size != 0) {
        const char *message = JS_ToCString(context, exception);
        if (message) {
            size_t size = strlen(message);
            if (size >= diagnostic_size)
                size = diagnostic_size - 1;
            memcpy(diagnostic, message, size);
            diagnostic[size] = '\0';
            JS_FreeCString(context, message);
        }
    }
    JS_FreeValue(context, exception);
}

static int read_number(JSContext *context, JSValue value, int32_t *result,
                       char *diagnostic, size_t diagnostic_size)
{
    int status = 0;
    if (JS_IsException(value))
        status = 2;
    else if (JS_ToInt32(context, result, value) < 0)
        status = 3;
    if (status != 0)
        capture_exception(context, diagnostic, diagnostic_size);
    JS_FreeValue(context, value);
    return status;
}

static JSRuntime *create_runtime(const JSMallocFunctions *allocator, void *opaque)
{
    JSRuntime *runtime = JS_NewRuntime2(allocator, opaque);
    if (runtime) {
        JS_SetMemoryLimit(runtime, 3 * 1024 * 1024);
        JS_SetMaxStackSize(runtime, 128 * 1024);
    }
    return runtime;
}

int wors_quickjs_open(const JSMallocFunctions *allocator, void *opaque,
                      const char *source, size_t length,
                      const struct wors_modules *modules, int (*setup)(JSContext *),
                      struct wors_session **result,
                      char *diagnostic, size_t diagnostic_size)
{
    *result = NULL;
    struct wors_session *session = allocator->js_calloc(opaque, 1, sizeof(*session));
    if (!session)
        return 1;
    session->allocator = *allocator;
    session->opaque = opaque;
    session->runtime = create_runtime(allocator, opaque);
    if (session->runtime)
        session->context = JS_NewContext(session->runtime);
    if (!session->context) {
        wors_quickjs_close(session);
        return 1;
    }
    session->namespace = JS_UNDEFINED;
    if (setup && setup(session->context) < 0) {
        capture_exception(session->context, diagnostic, diagnostic_size);
        wors_quickjs_close(session);
        return 2;
    }
    JS_SetModuleLoaderFunc(session->runtime, NULL, load_module, (void *)modules);
    session->namespace = load_namespace(session->context, source, length);
    if (JS_IsException(session->namespace)) {
        capture_exception(session->context, diagnostic, diagnostic_size);
        wors_quickjs_close(session);
        return 2;
    }
    *result = session;
    return 0;
}

static int dispatch(struct wors_session *session, const char *export_name, JSValue *args,
                    int count, int32_t *result, char *diagnostic, size_t diagnostic_size)
{
    JSContext *context = session->context;
    JSValue function = JS_GetPropertyStr(context, session->namespace, export_name);
    if (JS_IsException(function))
        return read_number(context, function, result, diagnostic, diagnostic_size);
    JSValue value = settle(context, JS_Call(context, function, JS_UNDEFINED, count, args));
    JS_FreeValue(context, function);

    for (unsigned jobs = 0; !JS_IsException(value) && JS_IsJobPending(session->runtime); ++jobs) {
        if (jobs == 4096) {
            JS_FreeValue(context, value);
            value = JS_ThrowInternalError(context, "microtask budget exhausted");
            break;
        }
        JSContext *job_context = NULL;
        if (JS_ExecutePendingJob(session->runtime, &job_context) < 0) {
            JS_FreeValue(context, value);
            value = JS_Throw(context, JS_GetException(job_context));
        }
    }
    return read_number(context, value, result, diagnostic, diagnostic_size);
}

int wors_quickjs_call(struct wors_session *session, const char *export_name,
                      const int64_t *arguments, size_t count, int32_t *result, char *diagnostic,
                      size_t diagnostic_size)
{
    JSContext *context = session->context;
    JSValue args[3];
    if (count > sizeof(args) / sizeof(args[0]))
        return read_number(context, JS_ThrowRangeError(context, "too many host arguments"), result,
                           diagnostic, diagnostic_size);
    for (size_t i = 0; i < count; ++i)
        args[i] = JS_NewInt64(context, arguments[i]);
    int status = dispatch(session, export_name, args, (int)count, result, diagnostic, diagnostic_size);
    for (size_t i = 0; i < count; ++i)
        JS_FreeValue(context, args[i]);
    return status;
}

int wors_quickjs_frame(struct wors_session *session, const uint8_t *bytes, size_t length,
                       int32_t *result, char *diagnostic, size_t diagnostic_size)
{
    JSContext *context = session->context;
    JSValue frame = JS_NewUint8ArrayCopy(context, bytes, length);
    if (JS_IsException(frame))
        return read_number(context, frame, result, diagnostic, diagnostic_size);
    int status = dispatch(session, "onFrame", &frame, 1, result, diagnostic, diagnostic_size);
    JS_FreeValue(context, frame);
    return status;
}

void wors_quickjs_close(struct wors_session *session)
{
    if (session->context) {
        JS_FreeValue(session->context, session->namespace);
        JS_FreeContext(session->context);
    }
    if (session->runtime)
        JS_FreeRuntime(session->runtime);
    session->allocator.js_free(session->opaque, session);
}

/* Keep JSValue layout and all inline QuickJS APIs on the C side of the bridge. */
int wors_quickjs_eval(const JSMallocFunctions *allocator, void *opaque,
                      const char *source, size_t length,
                      const struct wors_modules *modules, int32_t *result,
                      char *diagnostic, size_t diagnostic_size)
{
    if (modules) {
        struct wors_session *session;
        int status = wors_quickjs_open(allocator, opaque, source, length, modules, NULL,
                                       &session, diagnostic, diagnostic_size);
        if (status != 0)
            return status;
        JSValue value = JS_GetPropertyStr(session->context, session->namespace, "default");
        status = read_number(session->context, value, result, diagnostic, diagnostic_size);
        wors_quickjs_close(session);
        return status;
    }

    JSRuntime *runtime = create_runtime(allocator, opaque);
    if (!runtime)
        return 1;

    JSContext *context = JS_NewContext(runtime);
    if (!context) {
        JS_FreeRuntime(runtime);
        return 1;
    }

    JSValue value = JS_Eval(context, source, length, "wors-bootstrap.js", JS_EVAL_TYPE_GLOBAL);
    int status = read_number(context, value, result, diagnostic, diagnostic_size);
    JS_FreeContext(context);
    JS_FreeRuntime(runtime);
    return status;
}
