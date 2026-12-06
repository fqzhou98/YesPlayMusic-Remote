# GitHub Issues

项目的问题和需求记录在 `fqzhou98/YesPlayMusic-Remote` 的 GitHub Issues 中。使用 `gh` 操作，发布前运行 `gh repo view --json nameWithOwner` 确认目标仓库。

- 发布需求或创建工单时，运行 `gh issue create --title "<标题>" --body-file <文件>`。
- 读取工单时，运行 `gh issue view <编号> --json number,title,body,labels,comments`。
- 列出待处理工单时，运行 `gh issue list --state open`，按需加上 `--label` 过滤。
- 添加或移除标签时，使用 `gh issue edit <编号> --add-label "<标签>"` 或 `--remove-label "<标签>"`。
- 关闭工单前，先用 `gh issue comment <编号> --body-file <文件>` 说明处理结果，再运行 `gh issue close <编号>`。

## 子任务和阻塞依赖

- 用 `gh issue edit <父工单编号> --add-sub-issue <子工单编号>` 关联子任务。旧版 CLI 可用 `gh api --method POST repos/{owner}/{repo}/issues/<父工单编号>/sub_issues -F sub_issue_id=<子工单数据库ID>`。如果仓库没有子任务功能，在子工单正文开头标注 `Part of #<父工单编号>`。
- 用 `gh issue edit <被阻塞工单编号> --add-blocked-by <阻塞工单编号>` 添加阻塞依赖。旧版 CLI 可用 `gh api --method POST repos/{owner}/{repo}/issues/<被阻塞工单编号>/dependencies/blocked_by -F issue_id=<阻塞工单数据库ID>`。如果仓库没有依赖功能，在正文开头标注 `Blocked by: #<阻塞工单编号>`。
- 用 `gh api repos/{owner}/{repo}/issues/<编号> --jq .id` 获取工单的数据库 ID。用 `gh api repos/{owner}/{repo}/issues/<编号> --jq .issue_dependencies_summary.blocked_by` 查询仍开启的阻塞项数。所有阻塞项关闭后，工单即可开始。

## 分诊范围

**PRs as a request surface: no.**
