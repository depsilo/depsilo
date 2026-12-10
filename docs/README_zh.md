<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo-stacked-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/logo-stacked-light.svg">
  <img src="brand/logo-stacked-light.svg" alt="Depsilo" width="180">
</picture>

**自托管的依赖缓存与分发服务。**

开发机、CI 与 Agent 沙箱共享一份内网缓存，减少重复的外网下载。
包管理器无需更换，只需更改下载地址。

[![Release](https://img.shields.io/github/v/release/depsilo/depsilo)](https://github.com/depsilo/depsilo/releases)
[![CI](https://github.com/depsilo/depsilo/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/depsilo/depsilo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../LICENSE)

[快速开始](#快速开始) &bull;
[文档](README.md) &bull;
[网站](https://depsilo.com) &bull;
[English](../README.md)

</div>

## 工作方式

没有共享缓存时，每台开发机、每次干净的 CI 构建和容器镜像构建，都会重新从互联网下载同样的依赖包。
Depsilo 部署在你的设备和公共上游源之间：某个包第一次被请求时，Depsilo 回源下载并保留一份副本；
之后任何机器的请求都由这份副本响应。

```mermaid
flowchart LR
    dev["开发机"] --> depsilo
    ci["CI 构建机"] --> depsilo
    agents["AI 编码 Agent"] --> depsilo
    depsilo["内网中的 Depsilo<br/>缓存 · 策略 · 总览"]
    depsilo -- "只回源尚未缓存的内容" --> upstream["上游源<br/>PyPI · npm · Maven Central · Docker Hub · …"]
```

接入一个工具，只需修改它的下载地址。首页会按你的服务地址和包管理器生成具体配置，例如：

```bash
pip config set global.index-url https://depsilo.example.com/pypi/simple/
npm config set registry https://depsilo.example.com/npm/
```

## 快速开始

需要先安装 Docker。无需克隆仓库，也无需提前编写配置文件。

### 1. 启动 Depsilo

```bash
docker run -d --name depsilo \
  -p 23333:23333 \
  -v depsilo-data:/root/.depsilo \
  --restart unless-stopped \
  ghcr.io/depsilo/depsilo:latest
```

下载依赖包不需要登录，而 `-p 23333:23333` 会把端口发布到宿主机的所有网卡，因此请在可信网络中运行。
只在本机试用时，改用 `-p 127.0.0.1:23333:23333`。

### 2. 接入客户端

打开 **<http://127.0.0.1:23333>**。依赖下载已经可以通过内置上游完成：每个生态都把中国大陆镜像
（清华 TUNA、npmmirror、goproxy.cn 等）与官方源配成一组，APT 还包含 Debian 和 Ubuntu 官方源。
Depsilo 在所在网络中测量两者的速度，除非官方源快一倍以上，否则继续使用镜像，因此同一套默认配置
在中国大陆和其他地区都能直接使用。缓存大小按磁盘剩余空间自动确定。在首页选择包管理器，
并在每台需要安装依赖的机器上应用页面给出的配置；也可以选择 **AI 接入**，交由编码 Agent 完成。

首页的命令按浏览器地址栏中的地址生成。客户端位于其他机器时，请用服务器的网络地址
（例如 `http://<服务器地址>:23333`）打开 Depsilo，再从那里复制命令；这要求端口没有只发布在 `127.0.0.1` 上，
第 1 步的写法即可。

### 3. 创建管理员（可选）

统计、上游源、策略和用户管理位于 Admin：**<http://127.0.0.1:23333/admin>**。系统没有默认密码。
通过 Docker 发布的端口创建第一个管理员时，页面会要求输入初始化令牌：

```bash
docker exec depsilo depsilo setup token
```

上游源可以在初始化页面调整，也可以之后在 Admin 的 **上游源** 页面修改；
Admin 的 **接入客户端** 可以确认每个客户端的请求与缓存结果。

`depsilo-data` 这个 Volume 保存配置、凭据、数据库和缓存。Depsilo 在首次提供某个生态的软件包时下载该生态的已知恶意包数据，
只下载一次且可断点续传：PyPI 约 12 MB，npm 约 200 MB。此后每小时检查一次变更，每天的流量约为几 MB。
在该生态的数据下载完成之前，其软件包照常提供，但不经过恶意包检查。长期部署时，请用明确的发行版本替换 `latest`，
远程访问应通过[提供 TLS 的反向代理](deployment.md#reverse-proxy-and-tls)。
Compose、自定义端口与目录、备份和升级见[部署指南](deployment.md)。

<details>
<summary>使用可执行文件安装（Linux / macOS）</summary>

```bash
curl -fsSL https://depsilo.com/install.sh | bash
depsilo serve
```

打开 <http://127.0.0.1:23333>，按上面的步骤接入客户端。在同一台机器上打开
<http://127.0.0.1:23333/admin> 创建管理员时不需要初始化令牌。可执行文件默认只监听 `127.0.0.1`；
要让其他机器访问或在后台运行，见[可执行文件安装](deployment.md#binary-installation)。

如果安装脚本下载失败（`curl` 报错，例如 403），不会安装任何内容。
请改从 [GitHub Releases](https://github.com/depsilo/depsilo/releases) 下载对应平台的压缩包，解压后把 `depsilo` 放到 `PATH` 中。

</details>

## 功能

- **所有机器共用一份缓存。** 开发者、CI 与 Agent 沙箱复用任何一台机器已经下载过的内容，
  同一版本的包只经过一次外网链路，并按仓库声明的摘要校验。缓存存放在本地磁盘或 S3。
- **看清缓存是否有效。** 在总览中查看服务健康、缓存命中、回源流量和最近请求。
- **控制安装的内容。** 阻断已知恶意包，并支持包规则、最小发布年龄和快照。
  具体覆盖范围因生态而异，详见[供应链控制](supply-chain.md)。
- **向隔离网络交付依赖。** 在联网实例上准备 Python 依赖集，在无法访问互联网的网络中提供给包管理器，
  见[隔离网络](#隔离网络)。
- **把接入交给编码 Agent。** 首页提供现成的提示词，可用于 Claude Code、Cursor、
  Copilot Chat、Codex 等 Agent；提示词要求 Agent 先给出修改计划，等你确认后再动手。
  另有 `depsilo init-agent` 和 MCP 两种[接入方式](deployment.md#ai-coding-agents)。
- **接入团队的登录方式。** 通过 OIDC 身份提供方或 LDAP 目录登录，本地账号仍然可用。
- **需要时再扩展。** 让一个实例通过另一个实例回源并填充缓存（[级联缓存](cascade.md)），
  或在构建机之间共享编译产物（[ccache 与 sccache](compile-cache.md)）。

通过单个可执行文件或 Docker 容器运行，使用 SQLite，采用 MIT 许可证。所有功能免费且不限用量，
没有付费功能、许可证密钥或用量上限；不收集遥测。

## 隔离网络

> [!NOTE]
> 这一流程目前位于 `master` 分支，将随下一个版本发布。0.15.0 版本可以导出和导入传输包，
> 但还不能把其中的依赖提供给包管理器。

在联网实例上，`prepare` 在 Linux/amd64 的 Python 容器中通过该实例用 pip 解析 requirements 文件，
并把下载的 wheel 暂存为依赖集；`export` 把依赖集写成签名的传输包，再按组织认可的流程转移到隔离网络。
隔离网络中的实例以 `[offline] enabled = true` 运行：校验签名、导入依赖集，
并通过常规的 `/pypi/simple/` 提供给包管理器，不访问任何上游源。

```bash
# 在联网实例上
depsilo distribution prepare --requirements requirements.txt --python 3.11 --name web
depsilo distribution export <set-id> --out web.depsilo-bundle.tar

# 在隔离网络的实例上
depsilo distribution import --bundle web.depsilo-bundle.tar --activate
```

命令需要在 `DEPSILO_TOKEN` 中提供具有读写权限的管理员 API 令牌，`prepare` 还需要 Docker。
目前支持 Linux/amd64 的 Python wheel，并以完整传输包交付。
配置方法（包括签名和校验传输包所用的密钥）见[依赖集指南](distribution.md)。

## 支持的客户端

| 类别 | 客户端与生态 |
| --- | --- |
| Python | pip、uv、Poetry、Pipenv、PDM |
| JavaScript | npm、pnpm、Yarn、Bun |
| JVM | Maven、Gradle、sbt |
| 其他语言包 | Go、Cargo、RubyGems / Bundler、Composer、NuGet |
| Linux 与 Kubernetes | APT、Alpine apk、Helm |
| 数据与模型 | Conda、R / CRAN、Hugging Face |
| 容器镜像 | Docker / OCI 拉取，包括 containerd 和 Podman |
| 编译缓存 | ccache、sccache，需[单独配置](compile-cache.md) |

只有 Docker 需要[额外配置](deployment.md#optional-ecosystems)，Helm 需要自行指定一个
[Chart 仓库](deployment.md#optional-ecosystems)。Hugging Face 默认可用，Depsilo 只会把客户端的 `HF_TOKEN`
发送给 huggingface.co。
lockfile 是对着其他源生成的 Node 项目，需要先对 lockfile 做[一次性调整](package-rules.md#node-lockfiles)，安装才会经过 Depsilo。

## 它不做什么

- **不托管你自己的包。** Depsilo 缓存的是从上游源取回的内容，不提供私有包发布；
  Docker 仅支持拉取缓存，不支持镜像推送。
- **不以集群方式运行。** 每个实例独立管理数据库与配置，不支持共享数据库的高可用部署。
  多个独立实例可以通过[级联缓存](cascade.md)串联，级联要求实例之间网络可达。
- **尚不支持所有生态的离线交付。** 离线交付目前只覆盖 Linux/amd64 的 Python wheel。
  增量传输包和 Admin 页面在计划中，其他生态视实际需求而定。没有准备好的依赖集时，
  实例在部分[上游故障](deployment.md#when-upstreams-are-unreachable)期间仍可提供已缓存的内容，
  但缓存并不是完整的离线副本。

完整能力边界见[产品说明](../PRODUCT.md)。

## 与其他工具的比较

| 需求 | 可以考虑 | Depsilo 的不同之处 |
| --- | --- | --- |
| 私有包与代理包并存、多种格式、高可用 | Nexus Repository、Artifactory | Depsilo 只做代理，不支持发布和高可用；以单个容器或可执行文件运行，使用 SQLite，无需配置文件 |
| 私有 npm 仓库 | Verdaccio | Depsilo 不支持发布，在一个服务中覆盖 13 个包生态以及 Docker 镜像和 Hugging Face 模型 |
| 可上传的私有 Python 索引 | devpi | Depsilo 不支持上传；它缓存 PyPI 和 PyTorch 索引，并能把准备好的 Python 依赖集交付到隔离网络 |
| Go 模块代理 | Athens | Depsilo 在缓存其他生态的同时缓存 Go 模块，并转发校验和数据库 |
| APT 缓存 | apt-cacher-ng | Depsilo 在缓存其他生态的同时缓存 APT |
| 支持推送和扫描的容器镜像仓库 | Harbor | Depsilo 只对镜像做拉取缓存 |

当同一网络中的多台机器（开发机、CI 执行机、Agent 沙箱）反复下载相同的公开依赖，
并且希望每个依赖只从外网下载一次、配置尽可能少时，适合使用 Depsilo。

## 项目状态

Depsilo 尚未发布 1.0。从 0.16.0 起，升级会保留数据：数据库在原地迁移，配置文件和
HTTP API 的变更会提前一个版本公告，详见[兼容性策略](compatibility.md)。0.16.0
之前的版本无法原地升级，请用空的状态目录启动 0.16.0。升级前请先运行 `depsilo backup`。

## 接下来做什么

| 目标 | 指南 |
| --- | --- |
| 部署、备份、升级或排查问题 | [部署指南](deployment.md) · [备份与恢复](deployment.md#back-up-and-restore) · [升级](deployment.md#upgrade) · [配置参考](../config.example.toml) |
| 用脚本完成首次初始化，或重置管理员密码 | [脚本化初始化](deployment.md#scripted-setup) · [找回管理员权限](deployment.md#administrator-access) |
| 配置依赖策略 | [供应链控制](supply-chain.md) · [包规则](package-rules.md) |
| 向隔离网络交付依赖 | [依赖集](distribution.md) · [隔离模式](distribution.md#isolated-mode) |
| 接入身份提供方或用户目录 | [OIDC](oidc.md) · [LDAP / LDAPS](ldap.md) |
| 接入构建机器或编码 Agent | [编译缓存](compile-cache.md) · [AI Agent / MCP](deployment.md#ai-coding-agents) |
| 在独立实例之间共享缓存 | [级联缓存](cascade.md) |
| 保护实例或验证发行产物 | [安全](../SECURITY.md) · [发行验证](release-verification.md) |

运维、API 和架构文档见[文档地图](README.md)；版本变化见[更新日志](../CHANGELOG.md)。

## 反馈

报告问题、请求支持新的生态或客户端，请填写 [Issue 表单](https://github.com/depsilo/depsilo/issues/new/choose)。
提问、分享使用效果或提出想法，请到 [Discussions](https://github.com/depsilo/depsilo/discussions)。
安全漏洞请按 [SECURITY.md](../SECURITY.md) 的说明私下报告。

## 参与贡献

从[开发快速开始](development/quick-start.md)和[贡献指南](../CONTRIBUTING.md)开始。
编码 Agent 请先阅读 [AGENTS.md](../AGENTS.md)。

## 许可证

[MIT](../LICENSE)。本 README 描述当前 `master` 分支；使用已发布版本时，请阅读该版本标签下的文档，例如
`https://github.com/depsilo/depsilo/tree/v0.16.0/docs`。
