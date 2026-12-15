const std = @import("std");
const Heap = @import("heap.zig").Heap;

const Native = Callbacks(.c);
pub const sysv: std.builtin.CallingConvention = .{ .x86_64_sysv = .{} };
pub const SysV = Callbacks(sysv);

fn Callbacks(comptime abi: std.builtin.CallingConvention) type {
    return struct {
        pub const Functions = extern struct {
            calloc: *const fn (*anyopaque, usize, usize) callconv(abi) ?*anyopaque,
            malloc: *const fn (*anyopaque, usize) callconv(abi) ?*anyopaque,
            free: *const fn (*anyopaque, ?*anyopaque) callconv(abi) void,
            realloc: *const fn (*anyopaque, ?*anyopaque, usize) callconv(abi) ?*anyopaque,
            usable_size: *const fn (?*const anyopaque) callconv(abi) usize,
        };

        pub const functions: Functions = .{
            .calloc = &calloc,
            .malloc = &malloc,
            .free = &free,
            .realloc = &realloc,
            .usable_size = &usableSize,
        };

        fn asHeap(opaque_ptr: *anyopaque) *Heap {
            return @ptrCast(@alignCast(opaque_ptr));
        }

        fn calloc(opaque_ptr: *anyopaque, count: usize, element_size: usize) callconv(abi) ?*anyopaque {
            const total = std.math.mul(usize, count, element_size) catch return null;
            const bytes = asHeap(opaque_ptr).allocate(total) orelse return null;
            @memset(bytes[0..total], 0);
            return @ptrCast(bytes);
        }

        fn malloc(opaque_ptr: *anyopaque, size: usize) callconv(abi) ?*anyopaque {
            const bytes = asHeap(opaque_ptr).allocate(size) orelse return null;
            return @ptrCast(bytes);
        }

        fn free(opaque_ptr: *anyopaque, ptr: ?*anyopaque) callconv(abi) void {
            asHeap(opaque_ptr).release(@ptrCast(@alignCast(ptr)));
        }

        fn realloc(opaque_ptr: *anyopaque, ptr: ?*anyopaque, size: usize) callconv(abi) ?*anyopaque {
            const bytes = asHeap(opaque_ptr).reallocate(@ptrCast(@alignCast(ptr)), size) orelse return null;
            return @ptrCast(bytes);
        }

        fn usableSize(ptr: ?*const anyopaque) callconv(abi) usize {
            return Heap.usableSize(@ptrCast(@alignCast(@constCast(ptr))));
        }
    };
}

pub const Module = extern struct {
    name: [*:0]const u8,
    source: [*:0]const u8,
    length: usize,

    pub fn make(name: [:0]const u8, source: [:0]const u8) Module {
        return .{ .name = name.ptr, .source = source.ptr, .length = source.len };
    }
};

pub const Modules = extern struct { entries: [*]const Module, count: usize };

extern fn wors_quickjs_eval(*const Native.Functions, *anyopaque, [*:0]const u8, usize, ?*const Modules, *i32, [*]u8, usize) c_int;
const NativeSession = opaque {};
extern fn wors_quickjs_open(*const Native.Functions, *anyopaque, [*:0]const u8, usize, *const Modules, ?*const fn (*anyopaque) callconv(.c) c_int, *?*NativeSession, [*]u8, usize) c_int;
extern fn wors_quickjs_call(*NativeSession, [*:0]const u8, [*]const i64, usize, *i32, [*]u8, usize) c_int;
extern fn wors_quickjs_close(*NativeSession) void;

pub fn evaluate(heap: *Heap, script: [:0]const u8, modules: ?*const Modules, diagnostic: []u8) error{ OutOfMemory, JavaScriptException, InvalidResult }!i32 {
    var result: i32 = 0;
    if (diagnostic.len != 0) diagnostic[0] = 0;
    return switch (wors_quickjs_eval(&Native.functions, heap, script.ptr, script.len, modules, &result, diagnostic.ptr, diagnostic.len)) {
        0 => result,
        1 => error.OutOfMemory,
        2 => error.JavaScriptException,
        else => error.InvalidResult,
    };
}

test "QuickJS evaluates plain ES using the kernel heap and releases it after an exception" {
    const backing = try std.testing.allocator.alignedAlloc(u8, .fromByteUnits(16), 4 * 1024 * 1024);
    defer std.testing.allocator.free(backing);
    var heap = Heap.init(backing);
    var diagnostic: [128]u8 = undefined;
    const result = evaluate(&heap, "[2, 3, 7].reduce((a, b) => a * b, 1)", null, &diagnostic) catch |err| {
        std.debug.print("QuickJS: {s}\n", .{std.mem.sliceTo(&diagnostic, 0)});
        return err;
    };
    try std.testing.expectEqual(@as(i32, 42), result);
    try std.testing.expectError(error.JavaScriptException, evaluate(&heap, "throw new Error('test')", null, &diagnostic));
    try std.testing.expectEqualStrings("Error: test", std.mem.sliceTo(&diagnostic, 0));
    try std.testing.expect(heap.allocate(backing.len - 16) != null);
}

test "QuickJS loads relative ES modules, drains jobs, and reports rejected or stalled bootstrap" {
    const backing = try std.testing.allocator.alignedAlloc(u8, .fromByteUnits(16), 4 * 1024 * 1024);
    defer std.testing.allocator.free(backing);
    var heap = Heap.init(backing);
    const sources = [_]Module{Module.make("math.js", "export const number = await Promise.resolve(42);")};
    const modules: Modules = .{ .entries = &sources, .count = sources.len };
    var diagnostic: [128]u8 = undefined;
    const result = evaluate(&heap, "import {number} from './math.js'; export default number;", &modules, &diagnostic) catch |err| {
        std.debug.print("QuickJS: {s}\n", .{std.mem.sliceTo(&diagnostic, 0)});
        return err;
    };
    try std.testing.expectEqual(@as(i32, 42), result);
    try std.testing.expectError(error.JavaScriptException, evaluate(&heap, "await Promise.reject(new Error('rejected'));", &modules, &diagnostic));
    try std.testing.expectEqualStrings("Error: rejected", std.mem.sliceTo(&diagnostic, 0));
    try std.testing.expectError(error.JavaScriptException, evaluate(&heap, "await new Promise(() => {});", &modules, &diagnostic));
    try std.testing.expect(std.mem.indexOf(u8, std.mem.sliceTo(&diagnostic, 0), "waiting for a host event") != null);
    try std.testing.expect(heap.allocate(backing.len - 16) != null);
}

test "a QuickJS session retains module state and remains usable after an exported callback throws" {
    const backing = try std.testing.allocator.alignedAlloc(u8, .fromByteUnits(16), 4 * 1024 * 1024);
    defer std.testing.allocator.free(backing);
    var heap = Heap.init(backing);
    const sources = [_]Module{};
    const modules: Modules = .{ .entries = &sources, .count = sources.len };
    const source =
        \\let counter = 0;
        \\export async function update(value) {
        \\  if (value < 0) throw new Error('negative');
        \\  return await Promise.resolve(counter += value);
        \\}
    ;
    var diagnostic: [128]u8 = @splat(0);
    var session: ?*NativeSession = null;
    try std.testing.expectEqual(@as(c_int, 0), wors_quickjs_open(&Native.functions, &heap, source, source.len, &modules, null, &session, &diagnostic, diagnostic.len));
    const active = session.?;
    {
        defer wors_quickjs_close(active);
        var result: i32 = 0;
        try std.testing.expectEqual(@as(c_int, 0), wors_quickjs_call(active, "update", &.{19}, 1, &result, &diagnostic, diagnostic.len));
        try std.testing.expectEqual(@as(i32, 19), result);
        try std.testing.expectEqual(@as(c_int, 2), wors_quickjs_call(active, "update", &.{-1}, 1, &result, &diagnostic, diagnostic.len));
        try std.testing.expectEqualStrings("Error: negative", std.mem.sliceTo(&diagnostic, 0));
        try std.testing.expectEqual(@as(c_int, 0), wors_quickjs_call(active, "update", &.{23}, 1, &result, &diagnostic, diagnostic.len));
        try std.testing.expectEqual(@as(i32, 42), result);
    }
    try std.testing.expect(heap.allocate(backing.len - 16) != null);
}
