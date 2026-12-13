# Docker 部署

仓库自带镜像构建流水线（[.github/workflows/docker.yml](../.github/workflows/docker.yml)）：**只有打 `v*` 标签时**才会构建（推 `main`、开 PR 都不触发），GitHub Actions 构建 `linux/amd64` 与 `linux/arm64` 镜像并推送到 GitHub Container Registry。宿主机**不需要安装 Node.js，也不需要执行 `npm ci`**。

## 镜像与标签

镜像地址与本仓库同名（GHCR 要求全小写）：`ghcr.io/iinukami/whalelife`。

| 标签 | 构建来源 | 用法 |
| --- | --- | --- |
| `x.y.z`、`x.y` | 正式 `v*` 标签（如 `v0.1.16`） | 固定版本，生产环境建议锁定到具体版本 |
| `latest` | 最近的正式 `v*` 标签 | 跟随最新正式版 |
| `sha-xxxxxxx` | 每次 tag 构建 | 精确定位到某次提交 |
| `x.y.z-beta.1` | `v*` 预发布标签（版本号带 `-`） | 只产出这个精确版本号，不动 `latest`、不动 `x.y` |

> 推 `main` 不构建，因此也没有跟随主干的 `edge` 标签。`x.y.z` / `x.y` / `latest` 只在**正式** `v*` 标签上出现；预发布标签只产出它自己的精确版本号。所以合并后到第一个正式标签发布之前 `:latest` 还不存在，`docker-compose.yml` 的默认标签要等那之后才可拉取。

GHCR 的包默认是私有的：要么在仓库的 **Packages** 里把该包设为 public，要么先登录再拉取：

```bash
echo <PAT> | docker login ghcr.io -u <你的 GitHub 用户名> --password-stdin
```

PAT 只需 `read:packages` 权限；拉取公开包不需要登录。

## 快速开始

```bash
docker compose up -d     # 使用仓库根目录的 docker-compose.yml
docker compose logs -f   # 首次启动会打印一次控制台访问密码
```

1. 浏览器打开 `http://<宿主机地址>:9270`。
2. 用日志里那一行「控制台访问密码（首次生成，只显示这一次）」登录；错过了可以看数据卷里的 `config/config.json` 的 `web.password`，或用 `docker compose logs whalelife | grep 访问密码`。
3. 在「模型服务」添加模型、在「使用配置」选择模型与人格，然后打开「对话」。

容器首次启动会按 `config.example.json` 生成 `config/config.json`，并自动设置 `web.host=0.0.0.0`、`web.lan_enabled=true`、`web.open_browser_on_start=false`。**已经存在的 `config.json` 不会被重写**，脚本只按环境变量补 `web.host` / `web.port` / `web.password` 三项。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `WHALELIFE_WEB_HOST` | `0.0.0.0` | 容器内监听地址；设成 `127.0.0.1` 时端口映射无法访问 |
| `WHALELIFE_WEB_PORT` | `9270` | 容器内监听端口；改这里要同步改 `ports` 映射 |
| `WHALELIFE_WEB_PASSWORD` | 首次随机生成 | 控制台访问密码；设置了就以环境变量为准（每次启动写回配置） |
| `WHALELIFE_RUN_AS` | `node` | 设成 `root` 则不降权，容器全程以 root 运行（默认会降到 uid 1000） |

主干要求「监听非回环地址必须同时开启局域网模式并设置访问密码」，否则拒绝启动；初始化脚本会自动补齐这两项，所以默认配置可以直接跑起来。

容器内的系统时区默认为 UTC，只影响日志文件名等容器自身行为；聊天的时区在控制台里配置。想改容器时区可以加环境变量 `TZ: Asia/Shanghai`。

### 模型服务跑在宿主机上

如果模型是宿主机上的 Ollama、LM Studio 等本地服务，容器里的 `127.0.0.1` 指向容器自己。在「模型服务」里填：

- Docker Desktop（Windows/macOS）：`http://host.docker.internal:11434/v1`
- Linux 且用了本仓库的 Compose：先在服务里加 `extra_hosts: ["host.docker.internal:host-gateway"]`，再用上面的地址；也可以直接填宿主机的局域网 IP，例如 `http://192.168.1.10:11434/v1`

记得让本地模型服务监听 `0.0.0.0`，否则容器连不进去。

## 数据卷

只有**一个**挂载：宿主机的 `./data` 对应容器里的 `/app`。

| 容器内路径 | 内容 |
| --- | --- |
| `/app/config` | 模型连接、模型条目、人格索引、控制台设置（含访问密码） |
| `/app/memory` | 人格文件、共享/独立事实、会话与原始经历 |
| `/app/logs` | 运行日志与执行档案 |
| `/app/plugins` | 已安装插件及其 `data/` |
| `/app/backups` | 记忆备份与恢复快照 |
| `/app/.artifacts` | 官方包下载缓存、插件卸载备份、中断恢复记录（见下） |
| `/app/.whalelife-updates` | 本体自更新记录（容器里建议不用，见「升级」） |

**必须是同一个挂载点，不能拆成 `./data/plugins:/app/plugins` 这样的多个挂载。** 主干有两处依赖同一文件系统：

- 安装、更新、卸载插件时，先把包解到 `.artifacts/official-packages/` 暂存目录，再用硬链接（安装）或改名（卸载）落到 `plugins/` 下。跨挂载点硬链接直接 `EXDEV`，卸载的改名同样失败。
- 恢复记忆备份时，先把整个 `memory` 目录改名为同级回滚目录，再把校验通过的新目录改名回来。`/app/memory` 若是独立挂载点，移动挂载点会失败。

程序文件不在这个卷里：`core/`、`market/`、`docker/`、`node_modules/`、`package.json` 由镜像提供，容器启动时按程序指纹同步进 `/app`（首次启动日志里会有一行「同步程序文件到数据卷」）。数据卷里同时有程序和数据，但程序每次启动都跟镜像对齐，换镜像就是升级程序。

`.artifacts` 里有用户可见的东西，别当纯缓存随手删：

- `plugin-uninstall-backups/`：卸载插件时保留的备份，控制台里可以再取回；
- `plugin-uninstall-pending/`、替换日志：卸载或更新中断后的恢复记录，下次启动会据此收尾；
- `official-packages/`：官方包下载缓存，同时是插件安装/更新的事务目录。除了下载产物 `<sha256>.wlpkg.gz`，`updating-<插件路径>/` 里还有 `transaction.json`、`candidate/`、`original/`、`trial/` 等用于回滚和续跑的材料，`update-dependencies-*.json` 记录依赖更新的进度。安装或更新中断时整目录删除会把恢复所需材料一起删掉，**请保留整个目录**，不要按“缓存”清理。

目录不用先建，也不用 `sudo chown`：容器先以 root 起步，把 `./data` **这个挂载根目录本身**连同其下各子目录的属主统一对齐到 uid 1000，再用 `su-exec` 降到 node 重新执行自己，应用进程始终不是 root。宿主机目录是 root 属主也能直接 `docker compose up -d`。

挂载根目录本身也必须可写：全新宿主上 Docker 会把不存在的 `./data` 建成 `root:root 0755`，而「恢复记忆」要先把备份复制到 `./data` 下的 `.whalelife-memory-restore-*`，再与 `memory` 目录同级原子换入。入口脚本会在降权前把根目录也对齐到 uid 1000，所以恢复不需要额外授权。

想让容器全程以 root 运行（不降权），给服务加 `WHALELIFE_RUN_AS: "root"`。这时程序文件仍然会在每次启动时按镜像指纹同步进 `/app`，只是容器里新建的文件归 root；之后要切回默认模式，入口脚本会把程序文件与数据目录的属主重新对齐到 uid 1000。

备份直接打包宿主目录（程序文件也在里面，体积会大一些；只想留数据可以排除 `core`、`market`、`docker`、`node_modules` 和 `package*.json`）：

```bash
tar czf whalelife-data-$(date +%Y%m%d).tgz data/
```

想改用 Docker 命名卷：把 `docker-compose.yml` 里的 `./data:/app` 换成 `whalelife-data:/app`，并在文件末尾补 `volumes:` 下的 `whalelife-data:` 空定义。

## 升级

```bash
docker compose pull
docker compose up -d
```

入口脚本发现程序指纹变了，就把新镜像的程序文件同步进数据卷，`config`、`memory`、`plugins`、`backups`、`.artifacts` 原样保留，插件与记忆都不用重装重配。

从旧布局（五个 `./data/xxx` 子目录分别挂载）升上来：把 `docker-compose.yml` 的 `volumes` 换成一行 `./data:/app`，原来的 `./data/config`、`./data/memory` 等目录结构与新布局完全一致，直接 `docker compose up -d` 即可，数据不用搬迁。

**容器里不要在控制台点「检查更新」升级本体**：容器请用新镜像升级（`latest` 或锁定具体版本标签）。插件更新仍在插件商店里进行，不受影响。

## 网络与反向代理

- 应用只提供明文 HTTP。
- **目前不要用 HTTPS 反向代理对外暴露控制台。** 控制台按 `Origin` 与 `Host` 判断同源，且只接受 `http` 源：浏览器在 HTTPS 页面里发出的请求带 `Origin: https://…`，即使反代保留了原始 `Host`，主干仍会拒绝并返回 403。已验证能登录、能连聊天的方式只有下面两种：
  - 局域网直连 `http://<宿主机 IP>:9270`（初始化脚本已打开 `web.lan_enabled`）；
  - SSH 隧道：`ssh -L 9270:127.0.0.1:9270 <用户>@<宿主机>`，浏览器打开 `http://127.0.0.1:9270`。
- 默认端口 9270；局域网访问需要在宿主机防火墙放行。
- 镜像不内置健康检查，`docker compose ps` 只显示 `Up`（进程在跑）。启动是否正常看 `docker compose logs`，或直接打开控制台确认。

## 从源码构建

```bash
docker build -t whalelife:local .
docker run -d --name whalelife -p 9270:9270 \\
  -v "$PWD/data:/app" whalelife:local
```

`.dockerignore` 已排除 Compose 生成的 `data/`，本地配置、记忆和日志不会进构建上下文。想用 Docker 命名卷就把 `-v "$PWD/data:/app"` 换成 `-v whalelife-data:/app`。

镜像基于 `node:24-alpine`，只安装生产依赖并删除 npm：Node 24 可以直接运行 `core/index.ts`，没有任何编译步骤。
## 常见问题

| 现象 | 处理 |
| --- | --- |
| 一直要求登录或提示密码错误 | 密码在 `config/config.json` 的 `web.password`；改完重启容器 |
| 容器启动后马上退出 | `docker compose logs` 看最后几行；常见原因是数据目录被只读挂载、宿主目录被其他进程占用，或 `config.json` 不是合法 JSON。属主不需要手动改，入口脚本会自己对齐 |
| 端口被占用 | 改 `ports` 左侧的宿主机端口，例如 `"19270:9270"`，容器内仍是 9270 |
| 商店提示平台没有已验证的发行包 | 查看[Linux 安装范围](../market/official-builds.md#linux-安装范围)。官方插件首次安装使用镜像随附清单，旧镜像请按上文升级并保留原数据卷。 |
| 插件下载失败 | 检查容器能否访问 GitHub 和发行附件下载站点。 |
| 想换访问密码 | 设置 `WHALELIFE_WEB_PASSWORD` 后重启容器，或在 `config/config.json` 改 `web.password` |