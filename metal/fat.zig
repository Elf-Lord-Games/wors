const std = @import("std");
const block = @import("block.zig");

pub const File = struct { first_sector: u64, size: u32 };

fn get(comptime T: type, bytes: []const u8, offset: usize) T {
    return std.mem.readInt(T, bytes[offset..][0..@sizeOf(T)], .little);
}

pub const Volume = struct {
    sectors_per_cluster: u64,
    fat_sector: u64,
    data_sector: u64,
    root: u32,
    last_cluster: u32,

    pub fn open(disk: *block.Device) !Volume {
        try disk.transfer(.read, 0);
        const boot = disk.buffer();
        const cluster_size = boot[13];
        const fats = boot[16];
        const reserved: u64 = get(u16, boot, 14);
        const sectors: u64 = get(u32, boot, 32);
        const fat_length: u64 = get(u32, boot, 36);
        const flags = get(u16, boot, 40);
        const active_fat = if (flags & 0x80 != 0) flags & 0x0f else 0;
        const root = get(u32, boot, 44);
        const data_sector = reserved + @as(u64, fats) * fat_length;
        if (get(u16, boot, 510) != 0xaa55 or get(u16, boot, 11) != 512 or
            get(u16, boot, 17) != 0 or get(u16, boot, 22) != 0 or
            !std.math.isPowerOfTwo(cluster_size) or reserved == 0 or fat_length == 0 or
            active_fat >= fats or sectors <= data_sector or sectors > disk.sectors)
        {
            return error.NotFat32;
        }
        const clusters = (sectors - data_sector) / cluster_size;
        if (clusters < 65_525 or clusters > 0x0fff_ffed or (clusters + 2) * 4 > fat_length * 512 or
            root < 2 or root > clusters + 1) return error.NotFat32;
        return .{
            .sectors_per_cluster = cluster_size,
            .fat_sector = reserved + @as(u64, active_fat) * fat_length,
            .data_sector = data_sector,
            .root = root,
            .last_cluster = @intCast(clusters + 1),
        };
    }

    fn firstSector(self: Volume, cluster: u32) !u64 {
        if (cluster < 2 or cluster > self.last_cluster) return error.InvalidFatCluster;
        return self.data_sector + (cluster - 2) * self.sectors_per_cluster;
    }

    fn nextCluster(self: Volume, disk: *block.Device, cluster: u32) !?u32 {
        const offset: u64 = @as(u64, cluster) * 4;
        try disk.transfer(.read, self.fat_sector + offset / 512);
        const link = get(u32, disk.buffer(), @intCast(offset % 512)) & 0x0fff_ffff;
        if (link >= 0x0fff_fff8) return null;
        if (link < 2 or link > self.last_cluster) return error.InvalidFatChain;
        return link;
    }

    /// Locate a root-directory file by its 11-byte DOS name. The caller can
    /// read or update its first sector without modifying FAT metadata.
    pub fn findRootFile(self: Volume, disk: *block.Device, name: *const [11]u8) !?File {
        var cluster = self.root;
        for (0..self.last_cluster - 1) |_| {
            const start = try self.firstSector(cluster);
            for (0..self.sectors_per_cluster) |offset| {
                try disk.transfer(.read, start + offset);
                const bytes = disk.buffer();
                var entry_offset: usize = 0;
                while (entry_offset < bytes.len) : (entry_offset += 32) {
                    const entry = bytes[entry_offset..][0..32];
                    if (entry[0] == 0) return null;
                    if (entry[0] == 0xe5 or entry[11] & 0x18 != 0 or !std.mem.eql(u8, entry[0..11], name)) continue;
                    const size = get(u32, entry, 28);
                    if (size == 0) return error.EmptyFatFile;
                    const first_cluster = (@as(u32, get(u16, entry, 20)) << 16) | get(u16, entry, 26);
                    return .{ .first_sector = try self.firstSector(first_cluster), .size = size };
                }
            }
            cluster = try self.nextCluster(disk, cluster) orelse return null;
        }
        return error.InvalidFatChain;
    }
};
