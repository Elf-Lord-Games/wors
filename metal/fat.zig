const std = @import("std");
const block = @import("block.zig");

pub const Entry = struct {
    cluster: u32,
    size: u32,
    directory: bool,
};

fn get(comptime T: type, bytes: []const u8, offset: usize) T {
    return std.mem.readInt(T, bytes[offset..][0..@sizeOf(T)], .little);
}

fn shortName(alias: *const [11]u8, flags: u8, output: *[12]u8) usize {
    const base = std.mem.trimEnd(u8, alias[0..8], " ");
    const ext = std.mem.trimEnd(u8, alias[8..11], " ");
    for (base, 0..) |byte, i| output[i] = if (flags & 0x08 != 0) std.ascii.toLower(byte) else byte;
    if (ext.len == 0) return base.len;
    output[base.len] = '.';
    for (ext, base.len + 1..) |byte, i| output[i] = if (flags & 0x10 != 0) std.ascii.toLower(byte) else byte;
    return base.len + 1 + ext.len;
}

const LongName = struct {
    words: [20 * 13]u16 = undefined,
    length: usize = 0,
    remaining: usize = 0,
    checksum: u8 = 0,

    fn clear(self: *LongName) void {
        self.length = 0;
    }

    fn add(self: *LongName, entry: *const [32]u8) void {
        const ordinal: usize = entry[0] & 0x1f;
        const last = entry[0] & 0x40 != 0;
        if (ordinal == 0 or ordinal > 20 or entry[0] & 0xa0 != 0 or entry[12] != 0 or get(u16, entry, 26) != 0) {
            return self.clear();
        }
        if (last) {
            self.length = ordinal * 13;
            self.remaining = ordinal;
            self.checksum = entry[13];
        }
        if (self.length == 0 or ordinal != self.remaining or entry[13] != self.checksum) return self.clear();

        const fields = [_]usize{ 1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30 };
        const start = (ordinal - 1) * fields.len;
        for (fields, 0..) |offset, i| self.words[start + i] = get(u16, entry, offset);
        self.remaining -= 1;
    }

    fn decode(self: *const LongName, alias: *const [11]u8, output: []u8) ?usize {
        if (self.length == 0 or self.remaining != 0) return null;
        var checksum: u8 = 0;
        for (alias) |byte| checksum = (checksum >> 1 | checksum << 7) +% byte;
        if (checksum != self.checksum) return null;

        const words = std.mem.sliceTo(self.words[0..self.length], 0);
        if (words.len == 0 or words.len > 255) return null;
        return std.unicode.utf16LeToUtf8(output, words) catch null;
    }
};

pub const DirectoryEntry = struct {
    entry: Entry,
    alias_bytes: [12]u8 = undefined,
    alias_length: usize = 0,
    long_bytes: [4 * 255]u8 = undefined,
    long_length: usize = 0,

    pub fn name(self: *const DirectoryEntry) []const u8 {
        return if (self.long_length != 0) self.long_bytes[0..self.long_length] else self.alias();
    }

    fn alias(self: *const DirectoryEntry) []const u8 {
        return self.alias_bytes[0..self.alias_length];
    }
};

const FatLinks = struct {
    sector: ?u64 = null,
    bytes: [512]u8 = undefined,

    fn next(self: *FatLinks, volume: Volume, disk: *block.Device, cluster: u32) !?u32 {
        const offset: u64 = @as(u64, cluster) * 4;
        const sector = volume.fat_sector + offset / 512;
        if (self.sector != sector) {
            try disk.transfer(.read, sector);
            self.bytes = disk.buffer().*;
            self.sector = sector;
        }
        const link = get(u32, &self.bytes, @intCast(offset % 512)) & 0x0fff_ffff;
        if (link >= 0x0fff_fff8) return null;
        if (link < 2 or link > volume.last_cluster) return error.InvalidFatChain;
        return link;
    }
};

pub const Directory = struct {
    volume: Volume,
    cluster: u32,
    remaining_clusters: u32,
    sector_index: u64 = 0,
    offset: usize = 512,
    sector: [512]u8 = undefined,
    long_name: LongName = .{},
    links: FatLinks = .{},
    finished: bool = false,

    fn advance(self: *Directory, disk: *block.Device) !bool {
        if (self.sector_index == self.volume.sectors_per_cluster) {
            const following = try self.links.next(self.volume, disk, self.cluster) orelse return false;
            if (self.remaining_clusters <= 1) return error.InvalidFatChain;
            self.remaining_clusters -= 1;
            self.cluster = following;
            self.sector_index = 0;
        }
        try disk.transfer(.read, try self.volume.firstSector(self.cluster) + self.sector_index);
        self.sector = disk.buffer().*;
        self.sector_index += 1;
        self.offset = 0;
        return true;
    }

    pub fn next(self: *Directory, disk: *block.Device) !?DirectoryEntry {
        if (self.finished) return null;
        while (true) {
            if (self.offset == self.sector.len and !try self.advance(disk)) break;
            const raw = self.sector[self.offset..][0..32];
            self.offset += raw.len;
            if (raw[0] == 0) break;
            if (raw[0] == 0xe5) {
                self.long_name.clear();
                continue;
            }
            if (raw[11] == 0x0f) {
                self.long_name.add(raw);
                continue;
            }
            defer self.long_name.clear();
            if (raw[11] & 0x08 != 0) continue;

            var parsed: DirectoryEntry = .{ .entry = .{
                .cluster = ((@as(u32, get(u16, raw, 20)) << 16) | get(u16, raw, 26)) & 0x0fff_ffff,
                .size = get(u32, raw, 28),
                .directory = raw[11] & 0x10 != 0,
            } };
            parsed.alias_length = shortName(raw[0..11], raw[12], &parsed.alias_bytes);
            if (std.mem.eql(u8, parsed.alias(), ".") or std.mem.eql(u8, parsed.alias(), "..")) continue;
            parsed.long_length = self.long_name.decode(raw[0..11], &parsed.long_bytes) orelse 0;
            return parsed;
        }
        self.finished = true;
        return null;
    }
};

pub const Volume = struct {
    sectors_per_cluster: u64,
    fat_sector: u64,
    data_sector: u64,
    root: u32,
    last_cluster: u32,

    pub fn open(disk: *block.Device) !Volume {
        return openAt(disk, 0, disk.sectors) catch |err| {
            if (err != error.NotFat32) return err;
            // The boot image has an MBR and one FAT32 EFI System Partition.
            const mbr = disk.buffer().*;
            if (get(u16, &mbr, 510) != 0xaa55) return error.NotFat32;
            for (0..4) |i| {
                const entry = mbr[446 + i * 16 ..][0..16];
                if (entry[4] != 0xef) continue;
                const start: u64 = get(u32, entry, 8);
                const count: u64 = get(u32, entry, 12);
                if (start == 0 or count == 0 or start + count > disk.sectors) continue;
                const volume = openAt(disk, start, count) catch |partition_error| {
                    if (partition_error != error.NotFat32) return partition_error;
                    continue;
                };
                return volume;
            }
            return error.NotFat32;
        };
    }

    fn openAt(disk: *block.Device, start: u64, limit: u64) !Volume {
        try disk.transfer(.read, start);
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
            active_fat >= fats or sectors <= data_sector or sectors > limit)
        {
            return error.NotFat32;
        }
        const clusters = (sectors - data_sector) / cluster_size;
        if (clusters < 65_525 or clusters > 0x0fff_ffed or (clusters + 2) * 4 > fat_length * 512 or
            root < 2 or root > clusters + 1) return error.NotFat32;
        return .{
            .sectors_per_cluster = cluster_size,
            .fat_sector = start + reserved + @as(u64, active_fat) * fat_length,
            .data_sector = start + data_sector,
            .root = root,
            .last_cluster = @intCast(clusters + 1),
        };
    }

    pub fn firstSector(self: Volume, cluster: u32) !u64 {
        if (cluster < 2 or cluster > self.last_cluster) return error.InvalidFatCluster;
        return self.data_sector + (cluster - 2) * self.sectors_per_cluster;
    }

    pub fn directory(self: Volume, entry: Entry) !Directory {
        if (!entry.directory) return error.NotFatDirectory;
        _ = try self.firstSector(entry.cluster);
        return .{ .volume = self, .cluster = entry.cluster, .remaining_clusters = self.last_cluster - 1 };
    }

    fn findInDirectory(self: Volume, disk: *block.Device, dir: Entry, name: []const u8) !?Entry {
        var list = try self.directory(dir);
        while (try list.next(disk)) |item| {
            if (std.ascii.eqlIgnoreCase(item.name(), name) or std.ascii.eqlIgnoreCase(item.alias(), name)) return item.entry;
        }
        return null;
    }

    /// Look up a normalized absolute path on this volume. Short names and
    /// checksum-verified VFAT names are both accepted.
    pub fn lookup(self: Volume, disk: *block.Device, path: []const u8) !?Entry {
        if (path.len == 0 or path[0] != '/') return error.InvalidFatPath;
        var entry: Entry = .{ .cluster = self.root, .size = 0, .directory = true };
        if (path.len == 1) return entry;
        var parts = std.mem.splitScalar(u8, path[1..], '/');
        while (parts.next()) |part| {
            if (part.len == 0 or std.mem.eql(u8, part, ".") or std.mem.eql(u8, part, "..")) return error.InvalidFatPath;
            if (!entry.directory) return null;
            entry = try self.findInDirectory(disk, entry, part) orelse return null;
        }
        return entry;
    }

    pub fn readFile(self: Volume, disk: *block.Device, entry: Entry, output: []u8) !void {
        if (output.len != entry.size) return error.InvalidFileRead;
        try self.readFileRange(disk, entry, 0, output);
    }

    pub fn readFileRange(self: Volume, disk: *block.Device, entry: Entry, offset: usize, output: []u8) !void {
        var reader = self.fileReader(disk, entry);
        try reader.readAt(offset, output);
    }

    pub fn fileReader(self: Volume, disk: *block.Device, entry: Entry) FileReader {
        return .{ .volume = self, .disk = disk, .entry = entry, .cluster = entry.cluster };
    }
};

pub const FileReader = struct {
    volume: Volume,
    disk: *block.Device,
    entry: Entry,
    cluster: u32,
    cluster_index: usize = 0,
    links: FatLinks = .{},

    pub fn size(self: FileReader) usize {
        return self.entry.size;
    }

    pub fn readAt(self: *FileReader, offset: usize, output: []u8) !void {
        if (self.entry.directory or offset > self.size() or output.len > self.size() - offset) return error.InvalidFileRead;
        if (output.len == 0) return;
        const sectors_per_cluster = self.volume.sectors_per_cluster;
        const cluster_bytes = @as(usize, sectors_per_cluster) * 512;
        const target = offset / cluster_bytes;
        if (target < self.cluster_index) {
            self.cluster = self.entry.cluster;
            self.cluster_index = 0;
        }
        while (self.cluster_index < target) {
            self.cluster = (try self.links.next(self.volume, self.disk, self.cluster)) orelse return error.TruncatedFatFile;
            self.cluster_index += 1;
        }
        var sector_offset = (offset % cluster_bytes) / 512;
        var byte_offset = offset % 512;
        var written: usize = 0;
        while (written < output.len) {
            const start = try self.volume.firstSector(self.cluster) + sector_offset;
            const remaining_sectors = (output.len - written + byte_offset + 511) / 512;
            var sectors = @min(sectors_per_cluster - sector_offset, remaining_sectors);
            var next_cluster: ?u32 = null;

            // Extend the request only across clusters the FAT links directly
            // to the cluster physically following the current one.
            while (sectors < remaining_sectors and sectors + sectors_per_cluster <= block.max_read_sectors) {
                const following = try self.links.next(self.volume, self.disk, self.cluster) orelse return error.TruncatedFatFile;
                if (following != self.cluster + 1) {
                    next_cluster = following;
                    break;
                }
                self.cluster = following;
                self.cluster_index += 1;
                sectors += @min(sectors_per_cluster, remaining_sectors - sectors);
            }
            const bytes = try self.disk.readSectors(start, @intCast(sectors));
            const count = @min(output.len - written, bytes.len - byte_offset);
            @memcpy(output[written..][0..count], bytes[byte_offset..][0..count]);
            written += count;
            sector_offset = 0;
            byte_offset = 0;
            if (written < output.len) {
                self.cluster = next_cluster orelse ((try self.links.next(self.volume, self.disk, self.cluster)) orelse return error.TruncatedFatFile);
                self.cluster_index += 1;
            }
        }
    }
};

pub const BufferedFileReader = struct {
    file: FileReader,
    buffer: []u8,
    start: usize = 0,
    length: usize = 0,

    pub fn size(self: *const BufferedFileReader) usize {
        return self.file.size();
    }

    pub fn readAt(self: *BufferedFileReader, offset: usize, output: []u8) !void {
        if (offset > self.size() or output.len > self.size() - offset) return error.InvalidFileRead;
        if (self.buffer.len == 0) return self.file.readAt(offset, output);
        var copied: usize = 0;
        while (copied < output.len) {
            const position = offset + copied;
            if (position < self.start or position - self.start >= self.length) {
                self.start = if (self.buffer.len >= 512) std.mem.alignBackward(usize, position, 512) else position;
                self.length = 0;
                const count = @min(self.size() - self.start, self.buffer.len);
                try self.file.readAt(self.start, self.buffer[0..count]);
                self.length = count;
            }
            const first = position - self.start;
            const count = @min(self.length - first, output.len - copied);
            @memcpy(output[copied..][0..count], self.buffer[first..][0..count]);
            copied += count;
        }
    }
};
