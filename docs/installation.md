# 在 Windows 上安装

适用于 DeepSeek Harness 桌面版 0.3.0-rc.3。其他版本的桌面命令行入口可能不同。安装前先启动一次 DSH，等它创建桌面配置，然后完全退出，包括系统托盘中的实例。

## 下载安装包

从项目的 **Releases → v0.1.0 → Assets** 下载 `dsh-memory-plugin-0.1.0.tgz` 和 `SHA256SUMS.txt`。插件在 DSH 内使用固定标识 `dsh-memory-plugin`，升级时会沿用同一个标识。GitHub 自动提供的 Source code 压缩包用于开发，安装时请选择 .tgz 文件。

## 安装或升级

在下载目录打开 PowerShell。将第一行示例目录改为包含 `DeepSeek Harness.exe` 的实际目录。下方命令只检查本地包、调用 DSH 的桌面插件管理器，结束时恢复原来的 Electron 环境变量。

```powershell
$DshDir = 'C:\Apps\DSH'
$exe = Join-Path $DshDir 'DeepSeek Harness.exe'
$cli = Join-Path $DshDir 'resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw '请先核对 DSH 安装目录' }
$package = (Resolve-Path -LiteralPath '.\dsh-memory-plugin-0.1.0.tgz' -ErrorAction Stop).Path
$expected = '461d0faafb4e17f2dc72f900ff4205c6b160014fb1b410a00f98fe1f111c0604'
if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne $expected) {
    throw '安装包校验失败，请检查版本并重新下载'
}
$previous = $env:ELECTRON_RUN_AS_NODE
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    & $exe --expose-internals $cli plugin --profile desktop add ('file:' + $package.Replace('\','/'))
    if ($LASTEXITCODE -ne 0) { throw '安装失败，请检查 DSH 版本和命令行提示' }
} finally {
    $env:ELECTRON_RUN_AS_NODE = $previous
}
```

重新打开 DSH，在「更多 → 设置」中找到「记忆管理」和「记忆模型」。首次使用建议先看[使用示例](usage.md)和[数据流说明](privacy.md)。如果没有看到入口，请检查当前 Profile 是否为 `desktop`、版本是否一致、程序是否完全重启。不要手动覆盖 app.asar。

同一 Profile 升级时使用新版本的安装命令和校验值。升级前完全退出 DSH，按需保留完整的本地备份，注意备份同样包含隐私数据。

## 卸载

卸载默认保留本地记忆。希望同时移除画像时，先关掉自动记忆并保存，再到「记忆管理」执行「清空全部记忆」，核对后确认。确认管理页已清空，再完全退出 DSH。

```powershell
$DshDir = 'C:\Apps\DSH'
$exe = Join-Path $DshDir 'DeepSeek Harness.exe'
$cli = Join-Path $DshDir 'resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw '请先核对 DSH 安装目录' }
$previous = $env:ELECTRON_RUN_AS_NODE
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    & $exe --expose-internals $cli plugin --profile desktop remove dsh-memory-plugin
    if ($LASTEXITCODE -ne 0) { throw '卸载失败，请检查 DSH 提示' }
} finally {
    $env:ELECTRON_RUN_AS_NODE = $previous
}
```

第二段命令中的目录也需要改成你的实际安装目录。重开 DSH 后，设置页中的两个插件入口将不再由此插件提供。历史聊天、云端请求、用量和备份独立保留。
