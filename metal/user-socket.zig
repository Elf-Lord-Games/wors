const std = @import("std");

pub const max_packet = 4096;
pub const max_attachments = 32;
const queue_capacity = 4;

pub const Endpoint = struct {
    pair: usize,
    side: u1,

    fn other(self: Endpoint) usize {
        return 1 - @as(usize, self.side);
    }
};

pub const Attachment = union(enum) { socket: Endpoint, shared: usize };

pub const Packet = struct {
    data: [max_packet]u8 = undefined,
    length: usize = 0,
    descriptors: [max_attachments]Attachment = undefined,
    descriptor_count: usize = 0,

    pub fn bytes(self: *const Packet) []const u8 {
        return self.data[0..self.length];
    }

    pub fn attachments(self: *const Packet) []const Attachment {
        return self.descriptors[0..self.descriptor_count];
    }
};

const Queue = struct {
    packets: [queue_capacity]Packet = @splat(.{}),
    head: usize = 0,
    count: usize = 0,
};

const Pair = struct {
    references: [2]usize = .{ 0, 0 },
    nonblocking: [2]bool = .{ false, false },
    inboxes: [2]Queue = @splat(.{}),
};

pub const Pool = struct {
    pairs: [16]Pair = @splat(.{}),
    epoch: usize = 0,

    pub fn create(self: *Pool, nonblocking_mode: bool) ![2]Endpoint {
        for (&self.pairs, 0..) |*pair, index| {
            if (pair.references[0] != 0 or pair.references[1] != 0) continue;
            pair.references = .{ 1, 1 };
            pair.nonblocking = .{ nonblocking_mode, nonblocking_mode };
            for (&pair.inboxes) |*queue| {
                queue.head = 0;
                queue.count = 0;
            }
            return .{ .{ .pair = index, .side = 0 }, .{ .pair = index, .side = 1 } };
        }
        return error.SocketLimit;
    }

    pub fn retain(self: *Pool, endpoint: Endpoint) void {
        self.pairs[endpoint.pair].references[endpoint.side] += 1;
    }

    pub fn release(self: *Pool, endpoint: Endpoint) bool {
        const pair = &self.pairs[endpoint.pair];
        pair.references[endpoint.side] -= 1;
        if (pair.references[endpoint.side] == 0) {
            self.epoch +%= 1;
            return true;
        }
        return false;
    }

    pub fn nonblocking(self: *const Pool, endpoint: Endpoint) bool {
        return self.pairs[endpoint.pair].nonblocking[endpoint.side];
    }

    pub fn setNonblocking(self: *Pool, endpoint: Endpoint, value: bool) void {
        self.pairs[endpoint.pair].nonblocking[endpoint.side] = value;
    }

    pub fn peerOpen(self: *const Pool, endpoint: Endpoint) bool {
        return self.pairs[endpoint.pair].references[endpoint.other()] != 0;
    }

    pub fn readable(self: *const Pool, endpoint: Endpoint) bool {
        return self.pairs[endpoint.pair].inboxes[endpoint.side].count != 0;
    }

    pub fn writable(self: *const Pool, endpoint: Endpoint) bool {
        return self.peerOpen(endpoint) and self.pairs[endpoint.pair].inboxes[endpoint.other()].count < queue_capacity;
    }

    fn wouldCycle(self: *const Pool, receiver: Endpoint, attachment: Endpoint) bool {
        var visited = [_]bool{false} ** (16 * 2);
        var queue: [16 * 2]Endpoint = undefined;
        queue[0] = attachment;
        visited[attachment.pair * 2 + attachment.side] = true;
        var count: usize = 1;
        var head: usize = 0;
        while (head < count) : (head += 1) {
            const current = queue[head];
            if (current.pair == receiver.pair and current.side == receiver.side) return true;
            const inbox = &self.pairs[current.pair].inboxes[current.side];
            for (0..inbox.count) |index| {
                const packet = &inbox.packets[(inbox.head + index) % queue_capacity];
                for (packet.attachments()) |descriptor| {
                    if (descriptor != .socket) continue;
                    const socket = descriptor.socket;
                    const key = socket.pair * 2 + socket.side;
                    if (visited[key]) continue;
                    visited[key] = true;
                    queue[count] = socket;
                    count += 1;
                }
            }
        }
        return false;
    }

    pub fn send(self: *Pool, endpoint: Endpoint, bytes: []const u8, attachments: []const Attachment) !void {
        if (bytes.len > max_packet or attachments.len > max_attachments) return error.MessageTooLarge;
        if (!self.peerOpen(endpoint)) return error.PeerClosed;
        const queue = &self.pairs[endpoint.pair].inboxes[endpoint.other()];
        if (queue.count == queue_capacity) return error.WouldBlock;
        const receiver: Endpoint = .{ .pair = endpoint.pair, .side = @intCast(endpoint.other()) };
        for (attachments) |descriptor| {
            if (descriptor == .socket and self.wouldCycle(receiver, descriptor.socket)) return error.CircularAttachment;
        }
        const packet = &queue.packets[(queue.head + queue.count) % queue_capacity];
        @memcpy(packet.data[0..bytes.len], bytes);
        packet.length = bytes.len;
        @memcpy(packet.descriptors[0..attachments.len], attachments);
        packet.descriptor_count = attachments.len;
        queue.count += 1;
        self.epoch +%= 1;
    }

    pub fn peek(self: *const Pool, endpoint: Endpoint) !?*const Packet {
        const queue = &self.pairs[endpoint.pair].inboxes[endpoint.side];
        if (queue.count != 0) {
            const packet = &queue.packets[queue.head];
            return packet;
        }
        if (self.peerOpen(endpoint)) return error.WouldBlock;
        return null;
    }

    pub fn consume(self: *Pool, endpoint: Endpoint) void {
        const queue = &self.pairs[endpoint.pair].inboxes[endpoint.side];
        std.debug.assert(queue.count != 0);
        queue.head = (queue.head + 1) % queue_capacity;
        queue.count -= 1;
        self.epoch +%= 1;
    }
};

test "socket packets retain their boundaries and drain after the peer closes" {
    var pool: Pool = .{};
    const endpoints = try pool.create(false);
    try std.testing.expectError(error.CircularAttachment, pool.send(endpoints[0], "cycle", &.{.{ .socket = endpoints[1] }}));
    try pool.send(endpoints[0], "first", &.{});
    try pool.send(endpoints[0], "second", &.{});
    try std.testing.expectEqualStrings("first", (try pool.peek(endpoints[1])).?.bytes());
    pool.consume(endpoints[1]);
    pool.retain(endpoints[0]);
    _ = pool.release(endpoints[0]);
    try std.testing.expect(pool.peerOpen(endpoints[1]));
    _ = pool.release(endpoints[0]);
    try std.testing.expectEqualStrings("second", (try pool.peek(endpoints[1])).?.bytes());
    pool.consume(endpoints[1]);
    try std.testing.expectEqual(null, try pool.peek(endpoints[1]));
    try std.testing.expectError(error.PeerClosed, pool.send(endpoints[1], "closed", &.{}));
    _ = pool.release(endpoints[1]);
    try std.testing.expectEqual(endpoints, try pool.create(false));
}
