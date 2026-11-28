# Dedicated Woodpecker builder

See [`builder/README.md`](builder/README.md) for the cloud-init, systemd, and
restricted-tunnel setup.

The short version:

- Provision an Ubuntu 24.04 x86_64 VM with 16+ vCPU, 32–64 GB RAM, and 100 GB+
  disk.
- Use `builder/cloud-init.yaml` to install Docker, the agent, and the weekly
  cleanup timer.
- Add a restricted SSH key for the Woodpecker gRPC tunnel.
- Write `/etc/woodpecker/agent.env` from your secret store; never commit the
  agent secret.
- Start `woodpecker-tunnel` and `woodpecker-agent`; confirm the agent has
  `office-engine-builder=true`.
- Push to `main`; the pipeline builds the image and ArgoCD deploys the chart.
