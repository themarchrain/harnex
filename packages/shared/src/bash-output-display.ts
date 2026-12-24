import { z } from "zod";

// Bash 原始文件不会进入协议；仅传递有界头部与真实截断/文件保留事实。
export const bashOutputDisplaySchema = z
  .object({
    kind: z.literal("bash_output"),
    output: z.string().max(150_000),
    truncated: z.boolean(),
    outputPath: z.string().min(1).max(32_768).optional(),
  })
  .strict();

// 终端清屏/擦行/光标定位序列本身不带输出语义；Windows 登录 Shell 退出时可能把
// clear 的输出附在末尾。只剥离 CSI 的 H/J/K 结束符，保留颜色等其它 ANSI 序列。
const ESC_TERMINAL_CLEAR_PATTERN = /\x1b\[[0-9;]*[HJK]/g;
const TRAILING_LITERAL_CLEAR_TOKENS = /(?:\[(?:H|1;1H|J|0J|1J|2J|3J|K|0K|1K|2K))+$/u;
const TRAILING_WHITESPACE = /[ \t\r\n]*$/u;

/**
 * 清理命令输出里的终端清屏/擦行/光标定位控制序列。
 * 历史落盘文本可能丢失 ESC，只在末尾整段命中清屏 token 且含 J/K 时剥离，避免误伤代码文本。
 */
export function stripTerminalClearSequences(text: string): string {
  if (!text.includes("\x1b") && !text.includes("[")) return text;
  let result = text.replace(ESC_TERMINAL_CLEAR_PATTERN, "");
  const trailingWhitespace = TRAILING_WHITESPACE.exec(result)?.[0] ?? "";
  const body = result.slice(0, result.length - trailingWhitespace.length);
  const literalMatch = TRAILING_LITERAL_CLEAR_TOKENS.exec(body);
  if (literalMatch && /\[[^[]*[JK]/u.test(literalMatch[0])) {
    result = body.slice(0, literalMatch.index) + trailingWhitespace;
  }
  return result;
}
