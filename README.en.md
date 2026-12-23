# DSLINK

English | [中文](README.md)

Connect [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) on several computers through a server you own.

- **Cloud workspace**: projects and sessions live on your server. Open the same session from any computer. Tasks keep running after you shut the laptop.
- **Take over from another computer**: with sharing on, view, continue or stop a session that runs on another machine.
- **Native DSH**: remote projects appear in the sidebar below your local workspaces. Models, skills, agent presets and `@` files come from the remote side.
- **Small footprint**: it reuses the server's SSH port. No domain, certificate or extra open port.

![A cloud workspace inside local DSH](docs/workspace.png)

The plugin's interface and the server command output are in Chinese for now.

## Quick start

You need a systemd Linux server with a public IP (x64 or arm64, 1 GB of memory or more) and SSH access as root or with sudo. Tested on Ubuntu 24.04 and Debian 12.

**1. Install the server**

```sh
curl -fsSL https://github.com/Syfer-Omestics/dslink/releases/latest/download/install.sh | sudo bash
```

It prints a connection address such as `203.0.113.5:22#AAAA…`. The part after `#` is the server's SSH host key, which clients use to verify the server. Run `sudo dslink address` to see it again.

**2. Give the cloud workspace a model**

```sh
sudo dslink model                                      # DeepSeek API
sudo dslink model https://api.example.com/v1 MODEL_ID    # any OpenAI-compatible API
```

You are asked for the API key, which stays on the server.

**3. Install the plugin on each computer**

In DSH, open Plugins → Add plugin, paste this address, install, then enable it:

```
https://github.com/Syfer-Omestics/dslink
```

Without Git, download [dslink-client.zip](https://github.com/Syfer-Omestics/dslink/releases/latest/download/dslink-client.zip), unzip it somewhere permanent and enter the folder's path instead.

**4. Connect**

Open Settings → DSLINK, paste the connection address and press the blue button to create a key. Copy the registration command with the button below the key and run it on the server as root. The page switches to connected (已连接) within seconds, and the remote workspace section appears in the sidebar.

Clients need DSH 0.3.x (0.3.0-rc.4 or later) and an OpenSSH client. macOS includes one. On Windows, add it under Settings → Optional features.

Do not install `dslink` from npm. That is an unrelated project.

## Server commands

| Command | Purpose |
| --- | --- |
| `dslink address` | Show the connection address |
| `dslink register 'KEY' [NAME]` | Register a client |
| `dslink list` | List devices and whether they are online |
| `dslink remove NAME` | Remove a device and disconnect it |
| `dslink model` | Set the cloud workspace's model |

Run the install command again to upgrade. Options go after `bash -s --`:

- `--join ADDRESS --name gpu-01` adds this machine to an existing hub as another workspace host. It needs no public IP.
- `--relay-only` installs the relay without a cloud workspace.
- `--uninstall` removes the program and keeps your data. Add `--purge` to delete the data too.

## Security

DSLINK is meant for one person or a small group who trust each other.

- A registered device can run commands and edit files in the cloud workspace, which runs as the unprivileged user `dshlab`.
- Sharing a computer gives allowed devices full control of its DSH. It is off by default and turns off when DSH restarts.
- Traffic is encrypted to the server by SSH, but the relay decrypts it to forward it. Only use a server you control.
- A registered key can only reach the relay. It cannot open a shell or forward ports.

Please report vulnerabilities through [GitHub security advisories](https://github.com/Syfer-Omestics/dslink/security/advisories/new).

[MIT](LICENSE) · [Third-party code](THIRD_PARTY.md)
