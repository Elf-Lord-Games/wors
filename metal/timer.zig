const std = @import("std");
const io = @import("io.zig");

const pic_command = 0x20;
const pic_data = 0x21;
const secondary_command = 0xa0;
const secondary_data = 0xa1;
const timer_vector = 0x20;
pub const user_exit_vector = 0x80;
const page_fault_vector = 14;
const pit_divisor: u16 = 11_932; // 1,193,182 Hz divided by roughly 100 Hz.

const Gate = extern struct {
    address_low: u16,
    selector: u16,
    stack_index: u8 = 0,
    flags: u8 = 0x8e, // Present, ring 0, interrupt gate.
    address_middle: u16,
    address_high: u32,
    reserved: u32 = 0,

    fn init(handler: *const fn () callconv(.naked) void, selector: u16) Gate {
        const address = @intFromPtr(handler);
        return .{
            .address_low = @truncate(address),
            .selector = selector,
            .stack_index = 1,
            .address_middle = @truncate(address >> 16),
            .address_high = @truncate(address >> 32),
        };
    }
};

var idt: [256]Gate align(16) = undefined;
export var wors_timer_ticks: u64 = 0;
export var wors_timer_user_preempt: usize = 0;

pub fn preemptUserWith(handler: ?*const fn () callconv(.naked) void) void {
    wors_timer_user_preempt = if (handler) |entry| @intFromPtr(entry) else 0;
}

pub const UserProofGates = struct {
    exit: Gate,
    fault: Gate,

    pub fn restore(self: UserProofGates) void {
        idt[user_exit_vector] = self.exit;
        idt[page_fault_vector] = self.fault;
    }
};

pub fn installUserProofGates(
    exit: *const fn () callconv(.naked) void,
    fault: *const fn () callconv(.naked) void,
) UserProofGates {
    const gates: UserProofGates = .{ .exit = idt[user_exit_vector], .fault = idt[page_fault_vector] };
    idt[user_exit_vector] = Gate.init(exit, gates.exit.selector);
    idt[user_exit_vector].flags = 0xee; // Ring 3 may call this software interrupt.
    idt[user_exit_vector].stack_index = 0; // Use TSS RSP0 so an IRQ can use IST1.
    idt[page_fault_vector] = Gate.init(fault, gates.fault.selector);
    return gates;
}

fn unexpected() callconv(.naked) void {
    asm volatile (
        \\cli
        \\1: hlt
        \\jmp 1b
    );
}

fn spurious() callconv(.naked) void {
    // A spurious IRQ7 has no in-service bit and needs no EOI.
    asm volatile ("iretq");
}

fn interrupt() callconv(.naked) void {
    // Keep the stub independent of the Zig ABI and preserve its only scratch register.
    asm volatile (
        \\pushq %%rax
        \\incq wors_timer_ticks(%%rip)
        \\movb $0x20, %%al
        \\outb %%al, $0x20
        \\popq %%rax
        \\testb $3, 8(%%rsp)
        \\jz 1f
        \\cmpq $0, wors_timer_user_preempt(%%rip)
        \\je 1f
        \\jmp *wors_timer_user_preempt(%%rip)
        \\1:
        \\iretq
        ::: .{ .memory = true });
}

fn picWrite(port: u16, value: u8) void {
    io.writePort(port, value);
    io.writePort(0x80, 0); // I/O delay between initialization words.
}

pub fn start() void {
    const selector = asm volatile ("mov %%cs, %[selector]"
        : [selector] "=r" (-> u16),
    );
    @memset(&idt, Gate.init(&unexpected, selector));
    idt[timer_vector] = Gate.init(&interrupt, selector);
    idt[timer_vector + 7] = Gate.init(&spurious, selector);

    var descriptor: [10]u8 = undefined;
    std.mem.writeInt(u16, descriptor[0..2], @sizeOf(@TypeOf(idt)) - 1, .little);
    std.mem.writeInt(u64, descriptor[2..10], @intFromPtr(&idt), .little);
    asm volatile ("lidt (%[descriptor])"
        :
        : [descriptor] "r" (&descriptor),
        : .{ .memory = true });

    picWrite(pic_command, 0x11);
    picWrite(secondary_command, 0x11);
    picWrite(pic_data, timer_vector);
    picWrite(secondary_data, timer_vector + 8);
    picWrite(pic_data, 1 << 2); // Slave connected to IRQ2.
    picWrite(secondary_data, 2);
    picWrite(pic_data, 0x01); // 8086 mode.
    picWrite(secondary_data, 0x01);
    picWrite(pic_data, 0xfe); // Only IRQ0 is enabled.
    picWrite(secondary_data, 0xff);

    io.writePort(0x43, 0x34); // Channel 0, low/high divisor, periodic rate generator.
    io.writePort(0x40, @truncate(pit_divisor));
    io.writePort(0x40, @truncate(pit_divisor >> 8));
    asm volatile ("sti" ::: .{ .memory = true });
}

pub fn ticks() u64 {
    return @as(*volatile u64, &wors_timer_ticks).*;
}

pub fn idle() void {
    asm volatile ("hlt" ::: .{ .memory = true });
}
