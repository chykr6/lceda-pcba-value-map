# 贴片元件值图

[English](README.en.md) · [变更记录](CHANGELOG.md) · [反馈问题](https://github.com/chykr6/lceda-pcba-value-map/issues)

嘉立创 EDA 专业版扩展：按 PCB 上的真实元件位置生成贴片装配图，标出阻值、容值或型号，辅助手工贴装。图纸和贴片记录独立保存，不修改 PCB。

## 安装

需要嘉立创 EDA 专业版 3.2 或兼容版本（`engines.eda: ^3.2.0`）。

1. 从 [GitHub Releases](https://github.com/chykr6/lceda-pcba-value-map/releases) 下载 `pcba-value-map_v<版本>.eext` 和 `SHA256SUMS.txt`。尚无正式版本时，可按下文从源码构建。
2. 校验下载的安装包。Windows PowerShell 执行 `Get-FileHash .\*.eext -Algorithm SHA256`，与 `SHA256SUMS.txt` 中对应文件的值核对；Linux 在下载目录执行 `sha256sum --check SHA256SUMS.txt`。
3. 在嘉立创 EDA 专业版中选择 **高级 → 扩展管理器 → 导入**，选中 `.eext`。
4. 打开 PCB，选择 **贴片元件值图 → 生成贴片元件值图**，等待状态变为「就绪」。

## 使用

- **视图**：顶层、底层或双面；底层默认从背面看，可关闭镜像；支持整板 0°/90°/180°/270° 旋转。滚轮以指针为中心缩放，左键或中键拖动平移，也可适应窗口或回到 100%。
- **取值**：默认「生产取值」，电阻电容优先用电学值（如 `10K`、`47uF 35V`），芯片和连接器优先用厂家型号或名称。也可选择 Value、名称、厂家型号、供应商编号或封装。
- **贴装进度**：按元件值分组，显示全板数量和顶/底分布；单颗或整组勾选已贴。实际不贴装器件不进入进度分母；关闭「不贴装打叉」只改变画法。
- **单颗编辑**：点选元件后改字、设置不贴装、旋转标签、调整独立字号或移动标签。偏移单位是 mil，数值在镜像和整板旋转前记录；方向按钮按当前视图移动 20 mil。恢复自动布局保留文字和不贴装修改。
- **批量编辑**：按同值或同封装操作，先确认当前面/全板、是否包含隐藏器件和目标数量，再勾选要修改的字段。只改文字会保留不贴装状态，反之亦然。同封装依赖宿主提供的封装 UUID，无 UUID 的同名封装不会合并。
- **筛选**：隐藏 TP/H 会改变图纸和导出；缺值、不贴装、改过和搜索只过滤侧栏。隐藏器件仍计入全板贴装进度。
- **刷新与记忆**：「重新读取当前 PCB」读取板上增删和位置变化，保留同一块板现存器件的修改与已贴记录。修改、进度和标题版本/日期按 PCB UUID 保存，视图选项单独记忆，均使用宿主扩展存储。存储失败会报错并可重试。

## 导出与打印

SVG、2×/3× PNG 和 A4 打印使用同一份最终图纸，包含镜像、旋转、隐藏和标签微调。预览缩放、平移、选择高亮和界面按钮不会进入导出。可选标题栏包含板名、面别、用户填写的版本和日期；板版本可留空。

点击 **A4 打印 / PDF** 打开系统打印，在对话框中选择「另存为 PDF」。双面图每面一页。打印入口是否可用取决于 EDA 宿主环境，失败时会显示错误。导出提示「已发起保存请求」表示宿主保存接口已返回，仍需在保存对话框完成操作。

## 开发与检查

需要 **Node.js ≥22.18.0** 和 npm，建议使用 Node 24。构建脚本直接使用 Node 的 TypeScript 类型擦除；扩展和预览代码仍由 esbuild 打包。

```shell
npm ci
npm run lint
npm test
npm run typecheck
npm run build
```

产物为 `build/dist/pcba-value-map_v<版本>.eext` 与 `build/dist/SHA256SUMS.txt`。构建会检查版本、UUID、包内入口/预览脚本/图标/文档及脚本路径。`npm run debug` 可监听源码并推送开发包到宿主的扩展开发模式。

PR 和分支推送会在 Node 22.18.0、Node 24 上运行完整检查，Node 24 任务附带可下载的 `extension-package` 产物。Actions 中手动运行 **Build and release** 也只检查、打包和上传产物。

## 发布

1. 同步更新 `package.json`、`package-lock.json`（含根包）和 `extension.json` 的版本，并填写 `CHANGELOG.md`。`.sdk-manifest.json` 是上游 SDK 更新信息，不是扩展发布版本。
2. 完成上述本地检查、真实 EDA 验收，提交并推送，确认 CI 通过。
3. 对该提交创建并推送与版本一致的 `vX.Y.Z` tag。**tag 推送会公开发布 GitHub Release**；不一致或带额外后缀的 tag 会失败。
4. 工作流复用完整 CI，核对产物 SHA256，再发布 `.eext` 和 `SHA256SUMS.txt`。已有同名 Release 时直接报错，不覆盖资产。

## 验证范围与反馈

自动测试覆盖几何、标签边界、分组、批量编辑、视图变换、会话/存储和发布检查；宿主模拟不能代替真实 EDA 的接口注入、保存和打印验证。用户已完成第三轮软件测试，完整桌面端/网页端逐项记录仍见 [实施计划](https://github.com/chykr6/lceda-pcba-value-map/blob/main/docs/implementation-plan.md)。

反馈时请附 EDA 版本、桌面端/网页端、扩展版本、复现步骤和状态栏错误；可分享脱敏样板板文件帮助定位。

## 许可证

[Apache-2.0](LICENSE)。构建工具基于 [easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk)。
