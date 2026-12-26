# PCBA Component Value Map

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/chykr6/lceda-pcba-value-map/issues)

This JLCEDA Pro extension draws an assembly map from the component positions on your PCB. The default A4 drawing uses thin black outlines and component values. On screen, you can switch to color, find parts and track placement. The extension stores your edits and progress separately and leaves the PCB unchanged.

## Install or upgrade

1. Download `pcba-value-map_v<version>.eext` and `SHA256SUMS.txt` from [Releases](https://github.com/chykr6/lceda-pcba-value-map/releases). For a development build, open the successful [CI run](https://github.com/chykr6/lceda-pcba-value-map/actions/workflows/ci.yml) for the desired commit and extract the `extension-package` artifact.
2. In the download directory, run `Get-FileHash .\*.eext -Algorithm SHA256` in PowerShell and compare the result with the matching checksum. On Linux, run `sha256sum --check SHA256SUMS.txt`.
3. Select the `.eext` file under **Advanced → Extension Manager → Import**. Check the version and enabled status under Installed.
4. Open a PCB and choose **高级 → 贴片元件值图 → 生成贴片元件值图**. If the extension appears directly in the menu bar, start there. Wait for **就绪** (ready). The extension UI is in Chinese.

**After upgrading, click 一键简洁** to restore the monochrome drawing, production labels, a minimum font size of 11 and crosses for do-not-populate (DNP) parts. This hides TP test points, ratings, short notes, extra designators and the title block. It preserves manual edits, placement progress, board side, rotation, mirroring, version and date.

## Print and export

| Goal | Control | Output |
| --- | --- | --- |
| Print or save a PDF | A4 黑白打印 / PDF, then choose a printer or Save as PDF | Always monochrome. Each side is scaled proportionally and centered on its own A4 portrait page with 10 mm margins. |
| Vector drawing | 导出 SVG | Uses the preview colors. One side measures 210 × 297 mm. Two sides stack vertically, top side first. |
| Raster image | Choose 2× or 3×, then 导出 PNG | Uses the preview colors. One side measures 3360 × 4752 or 5040 × 7128 pixels respectively. Two sides double the height. |

The drawing has no header or footer by default. If a URL, date or page number appears, disable headers and footers in the print dialog. To include the board name, side, version and date, enable **图纸设置 → 显示图纸标题栏**. The version is optional. A blank date uses today's date.

Output preserves rotation, mirroring, hidden parts and label adjustments. Zoom, pan, highlights and placement statistics stay in the preview. When the status reads **已发起保存请求**, confirm that the host saved the file.

## Labels and navigation

- **Production labels.** 生产取值 shows recognized resistance, capacitance and inductance values such as `10K`, `100nF` and `3.3uH`. Enable 附额定参数 to append the first available rating in order of voltage, power and current. Other components may show a `Marking`, crystal frequency or manufacturer part number. Long labels can move outside the box with a leader line.
- **Label source and color.** The 取值 menu also offers Value, name, manufacturer part number, supplier code and footprint. Check 彩色 to color-code parts by category. Both modes support interaction.
- **Find a part.** Search by designator, value or part number in the 元件 sidebar and press Enter. Exact designators take priority. Selecting a part highlights its group. Switch sides or unhide the part if prompted.
- **Board view.** The bottom side is mirrored by default for viewing from the back. Adjust mirroring or rotation in 图纸设置. Zoom with the wheel, pan with the left or middle button and double-click blank space to fit the board.
- **Filters.** Search and the missing, DNP and edited filters affect only the list. 隐藏 TP and 隐藏 H also affect drawings and exports. TP parts are hidden by default. Turn off 不贴装打叉 to see DNP labels. Placement progress stays the same.

## Placement and edits

**Checking a group applies to the whole board**, including both sides and hidden parts, excluding DNP parts. Groups use the original component data. Two capacitors labeled `100nF` on the drawing still belong to separate groups if the extension recognizes their respective 16 V and 50 V ratings.

- **Edit one part.** Select a part to change its label, DNP status, orientation, font size or position. Click 应用这颗 to save. Each nudge moves 20 mil in the current view and immediately applies the edits. X and Y use board coordinates before rotation and mirroring.
- **Reset edits.** 恢复自动布局 preserves text and DNP edits. 重置这颗 clears all edits for one part. 清除全板修改 clears edits across the board and preserves placement progress.
- **Batch edits.** In 批量编辑, match by value or footprint UUID. Check the side, inclusion of hidden parts and target count. List filters do not limit the batch. Only checked fields change. Checking 修改显示文字 with an empty text box clears the labels.
- **Reload.** Click 重读 PCB after adding, removing or moving parts. Existing parts keep their edits and progress by ID. The extension stores edits, progress, version and date per PCB UUID. View preferences apply across boards. Failed saves can be retried.

## Develop and release

The manifest declares `engines.eda` as `^3.2.0`. Building requires Node.js ≥22.18.0 and npm. Node 24 is recommended.

```sh
npm ci
npm run lint
npm test
npm run typecheck
npm run build
```

The package and `SHA256SUMS.txt` appear in `build/dist/`. Use `npm run debug` with the host's extension development mode. CI checks branch pushes and pull requests on Node 22.18.0 and 24. The Node 24 job uploads `extension-package`.

Before release, import the package in the web and desktop editions. Check preview startup, progress after reopening, isolation between boards, bottom mirroring, saved SVG and PNG files, and two separate pages for two-sided printing. Issue reports should include the host version and environment, extension version, reproduction steps and status message.

Update `package.json`, both the top-level and root package versions in `package-lock.json`, `extension.json` and the [changelog](CHANGELOG.md). After CI passes, **pushing a matching `vX.Y.Z` tag publishes a public GitHub Release**. Running **Build and release** manually only builds and verifies artifacts.

## License

[Apache-2.0](LICENSE). Build tooling is based on [easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk).
