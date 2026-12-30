# data-portability-service

本机数据备份、还原与迁移服务底座。仅由桌面本机 Host 装配，不进入远程 workspace RPC 合同、source-settings 服务集合或移动端白名单。

- `IDataPortabilityService`（描述符 `"data-portability"`）：定义本机概要、备份导出/检视/预演/应用、外部 ZCode 数据探测/扫描/迁移预演/应用的统一契约。
- `index.ts`：浏览器安全入口，只导出服务描述符与类型，不带入任何 `node:*` 实现。
- `node.ts`：Node 侧实现入口，导出可注入 `LocalDataPaths` 与底层引擎（认证加密信封、安全流式 ZIP、SQLite 热备与事务增量合并、设置白名单、供应商配置与凭据键过滤、Agent 扩展资产与工作区记忆合并、写前时间戳快照）。

不变量：

- 任意模块勾选经 `normalizeDataPortabilitySelection` 归一化；`providers === false` 时强制 `includeApiKeys = false`。
- 认证加密信封采用 `HARNEX-ENC-V1\0` 魔数头 + `scryptSync`（32B 随机 salt，N=32768/r=8/p=1）+ `AES-256-GCM`（12B 随机 IV + 16B AuthTag，AAD 绑定魔数头、salt 与 IV）。
- ZIP 封包与解包拒绝 `..` 路径穿越、绝对路径、盘符、反斜杠、空字节、符号链接条目与超限膨胀；解包与目标端落盘全程 `lstat` 校验，绝不在目标目录创建或跟随符号链接。
- 源端资产目录（`AGENTS.md`、`skills/`、`commands/`、`agents/`、`cli/plugins/`、`cli/memories/projects/`）遇到有效符号链接或 Windows Junction 时跟随读取真实实体内容并写入 `symlinkSources` / `warnings`；遇循环链接或断链跳过并记入 `warnings`；对解析后的真实实体继续执行条目数、单文件字节与总未压缩字节上限；源根目录本身不存在、为符号链接或与 Harnex 数据/设置/凭据目录重叠时硬拒绝并透传具体原因与路径。
- SQLite 读取通过 `VACUUM INTO` 生成一致单文件快照（只读源目录回退复制主库与 `-wal`/`-shm` 到隔离临时目录后执行），绝不修改源库；全新目标库复制完整 DDL（表、索引、触发器）与迁移账本行但保持排除业务表数据为空，既有目标库不改动迁移账本；合并按外键顺序与动态列交集在单事务内 `INSERT OR IGNORE` 增量合入，在隔离临时源快照中重映射同名活跃项目引用以保持预览与合入一致，跳过运行态与迁移账本表，重复导入幂等且不覆盖目标既有会话。
- 设置合并先归一化 `uiLocale` / `uiLocalePreference`，再使用无全局迁移预处理器的 `appSettingsPatchSchema` 校验通用、外观与行为白名单字段（`taskAutoArchiveResetVersion` 校验等于 `1`），显式剔除 `dataBaseDir`、官方账号登录态、遥测与已移除插件字段，界面语言写回时沿用 `toPersistedSettingsLocaleFields` 兼容格式。
- 凭据键过滤同时采用拒绝列表与显式供应商 API Key 正向白名单，排除 OAuth、账号派生 key、远控/SSH/Server、MCP OAuth 与 Bot 凭据。
- 所有路径经 `LocalDataPaths` 注入，底层引擎不隐式触碰宿主机默认数据目录。
