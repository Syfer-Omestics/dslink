#!/usr/bin/env bash
# DSLINK server installer and updater. Run it again to upgrade.
#   sudo bash install.sh [--workspace] [--name NAME] [--join ADDRESS]
#   sudo bash install.sh --uninstall [--purge]
set -euo pipefail

repo=Syfer-Omestics/dslink
dsh_version=0.4.0-rc.1
pnpm_version=11.28.5
node_version=24.24.0
base=/opt/dsh-link
home=/home/dshlab
link=$home/.dsh-link

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\n安装未完成：%s\n' "$*" >&2; exit 1; }
as_ws() { runuser -u dshlab -- env -i -C "$home" HOME="$home" LANG=C.UTF-8 PATH="$base/bin:/usr/local/bin:/usr/bin:/bin" DSH_HOME="$home/.dsh" NARB_NATIVE_CACHE_DIR="$home/.cache/dsh-native" "$@"; }

# Default ACLs on /home override the umask and would expose keys to other accounts.
add_user() {
  useradd -m -s /bin/sh -p '*' "$1"
  if command -v setfacl >/dev/null; then setfacl -R -b -k "/home/$1"; fi
  chmod go-w "/home/$1"
}

usage() {
  cat <<'TXT'
用法：sudo bash install.sh [选项]
  （默认）         只安装中转。服务器转发密文，看不到内容，也不保存会话
  --workspace      同时在这台服务器上运行一个云端工作区，它的项目和会话保存在服务器上
  --name 名称      工作区在客户端显示的名称，默认 cloud
  --join 连接地址  把这台机器作为工作区主机，接入已有的 DSLINK 中心
  --uninstall      卸载程序，保留工作区数据
  --purge          与 --uninstall 同用，一并删除 /home/dshlab 下的全部数据
TXT
}

fetch_release() {
  local tmp url
  tmp=$(mktemp -d)
  url=https://github.com/$repo/releases/${DSLINK_VERSION:+download/}${DSLINK_VERSION:-latest/download}/dslink.tar.gz
  say "下载 DSLINK"
  curl -fL --retry 2 --connect-timeout 10 -sS "$url" -o "$tmp/dslink.tar.gz" || die "无法下载 $url。也可以在能访问 GitHub 的电脑上下载后传到服务器，解压并运行其中的 install.sh"
  mkdir "$tmp/src"
  tar -xzf "$tmp/dslink.tar.gz" -C "$tmp/src" --no-same-owner
  DSLINK_TMP=$tmp exec bash "$tmp/src/install.sh" "$@"
}

install_node() {
  local arch digest file url
  [[ $("$base/bin/node" -v 2>/dev/null || true) == v24.* && -d $base/lib/node_modules/npm ]] && return
  case $(uname -m) in
    x86_64) arch=x64 digest=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937;;
    aarch64) arch=arm64 digest=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8;;
    *) die "暂不支持 $(uname -m) 架构";;
  esac
  say "安装 Node.js $node_version"
  file=$work/node.tar.gz
  for url in https://nodejs.org/dist https://registry.npmmirror.com/-/binary/node; do
    if curl -fL --retry 1 --connect-timeout 8 --speed-limit 50000 --speed-time 12 -sS "$url/v$node_version/node-v$node_version-linux-$arch.tar.gz" -o "$file" &&
      echo "$digest  $file" | sha256sum -c --status; then
      tar -xzf "$file" -C "$base" --strip-components=1 --no-same-owner
      return
    fi
    echo "从 $url 下载失败，尝试下一个来源" >&2
  done
  die "Node.js 下载失败，请检查服务器网络"
}

install_dsh() {
  local registry
  [[ $("$base/bin/node" -p "require('$base/lib/node_modules/@deepseek-ai/dsh/package.json').version" 2>/dev/null || true) == "$dsh_version" ]] && return
  registry=$(for r in https://registry.npmjs.org https://registry.npmmirror.com; do
    t=$(curl -fsS -m 8 -o /dev/null -w '%{time_total}' "$r/@deepseek-ai%2fdsh/$dsh_version" 2>/dev/null) && echo "$t $r"
  done | sort -n | awk 'NR==1{print $2}')
  [[ $registry ]] || die "无法访问 npm 源，请检查服务器网络"
  say "安装 DeepSeek Harness $dsh_version（$registry）"
  PATH="$base/bin:$PATH" npm install -g --prefix "$base" --registry "$registry" --ignore-scripts --no-audit --no-fund \
    "pnpm@$pnpm_version" "@deepseek-ai/dsh@$dsh_version" >"$base/install.log" 2>&1 || { tail -5 "$base/install.log" >&2; die "DSH 安装失败，完整日志在 $base/install.log"; }
}

# Signs in once through the public SSH service with a throwaway key, which proves that clients can.
check_login() {
  local probe=dslink-install-check key=$work/check out
  ssh-keygen -q -t ed25519 -N '' -C "$probe" -f "$key"
  dslink register --host "$(cat "$key.pub")" >/dev/null || die '无法登记设备，请检查 /home/dshlink/.ssh/authorized_keys'
  for _ in 1 2 3 4 5; do
    out=$(timeout 10 ssh -F none -T -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityAgent=none -o ConnectTimeout=5 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
      -i "$key" -p "$port" dshlink@127.0.0.1 </dev/null 2>"$work/check.log" || true)
    [[ $out == *'"op":"list"'* ]] && break
    sleep 1
  done
  dslink remove "$(cat "$key.pub")" >/dev/null || true
  [[ $out == *'"op":"list"'* ]] && return
  tail -n 6 "$work/check.log" >&2
  explain_ssh
}
explain_ssh() {
  journalctl -u ssh -u sshd --since "@$since" -n 8 -o cat --no-pager >&2 || true
  echo '相关的 SSH 服务配置：' >&2
  "$sshd" -T -C user=dshlink,host=localhost,addr=127.0.0.1 2>/dev/null | grep -Ei '^(allowusers|allowgroups|denyusers|denygroups|pubkeyauthentication|authorizedkeysfile|authenticationmethods|forcecommand)' >&2 || true
  die '请允许用户 dshlink 使用公钥登录，然后重新运行安装脚本'
}

# One device identity for this workspace, created once and kept across upgrades.
setup_workspace() {
  install -d -m700 -o dshlab -g dshlab "$home/projects" "$link"
  # Settings that use an external SSH alias were made by hand and stay untouched.
  grep -qs '"address"' "$link/config.json" || [[ ! -e $link/config.json ]] || return 0
  [[ -e $link/key ]] || as_ws ssh-keygen -q -t ed25519 -N '' -C "$name" -f "$link/key"
  as_ws chmod 600 "$link/key"
  as_ws node -e '
    const fs=require("fs"),[dir,address,hostKey]=process.argv.slice(1),file=dir+"/config.json"
    const old=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{alias:"workspace-hub",allow:["*"],share:true}
    const [,host,port]=/^\[?([^\]]+?)\]?:(\d+)$/.exec(address)
    const save=(f,s)=>{fs.writeFileSync(f+".new",s,{mode:0o600});fs.chmodSync(f+".new",0o600);fs.renameSync(f+".new",f)}
    save(dir+"/hub-hosts",(port==="22"?host:`[${host}]:${port}`)+" ssh-ed25519 "+hostKey+"\n")
    save(file,JSON.stringify({...old,address,hostKey},null,2)+"\n")
  ' "$link" "$1" "$2"
}

install_plugin() {
  local manifest=$home/.dsh/profiles/web/package.json old
  rm -rf "$base/plugin.new"
  install -d "$base/plugin.new/plugin" "$base/plugin.new/server"
  install -m644 "$src/package.json" "$src/cordis.patch.yml" "$base/plugin.new/"
  install -m644 "$src"/plugin/* "$base/plugin.new/plugin/"
  install -m644 "$src/server/wire.js" "$src/server/relay.js" "$base/plugin.new/server/"
  rm -rf "$base/plugin"
  mv "$base/plugin.new" "$base/plugin"
  for old in dsh-link-workspaces dslink; do
    if grep -qs "\"$old\":" "$manifest"; then as_ws dsh plugin --profile web remove "$old" >>"$base/install.log" 2>&1; fi
  done
  if ! grep -qs '"dsh-dslink":' "$manifest"; then
    as_ws dsh plugin --profile web add "$base/plugin" >>"$base/install.log" 2>&1 || { tail -5 "$base/install.log" >&2; die "插件安装失败，完整日志在 $base/install.log"; }
  fi
}

remove_user() {
  id "$1" &>/dev/null || return 0
  pkill -KILL -u "$1" || true
  for _ in $(seq 20); do pgrep -u "$1" >/dev/null || break; sleep 0.2; done
  userdel -r "$1" 2>/dev/null || echo "未能完全删除用户 $1，请手动检查 /home/$1" >&2
}

uninstall() {
  systemctl disable --now dsh-workspace dsh-link 2>/dev/null || true
  rm -rf /etc/systemd/system/dsh-{link,workspace}.service /usr/local/bin/dslink "$base"
  systemctl daemon-reload
  rm -rf /etc/systemd/system/dsh-workspace.service.d
  remove_user dshlink
  if [[ $purge = 1 ]]; then
    remove_user dshlab
    echo 'DSLINK 及全部工作区数据已删除。'
  else
    echo "DSLINK 已卸载。项目和会话保留在 $home，重新安装后可继续使用。"
  fi
}

main() {
  local name=cloud join='' workspace=0 remove=0 purge=0 sshd sshd_config online='' port key src work file hub_changed=0 since
  local args=("$@")
  while (($#)); do
    case $1 in
      --name) name=${2:?--name 需要一个名称}; shift;;
      --join) join=${2:?--join 需要中心的连接地址}; shift;;
      --workspace) workspace=1;;
      --relay-only) ;; # the default since 0.5.0
      --uninstall) remove=1;;
      --purge) purge=1;;
      -h|--help) usage; return;;
      *) usage >&2; exit 2;;
    esac
    shift
  done
  [[ $EUID = 0 ]] || die '请使用 root 或 sudo 运行'
  [[ -d /run/systemd/system ]] || die '需要使用 systemd 的 Linux 服务器'
  if [[ $remove = 1 ]]; then uninstall; return; fi
  [[ $name =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$ ]] || die '名称只能包含字母、数字、- 和 _'
  [[ -z $join || $join =~ ^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9][A-Za-z0-9.-]*):[0-9]+#[A-Za-z0-9+/]{68}$ ]] || die '--join 需要完整的连接地址，请在中心服务器运行 dslink address 获取'
  for tool in curl tar flock runuser ssh ssh-keygen sha256sum pgrep useradd; do command -v $tool >/dev/null || die "缺少命令 $tool，请先安装"; done

  src=$(cd "$(dirname "${BASH_SOURCE[0]:-/nonexistent/x}")" 2>/dev/null && pwd || true)
  [[ $src && -f $src/server/hub.mjs && -f $src/plugin/index.js ]] || fetch_release ${args[@]+"${args[@]}"}
  work=$(mktemp -d)
  trap "rm -rf '$work' '${DSLINK_TMP:-$work}'" EXIT
  umask 022

  # An extra workspace host keeps its role when the installer is run again without options.
  if [[ -z $join && ! -e /etc/systemd/system/dsh-link.service && -x $base/bin/node && -e $link/config.json ]]; then
    join=$(as_ws node -p 'const c=JSON.parse(require("fs").readFileSync(process.argv[1]));c.address&&c.hostKey&&!c.address.startsWith("127.0.0.1:")?c.address+"#"+c.hostKey:""' "$link/config.json")
  fi

  # A workspace that is already here stays, with everything in it.
  if [[ $join || -e /etc/systemd/system/dsh-workspace.service ]]; then workspace=1; fi

  if [[ -z $join ]]; then
    sshd=$(PATH=$PATH:/usr/sbin:/sbin command -v sshd) || die '没有安装 OpenSSH 服务端（openssh-server）'
    [[ -d /run/sshd ]] || install -d -m755 /run/sshd
    # Outputs are captured before matching: with pipefail, an early exit in a pipe would look like a failure.
    sshd_config=$("$sshd" -T 2>/dev/null || true)
    port=$(awk '$1=="port" && !seen++ {print $2}' <<<"$sshd_config")
    [[ $port ]] || die '无法读取 SSH 服务配置，请检查 sshd -T 的输出'
    [[ -f /etc/ssh/ssh_host_ed25519_key.pub ]] && grep -qx 'hostkey /etc/ssh/ssh_host_ed25519_key' <<<"$sshd_config" || die 'SSH 服务没有启用 ed25519 主机密钥，请运行 ssh-keygen -A 并重启 SSH'
    key=$(awk '{print $2}' /etc/ssh/ssh_host_ed25519_key.pub)
  fi

  install -d "$base" "$base/hub"
  install_node
  id dshlab &>/dev/null || [[ $workspace = 0 ]] || add_user dshlab
  install -m644 "$src/server/dslink.mjs" "$base/hub/dslink.mjs"
  install -m755 "$src/server/dslink" /usr/local/bin/dslink
  for file in hub.mjs relay.js wire.js; do
    cmp -s "$src/server/$file" "$base/hub/$file" || hub_changed=1
    install -m644 "$src/server/$file" "$base/hub/"
  done

  if [[ -z $join ]]; then
    id dshlink &>/dev/null || add_user dshlink
    install -d -m755 /home/dshlink/.ssh
    [[ -e /home/dshlink/.ssh/authorized_keys ]] || install -m644 /dev/null /home/dshlink/.ssh/authorized_keys
    if command -v restorecon >/dev/null; then restorecon -R /home/dshlink/.ssh || true; fi
    install -m644 "$src/server/dsh-link.service" /etc/systemd/system/
  fi
  if [[ $workspace = 1 ]]; then
    install_dsh
    say '配置云端工作区'
    if [[ $join ]]; then setup_workspace "${join%%#*}" "${join#*#}"
    else setup_workspace "127.0.0.1:$port" "$key"; fi
    systemctl stop dsh-workspace 2>/dev/null || true
    install_plugin
    install -m644 "$src/server/dsh-workspace.service" /etc/systemd/system/
    if [[ -z $join && -e $link/key.pub ]]; then dslink register --host "$(cat "$link/key.pub")" >/dev/null || die '无法登记本机工作区'; fi
  fi

  say '启动服务'
  since=$(date +%s)
  systemctl daemon-reload
  if [[ -z $join ]]; then
    systemctl enable --quiet dsh-link
    if [[ $hub_changed = 1 ]] || ! systemctl is-active --quiet dsh-link; then systemctl restart dsh-link; fi
  fi
  if [[ $workspace = 1 ]]; then
    systemctl enable --quiet dsh-workspace
    systemctl restart dsh-workspace
  fi

  if [[ $join ]]; then
    name=$(awk '{print $3}' "$link/key.pub")
    printf '\n工作区已启动。若尚未登记，请在中心服务器上运行：\n\n  sudo dslink register --host '\''%s'\''\n\n登记后，已连接的客户端会在几秒内看到 %s。\n为它配置模型：sudo dslink model\n' "$(cat "$link/key.pub")" "$name"
    return
  fi
  if [[ $workspace = 1 ]]; then
    # The workspace signs in through the public SSH service, so this also proves clients can.
    for _ in $(seq 60); do
      online=$(journalctl -u dsh-link --since "@$since" -o cat --no-pager 2>/dev/null || true)
      grep -q '^online ' <<<"$online" && break
      sleep 1
    done
    if ! grep -q '^online ' <<<"$online"; then
      if [[ $(systemctl show dsh-workspace -p NRestarts --value) != 0 ]]; then
        journalctl -u dsh-workspace --since "@$since" -n 15 -o cat --no-pager >&2 || true
        die '云端工作区启动失败，原因见上方日志'
      fi
      echo '工作区未能通过 SSH 连上中转。SSH 报错：' >&2
      as_ws ssh -v -F none -T -o BatchMode=yes -o ConnectTimeout=5 -o IdentitiesOnly=yes -o UserKnownHostsFile="$link/hub-hosts" -i "$link/key" -p "$port" dshlink@127.0.0.1 </dev/null 2>&1 | tail -n 6 >&2 || true
      explain_ssh
    fi
  else check_login; fi

  printf '\n\033[1mDSLINK 已就绪\033[0m\n\n1. 在 DSH 的「插件 → 添加插件」中粘贴：\n     https://github.com/%s\n2. 打开「设置 → DSLINK」，填入连接地址：\n     ' "$repo"
  dslink address
  printf '3. 点「生成密钥并连接」，再把页面上的登记命令粘贴到这台服务器运行。\n'
  if [[ $workspace = 1 ]]; then printf '\n首次使用请配置云端工作区的模型：sudo dslink model\n'
  else printf '\n服务器只转发密文，不保存会话。需要一台不关机的云端工作区时，加 --workspace 重新运行。\n'; fi
}

main "$@"
