const std = @import("std");
const boot = @import("boot.zig");
const memory = @import("memory.zig");
const Heap = @import("heap.zig").Heap;
const clock = @import("clock.zig");
const timer = @import("timer.zig");
const javascript = @import("javascript.zig");

const image = @embedFile(".cache/quickjs-native.elf");
const load_type = 1;
const executable = 1;
const Hooks = extern struct {
    allocator: javascript.SysV.Functions,
    heap: *Heap,
    utc_millis: *const fn () callconv(javascript.sysv) u64,
    monotonic_millis: *const fn () callconv(javascript.sysv) u64,
};
const Entry = *const fn (*const Hooks, [*:0]const u8, usize, *const javascript.Modules, *i32, [*]u8, usize) callconv(javascript.sysv) c_int;
var runtime_clock: clock.Clock = undefined;

fn get(comptime T: type, bytes: []const u8, offset: usize) T {
    return std.mem.readInt(T, bytes[offset..][0..@sizeOf(T)], .little);
}

fn load(frames: *memory.Frames, bytes: []const u8) !Entry {
    if (bytes.len < 64 or !std.mem.eql(u8, bytes[0..7], "\x7fELF\x02\x01\x01") or
        get(u16, bytes, 16) != 2 or get(u16, bytes, 18) != 62) return error.InvalidRuntimeImage;
    const entry = get(u64, bytes, 24);
    const header_offset = get(u64, bytes, 32);
    const header_size: u64 = get(u16, bytes, 54);
    const header_count: u64 = get(u16, bytes, 56);
    if (header_size != 56 or header_count == 0 or header_offset > bytes.len or
        header_count * header_size > bytes.len - header_offset) return error.InvalidRuntimeImage;

    var first: u64 = std.math.maxInt(u64);
    var end: u64 = 0;
    var executable_entry = false;
    const headers = bytes[header_offset..][0 .. header_count * header_size];
    var it = std.mem.window(u8, headers, 56, 56);
    while (it.next()) |item| {
        const kind = get(u32, item, 0);
        if (kind == 2 or kind == 3 or kind == 7) return error.UnsupportedRuntimeImage; // Dynamic loader or native TLS.
        if (kind != load_type) continue;
        const address = get(u64, item, 16);
        const size = get(u64, item, 40);
        const finish = std.math.add(u64, address, size) catch return error.InvalidRuntimeImage;
        const offset = get(u64, item, 8);
        const file_size = get(u64, item, 32);
        if (finish > 0x1_0000_0000 or file_size > size or offset > bytes.len or
            file_size > bytes.len - offset) return error.InvalidRuntimeImage;
        if (get(u32, item, 4) & executable != 0 and entry >= address and entry < address + file_size) executable_entry = true;
        first = @min(first, std.mem.alignBackward(u64, address, memory.page_size));
        end = @max(end, finish);
    }
    if (!executable_entry or end <= first) return error.InvalidRuntimeImage;
    try frames.claim(@intCast(first), @intCast(end - first));
    const region: [*]u8 = @ptrFromInt(first);
    @memset(region[0 .. end - first], 0);

    it = std.mem.window(u8, headers, 56, 56);
    while (it.next()) |item| {
        if (get(u32, item, 0) != load_type) continue;
        const address = get(u64, item, 16);
        const offset = get(u64, item, 8);
        const file_size = get(u64, item, 32);
        const destination: [*]u8 = @ptrFromInt(address);
        @memcpy(destination[0..file_size], bytes[offset..][0..file_size]);
    }
    return @ptrFromInt(entry);
}

fn utcMillis() callconv(javascript.sysv) u64 {
    return runtime_clock.unixMillis();
}

fn monotonicMillis() callconv(javascript.sysv) u64 {
    return timer.ticks() * 10;
}

fn run(frames: *memory.Frames, heap: *Heap, rtc: clock.Clock, log: *const fn ([]const u8) void) !void {
    runtime_clock = rtc;
    const entry = try load(frames, image);
    const hooks: Hooks = .{
        .allocator = javascript.SysV.functions,
        .heap = heap,
        .utc_millis = &utcMillis,
        .monotonic_millis = &monotonicMillis,
    };
    const sources = [_]javascript.Module{javascript.Module.make("calculation.js", "export const result = await Promise.resolve([2,3,7].reduce((a,b) => a*b, 1));")};
    const modules: javascript.Modules = .{ .entries = &sources, .count = sources.len };
    const source = "import {result} from './calculation.js'; export default Date.now() > 1700000000000 && /^wors$/.test('wors') ? result : -1;";
    var result: i32 = 0;
    var diagnostic: [160]u8 = @splat(0);

    // The static C library can use the SysV red zone. Keep interrupts masked
    // for this short, synchronous bootstrap before user-mode execution exists.
    // No Linux syscall ABI is installed. Keep SYSCALL disabled as well so an
    // accidental libc syscall cannot enter a leftover firmware handler.
    asm volatile (
        \\cli
        \\movl $0xc0000080, %%ecx
        \\rdmsr
        \\andl $-2, %%eax
        \\wrmsr
        ::: .{ .rax = true, .rcx = true, .rdx = true, .memory = true });
    const status = entry(&hooks, source, source.len, &modules, &result, &diagnostic, diagnostic.len);
    asm volatile ("sti" ::: .{ .memory = true });
    if (status != 0 or result != 42) {
        log("WORS_METAL: QuickJS diagnostic: ");
        log(std.mem.sliceTo(&diagnostic, 0));
        log("\r\n");
        return error.QuickJsBootstrapFailed;
    }
    log("WORS_METAL: QuickJS evaluated ES modules and promise jobs\r\n");
}

pub fn main() void {
    boot.launch(&run);
}
