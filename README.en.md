<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/dslink-dark.svg">
    <img src="docs/dslink.svg" width="320" alt="DSLINK">
  </picture>
</h1>

English | [中文](README.md)

**Secure, fast, native.**

Continue a project on another computer from your own [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) workspace list. Files, terminals and tasks stay on the project host. Switch sessions to change machines.

Device connections use end-to-end encryption and favor a direct local route. Away from home, you can use your own relay.

- **End-to-end encryption**: only the two devices can decrypt. The server forwards ciphertext. It cannot read content and stores no sessions.
- **Local network mode**: turn any DSH into a local server and join from other computers with a pairing code. No internet server needed.
- **Take over from another computer**: view, continue or stop a session that runs on another machine.
- **Native DSH**: projects of other computers are listed in DSH's own workspace list. Chat, approvals, questions, search, terminal and file panel work as for a local session. Models, skills, agent presets and `@` files come from the remote side.
- **Small footprint**: the internet relay reuses the server's SSH port. No domain, certificate or extra open port.

![Projects of this computer and another one side by side in DSH](docs/workspace.png)

The plugin's interface and the server command output are in Chinese for now.

## Install the plugin

In DSH on each computer, open Plugins → Add plugin, paste this address, install, then enable it:

```
https://github.com/Syfer-Omestics/dslink
```

Without Git, download [dslink-client.zip](https://github.com/Syfer-Omestics/dslink/releases/latest/download/dslink-client.zip), unzip it somewhere permanent and enter the folder's path instead. DSH 0.3.x (0.3.0-rc.4 or later) is required. Do not install `dslink` from npm. That is an unrelated project.

## Local network

1. On one computer, open Settings → DSLINK and turn on 把这台电脑作为本地服务端 (use this computer as a local server). An 8-character pairing code appears.
2. On the others, press 查找附近的服务端 (find nearby servers) on the same page, pick that computer and enter the code.

![Local network settings](docs/lan.png)

Pair once. From then on all devices in the network are remote workspaces for each other, also after a restart.

Several computers can be local servers at the same time. Servers of one network merge automatically, no device appears twice, and any server can be turned off without disconnecting the rest. Two networks that were set up separately stay apart until someone enters a pairing code of one on a member of the other. Then they become one network.

If a server is not found, check that the firewall allows DSH on the local network (TCP and UDP port 47654), or enter the address shown on the other computer by hand.

## Through a server on the internet

You need a systemd Linux server with a public IP (x64 or arm64) and SSH access as root or with sudo. Computers need an OpenSSH client. macOS includes one. On Windows, add it under Settings → Optional features.

**1. Install the relay**

```sh
curl -fsSL https://github.com/Syfer-Omestics/dslink/releases/latest/download/install.sh | sudo bash
```

It prints a connection address such as `203.0.113.5:22#AAAA…`. The part after `#` is the server's SSH host key, which clients use to verify the server.

**2. Connect each computer**

Open Settings → DSLINK, paste the connection address and press the blue button to create a key. Copy the registration command with the button below the key and run it on the server as root. The page switches to connected (已连接) within seconds.

**3. Allow access**

On the computer to be shared, press the sliders icon beside 远程设备 (remote devices) in the sidebar, tick the devices to allow, and turn sharing on. The code below each device name should equal the safety code (本机验证码) on that device's settings page. This kind of sharing turns off when DSH restarts.

## Using remote sessions

Projects of other computers appear in the workspace list with the device name behind them, such as `api-server · mac-studio`. Mix them with local ones by dragging, start sessions in them, rename, archive and branch. Commands always run on the computer that has the project.

The 远程设备 (remote devices) section shows the state of each device. The folder icon beside it adds a directory of another computer.

- **Versions have to match.** Projects join the workspace list when both computers run the same DSH version. Otherwise they are listed under 远程设备 and open in a window of their own, with everything still available.
- **Lost connections recover.** Projects are marked （离线） (offline) meanwhile. Remote tasks keep running, the page continues where it was once connected again, and pending approvals come back. Local sessions are not affected.
- **Some things belong to one computer.** Settings, plugins and automations are always those of the computer you are using. Remote files cannot be opened with local apps. View them in the file panel instead.

## Optional: a cloud workspace

To keep tasks running while your computers are off, run another DSH on the server as an always-on device:

```sh
curl -fsSL https://github.com/Syfer-Omestics/dslink/releases/latest/download/install.sh | sudo bash -s -- --workspace
sudo dslink model                                      # DeepSeek API
sudo dslink model https://api.example.com/v1 MODEL_ID    # any OpenAI-compatible API
```

Its projects, sessions and API key live on that server, so the server's administrator can read them. Leave it out if the server should store nothing.

## Server commands

| Command | Purpose |
| --- | --- |
| `dslink address` | Show the connection address |
| `dslink register 'KEY' [NAME]` | Register a client |
| `dslink list` | List devices and whether they are online |
| `dslink remove NAME` | Remove a device and disconnect it |
| `dslink model` | Set the cloud workspace's model |

Run the install command again to upgrade. Devices, data and an existing cloud workspace are kept. Options go after `bash -s --`:

- `--workspace` also installs a cloud workspace.
- `--join ADDRESS --name gpu-01` adds this machine to an existing hub as a workspace host. It needs no public IP.
- `--uninstall` removes the program and keeps your data. Add `--purge` to delete the data too.

**Upgrading from 0.5**: upgrade one computer at a time. Old and new versions can connect to each other. Projects join the workspace list once both sides run 0.6, and open in a window of their own until then. The internet relay needs no upgrade. For a cloud workspace, run the install command again.

**Upgrading from 0.4**: since 0.5, devices only talk end-to-end encrypted and never fall back, so upgrade the plugin on every computer and the cloud workspace.

## How it works

- **Encryption.** Every device has its own key. Two devices run mutually authenticated TLS 1.3 with each other, and everything travels inside. Local servers and the internet server only forward the ciphertext, and refuse to forward anything else.
- **Pairing.** The code is stretched with scrypt and bound to the current TLS connection, and both sides prove that they know it. Codes expire after 10 minutes.
- **Merging local servers.** There is no leader and no election. Each device connects to every server of its network that it can find, so the network is the union of all servers. Devices are identified by key, so one that is reachable several ways is listed once and uses the best route: direct, then another local server, then the internet. If a route breaks, the next one takes over. Every device keeps a copy of the member list. The later change wins, removal wins a tie, and copies merge to the same result in any order.

## Security

DSLINK is meant for one person or a small group who trust each other.

- Access means control. A paired device on the local network, or an allowed one on the internet, can use all DSH projects of the other computer and run commands. Local network access is mutual. Merging two networks makes all their devices trust each other.
- The server still sees device names, who is online, who connects to whom and when, and how much data flows.
- On the internet, a device remembers the other's key at first contact and refuses a changed one. Only comparing the safety codes reveals a server that lied from the very start. Devices paired on a local network have already verified each other.
- Workspace hosts installed with `--workspace` or `--join` accept every device registered on their hub, so the hub's administrator can give new devices access to them. They run as the unprivileged user `dshlab`.
- Remote sessions are shown inside the page of your own DSH, but only as sessions. This computer accepts the other side's own sessions, workspaces and questions. Anything else it sends is ignored, such as posing as a local session, changing settings or loading code into the page.
- A key registered on the server can only reach the relay. It cannot open a shell or forward ports.

Please report vulnerabilities through [GitHub security advisories](https://github.com/Syfer-Omestics/dslink/security/advisories/new).

## Development plans

In 0.6.0, `localhost` in the sidebar browser still points to the computer running the browser. A dev server started in a remote terminal runs on the project host.

The [product principles](docs/product.md) and proposed designs for [0.7.0 remote preview](docs/0.7.0.md) and [0.8.0 SSH hosts](docs/0.8.0.md) are in Chinese. See [Releases](https://github.com/Syfer-Omestics/dslink/releases) for shipped features.

[MIT](LICENSE) · [Third-party code](THIRD_PARTY.md)
