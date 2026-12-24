import { shouldBlockOfficialPlatformUrl } from "@zcode/shared";

export interface RemoteAssetNetworkPort {
  fetch: typeof globalThis.fetch;
}

function resolveFetchInputUrl(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

export function resolveRemoteAssetFetch(
  network: RemoteAssetNetworkPort | undefined,
): typeof globalThis.fetch {
  // Desktop Host 的远程资源下载曾直接使用 global fetch，绕过设置页代理。
  // standalone server 没有 Desktop 设置权威，保留未注入时直连的既有合同。
  const fetchImpl = network?.fetch ?? globalThis.fetch.bind(globalThis);
  return (input, init) => {
    if (shouldBlockOfficialPlatformUrl(resolveFetchInputUrl(input))) {
      return Promise.reject(new Error("Official platform endpoint is disabled"));
    }
    return fetchImpl(input, init);
  };
}
