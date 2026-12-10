# Profile generator

`generate.mjs` 是一个零依赖的 Node 脚本（Node ≥ 20），读取 `profile.config.json` 和 GitHub 公开数据，生成 `assets/` 下的全部 SVG（每张都有 `-dark` / `-light` 两个版本），并刷新根目录 `README.md` 中的自动区块。

| 文件 | 内容 |
| --- | --- |
| `header-*.svg` | 终端头图：`npx vitest run` 打字动画 + 冒泡烧瓶 |
| `stats-*.svg` | neofetch 风格数据面板 + 语言占比 |
| `activity-*.svg` | 近一年贡献热力图（扫描动画、连续天数） |
| `repo-<name>-*.svg` | 精选项目卡片 |
| `footer-*.svg` | 终端页脚 |

## 常见修改

全部改 `profile.config.json`，推送后 Actions 会自动重新生成：

- **精选项目**：`featured` 数组，`repo` 填仓库名，`description` 可选（不填就用仓库自带简介）
- **头图里的测试用例**：`specs`，每条 `{ "it": "...", "ms": 3 }`
- **身份 / 标语**：`role`、`roleZh`、`headline`、`focus`
- **最近 Star 数量**：`starred.count`
- **隐藏某些语言**：`excludeLanguages`，例如 `["HTML", "CSS"]`

README 里 `<!-- FEATURED:START -->` 和 `<!-- STARRED:START -->` 之间的内容由脚本覆盖，请勿手改；其余部分（About、技术栈图标等）直接编辑 `README.md` 即可。

## 本地预览

```bash
GITHUB_TOKEN=$(gh auth token) node scripts/generate.mjs
```

## 自动刷新

`.github/workflows/refresh.yml` 每天 08:00（北京时间）运行一次，也可以在 Actions 页面手动触发。默认使用内置的 `GITHUB_TOKEN`，只读取公开数据，无需额外配置。
