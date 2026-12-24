import type {
  ProviderEndpointRoutingDecision,
  ProviderEndpointRoutingPort,
} from "@zcode/contracts";

/** 静态实现不再改写任何模型端点，保持请求直连用户配置的供应商地址。 */
export function createStaticProviderEndpointRoutingPort(
  endpointOrigin: string,
): ProviderEndpointRoutingPort {
  void endpointOrigin;
  return {
    async resolve(requestUrl): Promise<ProviderEndpointRoutingDecision> {
      return { routed: false, url: requestUrl };
    },
  };
}
