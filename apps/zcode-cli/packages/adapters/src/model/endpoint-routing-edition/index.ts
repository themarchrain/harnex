import type { ProviderEndpointRoutingPort } from "@zcode/contracts";
import type { ProviderEndpointRoutingFactoryOptions } from "../provider-endpoint-routing-options.js";

/** 模型端点始终直连用户配置的供应商地址。 */
export function createProviderEndpointRoutingPort(
  options: ProviderEndpointRoutingFactoryOptions,
): ProviderEndpointRoutingPort {
  void options;
  return {
    async resolve(requestUrl) {
      return { routed: false, url: requestUrl };
    },
  };
}
