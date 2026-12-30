/**
 * data-portability-service 模块清单（architecture-governance managed 模块）。
 * 层：app。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const dataPortabilityServiceModule = {
  id: "data-portability-service",
  requires: ["services", "shared", "credential-security"],
  provides: ["data-portability-service"],
  publicEntrypoints: ["index.ts", "contract.ts", "node.ts"],
} as const;
