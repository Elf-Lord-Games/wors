//! The kernel-owned, bounded queue of received frames (metal/net/README.md).
//! The driver copies each frame in as it arrives; the kernel loop hands them
//! to JavaScript's onFrame() one at a time, in order, as owned copies. When
//! the queue is full the frame is dropped and counted, never blocked on.
const std = @import("std");

/// Ethernet without the FCS, which the device adds and strips.
pub const max_frame = 1514;

pub fn FrameQueue(comptime capacity: usize) type {
    return struct {
        const Self = @This();
        data: [capacity][max_frame]u8 = undefined,
        lengths: [capacity]u16 = undefined,
        head: usize = 0,
        count: usize = 0,
        /// Frames dropped because the queue was full: JavaScript's rxDropped.
        rx_dropped: u64 = 0,

        /// Copy a frame in. False, and counted, when the queue is full.
        /// Longer frames are cut to max_frame.
        pub fn push(self: *Self, frame: []const u8) bool {
            if (self.count == capacity) {
                self.rx_dropped += 1;
                return false;
            }
            const slot = (self.head + self.count) % capacity;
            const length = @min(frame.len, max_frame);
            @memcpy(self.data[slot][0..length], frame[0..length]);
            self.lengths[slot] = @intCast(length);
            self.count += 1;
            return true;
        }

        /// The oldest frame, still in the queue. Copy it, then call discard().
        pub fn front(self: *const Self) ?[]const u8 {
            if (self.count == 0) return null;
            return self.data[self.head][0..self.lengths[self.head]];
        }

        pub fn discard(self: *Self) void {
            if (self.count == 0) return;
            self.head = (self.head + 1) % capacity;
            self.count -= 1;
        }
    };
}

test "frames come out in order, and a full queue drops and counts" {
    var queue: FrameQueue(4) = .{};
    var frame: [60]u8 = undefined;
    for (0..6) |i| {
        @memset(&frame, @intCast(i));
        try std.testing.expectEqual(i < 4, queue.push(frame[0 .. 20 + i]));
    }
    try std.testing.expectEqual(@as(u64, 2), queue.rx_dropped);
    for (0..2) |i| {
        const got = queue.front().?;
        try std.testing.expectEqual(20 + i, got.len);
        try std.testing.expectEqual(@as(u8, @intCast(i)), got[0]);
        queue.discard();
    }
    // Wrap around the end of the ring.
    try std.testing.expect(queue.push(&frame));
    for ([_]u8{ 2, 3, 5 }) |want| {
        try std.testing.expectEqual(want, queue.front().?[0]);
        queue.discard();
    }
    try std.testing.expect(queue.front() == null);
}
