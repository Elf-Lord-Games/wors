#pragma once

#include <mlibc/sysdep-signatures.hpp>

namespace mlibc {

struct WorsSysdepTags :
    Access, AnonAllocate, AnonFree, ClockGet, Clone, Close, Dup, Dup2, Exit, Fcntl, Ftruncate, FutexWait, FutexWake,
    GetCurrentStackInfo, GetEgid, GetEntropy, GetEuid, GetGid, GetGroups, GetPid, GetSockopt, GetTid, GetUid,
    Isatty, LibcLog, LibcPanic, Mlock, Munlock, Open, Openat, OpenDir, Peername,
    Pipe, Poll, PosixMadvise, Ppoll, Pread, MsgRecv, MsgSend, PrepareStack, Read, ReadEntries, Readlink, Recvfrom, Seek, Sendto, Socketpair,
    Sleep, Sockname, Stat, Sysconf, TcbSet, ThreadExit, Uname, VmMap, VmProtect,
    VmUnmap, Write {};

template<typename Tag>
using Sysdeps = SysdepOf<WorsSysdepTags, Tag>;

struct SysdepTraits {
    static constexpr bool usesRtNetlink = false;
};

} // namespace mlibc
