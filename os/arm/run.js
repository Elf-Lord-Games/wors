import ARMCore from '../../vendor/gbajs/core.js';
import { getELFInterpreter, loadELF } from './elf.js';
import { Linux } from './linux.js';

export async function runARM(bytes, options = {}) {
  const interpreterPath = getELFInterpreter(bytes);
  let interpreter;
  if (interpreterPath) {
    try {
      if (!options.fs) throw new Error('no filesystem adapter was supplied');
      interpreter = new Uint8Array(await (await options.fs.readBlob(interpreterPath)).arrayBuffer());
    } catch (error) {
      throw new Error(`Cannot execute ARM ELF: cannot read interpreter ${interpreterPath}: ${error.message || error}`);
    }
  }
  const image = loadELF(bytes, { argv: [options.path || '/bin/program', ...(options.args || [])], env: options.env,
    random: array => crypto.getRandomValues(array), interpreter });
  const linux = new Linux(image, options), cpu = new ARMCore();
  cpu.mmu = image.memory;
  let pending = null;
  const swi = immediate => { pending = immediate >= 0x900000 ? immediate - 0x900000 : cpu.gprs[7] >>> 0; };
  cpu.irq = { clear() {}, updateTimers() {}, testIRQ() {}, swi, swi32: swi };
  // Replace GBA's banked physical map with the process's Linux virtual map.
  cpu.fetchPage = function(address) { this.page = this.mmu.page(address, 4); this.pageMask = 4095; };
  cpu.resetCPU(image.entry & ~1);
  cpu.switchMode(cpu.MODE_USER);
  cpu.switchExecMode(image.entry & 1);
  cpu.gprs[15] = (image.entry & ~1) + cpu.instructionWidth;
  cpu.gprs[13] = image.sp;
  // ARM Linux kuser helper page. Helpers are intercepted below, rather than
  // requiring ARMv5+ coprocessor instructions in the ARMv4T interpreter.
  image.memory.map(0xffff0000, 65536, 5);
  image.memory.write(0xffff0ffc, new Uint8Array([5, 0, 0, 0]), true);
  const started = performance.now();
  let instructions = 0;
  const maxInstructions = options.maxInstructions ?? 50_000_000;
  while (!linux.exited) {
    if (options.signal?.aborted) throw new Error('ARM program interrupted');
    if (performance.now() - started > (options.timeoutMs ?? 30000)) throw new Error('ARM program exceeded its time limit');
    for (let n = 0; n < 2000 && !linux.exited; n++) {
      if (++instructions > maxInstructions) throw new Error('ARM program exceeded its instruction limit');
      const pc = (cpu.gprs[15] - cpu.instructionWidth) >>> 0;
      if (pc === 0xffff0fe0 || pc === 0xffff0fc0 || pc === 0xffff0fa0) {
        if (pc === 0xffff0fe0) cpu.gprs[0] = linux.tls;
        if (pc === 0xffff0fc0) {
          const equal = image.memory.load32(cpu.gprs[2]) === cpu.gprs[0];
          if (equal) image.memory.store32(cpu.gprs[2], cpu.gprs[1]);
          cpu.gprs[0] = equal ? 0 : -1; cpu.cpsrC = equal;
        }
        const lr = cpu.gprs[14]; cpu.switchExecMode(lr & 1); cpu.gprs[15] = (lr & ~1) + cpu.instructionWidth; cpu.instruction = null;
      } else {
        try {
          image.memory.page(pc, 4);
          if (cpu.instruction?.page.invalid) cpu.instruction = null;
          cpu.step();
        }
        catch (error) { throw new Error(`ARM fault at 0x${pc.toString(16)}: ${error.message || error}`); }
      }
      if (pending !== null) {
        const number = pending; pending = null;
        cpu.gprs[0] = await linux.syscall(number, cpu.gprs);
      }
    }
    if (!linux.exited) await new Promise(resolve => setTimeout(resolve, 0));
  }
  return { exitCode: linux.exitCode, instructions, unsupportedSyscalls: [...linux.unsupported] };
}
