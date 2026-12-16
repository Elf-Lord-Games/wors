const std = @import("std");

pub const Pipe = struct {
    pub const capacity = 4096;
    data: [capacity]u8 = undefined,
    start: usize = 0,
    count: usize = 0,
    readers: usize = 0,
    writers: usize = 0,
    read_nonblocking: bool = false,
    write_nonblocking: bool = false,

    pub fn reset(self: *Pipe, nonblocking: bool) void {
        self.* = .{ .readers = 1, .writers = 1, .read_nonblocking = nonblocking, .write_nonblocking = nonblocking };
    }

    pub fn peek(self: *const Pipe, output: []u8) usize {
        const length = @min(self.count, output.len);
        const first = @min(length, self.data.len - self.start);
        @memcpy(output[0..first], self.data[self.start..][0..first]);
        @memcpy(output[first..length], self.data[0 .. length - first]);
        return length;
    }

    pub fn consume(self: *Pipe, count: usize) void {
        self.start = (self.start + count) % self.data.len;
        self.count -= count;
    }

    pub fn freeSpace(self: *const Pipe) usize {
        return self.data.len - self.count;
    }

    pub fn append(self: *Pipe, input: []const u8) void {
        const end = (self.start + self.count) % self.data.len;
        const first = @min(input.len, self.data.len - end);
        @memcpy(self.data[end..][0..first], input[0..first]);
        @memcpy(self.data[0 .. input.len - first], input[first..]);
        self.count += input.len;
    }
};

test "pipe data wraps and preserves unread bytes" {
    var pipe: Pipe = .{};
    pipe.reset(false);
    const prefix = [_]u8{42} ** (Pipe.capacity - 2);
    pipe.append(&prefix);
    pipe.consume(prefix.len - 1);
    pipe.append("abcd");
    var output: [8]u8 = undefined;
    try std.testing.expectEqual(@as(usize, 5), pipe.peek(&output));
    try std.testing.expectEqualStrings("*abcd", output[0..5]);
    pipe.consume(5);
    try std.testing.expectEqual(Pipe.capacity, pipe.freeSpace());
}
