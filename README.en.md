# PCBA Component Value Map

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/chykr6/lceda-pcba-value-map/issues)

A JLCEDA Pro extension that generates assembly drawings at the actual PCB component positions, showing resistance, capacitance or part numbers for manual assembly. Drawings and placement records are stored separately from the PCB; the extension does not modify the board.

## Install

Requires JLCEDA Pro 3.2 or a compatible version (`engines.eda: ^3.2.0`).

1. Download `pcba-value-map_v<version>.eext` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/chykr6/lceda-pcba-value-map/releases). If there is no public release yet, build from source below.
2. Verify the download. In Windows PowerShell, run `Get-FileHash .\*.eext -Algorithm SHA256` and compare the matching entry in `SHA256SUMS.txt`. On Linux, run `sha256sum --check SHA256SUMS.txt` in the download directory.
3. In JLCEDA Pro, open **Advanced → Extension Manager → Import** and select the `.eext` file.
4. Open a PCB and choose **贴片元件值图 → 生成贴片元件值图**. Wait for 「就绪」 (ready). The extension UI is currently Chinese.

## Use

- **View:** top, bottom or both sides; bottom is mirrored by default for viewing from the back. Toggle mirroring or rotate the board by 0°/90°/180°/270°. Zoom around the pointer with the wheel, pan by dragging with the left/middle button, fit to the window or reset to 100%.
- **Labels:** production mode prefers electrical values for passives (for example `10K` or `47uF 35V`) and manufacturer part numbers/names for ICs and connectors. Other modes show Value, name, manufacturer part number, supplier code or footprint.
- **Placement:** group by component value, inspect whole-board counts and top/bottom distribution, and mark individual parts or a group as placed. Actual DNP parts are excluded from the denominator; hiding DNP crosses only changes the drawing.
- **Individual edits:** select a component to edit text, DNP, label rotation, font size or position. Offsets use mil in board coordinates before mirroring/board rotation; arrow buttons move 20 mil in the current view. Restoring automatic layout preserves text and DNP edits.
- **Batch edits:** choose same value or same footprint, current side/whole board, whether to include hidden parts, and the fields to change. Text-only edits preserve DNP, and DNP-only edits preserve text. Footprint matching uses host-provided UUIDs; names alone are not merged.
- **Filters:** hiding TP/H changes drawings and exports. Missing value, DNP, edited and search filters only affect the sidebar. Hidden parts still count toward placement progress.
- **Refresh and storage:** reload the current PCB after adding, removing or moving parts. Existing component IDs retain their edits and placement state. Edits, placement and title version/date are stored by PCB UUID through host extension storage; view preferences are stored separately. Failed writes report an error and allow retry.

## Export and print

SVG, 2×/3× PNG and A4 printing share the final drawing, including mirroring, rotation, hidden parts and label adjustments. Preview zoom, pan, selection highlighting and controls are excluded. An optional title block includes board name, side, user-entered version and date; version may be left blank.

Choose **A4 打印 / PDF** to open the system print dialog, then select Save as PDF. Each board side has its own page. Print availability depends on the EDA host, with errors reported on failure. The export message 「已发起保存请求」 means the host save API returned; complete the save dialog to save the file.

## Develop and check

Requires **Node.js ≥22.18.0** and npm; Node 24 is recommended. Build scripts use Node's native TypeScript type stripping. esbuild bundles the extension and preview application.

```shell
npm ci
npm run lint
npm test
npm run typecheck
npm run build
```

Outputs: `build/dist/pcba-value-map_v<version>.eext` and `build/dist/SHA256SUMS.txt`. Builds validate versions, UUID, required runtime assets/documentation and the preview script path. `npm run debug` watches source files and sends development packages to the host's extension development mode.

PRs and branch pushes run the full checks on Node 22.18.0 and Node 24. The Node 24 job uploads a downloadable `extension-package` artifact. Manually running **Build and release** in Actions also checks, builds and uploads artifacts without publishing.

## Release

1. Update versions in `package.json`, both root entries in `package-lock.json`, and `extension.json`; update `CHANGELOG.md`. `.sdk-manifest.json` tracks the upstream SDK, not this extension's release version.
2. Run local checks and real EDA acceptance tests, commit, push and confirm CI passes.
3. Create and push a matching `vX.Y.Z` tag at that commit. **Pushing the tag publishes a public GitHub Release.** Version mismatches and extra tag suffixes fail validation.
4. The workflow reuses the full CI checks, verifies the artifact checksum, then publishes the `.eext` and `SHA256SUMS.txt`. An existing release causes a failure rather than overwriting assets.

## Validation and feedback

Automated tests cover geometry, label bounds, grouping, batch edits, view transforms, sessions/storage and release checks. Host mocks cannot establish real EDA API injection, save or print behavior. The user has completed round-three software testing; the full desktop/web acceptance matrix remains documented in the [implementation plan](https://github.com/chykr6/lceda-pcba-value-map/blob/main/docs/implementation-plan.md).

When reporting a problem, include the EDA version, desktop/web environment, extension version, reproduction steps and status-bar error. A sanitized sample PCB helps reproduce geometry problems.

## License

[Apache-2.0](LICENSE). Build tooling is based on [easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk).
