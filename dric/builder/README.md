# Dedicated builder

The engine build does not run on the Kubernetes CI agents or on a developer
laptop. It runs on a dedicated Linux x86_64 host with Docker and a single
Woodpecker agent labelled `office-engine-builder=true`.

This directory contains the reproducible host setup. The agent connects to the
cluster through an SSH-forwarded gRPC port; no Woodpecker port is exposed to the
internet.

## Host requirements

- Ubuntu 24.04 LTS x86_64 (or equivalent)
- 16+ vCPU
- 32–64 GB RAM
- 100 GB+ free disk
- Docker Engine with BuildKit
- Outbound HTTPS to GitHub and GHCR
- SSH access to a cluster node for the gRPC tunnel

Do not use a production Kubernetes node, the DRIC production host, or any host
serving live document traffic.

## 1. Prepare the cloud-init file

`cloud-init.yaml` contains three placeholders:

| Placeholder | Value |
|---|---|
| `__WOODPECKER_GRPC_IP__` | `kubectl -n woodpecker get svc woodpecker-server -o jsonpath='{.spec.clusterIP}'` |
| `__NODE1_IP__` | Cluster node used for the tunnel, e.g. `10.1.16.11` |
| `__TUNNEL_USER__` | SSH user for the tunnel, e.g. a dedicated `woodpecker-tunnel` user |

Replace them before creating the VM. The agent secret is **not** in the
cloud-init file.

## 2. Provision the VM

Create an Ubuntu 24.04 x86_64 VM with `cloud-init.yaml` as user-data. The host
installs Docker, creates the `office_engine_ccache` volume, installs the systemd
units, and enables the weekly Docker prune timer.

The agent and tunnel are installed but not started until the key and secret are
configured.

## 3. Create the restricted tunnel key

On the builder:

```sh
sudo install -d -m 700 -o woodpecker-tunnel -g woodpecker-tunnel /etc/woodpecker/tunnel
sudo -u woodpecker-tunnel ssh-keygen -t ed25519 -N '' -f /etc/woodpecker/tunnel/tunnel_key
sudo ssh-keyscan -H __NODE1_IP__ > /tmp/known_hosts
sudo install -m 600 -o woodpecker-tunnel -g woodpecker-tunnel /tmp/known_hosts /etc/woodpecker/tunnel/known_hosts
sudo cat /etc/woodpecker/tunnel/tunnel_key.pub
```

Add the public key to the tunnel user's `authorized_keys` on the cluster node,
restricted to the Woodpecker gRPC endpoint:

```text
permitopen="<woodpecker-cluster-ip>:9000",no-pty,no-agent-forwarding,no-X11-forwarding ssh-ed25519 AAAA...
```

Do not grant a shell, agent forwarding, or access to any other host/port.

## 4. Configure the agent secret

Get the agent secret where the cluster kubeconfig is available:

```sh
kubectl -n woodpecker get secret woodpecker-default-agent-secret \
  -o jsonpath='{.data.WOODPECKER_AGENT_SECRET}' | base64 -d
```

On the builder:

```sh
sudo cp /etc/woodpecker/agent.env.example /etc/woodpecker/agent.env
sudo chmod 600 /etc/woodpecker/agent.env
sudoedit /etc/woodpecker/agent.env
```

Set `WOODPECKER_AGENT_SECRET` to the value from the cluster. Keep
`WOODPECKER_SERVER=localhost:9000`; that is the SSH tunnel.

Use your secret manager to write this file in production. Do not put the secret
in cloud-init, git, shell history, or a chat message.

## 5. Start and verify

```sh
sudo systemctl enable --now woodpecker-tunnel
sudo systemctl enable --now woodpecker-agent
sudo systemctl status woodpecker-tunnel woodpecker-agent
```

Confirm the agent is online and labelled:

```sh
curl -s -H "Authorization: Bearer <admin-token>" \
  https://woodpecker.unity-workspace.com/api/agents |
  jq '.[] | {name, custom_labels}'
```

The builder must appear with:

```json
{"office-engine-builder": "true"}
```

## 6. Run the pipeline

Push to `main` in `unity-office-engine-prod`, or start the pipeline manually.
The pipeline:

1. Scans for secrets.
2. Runs shell/JS syntax checks.
3. Builds the engine and `coolwsd` from source.
4. Runs `dric/verify.sh` and refuses to continue on a branding/product-name
   mismatch.
5. Pushes `ghcr.io/unity-workspace-org/uoffice-engine:<sha>`.
6. Updates `unity-office-chart-prod/values-prod.yaml`.
7. ArgoCD auto-syncs the `unity-office` application.

## Security notes

- Docker socket access is root-equivalent. Keep this host dedicated to CI.
- Restrict inbound SSH to administrators; the agent and tunnel make outbound
  connections only.
- Rotate the agent secret and tunnel key like any other credential.
- Keep the host patched; the weekly timer prunes old Docker build data but does
  not replace OS updates.
- For a long-lived setup, replace the SSH tunnel with WireGuard/Tailscale or a
  TLS gRPC endpoint. The systemd unit keeps the tunnel isolated while that
  migration is done.
- Never run this builder on DRIC production or a production Kubernetes node.

## Cleanup and rollback

- `woodpecker-cleanup.timer` runs weekly and prunes Docker data older than
  seven days.
- The ccache volume `office_engine_ccache` is persistent; delete it only when
  you intentionally want a cold rebuild.
- Record the current chart tags before the first deploy. Roll back by reverting
  the chart commit and letting Argo sync. Current live tags:
  engine `uoffice-prod:c25b5b56`, web `uoffice-web-prod:745fdf68`, WOPI
  `uoffice-wopi-prod:3e2c4e97`.
