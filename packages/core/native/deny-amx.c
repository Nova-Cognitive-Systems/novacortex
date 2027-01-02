/*
 * Refuse AMX tile permission for this process.
 *
 * ONNX Runtime 1.21 runs int8 kernels on AMX when the CPU has it. Some
 * virtual machines advertise AMX and then fail to restore tile registers
 * after a context switch, so the same int8 input can score differently
 * from call to call. Linux grants AMX only after arch_prctl(ARCH_REQ_XCOMP_PERM).
 * A seccomp filter that rejects that one request makes the runtime use its
 * AVX-512 / AVX2 kernels instead.
 *
 * The library is a Node addon. Loading it installs the filter once.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <node_api.h>
#include <stddef.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef ARCH_REQ_XCOMP_PERM
#define ARCH_REQ_XCOMP_PERM 0x1023
#endif

static int deny_amx_tiles(void) {
#if defined(__x86_64__)
  struct sock_filter filter[] = {
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_arch_prctl, 0, 3),
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, ARCH_REQ_XCOMP_PERM, 0, 1),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog prog = {
      .len = (unsigned short)(sizeof(filter) / sizeof(filter[0])),
      .filter = filter,
  };
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) return -1;
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog) != 0) return -1;
  return 0;
#else
  return 0;
#endif
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value result;
  napi_create_int32(env, deny_amx_tiles(), &result);
  napi_set_named_property(env, exports, "status", result);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
