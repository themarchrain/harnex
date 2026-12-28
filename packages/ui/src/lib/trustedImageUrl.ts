import { shouldBlockOfficialPlatformUrl } from "@zcode/shared";

/** UI 远端图片只允许非阻断域名的 HTTPS 地址；失败时由各展示组件回退到本地图标。 */
export function isTrustedImageUrl(url: string | undefined): url is string {
  return (
    typeof url === "string" &&
    url.startsWith("https://") &&
    !shouldBlockOfficialPlatformUrl(url)
  );
}
