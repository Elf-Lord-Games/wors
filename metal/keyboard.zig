const std = @import("std");
const io = @import("io.zig");

const data = 0x60;
const status = 0x64;
const output_full = 1 << 0;
const input_full = 1 << 1;
const auxiliary_data = 1 << 5;
const receive_error = (1 << 6) | (1 << 7);

fn write(port: u16, byte: u8) !void {
    for (0..100_000) |_| {
        if (io.readPort(status) & input_full == 0) {
            io.writePort(port, byte);
            return;
        }
        std.atomic.spinLoopHint();
    }
    return error.Ps2WriteTimeout;
}

fn read() !u8 {
    for (0..100_000) |_| {
        const flags = io.readPort(status);
        if (flags & output_full != 0) {
            const byte = io.readPort(data);
            if (flags & (auxiliary_data | receive_error) == 0) return byte;
        }
        std.atomic.spinLoopHint();
    }
    return error.Ps2ReadTimeout;
}

fn keyboardCommand(byte: u8) !void {
    for (0..3) |_| {
        try write(data, byte);
        switch (try read()) {
            0xfa => return,
            0xfe => continue,
            else => return error.Ps2UnexpectedReply,
        }
    }
    return error.Ps2ResendLimit;
}

pub fn start() !void {
    // Take over the QEMU i8042 without depending on OVMF's keyboard settings.
    try write(status, 0xad); // Disable the keyboard port.
    try write(status, 0xa7); // Disable the auxiliary port.
    for (0..32) |_| {
        if (io.readPort(status) & output_full == 0) break;
        _ = io.readPort(data);
    }
    try write(status, 0x20); // Read the controller configuration byte.
    const config = try read();
    try write(status, 0x60); // Write it with IRQs and translation disabled.
    try write(data, config & ~@as(u8, 0x43));
    try write(status, 0xae); // Enable the keyboard port.

    try keyboardCommand(0xf5); // Stop scanning while changing scan sets.
    try keyboardCommand(0xf0);
    try keyboardCommand(0x02); // Use raw scan code set 2.
    try keyboardCommand(0xf4); // Resume scanning.
}

pub const SpaceKey = struct {
    extended: bool = false,
    released: bool = false,
    pause_bytes: u3 = 0,
    down: bool = false,

    /// Returns a state change, skipping repeat events and unrelated keys.
    pub fn poll(self: *SpaceKey) ?bool {
        const flags = io.readPort(status);
        if (flags & output_full == 0) return null;
        const byte = io.readPort(data);
        if (flags & auxiliary_data != 0) return null;
        if (flags & receive_error != 0) {
            self.extended = false;
            self.released = false;
            self.pause_bytes = 0;
            return null;
        }
        if (self.pause_bytes > 0) {
            self.pause_bytes -= 1;
            return null;
        }
        switch (byte) {
            0xe0 => self.extended = true,
            0xe1 => {
                self.pause_bytes = 7;
                self.extended = false;
                self.released = false;
            },
            0xf0 => self.released = true,
            else => {
                const is_space = !self.extended and byte == 0x29;
                const pressed = !self.released;
                self.extended = false;
                self.released = false;
                if (is_space and pressed != self.down) {
                    self.down = pressed;
                    return pressed;
                }
            },
        }
        return null;
    }
};
