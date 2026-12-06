# 通过独立控制服务接入 YesPlayMusic

YesPlayMusic-Remote 在播放端运行独立的 Node.js 控制服务，通过本机 MCP 接口读取和控制 YesPlayMusic。这让项目可以在独立仓库中开发和发布，用户继续使用无需修改上游源码的 YesPlayMusic 安装包。

MCP 接口通过回环地址供本机服务访问，MCP Token 由控制服务持有。局域网中的浏览器通过独立开放的 Web 服务访问面板和 API，并在首次访问时输入管理员设置的启用密钥，取得按浏览器保留的授权。控制服务在 Windows 登录后启动，播放器断开时面板继续显示连接状态。

同一个 Node.js 服务提供控制页面、Web API 和浏览器状态推送，因此首版只需配置一个 HTTPS 入口。各浏览器分别获得 Web 授权，控制服务共用一个本机 MCP 会话，重连后重新检查工具和刷新播放状态。

首版支持的 YesPlayMusic 版本、MCP 传输与工具覆盖范围须通过实际安装包验证。
