# DSLINK

[English](README.en.md) | 中文

用自己的服务器，把多台电脑上的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）连在一起。

- **云端工作区**：项目和会话放在服务器上，任何一台电脑打开都是同一条会话，关机后任务继续跑。
- **互相接管**：开启共享后，可以在另一台电脑上查看、接着对话、停止任务，命令仍在原来的机器上执行。
- **原生体验**：远程项目就在 DSH 侧栏的「工作区」下方。模型、技能、Agent 预设和 `@` 文件都来自远端，也能上传本机文件。
- **部署简单**：复用服务器现有的 SSH 端口，不需要域名、证书，也不用开放新端口。

![在本机 DSH 中打开云端工作区](docs/workspace.png)

## 快速开始

需要一台有公网 IP、使用 systemd 的 Linux 服务器（x64 或 arm64，建议 1 GB 以上内存），以及能用 root 或 sudo 登录的 SSH。已在 Ubuntu 24.04 和 Debian 12 上测试。

**1. 在服务器上安装**

```sh
curl -fsSL https://github.com/Syfer-Omestics/dslink/releases/latest/download/install.sh | sudo bash
```

完成后会显示一行连接地址，形如 `203.0.113.5:22#AAAA…`。`#` 后面是服务器的 SSH 指纹，客户端会用它确认连到的是你的服务器。以后可以运行 `sudo dslink address` 再次查看。

**2. 为云端工作区配置模型**

```sh
sudo dslink model                                   # DeepSeek 官方 API
sudo dslink model https://api.example.com/v1 模型ID   # 或任何兼容 OpenAI 的接口
```

命令会提示输入 API Key。Key 只保存在服务器上。

**3. 在每台电脑上安装插件**

在 DSH 的「插件 → 添加插件」中粘贴下面的地址，安装后点「立即启用」：

```
https://github.com/Syfer-Omestics/dslink
```

没有安装 Git 或无法直连 GitHub 时，可以下载 [dslink-client.zip](https://github.com/Syfer-Omestics/dslink/releases/latest/download/dslink-client.zip)，解压到固定位置，再填入解压出的目录路径。

**4. 连接**

1. 打开「设置 → DSLINK」，粘贴连接地址，点「生成密钥并连接」。
2. 点「复制服务端登记命令」，粘贴到服务器上用 root 运行（非 root 用户在前面加 `sudo`）。

![设置页](docs/settings.png)

几秒后页面变为「已连接」，侧栏出现「远程工作区」。点「添加远程目录」，填入服务器上已有的目录，例如 `/home/dshlab/projects`，就可以开始使用。

> 客户端需要 DSH 0.3.x（0.3.0-rc.4 或更高）和 OpenSSH 客户端。macOS 自带，Windows 可在「设置 → 可选功能」中添加。
> 请不要用 `dslink` 这个名字从 npm 安装，那是另一个无关的项目。

## 常用操作

| 操作 | 方法 |
| --- | --- |
| 查看设备 | `sudo dslink list` |
| 移除设备 | `sudo dslink remove 设备名`，立即断开 |
| 给设备起名 | 在登记命令末尾加上名称，例如 `dslink register '…' my-laptop` |
| 让其他电脑访问这台电脑 | 点「远程工作区」旁的调节图标，勾选允许的设备，再点「开启本机共享」。重启 DSH 后共享自动关闭 |
| 升级服务端 | 重新运行第 1 步的安装命令，数据和已登记设备会保留 |
| 升级插件 | 在 DSH 中卸载后重新安装，密钥和连接设置会保留 |
| 卸载服务端 | 运行 `install.sh --uninstall`，加 `--purge` 会同时删除项目和会话 |

用管道运行安装脚本时，参数这样传：`curl -fsSL …/install.sh | sudo bash -s -- --uninstall`。

### 再加一台工作区主机

例如给已有的中心添加一台 GPU 服务器。在新机器上运行：

```sh
curl -fsSL https://github.com/Syfer-Omestics/dslink/releases/latest/download/install.sh | sudo bash -s -- --join '中心的连接地址' --name gpu-01
```

再按提示把登记命令粘贴到中心服务器。新机器只需要能访问中心，自己不必有公网 IP。

只想要中转、不想在服务器上跑工作区时，安装时加 `--relay-only`。

## 工作原理

```mermaid
flowchart LR
  A[电脑 A · DSH] -->|SSH| H
  B[电脑 B · DSH] -->|SSH| H
  G[其他工作区主机] -->|SSH| H
  subgraph S[你的服务器]
    H[中转] --- W[云端工作区 · DSH]
  end
```

每台设备都主动用 SSH 连到中转，所以电脑在内网也能互相访问。会话、文件、模型配置和密钥都保存在执行它们的那台机器上，中转不保存任何内容。因此，个人电脑关机后，它上面的会话就无法访问，云端工作区则一直在线。

## 安全须知

DSLINK 面向个人或互相信任的小团队。请在使用前了解：

- **登记等于完全信任。** 已登记的设备可以在云端工作区执行命令、读写文件。工作区以普通用户 `dshlab` 运行，没有 root 权限。
- **共享本机等于交出整个 DSH。** 被允许的设备可以操作本机所有 DSH 项目并执行命令。默认关闭，每次需要手动开启。
- **服务器管理员能看到流量。** 连接到服务器这一段由 SSH 加密，但中转需要解密后转发。请只使用自己控制的服务器。
- 客户端私钥只保存在 `~/.dsh-link`。登记的公钥只能用来连接中转，不能登录服务器或转发端口。

发现安全问题请通过 [GitHub 安全公告](https://github.com/Syfer-Omestics/dslink/security/advisories/new)私下反馈。

## 常见问题

**一直显示「等待服务端登记公钥」**：确认登记命令已在服务器上成功运行，`sudo dslink list` 能看到该设备。

**显示「SSH 连接失败」**：确认云服务商的安全组放行了 SSH 端口，地址里的端口与外部端口一致。登记前客户端每 5 秒尝试一次，5 分钟后改为每 30 秒。若服务器的 fail2ban 规则较严，请及时登记，或把自己的 IP 加入例外。

**显示「主机指纹验证失败」**：服务器重装后指纹会变化。确认是自己操作后，运行 `sudo dslink address` 获取新地址重新粘贴。

**安装脚本提示工作区无法连上中转**：通常是 SSH 配置里的 `AllowUsers` 或 `AllowGroups` 限制了登录，把用户 `dshlink` 加进去，再重新运行安装脚本。

## 开发

```sh
npm test                    # 单元测试，需要 Node.js 24
sudo bash install.sh        # 在 Linux 上从源码安装服务端
```

在「添加插件」中填入本仓库的目录路径，就能直接加载源码。CI 会在 Windows、macOS 和 Linux 上加载插件，并在 Linux 上走完安装、登记和连接的全过程。

[MIT 许可证](LICENSE) · [第三方代码](THIRD_PARTY.md)
