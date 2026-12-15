#include <stdint.h>
#include "quickjs.h"

/* Keep JSValue layout and all inline QuickJS APIs on the C side of the bridge. */
int wors_quickjs_eval(const JSMallocFunctions *allocator, void *opaque,
                      const char *source, size_t length, int32_t *result,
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

    JSValue value = JS_Eval(context, source, length, "wors-bootstrap.js", JS_EVAL_TYPE_GLOBAL);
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
