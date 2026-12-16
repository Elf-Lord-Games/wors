#include "user-api.h"
#include "browser/guest-display.h"

static int check_heap(void)
{
    const intptr_t allocation = wors_call(WORS_ALLOCATE, 5000, 0, 0, 0);
    if (allocation <= 0)
        return 0;
    volatile uint8_t *memory = (volatile uint8_t *)(uintptr_t)allocation;
    if (memory[0] || memory[4999])
        return 0;
    memory[0] = 42;
    memory[4999] = 73;
    if (wors_call(WORS_RELEASE, allocation + 4096, 0, 0, 0) != -22 ||
        memory[0] != 42 || memory[4999] != 73 ||
        wors_call(WORS_RELEASE, allocation, 0, 0, 0) != 0 ||
        wors_call(WORS_WRITE_SERIAL, allocation, 1, 0, 0) != -14 ||
        wors_call(WORS_RELEASE, allocation, 0, 0, 0) != -22)
        return 0;

    const intptr_t reused = wors_call(WORS_ALLOCATE, 5000, 0, 0, 0);
    if (reused != allocation || memory[0] || memory[4999])
        return 0;
    return wors_call(WORS_RELEASE, reused, 0, 0, 0) == 0;
}

static int check_input(const void *supervisor_address)
{
    static const char ready[] = "WORS_METAL: user input ready\r\n";
    if (wors_call(WORS_POLL_INPUT, (uintptr_t)supervisor_address, 0, 0, 0) != -14 ||
        wors_call(WORS_WRITE_SERIAL, (uintptr_t)ready, sizeof ready - 1, 0, 0) != sizeof ready - 1)
        return 0;

    _Alignas(16) struct wors_input event;
    int pressed = 0;
    int released = 0;
    int moved = 0;
    const intptr_t start = wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0);
    while (wors_call(WORS_MONOTONIC_MS, 0, 0, 0, 0) - start < 8000) {
        const intptr_t result = wors_call(WORS_POLL_INPUT, (uintptr_t)&event, 0, 0, 0);
        if (result < 0)
            return 0;
        if (result == 0) {
            __asm__ volatile ("pause");
            continue;
        }
        if (event.kind == WORS_KEY && event.first == 0x1c && !event.third) {
            if (event.second == 1)
                pressed = 1;
            else if (event.second == 0 && pressed)
                released = 1;
        }
        if (event.kind == WORS_POINTER && event.first == 14 && event.second == -7 && event.third == 0)
            moved = 1;
        if (released && moved)
            return 1;
    }
    return 0;
}

int demo_display(const void *supervisor_address, int test_input)
{
    if (!check_heap())
        return 0;
    static const uint8_t software_frame[] = {34, 82, 193, 255, 92, 51, 19, 255};
    if (!wors_browser_present_guest(software_frame, sizeof software_frame, sizeof software_frame, 2, 1))
        return 0;
    const uint64_t dimensions = (uint64_t)wors_call(WORS_DISPLAY_SIZE, 0, 0, 0, 0);
    const uint32_t width = (uint32_t)dimensions;
    if (width < 16 || (dimensions >> 32) < 14)
        return 1;

    uint8_t row[8][4];
    static const uint8_t colors[2][4] = {{247, 43, 129, 0}, {23, 212, 252, 0}};
    for (size_t x = 0; x < 8; ++x) {
        for (size_t channel = 0; channel < 4; ++channel)
            row[x][channel] = colors[x % 2][channel];
    }

    if (wors_call(WORS_PRESENT_ROW, (uintptr_t)row, width, 8, 8) != -22 ||
        wors_call(WORS_PRESENT_ROW, (uintptr_t)supervisor_address, 8, 8, 8) != -14)
        return 0;

    for (uint32_t y = 8; y < 14; ++y) {
        if (wors_call(WORS_PRESENT_ROW, (uintptr_t)row, 8, y, 8) != 8)
            return 0;
    }
    if (test_input) {
        static const uint8_t received[] = {35, 246, 88, 0};
        if (!check_input(supervisor_address) ||
            wors_call(WORS_PRESENT_ROW, (uintptr_t)received, 8, 14, 1) != 1)
            return 0;
    }
    return 1;
}
