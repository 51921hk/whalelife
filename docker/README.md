# Docker 部署

镜像由 [.github/workflows/docker.yml](../.github/workflows/docker.yml) 在推 `v*` 标签时构建（推 `main`、开 PR 都不触发），产出 `linux/amd64` 与 `linux/arm64` 并推送到 GitHub Container Registry。宿主机不需要 Node.js，也不需要 `npm ci`。

## 快速开始

两种方式等价，数据都落在宿主机的 `./data`。

**Compose**（仓库根目录的 `docker-compose.yml`）：

```bash
docker compose up -d
docker compose logs -f     # 首次启动会打印一次控制台访问密码
```

**命令行**：

```bash
docker run -d --name whalelife --restart unless-stopped \
  -p 9270:9270 \
  -v "$PWD/data:/app" \
  --security-opt no-new-privileges:true \
  --stop-timeout 30 \
  ghcr.io/iinukami/whalelife:latest
docker logs whalelife      # 首次启动会打印一次控制台访问密码
```

1. 浏览器打开 `http://<宿主机地址>:9270`。
2. 用日志里「控制台访问密码（首次生成，只显示这一次）」那一行登录；错过了用 `docker compose logs whalelife | grep 访问密码`，或看数据卷 `config/config.json` 的 `web.password`。
3. 在「模型服务」添加模型、在「使用配置」选择模型与人格，然后打开「对话」。

首次启动按 `config.example.json` 生成 `config/config.json`，并自动设 `web.host=0.0.0.0`、`web.lan_enabled=true`、`web.open_browser_on_start=false`。**已有 `config.json` 永不重写**，脚本只按环境变量补 `web.host` / `web.port` / `web.password`。

## 镜像与标签

镜像地址 `ghcr.io/iinukami/whalelife`（GHCR 要求全小写）。

| 标签 | 来源 | 说明 |
| --- | --- | --- |
| `x.y.z`、`x.y` | 正式 `v*` 标签 | 固定版本，生产环境建议锁定 |
| `latest` | 最近的正式 `v*` 标签 | 跟随最新正式版 |
| `sha-xxxxxxx` | 每次 tag 构建 | 精确定位到某次提交 |
| `x.y.z-beta.1` | 预发布 `v*` 标签 | 只产出自己的精确版本，不动 `latest` 与 `x.y` |

推 `main` 不构建，所以没有跟随主干的 `edge` 标签；`:latest` 只在第一个正式标签之后才存在。

GHCR 包默认私有。要公开就在仓库 **Packages** 里把该包设为 public；保持私有则先登录，PAT 只需 `read:packages`：

```bash
echo <PAT> | docker login ghcr.io -u <你的 GitHub 用户名> --password-stdin
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `WHALELIFE_WEB_HOST` | `0.0.0.0` | 容器内监听地址；设成 `127.0.0.1` 时端口映射无法访问 |
| `WHALELIFE_WEB_PORT` | `9270` | 容器内监听端口；改这里要同步改 `ports` 映射 |
| `WHALELIFE_WEB_PASSWORD` | 首次随机生成 | 控制台访问密码；设置了就以环境变量为准（每次启动写回配置） |
| `WHALELIFE_RUN_AS` | `node` | 设成 `root` 则不降权，容器全程以 root 运行 |
| `TZ` | 容器默认 UTC | 只影响容器自身日志等；聊天时区在控制台里配置 |

主干要求「监听非回环地址必须同时开启局域网模式并设置访问密码」，否则拒绝启动；初始化脚本会自动补齐，默认配置可以直接跑起来。

### 模型服务跑在宿主机上

容器里的 `127.0.0.1` 指向容器自己。Ollama、LM Studio 等本地服务要监听 `0.0.0.0`，然后在「模型服务」里填：

- Docker Desktop（Windows/macOS）：`http://host.docker.internal:11434/v1`
- Linux：给服务加 `extra_hosts: ["host.docker.internal:host-gateway"]` 后用上面的地址，或直接填宿主机局域网 IP，例如 `http://192.168.1.10:11434/v1`

## 数据卷

只有一个挂载：宿主机 `./data` 对应容器 `/app`。

| 容器内路径 | 内容 |
| --- | --- |
| `/app/config` | 模型连接、模型条目、人格索引、控制台设置（含访问密码） |
| `/app/memory` | 人格文件、共享/独立事实、会话与原始经历 |
| `/app/logs` | 运行日志与执行档案 |
| `/app/plugins` | 已安装插件及其 `data/` |
| `/app/backups` | 记忆备份与恢复快照 |
| `/app/.artifacts` | 官方包缓存，同时是插件安装/卸载的事务目录 |
| `/app/.whalelife-updates` | 本体自更新记录（容器里建议不用，见「升级」） |

**不要拆成 `./data/plugins:/app/plugins` 这样的多个挂载**：装插件时要在 `.artifacts/official-packages/` 与 `plugins/` 之间建硬链接，恢复记忆时要把整个 `memory` 目录改名，跨挂载点都会失败。

程序文件不在卷里：`core/`、`market/`、`docker/`、`node_modules/`、`package.json` 由镜像提供，容器启动时按程序指纹同步进 `/app`（首次启动日志会打印「同步程序文件到数据卷」）。换镜像就是升级程序，数据原样保留。

`.artifacts` 里有用户可见的东西，不要当纯缓存删：`plugin-uninstall-backups/` 是卸载备份（控制台可取回），`plugin-uninstall-pending/` 与替换日志是中断后的恢复记录，`official-packages/` 既是下载缓存也是插件安装/更新的事务目录（含 `transaction.json`、`candidate/`、`original/`、`trial/`、`update-dependencies-*.json`）。**请保留整个目录。**

目录不用先建，也不用 `sudo chown`：容器以 root 起步，把挂载根目录及其子目录、程序文件的属主统一对齐到 uid 1000，再用 `su-exec` 降到 node 重新执行，应用进程始终不是 root。挂载根本身也必须可写，因为记忆恢复要先把备份复制到 `./data` 下再与 `memory` 同级换入。

想全程以 root 运行，给服务加 `WHALELIFE_RUN_AS: "root"`：程序仍会随镜像同步，只是容器里新建的文件归 root；切回默认模式时入口脚本会重新对齐属主。

备份直接打包宿主目录（含程序文件，体积偏大；只要数据可以排除 `core`、`market`、`docker`、`node_modules` 和 `package*.json`）：

```bash
tar czf whalelife-data-$(date +%Y%m%d).tgz data/
```

改用 Docker 命名卷：把 `./data:/app` 换成 `whalelife-data:/app`，并在文件末尾补 `volumes:` 下的 `whalelife-data:` 空定义。

## 升级

```bash
docker compose pull
docker compose up -d
```

入口脚本发现程序指纹变化，就把新镜像的程序文件同步进数据卷，`config`、`memory`、`plugins`、`backups`、`.artifacts` 原样保留，插件与记忆都不用重装重配。

从旧布局（五个 `./data/xxx` 子目录分别挂载）升上来：把 `volumes` 换成一行 `./data:/app` 即可，原有目录结构与新布局一致，数据不用搬迁。

**容器里不要在控制台点「检查更新」升级本体**，请用新镜像升级（`latest` 或锁定具体版本标签）；插件更新仍在插件商店里进行，不受影响。

## 网络与反向代理

- 应用只提供明文 HTTP。**目前不要用 HTTPS 反向代理对外暴露控制台**：控制台按 `Origin` 与 `Host` 判断同源，且只接受 `http` 源，HTTPS 页面发出的请求会返回 403。
- 已验证能登录、能连聊天的方式：局域网直连 `http://<宿主机 IP>:9270`（初始化脚本已打开 `web.lan_enabled`），或 SSH 隧道 `ssh -L 9270:127.0.0.1:9270 <用户>@<宿主机>` 后打开 `http://127.0.0.1:9270`。
- 默认端口 9270；局域网访问需要在宿主机防火墙放行。
- 镜像不内置健康检查，`docker compose ps` 只显示 `Up`；启动是否正常看日志或直接打开控制台。

## 从源码构建

```bash
docker build -t whalelife:local .
docker run -d --name whalelife --restart unless-stopped -p 9270:9270 \
  -v "$PWD/data:/app" --security-opt no-new-privileges:true --stop-timeout 30 \
  whalelife:local
```

`.dockerignore` 已排除 `data/`、本地配置、记忆和日志，它们不会进构建上下文。用命名卷就把 `-v "$PWD/data:/app"` 换成 `-v whalelife-data:/app`。

镜像基于 `node:24-alpine`，只安装生产依赖并删除 npm：Node 24 直接运行 `core/index.ts`，没有编译步骤。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 一直要求登录或提示密码错误 | 密码在 `config/config.json` 的 `web.password`；改完重启容器 |
| 容器启动后马上退出 | `docker compose logs` 看最后几行；常见原因是数据目录被只读挂载、宿主目录被其他进程占用，或 `config.json` 不是合法 JSON |
| 端口被占用 | 改 `ports` 左侧的宿主机端口，例如 `"19270:9270"`，容器内仍是 9270 |
| 商店提示平台没有已验证的发行包 | 查看[Linux 安装范围](../market/official-builds.md#linux-安装范围)。官方插件首次安装使用镜像随附清单，旧镜像请按上文升级并保留原数据卷。 |
| 插件下载失败 | 检查容器能否访问 GitHub 和发行附件下载站点。 |
| 想换访问密码 | 设置 `WHALELIFE_WEB_PASSWORD` 后重启，或在 `config/config.json` 改 `web.password` |
