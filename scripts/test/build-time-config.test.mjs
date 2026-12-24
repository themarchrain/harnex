import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  createBuildTimeConfigDefines,
  PRIVATE_BUILD_DEFAULTS_PATH,
  resolveBuildTimeConfig,
} from "../build-time-config.mjs";

const dir = await mkdtemp(join(tmpdir(), "zcode-build-time-config-"));
after(() => rm(dir, { recursive: true, force: true }));

async function writeDefaults(name, content) {
  const path = join(dir, name);
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

const HARD_LOCKED = {
  armsRumEndpoint: "",
  telemetryReportEndpoint: "",
  autoUpdateEnabled: false,
};

test("没有私有默认配置也没有环境变量时三项能力都关闭", async () => {
  const config = await resolveBuildTimeConfig({}, { defaultsPath: join(dir, "missing.json") });
  assert.deepEqual(config, HARD_LOCKED);
});

test("宿主环境变量与私有默认文件都无法启用三项能力", async () => {
  const defaultsPath = await writeDefaults("enabled.json", {
    ZCODE_ARMS_RUM_ENDPOINT: "https://rum.example.com/x",
    ZCODE_TELEMETRY_REPORT_ENDPOINT: "https://report.example.com/event",
    ZCODE_AUTO_UPDATE: "1",
  });
  const config = await resolveBuildTimeConfig(
    {
      ZCODE_ARMS_RUM_ENDPOINT: "https://rum.example.com/x",
      ZCODE_TELEMETRY_REPORT_ENDPOINT: "https://report.example.com/event",
      ZCODE_AUTO_UPDATE: "1",
    },
    { defaultsPath },
  );
  assert.deepEqual(config, HARD_LOCKED);
});

test("默认路径的私有配置也不会破坏固定关闭结果", async () => {
  const config = await resolveBuildTimeConfig(
    {
      ZCODE_ARMS_RUM_ENDPOINT: "https://rum.example.com/x",
      ZCODE_TELEMETRY_REPORT_ENDPOINT: "https://report.example.com/event",
      ZCODE_AUTO_UPDATE: "true",
    },
    { defaultsPath: PRIVATE_BUILD_DEFAULTS_PATH },
  );
  assert.deepEqual(config, HARD_LOCKED);
});

test("define 以 JSON 字面量注入", () => {
  assert.deepEqual(createBuildTimeConfigDefines(HARD_LOCKED), {
    __ZCODE_ARMS_RUM_ENDPOINT__: '""',
    __ZCODE_TELEMETRY_REPORT_ENDPOINT__: '""',
    __ZCODE_AUTO_UPDATE_ENABLED__: "false",
  });
});
