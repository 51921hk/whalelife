# WhaleLife

[简体中文](README.md) · **English**

**One brain. Different channels. More skills.**

WhaleLife is a self-hosted AI companion framework. Talk to it on QQ or in the web console. Plugins let it browse the web, explore Bilibili, use a computer, or join you for a board game. The core manages its persona, sessions, and memory, so those channels and capabilities can serve **the same companion**.

[Get started](#get-started) · [Official plugins](market/README.md#官方插件) · [Community plugins](market/README.md#社区插件) · [Build a game](#build-a-community-game) · [Documentation](#documentation-and-contributing) · [Report an issue](https://github.com/iinukami/whalelife/issues)

## A different place to chat. The same companion.

![One brain: persona, session, and memory connect QQ, the web console, and plugin capabilities](architecture/assets/conversation-continuity.svg)

*Illustrated example with fictional dialogue. Install the QQ plugin and configure QQ and the web console to use the same persona and session. Separate sessions keep their own history by default.*

Tell it on QQ, “Let's go to the beach on Saturday. Remember the camera.” Back in the web console, ask, “Where are we going on Saturday?” With the same persona and session, it can pick up that earlier conversation. Add a browsing plugin, and it can look up the destination and use what it finds in the conversation.

Plugins are new skills it learns. Adding a chat channel or a tool lets you keep the existing persona and session; plugins can also record actual experiences for later conversations. “One brain” refers to that shared persona and memory. You can still change models or choose different models for different tasks.

You choose the model and edit the persona. Changing a persona keeps the current session unless you explicitly create a new one. Automatic diary summarization is off by default; you can enable it at a context-usage threshold you choose. Diary entries then replace the corresponding messages in the model's context while the original records remain available. Model context limits still apply.

## Get started

You will need **Node.js 24 or later** and access to a model service. Configure your own cloud API or local OpenAI-compatible endpoint; the model must support the chat and tool-calling features you use. Cloud providers charge according to their own pricing. Running the console locally does not make cloud model requests local.

The interface and most detailed documentation are currently in Chinese. The menu labels below match the console so you can follow along.

### Install manually

1. Download this repository, or clone it:

   ```sh
   git clone https://github.com/iinukami/whalelife.git
   cd whalelife
   npm ci
   ```

2. For a **new installation**, create a `config` directory and copy `config.example.json` to `config/config.json`. Keep your existing configuration when upgrading.
3. Start WhaleLife in a terminal:

   ```sh
   npm start
   ```

   On Windows, you can also double-click `start.bat`. Open the [local console](http://127.0.0.1:9270). Keep the terminal open while WhaleLife runs; press `Ctrl+C` to stop it.

4. Open **模型服务** (model services) and add your connection and chat model. In **使用配置** (active configuration), select the model and persona. Open **对话** (chat) to begin.

The default persona is **鲸鲸** (Jingjing). Use **人格配置** (persona settings) to edit it or create your own. Memory folders are created on first startup. Plugin requirements vary; check each plugin's documentation for supported systems and dependencies.

### Run with Docker

Prebuilt images are built by GitHub Actions for `amd64` and `arm64`, so the host does not need Node.js.

> **When the image is available**: the image is built by this repository's **Docker 镜像** workflow on `v*` tag push.
> Until a release tag has run, `:latest` does not exist and the commands below fail to pull.
> In that case build from source instead — see the "从源码构建" section of [docker/README.md](docker/README.md).

**Compose** — run from the repository root, using the bundled `docker-compose.yml`:

```bash
docker compose up -d
docker compose logs -f   # prints the console password once on first start
```

**Command line** — pull the image directly when you have no source checkout; same data volume and port as Compose:

```bash
docker run -d --name whalelife --restart unless-stopped \
  -p 9270:9270 \
  -v "$PWD/data:/app" \
  --security-opt no-new-privileges:true \
  --stop-timeout 30 \
  ghcr.io/iinukami/whalelife:latest
docker logs whalelife    # prints the console password once on first start
```

Both keep data in `./data` on the host and mount only that one directory; do not split it into per-subdirectory mounts. The first start creates `config/config.json` inside the volume. Open `http://localhost:9270`, sign in with the password from the logs, then add a model and choose a persona. Image tags, environment variables, volumes, backups and upgrades are documented in [docker/README.md](docker/README.md) (Chinese).

### Let DSH help you install

1. Download **DeepSeek Harness (DSH)** for desktop from the [DeepSeek website](https://www.deepseek.com/download/).
2. After configuring DSH, start a new chat and send:

   ```text
   Please install the WhaleLife core from https://github.com/iinukami/whalelife without plugins. If it isn't already running, start it in a terminal window I can see. Once you've checked that the local console is reachable, send me its URL in this chat.
   ```

The console is the web page where you configure models and chat with your companion. On a desktop, WhaleLife opens it in your default browser when the service is ready. To open it yourself on future starts, turn off **启动时自动打开控制台** at the bottom of **概览** (overview). The link from DSH works whenever WhaleLife is running.

To use the console from a phone on the same network, open **概览 → 控制台设置**, turn on **局域网访问**, and open the displayed URL on your phone. If prompted, choose the computer’s Wi-Fi or Ethernet connection. The optional password applies to both local and LAN access.

### Update an existing installation

In **概览** (overview), choose **检查更新** (check for updates), review the release, then choose **更新并重启** (update and restart). Updates preserve configuration, personas, memory, and installed plugin data. Keep enough disk space for the update backup. For older installations and recovery details, see the [usage guide](architecture/USAGE.md) (Chinese).

## Add new capabilities

Open **插件商店** (plugin store) from **概览** (overview) or **插件管理** (plugin management). Review the selected version and dependencies, then confirm installation. Manage settings, updates, and enable/disable controls in the console.

| Plugin | What it adds |
| --- | --- |
| [QQ](https://github.com/iinukami/whalelife-plugin-qq) | Send and receive QQ messages using a WhaleLife session. |
| [Game platform](https://github.com/iinukami/whalelife-plugin-games) · [Whale Bay (鲸湾商街)](https://github.com/iinukami/whalelife-plugin-whale-bay) | Invite the companion from your current chat to play a board game with you. |
| [Qzone](https://github.com/iinukami/whalelife-plugin-qzone) | Browse and interact with Qzone; requires the QQ plugin. |
| [Autonomy](https://github.com/iinukami/whalelife-plugin-autonomy) | Manage intentions and initiate actions using installed capabilities. |
| [Gallery](https://github.com/iinukami/whalelife-plugin-gallery) | Store and organize images for use by the model and other plugins. |
| [Web browsing](https://github.com/iinukami/whalelife-plugin-surf) | Search and read web pages. |
| [Bilibili](https://github.com/iinukami/whalelife-plugin-bilibili) | Browse videos and use configured interactions; requires the web browsing plugin. |
| [Audiovisual understanding](https://github.com/iinukami/whalelife-plugin-vision) | Prepare images, video frames, and audio for model understanding. |

Plugins are maintained in separate repositories and installed separately. Platform accounts, model support, and other dependencies are described in each plugin's documentation.

[Browse the plugin catalog](market/README.md) · [Open the local plugin store](http://127.0.0.1:9270/#market)

**Want to play a round?** Select **鲸湾商街** (Whale Bay) in the plugin store. The install dialog lists **游戏平台** (Game Platform) as its dependency. Open **游戏平台 设置** to enter the lobby, pick Whale Bay, and invite your companion to the table. Chat about your next move as you roll dice, buy shops, and collect rent. By default, your companion writes a reflection after the game and brings it back to the chat where you started. You can also bring back the full public game record or keep it in the local game archive only.

## Documentation and contributing

| Read more | Covers |
| --- | --- |
| [Usage guide](architecture/USAGE.md) | Setup, updates, and plugin management. |
| [Memory](architecture/MEMORY.md) | Conversation history, optional diaries, context limits, and usage estimates. |
| [Project status and architecture](architecture/STATUS.md) | Implemented capabilities and current limitations. |
| [Plugin contract](architecture/PLUGINS.md) | Public interfaces and compatibility requirements. |
| [Community plugin submissions](market/community-packages.md) | Packaging, review, and store inclusion. |

These detailed guides are currently in Chinese. For plugin development, start with the [plugin development rules](plugins/AGENTS.md) and public contract. For core contributions, read the [repository rules](AGENTS.md) and discuss the scope in an [issue](https://github.com/iinukami/whalelife/issues) before starting a substantial change.

Questions, bug reports, and community plugins are welcome. **QQ community group: 962935021.**

### Build a community game

To add your game to the lobby, build it in its own repository as a child plugin of `games`. You decide what each player can see, whose turn it is, which moves are legal, and who wins. The platform handles the lobby, inviting the companion from your chat, table chat, and post-game records.

1. Follow the [author guide](https://github.com/iinukami/whalelife-plugin-games/blob/main/GAME-AUTHORS.md) (Chinese) to run the [take-stones example](https://github.com/iinukami/whalelife-plugin-games/tree/main/examples/take-stones). Two players take turns removing stones. Whoever takes the last one wins.
2. Give your game its own ID and rules. The example declares `depends: [games, web]` in `plugin.yaml`. It registers its rules through the platform’s `registerGame` method and serves the board through the host’s `web` service. See the [game platform contract](https://github.com/iinukami/whalelife-plugin-games/blob/main/CONTRACT.md).
3. To list your game in the store, publish the game package in your repository. Submit it under its full ID, `games/<short-id>`, and include the platform version you tested. See [community packaging and submission](market/community-packages.md#作者打包) (Chinese).
