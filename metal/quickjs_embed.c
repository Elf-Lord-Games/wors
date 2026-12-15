#include "quickjs_embed.h"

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

static JSValue eval_module(JSContext *context, const char *source, size_t length)
{
    JSValue compiled = JS_Eval(context, source, length, "wors-bootstrap.js",
                               JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(compiled))
        return compiled;
    JSModuleDef *definition = JS_VALUE_GET_PTR(compiled);
    JSValue completion = JS_EvalFunction(context, compiled);
    if (JS_IsException(completion))
        return completion;

    JSRuntime *runtime = JS_GetRuntime(context);
    unsigned jobs = 0;
    while (JS_PromiseState(context, completion) == JS_PROMISE_PENDING) {
        if (jobs++ == 4096) {
            JS_FreeValue(context, completion);
            return JS_ThrowInternalError(context, "bootstrap microtask budget exhausted");
        }
        JSContext *job_context = NULL;
        int status = JS_ExecutePendingJob(runtime, &job_context);
        if (status < 0) {
            JS_FreeValue(context, completion);
            return JS_Throw(context, JS_GetException(job_context));
        }
        if (status == 0) {
            JS_FreeValue(context, completion);
            return JS_ThrowInternalError(context, "bootstrap is waiting for a host event");
        }
    }
    if (JS_PromiseState(context, completion) == JS_PROMISE_REJECTED) {
        JSValue exception = JS_PromiseResult(context, completion);
        JS_FreeValue(context, completion);
        return JS_Throw(context, exception);
    }
    JS_FreeValue(context, completion);

    JSValue namespace = JS_GetModuleNamespace(context, definition);
    if (JS_IsException(namespace))
        return namespace;
    JSValue result = JS_GetPropertyStr(context, namespace, "default");
    JS_FreeValue(context, namespace);
    return result;
}

/* Keep JSValue layout and all inline QuickJS APIs on the C side of the bridge. */
int wors_quickjs_eval(const JSMallocFunctions *allocator, void *opaque,
                      const char *source, size_t length,
                      const struct wors_modules *modules, int32_t *result,
                      char *diagnostic, size_t diagnostic_size)
{
    JSRuntime *runtime = JS_NewRuntime2(allocator, opaque);
    if (!runtime)
        return 1;

    JS_SetMemoryLimit(runtime, 3 * 1024 * 1024);
    JS_SetMaxStackSize(runtime, 128 * 1024);
    JSContext *context = JS_NewContext(runtime);
    if (!context) {
        JS_FreeRuntime(runtime);
        return 1;
    }

    JSValue value;
    if (modules) {
        JS_SetModuleLoaderFunc(runtime, NULL, load_module, (void *)modules);
        value = eval_module(context, source, length);
    } else {
        value = JS_Eval(context, source, length, "wors-bootstrap.js", JS_EVAL_TYPE_GLOBAL);
    }
    int status = 0;
    if (JS_IsException(value))
        status = 2;
    else if (JS_ToInt32(context, result, value) < 0)
        status = 3;

    if (status != 0 && diagnostic_size != 0) {
        JSValue exception = JS_GetException(context);
        const char *message = JS_ToCString(context, exception);
        if (message) {
            size_t size = strlen(message);
            if (size >= diagnostic_size)
                size = diagnostic_size - 1;
            memcpy(diagnostic, message, size);
            diagnostic[size] = '\0';
            JS_FreeCString(context, message);
        }
        JS_FreeValue(context, exception);
    }

    JS_FreeValue(context, value);
    JS_FreeContext(context);
    JS_FreeRuntime(runtime);
    return status;
}
