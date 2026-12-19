'use strict';

const React = require('react');
const { useState, useEffect } = React;

const I18N_NAMESPACE = 'dsh-multi-agent';

const ZH_DICT = {
  'nav.title': '外部 Agent',
  'common.cancel': '取消',
  'common.close': '关闭',
  'common.refresh': '刷新',
  'common.save': '保存',
  'common.saving': '保存中…',
  'common.create': '创建',
  'common.select': '选中',
  'common.open': '打开',
  'common.opening': '打开中…',
  'common.home': '主目录',
  'common.parentDir': '上一级',
  'common.goUp': '返回上一级',
  'common.jump': '跳转',
  'common.editPath': '编辑路径',
  'common.browse': '浏览',
  'common.loading': '读取中…',
  'common.local': '本机',
  'common.thisPc': '此电脑',
  'common.systemPicker': '系统选择',
  'common.systemPickerTitle': '使用系统原生文件夹窗口选择',
  'common.showHidden': '显示隐藏目录',
  'common.hiddenDirs': '隐藏目录',
  'common.newFolder': '新建文件夹',
  'common.newFolderPlaceholder': '新文件夹名称',

  // Tool rows
  'tool.defaultLabel': '工具调用',
  'tool.sectionCommand': '命令',
  'tool.sectionInput': '输入',
  'tool.sectionOutput': '输出',
  'tool.sectionError': '错误',
  'tool.statusRunning': '运行中',
  'tool.statusFailed': '失败',
  'tool.statusCompleted': '已完成',
  'tool.openSubagent': '打开子对话',
  'tool.subagent.name': '子对话',
  'tool.subagent.model': '目标与模型',
  'tool.subagent.status': '状态',
  'tool.subagent.delivery': '结果投递',
  'tool.subagent.delivery.parent': '返回父对话',
  'tool.subagent.delivery.caller': '返回调用方',
  'tool.subagent.autoNotify': '完成后自动通知',
  'tool.subagent.noAutoNotify': '完成后不自动通知',
  'tool.search.paths': '{shown} 个路径',
  'tool.search.pathsTruncated': '显示 {shown} / 共 {total} 个路径',
  'tool.search.matches': '{shown} 处匹配 · {files} 个文件',
  'tool.search.matchesTruncated': '显示 {shown} / 共 {total} 处匹配 · {files} 个文件',
  'tool.search.noResults': '无结果',
  'tool.search.collapse': '收起结果',
  'tool.search.expand': '展开其余 {hidden} 行',
  'tool.web.sourcesTruncated': '来源列表已截断',
  'tool.web.http': 'HTTP',
  'tool.web.contentTruncated': '网页内容已截断',
  'tool.web.footnotes': '脚注',

  // BTW native action dock
  'btw.branchBadge': '旁问',
  'btw.branchHint': '可将结论填入原对话、直接发回或转为独立会话',
  'btw.insertToMain': '填入原对话',
  'btw.insertToMainTitle': '将旁问结论填入原对话输入框，发送前可编辑',
  'btw.sendToMain': '直接发回',
  'btw.sendToMainTitle': '将旁问结论发回原对话并继续讨论',
  'btw.promote': '转为独立会话',
  'btw.promoteTitle': '带着当前上下文新建一条独立主对话',
  'btw.working': '处理中…',

  // Directory modal
  'dirModal.title': '选择工作区目录',
  'dirModal.addSsh': '添加 SSH 主机',
  'dirModal.localPathPlaceholder': '输入本机绝对路径，例如 D:\\workspace',
  'dirModal.remotePathPlaceholder': '输入远端路径，例如 /home/user/project',
  'dirModal.loadingLocal': '正在读取本机目录…',
  'dirModal.loadingRemote': '正在通过 SSH 读取 {host} 目录…',
  'dirModal.emptyLocal': '当前目录下没有子文件夹，可直接点击右下角「打开」添加当前目录。',
  'dirModal.emptyRemote': '当前远端目录下没有子文件夹，可直接点击右下角「挂载并打开」。',
  'dirModal.mountAndOpen': '挂载并打开',
  'dirModal.mounting': '挂载中…',
  'dirModal.workspaceName': '工作区名称',

  // Remote browser defaults
  'remoteBrowser.empty': '当前远端目录下没有子文件夹。',
  'remoteBrowser.loading': '正在通过 SSH 读取远端目录…',

  // Host workspace mounts
  'mounts.count': '工作区（{count}）',
  'mounts.addBtn': '+ 挂载',
  'mounts.displayName': '工作区名称（可选）',
  'mounts.pathPlaceholder': '输入远端绝对路径（如 /home/user/project 或 ~/work）',
  'mounts.submitBtn': '挂载到工作区',
  'mounts.notInSidebar': '未在侧栏',
  'mounts.anchorMissing': '锚点目录缺失',
  'mounts.reattach': '重新挂载',
  'mounts.reattaching': '重挂中…',
  'mounts.remove': '卸载',
  'mounts.confirmRemove': '确认卸载',
  'mounts.localAnchorLabel': '本地锚点：',

  // Settings header & major headings
  'settings.restartDsh': '重启 DSH',
  'settings.confirmRestart': '确认重启',
  'settings.restarting': '正在重启…',
  'settings.sectionEngines': '引擎与模型',
  'settings.sectionHosts': '主机',
  'settings.addSshHost': '+ 添加 SSH 主机',

  'host.sshConfig': '从本机 ~/.ssh/config 选择远端主机',
  'host.rescan': '重新扫描',
  'host.filter': '筛选主机',
  'host.filterPlaceholder': '输入别名或 IP 快速搜索…',
  'host.remoteProxy': '远端 HTTP 代理（可选）',
  'host.proxyPlaceholder': '留空直连，或如 http://127.0.0.1:1080',
  'host.missingSshConfig': '未找到 ~/.ssh/config，可手动添加。',
  'host.noMatches': '没有匹配的 SSH 主机。',
  'host.added': '已添加',
  'host.adding': '添加中…',
  'host.add': '添加',
  'host.manual': '▸ 手动输入 SSH 地址',
  'host.hideManual': '▾ 收起手动输入',
  'host.hideGit': '隐藏 Git 主机',
  'host.target': 'SSH 地址（user@host 或别名）',
  'host.targetPlaceholder': '例如：ubuntu@10.0.0.12',
  'host.optionalName': '显示名（可选）',
  'host.useTargetName': '留空使用 SSH 地址',
  'host.agCli': 'Antigravity CLI 路径（可选）',
  'host.autoDetect': '留空自动检测',
  'host.remoteLoginDir': '远端独立登录目录（可选）',
  'host.useSeparateDir': '留空使用独立登录目录',
  'host.addAndProbe': '添加并探测',
  'host.name': '显示名称',
  'host.namePlaceholder': '主机显示名',
  'host.osIcon': '系统图标',
  'host.detect': '自动检测',
  'host.proxy': 'HTTP 代理（可选）',
  'host.cxCli': 'Codex CLI 路径（可选）',
  'host.noProxy': 'NO_PROXY（可选）',
  'host.agLoginDir': 'Antigravity 独立登录目录（可选）',
  'host.cxLoginDir': 'Codex 独立登录目录（可选）',
  'host.useLocalRoot': '留空跟随本机缓存根目录',
  'host.env': '环境变量（每行 KEY=VALUE）',
  'host.jumpHost': '跳板 {host}',
  'host.showGit': '显示 Git 主机（{count}）',
  'host.edit': '主机设置 · {host}',
  'host.settings': '主机设置',
  'host.remove': '移除',
  'host.confirmRemove': '确认移除',
  'host.removed': '已移除主机及其工作区挂载',
  'host.legacyStorage': '旧版共享路径',
  'host.upgradeStorage': '升级登录存储',
  'host.upgradeHint': '将现有登录数据复制到独立目录，保留旧目录。',
  'host.upgraded': '已升级登录存储',
  'host.localAgCli': 'Antigravity CLI 路径（可选）',
  'host.probe': '探测',
  'host.probing': '探测中…',
  'host.probeOk': '探测通过',
  'host.probeFailed': '探测失败',
  'host.cliNotFound': '未检测到本地 CLI',
  'common.copy': '复制',
  'common.copied': '已复制',
  'common.copyFailed': '复制失败',
  'common.expand': '展开',
  'common.collapse': '收起',
  'auth.loggedIn': '已登录',
  'auth.loggedOut': '未登录',
  'auth.logoutDone': '已退出登录',
  'auth.logoutWarning': '已退出登录 · {detail}',
  'auth.pending': '等待授权',
  'auth.manage': '管理登录',
  'auth.login': '登录',
  'auth.relogin': '重新登录',
  'auth.logout': '退出登录',
  'auth.confirmLogout': '确认退出登录',
  'auth.browserOauth': '浏览器 OAuth',
  'auth.deviceCode': '设备码',
  'auth.copyCode': '复制授权码',
  'auth.copyLink': '复制链接',
  'auth.securitySettings': 'ChatGPT 安全设置',
  'auth.openPage': '打开授权页',
  'auth.openAndSignIn': '1. 打开授权页并登录。',
  'auth.deviceSteps': '在 ChatGPT 安全设置启用设备码登录，再打开授权页输入设备码。',
  'auth.pasteCallback': '2. 粘贴跳转后的完整回调 URL。',
  'auth.pasteCode': '2. 粘贴回调 URL 或授权码。',
  'auth.autoCallback': '2. 登录会自动完成。在其他设备上登录时，请粘贴完整回调 URL。',
  'auth.callbackUrl': '回调 URL',
  'auth.callbackOrCode': '回调 URL 或授权码',
  'auth.submit': '完成登录',
  'auth.codexCompleted': '{host} 的 Codex 已登录',
  'settings.defaultModel': '{engine} 默认模型',
  'settings.effort': '{engine} 思考强度',
  'settings.modelCount': '模型 {visible}/{total}',
  'settings.keepModel': '至少保留一个可见模型',
  'settings.showAllModels': '全部显示',
  'settings.saved': '已保存',
  'settings.savedDeferred': '已保存，将在当前运行中的任务结束后生效',
  'settings.native': '跨引擎子对话',
  'settings.nativeHint': '允许引擎创建和管理跨引擎子对话。',
  'settings.nativeUnavailable': '当前配置未提供原生子对话服务。',
  'settings.automation': '自动化',
  'settings.automationHint': '允许引擎管理定时任务和后台任务。',
  'settings.pluginTools': '插件工具桥接',
  'settings.pluginToolsHint': '将选中的 DSH 自定义插件工具通过 MCP 桥接给外部引擎；在 DSH 启停插件时自动同步。',
  'settings.pluginToolsUnavailable': '当前配置未提供 DSH 工具注册服务。',
  'settings.pluginToolsSummary': '已选 {selected}/{total} 插件',
  'settings.pluginToolsSummaryWithTools': '已选 {selected}/{total} 插件 · {tools} 工具',
  'settings.pluginToolsEmpty': '当前未检测到可桥接的 DSH 自定义插件工具。',
  'settings.pluginToolsSelectHint': '点击下方插件即可选择额外桥接其工具。',
  'settings.pluginToolsSelectAll': '全选',
  'settings.pluginToolsClear': '清空',
  'settings.pluginToolsInactive': '{name}（已停用）',
  'settings.pluginToolsInactiveHint': '该插件当前未在 DSH 中启用；重新启用后会自动同步，点击可移除选择。',
  'settings.refreshFailed': '刷新失败：{detail}',
  'settings.noSshHosts': '尚未添加 SSH 主机。',
  'settings.advanced': '高级设置',
  'settings.storage': '本机缓存与独立登录根目录',
  'settings.restoreDefault': '恢复默认',
  'settings.copyStorage': '复制登录数据与缓存到新目录（保留原目录）',
  'settings.cliPaths': '默认 CLI 路径',
  'settings.sidebarEntry': '在左侧导航栏显示快捷入口',
  'settings.maintenance': '诊断与维护',
  'settings.version': '版本 {version}',
  'settings.dataDir': '数据目录',
  'settings.reclaim': '释放空闲进程',
  'settings.reclaimed': '已释放空闲进程',
  'settings.restartWarning': '重启期间连接会暂时中断。',
  'settings.restartActive': '重启会中断 {count} 个正在运行的任务。',
  'settings.restartSending': '正在请求重启…',
  'settings.restartWaiting': '正在等待 DSH 重启…',
  'settings.restartTimeout': '等待 DSH 重启超时，请手动刷新页面。',
  'settings.restartUnavailable.tty': '交互式终端启动暂不支持页面内自动重启，请在终端手动重启 DSH。',
  'settings.restartUnavailable.electron': '桌面版不支持进程内自动重启，请退出并重新打开应用。',
  'settings.restartUnavailable.systemd': '当前由 systemd 托管，请使用 systemctl restart 重启服务。',
  'settings.restartUnavailable.container': '容器环境中请通过容器管理器重启 DSH。',
  'settings.restartUnavailable.supervisor': '当前由进程管理器托管，请通过进程管理器重启 DSH。',
  'settings.restartUnavailable.debugger': '检测到附加的调试器，已禁用页面内自动重启。',
  'settings.restartUnavailable.missing_entrypoint': '无法定位 DSH 启动入口脚本，请手动重启。',
  'effort.minimal': '极低',
  'effort.low': '低',
  'effort.medium': '中',
  'effort.high': '高',
  'effort.xhigh': '极高',
  'effort.max': '最高',
  'effort.ultra': '极致',
  'mounts.remotePath': '远端目录',
  'mounts.added': '已挂载工作区',
  'mounts.reattached': '已重新挂载工作区',
  'mounts.removed': '已卸载工作区',
  'mounts.anchorKept': '已卸载工作区，保留了本地锚点目录。',
  'dirModal.missingAnchor': '挂载成功，但未返回本地锚点路径。',
  'dirModal.root': '根目录',
  'api.storageControl': '缓存目录路径包含非法控制字符。',
  'api.storageDiskRoot': '请选择磁盘根目录下的子目录。',
  'api.storageHomeRoot': '请选择用户主目录下的子目录。',
  'api.activeTurnsMigrate': '当前有外部 Agent 任务正在运行，请待其结束后再迁移本地缓存目录。',
  'api.invalidResponse': '接口返回了无效响应（HTTP {status}）。',
  'api.requestFailed': '请求失败（HTTP {status}）。',
  'btw.promotedTitle': '独立旁问会话',
  'btw.emptyAnswer': '暂无可回传的旁问结论',
  'btw.inserted': '已填入原对话输入框',
  'btw.copiedAnswer': '已复制结论，可粘贴到原对话',
  'btw.sentBack': '已直接发回原对话',
  'btw.forkUnavailable': '当前 DSH 版本不支持创建独立会话',
  'btw.promoted': '已打开独立会话',
  'tool.cat.command': '运行命令',
  'tool.cat.read': '读取文件',
  'tool.cat.image': '读取图片',
  'tool.cat.edit': '编辑文件',
  'tool.cat.write': '写入文件',
  'tool.cat.search': '搜索',
  'tool.cat.glob': '查找文件',
  'tool.cat.web': '网页查询',
  'tool.cat.mcp': 'MCP 工具',
  'tool.cat.subagent': '子对话',
  'tool.cat.spawn': '创建子对话',
  'tool.cat.wait': '等待子对话',
  'tool.cat.message': '向子对话发消息',
  'tool.cat.targets': '查询可用目标',
  'tool.cat.children': '查询子对话',
  'tool.cat.schedule': '定时任务',
  'tool.cat.job': '后台任务',
  'tool.cat.ask': '向用户提问',
  'tool.exit': '退出码 {code}',
  'terminal.commandLine': '命令第 {line} 行',
  'terminal.signal': '信号 {signal}',
  'terminal.noExitCode': '无退出码',
  'terminal.noOutput': '无输出',
  'changes.title': '已编辑 {count} 个文件',
  'changes.singleTitle': '已编辑 {name}',
  'changes.added': '+{count}',
  'changes.deleted': '-{count}',
  'changes.preview': '在侧边栏预览',
  'changes.openReview': '在侧边栏查看本轮改动',
  'changes.viewDiff': '查看 {name} 的改动',
  'changes.all': '全部 {count} 个文件',
  'changes.expandAria': '展开全部 {count} 个改动文件',
  'changes.collapse': '收起',
  'changes.collapseAria': '收起改动文件列表',
  'review.title': '第 {turn} 轮改动',
  'review.selectFile': '选择要查看的文件',
  'review.split': '切换为左右对比',
  'review.unified': '切换为单栏对比',
  'review.splitAria': '左右对比',
  'review.wrap': '开启自动换行',
  'review.nowrap': '关闭自动换行',
  'review.wrapAria': '自动换行',
  'review.openFile': '在侧边栏打开整个文件',
  'review.openFileAria': '在侧边栏打开 {name}',
  'diff.missing': '这轮改动的内容已不可用',
  'diff.created': '本轮新建的文件',
  'diff.deleted': '本轮删除的文件',
  'diff.unchanged': '两侧内容相同',
  'diff.truncated': '仅显示部分改动。',
  'diff.truncatedCount': '只显示前 {count} 行',
  'code.label': '代码',
  'code.wrap': '自动换行',
  'code.unwrap': '取消自动换行',
  'code.collapseAria': '收起代码行',
  'code.expand': '展开 {hidden} 行',
  'code.expandAria': '展开隐藏的 {hidden} 行代码',
  'code.window': '显示 {shown} 行，共 {total} 行',
  'preview.title': '文件预览',
  'preview.copyPath': '复制路径',
  'preview.retry': '重试',
  'preview.loading': '正在读取文件…',
  'preview.binary': '二进制文件无法预览。',
  'preview.truncated': '仅显示文件开头的内容。',
  'preview.empty': '文件为空。',
  'preview.lineUnavailable': '预览中没有第 {line} 行。',
  'preview.error.origin': '远程文件请求来自未经信任的来源。',
  'preview.error.request': '文件路径或行号无效。',
  'preview.error.workspace': '当前会话的工作区不可用。',
  'preview.error.outside': '文件位于工作区之外。',
  'preview.error.missing': '找不到可预览的文件。',
  'preview.error.read': '无法读取文件。',
  'tool.action.spawn': '启动子代理',
  'tool.action.wait': '等待子代理完成',
  'tool.action.message': '向子代理发消息',
  'tool.action.targets': '查询可用目标',
  'tool.action.children': '查询运行中子代理',
  'tool.action.scheduleManage': '管理定时任务',
  'tool.action.scheduleCreate': '创建定时任务',
  'tool.action.scheduleList': '查询定时任务',
  'tool.action.scheduleUpdate': '更新定时任务',
  'tool.action.schedulePause': '暂停定时任务',
  'tool.action.scheduleResume': '恢复定时任务',
  'tool.action.scheduleDelete': '删除定时任务',
  'tool.action.scheduleRun': '立即触发定时任务',
  'tool.action.jobManage': '管理后台任务',
  'tool.action.jobStart': '启动后台监控',
  'tool.action.jobList': '查询后台任务',
  'tool.action.jobOutput': '读取后台输出',
  'tool.action.jobStop': '停止后台任务',
  'quota.group.codex': 'Codex',
  'quota.group.gemini': 'Gemini',
  'quota.group.thirdParty': 'Claude / GPT',
  'quota.window.5h': '5 小时',
  'quota.window.weekly': '周限额',
  'quota.window.custom': '限额',
  'quota.remaining': '剩余 {percent}%',
  'quota.usedTooltip': '已用 {used}% · 剩余 {remaining}%',
  'quota.resetIn': '{time}后重置',
  'quota.resetSoon': '即将重置',
  'quota.resetAtTooltip': '重置时间：{time}',
  'quota.resetCredits': '{count} 次重置',
  'quota.resetCreditsTitle': '账号有 {count} 次可用额度重置',
  'quota.creditsUnlimited': '无限额度',
  'quota.creditsBalance': '余额 {balance}',
  'quota.refresh': '刷新额度',
  'quota.loading': '正在读取额度…',
  'quota.unavailable': '暂无额度信息',
  'quota.failed': '读取额度失败',
  'quota.stale': '缓存',
  'quota.durationDaysHours': '{days}天{hours}小时',
  'quota.durationDays': '{days}天',
  'quota.durationHoursMins': '{hours}小时{mins}分',
  'quota.durationHours': '{hours}小时',
  'quota.durationMins': '{mins}分钟',
  'quota.durationLessMin': '不到 1 分钟',
};

const EN_DICT = {
  'nav.title': 'External Agents',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.refresh': 'Refresh',
  'common.save': 'Save',
  'common.saving': 'Saving…',
  'common.create': 'Create',
  'common.select': 'Select',
  'common.open': 'Open',
  'common.opening': 'Opening…',
  'common.home': 'Home',
  'common.parentDir': 'Up',
  'common.goUp': 'Go to parent directory',
  'common.jump': 'Go',
  'common.editPath': 'Edit path',
  'common.browse': 'Browse',
  'common.loading': 'Loading…',
  'common.local': 'Local',
  'common.thisPc': 'This PC',
  'common.systemPicker': 'System picker',
  'common.systemPickerTitle': 'Choose directory with OS native dialog',
  'common.showHidden': 'Show hidden folders',
  'common.hiddenDirs': 'Hidden',
  'common.newFolder': 'New folder',
  'common.newFolderPlaceholder': 'New folder name',

  // Tool rows
  'tool.defaultLabel': 'Tool call',
  'tool.sectionCommand': 'Command',
  'tool.sectionInput': 'Input',
  'tool.sectionOutput': 'Output',
  'tool.sectionError': 'Error',
  'tool.statusRunning': 'Running',
  'tool.statusFailed': 'Failed',
  'tool.statusCompleted': 'Completed',
  'tool.openSubagent': 'Open child conversation',
  'tool.subagent.name': 'Child conversation',
  'tool.subagent.model': 'Target and model',
  'tool.subagent.status': 'Status',
  'tool.subagent.delivery': 'Result delivery',
  'tool.subagent.delivery.parent': 'Return to parent',
  'tool.subagent.delivery.caller': 'Return to caller',
  'tool.subagent.autoNotify': 'Notify automatically on completion',
  'tool.subagent.noAutoNotify': 'No automatic notification on completion',
  'tool.search.paths': 'Paths shown: {shown}',
  'tool.search.pathsTruncated': 'Showing {shown} of {total} paths',
  'tool.search.matches': 'Matches: {shown} · Files: {files}',
  'tool.search.matchesTruncated': 'Showing {shown} of {total} matches · Files: {files}',
  'tool.search.noResults': 'No results',
  'tool.search.collapse': 'Collapse results',
  'tool.search.expand': 'Show {hidden} more rows',
  'tool.web.sourcesTruncated': 'Source list truncated',
  'tool.web.http': 'HTTP',
  'tool.web.contentTruncated': 'Page content truncated',
  'tool.web.footnotes': 'Footnotes',

  // BTW native action dock
  'btw.branchBadge': 'Side conversation',
  'btw.branchHint': 'Insert the answer, send it back, or open a standalone conversation',
  'btw.insertToMain': 'Insert into main',
  'btw.insertToMainTitle': 'Insert the side conversation answer into the original draft',
  'btw.sendToMain': 'Send to main',
  'btw.sendToMainTitle': 'Send the side conversation answer to the original thread',
  'btw.promote': 'Promote to standalone',
  'btw.promoteTitle': 'Create a new standalone session with this context',
  'btw.working': 'Working…',

  // Directory modal
  'dirModal.title': 'Select Workspace Directory',
  'dirModal.addSsh': 'Add SSH Host',
  'dirModal.localPathPlaceholder': 'Enter local absolute path, e.g. D:\\workspace',
  'dirModal.remotePathPlaceholder': 'Enter remote path, e.g. /home/user/project',
  'dirModal.loadingLocal': 'Reading local directory…',
  'dirModal.loadingRemote': 'Reading {host} directory over SSH…',
  'dirModal.emptyLocal': 'No subfolders here. Click "Open" below to add this folder.',
  'dirModal.emptyRemote': 'No subfolders here. Click "Mount & Open" below to mount this path.',
  'dirModal.mountAndOpen': 'Mount & Open',
  'dirModal.mounting': 'Mounting…',
  'dirModal.workspaceName': 'Workspace name',

  // Remote browser defaults
  'remoteBrowser.empty': 'No subfolders in this remote directory.',
  'remoteBrowser.loading': 'Reading remote directory over SSH…',

  // Host workspace mounts
  'mounts.count': 'Workspaces ({count})',
  'mounts.addBtn': '+ Mount',
  'mounts.displayName': 'Workspace name (optional)',
  'mounts.pathPlaceholder': 'Remote absolute path (e.g. /home/user/project or ~/work)',
  'mounts.submitBtn': 'Mount workspace',
  'mounts.notInSidebar': 'Not in sidebar',
  'mounts.anchorMissing': 'Anchor missing',
  'mounts.reattach': 'Reattach',
  'mounts.reattaching': 'Reattaching…',
  'mounts.remove': 'Unmount',
  'mounts.confirmRemove': 'Confirm unmount',
  'mounts.localAnchorLabel': 'Local anchor: ',

  // Settings header & major headings
  'settings.restartDsh': 'Restart DSH',
  'settings.confirmRestart': 'Confirm restart',
  'settings.restarting': 'Restarting…',
  'settings.sectionEngines': 'Engines and models',
  'settings.sectionHosts': 'Hosts',
  'settings.addSshHost': '+ Add SSH Host',

  'host.sshConfig': 'Choose from ~/.ssh/config',
  'host.rescan': 'Rescan',
  'host.filter': 'Filter hosts',
  'host.filterPlaceholder': 'Search by alias or IP',
  'host.remoteProxy': 'Remote HTTP proxy (optional)',
  'host.proxyPlaceholder': 'Optional, e.g. http://127.0.0.1:1080',
  'host.missingSshConfig': 'No ~/.ssh/config found. Enter an SSH address below.',
  'host.noMatches': 'No matching SSH hosts.',
  'host.added': 'Added',
  'host.adding': 'Adding…',
  'host.add': 'Add',
  'host.manual': '▸ Enter SSH address',
  'host.hideManual': '▾ Hide manual entry',
  'host.hideGit': 'Hide Git hosts',
  'host.target': 'SSH address (user@host or alias)',
  'host.targetPlaceholder': 'e.g. ubuntu@10.0.0.12',
  'host.optionalName': 'Display name (optional)',
  'host.useTargetName': 'Defaults to the SSH address',
  'host.agCli': 'Antigravity CLI path (optional)',
  'host.autoDetect': 'Auto-detect if blank',
  'host.remoteLoginDir': 'Remote sign-in folder (optional)',
  'host.useSeparateDir': 'Leave blank to use a separate sign-in folder',
  'host.addAndProbe': 'Add and test',
  'host.name': 'Display name',
  'host.namePlaceholder': 'Host display name',
  'host.osIcon': 'System icon',
  'host.detect': 'Auto-detect',
  'host.proxy': 'HTTP proxy (optional)',
  'host.cxCli': 'Codex CLI path (optional)',
  'host.noProxy': 'NO_PROXY (optional)',
  'host.agLoginDir': 'Antigravity sign-in folder (optional)',
  'host.cxLoginDir': 'Codex sign-in folder (optional)',
  'host.useLocalRoot': 'Defaults to the local cache root',
  'host.env': 'Extra environment variables (one KEY=VALUE per line)',
  'host.jumpHost': 'Jump host {host}',
  'host.showGit': 'Show Git hosts ({count})',
  'host.edit': 'Host settings · {host}',
  'host.settings': 'Host settings',
  'host.remove': 'Remove',
  'host.confirmRemove': 'Confirm removal',
  'host.removed': 'Host and its workspace mounts removed',
  'host.legacyStorage': 'Legacy shared folder',
  'host.upgradeStorage': 'Upgrade sign-in storage',
  'host.upgradeHint': 'Copy existing sign-in data to a separate folder and keep the original.',
  'host.upgraded': 'Sign-in storage upgraded',
  'host.localAgCli': 'Antigravity CLI path (optional)',
  'host.probe': 'Test',
  'host.probing': 'Testing…',
  'host.probeOk': 'Test passed',
  'host.probeFailed': 'Test failed',
  'host.cliNotFound': 'CLI not detected locally',
  'common.copy': 'Copy',
  'common.copied': 'Copied',
  'common.copyFailed': 'Could not copy to clipboard',
  'common.expand': 'Expand',
  'common.collapse': 'Collapse',
  'auth.loggedIn': 'Signed in',
  'auth.loggedOut': 'Signed out',
  'auth.logoutDone': 'Signed out',
  'auth.logoutWarning': 'Signed out · {detail}',
  'auth.pending': 'Awaiting authorization',
  'auth.manage': 'Manage sign-in',
  'auth.login': 'Sign in',
  'auth.relogin': 'Sign in again',
  'auth.logout': 'Sign out',
  'auth.confirmLogout': 'Confirm sign-out',
  'auth.browserOauth': 'Browser OAuth',
  'auth.deviceCode': 'Device code',
  'auth.copyCode': 'Copy code',
  'auth.copyLink': 'Copy link',
  'auth.securitySettings': 'ChatGPT security settings',
  'auth.openPage': 'Open authorization page',
  'auth.openAndSignIn': '1. Open the authorization page and sign in.',
  'auth.deviceSteps': 'Enable device code sign-in in ChatGPT security settings, then enter the code on the authorization page.',
  'auth.pasteCallback': '2. Paste the full callback URL after the redirect.',
  'auth.pasteCode': '2. Paste the callback URL or authorization code.',
  'auth.autoCallback': '2. Sign-in completes automatically. If using another device, paste the full callback URL.',
  'auth.callbackUrl': 'Callback URL',
  'auth.callbackOrCode': 'Callback URL or authorization code',
  'auth.submit': 'Finish sign-in',
  'auth.codexCompleted': 'Codex signed in on {host}',
  'settings.defaultModel': 'Default model for {engine}',
  'settings.effort': 'Reasoning effort for {engine}',
  'settings.modelCount': 'Models {visible}/{total}',
  'settings.keepModel': 'Keep at least one model visible',
  'settings.showAllModels': 'Show all',
  'settings.saved': 'Saved',
  'settings.savedDeferred': 'Saved — applies after active tasks finish',
  'settings.native': 'Cross-engine child conversations',
  'settings.nativeHint': 'Let engines create and manage cross-engine child conversations.',
  'settings.nativeUnavailable': 'Native child conversations are unavailable in this profile.',
  'settings.automation': 'Automation',
  'settings.automationHint': 'Let engines manage schedules and background jobs.',
  'settings.pluginTools': 'Plugin tool bridge',
  'settings.pluginToolsHint': 'Bridge selected DSH custom plugin tools to external engines via MCP; syncs automatically when plugins are enabled or disabled.',
  'settings.pluginToolsUnavailable': 'DSH tool registry service is unavailable in this profile.',
  'settings.pluginToolsSummary': 'Plugins {selected}/{total}',
  'settings.pluginToolsSummaryWithTools': 'Plugins {selected}/{total} · {tools} tools',
  'settings.pluginToolsEmpty': 'No bridgeable DSH custom plugin tools detected.',
  'settings.pluginToolsSelectHint': 'Select plugins below to bridge their tools.',
  'settings.pluginToolsSelectAll': 'Select all',
  'settings.pluginToolsClear': 'Clear',
  'settings.pluginToolsInactive': '{name} (disabled)',
  'settings.pluginToolsInactiveHint': 'This plugin is currently disabled in DSH; re-enabling it syncs automatically, or click to deselect.',
  'settings.refreshFailed': 'Refresh failed: {detail}',
  'settings.noSshHosts': 'No SSH hosts yet.',
  'settings.advanced': 'Advanced settings',
  'settings.storage': 'Local cache and sign-in root',
  'settings.restoreDefault': 'Restore default',
  'settings.copyStorage': 'Copy sign-in data and cache to the new folder and keep the original',
  'settings.cliPaths': 'Default CLI paths',
  'settings.sidebarEntry': 'Show shortcut in the left sidebar',
  'settings.maintenance': 'Diagnostics and maintenance',
  'settings.version': 'Version {version}',
  'settings.dataDir': 'Data directory',
  'settings.reclaim': 'Release idle processes',
  'settings.reclaimed': 'Idle process cleanup completed',
  'settings.restartWarning': 'The connection will briefly drop during restart.',
  'settings.restartActive': 'Restarting will interrupt {count} active turns.',
  'settings.restartSending': 'Requesting restart…',
  'settings.restartWaiting': 'Waiting for DSH to restart…',
  'settings.restartTimeout': 'Timed out waiting for DSH. Refresh the page manually.',
  'settings.restartUnavailable.tty': 'In-app restart is unavailable in an interactive terminal; restart DSH from the terminal.',
  'settings.restartUnavailable.electron': 'In-app restart is unavailable in the desktop app; quit and reopen the app.',
  'settings.restartUnavailable.systemd': 'Managed by systemd; restart DSH with systemctl restart.',
  'settings.restartUnavailable.container': 'Running in a container; restart DSH via your container manager.',
  'settings.restartUnavailable.supervisor': 'Managed by a process supervisor; restart DSH through your supervisor.',
  'settings.restartUnavailable.debugger': 'In-app restart is disabled while a debugger is attached.',
  'settings.restartUnavailable.missing_entrypoint': 'Could not locate the DSH startup entrypoint; restart manually.',
  'effort.minimal': 'Minimal',
  'effort.low': 'Low',
  'effort.medium': 'Medium',
  'effort.high': 'High',
  'effort.xhigh': 'Extra high',
  'effort.max': 'Maximum',
  'effort.ultra': 'Ultra',
  'mounts.remotePath': 'Remote directory',
  'mounts.added': 'Workspace mounted',
  'mounts.reattached': 'Workspace reattached',
  'mounts.removed': 'Workspace unmounted',
  'mounts.anchorKept': 'Workspace unmounted. The local anchor directory was kept.',
  'dirModal.missingAnchor': 'The workspace mounted without a local anchor path.',
  'dirModal.root': 'Root',
  'api.storageControl': 'The cache path contains invalid control characters.',
  'api.storageDiskRoot': 'Choose a subfolder of the drive root.',
  'api.storageHomeRoot': 'Choose a subfolder of the home directory.',
  'api.activeTurnsMigrate': 'Wait for active external agent tasks to finish before migrating the local cache directory.',
  'api.invalidResponse': 'The API returned an invalid response (HTTP {status}).',
  'api.requestFailed': 'Request failed (HTTP {status}).',
  'btw.promotedTitle': 'Standalone side conversation',
  'btw.emptyAnswer': 'No side conversation answer to send back yet',
  'btw.inserted': 'Inserted into the original conversation draft',
  'btw.copiedAnswer': 'Answer copied. Paste it into the original conversation.',
  'btw.sentBack': 'Sent to the original conversation',
  'btw.forkUnavailable': 'This DSH version does not support creating a standalone session',
  'btw.promoted': 'Standalone session opened',
  'tool.cat.command': 'Run command',
  'tool.cat.read': 'Read file',
  'tool.cat.image': 'Read image',
  'tool.cat.edit': 'Edit file',
  'tool.cat.write': 'Write file',
  'tool.cat.search': 'Search',
  'tool.cat.glob': 'Find files',
  'tool.cat.web': 'Web lookup',
  'tool.cat.mcp': 'MCP tool',
  'tool.cat.subagent': 'Child conversation',
  'tool.cat.spawn': 'Start child conversation',
  'tool.cat.wait': 'Wait for child conversation',
  'tool.cat.message': 'Message child conversation',
  'tool.cat.targets': 'List available targets',
  'tool.cat.children': 'List child conversations',
  'tool.cat.schedule': 'Schedule',
  'tool.cat.job': 'Background job',
  'tool.cat.ask': 'Ask user',
  'tool.exit': 'Exit {code}',
  'terminal.commandLine': 'Command line {line}',
  'terminal.signal': 'Signal {signal}',
  'terminal.noExitCode': 'No exit code',
  'terminal.noOutput': 'No output',
  'changes.title': 'Edited {count} files',
  'changes.singleTitle': 'Edited {name}',
  'changes.added': '+{count}',
  'changes.deleted': '-{count}',
  'changes.preview': 'Preview in sidebar',
  'changes.openReview': 'Review this turn\'s changes in the sidebar',
  'changes.viewDiff': 'View changes to {name}',
  'changes.all': 'All {count} files',
  'changes.expandAria': 'Show all {count} changed files',
  'changes.collapse': 'Collapse',
  'changes.collapseAria': 'Collapse changed files',
  'review.title': 'Review · turn {turn}',
  'review.selectFile': 'Choose the file to review',
  'review.split': 'Switch to split view',
  'review.unified': 'Switch to unified view',
  'review.splitAria': 'Split view',
  'review.wrap': 'Enable line wrap',
  'review.nowrap': 'Disable line wrap',
  'review.wrapAria': 'Line wrap',
  'review.openFile': 'Open the whole file in the sidebar',
  'review.openFileAria': 'Open {name} in sidebar',
  'diff.missing': 'The contents of this turn\'s changes are no longer available',
  'diff.created': 'Created in this turn',
  'diff.deleted': 'Deleted in this turn',
  'diff.unchanged': 'Both sides hold the same lines',
  'diff.truncated': 'Showing part of the diff.',
  'diff.truncatedCount': 'Showing the first {count} lines',
  'code.label': 'Code',
  'code.wrap': 'Wrap lines',
  'code.unwrap': 'Unwrap lines',
  'code.collapseAria': 'Collapse code lines',
  'code.expand': 'Show {hidden} more lines',
  'code.expandAria': 'Show {hidden} hidden code lines',
  'code.window': 'Showing {shown} of {total} lines',
  'preview.title': 'File preview',
  'preview.copyPath': 'Copy path',
  'preview.retry': 'Retry',
  'preview.loading': 'Reading file...',
  'preview.binary': 'Binary file preview is unavailable.',
  'preview.truncated': 'Showing the beginning of the file.',
  'preview.empty': 'This file is empty.',
  'preview.lineUnavailable': 'Line {line} is outside this preview.',
  'preview.error.origin': 'The remote file request came from an untrusted origin.',
  'preview.error.request': 'The file path or line number is invalid.',
  'preview.error.workspace': 'This session has no available workspace.',
  'preview.error.outside': 'This file is outside the workspace.',
  'preview.error.missing': 'No previewable file was found.',
  'preview.error.read': 'Could not read the file.',
  'tool.action.spawn': 'Start child conversation',
  'tool.action.wait': 'Wait for child conversation',
  'tool.action.message': 'Message child conversation',
  'tool.action.targets': 'List available targets',
  'tool.action.children': 'List running child conversations',
  'tool.action.scheduleManage': 'Manage schedules',
  'tool.action.scheduleCreate': 'Create schedule',
  'tool.action.scheduleList': 'List schedules',
  'tool.action.scheduleUpdate': 'Update schedule',
  'tool.action.schedulePause': 'Pause schedule',
  'tool.action.scheduleResume': 'Resume schedule',
  'tool.action.scheduleDelete': 'Delete schedule',
  'tool.action.scheduleRun': 'Run schedule now',
  'tool.action.jobManage': 'Manage background jobs',
  'tool.action.jobStart': 'Start background job',
  'tool.action.jobList': 'List background jobs',
  'tool.action.jobOutput': 'Read job output',
  'tool.action.jobStop': 'Stop background job',
  'quota.group.codex': 'Codex',
  'quota.group.gemini': 'Gemini',
  'quota.group.thirdParty': 'Claude / GPT',
  'quota.window.5h': '5h',
  'quota.window.weekly': 'Weekly',
  'quota.window.custom': 'Limit',
  'quota.remaining': '{percent}% left',
  'quota.usedTooltip': '{used}% used · {remaining}% left',
  'quota.resetIn': 'Resets in {time}',
  'quota.resetSoon': 'Resets soon',
  'quota.resetAtTooltip': 'Resets at {time}',
  'quota.resetCredits': '{count} resets',
  'quota.resetCreditsTitle': '{count} rate-limit reset credit(s) available',
  'quota.creditsUnlimited': 'Unlimited',
  'quota.creditsBalance': 'Credits {balance}',
  'quota.refresh': 'Refresh quota',
  'quota.loading': 'Loading quota...',
  'quota.unavailable': 'Quota unavailable',
  'quota.failed': 'Failed to load quota',
  'quota.stale': 'Stale',
  'quota.durationDaysHours': '{days}d {hours}h',
  'quota.durationDays': '{days}d',
  'quota.durationHoursMins': '{hours}h {mins}m',
  'quota.durationHours': '{hours}h',
  'quota.durationMins': '{mins}m',
  'quota.durationLessMin': '<1m',
};

let localeRuntime = null;
let boundTranslator = null;
let localRevision = 0;
const localListeners = new Set();

function notifyListeners() {
  localRevision += 1;
  for (const fn of [...localListeners]) {
    try { fn(); } catch {}
  }
}

function interpolate(template, params) {
  let out = String(template || '');
  if (!params || typeof params !== 'object') return out;
  for (const [k, v] of Object.entries(params)) {
    out = out.split(`{${k}}`).join(String(v ?? ''));
  }
  return out;
}

function detectBrowserLocale() {
  try {
    const lang = String(
      (typeof navigator !== 'undefined' && (navigator.language || navigator.languages?.[0])) || 'en'
    ).toLowerCase();
    return lang.startsWith('zh') ? 'zh' : 'en';
  } catch {
    return 'en';
  }
}

function getActiveLocale() {
  if (!localeRuntime) return detectBrowserLocale();
  try {
    const snap = localeRuntime.getSnapshot?.() ?? localeRuntime.getLocale?.();
    const active = typeof snap === 'string' ? snap : snap?.active;
    return typeof active === 'string' && active.trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch {
    return 'en';
  }
}

/**
 * Bind to DSH's native `ctx.locale` service (registering bilingual `zh`/`en`
 * dictionaries into namespace `dsh-agent-bridge`). Returns an idempotent disposer.
 */
function attachLocaleService(service) {
  if (!service || typeof service !== 'object') return () => {};
  const disposers = [];
  if (typeof service.register === 'function') {
    try {
      const dZh = service.register(I18N_NAMESPACE, 'zh', ZH_DICT);
      if (typeof dZh === 'function') disposers.push(dZh);
    } catch {}
    try {
      const dEn = service.register(I18N_NAMESPACE, 'en', EN_DICT);
      if (typeof dEn === 'function') disposers.push(dEn);
    } catch {}
  }
  localeRuntime = service;
  try {
    boundTranslator = service.bind?.(I18N_NAMESPACE) || null;
  } catch {
    boundTranslator = null;
  }
  if (typeof service.subscribe === 'function') {
    try {
      const unsub = service.subscribe(() => notifyListeners());
      if (typeof unsub === 'function') disposers.push(unsub);
    } catch {}
  }
  notifyListeners();

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    for (const fn of disposers) {
      try { fn(); } catch {}
    }
    if (localeRuntime === service) {
      localeRuntime = null;
      boundTranslator = null;
      notifyListeners();
    }
  };
}

function t(key, params) {
  if (typeof boundTranslator === 'function') {
    try {
      const resolved = boundTranslator(key, params);
      if (typeof resolved === 'string' && resolved && resolved !== key) {
        return resolved;
      }
    } catch {}
  }
  const active = getActiveLocale();
  const dict = active.startsWith('zh') ? ZH_DICT : EN_DICT;
  const tpl = Object.prototype.hasOwnProperty.call(dict, key)
    ? dict[key]
    : (Object.prototype.hasOwnProperty.call(EN_DICT, key) ? EN_DICT[key] : key);
  return interpolate(tpl, params);
}

// Earlier JSONL entries stored these built-in labels as display text.
const builtinDefaultToolLabels = new Set([
  ZH_DICT['tool.defaultLabel'], EN_DICT['tool.defaultLabel'],
  '定时任务', '后台监控', '子代理', '运行命令', '读取图片', '读取', '编辑', '写入',
  '搜索文件内容', '查找文件', '网页搜索', '网页获取', '向用户提问', 'MCP 工具',
]);

function isBuiltinDefaultToolLabel(label) {
  return builtinDefaultToolLabels.has(label);
}

// Earlier JSONL entries stored these native action descriptions as display text.
const legacyToolActions = new Map(Object.entries(ZH_DICT)
  .filter(([key]) => key.startsWith('tool.action.'))
  .map(([key, value]) => [value, key]));

function translateLegacyToolTarget(target) {
  const separator = target.indexOf(' · ');
  const head = separator < 0 ? target : target.slice(0, separator);
  const key = legacyToolActions.get(head);
  return key ? t(key) + (separator < 0 ? '' : target.slice(separator)) : target;
}

function localizedError(key, params) {
  return Object.assign(new Error(t(key, params)), { key, params });
}

function translateMessage(message) {
  if (message?.key) return t(message.key, message.params);
  return message?.message || String(message ?? '');
}

function useBridgeI18n() {
  const [, setTick] = useState(localRevision);
  useEffect(() => {
    const onChange = () => setTick((n) => n + 1);
    localListeners.add(onChange);
    return () => {
      localListeners.delete(onChange);
    };
  }, []);
  const locale = getActiveLocale();
  return { t, locale, isZh: locale.startsWith('zh') };
}

module.exports = {
  I18N_NAMESPACE,
  ZH_DICT,
  EN_DICT,
  attachLocaleService,
  getActiveLocale,
  t,
  localizedError,
  translateMessage,
  isBuiltinDefaultToolLabel,
  translateLegacyToolTarget,
  useBridgeI18n,
};
