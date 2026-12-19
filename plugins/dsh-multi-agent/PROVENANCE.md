# 本地维护说明

基于 [gufch3/dsh-multi-agent](https://github.com/gufch3/dsh-multi-agent) 0.1.4（MIT）。本地包名为 `dsh-multi-agent`，保留本地子代理桥接、驱动和设置界面修改。修改 `src/client/modules` 后执行 `npm run build:client`，用 `npm run check:client` 核对生成文件。外部 CLI、SSH 配置和登录凭据不随包分发。
