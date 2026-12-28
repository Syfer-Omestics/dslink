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

Without Git, download [dslink-client.zip](https://github.com/Syfer-Omestics/dslink/releases/latest/download/dslink-client.zip), unzip it somewhere permanent and enter the folder's path instead. DSH 0.4.x (0.4.0-rc.1 or later) or 0.3.x (0.3.0-rc.4 or later) is required. Do not install `dslink` from npm. That is an unrelated project.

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

- **Versions have to match.** Projects join the workspace list when both computers run the same DSH version. 0.3.0-rc.4 and 0.3.0-rc.5 also work together, 0.4 and 0.3 do not. Otherwise they are listed under 远程设备 and open in a window of their own, with everything still available.
- **Search.** With DSH 0.4 the sidebar search covers the conversations of every connected device. Results of a slow device follow the others.
- **Several folders.** A workspace of DSH 0.4 can have more than one folder. To add one to a workspace of another computer, enter its absolute path there. It is saved at once.
- **Lost connections recover.** Projects are marked （离线） (offline) meanwhile. Remote tasks keep running. Once connected again, only what was missed is fetched: the history you had loaded and your place in it stay, and pending approvals come back. After a long time away, with more than about 500 messages missed, only the last page is loaded. Local sessions are not affected.
- **Some things belong to one computer.** Settings, plugins and automations are always those of the computer you are using. Remote files cannot be opened with local apps. View them in the file panel instead.

## Previewing a remote dev server

Start a dev server in a remote terminal, such as Vite on `http://localhost:5173`, and open it in the right sidebar of your own DSH, hot updates included. Both computers need DSLINK 0.7.

1. On the computer with the dev server, open 设置 → DSLINK → 开发预览 and turn on 允许其他设备申请预览这台电脑 (let other devices ask for previews). It is off by default.
2. On your computer, open a session of that machine, choose 远程预览 in the right sidebar and enter the port, or paste the address from the terminal. `localhost` links in a chat have the same entry in their context menu.
3. DSH on the other computer asks for confirmation. Choose 仅本次允许 (allow once). If nobody will be there, pick the device and allow a port in advance on the same settings page. That lasts 24 hours. The first 8 characters of the safety code follow each name, to tell devices with the same name apart.

Both computers can use port 5173 at the same time. The tab names the computer whose page you see.

- **You allow a whole port.** The other device can open everything served on it, including whatever runs there later, and no other port.
- **It ends whenever you like.** A permission lasts an hour at most. Closing the tab, reloading DSH or losing the connection ends it, and so does a server that sends no page within a minute or a page that refuses to be embedded. The dev server keeps running.
- **No logins.** Cookies and credentials are not passed on, so sites that need a login cannot be previewed yet.
- **Not supported yet:** HTTPS, servers that only listen on IPv6 (start Vite with `--host 127.0.0.1`), new windows, and pages that refuse to be embedded.
- Use Chrome, Edge or DSH Desktop. Safari and Firefox have not been tested.

On a machine without a screen, write the rules to `~/.dsh-link/preview.json`. They apply within 5 seconds and do not expire:

```json
{"serve": true, "rules": [{"device": "id of the computer that will show the page", "port": 5173}]}
```

Run this on the computer that will show the page to get its id:

```sh
openssl pkey -in ~/.dsh-link/identity.pem -pubout -outform DER | shasum -a 256 | cut -c1-40
```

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

**Upgrading from 0.6**: upgrade one computer at a time. The relay needs no upgrade. Remote previews need 0.7 on both computers, everything else works as before. To do without them, turn off both switches under 设置 → DSLINK → 开发预览. Sessions, terminals and pairings are not affected.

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
- Remote previews are off by default and forward allowed ports only. Unless a port was allowed in advance, somebody at that computer confirms every preview. The page runs on an address of its own and cannot read DSH or its login. Its scripts run on the computer that shows the page and may use the network, so preview only projects you trust.
- A key registered on the server can only reach the relay. It cannot open a shell or forward ports.

Please report vulnerabilities through [GitHub security advisories](https://github.com/Syfer-Omestics/dslink/security/advisories/new).

## Development plans

`localhost` in the sidebar browser always points to the computer running the browser. Use a remote preview for a dev server on another computer.

The [product principles](docs/product.md), the design and measurements of [0.7.0 remote preview](docs/0.7.0.md) and the proposed design for [0.8.0 SSH hosts](docs/0.8.0.md) are in Chinese. See [Releases](https://github.com/Syfer-Omestics/dslink/releases) for shipped features.

[MIT](LICENSE) · [Third-party code](THIRD_PARTY.md)
