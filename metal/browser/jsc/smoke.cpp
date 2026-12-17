#include <JavaScriptCore/JavaScript.h>
#include <cstdio>

int main() {
    JSGlobalContextRef context = JSGlobalContextCreate(nullptr);
    const char *program =
        "const result = [1, 2, 3, 4, 5, 6].map(x => 2 * x).reduce((a, b) => a + b, 0);"
        "new Intl.Collator('sv').compare('\xc3\xa4', 'z') > 0 ? result : 0;";
    JSStringRef script = JSStringCreateWithUTF8CString(program);
    JSValueRef exception = nullptr;
    JSValueRef result = JSEvaluateScript(context, script, nullptr, nullptr, 1, &exception);
    if (exception) {
        JSStringRef message = JSValueToStringCopy(context, exception, nullptr);
        if (message) {
            char text[256];
            JSStringGetUTF8CString(message, text, sizeof(text));
            std::puts(text);
            JSStringRelease(message);
        }
    }
    bool passed = result && JSValueIsNumber(context, result) && JSValueToNumber(context, result, nullptr) == 42;
    JSStringRelease(script);
    JSGarbageCollect(context);
    JSGlobalContextRelease(context);
    if (!passed)
        return 1;
    std::puts("WORS_JSC_SMOKE_PASSED");
    return 0;
}
