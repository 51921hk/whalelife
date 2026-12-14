# WhaleLife

**同一个大脑，连接不同渠道，学会更多本事。**

简体中文 · [English](README.en.md)

WhaleLife 是本地运行的 AI 伙伴框架。你可以在 QQ 和网页里与它聊天，通过插件让它浏览网页、看 B 站或使用电脑，也可以邀它一起玩桌游。主干统一管理它的人格、会话和记忆，让这些入口与能力围绕**同一个它**工作。

[开始使用](#开始使用) · [官方插件](market/README.md#官方插件) · [社区插件](market/README.md#社区插件) · [开发社区游戏](#开发社区游戏) · [使用指南](architecture/USAGE.md) · [交流与参与](#交流与参与)

![WhaleLife：同一个大脑，用人格、会话与记忆连接不同渠道和插件能力](architecture/assets/conversation-continuity.svg)

## 换个地方聊天，还是同一个它

把 QQ 和网页设为使用同一人格、同一会话：你在 QQ 上告诉它“周六想去海边，记得带相机”，回到网页问“周六去哪来着”，它就能接着之前的话题回答。再装上浏览插件，它还可以帮你查目的地的资料，把查到的内容用在这段交流里。

插件是它学会的新本事：增加一个聊天入口、多一种工具，之前的人格和会话可以继续沿用。插件也可以把实际发生的经历记录下来，供之后的交流使用。这里的“同一个大脑”说的是这些能力背后延续的人格与记忆；你仍然可以更换模型，或为不同任务选择合适的模型。

- **交流有延续。** 网页与渠道插件绑定同一会话时，共用这份历史；渠道按配置使用人格。切换人格不会自动新建会话。
- **能力可以生长。** 通过插件商店安装所需能力，在控制台管理配置与启停；主动唤醒和行动由自主性插件提供。
- **记忆可以查看和管理。** 原始记录保留在本机。自动整理为日记默认关闭，需要时按上下文占用比例开启；有效日记替代对应原文进入模型上下文，原文仍可查阅。

跨渠道延续需要安装相应插件并使用**同一会话**。不同会话默认独立；模型可用的上下文受所选模型容量限制。图中内容为示意，具体能力取决于已安装插件及其配置。[记忆机制](architecture/MEMORY.md)

## 开始使用

需要自行配置可用的模型服务。支持云端或本地的 OpenAI 兼容接口，模型与服务需支持所用的对话和工具调用能力；云端 API 费用由服务商收取。

### 新手推荐：让 DSH 帮你安装

1. 从 [DeepSeek 官网](https://www.deepseek.com/download/) 下载并安装 **DeepSeek Harness（DSH）桌面版**。
2. 配置好 DSH 后，新建对话，把下面这段话发给它：

   ```text
   请从 https://github.com/iinukami/whalelife 安装 WhaleLife，只装主干。如果还没运行，请在我能看到的终端窗口里启动。确认本机控制台能访问后，把实际网址发到这段对话里。
   ```

控制台就是平时配置模型和聊天的网页。在桌面上启动 WhaleLife 后，默认浏览器会自动打开控制台。想手动打开，可以在「概览」底部关闭「启动时自动打开控制台」，以后用 DSH 发来的链接进入。

第一次使用时，在「模型服务」添加模型，在「使用配置」选择模型与人格，然后打开「对话」。可以从默认人格「鲸鲸」开始，也可以新建自己的人格。

<details>
<summary>手动安装（Node.js 24 或更新版本）</summary>

### 手动安装

1. 下载本仓库源码，安装 Node.js 24 或更新版本，用 `node --version` 确认版本。
2. 在项目目录打开终端，执行 `npm ci`。
3. 首次安装时创建 `config` 文件夹，将 `config.example.json` 复制为 `config/config.json`。升级已有安装时保留原配置。
4. 执行 `npm start`；Windows 也可双击 `start.bat`。打开 [本地控制台](http://127.0.0.1:9270)。
5. 添加模型、选择人格，开始第一段对话。终端中按 `Ctrl+C` 退出。

首次启动会初始化记忆目录和缺失的默认人格文件。局域网访问、模型设置和日常操作见[使用指南](architecture/USAGE.md)。

</details>

### Docker 部署

也可以用预编译镜像（GitHub Actions 构建，支持 amd64 / arm64），宿主机不用装 Node.js。

> **镜像什么时候可用**：镜像由本仓库的「Docker 镜像」工作流在推 `v*` 标签时构建。
> 还没跑过任何正式标签时，`:latest` 不存在，下面的命令会拉取失败。
> 这种情况下改用**从源码构建**，见 [Docker 部署说明](docker/README.md) 的「从源码构建」一节。

**Compose**：在仓库根目录执行，使用仓库自带的 `docker-compose.yml`。

```bash
docker compose up -d
docker compose logs -f   # 首次启动会打印一次控制台访问密码
```

**命令行**：没有源码时直接拉镜像，数据卷、端口与上面的 Compose 一致。

```bash
docker run -d --name whalelife --restart unless-stopped \
  -p 9270:9270 \
  -v "$PWD/data:/app" \
  --security-opt no-new-privileges:true \
  --stop-timeout 30 \
  ghcr.io/iinukami/whalelife:latest
docker logs whalelife    # 首次启动会打印一次控制台访问密码
```

两种方式的数据都落在宿主机的 `./data`，只挂这一个目录，不要拆成多个子目录挂载。首次启动会在数据卷里生成 `config/config.json`；浏览器打开 `http://localhost:9270`，用日志里的密码登录后配置模型与人格。镜像标签、环境变量、数据卷、备份与升级方式见 [Docker 部署说明](docker/README.md)。

## 插件

在「概览」或「插件管理」打开**插件商店**，浏览官方与社区插件，查看依赖后安装。各插件独立维护；平台账号、外部服务和运行条件以各自说明为准。

| 为它增加的能力 | 插件 |
| --- | --- |
| 在 QQ 延续交流、浏览 QQ 空间 | [QQ](https://github.com/iinukami/whalelife-plugin-qq) · [QQ 空间](https://github.com/iinukami/whalelife-plugin-qzone) |
| 和当前聊天的伙伴同桌玩游戏 | [游戏平台](https://github.com/iinukami/whalelife-plugin-games) · [鲸湾商街](https://github.com/iinukami/whalelife-plugin-whale-bay) |
| 形成意图，按配置主动调用能力 | [自主性](https://github.com/iinukami/whalelife-plugin-autonomy) |
| 搜索和阅读网页、浏览 B 站 | [网上冲浪](https://github.com/iinukami/whalelife-plugin-surf) · [B 站](https://github.com/iinukami/whalelife-plugin-bilibili) |
| 管理图片、理解视听内容 | [图库](https://github.com/iinukami/whalelife-plugin-gallery) · [视听理解](https://github.com/iinukami/whalelife-plugin-vision) |

QQ 空间依赖 QQ，B 站依赖网上冲浪。更多作品见[插件目录](market/README.md)；已启动本机服务时可[直接打开插件商店](http://127.0.0.1:9270/#market)。

**想一起玩一局？** 在插件商店选《鲸湾商街》，安装时会列出它需要的「游戏平台」。从「游戏平台 设置」进入大厅，打开《鲸湾商街》，开桌时邀请当前聊天的伙伴。你们可以边掷骰、买店、收租，边聊下一步怎么走。结算后，伙伴默认会把自己写的局后感想带回原会话。你也可以选择带回完整公开对局，或只在本地留档。

## 更新 WhaleLife

在控制台「概览」点「检查更新」，阅读说明后选择「更新并重启」。插件在商店里单独检查更新。已有配置、人格和记忆会保留；升级前请留出备份空间。旧版本迁移、预检与回滚说明见[更新指南](architecture/USAGE.md#更新-whalelife)。

## 交流与参与

**交流 QQ 群：962935021** · [反馈问题](https://github.com/iinukami/whalelife/issues)

欢迎分享使用体验，也欢迎开发插件，让它学会新的本事。开发前请先阅读[主干现状](architecture/STATUS.md)与[插件契约](architecture/PLUGINS.md)。

### 开发社区游戏

想在游戏大厅里加一款自己的游戏？在独立仓库把它做成 `games` 的子插件。你来定义每位玩家能看到什么、轮到谁、能做哪些动作，以及怎样判定胜负。游戏平台负责大厅、邀请当前聊天的伙伴入座、桌聊和局后记录。

1. 按[游戏作者接入指南](https://github.com/iinukami/whalelife-plugin-games/blob/main/GAME-AUTHORS.md)跑通[拿石子示例](https://github.com/iinukami/whalelife-plugin-games/tree/main/examples/take-stones)。两名玩家轮流拿石子，拿到最后一颗的获胜。
2. 换上自己的游戏 ID 和规则。示例在 `plugin.yaml` 中声明 `depends: [games, web]`，用 `games` 的 `registerGame` 注册规则，用宿主的 `web` 服务显示棋盘。[游戏平台契约](https://github.com/iinukami/whalelife-plugin-games/blob/main/CONTRACT.md)
3. 想让别人从商店安装时，在自己的仓库发布游戏包，使用完整 ID `games/<游戏短ID>` 投稿，并注明实测的游戏平台版本。[社区打包与投稿指南](market/community-packages.md#作者打包)

### 社区插件投稿与审核

把插件放在独立仓库，准备说明和发行包，再[提交收录申请](https://github.com/iinukami/whalelife/issues/new?template=submit-plugin.yml)。首次投稿、版本复审和图标要求统一见[社区插件指南](market/community-packages.md)。

## 进一步了解

[详细使用指南](architecture/USAGE.md) · [记忆系统](architecture/MEMORY.md) · [渠道接口](architecture/CHANNELS.md) · [开发规则](AGENTS.md) · [插件开发规则](plugins/AGENTS.md)
