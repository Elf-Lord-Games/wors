const std = @import("std");
const cpu = @import("cpu.zig");
const memory = @import("memory.zig");
const timer = @import("timer.zig");
const elf = @import("user-elf.zig");
const block = @import("block.zig");
const fat = @import("fat.zig");
const Surface = @import("cursor.zig").Surface;
const Input = @import("keyboard.zig").Input;
const user_heap = @import("user-heap.zig");

const page_size = memory.page_size;
const code_address = 1 << 39; // PML4 slot 1, above the kernel's identity map.
const entries_per_table = 512;
const image_tables = 16;
const image_pages = image_tables * entries_per_table;
const table_count = image_tables + 1; // The last table holds the stack and heap.
const stack_index = image_pages + 1; // Leave an unmapped guard page below the stack.
const stack_pages = 64;
const stack_base = code_address + stack_index * page_size;
const stack_top = stack_base + stack_pages * page_size;
const heap_index = stack_index + stack_pages + 1;
const heap_base = code_address + heap_index * page_size;
const demo = @embedFile(".cache/user-demo.elf");
const disk_program_path = "/EFI/WORS/USER.ELF";
const max_disk_program_size = 8 * 1024 * 1024;
const user_readonly: u64 = 0x05; // Present and user-accessible.
const user_writable: u64 = user_readonly | 0x02;
const user_address_end = heap_base + user_heap.page_count * page_size;

var active_pages: ?[]const u64 = null;
var console: *const fn ([]const u8) void = undefined;
var mounted: ?Storage = null;
var file_buffer: [8192]u8 = undefined;
var display: Display = undefined;
var scanline: [4096]u8 = undefined;
var active_heap: *user_heap.Heap = undefined;

pub const Display = struct {
    surface: Surface,
    rgb: bool,
    input: *Input,
};

const InputEvent = extern struct {
    kind: u32,
    first: i32,
    second: i32,
    third: i32,
};

pub const Storage = struct {
    disk: *block.Device,
    volume: fat.Volume,
};

export var wors_user_saved_stack: usize = 0;
export var wors_user_saved_ip: usize = 0;
export var wors_user_fault_code: usize = 0;
export var wors_kernel_fpu: [512]u8 align(16) = undefined;
export const wors_initial_user_fpu: [512]u8 align(16) = initialFpu();

fn initialFpu() [512]u8 {
    var state: [512]u8 = @splat(0);
    std.mem.writeInt(u16, state[0..2], 0x037f, .little); // x87 control word.
    std.mem.writeInt(u32, state[24..28], 0x1f80, .little); // MXCSR.
    return state;
}

export fn wors_user_resume() callconv(.naked) void {
    asm volatile (
        \\movw $0x10, %%cx
        \\movw %%cx, %%ss
        \\movw %%cx, %%ds
        \\movw %%cx, %%es
        \\movq wors_user_saved_stack(%%rip), %%rsp
        \\jmp *wors_user_saved_ip(%%rip)
        ::: .{ .memory = true });
}

fn userChunk(address: usize, length: usize, writable: bool) ?[]u8 {
    if (address < code_address or address >= user_address_end or length > user_address_end - address) return null;
    const pages = active_pages orelse return null;
    const offset = address - code_address;
    const mapping = pages[offset / page_size];
    const required = if (writable) user_writable else user_readonly;
    if (mapping & required != required) return null;
    const physical: [*]u8 = @ptrFromInt(mapping & 0x000f_ffff_ffff_f000);
    const within_page = offset % page_size;
    return physical[within_page..][0..@min(length, page_size - within_page)];
}

fn readUser(address: usize, output: []u8) bool {
    var copied: usize = 0;
    while (copied < output.len) {
        const chunk = userChunk(address +% copied, output.len - copied, false) orelse return false;
        @memcpy(output[copied..][0..chunk.len], chunk);
        copied += chunk.len;
    }
    return true;
}

fn readFile(path_address: usize, path_length: usize, destination: usize, capacity: usize) isize {
    const storage = mounted orelse return -19; // ENODEV
    var path_buffer: [256]u8 = undefined;
    if (path_length == 0 or path_length > path_buffer.len or capacity > file_buffer.len) return -22;
    const path = path_buffer[0..path_length];
    if (!readUser(path_address, path)) return -14;
    if (std.mem.indexOfScalar(u8, path, 0) != null) return -22;
    const file = (storage.volume.lookup(storage.disk, path) catch |err| switch (err) {
        error.InvalidFatPath => return -22,
        else => return -5, // EIO
    }) orelse return -2; // ENOENT
    if (file.directory) return -21; // EISDIR
    if (file.size > capacity) return -105; // ENOBUFS

    // Validate every destination page before returning any file bytes.
    var copied: usize = 0;
    while (copied < file.size) {
        const chunk = userChunk(destination +% copied, file.size - copied, true) orelse return -14;
        copied += chunk.len;
    }
    storage.volume.readFile(storage.disk, file, file_buffer[0..file.size]) catch return -5;
    copied = 0;
    while (copied < file.size) {
        const chunk = userChunk(destination +% copied, file.size - copied, true) orelse unreachable;
        @memcpy(chunk, file_buffer[copied..][0..chunk.len]);
        copied += chunk.len;
    }
    return @intCast(file.size);
}

fn presentRow(address: usize, x: usize, y: usize, count: usize) isize {
    const surface = display.surface;
    if (y >= surface.height or x > surface.width or count > surface.width - x or
        count > scanline.len / 4) return -22;
    const pixels = scanline[0 .. count * 4];
    if (!readUser(address, pixels)) return -14;
    for (0..count) |column| {
        const pixel = pixels[column * 4 ..][0..4];
        const red: u32 = pixel[0];
        const green: u32 = pixel[1];
        const blue: u32 = pixel[2];
        surface.pixels[y * surface.stride + x + column] =
            (green << 8) | if (display.rgb) red | (blue << 16) else blue | (red << 16);
    }
    return @intCast(count);
}

fn pollInput(address: usize) isize {
    // A naturally aligned event fits in one page, so no input is consumed
    // until the complete destination is known to be writable.
    if (address % @sizeOf(InputEvent) != 0) return -22;
    const destination = userChunk(address, @sizeOf(InputEvent), true) orelse return -14;
    const event: InputEvent = switch (display.input.next() orelse return 0) {
        .key => |key| .{ .kind = 1, .first = key.code, .second = @intFromBool(key.pressed), .third = @intFromBool(key.repeat) },
        .pointer => |motion| .{ .kind = 2, .first = motion.x, .second = motion.y, .third = motion.buttons },
    };
    @memcpy(destination, std.mem.asBytes(&event));
    return 1;
}

export fn wors_user_syscall(number: usize, address: usize, length: usize, destination: usize, capacity: usize) callconv(std.os.uefi.cc) isize {
    switch (number) {
        1 => {
            var buffer: [256]u8 = undefined;
            if (length > buffer.len) return -22; // EINVAL
            if (!readUser(address, buffer[0..length])) return -14;
            console(buffer[0..length]);
            return @intCast(length);
        },
        2 => return @intCast(timer.ticks() * 10),
        3 => return readFile(address, length, destination, capacity),
        4 => return presentRow(address, length, destination, capacity),
        5 => return @bitCast((@as(u64, display.surface.height) << 32) | display.surface.width),
        6 => return pollInput(address),
        7 => {
            const allocated = active_heap.allocate(address) catch |err| return switch (err) {
                error.InvalidSize => -22,
                error.OutOfMemory => -12,
            };
            return @intCast(allocated);
        },
        8 => {
            active_heap.release(address) catch return -22;
            const cr3 = asm volatile ("mov %%cr3, %[out]"
                : [out] "=r" (-> usize),
            );
            flush(cr3);
            return 0;
        },
        else => return -38, // ENOSYS
    }
}

fn userSyscall() callconv(.naked) void {
    asm volatile (
        \\cmpq %[user_cs], 8(%%rsp)
        \\jne 2f
        \\test %%rax, %%rax
        \\jnz 1f
        \\mov %%rdi, %%rax
        \\jmp wors_user_resume
        \\1:
        \\pushq %%rcx
        \\pushq %%rdx
        \\pushq %%r8
        \\pushq %%r9
        \\pushq %%r10
        \\pushq %%r11
        // Microsoft x64 shadow space, fifth argument, and aligned FXSAVE area.
        \\subq $568, %%rsp
        \\fxsave64 48(%%rsp)
        \\fxrstor64 wors_initial_user_fpu(%%rip)
        \\cld
        \\mov %%rax, %%rcx
        \\mov %%rdi, %%rdx
        \\mov %%r8, %%r9
        \\mov %%rsi, %%r8
        \\mov %%r10, 32(%%rsp)
        \\sti
        \\call wors_user_syscall
        \\cli
        \\fxrstor64 48(%%rsp)
        \\addq $568, %%rsp
        \\popq %%r11
        \\popq %%r10
        \\popq %%r9
        \\popq %%r8
        \\popq %%rdx
        \\popq %%rcx
        \\iretq
        \\2: ud2
        :
        : [user_cs] "i" (cpu.user_code_selector),
        : .{ .memory = true });
}

fn userPageFault() callconv(.naked) void {
    asm volatile (
        \\cmpq %[user_cs], 16(%%rsp)
        \\jne 2f
        \\mov %%cr2, %%rcx
        \\cmp %%rdx, %%rcx
        \\jne 1f
        \\mov wors_user_fault_code(%%rip), %%rax
        \\cmpq %%rax, (%%rsp)
        \\jne 1f
        \\jmp wors_user_resume
        \\1: mov $-1, %%rax
        \\jmp wors_user_resume
        \\2: ud2
        :
        : [user_cs] "i" (cpu.user_code_selector),
        : .{ .memory = true });
}

fn enter(entry: usize, probe_address: usize, test_disk: bool) usize {
    // Only trusted boot fixtures run here and follow the trampoline's register contract.
    return asm volatile (
        \\pushfq
        \\cli
        \\pushq %%rbx
        \\pushq %%rbp
        \\pushq %%rdx
        \\pushq %%rsi
        \\pushq %%rdi
        \\pushq %%r8
        \\pushq %%r9
        \\pushq %%r10
        \\pushq %%r11
        \\pushq %%r12
        \\pushq %%r13
        \\pushq %%r14
        \\pushq %%r15
        \\movq %%rsp, wors_user_saved_stack(%%rip)
        \\leaq 1f(%%rip), %%rcx
        \\movq %%rcx, wors_user_saved_ip(%%rip)
        \\pushq %[user_ss]
        \\pushq %[stack]
        \\pushq $0x202
        \\pushq %[user_cs]
        \\pushq %[entry]
        \\fxsave64 wors_kernel_fpu(%%rip)
        \\fxrstor64 wors_initial_user_fpu(%%rip)
        // RDX and R9 carry the boot fixture arguments.
        \\xorl %%eax, %%eax
        \\xorl %%ebx, %%ebx
        \\xorl %%ebp, %%ebp
        \\xorl %%ecx, %%ecx
        \\xorl %%esi, %%esi
        \\xorl %%edi, %%edi
        \\xorl %%r8d, %%r8d
        \\xorl %%r10d, %%r10d
        \\xorl %%r11d, %%r11d
        \\xorl %%r12d, %%r12d
        \\xorl %%r13d, %%r13d
        \\xorl %%r14d, %%r14d
        \\xorl %%r15d, %%r15d
        \\iretq
        \\1:
        \\fxrstor64 wors_kernel_fpu(%%rip)
        \\popq %%r15
        \\popq %%r14
        \\popq %%r13
        \\popq %%r12
        \\popq %%r11
        \\popq %%r10
        \\popq %%r9
        \\popq %%r8
        \\popq %%rdi
        \\popq %%rsi
        \\popq %%rdx
        \\popq %%rbp
        \\popq %%rbx
        \\popfq
        : [result] "={rax}" (-> usize),
        : [user_ss] "i" (cpu.user_data_selector),
          [stack] "r" (@as(usize, stack_top)),
          [user_cs] "i" (cpu.user_code_selector),
          [entry] "r" (entry),
          [address] "{rdx}" (probe_address),
          [disk] "{r9}" (@as(usize, @intFromBool(test_disk))),
        : .{ .rcx = true, .memory = true });
}

fn flush(cr3: usize) void {
    asm volatile ("mov %[base], %%cr3"
        :
        : [base] "r" (cr3),
        : .{ .memory = true });
}

fn runDiskProgram(
    allocator: std.mem.Allocator,
    storage: Storage,
    stack: []u8,
    mappings: []u64,
    heap: *user_heap.Heap,
    cr3: usize,
) !bool {
    const file = try storage.volume.lookup(storage.disk, disk_program_path) orelse return false;
    if (file.directory or file.size == 0 or file.size > max_disk_program_size) return error.InvalidDiskUserProgram;
    const bytes = try allocator.alloc(u8, file.size);
    defer allocator.free(bytes);
    try storage.volume.readFile(storage.disk, file, bytes);

    heap.deinit();
    elf.unload(allocator, mappings);
    @memset(stack, 0);
    const entry = try elf.load(allocator, bytes, code_address, mappings);
    flush(cr3);
    wors_user_fault_code = 0;
    if (enter(entry, 0, false) != 0) return error.DiskUserProgramFailed;
    return true;
}

pub fn verify(frames: *memory.Frames, log: *const fn ([]const u8) void, storage: ?Storage, test_disk: bool, screen: Display) !void {
    try cpu.enableNoExecute();
    const allocator = frames.allocator();
    const pages = try allocator.alignedAlloc(u8, .fromByteUnits(page_size), (3 + table_count + stack_pages) * page_size);
    defer allocator.free(pages);
    @memset(pages, 0);
    const tables: *[2 + table_count][entries_per_table]u64 = @ptrCast(pages.ptr);
    const mappings: *[table_count * entries_per_table]u64 = @ptrCast(&tables[2]);
    const image_mappings = mappings[0..image_pages];
    const code = pages[(2 + table_count) * page_size ..][0..page_size];
    const stack = pages[(3 + table_count) * page_size ..];
    tables[0][0] = @intFromPtr(&tables[1]) | user_writable;
    for (0..table_count) |index| tables[1][index] = @intFromPtr(&tables[2 + index]) | user_writable;
    mappings[0] = @intFromPtr(code.ptr) | user_readonly;
    for (mappings[stack_index..][0..stack_pages], 0..) |*entry, index| {
        entry.* = @intFromPtr(stack.ptr + index * page_size) | user_writable | cpu.no_execute;
    }

    const cr3 = asm volatile ("mov %%cr3, %[out]"
        : [out] "=r" (-> usize),
    );
    const root: *[512]u64 = @ptrFromInt(cr3 & ~@as(usize, page_size - 1));
    if (root[1] != 0) return error.UserProofSlotInUse;
    root[1] = @intFromPtr(&tables[0]) | user_writable;
    defer {
        root[1] = 0;
        flush(cr3);
    }

    var heap: user_heap.Heap = .{
        .allocator = allocator,
        .base = heap_base,
        .entries = mappings[heap_index..][0..user_heap.page_count],
    };
    active_heap = &heap;
    defer heap.deinit();

    const gates = timer.installUserProofGates(&userSyscall, &userPageFault);
    defer gates.restore();
    active_pages = mappings;
    defer active_pages = null;
    mounted = storage;
    defer mounted = null;
    console = log;
    display = screen;

    // push $42; pop %rdi; xor %eax,%eax; int $0x80; ud2
    @memcpy(code[0..9], &[_]u8{ 0x6a, 42, 0x5f, 0x31, 0xc0, 0xcd, timer.user_exit_vector, 0x0f, 0x0b });
    if (enter(code_address, 0, false) != 42) return error.UserProofExitFailed;

    // mov (%rdx),%rax; exit(0); ud2. The physical alias of the same
    // code page is supervisor-only, even though its high alias is readable.
    @memcpy(code[0..11], &[_]u8{ 0x48, 0x8b, 0x02, 0x31, 0xff, 0x31, 0xc0, 0xcd, timer.user_exit_vector, 0x0f, 0x0b });
    wors_user_fault_code = 5; // A user read violated a present supervisor mapping.
    if (enter(code_address, @intFromPtr(code.ptr), false) != 5) return error.UserProofProtectionFailed;

    wors_user_fault_code = 0x15; // A user instruction fetch violated a present NX page.
    if (enter(stack_base, stack_base, false) != 0x15) return error.UserProofExecutableStack;

    mappings[0] = 0;
    defer elf.unload(allocator, image_mappings);
    const entry = try elf.load(allocator, demo, code_address, image_mappings);
    flush(cr3);
    if (enter(entry, @intFromPtr(code.ptr), test_disk) != 42) return error.UserElfExitFailed;
    if (storage) |disk| {
        const ran = runDiskProgram(allocator, disk, stack, image_mappings, &heap, cr3) catch |err| {
            log("WORS_METAL: optional disk program failed: ");
            log(@errorName(err));
            log("\r\n");
            return;
        };
        if (ran)
            log("WORS_METAL: executed user program from EFI disk\r\n");
    }
}
