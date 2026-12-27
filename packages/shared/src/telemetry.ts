import { z } from "zod";
import { redactTelemetryText } from "./telemetryRedaction.js";

/** 手机只转发发现行为；管理结果由同一个 Desktop Host 产生。 */
export const mobilePluginDiscoveryTelemetrySchema = z
  .object({
    elementName: z.literal("plugin_discovery"),
    eventRegion: z.literal("app"),
    eventType: z.literal("view"),
    context: z
      .object({
        clientTimezone: z.string().max(128),
        clientLanguage: z.string().max(128),
        screenResolution: z.string().max(64),
      })
      .strict(),
    eventExtraDetail: z
      .object({
        schema_version: z.literal("1"),
        action: z.enum(["store_view", "detail_view", "search"]),
        entry: z.enum(["store_list", "store_detail", "side_pane_market"]),
        client_kind: z.literal("mobile"),
        plugin_id: z
          .string()
          .regex(/^[A-Za-z0-9@._+:-]+$/)
          .max(256)
          .optional(),
        result_count: z
          .string()
          .regex(/^\d{1,15}$/)
          .optional(),
      })
      .strict(),
  })
  .strict();
export type MobilePluginDiscoveryTelemetry = z.infer<typeof mobilePluginDiscoveryTelemetrySchema>;

/**
 * URL 配置进入业务展示或日志前只允许提取 hostname。
 * 无效值和非 HTTP(S) 协议返回空串，避免误把完整 URL、userinfo 或任意文本带出。
 */
export function resolveSafeTelemetryHostname(value: string | null | undefined): string {
  const normalized = value?.trim();
  if (!normalized) return "";
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
}

const MAX_TELEMETRY_SKILL_NAME_LENGTH = 64;
const TELEMETRY_SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

/** 归一已解析的 Skill 名称；不符合标识形状或疑似凭据的输入统一写成 unknown。 */
export function sanitizeTelemetrySkillName(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_TELEMETRY_SKILL_NAME_LENGTH ||
    !TELEMETRY_SKILL_NAME_PATTERN.test(value) ||
    redactTelemetryText(value) !== value
  ) {
    return "unknown";
  }
  return value;
}
