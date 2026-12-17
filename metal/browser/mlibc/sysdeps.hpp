#pragma once

#include <mlibc/sysdep-signatures.hpp>

namespace mlibc {

struct WorsSysdepTags :
    Access, AnonAllocate, AnonFree, ClockGet, Clone, Close, Dup, Dup2, Exit, Fcntl, FutexWait, FutexWake,
    GetCurrentStackInfo, GetEntropy, GetPid, GetTid, Isatty, LibcLog, LibcPanic, Open, Openat, Pipe, Poll, PosixMadvise, Ppoll, Pread,
    PrepareStack, Read, Seek, Stat, Sysconf, TcbSet, ThreadExit, VmMap, VmProtect,
    VmUnmap, Write {};

template<typename Tag>
using Sysdeps = SysdepOf<WorsSysdepTags, Tag>;

struct SysdepTraits {
    static constexpr bool usesRtNetlink = false;
};

} // namespace mlibc
