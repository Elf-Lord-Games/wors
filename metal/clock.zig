const std = @import("std");
const io = @import("io.zig");
const timer = @import("timer.zig");

const Date = struct {
    year: u16,
    month: u8,
    day: u8,
    hour: u8,
    minute: u8,
    second: u8,

    fn seconds(self: Date) !u64 {
        if (self.year < 1970 or self.month < 1 or self.month > 12 or self.day < 1 or
            self.hour > 23 or self.minute > 59 or self.second > 59) return error.InvalidRtcDate;
        var month_days = [_]u8{ 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
        if (leap(self.year)) month_days[1] += 1;
        if (self.day > month_days[self.month - 1]) return error.InvalidRtcDate;
        var days: u64 = self.day - 1;
        for (1970..self.year) |year| days += if (leap(year)) @as(u64, 366) else 365;
        for (month_days[0 .. self.month - 1]) |count| days += count;
        return ((days * 24 + self.hour) * 60 + self.minute) * 60 + self.second;
    }
};

fn leap(year: usize) bool {
    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0);
}

fn rtcRead(register: u8) u8 {
    io.writePort(0x70, register);
    return io.readPort(0x71);
}

fn sample() [7]u8 {
    return .{ rtcRead(0), rtcRead(2), rtcRead(4), rtcRead(7), rtcRead(8), rtcRead(9), rtcRead(0x0b) };
}

fn decode(raw: u8, binary: bool) !u8 {
    if (binary) return raw;
    const high = raw >> 4;
    const low = raw & 0x0f;
    if (low > 9 or high > 9) return error.InvalidRtcDate;
    return high * 10 + low;
}

fn stableRtcDate() !Date {
    // A QEMU RTC is configured in UTC. Read two copies outside the update
    // window so a seconds roll-over cannot combine two different dates.
    for (0..32) |_| {
        for (0..100_000) |_| {
            if (rtcRead(0x0a) & 0x80 == 0) break;
            std.atomic.spinLoopHint();
        } else return error.RtcUpdateTimeout;
        const first = sample();
        const second = sample();
        if (rtcRead(0x0a) & 0x80 != 0 or !std.mem.eql(u8, &first, &second)) continue;

        const binary = first[6] & 4 != 0;
        const hour24 = first[6] & 2 != 0;
        var hour = try decode(first[2] & 0x7f, binary);
        if (!hour24) {
            if (hour < 1 or hour > 12) return error.InvalidRtcDate;
            hour = (hour % 12) + (if (first[2] & 0x80 != 0) @as(u8, 12) else 0);
        }
        return .{
            .second = try decode(first[0], binary),
            .minute = try decode(first[1], binary),
            .hour = hour,
            .day = try decode(first[3], binary),
            .month = try decode(first[4], binary),
            .year = 2000 + @as(u16, try decode(first[5], binary)),
        };
    }
    return error.UnstableRtcDate;
}

pub const Clock = struct {
    epoch_at_start: u64,
    tick_at_start: u64,

    pub fn start() !Clock {
        const date = try stableRtcDate();
        return .{ .epoch_at_start = try date.seconds(), .tick_at_start = timer.ticks() };
    }

    pub fn unixMillis(self: Clock) u64 {
        return self.epoch_at_start * 1000 + (timer.ticks() -% self.tick_at_start) * 10;
    }
};

test "UTC conversion handles the leap day and rejects an invalid one" {
    var date: Date = .{ .year = 2024, .month = 2, .day = 29, .hour = 0, .minute = 0, .second = 0 };
    try std.testing.expectEqual(@as(u64, 1_709_164_800), try date.seconds());
    date.year = 2023;
    try std.testing.expectError(error.InvalidRtcDate, date.seconds());
}
