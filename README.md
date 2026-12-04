# 长视频字幕审核 Skill

给 WorkBuddy、Codex、Claude Code 等智能体用的长视频字幕工作流。适合课程、讲座和会议。可以从视频生成带时码的底稿，也可以从已有 SRT 或 TXT 开始。审核按原话做局部修订，输出完整 SRT 和可搜索、编辑、确认及下载的离线 HTML 审核记录。

## 更新到 1.2.0

- 审核页可以保存和恢复续审位置、下载和导入进度、逐条标红待定及筛选待定。
- 选择原片或配套音轨后，可以按条播放对应原声。网页可导出全片 SRT。
- 断句先保留完整词组，再按后一条首词起音调整切点。纯断句会校验连读字词与顺序。

已有安装可重新导入最新版 ZIP。新版延续长片分段审核和局部待核的工作方式，可从既有工作稿续做。

## 安装

### WorkBuddy

1. 下载 [技能 ZIP](./downloads/long-video-subtitle-review.zip)，保存到本机。
2. 在 WorkBuddy 打开「技能」→「添加技能」→「上传技能」，选择下载的 ZIP。
3. 在对话里选择已安装的 `long-video-subtitle-review`（长视频字幕审核），提供视频、SRT 或 TXT，再说明要审校、重新断句还是生成全片字幕。

菜单说明见 [WorkBuddy 官方文档](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)。

### Codex、Claude Code 与其他智能体

解压 ZIP，保留整个 `long-video-subtitle-review/` 文件夹以及子目录。

| 智能体 | 技能安装目录或方式 |
|---|---|
| Codex | 将文件夹放入个人 `~/.agents/skills/`，或项目 `.agents/skills/`。见 [Codex 技能文档](https://learn.chatgpt.com/docs/build-skills)。 |
| Claude Code | 将文件夹放入个人 `~/.claude/skills/`，或项目 `.claude/skills/`。可用 `/long-video-subtitle-review` 调用。见 [Claude Code 技能文档](https://code.claude.com/docs/en/skills)。 |
| 其他智能体 | 按平台的方式导入 ZIP，或安装到平台的技能目录。本包遵循 [Agent Skills 目录规范](https://agentskills.io/specification)。 |

## 怎么用

> 用长视频字幕审核技能，按原话审校这份 SRT。保留语气、否定、数字及术语，对照原视频核查疑点，交付全片 SRT 和可编辑的 HTML 修正记录。

- **已有 SRT**。可直接审校并沿用可验证的时码。导出脚本需要 Python 3.10 或更新版本。
- **只有 TXT**。可先审校文字。需要配套视频或可靠时轴才能生成可导入的 SRT。
- **只有视频**。使用智能体现有的带时码转写能力，或按[转写与导出说明](./long-video-subtitle-review/references/delivery.md)准备 FFprobe、含 `whisper` 滤镜的 FFmpeg 和本地模型。FFprobe 还能辅助验证 SRT 读回。
- **要确认疑点**。用浏览器打开 HTML，编辑、确认、标记待定，并从同一时轴的原片按条复听。处理完优先项后可下载对应视频的完整 SRT。普通字幕每条一行，每行最多 15 个汉字。独立英文发言用英文在上、中文在下的双行。

## 用虚构示例试跑

在仓库根目录执行以下命令，第二条命令会新建 `demo-output` 目录。若系统使用 `python3`，替换命令中的 `python`。

```sh
python long-video-subtitle-review/scripts/deliver.py examples/edits.json --check --summary
python long-video-subtitle-review/scripts/deliver.py examples/edits.json demo-output
```

打开生成的 `字幕修正记录.html`，确认示例中的优先项，再试试标红待定、保存审核位置和下载完整 SRT。

欢迎下载这份技能并导入自己的智能体，用于字幕审核。
